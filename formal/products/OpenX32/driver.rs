use std::time::{Duration, Instant};
use std::{env, fs};

use crate::confirm::{Confirm, Heard};
use crate::{Value, json};

const MUTE: &str = "/ch/01/mix/on";
const LONGEST_STEP: Duration = Duration::from_millis(300);

#[derive(Clone, Copy, PartialEq)]
enum Question {
    None,
    Asked,
    Replied(i64),
}

/// The console screen and the mixer around the product's `Confirm`, wired as `Mixer::on_packet` and `Mixer::verify` do.
struct Desk {
    confirm: Confirm,
    now: Instant,
    mixer: i64,
    shown: i64,
    question: Question,
    open: bool,
    missed: bool,
    resends: usize,
}

impl Desk {
    fn press(&mut self, arrives: bool) {
        let want = 1 - self.shown;
        self.confirm.sent(MUTE, Some(&json!(self.shown)), &json!(want), self.now);
        self.shown = want;
        if arrives {
            self.mixer = want;
        }
        (self.missed, self.resends) = (false, 0);
    }

    fn hear(&mut self, value: i64) {
        let answered = std::mem::take(&mut self.open);
        if self.confirm.heard(MUTE, None, &json!(value), self.now, answered, false) != Heard::Wait {
            self.shown = value;
        }
    }

    fn wait(&mut self, resend_arrives: bool) {
        if self.question != Question::None {
            return;
        }
        self.now += LONGEST_STEP;
        let due = self.confirm.due(self.now, true, 24);
        let value = |change: &(String, Value)| change.1.as_i64().expect("a mute is 0 or 1");
        for change in &due.resend {
            self.resends += 1;
            if resend_arrives {
                self.mixer = value(change);
            }
        }
        for change in due.lost.iter().chain(&due.accept) {
            self.shown = value(change);
        }
        self.missed |= !due.lost.is_empty();
        if !due.ask.is_empty() {
            (self.question, self.open) = (Question::Asked, true);
        }
        assert!(due.silent.is_empty(), "the mixer always answers here");
    }

    fn step(&mut self, action: &str) {
        match (action, self.question) {
            ("pressArrives", _) => self.press(true),
            ("pressIsLost", _) => self.press(false),
            ("deskTurns", Question::None | Question::Asked) => {
                self.mixer = 1 - self.mixer;
                self.hear(self.mixer);
            }
            ("mixerReplies", Question::Asked) => self.question = Question::Replied(self.mixer),
            ("replyArrives", Question::Replied(value)) => {
                self.question = Question::None;
                self.hear(value);
            }
            ("waitResendArrives", _) => self.wait(true),
            ("waitResendIsLost", _) => self.wait(false),
            ("deskTurns" | "mixerReplies" | "replyArrives", _) => {}
            _ => panic!("unknown step {action}"),
        }
    }
}

fn play(actions: &str) -> String {
    let mut desk = Desk {
        confirm: Confirm::default(), now: Instant::now(), mixer: 0, shown: 0,
        question: Question::None, open: false, missed: false, resends: 0,
    };
    let mut broken = Vec::new();
    for action in actions.split(',') {
        desk.step(action);
        if !desk.confirm.holds(MUTE) && desk.question == Question::None && desk.shown != desk.mixer {
            broken.push("settledScreenMatchesMixer");
        }
        if desk.resends > 2 {
            broken.push("resendsAreBounded");
        }
    }
    broken.dedup();
    let question = match desk.question {
        Question::None => "none",
        Question::Asked => "asked",
        Question::Replied(_) => "replied",
    };
    format!("mixer={},shown={},question={question},missed={}\t{}", desk.mixer, desk.shown, desk.missed, broken.join(","))
}

pub fn main() {
    let schedules = fs::read_to_string(env::args().nth(1).expect("schedule file")).expect("read schedules");
    for actions in schedules.lines() {
        println!("{}", play(actions));
    }
}
