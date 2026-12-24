#include "app.h"

#include "clipboard.h"
#include "dialog.h"
#include "keys.h"
#include "theme.h"
#include "trash.h"

#include <errno.h>
#include <fcntl.h>
#include <pwd.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static void new_tab(App *app, const char *path, const char *label);
static bool eject_device(App *app, const Device *device);
static void do_eject(App *app);
static void app_take_devices(App *app);
static size_t devices_in_use(App *app, Device *out, size_t max);
static bool path_inside(const char *path, const char *root);

#define PREVIEW_WIDTH 44
#define NOTICE_SECONDS 4.0

/* flavours of markdown that open in nvim rather than the desktop viewer */
static const char *const NVIM_SUFFIXES[] = {".md", ".markdown", ".mdown", ".mkd",
                                            ".mdx", ".rst", ".org"};

/* --------------------------------------------------------------------- tabs */

static void tab_init(Tab *tab, const char *path)
{
    memset(tab, 0, sizeof *tab);
    tab->path = xstrdup(path);
    tab->sort = SORT_NAME;
    ss_init(&tab->selection);
}

static void tab_free(Tab *tab)
{
    free(tab->path);
    free(tab->filter);
    free(tab->cursor);
    ss_free(&tab->selection);
}

const Tab *app_tab(const App *app)
{
    return &app->tabs[app->active];
}

Listing *app_entries(App *app)
{
    return app->entries;
}

const Entry *app_current(App *app)
{
    if (app->entries == NULL || app->entries->len == 0)
        return NULL;
    int index = app->view.index;
    if (index < 0 || (size_t)index >= app->entries->len)
        return NULL;
    return &app->entries->items[index];
}

static char *current_path(App *app)
{
    const Entry *entry = app_current(app);
    if (entry == NULL)
        return NULL;
    return entry_path(app->entries, entry);
}

/* Full paths of the selection, or of the cursor row when nothing is selected. */
static char **target_paths(App *app, size_t *count)
{
    Tab *tab = &app->tabs[app->active];
    *count = 0;
    if (tab->selection.len > 0 && app->entries != NULL) {
        char **paths = xmalloc(tab->selection.len * sizeof *paths);
        for (size_t i = 0; i < app->entries->len; i++) {
            const Entry *entry = &app->entries->items[i];
            if (ss_has(&tab->selection, entry->name))
                paths[(*count)++] = entry_path(app->entries, entry);
        }
        return paths;
    }
    char *path = current_path(app);
    if (path == NULL)
        return NULL;
    char **paths = xmalloc(sizeof *paths);
    paths[0] = path;
    *count = 1;
    return paths;
}

static void free_paths(char **paths, size_t count)
{
    for (size_t i = 0; i < count; i++)
        free(paths[i]);
    free(paths);
}

/* ------------------------------------------------------------------- notice */

void app_notice(App *app, const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(app->notice, sizeof app->notice, fmt, ap);
    va_end(ap);
    struct timespec now;
    clock_gettime(CLOCK_REALTIME, &now);
    app->notice_until = (double)now.tv_sec + (double)now.tv_nsec / 1e9 + NOTICE_SECONDS;
}

/* ------------------------------------------------------------- the loader */

static void *loader_main(void *arg)
{
    App *app = arg;
    for (;;) {
        pthread_mutex_lock(&app->lock);
        while (!app->req_pending && !app->loader_stop)
            pthread_cond_wait(&app->work, &app->lock);
        if (app->loader_stop) {
            pthread_mutex_unlock(&app->lock);
            break;
        }
        char *path = app->req_path;
        char *filter = app->req_filter;
        bool hidden = app->req_hidden;
        int sort = app->req_sort;
        unsigned gen = app->req_gen;
        app->req_path = NULL;
        app->req_filter = NULL;
        app->req_pending = false;
        pthread_mutex_unlock(&app->lock);

        ListOpts opts = {.show_hidden = hidden, .sort = sort, .filter = filter};
        Listing *listing = listing_read(path != NULL ? path : ".", &opts);

        pthread_mutex_lock(&app->lock);
        listing_free(app->loaded); /* an older, never-shown result */
        app->loaded = listing;
        app->loaded_gen = gen;
        pthread_mutex_unlock(&app->lock);

        free(path);
        free(filter);
    }
    return NULL;
}

static void app_start_loader(App *app)
{
    pthread_mutex_init(&app->lock, NULL);
    pthread_cond_init(&app->work, NULL);
    app->loader_started = pthread_create(&app->loader, NULL, loader_main, app) == 0;
}

void app_reload(App *app, const char *focus_name)
{
    Tab *tab = &app->tabs[app->active];
    if (focus_name != NULL) {
        free(tab->cursor);
        tab->cursor = xstrdup(focus_name);
    }
    pthread_mutex_lock(&app->lock);
    free(app->req_path);
    free(app->req_filter);
    app->req_path = xstrdup(tab->path);
    app->req_filter = tab->filter != NULL ? xstrdup(tab->filter) : NULL;
    app->req_sort = tab->sort;
    app->req_hidden = app->show_hidden;
    app->req_gen = ++app->want_gen;
    app->req_pending = true;
    pthread_cond_signal(&app->work);
    pthread_mutex_unlock(&app->lock);
}

/* Keep the selection to what still exists (a refresh should not keep ghosts). */
static void prune_selection(App *app)
{
    Tab *tab = &app->tabs[app->active];
    if (tab->selection.len == 0 || app->entries == NULL)
        return;
    StrSet kept;
    ss_init(&kept);
    for (size_t i = 0; i < app->entries->len; i++) {
        const char *name = app->entries->items[i].name;
        if (ss_has(&tab->selection, name))
            ss_add(&kept, name);
    }
    ss_free(&tab->selection);
    tab->selection = kept;
}

static void app_take_listing(App *app)
{
    Listing *fresh = NULL;
    pthread_mutex_lock(&app->lock);
    if (app->loaded != NULL) {
        if (app->loaded_gen == app->want_gen) {
            fresh = app->loaded;
            app->loaded = NULL;
        } else {
            listing_free(app->loaded); /* superseded by a newer request */
            app->loaded = NULL;
        }
    }
    pthread_mutex_unlock(&app->lock);
    if (fresh == NULL)
        return;

    Tab *tab = &app->tabs[app->active];
    if (fresh->error != 0 && strcmp(fresh->folder, tab->path) == 0) {
        /* the folder we were showing is gone */
        const char *home = getenv("HOME");
        free(tab->path);
        tab->path = xstrdup(home != NULL ? home : "/");
        listing_free(fresh);
        app_notice(app, "that folder is gone - back to home");
        app_reload(app, NULL);
        return;
    }
    listing_free(app->entries);
    app->entries = fresh;
    app->entries_gen = app->want_gen;
    view_set_listing(&app->view, fresh, tab->cursor,
                     view_rows_available(app->screen->height));
    view_ensure_visible(&app->view, view_rows_available(app->screen->height));
    prune_selection(app);
}

/* ------------------------------------------------------------------ opening */

static bool has_suffix(const char *name, const char *const *suffixes, size_t count)
{
    const char *dot = strrchr(name, '.');
    if (dot == NULL)
        return false;
    for (size_t i = 0; i < count; i++)
        if (strcasecmp(dot, suffixes[i]) == 0)
            return true;
    return false;
}

/* Hand a file to the desktop. One child, one opener: the fallback happens inside
 * that child after a failed exec, so a working xdg-open cannot also be followed by
 * `gio open` -- which is how one file opened two windows. */
static bool open_with_default(const char *path)
{
    pid_t pid = fork();
    if (pid == 0) {
        /* never inherit the tty: a terminal opener would eat our keys */
        int null_fd = open("/dev/null", O_RDWR);
        if (null_fd >= 0) {
            dup2(null_fd, STDIN_FILENO);
            dup2(null_fd, STDOUT_FILENO);
            dup2(null_fd, STDERR_FILENO);
            if (null_fd > STDERR_FILENO)
                close(null_fd);
        }
        setsid();
        execlp("xdg-open", "xdg-open", path, (char *)NULL);
        execlp("gio", "gio", "open", path, (char *)NULL);
        _exit(127);
    }
    return pid > 0;
}

static void open_in_nvim(App *app, const char *path)
{
    if (!have_program("nvim")) {
        app_notice(app, "nvim is not installed");
        return;
    }
    screen_nc_suspend(app->screen);
    pid_t pid = fork();
    if (pid == 0) {
        execlp("nvim", "nvim", path, (char *)NULL);
        _exit(127);
    }
    if (pid > 0)
        waitpid(pid, NULL, 0);
    screen_nc_resume(app->screen);
}

static void do_open(App *app)
{
    const Entry *entry = app_current(app);
    if (entry == NULL)
        return;
    if (entry->is_dir) {
        Tab *tab = &app->tabs[app->active];
        char *path = current_path(app);
        free(tab->path);
        tab->path = path;
        free(tab->filter);
        tab->filter = NULL;
        ss_clear(&tab->selection);
        app_reload(app, ""); /* empty: the new folder starts at its first row */
        return;
    }
    char *path = current_path(app);
    if (has_suffix(entry->name, NVIM_SUFFIXES, ARRAY_LEN(NVIM_SUFFIXES)))
        open_in_nvim(app, path);
    else
        open_with_default(path);
    free(path);
}

static void do_parent(App *app)
{
    Tab *tab = &app->tabs[app->active];
    char *copy = xstrdup(tab->path);
    char *slash = strrchr(copy, '/');
    if (slash == NULL || slash == copy)
        free(copy);
    else {
        *slash = '\0';
        const char *leave = strrchr(tab->path, '/');
        leave = leave != NULL ? leave + 1 : tab->path;
        free(tab->path);
        tab->path = copy;
        ss_clear(&tab->selection);
        app_reload(app, leave);
    }
    return;
}

/* --------------------------------------------------------------- undo stack */

static void push_undo(App *app, Undo undo)
{
    if (app->undo_count == app->undo_cap) {
        app->undo_cap = app->undo_cap ? app->undo_cap * 2 : 16;
        app->undo = xrealloc(app->undo, app->undo_cap * sizeof *app->undo);
    }
    app->undo[app->undo_count++] = undo;
    if (app->undo_count > 50) {
        free(app->undo[0].label);
        free(app->undo[0].from);
        free(app->undo[0].to);
        memmove(app->undo, app->undo + 1, (app->undo_count - 1) * sizeof *app->undo);
        app->undo_count--;
    }
}

static void set_selection_empty(App *app)
{
    ss_clear(&app->tabs[app->active].selection);
}

/* ----------------------------------------------------------------- creation */

static char *pretty_path(const char *path)
{
    const char *home = getenv("HOME");
    if (home != NULL) {
        size_t n = strlen(home);
        if (strncmp(path, home, n) == 0) {
            if (path[n] == '\0')
                return xstrdup("~");
            if (path[n] == '/')
                return xasprintf("~%s", path + n);
        }
    }
    return xstrdup(path);
}

App *app_create(Screen *screen, const char *start_path, int theme)
{
    App *app = xcalloc(1, sizeof *app);
    app->screen = screen;
    app->running = true;
    app->show_preview = false;
    theme_select(theme);
    view_init(&app->view);

    char *resolved = realpath(start_path != NULL ? start_path : ".", NULL);
    struct stat st;
    if (resolved == NULL || stat(resolved, &st) != 0 || !S_ISDIR(st.st_mode)) {
        free(resolved);
        const char *home = getenv("HOME");
        resolved = xstrdup(home != NULL ? home : "/");
        if (start_path != NULL)
            snprintf(app->boot_notice, sizeof app->boot_notice,
                     "no such folder: %s", start_path);
    }
    app->tabs = xcalloc(1, sizeof *app->tabs);
    app->tab_count = 1;
    app->active = 0;
    tab_init(&app->tabs[0], resolved);
    free(resolved);

    app_start_loader(app);
    app_reload(app, NULL);
    app->watcher = devices_watch_start();
    return app;
}

void app_free(App *app)
{
    if (app == NULL)
        return;
    pthread_mutex_lock(&app->lock);
    app->loader_stop = true;
    pthread_cond_signal(&app->work);
    pthread_mutex_unlock(&app->lock);
    if (app->loader_started)
        pthread_join(app->loader, NULL);
    devices_watch_stop(app->watcher);
    for (size_t i = 0; i < app->tab_count; i++)
        tab_free(&app->tabs[i]);
    free(app->tabs);
    listing_free(app->entries);
    listing_free(app->loaded);
    free(app->req_path);
    free(app->req_filter);
    preview_free(&app->preview);
    free(app->preview_path);
    for (size_t i = 0; i < app->clip_count; i++)
        free(app->clip[i]);
    free(app->clip);
    for (size_t i = 0; i < app->undo_count; i++) {
        free(app->undo[i].label);
        free(app->undo[i].from);
        free(app->undo[i].to);
        for (size_t j = 0; j < app->undo[i].count; j++)
            free(app->undo[i].paths[j]);
        free(app->undo[i].paths);
        for (size_t j = 0; j < app->undo[i].count; j++)
            free(app->undo[i].sources ? app->undo[i].sources[j] : NULL);
        free(app->undo[i].sources);
    }
    free(app->undo);
    free(app);
}

/* ------------------------------------------------------------------ drawing */

static void draw_tabs(App *app, int y)
{
    Screen *screen = app->screen;
    StrBuf line;
    sb_init(&line);
    for (size_t i = 0; i < app->tab_count; i++) {
        char *shown = xstrdup(app->tabs[i].label[0] != '\0' ? app->tabs[i].label
                                                           : app->tabs[i].path);
        sb_printf(&line, " %zu %s ", i + 1, shown);
        free(shown);
    }
    screen->row_kind = BAR_NONE;
    screen_fill(screen, y, 0, screen->width, ST_DIM);
    screen_text(screen, y, 0, screen->width, sb_str(&line), ST_BOLD);
    sb_free(&line);
}

static void draw_pathbar(App *app, int y)
{
    Screen *screen = app->screen;
    const Tab *tab = app_tab(app);
    char *pretty = pretty_path(tab->path);
    StrBuf line;
    sb_init(&line);
    sb_printf(&line, " %s", pretty);
    if (tab->label[0] != '\0')
        sb_printf(&line, "  [%s]", tab->label);
    {
        size_t count = app->entries != NULL ? app->entries->len : 0;
        sb_printf(&line, "  ·  %zu item%s", count, count == 1 ? "" : "s");
    }
    if (tab->selection.len > 0)
        sb_printf(&line, "  ·  %zu selected", tab->selection.len);
    if (app->clip_count > 0)
        sb_printf(&line, "  ·  clipboard: %zu %s", app->clip_count,
                  app->clip_mode == 'x' ? "cut" : "copied");
    if (tab->filter != NULL)
        sb_printf(&line, "  ·  filter: %s", tab->filter);
    if (tab->sort != SORT_NAME)
        sb_printf(&line, "  ·  sort: %s", SORT_LABEL[tab->sort]);
    free(pretty);

    screen->row_kind = BAR_NONE;
    screen_fill(screen, y, 0, screen->width, ST_ACCENT);
    screen_text(screen, y, 0, screen->width, sb_str(&line), ST_BOLD);
    sb_free(&line);
}

static void app_preview_update(App *app, int rows)
{
    if (!app->show_preview)
        return;
    const Entry *entry = app_current(app);
    if (entry == NULL) {
        if (app->preview_path != NULL) {
            free(app->preview_path);
            app->preview_path = NULL;
            preview_free(&app->preview);
        }
        return;
    }
    char *path = current_path(app);
    int width = PREVIEW_WIDTH;
    if (app->preview_path != NULL && strcmp(app->preview_path, path) == 0 &&
        app->preview_mtime == entry->mtime && app->preview_width == width) {
        free(path);
        return; /* same row as last time: no second read */
    }
    free(app->preview_path);
    free(path);
    app->preview_path = current_path(app);
    app->preview_mtime = entry->mtime;
    app->preview_width = width;
    preview_free(&app->preview);
    preview_build(app->preview_path, width, &app->preview);
    (void)rows;
}

static void draw_preview(App *app, int y, int rows)
{
    Screen *screen = app->screen;
    if (screen->width < PREVIEW_WIDTH + 30)
        return;
    int x = screen->width - PREVIEW_WIDTH;
    for (int row = 0; row < rows; row++) {
        screen->row_kind = BAR_NONE;
        screen_fill(screen, y + row, x, PREVIEW_WIDTH, ST_TEXT);
    }
    int limit = rows < (int)app->preview.len ? rows : (int)app->preview.len;
    for (int row = 0; row < limit; row++) {
        const PreviewLine *line = &app->preview.lines[row];
        int style = ST_TEXT;
        switch (line->style) {
        case PREVIEW_DIM: style = ST_DIM; break;
        case PREVIEW_BOLD: style = ST_BOLD; break;
        case PREVIEW_ACCENT: style = ST_ACCENT; break;
        case PREVIEW_LINK: style = ST_LINK; break;
        case PREVIEW_WARN: style = ST_WARN; break;
        case PREVIEW_ERROR: style = ST_ERROR; break;
        default: style = ST_TEXT; break;
        }
        screen_text(screen, y + row, x, PREVIEW_WIDTH, line->text, style);
    }
}

static void draw_status(App *app, int y)
{
    Screen *screen = app->screen;
    StrBuf line;
    sb_init(&line);
    const Entry *entry = app_current(app);
    if (entry == NULL)
        sb_add(&line, app->tabs[app->active].filter != NULL
                          ? " no match for filter"
                          : " empty folder");
    else {
        sb_add(&line, " ");
        sb_add_sanitized(&line, entry->name);
        sb_printf(&line, "  ·  %s",
                  entry->is_dir ? "folder" : entry->is_link ? "link" : "file");
        if (!entry->is_dir) {
            char size[32];
            human_size(entry->size, size, sizeof size);
            sb_printf(&line, "  ·  %s", size);
        }
        char when[32];
        human_time(entry->mtime, when, sizeof when);
        sb_printf(&line, "  ·  modified %s   [%d/%zu]", when, app->view.index + 1,
                  app->entries != NULL ? app->entries->len : 0);
    }
    struct timespec now;
    clock_gettime(CLOCK_REALTIME, &now);
    double stamp = (double)now.tv_sec + (double)now.tv_nsec / 1e9;
    bool showing_notice = app->notice[0] != '\0' && stamp < app->notice_until;
    if (!showing_notice && app->boot_notice[0] != '\0') {
        snprintf(app->notice, sizeof app->notice, "%s", app->boot_notice);
        app->notice_until = stamp + NOTICE_SECONDS * 2;
        app->boot_notice[0] = '\0';
        showing_notice = true;
    }

    screen->row_kind = BAR_NONE;
    screen_fill(screen, y, 0, screen->width, ST_DIM);
    if (!showing_notice) {
        screen_text(screen, y, 0, screen->width, sb_str(&line), ST_TEXT);
    } else {
        /* a notice is showing: shorten the cursor line to the name and the
           position so the notice never lands on top of it */
        StrBuf shortline;
        sb_init(&shortline);
        if (entry == NULL) {
            sb_add(&shortline, " ");
        } else {
            sb_add(&shortline, " ");
            sb_add_sanitized(&shortline, entry->name);
            sb_printf(&shortline, "   [%d/%zu]", app->view.index + 1,
                      app->entries != NULL ? app->entries->len : 0);
        }
        int nw = utf8_width(app->notice);
        int col = screen->width - nw - 1;
        if (col < 12)
            col = 12;
        if (col > screen->width)
            col = screen->width;
        screen_text(screen, y, 0, col, sb_str(&shortline), ST_DIM);
        screen_text(screen, y, col, screen->width - col, app->notice, ST_WARN);
        sb_free(&shortline);
    }
    sb_free(&line);
}

static void draw_footer(App *app, int y)
{
    static const struct {
        const char *key;
        const char *what;
    } hints[] = {
        {"F1", "Help"},      {"^c", "Copy"},    {"^x", "Cut"},      {"^v", "Paste"},
        {"F2", "Rename"},    {"F3", "Preview"}, {"F4", "Theme"},    {"F5", "Refresh"},
        {"Del", "Trash"},    {"^z", "Undo"},    {"^e", "Eject"},    {"^q", "Quit"},
    };
    Screen *screen = app->screen;
    StrBuf line;
    sb_init(&line);
    for (size_t i = 0; i < ARRAY_LEN(hints); i++) {
        StrBuf piece;
        sb_init(&piece);
        sb_printf(&piece, " %s %s", hints[i].key, hints[i].what);
        if (utf8_width(sb_str(&line)) + utf8_width(sb_str(&piece)) > screen->width)
            break;
        sb_add(&line, sb_str(&piece));
        sb_free(&piece);
    }
    screen->row_kind = BAR_NONE;
    screen_fill(screen, y, 0, screen->width, ST_DIM);
    screen_text(screen, y, 0, screen->width, sb_str(&line), ST_DIM);
    sb_free(&line);
}

void app_draw(App *app)
{
    Screen *screen = app->screen;
    if (screen == NULL)
        return;
    int body_rows = view_rows_available(screen->height);
    screen->row_kind = BAR_NONE;
    screen->clear(screen);
    app_preview_update(app, body_rows);
    draw_tabs(app, 0);
    draw_pathbar(app, 1);
    view_ensure_visible(&app->view, body_rows);
    /* the list needs the tab's selection set to mark the selected rows */
    app->view.selection = &app->tabs[app->active].selection;
    view_draw(screen, &app->view, 2, body_rows);
    if (app->show_preview)
        draw_preview(app, 2, body_rows);
    draw_status(app, screen->height - 2);
    draw_footer(app, screen->height - 1);
    screen->flush(screen);
}

void app_draw_now(App *app)
{
    app_draw(app);
}

/* ------------------------------------------------------------------ actions */

static void do_toggle_select(App *app)
{
    const Entry *entry = app_current(app);
    if (entry == NULL)
        return;
    Tab *tab = &app->tabs[app->active];
    if (ss_has(&tab->selection, entry->name))
        ss_del(&tab->selection, entry->name);
    else
        ss_add(&tab->selection, entry->name);
    view_move_to(&app->view, app->view.index + 1);
}

static void do_select_all(App *app)
{
    Tab *tab = &app->tabs[app->active];
    if (app->entries == NULL)
        return;
    for (size_t i = 0; i < app->entries->len; i++)
        ss_add(&tab->selection, app->entries->items[i].name);
}

static void do_copy_or_cut(App *app, int mode)
{
    size_t count = 0;
    char **paths = target_paths(app, &count);
    if (paths == NULL || count == 0) {
        free(paths);
        return;
    }
    for (size_t i = 0; i < app->clip_count; i++)
        free(app->clip[i]);
    free(app->clip);
    app->clip = paths;
    app->clip_count = count;
    app->clip_mode = mode;
    /* also put the real files on the desktop clipboard, so a paste in Nautilus /
     * Files / a chat window works with them too */
    bool desktop = clipboard_copy_files(paths, count);
    app_notice(app, "%s %zu item%s%s", mode == 'x' ? "cut" : "copied", count,
               count == 1 ? "" : "s",
               desktop ? " (also on the desktop clipboard)" : "");
    set_selection_empty(app);
}

static void push_paste_undo(App *app, Transfer *job, bool move)
{
    size_t count = transfer_done_count(job);
    if (count == 0)
        return;
    Undo undo;
    memset(&undo, 0, sizeof undo);
    undo.kind = UNDO_PASTE;
    undo.move = move;
    undo.count = count;
    undo.paths = xmalloc(count * sizeof *undo.paths);
    undo.sources = xmalloc(count * sizeof *undo.sources);
    for (size_t i = 0; i < count; i++) {
        undo.paths[i] = xstrdup(transfer_target(job, i));
        undo.sources[i] = xstrdup(transfer_source(job, i));
    }
    undo.label = xasprintf("%s %zu item%s", move ? "move" : "copy", count,
                           count == 1 ? "" : "s");
    push_undo(app, undo);
}

static void do_paste(App *app)
{
    if (app->clip_count == 0) {
        app_notice(app, "clipboard is empty");
        return;
    }
    Tab *tab = &app->tabs[app->active];
    char **srcs = xmalloc(app->clip_count * sizeof *srcs);
    for (size_t i = 0; i < app->clip_count; i++)
        srcs[i] = xstrdup(app->clip[i]);
    bool move = app->clip_mode == 'x';
    Transfer *job = transfer_start(srcs, app->clip_count, tab->path, move, CONFLICT_NONE);
    free(srcs);
    dialog_transfer(app, job);

    size_t done = transfer_done_count(job);
    const char *focus = done > 0 ? transfer_last_name(job) : NULL;
    if (move && done > 0) {
        /* whatever really left the cut list stops being on it */
        size_t kept = 0;
        for (size_t i = 0; i < app->clip_count; i++) {
            struct stat st;
            if (lstat(app->clip[i], &st) == 0)
                app->clip[kept++] = app->clip[i];
            else
                free(app->clip[i]);
        }
        app->clip_count = kept;
        if (kept == 0) {
            free(app->clip);
            app->clip = NULL;
            app->clip_mode = 0;
        }
    }
    if (done > 0) {
        char focus_copy[256] = {0};
        if (focus != NULL)
            snprintf(focus_copy, sizeof focus_copy, "%s", focus);
        app_notice(app, "%s %zu item%s in", move ? "moved" : "copied", done,
                   done == 1 ? "" : "s");
        push_paste_undo(app, job, move);
        if (transfer_failed_count(job) > 0)
            app_notice(app, "%s %zu item%s, %zu failed: %s",
                       move ? "moved" : "copied", done, done == 1 ? "" : "s",
                       transfer_failed_count(job), transfer_error(job, 0));
        app_reload(app, focus_copy[0] != '\0' ? focus_copy : NULL);
    } else {
        app_reload(app, NULL);
    }
    if (transfer_failed_count(job) > 0 && done == 0)
        app_notice(app, "nothing was %s: %s", move ? "moved" : "copied",
                   transfer_error(job, 0));
    transfer_free(job);
}

static void do_trash(App *app)
{
    size_t count = 0;
    char **paths = target_paths(app, &count);
    if (paths == NULL || count == 0) {
        free(paths);
        return;
    }
    char question[256];
    snprintf(question, sizeof question, "Move %zu item%s to the trash?",
             count, count == 1 ? "" : "s");
    if (!dialog_confirm(app, question, false)) {
        free_paths(paths, count);
        return;
    }
    Undo undo;
    memset(&undo, 0, sizeof undo);
    undo.kind = UNDO_TRASH;
    undo.paths = xmalloc(count * sizeof *undo.paths);
    for (size_t i = 0; i < count; i++) {
        char *trashed = NULL, *original = NULL;
        if (trash_move(paths[i], &trashed, &original)) {
            undo.paths[undo.count++] = trashed;
            free(original);
        } else {
            app_notice(app, "could not trash %s", paths[i]);
        }
    }
    if (undo.count > 0) {
        undo.label = xasprintf("trash %zu item%s", undo.count, undo.count == 1 ? "" : "s");
        push_undo(app, undo);
        app_notice(app, "trashed %zu item%s - ctrl+z restores", undo.count,
                   undo.count == 1 ? "" : "s");
    } else {
        free(undo.paths);
    }
    set_selection_empty(app);
    free_paths(paths, count);
    app_reload(app, NULL);
}

static void do_delete_permanent(App *app)
{
    size_t count = 0;
    char **paths = target_paths(app, &count);
    if (paths == NULL || count == 0) {
        free(paths);
        return;
    }
    char question[256];
    snprintf(question, sizeof question,
             "Delete %zu item%s for good? This skips the trash.", count,
             count == 1 ? "" : "s");
    if (!dialog_confirm(app, question, true)) {
        free_paths(paths, count);
        return;
    }
    size_t removed = 0;
    char *error = NULL;
    delete_paths(paths, count, &removed, &error);
    if (error != NULL) {
        app_notice(app, "deleted %zu, failed: %s", removed, error);
        free(error);
    } else {
        app_notice(app, "deleted %zu item%s", removed, removed == 1 ? "" : "s");
    }
    set_selection_empty(app);
    free_paths(paths, count);
    app_reload(app, NULL);
}

static void do_rename(App *app)
{
    const Entry *entry = app_current(app);
    if (entry == NULL)
        return;
    char buffer[1024];
    snprintf(buffer, sizeof buffer, "%s", entry->name);
    if (!dialog_prompt(app, "Rename", "Enter to confirm, Esc to cancel", buffer,
                       sizeof buffer))
        return;
    if (buffer[0] == '\0' || strchr(buffer, '/') != NULL) {
        app_notice(app, "that name is not allowed");
        return;
    }
    char *from = current_path(app);
    char *to = xasprintf("%s/%s", app->tabs[app->active].path, buffer);
    if (rename(from, to) == 0) {
        Undo undo;
        memset(&undo, 0, sizeof undo);
        undo.kind = UNDO_RENAME;
        undo.from = xstrdup(to);
        undo.to = xstrdup(from);
        undo.label = xasprintf("rename to %s", buffer);
        push_undo(app, undo);
        app_notice(app, "renamed to %s", buffer);
        app_reload(app, buffer);
    } else {
        app_notice(app, "rename failed: %s", strerror(errno));
    }
    free(from);
    free(to);
}

static void do_new_folder(App *app)
{
    char buffer[512];
    snprintf(buffer, sizeof buffer, "untitled folder");
    if (!dialog_prompt(app, "New folder", "Enter to create, Esc to cancel", buffer,
                       sizeof buffer))
        return;
    if (buffer[0] == '\0' || strchr(buffer, '/') != NULL) {
        app_notice(app, "that name is not allowed");
        return;
    }
    char *path = xasprintf("%s/%s", app->tabs[app->active].path, buffer);
    if (mkdir(path, 0777) == 0) {
        Undo undo;
        memset(&undo, 0, sizeof undo);
        undo.kind = UNDO_MKDIR;
        undo.from = xstrdup(path);
        undo.label = xasprintf("new folder %s", buffer);
        push_undo(app, undo);
        app_notice(app, "created %s", buffer);
        app_reload(app, buffer);
    } else {
        app_notice(app, "could not create folder: %s", strerror(errno));
    }
    free(path);
}

static void do_filter(App *app)
{
    Tab *tab = &app->tabs[app->active];
    char buffer[256];
    snprintf(buffer, sizeof buffer, "%s", tab->filter != NULL ? tab->filter : "");
    if (!dialog_prompt(app, "Filter by name", "empty clears it", buffer, sizeof buffer))
        return;
    free(tab->filter);
    tab->filter = buffer[0] != '\0' ? xstrdup(buffer) : NULL;
    app_reload(app, NULL);
}

static void do_undo(App *app)
{
    if (app->undo_count == 0) {
        app_notice(app, "nothing to undo");
        return;
    }
    Undo undo = app->undo[--app->undo_count];
    switch (undo.kind) {
    case UNDO_TRASH: {
        size_t restored = 0;
        for (size_t i = 0; i < undo.count; i++) {
            char *back = NULL;
            if (trash_restore(undo.paths[i], &back)) {
                restored++;
                free(back);
            }
        }
        app_notice(app, "restored %zu item%s", restored, restored == 1 ? "" : "s");
        break;
    }
    case UNDO_PASTE:
        for (size_t i = 0; i < undo.count; i++) {
            if (undo.move)
                rename(undo.paths[i], undo.sources[i]);
            else
                remove_tree(undo.paths[i]);
        }
        app_notice(app, "undid %s", undo.label != NULL ? undo.label : "the paste");
        break;
    case UNDO_RENAME:
        if (rename(undo.from, undo.to) == 0)
            app_notice(app, "renamed back");
        else
            app_notice(app, "undo rename failed");
        break;
    case UNDO_MKDIR:
        if (rmdir(undo.from) == 0)
            app_notice(app, "removed the new folder");
        else
            app_notice(app, "that folder is no longer empty");
        break;
    }
    if (undo.kind == UNDO_TRASH || undo.kind == UNDO_PASTE)
        for (size_t i = 0; i < undo.count; i++)
            free(undo.paths[i]);
    free(undo.paths);
    free(undo.sources);
    free(undo.label);
    free(undo.from);
    free(undo.to);
    app_reload(app, NULL);
}

/* --------------------------------------------------------------------- tabs */

static void new_tab(App *app, const char *path, const char *label)
{
    app->tabs = xrealloc(app->tabs, (app->tab_count + 1) * sizeof *app->tabs);
    Tab *tab = &app->tabs[app->tab_count++];
    tab_init(tab, path);
    if (label != NULL)
        snprintf(tab->label, sizeof tab->label, "%s", label);
    app->active = app->tab_count - 1;
    app_reload(app, NULL);
}

static void close_tab(App *app)
{
    /* a tab on a stick closes only once the stick is safely unmounted */
    Device device;
    if (app_device_for_path(app, app->tabs[app->active].path, &device) &&
        device.path[0] != '\0' && path_inside(app->tabs[app->active].path, device.path)) {
        if (!eject_device(app, &device))
            return; /* still mounted, still busy: keep the tab */
        return;     /* eject_device already dropped the tabs that lived on it */
    }
    if (app->tab_count == 1) {
        app->running = false;
        return;
    }
    tab_free(&app->tabs[app->active]);
    memmove(&app->tabs[app->active], &app->tabs[app->active + 1],
            (app->tab_count - app->active - 1) * sizeof *app->tabs);
    app->tab_count--;
    if (app->active >= app->tab_count)
        app->active = app->tab_count - 1;
    app_reload(app, NULL);
}

static void switch_tab(App *app, size_t index)
{
    if (index >= app->tab_count || index == app->active)
        return;
    /* remember where the cursor was, so coming back lands on the same file */
    const Entry *entry = app_current(app);
    if (entry != NULL) {
        free(app->tabs[app->active].cursor);
        app->tabs[app->active].cursor = xstrdup(entry->name);
    }
    app->active = index;
    app_reload(app, app->tabs[app->active].cursor);
}

/* --------------------------------------------------------------- key router */

static void handle_key(App *app, int key)
{
    int rows = view_rows_available(app->screen->height);
    Tab *tab = &app->tabs[app->active];
    switch (key) {
    case 'j': case K_DOWN:
        view_move_to(&app->view, app->view.index + 1);
        break;
    case 'k': case K_UP:
        view_move_to(&app->view, app->view.index - 1);
        break;
    case K_PGDN:
        view_move_to(&app->view, app->view.index + rows - 1);
        break;
    case K_PGUP:
        view_move_to(&app->view, app->view.index - (rows - 1));
        break;
    case K_HOME:
        view_move_to(&app->view, 0);
        break;
    case K_END:
        view_move_to(&app->view, (int)app->entries->len - 1);
        break;
    case 'l': case K_RIGHT:
        do_open(app);
        break;
    case 'h': case K_LEFT:
        do_parent(app);
        break;
    case K_ENTER:
        do_open(app);
        break;
    case ' ':
        do_toggle_select(app);
        break;
    case 'v': {
        const Entry *entry = app_current(app);
        if (entry != NULL && !entry->is_dir) {
            char *path = current_path(app);
            open_in_nvim(app, path);
            free(path);
            app_reload(app, entry->name);
        }
        break;
    }
    case K_CTRL_BASE + 'a':
        do_select_all(app);
        break;
    case K_ESC:
        set_selection_empty(app);
        break;
    case '.':
    case K_CTRL_BASE + 'h':
        app->show_hidden = !app->show_hidden;
        app_notice(app, app->show_hidden ? "showing dotfiles" : "hiding dotfiles");
        app_reload(app, NULL);
        break;
    case K_CTRL_BASE + 'c':
        do_copy_or_cut(app, 'c');
        break;
    case K_CTRL_BASE + 'x':
        do_copy_or_cut(app, 'x');
        break;
    case K_CTRL_BASE + 'v':
        do_paste(app);
        break;
    case K_CTRL_BASE + 'n':
        do_new_folder(app);
        break;
    case K_F2:
        do_rename(app);
        break;
    case K_F3:
        app->show_preview = !app->show_preview;
        app_notice(app, app->show_preview ? "preview on" : "preview off");
        break;
    case K_F4: {
        int next = (theme_current() + 1) % theme_count();
        theme_select(next);
        screen_nc_theme_changed();
        app_notice(app, "theme: %s", theme_get(next)->name);
        break;
    }
    case K_F5:
    case 'r':
        app_reload(app, NULL);
        break;
    case K_F1:
    case '?':
        dialog_help(app);
        break;
    case K_DELETE:
        do_trash(app);
        break;
    case K_SDEL:
        do_delete_permanent(app);
        break;
    case K_CTRL_BASE + 'z':
        do_undo(app);
        break;
    case K_CTRL_BASE + 't':
        new_tab(app, tab->path, NULL);
        break;
    case K_CTRL_BASE + 'w':
        close_tab(app);
        break;
    case K_CTRL_BASE + 'f':
    case '/':
        do_filter(app);
        break;
    case K_CTRL_BASE + 's':
        tab->sort = (tab->sort + 1) % SORT_COUNT;
        app_notice(app, "sorted by %s", SORT_LABEL[tab->sort]);
        app_reload(app, NULL);
        break;
    case K_CTRL_BASE + 'e':
        do_eject(app);
        break;
    case K_CTRL_BASE + 'q': {
        /* walk away with a stick still mounted and buffered writes are lost: ask
         * every device that still has a tab to unmount, and stay if one refuses */
        Device in_use[8];
        size_t count = devices_in_use(app, in_use, ARRAY_LEN(in_use));
        bool quit = true;
        for (size_t i = 0; i < count; i++)
            if (!eject_device(app, &in_use[i]))
                quit = false;
        if (quit)
            app->running = false;
        break;
    }
    case K_TABNEXT:
        if (app->tab_count > 1)
            switch_tab(app, (app->active + 1) % app->tab_count);
        break;
    case K_TABPREV:
        if (app->tab_count > 1)
            switch_tab(app, (app->active + app->tab_count - 1) % app->tab_count);
        break;
    case K_TAB:
        do_toggle_select(app);
        break;
    case K_MOUSE_DOWN:
        view_scroll(&app->view, 3);
        view_move_to(&app->view, app->view.index + 3);
        break;
    case K_MOUSE_UP:
        view_scroll(&app->view, -3);
        view_move_to(&app->view, app->view.index - 3);
        break;
    case K_CLICK:
    case K_DCLICK: {
        int row = keys_click_y() - 2;
        if (row >= 0 && row < rows) {
            view_move_to(&app->view, app->view.top + row);
            if (key == K_DCLICK)
                do_open(app);
        }
        break;
    }
    case K_RESIZE:
        screen_nc_resize(app->screen);
        break;
    default:
        if (key == K_ALT_BASE + 'd')
            dialog_devices(app);
        else if (key == K_ALT_BASE + 't') {
            char *home = trash_home();
            char *trash = xasprintf("%s/files", home);
            free(home);
            mkdir(trash, 0700);
            new_tab(app, trash, "trash");
            app_notice(app, "trash - delete things here to empty them for good");
            free(trash);
        } else if (key >= K_ALT_BASE + '1' && key <= K_ALT_BASE + '9')
            switch_tab(app, (size_t)(key - K_ALT_BASE - '1'));
        else if (key >= K_CTRL_BASE + 'd' && key <= K_CTRL_BASE + 'd')
            switch_tab(app, (app->active + 1) % app->tab_count);
        break;
    }
    view_ensure_visible(&app->view, rows);
}

int app_run(App *app)
{
    while (app->running) {
        app_take_listing(app);
        app_take_devices(app);
        app_draw(app);
        int key = keys_next();
        if (key == K_NONE)
            continue;
        handle_key(app, key);
    }
    return 0;
}

/* ------------------------------------------------------------------ headless */

void app_pump(App *app)
{
    app_take_listing(app);
}

bool app_settled(App *app)
{
    pthread_mutex_lock(&app->lock);
    bool pending = app->req_pending || app->entries_gen != app->want_gen;
    pthread_mutex_unlock(&app->lock);
    return !pending;
}

bool app_settle(App *app, int timeout_ms)
{
    for (int waited = 0; waited < timeout_ms; waited += 5) {
        app_pump(app);
        if (app_settled(app))
            return true;
        struct timespec pause = {0, 5 * 1000 * 1000};
        nanosleep(&pause, NULL);
    }
    return false;
}

void app_feed_key(App *app, int key)
{
    handle_key(app, key);
}

/* ------------------------------------------------------------------ devices */

/* /a/usb10 must not count as inside /a/usb1 */
static bool path_inside(const char *path, const char *root)
{
    if (path == NULL || root == NULL || root[0] == '\0')
        return false;
    size_t n = strlen(root);
    if (strncmp(path, root, n) != 0)
        return false;
    return path[n] == '\0' || path[n] == '/' || root[n - 1] == '/';
}

static bool tab_on_path(App *app, const char *path)
{
    for (size_t i = 0; i < app->tab_count; i++)
        if (strcmp(app->tabs[i].path, path) == 0)
            return true;
    return false;
}

void app_open_device_tab(App *app, const char *path, const char *label)
{
    if (path == NULL || path[0] == '\0')
        return;
    struct stat st;
    if (stat(path, &st) != 0 || !S_ISDIR(st.st_mode))
        return;
    if (tab_on_path(app, path)) {
        app_notice(app, "%s is already open", label != NULL ? label : path);
        return;
    }
    new_tab(app, path, label);
    app_notice(app, "%s opened in a new tab", label != NULL ? label : path);
}

void app_close_tabs_on(App *app, const char *path)
{
    for (size_t i = 0; i < app->tab_count;) {
        if (!path_inside(app->tabs[i].path, path)) {
            i++;
            continue;
        }
        tab_free(&app->tabs[i]);
        memmove(&app->tabs[i], &app->tabs[i + 1],
                (app->tab_count - i - 1) * sizeof *app->tabs);
        app->tab_count--;
        if (app->active > i || app->active >= app->tab_count)
            app->active = app->active > 0 ? app->active - 1 : 0;
    }
    if (app->tab_count == 0) {
        const char *home = getenv("HOME");
        app->tabs = xrealloc(app->tabs, sizeof *app->tabs);
        app->tab_count = 1;
        tab_init(&app->tabs[0], home != NULL ? home : "/");
        app->active = 0;
    }
    if (app->active >= app->tab_count)
        app->active = app->tab_count - 1;
    app_reload(app, app->tabs[app->active].cursor);
}

bool app_device_for_path(App *app, const char *path, Device *out)
{
    if (app->watcher != NULL) {
        const DeviceList *snapshot = devices_watch_snapshot(app->watcher);
        if (snapshot != NULL) {
            for (size_t i = 0; i < snapshot->len; i++) {
                if (snapshot->items[i].path[0] != '\0' &&
                    path_inside(path, snapshot->items[i].path)) {
                    if (out != NULL)
                        *out = snapshot->items[i];
                    return true;
                }
            }
            return false;
        }
    }
    /* nothing has been polled yet: ask the machine once */
    DeviceList list = devices_gather_fresh();
    bool found = false;
    for (size_t i = 0; i < list.len; i++) {
        if (list.items[i].path[0] != '\0' && path_inside(path, list.items[i].path)) {
            if (out != NULL)
                *out = list.items[i];
            found = true;
            break;
        }
    }
    devices_list_free(&list);
    return found;
}

/* Tabs that are open on removable devices, one entry per device. */
static size_t devices_in_use(App *app, Device *out, size_t max)
{
    size_t count = 0;
    const DeviceList *snapshot =
        app->watcher != NULL ? devices_watch_snapshot(app->watcher) : NULL;
    if (snapshot == NULL)
        return 0;
    for (size_t i = 0; i < snapshot->len && count < max; i++) {
        const Device *device = &snapshot->items[i];
        if (device->path[0] == '\0')
            continue;
        bool used = false;
        for (size_t t = 0; t < app->tab_count; t++)
            if (path_inside(app->tabs[t].path, device->path))
                used = true;
        if (used)
            out[count++] = *device;
    }
    return count;
}

typedef struct {
    const char *path;
    bool ok;
} UnmountCtx;

static void unmount_job(void *ctx)
{
    UnmountCtx *job = ctx;
    job->ok = devices_unmount_path(job->path);
}

/* Unmount one device; returns false (and says why) when it refuses. */
static bool eject_device(App *app, const Device *device)
{
    if (device->path[0] == '\0')
        return true;
    UnmountCtx job = {.path = device->path};
    dialog_busy(app, "Ejecting", device->name, unmount_job, &job);
    if (!job.ok) {
        app_notice(app, "could not eject %s - is a file still open on it?",
                   device->name);
        return false;
    }
    devices_watch_forget(app->watcher, device->path);
    app_close_tabs_on(app, device->path);
    app_notice(app, "ejected %s", device->name);
    return true;
}

static void do_eject(App *app)
{
    Device device;
    if (!app_device_for_path(app, app->tabs[app->active].path, &device)) {
        app_notice(app, "this tab is not on a removable device");
        return;
    }
    eject_device(app, &device);
}

/* A device the watcher mounted or a phone that appeared: open it in a tab. */
static void app_take_devices(App *app)
{
    if (app->watcher == NULL)
        return;
    size_t count = 0;
    Device *fresh = devices_take_new(app->watcher, &count);
    for (size_t i = 0; i < count; i++)
        app_open_device_tab(app, fresh[i].path, fresh[i].name);
    free(fresh);
}
