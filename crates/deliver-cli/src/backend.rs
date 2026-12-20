//! Runtime selection (01-cli-contract section 1): offline-first direct
//! SQLite by default, explicit `--server` proxy over the shared REST
//! client. Proxy mode never opens, creates, or falls back to the local
//! DB; directory creation happens only where the caller asks for it
//! (init/serve).
use crate::args::{CliError, Globals};
use deliver_server::client::{Client, ClientConfig, Source};
use deliver_store::Store;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub enum Backend {
    Direct(PathBuf),
    Proxy(Client),
}

/// XDG default: `$XDG_DATA_HOME/deliver/deliver.db`, falling back to
/// `$HOME/.local/share/deliver/deliver.db`.
pub fn xdg_default_db() -> Option<PathBuf> {
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME")
        && !xdg.is_empty()
    {
        return Some(PathBuf::from(xdg).join("deliver").join("deliver.db"));
    }
    if let Ok(home) = std::env::var("HOME")
        && !home.is_empty()
    {
        return Some(
            PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("deliver")
                .join("deliver.db"),
        );
    }
    None
}

pub fn ensure_parent_dir(path: &Path) -> Result<(), CliError> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)
            .map_err(|_| CliError::internal("cannot create database directory"))?;
    }
    Ok(())
}

pub fn open_store(path: &Path) -> Result<Store, CliError> {
    Store::open(path).map_err(|e| CliError::from_store(&e))
}

pub fn proxy_client(g: &Globals) -> Result<Client, CliError> {
    let server = match &g.server {
        Some(s) => s.clone(),
        None => return Err(CliError::validation("missing server URL")),
    };
    Client::new(ClientConfig {
        base_url: server,
        token: g.token.clone(),
        actor: Some(g.actor.clone()),
        source: Source::Cli,
        timeout: Duration::from_secs(5),
    })
    .map_err(|e| CliError::from_client(&e))
}

/// Select the runtime for data commands. Direct mode only records the
/// resolved path; opening is left to the command so that `doctor` does
/// not create directories and proxy mode never touches the local DB.
pub fn select_backend(g: &Globals) -> Result<Backend, CliError> {
    if g.server.is_some() {
        Ok(Backend::Proxy(proxy_client(g)?))
    } else {
        Ok(Backend::Direct(g.db_path.clone()))
    }
}
