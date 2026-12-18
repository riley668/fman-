"""fman themes: the "carl" palette, taken from ~/.config/nchat/color.conf.

nchat (installed as `carl` here) keeps its colours in flat key=value form with empty
backgrounds, i.e. it draws on the terminal's own background and marks the selection
with `reverse`. These themes translate that palette to a full set of backgrounds so
fman looks like the same program, and keep a transparent variant for wallpapers.
"""

from __future__ import annotations

from textual.theme import Theme

# ---------------------------------------------------------------- the carl palette

C = {
    "fg": "#dedede",        # default_color_fg
    "dim": "#8a8a8a",       # dialog_shaded / help / attachment
    "dimmer": "#787878",    # history_text_sent
    "sand": "#d3c8b4",      # history_name_recv
    "sand_dark": "#b9a888", # history_name_recv_group
    "moss": "#b5c48f",      # history_name_sent
    "green": "#8fae72",     # history_text_recv
    "pale": "#d5e6c7",      # status / reaction
    "white": "#ffffff",     # entry / unread
    "charcoal": "#3a3a3a",  # body text for the clear (transparent) theme
    "graphite": "#2e2e2e",  # listborder
    "yellow": "#fdd633",    # usercolor 3
    "red": "#f28b82",       # usercolor 4
    "gray": "#c7c7c7",      # usercolor 5
}

# backgrounds are derived: carl leaves them empty (terminal default), so fman supplies
# a warm near-black that keeps the same low-contrast, paper-on-slate feel
BG = "#1a1a17"
SURFACE = "#1f201c"
PANEL = "#24251f"
BOOST = "#2e2e2e"

CARL = Theme(
    name="carl",
    primary=C["sand"],
    secondary=C["sand_dark"],
    accent="#6c7a52",  # moss, darkened so #dedede text sits on it comfortably
    success=C["green"],
    warning=C["yellow"],
    error=C["red"],
    foreground=C["fg"],
    background=BG,
    surface=SURFACE,
    panel=PANEL,
    boost=BOOST,
    dark=True,
)

CARL_CLEAR = Theme(
    name="carl-clear",
    primary=C["sand"],
    secondary=C["sand_dark"],
    accent="#55603f",
    success=C["green"],
    warning=C["yellow"],
    error=C["red"],
    # the clear theme sits on the terminal's own background, so the carl near-white
    # text disappears: use a dark grey instead
    foreground=C["charcoal"],
    background="transparent",  # let the terminal/wallpaper show through
    surface="transparent",
    panel="#00000055",
    boost="#2e2e2e88",
    dark=True,
)

# ---------------------------------------------------------------- osaka jade
# The jade theme Omarchy shipped before Jade Horse, taken from its colors.toml
# (https://github.com/omacom/omarchy-osaka-jade-theme). Slot mapping follows the carl
# themes: parchment text, sage for links and glyphs, bright parchment for folders.
OJ = {
    "bg": "#111c18",
    "darker_bg": "#090f0d",
    "lighter_bg": "#23372b",
    "fg": "#c1c497",
    "dark_fg": "#81b8a8",
    "light_fg": "#d6d5bc",
    "bright_fg": "#f7e8b2",
    "accent": "#509475",
    "selection": "#32473b",
    "muted": "#53685b",
    "red": "#ff5345",
    "green": "#549e6a",
    "bright_green": "#63b07a",
    "yellow": "#e5c736",
    "cyan": "#2dd5b7",
    "magenta": "#d2689c",
}

OSAKA_JADE = Theme(
    name="osaka-jade",
    primary=OJ["fg"],
    secondary=OJ["dark_fg"],
    accent="#2b5745",  # the #509475 jade, darkened so parchment text sits on the cursor
    success=OJ["green"],
    warning=OJ["yellow"],
    error=OJ["red"],
    foreground=OJ["fg"],
    background=OJ["darker_bg"],  # the CSS paints the screen with $surface, not $background
    surface=OJ["bg"],
    panel="#1b2b25",  # between the page and Omarchy's lighter_background
    boost=OJ["selection"],
    dark=True,
)

OSAKA_JADE_ROWS = {
    "dir": f"bold {OJ['bright_fg']}",
    "exec": OJ["bright_green"],
    "link": OJ["dark_fg"],
    "size": "#697a67",  # muted jade, lifted off the page so sizes stay legible
    "mtime": OJ["muted"],
    "marker": OJ["yellow"],
    "glyph": OJ["dark_fg"],
}

# ------------------------------------------------------------------- row palette

CARL_ROWS = {
    "dir": f"bold {C['sand']}",
    "exec": C["moss"],
    "link": C["sand_dark"],
    "size": C["dim"],
    "mtime": C["dimmer"],
    "marker": C["yellow"],
    "glyph": C["sand_dark"],
}

DEFAULT_ROWS = {
    "dir": "bold cyan",
    "exec": "green",
    "link": "magenta",
    "size": "dim",
    "mtime": "dim",
    "marker": "yellow",
    "glyph": "cyan",
}

# carl-clear sits on the terminal's own (usually light) background, so the sand names of
# the solid carl theme vanish there: entries are drawn in the charcoal body colour
# instead, and no entry text is left near-white.
CARL_CLEAR_ROWS = {
    "dir": f"bold {C['charcoal']}",
    "exec": f"bold {C['charcoal']}",
    "link": C["charcoal"],
    "size": C["dim"],
    "mtime": C["dimmer"],
    "marker": C["yellow"],
    "glyph": C["charcoal"],
}

PALETTES = {
    "carl": CARL_ROWS,
    "carl-clear": CARL_CLEAR_ROWS,
    "osaka-jade": OSAKA_JADE_ROWS,
}

THEME_ORDER = [
    "carl",
    "carl-clear",
    "osaka-jade",
    "textual-dark",
    "gruvbox",
    "tokyo-night",
    "nord",
    "catppuccin-mocha",
    "rose-pine",
    "textual-light",
    "catppuccin-latte",
]


def palette_for(theme: str | None) -> dict[str, str]:
    """Row colours for the active theme (falls back to the stock Textual look)."""
    return PALETTES.get(theme or "", DEFAULT_ROWS)


def register(app) -> None:
    """Teach an app about the carl themes."""
    app.register_theme(CARL)
    app.register_theme(CARL_CLEAR)
    app.register_theme(OSAKA_JADE)
