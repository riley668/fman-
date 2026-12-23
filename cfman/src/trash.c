#include "trash.h"

#include "fsops.h"
#include "util.h"

#include <errno.h>
#include <pwd.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

char *trash_home(void)
{
    const char *data = getenv("XDG_DATA_HOME");
    if (data != NULL && data[0] != '\0')
        return xasprintf("%s/Trash", data);
    const char *home = getenv("HOME");
    if (home == NULL)
        home = ".";
    return xasprintf("%s/.local/share/Trash", home);
}

static bool ensure_dir(const char *path)
{
    if (mkdir(path, 0700) == 0 || errno == EEXIST)
        return true;
    return false;
}

/* percent-encode everything but unreserved characters and '/', the way the
 * spec's examples do */
static char *url_encode(const char *text)
{
    static const char *hex = "0123456789ABCDEF";
    StrBuf sb;
    sb_init(&sb);
    for (const unsigned char *p = (const unsigned char *)text; *p; p++) {
        unsigned char c = *p;
        bool keep = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                    (c >= '0' && c <= '9') || c == '/' || c == '-' || c == '_' ||
                    c == '.' || c == '~';
        if (keep) {
            sb_putc(&sb, (char)c);
        } else {
            sb_putc(&sb, '%');
            sb_putc(&sb, hex[c >> 4]);
            sb_putc(&sb, hex[c & 15]);
        }
    }
    char *out = xstrdup(sb_str(&sb));
    sb_free(&sb);
    return out;
}

static char *url_decode(const char *text)
{
    StrBuf sb;
    sb_init(&sb);
    for (const char *p = text; *p; p++) {
        if (*p == '%' && p[1] != '\0' && p[2] != '\0') {
            char pair[3] = {p[1], p[2], '\0'};
            sb_putc(&sb, (char)strtol(pair, NULL, 16));
            p += 2;
        } else {
            sb_putc(&sb, *p);
        }
    }
    char *out = xstrdup(sb_str(&sb));
    sb_free(&sb);
    return out;
}

/* Move with a cross-device fallback: `rename` fails with EXDEV when the trash
 * is on another filesystem than the item (a USB stick, a phone). */
static bool move_across(const char *from, const char *to)
{
    if (rename(from, to) == 0)
        return true;
    if (errno != EXDEV)
        return false;
    return copy_any(from, to) && remove_tree(from);
}

bool trash_move(const char *path, char **trashed, char **original)
{
    char *home = trash_home();
    char *files = xasprintf("%s/files", home);
    char *info = xasprintf("%s/info", home);
    bool ok = ensure_dir(home) && ensure_dir(files) && ensure_dir(info);
    if (!ok) {
        free(home);
        free(files);
        free(info);
        return false;
    }

    char *resolved = realpath(path, NULL);
    const char *base = strrchr(path, '/');
    base = base != NULL ? base + 1 : path;

    char *target = NULL;
    for (int n = 0;; n++) {
        char *candidate = n == 0 ? xasprintf("%s/%s", files, base)
                                 : xasprintf("%s/%s.%d", files, base, n);
        if (path_is_free(candidate)) {
            target = candidate;
            break;
        }
        free(candidate);
    }
    bool moved = move_across(path, target);
    if (moved) {
        char *encoded = url_encode(resolved != NULL ? resolved : path);
        char stamp[64];
        time_t now = time(NULL);
        struct tm tm;
        localtime_r(&now, &tm);
        strftime(stamp, sizeof stamp, "%Y-%m-%dT%H:%M:%S", &tm);
        const char *target_base = strrchr(target, '/');
        target_base = target_base != NULL ? target_base + 1 : target;
        char *info_path = xasprintf("%s/%s.trashinfo", info, target_base);
        FILE *fh = fopen(info_path, "w");
        if (fh != NULL) {
            fprintf(fh, "[Trash Info]\nPath=%s\nDeletionDate=%s\n", encoded, stamp);
            fclose(fh);
        } else {
            moved = false;
        }
        free(info_path);
        free(encoded);
    }
    if (moved) {
        if (trashed != NULL)
            *trashed = xstrdup(target);
        if (original != NULL)
            *original = xstrdup(resolved != NULL ? resolved : path);
    }
    free(resolved);
    free(target);
    free(home);
    free(files);
    free(info);
    return moved;
}

char *trash_original(const char *trashed)
{
    char *home = trash_home();
    const char *base = strrchr(trashed, '/');
    base = base != NULL ? base + 1 : trashed;
    char *info_path = xasprintf("%s/info/%s.trashinfo", home, base);
    FILE *fh = fopen(info_path, "r");
    free(info_path);
    free(home);
    if (fh == NULL)
        return NULL;
    char line[4096];
    char *original = NULL;
    while (fgets(line, sizeof line, fh) != NULL) {
        if (strncmp(line, "Path=", 5) == 0) {
            size_t n = strlen(line + 5);
            while (n > 0 && (line[5 + n - 1] == '\n' || line[5 + n - 1] == '\r'))
                line[5 + --n] = '\0';
            original = url_decode(line + 5);
            break;
        }
    }
    fclose(fh);
    return original;
}

bool trash_restore(const char *trashed, char **restored)
{
    char *original = trash_original(trashed);
    if (original == NULL)
        return false;
    char *parent = xstrdup(original);
    char *slash = strrchr(parent, '/');
    if (slash != NULL && slash != parent) {
        *slash = '\0';
        /* mkdir -p without a shell: walk the components */
        for (char *p = parent + 1; *p; p++) {
            if (*p == '/') {
                *p = '\0';
                mkdir(parent, 0755);
                *p = '/';
            }
        }
        mkdir(parent, 0755);
    }
    free(parent);

    char *target = NULL;
    const char *base = strrchr(original, '/');
    base = base != NULL ? base + 1 : original;
    char *dir = xstrdup(original);
    char *slash2 = strrchr(dir, '/');
    if (slash2 != NULL && slash2 != dir)
        *slash2 = '\0';
    int hint = 0;
    target = unique_dest(dir, base, &hint);
    free(dir);

    bool ok = move_across(trashed, target);
    if (ok) {
        char *home = trash_home();
        const char *tb = strrchr(trashed, '/');
        tb = tb != NULL ? tb + 1 : trashed;
        char *info_path = xasprintf("%s/info/%s.trashinfo", home, tb);
        unlink(info_path);
        free(info_path);
        free(home);
        if (restored != NULL)
            *restored = xstrdup(target);
    }
    free(target);
    free(original);
    return ok;
}
