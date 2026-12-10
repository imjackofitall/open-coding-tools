use serde::Serialize;
use std::path::Path;
use std::time::{Duration, Instant};
use tree_sitter::{Node, ParseOptions, ParseState, Parser};

const MAX: usize = 8;

#[derive(Debug, Serialize)]
pub struct Diagnostic {
    pub rule: &'static str,
    pub line: usize,
    pub column: usize,
    pub message: String,
}

fn position(text: &str, node: Node<'_>, offset: usize) -> (usize, usize) {
    let start = node.start_position();
    let line_start = node.start_byte() - start.column;
    let prefix = &text[line_start..offset];
    let row = prefix.bytes().filter(|&ch| ch == b'\n').count();
    let column = prefix
        .rsplit('\n')
        .next()
        .unwrap_or_default()
        .encode_utf16()
        .count()
        + 1;
    (start.row + row + 1, column)
}

fn syntax(text: &str, node: Node<'_>) -> Diagnostic {
    let mut offset = node.start_byte();
    let message = if node.is_missing() {
        let suffix = &text[offset..];
        offset += suffix.len() - suffix.trim_start_matches([' ', '\t']).len();
        format!("Expected {}", node.kind())
    } else {
        let bad = &text[node.byte_range()];
        if bad == ":" {
            let suffix = &text[node.end_byte()..];
            offset = text.len() - suffix.trim_start_matches([' ', '\t']).len();
            "Expected a type after ':'".into()
        } else {
            let sample: String = bad.chars().take(80).collect();
            format!("Unexpected TypeScript syntax: {sample:?}")
        }
    };
    let (line, column) = position(text, node, offset);
    Diagnostic {
        rule: "syntax",
        line,
        column,
        message,
    }
}

fn comment(text: &str, node: Node<'_>) -> Option<Diagnostic> {
    let token = &text[node.byte_range()];
    let pragma = token.strip_prefix("//")?.trim_start_matches([' ', '\t']);
    let value = pragma.strip_prefix('@')?;
    let (rule, note) = [
        ("ts-nocheck", "Keep TypeScript checking on. Fix the type error or narrow the suppression to one line."),
        ("ts-ignore", "Fix the type error, or use a ts-expect-error directive with a reason so TypeScript catches stale suppressions."),
        ("ts-expect-error", "Explain why this directive is necessary."),
    ].into_iter().find(|(rule, _)| value.strip_prefix(*rule).is_some_and(|rest| rest.is_empty() || rest.starts_with([' ', '\t', ':', '\r'])))?;
    if rule == "ts-expect-error" && value[rule.len()..].chars().any(char::is_alphanumeric) {
        return None;
    }
    let (line, column) = position(text, node, node.end_byte() - pragma.len());
    Some(Diagnostic {
        rule,
        line,
        column,
        message: note.into(),
    })
}

pub(super) fn lint(path: &str, text: &str) -> Option<Vec<Diagnostic>> {
    let extension = Path::new(path).extension()?.to_str()?.to_ascii_lowercase();
    let language = match extension.as_str() {
        "ts" | "mts" | "cts" => tree_sitter_typescript::LANGUAGE_TYPESCRIPT,
        "tsx" => tree_sitter_typescript::LANGUAGE_TSX,
        _ => return None,
    };
    let unavailable = || {
        vec![Diagnostic {
            rule: "lint-unavailable",
            line: 1,
            column: 1,
            message: "The TypeScript parser did not return a source diagnostic.".into(),
        }]
    };
    let mut parser = Parser::new();
    if parser.set_language(&language.into()).is_err() {
        return Some(unavailable());
    }
    let start = Instant::now();
    let deadline = Duration::from_secs(1);
    let Some(tree) = parser.parse_with_options(
        &mut |offset, _| text.as_bytes().get(offset..).unwrap_or_default(),
        None,
        Some(
            ParseOptions::new()
                .progress_callback(&mut |_: &ParseState| start.elapsed() >= deadline),
        ),
    ) else {
        return Some(unavailable());
    };
    let root = tree.root_node();
    let broken = root.has_error();
    if !broken && !text.contains("@ts-") {
        return Some(Vec::new());
    }
    let mut cursor = root.walk();
    let mut issues = Vec::new();
    'walk: loop {
        let node = cursor.node();
        let invalid = node.is_error() || node.is_missing();
        if broken && invalid {
            issues.push(syntax(text, node));
        } else if !broken && node.kind() == "comment" {
            if let Some(issue) = comment(text, node) {
                issues.push(issue);
            }
        }
        if issues.len() == MAX {
            break;
        }
        if !invalid && (!broken || node.has_error()) && cursor.goto_first_child() {
            continue;
        }
        while !cursor.goto_next_sibling() {
            if !cursor.goto_parent() {
                break 'walk;
            }
        }
    }
    if broken && issues.is_empty() {
        return Some(unavailable());
    }
    Some(issues)
}

#[cfg(test)]
mod tests {
    use super::lint;

    #[test]
    fn typescript_reports_the_missing_type_at_the_assignment_token() {
        let issues = lint("count.ts", "export const count: = 1;\n").unwrap();
        let positions: Vec<_> = issues.iter().map(|d| (d.rule, d.line, d.column)).collect();
        assert_eq!(positions, [("syntax", 1, 21)]);
    }

    #[test]
    fn suppression_diagnostics_distinguish_directives_from_data() {
        let directive = |name: &str| format!("// @{name}");
        let disabled = directive("ts-nocheck");
        let ignored = directive("ts-ignore");
        let unreasoned = directive("ts-expect-error");
        let text = format!(
            "{disabled}\r\nconst sample = \"{ignored}\";\r\n/*\r\n{ignored}\r\n*/\r\n  {unreasoned}\r\nconst first: number = 'one';\r\n{ignored}\r\nconst second: number = 'two';\r\n{unreasoned}: intentional fixture mismatch\r\nconst third: number = 'three';\r\n{ignored}-next-line\r\n"
        );
        let issues = lint("sample.mts", &text).unwrap();
        let positions: Vec<_> = issues.iter().map(|d| (d.rule, d.line, d.column)).collect();
        assert_eq!(
            positions,
            [
                ("ts-nocheck", 1, 4),
                ("ts-expect-error", 6, 6),
                ("ts-ignore", 8, 4)
            ]
        );
        assert!(
            lint(
                "sample.cts",
                &format!("const template = `\n{ignored}\n`;\n")
            )
            .unwrap()
            .is_empty()
        );
        assert!(
            lint(
                "sample.tsx",
                &format!("export const view = <p>{disabled}</p>;\n")
            )
            .unwrap()
            .is_empty()
        );
    }
}
