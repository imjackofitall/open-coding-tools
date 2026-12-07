use super::{Host, LIMIT, Refusal, Result, diagnostic, exact_path, file_error, worker};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::File;
use std::io::Read;

const PAGE: usize = 16 * 1024;
const LINE: usize = 2048;
const RANGE_NEXT: &str = "Select a displayed range inside the file.";

#[derive(Debug, Clone, Serialize)]
pub struct SourceLine {
    pub line: usize,
    pub anchor: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Excerpt {
    pub path: String,
    pub tag: u64,
    pub total: usize,
    pub lines: Vec<SourceLine>,
    #[serde(skip)]
    issued_lines: Vec<usize>,
}

#[derive(Debug, Serialize)]
pub struct SearchResult {
    pub matches: Vec<Excerpt>,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LineRange {
    pub first: usize,
    pub last: usize,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RangeEdit {
    pub first: usize,
    pub last: usize,
    pub insert: bool,
    pub replacement: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    pub path: String,
    pub tag: u64,
    pub first: usize,
    pub last: usize,
    pub insert: bool,
    pub replacement: String,
}

#[derive(Debug, Serialize)]
pub struct FileChange {
    pub removed: String,
    pub added: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diagnostics: Option<Vec<diagnostic::Diagnostic>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub excerpts: Vec<Excerpt>,
}

#[derive(Debug)]
pub struct PreparedEdit {
    pub path: String,
    pub before: Vec<u8>,
    pub after: Vec<u8>,
    pub change: FileChange,
}

pub(super) struct View {
    tag: u64,
    hash: String,
    shown: HashSet<usize>,
}

fn line_number(line: usize, text: String) -> SourceLine {
    let hash = Sha256::digest(text.as_bytes());
    SourceLine {
        line,
        anchor: format!("{:02X}{:02X}", hash[0], hash[1]),
        text,
    }
}

fn issue(path: &str, tag: u64, total: usize, lines: Vec<SourceLine>) -> Excerpt {
    let issued_lines = lines.iter().map(|line| line.line).collect();
    Excerpt {
        path: path.into(),
        tag,
        total,
        lines,
        issued_lines,
    }
}

fn expose_lines(
    lines: &[&str],
    first: usize,
    last: usize,
    budget: &mut usize,
    visible: &mut Vec<SourceLine>,
) {
    for line in first..=last {
        let text = lines[line - 1];
        if text.len() > LINE {
            continue;
        }
        let cost = serde_json::to_vec(text)
            .expect("serialise source line")
            .len()
            + 48;
        if cost > *budget {
            break;
        }
        *budget -= cost;
        visible.push(line_number(line, text.into()));
    }
}

fn page(
    path: &str,
    view: &View,
    lines: &[&str],
    first: usize,
    last: usize,
    budget: &mut usize,
) -> Excerpt {
    let mut visible = Vec::new();
    if *budget > 0 {
        expose_lines(
            lines,
            first,
            last.min(first.saturating_add(39)).min(lines.len()),
            budget,
            &mut visible,
        );
    }
    issue(path, view.tag, lines.len(), visible)
}

fn recover(path: &str, view: &View, lines: &[&str], first: usize) -> Excerpt {
    let mut budget = PAGE;
    page(
        path,
        view,
        lines,
        first.clamp(1, lines.len().max(1)),
        usize::MAX,
        &mut budget,
    )
}

fn range_error(path: &str, view: &View, lines: &[&str], next: &'static str) -> Refusal {
    Refusal::new(
        "range-invalid",
        format!(
            "Invalid range for {path}#{} ({} lines)",
            view.tag,
            lines.len()
        ),
        next,
    )
}

fn validate(
    path: &str,
    view: &View,
    lines: &[&str],
    tag: u64,
    first: usize,
    last: usize,
    insert: bool,
) -> Result<()> {
    if view.tag != tag {
        return Err(Refusal::new(
            "stale-snapshot",
            format!("Snapshot #{tag} is no longer current. Nothing written."),
            "Review the current tag and use it if the edit still applies.",
        )
        .evidence(recover(path, view, lines, first)));
    }
    if first < usize::from(!insert)
        || last < first
        || last > lines.len()
        || (insert && last != first)
    {
        return Err(range_error(path, view, lines, RANGE_NEXT));
    }
    for n in first.max(1)..=last {
        if !view.shown.contains(&n) {
            let mut budget = PAGE;
            let excerpt = page(path, view, lines, n, last, &mut budget);
            let reason = format!("Line {n} was not displayed for #{tag}. Nothing written.");
            return Err(if excerpt.lines.is_empty() {
                Refusal::new(
                    "anchors-unseen",
                    reason,
                    "This line is too long to show. Choose a smaller change that does not replace it.",
                )
            } else {
                Refusal::new(
                    "anchors-unseen",
                    reason,
                    "Review the returned lines, then retry the same edit.",
                )
                .evidence(excerpt)
            });
        }
    }
    Ok(())
}

fn replacement(text: &str) -> Option<impl Iterator<Item = &str> + Clone> {
    let stripped = remove_eol(text);
    let last = stripped.bytes().filter(|&b| b == b'\n').count();
    let lines = stripped.split('\n').enumerate().map(move |(i, line)| {
        if i < last {
            line.strip_suffix('\r').unwrap_or(line)
        } else {
            line
        }
    });
    (!text.is_empty()).then_some(lines)
}

fn eol(line: &str) -> &'static str {
    if line.ends_with("\r\n") { "\r\n" } else { "\n" }
}

fn remove_eol(text: &str) -> &str {
    text.strip_suffix('\n')
        .map_or(text, |text| text.strip_suffix('\r').unwrap_or(text))
}

fn size(text: &str) -> Result<()> {
    if text.len() > LIMIT {
        return Err(Refusal::new(
            "file-too-large",
            "Write exceeds 1 MiB",
            "Keep the file under the protected write limit.",
        ));
    }
    Ok(())
}

fn change(path: &str, text: &str, removed: String, added: String) -> FileChange {
    FileChange {
        removed,
        added,
        diagnostics: diagnostic::lint(path, text),
        excerpts: Vec::new(),
    }
}

fn temp_path(path: &str) -> Result<String> {
    let mut random = [0u8; 16];
    File::open("/dev/urandom")
        .and_then(|mut file| file.read_exact(&mut random))
        .map_err(file_error)?;
    let [a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p] = random;
    let prefix = path
        .rsplit_once('/')
        .map_or("", |(parent, _)| &path[..parent.len() + 1]);
    Ok(format!(
        "{prefix}.chipolata-{a:02x}{b:02x}{c:02x}{d:02x}-{e:02x}{f:02x}-{g:02x}{h:02x}-{i:02x}{j:02x}-{k:02x}{l:02x}{m:02x}{n:02x}{o:02x}{p:02x}"
    ))
}

impl Host {
    fn view(&mut self, path: &str, hash: String) -> &View {
        let view = self.views.entry(path.into()).or_insert_with(|| View {
            tag: 0,
            hash: String::new(),
            shown: HashSet::new(),
        });
        if view.hash != hash {
            self.tag += 1;
            view.tag = self.tag;
            view.hash = hash;
            view.shown.clear();
        }
        view
    }

    pub fn expose(&mut self, page: &Excerpt) {
        if let Some(view) = self
            .views
            .get_mut(&page.path)
            .filter(|view| view.tag == page.tag)
        {
            view.shown.extend(
                page.issued_lines
                    .iter()
                    .copied()
                    .filter(|line| page.lines.iter().any(|item| item.line == *line)),
            );
        }
    }

    pub fn search(&mut self, path: &str, query: &str) -> Result<SearchResult> {
        if query.is_empty() || query.len() > 2048 || query.contains(['\n', '\r', '\0']) {
            return Err(Refusal::new(
                "invalid-query",
                "Search requires literal text on one line (up to 2 KiB)",
                "Supply a non-empty, case-sensitive search string.",
            ));
        }
        let _guard = self.access()?;
        let found = self.discover(path, query)?;
        Ok(SearchResult {
            truncated: found.listing.truncated,
            matches: found
                .matches
                .into_iter()
                .map(|hit| {
                    let tag = self.view(&hit.path, hit.snapshot).tag;
                    let lines = hit
                        .lines
                        .into_iter()
                        .map(|line| line_number(line.line, line.text))
                        .collect();
                    issue(&hit.path, tag, hit.total, lines)
                })
                .collect(),
        })
    }

    pub fn read(&mut self, path: &str, first: usize, last: usize) -> Result<Excerpt> {
        let _guard = self.access()?;
        let text = self.text(path, LIMIT)?;
        let view = self.view(path, worker::digest(text.as_bytes()));
        let lines: Vec<_> = text.split_inclusive('\n').collect();
        if first == 0 || last < first || !lines.is_empty() && first > lines.len() {
            return Err(range_error(
                path,
                view,
                &lines,
                "Choose a range inside the file.",
            ));
        }
        let mut budget = PAGE;
        let result = page(path, view, &lines, first, last, &mut budget);
        if result.total != 0 && result.lines.is_empty() {
            return Err(Refusal::new(
                "line-too-large",
                "No complete lines in the requested page fit the display limit.",
                "Choose a different range.",
            ));
        }
        Ok(result)
    }

    pub fn read_ranges(&mut self, path: &str, ranges: &[LineRange]) -> Result<Excerpt> {
        let _guard = self.access()?;
        let text = self.text(path, LIMIT)?;
        let view = self.view(path, worker::digest(text.as_bytes()));
        let lines: Vec<_> = text.split_inclusive('\n').collect();
        let invalid = || {
            range_error(
                path,
                view,
                &lines,
                "Choose 2–4 sorted, disjoint ranges inside the file, totalling at most 40 lines.",
            )
        };
        if !(2..=4).contains(&ranges.len()) {
            return Err(invalid());
        }
        let (mut previous, mut count) = (0, 0);
        for range in ranges {
            if range.first <= previous || range.last < range.first || range.last > lines.len() {
                return Err(invalid());
            }
            count += range.last - range.first + 1;
            previous = range.last;
        }
        if count > 40 {
            return Err(invalid());
        }
        let mut visible = Vec::new();
        let mut budget = PAGE;
        for range in ranges {
            expose_lines(&lines, range.first, range.last, &mut budget, &mut visible);
        }
        Ok(issue(path, view.tag, lines.len(), visible))
    }

    fn prepare(&mut self, edit: &Edit, before: &str, hash: String) -> Result<(String, FileChange)> {
        let path = &edit.path;
        let view = self.view(path, hash);
        let mut lines: Vec<_> = before.split_inclusive('\n').collect();
        validate(
            path,
            view,
            &lines,
            edit.tag,
            edit.first,
            edit.last,
            edit.insert,
        )?;
        let bom = strip_bom(&mut lines);
        let last_byte = lines.last().copied().unwrap_or("\n");
        let final_newline = last_byte.ends_with('\n');
        let ending = eol(lines
            .get(edit.first.saturating_sub(1))
            .copied()
            .unwrap_or(""));
        let start = if edit.insert {
            edit.first
        } else {
            edit.first - 1
        };
        let mut next = String::with_capacity(before.len());
        next.push_str(bom);
        for line in &lines[..start] {
            next.push_str(line);
        }
        let mut added = String::new();
        if let Some(mut replacements) = replacement(&edit.replacement).map(Iterator::peekable) {
            while let Some(line) = replacements.next() {
                added.push_str(line);
                if replacements.peek().is_some() || edit.last < lines.len() || final_newline {
                    added.push_str(ending);
                }
            }
        }
        if start > 0 && !next.ends_with('\n') && !added.is_empty() {
            next.push_str(ending);
        }
        next.push_str(&added);
        for line in &lines[edit.last..] {
            next.push_str(line);
        }
        size(&next)?;
        let change = change(path, &next, lines[start..edit.last].concat(), added);
        Ok((next, change))
    }

    pub fn propose_edits(&mut self, edits: &[Edit]) -> Result<Vec<PreparedEdit>> {
        let invalid = || {
            Refusal::new(
                "tool-arguments-invalid",
                "A proposal requires 1–4 distinct paths",
                "Submit one edit per distinct path.",
            )
        };
        if !(1..=4).contains(&edits.len()) {
            return Err(invalid());
        }
        let mut seen = HashSet::new();
        for edit in edits {
            if !seen.insert(&edit.path) {
                return Err(invalid());
            }
            self.target(&edit.path, true)?;
        }
        let mut prepared = Vec::with_capacity(edits.len());
        for edit in edits {
            let before = self.text(&edit.path, LIMIT)?;
            let hash = worker::digest(before.as_bytes());
            let (after, change) = self.prepare(edit, &before, hash)?;
            prepared.push(PreparedEdit {
                path: edit.path.clone(),
                before: before.into_bytes(),
                after: after.into_bytes(),
                change,
            });
        }
        Ok(prepared)
    }

    fn write(&self, path: &str, expected: Option<&str>, text: &str) -> Result<()> {
        size(text)?;
        exact_path(&self.root, path, true).map_err(file_error)?;
        let temporary = temp_path(path)?;
        let target = self.root.join(path);
        let temp = self.root.join(&temporary);
        self.worker(
            worker::Operation::Write {
                path,
                expected,
                temporary: &temporary,
                text,
            },
            &[&target, &temp],
        )?;
        Ok(())
    }

    fn save(&mut self, path: &str, snapshot: &str, text: &str, first: usize) -> Result<()> {
        if let Err(refusal) = self.write(path, Some(snapshot), text) {
            if refusal.code != "stale-snapshot" {
                return Err(refusal);
            }
            if let Ok(text) = self.text(path, LIMIT) {
                let view = self.view(path, worker::digest(text.as_bytes()));
                let lines: Vec<_> = text.split_inclusive('\n').collect();
                return Err(refusal.evidence(recover(path, view, &lines, first)));
            }
            return Err(refusal);
        }
        Ok(())
    }

    pub fn edit_file(&mut self, edit: &Edit) -> Result<FileChange> {
        self.target(&edit.path, false)?;
        let _guard = self.access()?;
        let before = self.text(&edit.path, LIMIT)?;
        let hash = worker::digest(before.as_bytes());
        let (text, change) = self.prepare(edit, &before, hash.clone())?;
        self.save(&edit.path, &hash, &text, edit.first)?;
        Ok(change)
    }

    pub fn create_file(&mut self, path: &str, text: &str) -> Result<FileChange> {
        self.target(path, false)?;
        let _guard = self.access()?;
        self.write(path, None, text)?;
        Ok(change(path, text, String::new(), text.into()))
    }

    pub fn edit_ranges(
        &mut self,
        path: &str,
        tag: u64,
        ranges: &[RangeEdit],
    ) -> Result<FileChange> {
        self.target(path, false)?;
        if !(1..=40).contains(&ranges.len()) {
            return Err(Refusal::new(
                "range-invalid",
                "Supply between 1 and 40 changes.",
                "Choose non-overlapping ranges in the current snapshot.",
            ));
        }
        let _guard = self.access()?;
        let before = self.text(path, LIMIT)?;
        let hash = worker::digest(before.as_bytes());
        let view = self.view(path, hash.clone());
        let mut lines: Vec<_> = before.split_inclusive('\n').collect();
        let mut changes = Vec::with_capacity(ranges.len());
        for range in ranges {
            validate(
                path,
                view,
                &lines,
                tag,
                range.first,
                range.last,
                range.insert,
            )?;
            let start = if range.insert {
                range.first
            } else {
                range.first - 1
            };
            changes.push((start, range.last, &range.replacement));
        }
        changes.sort_unstable_by_key(|&(first, last, _)| (first, last));
        if changes.windows(2).any(|window| {
            let [(first, last, _), (next_first, next_last, _)] = window else {
                unreachable!()
            };
            next_first < last || next_first == first && next_last == last
        }) {
            return Err(Refusal::new(
                "range-invalid",
                "Changes overlap on the current snapshot. Nothing written.",
                "Choose non-overlapping ranges.",
            ));
        }
        let bom = strip_bom(&mut lines);
        let final_newline = lines.last().is_none_or(|last| last.ends_with('\n'));
        let default_eol = lines
            .iter()
            .find(|line| line.ends_with('\n'))
            .map_or("\n", |line| eol(line));
        let mut next = String::with_capacity(before.len());
        next.push_str(bom);
        let (mut removed, mut added) = (String::new(), String::new());
        let mut affected = Vec::with_capacity(changes.len());
        let (mut cursor, mut written, mut last_added) = (0, 0, 0);
        for (start, end, text) in changes {
            for line in &lines[cursor..start] {
                next.push_str(line);
            }
            written += start - cursor;
            for line in &lines[start..end] {
                removed.push_str(line);
            }
            let sample = if start == end && start > 0 {
                start - 1
            } else {
                start
            };
            let ending = lines
                .get(sample)
                .filter(|line| line.ends_with('\n'))
                .map_or(default_eol, |line| eol(line));
            let first = written + 1;
            if let Some(replacements) = replacement(text) {
                if replacements.clone().any(|line| line.contains('\r')) {
                    return Err(Refusal::new(
                        "range-invalid",
                        "Replacement lines must be valid Unicode without line endings.",
                        "Use LF or CRLF between replacement lines.",
                    ));
                }
                if written > 0 && !next.ends_with('\n') {
                    next.push_str(ending);
                }
                for line in replacements {
                    for out in [&mut next, &mut added] {
                        out.push_str(line);
                        out.push_str(ending);
                    }
                    written += 1;
                    last_added = written;
                }
            }
            affected.push((first, first.max(written)));
            cursor = end;
        }
        for line in &lines[cursor..] {
            next.push_str(line);
        }
        written += lines.len() - cursor;
        if !final_newline {
            next.truncate(remove_eol(&next).len());
            if last_added == written {
                added.truncate(remove_eol(&added).len());
            }
        }
        size(&next)?;
        let mut result = change(path, &next, removed, added);
        self.save(path, &hash, &next, ranges[0].first)?;
        let fresh = self.view(path, worker::digest(next.as_bytes()));
        let lines: Vec<_> = next.split_inclusive('\n').collect();
        let mut budget = PAGE;
        for (first, last) in affected {
            if budget < 256 {
                break;
            }
            let start = first.min(lines.len().max(1));
            let excerpt = page(path, fresh, &lines, start, last, &mut budget);
            budget = budget.saturating_sub(path.len() + 80);
            result.excerpts.push(excerpt);
            if lines.is_empty() {
                break;
            }
        }
        Ok(result)
    }
}

fn strip_bom(lines: &mut [&str]) -> &'static str {
    if let Some(first) = lines.first_mut() {
        if let Some(rest) = first.strip_prefix('\u{feff}') {
            *first = rest;
            return "\u{feff}";
        }
    }
    ""
}
