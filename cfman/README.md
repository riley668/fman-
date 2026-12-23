# cfman (source)

The project README — what it does, every key, the performance numbers and how the
tests work — is one level up: [../README.md](../README.md).

Developer notes that only matter while working in here:

```bash
make                # ./cfman, with debug symbols
make test           # engine checks (no terminal needed)
make ui-test        # layout and keys, headless through --dump
make session-test   # a scripted session on a real pty
make check          # all three
make release        # -Os and stripped, for copying into PATH
```

Build flags matter to one thing: `_GNU_SOURCE` is required (`qsort_r`, `realpath`,
`st_atim`), and header dependencies are tracked with `-MMD -MP` — without them a
changed struct leaves stale objects linked against the old layout, which once
looked exactly like "the listing is empty".
