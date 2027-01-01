mod common;

use std::io;
use std::sync::{Arc, Mutex};

use common::{LIMIT, check, runtime, schedule};
use tokio::io::{AsyncReadExt, DuplexStream, duplex};
use tokio::net::UnixStream;
use tokio::sync::{Notify, watch};
use tokio::time::timeout;
use wave2_contracts::ipc::{Call, Fault, Outcome, Server, reply};

const ID: u64 = 7;

async fn now<T>(work: impl Future<Output = io::Result<T>>) -> Option<T> {
    tokio::select! {
        biased;
        value = work => value.ok(),
        () = std::future::ready(()) => None,
    }
}

async fn play(fault: Option<Fault>, actions: &[String]) -> (String, Vec<&'static str>) {
    let mut call = Call::new(ID, fault);
    let mut server = Server::new(fault);
    let (client, peer) = duplex(256);
    let mut line = Some((client, peer));
    let mut old: Option<DuplexStream> = None;
    let mut number = 1;
    let mut sent_here = false;
    let mut in_flight = 0;
    let mut last = None;
    for action in actions {
        tokio::task::yield_now().await;
        match action.as_str() {
            "send" => if let Some((client, _)) = &mut line && !sent_here {
                sent_here = call.send(client).await.expect("line is open");
            },
            "execute" => if let Some((_, peer)) = &mut line && let Some(id) = now(peer.read_u64()).await {
                let value = server.execute(id);
                reply(peer, id, value).await.expect("line is open");
                last = Some((id, value));
                in_flight += 1;
            },
            "executeOld" => if let Some(peer) = &mut old && let Some(id) = now(peer.read_u64()).await {
                let value = server.execute(id);
                assert!(reply(peer, id, value).await.is_err(), "the caller hung up, so its reply has nowhere to go");
            },
            "repeatReply" => if let (Some((_, peer)), Some((id, value)), 1) = (&mut line, last, in_flight) {
                reply(peer, id, value).await.expect("line is open");
                in_flight = 2;
            },
            "receive" => if let Some((client, _)) = &mut line && let Some(id) = now(client.read_u64()).await {
                call.receive(id, now(client.read_u64()).await.expect("whole reply"));
                in_flight -= 1;
            },
            "cancel" => call.cancel(),
            "disconnect" => if number == 1 && let Some((_, peer)) = line.take() {
                number = 0;
                old = Some(peer);
                in_flight = 0;
            },
            "reconnect" => if number == 0 {
                number = 2;
                line = Some(duplex(256));
                sent_here = false;
            },
            other => panic!("unknown step {other}"),
        }
    }
    let (effects, settled) = (server.effects().len(), call.settlements().len());
    let result = match call.settlements().last() {
        None => "open",
        Some(Outcome::Done(_)) => "done",
        Some(Outcome::NoEffect) => "none",
        Some(Outcome::Unknown) => "unknown",
    };
    let state = format!("line={number},attempts={},effects={effects},settled={settled},result={result}", call.attempts());
    let mut broken = Vec::new();
    if effects > 1 { broken.push("effectAtMostOnce"); }
    if settled > 1 { broken.push("settledAtMostOnce"); }
    if (result == "none" && effects != 0) || (result == "done" && effects != 1) { broken.push("resultIsHonest"); }
    (state, broken)
}

fn fault(name: &str) -> Fault {
    match name {
        "retry-without-dedupe" => Fault::RetryWithoutDedupe,
        "duplicate-reply-settles" => Fault::DuplicateReplySettles,
        "cancel-claims-no-effect" => Fault::CancelClaimsNoEffect,
        other => panic!("unknown fault {other}"),
    }
}

#[test]
fn replays_every_case() {
    let runtime = runtime();
    check("ipc", fault, |fault, actions| runtime.block_on(play(fault, actions)));
}

#[test]
fn replays_trace() {
    let steps = schedule("ipc", &["send", "execute", "disconnect", "reconnect", "send", "execute", "repeatReply", "receive", "receive"]);
    let (state, broken) = runtime().block_on(play(None, &steps));
    assert!(broken.is_empty(), "{broken:?} in {state}");
}

/// Over real Unix sockets, the peer applies the change and hangs up before its first reply.
#[tokio::test]
async fn a_retry_after_a_lost_reply_applies_the_change_once() {
    let server = Arc::new(Mutex::new(Server::new(None)));
    let mut lines = 0;
    let connect = async || {
        lines += 1;
        let answers = lines > 1;
        let (client, mut peer) = UnixStream::pair()?;
        let server = Arc::clone(&server);
        tokio::spawn(async move {
            let Ok(id) = peer.read_u64().await else { return };
            let value = server.lock().expect("server lock").execute(id);
            if answers {
                let _ = reply(&mut peer, id, value).await;
            }
        });
        Ok(client)
    };
    let (_keep, cancelled) = watch::channel(false);
    let mut call = Call::new(ID, None);
    let outcome = timeout(LIMIT, call.run(connect, cancelled)).await.expect("call settles").expect("call succeeds");
    assert_eq!((outcome, call.attempts(), lines), (Outcome::Done(1), 2, 2));
    assert_eq!(server.lock().expect("server lock").effects(), [ID]);
}

#[tokio::test]
async fn cancelling_tells_an_untouched_request_from_one_in_doubt() {
    let (cancel, cancelled) = watch::channel(true);
    let mut early = Call::new(ID, None);
    let outcome = early.run(async || -> io::Result<UnixStream> { panic!("connected after cancel") }, cancelled.clone()).await;
    assert_eq!((outcome.expect("call settles"), early.attempts()), (Outcome::NoEffect, 0));

    cancel.send_replace(false);
    let received = Arc::new(Notify::new());
    let connect = async || {
        let (client, mut peer) = UnixStream::pair()?;
        let received = Arc::clone(&received);
        tokio::spawn(async move {
            assert_eq!(peer.read_u64().await.expect("request arrives"), ID);
            received.notify_one();
            assert!(peer.read_u8().await.is_err(), "the line stays open without a reply until the caller leaves");
        });
        Ok(client)
    };
    let mut late = Call::new(ID, None);
    let (outcome, ()) = timeout(LIMIT, async {
        tokio::join!(late.run(connect, cancelled), async {
            received.notified().await;
            cancel.send_replace(true);
        })
    }).await.expect("call settles");
    assert_eq!((outcome.expect("call settles"), late.attempts()), (Outcome::Unknown, 1));
}
