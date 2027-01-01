mod common;

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::{env, fs};

use common::{LIMIT, check, runtime, schedule};
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream, duplex};
use tokio::sync::mpsc;
use tokio::time::timeout;
use wave2_contracts::stream::{Backlog, Fault, Host, deliver, saved_records};

/// A new directory that is removed when the test ends, also after a panic.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let name = format!("wave2-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
        let path = env::temp_dir().join(name);
        fs::create_dir(&path).expect("create scratch directory");
        Self(path)
    }

    fn join(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

async fn fresh_cooperative_budget() {
    tokio::task::yield_now().await;
}

/// The result when bytes are already there, else nothing. Whole frames are written at once, so none is cut.
async fn now<T>(work: impl Future<Output = T>) -> Option<T> {
    tokio::select! {
        biased;
        value = work => Some(value),
        () = std::future::ready(()) => None,
    }
}

async fn play(fault: Option<Fault>, actions: &[String]) -> (String, Vec<&'static str>) {
    let scratch = Scratch::new();
    let (kept, saved) = (scratch.join("kept"), scratch.join("saved"));
    let mut backlog = Backlog::new(kept.clone(), fault);
    let mut host = Host::new(&saved, fault).expect("open host file");
    let mut line: Option<(DuplexStream, DuplexStream)> = Some(duplex(64));
    let mut lines = 1;
    let mut arrived = 0;
    for action in actions {
        fresh_cooperative_budget().await;
        match action.as_str() {
            "capture" => if backlog.captured() < 2 { backlog.capture(b'a' + backlog.captured() as u8) },
            "keepLocally" => backlog.keep().expect("write the local file"),
            "stop" => backlog.stop(),
            "send" => {
                if let (Some(frame), Some((client, _))) = (backlog.unsent(), &mut line) {
                    client.write_all(&frame).await.expect("line is open");
                    backlog.mark_sent();
                }
            }
            "hostSave" => {
                if let Some((_, server)) = &mut line
                    && let Some(number) = now(host.save_next(server)).await
                {
                    arrived = number.expect("save the chunk");
                }
            }
            "acknowledge" => {
                if let Some((client, server)) = &mut line && arrived > 0 {
                    server.write_u32(arrived).await.expect("line is open");
                    backlog.confirm(now(client.read_u32()).await.expect("already written").expect("line is open"));
                }
            }
            "disconnect" => if !backlog.done() && line.take().is_some() { backlog.disconnected() },
            "reconnect" => if !backlog.done() && line.is_none() && lines == 1 {
                lines = 2;
                line = Some(duplex(64));
                arrived = 0;
                backlog.reconnected();
            },
            "finish" => { backlog.try_finish(); }
            other => panic!("unknown step {other}"),
        }
    }
    let on_disk = std::fs::read(&kept).map_or(0, |bytes| bytes.len());
    let records = saved_records(&saved).expect("read host file");
    let highest = records.last().map_or(0, |(number, _)| *number as usize);
    let (captured, acked, done) = (backlog.captured(), backlog.acked(), backlog.done());
    let state = format!(
        "captured={captured},kept={on_disk},connected={},sent={},saved={highest},copies={},acked={acked},stopping={},done={done}",
        backlog.connected(), backlog.sent(), records.len(), backlog.stopping(),
    );
    let mut broken = Vec::new();
    if acked > highest { broken.push("acknowledgedIsSaved"); }
    if records.iter().enumerate().any(|(index, (number, chunk))| *number as usize != index + 1 || *chunk != b'a' + index as u8) {
        broken.push("savedExactlyOnceInOrder");
    }
    if done && highest != captured && on_disk != captured { broken.push("finishLosesNothing"); }
    (state, broken)
}

fn fault(name: &str) -> Fault {
    match name {
        "finish-before-ack" => Fault::FinishBeforeAck,
        "resend-without-dedupe" => Fault::ResendWithoutDedupe,
        "reconnect-without-rewind" => Fault::ReconnectWithoutRewind,
        other => panic!("unknown fault {other}"),
    }
}

#[test]
fn replays_every_case() {
    let runtime = runtime();
    check("stream", fault, |fault, actions| runtime.block_on(play(fault, actions)));
}

#[test]
fn replays_trace() {
    let steps = schedule("stream", &["capture", "send", "hostSave", "disconnect", "capture", "stop", "finish", "reconnect", "send", "hostSave", "send", "hostSave", "acknowledge", "finish"]);
    let (state, broken) = runtime().block_on(play(None, &steps));
    assert!(broken.is_empty(), "{broken:?} in {state}");
}

/// The free-running client loses three lines, each after a save whose acknowledgement never left.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stopping_early_still_delivers_everything_once_across_lost_lines() {
    let scratch = Scratch::new();
    let saved = scratch.join("saved");
    let host = Arc::new(Mutex::new(Some(Host::new(&saved, None).expect("open host file"))));
    let (sound, input) = mpsc::channel(64);
    let spoken: Vec<u8> = (0..40).collect();
    for chunk in &spoken {
        sound.send(*chunk).await.expect("input has room");
    }
    drop(sound);
    let mut lines = 0;
    let connect = async || {
        lines += 1;
        let cut_after = if lines <= 3 { 5 } else { usize::MAX };
        let (client, mut server) = duplex(16);
        let shared = Arc::clone(&host);
        let mut host = loop {
            if let Some(host) = shared.lock().expect("host lock").take() { break host; }
            tokio::task::yield_now().await;
        };
        tokio::spawn(async move {
            for count in 1.. {
                let Ok(number) = host.save_next(&mut server).await else { break };
                if count == cut_after || server.write_u32(number).await.is_err() { break }
            }
            *shared.lock().expect("host lock") = Some(host);
        });
        Ok(client)
    };
    let backlog = timeout(LIMIT, deliver(Backlog::new(scratch.join("kept"), None), input, connect))
        .await.expect("delivery finishes").expect("delivery succeeds");
    assert!(backlog.done());
    assert_eq!((backlog.acked(), lines), (spoken.len(), 4));
    let expected: Vec<(u32, u8)> = (1..).zip(spoken).collect();
    assert_eq!(saved_records(&saved).expect("read host file"), expected);
}
