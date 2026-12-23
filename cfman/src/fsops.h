/* Copy, move and delete: the jobs run on a worker thread and report progress
 * through a tiny mutex-guarded snapshot, so the UI never blocks on the disk. */
#ifndef CFMAN_FSOPS_H
#define CFMAN_FSOPS_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/types.h>

/* What the progress dialog draws. */
typedef struct {
    size_t index, total;
    char name[256]; /* basename of the item being worked on */
    off_t bytes_done, bytes_total;
    bool move, finished;
} TransferProgress;

/* Answers the clash dialog can give. */
enum conflict_choice {
    CONFLICT_NONE = 0,
    CONFLICT_KEEP,
    CONFLICT_REPLACE,
    CONFLICT_SKIP,
    CONFLICT_KEEP_ALL,
    CONFLICT_REPLACE_ALL,
    CONFLICT_SKIP_ALL,
    CONFLICT_CANCEL,
};

typedef struct Transfer Transfer;

/* `srcs` are full paths; the job takes ownership of them (free with
 * transfer_free). Starts the worker immediately. `auto_choice` is how name
 * clashes are answered without asking (CONFLICT_NONE = ask the UI). Passing it
 * here, rather than after the call, keeps the worker from racing the setter. */
Transfer *transfer_start(char **srcs, size_t count, const char *dest, bool move,
                         int auto_choice);
int transfer_join(Transfer *job);
void transfer_free(Transfer *job);

void transfer_snapshot(Transfer *job, TransferProgress *out);
bool transfer_finished(Transfer *job);
void transfer_cancel(Transfer *job);
bool transfer_cancelled(Transfer *job);

/* A clash is waiting for an answer: fills src/target (borrowed, valid until the
 * next call) and returns true. Answer with transfer_answer(). */
bool transfer_question(Transfer *job, const char **src, const char **target);
void transfer_answer(Transfer *job, int choice);

/* Where the last finished item landed (basename), for focusing the list. */
const char *transfer_last_name(Transfer *job);
size_t transfer_done_count(Transfer *job);
size_t transfer_failed_count(Transfer *job);
/* Where each finished item came from and landed (for undo), index < done. */
const char *transfer_target(Transfer *job, size_t index);
const char *transfer_source(Transfer *job, size_t index);
/* "name: reason" lines, index < transfer_failed_count() */
const char *transfer_error(Transfer *job, size_t index);

/* ------------------------------------------------------------------ simpler */

/* Free (ENOENT) -- one lstat instead of the exists()+is_symlink() pair. */
bool path_is_free(const char *path);
/* A free name inside `dir` for `name`, " (2)", " (3)"... *hint keeps a bulk job
 * linear instead of restarting the probe at 2 for every item. */
char *unique_dest(const char *dir, const char *name, int *hint);
bool remove_tree(const char *path);
/* Copy one file or a whole tree without progress tracking (trash, restore). */
bool copy_any(const char *src, const char *dst);
off_t tree_bytes(const char *path, const volatile int *cancel);
bool delete_paths(char **paths, size_t count, size_t *removed, char **error);

#endif /* CFMAN_FSOPS_H */
