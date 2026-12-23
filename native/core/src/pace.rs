//! How long something still takes, in words that don't jump around.

use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

/// How fast something goes, smoothed.
#[derive(Default)]
pub struct Pace {
    last: Option<(Instant, u64)>,
    since: Option<Instant>,
    samples: u32,
    rate: f64,
}
impl Pace {
    pub fn add(&mut self, now: Instant, done: u64) {
        let Some((at, before)) = self.last.filter(|l| done >= l.1) else {
            *self = Pace { last: Some((now, done)), since: Some(now), ..Default::default() };
            return;
        };
        let took = now.saturating_duration_since(at).as_secs_f64();
        if took < 0.9 {
            return;
        }
        let rate = (done - before) as f64 / took;
        self.rate = if self.samples == 0 { rate } else { self.rate * 0.8 + rate * 0.2 };
        self.samples += 1;
        self.last = Some((now, done));
    }
    /// Seconds left, once there's enough to go on.
    pub fn left(&self, now: Instant, done: u64, total: u64) -> Option<f64> {
        let known = self.samples >= 3 && self.since.is_some_and(|s| now.saturating_duration_since(s) >= Duration::from_secs(5));
        (known && self.rate > 0.0 && done < total).then(|| (total - done) as f64 / self.rate)
    }
    /// Not asked about any more.
    pub fn old(&self, now: Instant) -> bool {
        self.last.is_none_or(|(at, _)| now.saturating_duration_since(at) > Duration::from_secs(60))
    }
}

/// Coarse on purpose: never a countdown that ticks every second.
pub fn left_words(seconds: f64) -> String {
    let minutes = (seconds / 60.0).round();
    let hours = (seconds / 360.0).round() / 10.0;
    if seconds < 45.0 {
        "less than a minute left".into()
    } else if seconds < 90.0 {
        "about a minute left".into()
    } else if minutes < 60.0 {
        format!("about {minutes} min left")
    } else if hours < 24.0 {
        format!("about {hours} h left")
    } else {
        "more than a day left".into()
    }
}

static START: LazyLock<Instant> = LazyLock::new(Instant::now);
static WAITING: AtomicU64 = AtomicU64::new(0);

/// Telegram wants a pause before the next question.
pub fn asked_to_wait(seconds: u64) {
    // Short ones aren't worth words.
    if seconds >= 5 {
        WAITING.fetch_max((START.elapsed() + Duration::from_secs(seconds)).as_millis() as u64, Relaxed);
    }
}
fn waiting() -> Option<u64> {
    let left = WAITING.load(Relaxed).saturating_sub(START.elapsed().as_millis() as u64);
    (left > 0).then(|| left.div_ceil(1000))
}

/// "40% · about 2 min left", or that Telegram asked to wait.
pub fn words(done: u64, total: u64, left: Option<f64>) -> String {
    let mut all = vec![];
    if total > 0 {
        all.push(format!("{}%", (u128::from(done.min(total)) * 100) / u128::from(total)));
    }
    match waiting() {
        Some(s) => all.push(format!("Telegram asked to wait {}", if s < 90 { format!("{s} s") } else { format!("{} min", s.div_ceil(60)) })),
        None => all.extend(left.map(left_words)),
    }
    all.join(" · ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_how_long_only_when_it_is_known() {
        let (t, mut p) = (Instant::now(), Pace::default());
        let at = |s: u64| t + Duration::from_secs(s);
        for s in 0..=4 {
            p.add(at(s), s * 10);
            assert_eq!(p.left(at(s), s * 10, 1000), None);
        }
        p.add(at(5), 50);
        assert!((p.left(at(5), 50, 1000).unwrap() - 95.0).abs() < 0.01);
        // All of it is there, or it stands still, or starts again.
        assert_eq!(p.left(at(5), 1000, 1000), None);
        p.add(at(6), 0);
        assert_eq!(p.left(at(6), 0, 1000), None);
        assert!(!p.old(at(30)) && p.old(at(90)));
        // Asked often, it still goes by whole seconds.
        let mut q = Pace::default();
        for i in 0..40u64 {
            q.add(t + Duration::from_millis(i * 200), i * 2);
        }
        assert!((q.left(t + Duration::from_millis(7800), 78, 178).unwrap() - 10.0).abs() < 0.5);
    }

    #[test]
    fn says_it_in_round_words() {
        let all = [(10.0, "less than a minute left"), (60.0, "about a minute left"), (125.0, "about 2 min left"), (3600.0, "about 1 h left"), (5400.0, "about 1.5 h left"), (1e6, "more than a day left")];
        for (s, words) in all {
            assert_eq!(left_words(s), words);
        }
        assert_eq!(words(4, 10, Some(125.0)), "40% · about 2 min left");
        assert_eq!(words(4, 0, None), "");
    }
}
