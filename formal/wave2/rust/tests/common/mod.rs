use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const LIMIT: Duration = Duration::from_secs(10);

pub struct Case {
    pub fault: Option<String>,
    pub actions: Vec<String>,
    pub expect: String,
}

/// Every case for the model: all transitions when WAVE2_CASES names a file, else the checked-in counterexamples.
pub fn cases(model: &str) -> Vec<Case> {
    let path = env::var_os("WAVE2_CASES")
        .map_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../counterexamples.tsv"), PathBuf::from);
    let text = fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    let cases: Vec<Case> = text
        .lines()
        .filter_map(|line| {
            let [name, fault, actions, expect] = line.split('\t').collect::<Vec<_>>()[..] else {
                panic!("malformed case: {line}");
            };
            (name == model).then(|| Case {
                fault: (fault != "-").then(|| fault.to_owned()),
                actions: actions.split(',').map(str::to_owned).collect(),
                expect: expect.to_owned(),
            })
        })
        .collect();
    assert!(!cases.is_empty(), "no cases for {model} in {}", path.display());
    cases
}

/// Steps of a live violation of this model from the unified-TLA runner, or the fixed schedule.
pub fn schedule(model: &str, fixed: &[&str]) -> Vec<String> {
    let suffix = format!("{model}.tla.ts");
    let steps: Vec<String> = env::var("UNIFIED_TLA_STEPS")
        .unwrap_or_default()
        .lines()
        .filter_map(|line| line.split_once('\t'))
        .filter(|(path, _)| Path::new(path).file_name().is_some_and(|name| *name == *suffix))
        .map(|(_, step)| step.to_owned())
        .collect();
    if steps.is_empty() { fixed.iter().map(|step| (*step).to_owned()).collect() } else { steps }
}

pub fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread().enable_all().build().expect("build runtime")
}

/// Runs every case through `play`, which returns the observed state and the properties it breaks.
pub fn check<F: Copy>(model: &str, fault: impl Fn(&str) -> F, play: impl Fn(Option<F>, &[String]) -> (String, Vec<&'static str>)) {
    let cases = cases(model);
    for case in &cases {
        let context = format!("{model} fault={:?} {}", case.fault, case.actions.join(" > "));
        let (state, broken) = play(case.fault.as_deref().map(&fault), &case.actions);
        assert_eq!(state, case.expect, "{context}");
        assert_eq!(broken.is_empty(), case.fault.is_none(), "{context} broke {broken:?}");
    }
    println!("{model}: {} cases", cases.len());
}
