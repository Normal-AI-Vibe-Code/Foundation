//! Reconnect pacing, ported from flowform-desktop `src/main/room/backoff.ts`:
//! the first reconnect attempt is immediate, then 1 s, 2 s, 4 s … capped at
//! 30 s. Installing a connection alone does not reset it: the connection must
//! stay up for the stable window.

use std::time::{Duration, Instant};

pub const INITIAL_RETRY_DELAY: Duration = Duration::from_secs(1);
pub const MAX_RETRY_DELAY: Duration = Duration::from_secs(30);
pub const STABLE_WINDOW: Duration = Duration::from_secs(10);

#[derive(Debug, Default)]
pub struct ReconnectBackoff {
    next_delay: Duration,
    connected_at: Option<Instant>,
}

impl ReconnectBackoff {
    /// The delay before this attempt (consumed).
    pub fn next_attempt(&mut self) -> Duration {
        let delay = self.next_delay;
        self.next_delay = if delay.is_zero() {
            INITIAL_RETRY_DELAY
        } else {
            (delay * 2).min(MAX_RETRY_DELAY)
        };
        delay
    }

    pub fn connection_installed(&mut self, now: Instant) {
        self.connected_at = Some(now);
    }

    /// Call when a connection ends; resets the pacing if it outlived the stable window.
    pub fn connection_lost(&mut self, now: Instant) {
        if self
            .connected_at
            .is_some_and(|at| now.duration_since(at) >= STABLE_WINDOW)
        {
            self.next_delay = Duration::ZERO;
        }
        self.connected_at = None;
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doubles_to_the_cap_and_resets_after_a_stable_connection() {
        let mut b = ReconnectBackoff::default();
        let delays: Vec<u64> = (0..8).map(|_| b.next_attempt().as_secs()).collect();
        assert_eq!(delays, [0, 1, 2, 4, 8, 16, 30, 30]);

        let t = Instant::now();
        b.connection_installed(t);
        b.connection_lost(t + Duration::from_secs(3));
        assert_eq!(
            b.next_attempt().as_secs(),
            30,
            "a short-lived connection keeps the pacing"
        );

        b.connection_installed(t);
        b.connection_lost(t + STABLE_WINDOW);
        assert_eq!(b.next_attempt(), Duration::ZERO);
    }
}
