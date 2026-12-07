use super::{Activity, style::*};
use std::{
    fmt::Write,
    time::{Duration, Instant},
};

const ATLAS: &str = include_str!("../../../../jstack/mascot/term/status-pixels.ans");
const RASTER: &str = include_str!("../../../../jstack/mascot/term/status-pixels.kitty");
const ID: usize = 0x4348_4900;
const IDLE: Duration = Duration::from_secs(30);
const STEP: Duration = Duration::from_millis(125);
const SNORE_STEP: Duration = Duration::from_millis(850);
// The shared terminal atlas and idle handoff use the original asset ordinals.
const WALK_FRAMES: usize = 8;
const ASLEEP: usize = 1 + WALK_FRAMES;
const STARTLED: usize = ASLEEP + 1;
const BLINK: usize = STARTLED + 1;
const SNORE: [usize; 4] = [BLINK + 1, BLINK + 2, ASLEEP, BLINK + 3];
pub(super) const SPACE: usize = 21;

pub(super) struct Sprite {
    art: Art,
    uploaded: Vec<bool>,
    placed: Option<(usize, usize, usize)>,
    enabled: bool,
    started: Instant,
    walking: bool,
    refusal: Option<Instant>,
}

enum Art {
    Atlas(Vec<String>),
    Raster(Vec<&'static str>),
}

impl Sprite {
    pub(super) fn new(ghostty: bool, now: Instant) -> Self {
        let art = if ghostty {
            Art::Raster(RASTER.lines().collect())
        } else {
            let ink = fg(PAPER);
            let fill = bg(PAPER);
            Art::Atlas(
                ATLAS
                    .lines()
                    .map(|row| row.replace("\x1b[39m", &ink).replace("\x1b[49m", &fill))
                    .collect(),
            )
        };
        let mut sprite = Self {
            art,
            uploaded: Vec::new(),
            placed: None,
            enabled: std::env::var("REDUCE_MOTION").as_deref() != Ok("1"),
            started: now,
            walking: false,
            refusal: None,
        };
        if ghostty {
            let count = sprite.count();
            sprite.uploaded.resize(count, false);
        }
        sprite
    }

    fn count(&self) -> usize {
        match &self.art {
            Art::Atlas(rows) => rows.len() / 2,
            Art::Raster(rows) => rows.len(),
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
        if self.enabled && matches!(self.art, Art::Raster(_)) {
            let (tick, next) = animation(now, sleep, SNORE_STEP, SNORE.len());
            (SNORE[tick], Some(next))
        } else {
            (ASLEEP, None)
        }
    }

    pub(super) fn deadline(&self, now: Instant) -> Option<Instant> {
        self.pose(now).1
    }

    pub(super) fn clear(&mut self, out: &mut String) {
        if let Some((_, _, pose)) = self
            .placed
            .take()
            .filter(|_| matches!(self.art, Art::Raster(_)))
        {
            let _ = write!(out, "\x1b_Ga=d,d=i,i={},p=1,q=2\x1b\\", ID + pose);
        }
    }

    pub(super) fn paint(
        &mut self,
        out: &mut String,
        now: Instant,
        row: usize,
        column: usize,
        force: bool,
    ) {
        let (pose, _) = self.pose(now);
        // Updating footer text cannot erase a Kitty placement, only atlas cells.
        if self.placed == Some((row, column, pose))
            && (!force || matches!(self.art, Art::Raster(_)))
        {
            return;
        }
        self.clear(out);
        at(out, row, column);
        match &self.art {
            Art::Atlas(rows) => {
                out.push_str(BASE);
                out.push_str(&rows[pose * 2]);
                at(out, row + 1, column);
                out.push_str(BASE);
                out.push_str(&rows[pose * 2 + 1]);
                out.push_str(RESET);
            }
            Art::Raster(rows) => {
                let id = ID + pose;
                if self.uploaded[pose] {
                    let _ = write!(out, "\x1b_Ga=p,i={id},p=1,c=12,r=2,C=1,q=2;\x1b\\");
                } else {
                    let _ = write!(
                        out,
                        "\x1b_Ga=T,f=32,o=z,s=256,v=144,i={id},p=1,c=12,r=2,C=1,q=2;{}\x1b\\",
                        rows[pose]
                    );
                    self.uploaded[pose] = true;
                }
            }
        }
        self.placed = Some((row, column, pose));
    }

    pub(super) fn forget(&mut self, out: &mut String) {
        if matches!(self.art, Art::Raster(_)) {
            for (pose, uploaded) in self.uploaded.iter_mut().enumerate() {
                if std::mem::take(uploaded) {
                    let _ = write!(out, "\x1b_Ga=d,d=I,i={},q=2\x1b\\", ID + pose);
                }
            }
        }
        self.placed = None;
    }

    pub(super) fn inherit(&mut self, row: usize, column: usize, pose: usize) {
        if SNORE.contains(&pose) {
            self.started = self.started.checked_sub(IDLE).unwrap_or(self.started);
        }
        self.placed = Some((row, column, pose));
    }
    pub(super) fn displayed(&self) -> Option<(usize, usize, usize)> {
        self.placed
    }
}

fn animation(now: Instant, start: Instant, step: Duration, frames: usize) -> (usize, Instant) {
    let elapsed = now.saturating_duration_since(start).as_millis();
    let millis = step.as_millis();
    let tick = elapsed / millis % frames as u128;
    let next = now + step - Duration::from_millis((elapsed % millis) as u64);
    (tick as usize, next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repainting_footer_text_leaves_the_ghostty_image_alone() {
        let now = Instant::now();
        let mut sprite = Sprite::new(true, now);
        let mut out = String::new();
        sprite.paint(&mut out, now, 10, 50, false);

        out.clear();
        sprite.paint(&mut out, now, 10, 50, true);
        assert_eq!(out, "");
    }

    #[test]
    fn nodeterm_draws_one_static_sleep_pose() {
        let now = Instant::now();
        let mut sprite = Sprite::new(false, now);
        sprite.enabled = true;
        let sleep = now + Duration::from_secs(30);
        let mut awake = String::new();
        sprite.paint(&mut awake, now, 10, 50, false);
        let mut out = String::new();
        sprite.paint(&mut out, sleep, 10, 50, false);
        assert!(out.contains("\x1b[10;50H") && out != awake);
        out.clear();
        sprite.paint(&mut out, sleep + Duration::from_millis(850), 10, 50, false);
        assert!(out.is_empty());
    }

    #[test]
    fn reduced_motion_still_switches_to_a_static_sleep_pose() {
        let now = Instant::now();
        let mut sprite = Sprite::new(true, now);
        sprite.enabled = false;
        let mut out = String::new();
        sprite.paint(&mut out, now, 10, 50, false);
        let awake = sprite.displayed();

        let idle = now + Duration::from_secs(30);
        sprite.paint(&mut out, idle, 10, 50, false);
        assert_ne!(awake, sprite.displayed());
        assert_eq!(sprite.deadline(idle), None);
    }
}
