/* cfman -- a file manager for the terminal, in C.
 *
 *   cfman [PATH] [-t THEME]
 *   cfman --dump[=WxH] [--keys jjj] [PATH]    one frame as text, no terminal
 */
#include "app.h"
#include "devices.h"
#include "keys.h"
#include "screen.h"
#include "theme.h"
#include "util.h"

#include <locale.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static Screen *app_screen;

static void on_signal(int signum)
{
    (void)signum;
    if (app_screen != NULL) {
        screen_nc_done();
    }
    _exit(0);
}

static void usage(void)
{
    puts("usage: cfman [PATH] [-t THEME]\n"
         "\n"
         "  -t, --theme NAME   carl (default), osaka-jade, plain\n"
         "  --dump[=WxH]       draw one frame as plain text and exit\n"
         "  --keys KEYS        feed keys before --dump (j k h l etc.)\n"
         "  F4 cycles themes inside the app, F1 shows every key.");
}

int main(int argc, char **argv)
{
    setlocale(LC_ALL, "");
    const char *start = NULL;
    const char *theme_name = NULL;
    const char *keys = NULL;
    bool dump = false;
    int dump_width = 100, dump_height = 30;

    for (int i = 1; i < argc; i++) {
        const char *arg = argv[i];
        if (strcmp(arg, "--") == 0)
            continue;
        if (strcmp(arg, "-h") == 0 || strcmp(arg, "--help") == 0) {
            usage();
            return 0;
        }
        if ((strcmp(arg, "-t") == 0 || strcmp(arg, "--theme") == 0) && i + 1 < argc) {
            theme_name = argv[++i];
            continue;
        }
        if (strncmp(arg, "--theme=", 8) == 0) {
            theme_name = arg + 8;
            continue;
        }
        if (strcmp(arg, "--dump") == 0) {
            dump = true;
            continue;
        }
        if (strncmp(arg, "--dump=", 7) == 0) {
            dump = true;
            if (sscanf(arg + 7, "%dx%d", &dump_width, &dump_height) != 2) {
                dump_width = 100;
                dump_height = 30;
            }
            continue;
        }
        if (strncmp(arg, "--keys=", 7) == 0) {
            keys = arg + 7;
            continue;
        }
        start = arg;
    }

    /* a path copied out of a file manager or a browser arrives as file:///... */
    char *start_path = start != NULL ? path_from_uri(start) : NULL;

    int theme = theme_find(theme_name);
    if (theme < 0)
        theme = 0;

    if (dump) {
        /* headless: the same drawing code, into a text buffer */
        Screen *screen = screen_dump_init(dump_width, dump_height);
        App *app = app_create(screen, start_path, theme);
        app->headless = true;
        /* a --dump frame is one shot: no background poller, no subprocesses */
        devices_watch_stop(app->watcher);
        app->watcher = NULL;
        app->show_preview = getenv("CFMAN_PREVIEW") != NULL;
        app->show_hidden = getenv("CFMAN_HIDDEN") != NULL;
        app_reload(app, NULL);
        app_settle(app, 2000); /* wait for the folder, not for a guessed delay */
        if (keys != NULL) {
            for (const char *k = keys; *k; k++) {
                unsigned char code = (unsigned char)*k;
                int key = code < 32 ? (int)(K_CTRL_BASE + 'a' + code - 1) : (int)code;
                if (code == ' ') /* a literal space would end a shell argument */
                    key = ' ';
                app_feed_key(app, key);
                app_settle(app, 2000);
            }
        }
        app_draw(app);
        screen_dump_print(screen, stdout);
        app_free(app);
        free(start_path);
        screen_dump_free(screen);
        return 0;
    }

    app_screen = screen_ncurses_init();
    if (app_screen == NULL) {
        fputs("cfman: cannot open the terminal\n", stderr);
        return 1;
    }
    keys_setup();
    signal(SIGINT, on_signal);
    signal(SIGTERM, on_signal);
    signal(SIGHUP, on_signal);

    App *app = app_create(app_screen, start_path, theme);
    app_run(app);
    app_free(app);
    free(start_path);
    screen_nc_done();
    app_screen = NULL;
    return 0;
}
