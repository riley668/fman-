# cfman -- the file manager, in C, on ncursesw.
#
#   make            build ./cfman
#   make test            build and run the engine tests
#   make ui-test         layout and keys, headless (--dump)
#   make session-test    a scripted session on a real pty
#   make check           all three
#   make release         -Os + strip, for ~/.local/bin
#   make clean

CC      ?= cc
PKGS    ?= ncursesw
CFLAGS  ?= -std=c11 -O2 -g -Wall -Wextra -Wshadow -Wstrict-prototypes \
           -Wmissing-prototypes -Wpointer-arith -Wwrite-strings -D_GNU_SOURCE
CPPFLAGS += -MMD -MP $(shell pkg-config --cflags $(PKGS))
LDLIBS  += $(shell pkg-config --libs $(PKGS)) -pthread

SRC     := $(wildcard src/*.c)
# the engine is everything that does not need a terminal (or ncurses)
ENGINE  := src/util.c src/entry.c src/fsops.c src/trash.c src/preview.c \
           src/devices.c src/clipboard.c
OBJ     := $(SRC:.c=.o)
ENGOBJ  := $(ENGINE:.c=.o)

all: cfman

cfman: $(OBJ)
	$(CC) $(CFLAGS) $(LDFLAGS) -o $@ $(OBJ) $(LDLIBS)

src/%.o: src/%.c
	$(CC) $(CFLAGS) $(CPPFLAGS) -c -o $@ $<

# header dependencies: without these a changed struct leaves stale objects
# linked against the old layout, which is exactly how the arena fix first
# looked like a listing bug
-include $(OBJ:.o=.d)

tests/engine_test: tests/engine_test.c $(ENGOBJ)
	$(CC) $(CFLAGS) $(CPPFLAGS) -o $@ $^ -pthread
-include tests/engine_test.d

test: tests/engine_test
	./tests/engine_test

# the UI without a terminal: one frame per key, as text
ui-test: cfman
	python3 tests/ui_test.py

# a scripted session on a real pty: copy, trash, rename, undo, tabs
session-test: cfman
	python3 tests/session_test.py

check: test ui-test session-test

# a small, stripped binary for copying into PATH (-Os: 79 KB instead of 381 KB)
release:
	@$(MAKE) --no-print-directory clean >/dev/null
	@$(MAKE) --no-print-directory CFLAGS="-std=c11 -Os -D_GNU_SOURCE -Wall -Wextra" cfman >/dev/null
	@strip -o cfman.release cfman
	@du -h cfman.release | sed 's/^/  built /'

clean:
	rm -f src/*.o src/*.d cfman cfman.release tests/engine_test

.PHONY: all test ui-test session-test check release clean
