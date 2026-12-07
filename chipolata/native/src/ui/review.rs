use std::fmt::Write;
use unicode_width::UnicodeWidthChar;

pub(super) fn lines(patch: &str) -> Option<String> {
    let mut out = String::new();
    let mut file = "";
    let mut active = false;
    let mut changed = false;
    let mut run = false;
    let mut old_line = 0usize;
    let mut new_line = 0usize;
    let mut old_left = 0usize;
    let mut new_left = 0usize;
    for line in patch.split_terminator('\n') {
        if line.starts_with("diff --git ") {
            if old_left != 0 || new_left != 0 || active && !changed {
                return None;
            }
            active = true;
            changed = false;
            run = false;
            file = "";
        } else if !active {
            return None;
        } else if let Some(header) = line.strip_prefix("@@ -") {
            if file.is_empty() || old_left != 0 || new_left != 0 {
                return None;
            }
            let (old, rest) = header.split_once(" +")?;
            let (new, _) = rest.split_once(" @@")?;
            (old_line, old_left) = range(old)?;
            (new_line, new_left) = range(new)?;
            run = false;
        } else if line == "\\ No newline at end of file" {
            if run {
                out.push_str("No final newline\n");
            }
        } else if old_left != 0 || new_left != 0 {
            let marker = *line.as_bytes().first()?;
            if marker == b' ' {
                old_left = old_left.checked_sub(1)?;
                new_left = new_left.checked_sub(1)?;
                old_line = old_line.checked_add(1)?;
                new_line = new_line.checked_add(1)?;
                run = false;
            } else if marker == b'+' || marker == b'-' {
                if !run {
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    out.push(' ');
                    escaped(&mut out, file);
                    let _ = write!(out, ":{old_line}");
                    if new_line != old_line {
                        let _ = write!(out, "→{new_line}");
                    }
                    out.push('\n');
                }
                escaped(&mut out, line);
                out.push('\n');
                if marker == b'+' {
                    new_left = new_left.checked_sub(1)?;
                    new_line = new_line.checked_add(1)?;
                } else {
                    old_left = old_left.checked_sub(1)?;
                    old_line = old_line.checked_add(1)?;
                }
                run = true;
                changed = true;
            } else {
                return None;
            }
        } else if let Some(path) = line.strip_prefix("+++ ").filter(|_| file.is_empty()) {
            let path = path.trim_end_matches('\t');
            file = if let Some(quoted) = path.strip_prefix("\"b/") {
                quoted.strip_suffix('"')?
            } else {
                path.strip_prefix("b/")?
            };
        } else if !line.starts_with("index ") && !line.starts_with("--- ") {
            return None;
        }
    }
    (active && changed && old_left == 0 && new_left == 0).then_some(out)
}

fn range(text: &str) -> Option<(usize, usize)> {
    let (line, count) = text.split_once(',').unwrap_or((text, "1"));
    Some((line.parse().ok()?, count.parse().ok()?))
}

fn escaped(out: &mut String, text: &str) {
    let trimmed = text.trim_end_matches([' ', '\r']);
    for (at, c) in text.char_indices() {
        match c {
            ' ' if at >= trimmed.len() => out.push_str("\\x20"),
            '\\' => out.push_str("\\\\"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control()
                || c != ' ' && c.is_whitespace()
                || c.width() == Some(0)
                || matches!(c, '\u{00ad}' | '\u{0600}'..='\u{0605}' | '\u{061c}' | '\u{06dd}' | '\u{070f}' | '\u{0890}'..='\u{0891}' | '\u{08e2}' | '\u{115f}'..='\u{1160}' | '\u{17b4}'..='\u{17b5}' | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{3164}' | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}' | '\u{110bd}' | '\u{110cd}' | '\u{13430}'..='\u{1343f}' | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}') =>
            {
                let _ = write!(out, "\\u{{{:x}}}", c as u32);
            }
            c => out.push(c),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn later_hunks_keep_path_and_show_invisible_changes() {
        let patch = "diff --git a/file b/file\nindex abc..def 100644\n--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\t\n+new \n@@ -9 +9 @@\n-last\r\n\\ No newline at end of file\n+last\n";
        assert_eq!(
            crate::ui::review_lines(patch).as_deref(),
            Some(" file:1\n-old\\t\n+new\\x20\n\n file:9\n-last\\r\nNo final newline\n+last\n")
        );
    }

    #[test]
    fn truncated_hunk_has_no_approval_projection() {
        let patch = "diff --git a/file b/file\n--- a/file\n+++ b/file\n@@ -1,2 +1,2 @@\n-a\n+b\n";
        assert_eq!(crate::ui::review_lines(patch), None);
    }
}
