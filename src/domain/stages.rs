//! The time of a task in each stage. The moves of its card, its blocks and
//! the events that people and agents log say which stage the task is in, and
//! whether someone works on it or it waits. Each lasts until the next one.
pub(crate) mod names;

use serde::Serialize;

use super::{EventStart, TaskStatus};

/// How long one event counts as work without another. The time after it is
/// `no_activity`: nobody said what happened.
const WORK_MINUTES: i64 = 120;

/// A stage of the work on a task, the same five for every task.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Plan,
    Build,
    Test,
    Review,
    Ship,
}

impl Stage {
    const ALL: [Self; 5] = [
        Self::Plan,
        Self::Build,
        Self::Test,
        Self::Review,
        Self::Ship,
    ];

    fn as_str(self) -> &'static str {
        match self {
            Self::Plan => "plan",
            Self::Build => "build",
            Self::Test => "test",
            Self::Review => "review",
            Self::Ship => "ship",
        }
    }

    fn title(self) -> &'static str {
        match self {
            Self::Plan => "Plan",
            Self::Build => "Build",
            Self::Test => "Test",
            Self::Review => "Review",
            Self::Ship => "Ship",
        }
    }
}

/// What a logged event does to the clock. An event without an effect marks a
/// moment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Effect {
    /// Work in a stage starts.
    Start(Stage),
    /// A new round of work in a stage starts, even when the task is in it.
    Again(Stage),
    /// A stage waits for a yes or a no.
    Verdict(Stage),
    /// The no came: the task is worked on again, in the stage it is in.
    Rework,
    /// The task waits, in the stage it is in.
    Wait,
    /// What the task waited for came, so work goes on, also when no agent said
    /// that it is back.
    Resume,
    /// The agent stopped, and is away until it is back or work goes on.
    Leave,
    /// The agent is back. A question it asked can still be open.
    Return,
}

impl Effect {
    /// How the database names the effect, with its stage when it has one.
    pub(crate) fn code(self) -> String {
        let (kind, stage) = match self {
            Self::Start(stage) => ("start", Some(stage)),
            Self::Again(stage) => ("again", Some(stage)),
            Self::Verdict(stage) => ("verdict", Some(stage)),
            Self::Rework => ("rework", None),
            Self::Wait => ("wait", None),
            Self::Resume => ("resume", None),
            Self::Leave => ("leave", None),
            Self::Return => ("return", None),
        };
        match stage {
            Some(stage) => format!("{kind}:{}", stage.as_str()),
            None => kind.to_owned(),
        }
    }

    pub(crate) fn from_code(code: &str) -> Option<Self> {
        let (kind, stage) = code.split_once(':').unwrap_or((code, ""));
        let stage = Stage::ALL.into_iter().find(|item| item.as_str() == stage);
        Some(match (kind, stage) {
            ("start", Some(stage)) => Self::Start(stage),
            ("again", Some(stage)) => Self::Again(stage),
            ("verdict", Some(stage)) => Self::Verdict(stage),
            ("rework", None) => Self::Rework,
            ("wait", None) => Self::Wait,
            ("resume", None) => Self::Resume,
            ("leave", None) => Self::Leave,
            ("return", None) => Self::Return,
            _ => return None,
        })
    }

    /// What the event does, as people and agents read it.
    pub(crate) fn phrase(self) -> String {
        match self {
            Self::Start(stage) | Self::Again(stage) => format!("Starts {}", stage.title()),
            // A plan is ready while the task is in Plan, so only the wait is new.
            Self::Verdict(Stage::Plan) | Self::Wait | Self::Leave => "Starts waiting".into(),
            Self::Verdict(stage) => format!("Starts {}, waiting", stage.title()),
            Self::Rework | Self::Resume => "Ends the wait".into(),
            Self::Return => "Ends the wait for a session".into(),
        }
    }

    /// What the event starts, in the words that an own name picks from.
    pub(crate) fn starts(self) -> Option<EventStart> {
        match self {
            Self::Start(stage) | Self::Again(stage) => Some(stage.into()),
            Self::Verdict(_) | Self::Wait | Self::Leave => Some(EventStart::Waiting),
            Self::Rework | Self::Resume | Self::Return => None,
        }
    }
}

impl From<Stage> for EventStart {
    fn from(stage: Stage) -> Self {
        match stage {
            Stage::Plan => Self::Plan,
            Stage::Build => Self::Build,
            Stage::Test => Self::Test,
            Stage::Review => Self::Review,
            Stage::Ship => Self::Ship,
        }
    }
}

impl From<EventStart> for Effect {
    fn from(start: EventStart) -> Self {
        match start {
            EventStart::Plan => Self::Start(Stage::Plan),
            EventStart::Build => Self::Start(Stage::Build),
            EventStart::Test => Self::Start(Stage::Test),
            EventStart::Review => Self::Start(Stage::Review),
            EventStart::Ship => Self::Start(Stage::Ship),
            EventStart::Waiting => Self::Wait,
        }
    }
}

/// What moves the clock.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Signal {
    /// The card is in a column. In Done, it is also no longer blocked.
    Status(TaskStatus),
    Blocked,
    Unblocked,
    /// Someone logged an event.
    Logged(Option<Effect>),
}

/// Where the task is: in the queue until work starts, in a stage, or done.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    Queue,
    Done,
    #[serde(untagged)]
    Stage(Stage),
}

/// How time passes. In Done it doesn't.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Pace {
    Queued,
    Work,
    Waiting,
}

/// Whole minutes, so the times of a task add up.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Minutes {
    pub work: i64,
    pub waiting: i64,
    /// Time after a work event without another for more than two hours.
    pub no_activity: i64,
    /// Time in the queue, which belongs to no stage.
    #[serde(skip_serializing_if = "is_zero")]
    pub queued: i64,
}

fn is_zero(minutes: &i64) -> bool {
    *minutes == 0
}

impl Minutes {
    pub(crate) fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// One thing that happened to a task, with the time until the next one.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry<T> {
    #[serde(flatten)]
    pub item: T,
    #[serde(skip_serializing_if = "Minutes::is_empty")]
    pub minutes: Minutes,
    /// When its work stops counting as work, or stopped.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub silent_at: Option<i64>,
    /// How time passes since it, for the one entry whose time still runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running: Option<Pace>,
}

/// One time in a place, with what happened there.
#[derive(Serialize)]
pub struct Visit<T> {
    pub place: Place,
    pub entries: Vec<Entry<T>>,
}

/// The time of a task in one stage.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageTime {
    pub stage: Stage,
    /// How many times the task was in the stage.
    pub visits: usize,
    pub minutes: Minutes,
}

/// Every reason a task waits. It waits while any of them holds.
#[derive(Default)]
struct Waits {
    verdict: bool,
    logged: bool,
    away: bool,
    blocked: bool,
}

/// The entry whose time runs.
struct Running {
    visit: usize,
    entry: usize,
    at: i64,
    pace: Pace,
}

struct Clock<T> {
    visits: Vec<Visit<T>>,
    waits: Waits,
    running: Option<Running>,
}

/// Sorts what happened to a task, given in order, into its visits, with the
/// time of each entry until `now`. Something without a signal, such as a new
/// file, takes no time. The first item is the task's creation.
pub(crate) fn visits<T>(
    items: impl IntoIterator<Item = (T, i64, Option<Signal>)>,
    now: i64,
) -> Vec<Visit<T>> {
    let mut clock = Clock {
        visits: Vec::new(),
        waits: Waits::default(),
        running: None,
    };
    for (item, at, signal) in items {
        clock.push(item, at, signal);
    }
    clock.stop(now);
    if let Some(Running {
        visit,
        entry,
        at,
        pace,
    }) = clock.running
    {
        let entry = &mut clock.visits[visit].entries[entry];
        entry.running = Some(pace);
        if pace == Pace::Work {
            entry.silent_at = Some(silent_at(at));
        }
    }
    clock.visits
}

/// The time in each stage the task was in.
pub(crate) fn stage_times<T>(visits: &[Visit<T>]) -> Vec<StageTime> {
    Stage::ALL
        .into_iter()
        .filter_map(|stage| {
            let mut time = StageTime {
                stage,
                visits: 0,
                minutes: Minutes::default(),
            };
            for visit in visits
                .iter()
                .filter(|visit| visit.place == Place::Stage(stage))
            {
                time.visits += 1;
                for entry in &visit.entries {
                    time.minutes.work += entry.minutes.work;
                    time.minutes.waiting += entry.minutes.waiting;
                    time.minutes.no_activity += entry.minutes.no_activity;
                }
            }
            (time.visits > 0).then_some(time)
        })
        .collect()
}

/// The minute a timestamp falls in. Times count in whole minutes, so the
/// minutes of a task's entries add up to the time between the first and last.
pub(crate) fn minute(at: i64) -> i64 {
    at.div_euclid(60)
}

fn silent_at(at: i64) -> i64 {
    at + WORK_MINUTES * 60
}

impl<T> Clock<T> {
    fn push(&mut self, item: T, at: i64, signal: Option<Signal>) {
        if let Some(signal) = signal {
            self.stop(at);
            self.apply(signal);
        }
        if self.visits.is_empty() {
            self.open(Place::Queue);
        }
        let visit = self.visits.len() - 1;
        let entries = &mut self.visits[visit].entries;
        entries.push(Entry {
            item,
            minutes: Minutes::default(),
            silent_at: None,
            running: None,
        });
        let entry = entries.len() - 1;
        if signal.is_some() {
            self.running = self.pace().map(|pace| Running {
                visit,
                entry,
                at,
                pace,
            });
        }
    }

    /// Gives the running entry its time until `at`.
    fn stop(&mut self, at: i64) {
        let Some(running) = &self.running else {
            return;
        };
        let entry = &mut self.visits[running.visit].entries[running.entry];
        let took = (minute(at) - minute(running.at)).max(0);
        match running.pace {
            Pace::Queued => entry.minutes.queued = took,
            Pace::Waiting => entry.minutes.waiting = took,
            Pace::Work => {
                entry.minutes.work = took.min(WORK_MINUTES);
                entry.minutes.no_activity = took - entry.minutes.work;
                if entry.minutes.no_activity > 0 {
                    entry.silent_at = Some(silent_at(running.at));
                }
            }
        }
    }

    fn pace(&self) -> Option<Pace> {
        let waits = &self.waits;
        match self.place() {
            Place::Done => None,
            Place::Queue => Some(Pace::Queued),
            Place::Stage(_) if waits.verdict || waits.logged || waits.away || waits.blocked => {
                Some(Pace::Waiting)
            }
            Place::Stage(_) => Some(Pace::Work),
        }
    }

    fn place(&self) -> Place {
        self.visits.last().map_or(Place::Queue, |visit| visit.place)
    }

    fn apply(&mut self, signal: Signal) {
        let place = self.place();
        match signal {
            Signal::Status(TaskStatus::Planning) => self.enter(Place::Queue, false),
            Signal::Status(TaskStatus::InProgress) => {
                self.enter(Place::Stage(Stage::Build), false);
            }
            Signal::Status(TaskStatus::InReview) => {
                self.enter(Place::Stage(Stage::Review), true);
            }
            Signal::Status(TaskStatus::Done) => {
                self.enter(Place::Done, false);
                self.waits.blocked = false;
            }
            Signal::Blocked => self.waits.blocked = true,
            Signal::Unblocked => self.waits.blocked = false,
            // Only the card starts a finished task again.
            Signal::Logged(Some(effect)) if place != Place::Done => match effect {
                Effect::Start(stage) => self.enter(Place::Stage(stage), false),
                Effect::Again(stage) => {
                    self.open(Place::Stage(stage));
                    self.enter(Place::Stage(stage), false);
                }
                Effect::Verdict(stage) => self.enter(Place::Stage(stage), true),
                Effect::Rework => {
                    self.waits.verdict = false;
                    self.waits.logged = false;
                    self.waits.away = false;
                }
                // Nobody has started a queued task, so nothing waits.
                Effect::Wait => self.waits.logged = place != Place::Queue,
                Effect::Leave => self.waits.away = place != Place::Queue,
                Effect::Resume => {
                    self.waits.logged = false;
                    self.waits.away = false;
                }
                Effect::Return => self.waits.away = false,
            },
            Signal::Logged(_) => {}
        }
    }

    /// Goes to a place, where the task may be already. That ends every wait
    /// but a block, which holds until someone lifts it.
    fn enter(&mut self, place: Place, verdict: bool) {
        if self.visits.is_empty() || self.place() != place {
            self.open(place);
        }
        self.waits = Waits {
            verdict,
            blocked: self.waits.blocked,
            ..Waits::default()
        };
    }

    fn open(&mut self, place: Place) {
        self.visits.push(Visit {
            place,
            entries: Vec::new(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `01 09:30` as Unix seconds, from the start of a month.
    fn time(text: &str) -> i64 {
        let number = |start: usize| text[start..start + 2].parse::<i64>().unwrap();
        ((number(0) * 24 + number(3)) * 60 + number(6)) * 60
    }

    /// The signal of a move, a block or a ready name.
    fn signal(name: &str) -> Signal {
        match name {
            "created" | "to Planning" => Signal::Status(TaskStatus::Planning),
            "to In Progress" => Signal::Status(TaskStatus::InProgress),
            "to In Review" => Signal::Status(TaskStatus::InReview),
            "to Done" => Signal::Status(TaskStatus::Done),
            "blocked" => Signal::Blocked,
            "unblocked" => Signal::Unblocked,
            _ => Signal::Logged(names::find(name).unwrap().effect),
        }
    }

    /// The visits of a task, such as `plan[work 1:05, waiting 0:30] done[]`.
    fn story(happened: &[(&str, &str)], now: &str) -> (String, Vec<Visit<()>>) {
        let items = happened
            .iter()
            .map(|(at, name)| ((), time(at), Some(signal(name))));
        let visits = visits(items, time(now));
        let story = visits.iter().map(|visit| {
            let sum = |part: fn(&Minutes) -> i64| -> i64 {
                visit.entries.iter().map(|entry| part(&entry.minutes)).sum()
            };
            let parts = [
                ("queued", sum(|minutes| minutes.queued)),
                ("work", sum(|minutes| minutes.work)),
                ("waiting", sum(|minutes| minutes.waiting)),
                ("silent", sum(|minutes| minutes.no_activity)),
            ];
            let parts = parts
                .into_iter()
                .filter(|(_, minutes)| *minutes > 0)
                .map(|(name, minutes)| format!("{name} {}:{:02}", minutes / 60, minutes % 60))
                .collect::<Vec<_>>();
            let place = match visit.place {
                Place::Queue => "queue",
                Place::Done => "done",
                Place::Stage(stage) => stage.as_str(),
            };
            format!("{place}[{}]", parts.join(", "))
        });
        (story.collect::<Vec<_>>().join(" "), visits)
    }

    #[test]
    fn each_event_lasts_until_the_next_and_counts_for_its_stage() {
        type Case<'a> = (&'a str, &'a [(&'a str, &'a str)], &'a str, &'a str);
        let cases: &[Case<'_>] = &[
            (
                "a card nobody started stays in the queue, blocked or not",
                &[
                    ("01 09:00", "created"),
                    ("01 09:30", "Waiting for access"),
                    ("01 10:00", "blocked"),
                    ("03 10:00", "unblocked"),
                    ("15 10:00", "to In Progress"),
                ],
                "15 10:30",
                "queue[queued 337:00] build[work 0:30]",
            ),
            (
                "a card in review waits, and a block over it changes nothing",
                &[
                    ("01 09:00", "created"),
                    ("01 10:00", "to In Progress"),
                    ("01 12:00", "to In Review"),
                    ("02 12:00", "blocked"),
                    ("03 12:00", "unblocked"),
                    ("05 12:00", "to Done"),
                ],
                "05 12:00",
                "queue[queued 1:00] build[work 2:00] review[waiting 96:00] done[]",
            ),
            (
                "a block holds through a move",
                &[
                    ("01 09:00", "created"),
                    ("01 09:00", "Plan started"),
                    ("01 10:00", "blocked"),
                    ("01 11:00", "to In Progress"),
                    ("03 11:00", "unblocked"),
                    ("03 12:00", "to In Review"),
                ],
                "03 12:00",
                "queue[] plan[work 1:00, waiting 1:00] build[work 1:00, waiting 48:00] review[]",
            ),
            (
                "a plan sent back starts a new round",
                &[
                    ("01 09:00", "created"),
                    ("01 09:00", "Plan started"),
                    ("01 10:00", "Plan ready"),
                    ("01 11:00", "Plan changes requested"),
                    ("01 12:30", "Commit pushed"),
                    ("01 14:00", "Plan ready"),
                    ("01 14:30", "Plan approved"),
                    ("01 14:31", "to In Progress"),
                ],
                "01 15:31",
                "queue[] plan[work 1:00, waiting 1:00] plan[work 3:00, waiting 0:31] build[work 1:00]",
            ),
            (
                "a new session doesn't answer for a plan that waits",
                &[
                    ("01 17:00", "created"),
                    ("01 17:00", "Plan started"),
                    ("01 18:00", "Plan ready"),
                    ("01 18:05", "Session ended"),
                    ("02 09:00", "Session started"),
                    ("02 15:00", "Plan approved"),
                    ("02 15:00", "to In Progress"),
                ],
                "02 15:10",
                "queue[] plan[work 1:00, waiting 21:00] build[work 0:10]",
            ),
            (
                "nor for an open question",
                &[
                    ("01 09:00", "created"),
                    ("01 09:00", "Plan started"),
                    ("01 10:00", "Question asked"),
                    ("01 10:05", "Session ended"),
                    ("02 09:00", "Session started"),
                    ("02 10:00", "Question answered"),
                ],
                "02 10:30",
                "queue[] plan[work 1:30, waiting 24:00]",
            ),
            (
                "it only ends the time without a session",
                &[
                    ("01 09:00", "created"),
                    ("01 09:00", "Build started"),
                    ("01 10:00", "Session ended"),
                    ("02 09:00", "Session started"),
                ],
                "02 09:30",
                "queue[] build[work 1:30, waiting 23:00]",
            ),
            (
                "an answer means that work goes on, also without a new session",
                &[
                    ("01 09:00", "created"),
                    ("01 09:00", "Build started"),
                    ("01 10:00", "Question asked"),
                    ("01 10:05", "Session ended"),
                    ("02 09:00", "Question answered"),
                ],
                "02 09:30",
                "queue[] build[work 1:30, waiting 23:00]",
            ),
            (
                "an answer doesn't end the wait for a review",
                &[
                    ("01 09:00", "created"),
                    ("01 09:00", "to In Progress"),
                    ("01 10:00", "to In Review"),
                    ("01 11:00", "Question asked"),
                    ("01 12:00", "Question answered"),
                    ("01 20:00", "to Done"),
                ],
                "01 20:00",
                "queue[] build[work 1:00] review[waiting 10:00] done[]",
            ),
            (
                "after two hours without an event, nobody knows",
                &[
                    ("01 17:00", "created"),
                    ("01 17:00", "to In Progress"),
                    ("01 17:30", "Commit pushed"),
                    ("02 09:00", "Commit pushed"),
                ],
                "02 09:00",
                "queue[] build[work 2:30, silent 13:30]",
            ),
            (
                "also while the time still runs",
                &[("01 10:00", "created"), ("01 10:00", "to In Progress")],
                "01 15:00",
                "queue[] build[work 2:00, silent 3:00]",
            ),
            (
                "a result waits in Review, whatever stage it came from",
                &[
                    ("01 09:00", "created"),
                    ("01 09:00", "to In Progress"),
                    ("01 10:00", "to In Review"),
                    ("01 12:00", "Changes requested"),
                    ("01 12:05", "Fix started"),
                    ("01 13:00", "Tests started"),
                    ("01 13:20", "Result ready"),
                    ("02 06:30", "Result approved"),
                    ("02 06:30", "Merged"),
                    ("02 06:40", "to Done"),
                ],
                "02 06:40",
                "queue[] build[work 1:00] review[work 0:05, waiting 2:00] build[work 0:55] \
                 test[work 0:20] review[waiting 17:10] ship[work 0:10] done[]",
            ),
            (
                "a finished task stands still until its card moves, without its block",
                &[
                    ("01 09:00", "created"),
                    ("01 09:00", "to In Progress"),
                    ("01 10:00", "blocked"),
                    ("01 12:00", "to Done"),
                    ("01 13:00", "Deploy started"),
                    ("05 09:00", "to In Progress"),
                ],
                "05 09:10",
                "queue[] build[work 1:00, waiting 2:00] done[] build[work 0:10]",
            ),
            (
                "a card moved back to Planning waits in the queue again",
                &[
                    ("01 09:00", "created"),
                    ("01 10:00", "to In Progress"),
                    ("01 11:00", "to Planning"),
                    ("02 11:00", "to In Progress"),
                ],
                "02 12:00",
                "queue[queued 1:00] build[work 1:00] queue[queued 24:00] build[work 1:00]",
            ),
            (
                "an old version could create a task in progress",
                &[("01 09:00", "to In Progress")],
                "01 09:30",
                "build[work 0:30]",
            ),
        ];
        for (rule, happened, now, expected) in cases {
            assert_eq!(story(happened, now).0, *expected, "{rule}");
        }
    }

    #[test]
    fn stage_times_add_up_every_visit() {
        let (_, visits) = story(
            &[
                ("01 09:00", "created"),
                ("01 09:00", "Build started"),
                ("01 09:01", "Tests started"),
                ("01 09:03", "Build started"),
                ("01 09:04", "Tests started"),
                ("01 09:06", "Result ready"),
            ],
            "01 12:06",
        );
        let time = |stage, visits, work, waiting| StageTime {
            stage,
            visits,
            minutes: Minutes {
                work,
                waiting,
                ..Minutes::default()
            },
        };
        assert_eq!(
            stage_times(&visits),
            [
                time(Stage::Build, 2, 2, 0),
                time(Stage::Test, 2, 4, 0),
                time(Stage::Review, 1, 0, 180),
            ]
        );
    }

    #[test]
    fn the_last_event_says_how_its_time_goes_on() {
        let ends = |last, now| {
            let (_, visits) = story(&[("01 09:00", "created"), ("01 10:00", last)], now);
            let entry = visits.last().unwrap().entries.last().unwrap();
            (entry.running, entry.silent_at)
        };
        let silent_at = Some(time("01 12:00"));
        for (last, now, expected) in [
            ("to In Progress", "01 10:20", (Some(Pace::Work), silent_at)),
            ("to In Progress", "01 15:00", (Some(Pace::Work), silent_at)),
            ("to In Review", "01 15:00", (Some(Pace::Waiting), None)),
            ("blocked", "01 15:00", (Some(Pace::Queued), None)),
            ("to Done", "01 15:00", (None, None)),
        ] {
            assert_eq!(ends(last, now), expected, "{last}");
        }
    }
}
