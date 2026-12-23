/* The ncursesw backend: colour pairs per (bar kind, style), wide-char safe. */
#include "screen.h"

#include "theme.h"
#include "util.h"

#include <locale.h>
#include <ncurses.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    WINDOW *win;
    int attr[BAR_SELECTED + 1][ST_STYLE_COUNT];
} NcScreen;

static NcScreen nc;
static short next_pair = 1;

static void add_attrs(int kind, int style, int bold, const Theme *theme)
{
    const char *fore = theme->fore[style];
    const char *back = theme->back[style];
    if (kind == BAR_CURSOR)
        back = theme->cursor_bg != NULL ? theme->cursor_bg : back;
    else if (kind == BAR_SELECTED)
        back = theme->select_bg != NULL ? theme->select_bg : back;

    int extra = 0;
    if (kind == BAR_CURSOR && theme->cursor_bg == NULL)
        extra |= A_REVERSE; /* a theme without backgrounds still needs a bar */
    if (kind == BAR_SELECTED && theme->select_bg == NULL)
        extra |= A_BOLD;

    int fg = theme_color_index(fore);
    int bg = theme_color_index(back);
    if (fg < 0)
        fg = -1; /* the terminal's own foreground */
    if (bg < 0)
        bg = -1;
    if (COLORS < 256) {
        /* a 8/16-colour terminal: keep the attributes, drop the exact colours */
        if (fg >= 8)
            fg = fg % 8;
        if (bg >= 8)
            bg = bg % 8;
    }
    short pair = 0;
    if (fg >= 0 || bg >= 0) {
        pair = next_pair++;
        if (next_pair >= COLOR_PAIRS)
            next_pair = 1;
        init_pair(pair, (short)fg, (short)bg);
    }
    nc.attr[kind][style] = (pair ? COLOR_PAIR(pair) : 0) | (bold ? A_BOLD : 0) | extra;
}

static void nc_apply_theme(void)
{
    const Theme *theme = theme_get(theme_current());
    next_pair = 1;
    for (int style = 0; style < ST_STYLE_COUNT; style++) {
        for (int kind = BAR_NONE; kind <= BAR_SELECTED; kind++) {
            /* the bars share one pair: their own background is the point */
            add_attrs(kind, style, theme->bold[style], theme);
        }
    }
}

static void nc_put(Screen *self, int y, int x, int cols, const char *utf8, int style)
{
    NcScreen *screen = self->ctx;
    if (utf8 == NULL || cols <= 0)
        return;
    if (style < 0 || style >= ST_STYLE_COUNT)
        style = ST_TEXT;
    int used = 0;
    size_t bytes = utf8_truncate(utf8, cols, &used);
    if (bytes == 0)
        return;
    int attr = nc.attr[self->row_kind][style];
    wattrset(screen->win, attr);
    mvwaddnstr(screen->win, y, x, utf8, (int)bytes);
    wattrset(screen->win, A_NORMAL);
}

static void nc_bar(Screen *self, int y, int cols, int kind)
{
    NcScreen *screen = self->ctx;
    if (kind == BAR_CURSOR)
        wattrset(screen->win, nc.attr[BAR_CURSOR][ST_TEXT]);
    else if (kind == BAR_SELECTED)
        wattrset(screen->win, nc.attr[BAR_SELECTED][ST_TEXT]);
    else
        wattrset(screen->win, nc.attr[BAR_NONE][ST_TEXT]);
    mvwhline(screen->win, y, 0, ' ', cols);
    wattrset(screen->win, A_NORMAL);
}

static void nc_caret(Screen *self, int y, int x, bool visible)
{
    (void)self;
    curs_set(visible ? 1 : 0);
    if (visible)
        move(y, x);
}

static void nc_clear(Screen *self)
{
    NcScreen *screen = self->ctx;
    werase(screen->win);
}

static void nc_flush(Screen *self)
{
    NcScreen *screen = self->ctx;
    wnoutrefresh(screen->win);
    doupdate();
}

Screen *screen_ncurses_init(void)
{
    if (initscr() == NULL)
        return NULL;
    raw(); /* cbreak would leave IXON on: the tty eats ^q and ^s */
    noecho();
    nonl();
    keypad(stdscr, TRUE);
    timeout(50); /* the main loop polls the loader this often */
    curs_set(0);
    if (has_colors()) {
        start_color();
        use_default_colors();
    }
    nc.win = stdscr;
    nc_apply_theme();

    Screen *screen = xcalloc(1, sizeof *screen);
    screen->ctx = &nc;
    screen->put = nc_put;
    screen->bar = nc_bar;
    screen->caret = nc_caret;
    screen->clear = nc_clear;
    screen->flush = nc_flush;
    screen->width = COLS;
    screen->height = LINES;
    return screen;
}

void screen_nc_suspend(Screen *screen)
{
    (void)screen;
    def_prog_mode();
    endwin();
}

void screen_nc_resume(Screen *screen)
{
    reset_prog_mode();
    refresh();
    (void)screen;
}

void screen_nc_resize(Screen *screen)
{
    endwin();
    refresh();
    nc.win = stdscr;
    screen->width = COLS;
    screen->height = LINES;
}

void screen_nc_theme_changed(void)
{
    nc_apply_theme();
}

void screen_nc_done(void)
{
    endwin();
}
