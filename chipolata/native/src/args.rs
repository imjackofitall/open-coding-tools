use std::{collections::BTreeMap, path::PathBuf};

use crate::Result;

pub const HELP: &str = "Usage: chipolata [--workspace DIR] [--allow-write PATH ...] [--check [NAME=]COMMAND] [--task TEXT]\n       chipolata --resume ID\n       chipolata --validate-config [same workspace, grant and check options]\n       chipolata --executive-chef [--validate-config]\n       chipolata --version\n\nOpen Chipolata in an interactive terminal. Use /auth to connect your ChatGPT subscription.\n--executive-chef opens Chiperus, the executive chef, from the root of a kitchen's main checkout.";

pub const COMMANDS: &[(&str, &str, &str)] = &[
    (
        "/read",
        "PATH[:FIRST-LAST]",
        "Read file lines and edit anchors",
    ),
    ("/ls", "[PATH]", "List visible files and folders"),
    ("/search", "TEXT", "Find literal text with edit anchors"),
    ("/run", "COMMAND", "Run a confined command; ⌃C cancels it"),
    (
        "/job",
        "TASK",
        "Start an interactive task",
    ),
    ("/todo", "", "Show the latest task checklist"),
    (
        "/auth",
        "",
        "Sign in to Codex with your ChatGPT subscription",
    ),
    (
        "/rules",
        "[PATH]",
        "Show active project rules and their scopes",
    ),
    (
        "/grant",
        "",
        "Show the fixed proposal scope and authorised checks",
    ),
    (
        "/apply",
        "[ID]",
        "Show the saved patch, or approve the displayed ID",
    ),
    (
        "/log",
        "CHECK [STREAM [LINES]]",
        "Read a retained check log for the displayed review",
    ),
    ("/skills", "[NAME]", "List or read portable project skills"),
    ("/status", "", "Show access, model context and token usage"),
    ("/help", "", "Show commands"),
    ("/quit", "", "Close the session"),
];

#[derive(Default)]
pub struct Options {
    pub workspace: Option<PathBuf>,
    pub scope: Vec<String>,
    pub checks: BTreeMap<String, String>,
    pub task: Option<String>,
    pub resume: Option<String>,
    pub validate: bool,
    pub help: bool,
    pub version: bool,
}

pub fn parse(argv: impl IntoIterator<Item = String>) -> Result<Options> {
    let mut options = Options::default();
    let mut args = argv.into_iter();
    while let Some(raw) = args.next() {
        let (name, inline) = raw
            .split_once('=')
            .map_or((raw.as_str(), None), |(n, v)| (n, Some(v)));
        let mut value = || -> Result<String> {
            let value = match inline {
                Some(v) => v.to_owned(),
                None => args.next().ok_or_else(|| format!("{name} needs a value"))?,
            };
            if value.trim().is_empty() {
                return Err(format!("{name} needs a value").into());
            }
            Ok(value)
        };
        match name {
            "--workspace" if options.workspace.is_none() => {
                options.workspace = Some(value()?.into())
            }
            "--allow-write" => options.scope.push(value()?),
            "--check" => {
                let raw = value()?;
                let (key, command) = raw
                    .split_once('=')
                    .filter(|(s, _)| check_name(s))
                    .unwrap_or(("default", &raw));
                let command = command.trim();
                if command.is_empty()
                    || options.checks.len() == 8
                    || options.checks.contains_key(key)
                {
                    return Err(
                        "Checks must be non-empty, uniquely named and limited to eight".into(),
                    );
                }
                options.checks.insert(key.to_owned(), command.to_owned());
            }
            "--task" if options.task.is_none() => options.task = Some(value()?),
            "--resume" if options.resume.is_none() => options.resume = Some(value()?),
            "--validate-config" if inline.is_none() => options.validate = true,
            "--version" if inline.is_none() => options.version = true,
            "--help" | "-h" if inline.is_none() => options.help = true,
            _ => return Err(format!("Unknown or repeated option: {name}").into()),
        }
    }
    if options.resume.is_some()
        && (options.workspace.is_some()
            || !options.scope.is_empty()
            || !options.checks.is_empty()
            || options.task.is_some()
            || options.validate)
    {
        return Err(
            "A saved review already has its scope and checks. Use --resume ID on its own".into(),
        );
    }
    if options.validate && options.task.is_some() {
        return Err("--validate-config cannot be combined with --task".into());
    }
    if !options.checks.is_empty() && options.scope.is_empty() {
        return Err("Candidate checks need --allow-write PATH".into());
    }
    Ok(options)
}

fn check_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    name.len() <= 32
        && bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub fn command_help() -> String {
    let mut help = String::from("Commands\n");
    for (name, args, about) in COMMANDS {
        let usage = if args.is_empty() {
            (*name).to_owned()
        } else {
            format!("{name} {args}")
        };
        help.push_str(&format!("  {usage:25} {about}\n"));
    }
    help.push_str("\nEnter sends. While working, Enter or ⌘Enter steers the current turn. Alt+Enter adds a line. Tab completes commands.\n");
    help
}

pub fn line_range(range: &str) -> Option<(usize, usize)> {
    let (first, last) = range.split_once('-').unwrap_or((range, range));
    let first = first.parse().ok()?;
    let last = last.parse().ok()?;
    (first > 0 && last >= first).then_some((first, last))
}

pub fn read_arg(arg: &str) -> (&str, usize, usize) {
    if let Some((path, range)) = arg.rsplit_once(':') {
        if let Some((first, last)) = line_range(range) {
            return (path, first, last);
        }
    }
    (arg, 1, usize::MAX)
}
