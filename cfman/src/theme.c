#include "theme.h"

#include <stdlib.h>
#include <string.h>

/* ---------------------------------------------------------------- the palettes
 * carl is fman's own (from nchat's colour.conf); osaka-jade is the Omarchy theme
 * the desktop uses; plain is what a bare terminal gets. */
static const Theme THEMES[] = {
    {
        .name = "carl",
        .fore = {
            [ST_TEXT] = "#dedede",  [ST_DIM] = "#8a8a8a",   [ST_BOLD] = "#dedede",
            [ST_DIR] = "#d3c8b4",   [ST_LINK] = "#b9a888",  [ST_EXEC] = "#b5c48f",
            [ST_SIZE] = "#8a8a8a",  [ST_MTIME] = "#787878", [ST_MARKER] = "#fdd633",
            [ST_GLYPH] = "#b9a888", [ST_ACCENT] = "#b5c48f", [ST_WARN] = "#fdd633",
            [ST_ERROR] = "#f28b82", [ST_BAR] = "#dedede",
        },
        .back = {
            [ST_BAR] = "#24251f",
            [ST_DIALOG] = "#24251f",
        },
        .bold = {[ST_BOLD] = 1, [ST_DIR] = 1},
        .bar_bg = "#24251f",
        .bar_fg = "#8a8a8a",
        .cursor_bg = "#4a5138",
        .select_bg = "#2e2e2e",
    },
    {
        .name = "osaka-jade",
        .fore = {
            [ST_TEXT] = "#c1c497",  [ST_DIM] = "#53685b",   [ST_BOLD] = "#f7e8b2",
            [ST_DIR] = "#f7e8b2",   [ST_LINK] = "#81b8a8",  [ST_EXEC] = "#63b07a",
            [ST_SIZE] = "#697a67",  [ST_MTIME] = "#53685b", [ST_MARKER] = "#e5c736",
            [ST_GLYPH] = "#81b8a8", [ST_ACCENT] = "#63b07a", [ST_WARN] = "#e5c736",
            [ST_ERROR] = "#ff5345", [ST_BAR] = "#c1c497",
        },
        .back = {
            [ST_BAR] = "#1b2b25",
            [ST_DIALOG] = "#1b2b25",
        },
        .bold = {[ST_BOLD] = 1, [ST_DIR] = 1},
        .bar_bg = "#1b2b25",
        .bar_fg = "#53685b",
        .cursor_bg = "#2b5745",
        .select_bg = "#32473b",
    },
    {
        .name = "plain",
        .fore = {
            [ST_TEXT] = NULL,      [ST_DIM] = NULL,        [ST_BOLD] = NULL,
            [ST_DIR] = NULL,       [ST_LINK] = NULL,       [ST_EXEC] = NULL,
            [ST_SIZE] = NULL,      [ST_MTIME] = NULL,      [ST_MARKER] = NULL,
            [ST_GLYPH] = NULL,     [ST_ACCENT] = NULL,     [ST_WARN] = NULL,
            [ST_ERROR] = NULL,     [ST_BAR] = NULL,
        },
        .back = {[ST_BAR] = NULL, [ST_DIALOG] = NULL},
        .bold = {[ST_BOLD] = 1, [ST_DIR] = 1},
        .bar_bg = NULL,
        .bar_fg = NULL,
        .cursor_bg = NULL,   /* reverse video instead */
        .select_bg = NULL,   /* bold instead */
    },
};

static int current_theme;

int theme_count(void)
{
    return (int)(sizeof THEMES / sizeof THEMES[0]);
}

const Theme *theme_get(int index)
{
    if (index < 0 || index >= theme_count())
        index = 0;
    return &THEMES[index];
}

int theme_find(const char *name)
{
    if (name == NULL)
        return -1;
    for (int i = 0; i < theme_count(); i++)
        if (strcmp(THEMES[i].name, name) == 0)
            return i;
    return -1;
}

const Theme *theme_by_name(const char *name)
{
    int index = theme_find(name);
    return theme_get(index < 0 ? 0 : index);
}

void theme_select(int index)
{
    if (index >= 0 && index < theme_count())
        current_theme = index;
}

int theme_current(void)
{
    return current_theme;
}

/* --------------------------------------------------------------- colour maths */

void theme_color_rgb(const char *hex, int rgb[3])
{
    rgb[0] = rgb[1] = rgb[2] = 0;
    if (hex == NULL || hex[0] != '#' || strlen(hex) < 7)
        return;
    rgb[0] = (int)strtol((char[]){hex[1], hex[2], 0}, NULL, 16);
    rgb[1] = (int)strtol((char[]){hex[3], hex[4], 0}, NULL, 16);
    rgb[2] = (int)strtol((char[]){hex[5], hex[6], 0}, NULL, 16);
}

/* The 256-colour cube: 16 system colours, a 6x6x6 cube, then greys. */
int theme_color_index(const char *hex)
{
    if (hex == NULL || hex[0] != '#')
        return -1;
    int rgb[3];
    theme_color_rgb(hex, rgb);

    if (rgb[0] == rgb[1] && rgb[1] == rgb[2]) {
        int grey = (rgb[0] - 8) / 10;
        if (grey < 0)
            grey = 0;
        if (grey > 23)
            grey = 23;
        return 232 + grey;
    }
    int levels[3];
    for (int i = 0; i < 3; i++) {
        int value = rgb[i];
        levels[i] = value < 48 ? 0 : value < 115 ? 1 : (value - 35) / 40;
        if (levels[i] > 5)
            levels[i] = 5;
    }
    return 16 + 36 * levels[0] + 6 * levels[1] + levels[2];
}
