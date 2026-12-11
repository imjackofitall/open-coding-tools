use super::markdown;
use super::style::*;
use super::{FileCall, Message, Queue};
use serde::{Deserialize, Serialize};
use std::{fmt::Write, ops::Range};

pub(super) const RETAIN: usize = 1_000_000;

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Block {
    kind: Message,
    text: String,
    file: Option<FileCall>,
    #[serde(skip)]
    first: usize,
}

#[derive(Default)]
pub(super) struct Transcript {
    blocks: Vec<Block>,
    rows: Vec<String>,
    rendered: usize,
    width: usize,
    size: usize,
    first_id: usize,
    omitted: bool,
}

impl Transcript {
    pub(super) fn end_id(&self) -> usize {
        self.first_id + self.blocks.len()
    }
    pub(super) fn is_empty(&self) -> bool {
        self.blocks.is_empty()
    }
    pub(super) fn rows(&self) -> &[String] {
        &self.rows
    }

    pub(super) fn append(&mut self, kind: Message, text: &str, file: Option<FileCall>) -> bool {
        if text.is_empty() && file.is_none() {
            return false;
        }
        let count = self.blocks.len();
        if let Some(block) = self.blocks.last_mut().filter(|b| {
            b.kind == kind && matches!(kind, Message::Reply | Message::Chef | Message::Output)
        }) {
            block.text.push_str(text);
            if self.rendered == count {
                self.rendered -= 1;
                self.rows.truncate(block.first);
            }
        } else {
            self.blocks.push(Block {
                kind,
                text: text.into(),
                file,
                first: 0,
            });
        }
        self.size += text.len()
            + self
                .blocks
                .last()
                .and_then(|b| b.file.as_ref())
                .map_or(0, |f| f.path.len() + f.tail.len());
        if self.size <= 2 * RETAIN {
            return false;
        }
        let mut drop = 0;
        while drop + 1 < self.blocks.len() && self.size > RETAIN {
            let block = &self.blocks[drop];
            self.size -= block.text.len()
                + block
                    .file
                    .as_ref()
                    .map_or(0, |f| f.path.len() + f.tail.len());
            drop += 1;
        }
        self.blocks.drain(..drop);
        self.first_id += drop;
        if self.size > RETAIN {
            let text = &mut self.blocks[0].text;
            let mut cut = text.len() - RETAIN;
            while !text.is_char_boundary(cut) {
                cut += 1;
            }
            text.drain(..cut);
            self.first_id += 1;
            self.size = text.len();
        }
        self.rows.clear();
        self.rendered = 0;
        self.omitted = true;
        true
    }

    pub(super) fn layout(&mut self, columns: usize) -> &[String] {
        if columns != self.width {
            self.width = columns;
            self.rows.clear();
            self.rendered = 0;
        }
        if self.rendered == 0 && self.omitted {
            self.rows
                .push(format!(" {}[Earlier output omitted]{RESET}", fg(QUIET)));
        }
        while self.rendered < self.blocks.len() {
            let (earlier, blocks) = self.blocks.split_at_mut(self.rendered);
            let previous = earlier.last();
            let block = &mut blocks[0];
            block.first = self.rows.len();
            if block.file.is_none()
                && block.kind != Message::Diff
                && previous.is_some_and(|b| b.file.is_some())
            {
                self.rows.push(String::new());
            }
            layout_block(&mut self.rows, columns, block, previous.map(|b| b.kind));
            if block.file.is_none() {
                self.rows.push(String::new());
            }
            self.rendered += 1;
        }
        &self.rows
    }

    pub(super) fn span(&self, id: usize) -> Option<Range<usize>> {
        let index = id.checked_sub(self.first_id)?;
        let block = self.blocks.get(index)?;
        let end = self
            .blocks
            .get(index + 1)
            .map_or(self.rows.len(), |b| b.first);
        Some(block.first..end.saturating_sub(usize::from(block.file.is_none())))
    }

    pub(super) fn plain(&self, out: &mut String) {
        for (index, block) in self.blocks.iter().enumerate() {
            if index > 0 {
                out.push('\n');
            }
            if let Some(title) = block.kind.title() {
                let _ = writeln!(out, "{title}");
            }
            if let Some(file) = &block.file {
                let _ = write!(
                    out,
                    "{}{}{}",
                    file.action.prefix(),
                    printable(&file.path),
                    printable(&file.tail)
                );
                if let Some(delta) = &file.delta {
                    let _ = write!(out, " [+{}/−{}]", delta.added, delta.removed);
                }
                out.push('\n');
            } else {
                let _ = writeln!(out, "{}", printable(block.text.trim_end_matches('\n')));
            }
        }
    }

    pub(super) fn recent(&self) -> Vec<Block> {
        let mut budget: usize = 24 * 1024;
        let count = self
            .blocks
            .iter()
            .rev()
            .take(96)
            .take_while(|block| {
                let size = block.text.len()
                    + block
                        .file
                        .as_ref()
                        .map_or(0, |file| file.path.len() + file.tail.len());
                if let Some(left) = budget.checked_sub(size) {
                    budget = left;
                    true
                } else {
                    false
                }
            })
            .count();
        self.blocks[self.blocks.len() - count..].to_vec()
    }

    pub(super) fn restore(blocks: Vec<Block>) -> Self {
        let size = blocks.iter().map(|block| block.text.len()).sum();
        Self {
            blocks,
            size,
            ..Self::default()
        }
    }
}

fn file_label(file: &FileCall) -> String {
    let action = file.action;
    let update = action.update();
    let path = one_line(&file.path);
    // A command is one target: only a path dims its folders.
    let split = if action == super::FileAction::Ran {
        0
    } else {
        path.trim_end_matches('/').rfind('/').map_or(0, |n| n + 1)
    };
    let colour = if update {
        MINT
    } else if action.lilac() {
        LILAC
    } else {
        QUIET
    };
    let name = if update || action.lilac() {
        colour
    } else {
        TEXT
    };
    let prefix = if update {
        paint(ON_ACCENT, true, colour)
    } else {
        format!("\x1b[1m{}", fg(colour))
    };
    let quiet = fg(QUIET);
    let mut label = format!(
        "{prefix} {} {RESET}{quiet}{}{}\x1b[1m{}\x1b[22m{quiet}{}",
        action.name(),
        &path[..split],
        fg(name),
        &path[split..],
        one_line(&file.tail)
    );
    if let Some(n) = &file.delta {
        let _ = write!(
            label,
            " [{}+{}{quiet}/{}−{}{quiet}]",
            fg(ADD),
            n.added,
            fg(REMOVE),
            n.removed
        );
    }
    label.push_str(RESET);
    label
}

fn diff(line: &str, review: bool) -> String {
    match line.as_bytes().first() {
        Some(b' ') if review => format!("{}\x1b[1m{line}{RESET}", fg(PINK)),
        Some(mark @ (b'+' | b'-')) => {
            let ink = if *mark == b'+' { ADD } else { REMOVE };
            if review {
                format!("{}{}{line}{RESET}", bg(CODE_PAPER), fg(ink))
            } else {
                format!("{}{line}{RESET}", fg(ink))
            }
        }
        _ => line.into(),
    }
}

fn diff_row(text: [&str; 2], widths: [usize; 2], ink: [&str; 2], review: bool) -> String {
    let mut row = String::new();
    for (i, &line) in text.iter().enumerate() {
        if i == 1 {
            let _ = write!(row, " {}│{RESET} ", fg(EDGE));
        }
        let limit = widths[i];
        let clipped = width(line) > limit;
        let shown = if clipped { clip(line, limit - 1) } else { line };
        if !line.is_empty() {
            if review {
                row.push_str(&bg(CODE_PAPER));
            }
            let _ = write!(
                row,
                "{}{shown}{}{RESET}",
                fg(ink[i]),
                if clipped { "…" } else { "" }
            );
        }
        if i == 0 {
            spaces(&mut row, limit - width(shown) - usize::from(clipped));
        }
    }
    row
}

fn split_diff(text: &str, columns: usize, review: bool) -> Vec<String> {
    let left = (columns - 3) / 2;
    let widths = [left, columns - 3 - left];
    let mut rows = vec![diff_row(["Before", "After"], widths, [QUIET; 2], false)];
    let mut old = Vec::new();
    let mut new = Vec::new();
    for line in text.lines().chain(std::iter::once("")) {
        match line.as_bytes().first() {
            Some(b'-') => old.push(line),
            Some(b'+') => new.push(line),
            _ => {
                for i in 0..old.len().max(new.len()) {
                    let before = old.get(i).copied().unwrap_or("");
                    let after = new.get(i).copied().unwrap_or("");
                    // A preview may shorten a line. Approval always shows the entire patch.
                    if review && (width(before) > widths[0] || width(after) > widths[1]) {
                        let before = wrap(before, widths[0]);
                        let after = wrap(after, widths[1]);
                        for row in 0..before.len().max(after.len()) {
                            rows.push(diff_row(
                                [
                                    before.get(row).map_or("", String::as_str),
                                    after.get(row).map_or("", String::as_str),
                                ],
                                widths,
                                [REMOVE, ADD],
                                true,
                            ));
                        }
                    } else {
                        rows.push(diff_row([before, after], widths, [REMOVE, ADD], review));
                    }
                }
                old.clear();
                new.clear();
                if !line.is_empty() {
                    rows.extend(wrap(&diff(line, review), columns));
                }
            }
        }
    }
    rows
}

fn layout_block(rows: &mut Vec<String>, columns: usize, block: &Block, previous: Option<Message>) {
    let kind = block.kind;
    let text = clean(block.text.trim_end_matches('\n'));
    if matches!(
        kind,
        Message::Question | Message::Rule | Message::Lint | Message::Check | Message::Refusal
    ) {
        bubble(rows, columns, kind, &text, None);
        return;
    }
    if block.file.is_none() && matches!(kind, Message::Prompt | Message::Chef | Message::Reply) {
        message(rows, columns, kind, &text);
        return;
    }
    if let Some(title) = kind.title() {
        rows.push(format!(" {}\x1b[1m{title}{RESET}", fg(TEXT)));
    }
    let inset = matches!(kind, Message::Grant | Message::Update)
        || kind == Message::Diff && previous == Some(Message::Update);
    let room = columns - if inset { 6 } else { 3 };
    let lines = if columns >= 80 && matches!(kind, Message::Diff | Message::Review) {
        split_diff(&text, room, kind == Message::Review)
    } else {
        let body = if let Some(file) = &block.file {
            file_label(file)
        } else {
            match kind {
                Message::Tool => format!("{}· {text}{RESET}", fg(QUIET)),
                Message::Diff | Message::Review => text
                    .split('\n')
                    .map(|line| diff(line, kind == Message::Review))
                    .collect::<Vec<_>>()
                    .join("\n"),
                Message::Grant => text
                    .split('\n')
                    .map(|line| match line.split_once(" · ") {
                        Some((label, rest)) => format!("{}{label} · {}{rest}", fg(QUIET), fg(TEXT)),
                        None => format!("{}{line}", fg(TEXT)),
                    })
                    .collect::<Vec<_>>()
                    .join("\n"),
                _ => text.into_owned(),
            }
        };
        wrap(body.trim_end_matches('\n'), room)
    };
    let inner = if kind == Message::Grant {
        lines.iter().map(|line| cells(line)).max().unwrap_or(0)
    } else {
        room
    };
    for line in lines {
        if !inset {
            rows.push(format!(" {line}{RESET}"));
            continue;
        }
        let paper = bg(PAPER);
        let mut row = format!(
            " {paper}{}▏{RESET}{paper} {}",
            fg(EDGE),
            line.replace(RESET, &format!("{RESET}{paper}"))
        );
        spaces(&mut row, inner.saturating_sub(cells(&line)) + 1);
        row.push_str(RESET);
        rows.push(row);
    }
}

pub(super) fn queued(queue: &Queue, columns: usize, max: usize) -> Vec<String> {
    let mut rows = Vec::new();
    let text = clean(queue.text.trim_end_matches('\n'));
    let label = one_line(queue.error.as_deref().unwrap_or("⌘Enter Send now"));
    bubble(
        &mut rows,
        columns,
        Message::Prompt,
        &text,
        Some((&label, max, queue.error.is_some())),
    );
    rows
}

/// A message drawn from Markdown: the chef's blue bubble on the right, Chiperus's grey bubble on the left, or a
/// Chipolata reply straight on the chat.
fn message(rows: &mut Vec<String>, columns: usize, kind: Message, text: &str) {
    let (palette, room) = match kind {
        Message::Prompt => (markdown::YOURS, (columns * 72 / 100).saturating_sub(2)),
        Message::Chef if columns < 60 => (markdown::HERS, columns.saturating_sub(4)),
        Message::Chef => (markdown::HERS, (columns * 72 / 100).saturating_sub(2)),
        _ => (markdown::PLAIN, columns.saturating_sub(3)),
    };
    let title = kind.title().unwrap();
    let lines = markdown::render(text, room, palette);
    let fill = markdown::fill(palette);
    if kind != Message::Prompt {
        rows.push(format!(" {}\x1b[1m{title}{RESET}", fg(TEXT)));
    }
    if kind == Message::Reply {
        rows.extend(
            lines
                .into_iter()
                .map(|(line, _)| format!(" {fill}{line}{RESET}")),
        );
        return;
    }
    let widest = lines.iter().map(|&(_, cells)| cells).max().unwrap_or(0);
    let (inner, left) = if kind == Message::Prompt {
        let inner = widest.max(width(title));
        (inner, columns.saturating_sub(inner + 5))
    } else if columns < 60 {
        (room, 1)
    } else {
        (widest, 1)
    };
    let left = " ".repeat(left);
    if kind == Message::Prompt {
        rows.push(format!("{left} {}\x1b[1m{title}{RESET}", fg(SKY)));
    }
    for (line, cells) in lines {
        let mut row = format!("{left}{fill} {line}");
        spaces(&mut row, inner.saturating_sub(cells) + 1);
        row.push_str(RESET);
        rows.push(row);
    }
}

fn bubble(
    rows: &mut Vec<String>,
    columns: usize,
    kind: Message,
    text: &str,
    queued: Option<(&str, usize, bool)>,
) {
    let prompt = kind == Message::Prompt;
    let title = queued.map_or(kind.title().unwrap(), |(title, _, _)| {
        clip(title, columns - 6)
    });
    let colour = if let Some((_, _, error)) = queued {
        if error { ROSE } else { LILAC }
    } else if kind == Message::Question {
        LILAC
    } else {
        ROSE
    };
    let fill = format!(
        "{}{}",
        fg(TEXT),
        bg(if queued.is_some() { PAPER } else { RAISED })
    );
    let room = if kind == Message::Refusal {
        columns - 5
    } else {
        columns * 72 / 100 - 2
    };
    let mut body = String::new();
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            body.push('\n');
        }
        if kind == Message::Refusal {
            if i == 0 {
                let _ = write!(body, "{}{line}{}", fg(ROSE), fg(TEXT));
                continue;
            }
            if line.starts_with("Next:") {
                let _ = write!(body, "{}{line}{}", fg(LILAC), fg(TEXT));
                continue;
            }
            if let Some(at) = line
                .find(':')
                .filter(|&at| at > 0 && line[..at].bytes().all(|b| b.is_ascii_digit()))
            {
                let after = &line[at + 1..];
                if let Some(anchor) = after
                    .get(..4)
                    .filter(|s| s.bytes().all(|b| b.is_ascii_hexdigit()))
                {
                    if after[anchor.len()..].is_empty() || after[anchor.len()..].starts_with(' ') {
                        let _ = write!(
                            body,
                            "{}{}{anchor}{}{}",
                            fg(QUIET),
                            &line[..at + 1],
                            fg(TEXT),
                            &after[anchor.len()..]
                        );
                        continue;
                    }
                }
            }
        } else if kind == Message::Rule {
            if let Some(label) = ["↻ Retrying once", "Retry stopped."]
                .into_iter()
                .find(|s| line.starts_with(s))
            {
                let _ = write!(
                    body,
                    "{}{label}{RESET}{fill}{}",
                    paint(
                        ON_ACCENT,
                        true,
                        if label.starts_with('↻') {
                            LILAC
                        } else {
                            ROSE
                        }
                    ),
                    &line[label.len()..]
                );
                continue;
            }
        }
        body.push_str(line);
    }
    if let Some((_, max, _)) = queued {
        if max < 3 {
            let label = clip(title, 15.min(columns - 10));
            let flat = body.replace('\n', " ");
            let preview = clip(&flat, columns - width(label) - 5);
            rows.push(format!(
                " {fill} {preview} {RESET}{} {label}{RESET}",
                fg(colour)
            ));
            return;
        }
    }
    let mut lines = wrap(&body, room);
    if let Some((_, max, _)) = queued {
        if lines.len() > max - 2 {
            lines.truncate(max - 2);
            if let Some(last) = lines.last_mut() {
                let mut text = wrap(last, room - 1);
                text[0].push('…');
                *last = text.swap_remove(0);
            }
        }
    }
    let inner = lines
        .iter()
        .map(|line| cells(line))
        .max()
        .unwrap_or(0)
        .max(width(title));
    let left = " ".repeat(if prompt {
        columns.saturating_sub(inner + 5)
    } else {
        1
    });
    rows.push(format!("{left} {}\x1b[1m{title}{RESET}", fg(colour)));
    let shade = queued.map(|_| paint(SHADOW, false, PAPER));
    for (i, line) in lines.iter().enumerate() {
        let mut row = format!(
            "{left}{fill}{} ",
            if !prompt && i == 0 { "\x1b[1m" } else { "" }
        );
        pad(&mut row, line, inner);
        row.push(' ');
        if let Some(shade) = &shade {
            let _ = write!(row, "{shade}▌");
        }
        row.push_str(RESET);
        rows.push(row);
    }
    if let Some(shade) = shade {
        rows.push(format!("{left} {shade}{}{RESET}", "▀".repeat(inner + 2)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::file_call;
    use crate::ui::FileAction;

    /// Reads, commands and trail entries are one kind of row: one block, no blank rows, a bold lilac verb and no
    /// closing full stop.
    #[test]
    fn every_chiperus_action_is_a_badged_row_in_one_block() {
        let row = |action, path: &str, tail: &str| FileCall {
            action,
            path: path.into(),
            tail: tail.into(),
            delta: None,
        };
        let mut transcript = Transcript::default();
        for file in [
            file_call(FileAction::Read, "notes/handbook.md", None),
            row(FileAction::Ran, "git log -1 notes/handbook.md", " · exit 0"),
            row(
                FileAction::Planned,
                "",
                "a pointer to the guide so cooks can find it",
            ),
            row(
                FileAction::Recorded,
                "notes/handbook.md",
                " so cooks can find it",
            ),
        ] {
            transcript.append(Message::Tool, "", Some(file));
        }
        let raw = transcript.layout(80);
        for (row, verb) in raw.iter().zip(["Read", "Ran", "Planned", "Recorded"]) {
            let badge = format!(" \x1b[1m{} {verb} ", fg(LILAC));
            assert!(
                row.starts_with(&badge),
                "{verb} is not a bold lilac badge: {row:?}"
            );
        }
        let rows: Vec<_> = raw
            .iter()
            .map(|r| printable(r).trim_end().to_owned())
            .collect();
        assert_eq!(
            rows,
            [
                "  Read notes/handbook.md",
                "  Ran git log -1 notes/handbook.md · exit 0",
                "  Planned a pointer to the guide so cooks can find it",
                "  Recorded notes/handbook.md so cooks can find it",
            ]
        );
    }

    #[derive(Clone, Debug, PartialEq)]
    struct Cell {
        text: String,
        ink: String,
        paper: String,
        bold: bool,
        italic: bool,
        underline: bool,
        link: String,
    }

    /// Reads terminal output into rows of cells, `columns` wide. A reset returns to the chat well, as the pane
    /// paints it.
    fn screen(source: &str, columns: usize) -> Vec<Vec<Cell>> {
        use unicode_segmentation::UnicodeSegmentation;
        let well = Cell {
            text: " ".into(),
            ink: QUIET.into(),
            paper: CANVAS.into(),
            bold: false,
            italic: false,
            underline: false,
            link: String::new(),
        };
        let mut pen = well.clone();
        let mut rows = Vec::new();
        for line in source.split('\n') {
            let mut row = Vec::new();
            let mut rest = line;
            while !rest.is_empty() {
                if let Some(code) = rest.strip_prefix("\x1b[") {
                    let end = code.find(|c: char| c.is_ascii_alphabetic()).unwrap();
                    assert_eq!(&code[end..=end], "m", "unexpected escape in {line:?}");
                    let mut fields = code[..end].split(';');
                    while let Some(field) = fields.next() {
                        match field {
                            "" | "0" => {
                                pen = Cell {
                                    link: pen.link,
                                    ..well.clone()
                                }
                            }
                            "1" | "22" => pen.bold = field == "1",
                            "3" | "23" => pen.italic = field == "3",
                            "4" | "24" => pen.underline = field == "4",
                            "39" => pen.ink = well.ink.clone(),
                            "49" => pen.paper = well.paper.clone(),
                            "38" | "48" => {
                                assert_eq!(fields.next(), Some("2"));
                                let rgb: Vec<_> = fields.by_ref().take(3).collect();
                                *if field == "38" {
                                    &mut pen.ink
                                } else {
                                    &mut pen.paper
                                } = rgb.join(";");
                            }
                            _ => panic!("unexpected SGR {field} in {line:?}"),
                        }
                    }
                    rest = &code[end + 1..];
                } else if let Some(osc) = rest.strip_prefix("\x1b]") {
                    let end = osc.find(['\x07', '\x1b']).unwrap();
                    if let Some(link) = osc[..end].strip_prefix("8;") {
                        pen.link = link.split_once(';').unwrap().1.into();
                    }
                    rest = &osc[end + if osc[end..].starts_with('\x07') { 1 } else { 2 }..];
                } else {
                    let grapheme = rest.graphemes(true).next().unwrap();
                    row.push(Cell {
                        text: grapheme.into(),
                        ..pen.clone()
                    });
                    rest = &rest[grapheme.len()..];
                }
            }
            row.resize(
                columns,
                Cell {
                    text: " ".into(),
                    ..pen.clone()
                },
            );
            rows.push(row);
        }
        rows
    }

    fn text(row: &[Cell]) -> String {
        row.iter().map(|cell| cell.text.as_str()).collect()
    }

    /// Draws `reply` as Chiperus's and compares it, cell for cell and colours included, with the reply in an
    /// approved prototype.
    fn assert_reply_matches(reply: &str, prototype: &str, columns: usize) {
        let expected = screen(prototype, columns);
        let top = expected
            .iter()
            .position(|row| text(row).trim() == "Chiperus")
            .expect("the prototype shows Chiperus's reply");
        let mut transcript = Transcript::default();
        transcript.append(Message::Chef, reply, None);
        let rows = transcript.layout(columns);
        // Every block ends with a blank row; the prototype puts the composer's rule there instead.
        let (spacer, rows) = rows.split_last().unwrap();
        assert!(spacer.is_empty());
        assert!(
            text(&expected[top + rows.len()]).starts_with("─"),
            "{columns} columns: the reply should end where the prototype's does"
        );
        for (n, row) in rows.iter().enumerate() {
            let actual = &screen(row, columns)[0];
            let want = &expected[top + n];
            if let Some(column) = (0..columns).find(|&c| actual[c] != want[c]) {
                panic!(
                    "{columns} columns, reply row {n}, column {}:\n  expected {:?}\n  actual   {:?}\n  expected |{}|\n  actual   |{}|",
                    column + 1,
                    want[column],
                    actual[column],
                    text(want),
                    text(actual)
                );
            }
        }
    }

    /// R-DISP-8, R-DISP-9 and R-DISP-10: the figure's reply, drawn at both sizes, matches the approved prototypes
    /// cell for cell, colours included.
    #[test]
    fn every_markdown_form_matches_approved_prototype() {
        let reply = include_str!("../../../../specifications/chipolata/prototypes/replies.txt");
        let wide =
            include_str!("../../../../specifications/chipolata/prototypes/markdown-wide.ansi");
        let narrow =
            include_str!("../../../../specifications/chipolata/prototypes/markdown-narrow.ansi");
        assert_reply_matches(reply, wide, 100);
        assert_reply_matches(reply, narrow, 56);
    }

    /// Blank rows follow the reply's blank lines: in the opening figure a heading sits directly on its paragraph.
    /// Its `text` code block is shown as written, in the panel's plain ink.
    #[test]
    fn the_opening_reply_matches_approved_prototype() {
        let reply =
            include_str!("../../../../specifications/chipolata/prototypes/opening-reply.txt");
        let wide =
            include_str!("../../../../specifications/chipolata/prototypes/opening-wide.ansi");
        let narrow =
            include_str!("../../../../specifications/chipolata/prototypes/opening-narrow.ansi");
        assert_reply_matches(reply, wide, 100);
        assert_reply_matches(reply, narrow, 56);
    }

    fn printed(blocks: &[(Message, &str)], columns: usize) -> Vec<String> {
        let mut transcript = Transcript::default();
        for &(kind, text) in blocks {
            transcript.append(kind, text, None);
        }
        transcript
            .layout(columns)
            .iter()
            .map(|row| printable(row).trim_end().to_owned())
            .collect()
    }

    fn shown(rows: &[String], line: &str) -> usize {
        rows.iter().filter(|row| row.contains(line)).count()
    }

    /// B1: a list marker after a Unicode space is still a list, and the pane stays up.
    #[test]
    fn a_list_marker_after_a_unicode_space_draws_as_a_list() {
        for kind in [Message::Chef, Message::Prompt, Message::Reply] {
            for (source, drawn) in [
                ("\u{3000}- 項目", "• 項目"),
                ("\u{a0}1. item", "1. item"),
                ("- a\n\u{3000}- b", "• b"),
            ] {
                let rows = printed(&[(kind, source)], 100);
                assert_eq!(shown(&rows, drawn), 1, "{source:?}:\n{}", rows.join("\n"));
            }
        }
    }

    /// M1: nesting deeper than the pane can show still draws its text instead of exhausting the stack.
    #[test]
    fn deeply_nested_quotes_and_lists_still_draw_their_text() {
        for source in [
            format!("{} deep", ">".repeat(20_000)),
            format!("{}deep", "- ".repeat(10_000)),
        ] {
            let rows = printed(&[(Message::Chef, &source)], 100);
            assert_eq!(shown(&rows, "deep"), 1, "{}", &source[..20]);
        }
    }

    /// M2: autowrap is off, so a row wider than the pane loses its end. Wide tables, deep code indents and deep
    /// lists stay inside the pane.
    #[test]
    fn every_row_fits_the_pane() {
        let table = format!(
            "{}|\n{}|\n{}|\n",
            "| head ".repeat(16),
            "|---".repeat(16),
            "| cell ".repeat(16)
        );
        let code = format!("```\n{}x = 1\n```\n", " ".repeat(60));
        let lists: String = (0..15)
            .map(|n| format!("{}- level {n}\n", "  ".repeat(n)))
            .collect();
        for columns in [56, 33] {
            for source in [&table, &code, &lists] {
                for kind in [Message::Chef, Message::Prompt, Message::Reply] {
                    let mut transcript = Transcript::default();
                    transcript.append(kind, source, None);
                    for row in transcript.layout(columns) {
                        assert!(
                            cells(row) <= columns,
                            "{columns} columns: {:?}",
                            printable(row)
                        );
                    }
                }
            }
        }
    }

    /// M3: a long line costs time in proportion to its length. Four times the text may take about four times as
    /// long; quadratic work takes sixteen.
    #[test]
    fn long_lines_render_in_linear_time() {
        let fastest = |source: &str| {
            (0..5)
                .map(|_| {
                    let mut transcript = Transcript::default();
                    transcript.append(Message::Chef, source, None);
                    let start = std::time::Instant::now();
                    transcript.layout(100);
                    start.elapsed()
                })
                .min()
                .unwrap()
        };
        for unit in ["*x ", "_x ", "w", "[a "] {
            let short = fastest(&unit.repeat(25_000 / unit.len()));
            let long = fastest(&unit.repeat(100_000 / unit.len()));
            assert!(
                long < short * 8,
                "{unit:?}: 25 KB took {short:?}, 100 KB took {long:?}"
            );
        }
    }

    /// M4: inline code can run over a line break and stays literal on both rows.
    #[test]
    fn inline_code_over_a_line_break_stays_literal() {
        let rows = printed(&[(Message::Chef, "start `foo\n**bar** baz` end")], 100);
        assert_eq!(shown(&rows, "**bar** baz end"), 1, "{}", rows.join("\n"));
    }

    /// M5: as in GitHub's tables, `\|` in a cell is a pipe, inside code too.
    #[test]
    fn an_escaped_pipe_in_a_table_cell_is_a_pipe() {
        let rows = printed(&[(Message::Chef, "| Code |\n|---|\n| `a\\|b` |\n")], 100);
        assert_eq!(shown(&rows, " a|b"), 1, "{}", rows.join("\n"));
    }

    /// M6: a code panel in a list is spaced alike above and below, and the spacing follows the source's blank
    /// lines, as reply blocks do.
    #[test]
    fn a_panel_in_a_list_is_spaced_alike_above_and_below() {
        for (reply, spaced) in [
            (
                "1. Run this:\n   ```sh\n   make\n   ```\n2. Then that.",
                false,
            ),
            (
                "1. Run this:\n\n   ```sh\n   make\n   ```\n\n2. Then that.",
                true,
            ),
            ("1. Run this:\n```sh\nmake\n```\n2. Then that.", false),
        ] {
            let rows = printed(&[(Message::Chef, reply)], 100);
            let panel = rows.iter().position(|row| row.contains("make")).unwrap();
            let blank = (rows[panel - 1].is_empty(), rows[panel + 1].is_empty());
            assert_eq!(blank, (spaced, spaced), "{reply:?}:\n{}", rows.join("\n"));
        }
    }

    /// M7: three marks make text bold and italic at once, and the marks are not shown.
    #[test]
    fn three_marks_make_text_bold_and_italic() {
        let mut transcript = Transcript::default();
        transcript.append(Message::Chef, "A ***both*** word", None);
        let row = &transcript.layout(100)[1];
        let cells = &screen(row, 100)[0];
        let start = text(cells).find("both").expect(&text(cells));
        assert!(
            text(cells).contains("A both word")
                && cells[start..start + 4].iter().all(|c| c.bold && c.italic),
            "{cells:?}"
        );
    }

    #[test]
    fn markdown_inside_a_fenced_block_is_left_as_written() {
        let reply = "Run it:\n\n```md\n# Not a heading\n**not bold** and `not code`\n- not a list\n```\n\n> Quoted:\n> ```\n> **still not bold** and _not italic_\n> ```\n";
        for kind in [Message::Chef, Message::Prompt, Message::Reply] {
            let rows = printed(&[(kind, reply)], 100);
            for line in [
                "# Not a heading",
                "**not bold** and `not code`",
                "- not a list",
                "**still not bold** and _not italic_",
            ] {
                assert_eq!(
                    shown(&rows, line),
                    1,
                    "{line:?} was not drawn as written:\n{}",
                    rows.join("\n")
                );
            }
        }
    }

    #[test]
    fn a_table_inside_a_code_block_stays_text() {
        let reply = "Fenced:\n\n```\n| a | b |\n|---|---|\n| 1 | 2 |\n```\n\nIndented:\n\n    | a | b |\n    |---|---|\n    | 1 | 2 |\n";
        let rows = printed(&[(Message::Chef, reply)], 100);
        for line in ["| a | b |", "|---|---|", "| 1 | 2 |"] {
            assert_eq!(
                shown(&rows, line),
                2,
                "{line:?} was not drawn as written:\n{}",
                rows.join("\n")
            );
        }
        assert_eq!(shown(&rows, "┼"), 0, "{}", rows.join("\n"));
    }

    #[test]
    fn inline_code_stays_literal() {
        let reply = "Use `` **x** `` or **see `a**b` here**.";
        let rows = printed(&[(Message::Chef, reply)], 100);
        assert_eq!(
            shown(&rows, "Use **x** or see a**b here."),
            1,
            "{}",
            rows.join("\n")
        );
    }

    #[test]
    fn wide_change_previews_clamp_but_approval_keeps_every_cell() {
        let text = format!("-{}old ending\n+{}new ending\n", "界".repeat(30), "x".repeat(60));
        let preview = printed(&[(Message::Diff, &text)], 100);
        assert!(preview.iter().any(|row| {
            row.split_once('│')
                .is_some_and(|(old, new)| old.trim_end().ends_with('…') && new.ends_with('…'))
        }));
        assert_eq!(shown(&preview, "ending"), 0);

        let approval = printed(&[(Message::Review, &text)], 100);
        assert_eq!(shown(&approval, "old ending"), 1);
        assert_eq!(shown(&approval, "new ending"), 1);
        assert!(approval.iter().all(|row| width(row) <= 100));

        let narrow = printed(&[(Message::Diff, "-before\n+after\n")], 56);
        assert!(narrow.iter().all(|row| !row.contains('│')));
        assert_eq!(shown(&narrow, "-before"), 1);
        assert_eq!(shown(&narrow, "+after"), 1);
    }

    /// A guard, not a regression: these rows never went through Markdown, and must not start to.
    #[test]
    fn diffs_run_output_and_tool_rows_stay_as_written() {
        let mut transcript = Transcript::default();
        let ran = FileCall {
            action: FileAction::Ran,
            path: "rg '**x**' | head".into(),
            tail: " · exit 0".into(),
            delta: None,
        };
        transcript.append(Message::Tool, "", Some(ran));
        transcript.append(
            Message::Tool,
            "",
            Some(file_call(FileAction::Read, "notes/**draft**.md", None)),
        );
        transcript.append(
            Message::Output,
            "| c | d |\n|---|---|\n**x** and `y`\n",
            None,
        );
        transcript.append(Message::Diff, "-| a | b |\n+**x** | `y`\n", None);
        transcript.append(Message::Tool, "**x** | `y`\n", None);
        let rows: Vec<_> = transcript
            .layout(100)
            .iter()
            .map(|row| printable(row).trim_end().to_owned())
            .collect();
        for line in [
            "Ran rg '**x**' | head · exit 0",
            "Read notes/**draft**.md",
            "| c | d |",
            "|---|---|",
            "**x** and `y`",
            "-| a | b |",
            "+**x** | `y`",
            "· **x** | `y`",
        ] {
            assert!(
                shown(&rows, line) > 0,
                "{line:?} was not drawn as written:\n{}",
                rows.join("\n")
            );
        }
    }
}
