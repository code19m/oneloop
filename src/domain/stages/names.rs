//! The ready names of logged events, in the groups and the order that the
//! form lists them in, with what each one does to a task's clock.
use serde::Serialize;

use super::{Effect, EventStart, Stage};

pub(crate) struct ReadyName {
    pub name: &'static str,
    /// None marks a moment.
    pub effect: Option<Effect>,
    /// Something failed, which the page marks red.
    pub failed: bool,
}

const fn event(name: &'static str, effect: Effect) -> ReadyName {
    ReadyName {
        name,
        effect: Some(effect),
        failed: false,
    }
}

const fn moment(name: &'static str) -> ReadyName {
    ReadyName {
        name,
        effect: None,
        failed: false,
    }
}

const fn failure(name: &'static str) -> ReadyName {
    ReadyName {
        name,
        effect: None,
        failed: true,
    }
}

const GROUPS: [(&str, &[ReadyName]); 7] = [
    (
        "Plan",
        &[
            event("Plan started", Effect::Start(Stage::Plan)),
            event("Question asked", Effect::Wait),
            event("Question answered", Effect::Resume),
            event("Plan ready", Effect::Verdict(Stage::Plan)),
            moment("Plan approved"),
            event("Plan changes requested", Effect::Again(Stage::Plan)),
        ],
    ),
    (
        "Build",
        &[
            event("Build started", Effect::Start(Stage::Build)),
            event("Fix started", Effect::Start(Stage::Build)),
            moment("Commit pushed"),
            moment("Pull request opened"),
            moment("Pull request updated"),
            moment("Problem found"),
            moment("Scope changed"),
        ],
    ),
    (
        "Test",
        &[
            event("Tests started", Effect::Start(Stage::Test)),
            moment("Tests passed"),
            failure("Tests failed"),
            event("CI started", Effect::Start(Stage::Test)),
            moment("CI passed"),
            failure("CI failed"),
            event("Manual check started", Effect::Start(Stage::Test)),
            moment("Bug found"),
        ],
    ),
    (
        "Review",
        &[
            event("Review started", Effect::Start(Stage::Review)),
            moment("Review passed"),
            moment("Issue found"),
            event("Changes requested", Effect::Rework),
            event("Result ready", Effect::Verdict(Stage::Review)),
            moment("Result approved"),
        ],
    ),
    (
        "Ship",
        &[
            event("Merged", Effect::Start(Stage::Ship)),
            event("Release started", Effect::Start(Stage::Ship)),
            moment("Released"),
            event("Deploy started", Effect::Start(Stage::Ship)),
            moment("Deployed"),
            failure("Deploy failed"),
            moment("Live check passed"),
            failure("Rolled back"),
        ],
    ),
    (
        "Waiting",
        &[
            event("Waiting for a person", Effect::Wait),
            event("Waiting for a task", Effect::Wait),
            event("Waiting for access", Effect::Wait),
            event("Usage limit reached", Effect::Wait),
            event("Paused", Effect::Wait),
            event("Resumed", Effect::Resume),
        ],
    ),
    (
        "Session",
        &[
            event("Session started", Effect::Return),
            event("Session ended", Effect::Leave),
            moment("Handed over"),
            moment("Subagents started"),
            failure("Command failed"),
            moment("Retried"),
        ],
    ),
];

fn all() -> impl Iterator<Item = &'static ReadyName> {
    GROUPS.iter().flat_map(|(_, names)| *names)
}

/// The ready name that `name` spells, in any letter case.
pub(crate) fn find(name: &str) -> Option<&'static ReadyName> {
    all().find(|ready| ready.name.eq_ignore_ascii_case(name))
}

/// The ready names under one title.
#[derive(Serialize)]
pub struct NameGroup {
    title: &'static str,
    names: Vec<NameView>,
}

#[derive(Serialize)]
struct NameView {
    name: &'static str,
    /// What it does, such as `Starts Build`; none marks a moment.
    #[serde(skip_serializing_if = "Option::is_none")]
    effect: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    starts: Option<EventStart>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    failed: bool,
}

/// The ready names as the form lists them.
pub fn event_names() -> Vec<NameGroup> {
    GROUPS
        .iter()
        .map(|(title, names)| NameGroup {
            title,
            names: names
                .iter()
                .map(|ready| NameView {
                    name: ready.name,
                    effect: ready.effect.map(Effect::phrase),
                    starts: ready.effect.and_then(Effect::starts),
                    failed: ready.failed,
                })
                .collect(),
        })
        .collect()
}

/// The ready names by what they do, for the schema that agents read.
pub(crate) fn described() -> String {
    let mut effects: Vec<(String, Vec<&str>)> = Vec::new();
    for ready in all() {
        let effect = ready
            .effect
            .map_or_else(|| "Marks a moment".to_owned(), Effect::phrase);
        match effects.iter_mut().find(|(known, _)| *known == effect) {
            Some((_, names)) => names.push(ready.name),
            None => effects.push((effect, vec![ready.name])),
        }
    }
    effects
        .iter()
        .map(|(effect, names)| format!("{effect}: {}.", names.join(", ")))
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ready_names_are_unique_and_their_effects_are_stored_as_they_are() {
        let mut seen = std::collections::HashSet::new();
        for ready in all() {
            assert!(seen.insert(ready.name.to_lowercase()), "{}", ready.name);
            assert_eq!(
                find(&ready.name.to_uppercase()).map(|found| found.name),
                Some(ready.name)
            );
            if let Some(effect) = ready.effect {
                assert_eq!(Effect::from_code(&effect.code()), Some(effect));
            }
        }
    }
}
