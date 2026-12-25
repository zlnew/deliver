//! The steps of a project, checked before they are saved. Pure: it knows
//! no agent, no tool and no command. A step can only name a script.
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// Where every flow ends. It is never a step: a flow cannot define it,
/// skip it or replace it.
pub const DECIDE: &str = "decide";
/// Hands the question to a person. It is not an end.
pub const PERSON: &str = "person";
/// Names a flow cannot use for its own steps. `end` is kept free.
const RESERVED: [&str; 3] = [DECIDE, PERSON, "end"];

pub const DEFAULT_TRIES: u32 = 3;
const MAX_STEPS: usize = 40;
const MAX_FLAGS: usize = 40;
const MAX_ANSWERS: usize = 10;
const MAX_TEXT: usize = 2000;

/// Why a flow is refused. Every reason except `Shape` names a step or flag.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    /// Not the documented fields, or a value outside its limits.
    Shape,
    /// Not lower-case letters, digits and dashes, or a reserved name. A
    /// command line in `run` ends here.
    Name,
    /// It points to a step, an answer or a flag that is not there.
    Unknown,
    /// No way leads to this step.
    Unreachable,
    /// No way leads from this step to the decision.
    DeadEnd,
    /// This step proves, looks for flags or decides before there is work.
    NoWork,
    /// The decision, or a step only for flagged work, can come before
    /// anybody looked for flags in the newest work.
    NobodyLooked,
}

impl Reason {
    pub const fn code(self) -> &'static str {
        match self {
            Self::Shape => "SHAPE",
            Self::Name => "NAME",
            Self::Unknown => "UNKNOWN",
            Self::Unreachable => "UNREACHABLE",
            Self::DeadEnd => "DEAD_END",
            Self::NoWork => "NO_WORK",
            Self::NobodyLooked => "NOBODY_LOOKED",
        }
    }
    /// The closed list, for clients that pass a refusal on.
    pub fn is_code(code: &str) -> bool {
        [
            Self::Shape,
            Self::Name,
            Self::Unknown,
            Self::Unreachable,
            Self::DeadEnd,
            Self::NoWork,
            Self::NobodyLooked,
        ]
        .iter()
        .any(|r| r.code() == code)
    }
}

/// `at` is a valid name, or absent when the name itself is the problem.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlowError {
    pub reason: Reason,
    pub at: Option<String>,
}

fn refuse(reason: Reason, at: &str) -> FlowError {
    FlowError {
        reason,
        at: is_name(at).then(|| at.to_owned()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Makes {
    #[serde(rename = "artifact")]
    Artifact,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum When {
    #[serde(rename = "flagged")]
    Flagged,
}

/// What a step can prove. A score and a sign-off need more than an answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize)]
pub enum Proves {
    #[serde(rename = "SPEC")]
    Spec,
    #[serde(rename = "DETERMINISTIC")]
    Deterministic,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Step {
    /// Text for an agent. Exactly one of `do` and `run`.
    #[serde(rename = "do")]
    pub text: Option<String>,
    /// The name of a script, never a command.
    pub run: Option<String>,
    pub minutes: u32,
    pub tries: Option<u32>,
    pub makes: Option<Makes>,
    /// This step has to say what it flags, also when that is nothing.
    #[serde(default)]
    pub flags: bool,
    /// Take this step only for flagged work; otherwise go on at `else`.
    pub when: Option<When>,
    #[serde(rename = "else")]
    pub otherwise: Option<String>,
    /// Whoever took one of these steps cannot take this one.
    #[serde(default)]
    pub not: BTreeSet<String>,
    #[serde(default)]
    pub proves: BTreeSet<Proves>,
    /// The answer that counts as PASS. Any other answer is a FAIL.
    pub good: Option<String>,
    /// Answer to the next step.
    pub next: BTreeMap<String, String>,
}

impl Step {
    pub fn tries(&self) -> u32 {
        self.tries.unwrap_or(DEFAULT_TRIES)
    }
    fn targets(&self) -> impl Iterator<Item = &String> {
        self.next.values().chain(&self.otherwise)
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Flag {
    /// One sentence for the owner.
    pub means: String,
    pub ask: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Flow {
    pub start: String,
    pub steps: BTreeMap<String, Step>,
    #[serde(default)]
    pub flags: BTreeMap<String, Flag>,
}

pub fn is_name(s: &str) -> bool {
    s.len() <= 40
        && s.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn is_text(s: &str) -> bool {
    !s.trim().is_empty() && s.chars().count() <= MAX_TEXT
}

impl Flow {
    /// The only way to get a flow from outside.
    pub fn parse(body: &Value) -> Result<Self, FlowError> {
        const SHAPE: FlowError = FlowError {
            reason: Reason::Shape,
            at: None,
        };
        // Serde also reads structs from arrays; the format is objects only.
        if !body.is_object() {
            return Err(SHAPE);
        }
        let objects = |key: &str| {
            body.get(key).is_none_or(|v| {
                v.as_object()
                    .is_some_and(|m| m.values().all(Value::is_object))
            })
        };
        if !objects("steps") || !objects("flags") {
            return Err(SHAPE);
        }
        let flow = Self::deserialize(body).map_err(|_| SHAPE)?;
        if flow.steps.len() > MAX_STEPS || flow.flags.len() > MAX_FLAGS {
            return Err(SHAPE);
        }
        flow.check_names()?;
        flow.check_ways()?;
        flow.check_order()?;
        Ok(flow)
    }

    fn check_names(&self) -> Result<(), FlowError> {
        for (name, flag) in &self.flags {
            if !is_name(name) {
                return Err(refuse(Reason::Name, name));
            }
            if !is_text(&flag.means) {
                return Err(refuse(Reason::Shape, name));
            }
        }
        for (name, step) in &self.steps {
            let names = step.next.keys().chain(&step.run);
            if !is_name(name)
                || RESERVED.contains(&name.as_str())
                || !names.into_iter().all(|n| is_name(n))
            {
                return Err(refuse(Reason::Name, name));
            }
            let shape = step.text.is_some() != step.run.is_some()
                && step.text.as_deref().is_none_or(is_text)
                && (1..=1440).contains(&step.minutes)
                && (1..=20).contains(&step.tries())
                && (1..=MAX_ANSWERS).contains(&step.next.len())
                && step.when.is_some() == step.otherwise.is_some()
                && step.proves.is_empty() == step.good.is_none();
            if !shape {
                return Err(refuse(Reason::Shape, name));
            }
            let step_exists = |n: &String| self.steps.contains_key(n);
            let known = step
                .next
                .values()
                .all(|n| n == DECIDE || n == PERSON || step_exists(n))
                && step.otherwise.iter().all(|n| n == DECIDE || step_exists(n))
                && step.not.iter().all(|n| n != name && step_exists(n))
                && step.good.iter().all(|a| step.next.contains_key(a));
            if !known {
                return Err(refuse(Reason::Unknown, name));
            }
        }
        if !self.steps.contains_key(&self.start) {
            return Err(refuse(Reason::Unknown, &self.start));
        }
        // To look for flags, there must be names to answer with.
        match self.steps.iter().find(|(_, s)| s.flags) {
            Some((name, _)) if self.flags.is_empty() => Err(refuse(Reason::Unknown, name)),
            _ => Ok(()),
        }
    }

    /// Every step can be reached, and leads to the decision.
    fn check_ways(&self) -> Result<(), FlowError> {
        let mut seen = BTreeSet::from([self.start.as_str()]);
        let mut todo = vec![self.start.as_str()];
        while let Some(at) = todo.pop() {
            for next in self.steps.get(at).into_iter().flat_map(Step::targets) {
                if seen.insert(next) {
                    todo.push(next);
                }
            }
        }
        if let Some(name) = self.steps.keys().find(|n| !seen.contains(n.as_str())) {
            return Err(refuse(Reason::Unreachable, name));
        }
        // Skipped steps that point to each other would go round for ever.
        for (name, mut step) in &self.steps {
            for _ in 0..=self.steps.len() {
                match step.otherwise.as_ref().and_then(|n| self.steps.get(n)) {
                    Some(next) if std::ptr::eq(next, &self.steps[name]) => {
                        return Err(refuse(Reason::DeadEnd, name));
                    }
                    Some(next) => step = next,
                    None => break,
                }
            }
        }
        let mut ends = BTreeSet::from([DECIDE]);
        loop {
            let before = ends.len();
            for (name, step) in &self.steps {
                if step.next.values().any(|n| ends.contains(n.as_str())) {
                    ends.insert(name);
                }
            }
            if ends.len() == before {
                break;
            }
        }
        match self.steps.keys().find(|n| !ends.contains(n.as_str())) {
            Some(name) => Err(refuse(Reason::DeadEnd, name)),
            None => Ok(()),
        }
    }

    /// Walk every order the answers allow, with what is known on the way:
    /// is there work, and did somebody look for flags in exactly that work?
    fn check_order(&self) -> Result<(), FlowError> {
        let first = (self.start.as_str(), false, false);
        let mut seen = BTreeSet::from([first]);
        let mut todo = vec![(first, self.start.as_str())];
        while let Some(((at, work, looked), from)) = todo.pop() {
            let Some(step) = self.steps.get(at) else {
                if at == DECIDE && !work {
                    return Err(refuse(Reason::NoWork, from));
                }
                if at == DECIDE && !looked && !self.flags.is_empty() {
                    return Err(refuse(Reason::NobodyLooked, from));
                }
                continue;
            };
            let makes = step.makes.is_some();
            if (step.flags || !step.proves.is_empty()) && !work && !makes {
                return Err(refuse(Reason::NoWork, at));
            }
            if step.when.is_some() && !looked {
                return Err(refuse(Reason::NobodyLooked, at));
            }
            let after = (work || makes, step.flags || (looked && !makes));
            let answers = step.next.values().map(|n| (n.as_str(), after.0, after.1));
            let skipped = step.otherwise.iter().map(|n| (n.as_str(), work, looked));
            for state in answers.chain(skipped) {
                if seen.insert(state) {
                    todo.push((state, at));
                }
            }
        }
        Ok(())
    }
}

impl Step {
    /// A retry and a request for help produce neither work nor proof.
    pub fn outcome<'a>(&'a self, name: &str, answer: &str) -> Option<(&'a str, bool)> {
        let target = self.next.get(answer)?;
        Some((target, target != name && target != PERSON))
    }

    pub fn can_run(&self, can: &[&str]) -> bool {
        self.run.as_deref().is_none_or(|run| can.contains(&run))
    }

    pub fn proves_kind(&self, kind: crate::types::CriterionKind) -> bool {
        use crate::types::CriterionKind;
        match kind {
            CriterionKind::Spec => self.proves.contains(&Proves::Spec),
            CriterionKind::Deterministic => self.proves.contains(&Proves::Deterministic),
            _ => false,
        }
    }
}

#[derive(Default)]
pub struct Participation {
    pub worker: bool,
    pub excluded: bool,
}

impl Flow {
    /// Newest first. Even abandoned work can remain in the artifact.
    pub fn participation<'a>(
        &self,
        step: &Step,
        history: impl Iterator<Item = (&'a str, bool, Option<&'a str>)>,
    ) -> Participation {
        let mut result = Participation::default();
        let mut current = true;
        for (name, mine, answer) in history {
            let prior = &self.steps[name];
            let makes = prior.makes.is_some();
            let real = answer.filter(|a| !a.starts_with(':'));
            if mine {
                result.worker |= makes;
                result.excluded |=
                    step.not.contains(name) && (makes || (current && real.is_some()));
            }
            if makes
                && real
                    .and_then(|a| prior.outcome(name, a))
                    .is_some_and(|(_, produced)| produced)
            {
                current = false;
            }
        }
        result
    }
}

/// A report interpreted against the task's pinned flow.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ReportedFlag {
    pub name: String,
    pub because: Vec<String>,
    pub means: String,
    pub ask: bool,
}

impl Flow {
    pub fn report(&self, raw: &Value) -> Option<Vec<ReportedFlag>> {
        let mut seen = BTreeSet::new();
        raw.as_array()?
            .iter()
            .map(|entry| {
                let name = entry.get("name")?.as_str()?;
                let flag = self.flags.get(name)?;
                let because = entry.get("because")?.as_array()?;
                if entry.as_object()?.len() != 2
                    || !seen.insert(name)
                    || !(1..=20).contains(&because.len())
                {
                    return None;
                }
                let because = because
                    .iter()
                    .map(|v| {
                        v.as_str()
                            .filter(|s| !s.trim().is_empty() && s.chars().count() <= 300)
                            .map(str::to_owned)
                    })
                    .collect::<Option<_>>()?;
                Some(ReportedFlag {
                    name: name.into(),
                    because,
                    means: flag.means.clone(),
                    ask: flag.ask,
                })
            })
            .collect()
    }
}
