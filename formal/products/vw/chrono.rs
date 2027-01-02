use std::ops::Sub;
use std::sync::atomic::{AtomicI64, Ordering};

static CLOCK: AtomicI64 = AtomicI64::new(1_800_000_000);

pub fn advance(seconds: i64) {
    CLOCK.fetch_add(seconds, Ordering::Relaxed);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct NaiveDateTime(pub i64);

#[derive(Clone, Copy, Debug)]
pub struct TimeDelta(i64);

impl TimeDelta {
    pub fn try_seconds(seconds: i64) -> Option<Self> {
        Some(Self(seconds))
    }
    pub fn try_minutes(minutes: i64) -> Option<Self> {
        minutes.checked_mul(60).map(Self)
    }
}

impl Sub<TimeDelta> for NaiveDateTime {
    type Output = Self;
    fn sub(self, delta: TimeDelta) -> Self {
        Self(self.0 - delta.0)
    }
}

pub struct Utc;
pub struct Now;

impl Utc {
    pub fn now() -> Now {
        Now
    }
}

impl Now {
    pub fn naive_utc(&self) -> NaiveDateTime {
        NaiveDateTime(CLOCK.load(Ordering::Relaxed))
    }
}
