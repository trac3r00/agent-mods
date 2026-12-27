use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, split};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    FinishBeforeAck,
    ResendWithoutDedupe,
    ReconnectWithoutRewind,
}

/// A frame and a saved record are both a big-endian chunk number and one byte of sound.
const RECORD: usize = 5;

/// Chunks in doubt at once. Their acknowledgements all fit in the channel below, so a full line cannot block both
/// sides: the host never waits to acknowledge while the client waits to send.
const WINDOW: usize = 8;

pub struct Backlog {
    chunks: Vec<u8>,
    file: PathBuf,
    kept: usize,
    sent: usize,
    acked: usize,
    connected: bool,
    stopping: bool,
    done: bool,
    fault: Option<Fault>,
}

impl Backlog {
    pub fn new(file: PathBuf, fault: Option<Fault>) -> Self {
        Self { chunks: Vec::new(), file, kept: 0, sent: 0, acked: 0, connected: true, stopping: false, done: false, fault }
    }

    pub fn capture(&mut self, chunk: u8) {
        if !self.stopping {
            self.chunks.push(chunk);
        }
    }

    pub fn stop(&mut self) {
        self.stopping = true;
    }

    /// Writes everything heard to the local file. Counts as kept only after the write succeeded.
    pub fn keep(&mut self) -> io::Result<()> {
        if self.done || self.kept == self.chunks.len() {
            return Ok(());
        }
        fs::write(&self.file, &self.chunks)?;
        self.kept = self.chunks.len();
        Ok(())
    }

    pub fn unsent(&self) -> Option<[u8; RECORD]> {
        if self.done || !self.connected {
            return None;
        }
        let chunk = *self.chunks.get(self.sent)?;
        let number = u32::try_from(self.sent + 1).expect("fewer chunks than u32::MAX");
        let [a, b, c, d] = number.to_be_bytes();
        Some([a, b, c, d, chunk])
    }

    pub fn mark_sent(&mut self) {
        self.sent += 1;
    }

    pub fn confirm(&mut self, through: u32) {
        self.acked = self.acked.max(through as usize).min(self.sent);
    }

    pub fn disconnected(&mut self) {
        self.connected = false;
    }

    /// Frames without an acknowledgement went down with the old line, so sending restarts after the last one.
    pub fn reconnected(&mut self) {
        self.connected = true;
        if self.fault != Some(Fault::ReconnectWithoutRewind) {
            self.sent = self.acked;
        }
    }

    pub fn try_finish(&mut self) -> bool {
        let safe = self.acked == self.chunks.len() || self.kept == self.chunks.len();
        self.done |= self.stopping && (safe || self.fault == Some(Fault::FinishBeforeAck));
        self.done
    }

    pub fn captured(&self) -> usize { self.chunks.len() }
    pub fn sent(&self) -> usize { self.sent }
    pub fn acked(&self) -> usize { self.acked }
    pub fn connected(&self) -> bool { self.connected }
    pub fn stopping(&self) -> bool { self.stopping }
    pub fn done(&self) -> bool { self.done }
}

pub struct Host {
    file: File,
    saved: u32,
    fault: Option<Fault>,
}

impl Host {
    pub fn new(path: &Path, fault: Option<Fault>) -> io::Result<Self> {
        let file = OpenOptions::new().create_new(true).append(true).open(path)?;
        Ok(Self { file, saved: 0, fault })
    }

    /// Reads one frame and saves it unless a former line already delivered it. Returns the number to acknowledge.
    pub async fn save_next(&mut self, line: &mut (impl AsyncRead + Unpin)) -> io::Result<u32> {
        let mut frame = [0; RECORD];
        line.read_exact(&mut frame).await?;
        let [a, b, c, d, _] = frame;
        let number = u32::from_be_bytes([a, b, c, d]);
        if number > self.saved || self.fault == Some(Fault::ResendWithoutDedupe) {
            self.file.write_all(&frame)?;
            self.saved = number;
        }
        Ok(number)
    }
}

/// The numbers and chunks in a host file, in saved order.
pub fn saved_records(path: &Path) -> io::Result<Vec<(u32, u8)>> {
    let bytes = fs::read(path)?;
    let (records, rest) = bytes.as_chunks::<RECORD>();
    if !rest.is_empty() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(records.iter().map(|[a, b, c, d, chunk]| (u32::from_be_bytes([*a, *b, *c, *d]), *chunk)).collect())
}

/// Owns the read half in a task, because a `read_u32` dropped by `select!` loses the bytes that it already took.
fn read_whole_acks(mut line: impl AsyncRead + Unpin + Send + 'static) -> (JoinHandle<()>, mpsc::Receiver<u32>) {
    let (told, acks) = mpsc::channel(WINDOW);
    let reader = tokio::spawn(async move {
        while let Ok(through) = line.read_u32().await {
            if told.send(through).await.is_err() {
                break;
            }
        }
    });
    (reader, acks)
}

/// Sends until the input is closed and every chunk is acknowledged. `connect` opens each new line.
pub async fn deliver<L, C>(mut backlog: Backlog, mut input: mpsc::Receiver<u8>, mut connect: C) -> io::Result<Backlog>
where
    L: AsyncRead + AsyncWrite + Send + 'static,
    C: AsyncFnMut() -> io::Result<L>,
{
    loop {
        let (read, mut write) = split(connect().await?);
        backlog.reconnected();
        let (reader, mut acks) = read_whole_acks(read);
        loop {
            if backlog.try_finish() {
                reader.abort();
                return Ok(backlog);
            }
            let unsent = backlog.unsent().filter(|_| backlog.sent() - backlog.acked() < WINDOW);
            tokio::select! {
                through = acks.recv() => match through {
                    Some(through) => backlog.confirm(through),
                    None => break,
                },
                chunk = input.recv(), if !backlog.stopping() => match chunk {
                    Some(chunk) => backlog.capture(chunk),
                    None => backlog.stop(),
                },
                () = std::future::ready(()), if unsent.is_some() => {
                    if let Some(frame) = unsent {
                        if write.write_all(&frame).await.is_err() {
                            break;
                        }
                        backlog.mark_sent();
                    }
                }
            }
        }
        reader.abort();
        backlog.disconnected();
    }
}
