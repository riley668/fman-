#include "dialog.h"

#include "devices.h"
#include "keys.h"
#include "theme.h"
#include "util.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <time.h>

#define DIALOG_MAX_WIDTH 76

/* Draw the app behind the dialog, then a centered box. Returns the box's top-left
 * in *y / *x and its size in *h / *w. */
static void open_box(App *app, int wanted_h, int *y, int *x, int *h, int *w)
{
    Screen *screen = app->screen;
    *w = screen->width - 8;
    if (*w > DIALOG_MAX_WIDTH)
        *w = DIALOG_MAX_WIDTH;
    if (*w < 20)
        *w = screen->width;
    *h = wanted_h;
    if (*h > screen->height - 2)
        *h = screen->height - 2;
    if (*h < 3)
        *h = 3;
    *y = (screen->height - *h) / 2;
    *x = (screen->width - *w) / 2;
    app_draw(app);
    for (int row = 0; row < *h; row++) {
        screen->row_kind = BAR_NONE;
        screen_fill(screen, *y + row, *x, *w, ST_DIALOG);
    }
    screen_box(screen, *y, *x, *h, *w, ST_ACCENT);
    screen->flush(screen);
}

static void close_box(App *app)
{
    app_draw(app);
}

/* One line of the dialog's body, inside the border. */
static void body_text(App *app, int y, int x, int w, const char *text, int style)
{
    screen_text(app->screen, y, x + 2, w - 4, text, style);
}

int dialog_prompt(App *app, const char *title, const char *hint, char *buffer,
                  size_t size)
{
    if (app->headless)
        return 0; /* no keyboard to ask on */
    Screen *screen = app->screen;
    int y, x, h, w;
    open_box(app, 5, &y, &x, &h, &w);
    body_text(app, y + 1, x, w, title, ST_BOLD);
    body_text(app, y + 3, x, w, hint, ST_DIM);

    size_t cap = size - 1;
    size_t len = strlen(buffer);
    size_t cursor = len;
    for (;;) {
        /* clear the field first: a shorter value must not leave the old tail */
        for (int col = 0; col < w - 4; col++)
            screen_text(screen, y + 2, x + 2 + col, 1, " ", ST_TEXT);
        StrBuf line;
        sb_init(&line);
        sb_add(&line, "> ");
        sb_add(&line, buffer);
        body_text(app, y + 2, x, w, sb_str(&line), ST_TEXT);
        char *before = xstrndup(buffer, cursor);
        screen_cursor_to(screen, y + 2, x + 4 + utf8_width(before));
        free(before);
        screen->flush(screen);

        int key = keys_next();
        if (key == K_NONE) {
            sb_free(&line);
            continue;
        }
        sb_free(&line);
        if (key == K_ENTER)
            break;
        if (key == K_ESC) {
            screen_cursor_hide(screen);
            close_box(app);
            return 0;
        }
        if (key == K_BACKSPACE) {
            if (cursor > 0) {
                memmove(buffer + cursor - 1, buffer + cursor,
                        len - cursor + 1);
                cursor--;
                len--;
            }
        } else if (key == K_DELETE) {
            if (cursor < len) {
                memmove(buffer + cursor, buffer + cursor + 1, len - cursor);
                len--;
            }
        } else if (key == K_LEFT) {
            if (cursor > 0)
                cursor--;
        } else if (key == K_RIGHT) {
            if (cursor < len)
                cursor++;
        } else if (key == K_HOME || (key == K_CTRL_BASE + 'a')) {
            cursor = 0;
        } else if (key == K_END || (key == K_CTRL_BASE + 'e')) {
            cursor = len;
        } else if (key == K_CTRL_BASE + 'u') {
            buffer[0] = '\0';
            len = cursor = 0;
        } else if (key >= 32 && key < 256 && len < cap) {
            memmove(buffer + cursor + 1, buffer + cursor, len - cursor + 1);
            buffer[cursor] = (char)key;
            cursor++;
            len++;
        }
    }
    screen_cursor_hide(screen);
    close_box(app);
    return 1;
}

bool dialog_confirm_lines(App *app, const char *question, const char **lines,
                          size_t line_count, bool danger)
{
    if (app->headless)
        return false;
    int height = 5 + (int)line_count;
    int y, x, h, w;
    open_box(app, height, &y, &x, &h, &w);
    for (size_t i = 0; i < line_count; i++)
        body_text(app, y + 1 + (int)i, x, w, lines[i], ST_DIM);
    body_text(app, y + 1 + (int)line_count, x, w, question,
              danger ? ST_ERROR : ST_BOLD);
    body_text(app, y + 3 + (int)line_count, x, w, "[y] yes    [n] no    [Esc] cancel",
              ST_DIM);
    for (;;) {
        int key = keys_next();
        if (key == K_NONE)
            continue;
        if (key == 'y' || key == 'Y' || key == K_ENTER) {
            close_box(app);
            return true;
        }
        if (key == 'n' || key == 'N' || key == K_ESC || (key == K_CTRL_BASE + 'c')) {
            close_box(app);
            return false;
        }
    }
}

bool dialog_confirm(App *app, const char *question, bool danger)
{
    return dialog_confirm_lines(app, question, NULL, 0, danger);
}

int dialog_conflict(App *app, const char *source, const char *target)
{
    if (app->headless)
        return CONFLICT_KEEP;
    int y, x, h, w;
    open_box(app, 8, &y, &x, &h, &w);
    const char *name = strrchr(target, '/');
    name = name != NULL ? name + 1 : target;
    char *title = xasprintf("%s already exists here", name);
    body_text(app, y + 1, x, w, title, ST_ERROR);
    free(title);
    char *existing = xasprintf("existing: %s", target);
    char *incoming = xasprintf("this copy: %s", source);
    body_text(app, y + 2, x, w, existing, ST_DIM);
    body_text(app, y + 3, x, w, incoming, ST_DIM);
    body_text(app, y + 5, x, w, "[k] keep both   [r] replace   [s] skip   [Esc] stop",
              ST_TEXT);
    body_text(app, y + 6, x, w, "hold Shift on the key for every remaining item",
              ST_DIM);
    free(existing);
    free(incoming);
    for (;;) {
        int key = keys_next();
        if (key == K_NONE)
            continue;
        if (key == 'k' || key == 'K')
            return CONFLICT_KEEP;
        if (key == 'r' || key == 'R')
            return CONFLICT_REPLACE;
        if (key == 's' || key == 'S')
            return CONFLICT_SKIP;
        if (key == K_ESC || key == K_CTRL_BASE + 'c')
            return CONFLICT_CANCEL;
    }
}

static void format_clock(char *buf, size_t size, double seconds)
{
    if (seconds < 60)
        snprintf(buf, size, "%.1fs", seconds);
    else
        snprintf(buf, size, "%lld:%02lld", (long long)(seconds / 60),
                 (long long)seconds % 60);
}

static void draw_transfer(App *app, Transfer *job, double started, bool stopping)
{
    Screen *screen = app->screen;
    TransferProgress progress;
    transfer_snapshot(job, &progress);
    int y, x, h, w;
    open_box(app, 8, &y, &x, &h, &w);

    double elapsed = (double)clock() / CLOCKS_PER_SEC;
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    elapsed = (double)now.tv_sec + (double)now.tv_nsec / 1e9 - started;
    char clock_text[64];
    format_clock(clock_text, sizeof clock_text, elapsed);

    char *title = xasprintf("%s - %s  %d%%", progress.move ? "Moving" : "Copying",
                            clock_text,
                            (int)(100 * (progress.bytes_total > 0
                                             ? (double)progress.bytes_done / progress.bytes_total
                                             : progress.total > 0
                                                   ? (double)progress.index / progress.total
                                                   : 0)));
    body_text(app, y + 1, x, w, title, ST_BOLD);
    free(title);

    char *what = xasprintf("%s", progress.name[0] != '\0' ? progress.name : "working out the size...");
    body_text(app, y + 2, x, w, what, ST_DIM);
    free(what);

    int bar_width = w - 6;
    double fraction = 0.0;
    if (progress.bytes_total > 0)
        fraction = (double)progress.bytes_done / (double)progress.bytes_total;
    else if (progress.total > 0)
        fraction = (double)progress.index / (double)progress.total;
    if (fraction > 1.0)
        fraction = 1.0;
    StrBuf bar;
    sb_init(&bar);
    int filled = (int)(fraction * bar_width);
    sb_add(&bar, "[");
    for (int i = 0; i < bar_width; i++)
        sb_add(&bar, i < filled ? "#" : ".");
    sb_add(&bar, "]");
    body_text(app, y + 3, x, w, sb_str(&bar), ST_ACCENT);
    sb_free(&bar);

    char stats[160];
    if (progress.bytes_total > 0) {
        char done[32], total[32];
        human_size(progress.bytes_done, done, sizeof done);
        human_size(progress.bytes_total, total, sizeof total);
        double rate = elapsed > 0.4 ? (double)progress.bytes_done / elapsed : 0;
        char speed[48] = "";
        if (rate > 0) {
            char bytes[32];
            human_size((off_t)rate, bytes, sizeof bytes);
            snprintf(speed, sizeof speed, "   %s/s", bytes);
        }
        snprintf(stats, sizeof stats, "item %zu/%zu   %s / %s%s", progress.index,
                 progress.total, done, total, speed);
    } else {
        snprintf(stats, sizeof stats, "item %zu/%zu", progress.index, progress.total);
    }
    body_text(app, y + 4, x, w, stats, ST_DIM);
    body_text(app, y + 6, x, w,
              stopping ? "stopping after the current file..."
                       : "Esc stops after the current file",
              ST_DIM);
    screen->flush(screen);
}

void dialog_transfer(App *app, Transfer *job)
{
    if (app->headless) { /* nobody to press Esc: just wait for the job */
        while (!transfer_finished(job)) {
            const char *src = NULL, *target = NULL;
            if (transfer_question(job, &src, &target))
                transfer_answer(job, CONFLICT_KEEP);
            struct timespec pause = {0, 5 * 1000 * 1000};
            nanosleep(&pause, NULL);
        }
        return;
    }
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    double started = (double)now.tv_sec + (double)now.tv_nsec / 1e9;
    bool stopping = false;
    for (;;) {
        /* a clash first: the worker is waiting for this answer */
        const char *src = NULL, *target = NULL;
        if (transfer_question(job, &src, &target)) {
            int choice = dialog_conflict(app, src, target);
            transfer_answer(job, choice);
            if (choice == CONFLICT_CANCEL)
                stopping = true;
            continue;
        }
        if (transfer_finished(job))
            break;
        draw_transfer(app, job, started, stopping);
        int key = keys_next();
        if (key == K_ESC && !stopping) {
            transfer_cancel(job);
            stopping = true;
        }
    }
    close_box(app);
}

void dialog_help(App *app)
{
    if (app->headless)
        return;
    static const struct {
        const char *keys;
        const char *what;
    } table[] = {
        {"up / down   k / j", "move the cursor"},
        {"enter / right / l", "open a folder, or a file with the desktop app"},
        {"backspace / left / h", "go to the parent folder"},
        {"home / end", "first / last row"},
        {"pageup / pagedown", "jump a screenful"},
        {"space / click", "add the row to the selection"},
        {"ctrl+a   esc", "select all / clear the selection"},
        {".   ctrl+h", "show or hide dotfiles"},
        {"ctrl+c   ctrl+x", "copy / cut the selection"},
        {"ctrl+v", "paste here (Esc stops a running job)"},
        {"ctrl+n", "new folder"},
        {"f2", "rename"},
        {"delete", "move to the trash (asks first)"},
        {"shift+delete", "delete for good, skipping the trash"},
        {"ctrl+z", "undo the last trash / paste / rename / new folder"},
        {"f3", "preview pane"},
        {"f4", "next theme"},
        {"f5   r", "refresh"},
        {"ctrl+t / ctrl+w", "new tab / close this tab"},
        {"ctrl+pgdn / ctrl+pgup", "next / previous tab"},
        {"alt+1 ... alt+9", "jump to a tab"},
        {"alt+d", "devices: open a USB stick or phone"},
        {"ctrl+e", "eject the device this tab is on"},
        {"alt+t", "open the trash in a new tab"},
        {"ctrl+f   /", "filter this folder by name"},
        {"ctrl+s", "cycle sort: name, size, modified"},
        {"f1   ?", "this help"},
        {"ctrl+q", "quit"},
    };
    int rows = (int)(sizeof table / sizeof table[0]);
    int y, x, h, w;
    open_box(app, rows + 4, &y, &x, &h, &w);
    body_text(app, y + 1, x, w, "Keys", ST_BOLD);
    int line = y + 2;
    for (int i = 0; i < rows && line < y + h - 2; i++, line++) {
        char *text = xasprintf("%-24s %s", table[i].keys, table[i].what);
        body_text(app, line, x, w, text, ST_TEXT);
        free(text);
    }
    body_text(app, y + h - 2, x, w, "any key closes this", ST_DIM);
    for (;;) {
        if (keys_next() != K_NONE)
            break;
    }
    close_box(app);
}

/* ------------------------------------------------------------ background job
 * Mounting and ejecting talk to udisks/gvfs and can take seconds (they carry a
 * hard timeout because libmtp wedges). The work goes on a thread while this box
 * counts the time, so the window never freezes waiting for a device. */

static double monotonic_now(void)
{
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (double)now.tv_sec + (double)now.tv_nsec / 1e9;
}

typedef struct {
    void (*fn)(void *ctx);
    void *ctx;
    _Atomic bool done;
} BusyJob;

static void *busy_thread(void *arg)
{
    BusyJob *job = arg;
    job->fn(job->ctx);
    job->done = true;
    return NULL;
}

void dialog_busy(App *app, const char *title, const char *what,
                 void (*fn)(void *ctx), void *ctx)
{
    if (app->headless) {
        fn(ctx);
        return;
    }
    BusyJob job = {.fn = fn, .ctx = ctx};
    pthread_t thread;
    if (pthread_create(&thread, NULL, busy_thread, &job) != 0) {
        fn(ctx); /* no thread: at least do the work */
        return;
    }
    double started = monotonic_now();
    while (!job.done) {
        double elapsed = monotonic_now() - started;
        int y, x, h, w;
        open_box(app, 6, &y, &x, &h, &w);
        body_text(app, y + 1, x, w, title, ST_BOLD);
        if (what != NULL && what[0] != '\0')
            body_text(app, y + 2, x, w, what, ST_DIM);
        static const char spin[] = "|/-\\";
        char *line = xasprintf("%c  %.1fs", spin[(int)(elapsed * 8) % 4], elapsed);
        body_text(app, y + 3, x, w, line, ST_ACCENT);
        free(line);
        body_text(app, y + 4, x, w, "waiting for the device...", ST_DIM);
        app->screen->flush(app->screen);
        keys_next(); /* a key press is swallowed: this step cannot be cancelled */
    }
    pthread_join(thread, NULL);
    close_box(app);
}

/* ----------------------------------------------------------- the device list */

#define DEVICE_ROWS 12

static void gather_job(void *ctx)
{
    DeviceList *out = ctx;
    *out = devices_gather_fresh();
}

typedef struct {
    const char *device;
    char *path;
} MountJob;

static void mount_job(void *ctx)
{
    MountJob *job = ctx;
    char *where = NULL;
    job->path = devices_mount(job->device, &where) ? where : NULL;
}

typedef struct {
    const char *path;
    bool ok;
} EjectJob;

static void eject_job(void *ctx)
{
    EjectJob *job = ctx;
    job->ok = devices_unmount_path(job->path);
}

void dialog_devices(App *app)
{
    if (app->headless)
        return;
    DeviceList list;
    dialog_busy(app, "Scanning", "looking for sticks and phones", gather_job, &list);

    size_t top = 0, index = 0;
    bool running = true;
    while (running) {
        int y, x, h, w;
        open_box(app, DEVICE_ROWS + 4, &y, &x, &h, &w);
        body_text(app, y + 1, x, w, "Devices", ST_BOLD);
        if (list.len == 0) {
            body_text(app, y + 2, x, w, " no devices mounted right now", ST_DIM);
        }
        for (size_t row = 0; row < DEVICE_ROWS && top + row < list.len; row++) {
            const Device *device = &list.items[top + row];
            const char *where = device->path[0] != '\0'
                                    ? device->path
                                    : device->unmounted ? "not mounted - Enter mounts it"
                                                        : device->uri[0] != '\0' ? device->uri
                                                                                : "";
            char *line = xasprintf(" %s %s   %s",
                                   device->kind == DEVICE_PHONE ? "PHONE" : "  USB",
                                   device->name, where);
            bool chosen = top + row == index;
            screen_text(app->screen, y + 2 + (int)row, x + 2, w - 4, line,
                        chosen ? ST_ACCENT : ST_TEXT);
            if (chosen)
                app->screen->row_kind = BAR_NONE;
            free(line);
        }
        body_text(app, y + h - 2, x, w,
                  "Enter opens  e ejects  r rescans  Esc closes", ST_DIM);
        app->screen->flush(app->screen);

        int key = keys_next();
        if (key == K_NONE)
            continue;
        if (key == K_ESC || key == 'q')
            break;
        if ((key == 'j' || key == K_DOWN) && list.len > 0)
            index = index + 1 < list.len ? index + 1 : list.len - 1;
        else if ((key == 'k' || key == K_UP) && list.len > 0)
            index = index > 0 ? index - 1 : 0;
        else if (key == 'r') {
            devices_list_free(&list);
            dialog_busy(app, "Scanning", "looking again", gather_job, &list);
            index = top = 0;
        } else if (key == 'e' && list.len > 0) {
            Device *device = &list.items[index];
            if (device->path[0] != '\0') {
                EjectJob job = {.path = device->path};
                dialog_busy(app, "Ejecting", device->name, eject_job, &job);
                if (job.ok) {
                    devices_watch_forget(app->watcher, device->path);
                    app_close_tabs_on(app, device->path);
                    app_notice(app, "ejected %s", device->name);
                } else {
                    app_notice(app, "could not eject %s - is a file still open on it?",
                               device->name);
                }
            }
            devices_list_free(&list);
            dialog_busy(app, "Scanning", "looking again", gather_job, &list);
            index = top = 0;
        } else if (key == K_ENTER && list.len > 0) {
            Device *device = &list.items[index];
            char mounted_at[DEVICE_PATH_MAX] = "";
            if (device->path[0] == '\0' && device->device[0] != '\0') {
                MountJob job = {.device = device->device};
                dialog_busy(app, "Mounting", device->name, mount_job, &job);
                if (job.path != NULL) {
                    snprintf(mounted_at, sizeof mounted_at, "%s", job.path);
                    free(job.path);
                }
            } else {
                snprintf(mounted_at, sizeof mounted_at, "%s", device->path);
            }
            if (mounted_at[0] != '\0') {
                app_open_device_tab(app, mounted_at, device->name);
                running = false;
            } else {
                app_notice(app, "could not mount %s", device->name);
            }
        }
        if (index < top)
            top = index;
        if (index >= top + DEVICE_ROWS)
            top = index - DEVICE_ROWS + 1;
    }
    devices_list_free(&list);
    app_draw(app);
}
