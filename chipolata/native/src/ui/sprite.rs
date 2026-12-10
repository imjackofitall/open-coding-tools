use super::{Activity, style::at, tmux::Tmux};
use std::{
    fmt::{Arguments, Write},
    time::{Duration, Instant},
};

const RASTER: &str = include_str!("../../../../jstack/mascot/term/status-pixels.kitty");
const ID: usize = 0x4348_4900;
const IDLE: Duration = Duration::from_secs(30);
const STEP: Duration = Duration::from_millis(125);
const SNORE_STEP: Duration = Duration::from_millis(850);
const WALK_FRAMES: usize = 8;
const ASLEEP: usize = 1 + WALK_FRAMES;
const STARTLED: usize = ASLEEP + 1;
const BLINK: usize = STARTLED + 1;
const SNORE: [usize; 4] = [BLINK + 1, BLINK + 2, ASLEEP, BLINK + 3];
pub(super) const SPACE: usize = 21;

pub(super) struct Sprite {
    rows: Vec<&'static str>,
    uploaded: Vec<bool>,
    placed: Option<(usize, usize, usize)>,
    /// True until the first paint, which first clears any Chip an earlier Chipolata left in this terminal.
    fresh: bool,
    tmux: Option<Tmux>,
    enabled: bool,
    started: Instant,
    walking: bool,
    refusal: Option<Instant>,
}

impl Sprite {
    pub(super) fn new(now: Instant, tmux: Option<Tmux>) -> Self {
        let rows: Vec<_> = RASTER.lines().collect();
        Self {
            uploaded: vec![false; rows.len()],
            rows,
            placed: None,
            fresh: true,
            tmux,
            enabled: std::env::var("REDUCE_MOTION").as_deref() != Ok("1"),
            started: now,
            walking: false,
            refusal: None,
        }
    }

    pub(super) fn activity(&mut self, now: Instant, activity: Activity, wake: bool, refusal: bool) {
        let walking = activity == Activity::Working;
        if self.walking != walking || wake {
            self.started = now;
        }
        self.walking = walking;
        if refusal && self.enabled {
            self.refusal = Some(now);
            self.started = now + Duration::from_millis(540);
        }
    }

    fn pose(&self, now: Instant) -> (usize, Option<Instant>) {
        if self.enabled
            && let Some(start) = self.refusal
        {
            let blink = start + Duration::from_millis(220);
            let done = start + Duration::from_millis(540);
            if now < blink {
                return (STARTLED, Some(blink));
            }
            if now < done {
                return (BLINK, Some(done));
            }
        }
        if self.walking {
            if !self.enabled {
                return (0, None);
            }
            let (tick, next) = animation(now, self.started, STEP, WALK_FRAMES);
            return (1 + tick, Some(next));
        }
        let sleep = self.started + IDLE;
        if now < sleep {
            return (0, Some(sleep));
        }
        if self.enabled {
            let (tick, next) = animation(now, sleep, SNORE_STEP, SNORE.len());
            (SNORE[tick], Some(next))
        } else {
            (ASLEEP, None)
        }
    }

    pub(super) fn resize(&mut self) {
        if let Some(tmux) = &mut self.tmux {
            tmux.check = None;
        }
    }

    pub(super) fn refresh(&mut self, out: &mut String, now: Instant) -> bool {
        let origin = self.origin();
        let changed = self.tmux.as_mut().is_some_and(|tmux| tmux.refresh(now));
        if changed {
            self.forget_at(out, origin);
        }
        changed
    }

    pub(super) fn deadline(&self, now: Instant, visible: bool) -> Option<Instant> {
        let animation = if visible && (self.tmux.is_none() || self.origin().is_some()) {
            self.pose(now).1
        } else {
            None
        };
        animation
            .into_iter()
            .chain(self.tmux.as_ref().and_then(|tmux| tmux.check))
            .min()
    }

    fn origin(&self) -> Option<(usize, usize)> {
        self.tmux.as_ref().and_then(Tmux::origin)
    }

    pub(super) fn paint(&mut self, out: &mut String, now: Instant, row: usize, column: usize) {
        let origin = self.origin();
        if self.tmux.is_some() && origin.is_none() {
            return;
        }
        if std::mem::take(&mut self.fresh) {
            // A Chipolata that died without cleaning up, such as one whose pane was restarted in place, leaves its
            // last pose on screen under the same image ids; without this it would sit beside this one's.
            for pose in 0..self.rows.len() {
                kitty(
                    out,
                    origin,
                    None,
                    format_args!("a=d,d=I,i={},q=2", ID + pose),
                );
            }
        }
        let (pose, _) = self.pose(now);
        if self.placed == Some((row, column, pose)) {
            return;
        }
        if let Some((_, _, previous)) = self.placed {
            kitty(
                out,
                origin,
                None,
                format_args!("a=d,d=i,i={},p=1,q=2", ID + previous),
            );
        }
        let position = Some((row, column));
        let id = ID + pose;
        if self.uploaded[pose] {
            kitty(
                out,
                origin,
                position,
                format_args!("a=p,i={id},p=1,c=12,r=2,C=1,q=2;"),
            );
        } else {
            kitty(
                out,
                origin,
                position,
                format_args!(
                    "a=T,f=32,o=z,s=256,v=144,i={id},p=1,c=12,r=2,C=1,q=2;{}",
                    self.rows[pose]
                ),
            );
            self.uploaded[pose] = true;
        }
        self.placed = Some((row, column, pose));
    }

    pub(super) fn forget(&mut self, out: &mut String) {
        self.forget_at(out, self.origin());
    }

    fn forget_at(&mut self, out: &mut String, origin: Option<(usize, usize)>) {
        let visible = self.tmux.is_none() || origin.is_some();
        for (pose, uploaded) in self.uploaded.iter_mut().enumerate() {
            if std::mem::take(uploaded) && visible {
                kitty(
                    out,
                    origin,
                    None,
                    format_args!("a=d,d=I,i={},q=2", ID + pose),
                );
            }
        }
        self.placed = None;
    }
}

fn kitty(
    out: &mut String,
    origin: Option<(usize, usize)>,
    position: Option<(usize, usize)>,
    data: Arguments<'_>,
) {
    if let Some((top, left)) = origin {
        out.push_str("\x1bPtmux;");
        if let Some((row, column)) = position {
            // A pane cursor move does not move the client's cursor until tmux draws text.
            let _ = write!(out, "\x1b\x1b[{};{}H", top + row, left + column);
        }
        let _ = write!(out, "\x1b\x1b_G{data}\x1b\x1b\\\x1b\\");
    } else {
        if let Some((row, column)) = position {
            at(out, row, column);
        }
        let _ = write!(out, "\x1b_G{data}\x1b\\");
    }
}

fn animation(now: Instant, start: Instant, step: Duration, frames: usize) -> (usize, Instant) {
    let elapsed = now.saturating_duration_since(start).as_nanos();
    let nanos = step.as_nanos();
    let tick = elapsed / nanos % frames as u128;
    let next = now + (step - Duration::from_nanos((elapsed % nanos) as u64));
    (tick as usize, next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_paint_clears_a_chip_an_earlier_chipolata_left() {
        let now = Instant::now();
        let mut sprite = Sprite::new(now, None);
        let mut out = String::new();
        sprite.paint(&mut out, now, 10, 50);
        let placed = out.find("\x1b_Ga=T,").unwrap();
        for pose in 0..sprite.rows.len() {
            let cleared = out
                .find(&format!("\x1b_Ga=d,d=I,i={},q=2", ID + pose))
                .unwrap();
            assert!(
                cleared < placed,
                "pose {pose} is cleared after Chip is placed"
            );
        }
        out.clear();
        sprite.paint(&mut out, now + Duration::from_secs(40), 10, 50);
        assert!(
            !out.contains("d=I"),
            "a later paint cleared every pose again: {out:?}"
        );
    }

    #[test]
    fn repainting_footer_text_leaves_the_ghostty_image_alone() {
        let now = Instant::now();
        let mut sprite = Sprite::new(now, None);
        let mut out = String::new();
        sprite.paint(&mut out, now, 10, 50);
        assert!(out.contains("\x1b_Ga=T,"));

        out.clear();
        sprite.paint(&mut out, now, 10, 50);
        assert_eq!(out, "");
    }

    #[test]
    fn ghostty_walks_eight_raster_frames_on_their_deadlines() {
        let start = Instant::now();
        let mut sprite = Sprite::new(start, None);
        sprite.enabled = true;
        sprite.activity(start, Activity::Working, false, false);
        let mut out = String::new();
        for frame in 0..=8 {
            let at = start + Duration::from_millis(125 * frame);
            let next = at + Duration::from_millis(125);
            let early = next - Duration::from_micros(500);
            sprite.paint(&mut out, at, 10, 50);
            let id = ID + frame as usize % 8 + 1;
            assert!(out.contains(&format!(",i={id},p=1,")));
            out.clear();
            sprite.paint(&mut out, early, 10, 50);
            assert!(out.is_empty(), "frame changed before its deadline");
            assert_eq!(
                sprite.deadline(early, true),
                Some(next),
                "deadline after frame {frame}"
            );
        }
    }

    #[test]
    fn ghostty_starts_snoring_at_thirty_seconds_idle() {
        let start = Instant::now();
        let mut sprite = Sprite::new(start, None);
        sprite.enabled = true;
        sprite.activity(start, Activity::Working, false, false);
        let idle = start + Duration::from_secs(1);
        sprite.activity(idle, Activity::Done, false, false);
        let sleep = idle + Duration::from_secs(30);
        assert_eq!(sprite.deadline(idle, true), Some(sleep));

        let mut out = String::new();
        sprite.paint(&mut out, idle, 10, 50);
        out.clear();
        sprite.paint(&mut out, sleep - Duration::from_nanos(1), 10, 50);
        assert!(out.is_empty(), "Chip slept before the idle deadline");

        sprite.paint(&mut out, sleep, 10, 50);
        let id = ID + SNORE[0];
        assert!(
            out.contains(&format!(",i={id},p=1,")),
            "missing first snore frame"
        );
    }

    #[test]
    fn reduced_motion_still_switches_to_a_static_sleep_pose() {
        let now = Instant::now();
        let mut sprite = Sprite::new(now, None);
        sprite.enabled = false;
        let mut out = String::new();
        sprite.paint(&mut out, now, 10, 50);
        assert!(out.contains(&format!(",i={ID},p=1,")));
        out.clear();

        let idle = now + Duration::from_secs(30);
        sprite.paint(&mut out, idle, 10, 50);
        assert!(out.contains(&format!(",i={},p=1,", ID + ASLEEP)));
        assert_eq!(sprite.deadline(idle, true), None);
    }
}
