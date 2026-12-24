/* Key decoding: ncurses hands back KEY_* for the special keys, and raw bytes for
 * everything the terminal sends as an escape sequence. This normalises both into
 * one integer space so the app has a single switch to read. */
#ifndef CFMAN_KEYS_H
#define CFMAN_KEYS_H

enum key_code {
    K_NONE = 0,
    K_UP = 0x100, K_DOWN, K_LEFT, K_RIGHT, K_HOME, K_END, K_PGUP, K_PGDN,
    K_ENTER, K_BACKSPACE, K_DELETE, K_SDEL, K_ESC, K_TAB, K_STAB,
    K_F1, K_F2, K_F3, K_F4, K_F5, K_F6, K_F7, K_F8, K_F9, K_F10, K_F11, K_F12,
    K_TABNEXT, K_TABPREV,
    K_MOUSE_UP, K_MOUSE_DOWN, K_CLICK, K_DCLICK, K_RESIZE,
    K_ALT_BASE = 0x1000, /* K_ALT_BASE + 'x' for alt+x */
    K_CTRL_BASE = 0x2000 /* K_CTRL_BASE + 'x' for ctrl+x */
};

/* Teach ncurses the sequences it does not know by default. Call once. */
void keys_setup(void);

/* Next key, or K_NONE when none is waiting (the input is non-blocking). */
int keys_next(void);

/* Key at column/index of the last click, or -1 when there was none. */
int keys_click_y(void);

#endif /* CFMAN_KEYS_H */
