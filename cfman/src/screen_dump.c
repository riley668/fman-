/* A Screen that keeps the frame in memory: used by --dump and by the UI tests,
 * so the layout can be checked without a terminal.
 *
 * Each row is an array of cells, one per column, each holding up to 4 bytes of
 * UTF-8. A glyph therefore occupies its columns without disturbing its
 * neighbours, which is what makes box drawing and the ▸ / ● markers line up. */
#include "screen.h"

#include "util.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CELL_BYTES 5

typedef struct {
    char *cells; /* height * width * CELL_BYTES */
    int width, height;
} DumpScreen;

static char *cell_at(DumpScreen *dump, int y, int x)
{
    return dump->cells + (((size_t)y * (size_t)dump->width + (size_t)x) * CELL_BYTES);
}

static void put_cell(DumpScreen *dump, int y, int x, const char *bytes, size_t n)
{
    char *cell = cell_at(dump, y, x);
    memset(cell, 0, CELL_BYTES);
    memcpy(cell, bytes, n < CELL_BYTES ? n : CELL_BYTES - 1);
}

static void dump_put(Screen *self, int y, int x, int cols, const char *utf8, int style)
{
    (void)style;
    DumpScreen *dump = self->ctx;
    if (y < 0 || y >= dump->height || x < 0 || x >= dump->width)
        return;
    int used = 0;
    size_t bytes = utf8_truncate(utf8, cols, &used);
    int column = x;
    for (size_t offset = 0; offset < bytes && column < dump->width;) {
        size_t n = 1;
        unsigned char lead = (unsigned char)utf8[offset];
        if (lead >= 0xf0)
            n = 4;
        else if (lead >= 0xe0)
            n = 3;
        else if (lead >= 0xc0)
            n = 2;
        if (offset + n > bytes)
            n = bytes - offset;
        char glyph[CELL_BYTES] = {0};
        memcpy(glyph, utf8 + offset, n);
        int width = utf8_width(glyph);
        if (width < 1)
            width = 1;
        if (column + width > dump->width)
            break;
        put_cell(dump, y, column, glyph, n);
        /* a wide glyph owns the cells after it */
        for (int i = 1; i < width; i++)
            put_cell(dump, y, column + i, " ", 1);
        column += width;
        offset += n;
    }
}

static void dump_bar(Screen *self, int y, int cols, int kind)
{
    (void)kind;
    DumpScreen *dump = self->ctx;
    if (y < 0 || y >= dump->height)
        return;
    for (int x = 0; x < cols && x < dump->width; x++)
        put_cell(dump, y, x, " ", 1);
}

static void dump_clear(Screen *self)
{
    DumpScreen *dump = self->ctx;
    for (int y = 0; y < dump->height; y++)
        for (int x = 0; x < dump->width; x++)
            put_cell(dump, y, x, " ", 1);
}

static void dump_flush(Screen *self)
{
    (void)self;
}

static void dump_caret(Screen *self, int y, int x, bool visible)
{
    (void)self;
    (void)y;
    (void)x;
    (void)visible;
}

Screen *screen_dump_init(int width, int height)
{
    Screen *screen = xcalloc(1, sizeof *screen);
    DumpScreen *dump = xcalloc(1, sizeof *dump);
    dump->width = width > 0 ? width : 100;
    dump->height = height > 0 ? height : 30;
    dump->cells = xcalloc((size_t)dump->width * (size_t)dump->height, CELL_BYTES);
    screen->ctx = dump;
    screen->width = dump->width;
    screen->height = dump->height;
    screen->put = dump_put;
    screen->bar = dump_bar;
    screen->caret = dump_caret;
    screen->clear = dump_clear;
    screen->flush = dump_flush;
    dump_clear(screen);
    return screen;
}

void screen_dump_print(Screen *screen, FILE *out)
{
    DumpScreen *dump = screen->ctx;
    for (int y = 0; y < dump->height; y++) {
        for (int x = 0; x < dump->width; x++) {
            const char *cell = cell_at(dump, y, x);
            fputs(cell[0] != '\0' ? cell : " ", out);
        }
        fputc('\n', out);
    }
}

void screen_dump_free(Screen *screen)
{
    DumpScreen *dump = screen->ctx;
    free(dump->cells);
    free(dump);
    free(screen);
}
