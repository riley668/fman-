/* A screen is anything that can show styled text at (y, x): the ncurses
 * terminal, or a plain-text buffer used by --dump and the UI tests. Everything
 * above this line is widget code that does not know a terminal exists.
 */
#ifndef CFMAN_SCREEN_H
#define CFMAN_SCREEN_H

#include <stdbool.h>
#include <stdio.h>

enum style {
    ST_TEXT = 0, /* a file name */
    ST_DIM,      /* sizes, times, hints */
    ST_BOLD,     /* titles, the selected tab */
    ST_DIR,      /* folder names */
    ST_LINK,     /* symlinks */
    ST_EXEC,     /* executables */
    ST_SIZE,
    ST_MTIME,
    ST_MARKER,   /* the selection dot */
    ST_GLYPH,    /* the leading ▸ / ⇒ */
    ST_ACCENT,   /* borders, the progress bar's filled part */
    ST_WARN,
    ST_ERROR,
    ST_BAR,      /* the bars' background */
    ST_DIALOG,   /* a dialog's own background */
    ST_STYLE_COUNT
};

enum bar_kind { BAR_NONE = 0, BAR_CURSOR, BAR_SELECTED };

typedef struct Screen Screen;
struct Screen {
    int width, height;
    int row_kind; /* the BAR_* the row being drawn belongs to */
    void *ctx;
    void (*put)(Screen *self, int y, int x, int cols, const char *utf8, int style);
    void (*bar)(Screen *self, int y, int cols, int kind);
    void (*caret)(Screen *self, int y, int x, bool visible);
    void (*clear)(Screen *self);
    void (*flush)(Screen *self);
};

/* Put the terminal caret at (y, x); `visible` false hides it. */
void screen_cursor_to(Screen *screen, int y, int x);
void screen_cursor_hide(Screen *screen);

/* Draw text at (y, x), clipped to `cols` columns and to the screen width. */
void screen_text(Screen *screen, int y, int x, int cols, const char *utf8, int style);
/* Fill a run of cells with blanks in `style`. */
void screen_fill(Screen *screen, int y, int x, int cols, int style);
/* A single-line box outline, for dialogs. */
void screen_box(Screen *screen, int y, int x, int h, int w, int style);
/* Backends. */
Screen *screen_ncurses_init(void);        /* the real terminal */
void screen_nc_done(void);
Screen *screen_dump_init(int width, int height); /* a text buffer */
void screen_dump_print(Screen *screen, FILE *out);
void screen_dump_free(Screen *screen);

/* ncurses-only helpers (screen_nc.c): the terminal is a singleton. */
void screen_nc_suspend(Screen *screen); /* release the tty (for nvim) */
void screen_nc_resume(Screen *screen);
void screen_nc_resize(Screen *screen);
void screen_nc_theme_changed(void);

/* Centered text, clipped. */
void screen_text_mid(Screen *screen, int y, int x, int cols, const char *utf8,
                     int style);

#endif /* CFMAN_SCREEN_H */
