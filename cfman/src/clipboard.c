#include "clipboard.h"

#include "util.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

/* GNOME's file managers read text/uri-list; plain xclip needs to be told. */
static const char *clipboard_program(void)
{
    if (getenv("WAYLAND_DISPLAY") != NULL && have_program("wl-copy"))
        return "wl-copy";
    if (getenv("DISPLAY") != NULL) {
        if (have_program("xclip"))
            return "xclip";
        if (have_program("xsel"))
            return "xsel";
    }
    return NULL;
}

const char *clipboard_tool(void)
{
    return clipboard_program();
}

char *clipboard_uri_list(char **paths, size_t count)
{
    StrBuf out;
    sb_init(&out);
    for (size_t i = 0; i < count; i++) {
        char *absolute = realpath(paths[i], NULL);
        char *uri = uri_from_path(absolute != NULL ? absolute : paths[i]);
        sb_add(&out, uri);
        sb_add(&out, "\r\n");
        free(absolute);
        free(uri);
    }
    sb_add(&out, "\r\n"); /* the list is terminated by a blank line */
    char *result = xstrdup(sb_str(&out));
    sb_free(&out);
    return result;
}

typedef struct {
    char **paths;
    size_t count;
} ClipJob;

/* Write `payload` to the tool's stdin and wait, but never longer than a couple of
 * seconds: a clipboard tool that hangs is not worth a frozen file manager. */
static bool feed_tool(const char *program, const char *payload)
{
    int fds[2];
    if (pipe(fds) != 0)
        return false;
    pid_t pid = fork();
    if (pid < 0) {
        close(fds[0]);
        close(fds[1]);
        return false;
    }
    if (pid == 0) {
        close(fds[1]);
        dup2(fds[0], STDIN_FILENO);
        close(fds[0]);
        /* keep stdout/stderr off the tty so a chatty tool cannot corrupt the screen */
        int null_fd = open("/dev/null", O_RDWR);
        if (null_fd >= 0) {
            dup2(null_fd, STDOUT_FILENO);
            dup2(null_fd, STDERR_FILENO);
            if (null_fd > STDERR_FILENO)
                close(null_fd);
        }
        setsid();
        if (strcmp(program, "wl-copy") == 0)
            execlp("wl-copy", "wl-copy", "--type", "text/uri-list", (char *)NULL);
        else if (strcmp(program, "xclip") == 0)
            execlp("xclip", "xclip", "-selection", "clipboard", "-t", "text/uri-list",
                   "-i", (char *)NULL);
        else
            execlp("xsel", "xsel", "--clipboard", "--input", (char *)NULL);
        _exit(127);
    }
    close(fds[0]);

    size_t total = strlen(payload), written = 0;
    struct timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    while (written < total) {
        ssize_t n = write(fds[1], payload + written, total - written);
        if (n < 0) {
            if (errno == EINTR)
                continue;
            break; /* EPIPE: the tool is gone; waitpid below reaps it */
        }
        written += (size_t)n;
        struct timespec now;
        clock_gettime(CLOCK_MONOTONIC, &now);
        double elapsed = (double)(now.tv_sec - start.tv_sec) +
                         (double)(now.tv_nsec - start.tv_nsec) / 1e9;
        if (elapsed > 2.0)
            break;
    }
    close(fds[1]);

    for (int attempt = 0; attempt < 40; attempt++) {
        int status = 0;
        pid_t done = waitpid(pid, &status, WNOHANG);
        if (done == pid)
            return WIFEXITED(status) && WEXITSTATUS(status) == 0;
        struct timespec pause = {0, 50 * 1000 * 1000};
        nanosleep(&pause, NULL);
    }
    kill(pid, SIGKILL);
    waitpid(pid, NULL, 0);
    return false;
}

static void *clipboard_thread(void *arg)
{
    ClipJob *job = arg;
    const char *program = clipboard_program();
    if (program != NULL) {
        char *payload = clipboard_uri_list(job->paths, job->count);
        feed_tool(program, payload);
        free(payload);
    }
    for (size_t i = 0; i < job->count; i++)
        free(job->paths[i]);
    free(job->paths);
    free(job);
    return NULL;
}

bool clipboard_copy_files(char **paths, size_t count)
{
    if (paths == NULL || count == 0 || clipboard_program() == NULL)
        return false;
    ClipJob *job = xcalloc(1, sizeof *job);
    job->paths = xmalloc(count * sizeof *job->paths);
    for (size_t i = 0; i < count; i++)
        job->paths[i] = xstrdup(paths[i]);
    job->count = count;

    pthread_t thread;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    int created = pthread_create(&thread, &attr, clipboard_thread, job);
    pthread_attr_destroy(&attr);
    if (created != 0) {
        for (size_t i = 0; i < count; i++)
            free(job->paths[i]);
        free(job->paths);
        free(job);
        return false;
    }
    return true;
}
