/* Publishing the selection to the desktop clipboard, the way a GUI file manager
 * does: a text/uri-list of file:// URIs, through wl-copy or xclip/xsel.
 *
 * The tool is spawned on its own thread: wl-copy and xclip fork themselves to
 * serve the selection, and a wedged one must never freeze the window. */
#ifndef CFMAN_CLIPBOARD_H
#define CFMAN_CLIPBOARD_H

#include <stdbool.h>
#include <stddef.h>

/* "file:///a/b.txt\r\nfile:///c%20d.txt\r\n\r\n" -- malloc'd, used by the tests. */
char *clipboard_uri_list(char **paths, size_t count);

/* Which tool would be used, or NULL when the session has no clipboard. */
const char *clipboard_tool(void);

/* Publish on a worker thread; returns false when no tool is available. */
bool clipboard_copy_files(char **paths, size_t count);

#endif /* CFMAN_CLIPBOARD_H */
