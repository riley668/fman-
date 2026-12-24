#include "keys.h"

#include <errno.h>
#include <ncurses.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int click_y = -1;

void keys_setup(void)
{
    /* make ESC come through immediately instead of waiting for a sequence */
    set_escdelay(25);
    /* sequences ncurses cannot name on its own */
    define_key("\033[3;2~", KEY_SDC);        /* shift+delete */
    define_key("\033[5;5~", KEY_SPREVIOUS);  /* ctrl+pageup */
    define_key("\033[6;5~", KEY_SNEXT);      /* ctrl+pagedown */
    define_key("\033[Z", KEY_BTAB);          /* shift+tab */
    mousemask(ALL_MOUSE_EVENTS | REPORT_MOUSE_POSITION, NULL);
    mouseinterval(200);
}

static int translate(int ch)
{
    switch (ch) {
    case ERR:
        return K_NONE;
    case KEY_UP:
        return K_UP;
    case KEY_DOWN:
        return K_DOWN;
    case KEY_LEFT:
        return K_LEFT;
    case KEY_RIGHT:
        return K_RIGHT;
    case KEY_HOME:
        return K_HOME;
    case KEY_END:
        return K_END;
    case KEY_PPAGE:
        return K_PGUP;
    case KEY_NPAGE:
        return K_PGDN;
    case KEY_SPREVIOUS: /* ctrl+pageup */
        return K_TABPREV;
    case KEY_SNEXT: /* ctrl+pagedown */
        return K_TABNEXT;
    case '\n':
    case '\r':
    case KEY_ENTER:
        return K_ENTER;
    case KEY_BACKSPACE:
    case 127:
    case 8:
        return K_BACKSPACE;
    case KEY_DC:
        return K_DELETE;
    case KEY_SDC:
        return K_SDEL;
    case 27:
        return K_ESC;
    case '\t':
        return K_TAB;
    case KEY_BTAB:
        return K_STAB;
    case KEY_F(1):
        return K_F1;
    case KEY_F(2):
        return K_F2;
    case KEY_F(3):
        return K_F3;
    case KEY_F(4):
        return K_F4;
    case KEY_F(5):
        return K_F5;
    case KEY_F(6):
        return K_F6;
    case KEY_F(7):
        return K_F7;
    case KEY_F(8):
        return K_F8;
    case KEY_F(9):
        return K_F9;
    case KEY_F(10):
        return K_F10;
    case KEY_F(11):
        return K_F11;
    case KEY_F(12):
        return K_F12;
    case KEY_RESIZE:
        return K_RESIZE;
    default:
        break;
    }
    if (ch >= 1 && ch <= 26) /* ctrl+a .. ctrl+z */
        return K_CTRL_BASE + 'a' + (ch - 1);
    if (ch >= 32 && ch < 256)
        return ch;
    return K_NONE;
}

int keys_next(void)
{
    int ch = getch();
    if (ch == ERR)
        return K_NONE;

    if (ch == KEY_MOUSE) {
        MEVENT event;
        if (getmouse(&event) != OK)
            return K_NONE;
        click_y = event.y;
        if (event.bstate & BUTTON1_DOUBLE_CLICKED)
            return K_DCLICK;
        if (event.bstate & BUTTON1_CLICKED)
            return K_CLICK;
        if (event.bstate & BUTTON4_PRESSED)
            return K_MOUSE_UP;
        if (event.bstate & BUTTON5_PRESSED)
            return K_MOUSE_DOWN;
        return K_NONE;
    }
    click_y = -1;

    int key = translate(ch);
    if (key == K_ESC) {
        /* alt+<char> arrives as ESC then the character: peek without waiting */
        nodelay(stdscr, TRUE);
        int next = getch();
        timeout(50); /* back to the main loop's poll interval */
        if (next != ERR) {
            int inner = translate(next);
            if (inner > 0 && inner < 0x100)
                return K_ALT_BASE + inner;
            return inner; /* not an alt combo after all */
        }
        return K_ESC;
    }
    return key;
}

int keys_click_y(void)
{
    return click_y;
}
