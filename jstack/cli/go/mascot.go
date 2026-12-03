package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const mascotWidth, mascotHeight = 30, 16

var mascotColours = map[byte]uint32{
	'k': 0x26313D, // coat
	't': 0xFBD1A2, // tan points
	'w': 0xFBF9F1, // eye
	'q': 0x76818D, // ear edge, haunch, wag and snores
	'p': 0xF6B8C7, // tongue
	's': 0xE8D9BC, // basket
	'b': 0xA6D3EF, // blanket
	'y': 0xF0E49B, // favicon tile
	'o': 0xA6B0BA, // keyline
}

var mascotHead = []string{
	"......................kkk.....",
	".....................kkkkk....",
	"....................qqkktkk...",
	"...................qqqkkwkkkkk",
	"...................qqqkkkktttk",
	"...................qqqkkkttt..",
}

const mascotNeck = "...................qqkkkk....."

var mascotBody = []string{
	"..kkkkkkkkkkkkkkkkkkkkkk......",
	"...kkkkkkkkkkkkkkkkkkkkt......",
	"...kkkkkkkkkkkkkkkkkkktt......",
	"...kkkkkkkkkkkkkkkkkkkkt......",
	"...kkkkkkkkkkkkkkkkkkkk.......",
	"....kkkkkkkkkkkkkkkkkk........",
}

var mascotLegs = []string{
	"....kkk...........kkk.........",
	"....kkk...........kkk.........",
	"....tttt..........tttt........",
}

var mascotFavicon = []string{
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
}

type mascotTailRun struct{ row, first, last int }

func mascotTail(rows []string, runs ...mascotTailRun) []string {
	for _, p := range runs {
		r := rows[p.row]
		rows[p.row] = r[:p.first] + strings.Repeat("k", p.last-p.first+1) + r[p.last+1:]
	}
	return rows
}

func mascotRows(parts ...[]string) []string {
	rows := make([]string, 0, mascotHeight)
	for _, part := range parts {
		rows = append(rows, part...)
	}
	return rows
}

type mascotPose struct {
	name string
	rows []string
}

func mascotPoses(stand []string) []mascotPose {
	return []mascotPose{
		{"sitting", mascotRows(mascotHead, []string{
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
		})},
		{"trotting-1", mascotRows(stand[:13], []string{
			"....kkk...........kkk.........",
			"...kkk.............kkk........",
			"..tttt.............tttt.......",
		})},
		{"trotting-2", mascotTail(mascotRows(mascotHead, stand[6:7], mascotBody, []string{
			".....kkk........kkk...........",
			"......kkk......kkk............",
			"......tttt.....tttt...........",
		}), mascotTailRun{5, 0, 0}, mascotTailRun{6, 1, 2})},
		{"sniffing", mascotTail(mascotRows([]string{
			"...........................kk.",
			"..........................kkk.",
			".....................kkkkkkkt.",
			"....................kkktkkktt.",
			"...................qkkkwkktt..",
			"..................qqqkkkt.....",
			"..................qqqkkk......",
			"..kkkkkkkkkkkkkkkkqqkkkk......",
		}, mascotBody[1:], mascotLegs), mascotTailRun{4, 0, 0}, mascotTailRun{5, 0, 1}, mascotTailRun{6, 1, 2})},
		{"tail-going", mascotRows([]string{
			"q...q.................kkk.....",
			"q...q................kkkkk....",
			"q.k.q...............qqkktkk...",
			"..kk...............qqqkkwkkkkk",
			"..kk...............qqqkkkktttk",
			"..kk...............qqqkkkttp..",
			"..kk...............qqkkkk.p...",
		}, mascotBody, mascotLegs)},
		{"ears-flat", mascotRows([]string{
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
		}, mascotLegs)},
		{"asleep", []string{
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
		}},
	}
}

func mascotKeyline(rows []string) [mascotHeight + 2][mascotWidth + 2]byte {
	var grid [mascotHeight + 2][mascotWidth + 2]byte
	for y := range grid {
		for x := range grid[y] {
			grid[y][x] = '.'
		}
	}
	for y, row := range rows {
		copy(grid[y+1][1:], row)
	}
	solid := func(y, x int) bool {
		if y < 0 || y >= len(grid) || x < 0 || x >= len(grid[0]) {
			return false
		}
		c := grid[y][x]
		return c != '.' && c != 'q' && c != 'o'
	}
	for y := range grid {
		for x, c := range grid[y] {
			if c == '.' && (solid(y-1, x) || solid(y+1, x) || solid(y, x-1) || solid(y, x+1)) {
				grid[y][x] = 'o'
			}
		}
	}
	return grid
}

func mascotANSI(rows []string, rgb *[256]string) string {
	grid := mascotKeyline(rows)
	var out strings.Builder
	for y := 0; y < len(grid); y += 2 {
		for x, a := range grid[y] {
			b := grid[y+1][x]
			switch {
			case a == '.' && b == '.':
				out.WriteString("\x1b[0m")
				// The legacy trimEnd removes only the last blank cell's space, not its escape.
				if x != len(grid[y])-1 {
					out.WriteByte(' ')
				}
			case b == '.':
				out.WriteString("\x1b[0;38;2;" + rgb[a] + "m▀")
			case a == '.':
				out.WriteString("\x1b[0;38;2;" + rgb[b] + "m▄")
			default:
				out.WriteString("\x1b[38;2;" + rgb[a] + ";48;2;" + rgb[b] + "m▀")
			}
		}
		out.WriteString("\x1b[0m\n")
	}
	return out.String()
}

func mascotSVG(rows []string) string {
	var runs [256]strings.Builder
	var order []byte
	for y, row := range rows {
		for x := 0; x < len(row); {
			c, end := row[x], x+1
			for end < len(row) && row[end] == c {
				end++
			}
			if c != '.' {
				if runs[c].Len() == 0 {
					order = append(order, c)
				}
				fmt.Fprintf(&runs[c], "M%d,%dh%dv1h-%dz", x, y, end-x, end-x)
			}
			x = end
		}
	}
	var out strings.Builder
	size := len(rows)
	fmt.Fprintf(&out, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" shape-rendering="crispEdges"><title>Chipolata</title><rect width="%d" height="%d" rx="%d" fill="#%06X" shape-rendering="auto"/>`, size, size, size, size, size/8, mascotColours['y'])
	for _, c := range order {
		fmt.Fprintf(&out, `<path fill="#%06X" d="%s"/>`, mascotColours[c], runs[c].String())
	}
	out.WriteString("</svg>\n")
	return out.String()
}

func mascotValidMap(rows []string, width, height int) bool {
	if len(rows) != height {
		return false
	}
	for _, row := range rows {
		if len(row) != width {
			return false
		}
	}
	return true
}

func runMascot(args []string) int {
	dir := "jstack/mascot"
	if len(args) != 0 {
		if len(args) != 2 || args[0] != "--dir" || args[1] == "" || strings.HasPrefix(args[1], "-") {
			fmt.Fprintln(os.Stderr, "usage: mascot [--dir DIR]")
			return 2
		}
		dir = args[1]
	}
	if err := writeMascot(dir); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

func writeMascot(dir string) error {
	for _, sub := range []string{"term", "svg"} {
		path := filepath.Join(dir, sub)
		info, err := os.Stat(path)
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return fmt.Errorf("%s: not a directory", path)
		}
	}
	stand := mascotTail(mascotRows(mascotHead, []string{mascotNeck}, mascotBody, mascotLegs), mascotTailRun{4, 0, 0}, mascotTailRun{5, 0, 1}, mascotTailRun{6, 1, 2})
	poses := mascotPoses(stand)
	for _, p := range poses {
		if !mascotValidMap(p.rows, mascotWidth, mascotHeight) {
			return fmt.Errorf("mascot: invalid dimensions for pose %s", p.name)
		}
	}
	if !mascotValidMap(stand, mascotWidth, mascotHeight) || !mascotValidMap(mascotFavicon, 16, 16) {
		return fmt.Errorf("mascot: invalid favicon pixel map dimensions")
	}
	var rgb [256]string
	for c, colour := range mascotColours {
		rgb[c] = fmt.Sprintf("%d;%d;%d", colour>>16, colour>>8&255, colour&255)
	}
	for _, p := range poses {
		if err := os.WriteFile(filepath.Join(dir, "term", p.name+".ans"), []byte(mascotANSI(p.rows, &rgb)), 0o644); err != nil {
			return err
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "svg", "favicon-16.svg"), []byte(mascotSVG(mascotFavicon)), 0o644); err != nil {
		return err
	}
	var favicon32 [32]string
	pad := strings.Repeat(".", len(favicon32))
	for y := range favicon32 {
		if y >= 8 && y < 24 {
			favicon32[y] = "." + stand[y-8] + "."
		} else {
			favicon32[y] = pad
		}
	}
	return os.WriteFile(filepath.Join(dir, "svg", "favicon-32.svg"), []byte(mascotSVG(favicon32[:])), 0o644)
}
