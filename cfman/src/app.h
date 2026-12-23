/* Application state and the main loop: tabs, actions, the loader thread. */
#ifndef CFMAN_APP_H
#define CFMAN_APP_H

#include <pthread.h>

#include "devices.h"
#include "entry.h"
#include "fsops.h"
#include "preview.h"
#include "screen.h"
#include "util.h"
#include "view.h"

#define TAB_LABEL_MAX 40

typedef struct {
    char *path;
    char *filter;
    char *cursor; /* name to focus after a reload */
    int sort;
    StrSet selection;
    char label[TAB_LABEL_MAX];
} Tab;

typedef enum { UNDO_TRASH, UNDO_PASTE, UNDO_RENAME, UNDO_MKDIR } UndoKind;

typedef struct {
    UndoKind kind;
    char *label;
    char **paths;
    size_t count;
    char **sources; /* UNDO_PASTE: where the items came from */
    bool move;
    char *from, *to; /* UNDO_RENAME */
} Undo;

typedef struct App App;

struct App {
    Screen *screen;

    Tab *tabs;
    size_t tab_count, active;

    Listing *entries;
    View view;
    bool show_hidden;
    bool show_preview;
    bool running;
    bool headless; /* --dump: no terminal, so no modal loops */
    DevWatcher *watcher;

    char **clip;
    size_t clip_count;
    int clip_mode; /* 0 none, 'c' copy, 'x' cut */

    Undo *undo;
    size_t undo_count, undo_cap;

    char notice[160];
    char boot_notice[160]; /* shown once, when the start path was not there */
    double notice_until;

    /* the preview cache: rebuilding one entry per keypress is the only I/O the
     * UI thread still does, so never do it twice for the same row */
    char *preview_path;
    time_t preview_mtime;
    int preview_width;
    Preview preview;

    /* listing loader: one scan at a time, newest request wins */
    pthread_t loader;
    pthread_mutex_t lock;
    pthread_cond_t work;
    bool loader_started, loader_stop;
    char *req_path, *req_filter;
    int req_sort;
    bool req_hidden;
    unsigned req_gen;
    bool req_pending;
    Listing *loaded;
    unsigned loaded_gen;
    unsigned want_gen;
    unsigned entries_gen;
};

App *app_create(Screen *screen, const char *start_path, int theme);
void app_free(App *app);
int app_run(App *app);
void app_draw(App *app);
/* headless helpers: pump the loader, feed a key, wait for the folder to land */
void app_pump(App *app);
void app_feed_key(App *app, int key);
bool app_settled(App *app);
bool app_settle(App *app, int timeout_ms);
void app_reload(App *app, const char *focus_name);
void app_notice(App *app, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
const Tab *app_tab(const App *app);
Listing *app_entries(App *app);
const Entry *app_current(App *app);
/* Open a tab for a device path (the devices screen and the watcher use it). */
void app_open_device_tab(App *app, const char *path, const char *label);
/* Drop every tab sitting on `path` (after an eject). */
void app_close_tabs_on(App *app, const char *path);
/* Find the removable device a path lives on, or false. */
bool app_device_for_path(App *app, const char *path, Device *out);

/* Dialogs (dialog.c) reach back into the app through these. */
void app_draw_now(App *app);

#endif /* CFMAN_APP_H */
