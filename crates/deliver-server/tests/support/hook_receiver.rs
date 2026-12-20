use super::hook_tls;
use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    sync::{Notify, mpsc},
    time::{sleep, timeout},
};
use tokio_rustls::TlsAcceptor;

pub struct Hit {
    pub line: String,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}
pub enum Reply {
    Status(u16),
    Redirect(u16, String),
    Drip,
    DripBody,
    Marker(&'static str),
    Endless(Arc<Notify>),
    Hold(Arc<Notify>),
}
pub struct Receiver {
    pub root: Vec<u8>,
    pub url: String,
    pub hits: mpsc::UnboundedReceiver<Hit>,
    connections: Arc<AtomicUsize>,
    listener: tokio::task::JoinHandle<()>,
}
impl Drop for Receiver {
    fn drop(&mut self) {
        self.listener.abort();
    }
}
impl Receiver {
    pub fn connections(&self) -> usize {
        self.connections.load(Ordering::SeqCst)
    }
    pub async fn start(replies: Vec<Reply>) -> Self {
        let (root, tls) = hook_tls::identity();
        let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("https://{}/hook", socket.local_addr().unwrap());
        let (tx, hits) = mpsc::unbounded_channel();
        let connections = Arc::new(AtomicUsize::new(0));
        let count = connections.clone();
        let listener = tokio::spawn(async move {
            let mut replies = replies.into_iter();
            while let Ok((stream, _)) = socket.accept().await {
                count.fetch_add(1, Ordering::SeqCst);
                let reply = replies.next().unwrap_or(Reply::Status(204));
                let send = serve(tls.clone(), stream, tx.clone(), reply);
                tokio::spawn(timeout(Duration::from_secs(10), send));
            }
        });
        Self {
            root,
            url,
            hits,
            connections,
            listener,
        }
    }
}

async fn serve(
    tls: TlsAcceptor,
    stream: TcpStream,
    tx: mpsc::UnboundedSender<Hit>,
    reply: Reply,
) -> std::io::Result<()> {
    let mut stream = BufReader::new(tls.accept(stream).await?);
    let mut line = String::new();
    stream.read_line(&mut line).await?;
    let mut headers = HashMap::new();
    loop {
        let mut s = String::new();
        if stream.read_line(&mut s).await? == 0 {
            return Ok(());
        }
        if s == "\r\n" {
            break;
        }
        let (k, v) = s.split_once(':').unwrap();
        headers.insert(k.to_ascii_lowercase(), v.trim().to_owned());
    }
    let mut body = vec![
        0;
        headers
            .get("content-length")
            .map_or(0, |v| v.parse().unwrap())
    ];
    stream.read_exact(&mut body).await?;
    let _ = tx.send(Hit {
        line,
        headers,
        body,
    });
    let mut extra = String::new();
    let status = match reply {
        Reply::Status(s) => s,
        Reply::Redirect(s, url) => {
            extra = format!("Location: {url}\r\n");
            s
        }
        Reply::Hold(gate) => {
            gate.notified().await;
            204
        }
        Reply::Marker(marker) => {
            stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{marker}",marker.len()).as_bytes()).await?;
            return stream.shutdown().await;
        }
        Reply::Endless(closed) => {
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
                .await?;
            // Never send the terminal chunk. A successful write isn't evidence
            // of client consumption; observe the peer closing the socket.
            let mut byte = [0];
            loop {
                tokio::select! {
                    result = stream.read(&mut byte) => {
                        assert!(!matches!(result, Ok(1)));
                        break;
                    }
                    _ = sleep(Duration::from_millis(20)) => {
                        if stream.write_all(b"1\r\nx\r\n").await.is_err() || stream.flush().await.is_err() {break}
                    }
                }
            }
            closed.notify_one();
            return Ok(());
        }
        Reply::DripBody => {
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 20\r\n\r\n")
                .await?;
            for _ in 0..20 {
                stream.write_all(b"x").await?;
                stream.flush().await?;
                sleep(Duration::from_millis(50)).await;
            }
            return Ok(());
        }
        // Drip the status line: the worker must not wait for a response body.
        Reply::Drip => {
            for byte in b"HTTP/1.1 200 OK\r\n" {
                stream.write_all(&[*byte]).await?;
                sleep(Duration::from_millis(50)).await;
            }
            stream.write_all(b"Content-Length: 0\r\n\r\n").await?;
            return Ok(());
        }
    };
    stream
        .write_all(
            format!(
                "HTTP/1.1 {status} Test\r\n{extra}Content-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .as_bytes(),
        )
        .await?;
    stream.shutdown().await
}
