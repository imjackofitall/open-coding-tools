use std::{borrow::Cow, fmt::Write};
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

pub(super) const PAPER: &str = "28;36;48";
pub(super) const CANVAS: &str = "10;14;20";
pub(super) const RAISED: &str = "50;62;65";
pub(super) const SHADOW: &str = CANVAS;
pub(super) const TEXT: &str = "251;249;241";
pub(super) const QUIET: &str = "196;207;211";
pub(super) const EDGE: &str = "90;102;114";
pub(super) const ON_ACCENT: &str = "38;49;61";
pub(super) const ROSE: &str = "246;184;199";
pub(super) const MINT: &str = "180;226;197";
pub(super) const SKY: &str = "166;211;239";
pub(super) const LILAC: &str = "203;190;232";
pub(super) const CODE_PAPER: &str = "38;35;53";
pub(super) const CODE_INK: &str = "255;255;255";
pub(super) const PINK: &str = "255;126;219";
pub(super) const BRACKET: &str = "54;249;246";
pub(super) const TAG: &str = "114;241;184";
pub(super) const KEYWORD: &str = "254;222;93";
pub(super) const STRING: &str = "255;139;57";
pub(super) const COMMENT: &str = "167;154;198";
pub(super) const ADD: &str = "9;247;160";
pub(super) const REMOVE: &str = "254;68;80";

pub(super) const RESET: &str = "\x1b[0m";
pub(super) const BASE: &str = "\x1b[0;38;2;196;207;211;48;2;28;36;48m";
pub(super) const CLEAR: &str = "\x1b[2K";

pub(super) fn canvas_base(out: &mut String) {
    let _ = write!(out, "\x1b[0;38;2;{QUIET};48;2;{CANVAS}m");
}

pub(super) fn at(out: &mut String, row: usize, column: usize) {
    let _ = write!(out, "\x1b[{row};{column}H");
}
pub(super) fn fg(ink: &str) -> String {
    format!("\x1b[38;2;{ink}m")
}
pub(super) fn bg(paper: &str) -> String {
    format!("\x1b[48;2;{paper}m")
}
pub(super) fn paint(ink: &str, bold: bool, paper: &str) -> String {
    format!("\x1b[{};38;2;{ink};48;2;{paper}m", if bold { 1 } else { 0 })
}

fn control_end(text: &str, start: usize) -> usize {
    let bytes = text.as_bytes();
    match bytes.get(start + 1) {
        Some(b'[') => bytes[start + 2..]
            .iter()
            .position(|b| (0x40..=0x7e).contains(b))
            .map_or(text.len(), |i| start + i + 3),
        Some(b']' | b'P' | b'_' | b'^' | b'X') => {
            let mut i = start + 2;
            while i < bytes.len() {
                if bytes[i] == 7 {
                    return i + 1;
                }
                if bytes[i..].starts_with(b"\x1b\\") {
                    return i + 2;
                }
                i += 1;
            }
            bytes.len()
        }
        Some(0x20..=0x2f) => bytes[start + 2..]
            .iter()
            .position(|b| (0x30..=0x7e).contains(b))
            .map_or(text.len(), |i| start + i + 3),
        Some(0x30..=0x7e) => start + 2,
        _ => start + 1,
    }
}

pub(super) fn printable(text: &str) -> Cow<'_, str> {
    if !text
        .chars()
        .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Cow::Borrowed(text);
    }
    let mut result = String::with_capacity(text.len());
    let mut i = 0;
    while i < text.len() {
        if text.as_bytes()[i] == 27 {
            i = control_end(text, i);
            continue;
        }
        let c = text[i..].chars().next().unwrap();
        if !c.is_control() || c == '\n' || c == '\t' {
            result.push(c);
        }
        i += c.len_utf8();
    }
    Cow::Owned(result)
}

pub(super) fn one_line(text: &str) -> Cow<'_, str> {
    let text = clean(text);
    if text.contains('\n') {
        Cow::Owned(text.replace('\n', "\\n"))
    } else {
        text
    }
}

pub(super) fn clean(text: &str) -> Cow<'_, str> {
    let text = printable(text);
    if text.contains('\t') {
        Cow::Owned(text.replace('\t', "    "))
    } else {
        text
    }
}

pub(super) fn width(text: &str) -> usize {
    UnicodeWidthStr::width(text)
}
pub(super) fn cells(text: &str) -> usize {
    width(&printable(text))
}
pub(super) fn clip(text: &str, columns: usize) -> &str {
    let mut col = 0;
    for (at, grapheme) in text.grapheme_indices(true) {
        col += width(grapheme);
        if col > columns {
            return &text[..at];
        }
    }
    text
}

pub(super) fn spaces(out: &mut String, count: usize) {
    out.extend(std::iter::repeat_n(' ', count));
}
pub(super) fn pad(out: &mut String, text: &str, columns: usize) {
    out.push_str(text);
    spaces(out, columns.saturating_sub(cells(text)));
}

#[derive(Default)]
struct Sgr<'a> {
    ink: &'a str,
    paper: &'a str,
    bold: bool,
    italic: bool,
}

impl<'a> Sgr<'a> {
    fn update(&mut self, code: &'a str) {
        let Some(params) = code.strip_prefix("\x1b[").and_then(|p| p.strip_suffix('m')) else {
            return;
        };
        let mut rest = Some(params);
        while let Some(params) = rest {
            let (field, tail) = params
                .split_once(';')
                .map_or((params, None), |(field, tail)| (field, Some(tail)));
            rest = tail;
            match field {
                "0" | "" => *self = Self::default(),
                "1" => self.bold = true,
                "22" => self.bold = false,
                "3" => self.italic = true,
                "23" => self.italic = false,
                "39" => self.ink = "",
                "49" => self.paper = "",
                "38" | "48" => {
                    let Some(rgb) = rest.and_then(|tail| tail.strip_prefix("2;")) else {
                        continue;
                    };
                    let mut channels = rgb.splitn(4, ';');
                    let (Some(red), Some(green), Some(blue)) =
                        (channels.next(), channels.next(), channels.next())
                    else {
                        break;
                    };
                    let value = &rgb[..red.len() + green.len() + blue.len() + 2];
                    rest = channels.next();
                    if field == "38" {
                        self.ink = value;
                    } else {
                        self.paper = value;
                    }
                }
                _ => {}
            }
        }
    }
    fn reopen(&self, row: &mut String) {
        if !self.ink.is_empty() {
            let _ = write!(row, "\x1b[38;2;{}m", self.ink);
        }
        if !self.paper.is_empty() {
            let _ = write!(row, "\x1b[48;2;{}m", self.paper);
        }
        if self.bold {
            row.push_str("\x1b[1m");
        }
        if self.italic {
            row.push_str("\x1b[3m");
        }
    }
}

pub(super) fn wrap(text: &str, columns: usize) -> Vec<String> {
    let columns = columns.max(1);
    let mut rows = Vec::new();
    let mut row = String::new();
    let mut col = 0;
    let mut state = Sgr::default();
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            rows.push(std::mem::take(&mut row));
            state.reopen(&mut row);
            col = 0;
        }
        let mut pos = 0;
        while pos < line.len() {
            if line.as_bytes()[pos] == 27 {
                let end = control_end(line, pos);
                let code = &line[pos..end];
                row.push_str(code);
                state.update(code);
                pos = end;
                continue;
            }
            let end = line[pos..].find('\x1b').map_or(line.len(), |n| pos + n);
            for g in line[pos..end].graphemes(true) {
                let w = width(g);
                if col != 0 && col + w > columns {
                    rows.push(std::mem::take(&mut row));
                    state.reopen(&mut row);
                    col = 0;
                }
                row.push_str(g);
                col += w;
            }
            pos = end;
        }
    }
    rows.push(row);
    rows
}
