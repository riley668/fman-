/* Colour themes: the carl palette (fman's own), osaka-jade, and a neutral
 * default for any terminal. Each theme is a table of hex colours per style. */
#ifndef CFMAN_THEME_H
#define CFMAN_THEME_H

#include "screen.h"

#define THEME_MAX 6

typedef struct {
    const char *name;
    const char *fore[ST_STYLE_COUNT]; /* NULL = leave the terminal's colour */
    const char *back[ST_STYLE_COUNT]; /* NULL = the terminal's background */
    int bold[ST_STYLE_COUNT];
    const char *bar_bg;               /* background for the bars */
    const char *bar_fg;
    const char *cursor_bg;            /* the cursor row's background */
    const char *select_bg;            /* a selected row's background */
} Theme;

int theme_count(void);
const Theme *theme_get(int index);
int theme_find(const char *name); /* -1 when unknown */
const Theme *theme_by_name(const char *name);

/* Nearest xterm-256 colour index for an #rrggbb string. */
int theme_color_index(const char *hex);
/* 0..255 RGB of a colour index, for the dump screen's curiosity only. */
void theme_color_rgb(const char *hex, int rgb[3]);

/* The theme in force (index into theme_count()). */
void theme_select(int index);
int theme_current(void);

#endif /* CFMAN_THEME_H */
