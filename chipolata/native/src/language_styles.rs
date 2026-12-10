use std::path::Path;

const SPEC: &str = include_str!("../../../specifications/craft/languages.md");
const LANGUAGES: [&str; 13] = [
    "TypeScript",
    "JavaScript",
    "Go",
    "Rust",
    "Shell",
    "CSS",
    "HTML",
    "SVG",
    "Nunjucks",
    "Markdown",
    "JSON",
    "TOML",
    "Bend",
];

fn language(path: &str) -> Option<usize> {
    Some(match Path::new(path).extension()?.to_str()? {
        "ts" | "tsx" | "mts" | "cts" => 0,
        "js" | "jsx" | "mjs" | "cjs" => 1,
        "go" => 2,
        "rs" => 3,
        "sh" | "bash" => 4,
        "css" => 5,
        "html" => 6,
        "svg" => 7,
        "njk" => 8,
        "md" | "markdown" => 9,
        "json" => 10,
        "toml" => 11,
        "bend" => 12,
        _ => return None,
    })
}

pub(crate) fn for_paths<'a>(paths: impl IntoIterator<Item = &'a str>) -> String {
    let mut selected = [false; LANGUAGES.len()];
    for path in paths {
        if let Some(index) = language(path) {
            selected[index] = true;
        }
    }
    if !selected.contains(&true) {
        return String::new();
    }
    let mut text = String::from(
        "\n\nOCT language styles (only for the assigned paths; these do not grant access):\n",
    );
    for section in SPEC.split("\n## ==").skip(1) {
        let Some((name, body)) = section.split_once("==\n") else {
            continue;
        };
        if LANGUAGES
            .iter()
            .zip(selected)
            .any(|(&lang, include)| lang == name && include)
        {
            text.push_str("\n");
            text.push_str(name);
            text.push_str(":\n");
            for line in body.lines().filter(|line| line.starts_with("- ")) {
                text.push_str(line);
                text.push('\n');
            }
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_owned_language_has_one_injectable_rule_set() {
        for (ext, name) in [
            "tsx", "mjs", "go", "rs", "sh", "css", "html", "svg", "njk", "md", "json", "toml",
            "bend",
        ]
        .into_iter()
        .zip(LANGUAGES)
        {
            let file = format!("example.{ext}");
            let text = for_paths([file.as_str(), file.as_str()]);
            assert_eq!(text.matches(&format!("\n{name}:\n")).count(), 1, "{ext}");
            assert!(text.contains("\n- "), "{ext} has no applicable rules");
            assert_eq!(
                text.lines().filter(|line| line.ends_with(':')).count(),
                2,
                "{ext}"
            );
            assert!(!text.contains("Source:"));
        }
    }

    #[test]
    fn multiple_languages_share_one_guidance_block() {
        let text = for_paths(["src/app.tsx", "src/theme.css", "src/widget.ts", "notes.txt"]);
        assert_eq!(text.matches("\nTypeScript:\n").count(), 1);
        assert!(text.contains("\nCSS:\n"));
        assert!(!text.contains("\nJavaScript:\n"));
        assert!(for_paths(["notes.txt"]).is_empty());
    }
}
