/* The preview pane's content: a file's first lines, an image's pixel size, and
 * the facts about the path. No decoding of anything heavy. */
#ifndef CFMAN_PREVIEW_H
#define CFMAN_PREVIEW_H

#include <stdbool.h>
#include <stddef.h>

typedef enum {
    PREVIEW_NORMAL,
    PREVIEW_DIM,
    PREVIEW_BOLD,
    PREVIEW_ACCENT,
    PREVIEW_LINK,
    PREVIEW_WARN,
    PREVIEW_ERROR,
} PreviewStyle;

typedef struct {
    char *text;
    int style;
} PreviewLine;

typedef struct {
    PreviewLine *lines;
    size_t len, cap;
} Preview;

/* Build the pane body for one path. `width` is the pane's inner columns. */
void preview_build(const char *path, int width, Preview *out);
void preview_free(Preview *preview);

#endif /* CFMAN_PREVIEW_H */
