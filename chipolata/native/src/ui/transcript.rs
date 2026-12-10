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
    let split = path.trim_end_matches('/').rfind('/').map_or(0, |n| n + 1);
    let colour = if update {
        MINT
    } else if action == super::FileAction::Read {
        LILAC
    } else {
        QUIET
    };
    let name = if update || action == super::FileAction::Read {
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

fn layout_block(rows: &mut Vec<String>, columns: usize, block: &Block, previous: Option<Message>) {
    let kind = block.kind;
    let text = clean(block.text.trim_end_matches('\n'));
    if matches!(
        kind,
        Message::Prompt
            | Message::Question
            | Message::Rule
            | Message::Lint
            | Message::Check
            | Message::Refusal
    ) {
        bubble(rows, columns, kind, &text, None);
        return;
    }
    if let Some(title) = kind.title() {
        rows.push(format!(" {}\x1b[1m{title}{RESET}", fg(TEXT)));
    }
    let body = if let Some(file) = &block.file {
        file_label(file)
    } else {
        match kind {
            Message::Reply | Message::Chef => markdown(&text),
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
    let inset = matches!(kind, Message::Grant | Message::Update)
        || kind == Message::Diff && previous == Some(Message::Update);
    let columns = columns - if inset { 6 } else { 3 };
    let lines = wrap(body.trim_end_matches('\n'), columns);
    let inner = if kind == Message::Grant {
        lines.iter().map(|line| cells(line)).max().unwrap_or(0)
    } else {
        columns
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
    } else if prompt {
        SKY
    } else if kind == Message::Question {
        LILAC
    } else {
        ROSE
    };
    let fill = if prompt && queued.is_none() {
        format!("{}{}", fg(ON_ACCENT), bg(SKY))
    } else {
        format!(
            "{}{}",
            fg(TEXT),
            bg(if queued.is_some() { PAPER } else { RAISED })
        )
    };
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

fn inline(out: &mut String, text: &str) {
    let mut rest = text;
    while let Some(at) = rest.find(['`', '*', '_', '[', '\\']) {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        if let Some(escaped) = rest
            .strip_prefix('\\')
            .and_then(|s| s.chars().next())
            .filter(|c| c.is_ascii_punctuation())
        {
            out.push(escaped);
            rest = &rest[1 + escaped.len_utf8()..];
            continue;
        }
        if let Some((label, href)) = rest
            .strip_prefix('[')
            .and_then(|s| s.split_once("]("))
            .and_then(|(label, after)| after.split_once(')').map(|(href, _)| (label, href)))
        {
            let _ = write!(out, "{}{label}", fg(SKY));
            if label != href {
                let _ = write!(out, " ({href})");
            }
            out.push_str(RESET);
            rest = &rest[label.len() + href.len() + 4..];
            continue;
        }
        let delimiter = if rest.starts_with("**") {
            "**"
        } else if rest.starts_with("__") {
            "__"
        } else {
            &rest[..1]
        };
        if matches!(delimiter.as_bytes()[0], b'`' | b'*' | b'_') {
            if let Some((value, tail)) = rest[delimiter.len()..]
                .split_once(delimiter)
                .filter(|(value, _)| !value.is_empty() && !value.starts_with(char::is_whitespace))
            {
                let (start, end) = match delimiter {
                    "`" => (fg(PINK), "\x1b[39m"),
                    "**" | "__" => ("\x1b[1m".into(), "\x1b[22m"),
                    _ => ("\x1b[3m".into(), "\x1b[23m"),
                };
                let _ = write!(out, "{start}{value}{end}");
                rest = tail;
                continue;
            }
        }
        out.push_str(&rest[..1]);
        rest = &rest[1..];
    }
    out.push_str(rest);
}

fn table_separator(text: &str) -> bool {
    let text = text.trim().trim_matches('|');
    text.contains('-')
        && text.split('|').all(|col| {
            let col = col.trim().trim_matches(':');
            col.len() >= 3 && col.bytes().all(|c| c == b'-')
        })
}

fn markdown(text: &str) -> String {
    let mut out = String::new();
    let mut lines = text.split('\n').peekable();
    let mut list = false;
    while let Some(line) = lines.next() {
        let trimmed = line.trim_start();
        let fence = if trimmed.starts_with("```") {
            Some('`')
        } else if trimmed.starts_with("~~~") {
            Some('~')
        } else {
            None
        };
        if let Some(fence) = fence {
            let limit = trimmed.chars().take_while(|&c| c == fence).count();
            let lang = trimmed[limit..].split_whitespace().next().unwrap_or("");
            let pink = fg(PINK);
            let code = fg(CODE_INK);
            let paper = bg(CODE_PAPER);
            let _ = writeln!(
                out,
                "{pink}┌─{}{lang}{RESET}",
                if lang.is_empty() { "" } else { " " }
            );
            let mut quote = "";
            for line in lines.by_ref() {
                let tail = line.trim();
                if tail.len() >= limit && tail.chars().all(|c| c == fence) {
                    break;
                }
                let _ = write!(out, "{pink}│{RESET}{paper}{code} ");
                syntax(&mut out, line, lang, &mut quote);
                let _ = writeln!(out, "{RESET}");
            }
            out.push('\n');
            continue;
        }
        let marks = trimmed.bytes().take_while(|&b| b == b'#').count();
        if (1..=6).contains(&marks) && trimmed[marks..].starts_with(' ') {
            let _ = write!(out, "\x1b[1m{}", fg(TEXT));
            inline(
                &mut out,
                trimmed[marks..].trim().trim_end_matches('#').trim_end(),
            );
            let _ = write!(out, "{RESET}\n\n");
            continue;
        }
        if lines.peek().is_some_and(|s| {
            let s = s.trim();
            s.len() >= 3 && (s.bytes().all(|b| b == b'=') || s.bytes().all(|b| b == b'-'))
        }) && !trimmed.is_empty()
        {
            lines.next();
            let _ = write!(out, "\x1b[1m{}", fg(TEXT));
            inline(&mut out, trimmed);
            let _ = write!(out, "{RESET}\n\n");
            continue;
        }
        if line.contains('|') && lines.peek().is_some_and(|line| table_separator(line)) {
            lines.next();
            let mut row = Some(line);
            let mut header = true;
            while let Some(line) = row {
                for cell in line.trim().trim_matches('|').split('|') {
                    if header {
                        out.push_str("\x1b[1m");
                    }
                    inline(&mut out, cell.trim());
                    if header {
                        out.push_str("\x1b[22m");
                    }
                    out.push_str("  │  ");
                }
                out.push('\n');
                header = false;
                row = lines.next_if(|line| line.contains('|'));
            }
            continue;
        }
        if let Some(line) = trimmed.strip_prefix('>') {
            let _ = write!(out, "{}│ ", fg(QUIET));
            inline(&mut out, line.strip_prefix(' ').unwrap_or(line));
            let _ = writeln!(out, "{RESET}");
            if !lines
                .peek()
                .is_some_and(|line| line.trim_start().starts_with('>'))
            {
                out.push('\n');
            }
            continue;
        }
        let marker = trimmed.bytes().take_while(u8::is_ascii_digit).count();
        let ordered = marker != 0 && trimmed[marker..].starts_with(". ");
        let bullet = ["- ", "* ", "+ "].iter().any(|s| trimmed.starts_with(s));
        if ordered || bullet {
            spaces(&mut out, (line.len() - trimmed.len()) / 2 * 2);
            if ordered {
                out.push_str(&trimmed[..marker + 2]);
            } else {
                out.push_str("• ");
            }
            inline(&mut out, &trimmed[if ordered { marker + 2 } else { 2 }..]);
            out.push('\n');
            list = true;
            continue;
        }
        if list {
            out.push('\n');
            list = false;
            if trimmed.is_empty() {
                continue;
            }
        }
        if let Some(status) = line.strip_prefix("Verification: ") {
            if let Some(ink) = match status.trim_end_matches('.') {
                "passed" => Some(MINT),
                "failed" => Some(ROSE),
                "not run" => Some(QUIET),
                _ => None,
            } {
                let _ = writeln!(
                    out,
                    "{}\x1b[1mVerification: {}{status}{RESET}",
                    fg(TEXT),
                    fg(ink)
                );
                continue;
            }
        }
        inline(&mut out, line);
        out.push('\n');
    }
    out
}

fn token(out: &mut String, text: &str, ink: &str) {
    let _ = write!(out, "\x1b[38;2;{ink}m{text}\x1b[38;2;{CODE_INK}m");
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

fn syntax(out: &mut String, line: &str, language: &str, quote: &mut &'static str) {
    let lang = language.to_ascii_lowercase();
    let python = matches!(lang.as_str(), "python" | "python3" | "py");
    let shell = matches!(lang.as_str(), "bash" | "sh" | "shell");
    let web = matches!(lang.as_str(), "html" | "xml" | "svg");
    let js = matches!(
        lang.as_str(),
        "js" | "jsx" | "ts" | "tsx" | "javascript" | "typescript" | "json" | "css"
    );
    if !python && !shell && !web && !js {
        if lang == "diff" {
            out.push_str(&diff(line, false));
        } else {
            out.push_str(line);
        }
        return;
    }
    let mut rest = line;
    let mut declaration = false;
    let mut tag = false;
    while !rest.is_empty() {
        if !quote.is_empty() {
            if let Some(end) = string_end(rest, quote) {
                token(out, &rest[..end], STRING);
                rest = &rest[end..];
                *quote = "";
            } else {
                token(out, rest, STRING);
                break;
            }
            continue;
        }
        let c = rest.chars().next().unwrap();
        let boundary = rest.len() == line.len()
            || line[..line.len() - rest.len()]
                .ends_with(|c: char| c.is_whitespace() || ";|&()<>".contains(c));
        if c == '#' && (python || shell && boundary) {
            token(out, rest, COMMENT);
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
            token(out, &rest[..size], PINK);
            rest = &rest[size..];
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
            token(out, &rest[..size], BRACKET);
            rest = &rest[size..];
            tag = true;
            declaration = true;
            continue;
        }
        if web && tag && (c == '>' || rest.starts_with("/>")) {
            let size = if c == '>' { 1 } else { 2 };
            token(out, &rest[..size], BRACKET);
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
            token(out, &rest[..size], STRING);
            rest = &rest[size..];
            if end.is_none() && (shell || delim.len() == 3) {
                *quote = delim;
            }
            continue;
        }
        if python && c == '@' {
            let size = 1 + rest[1..]
                .bytes()
                .take_while(|b| b.is_ascii_alphanumeric() || b"_.".contains(b))
                .count();
            token(out, &rest[..size], BRACKET);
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
                || shell
                    && boundary
                    && (tail.is_empty()
                        || tail.starts_with(|c: char| c.is_whitespace() || ";|&()<>".contains(c)))
                    && matches!(
                        word,
                        "if" | "then"
                            | "elif"
                            | "else"
                            | "fi"
                            | "for"
                            | "in"
                            | "do"
                            | "done"
                            | "while"
                            | "until"
                            | "case"
                            | "esac"
                            | "select"
                            | "function"
                            | "time"
                            | "coproc"
                    )
            {
                Some(KEYWORD)
            } else {
                None
            };
            if let Some(colour) = colour {
                token(out, word, colour);
            } else {
                out.push_str(word);
            }
            declaration = python && matches!(word, "def" | "class");
            rest = tail;
            continue;
        }
        out.push(c);
        rest = &rest[c.len_utf8()..];
    }
}
