use std::collections::HashMap;
use std::io;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::watch;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    RetryWithoutDedupe,
    DuplicateReplySettles,
    CancelClaimsNoEffect,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Done(u64),
    /// Cancelled before any byte went out.
    NoEffect,
    /// Cancelled after sending. The peer may have acted.
    Unknown,
}

pub struct Call {
    id: u64,
    attempts: usize,
    settlements: Vec<Outcome>,
    fault: Option<Fault>,
}

impl Call {
    pub fn new(id: u64, fault: Option<Fault>) -> Self {
        Self { id, attempts: 0, settlements: Vec::new(), fault }
    }

    /// Counts the attempt before writing: a failed or partial write may still have reached the peer.
    pub async fn send(&mut self, line: &mut (impl AsyncWrite + Unpin)) -> io::Result<bool> {
        if !self.settlements.is_empty() {
            return Ok(false);
        }
        self.attempts += 1;
        line.write_u64(self.id).await?;
        Ok(true)
    }

    pub fn receive(&mut self, id: u64, value: u64) {
        if id == self.id && (self.settlements.is_empty() || self.fault == Some(Fault::DuplicateReplySettles)) {
            self.settlements.push(Outcome::Done(value));
        }
    }

    pub fn cancel(&mut self) {
        if self.settlements.is_empty() {
            let untouched = self.attempts == 0 || self.fault == Some(Fault::CancelClaimsNoEffect);
            self.settlements.push(if untouched { Outcome::NoEffect } else { Outcome::Unknown });
        }
    }

    pub fn attempts(&self) -> usize { self.attempts }
    pub fn settlements(&self) -> &[Outcome] { &self.settlements }

    /// Retries over new connections until a reply or a cancellation settles the call.
    pub async fn run<L, C>(&mut self, mut connect: C, mut cancelled: watch::Receiver<bool>) -> io::Result<Outcome>
    where
        L: AsyncRead + AsyncWrite + Unpin,
        C: AsyncFnMut() -> io::Result<L>,
    {
        loop {
            let attempt = async {
                let mut line = connect().await?;
                self.send(&mut line).await?;
                Ok::<_, io::Error>((line.read_u64().await?, line.read_u64().await?))
            };
            let reply = tokio::select! {
                biased;
                _ = cancelled.wait_for(|cancelled| *cancelled) => None,
                reply = attempt => Some(reply),
            };
            match reply {
                None => self.cancel(),
                Some(Ok((id, value))) => self.receive(id, value),
                Some(Err(error)) if is_lost(&error) => {}
                Some(Err(error)) => return Err(error),
            }
            if let Some(outcome) = self.settlements.first() {
                return Ok(*outcome);
            }
        }
    }
}

fn is_lost(error: &io::Error) -> bool {
    use io::ErrorKind::{BrokenPipe, ConnectionReset, UnexpectedEof};
    matches!(error.kind(), BrokenPipe | ConnectionReset | UnexpectedEof)
}

/// Runs each request id once and answers repeats from its receipt.
pub struct Server {
    receipts: HashMap<u64, u64>,
    effects: Vec<u64>,
    fault: Option<Fault>,
}

impl Server {
    pub fn new(fault: Option<Fault>) -> Self {
        Self { receipts: HashMap::new(), effects: Vec::new(), fault }
    }

    pub fn execute(&mut self, id: u64) -> u64 {
        if self.fault != Some(Fault::RetryWithoutDedupe)
            && let Some(value) = self.receipts.get(&id)
        {
            return *value;
        }
        self.effects.push(id);
        let value = self.effects.len() as u64;
        self.receipts.insert(id, value);
        value
    }

    pub fn effects(&self) -> &[u64] { &self.effects }
}

pub async fn reply(line: &mut (impl AsyncWrite + Unpin), id: u64, value: u64) -> io::Result<()> {
    line.write_u64(id).await?;
    line.write_u64(value).await
}
