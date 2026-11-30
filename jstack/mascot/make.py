"""Chipolata's pixel art: writes term/*.ans (truecolor half-blocks) and svg/favicon-16.svg, svg/favicon-32.svg.

Run from anywhere: python3 jstack/mascot/make.py. The plain ASCII poses in term/*.txt are drawn by hand.
"""
from pathlib import Path

HERE = Path(__file__).parent
W, H = 30, 16  # a pose's pixel map; the keyline adds one pixel round it, so 32 columns by 9 lines

# The palette: Sketchbook's tokens. "o" is the keyline, added round the dog so it reads on a dark terminal.
COLOURS = {
    "k": "#26313D",  # coat: ink
    "t": "#FBD1A2",  # tan points: apricot
    "w": "#FBF9F1",  # eye: paper
    "q": "#76818D",  # ear edge, haunch, wag and snores: ink-quiet
    "p": "#F6B8C7",  # tongue: rose
    "s": "#E8D9BC",  # basket: sand
    "b": "#A6D3EF",  # blanket: sky
    "y": "#F0E49B",  # favicon tile: lemon
    "o": "#A6B0BA",  # keyline: ink-faint, a thin light edge on a dark terminal
}

# The head, facing right: tan brow over the eye, a long snout with a tan muzzle, and an ink-quiet ear
# hanging behind the cheek. Rows 0 to 5; the neck and ear tip carry on in each pose.
HEAD = [
    "......................kkk.....",
    ".....................kkkkk....",
    "....................qqkktkk...",
    "...................qqqkkwkkkkk",
    "...................qqqkkkktttk",
    "...................qqqkkkttt..",
]
NECK = "...................qqkkkk....."

# A long body on short legs, tan chest at the front. Rows 7 to 12.
BODY = [
    "..kkkkkkkkkkkkkkkkkkkkkk......",
    "...kkkkkkkkkkkkkkkkkkkkt......",
    "...kkkkkkkkkkkkkkkkkkktt......",
    "...kkkkkkkkkkkkkkkkkkkkt......",
    "...kkkkkkkkkkkkkkkkkkkk.......",
    "....kkkkkkkkkkkkkkkkkk........",
]

LEGS = [
    "....kkk...........kkk.........",
    "....kkk...........kkk.........",
    "....tttt..........tttt........",
]


def tail(rows, *spots):
    """Paints the tail: (row, first column, last column) runs of coat on the left of a pose."""
    rows = list(rows)
    for y, a, b in spots:
        rows[y] = rows[y][:a] + "k" * (b - a + 1) + rows[y][b + 1:]
    return rows


STAND = tail(HEAD + [NECK] + BODY + LEGS, (4, 0, 0), (5, 0, 1), (6, 1, 2))

POSES = {
    # Rump down at the back, the back sloping up to the shoulders, front legs straight under the chest.
    "sitting": [
        *HEAD,
        ".................kkqqkkkk.....",
        "..............kkkkkkkkkt......",
        "...........kkkkkkkkkkkkt......",
        ".........kkkkkkkkkkkkkkt......",
        ".......kkkkkkkkkkkkkkkk.......",
        "......kkkqqkkkkkkkkkkk........",
        ".....kkkkkkqkk.....kkk........",
        "....kkkkkkkkqk.....kkk........",
        "k...kkkkkkkkqk.....kkk........",
        "kkkkkkkkkkkttttt...tttt.......",
    ],
    "trotting-1": STAND[:13] + [
        "....kkk...........kkk.........",
        "...kkk.............kkk........",
        "..tttt.............tttt.......",
    ],
    "trotting-2": tail(HEAD + STAND[6:7] + BODY, (5, 0, 0), (6, 1, 2)) + [
        ".....kkk........kkk...........",
        "......kkk......kkk............",
        "......tttt.....tttt...........",
    ],
    "sniffing": tail([
        "...........................kk.",
        "..........................kkk.",
        ".....................kkkkkkkt.",
        "....................kkktkkktt.",
        "...................qkkkwkktt..",
        "..................qqqkkkt.....",
        "..................qqqkkk......",
        "..kkkkkkkkkkkkkkkkqqkkkk......",
    ] + BODY[1:] + LEGS, (4, 0, 0), (5, 0, 1), (6, 1, 2)),
    "tail-going": [
        "q...q.................kkk.....",
        "q...q................kkkkk....",
        "q.k.q...............qqkktkk...",
        "..kk...............qqqkkwkkkkk",
        "..kk...............qqqkkkktttk",
        "..kk...............qqqkkkttp..",
        "..kk...............qqkkkk.p...",
    ] + BODY + LEGS,
    "ears-flat": [
        "..............................",
        "..............................",
        "......................kkk.....",
        "..................qqqqkkkk....",
        "....................qqkktkk...",
        ".....................kkkwkkkkk",
        "....................kkkkkktttk",
        "..kkkkkkkkkkkkkkkkkkkkkkkttt..",
        "..kkkkkkkkkkkkkkkkkkkkkt......",
        ".k.kkkkkkkkkkkkkkkkkkktt......",
        ".k.kkkkkkkkkkkkkkkkkkkkt......",
        "k..kkkkkkkkkkkkkkkkkkkk.......",
        "....kkkkkkkkkkkkkkkkkk........",
    ] + LEGS,
    "asleep": [
        ".........................qqqq.",
        "...........................q..",
        "..........................q...",
        ".....................qqq.qqqq.",
        "......................q.......",
        ".......kkkkkkk.......qqq......",
        ".....kkkkkkkkkkk..............",
        "....kkkkkkkkkkkkkk...kkkk.....",
        "...bkkkkkkkkkkkkkkk.kkkktkk...",
        "..bbkkkkkkkkkkkkkkkqqkkqqkkkk.",
        "ssssssssssssssssssqqqkkkttttk.",
        ".sssssssssssssssssqqqsssssss..",
        "..ssssssssssssssssqqssssss....",
        "...ssssssssssssssssssssss.....",
        ".....sssssssssssssssssss......",
        ".......sssssssssssssss........",
    ],
}

FAVICON_16 = [
    "................",
    "................",
    "................",
    "................",
    "..........kkk...",
    ".k.......kkwkkk.",
    "..k......kkkttt.",
    "...kkkkkkkkk....",
    "..kkkkkkkkkkt...",
    "..kkkkkkkkkkk...",
    "...kkkkkkkkk....",
    "...k.......k....",
    "...tt......tt...",
    "................",
    "................",
    "................",
]


def keyline(rows):
    """Pads the map by one pixel and paints the keyline round every dog and basket pixel (not the marks)."""
    w = len(rows[0]) + 2
    grid = [["."] * w] + [["."] + list(r) + ["."] for r in rows] + [["."] * w]
    solid = lambda y, x: 0 <= y < len(grid) and 0 <= x < w and grid[y][x] not in ".qo"
    for y in range(len(grid)):
        for x in range(w):
            if grid[y][x] == "." and any(solid(y + dy, x + dx) for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1))):
                grid[y][x] = "o"
    return ["".join(r) for r in grid]


def rgb(c):
    h = COLOURS[c].lstrip("#")
    return ";".join(str(int(h[i:i + 2], 16)) for i in (0, 2, 4))


def halfblocks(rows):
    """Two pixel rows per text line: the top pixel is the foreground of an upper half block, the bottom one its background."""
    if len(rows) % 2:
        rows = rows + ["." * len(rows[0])]
    out = []
    for top, bot in zip(rows[::2], rows[1::2]):
        line = ""
        for a, b in zip(top, bot):
            if a == "." and b == ".":
                line += "\x1b[0m "
            elif b == ".":
                line += f"\x1b[0;38;2;{rgb(a)}m▀"
            elif a == ".":
                line += f"\x1b[0;38;2;{rgb(b)}m▄"
            else:
                line += f"\x1b[38;2;{rgb(a)};48;2;{rgb(b)}m▀"
        out.append(line.rstrip() + "\x1b[0m")
    return "\n".join(out) + "\n"


def pixel_svg(rows, size, title):
    """A favicon: a lemon tile, then one path per colour of horizontal runs."""
    runs = {}
    for y, row in enumerate(rows):
        x = 0
        while x < len(row):
            c, n = row[x], 1
            while x + n < len(row) and row[x + n] == c:
                n += 1
            if c != ".":
                runs.setdefault(c, []).append(f"M{x},{y}h{n}v1h-{n}z")
            x += n
    paths = "".join(f'<path fill="{COLOURS[c]}" d="{"".join(d)}"/>' for c, d in runs.items())
    r = size // 8
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" shape-rendering="crispEdges">'
            f"<title>{title}</title>"
            f'<rect width="{size}" height="{size}" rx="{r}" fill="{COLOURS["y"]}" shape-rendering="auto"/>{paths}</svg>\n')


if __name__ == "__main__":
    for name, rows in POSES.items():
        assert all(len(r) == W for r in rows) and len(rows) == H, name
        (HERE / "term" / f"{name}.ans").write_text(halfblocks(keyline(rows)))
    assert all(len(r) == 16 for r in FAVICON_16) and len(FAVICON_16) == 16
    (HERE / "svg" / "favicon-16.svg").write_text(pixel_svg(FAVICON_16, 16, "Chipolata"))
    # 32 px: the standing dog, one pixel each, centred on the tile.
    pad = ["." * 32] * 8
    (HERE / "svg" / "favicon-32.svg").write_text(pixel_svg(pad + [f".{r}." for r in STAND] + pad, 32, "Chipolata"))
