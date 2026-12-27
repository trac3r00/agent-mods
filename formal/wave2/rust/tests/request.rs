mod common;

use common::{LIMIT, check, runtime, schedule};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use wave2_contracts::request::{Fault, Outcome, Slot};

struct Sent {
    permit: Option<oneshot::Sender<()>>,
    dispatch: Option<JoinHandle<()>>,
    outcome: oneshot::Receiver<Outcome>,
    claim: String,
}

async fn only_place_is_free_again(reply: &mpsc::Sender<u32>) {
    drop(timeout(LIMIT, reply.reserve()).await.expect("reader takes the reply"));
}

async fn play(fault: Option<Fault>, actions: &[String]) -> (String, Vec<&'static str>) {
    let (wire, mut worker) = mpsc::unbounded_channel();
    let slot = Slot::new(wire, fault);
    let (reply, replies) = mpsc::channel(1);
    let reader = tokio::spawn(slot.clone().read_replies(replies));
    let mut requests: Vec<Sent> = Vec::new();
    let mut seen = Vec::new();
    for action in actions {
        match action.as_str() {
            "submitFirst" | "submitSecond" => {
                let id = if action == "submitFirst" { 1 } else { 2 };
                if requests.len() + 1 == id {
                    let (permit, ready) = oneshot::channel();
                    let (outcome, dispatch) = slot.submit(id as u32, async move { drop(ready.await) });
                    requests.push(Sent { permit: Some(permit), dispatch: Some(dispatch), outcome, claim: "open".into() });
                }
            }
            "cancel" => slot.cancel(),
            "dispatchFirst" | "dispatchSecond" => {
                let index = usize::from(action == "dispatchSecond");
                if let Some(request) = requests.get_mut(index)
                    && let (Some(permit), Some(dispatch)) = (request.permit.take(), request.dispatch.take())
                {
                    permit.send(()).expect("dispatch task waits for its permit");
                    timeout(LIMIT, dispatch).await.expect("dispatch settles").expect("dispatch task");
                }
            }
            "replyFirst" | "replySecond" => {
                let id = if action == "replyFirst" { 1 } else { 2 };
                if seen.contains(&id) {
                    reply.send(id).await.expect("reader is alive");
                    only_place_is_free_again(&reply).await;
                }
            }
            other => panic!("unknown step {other}"),
        }
        while let Ok(id) = worker.try_recv() {
            seen.push(id);
        }
        for request in &mut requests {
            if let Ok(outcome) = request.outcome.try_recv() {
                request.claim = match outcome {
                    Outcome::Value(from) => format!("value{from}"),
                    Outcome::Cancelled { sent: true } => "unknown".into(),
                    Outcome::Cancelled { sent: false } => "none".into(),
                };
            }
        }
    }
    reader.abort();
    let claim = |index: usize| requests.get(index).map_or("open", |request| &request.claim);
    let (sent1, sent2) = (seen.contains(&1), seen.contains(&2));
    let (resumes1, resumes2) = (slot.settlements(1), slot.settlements(2));
    let state = format!(
        "submitted={},owner={},sent1={sent1},sent2={sent2},resumes1={resumes1},resumes2={resumes2},claim1={},claim2={}",
        requests.len(), slot.owner(), claim(0), claim(1),
    );
    let mut broken = Vec::new();
    if resumes1 > 1 || resumes2 > 1 { broken.push("resumedAtMostOnce"); }
    if (claim(0) == "none" && sent1) || (claim(1) == "none" && sent2) { broken.push("noEffectClaimIsTrue"); }
    if claim(1) == "value1" { broken.push("replyBelongsToRequest"); }
    (state, broken)
}

fn fault(name: &str) -> Fault {
    match name {
        "dispatch-after-cancel" => Fault::DispatchAfterCancel,
        "reply-without-generation" => Fault::ReplyWithoutGeneration,
        "cancel-keeps-continuation" => Fault::CancelKeepsContinuation,
        other => panic!("unknown fault {other}"),
    }
}

#[test]
fn replays_every_case() {
    let runtime = runtime();
    check("request", fault, |fault, actions| runtime.block_on(play(fault, actions)));
}

#[test]
fn replays_trace() {
    let steps = schedule("request", &["submitFirst", "dispatchFirst", "submitSecond", "replyFirst", "dispatchSecond", "replySecond", "replySecond"]);
    let (state, broken) = runtime().block_on(play(None, &steps));
    assert!(broken.is_empty(), "{broken:?} in {state}");
}

/// Real threads race the cancel against the dispatch. The caller's claim must match what the worker received.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cancel_racing_dispatch_never_makes_a_false_claim() {
    for _ in 0..500 {
        let (wire, mut worker) = mpsc::unbounded_channel();
        let slot = Slot::new(wire, None);
        let (permit, ready) = oneshot::channel::<()>();
        let (outcome, dispatch) = slot.submit(1, async move { drop(ready.await) });
        let canceller = tokio::spawn({
            let slot = slot.clone();
            async move { slot.cancel() }
        });
        permit.send(()).expect("dispatch task waits for its permit");
        let (cancelled, dispatched) = timeout(LIMIT, async { tokio::join!(canceller, dispatch) }).await.expect("both settle");
        cancelled.expect("cancel task");
        dispatched.expect("dispatch task");
        let sent = worker.try_recv().is_ok();
        assert_eq!(outcome.await, Ok(Outcome::Cancelled { sent }));
        assert_eq!(slot.settlements(1), 1);
    }
}
