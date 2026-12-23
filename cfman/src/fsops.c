#include "fsops.h"

#include "util.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

#define CHUNK (1u << 20) /* 1 MiB: the cancel granularity */

struct Transfer {
    char **srcs;
    size_t count;
    char *dest;
    bool move;

    pthread_t thread;
    bool started;

    pthread_mutex_t lock;
    size_t index;
    char current[256];
    off_t bytes_done, bytes_total;
    atomic_bool cancel;
    bool finished;

    /* conflict round trip: worker asks, the UI answers */
    bool asking;
    char *ask_src, *ask_target;
    int answer;
    pthread_cond_t answer_ready;

    /* results */
    size_t done, failed;
    char **done_targets, **done_sources;
    size_t done_len, done_cap;
    char **errors;
    size_t errors_len, errors_cap;
    char last_name[256];
    int hint;         /* unique_dest cursor for this destination */
    char *buffer;     /* the worker's 1 MiB copy buffer */
    int auto_choice;  /* answer clashes without asking (headless jobs) */
};

/* ------------------------------------------------------------------ helpers */

static bool copy_tree(Transfer *job, const char *src, const char *dst);

bool path_is_free(const char *path)
{
    struct stat st;
    return lstat(path, &st) != 0 && errno == ENOENT;
}

static bool same_device(const char *a, const char *b)
{
    struct stat sa, sb;
    if (stat(a, &sa) != 0 || stat(b, &sb) != 0)
        return false;
    return sa.st_dev == sb.st_dev;
}

/* True when `child` is `parent` or sits below it. A target that does not exist
 * yet is resolved through its own directory, otherwise copying a folder into
 * itself would slip past this check. */
static bool inside(const char *child, const char *parent)
{
    char *resolved_parent = realpath(parent, NULL);
    if (resolved_parent == NULL)
        return false;

    char *resolved_child = realpath(child, NULL);
    if (resolved_child == NULL) {
        char *copy = xstrdup(child);
        char *slash = strrchr(copy, '/');
        if (slash != NULL && slash != copy) {
            *slash = '\0';
            char *dir = realpath(copy, NULL);
            if (dir != NULL) {
                resolved_child = xasprintf("%s/%s", dir, slash + 1);
                free(dir);
            }
        }
        free(copy);
    }
    bool result = false;
    if (resolved_child != NULL) {
        size_t n = strlen(resolved_parent);
        result = strncmp(resolved_child, resolved_parent, n) == 0 &&
                 (resolved_child[n] == '\0' || resolved_child[n] == '/');
    }
    free(resolved_child);
    free(resolved_parent);
    return result;
}

char *unique_dest(const char *dir, const char *name, int *hint)
{
    char *candidate = xasprintf("%s/%s", dir, name);
    if (path_is_free(candidate))
        return candidate;
    free(candidate);

    /* "report.txt" -> "report (2).txt"; "report (2).txt" -> "report (3).txt" */
    char *base = xstrdup(name);
    char *suffix = strdup("");
    size_t base_len = strlen(base);
    char *dot = strrchr(base, '.');
    if (dot != NULL && dot != base) {
        free(suffix);
        suffix = xstrdup(dot);
        base_len = (size_t)(dot - base);
        base[base_len] = '\0';
    }
    int n = 2;
    size_t numbered_len = base_len;
    if (base_len > 4 && base[base_len - 1] == ')') {
        char *open = strrchr(base, '(');
        if (open != NULL && open > base + 1 && open[-1] == ' ') {
            char *end = NULL;
            long value = strtol(open + 1, &end, 10);
            if (end != NULL && *end == ')' && value > 0) {
                n = (int)value + 1;
                numbered_len = (size_t)(open - base - 1); /* drop " (" */
            }
        }
    }
    /* a bulk job passes its hint so merging 400 same-named files stays linear */
    if (hint != NULL && *hint >= n)
        n = *hint;
    for (;;) {
        candidate = xasprintf("%s/%.*s (%d)%s", dir, (int)numbered_len, base, n,
                              suffix);
        if (path_is_free(candidate)) {
            if (hint != NULL)
                *hint = n + 1;
            free(base);
            free(suffix);
            return candidate;
        }
        free(candidate);
        n++;
    }
}

off_t tree_bytes(const char *path, const volatile int *cancel)
{
    struct stat st;
    if (lstat(path, &st) != 0)
        return 0;
    if (!S_ISDIR(st.st_mode))
        return S_ISLNK(st.st_mode) ? 0 : st.st_size;

    off_t total = 0;
    size_t pending_cap = 16, pending_len = 0;
    char **pending = xmalloc(pending_cap * sizeof *pending);
    pending[pending_len++] = xstrdup(path);

    while (pending_len > 0) {
        if (cancel != NULL && *cancel)
            break;
        char *dir_path = pending[--pending_len];
        DIR *dir = opendir(dir_path);
        if (dir != NULL) {
            struct dirent *de;
            while ((de = readdir(dir)) != NULL) {
                if (strcmp(de->d_name, ".") == 0 || strcmp(de->d_name, "..") == 0)
                    continue;
                char *child = xasprintf("%s/%s", dir_path, de->d_name);
                struct stat cst;
                if (lstat(child, &cst) == 0) {
                    if (S_ISDIR(cst.st_mode)) {
                        pending = grow_array(pending, &pending_cap,
                                             pending_len + 1, sizeof *pending);
                        pending[pending_len++] = child;
                        child = NULL;
                    } else if (!S_ISLNK(cst.st_mode)) {
                        total += cst.st_size;
                    }
                }
                free(child);
            }
            closedir(dir);
        }
        free(dir_path);
    }
    while (pending_len > 0)
        free(pending[--pending_len]);
    free(pending);
    return total;
}

bool remove_tree(const char *path)
{
    struct stat st;
    if (lstat(path, &st) != 0)
        return errno == ENOENT;
    if (!S_ISDIR(st.st_mode))
        return unlink(path) == 0;

    DIR *dir = opendir(path);
    if (dir == NULL)
        return false;
    bool ok = true;
    struct dirent *de;
    while ((de = readdir(dir)) != NULL) {
        if (strcmp(de->d_name, ".") == 0 || strcmp(de->d_name, "..") == 0)
            continue;
        char *child = xasprintf("%s/%s", path, de->d_name);
        if (!remove_tree(child))
            ok = false;
        free(child);
    }
    closedir(dir);
    return rmdir(path) == 0 && ok;
}

bool copy_any(const char *src, const char *dst)
{
    return copy_tree(NULL, src, dst);
}

bool delete_paths(char **paths, size_t count, size_t *removed, char **error)
{
    bool ok = true;
    if (removed != NULL)
        *removed = 0;
    for (size_t i = 0; i < count; i++) {
        if (!remove_tree(paths[i])) {
            ok = false;
            if (error != NULL && *error == NULL)
                *error = xasprintf("%s: %s", paths[i], strerror(errno));
        } else if (removed != NULL) {
            (*removed)++;
        }
    }
    return ok;
}

/* ------------------------------------------------------------ transfer engine */

static void job_error(Transfer *job, const char *name, const char *reason)
{
    job->failed++;
    if (job->errors_len == job->errors_cap) {
        job->errors_cap = job->errors_cap ? job->errors_cap * 2 : 8;
        job->errors = xrealloc(job->errors, job->errors_cap * sizeof *job->errors);
    }
    job->errors[job->errors_len++] = xasprintf("%s: %s", name, reason);
}

/* Ask the UI what to do about `target`. Blocks the worker (never the UI). */
static int ask_conflict(Transfer *job, const char *src, const char *target)
{
    pthread_mutex_lock(&job->lock);
    if (atomic_load(&job->cancel)) {
        pthread_mutex_unlock(&job->lock);
        return CONFLICT_CANCEL;
    }
    job->ask_src = xstrdup(src);
    job->ask_target = xstrdup(target);
    job->answer = CONFLICT_NONE;
    job->asking = true;
    while (job->asking && !atomic_load(&job->cancel))
        pthread_cond_wait(&job->answer_ready, &job->lock);
    job->asking = false;
    int choice = job->answer;
    free(job->ask_src);
    free(job->ask_target);
    job->ask_src = job->ask_target = NULL;
    pthread_mutex_unlock(&job->lock);
    return choice == CONFLICT_NONE ? CONFLICT_SKIP : choice;
}

static bool stream_copy(Transfer *job, const char *src, const char *dst)
{
    int in = open(src, O_RDONLY);
    if (in < 0)
        return false;
    struct stat st;
    mode_t mode = 0644;
    if (fstat(in, &st) == 0)
        mode = st.st_mode & 07777;
    int out = open(dst, O_WRONLY | O_CREAT | O_TRUNC, mode);
    if (out < 0) {
        close(in);
        return false;
    }
    /* a job reuses its buffer across items; a one-off copy (the trash, a
     * restore) allocates its own */
    char *buffer;
    if (job != NULL) {
        if (job->buffer == NULL)
            job->buffer = xmalloc(CHUNK);
        buffer = job->buffer;
    } else {
        buffer = xmalloc(CHUNK);
    }
    bool ok = true;
    for (;;) {
        if (job != NULL && atomic_load(&job->cancel)) {
            ok = false;
            break;
        }
        ssize_t got = read(in, buffer, CHUNK);
        if (got < 0) {
            if (errno == EINTR)
                continue;
            ok = false;
            break;
        }
        if (got == 0)
            break;
        ssize_t written = 0;
        while (written < got) {
            ssize_t n = write(out, buffer + written, (size_t)(got - written));
            if (n < 0) {
                if (errno == EINTR)
                    continue;
                ok = false;
                break;
            }
            written += n;
        }
        if (!ok)
            break;
        if (job != NULL) {
            pthread_mutex_lock(&job->lock);
            job->bytes_done += got;
            pthread_mutex_unlock(&job->lock);
        }
    }
    if (close(out) != 0)
        ok = false;
    close(in);
    if (job == NULL)
        free(buffer);
    if (!ok) {
        unlink(dst); /* never leave half a file pretending to be a copy */
        return false;
    }
    struct timespec times[2];
    if (stat(src, &st) == 0) {
        times[0] = st.st_atim;
        times[1] = st.st_mtim;
        utimensat(AT_FDCWD, dst, times, 0);
    }
    return true;
}

static bool copy_tree(Transfer *job, const char *src, const char *dst)
{
    struct stat st;
    if (lstat(src, &st) != 0)
        return false;
    if (!S_ISDIR(st.st_mode)) {
        if (S_ISLNK(st.st_mode)) {
            char target[4096];
            ssize_t n = readlink(src, target, sizeof target - 1);
            if (n < 0)
                return false;
            target[n] = '\0';
            return symlink(target, dst) == 0;
        }
        return stream_copy(job, src, dst);
    }
    if (mkdir(dst, st.st_mode & 07777) != 0 && errno != EEXIST)
        return false;

    DIR *dir = opendir(src);
    if (dir == NULL)
        return false;
    bool ok = true;
    struct dirent *de;
    while ((de = readdir(dir)) != NULL) {
        if (strcmp(de->d_name, ".") == 0 || strcmp(de->d_name, "..") == 0)
            continue;
        if (job != NULL && atomic_load(&job->cancel)) {
            ok = false;
            break;
        }
        char *from = xasprintf("%s/%s", src, de->d_name);
        char *to = xasprintf("%s/%s", dst, de->d_name);
        if (!copy_tree(job, from, to))
            ok = false;
        free(from);
        free(to);
        if (!ok)
            break;
    }
    closedir(dir);
    return ok;
}

static void *worker(void *arg)
{
    Transfer *job = arg;
    bool blanket = false;
    int blanket_choice = CONFLICT_NONE;

    for (size_t i = 0; i < job->count; i++) {
        const char *src = job->srcs[i];
        const char *src_base = strrchr(src, '/');
        src_base = src_base != NULL ? src_base + 1 : src;
        pthread_mutex_lock(&job->lock);
        job->index = i + 1;
        snprintf(job->current, sizeof job->current, "%s", src_base);
        pthread_mutex_unlock(&job->lock);

        if (atomic_load(&job->cancel))
            break;
        struct stat st;
        if (lstat(src, &st) != 0) {
            job_error(job, src, "no longer exists");
            continue;
        }
        char *parent = xstrdup(src);
        char *slash = strrchr(parent, '/');
        if (slash != NULL && slash != parent)
            *slash = '\0';
        bool same_place = strcmp(parent, job->dest) == 0;
        free(parent);
        if (job->move && same_place)
            continue;

        const char *base_name = src_base;
        char *wanted = xasprintf("%s/%s", job->dest, base_name);
        struct stat ignored;
        bool clash = lstat(wanted, &ignored) == 0;

        int choice = CONFLICT_KEEP;
        if (clash) {
            if (job->auto_choice != CONFLICT_NONE) {
                choice = job->auto_choice;
            } else if (blanket) {
                choice = blanket_choice;
            } else {
                choice = ask_conflict(job, src, wanted);
                if (choice == CONFLICT_KEEP_ALL || choice == CONFLICT_REPLACE_ALL ||
                    choice == CONFLICT_SKIP_ALL) {
                    blanket = true;
                    blanket_choice = choice == CONFLICT_KEEP_ALL ? CONFLICT_KEEP
                                    : choice == CONFLICT_REPLACE_ALL ? CONFLICT_REPLACE
                                                                     : CONFLICT_SKIP;
                    choice = blanket_choice;
                }
            }
        }
        if (choice == CONFLICT_CANCEL) {
            atomic_store(&job->cancel, true);
            free(wanted);
            break;
        }
        if (choice == CONFLICT_SKIP) {
            free(wanted);
            job->hint = 0;
            continue;
        }
        if (choice == CONFLICT_REPLACE) {
            remove_tree(wanted);
            job->hint = 0;
        }

        char *target = choice == CONFLICT_REPLACE ? xstrdup(wanted)
                                                  : unique_dest(job->dest, base_name, &job->hint);
        free(wanted);

        if (S_ISDIR(st.st_mode) && inside(target, src)) {
            job_error(job, base_name, "cannot copy a folder into itself");
            free(target);
            continue;
        }

        bool ok = false;
        if (job->move) {
            if (same_device(src, job->dest)) {
                if (rename(src, target) == 0)
                    ok = true;
                else if (errno == EXDEV) /* mounted again elsewhere: copy it */
                    ok = copy_tree(job, src, target) && remove_tree(src) == 0;
            } else {
                ok = copy_tree(job, src, target) && remove_tree(src) == 0;
            }
        } else {
            ok = copy_tree(job, src, target);
        }
        if (ok) {
            job->done++;
            if (job->done_len == job->done_cap) {
                job->done_cap = job->done_cap ? job->done_cap * 2 : 8;
                job->done_targets = xrealloc(job->done_targets,
                                             job->done_cap * sizeof *job->done_targets);
                job->done_sources = xrealloc(job->done_sources,
                                             job->done_cap * sizeof *job->done_sources);
            }
            job->done_targets[job->done_len] = xstrdup(target);
            job->done_sources[job->done_len] = xstrdup(src);
            job->done_len++;
            const char *target_base = strrchr(target, '/');
            snprintf(job->last_name, sizeof job->last_name, "%s",
                     target_base != NULL ? target_base + 1 : target);
        } else {
            job_error(job, base_name,
                      atomic_load(&job->cancel) ? "cancelled" : strerror(errno));
        }
        free(target);
    }

    pthread_mutex_lock(&job->lock);
    job->finished = true;
    pthread_mutex_unlock(&job->lock);
    return NULL;
}

Transfer *transfer_start(char **srcs, size_t count, const char *dest, bool move,
                         int auto_choice)
{
    Transfer *job = xcalloc(1, sizeof *job);
    /* the job owns the strings; the array itself is copied so a caller may pass
     * its own (even stack) array and keep using it */
    job->srcs = xmalloc((count ? count : 1) * sizeof *job->srcs);
    memcpy(job->srcs, srcs, count * sizeof *job->srcs);
    job->count = count;
    job->dest = xstrdup(dest);
    job->move = move;
    job->auto_choice = auto_choice;
    pthread_mutex_init(&job->lock, NULL);
    pthread_cond_init(&job->answer_ready, NULL);
    atomic_init(&job->cancel, false);

    /* size the job up front so the bar and M/s mean something -- but a
     * same-device move is a rename per item, so there is nothing to size */
    bool same_disk = move;
    for (size_t i = 0; i < count && same_disk; i++)
        same_disk = same_device(srcs[i], dest);
    if (!same_disk) {
        off_t total = 0;
        for (size_t i = 0; i < count; i++)
            total += tree_bytes(srcs[i], NULL);
        job->bytes_total = total;
    }
    if (pthread_create(&job->thread, NULL, worker, job) == 0)
        job->started = true;
    else
        job->finished = true;
    return job;
}

int transfer_join(Transfer *job)
{
    if (job->started)
        return pthread_join(job->thread, NULL);
    return 0;
}

void transfer_free(Transfer *job)
{
    if (job == NULL)
        return;
    /* a worker stuck on an unanswered clash must not outlive us */
    transfer_cancel(job);
    transfer_join(job);
    for (size_t i = 0; i < job->count; i++)
        free(job->srcs[i]);
    free(job->srcs);
    for (size_t i = 0; i < job->errors_len; i++)
        free(job->errors[i]);
    free(job->errors);
    for (size_t i = 0; i < job->done_len; i++) {
        free(job->done_targets[i]);
        free(job->done_sources[i]);
    }
    free(job->done_targets);
    free(job->done_sources);
    free(job->buffer);
    free(job->dest);
    pthread_mutex_destroy(&job->lock);
    pthread_cond_destroy(&job->answer_ready);
    free(job);
}

void transfer_snapshot(Transfer *job, TransferProgress *out)
{
    pthread_mutex_lock(&job->lock);
    out->index = job->index;
    out->total = job->count;
    snprintf(out->name, sizeof out->name, "%s", job->current);
    out->bytes_done = job->bytes_done;
    out->bytes_total = job->bytes_total;
    out->move = job->move;
    out->finished = job->finished;
    pthread_mutex_unlock(&job->lock);
}

bool transfer_finished(Transfer *job)
{
    pthread_mutex_lock(&job->lock);
    bool finished = job->finished;
    pthread_mutex_unlock(&job->lock);
    return finished;
}

void transfer_cancel(Transfer *job)
{
    atomic_store(&job->cancel, true);
    /* wake a worker that is waiting on an unanswered clash */
    pthread_mutex_lock(&job->lock);
    job->asking = false;
    pthread_cond_broadcast(&job->answer_ready);
    pthread_mutex_unlock(&job->lock);
}

bool transfer_cancelled(Transfer *job)
{
    return atomic_load(&job->cancel);
}

bool transfer_question(Transfer *job, const char **src, const char **target)
{
    pthread_mutex_lock(&job->lock);
    bool asking = job->asking && job->answer == CONFLICT_NONE;
    if (asking) {
        *src = job->ask_src;
        *target = job->ask_target;
    }
    pthread_mutex_unlock(&job->lock);
    return asking;
}

void transfer_answer(Transfer *job, int choice)
{
    pthread_mutex_lock(&job->lock);
    job->answer = choice;
    job->asking = false;
    pthread_cond_broadcast(&job->answer_ready);
    pthread_mutex_unlock(&job->lock);
}

const char *transfer_last_name(Transfer *job)
{
    return job->last_name;
}

size_t transfer_done_count(Transfer *job)
{
    return job->done;
}

size_t transfer_failed_count(Transfer *job)
{
    return job->failed;
}

const char *transfer_target(Transfer *job, size_t index)
{
    return index < job->done_len ? job->done_targets[index] : "";
}

const char *transfer_source(Transfer *job, size_t index)
{
    return index < job->done_len ? job->done_sources[index] : "";
}

const char *transfer_error(Transfer *job, size_t index)
{
    return index < job->errors_len ? job->errors[index] : "";
}
