/* The dialogs: a one-line prompt, a yes/no question, the clash question, the
 * transfer progress box and the help panel. Each one owns the keyboard while it
 * is up, exactly like a modal window. */
#ifndef CFMAN_DIALOG_H
#define CFMAN_DIALOG_H

#include <stdbool.h>
#include <stddef.h>

#include "app.h"

/* Returns 1 when confirmed (buffer holds the text), 0 on cancel. */
int dialog_prompt(App *app, const char *title, const char *hint, char *buffer,
                  size_t size);
bool dialog_confirm(App *app, const char *question, bool danger);
/* Zero or more lines to show above the question. */
bool dialog_confirm_lines(App *app, const char *question, const char **lines,
                          size_t line_count, bool danger);
/* The clash question: returns a CONFLICT_* value. */
int dialog_conflict(App *app, const char *source, const char *target);
/* Run a transfer to completion, drawing its progress. Returns when the job ends. */
void dialog_transfer(App *app, Transfer *job);
void dialog_help(App *app);
/* Run `fn(ctx)` on a worker thread while a box counts the time. */
void dialog_busy(App *app, const char *title, const char *what,
                 void (*fn)(void *ctx), void *ctx);
/* Sticks and phones: Enter opens, e ejects, r rescans. */
void dialog_devices(App *app);

#endif /* CFMAN_DIALOG_H */
