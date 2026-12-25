//! Lanes for blocking work. Each lane runs a few jobs at once on Tokio's
//! blocking threads, so a burst of slow work can't take those threads or add
//! up the memory each job needs.

use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
    time::Duration,
};

use tokio::{
    sync::{Notify, OwnedSemaphorePermit, Semaphore},
    time::Instant,
};

use crate::{AppError, AppResult};

#[derive(Clone)]
pub(crate) struct Lane {
    /// Names the work in errors, such as "knowledge search is busy".
    name: &'static str,
    turns: Arc<Semaphore>,
}

/// A job's place in its lane. It lasts until the job ends, even when the
/// request that started the job ends first. Clones share the place, so a
/// caller can keep it across several jobs; it ends with the last clone.
#[derive(Clone)]
pub(crate) struct Turn {
    name: &'static str,
    _permit: Arc<OwnedSemaphorePermit>,
}

impl Lane {
    pub(crate) fn new(name: &'static str, jobs: usize) -> Self {
        Self {
            name,
            turns: Arc::new(Semaphore::new(jobs)),
        }
    }

    /// Waits for a turn as long as it takes.
    pub(crate) async fn turn(&self) -> Turn {
        let permit = self.turns.clone().acquire_owned().await;
        Turn {
            name: self.name,
            _permit: Arc::new(permit.expect("a lane is never closed")),
        }
    }

    /// Waits at most `wait` for a turn; then the caller is told to try again.
    pub(crate) async fn turn_within(&self, wait: Duration) -> AppResult<Turn> {
        tokio::time::timeout(wait, self.turn())
            .await
            .map_err(|_| AppError::Unavailable(format!("{} is busy; try again shortly", self.name)))
    }

    /// Runs `job` when its turn comes.
    pub(crate) async fn run<T: Send + 'static>(
        &self,
        job: impl FnOnce() -> T + Send + 'static,
    ) -> AppResult<T> {
        self.turn().await.run(job).await
    }
}

impl Turn {
    pub(crate) async fn run<T: Send + 'static>(
        self,
        job: impl FnOnce() -> T + Send + 'static,
    ) -> AppResult<T> {
        let name = self.name;
        tokio::task::spawn_blocking(move || {
            let _turn = self;
            job()
        })
        .await
        .map_err(|error| AppError::internal(format!("{name} failed: {error}")))
    }
}

/// One place per person for work that waits for a lane, so no one person can
/// take every place in its queue.
#[derive(Clone)]
pub(crate) struct PerPerson {
    people: Arc<Mutex<HashSet<String>>>,
    /// Wakes those who wait for a place when one is given back.
    freed: Arc<Notify>,
    /// The most people with a place at once.
    max: usize,
}

/// A person's place, until it is dropped.
pub(crate) struct Place {
    people: Arc<Mutex<HashSet<String>>>,
    freed: Arc<Notify>,
    user_id: String,
}

/// Why a person gets no place.
pub(crate) enum Taken {
    /// They have one already.
    Mine,
    /// All places are taken.
    Full,
}

impl PerPerson {
    pub(crate) fn new(max: usize) -> Self {
        Self {
            people: Arc::default(),
            freed: Arc::default(),
            max,
        }
    }

    pub(crate) fn claim(&self, user_id: &str) -> Result<Place, Taken> {
        let mut people = self.people.lock().expect("per-person lock");
        if people.contains(user_id) {
            return Err(Taken::Mine);
        }
        if people.len() >= self.max {
            return Err(Taken::Full);
        }
        people.insert(user_id.to_owned());
        Ok(Place {
            people: self.people.clone(),
            freed: self.freed.clone(),
            user_id: user_id.to_owned(),
        })
    }

    /// The place, once the person gives back the one they have, until
    /// `deadline`. When all places are taken, the answer comes at once.
    pub(crate) async fn claim_by(&self, user_id: &str, deadline: Instant) -> Result<Place, Taken> {
        loop {
            // Listen before looking, so a place given back meanwhile counts.
            let freed = self.freed.notified();
            tokio::pin!(freed);
            freed.as_mut().enable();
            match self.claim(user_id) {
                Err(Taken::Mine) => {}
                claimed => return claimed,
            }
            if tokio::time::timeout_at(deadline, freed).await.is_err() {
                return Err(Taken::Mine);
            }
        }
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        self.people
            .lock()
            .expect("per-person lock")
            .remove(&self.user_id);
        self.freed.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_turn_lasts_until_its_job_ends_even_when_its_request_does() {
        let lane = Lane::new("test", 1);
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let request = tokio::spawn({
            let lane = lane.clone();
            async move {
                // The request keeps a clone, as sign-in keeps its turn.
                let turn = lane.turn().await;
                turn.clone()
                    .run(move || {
                        started_tx.send(()).unwrap();
                        release_rx.recv().unwrap();
                    })
                    .await
            }
        });
        started_rx.await.unwrap();
        request.abort();
        assert!(request.await.unwrap_err().is_cancelled());
        assert_eq!(lane.turns.available_permits(), 0, "the job still runs");
        release_tx.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(5), lane.turn())
            .await
            .expect("the turn comes back when the job ends");
    }
}
