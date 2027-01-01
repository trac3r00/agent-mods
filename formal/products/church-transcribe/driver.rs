use std::collections::VecDeque;
use std::path::Path;
use std::{env, fs};

use crate::backlog::Backlog;
use ct_core::live::{CHUNK_MS, CHUNK_SAMPLES, WAV_HEADER, wav_header};

/// Chunk numbers in the recording on disk. Its header must describe exactly what follows.
fn on_disk(path: &Path) -> Option<Vec<usize>> {
    let bytes = fs::read(path).ok()?;
    let sound = &bytes[WAV_HEADER..];
    assert_eq!(bytes[..WAV_HEADER], wav_header(u32::try_from(sound.len()).unwrap()), "header");
    assert_eq!(sound.len() % (CHUNK_SAMPLES * 2), 0, "whole chunks");
    let number = |chunk: &[u8]| {
        assert!(chunk.chunks(2).all(|s| s == &chunk[..2]), "mixed chunk");
        usize::from(u16::from_le_bytes([chunk[0], chunk[1]]))
    };
    Some(sound.chunks(CHUNK_SAMPLES * 2).map(number).collect())
}

fn play(actions: &str, path: &Path) {
    let mut backlog = Backlog::new(path.to_owned());
    let mut line: VecDeque<usize> = VecDeque::new();
    let mut host: Vec<usize> = Vec::new();
    let (mut captured, mut arrived, mut told, mut online, mut lines, mut owed) = (0, 0, 0, true, 1, 0);
    for action in actions.split(',') {
        match action {
            "capture" => if captured < 3 {
                captured += 1;
                backlog.push(vec![captured as i16; CHUNK_SAMPLES]);
            },
            "send" => if online && let Some(sound) = backlog.unsent() {
                line.push_back(usize::from(u16::from_le_bytes([sound[0], sound[1]])));
                backlog.mark_sent();
            },
            "hostSave" => if let Some(chunk) = line.pop_front() {
                arrived += 1;
                host.push(chunk);
            },
            "confirm" => if arrived > told {
                told = arrived;
                backlog.confirm(arrived * CHUNK_SAMPLES);
            },
            "disconnect" => if online {
                (online, arrived, told) = (false, 0, 0);
                line.clear();
                backlog.disconnected();
            },
            "reconnect" => if !online && lines < 3 {
                (online, owed) = (true, captured);
                lines += 1;
                backlog.connected();
            },
            other => panic!("unknown step {other}"),
        }
        let mut broken = Vec::new();
        let waiting = backlog.waiting_ms() as usize / CHUNK_MS as usize;
        let forgotten = captured - waiting;
        let disk = on_disk(path);
        assert_eq!(disk.is_some(), backlog.file().is_some(), "the app names a file that is not there");
        if (!online || forgotten < owed) && !disk.as_ref().is_some_and(|d| (forgotten + 1..=captured).all(|n| d.contains(&n))) {
            broken.push("undeliveredSoundIsOnDisk");
        }
        if !(1..=forgotten).all(|n| host.contains(&n)) {
            broken.push("forgottenSoundWasDelivered");
        }
        let (count, first) = disk.as_ref().map_or((0, 0), |d| (d.len(), d.first().copied().unwrap_or(0)));
        println!(
            "captured={captured},waiting={waiting},sent={},delivered={},fileOpen={},onDisk={count},firstOnDisk={first}\t{}",
            backlog.unconfirmed(), host.iter().max().unwrap_or(&0), disk.is_some(), broken.join(","),
        );
    }
}

pub fn main() {
    let schedules = fs::read_to_string(env::args().nth(1).expect("schedule file")).expect("read schedules");
    let recording = env::temp_dir().join("unsent").join("Sunday.wav");
    for actions in schedules.lines() {
        play(actions, &recording);
        if recording.exists() {
            fs::remove_file(&recording).expect("start the next schedule without a recording");
        }
    }
}
