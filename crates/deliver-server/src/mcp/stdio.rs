use super::{Mapping, Session};
use rmcp::ServiceExt;
use tokio::io::{
    self, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader,
};

const PARSE_ERROR: &[u8] =
    b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32700,\"message\":\"Parse error\"}}\n";
const MAX_FRAME: u64 = 16 * 1024 * 1024;

/// Pass stdin and stdout in the CLI, or a pair of pipe halves in an embedder.
/// The SDK silently skips malformed lines. Relay complete frames only, so
/// parse errors cannot split a concurrent SDK response.
pub async fn serve_stdio(
    mapping: Mapping,
    input: impl AsyncRead + Unpin,
    mut output: impl AsyncWrite + Unpin,
) -> io::Result<()> {
    let (wire, sdk) = io::duplex(65536);
    let (reader, mut writer) = io::split(wire);
    let (errors, mut malformed) = tokio::sync::mpsc::channel(1);
    let server = async move {
        if let Ok(service) = Session::new(mapping).serve(io::split(sdk)).await {
            let _ = service.waiting().await;
        }
    };
    let inbound = async move {
        let mut input = BufReader::new(input);
        let mut line = Vec::new();
        loop {
            line.clear();
            let n = (&mut input)
                .take(MAX_FRAME + 1)
                .read_until(b'\n', &mut line)
                .await?;
            if n == 0 {
                break;
            }
            if n as u64 > MAX_FRAME
                || !line.ends_with(b"\n")
                || serde_json::from_slice::<serde_json::Value>(&line).is_err()
            {
                if errors.send(()).await.is_err() {
                    break;
                }
                while !line.ends_with(b"\n") {
                    line.clear();
                    if (&mut input)
                        .take(MAX_FRAME)
                        .read_until(b'\n', &mut line)
                        .await?
                        == 0
                    {
                        break;
                    }
                }
            } else {
                writer.write_all(&line).await?;
            }
        }
        writer.shutdown().await
    };
    let outbound = async move {
        let mut responses = BufReader::new(reader);
        let mut reply = Vec::new();
        loop {
            tokio::select! {
                biased;
                Some(())=malformed.recv()=>output.write_all(PARSE_ERROR).await?,
                n=responses.read_until(b'\n',&mut reply)=>{
                    if n?==0{return Ok(());}
                    output.write_all(&reply).await?;
                    reply.clear();
                }
            }
            output.flush().await?;
        }
    };
    let run = async { tokio::join!(server, inbound).1 };
    tokio::pin!(outbound);
    tokio::select! {
        result=&mut outbound=>result,
        result=run=>{result?;outbound.await}
    }
}
