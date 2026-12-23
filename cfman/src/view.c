#include "view.h"

#include <string.h>

#define MARKER "● "
#define NO_MARKER "  "
#define GLYPH_DIR "▸ "
#define GLYPH_LINK "⇒ "
#define GLYPH_NONE "  "

void view_init(View *view)
{
    view->listing = NULL;
    view->selection = NULL;
    view->top = 0;
    view->index = 0;
}

int view_rows_available(int screen_height)
{
    /* tabs, path bar, status line, key footer */
    int rows = screen_height - 4;
    return rows > 0 ? rows : 1;
}

int view_index_of(const View *view, const char *name)
{
    if (view->listing == NULL || name == NULL)
        return -1;
    for (size_t i = 0; i < view->listing->len; i++)
        if (strcmp(view->listing->items[i].name, name) == 0)
            return (int)i;
    return -1;
}

void view_set_listing(View *view, Listing *listing, const char *focus_name, int rows)
{
    view->listing = listing;
    size_t count = listing != NULL ? listing->len : 0;
    if (rows < 1)
        rows = 1;
    if (count == 0) {
        view->index = 0;
        view->top = 0;
        return;
    }

    int found = view_index_of(view, focus_name);
    if (found >= 0) {
        view->index = found;
    } else if (focus_name == NULL || focus_name[0] == '\0') {
        view->index = 0; /* a folder was opened: start at the top of the new list */
        view->top = 0;
        return;
    } else if ((size_t)view->index >= count) {
        view->index = (int)count - 1;
    }

    /* Coming back from a folder must leave the row you came from *in view*, with
     * the entries before it still on screen -- parking it on the first line hid
     * every name above it. */
    int limit = (int)count - rows;
    if (limit < 0)
        limit = 0;
    if (view->index < view->top || view->index >= view->top + rows) {
        view->top = view->index - rows / 2;
        if (view->top > limit)
            view->top = limit;
        if (view->top < 0)
            view->top = 0;
    }
}

void view_move_to(View *view, int index)
{
    size_t count = view->listing != NULL ? view->listing->len : 0;
    if (count == 0) {
        view->index = 0;
        return;
    }
    if (index < 0)
        index = 0;
    if ((size_t)index >= count)
        index = (int)count - 1;
    view->index = index;
}

void view_ensure_visible(View *view, int rows)
{
    if (rows < 1)
        rows = 1;
    if (view->index < view->top)
        view->top = view->index;
    else if (view->index >= view->top + rows)
        view->top = view->index - rows + 1;
    if (view->top < 0)
        view->top = 0;
}

void view_scroll(View *view, int rows)
{
    size_t count = view->listing != NULL ? view->listing->len : 0;
    int limit = (int)count - rows;
    if (limit < 0)
        limit = 0;
    view->top += rows;
    if (view->top > limit)
        view->top = limit;
    if (view->top < 0)
        view->top = 0;
}

void view_draw(Screen *screen, View *view, int y, int rows)
{
    if (view->listing == NULL)
        return;
    int width = screen->width;
    int name_width = width - 38;
    if (name_width < 14)
        name_width = 14;
    int x_name = 4;
    int x_size = x_name + name_width;
    int x_time = x_size + 1 + 9 + 2;

    size_t count = view->listing->len;
    for (int row = 0; row < rows; row++) {
        size_t index = (size_t)(view->top + row);
        int line = y + row;
        if (index >= count) {
            screen->row_kind = BAR_NONE;
            screen_fill(screen, line, 0, width, ST_TEXT);
            continue;
        }
        const Entry *entry = &view->listing->items[index];
        bool selected = view->selection != NULL && ss_has(view->selection, entry->name);
        screen->row_kind = (int)index == view->index ? BAR_CURSOR
                            : selected ? BAR_SELECTED
                                       : BAR_NONE;

        /* the whole row first, so the cursor bar spans the window */
        screen_fill(screen, line, 0, width, ST_TEXT);
        screen_text(screen, line, 0, 2, selected ? MARKER : NO_MARKER, ST_MARKER);
        screen_text(screen, line, 2, 2,
                    entry->is_dir ? GLYPH_DIR
                    : entry->is_link ? GLYPH_LINK
                                     : GLYPH_NONE,
                    ST_GLYPH);

        StrBuf name;
        sb_init(&name);
        sb_add_sanitized(&name, entry->name);
        if (entry->is_dir)
            sb_add(&name, "/");
        StrBuf padded;
        sb_init(&padded);
        sb_add_padded(&padded, sb_str(&name), name_width, true);
        screen_text(screen, line, x_name, name_width, sb_str(&padded),
                    entry->is_dir ? ST_DIR : entry->is_link ? ST_LINK
                    : entry_is_executable(entry) ? ST_EXEC
                                                 : ST_TEXT);
        sb_free(&name);
        sb_free(&padded);

        char size_text[32];
        if (entry->is_dir)
            snprintf(size_text, sizeof size_text, "%s", "-");
        else
            human_size(entry->size, size_text, sizeof size_text);
        StrBuf right;
        sb_init(&right);
        sb_printf(&right, " %9s  ", size_text);
        screen_text(screen, line, x_size, 12, sb_str(&right), ST_SIZE);
        sb_free(&right);

        char when[32];
        human_time(entry->mtime, when, sizeof when);
        screen_text(screen, line, x_time, width - x_time, when, ST_MTIME);
    }
    screen->row_kind = BAR_NONE;
}
