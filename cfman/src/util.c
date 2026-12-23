#include "util.h"

#include <stdarg.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>
#include <unistd.h>

/* ---------------------------------------------------------------- allocation */

static void oom(void)
{
    fputs("cfman: out of memory\n", stderr);
    exit(1);
}

void *xmalloc(size_t n)
{
    void *p = malloc(n ? n : 1);
    if (p == NULL)
        oom();
    return p;
}

void *xrealloc(void *p, size_t n)
{
    void *q = realloc(p, n ? n : 1);
    if (q == NULL)
        oom();
    return q;
}

void *xcalloc(size_t n, size_t size)
{
    void *p = calloc(n ? n : 1, size ? size : 1);
    if (p == NULL)
        oom();
    return p;
}

char *xstrdup(const char *s)
{
    if (s == NULL)
        return NULL;
    size_t n = strlen(s) + 1;
    char *p = xmalloc(n);
    memcpy(p, s, n);
    return p;
}

char *xstrndup(const char *s, size_t n)
{
    char *p = xmalloc(n + 1);
    memcpy(p, s, n);
    p[n] = '\0';
    return p;
}

char *xasprintf(const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(NULL, 0, fmt, ap);
    va_end(ap);
    if (n < 0)
        oom();
    char *out = xmalloc((size_t)n + 1);
    va_start(ap, fmt);
    vsnprintf(out, (size_t)n + 1, fmt, ap);
    va_end(ap);
    return out;
}

void *grow_array(void *items, size_t *cap, size_t need, size_t elem)
{
    if (need <= *cap)
        return items;
    size_t newcap = *cap ? *cap : 8;
    while (newcap < need)
        newcap *= 2;
    void *grown = xrealloc(items, newcap * elem);
    *cap = newcap;
    return grown;
}

/* ------------------------------------------------------------------ StrBuf */

void sb_init(StrBuf *sb)
{
    sb->buf = NULL;
    sb->len = sb->cap = 0;
}

void sb_free(StrBuf *sb)
{
    free(sb->buf);
    sb_init(sb);
}

void sb_clear(StrBuf *sb)
{
    sb->len = 0;
    if (sb->buf)
        sb->buf[0] = '\0';
}

static void sb_reserve(StrBuf *sb, size_t extra)
{
    if (sb->len + extra + 1 <= sb->cap)
        return;
    size_t cap = sb->cap ? sb->cap : 64;
    while (cap < sb->len + extra + 1)
        cap *= 2;
    sb->buf = xrealloc(sb->buf, cap);
    sb->cap = cap;
}

void sb_addn(StrBuf *sb, const char *text, size_t n)
{
    sb_reserve(sb, n);
    memcpy(sb->buf + sb->len, text, n);
    sb->len += n;
    sb->buf[sb->len] = '\0';
}

void sb_add(StrBuf *sb, const char *text)
{
    if (text != NULL)
        sb_addn(sb, text, strlen(text));
}

void sb_putc(StrBuf *sb, char c)
{
    sb_reserve(sb, 1);
    sb->buf[sb->len++] = c;
    sb->buf[sb->len] = '\0';
}

void sb_printf(StrBuf *sb, const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(NULL, 0, fmt, ap);
    va_end(ap);
    if (n <= 0)
        return;
    sb_reserve(sb, (size_t)n);
    va_start(ap, fmt);
    vsnprintf(sb->buf + sb->len, (size_t)n + 1, fmt, ap);
    va_end(ap);
    sb->len += (size_t)n;
}

const char *sb_str(StrBuf *sb)
{
    if (sb->buf == NULL)
        return "";
    return sb->buf;
}

/* --------------------------------------------------------------------- utf8 */

static size_t decode(const char *s, size_t len, int *width)
{
    mbstate_t state;
    memset(&state, 0, sizeof state);
    wchar_t wc = 0;
    size_t used = mbrtowc(&wc, s, len, &state);
    if (used == (size_t)-1 || used == (size_t)-2 || used == 0) {
        *width = 1; /* invalid byte: draw it as one cell */
        return 1;
    }
    int w = wcwidth(wc);
    if (w < 0)
        w = 1;
    *width = w;
    return used;
}

int utf8_width(const char *s)
{
    size_t len = strlen(s), i = 0;
    int total = 0;
    while (i < len) {
        int w = 1;
        i += decode(s + i, len - i, &w);
        total += w;
    }
    return total;
}

size_t utf8_truncate(const char *s, int cols, int *used)
{
    size_t len = strlen(s), i = 0;
    int total = 0;
    while (i < len) {
        int w = 1;
        size_t n = decode(s + i, len - i, &w);
        if (total + w > cols)
            break;
        total += w;
        i += n;
    }
    if (used != NULL)
        *used = total;
    return i;
}

void sb_add_sanitized(StrBuf *sb, const char *s)
{
    if (s == NULL)
        return;
    for (const unsigned char *c = (const unsigned char *)s; *c; c++) {
        if (*c < 0x20 || *c == 0x7f)
            sb_putc(sb, '?');
        else
            sb_putc(sb, (char)*c);
    }
}

void sb_add_padded(StrBuf *sb, const char *s, int cols, bool left)
{
    if (cols <= 0)
        return;
    int width = utf8_width(s);
    if (width > cols) {
        /* one ellipsis plus as much of the name as fits before it */
        int keep = cols - 1 > 0 ? cols - 1 : 0;
        size_t n = utf8_truncate(s, keep, &width);
        sb_addn(sb, s, n);
        sb_add(sb, "\xe2\x80\xa6");
        width += 1;
    } else {
        sb_add(sb, s);
    }
    for (int i = width; i < cols; i++)
        sb_putc(sb, ' ');
    (void)left;
}

/* ------------------------------------------------------------------- StrSet */

#define SS_TOMBSTONE ((char *)(uintptr_t)1)

static uint64_t hash_key(const char *key)
{
    uint64_t h = 1469598103934665603ULL; /* FNV-1a */
    for (const unsigned char *p = (const unsigned char *)key; *p; p++) {
        h ^= *p;
        h *= 1099511628211ULL;
    }
    return h;
}

void ss_init(StrSet *set)
{
    set->slots = NULL;
    set->cap = 0;
    set->len = 0;
}

void ss_free(StrSet *set)
{
    for (size_t i = 0; i < set->cap; i++)
        if (set->slots[i] != NULL && set->slots[i] != SS_TOMBSTONE)
            free(set->slots[i]);
    free(set->slots);
    ss_init(set);
}

void ss_clear(StrSet *set)
{
    ss_free(set);
}

static void ss_insert_raw(char **slots, size_t cap, char *key)
{
    size_t i = (size_t)hash_key(key) & (cap - 1);
    while (slots[i] != NULL && slots[i] != SS_TOMBSTONE)
        i = (i + 1) & (cap - 1);
    slots[i] = key;
}

static void ss_resize(StrSet *set, size_t cap)
{
    char **slots = xcalloc(cap, sizeof *slots);
    for (size_t i = 0; i < set->cap; i++) {
        char *key = set->slots[i];
        if (key != NULL && key != SS_TOMBSTONE)
            ss_insert_raw(slots, cap, key);
    }
    free(set->slots);
    set->slots = slots;
    set->cap = cap;
}

bool ss_has(const StrSet *set, const char *key)
{
    if (set->cap == 0 || key == NULL)
        return false;
    size_t i = (size_t)hash_key(key) & (set->cap - 1);
    while (set->slots[i] != NULL) {
        if (set->slots[i] != SS_TOMBSTONE && strcmp(set->slots[i], key) == 0)
            return true;
        i = (i + 1) & (set->cap - 1);
    }
    return false;
}

void ss_add(StrSet *set, const char *key)
{
    if (key == NULL)
        return;
    if (set->cap == 0)
        ss_resize(set, 64);
    if ((set->len + 1) * 10 >= set->cap * 7)
        ss_resize(set, set->cap * 2);
    if (ss_has(set, key))
        return;
    ss_insert_raw(set->slots, set->cap, xstrdup(key));
    set->len++;
}

void ss_del(StrSet *set, const char *key)
{
    if (set->cap == 0 || key == NULL)
        return;
    size_t i = (size_t)hash_key(key) & (set->cap - 1);
    while (set->slots[i] != NULL) {
        if (set->slots[i] != SS_TOMBSTONE && strcmp(set->slots[i], key) == 0) {
            free(set->slots[i]);
            set->slots[i] = SS_TOMBSTONE;
            set->len--;
            return;
        }
        i = (i + 1) & (set->cap - 1);
    }
}

/* ------------------------------------------------------------------ paths/uris */

static int hex_value(char c)
{
    if (c >= '0' && c <= '9')
        return c - '0';
    if (c >= 'a' && c <= 'f')
        return c - 'a' + 10;
    if (c >= 'A' && c <= 'F')
        return c - 'A' + 10;
    return -1;
}

char *path_from_uri(const char *uri)
{
    if (uri == NULL)
        return NULL;
    if (strncmp(uri, "file:", 5) != 0)
        return xstrdup(uri);

    const char *path = uri + 5;
    if (path[0] == '/' && path[1] == '/') {
        path += 2;
        /* "file://host/path": drop the host, which is empty or localhost here */
        const char *slash = strchr(path, '/');
        path = slash != NULL ? slash : path + strlen(path);
    }

    StrBuf decoded;
    sb_init(&decoded);
    for (const char *c = path; *c != '\0'; c++) {
        if (*c == '%' && hex_value(c[1]) >= 0 && hex_value(c[2]) >= 0) {
            sb_putc(&decoded, (char)(hex_value(c[1]) * 16 + hex_value(c[2])));
            c += 2;
        } else {
            sb_putc(&decoded, *c);
        }
    }
    char *out = xstrdup(sb_str(&decoded));
    sb_free(&decoded);
    return out;
}

char *uri_from_path(const char *path)
{
    static const char *hex = "0123456789ABCDEF";
    StrBuf out;
    sb_init(&out);
    sb_add(&out, "file://");
    for (const unsigned char *c = (const unsigned char *)path; *c; c++) {
        bool keep = (*c >= 'A' && *c <= 'Z') || (*c >= 'a' && *c <= 'z') ||
                    (*c >= '0' && *c <= '9') || *c == '/' || *c == '-' || *c == '_' ||
                    *c == '.' || *c == '~';
        if (keep) {
            sb_putc(&out, (char)*c);
        } else {
            sb_putc(&out, '%');
            sb_putc(&out, hex[*c >> 4]);
            sb_putc(&out, hex[*c & 15]);
        }
    }
    char *result = xstrdup(sb_str(&out));
    sb_free(&out);
    return result;
}

bool have_program(const char *name)
{
    const char *path = getenv("PATH");
    if (path == NULL || name == NULL)
        return false;
    const char *cursor = path;
    while (*cursor != '\0') {
        const char *colon = strchr(cursor, ':');
        size_t dir_len = colon != NULL ? (size_t)(colon - cursor) : strlen(cursor);
        char *candidate = xasprintf("%.*s/%s", (int)dir_len, cursor, name);
        bool ok = access(candidate, X_OK) == 0;
        free(candidate);
        if (ok)
            return true;
        if (colon == NULL)
            break;
        cursor = colon + 1;
    }
    return false;
}
