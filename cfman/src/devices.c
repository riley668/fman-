#include "devices.h"

#include "util.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define ANDROID_VENDOR_COUNT 10
static const char *const ANDROID_VENDORS[ANDROID_VENDOR_COUNT] = {
    "18d1", /* Google   */
    "04e8", /* Samsung  */
    "22b8", /* Motorola */
    "0fce", /* Sony     */
    "2717", /* Xiaomi   */
    "2a70", /* OnePlus  */
    "12d1", /* Huawei   */
    "1004", /* LG       */
    "339b", /* Qualcomm */
    "2916", /* Yota     */
};

/* ------------------------------------------------------------------- runner */

static int default_runner(const char *const argv[], double timeout, char **output)
{
    int fds[2];
    if (pipe(fds) != 0)
        return -1;
    pid_t pid = fork();
    if (pid < 0) {
        close(fds[0]);
        close(fds[1]);
        return -1;
    }
    if (pid == 0) {
        close(fds[0]);
        dup2(fds[1], STDOUT_FILENO);
        dup2(fds[1], STDERR_FILENO); /* one pipe keeps the reading simple */
        close(fds[1]);
        int null_fd = open("/dev/null", O_RDONLY);
        if (null_fd >= 0) {
            dup2(null_fd, STDIN_FILENO);
            if (null_fd > STDERR_FILENO)
                close(null_fd);
        }
        execvp(argv[0], (char *const *)argv);
        _exit(127);
    }
    close(fds[1]);

    StrBuf collected;
    sb_init(&collected);
    struct timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    bool timed_out = false;
    for (;;) {
        struct timespec now;
        clock_gettime(CLOCK_MONOTONIC, &now);
        double elapsed = (double)(now.tv_sec - start.tv_sec) +
                         (double)(now.tv_nsec - start.tv_nsec) / 1e9;
        if (elapsed > timeout) {
            timed_out = true;
            kill(pid, SIGKILL);
            break;
        }
        struct pollfd poll_fd = {.fd = fds[0], .events = POLLIN};
        int ready = poll(&poll_fd, 1, 50);
        if (ready < 0 && errno != EINTR)
            break;
        if (ready <= 0)
            continue;
        char buffer[4096];
        ssize_t got = read(fds[0], buffer, sizeof buffer);
        if (got <= 0)
            break;
        sb_addn(&collected, buffer, (size_t)got);
    }
    close(fds[0]);
    int status = 0;
    waitpid(pid, &status, 0);
    if (output != NULL)
        *output = collected.len > 0 ? xstrdup(sb_str(&collected)) : NULL;
    sb_free(&collected);
    if (timed_out)
        return 1;
    return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}

static DevicesRunner runner = default_runner;

void devices_set_runner(DevicesRunner replacement)
{
    runner = replacement != NULL ? replacement : default_runner;
}

/* --------------------------------------------------------------- the lists */

void devices_list_init(DeviceList *list)
{
    list->items = NULL;
    list->len = list->cap = 0;
}

void devices_list_free(DeviceList *list)
{
    free(list->items);
    devices_list_init(list);
}

void devices_list_push(DeviceList *list, const Device *device)
{
    list->items = grow_array(list->items, &list->cap, list->len + 1,
                             sizeof *list->items);
    list->items[list->len++] = *device;
}

/* --------------------------------------------------------------- lsblk -P
 * NAME="sdb1" PATH="/dev/sdb1" LABEL="USB" FSTYPE="vfat" SIZE="16G" TYPE="part"
 * RM="1" HOTPLUG="1" MOUNTPOINTS="/media/usb"
 * (flat: -P lists partitions as their own lines, which is all we need) */

static bool field(const char *line, const char *key, char *out, size_t size)
{
    size_t key_len = strlen(key);
    for (const char *p = line; *p != '\0'; p++) {
        if (p != line && p[-1] != ' ')
            continue;
        if (strncmp(p, key, key_len) != 0 || p[key_len] != '=')
            continue;
        const char *value = p + key_len + 1;
        if (*value != '"')
            return false;
        value++;
        size_t n = 0;
        while (*value != '\0' && *value != '"' && n + 1 < size) {
            /* lsblk escapes newlines inside a value as \x0a */
            if (value[0] == '\\' && value[1] == 'x' && value[2] != '\0') {
                char hex[3] = {value[2], value[3], '\0'};
                if (hex[1] != '\0') {
                    out[n++] = (char)strtol(hex, NULL, 16);
                    value += 4;
                    continue;
                }
            }
            out[n++] = *value++;
        }
        out[n] = '\0';
        /* only the first mountpoint matters to us */
        char *newline = strchr(out, '\n');
        if (newline != NULL)
            *newline = '\0';
        return true;
    }
    return false;
}

size_t devices_parse_lsblk(const char *payload, DeviceList *out)
{
    size_t added = 0;
    if (payload == NULL)
        return 0;
    const char *line = payload;
    while (*line != '\0') {
        const char *end = strchr(line, '\n');
        size_t line_len = end != NULL ? (size_t)(end - line) : strlen(line);
        char *copy = xstrndup(line, line_len);

        char fstype[64] = "", rm[8] = "", hotplug[8] = "", name[DEVICE_NAME_MAX] = "";
        char label[DEVICE_NAME_MAX] = "", device[DEVICE_ID_MAX] = "", size[32] = "";
        char mount[DEVICE_PATH_MAX] = "";
        bool have_type = field(copy, "FSTYPE", fstype, sizeof fstype);
        field(copy, "RM", rm, sizeof rm);
        field(copy, "HOTPLUG", hotplug, sizeof hotplug);
        field(copy, "NAME", name, sizeof name);
        field(copy, "LABEL", label, sizeof label);
        field(copy, "PATH", device, sizeof device);
        field(copy, "SIZE", size, sizeof size);
        field(copy, "MOUNTPOINTS", mount, sizeof mount);

        bool removable = strcmp(rm, "1") == 0 || strcmp(rm, "true") == 0 ||
                         strcmp(hotplug, "1") == 0 || strcmp(hotplug, "true") == 0;
        bool usable = have_type && fstype[0] != '\0' && strcmp(fstype, "swap") != 0 &&
                      strcmp(fstype, "crypto_LUKS") != 0 && strcmp(fstype, "[SWAP]") != 0;
        if (removable && usable) {
            Device device_entry;
            memset(&device_entry, 0, sizeof device_entry);
            snprintf(device_entry.name, sizeof device_entry.name, "%.96s  %.16s",
                     label[0] != '\0' ? label : name, size);
            snprintf(device_entry.device, sizeof device_entry.device, "%.90s",
                     device[0] != '\0' ? device : name);
            snprintf(device_entry.path, sizeof device_entry.path, "%s", mount);
            device_entry.kind = DEVICE_USB;
            device_entry.unmounted = mount[0] == '\0';
            devices_list_push(out, &device_entry);
            added++;
        }
        free(copy);
        if (end == NULL)
            break;
        line = end + 1;
    }
    return added;
}

/* ------------------------------------------------------------ gio mount -l
 * Mount(0): Redmi Note 13 -> mtp://[usb:003,013]/
 *   Type: GProxyVolumeMonitorMTP */

size_t devices_parse_gio_mounts(const char *payload, DeviceList *out)
{
    size_t added = 0;
    if (payload == NULL)
        return 0;
    char name[DEVICE_NAME_MAX] = "";
    const char *line = payload;
    while (*line != '\0') {
        const char *end = strchr(line, '\n');
        size_t line_len = end != NULL ? (size_t)(end - line) : strlen(line);
        char *copy = xstrndup(line, line_len);
        char *trimmed = copy;
        while (*trimmed == ' ' || *trimmed == '\t')
            trimmed++;

        if (strncmp(trimmed, "Mount(", 6) == 0) {
            char *arrow = strstr(trimmed, "->");
            char *uri = arrow != NULL ? strstr(arrow, "://") : NULL;
            if (arrow != NULL && uri != NULL) {
                char *start = uri;
                while (start > arrow && start[-1] != ' ' && start[-1] != '\t')
                    start--;
                char *end_of_uri = uri;
                while (*end_of_uri != '\0' && *end_of_uri != ' ' &&
                       *end_of_uri != '\t')
                    end_of_uri++;
                bool interesting = strncmp(start, "mtp:", 4) == 0 ||
                                   strncmp(start, "gphoto2:", 8) == 0;
                if (interesting) {
                    Device device_entry;
                    memset(&device_entry, 0, sizeof device_entry);
                    /* "Mount(0): Redmi Note 13 -> mtp://..." -- the name is the
                     * part between the colon after "Mount(N)" and the arrow */
                    char *colon = strchr(trimmed, ':');
                    char *name_start = colon != NULL ? colon + 1 : trimmed;
                    while (*name_start == ' ')
                        name_start++;
                    char *name_end = arrow;
                    while (name_end > name_start &&
                           (name_end[-1] == ' ' || name_end[-1] == '\t'))
                        name_end--;
                    snprintf(device_entry.name, sizeof device_entry.name, "%.*s",
                             (int)(name_end - name_start), name_start);
                    if (device_entry.name[0] == '\0')
                        snprintf(device_entry.name, sizeof device_entry.name, "phone");
                    snprintf(device_entry.uri, sizeof device_entry.uri, "%.*s",
                             (int)(end_of_uri - start), start);
                    device_entry.kind = DEVICE_PHONE;
                    devices_list_push(out, &device_entry);
                    added++;
                }
            }
        } else if (strncmp(trimmed, "Volume(", 7) == 0) {
            char *colon = strchr(trimmed, ':');
            if (colon != NULL) {
                char *value = colon + 1;
                while (*value == ' ')
                    value++;
                snprintf(name, sizeof name, "%s", value);
            }
        }
        free(copy);
        if (end == NULL)
            break;
        line = end + 1;
    }
    return added;
}

/* ------------------------------------------------------------------- lsusb
 * Bus 003 Device 013: ID 18d1:4ee1 Google Pixel (MTP) */

size_t devices_parse_lsusb_phones(const char *payload, char ***uris)
{
    size_t count = 0;
    char **found = NULL;
    size_t cap = 0;
    if (payload == NULL) {
        if (uris != NULL)
            *uris = NULL;
        return 0;
    }
    const char *line = payload;
    while (*line != '\0') {
        const char *end = strchr(line, '\n');
        size_t line_len = end != NULL ? (size_t)(end - line) : strlen(line);
        char *copy = xstrndup(line, line_len);
        unsigned bus = 0, dev = 0;
        char vendor[8] = "";
        if (sscanf(copy, "Bus %u Device %u: ID %7[0-9a-fA-F]:", &bus, &dev, vendor) == 3) {
            bool android = false;
            for (size_t i = 0; i < ANDROID_VENDOR_COUNT; i++)
                if (strcasecmp(vendor, ANDROID_VENDORS[i]) == 0)
                    android = true;
            if (android) {
                found = grow_array(found, &cap, count + 2, sizeof *found);
                found[count++] = xasprintf("mtp://[usb:%03u,%03u]/", bus, dev);
                found[count++] = xasprintf("gphoto2://[usb:%03u,%03u]/", bus, dev);
            }
        }
        free(copy);
        if (end == NULL)
            break;
        line = end + 1;
    }
    if (uris != NULL)
        *uris = found;
    else {
        for (size_t i = 0; i < count; i++)
            free(found[i]);
        free(found);
    }
    return count;
}

/* Friendly names gvfs has for attached phones. */
size_t devices_parse_gio_volume_names(const char *payload, char ***names)
{
    size_t count = 0;
    char **found = NULL;
    size_t cap = 0;
    char *pending = NULL;
    if (payload == NULL) {
        if (names != NULL)
            *names = NULL;
        return 0;
    }
    const char *line = payload;
    while (*line != '\0') {
        const char *end = strchr(line, '\n');
        size_t line_len = end != NULL ? (size_t)(end - line) : strlen(line);
        char *copy = xstrndup(line, line_len);
        char *trimmed = copy;
        while (*trimmed == ' ' || *trimmed == '\t')
            trimmed++;
        if (strncmp(trimmed, "Volume(", 7) == 0) {
            char *colon = strchr(trimmed, ':');
            free(pending);
            pending = colon != NULL ? xstrdup(colon + 1) : NULL;
            if (pending != NULL) {
                char *start = pending;
                while (*start == ' ')
                    start++;
                memmove(pending, start, strlen(start) + 1);
            }
        } else if (strncmp(trimmed, "Type:", 5) == 0 && pending != NULL) {
            if (strstr(trimmed, "MonitorMTP") != NULL ||
                strstr(trimmed, "MonitorGPhoto2") != NULL) {
                found = grow_array(found, &cap, count + 1, sizeof *found);
                found[count++] = xstrdup(pending);
            }
            free(pending);
            pending = NULL;
        }
        free(copy);
        if (end == NULL)
            break;
        line = end + 1;
    }
    free(pending);
    if (names != NULL)
        *names = found;
    else {
        for (size_t i = 0; i < count; i++)
            free(found[i]);
        free(found);
    }
    return count;
}

/* --------------------------------------------------------------- gvfs paths */

static void gvfs_root(char *buf, size_t size)
{
    snprintf(buf, size, "/run/user/%u/gvfs", (unsigned)getuid());
}

/* Mounted gvfs shares show up as folders; phones are the mtp:/gphoto2: ones. */
static size_t gvfs_dirs(DeviceList *out)
{
    char root[256];
    gvfs_root(root, sizeof root);
    struct stat st;
    if (stat(root, &st) != 0 || !S_ISDIR(st.st_mode))
        return 0;
    DIR *dir = opendir(root);
    if (dir == NULL)
        return 0;

    char **names = NULL;
    size_t count = 0, cap = 0;
    struct dirent *entry;
    while ((entry = readdir(dir)) != NULL) {
        if (entry->d_name[0] == '.')
            continue;
        names = grow_array(names, &cap, count + 1, sizeof *names);
        names[count++] = xstrdup(entry->d_name);
    }
    closedir(dir);

    size_t added = 0;
    for (size_t i = 0; i < count; i++) {
        Device device_entry;
        memset(&device_entry, 0, sizeof device_entry);
        snprintf(device_entry.path, sizeof device_entry.path, "%s/%s", root, names[i]);
        bool phone = strncmp(names[i], "mtp:", 4) == 0 ||
                     strncmp(names[i], "gphoto2:", 8) == 0;
        device_entry.kind = phone ? DEVICE_PHONE : DEVICE_OTHER;
        /* "mtp:host=Redmi_Note_13" -> "Redmi Note 13" */
        const char *label = names[i];
        const char *equals = strrchr(label, '=');
        if (equals != NULL)
            label = equals + 1;
        snprintf(device_entry.name, sizeof device_entry.name, "%.*s",
                 (int)(DEVICE_NAME_MAX - 1), label);
        for (char *c = device_entry.name; *c; c++)
            if (*c == '_')
                *c = ' ';
        devices_list_push(out, &device_entry);
        added++;
    }
    for (size_t i = 0; i < count; i++)
        free(names[i]);
    free(names);
    return added;
}

/* ------------------------------------------------------------------ mounting */

static bool command(const char *const argv[], double timeout, char **output)
{
    return runner(argv, timeout, output) == 0;
}

DeviceList devices_gather_fresh(void)
{
    DeviceList list;
    devices_list_init(&list);

    char *output = NULL;
    const char *lsblk_argv[] = {"lsblk", "-P", "-o",
                          "NAME,PATH,LABEL,FSTYPE,SIZE,TYPE,RM,HOTPLUG,MOUNTPOINTS",
                          NULL};
    if (command(lsblk_argv, 8.0, &output))
        devices_parse_lsblk(output, &list);
    free(output);
    output = NULL;

    gvfs_dirs(&list);

    /* `gio mount -l` is the slow one (~0.5 s here): only ask for the phone's
     * friendly name, and only when a phone is actually mounted */
    bool have_phone = false;
    for (size_t i = 0; i < list.len; i++)
        if (list.items[i].kind == DEVICE_PHONE)
            have_phone = true;
    if (have_phone) {
        const char *argv[] = {"gio", "mount", "-l", NULL};
        if (command(argv, 8.0, &output)) {
            char **names = NULL;
            if (devices_parse_gio_volume_names(output, &names) > 0) {
                for (size_t i = 0; i < list.len; i++)
                    if (list.items[i].kind == DEVICE_PHONE)
                        snprintf(list.items[i].name, sizeof list.items[i].name, "%s",
                                 names[0]);
                for (size_t i = 0; i < 1; i++)
                    free(names[i]);
                free(names);
            }
        }
        free(output);
    }
    return list;
}

bool devices_mount(const char *device, char **mounted_at)
{
    char *output = NULL;
    const char *argv[] = {"udisksctl", "mount", "-b", device, NULL};
    if (!command(argv, 8.0, &output)) {
        free(output);
        return false;
    }
    char *found = NULL;
    char *at = strstr(output, " at ");
    if (at != NULL) {
        char *start = at + 4;
        char *end = start;
        while (*end != '\0' && *end != ' ' && *end != '\n' && *end != '.')
            end++;
        char quote = '\0';
        if (*start == '\'' || *start == '"') {
            quote = *start;
            start++;
            end = start;
            while (*end != '\0' && *end != quote && *end != '\n')
                end++;
        }
        if (end > start)
            found = xstrndup(start, (size_t)(end - start));
    }
    if (found == NULL) {
        /* udisks sometimes stays quiet: ask lsblk where this exact device is */
        const char *argv2[] = {"lsblk", "-P", "-o", "PATH,MOUNTPOINTS", (char *)device, NULL};
        char *listing = NULL;
        if (command(argv2, 8.0, &listing)) {
            char mount[DEVICE_PATH_MAX] = "";
            if (field(listing, "MOUNTPOINTS", mount, sizeof mount) && mount[0] != '\0')
                found = xstrdup(mount);
        }
        free(listing);
    }
    free(output);
    if (found == NULL)
        return false;

    struct stat st;
    if (stat(found, &st) != 0 || !S_ISDIR(st.st_mode)) {
        free(found);
        return false;
    }
    if (mounted_at != NULL)
        *mounted_at = found;
    else
        free(found);
    return true;
}

bool devices_unmount_path(const char *path)
{
    /* a udisks partition? */
    char *output = NULL;
    const char *lsblk_argv[] = {"lsblk", "-P", "-o", "PATH,MOUNTPOINTS", NULL};
    if (command(lsblk_argv, 8.0, &output)) {
        const char *line = output;
        while (*line != '\0') {
            const char *end = strchr(line, '\n');
            size_t line_len = end != NULL ? (size_t)(end - line) : strlen(line);
            char *copy = xstrndup(line, line_len);
            char mount[DEVICE_PATH_MAX] = "", device[DEVICE_ID_MAX] = "";
            field(copy, "MOUNTPOINTS", mount, sizeof mount);
            field(copy, "PATH", device, sizeof device);
            free(copy);
            if (mount[0] != '\0' && strcmp(mount, path) == 0 && device[0] != '\0') {
                const char *argv[] = {"udisksctl", "unmount", "-b", device, NULL};
                bool ok = command(argv, 8.0, NULL);
                free(output);
                return ok;
            }
            if (end == NULL)
                break;
            line = end + 1;
        }
    }
    free(output);

    /* a gvfs mount (a phone)? */
    char root[256];
    gvfs_root(root, sizeof root);
    size_t n = strlen(root);
    if (strncmp(path, root, n) == 0 && path[n] == '/') {
        const char *dirname = path + n + 1;
        const char *colon = strchr(dirname, ':');
        if (colon != NULL) {
            char *uri = xasprintf("%.*s://%s/", (int)(colon - dirname), dirname,
                                  dirname[0] == 'm' && strncmp(dirname + 6, "host=", 5) == 0
                                      ? colon + 6
                                      : colon + 1);
            const char *argv[] = {"gio", "mount", "-u", uri, NULL};
            bool ok = command(argv, 15.0, NULL);
            free(uri);
            if (ok)
                return true;
        }
        const char *argv2[] = {"fusermount3", "-u", path, NULL};
        if (command(argv2, 8.0, NULL))
            return true;
    }
    return false;
}

bool devices_mount_phones(void)
{
    char *output = NULL;
    const char *lsusb_argv[] = {"lsusb", NULL};
    char **uris = NULL;
    size_t count = 0;
    if (command(lsusb_argv, 8.0, &output))
        count = devices_parse_lsusb_phones(output, &uris);
    free(output);
    if (count == 0) {
        free(uris);
        return false;
    }
    bool mounted = false;
    for (size_t i = 0; i < count && !mounted; i++) {
        const char *argv[] = {"gio", "mount", uris[i], NULL};
        if (!command(argv, 10.0, NULL))
            continue;
        /* gio can return before the fuse mount appears */
        for (int attempt = 0; attempt < 15; attempt++) {
            DeviceList list;
            devices_list_init(&list);
            gvfs_dirs(&list);
            bool present = false;
            for (size_t d = 0; d < list.len; d++)
                if (list.items[d].kind == DEVICE_PHONE)
                    present = true;
            devices_list_free(&list);
            if (present) {
                mounted = true;
                break;
            }
            struct timespec pause = {0, 200 * 1000 * 1000};
            nanosleep(&pause, NULL);
        }
    }
    for (size_t i = 0; i < count; i++)
        free(uris[i]);
    free(uris);
    return mounted;
}

/* ------------------------------------------------------------------ watcher */

struct DevWatcher {
    pthread_t thread;
    bool started, stop;
    pthread_mutex_t lock;

    DeviceList snapshot;   /* what the last poll saw */
    bool have_snapshot;
    Device *fresh;         /* appeared since the UI last asked */
    size_t fresh_len, fresh_cap;

    /* what we have already reported, and what the user deliberately ejected */
    char **seen;   size_t seen_len, seen_cap;
    char **ejected; size_t ejected_len, ejected_cap;
    size_t polls;        /* polls so far */
    size_t next_phone_try; /* backoff for a phone that will not mount */
    int phone_failures;
    bool first_pass;
};

static bool in_list(char **list, size_t count, const char *value)
{
    for (size_t i = 0; i < count; i++)
        if (strcmp(list[i], value) == 0)
            return true;
    return false;
}

static void add_unique(char ***list, size_t *count, size_t *cap, const char *value)
{
    if (in_list(*list, *count, value))
        return;
    *list = grow_array(*list, cap, *count + 1, sizeof **list);
    (*list)[(*count)++] = xstrdup(value);
}

static void drop_value(char ***list, size_t *count, const char *value)
{
    for (size_t i = 0; i < *count; i++) {
        if (strcmp((*list)[i], value) != 0)
            continue;
        free((*list)[i]);
        memmove(&(*list)[i], &(*list)[i + 1], (*count - i - 1) * sizeof **list);
        (*count)--;
        return;
    }
}

static void queue_new(DevWatcher *watcher, const Device *device)
{
    pthread_mutex_lock(&watcher->lock);
    watcher->fresh = grow_array(watcher->fresh, &watcher->fresh_cap,
                                watcher->fresh_len + 1, sizeof *watcher->fresh);
    watcher->fresh[watcher->fresh_len++] = *device;
    pthread_mutex_unlock(&watcher->lock);
}

void devices_poll_once(DevWatcher *watcher)
{
    DeviceList list;
    devices_list_init(&list);

    char *output = NULL;
    const char *lsblk_argv[] = {"lsblk", "-P", "-o",
                          "NAME,PATH,LABEL,FSTYPE,SIZE,TYPE,RM,HOTPLUG,MOUNTPOINTS",
                          NULL};
    if (runner(lsblk_argv, 8.0, &output) == 0)
        devices_parse_lsblk(output, &list);
    free(output);
    output = NULL;

    const char *lsusb_argv[] = {"lsusb", NULL};
    char **phone_uris = NULL;
    size_t phone_uri_count = 0;
    if (runner(lsusb_argv, 8.0, &output) == 0)
        phone_uri_count = devices_parse_lsusb_phones(output, &phone_uris);
    free(output);
    output = NULL;

    size_t before_gvfs = list.len;
    gvfs_dirs(&list);

    /* 1. an unmounted stick or card appeared: mount it, unless the user
     *    ejected it and it is still plugged in */
    for (size_t i = 0; i < before_gvfs; i++) {
        Device *device = &list.items[i];
        if (!device->unmounted || device->device[0] == '\0')
            continue;
        if (in_list(watcher->ejected, watcher->ejected_len, device->device))
            continue;
        char *mounted_at = NULL;
        if (devices_mount(device->device, &mounted_at)) {
            snprintf(device->path, sizeof device->path, "%s", mounted_at);
            device->unmounted = false;
            free(mounted_at);
        }
    }

    /* 2. a phone is attached but not mounted: ask gvfs, backing off on failure */
    bool have_phone_mount = false;
    for (size_t i = 0; i < list.len; i++)
        if (list.items[i].kind == DEVICE_PHONE)
            have_phone_mount = true;
    watcher->polls++;
    if (phone_uri_count > 0 && !have_phone_mount && watcher->polls >= watcher->next_phone_try) {
        if (devices_mount_phones()) {
            watcher->phone_failures = 0;
            watcher->next_phone_try = 0;
            devices_list_free(&list);
            devices_list_init(&list);
            gvfs_dirs(&list);
        } else {
            /* libmtp wedges when the phone is locked: back off 1, 2, 4, 8 polls */
            watcher->phone_failures++;
            size_t factor = (size_t)1 << (watcher->phone_failures < 4 ? watcher->phone_failures : 4);
            watcher->next_phone_try = watcher->polls + factor;
        }
    }
    for (size_t i = 0; i < phone_uri_count; i++)
        free(phone_uris[i]);
    free(phone_uris);

    /* 3. report what is new. On the very first pass only phones and things we
     *    mounted ourselves, so starting the app does not spray tabs. */
    for (size_t i = 0; i < list.len; i++) {
        const Device *device = &list.items[i];
        if (device->path[0] == '\0')
            continue;
        if (in_list(watcher->seen, watcher->seen_len, device->path))
            continue;
        add_unique(&watcher->seen, &watcher->seen_len, &watcher->seen_cap,
                   device->path);
        if (watcher->first_pass && device->kind != DEVICE_PHONE)
            continue;
        queue_new(watcher, device);
    }
    watcher->first_pass = false;

    /* forget ejected entries whose device has gone away */
    for (size_t i = 0; i < watcher->ejected_len;) {
        bool still_there = false;
        for (size_t d = 0; d < list.len; d++)
            if (strcmp(list.items[d].device, watcher->ejected[i]) == 0)
                still_there = true;
        if (still_there) {
            i++;
        } else {
            free(watcher->ejected[i]);
            memmove(&watcher->ejected[i], &watcher->ejected[i + 1],
                    (watcher->ejected_len - i - 1) * sizeof *watcher->ejected);
            watcher->ejected_len--;
        }
    }

    pthread_mutex_lock(&watcher->lock);
    devices_list_free(&watcher->snapshot);
    watcher->snapshot = list;
    watcher->have_snapshot = true;
    pthread_mutex_unlock(&watcher->lock);
}

static void *watch_main(void *arg)
{
    DevWatcher *watcher = arg;
    while (!watcher->stop) {
        devices_poll_once(watcher);
        for (int slice = 0; slice < 20 && !watcher->stop; slice++) {
            struct timespec pause = {0, 100 * 1000 * 1000};
            nanosleep(&pause, NULL);
        }
    }
    return NULL;
}

DevWatcher *devices_watch_new(void)
{
    DevWatcher *watcher = xcalloc(1, sizeof *watcher);
    devices_list_init(&watcher->snapshot);
    pthread_mutex_init(&watcher->lock, NULL);
    watcher->first_pass = true;
    return watcher;
}

DevWatcher *devices_watch_start(void)
{
    DevWatcher *watcher = devices_watch_new();
    watcher->started = pthread_create(&watcher->thread, NULL, watch_main, watcher) == 0;
    return watcher;
}

void devices_watch_stop(DevWatcher *watcher)
{
    if (watcher == NULL)
        return;
    watcher->stop = true;
    if (watcher->started)
        pthread_join(watcher->thread, NULL);
    devices_list_free(&watcher->snapshot);
    free(watcher->fresh);
    for (size_t i = 0; i < watcher->seen_len; i++)
        free(watcher->seen[i]);
    free(watcher->seen);
    for (size_t i = 0; i < watcher->ejected_len; i++)
        free(watcher->ejected[i]);
    free(watcher->ejected);
    pthread_mutex_destroy(&watcher->lock);
    free(watcher);
}

const DeviceList *devices_watch_snapshot(DevWatcher *watcher)
{
    return watcher->have_snapshot ? &watcher->snapshot : NULL;
}

Device *devices_take_new(DevWatcher *watcher, size_t *count)
{
    if (watcher == NULL) {
        *count = 0;
        return NULL;
    }
    pthread_mutex_lock(&watcher->lock);
    Device *fresh = watcher->fresh;
    *count = watcher->fresh_len;
    watcher->fresh = NULL;
    watcher->fresh_len = watcher->fresh_cap = 0;
    pthread_mutex_unlock(&watcher->lock);
    return fresh;
}

void devices_watch_forget(DevWatcher *watcher, const char *path)
{
    if (watcher == NULL)
        return;
    drop_value(&watcher->seen, &watcher->seen_len, path);
    /* and remember the device itself: the stick is still plugged in, and the next
     * poll would otherwise mount it again and open a tab for what was just
     * ejected (this was a real bug in the Python fman) */
    for (size_t i = 0; i < watcher->snapshot.len; i++) {
        const Device *device = &watcher->snapshot.items[i];
        if (strcmp(device->path, path) != 0 || device->device[0] == '\0')
            continue;
        add_unique(&watcher->ejected, &watcher->ejected_len, &watcher->ejected_cap,
                   device->device);
    }
}
