/* Engine tests: listing, sorting, unique names, transfer, trash, preview.
 * No terminal needed -- these are the parts a UI bug should never be blamed on. */
#include "../src/entry.h"
#include "../src/fsops.h"
#include "../src/clipboard.h"
#include "../src/devices.h"
#include "../src/preview.h"
#include "../src/trash.h"
#include "../src/util.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <locale.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

static int failures;

static void test_uris_and_clipboard(void);
static void test_drawing_safety(void);
static void test_device_parsing(void);
static void test_device_watcher(void);

static void check(bool ok, const char *what, const char *detail)
{
    printf("  %s %s%s%s\n", ok ? "ok  " : "FAIL", what, detail && *detail ? "  " : "",
           detail ? detail : "");
    if (!ok)
        failures++;
}

static char *mkdtemp_copy(void)
{
    char *template = xstrdup("/tmp/cfman-test-XXXXXX");
    if (mkdtemp(template) == NULL) {
        perror("mkdtemp");
        exit(1);
    }
    return template;
}

static char *join(const char *dir, const char *name)
{
    return xasprintf("%s/%s", dir, name);
}

static void write_file(const char *path, const char *text)
{
    FILE *fh = fopen(path, "w");
    if (fh == NULL) {
        perror(path);
        exit(1);
    }
    fputs(text, fh);
    fclose(fh);
}

static void make_tree(const char *root, int files)
{
    char *sub = join(root, "nested");
    mkdir(sub, 0755);
    for (int i = 0; i < files; i++) {
        char name[64];
        snprintf(name, sizeof name, "f-%04d.txt", i);
        char *a = join(root, name);
        write_file(a, "hello");
        free(a);
        if (i % 10 == 0) {
            char *b = join(sub, name);
            write_file(b, "hello nested");
            free(b);
        }
    }
    free(sub);
}

static void test_listing(void)
{
    puts("listing");
    char *root = mkdtemp_copy();
    make_tree(root, 50);
    char *dotfile = join(root, ".hidden");
    write_file(dotfile, "x");
    char *link_path = join(root, "link-to-nested");
    symlink("nested", link_path);
    char *exec_path = join(root, "run.sh");
    write_file(exec_path, "#!/bin/sh\n");
    chmod(exec_path, 0755);

    ListOpts opts = {.show_hidden = false, .sort = SORT_NAME, .filter = NULL};
    Listing *listing = listing_read(root, &opts);
    check(listing->len == 53, "lists every visible entry", NULL);
    check(listing->items[0].is_dir, "folders come first", listing->items[0].name);
    /* both dirs sort case-insensitively: "link-to-nested" then "nested" */
    check(strcmp(listing->items[0].name, "link-to-nested") == 0 &&
              strcmp(listing->items[1].name, "nested") == 0,
          "directories sort by name among themselves", listing->items[1].name);
    bool dirs_then_files = true;
    for (size_t i = 1; i < listing->len; i++)
        if (listing->items[i].is_dir && !listing->items[i - 1].is_dir)
            dirs_then_files = false;
    check(dirs_then_files, "no folder appears after a plain file", NULL);

    bool saw_link = false, saw_exec = false, saw_hidden = false;
    for (size_t i = 0; i < listing->len; i++) {
        if (strcmp(listing->items[i].name, "link-to-nested") == 0) {
            saw_link = listing->items[i].is_link && listing->items[i].is_dir;
        }
        if (strcmp(listing->items[i].name, "run.sh") == 0)
            saw_exec = entry_is_executable(&listing->items[i]);
        if (strcmp(listing->items[i].name, ".hidden") == 0)
            saw_hidden = true;
    }
    check(saw_link, "a symlink to a folder opens as a folder", NULL);
    check(saw_exec, "the mode bits say executable", NULL);
    check(!saw_hidden, "dotfiles are hidden by default", NULL);
    listing_free(listing);

    opts.show_hidden = true;
    listing = listing_read(root, &opts);
    check(listing->len == 54, "dotfiles appear when asked", NULL);
    listing_free(listing);

    opts.show_hidden = false;
    opts.filter = "F-001";
    listing = listing_read(root, &opts);
    check(listing->len == 10, "the filter is case-insensitive", "10 of 54");
    listing_free(listing);

    opts.filter = NULL;
    opts.sort = SORT_SIZE;
    listing = listing_read(root, &opts);
    check(listing->items[0].is_dir, "size sort still puts folders first", NULL);
    listing_free(listing);

    Listing *missing = listing_read("/definitely/not/here", &opts);
    check(missing->len == 0 && missing->error == ENOENT, "a missing folder is an error, not a crash",
          strerror(missing->error));
    listing_free(missing);

    listing = listing_read(root, &opts);
    char *path = entry_path(listing, &listing->items[listing->len - 1]);
    check(strncmp(path, root, strlen(root)) == 0, "entry_path is absolute", NULL);
    free(path);
    listing_free(listing);

    free(dotfile);
    free(link_path);
    free(exec_path);
    free(root);
}

static void test_unique_dest(void)
{
    puts("unique names");
    char *root = mkdtemp_copy();
    int hint = 0;
    char *first = unique_dest(root, "report.txt", &hint);
    char *first_base = strrchr(first, '/');
    check(strcmp(first_base, "/report.txt") == 0, "a free name is kept as is", first);
    write_file(first, "x");

    char *second = unique_dest(root, "report.txt", &hint);
    check(strcmp(strrchr(second, '/'), "/report (2).txt") == 0, "the second becomes (2)",
          second);
    write_file(second, "x");

    char *third = unique_dest(root, "report.txt", &hint);
    check(strcmp(strrchr(third, '/'), "/report (3).txt") == 0, "the third becomes (3)",
          third);
    write_file(third, "x");

    /* a hundred collisions must stay linear: the hint walks forward, it does not
     * restart the probe at 2 every time */
    free(first); free(second); free(third);
    for (int i = 0; i < 100; i++) {
        char *p = unique_dest(root, "report.txt", &hint);
        write_file(p, "x");
        free(p);
    }
    char *last = unique_dest(root, "report.txt", &hint);
    check(strcmp(strrchr(last, '/'), "/report (104).txt") == 0,
          "a 100-file collision run stays linear", last);
    free(last);

    /* "report (2).txt" -> "report (3).txt", never "report (2) (2).txt" (a fresh
     * folder, so the only taken name is the numbered one itself) */
    char *fresh = mkdtemp_copy();
    char *seed = join(fresh, "report (2).txt");
    write_file(seed, "x");
    int hint2 = 0;
    char *numbered = unique_dest(fresh, "report (2).txt", &hint2);
    check(strcmp(strrchr(numbered, '/'), "/report (3).txt") == 0,
          "a numbered name increments instead of nesting", numbered);
    free(numbered);
    free(seed);
    free(fresh);
    free(root);
}

static void test_ops(void)
{
    puts("copy / move / delete");
    char *root = mkdtemp_copy();
    char *src = join(root, "src");
    mkdir(src, 0755);
    make_tree(src, 20);

    char *dest = join(root, "dest");
    mkdir(dest, 0755);

    Transfer *job = transfer_start((char *[]){xstrdup(src)}, 1, dest, false, CONFLICT_NONE);
    transfer_join(job);
    check(transfer_done_count(job) == 1, "a folder copies", NULL);
    char *copied = xasprintf("%s/src/nested", dest);
    struct stat st;
    check(stat(copied, &st) == 0 && S_ISDIR(st.st_mode), "the tree came along", NULL);
    free(copied);
    transfer_free(job);

    /* a second copy of the same name lands as "src (2)" (answered without a UI) */
    job = transfer_start((char *[]){xstrdup(src)}, 1, dest, false, CONFLICT_KEEP);
    transfer_join(job);
    char *second = xasprintf("%s/src (2)", dest);
    check(stat(second, &st) == 0, "a name clash auto-renames", second);
    free(second);
    transfer_free(job);

    /* a same-device move is a rename: instant, and no bytes counted */
    char *moving = join(root, "moving");
    mkdir(moving, 0755);
    make_tree(moving, 10);
    job = transfer_start((char *[]){xstrdup(moving)}, 1, dest, true, CONFLICT_NONE);
    transfer_join(job);
    char *moved_to = xasprintf("%s/moving", dest);
    check(stat(moved_to, &st) == 0 && stat(moving, &st) != 0,
          "a same-device move moves the item", NULL);
    TransferProgress progress;
    transfer_snapshot(job, &progress);
    check(progress.bytes_total == 0, "a rename does not size the tree first", NULL);
    free(moved_to);
    transfer_free(job);

    /* copy into itself must be refused, not loop */
    job = transfer_start((char *[]){xstrdup(src)}, 1, src, false, CONFLICT_NONE);
    transfer_join(job);
    check(transfer_failed_count(job) == 1, "copying a folder into itself is refused",
          transfer_error(job, 0));
    transfer_free(job);

    size_t removed = 0;
    char *error = NULL;
    check(delete_paths((char *[]){src}, 1, &removed, &error) && removed == 1,
          "delete_paths removes a tree", NULL);
    check(stat(src, &st) != 0, "and it is really gone", NULL);
    free(error);

    free(src);
    free(dest);
    free(moving);
    free(root);
}

static void test_trash(void)
{
    puts("trash");
    char *data = mkdtemp_copy();
    setenv("XDG_DATA_HOME", data, 1);
    char *root = mkdtemp_copy();
    char *item = join(root, "doomed.txt");
    write_file(item, "bye");

    char *trashed = NULL, *original = NULL;
    bool ok = trash_move(item, &trashed, &original);
    check(ok, "an item goes to the trash", trashed);
    check(access(item, F_OK) != 0, "and leaves its old home", NULL);
    check(original != NULL && strcmp(original, item) == 0, "the original path is recorded",
          original);

    char *restored = NULL;
    check(trash_restore(trashed, &restored), "and comes back", restored);
    char *back = join(root, "doomed.txt");
    check(access(back, F_OK) == 0, "restored to where it came from", NULL);

    free(item);
    free(back);
    free(trashed);
    free(original);
    free(restored);
    free(root);
    free(data);
}

static void test_preview(void)
{
    puts("preview");
    char *root = mkdtemp_copy();
    char *folder = join(root, "many");
    mkdir(folder, 0755);
    for (int i = 0; i < 600; i++) {
        char name[64];
        snprintf(name, sizeof name, "%d", i);
        char *p = join(folder, name);
        write_file(p, "x");
        free(p);
    }
    Preview preview;
    preview_build(folder, 44, &preview);
    bool capped = false;
    for (size_t i = 0; i < preview.len; i++)
        if (strstr(preview.lines[i].text, "500+ entries"))
            capped = true;
    check(capped, "a 600-entry folder reports the cap, not a full walk", NULL);
    preview_free(&preview);

    char *text = join(root, "note.txt");
    write_file(text, "first line\nsecond line\nthird\n");
    preview_build(text, 44, &preview);
    bool saw_text = false;
    for (size_t i = 0; i < preview.len; i++)
        if (strcmp(preview.lines[i].text, "first line") == 0)
            saw_text = true;
    check(saw_text, "a text file shows its head", NULL);
    preview_free(&preview);

    /* a 1x1 PNG header: dimension sniffing must not need a decoder */
    char *png = join(root, "px.png");
    FILE *fh = fopen(png, "wb");
    static const unsigned char header[] = {0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n',
                                           0, 0, 0, 13, 'I', 'H', 'D', 'R',
                                           0, 0, 0, 7, 0, 0, 0, 9, 8, 2, 0, 0, 0};
    fwrite(header, 1, sizeof header, fh);
    fclose(fh);
    preview_build(png, 44, &preview);
    bool sized = false;
    for (size_t i = 0; i < preview.len; i++)
        if (strstr(preview.lines[i].text, "PNG 7×9 px"))
            sized = true;
    check(sized, "a PNG header gives its pixel size", NULL);
    preview_free(&preview);

    char *missing = join(root, "nope");
    preview_build(missing, 44, &preview);
    check(preview.len == 1 && preview.lines[0].style == PREVIEW_ERROR,
          "an unreadable path explains itself", preview.lines[0].text);
    preview_free(&preview);

    free(text);
    free(png);
    free(missing);
    free(folder);
    free(root);
}

static void test_util(void)
{
    puts("util");
    StrBuf sb;
    sb_init(&sb);
    sb_printf(&sb, "%s-%d", "x", 7);
    check(strcmp(sb_str(&sb), "x-7") == 0, "StrBuf printf", sb_str(&sb));
    sb_free(&sb);

    check(utf8_width("abc") == 3, "ascii width", NULL);
    check(utf8_width("héllo") == 5, "accented width", NULL);
    check(utf8_width("日本語") == 6, "CJK width is 2 per char", NULL);
    int used = 0;
    size_t n = utf8_truncate("abcdef", 3, &used);
    check(n == 3 && used == 3, "truncate in the middle", NULL);
    n = utf8_truncate("日本語", 4, &used);
    check(n == 6 && used == 4, "truncate never splits a wide char", NULL);

    sb_init(&sb);
    sb_add_padded(&sb, "abcdef", 4, true);
    check(strcmp(sb_str(&sb), "abc\xe2\x80\xa6") == 0, "padding adds an ellipsis", sb_str(&sb));
    sb_free(&sb);

    StrSet set;
    ss_init(&set);
    ss_add(&set, "one");
    ss_add(&set, "two");
    ss_add(&set, "one");
    check(set.len == 2 && ss_has(&set, "one") && !ss_has(&set, "three"),
          "the selection set deduplicates", NULL);
    ss_del(&set, "one");
    check(!ss_has(&set, "one") && ss_has(&set, "two"), "and deletes", NULL);
    for (int i = 0; i < 5000; i++) {
        char key[32];
        snprintf(key, sizeof key, "k%d", i);
        ss_add(&set, key);
    }
    check(ss_has(&set, "k4999") && set.len == 5001, "and grows past its first capacity", NULL);
    ss_free(&set);
}

static void test_timing(void)
{
    puts("speed");
    char *root = mkdtemp_copy();
    make_tree(root, 20000);
    ListOpts opts = {.show_hidden = true, .sort = SORT_NAME, .filter = NULL};
    struct timespec start, end;
    clock_gettime(CLOCK_MONOTONIC, &start);
    Listing *listing = listing_read(root, &opts);
    clock_gettime(CLOCK_MONOTONIC, &end);
    double ms = (double)(end.tv_sec - start.tv_sec) * 1000.0 +
                (double)(end.tv_nsec - start.tv_nsec) / 1e6;
    char detail[96];
    snprintf(detail, sizeof detail, "%.0f ms for %zu entries", ms, listing->len);
    check(listing->len == 20001 && ms < 400.0, "a 20k folder lists in well under 400 ms",
          detail);

    /* the names live in an arena: if growing it ever moved, these pointers would
     * dangle and the app would show garbage or crash -- check every one */
    StrSet names;
    ss_init(&names);
    size_t statable = 0;
    for (size_t i = 0; i < listing->len; i++) {
        ss_add(&names, listing->items[i].name);
        char path[4096];
        entry_path_into(listing, &listing->items[i], path, sizeof path);
        struct stat st;
        if (stat(path, &st) == 0)
            statable++;
    }
    char counts[64];
    snprintf(counts, sizeof counts, "%zu unique of %zu, %zu statable", names.len,
             listing->len, statable);
    check(names.len == listing->len, "every name is intact after 20k appends", counts);
    check(statable == listing->len, "every entry still resolves to a real path", counts);
    ss_free(&names);
    listing_free(listing);
    free(root);
}

int main(void)
{
    /* mbrtowc/wcwidth need the locale before UTF-8 widths mean anything */
    setlocale(LC_ALL, "");
    test_util();
    test_listing();
    test_unique_dest();
    test_ops();
    test_trash();
    test_preview();
    test_uris_and_clipboard();
    test_drawing_safety();
    test_device_parsing();
    test_device_watcher();
    test_timing();
    if (failures > 0) {
        printf("\n%d check(s) failed\n", failures);
        return 1;
    }
    printf("\nall engine checks passed\n");
    return 0;
}

/* ------------------------------------------------------------------ devices */

static const char *LSBLK_FIXTURE =
    "NAME=\"sda\" PATH=\"/dev/sda\" LABEL=\"\" FSTYPE=\"\" SIZE=\"16G\" TYPE=\"disk\""
    " RM=\"1\" HOTPLUG=\"1\" MOUNTPOINTS=\"\"\n"
    "NAME=\"sda1\" PATH=\"/dev/sda1\" LABEL=\"USBSTICK\" FSTYPE=\"vfat\" SIZE=\"16G\""
    " TYPE=\"part\" RM=\"1\" HOTPLUG=\"1\" MOUNTPOINTS=\"%s\"\n"
    "NAME=\"sdb1\" PATH=\"/dev/sdb1\" LABEL=\"TWO\" FSTYPE=\"exfat\" SIZE=\"32G\""
    " TYPE=\"part\" RM=\"1\" HOTPLUG=\"1\" MOUNTPOINTS=\"/media/one\\x0a/media/two\"\n"
    "NAME=\"nvme0n1p3\" PATH=\"/dev/nvme0n1p3\" LABEL=\"fedora\" FSTYPE=\"btrfs\""
    " SIZE=\"143G\" TYPE=\"part\" RM=\"0\" HOTPLUG=\"0\" MOUNTPOINTS=\"/home\\x0a/\"\n"
    "NAME=\"zram0\" PATH=\"/dev/zram0\" LABEL=\"zram0\" FSTYPE=\"swap\" SIZE=\"8G\""
    " TYPE=\"disk\" RM=\"0\" HOTPLUG=\"1\" MOUNTPOINTS=\"[SWAP]\"\n";

static const char *LSUSB_PIXEL =
    "Bus 001 Device 001: ID 1d6b:0002 Linux Foundation 2.0 root hub\n"
    "Bus 003 Device 013: ID 18d1:4ee1 Google Pixel (MTP)\n";

static const char *GIO_MOUNTS =
    "Drive(0): HFM256GDGTNG\n"
    "  Type: GProxyDrive (GProxyVolumeMonitorUDisks2)\n"
    "Mount(0): Redmi Note 13 -> mtp://[usb:003,013]/\n"
    "  Type: GProxyVolumeMonitorMTP\n"
    "Mount(1): Files -> sftp://server/\n"
    "  Type: GProxyVolumeMonitorSftp\n";

static const char *GIO_VOLUMES =
    "Drive(0): HFM256GDGTNG\n"
    "  Type: GProxyDrive (GProxyVolumeMonitorUDisks2)\n"
    "  Volume(0): Redmi Note 13\n"
    "    Type: GProxyVolume (GProxyVolumeMonitorMTP)\n";

static void test_device_parsing(void)
{
    puts("devices: parsing");
    char payload[2048];
    snprintf(payload, sizeof payload, LSBLK_FIXTURE, "/media/me/USBSTICK");
    DeviceList list;
    devices_list_init(&list);
    size_t count = devices_parse_lsblk(payload, &list);
    check(count == 2, "only the removable filesystems are kept", "");
    check(strncmp(list.items[0].name, "USBSTICK", 8) == 0,
          "a stick is named by its label and size", list.items[0].name);
    check(strcmp(list.items[0].path, "/media/me/USBSTICK") == 0, "and knows where it is", list.items[0].path);
    check(!list.items[0].unmounted, "a mounted partition is not marked unmounted", "");
    check(strcmp(list.items[1].path, "/media/one") == 0,
          "only the first mountpoint is used", list.items[1].path);

    const char *no_devices = "NAME=\"nvme0n1\" PATH=\"/dev/nvme0n1\" LABEL=\"\""
                             " FSTYPE=\"\" SIZE=\"1G\" TYPE=\"disk\" RM=\"0\""
                             " HOTPLUG=\"0\" MOUNTPOINTS=\"\"\n";
    DeviceList empty;
    devices_list_init(&empty);
    check(devices_parse_lsblk(no_devices, &empty) == 0, "an internal disk is not offered", "");
    devices_list_free(&empty);

    char **uris = NULL;
    size_t uri_count = devices_parse_lsusb_phones(LSUSB_PIXEL, &uris);
    check(uri_count == 2, "a phone gives two candidate URIs", "");
    check(uri_count > 0 && strcmp(uris[0], "mtp://[usb:003,013]/") == 0,
          "with the address gvfs needs", uri_count > 0 ? uris[0] : "");
    for (size_t i = 0; i < uri_count; i++)
        free(uris[i]);
    free(uris);

    DeviceList phones;
    devices_list_init(&phones);
    check(devices_parse_gio_mounts(GIO_MOUNTS, &phones) == 1,
          "only MTP/gphoto mounts count as phones", NULL);
    check(phones.len == 1 && strcmp(phones.items[0].uri, "mtp://[usb:003,013]/") == 0,
          "with the URI to unmount later", phones.len ? phones.items[0].uri : "");
    check(phones.len == 1 && strcmp(phones.items[0].name, "Redmi Note 13") == 0,
          "and a readable name", phones.len ? phones.items[0].name : "");
    devices_list_free(&phones);

    char **names = NULL;
    check(devices_parse_gio_volume_names(GIO_VOLUMES, &names) == 1 &&
              strcmp(names[0], "Redmi Note 13") == 0,
          "volume names come from the MTP monitor", names != NULL ? names[0] : "");
    for (size_t i = 0; names != NULL && i < 1; i++)
        free(names[i]);
    free(names);
    devices_list_free(&list);
}

/* A fake machine: `stick` says whether the stick is plugged in and mounted. */
static bool stick_present, stick_mounted;
static int mount_attempts;
static char *mount_point;

static int fake_runner(const char *const argv[], double timeout, char **output)
{
    (void)timeout;
    if (output != NULL)
        *output = NULL;
    if (strcmp(argv[0], "lsblk") == 0) {
        if (!stick_present)
            return 0; /* nothing at all */
        char payload[1024];
        snprintf(payload, sizeof payload,
                 "NAME=\"sda1\" PATH=\"/dev/sda1\" LABEL=\"STICK\" FSTYPE=\"vfat\""
                 " SIZE=\"16G\" TYPE=\"part\" RM=\"1\" HOTPLUG=\"1\""
                 " MOUNTPOINTS=\"%s\"\n",
                 stick_mounted ? mount_point : "");
        if (output != NULL)
            *output = xstrdup(payload);
        return 0;
    }
    if (strcmp(argv[0], "lsusb") == 0)
        return 0;
    if (strcmp(argv[0], "udisksctl") == 0 && strcmp(argv[1], "mount") == 0) {
        mount_attempts++;
        stick_mounted = true;
        if (output != NULL)
            *output = xasprintf("Mounted %s at %s.\n", argv[3], mount_point);
        return 0;
    }
    if (strcmp(argv[0], "udisksctl") == 0 && strcmp(argv[1], "unmount") == 0) {
        stick_mounted = false;
        return 0;
    }
    return 1;
}

static void test_device_watcher(void)
{
    puts("devices: the watcher");
    mount_point = mkdtemp_copy(); /* a real directory, so devices_mount accepts it */
    devices_set_runner(fake_runner);
    DevWatcher *watcher = devices_watch_new();

    stick_present = false;
    devices_poll_once(watcher);
    size_t count = 0;
    Device *fresh = devices_take_new(watcher, &count);
    check(count == 0, "an empty machine reports nothing", "");
    free(fresh);

    /* plug the stick in: it appears unmounted, so the watcher mounts it */
    stick_present = true;
    stick_mounted = false;
    devices_poll_once(watcher);
    fresh = devices_take_new(watcher, &count);
    check(mount_attempts == 1, "a new stick is mounted", "");
    check(count == 1 && strcmp(fresh[0].path, mount_point) == 0,
          "and reported with the path it landed on", count ? fresh[0].path : "");
    free(fresh);

    /* the user ejects it: it must not come straight back (the Python bug) */
    stick_mounted = false;
    devices_watch_forget(watcher, mount_point);
    devices_poll_once(watcher);
    fresh = devices_take_new(watcher, &count);
    check(mount_attempts == 1, "an ejected stick is not re-mounted", "1 mount attempt");
    check(count == 0, "and no tab is opened for it again", "");
    free(fresh);

    /* unplug and replug: the device is new again, so it is mounted again */
    stick_present = false;
    devices_poll_once(watcher);
    free(devices_take_new(watcher, &count));
    stick_present = true;
    stick_mounted = false;
    devices_poll_once(watcher);
    fresh = devices_take_new(watcher, &count);
    check(mount_attempts == 2, "a re-plugged stick is mounted again", "2 mount attempts");
    free(fresh);

    devices_watch_stop(watcher);
    devices_set_runner(NULL);
    free(mount_point);
    mount_point = NULL;
}

/* ------------------------------------------------------ uris and clipboard */

static void test_uris_and_clipboard(void)
{
    puts("paths and the clipboard");

    char *path = path_from_uri("file:///home/me/notes.txt");
    check(strcmp(path, "/home/me/notes.txt") == 0, "a file:// URI becomes a path", path);
    free(path);

    path = path_from_uri("file:///home/me/My%20Documents/a%2Bb.txt");
    check(strcmp(path, "/home/me/My Documents/a+b.txt") == 0,
          "percent escapes are decoded", path);
    free(path);

    path = path_from_uri("/already/a/path");
    check(strcmp(path, "/already/a/path") == 0, "a plain path is left alone", path);
    free(path);

    path = path_from_uri("file://localhost/tmp/x");
    check(strcmp(path, "/tmp/x") == 0, "file://localhost/ is understood", path);
    free(path);

    char *uri = uri_from_path("/home/me/My Documents/a+b.txt");
    check(strcmp(uri, "file:///home/me/My%20Documents/a%2Bb.txt") == 0,
          "and back again, encoded", uri);
    free(uri);

    check(have_program("sh"), "have_program finds a real program", "sh");
    check(!have_program("definitely-not-a-program-xyz"), "and misses a fake one", "");

    /* the clipboard payload GNOME reads: one file:// URI per line, CRLF, blank line */
    char *root = mkdtemp_copy();
    char *one = join(root, "plain.txt");
    char *two = join(root, "with space.txt");
    write_file(one, "a");
    write_file(two, "b");
    char *paths[2] = {one, two};
    char *list = clipboard_uri_list(paths, 2);
    char *one_uri = uri_from_path(one);
    char *two_uri = uri_from_path(two);
    char *expected = xasprintf("%s\r\n%s\r\n\r\n", one_uri, two_uri);
    check(strcmp(list, expected) == 0, "a text/uri-list is built for the desktop",
          strstr(list, "%20") != NULL ? "space is encoded" : "space NOT encoded");
    free(expected);
    free(one_uri);
    free(two_uri);
    free(list);
    free(one);
    free(two);
    free(root);
}

static void test_drawing_safety(void)
{
    puts("drawing a name that fights back");
    StrBuf sb;
    sb_init(&sb);
    sb_add_sanitized(&sb, "tab\there\nand there");
    check(strcmp(sb_str(&sb), "tab?here?and there") == 0,
          "tabs and newlines in a name become '?'", sb_str(&sb));
    sb_free(&sb);

    sb_init(&sb);
    sb_add_sanitized(&sb, "üñïçødé 名前.txt");
    check(strcmp(sb_str(&sb), "üñïçødé 名前.txt") == 0, "and real text is untouched",
          sb_str(&sb));
    sb_free(&sb);
}
