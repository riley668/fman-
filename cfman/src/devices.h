/* Removable storage: USB sticks over udisks2 and phones over gvfs/MTP.
 *
 * Everything that touches the outside world goes through one runner function, so
 * the parsing and the mount/eject decisions can be tested without hardware (see
 * devices_set_runner). The watcher is a thread that publishes a snapshot; the UI
 * reads it and never waits on lsblk/gio.
 */
#ifndef CFMAN_DEVICES_H
#define CFMAN_DEVICES_H

#include <stdbool.h>
#include <stddef.h>

#define DEVICE_NAME_MAX 128
#define DEVICE_PATH_MAX 4096
#define DEVICE_ID_MAX 96

enum device_kind { DEVICE_USB = 0, DEVICE_PHONE, DEVICE_OTHER };

typedef struct {
    char name[DEVICE_NAME_MAX];
    char path[DEVICE_PATH_MAX]; /* "" when it is not mounted */
    char device[DEVICE_ID_MAX]; /* /dev/sdb1 */
    char uri[256];              /* mtp://[usb:003,013]/ for phones */
    int kind;
    bool unmounted;             /* known, not mounted: mount it first */
} Device;

typedef struct {
    Device *items;
    size_t len, cap;
} DeviceList;

void devices_list_init(DeviceList *list);
void devices_list_free(DeviceList *list);
void devices_list_push(DeviceList *list, const Device *device);

/* Runs a command; returns the exit status and the merged output (malloc'd, may be
 * NULL). The default implementation forks with a hard timeout. */
typedef int (*DevicesRunner)(const char *const argv[], double timeout, char **output);
void devices_set_runner(DevicesRunner runner);

/* ------------------------------------------------------------------- parsing
 * Pure functions over the output of one command, so the tests can feed them
 * fixtures instead of a machine. */
size_t devices_parse_lsblk(const char *payload, DeviceList *out);
size_t devices_parse_gio_mounts(const char *payload, DeviceList *out);
size_t devices_parse_lsusb_phones(const char *payload, char ***uris);
size_t devices_parse_gio_volume_names(const char *payload, char ***names);

/* ------------------------------------------------------------------ queries */
DeviceList devices_gather_fresh(void);  /* four subprocesses, ~0.5 s */
bool devices_mount(const char *device, char **mounted_at);
bool devices_unmount_path(const char *path);
bool devices_mount_phones(void);

/* ------------------------------------------------------------------ watcher
 * A thread that polls, mounts sticks that appear and publishes what it saw. */
typedef struct DevWatcher DevWatcher;

DevWatcher *devices_watch_start(void);
/* A watcher that does not poll by itself: tests drive devices_poll_once(). */
DevWatcher *devices_watch_new(void);
void devices_watch_stop(DevWatcher *watcher);
/* Snapshot of the last poll (NULL before the first one finishes). */
const DeviceList *devices_watch_snapshot(DevWatcher *watcher);
/* Devices that appeared since the last call. Caller frees the array. */
Device *devices_take_new(DevWatcher *watcher, size_t *count);
/* The user ejected this path: do not mount it again while it stays plugged in. */
void devices_watch_forget(DevWatcher *watcher, const char *path);

/* One poll, exposed for tests (the watcher thread just calls this). */
void devices_poll_once(DevWatcher *watcher);

#endif /* CFMAN_DEVICES_H */
