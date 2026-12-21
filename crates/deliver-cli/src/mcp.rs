//! MCP owns protocol replies; only startup and transport errors reach the CLI.
use crate::{
    args::{CliError, Globals},
    backend::{self, Backend},
};
use deliver_server::{
    client::{Args, Operation},
    mcp::{DEFAULT_MCP_BIND, Mapping, mcp_http_router, serve_stdio},
};
use std::sync::Arc;

pub async fn stdio(g: &Globals) -> Result<u8, CliError> {
    let restriction = g.project.as_deref();
    let mapping = match backend::select_backend(g)? {
        Backend::Direct(path) => {
            backend::ensure_parent_dir(&path)?;
            Mapping::new(Arc::new(backend::open_store(&path)?), restriction, "")
        }
        Backend::Proxy(client) => {
            // Fail before accepting a handshake if the daemon is down.
            // Health intentionally skips auth: bad tokens surface as UNAUTHORIZED tool errors.
            // After initialization, outages are MCP errors, not process exits.
            client
                .call(Operation::Health, Args::default())
                .await
                .map_err(|e| CliError::from_client(&e))?;
            Mapping::proxy(backend::proxy_config(g)?, restriction)
                .map_err(|e| CliError::from_client(&e))?
        }
    };
    serve_stdio(mapping, tokio::io::stdin(), tokio::io::stdout())
        .await
        .map_err(|_| CliError::internal("MCP transport error"))?;
    Ok(0)
}

pub async fn http(g: &Globals, options: &crate::args::HttpOptions) -> Result<u8, CliError> {
    let server = crate::http_server(g, options, DEFAULT_MCP_BIND).await?;
    let mapping = Mapping::new(server.store, g.project.as_deref(), "");
    let router = mcp_http_router(mapping, server.config);
    crate::emit_stderr(&format!("listening on http://{}", server.actual));
    axum::serve(server.listener, router)
        .with_graceful_shutdown(crate::wait_for_shutdown_signal())
        .await
        .map_err(|_| CliError::internal("server error"))?;
    Ok(0)
}
