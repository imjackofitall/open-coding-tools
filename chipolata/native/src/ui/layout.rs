use super::{Activity, Config, Meter, Notice, State, Todo, Tone, sprite, style::*, transcript};
use crate::args::COMMANDS;
use std::{borrow::Cow, fmt::Write};
use unicode_segmentation::UnicodeSegmentation;

const WELCOME: &str = include_str!("../../../../jstack/mascot/term/sitting.ans");
/// A busy pane's spinner. Its still frame, under reduced motion or in a replay, is the ⠹ every figure shows.
const SPINNER: [&str; 10] = ["⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏", "⠋", "⠙"];

pub(super) fn matches(
    text: &str,
) -> impl Iterator<Item = (&'static str, &'static str, &'static str)> + '_ {
    let slash = text
        .strip_prefix('/')
        .is_some_and(|rest| rest.bytes().all(|b| b.is_ascii_lowercase()));
    COMMANDS
        .iter()
        .copied()
        .filter(move |(name, _, _)| slash && name.starts_with(text))
}

pub(super) struct Layout {
    pub(super) top: usize,
    pub(super) bottom: usize,
    pub(super) sprite: (usize, usize),
    pub(super) cursor: Option<(usize, usize)>,
}

fn composer(text: &str, cursor: usize, columns: usize) -> (Vec<&str>, usize, usize) {
    let mut rows = Vec::new();
    let (mut start, mut col, mut active, mut active_col) = (0, 0, 0, 0);
    for (at, g) in text.grapheme_indices(true) {
        let w = if g == "\t" { 1 } else { width(g) };
        if g != "\n" && col + w > columns {
            rows.push(&text[start..at]);
            start = at;
            col = 0;
        }
        if at == cursor {
            active = rows.len();
            active_col = col;
        }
        if g == "\n" {
            rows.push(&text[start..at]);
            start = at + 1;
            col = 0;
        } else {
            col += w;
        }
    }
    if cursor == text.len() {
        active = rows.len();
        active_col = col;
    }
    rows.push(&text[start..]);
    (rows, active, active_col)
}

fn header(rows: &mut [String], columns: usize, config: &Config, state: &State) {
    let managed = config.card.is_some();
    let title = if config.kitchen.is_some() {
        "Chiperus"
    } else {
        "Chipolata"
    };
    rows[0] = format!("{} {title}{RESET}", paint(TEXT, true, PAPER));
    let auth = one_line(&state.sign_in);
    let label = format!("ChatGPT: {auth}");
    let label = if managed && columns.saturating_sub(width(&label)) < 15 {
        auth.as_ref()
    } else {
        &label
    };
    let col = columns.saturating_sub(width(label));
    if col >= if managed { 12 } else { 15 } {
        let _ = write!(
            rows[0],
            "\x1b[{col}G{}{label}{RESET}",
            paint(if auth == "signed in" { MINT } else { QUIET }, false, PAPER)
        );
    }
    if let Some(card) = &config.card {
        rows[1] = format!(" {space}", space = clip(&one_line(card), columns - 2));
    }
    let line = if managed { 2 } else { 1 };
    rows[line] = match &config.kitchen {
        // Whether the kitchen is on or off comes first, so it survives the narrowest pane. It is jstack's word, from
        // kitchen_status: at level 1 nothing can start, so it is off.
        Some(kitchen) => {
            let switch = format!("Kitchen {}", one_line(&kitchen.switch));
            let rest = one_line(&format!(" · {} · {}", kitchen.name, config.path)).into_owned();
            let colour = if kitchen.switch == "on" { MINT } else { QUIET };
            format!(
                " {}\x1b[1m{switch}{BASE}{}",
                fg(colour),
                clip(&rest, columns.saturating_sub(2 + width(&switch)))
            )
        }
        None => format!(" {}", clip(&one_line(&config.path), columns - 2)),
    };
}

pub(super) fn chrome(
    rows: &mut [String],
    columns: usize,
    config: &Config,
    state: &State,
    text: &str,
    cursor: usize,
    step: Option<&str>,
    tick: usize,
) -> Layout {
    let managed = config.card.is_some();
    header(rows, columns, config, state);
    let height = rows.len();
    let top = if managed { 4 } else { 3 };
    let show_input = !managed
        && matches!(
            state.activity,
            Activity::Ready | Activity::Working | Activity::Done
        );
    let (text, cursor) = if show_input { (text, cursor) } else { ("", 0) };
    let prefix = if show_input && (state.activity != Activity::Working || !text.is_empty()) {
        "▎ "
    } else {
        ""
    };
    // A cook keeps a third strip row on Narrow for its meter, so Chip stays put when usage appears.
    let footer_rows = if managed {
        if columns < 60 { 3 } else { 2 }
    } else {
        height.saturating_sub(8).clamp(2, 3)
    };
    let (draft, active, column) = composer(text, cursor, columns - width(prefix) - 2);
    let menu: Vec<_> = if !managed && state.activity == Activity::Ready {
        matches(text)
            .take(
                height
                    .saturating_sub(10 + usize::from(!state.todos.is_empty()))
                    .min(3),
            )
            .collect()
    } else {
        Vec::new()
    };
    let base = footer_rows + if managed { 1 } else { 2 };
    let budget = height.saturating_sub(top + 1 + base + menu.len());
    let queue_budget = budget
        .saturating_sub(usize::from(!managed) + usize::from(!state.todos.is_empty()))
        .min(5);
    let queue = if !managed && queue_budget != 0 {
        state
            .queue
            .as_ref()
            .map(|q| transcript::queued(q, columns, queue_budget))
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let count = if managed {
        0
    } else {
        draft
            .len()
            .min(4)
            .min(budget.saturating_sub(queue.len() + usize::from(!state.todos.is_empty())))
            .max(1)
    };
    let todo_budget = budget.saturating_sub(queue.len() + count);
    let todo_rows = match todo_budget {
        _ if state.todos.is_empty() => 0,
        0 => 0,
        1 | 2 => 1,
        _ => (state.todos.len() + 2).min(6).min(todo_budget),
    };
    let panels = menu.len() + count + queue.len() + todo_rows;
    let bottom = height - base - panels;
    let mut row = bottom;
    if todo_rows != 0 {
        checklist(&mut rows[row..], columns, &state.todos, todo_rows);
        row += todo_rows;
    }
    for (i, (name, _, about)) in menu.into_iter().enumerate() {
        let bullet = if i == 0 {
            format!("{} • ", paint(LILAC, true, PAPER))
        } else {
            "   ".into()
        };
        rows[row] = format!(
            "{bullet}{name:10}{BASE}{}{RESET}",
            clip(about, columns - 14)
        );
        row += 1;
    }
    for line in queue {
        rows[row] = line;
        row += 1;
    }
    let rail = format!(
        "{}{}{RESET}",
        paint(EDGE, false, PAPER),
        "─".repeat(columns)
    );
    rows[row].clone_from(&rail);
    row += 1;
    let mut cursor = None;
    if !managed {
        let first = (active + 1).saturating_sub(count);
        for (i, view) in draft.into_iter().enumerate().skip(first).take(count) {
            let marker = if i == 0 { prefix } else { "│ " };
            rows[row] = format!(
                "{} {}{marker}{}{}{RESET}",
                paint(TEXT, false, PAPER),
                paint(LILAC, true, PAPER),
                paint(TEXT, false, PAPER),
                view.replace('\t', " ")
            );
            if i == active && show_input {
                cursor = Some((row + 1, (width(marker) + column + 2).min(columns)));
            }
            row += 1;
        }
        rows[row] = rail;
        row += 1;
    }
    let status = row;
    let sprite_edge = columns - sprite::SPACE + 1;
    let available = columns - 2 - sprite::SPACE;
    let lines = footer(config, state, available, footer_rows, step, tick);
    for (i, line) in lines.into_iter().enumerate() {
        // The meter row is quiet; the status and hint rows are in text ink, out to Chip's edge or the pane's.
        let ink = if i == 1 {
            BASE.into()
        } else {
            paint(TEXT, false, PAPER)
        };
        let end = if i < 2 { sprite_edge - 2 } else { columns - 1 };
        rows[row] = format!("{ink} {line}{ink}");
        spaces(&mut rows[row], end.saturating_sub(cells(&line)));
        rows[row].push_str(RESET);
        if i < 2 {
            let _ = write!(
                rows[row],
                "\x1b[{sprite_edge}G{}│{RESET}",
                paint(EDGE, false, PAPER)
            );
        }
        row += 1;
    }
    Layout {
        top,
        bottom,
        sprite: (status + 1, sprite_edge + 5),
        cursor,
    }
}

pub(super) fn welcome(rows: &mut [String], columns: usize, saved: bool, show_chip: bool) {
    let dog_fits = show_chip && columns > 32 && rows.len() >= 10;
    if dog_fits {
        for (row, art) in rows.iter_mut().zip(WELCOME.lines()) {
            let mut spans = art.split("\x1b[0");
            row.push_str(spans.next().unwrap());
            // Keep the legacy art's pixels while returning to the chat background between runs.
            for span in spans {
                row.push_str(RESET);
                if let Some(colour) = span.strip_prefix(';') {
                    row.push_str("\x1b[");
                    row.push_str(colour);
                } else {
                    row.push_str(span.strip_prefix('m').unwrap());
                }
            }
            row.push_str(RESET);
        }
    }
    let side = dog_fits && columns >= 64;
    if (!dog_fits || side) && rows.len() >= 4 {
        let start = if side { 2 } else { 0 };
        let col = if side { 37 } else { 3 };
        let hint = if saved {
            format!("{RESET}{}", clip("ChatGPT sign-in saved", columns - col))
        } else {
            format!(
                "{}/auth{RESET}  {}",
                paint(LILAC, true, CANVAS),
                clip("Connect ChatGPT", columns - col - 7)
            )
        };
        let _ = write!(
            rows[start],
            "\x1b[{col}G{}dev-guidance{RESET}",
            paint(TEXT, true, CANVAS)
        );
        let _ = write!(rows[start + 2], "\x1b[{col}G{hint}{RESET}");
        let _ = write!(
            rows[start + 3],
            "\x1b[{col}G{}/help{RESET}  {}{RESET}",
            paint(LILAC, true, CANVAS),
            clip("See commands", columns - col - 7)
        );
    }
}

pub(super) fn notice(rows: &mut [String], columns: usize, notice: &Notice) {
    let column = if columns >= 48 { 5 } else { 3 };
    let cells = columns - column;
    let mut row = if rows.len() >= 7 { 2 } else { 0 };
    let _ = write!(
        rows[row],
        "\x1b[{}G\x1b[1m{}▌ {}{RESET}",
        column - 2,
        fg(notice.tone.colour()),
        clip(&one_line(&notice.title), cells)
    );
    row += 1;
    let link = notice.link.as_ref().filter(|link| {
        (link.url.starts_with("https://") || link.url.starts_with("http://"))
            && !link
                .url
                .chars()
                .any(|c| c.is_control() || c.is_whitespace())
    });
    let detail = clean(&notice.detail);
    notice_text(
        rows,
        &mut row,
        &detail,
        column,
        cells,
        usize::from(link.is_some()),
    );
    if let Some(link) = link.filter(|_| row < rows.len()) {
        let text = link.label.as_deref().unwrap_or(if link.url.len() <= cells {
            &link.url
        } else {
            "Open ChatGPT sign-in"
        });
        let _ = write!(
            rows[row],
            "\x1b[{column}G\x1b]8;;{}\x1b\\{}\x1b[1;4m{}{RESET}\x1b]8;;\x1b\\",
            link.url,
            fg(SKY),
            clip(&one_line(text), cells)
        );
        row += 1;
    }
    if let Some(note) = &notice.note {
        notice_text(rows, &mut row, &clean(note), column, cells, 0);
    }
}

fn notice_text(
    rows: &mut [String],
    row: &mut usize,
    text: &str,
    column: usize,
    cells: usize,
    reserve: usize,
) {
    for line in text.lines() {
        let mut rest = line.trim_start();
        while !rest.is_empty() && *row < rows.len().saturating_sub(reserve) {
            let mut part = clip(rest, cells);
            if part.len() < rest.len() {
                if let Some(at) = part.rfind(' ').filter(|&at| at > 0) {
                    part = &part[..at];
                }
            }
            let _ = write!(rows[*row], "\x1b[{column}G{}{part}{RESET}", fg(TEXT));
            *row += 1;
            rest = rest[part.len()..].trim_start();
        }
    }
}

fn checklist(rows: &mut [String], columns: usize, items: &[Todo], count: usize) {
    let done = items.iter().filter(|i| i.done).count();
    let next = items.iter().position(|i| !i.done);
    let visible = count.saturating_sub(2);
    let start = next
        .unwrap_or(items.len())
        .saturating_sub(visible / 2)
        .min(items.len() - visible);
    let tint = if next.is_none() { MINT } else { TEXT };
    let label = format!("Tasks · {done}/{} done", items.len());
    let heading = paint(tint, true, PAPER);
    if visible == 0 {
        rows[0] = format!(" {heading}{}{BASE}", clip(&label, columns - 2));
        if let Some(next) = next {
            let room = (columns - 2).saturating_sub(width(&label) + 3);
            if room != 0 {
                let _ = write!(rows[0], " · {}", clip(&one_line(&items[next].task), room));
            }
        }
        return;
    }
    let edge = paint(EDGE, false, PAPER);
    let title = clip(&label, columns - 8);
    rows[0] = format!(
        " {edge}╭─ {heading}{title}{edge} {}╮{RESET}",
        "─".repeat(columns - 7 - width(title))
    );
    for (row, (i, item)) in rows[1..]
        .iter_mut()
        .zip(items.iter().enumerate().skip(start).take(visible))
    {
        let current = Some(i) == next;
        let (mark, accent) = if item.done {
            ("✓", MINT)
        } else if current {
            ("›", LILAC)
        } else {
            ("○", QUIET)
        };
        let task = one_line(&item.task);
        let task = clip(&task, columns - 8);
        *row = format!(
            " {edge}│ {}{mark} {}{task}{}{edge} │{RESET}",
            paint(accent, true, PAPER),
            paint(if current { TEXT } else { QUIET }, current, PAPER),
            " ".repeat(columns - 8 - width(task))
        );
    }
    rows[count - 1] = format!(" {edge}╰{}╯{RESET}", "─".repeat(columns - 4));
}

/// A managed cook stopped by a failed check reads Blocked rather than Done.
fn blocked(config: &Config, state: &State) -> bool {
    config.card.is_some()
        && state.activity == Activity::Done
        && state
            .notice
            .as_ref()
            .is_some_and(|notice| notice.tone == Tone::Danger)
}

/// The strip's first segment in plain words. A working cook has no hint row, so it names its step here.
fn label<'a>(config: &Config, state: &'a State, step: Option<&'a str>) -> &'a str {
    if blocked(config, state) {
        return "Blocked";
    }
    if config.card.is_some() && state.activity == Activity::Done {
        if let Some(notice) = &state.notice {
            return &notice.title;
        }
    }
    match step {
        Some(step)
            if config.card.is_some() && state.activity == Activity::Working && !step.is_empty() =>
        {
            step
        }
        _ => state.activity.marked().split_once(' ').unwrap().1,
    }
}

/// The strip's first segment as Play Pen reads it from the terminal title (R-PPUI-6): the status glyph and the label.
/// A busy pane leads with a braille spinner frame. Ready has no glyph, so it has no title.
pub(super) fn title<'a>(
    config: &Config,
    state: &'a State,
    tick: usize,
    step: Option<&'a str>,
) -> Option<(&'static str, &'a str)> {
    let glyph = if blocked(config, state) {
        "✗"
    } else {
        match state.activity {
            Activity::Ready => return None,
            // Signing in is busy, as the strip paints it; a person is needed only once the sign-in asks (NeedsYou).
            Activity::Running | Activity::SigningIn | Activity::Working => {
                SPINNER[tick % SPINNER.len()]
            }
            Activity::NeedsYou => "?",
            Activity::Done => "✓",
        }
    };
    Some((glyph, label(config, state, step)))
}

fn footer(
    config: &Config,
    state: &State,
    columns: usize,
    rows: usize,
    progress: Option<&str>,
    tick: usize,
) -> Vec<String> {
    let managed = config.card.is_some();
    let active = state.activity;
    let blocked = blocked(config, state);
    let step = progress.map(one_line);
    let label = label(config, state, step.as_deref());
    let label = if managed && active == Activity::Working {
        Cow::Owned(format!("{} {label}", SPINNER[tick % SPINNER.len()]))
    } else {
        Cow::Borrowed(label)
    };
    let label = clip(&label, columns);
    let label_width = width(label);
    let act = if blocked || active == Activity::NeedsYou {
        paint(ON_ACCENT, true, ROSE)
    } else {
        paint(if !active.busy() { MINT } else { LILAC }, true, PAPER)
    };
    let ink = paint(TEXT, false, PAPER);
    let mut lead = format!("{act}{label}{ink}");
    let meter = state.meter.as_ref();
    let tokens = meter
        .filter(|m| m.total_tokens > 0)
        .map(|m| format!("{} tokens", compact_count(m.total_tokens)));
    let amount = meter
        .and_then(|m| m.api_price_microusd)
        .filter(|&n| n > 0)
        .map(price);
    let priced = tokens
        .as_ref()
        .zip(amount.as_ref())
        .map(|(tokens, total)| format!("{tokens} · {total}"));
    let usage = [priced.as_deref(), amount.as_deref(), tokens.as_deref()];
    let right = usage
        .into_iter()
        .flatten()
        .find(|text| label_width + 2 + width(text) <= columns);
    let right_width = right.map_or(0, |text| 2 + width(text));
    let scope = one_line(&config.access);
    let scope = if scope == "Proposal scope" {
        "Proposals"
    } else {
        scope.as_ref()
    };
    let mut used = label_width;
    if !scope.is_empty() && used + 3 + width(scope) + right_width <= columns {
        let _ = write!(lead, " · {scope}");
        used += 3 + width(scope);
    }
    if let Some(kitchen) = &config.kitchen {
        let cooks = format!("{} working · {} parked", kitchen.working, kitchen.parked);
        if used + 3 + width(&cooks) + right_width <= columns {
            let _ = write!(lead, " · {cooks}");
            used += 3 + width(&cooks);
        }
    }
    if let Some(right) = right {
        spaces(&mut lead, columns - used - width(right));
        let _ = write!(lead, "{}{right}", fg(QUIET));
    }

    let mut lines = Vec::with_capacity(rows);
    lines.push(lead);
    let hint = !managed && active.busy();
    let status_hint = || {
        let cancel = if columns >= width("⌃C to cancel") {
            "⌃C to cancel"
        } else {
            "⌃C cancel"
        };
        progress
            .map(one_line)
            .filter(|p| !p.is_empty() && width(p) + 3 + width(cancel) <= columns)
            .map_or_else(
                || clip(cancel, columns).into(),
                |p| format!("{}{p}{BASE} · {cancel}", paint(LILAC, true, PAPER)),
            )
    };
    if hint && rows == 2 {
        lines.push(status_hint());
    } else {
        let mut detail = context(meter, columns).unwrap_or_default();
        let mut used = cells(&detail);
        if right.is_none()
            && let Some(text) = usage
                .into_iter()
                .flatten()
                .find(|text| width(text) <= columns)
        {
            if used != 0 && used + 2 + width(text) > columns {
                detail.clear();
                used = 0;
            }
            spaces(&mut detail, columns - used - width(text));
            detail.push_str(text);
        } else if let Some(model) = state.model.as_deref().map(one_line)
            && !model.is_empty()
        {
            if used == 0 && width(&model) <= columns {
                detail.push_str(&model);
            } else if used + 3 + width(&model) <= columns {
                let _ = write!(detail, " · {model}");
            }
        }
        lines.push(detail);
        if hint {
            lines.push(status_hint());
        }
    }
    lines.resize(rows, String::new());
    lines
}

fn compact_count(num: u64) -> String {
    if num < 1_000 {
        num.to_string()
    } else if num < 1_000_000 {
        format!("{:.1}k", num as f64 / 1_000.0)
    } else {
        format!("{:.1}m", num as f64 / 1_000_000.0)
    }
}

fn context(meter: Option<&Meter>, columns: usize) -> Option<String> {
    let meter = meter?;
    let used = meter.context_tokens.filter(|&n| n != 0)?;
    let ratio = meter
        .model_context_window
        .filter(|&n| n != 0)
        .map(|window| used as f64 / window as f64);
    let amount = ratio.map_or_else(
        || compact_count(used),
        |r| {
            if r < 0.01 {
                "<1%".into()
            } else {
                format!("{}%", (100.0 * r).round())
            }
        },
    );
    let label_width = width("Context ") + width(&amount);
    if label_width > columns {
        return None;
    }
    let ink = if ratio.is_some_and(|r| r >= 0.8) {
        ROSE
    } else {
        QUIET
    };
    let mut detail = format!("Context {}{amount}{BASE}", paint(ink, false, PAPER));
    if let Some(ratio) = ratio.filter(|_| label_width + 10 <= columns) {
        let eighths = (ratio.min(1.0) * 64.0).round() as usize;
        let full = eighths / 8;
        let part = eighths % 8;
        let mark = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"][part];
        let _ = write!(
            detail,
            "  {}{}{mark}{}{}{BASE}",
            paint(ink, false, PAPER),
            "█".repeat(full),
            paint(EDGE, false, PAPER),
            "─".repeat(8 - full - usize::from(part != 0))
        );
    }
    Some(detail)
}

fn price(micros: u64) -> String {
    if (1..10_000).contains(&micros) {
        "<$0.01".into()
    } else {
        let cents = micros / 10_000 + u64::from(micros % 10_000 >= 5_000);
        format!("${}.{:02}", cents / 100, cents % 100)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::Kitchen;

    #[test]
    fn welcome_draws_chip_only_for_ghostty() {
        for show_chip in [false, true] {
            let mut rows = vec![String::new(); 12];
            welcome(&mut rows, 80, false, show_chip);
            let drew_chip = rows.iter().any(|row| row.contains(['▀', '▄']));
            assert_eq!(drew_chip, show_chip);
        }
    }

    fn chef() -> Config {
        Config {
            path: "~/src/pilot".into(),
            access: "Executive chef".into(),
            saved_sign_in: false,
            card: None,
            kitchen: Some(Kitchen {
                name: "pilot".into(),
                switch: "off".into(),
                working: 2,
                parked: 1,
            }),
        }
    }

    #[test]
    fn the_pane_shows_the_kitchen_s_switch_and_cooks_as_kitchen_status_reports_them() {
        let state = State::default();
        let mut config = chef();
        let mut rows = vec![String::new(); 3];
        header(&mut rows, 100, &config, &state);
        assert!(rows[0].contains("Chiperus"));
        assert!(rows[1].contains("Kitchen off"), "{}", rows[1]);
        assert!(rows[1].contains(" · pilot · ~/src/pilot"), "{}", rows[1]);
        assert!(!rows[1].contains("Kitchen on"), "{}", rows[1]);
        let lead = &footer(&config, &state, 120, 2, None, 0)[0];
        assert!(
            lead.contains("Executive chef · 2 working · 1 parked"),
            "{lead}"
        );
        // The narrowest pane still says whether the kitchen is on or off.
        let mut rows = vec![String::new(); 3];
        header(&mut rows, 16, &config, &state);
        assert!(rows[1].contains("Kitchen off"));
        config.kitchen.as_mut().unwrap().switch = "on".into();
        header(&mut rows, 100, &config, &state);
        assert!(rows[1].contains("Kitchen on"), "{}", rows[1]);
        // The rest of the line keeps the header's background, never the terminal's own.
        assert!(!rows[1].contains(RESET), "{:?}", rows[1]);
    }
}
