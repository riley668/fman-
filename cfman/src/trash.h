/* The freedesktop trash: delete stays restorable, and Nautilus/Dolphin/Files
 * see the same trash fman does. */
#ifndef CFMAN_TRASH_H
#define CFMAN_TRASH_H

#include <stdbool.h>
#include <stddef.h>

/* Where the trash lives (~/.local/share/Trash). malloc'd. */
char *trash_home(void);

/* Move `path` into the trash. On success `*trashed` receives the malloc'd path
 * inside the trash (for undo) and `*original` the resolved original path. */
bool trash_move(const char *path, char **trashed, char **original);
/* Put a trashed item back where it came from. */
bool trash_restore(const char *trashed, char **restored);
/* The original path recorded in the .trashinfo next to `trashed`. malloc'd. */
char *trash_original(const char *trashed);

#endif /* CFMAN_TRASH_H */
