/* Small, boring utility layer: allocation that never returns NULL, a growable
 * array, a string builder, UTF-8 width handling and a path set. Everything here
 * is deliberately allocation-simple; the TUI builds strings per visible row only.
 */
#ifndef CFMAN_UTIL_H
#define CFMAN_UTIL_H

#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>

void *xmalloc(size_t n);
void *xrealloc(void *p, size_t n);
void *xcalloc(size_t n, size_t size);
char *xstrdup(const char *s);
char *xstrndup(const char *s, size_t n);
char *xasprintf(const char *fmt, ...)
    __attribute__((format(printf, 1, 2)));

/* Grow `*items` so it can hold `need` elements of `elem` bytes. Returns the
 * (possibly moved) array; `*cap` is the new capacity. */
void *grow_array(void *items, size_t *cap, size_t need, size_t elem);

#define ARRAY_LEN(a) (sizeof(a) / sizeof((a)[0]))
#define PUSH(vec, value)                                                      \
    do {                                                                      \
        (vec).items = grow_array((vec).items, &(vec).cap, (vec).len + 1,      \
                                 sizeof *(vec).items);                        \
        (vec).items[(vec).len++] = (value);                                   \
    } while (0)

/* ------------------------------------------------------------------ strings */

typedef struct {
    char *buf;
    size_t len, cap;
} StrBuf;

void sb_init(StrBuf *sb);
void sb_free(StrBuf *sb);
void sb_clear(StrBuf *sb);
void sb_addn(StrBuf *sb, const char *text, size_t n);
void sb_add(StrBuf *sb, const char *text);
void sb_putc(StrBuf *sb, char c);
void sb_printf(StrBuf *sb, const char *fmt, ...)
    __attribute__((format(printf, 2, 3)));
const char *sb_str(StrBuf *sb); /* always NUL-terminated */

/* --------------------------------------------------------------------- utf8 */

/* Display columns of a UTF-8 string, ignoring ANSI escapes (there are none in
 * our strings) and counting wide characters and tabs as they are drawn. */
int utf8_width(const char *s);

/* Byte length of the longest prefix of `s` that fits in `cols` columns.
 * Writes the columns that prefix occupies to `*used` when it is not NULL. */
size_t utf8_truncate(const char *s, int cols, int *used);

/* Append `s` with control bytes (tabs, newlines, ...) replaced by '?': a file may
 * be called anything, and one newline in a name used to split the whole frame. */
void sb_add_sanitized(StrBuf *sb, const char *s);

/* Append a left/right aligned, width-limited copy of `s` to `sb`. */
void sb_add_padded(StrBuf *sb, const char *s, int cols, bool left);

/* "file:///home/me/a%20b.txt" -> "/home/me/a b.txt"; anything else is copied as
 * it is. malloc'd. */
char *path_from_uri(const char *uri);
/* The file:// URI for an absolute path, percent-encoded. malloc'd. */
char *uri_from_path(const char *path);
/* Is `name` an executable on PATH? */
bool have_program(const char *name);
/* ------------------------------------------------------------------- pathset */

/* Open-addressing string set, used for the selection (names, not full paths, so
 * a reload keeps matching without rebuilding every path). */
typedef struct {
    char **slots;   /* NULL slot = empty, (char *)-1 = tombstone */
    size_t cap;     /* power of two */
    size_t len;
} StrSet;

void ss_init(StrSet *set);
void ss_free(StrSet *set);
void ss_clear(StrSet *set);
bool ss_has(const StrSet *set, const char *key);
void ss_add(StrSet *set, const char *key);
void ss_del(StrSet *set, const char *key);

#endif /* CFMAN_UTIL_H */
