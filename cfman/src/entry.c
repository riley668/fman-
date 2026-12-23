#include "entry.h"

#include "util.h"

#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>

const char *const SORT_LABEL[SORT_COUNT] = {"name", "size", "modified"};

static int cmp_name(const void *a, const void *b, void *ctx);
static int cmp_size(const void *a, const void *b, void *ctx);
static int cmp_mtime(const void *a, const void *b, void *ctx);

#define ARENA_BLOCK (64 * 1024)

/* Names are carved out of fixed-size blocks. Growing a single buffer with
 * realloc would move it, and every Entry.name handed out before the move would
 * point into freed memory -- at 20,000 entries that crashed the app. */
static char *arena_put(Listing *listing, const char *s, size_t n)
{
    if (listing->arena == NULL || listing->arena_len + n + 1 > listing->arena_cap) {
        size_t cap = ARENA_BLOCK;
        if (n + 1 > cap)
            cap = n + 1;
        listing->arena = xmalloc(cap);
        listing->arena_cap = cap;
        listing->arena_len = 0;
        listing->blocks = grow_array(listing->blocks, &listing->blocks_cap,
                                     listing->blocks_len + 1,
                                     sizeof *listing->blocks);
        listing->blocks[listing->blocks_len++] = listing->arena;
    }
    char *slot = listing->arena + listing->arena_len;
    memcpy(slot, s, n);
    slot[n] = '\0';
    listing->arena_len += n + 1;
    return slot;
}

Listing *listing_read(const char *folder, const ListOpts *opts)
{
    Listing *listing = xcalloc(1, sizeof *listing);
    listing->folder = xstrdup(folder);
    bool show_hidden = opts != NULL && opts->show_hidden;
    int sort = opts != NULL ? opts->sort : SORT_NAME;
    const char *filter = opts != NULL ? opts->filter : NULL;
    size_t filter_len = filter != NULL ? strlen(filter) : 0;

    DIR *dir = opendir(folder);
    if (dir == NULL) {
        listing->error = errno;
        return listing;
    }
    struct dirent *de;
    while ((de = readdir(dir)) != NULL) {
        const char *name = de->d_name;
        if (strcmp(name, ".") == 0 || strcmp(name, "..") == 0)
            continue;
        if (!show_hidden && name[0] == '.')
            continue;
        if (filter_len > 0 && strcasestr(name, filter) == NULL)
            continue;

        char *full = xasprintf("%s/%s", folder, name);
        struct stat st;
        if (lstat(full, &st) != 0) {
            free(full);
            continue;
        }
        bool is_link = S_ISLNK(st.st_mode);
        bool is_dir = S_ISDIR(st.st_mode);
        if (is_link) {
            /* what a symlink points at decides whether it opens as a folder */
            struct stat target;
            is_dir = stat(full, &target) == 0 && S_ISDIR(target.st_mode);
        }
        free(full);

        if (listing->len == listing->cap) {
            listing->cap = listing->cap ? listing->cap * 2 : 256;
            listing->items = xrealloc(listing->items,
                                      listing->cap * sizeof *listing->items);
        }
        Entry *entry = &listing->items[listing->len++];
        entry->name = arena_put(listing, name, strlen(name));
        entry->size = is_dir ? 0 : st.st_size;
        entry->mtime = st.st_mtime;
        entry->mode = st.st_mode;
        entry->is_dir = is_dir;
        entry->is_link = is_link;
    }
    closedir(dir);

    /* directories first, then the chosen key -- the same order the Python fman
     * shows, so the two stay comparable */
    int (*cmp)(const void *, const void *, void *) = NULL;
    if (sort == SORT_SIZE)
        cmp = cmp_size;
    else if (sort == SORT_MTIME)
        cmp = cmp_mtime;
    else
        cmp = cmp_name;
    qsort_r(listing->items, listing->len, sizeof *listing->items, cmp,
            (void *)(size_t)sort);
    return listing;
}

static int cmp_name(const void *a, const void *b, void *ctx)
{
    const Entry *x = a, *y = b;
    (void)ctx;
    if (x->is_dir != y->is_dir)
        return x->is_dir ? -1 : 1;
    int c = strcasecmp(x->name, y->name);
    return c != 0 ? c : strcmp(x->name, y->name);
}

static int cmp_size(const void *a, const void *b, void *ctx)
{
    const Entry *x = a, *y = b;
    (void)ctx;
    if (x->is_dir != y->is_dir)
        return x->is_dir ? -1 : 1;
    if (x->size != y->size)
        return x->size > y->size ? -1 : 1;
    return cmp_name(a, b, ctx);
}

static int cmp_mtime(const void *a, const void *b, void *ctx)
{
    const Entry *x = a, *y = b;
    (void)ctx;
    if (x->is_dir != y->is_dir)
        return x->is_dir ? -1 : 1;
    if (x->mtime != y->mtime)
        return x->mtime > y->mtime ? -1 : 1;
    return cmp_name(a, b, ctx);
}

void listing_free(Listing *listing)
{
    if (listing == NULL)
        return;
    free(listing->folder);
    free(listing->items);
    for (size_t i = 0; i < listing->blocks_len; i++)
        free(listing->blocks[i]);
    free(listing->blocks);
    free(listing);
}

char *entry_path_into(const Listing *listing, const Entry *entry, char *buf,
                      size_t size)
{
    snprintf(buf, size, "%s/%s", listing->folder, entry->name);
    return buf;
}

char *entry_path(const Listing *listing, const Entry *entry)
{
    return xasprintf("%s/%s", listing->folder, entry->name);
}

bool entry_is_executable(const Entry *entry)
{
    return !entry->is_dir && !entry->is_link && (entry->mode & 0111) != 0;
}

void human_size(off_t size, char *buf, size_t size_len)
{
    if (size < 0) {
        snprintf(buf, size_len, "-");
        return;
    }
    if (size < 1024) {
        snprintf(buf, size_len, "%lld B", (long long)size);
        return;
    }
    static const char *const units[] = {"K", "M", "G", "T", "P"};
    double value = (double)size;
    for (size_t i = 0; i < ARRAY_LEN(units); i++) {
        value /= 1024.0;
        if (value < 1024.0) {
            if (value < 10.0)
                snprintf(buf, size_len, "%.1f %s", value, units[i]);
            else
                snprintf(buf, size_len, "%.0f %s", value, units[i]);
            return;
        }
    }
    snprintf(buf, size_len, "%.0f E", value);
}

void human_time(time_t ts, char *buf, size_t size_len)
{
    struct tm tm;
    if (localtime_r(&ts, &tm) == NULL) {
        snprintf(buf, size_len, "?");
        return;
    }
    time_t now = time(NULL);
    /* six months back the clock time stops being interesting */
    if (llabs((long long)(now - ts)) < 60LL * 60 * 24 * 180)
        strftime(buf, size_len, "%Y-%m-%d %H:%M", &tm);
    else
        strftime(buf, size_len, "%Y-%m-%d", &tm);
}
