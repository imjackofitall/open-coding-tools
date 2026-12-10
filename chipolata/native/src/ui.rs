mod input;
mod layout;
mod markdown;
mod review;
mod sprite;
mod style;
mod tmux;
mod transcript;

use base64::{Engine, engine::general_purpose::STANDARD};
use input::{Composer, Decoder, Key, Mouse, Terminal};
use serde::{Deserialize, Serialize};
use std::{
    fmt::Write,
    ops::Range,
    os::fd::RawFd,
    time::{Duration, Instant},
};
use style::*;
use transcript::{Block, Transcript};
use unicode_segmentation::UnicodeSegmentation;

const MIN_WIDTH: usize = 33;
const MIN_HEIGHT: usize = 9;
const TRAIL: [&str; 5] = [
    "On the scent",
    "Herding semicolons",
    "Fetching a fix",
    "Untangling the lead",
    "Sniffing for loose ends",
];
const TRAIL_STEP: Duration = Duration::from_millis(400);

#[derive(Clone, Deserialize, Serialize)]
pub struct Config {
    pub path: String,
    pub access: String,
    pub saved_sign_in: bool,
    pub card: Option<String>,
    /// Chiperus's kitchen, for its header and status strip; none in any other mode.
    pub kitchen: Option<Kitchen>,
}

/// What Chiperus's pane shows of its kitchen, exactly as `kitchen_status` reports it: its name, whether it is on or
/// off, and how many cooks are working and parked.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Kitchen {
    pub name: String,
    pub switch: String,
    pub working: usize,
    pub parked: usize,
}
impl From<&crate::chef::Status> for Kitchen {
    fn from(status: &crate::chef::Status) -> Self {
        Self {
            name: status.name.clone(),
            switch: status.switch.state.clone(),
            working: status.cooks.working,
            parked: status.cooks.parked,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub enum Activity {
    #[default]
    Ready,
    Running,
    SigningIn,
    NeedsYou,
    Working,
    Done,
}
impl Activity {
    fn busy(self) -> bool {
        !matches!(self, Self::Ready | Self::Done)
    }
    fn marked(self) -> &'static str {
        match self {
            Self::Ready => "● Ready",
            Self::Running => "▸ Running",
            Self::SigningIn => "↗ Signing in",
            Self::NeedsYou => "↗ Needs you",
            Self::Working => "▸ Working",
            Self::Done => "✓ Done",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum Message {
    Prompt,
    Reply,
    /// Chiperus's reply.
    Chef,
    /// A question card for the chef.
    Question,
    Tool,
    Update,
    Diff,
    Review,
    Rule,
    Lint,
    Check,
    Refusal,
    Grant,
    Output,
}
impl Message {
    fn title(self) -> Option<&'static str> {
        Some(match self {
            Self::Prompt => "You",
            Self::Reply => "Chipolata",
            Self::Chef => "Chiperus",
            Self::Question => "◆ Question for you",
            Self::Rule => "◆ Rule guard",
            Self::Lint => "◆ TypeScript",
            Self::Check => "◆ Verification",
            Self::Refusal => "◆ Refusal",
            Self::Grant => "◇ Workspace grant",
            _ => return None,
        })
    }
}

/// One badged activity row: a file Chipolata touched, or a trail entry or command of Chiperus's.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub enum FileAction {
    Read,
    Searched,
    Listed,
    Loaded,
    Planned,
    Recorded,
    Ran,
    Created,
    Edited,
    Proposed,
}
impl FileAction {
    fn name(self) -> &'static str {
        match self {
            Self::Read => "Read",
            Self::Searched => "Searched",
            Self::Listed => "Listed",
            Self::Loaded => "Loaded",
            Self::Planned => "Planned",
            Self::Recorded => "Recorded",
            Self::Ran => "Ran",
            Self::Created => "Created",
            Self::Edited => "Edited",
            Self::Proposed => "Proposed",
        }
    }
    fn update(self) -> bool {
        matches!(self, Self::Created | Self::Edited | Self::Proposed)
    }
    /// Rows whose badge and target are lilac rather than grey.
    fn lilac(self) -> bool {
        matches!(
            self,
            Self::Read | Self::Planned | Self::Recorded | Self::Ran
        )
    }
    fn prefix(self) -> String {
        format!("{} ", self.name())
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct FileCall {
    pub action: FileAction,
    pub path: String,
    pub tail: String,
    pub delta: Option<LineDelta>,
}
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct LineDelta {
    pub added: usize,
    pub removed: usize,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub enum Tone {
    Action,
    Success,
    Danger,
}
impl Tone {
    fn colour(self) -> &'static str {
        match self {
            Self::Action => LILAC,
            Self::Success => MINT,
            Self::Danger => ROSE,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Link {
    pub url: String,
    pub label: Option<String>,
}
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Notice {
    pub title: String,
    pub detail: String,
    pub note: Option<String>,
    pub tone: Tone,
    pub link: Option<Link>,
}
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct Meter {
    pub total_tokens: u64,
    pub context_tokens: Option<u64>,
    pub model_context_window: Option<u64>,
    pub api_price_microusd: Option<u64>,
}
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Todo {
    pub task: String,
    pub done: bool,
}
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Queue {
    pub text: String,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct State {
    pub activity: Activity,
    pub model: Option<String>,
    pub sign_in: String,
    pub notice: Option<Notice>,
    pub meter: Option<Meter>,
    pub todos: Vec<Todo>,
    pub progress: Option<String>,
    pub queue: Option<Queue>,
}

#[derive(Debug, Eq, PartialEq)]
pub enum Input {
    Submit(String),
    Steer(String),
    Cancel,
    Close,
}

#[derive(Deserialize, Serialize)]
pub struct FinalView {
    config: Config,
    state: State,
    blocks: Vec<Block>,
    dimensions: (usize, usize),
}

struct Review {
    digest: String,
    block: usize,
    seen: usize,
    length: usize,
}
struct Credit {
    generation: u64,
    block: usize,
    seen: usize,
    length: usize,
}
#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
struct Point {
    row: usize,
    column: usize,
}
struct Selection {
    from: Point,
    to: Point,
    dragging: bool,
}

pub fn review_lines(patch: &str) -> Option<String> {
    review::lines(patch)
}

pub struct Screen {
    tty: Terminal,
    decoder: Decoder,
    composer: Composer,
    config: Config,
    pub state: State,
    last_state: State,
    transcript: Transcript,
    ghostty: bool,
    nodeterm: bool,
    reduce_motion: bool,
    closed: bool,
    modes_pending: bool,
    dimensions: (usize, usize),
    generation: u64,
    dirty: bool,
    reset: bool,
    wake: bool,
    refusal: bool,
    review: Option<Review>,
    reveal: Option<usize>,
    history_end: Option<usize>,
    selection: Option<Selection>,
    clipboard: Option<String>,
    view: Vec<String>,
    rows: Vec<String>,
    desired: Vec<String>,
    scene: Option<layout::Layout>,
    cursor: Option<(usize, usize)>,
    sprite: Option<sprite::Sprite>,
    deadline: Option<Instant>,
    trail_start: Option<Instant>,
    trail_index: usize,
    trail_tick: u128,
    frame: String,
    /// The status last written as the terminal title, so a frame writes it only when it changes.
    title: Option<(&'static str, String)>,
    sent: usize,
    credit: Option<Credit>,
}

fn nodeterm_host() -> bool {
    std::env::var_os("NODETERM_NODE_ID").is_some_and(|value| !value.is_empty())
}

pub fn ghostty_host() -> crate::Result<bool> {
    let tmux = std::env::var_os("TMUX").is_some_and(|value| !value.is_empty());
    let ghostty = !tmux
        && (std::env::var("TERM_PROGRAM").is_ok_and(|p| p.eq_ignore_ascii_case("ghostty"))
            || std::env::var("TERM").as_deref() == Ok("xterm-ghostty"));
    if std::env::var_os("NO_COLOR").is_some_and(|value| !value.is_empty())
        || std::env::var("TERM").as_deref() == Ok("dumb")
        || !(ghostty || tmux || nodeterm_host())
    {
        return Err("Chipolata needs an interactive colour terminal. Open Chipolata in Ghostty or Nodeterm.".into());
    }
    Ok(ghostty)
}

impl Screen {
    pub fn open(config: Config) -> crate::Result<Self> {
        Self::open_screen(config, None)
    }

    pub fn open_idle(view: FinalView) -> crate::Result<Self> {
        let config = view.config.clone();
        Self::open_screen(config, Some(view))
    }

    fn open_screen(config: Config, idle: Option<FinalView>) -> crate::Result<Self> {
        let managed = config.card.is_some();
        let nodeterm = nodeterm_host();
        let ghostty = ghostty_host()?;
        let tty = Terminal::open(managed)?;
        let dimensions = tty.size()?;
        let now = Instant::now();
        let tmux = tmux::Tmux::detect();
        let sprite = (ghostty || tmux.is_some()).then(|| sprite::Sprite::new(now, tmux));
        let (state, transcript, preserve) = if let Some(view) = idle {
            (
                view.state,
                Transcript::restore(view.blocks),
                !ghostty && view.dimensions == dimensions,
            )
        } else {
            (
                State {
                    sign_in: if config.saved_sign_in {
                        "sign-in saved"
                    } else {
                        "not signed in"
                    }
                    .into(),
                    ..State::default()
                },
                Transcript::default(),
                false,
            )
        };
        Ok(Self {
            tty,
            decoder: Decoder::default(),
            composer: Composer::default(),
            config,
            last_state: state.clone(),
            state,
            transcript,
            ghostty,
            nodeterm,
            reduce_motion: std::env::var("REDUCE_MOTION").as_deref() == Ok("1"),
            closed: false,
            modes_pending: true,
            dimensions,
            generation: 0,
            dirty: !preserve,
            reset: !preserve,
            wake: false,
            refusal: false,
            review: None,
            reveal: None,
            history_end: None,
            selection: None,
            clipboard: None,
            view: Vec::new(),
            rows: Vec::new(),
            desired: Vec::new(),
            scene: None,
            cursor: None,
            sprite,
            deadline: None,
            trail_start: None,
            trail_index: 0,
            trail_tick: 0,
            frame: String::new(),
            title: None,
            sent: 0,
            credit: None,
        })
    }

    pub fn input_fd(&self) -> RawFd {
        self.tty.fd()
    }
    pub fn output_fd(&self) -> RawFd {
        self.tty.fd()
    }
    pub fn wants_write(&self) -> bool {
        self.sent < self.frame.len()
    }
    pub(crate) fn transcript_painted(&self) -> bool {
        !self.dirty && !self.wants_write() && !self.small() && self.state.notice.is_none()
    }
    pub fn deadline(&self) -> Option<Instant> {
        self.deadline
            .into_iter()
            .chain(self.decoder.deadline())
            .min()
    }
    pub fn draft(&self) -> &str {
        &self.composer.text
    }

    pub fn clear_draft(&mut self) {
        if self.composer.text.is_empty() {
            return;
        }
        self.composer.clear();
        self.dirty = true;
        self.wake = true;
    }

    pub fn resize(&mut self) -> crate::Result<()> {
        let size = self.tty.size()?;
        // A resize notification invalidates coverage even when coalesced sizes end up equal.
        self.generation = self.generation.wrapping_add(1);
        if let Some(review) = &mut self.review {
            review.seen = 0;
            self.reveal = Some(review.block);
        }
        self.dimensions = size;
        self.selection = None;
        self.history_end = None;
        self.dirty = true;
        self.reset = true;
        if let Some(sprite) = &mut self.sprite {
            sprite.resize();
        }
        Ok(())
    }

    pub fn append(&mut self, kind: Message, text: &str) {
        if text.is_empty() {
            return;
        }
        if self.transcript.append(kind, text, None) {
            self.history_end = None;
            self.selection = None;
        }
        if matches!(kind, Message::Refusal | Message::Rule) {
            self.refusal = true;
        }
        if self.selection.as_ref().is_some_and(|s| !s.dragging) {
            self.selection = None;
        }
        self.dirty = true;
    }

    pub fn file(&mut self, file: FileCall) {
        let kind = if file.action.update() {
            Message::Update
        } else {
            Message::Tool
        };
        self.transcript.append(kind, "", Some(file));
        self.dirty = true;
    }

    pub fn can_review(&self) -> bool {
        self.config.card.is_none()
            && self.state.notice.is_none()
            && !self.small()
            && self.selection.is_none()
            && self.tty.size().is_ok_and(|size| size == self.dimensions)
    }

    pub fn show_review(&mut self, digest: &str, display: &str) -> bool {
        self.review = None;
        if !self.can_review()
            || digest.is_empty()
            || display.trim().is_empty()
            || display.len() > transcript::RETAIN
        {
            return false;
        }
        self.transcript.append(Message::Review, display, None);
        let block = self.transcript.end_id() - 1;
        self.review = Some(Review {
            digest: digest.into(),
            block,
            seen: 0,
            length: 0,
        });
        self.reveal = Some(block);
        self.dirty = true;
        true
    }

    pub fn review_seen(&self, digest: &str) -> bool {
        self.can_review()
            && self.review.as_ref().is_some_and(|review| {
                review.digest == digest
                    && review.length > 0
                    && review.seen == review.length
                    && self.transcript.span(review.block).is_some()
            })
    }

    /// Shows the kitchen as jstack last reported it.
    pub fn kitchen(&mut self, status: &crate::chef::Status) {
        if let Some(kitchen) = &mut self.config.kitchen {
            *kitchen = Kitchen::from(status);
            self.dirty = true;
        }
    }

    pub fn reveal_latest(&mut self) {
        if self.transcript.is_empty() {
            return;
        }
        self.reveal = Some(self.transcript.end_id() - 1);
        self.selection = None;
        self.dirty = true;
    }

    pub fn read_input(&mut self, now: Instant) -> crate::Result<Option<Input>> {
        self.tty.read(&mut self.decoder)?;
        self.take_input(now)
    }

    pub fn take_input(&mut self, now: Instant) -> crate::Result<Option<Input>> {
        let managed = self.config.card.is_some();
        while let Some(key) = self.decoder.take(now) {
            match key {
                Key::Cancel => return Ok(Some(Input::Cancel)),
                Key::Closed => return Ok(Some(Input::Close)),
                Key::Eof
                    if !managed && self.composer.text.is_empty() && !self.state.activity.busy() =>
                {
                    return Ok(Some(Input::Close));
                }
                Key::Scroll(direction, page) => self.scroll(direction, page),
                Key::Select(phase, column, row) => self.select(phase, column, row),
                _ if managed => {}
                Key::Ignore => {}
                _ if !matches!(
                    self.state.activity,
                    Activity::Ready | Activity::Working | Activity::Done
                ) => {}
                _ if self.small() => {}
                Key::Enter | Key::Steer => {
                    if self.state.activity == Activity::Working {
                        if (self.nodeterm || matches!(key, Key::Steer))
                            && !self.composer.text.trim().is_empty()
                        {
                            return Ok(Some(Input::Steer(self.composer.text.clone())));
                        }
                    } else {
                        self.dirty = true;
                        self.wake = true;
                        return Ok(Some(Input::Submit(self.composer.submit())));
                    }
                }
                Key::Tab => {
                    if self.state.activity == Activity::Ready {
                        let command = layout::matches(&self.composer.text).next();
                        if let Some((name, _, _)) = command {
                            self.composer.complete(name);
                            self.dirty = true;
                            self.wake = true;
                        }
                    }
                }
                key => {
                    self.composer.edit(key);
                    self.dirty = true;
                    self.wake = self.state.activity == Activity::Ready;
                }
            }
        }
        Ok(None)
    }

    fn small(&self) -> bool {
        self.dimensions.0 < MIN_WIDTH || self.dimensions.1 < MIN_HEIGHT
    }

    fn scroll(&mut self, direction: i32, page: bool) {
        if self.state.notice.is_some() || self.small() {
            return;
        }
        let Some(scene) = self
            .scene
            .as_ref()
            .filter(|scene| scene.bottom >= scene.top)
        else {
            return;
        };
        let count = self.transcript.layout(self.dimensions.0).len();
        let page_size = scene.bottom - scene.top + 1;
        let step = if page { page_size } else { page_size.min(3) };
        let end = self.history_end.unwrap_or(count);
        let next = if direction < 0 {
            end.saturating_sub(step).max(page_size.min(count))
        } else {
            (end + step).min(count)
        };
        if end != next
            || self.selection.is_some()
            || direction > 0 && self.history_end.is_some() && next == count
        {
            self.history_end = (next < count).then_some(next);
            self.selection = None;
            self.dirty = true;
        }
    }

    fn select(&mut self, phase: Mouse, column: usize, row: usize) {
        if self.state.notice.is_some() || self.small() {
            return;
        }
        let Some(scene) = self
            .scene
            .as_ref()
            .filter(|scene| scene.bottom >= scene.top && !self.view.is_empty())
        else {
            return;
        };
        let to = Point {
            row: row.clamp(scene.top, scene.bottom),
            column: column.clamp(1, self.dimensions.0),
        };
        if phase == Mouse::Down {
            if self.wants_write() {
                return;
            }
            self.selection = (row == to.row).then_some(Selection {
                from: to,
                to,
                dragging: true,
            });
        } else if let Some(selection) = self.selection.as_mut().filter(|s| s.dragging) {
            selection.to = to;
            if phase == Mouse::Up {
                selection.dragging = false;
                let first = selection.from.row.min(to.row);
                let last = selection.from.row.max(to.row);
                let mut text = String::new();
                for row in first..=last {
                    if row != first {
                        text.push('\n');
                    }
                    if let Some((_, hit)) = selected(
                        selection,
                        row,
                        &self.view[row - scene.top],
                        self.dimensions.0,
                    ) {
                        text.push_str(&hit);
                    }
                }
                if !text.trim().is_empty() {
                    self.clipboard = Some(STANDARD.encode(text));
                }
                if selection.from == selection.to {
                    self.selection = None;
                }
            }
        } else {
            return;
        }
        self.dirty = true;
    }

    fn flush(&mut self) -> crate::Result<()> {
        self.tty.write(self.frame.as_bytes(), &mut self.sent)?;
        if self.wants_write() {
            return Ok(());
        }
        if let Some(credit) = self
            .credit
            .take()
            .filter(|credit| credit.generation == self.generation)
        {
            if let Some(review) = self
                .review
                .as_mut()
                .filter(|review| review.block == credit.block)
            {
                review.seen = review.seen.max(credit.seen);
                review.length = credit.length;
            }
        }
        self.frame.clear();
        self.sent = 0;
        Ok(())
    }

    pub fn render(&mut self, now: Instant) -> crate::Result<()> {
        self.flush()?;
        if self.wants_write() {
            return Ok(());
        }
        if self.modes_pending {
            self.modes_pending = false;
            if self.config.card.is_none() {
                self.frame.push_str("\x1b[?1049h\x1b[?2004h");
            }
            self.frame.push_str("\x1b[?1006h\x1b[?1002h\x1b[?7l");
            if self.config.card.is_some() {
                self.frame.push_str("\x1b[?25l");
            }
            if self.ghostty {
                self.frame.push_str("\x1b[>1u");
            }
            // Start from no status, whatever title the shell left behind.
            self.frame.push_str("\x1b]2;\x07");
        }
        if let Some(text) = self.clipboard.take() {
            let _ = write!(self.frame, "\x1b]52;c;{text}\x07");
        }
        let start = self.frame.len();
        if self.ghostty {
            self.frame.push_str("\x1b[?2026h");
        }
        let paint_start = self.frame.len();
        let changed = self.state != self.last_state;
        let activity_changed = self.state.activity != self.last_state.activity;
        if let Some(sprite) = &mut self.sprite {
            self.dirty |= sprite.refresh(&mut self.frame, now);
            sprite.activity(
                now,
                self.state.activity,
                self.wake || activity_changed,
                self.refusal,
            );
        }
        self.wake = false;
        self.refusal = false;
        if activity_changed {
            if self.state.activity == Activity::Working {
                self.trail_start = Some(now);
                self.trail_tick = 0;
            } else if self.trail_start.take().is_some() {
                self.trail_index = (self.trail_index + 1) % TRAIL.len();
            }
        }
        let trail = if !self.small() && self.state.activity == Activity::Working {
            self.trail_start.map(|start| {
                let elapsed = now.saturating_duration_since(start).as_millis();
                let tick = if self.reduce_motion {
                    0
                } else {
                    elapsed / TRAIL_STEP.as_millis()
                };
                let due = (!self.reduce_motion).then(|| {
                    now + TRAIL_STEP
                        - Duration::from_millis((elapsed % TRAIL_STEP.as_millis()) as u64)
                });
                (tick, due)
            })
        } else {
            None
        };
        let tick = trail.map_or(0, |(tick, _)| tick);
        if trail.is_some() && tick != self.trail_tick {
            self.trail_tick = tick;
            self.dirty = true;
        }
        // The moving line: the step when it is known, else the trail. Owned, as painting borrows the screen.
        let step = match (&self.state.progress, trail) {
            (Some(progress), _) => Some(one_line(progress).into_owned()),
            (None, Some(_)) => Some(format!(
                "{}{}",
                TRAIL
                    [(self.trail_index + (tick / 12 % TRAIL.len() as u128) as usize) % TRAIL.len()],
                if self.reduce_motion {
                    "..."
                } else {
                    [".", "..", "..."][(tick % 3) as usize]
                }
            )),
            (None, None) => None,
        };
        let reset = self.reset;
        let repaint = self.dirty || changed;
        if repaint {
            let (columns, height) = self.dimensions;
            if reset {
                if let Some(sprite) = &mut self.sprite {
                    sprite.forget(&mut self.frame);
                }
                self.frame.push_str("\x1b[r");
                self.frame.push_str(BASE);
                self.frame.push_str("\x1b[2J");
                self.rows.clear();
            }
            self.desired.resize_with(height, String::new);
            for row in &mut self.desired {
                row.clear();
            }
            let before = self.scene.take();
            let mut force = None;
            if self.small() {
                self.view.clear();
                if columns > 0 && height > 0 {
                    self.desired[0].push_str(clip("Resize to at least 33 × 9", columns));
                }
            } else {
                if changed && self.state.notice != self.last_state.notice {
                    self.selection = None;
                    self.history_end = None;
                }
                let scene = layout::chrome(
                    &mut self.desired,
                    columns,
                    &self.config,
                    &self.state,
                    &self.composer.text,
                    self.composer.cursor,
                    step.as_deref(),
                    tick as usize,
                );
                if before
                    .as_ref()
                    .is_some_and(|before| (before.top, before.bottom) != (scene.top, scene.bottom))
                {
                    self.selection = None;
                }
                let page = scene.bottom - scene.top + 1;
                let body = &mut self.desired[scene.top - 1..scene.bottom];
                if let Some(notice) = &self.state.notice {
                    self.view.clear();
                    layout::notice(body, columns, notice);
                } else if self.transcript.is_empty() {
                    self.view.clear();
                    if self.config.card.is_none() {
                        layout::welcome(body, columns, self.config.saved_sign_in, self.ghostty);
                    }
                } else {
                    let count = self.transcript.layout(columns).len();
                    if let Some(span) = self
                        .reveal
                        .take()
                        .and_then(|block| self.transcript.span(block))
                    {
                        let end = span.start + page;
                        self.history_end = (end < count).then_some(end);
                        self.selection = None;
                    }
                    let end = self
                        .history_end
                        .unwrap_or(count)
                        .max(page.min(count))
                        .min(count);
                    let first = end.saturating_sub(page);
                    // The chat starts at the top, a row under the header while it has room.
                    let padding = usize::from(end - first < page);
                    if self.selection.is_none() {
                        self.view.resize_with(page, String::new);
                        let lines = self.transcript.rows();
                        for (i, row) in self.view.iter_mut().enumerate() {
                            match i
                                .checked_sub(padding)
                                .and_then(|i| lines[first..end].get(i))
                            {
                                Some(line) => row.clone_from(line),
                                None => row.clear(),
                            }
                        }
                        if let Some(review) = &self.review {
                            if let Some(span) = self.transcript.span(review.block) {
                                let seen = span.start + review.seen;
                                if first <= seen && seen < end && seen < span.end {
                                    let next = seen
                                        + lines[seen..end.min(span.end)]
                                            .iter()
                                            .take_while(|row| cells(row) <= columns)
                                            .count();
                                    if next > seen {
                                        force = Some(
                                            scene.top + padding + seen - first
                                                ..scene.top + padding + next - first,
                                        );
                                        self.credit = Some(Credit {
                                            generation: self.generation,
                                            block: review.block,
                                            seen: next - span.start,
                                            length: span.len(),
                                        });
                                    }
                                }
                            } else {
                                self.review = None;
                            }
                        }
                    }
                    for (i, (row, source)) in body.iter_mut().zip(&self.view).enumerate() {
                        row.clone_from(source);
                        if let Some((col, hit)) = self.selection.as_ref().and_then(|selection| {
                            selected(selection, scene.top + i, source, columns)
                        }) {
                            let _ = write!(
                                row,
                                "\x1b[{}G{}{hit}{RESET}",
                                col + 1,
                                paint(TEXT, false, EDGE)
                            );
                        }
                    }
                }
                self.scene = Some(scene);
            }
            paint_rows(
                &mut self.frame,
                &mut self.rows,
                &mut self.desired,
                before.as_ref(),
                self.scene.as_ref(),
                force,
                reset,
            );
            self.dirty = false;
            self.reset = false;
            if changed {
                self.last_state.clone_from(&self.state);
            }
        }
        if let (Some(scene), Some(sprite)) = (&self.scene, &mut self.sprite) {
            sprite.paint(&mut self.frame, now, scene.sprite.0, scene.sprite.1);
        }
        let moved = self.frame.len() != paint_start;
        if repaint || moved {
            self.paint_cursor(moved);
        }
        self.deadline = self
            .sprite
            .as_ref()
            .and_then(|sprite| sprite.deadline(now, self.scene.is_some()))
            .into_iter()
            .chain(trail.and_then(|(_, due)| due))
            .min();
        if self.ghostty {
            if self.frame.len() == paint_start {
                self.frame.truncate(start);
            } else {
                self.frame.push_str("\x1b[?2026l");
            }
        }
        let title = layout::title(&self.config, &self.state, tick as usize, step.as_deref());
        retitle(&mut self.frame, &mut self.title, title);
        self.flush()
    }

    fn paint_cursor(&mut self, moved: bool) {
        let cursor = self.scene.as_ref().and_then(|scene| scene.cursor);
        if !moved && self.cursor == cursor {
            return;
        }
        self.cursor = cursor;
        if let Some((row, column)) = cursor {
            at(&mut self.frame, row, column);
            self.frame.push_str("\x1b[?25h");
        } else {
            self.frame.push_str("\x1b[?25l");
        }
    }

    pub fn final_view(&self) -> FinalView {
        let mut config = self.config.clone();
        bound(&mut config.path, 4096);
        bound(&mut config.access, 128);
        if let Some(card) = &mut config.card {
            bound(card, 1024);
        }
        if let Some(kitchen) = &mut config.kitchen {
            bound(&mut kitchen.name, 256);
            bound(&mut kitchen.switch, 32);
        }
        let mut state = self.state.clone();
        bound(&mut state.sign_in, 128);
        if let Some(model) = &mut state.model {
            bound(model, 256);
        }
        if let Some(notice) = &mut state.notice {
            bound(&mut notice.title, 512);
            bound(&mut notice.detail, 4096);
            if let Some(note) = &mut notice.note {
                bound(note, 2048);
            }
            if let Some(link) = &mut notice.link {
                bound(&mut link.url, 4096);
                if let Some(label) = &mut link.label {
                    bound(label, 256);
                }
            }
        }
        state.todos.truncate(8);
        for item in &mut state.todos {
            bound(&mut item.task, 640);
        }
        state.queue = None;
        state.progress = None;
        let blocks = if state.notice.is_some() {
            Vec::new()
        } else {
            self.transcript.recent()
        };
        FinalView {
            config,
            state,
            blocks,
            dimensions: self.dimensions,
        }
    }

    pub fn close(&mut self) -> crate::Result<()> {
        if self.closed {
            return Ok(());
        }
        self.closed = true;
        let result = self.close_screen();
        drop(self.sprite.take());
        let restored = self.tty.restore();
        result?;
        restored?;
        Ok(())
    }

    fn close_screen(&mut self) -> crate::Result<()> {
        if self.modes_pending {
            return Ok(());
        }
        let pending = self.tty.finish(self.frame.as_bytes(), &mut self.sent);
        self.frame.clear();
        self.sent = 0;
        if let Some(sprite) = &mut self.sprite {
            sprite.forget(&mut self.frame);
        }
        if self.ghostty {
            self.frame.push_str("\x1b[?2026l\x1b[<u");
        }
        self.frame
            .push_str("\x1b[?1002l\x1b[?1006l\x1b[?7h\x1b[0m\x1b[r");
        if self.config.card.is_some() {
            at(&mut self.frame, self.dimensions.1.max(1), 1);
            self.frame.push_str("\x1b[?25h");
        } else {
            self.frame.push_str("\x1b[?2004l\x1b[?1049l\x1b[?25h");
        }
        if self.config.card.is_none() || self.state.activity != Activity::Done {
            self.frame.push_str("\x1b]2;\x07");
        }
        self.tty.finish(self.frame.as_bytes(), &mut self.sent)?;
        if self.config.card.is_none() {
            let mut plain = String::new();
            self.transcript.plain(&mut plain);
            self.tty
                .finish(plain.replace('\n', "\r\n").as_bytes(), &mut 0)?;
        }
        pending?;
        Ok(())
    }
}

impl Drop for Screen {
    fn drop(&mut self) {
        let _ = self.close();
    }
}

/// Writes the terminal title Play Pen reads the pane's status from (R-PPUI-6), only when it changes. No status writes
/// an empty title, which Play Pen reads as no status.
fn retitle(
    frame: &mut String,
    shown: &mut Option<(&'static str, String)>,
    title: Option<(&'static str, &str)>,
) {
    if shown
        .as_ref()
        .map(|(glyph, label)| (*glyph, label.as_str()))
        == title
    {
        return;
    }
    *shown = title.map(|(glyph, label)| (glyph, label.to_owned()));
    match title {
        Some((glyph, label)) => {
            let _ = write!(frame, "\x1b]2;{glyph} {label}\x07");
        }
        None => frame.push_str("\x1b]2;\x07"),
    }
}

fn paint_rows(
    frame: &mut String,
    rows: &mut Vec<String>,
    desired: &mut [String],
    before: Option<&layout::Layout>,
    scene: Option<&layout::Layout>,
    force: Option<Range<usize>>,
    reset: bool,
) {
    rows.resize_with(desired.len(), String::new);
    for (i, (previous, next)) in rows.iter_mut().zip(desired).enumerate() {
        let row = i + 1;
        let chat = scene.is_some_and(|scene| (scene.top..=scene.bottom).contains(&row));
        let was_chat = before.is_some_and(|scene| (scene.top..=scene.bottom).contains(&row));
        if reset
            || chat != was_chat
            || previous != next
            || force.as_ref().is_some_and(|rows| rows.contains(&row))
        {
            at(frame, row, 1);
            if chat {
                canvas_base(frame);
                frame.push_str(CLEAR);
                // Component resets return to the chat well, not the terminal's default.
                let mut spans = next.split(RESET);
                frame.push_str(spans.next().unwrap_or_default());
                for span in spans {
                    canvas_base(frame);
                    frame.push_str(span);
                }
            } else {
                frame.push_str(BASE);
                frame.push_str(CLEAR);
                frame.push_str(next);
            }
            std::mem::swap(previous, next);
        }
    }
}

fn selected(
    selection: &Selection,
    row: usize,
    text: &str,
    width: usize,
) -> Option<(usize, String)> {
    if selection.from == selection.to {
        return None;
    }
    let first = selection.from.min(selection.to);
    let last = selection.from.max(selection.to);
    if row < first.row || row > last.row {
        return None;
    }
    let from = if row == first.row {
        first.column - 1
    } else {
        0
    };
    let to = if row == last.row { last.column } else { width };
    let text = printable(text);
    let mut col = 0;
    let mut mark = from;
    let mut selected = String::new();
    for g in text.trim_end().graphemes(true) {
        if col >= to {
            break;
        }
        let next = col + style::width(g);
        if next > from {
            if selected.is_empty() {
                mark = col;
            }
            selected.push_str(g);
        }
        col = next;
    }
    (!selected.is_empty()).then_some((mark, selected))
}

fn bound(text: &mut String, bytes: usize) {
    if text.len() <= bytes {
        return;
    }
    let mut end = bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blank_chat_rows_are_darker_than_the_header() {
        let config = Config {
            path: "workspace".into(),
            access: "Read-only".into(),
            saved_sign_in: false,
            card: None,
            kitchen: None,
        };
        let mut desired = vec![String::new(); 18];
        let scene = layout::chrome(&mut desired, 80, &config, &State::default(), "", 0, None, 0);
        desired[3] = format!(" a{RESET}b");
        let mut frame = String::new();
        paint_rows(
            &mut frame,
            &mut Vec::new(),
            &mut desired,
            None,
            Some(&scene),
            None,
            true,
        );

        let (_, chat) = frame.split_once("\x1b[3;1H").unwrap();
        let (blank, styled) = chat.split_once("\x1b[4;1H").unwrap();
        let (styled, _) = styled.split_once("\x1b[5;1H").unwrap();
        let canvas = "\x1b[0;38;2;196;207;211;48;2;10;14;20m";
        assert_eq!(blank, format!("{canvas}\x1b[2K"));
        assert_eq!(styled, format!("{canvas}\x1b[2K a{canvas}b"));
        assert!(frame.contains("\x1b[1;1H\x1b[0;38;2;196;207;211;48;2;28;36;48m\x1b[2K"));
    }

    #[test]
    fn the_title_is_the_strip_s_status_and_is_written_only_when_it_changes() {
        let cook = Config {
            path: "station".into(),
            access: "Scoped".into(),
            saved_sign_in: true,
            card: Some("A card".into()),
            kitchen: None,
        };
        let chef = Config {
            card: None,
            kitchen: Some(Kitchen {
                name: "pilot".into(),
                switch: "on".into(),
                working: 1,
                parked: 0,
            }),
            ..cook.clone()
        };
        for config in [&cook, &chef] {
            let mut frame = String::new();
            let mut shown = None;
            let mut show = |activity, tick, step| {
                frame.clear();
                let state = State {
                    activity,
                    ..State::default()
                };
                retitle(
                    &mut frame,
                    &mut shown,
                    layout::title(config, &state, tick, step),
                );
                frame.clone()
            };
            assert_eq!(show(Activity::Working, 0, None), "\x1b]2;⠹ Working\x07");
            assert_eq!(
                show(Activity::Working, 0, None),
                "",
                "an unchanged status writes no title"
            );
            assert_eq!(show(Activity::Working, 2, None), "\x1b]2;⠼ Working\x07");
            // Signing in is busy, not a call for the chef.
            assert_eq!(
                show(Activity::SigningIn, 2, None),
                "\x1b]2;⠼ Signing in\x07"
            );
            assert_eq!(show(Activity::NeedsYou, 2, None), "\x1b]2;? Needs you\x07");
            assert_eq!(show(Activity::Done, 2, None), "\x1b]2;✓ Done\x07");
            assert_eq!(show(Activity::Ready, 2, None), "\x1b]2;\x07");
            assert_eq!(
                show(Activity::Ready, 3, None),
                "",
                "an unchanged status writes no title"
            );
        }
        // A working cook's strip leads with its step, so its title does too.
        let working = State {
            activity: Activity::Working,
            ..State::default()
        };
        assert_eq!(
            layout::title(&cook, &working, 0, Some("Loading AGENTS.md")),
            Some(("⠹", "Loading AGENTS.md"))
        );
        let blocked = State {
            activity: Activity::Done,
            notice: Some(Notice {
                title: "Check failed".into(),
                detail: String::new(),
                note: None,
                tone: Tone::Danger,
                link: None,
            }),
            ..State::default()
        };
        assert_eq!(
            layout::title(&cook, &blocked, 0, Some("Loading AGENTS.md")),
            Some(("✗", "Blocked"))
        );
        let mut checked = blocked;
        let notice = checked.notice.as_mut().unwrap();
        notice.title = "Checks passed".into();
        notice.tone = Tone::Success;
        assert_eq!(
            layout::title(&cook, &checked, 0, None),
            Some(("✓", "Checks passed"))
        );
    }
}
