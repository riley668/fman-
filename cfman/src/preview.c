#include "preview.h"

#include "entry.h"
#include "util.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define TEXT_LIMIT 8192
#define MAX_LINES 200
#define COUNT_CAP 500 /* a keystroke must not walk a 500k-entry folder */

static void add_line(Preview *preview, const char *text, int style)
{
    if (preview->len == preview->cap) {
        preview->cap = preview->cap ? preview->cap * 2 : 32;
        preview->lines = xrealloc(preview->lines,
                                  preview->cap * sizeof *preview->lines);
    }
    preview->lines[preview->len].text = xstrdup(text);
    preview->lines[preview->len].style = style;
    preview->len++;
}

/* PNG/JPEG/GIF/WebP header sniffer: dimensions without a decoder. */
static bool image_size(int fd, int *width, int *height, const char **kind)
{
    unsigned char head[32];
    if (lseek(fd, 0, SEEK_SET) < 0)
        return false;
    ssize_t got = read(fd, head, sizeof head);
    if (got < 12)
        return false;

    if (got >= 24 && memcmp(head, "\x89PNG\r\n\x1a\n", 8) == 0) {
        *width = (head[16] << 24) | (head[17] << 16) | (head[18] << 8) | head[19];
        *height = (head[20] << 24) | (head[21] << 16) | (head[22] << 8) | head[23];
        *kind = "PNG";
        return true;
    }
    if (memcmp(head, "GIF8", 4) == 0) {
        *width = head[6] | (head[7] << 8);
        *height = head[8] | (head[9] << 8);
        *kind = "GIF";
        return true;
    }
    if (got >= 30 && memcmp(head, "RIFF", 4) == 0 && memcmp(head + 8, "WEBP", 4) == 0) {
        if (memcmp(head + 12, "VP8X", 4) == 0) {
            *width = 1 + (head[24] | (head[25] << 8) | (head[26] << 16));
            *height = 1 + (head[27] | (head[28] << 8) | (head[29] << 16));
        } else {
            *width = (head[26] | (head[27] << 8)) & 0x3fff;
            *height = (head[28] | (head[29] << 8)) & 0x3fff;
        }
        *kind = "WebP";
        return true;
    }
    if (head[0] == 0xff && head[1] == 0xd8) {
        /* walk the JPEG segments looking for a start-of-frame */
        if (lseek(fd, 2, SEEK_SET) < 0)
            return false;
        for (int guard = 0; guard < 512; guard++) {
            unsigned char marker[2];
            if (read(fd, marker, 2) != 2 || marker[0] != 0xff)
                return false;
            unsigned char code = marker[1];
            if (code >= 0xc0 && code <= 0xcf && code != 0xc4 && code != 0xc8 &&
                code != 0xcc) {
                unsigned char frame[5];
                if (read(fd, frame, 5) != 5)
                    return false;
                *height = (frame[1] << 8) | frame[2];
                *width = (frame[3] << 8) | frame[4];
                *kind = "JPEG";
                return true;
            }
            unsigned char length[2];
            if (read(fd, length, 2) != 2)
                return false;
            int skip = ((length[0] << 8) | length[1]) - 2;
            if (skip < 0 || lseek(fd, skip, SEEK_CUR) < 0)
                return false;
        }
        return false;
    }
    return false;
}

static int count_entries(const char *path)
{
    DIR *dir = opendir(path);
    if (dir == NULL)
        return -1;
    int count = 0;
    struct dirent *de;
    while ((de = readdir(dir)) != NULL) {
        if (strcmp(de->d_name, ".") == 0 || strcmp(de->d_name, "..") == 0)
            continue;
        if (++count >= COUNT_CAP)
            break;
    }
    closedir(dir);
    return count;
}

void preview_build(const char *path, int width, Preview *out)
{
    out->lines = NULL;
    out->len = out->cap = 0;

    struct stat st;
    if (lstat(path, &st) != 0) {
        add_line(out, strerror(errno), PREVIEW_ERROR);
        return;
    }
    const char *base = strrchr(path, '/');
    base = base != NULL ? base + 1 : path;
    StrBuf title;
    sb_init(&title);
    sb_add_sanitized(&title, base);
    add_line(out, sb_str(&title), PREVIEW_BOLD);
    sb_free(&title);
    add_line(out, "", PREVIEW_NORMAL);

    char buf[128];
    if (S_ISDIR(st.st_mode)) {
        int count = count_entries(path);
        if (count < 0)
            add_line(out, "unreadable folder", PREVIEW_DIM);
        else if (count >= COUNT_CAP)
            add_line(out, "500+ entries", PREVIEW_DIM);
        else {
            snprintf(buf, sizeof buf, "%d entries", count);
            add_line(out, buf, PREVIEW_DIM);
        }
    } else {
        human_size(st.st_size, buf, sizeof buf);
        add_line(out, buf, PREVIEW_DIM);
    }

    human_time(st.st_mtime, buf, sizeof buf);
    {
        char line[160];
        snprintf(line, sizeof line, "modified %s", buf);
        add_line(out, line, PREVIEW_DIM);
    }
    {
        char perms[16];
        snprintf(perms, sizeof perms, "%s", "");
        unsigned mode = (unsigned)st.st_mode;
        char flags[11] = "----------";
        flags[0] = S_ISDIR(mode) ? 'd' : S_ISLNK(mode) ? 'l' : S_ISFIFO(mode) ? 'p'
                 : S_ISSOCK(mode) ? 's' : S_ISCHR(mode) ? 'c' : S_ISBLK(mode) ? 'b' : '-';
        static const char *const rwx[] = {"---", "--x", "-w-", "-wx",
                                          "r--", "r-x", "rw-", "rwx"};
        for (int i = 0; i < 3; i++) {
            const char *bits = rwx[(mode >> (6 - 3 * i)) & 7];
            memcpy(flags + 1 + i * 3, bits, 3);
        }
        if (mode & 04000)
            flags[3] = flags[3] == 'x' ? 's' : 'S';
        if (mode & 02000)
            flags[6] = flags[6] == 'x' ? 's' : 'S';
        if (mode & 01000)
            flags[9] = flags[9] == 'x' ? 't' : 'T';
        add_line(out, flags, PREVIEW_DIM);
        (void)perms;
    }

    if (S_ISLNK(st.st_mode)) {
        char target[4096];
        ssize_t n = readlink(path, target, sizeof target - 1);
        if (n > 0) {
            target[n] = '\0';
            char *line = xasprintf("→ %s", target);
            add_line(out, line, PREVIEW_LINK);
            free(line);
        }
    }

    if (S_ISDIR(st.st_mode))
        return;

    int fd = open(path, O_RDONLY);
    if (fd < 0)
        return;
    int width_px = 0, height_px = 0;
    const char *kind = NULL;
    if (S_ISREG(st.st_mode) && image_size(fd, &width_px, &height_px, &kind)) {
        char *line = xasprintf("%s %d×%d px", kind, width_px, height_px);
        add_line(out, "", PREVIEW_NORMAL);
        add_line(out, line, PREVIEW_ACCENT);
        free(line);
        close(fd);
        return;
    }

    if (lseek(fd, 0, SEEK_SET) < 0) {
        close(fd);
        return;
    }
    char *head = xmalloc(TEXT_LIMIT + 1);
    ssize_t got = read(fd, head, TEXT_LIMIT);
    close(fd);
    if (got < 0)
        got = 0;
    head[got] = '\0';
    if (memchr(head, '\0', (size_t)got) != NULL) {
        add_line(out, "", PREVIEW_NORMAL);
        add_line(out, "binary file", PREVIEW_WARN);
        free(head);
        return;
    }

    add_line(out, "", PREVIEW_NORMAL);
    int inner = width > 2 ? width - 2 : width;
    int lines = 0;
    char *cursor = head;
    while (*cursor != '\0' && lines < MAX_LINES) {
        char *nl = strchr(cursor, '\n');
        size_t len = nl != NULL ? (size_t)(nl - cursor) : strlen(cursor);
        while (len > 0 && cursor[len - 1] == '\r')
            len--;
        if (len == 0) {
            add_line(out, "", PREVIEW_NORMAL);
        } else {
            /* tabs to spaces, then cut to the pane's width */
            StrBuf sb;
            sb_init(&sb);
            for (size_t i = 0; i < len; i++) {
                if (cursor[i] == '\t')
                    sb_add(&sb, "    ");
                else
                    sb_putc(&sb, cursor[i]);
            }
            int used = 0;
            size_t keep = utf8_truncate(sb_str(&sb), inner, &used);
            char *line = xstrndup(sb_str(&sb), keep);
            StrBuf safe;
            sb_init(&safe);
            sb_add_sanitized(&safe, line);
            add_line(out, sb_str(&safe), PREVIEW_NORMAL);
            sb_free(&safe);
            free(line);
            sb_free(&sb);
        }
        lines++;
        if (nl == NULL)
            break;
        cursor = nl + 1;
    }
    if (lines == 0)
        add_line(out, "empty file", PREVIEW_DIM);
    free(head);
}

void preview_free(Preview *preview)
{
    for (size_t i = 0; i < preview->len; i++)
        free(preview->lines[i].text);
    free(preview->lines);
    preview->lines = NULL;
    preview->len = preview->cap = 0;
}
