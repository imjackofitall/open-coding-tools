//! Markdown in messages, drawn as the approved figure shows. Code is never Markdown: fenced and indented blocks
//! keep their text as written, and inline code stays literal.
use super::style::*;
use std::{borrow::Cow, fmt::Write, ops::Range};
use unicode_segmentation::UnicodeSegmentation;

/// The colours one message draws with.
#[derive(Clone, Copy)]
pub(super) struct Palette {
    ink: &'static str,
    paper: &'static str,
    quiet: &'static str,
    link: &'static str,
    code: &'static str,
}

/// Chiperus's grey bubble.
pub(super) const HERS: Palette = Palette {
    ink: TEXT,
    paper: RAISED,
    quiet: QUIET,
    link: SKY,
    code: PINK,
};
/// The chef's blue bubble. Pink and blue fail contrast on blue, so links and code keep the bubble's ink.
pub(super) const YOURS: Palette = Palette {
    ink: ON_ACCENT,
    paper: SKY,
    quiet: ON_ACCENT,
    link: ON_ACCENT,
    code: ON_ACCENT,
};
/// A Chipolata reply, straight on the chat.
pub(super) const PLAIN: Palette = Palette {
    ink: QUIET,
    paper: CANVAS,
    quiet: QUIET,
    link: SKY,
    code: PINK,
};
/// Code and table panels, inset on the chat's dark background.
const PANEL: Palette = Palette {
    ink: TEXT,
    paper: CANVAS,
    quiet: QUIET,
    link: SKY,
    code: PINK,
};

#[derive(Clone, Copy, PartialEq)]
struct Style<'a> {
    ink: &'static str,
    paper: &'static str,
    bold: bool,
    italic: bool,
    underline: bool,
    link: &'a str,
}

impl Style<'_> {
    const fn new(ink: &'static str, paper: &'static str) -> Self {
        Self {
            ink,
            paper,
            bold: false,
            italic: false,
            underline: false,
            link: "",
        }
    }
    fn sgr(&self, out: &mut String) {
        let _ = write!(out, "\x1b[0;38;2;{};48;2;{}", self.ink, self.paper);
        for (on, code) in [
            (self.bold, ";1"),
            (self.italic, ";3"),
            (self.underline, ";4"),
        ] {
            if on {
                out.push_str(code);
            }
        }
        out.push('m');
    }
    fn looks(&self) -> (&'static str, &'static str, bool, bool, bool) {
        (self.ink, self.paper, self.bold, self.italic, self.underline)
    }
}

struct Span<'a> {
    text: Cow<'a, str>,
    style: Style<'a>,
}
type Line<'a> = Vec<Span<'a>>;

fn span<'a>(text: impl Into<Cow<'a, str>>, style: Style<'a>) -> Span<'a> {
    Span {
        text: text.into(),
        style,
    }
}

fn blank(count: usize) -> Cow<'static, str> {
    const SPACES: &str = "                                                                ";
    SPACES
        .get(..count)
        .map_or_else(|| " ".repeat(count).into(), Cow::Borrowed)
}

fn line_width(line: &[Span]) -> usize {
    line.iter().map(|span| width(&span.text)).sum()
}

/// Lays `text` out at `columns` and returns each row's escapes with its width in cells. Every row starts and ends
/// in the palette's plain style, so the caller pads it with plain spaces.
pub(super) fn render(text: &str, columns: usize, palette: Palette) -> Vec<(String, usize)> {
    let fill = Style::new(palette.ink, palette.paper);
    let lines: Vec<&str> = text.split('\n').collect();
    let mut rows = Vec::new();
    let cx = Cx {
        palette,
        word: fill,
        gap: fill,
        depth: 0,
        cell: false,
    };
    blocks(&lines, columns.max(1), &cx, &mut rows);
    rows.iter()
        .map(|line| {
            let mut out = String::new();
            let mut current = fill;
            for span in line {
                if span.style.link != current.link {
                    let _ = write!(out, "\x1b]8;;{}\x1b\\", span.style.link);
                }
                if span.style.looks() != current.looks() {
                    span.style.sgr(&mut out);
                }
                current = span.style;
                out.push_str(&span.text);
            }
            if !current.link.is_empty() {
                out.push_str("\x1b]8;;\x1b\\");
            }
            if current.looks() != fill.looks() {
                fill.sgr(&mut out);
            }
            (out, line_width(line))
        })
        .collect()
}

/// The escape that starts a palette's plain text.
pub(super) fn fill(palette: Palette) -> String {
    let mut out = String::new();
    Style::new(palette.ink, palette.paper).sgr(&mut out);
    out
}

#[derive(Clone, Copy)]
struct Cx<'a> {
    palette: Palette,
    /// The style words start from.
    word: Style<'a>,
    /// The style of the spaces between words.
    gap: Style<'a>,
    /// How many quotes and list items enclose these lines.
    depth: usize,
    /// A table cell, where `\|` is a pipe even inside code.
    cell: bool,
}

/// Quotes and lists nest at most this deep; deeper lines draw as text.
const DEPTH: usize = 32;

impl Cx<'_> {
    fn fill(&self) -> Style<'static> {
        Style::new(self.palette.ink, self.palette.paper)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Code,
    Fence,
    Heading,
    Setext,
    Quote,
    Item,
    Table,
    Text,
}

fn indent(line: &str) -> usize {
    line.len() - line.trim_start_matches(' ').len()
}

fn classify(line: &str, next: Option<&str>, paragraph: bool) -> Kind {
    let text = line.trim_start();
    if indent(line) >= 4 {
        return if paragraph { Kind::Text } else { Kind::Code };
    }
    if fence(text).is_some() {
        Kind::Fence
    } else if heading(text).is_some() {
        Kind::Heading
    } else if text.starts_with('>') {
        Kind::Quote
    } else if item(text).is_some() {
        Kind::Item
    } else if next.is_some_and(|next| separator(text, next)) {
        Kind::Table
    } else if next.is_some_and(|next| {
        let next = next.trim();
        next.len() >= 3 && (next.bytes().all(|b| b == b'=') || next.bytes().all(|b| b == b'-'))
    }) {
        Kind::Setext
    } else {
        Kind::Text
    }
}

fn fence(text: &str) -> Option<(char, usize, &str)> {
    let mark = text.chars().next().filter(|&c| c == '`' || c == '~')?;
    let count = text.len() - text.trim_start_matches(mark).len();
    let info = text[count..].trim();
    (count >= 3 && !(mark == '`' && info.contains('`'))).then_some((mark, count, info))
}

fn heading(text: &str) -> Option<&str> {
    let marks = text.len() - text.trim_start_matches('#').len();
    let rest = &text[marks..];
    if !(1..=6).contains(&marks) || !(rest.is_empty() || rest.starts_with(' ')) {
        return None;
    }
    let rest = rest.trim();
    let open = rest.trim_end_matches('#');
    Some(if open.is_empty() || open.ends_with(' ') {
        open.trim_end()
    } else {
        rest
    })
}

/// A list marker: what it shows, its length in the source and whether it counts.
fn item(text: &str) -> Option<(&str, usize, bool)> {
    if matches!(text.get(..2), Some("- " | "* " | "+ ")) {
        return Some(("• ", 2, false));
    }
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    let after = text.get(digits..digits + 2)?;
    ((1..=9).contains(&digits) && (after == ". " || after == ") "))
        .then(|| (&text[..digits + 2], digits + 2, true))
}

fn cells(line: &str) -> Vec<&str> {
    let line = line.trim();
    let line = line.strip_prefix('|').unwrap_or(line);
    let line = match line.strip_suffix('|') {
        Some(rest) if !rest.ends_with('\\') => rest,
        _ => line,
    };
    let mut cells = Vec::new();
    let mut start = 0;
    let bytes = line.as_bytes();
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'|' && (i == 0 || bytes[i - 1] != b'\\') {
            cells.push(line[start..i].trim());
            start = i + 1;
        }
    }
    cells.push(line[start..].trim());
    cells
}

fn separator(header: &str, line: &str) -> bool {
    let rule = cells(line);
    header.contains('|')
        && line.contains('-')
        && rule.len() == cells(header).len()
        && rule.iter().all(|cell| {
            let dashes = cell.strip_prefix(':').unwrap_or(cell);
            let dashes = dashes.strip_suffix(':').unwrap_or(dashes);
            !dashes.is_empty() && dashes.bytes().all(|b| b == b'-')
        })
}

fn blocks<'a>(lines: &[&'a str], columns: usize, cx: &Cx<'a>, out: &mut Vec<Line<'a>>) {
    let fill = cx.fill();
    // Blocks are separated as the source separates them: a blank line, or several, becomes one blank row.
    let mut gap = false;
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        let text = line.trim_start();
        if text.is_empty() {
            gap = true;
            i += 1;
            continue;
        }
        // A paragraph takes its own lazy lines, so a line here never continues one.
        let kind = match classify(line, lines.get(i + 1).copied(), false) {
            // Nesting stops where it would exhaust the stack or leave no room beside its rail or marker.
            Kind::Quote | Kind::Item
                if cx.depth >= DEPTH
                    || columns <= item(text).map_or(2, |(marker, _, _)| width(marker)) =>
            {
                Kind::Text
            }
            kind => kind,
        };
        if gap && !out.is_empty() {
            out.push(Vec::new());
        }
        gap = false;
        match kind {
            Kind::Code => {
                let start = i;
                while i < lines.len() && (lines[i].trim().is_empty() || indent(lines[i]) >= 4) {
                    i += 1;
                }
                let end = start
                    + lines[start..i]
                        .iter()
                        .rposition(|l| !l.trim().is_empty())
                        .unwrap()
                    + 1;
                let code: Vec<&str> = lines[start..end]
                    .iter()
                    .map(|l| l.get(4..).unwrap_or(""))
                    .collect();
                code_panel(&code, "", columns, fill, out);
            }
            Kind::Fence => {
                let (mark, count, info) = fence(text).unwrap();
                let lang = info.split_whitespace().next().unwrap_or("");
                let margin = indent(line);
                let mut code = Vec::new();
                i += 1;
                while let Some(&line) = lines.get(i) {
                    i += 1;
                    let close = line.trim();
                    if indent(line) < 4 && close.len() >= count && close.chars().all(|c| c == mark)
                    {
                        break;
                    }
                    code.push(&line[indent(line).min(margin)..]);
                }
                code_panel(&code, lang, columns, fill, out);
            }
            Kind::Heading | Kind::Setext => {
                let title = if kind == Kind::Heading {
                    heading(text).unwrap()
                } else {
                    text
                };
                let words = prose(
                    title,
                    &Cx {
                        word: Style {
                            bold: true,
                            ..cx.word
                        },
                        ..*cx
                    },
                );
                out.extend(wrap(words, columns, Vec::new(), Vec::new()));
                i += if kind == Kind::Heading { 1 } else { 2 };
            }
            Kind::Quote => {
                let mut inner = Vec::new();
                while let Some(rest) = lines
                    .get(i)
                    .filter(|l| indent(l) < 4)
                    .and_then(|l| l.trim_start().strip_prefix('>'))
                {
                    inner.push(rest.strip_prefix(' ').unwrap_or(rest));
                    i += 1;
                }
                let quiet = Cx {
                    word: Style {
                        ink: cx.palette.quiet,
                        ..cx.word
                    },
                    depth: cx.depth + 1,
                    ..*cx
                };
                let mut rows = Vec::new();
                blocks(&inner, columns.saturating_sub(2).max(1), &quiet, &mut rows);
                for row in rows {
                    let mut line = vec![span("▏", Style { ink: EDGE, ..fill }), span(" ", fill)];
                    line.extend(row);
                    out.push(line);
                }
            }
            Kind::Item => i = list(lines, i, columns, cx, out),
            Kind::Table => {
                let start = i;
                i += 2;
                while lines
                    .get(i)
                    .is_some_and(|l| !l.trim().is_empty() && l.contains('|'))
                {
                    i += 1;
                }
                let header = cells(text);
                // A table with more columns than fit at one cell each stays as written, wrapped in a panel.
                if 5 + 3 * (header.len() - 1) + header.len() > columns {
                    code_panel(&lines[start..i], "", columns, fill, out);
                } else {
                    let body: Vec<_> = lines[start + 2..i].iter().map(|l| cells(l)).collect();
                    table_panel(&header, &body, columns, fill, out);
                }
            }
            Kind::Text => {
                // A paragraph's lines are parsed together, so inline code can run over a line break; each source
                // line still starts a row.
                let start = i;
                i += 1;
                while lines.get(i).is_some_and(|l| {
                    !l.trim().is_empty()
                        && classify(l, lines.get(i + 1).copied(), true) == Kind::Text
                }) {
                    i += 1;
                }
                let paragraph: Vec<&str> = lines[start..i].iter().map(|l| l.trim_start()).collect();
                for (line, code) in paragraph.iter().zip(code_spans(&paragraph)) {
                    let words = paragraph_words(line, cx, &code);
                    out.extend(wrap(words, columns, Vec::new(), Vec::new()));
                }
            }
        }
    }
}

/// Lays out the list that starts at `lines[i]` and returns the index after it.
fn list<'a>(
    lines: &[&'a str],
    mut i: usize,
    columns: usize,
    cx: &Cx<'a>,
    out: &mut Vec<Line<'a>>,
) -> usize {
    let fill = cx.fill();
    let ordered = item(lines[i].trim_start()).unwrap().2;
    loop {
        let line = lines[i];
        let text = line.trim_start();
        let (marker, size, _) = item(text).unwrap();
        // The column comes from the same trim that found the marker, so a Unicode space before it counts.
        let column = line.len() - text.len() + size;
        let mut inner = vec![&line[column..]];
        i += 1;
        while let Some(&line) = lines.get(i) {
            if line.trim().is_empty() {
                // A blank line stays in the item only when the item goes on below it.
                let next = lines[i..]
                    .iter()
                    .position(|l| !l.trim().is_empty())
                    .map(|n| i + n);
                match next.filter(|&n| indent(lines[n]) >= column) {
                    Some(n) => {
                        inner.extend(std::iter::repeat_n("", n - i));
                        i = n;
                    }
                    None => break,
                }
            } else if indent(line) >= column {
                inner.push(&line[column..]);
                i += 1;
            } else if !inner.last().unwrap().trim().is_empty()
                && classify(line, lines.get(i + 1).copied(), true) == Kind::Text
            {
                // A lazy continuation of the item's text.
                inner.push(line.trim_start());
                i += 1;
            } else {
                break;
            }
        }
        let mut rows = Vec::new();
        blocks(
            &inner,
            columns.saturating_sub(width(marker)).max(1),
            &Cx {
                depth: cx.depth + 1,
                ..*cx
            },
            &mut rows,
        );
        if rows.is_empty() {
            rows.push(Vec::new());
        }
        for (n, row) in rows.into_iter().enumerate() {
            let lead = if n == 0 {
                Cow::Borrowed(marker)
            } else {
                blank(width(marker))
            };
            let mut line = vec![span(lead, fill)];
            line.extend(row);
            out.push(line);
        }
        let next = lines[i..]
            .iter()
            .position(|l| !l.trim().is_empty())
            .map(|n| i + n);
        match next.filter(|&n| {
            indent(lines[n]) < 4 && item(lines[n].trim_start()).is_some_and(|m| m.2 == ordered)
        }) {
            Some(n) => {
                // A blank line between items is a blank row, as between blocks.
                if n > i {
                    out.push(Vec::new());
                }
                i = n;
            }
            None => return i,
        }
    }
}

fn paragraph_words<'a>(text: &'a str, cx: &Cx<'a>, code: &Spans) -> Vec<Word<'a>> {
    if let Some(status) = text.strip_prefix("Verification: ") {
        if let Some(ink) = match status.trim_end_matches('.') {
            "passed" => Some(MINT),
            "failed" => Some(ROSE),
            "not run" => Some(QUIET),
            _ => None,
        } {
            let bold = Style {
                ink: TEXT,
                bold: true,
                ..cx.fill()
            };
            let mut words = Words::new(bold, false);
            words.push(&text[..13], bold, true);
            words.push(" ", bold, true);
            words.push(status, Style { ink, ..bold }, false);
            return words.list;
        }
    }
    let mut words = Words::new(cx.gap, false);
    inline(text, 0, code, cx.word, cx, &mut words);
    words.list
}

struct Word<'a> {
    /// Spaces before the word when it does not start a row.
    gap: usize,
    style: Style<'a>,
    spans: Vec<Span<'a>>,
}

struct Words<'a> {
    list: Vec<Word<'a>>,
    gap: Style<'a>,
    /// Code keeps its spacing; prose joins words with one space.
    code: bool,
    /// Spaces before the first word.
    indent: usize,
    pending: usize,
    open: bool,
}

impl<'a> Words<'a> {
    fn new(gap: Style<'a>, code: bool) -> Self {
        Self {
            list: Vec::new(),
            gap,
            code,
            indent: 0,
            pending: 0,
            open: false,
        }
    }
    /// Adds text to the current word. Spaces in breakable text end it.
    fn push(&mut self, text: &'a str, style: Style<'a>, breakable: bool) {
        if !breakable {
            self.add(text, style);
            return;
        }
        for (i, part) in text.split(' ').enumerate() {
            if i > 0 {
                self.open = false;
                self.pending += 1;
            }
            self.add(part, style);
        }
    }
    fn add(&mut self, text: &'a str, style: Style<'a>) {
        if text.is_empty() {
            return;
        }
        if !self.open {
            if self.list.is_empty() {
                self.indent = self.pending;
            }
            self.list.push(Word {
                gap: if self.code { self.pending.max(1) } else { 1 },
                style: self.gap,
                spans: Vec::new(),
            });
            self.open = true;
            self.pending = 0;
        }
        self.list.last_mut().unwrap().spans.push(span(text, style));
    }
}

fn prose<'a>(text: &'a str, cx: &Cx<'a>) -> Vec<Word<'a>> {
    paragraph_words(text, cx, &code_spans(&[text])[0])
}

/// Code spans on one line, in order: each span's bytes with its backticks and without them. A span that runs over
/// a line break has no backticks at the end it continues from.
type Spans = [(Range<usize>, Range<usize>)];

/// Finds a paragraph's code spans, which take precedence over all other inline Markdown.
fn code_spans(lines: &[&str]) -> Vec<Vec<(Range<usize>, Range<usize>)>> {
    let mut spans = vec![Vec::new(); lines.len()];
    // A run with no closer has none later either, so it is never searched for again.
    let mut unmatched = Vec::new();
    let (mut k, mut i) = (0, 0);
    while k < lines.len() {
        let bytes = lines[k].as_bytes();
        match bytes.get(i) {
            None => (k, i) = (k + 1, 0),
            Some(b'\\') => {
                i += if bytes.get(i + 1).is_some_and(u8::is_ascii_punctuation) {
                    2
                } else {
                    1
                }
            }
            Some(b'`') => {
                let count = run(bytes, i, b'`');
                let close = if unmatched.contains(&count) {
                    None
                } else {
                    ticks(bytes, i + count, count)
                        .map(|at| (k, at))
                        .or_else(|| {
                            (k + 1..lines.len()).find_map(|l| {
                                ticks(lines[l].as_bytes(), 0, count).map(|at| (l, at))
                            })
                        })
                };
                match close {
                    None => {
                        unmatched.push(count);
                        i += count;
                    }
                    Some((l, at)) if l == k => {
                        spans[k].push((i..at + count, i + count..at));
                        i = at + count;
                    }
                    Some((l, at)) => {
                        spans[k].push((i..bytes.len(), i + count..bytes.len()));
                        for (m, line) in lines.iter().enumerate().take(l).skip(k + 1) {
                            spans[m].push((0..line.len(), 0..line.len()));
                        }
                        spans[l].push((0..at + count, 0..at));
                        (k, i) = (l, at + count);
                    }
                }
            }
            Some(_) => i += 1,
        }
    }
    spans
}

/// The code span that starts at `at` and ends within `end`, skipping spans that start before it.
fn code_at<'s>(
    code: &'s Spans,
    next: &mut usize,
    at: usize,
    end: usize,
) -> Option<&'s (Range<usize>, Range<usize>)> {
    while code.get(*next).is_some_and(|(outer, _)| outer.start < at) {
        *next += 1;
    }
    code.get(*next)
        .filter(|(outer, _)| outer.start == at && outer.end <= end)
}

fn run(bytes: &[u8], at: usize, mark: u8) -> usize {
    bytes[at..].iter().take_while(|&&b| b == mark).count()
}

/// Where the next run of exactly `count` backticks starts.
fn ticks(bytes: &[u8], mut at: usize, count: usize) -> Option<usize> {
    while at < bytes.len() {
        if bytes[at] != b'`' {
            at += 1;
            continue;
        }
        let found = run(bytes, at, b'`');
        if found == count {
            return Some(at);
        }
        at += found;
    }
    None
}

fn word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b >= 0x80
}

/// Where emphasis opened with `count` marks closes. Code spans inside it stay whole; `base` is where `bytes` starts
/// in the line `code` describes.
fn closing(
    bytes: &[u8],
    mut at: usize,
    mark: u8,
    count: usize,
    base: usize,
    code: &Spans,
) -> Option<usize> {
    let mut next = 0;
    while at < bytes.len() {
        if let Some((outer, _)) = code_at(code, &mut next, base + at, usize::MAX) {
            at = outer.end - base;
            continue;
        }
        match bytes[at] {
            b'\\' => at += 2,
            b if b == mark => {
                let found = run(bytes, at, mark);
                if found == count
                    && !bytes[at - 1].is_ascii_whitespace()
                    && (mark == b'*' || !bytes.get(at + found).is_some_and(|&b| word_byte(b)))
                {
                    return Some(at);
                }
                at += found;
            }
            _ => at += 1,
        }
    }
    None
}

/// A link that opens at `at` and whose label closes at `close`, the next `]`.
fn link(text: &str, at: usize, close: usize) -> Option<(&str, &str, usize)> {
    let rest = text[close + 1..].strip_prefix('(')?;
    let end = rest.find(')')?;
    let label = &text[at + 1..close];
    let href = rest[..end].split_whitespace().next()?;
    let href = href
        .strip_prefix('<')
        .and_then(|h| h.strip_suffix('>'))
        .unwrap_or(href);
    (!label.is_empty()).then_some((label, href, close + 2 + end + 1))
}

fn inline<'a>(
    text: &'a str,
    base: usize,
    code: &Spans,
    style: Style<'a>,
    cx: &Cx<'a>,
    words: &mut Words<'a>,
) {
    let bytes = text.as_bytes();
    let mut plain = 0;
    let mut at = 0;
    let mut next = 0;
    // Searches that found nothing are not repeated, so a long line of openers stays linear: emphasis with no
    // closer, by mark and count, and the next `]`, or None once there is none.
    let mut unclosed = [[false; 3]; 2];
    let mut bracket = Some(0);
    while at < bytes.len() {
        if let Some((outer, inner)) = code_at(code, &mut next, base + at, base + bytes.len()) {
            words.push(&text[plain..at], style, true);
            let piece = &text[inner.start - base..inner.end - base];
            // One space inside each backtick run is padding, when both runs are here and the code is not all spaces.
            let piece = match piece.strip_prefix(' ').and_then(|c| c.strip_suffix(' ')) {
                Some(trimmed)
                    if inner.start > outer.start
                        && inner.end < outer.end
                        && !piece.bytes().all(|b| b == b' ') =>
                {
                    trimmed
                }
                _ => piece,
            };
            let ink = Style {
                ink: cx.palette.code,
                ..style
            };
            if cx.cell {
                for (n, part) in piece.split("\\|").enumerate() {
                    if n > 0 {
                        words.push("|", ink, false);
                    }
                    words.push(part, ink, false);
                }
            } else {
                words.push(piece, ink, false);
            }
            at = outer.end - base;
            plain = at;
            continue;
        }
        let skip = match bytes[at] {
            b'\\' if bytes.get(at + 1).is_some_and(u8::is_ascii_punctuation) => {
                words.push(&text[plain..at], style, true);
                words.push(&text[at + 1..at + 2], style, false);
                at += 2;
                plain = at;
                continue;
            }
            // A backtick run that opens no code span is literal.
            b'`' => run(bytes, at, b'`'),
            mark @ (b'*' | b'_') => {
                let count = run(bytes, at, mark);
                // One mark is italic, two bold and three both.
                let opens = count <= 3
                    && bytes
                        .get(at + count)
                        .is_some_and(|b| !b.is_ascii_whitespace())
                    && (mark == b'*' || at == 0 || !word_byte(bytes[at - 1]));
                let tried = &mut unclosed[usize::from(mark == b'_')][count.clamp(1, 3) - 1];
                let end = opens && !*tried;
                let end = end
                    .then(|| closing(bytes, at + count, mark, count, base, code))
                    .flatten();
                *tried |= opens && end.is_none();
                if let Some(end) = end {
                    words.push(&text[plain..at], style, true);
                    let strong = Style {
                        bold: style.bold || count >= 2,
                        italic: style.italic || count != 2,
                        ..style
                    };
                    inline(
                        &text[at + count..end],
                        base + at + count,
                        code,
                        strong,
                        cx,
                        words,
                    );
                    at = end + count;
                    plain = at;
                    continue;
                }
                count
            }
            b'[' => {
                if bracket.is_some_and(|close| close <= at) {
                    bracket = text[at + 1..].find(']').map(|n| at + 1 + n);
                }
                if let Some((label, href, end)) = bracket.and_then(|close| link(text, at, close)) {
                    words.push(&text[plain..at], style, true);
                    let linked = Style {
                        ink: cx.palette.link,
                        underline: true,
                        link: href,
                        ..style
                    };
                    inline(label, base + at + 1, code, linked, cx, words);
                    at = end;
                    plain = at;
                    continue;
                }
                1
            }
            _ => 1,
        };
        at += skip;
    }
    words.push(&text[plain..], style, true);
}

/// Breaks words into rows of at most `columns` cells. Only a word wider than a row breaks, and a bare URL breaks
/// after a slash.
fn wrap<'a>(words: Vec<Word<'a>>, columns: usize, lead: Line<'a>, next: Line<'a>) -> Vec<Line<'a>> {
    let mut rows = Vec::new();
    let mut line = lead;
    let mut used = line_width(&line);
    let mut fresh = true;
    let next_width = line_width(&next);
    let mut newline = |line: &mut Line<'a>, used: &mut usize| {
        let continued = next.iter().map(|s| span(s.text.clone(), s.style)).collect();
        rows.push(std::mem::replace(line, continued));
        *used = next_width;
    };
    for word in words {
        let size: usize = word.spans.iter().map(|s| width(&s.text)).sum();
        if !fresh && used + word.gap + size > columns {
            newline(&mut line, &mut used);
            fresh = true;
        }
        if !fresh {
            let previous = line
                .last()
                .map(|s| s.style)
                .filter(|p| !p.link.is_empty() && p.link == word.spans[0].style.link);
            line.push(span(blank(word.gap), previous.unwrap_or(word.style)));
            used += word.gap;
        }
        for piece in word.spans {
            let bare = piece.text.starts_with("https://") || piece.text.starts_with("http://");
            let mut start = 0;
            // Measured once; each row taken off the front subtracts its cells.
            let mut left = width(&piece.text);
            while used + left > columns {
                let rest = &piece.text[start..];
                let room = columns.saturating_sub(used);
                let mut take = 0;
                let mut cells = 0;
                for g in rest.graphemes(true) {
                    cells += width(g);
                    if cells > room {
                        break;
                    }
                    take += g.len();
                }
                if bare {
                    take = rest[..take].rfind('/').map_or(take, |slash| slash + 1);
                }
                if take == 0 && fresh {
                    take = rest.graphemes(true).next().map_or(rest.len(), str::len);
                }
                if take > 0 {
                    line.push(span(slice(&piece.text, start..start + take), piece.style));
                }
                left -= width(&rest[..take]);
                start += take;
                newline(&mut line, &mut used);
                fresh = true;
                if start == piece.text.len() {
                    break;
                }
            }
            if start < piece.text.len() {
                used += left;
                line.push(span(
                    slice(&piece.text, start..piece.text.len()),
                    piece.style,
                ));
                fresh = false;
            }
        }
        fresh = false;
    }
    rows.push(line);
    rows
}

fn slice<'a>(text: &Cow<'a, str>, range: std::ops::Range<usize>) -> Cow<'a, str> {
    match text {
        Cow::Borrowed(text) => Cow::Borrowed(&text[range]),
        Cow::Owned(text) => Cow::Owned(text[range].to_owned()),
    }
}

/// Insets a row one cell on the chat's dark background.
fn panel<'a>(mut line: Line<'a>, columns: usize, fill: Style<'a>) -> Line<'a> {
    let pad = columns.saturating_sub(2 + line_width(&line));
    line.insert(0, span(" ", fill));
    if pad > 0 {
        line.push(span(blank(pad), Style::new(TEXT, CANVAS)));
    }
    line.push(span(" ", fill));
    line
}

fn code_panel<'a>(
    code: &[&'a str],
    lang: &'a str,
    columns: usize,
    fill: Style<'a>,
    out: &mut Vec<Line<'a>>,
) {
    let paper = Style::new(TEXT, CANVAS);
    let quiet = Style {
        ink: QUIET,
        ..paper
    };
    let room = columns.saturating_sub(3);
    let mut quote = "";
    let mut rows = Vec::new();
    for line in code {
        let mut words = Words::new(paper, true);
        syntax(&mut words, line, lang, &mut quote, paper);
        // A deep indent keeps room for the code beside it.
        let indent = words.indent.min(room.saturating_sub(2));
        let lead = vec![span(" ", paper), span(blank(indent), paper)];
        rows.extend(wrap(words.list, room, lead, vec![span(" ↪ ", quiet)]));
    }
    if rows.is_empty() {
        rows.push(vec![span(" ", paper)]);
    }
    if !lang.is_empty() {
        let label = clip(lang, room);
        let start = room - width(label);
        let used = line_width(&rows[0]);
        if start >= used + 2 {
            rows[0].extend([span(blank(start - used), paper), span(label, quiet)]);
        } else {
            rows.insert(0, vec![span(blank(start), paper), span(label, quiet)]);
        }
    }
    out.extend(rows.into_iter().map(|row| panel(row, columns, fill)));
}

fn table_panel<'a>(
    header: &[&'a str],
    body: &[Vec<&'a str>],
    columns: usize,
    fill: Style<'a>,
    out: &mut Vec<Line<'a>>,
) {
    let paper = Style::new(TEXT, CANVAS);
    let bold = Style {
        bold: true,
        ..paper
    };
    let edge = Style { ink: EDGE, ..paper };
    let count = header.len();
    let row = |cells: &[&'a str], style: Style<'a>| -> Vec<Vec<Word<'a>>> {
        let cx = Cx {
            palette: PANEL,
            word: style,
            gap: style,
            depth: 0,
            cell: true,
        };
        (0..count)
            .map(|c| prose(cells.get(c).copied().unwrap_or(""), &cx))
            .collect()
    };
    let rows: Vec<_> = std::iter::once(row(header, bold))
        .chain(body.iter().map(|cells| row(cells, paper)))
        .collect();
    // Columns fit their content; the widest narrows first until the table fits.
    let mut widths: Vec<usize> = (0..count)
        .map(|c| {
            rows.iter()
                .map(|row| {
                    row[c]
                        .iter()
                        .map(|w| w.gap + w.spans.iter().map(|s| width(&s.text)).sum::<usize>())
                        .sum::<usize>()
                        .saturating_sub(1)
                })
                .max()
                .unwrap_or(0)
                .max(1)
        })
        .collect();
    let budget = columns.saturating_sub(5 + 3 * (count - 1));
    while widths.iter().sum::<usize>() > budget {
        let widest = (0..count).rev().max_by_key(|&c| widths[c]).unwrap();
        if widths[widest] == 1 {
            break;
        }
        widths[widest] -= 1;
    }
    let interior = columns.saturating_sub(2);
    let mut rule = String::new();
    for &w in &widths[..count - 1] {
        rule.extend(std::iter::repeat_n('─', w + 2));
        rule.push('┼');
    }
    let rest = interior.saturating_sub(width(&rule));
    rule.extend(std::iter::repeat_n('─', rest));
    for (r, cells) in rows.into_iter().enumerate() {
        let style = if r == 0 { bold } else { paper };
        let wrapped: Vec<_> = cells
            .into_iter()
            .zip(&widths)
            .map(|(words, &w)| wrap(words, w, Vec::new(), Vec::new()))
            .collect();
        let height = wrapped.iter().map(Vec::len).max().unwrap_or(1);
        let mut wrapped: Vec<_> = wrapped.into_iter().map(Vec::into_iter).collect();
        for _ in 0..height {
            let mut line = vec![span(" ", paper)];
            for (c, cell) in wrapped.iter_mut().enumerate() {
                let text = cell.next().unwrap_or_default();
                let pad = widths[c].saturating_sub(line_width(&text));
                line.extend(text);
                // The last column's padding belongs to the row, so a header only bolds its own cells.
                if pad > 0 {
                    line.push(span(blank(pad), if c + 1 < count { style } else { paper }));
                }
                if c + 1 < count {
                    line.extend([span(" ", paper), span("│", edge), span(" ", paper)]);
                }
            }
            line.push(span(" ", paper));
            out.push(panel(line, columns, fill));
        }
        if r == 0 {
            out.push(panel(
                vec![span(std::mem::take(&mut rule), edge)],
                columns,
                fill,
            ));
        }
    }
}

/// Colours one line of code in SynthWave '84 and splits it into words between tokens.
fn syntax<'a>(
    words: &mut Words<'a>,
    line: &'a str,
    language: &str,
    quote: &mut &'static str,
    paper: Style<'a>,
) {
    let token = |words: &mut Words<'a>, text: &'a str, ink: &'static str| {
        words.push(text, Style { ink, ..paper }, false)
    };
    let lang = language.to_ascii_lowercase();
    let python = matches!(lang.as_str(), "python" | "python3" | "py");
    let shell = matches!(lang.as_str(), "bash" | "sh" | "shell" | "zsh" | "console");
    let web = matches!(lang.as_str(), "html" | "xml" | "svg");
    let js = matches!(
        lang.as_str(),
        "js" | "jsx" | "ts" | "tsx" | "javascript" | "typescript" | "json" | "css"
    );
    if !python && !shell && !web && !js {
        let ink = match (lang.as_str(), line.as_bytes().first()) {
            ("diff", Some(b'+')) => ADD,
            ("diff", Some(b'-')) => REMOVE,
            _ => TEXT,
        };
        words.push(line, Style { ink, ..paper }, true);
        return;
    }
    let mut rest = line;
    let mut declaration = false;
    let mut tag = false;
    // A shell word here names the command to run.
    let mut command = true;
    while !rest.is_empty() {
        if !quote.is_empty() {
            if let Some(end) = string_end(rest, quote) {
                token(words, &rest[..end], STRING);
                rest = &rest[end..];
                *quote = "";
            } else {
                token(words, rest, STRING);
                break;
            }
            continue;
        }
        let c = rest.chars().next().unwrap();
        let boundary = rest.len() == line.len()
            || line[..line.len() - rest.len()]
                .ends_with(|c: char| c.is_whitespace() || ";|&()<>".contains(c));
        if c == '#' && (python || shell && boundary) {
            words.push(
                rest,
                Style {
                    ink: COMMENT,
                    ..paper
                },
                true,
            );
            break;
        }
        if shell && c == '$' {
            let size = if rest.starts_with("${") {
                rest.find('}').map_or(1, |i| i + 1)
            } else {
                let word = rest[1..]
                    .bytes()
                    .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_')
                    .count();
                if word == 0
                    && rest
                        .as_bytes()
                        .get(1)
                        .is_some_and(|b| b"@*#?$!-".contains(b))
                {
                    2
                } else {
                    word + 1
                }
            };
            token(words, &rest[..size], PINK);
            rest = &rest[size..];
            continue;
        }
        if shell && boundary && !c.is_whitespace() && !";|&()<>'\"`".contains(c) {
            let size = rest
                .find(|c: char| c.is_whitespace() || ";|&()<>'\"`$".contains(c))
                .unwrap_or(rest.len());
            let (word, tail) = rest.split_at(size);
            let ink = if command && !word.contains('=') {
                command = matches!(
                    word,
                    "if" | "then" | "elif" | "else" | "do" | "while" | "until" | "time" | "!" | "{"
                );
                Some(KEYWORD)
            } else if word.starts_with('-') && word.len() > 1 {
                Some(BRACKET)
            } else if matches!(
                word,
                "then" | "elif" | "else" | "fi" | "in" | "do" | "done" | "esac"
            ) {
                command = word != "in";
                Some(KEYWORD)
            } else {
                None
            };
            match ink {
                Some(ink) => token(words, word, ink),
                None => words.push(word, paper, true),
            }
            rest = tail;
            continue;
        }
        if web
            && (c == '<'
                && rest[1..].starts_with(|c: char| c.is_ascii_alphabetic() || "/!".contains(c)))
        {
            let size = if rest[1..].starts_with(['/', '!']) {
                2
            } else {
                1
            };
            token(words, &rest[..size], BRACKET);
            rest = &rest[size..];
            tag = true;
            declaration = true;
            continue;
        }
        if web && tag && (c == '>' || rest.starts_with("/>")) {
            let size = if c == '>' { 1 } else { 2 };
            token(words, &rest[..size], BRACKET);
            rest = &rest[size..];
            tag = false;
            continue;
        }
        let prefix = if python && "brfuBRFU".contains(c) {
            let count = rest.bytes().take_while(|b| b"brfuBRFU".contains(b)).count();
            if count <= 2 && rest[count..].starts_with(['\'', '"']) {
                count
            } else {
                0
            }
        } else {
            0
        };
        if (!web || tag) && (rest[prefix..].starts_with(['\'', '"']) || js && c == '`') {
            let opening = &rest[prefix..];
            let delim = if python && opening.starts_with("\"\"\"") {
                "\"\"\""
            } else if python && opening.starts_with("'''") {
                "'''"
            } else {
                match opening.as_bytes()[0] {
                    b'"' => "\"",
                    b'\'' => "'",
                    _ => "`",
                }
            };
            let start = prefix + delim.len();
            let end = string_end(&rest[start..], delim);
            let size = end.map_or(rest.len(), |end| start + end);
            token(words, &rest[..size], STRING);
            rest = &rest[size..];
            if end.is_none() && (shell || delim.len() == 3) {
                *quote = delim;
            }
            command = false;
            continue;
        }
        if python && c == '@' {
            let size = 1 + rest[1..]
                .bytes()
                .take_while(|b| b.is_ascii_alphanumeric() || b"_.".contains(b))
                .count();
            token(words, &rest[..size], BRACKET);
            rest = &rest[size..];
            continue;
        }
        if c.is_alphanumeric()
            || c == '_'
            || ((python || js)
                && c == '.'
                && rest.as_bytes().get(1).is_some_and(u8::is_ascii_digit))
        {
            let number = c.is_ascii_digit() || c == '.';
            let size = rest
                .char_indices()
                .skip(1)
                .find(|&(_, c)| {
                    !(c.is_alphanumeric()
                        || c == '_'
                        || number && c == '.'
                        || web && tag && ":-".contains(c))
                })
                .map_or(rest.len(), |(at, _)| at);
            let (word, tail) = rest.split_at(size);
            let colour = if declaration {
                Some(TAG)
            } else if web && tag && tail.trim_start().starts_with('=') {
                Some(KEYWORD)
            } else if python && (number || matches!(word, "True" | "False" | "None"))
                || js && (number || matches!(word, "true" | "false" | "null"))
            {
                Some(PINK)
            } else if python
                && matches!(
                    word,
                    "and"
                        | "as"
                        | "assert"
                        | "async"
                        | "await"
                        | "break"
                        | "class"
                        | "continue"
                        | "def"
                        | "del"
                        | "elif"
                        | "else"
                        | "except"
                        | "finally"
                        | "for"
                        | "from"
                        | "global"
                        | "if"
                        | "import"
                        | "in"
                        | "is"
                        | "lambda"
                        | "nonlocal"
                        | "not"
                        | "or"
                        | "pass"
                        | "raise"
                        | "return"
                        | "try"
                        | "while"
                        | "with"
                        | "yield"
                )
                || js
                    && matches!(
                        word,
                        "const"
                            | "let"
                            | "function"
                            | "return"
                            | "import"
                            | "export"
                            | "from"
                            | "await"
                            | "async"
                            | "if"
                            | "else"
                            | "type"
                            | "interface"
                            | "class"
                            | "new"
                    )
            {
                Some(KEYWORD)
            } else {
                None
            };
            match colour {
                Some(colour) => token(words, word, colour),
                None => words.push(word, paper, true),
            }
            declaration = python && matches!(word, "def" | "class");
            rest = tail;
            continue;
        }
        let size = c.len_utf8();
        words.push(&rest[..size], paper, true);
        if shell && ";|&(".contains(c) {
            command = true;
        }
        rest = &rest[size..];
    }
}

fn string_end(text: &str, quote: &str) -> Option<usize> {
    let mut pos = 0;
    while pos < text.len() {
        if text[pos..].starts_with(quote) {
            return Some(pos + quote.len());
        }
        if text.as_bytes()[pos] == b'\\' {
            pos += 1;
            if pos == text.len() {
                break;
            }
        }
        pos += text[pos..].chars().next().unwrap().len_utf8();
    }
    None
}
