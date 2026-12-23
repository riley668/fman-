/* The file list: a scrolling window over a Listing. Only the rows on screen are
 * ever formatted, so a 200k-entry folder draws as fast as a 5-entry one -- and
 * nothing is cached, so there is no stale row to invalidate when the list gets
 * narrower. */
#ifndef CFMAN_VIEW_H
#define CFMAN_VIEW_H

#include "entry.h"
#include "screen.h"
#include "util.h"

typedef struct {
    Listing *listing;
    const StrSet *selection; /* names */
    int top;                 /* first visible row */
    int index;               /* the cursor row */
} View;

void view_init(View *view);
void view_set_listing(View *view, Listing *listing, const char *focus_name, int rows);
int view_index_of(const View *view, const char *name);
int view_rows_available(int screen_height);
void view_move_to(View *view, int index);
void view_scroll(View *view, int rows);
void view_ensure_visible(View *view, int rows);

/* Draw the list into rows [y, y + rows). */
void view_draw(Screen *screen, View *view, int y, int rows);

#endif /* CFMAN_VIEW_H */
