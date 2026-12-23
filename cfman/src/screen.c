#include "screen.h"

#include "util.h"

#include <string.h>

void screen_text(Screen *screen, int y, int x, int cols, const char *utf8, int style)
{
    if (screen == NULL || screen->put == NULL)
        return;
    if (y < 0 || y >= screen->height || x >= screen->width || cols <= 0)
        return;
    int available = screen->width - x;
    if (cols > available)
        cols = available;
    screen->put(screen, y, x, cols, utf8, style);
}

void screen_fill(Screen *screen, int y, int x, int cols, int style)
{
    if (screen == NULL || screen->bar == NULL)
        return;
    if (y < 0 || y >= screen->height || x >= screen->width || cols <= 0)
        return;
    int available = screen->width - x;
    if (cols > available)
        cols = available;
    static char blanks[512];
    while (cols > 0) {
        int chunk = cols > (int)sizeof blanks - 1 ? (int)sizeof blanks - 1 : cols;
        memset(blanks, ' ', (size_t)chunk);
        blanks[chunk] = '\0';
        screen->put(screen, y, x, chunk, blanks, style);
        x += chunk;
        cols -= chunk;
    }
}

void screen_cursor_to(Screen *screen, int y, int x)
{
    if (screen != NULL && screen->caret != NULL)
        screen->caret(screen, y, x, true);
}

void screen_cursor_hide(Screen *screen)
{
    if (screen != NULL && screen->caret != NULL)
        screen->caret(screen, 0, 0, false);
}

void screen_box(Screen *screen, int y, int x, int h, int w, int style)
{
    if (h < 2 || w < 2)
        return;
    StrBuf top;
    sb_init(&top);
    sb_add(&top, "┌");
    for (int i = 0; i < w - 2; i++)
        sb_add(&top, "─");
    sb_add(&top, "┐");
    screen_text(screen, y, x, w, sb_str(&top), style);
    sb_clear(&top);
    sb_add(&top, "└");
    for (int i = 0; i < w - 2; i++)
        sb_add(&top, "─");
    sb_add(&top, "┘");
    screen_text(screen, y + h - 1, x, w, sb_str(&top), style);
    sb_free(&top);
    for (int row = 1; row < h - 1; row++) {
        screen_text(screen, y + row, x, 1, "│", style);
        screen_text(screen, y + row, x + w - 1, 1, "│", style);
    }
}

void screen_text_mid(Screen *screen, int y, int x, int cols, const char *utf8,
                     int style)
{
    int width = utf8_width(utf8);
    int pad = (cols - width) / 2;
    if (pad < 0)
        pad = 0;
    screen_text(screen, y, x + pad, cols - pad, utf8, style);
}
