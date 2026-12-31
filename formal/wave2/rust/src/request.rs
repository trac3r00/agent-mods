use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    DispatchAfterCancel,
    ReplyWithoutGeneration,
    CancelKeepsContinuation,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The value and the request that produced it.
    Value(u32),
    /// Cancelled or replaced. `sent` tells whether the worker may have acted.
    Cancelled { sent: bool },
}

struct Owner {
    id: u32,
    sent: bool,
    reply: Option<oneshot::Sender<Outcome>>,
}

struct Inner {
    owner: Option<Owner>,
    settlements: Vec<u32>,
    wire: mpsc::UnboundedSender<u32>,
    fault: Option<Fault>,
}

impl Inner {
    fn settle(&mut self, outcome: impl FnOnce(&Owner) -> Outcome) {
        let Some(mut owner) = self.owner.take() else { return };
        let outcome = outcome(&owner);
        self.settlements.push(owner.id);
        if let Some(reply) = owner.reply.take() {
            reply.send(outcome).ok();
        }
        if self.fault == Some(Fault::CancelKeepsContinuation) && matches!(outcome, Outcome::Cancelled { .. }) {
            self.owner = Some(owner);
        }
    }

    fn cancel(&mut self) {
        self.settle(|owner| Outcome::Cancelled { sent: owner.sent });
    }
}

#[derive(Clone)]
pub struct Slot(Arc<Mutex<Inner>>);

impl Slot {
    pub fn new(wire: mpsc::UnboundedSender<u32>, fault: Option<Fault>) -> Self {
        Self(Arc::new(Mutex::new(Inner { owner: None, settlements: Vec::new(), wire, fault })))
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Replaces the current request. The new one goes out once `ready` completes, if it still owns the slot.
    pub fn submit<F>(&self, id: u32, ready: F) -> (oneshot::Receiver<Outcome>, JoinHandle<()>)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        let (reply, outcome) = oneshot::channel();
        {
            let mut inner = self.lock();
            inner.cancel();
            inner.owner = Some(Owner { id, sent: false, reply: Some(reply) });
        }
        let slot = self.clone();
        let dispatch = tokio::spawn(async move {
            ready.await;
            slot.dispatch(id);
        });
        (outcome, dispatch)
    }

    /// Ownership check and send are one step under the lock, so a cancel is either before both or after both.
    fn dispatch(&self, id: u32) {
        let mut inner = self.lock();
        let unguarded = inner.fault == Some(Fault::DispatchAfterCancel);
        match inner.owner.as_mut().filter(|owner| owner.id == id) {
            Some(owner) => owner.sent = true,
            None if unguarded => {}
            None => return,
        }
        let _ = inner.wire.send(id);
    }

    pub fn cancel(&self) {
        self.lock().cancel();
    }

    /// Settles requests from worker replies until the worker hangs up. Late and repeated replies are dropped.
    pub async fn read_replies(self, mut replies: mpsc::Receiver<u32>) {
        while let Some(from) = replies.recv().await {
            let mut inner = self.lock();
            let mine = match &inner.owner {
                Some(owner) => owner.id == from || inner.fault == Some(Fault::ReplyWithoutGeneration),
                None => false,
            };
            if mine {
                inner.settle(|_| Outcome::Value(from));
            }
        }
    }

    pub fn owner(&self) -> u32 {
        self.lock().owner.as_ref().map_or(0, |owner| owner.id)
    }

    pub fn settlements(&self, id: u32) -> usize {
        self.lock().settlements.iter().filter(|settled| **settled == id).count()
    }
}
