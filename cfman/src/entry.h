/* One folder, listed. Names live in a single arena so a 200k-entry listing is a
 * handful of allocations instead of 400k. */
#ifndef CFMAN_ENTRY_H
#define CFMAN_ENTRY_H

#include <stdbool.h>
#include <sys/types.h>
#include <time.h>

enum sort_mode { SORT_NAME = 0, SORT_SIZE, SORT_MTIME, SORT_COUNT };
extern const char *const SORT_LABEL[SORT_COUNT];

typedef struct {
    const char *name; /* into Listing.arena */
    off_t size;
    time_t mtime;
    mode_t mode;
    bool is_dir;
    bool is_link;
} Entry;

typedef struct {
    char *folder;       /* strdup'd folder this was read from */
    Entry *items;
    size_t len, cap;
    char *arena;        /* the block names are currently carved from */
    size_t arena_len, arena_cap;
    char **blocks;      /* every block handed out, so all of it can be freed */
    size_t blocks_len, blocks_cap;
    int error;          /* errno of the failed opendir(), or 0 */
} Listing;

typedef struct {
    bool show_hidden;
    int sort;
    const char *filter; /* case-insensitive substring, or NULL */
} ListOpts;

/* Read a folder. Never returns NULL; on failure ->error is set and len is 0. */
Listing *listing_read(const char *folder, const ListOpts *opts);
void listing_free(Listing *listing);

/* Full path of one entry, malloc'd. */
char *entry_path(const Listing *listing, const Entry *entry);
/* Full path into the caller's buffer; returns buf. */
char *entry_path_into(const Listing *listing, const Entry *entry, char *buf,
                      size_t size);
bool entry_is_executable(const Entry *entry);

void human_size(off_t size, char *buf, size_t size_len);
void human_time(time_t ts, char *buf, size_t size_len);

#endif /* CFMAN_ENTRY_H */
