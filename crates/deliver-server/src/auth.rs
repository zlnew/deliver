//! Host, browser origin and bearer checks, in that order.
use crate::wire::{ApiCode, ApiError};
use axum::{
    extract::{Request, State},
    http::{HeaderMap, Method, header, uri::Authority},
    middleware::Next,
    response::Response,
};
use std::{
    fmt,
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
};
use subtle::ConstantTimeEq;

pub(crate) const HEALTH: &str = "/api/v1/health";

#[derive(Debug, PartialEq, Eq)]
pub struct TokenRequired;

impl fmt::Display for TokenRequired {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("A non-empty token is required for remote access")
    }
}
impl std::error::Error for TokenRequired {}

/// Deliver serves plain HTTP. Remote use requires trusted TLS termination
/// in front of the server. Tokens are never accepted from URLs or queries.
/// Origin scheme must be `https` when Host is a configured authority or the
/// bind is non-loopback, otherwise `http`.
#[derive(Clone)]
pub struct ServerConfig {
    bind: SocketAddr,
    token: Option<String>,
    authorities: Vec<String>,
}

impl fmt::Debug for ServerConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ServerConfig")
            .field("bind", &self.bind)
            .field("authenticated", &self.token.is_some())
            .finish_non_exhaustive()
    }
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            bind: (Ipv4Addr::LOCALHOST, 7420).into(),
            token: None,
            authorities: Vec::new(),
        }
    }
}

impl ServerConfig {
    pub fn new(bind: SocketAddr, token: Option<String>) -> Result<Self, TokenRequired> {
        if token.as_ref().is_some_and(|s| s.trim().is_empty())
            || (!bind.ip().is_loopback() && token.is_none())
        {
            return Err(TokenRequired);
        }
        Ok(Self {
            bind,
            token,
            authorities: Vec::new(),
        })
    }

    pub fn bind(&self) -> SocketAddr {
        self.bind
    }

    /// Add a trusted public authority, never inferred from forwarding headers.
    /// For such a Host the required Origin scheme is `https`, not `http`.
    pub fn with_authority(mut self, authority: Authority) -> Self {
        self.authorities.push(authority.to_string());
        self
    }

    fn is_configured_authority(&self, host: &str) -> bool {
        self.authorities
            .iter()
            .any(|a| a.eq_ignore_ascii_case(host))
    }

    fn accepts_host(&self, host: &str) -> bool {
        host == self.bind.to_string()
            || self
                .authorities
                .iter()
                .any(|a| a.eq_ignore_ascii_case(host))
            || (self.bind.ip().is_loopback()
                && ["localhost", "127.0.0.1", "[::1]"]
                    .iter()
                    .any(|name| host.eq_ignore_ascii_case(&format!("{name}:{}", self.bind.port()))))
    }
}

pub(crate) fn single<'a>(headers: &'a HeaderMap, name: &str) -> Result<Option<&'a str>, ()> {
    let mut values = headers.get_all(name).iter();
    let value = values
        .next()
        .map(|v| v.to_str())
        .transpose()
        .map_err(|_| ())?;
    if values.next().is_some() {
        return Err(());
    }
    Ok(value)
}

pub(crate) async fn guard(
    State(config): State<Arc<ServerConfig>>,
    req: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let headers = req.headers();
    let Ok(Some(host)) = single(headers, header::HOST.as_str()) else {
        return Err(ApiError::forbidden());
    };
    if !config.accepts_host(host) {
        return Err(ApiError::forbidden());
    }
    if let Some(origin) = single(headers, "origin").map_err(|_| ApiError::forbidden())? {
        let scheme = if !config.bind.ip().is_loopback() || config.is_configured_authority(host) {
            "https"
        } else {
            "http"
        };
        if !origin.eq_ignore_ascii_case(&format!("{scheme}://{host}")) {
            return Err(ApiError::forbidden());
        }
    }
    let path = req.uri().path();
    let live = req.method() == Method::GET && path == HEALTH && req.uri().query().is_none();
    if let Some(token) = &config.token
        && (path == "/api/v1"
            || path.starts_with("/api/v1/")
            || path == "/mcp"
            || path.starts_with("/mcp/"))
        && !live
    {
        let supplied = single(headers, "authorization")
            .ok()
            .flatten()
            .and_then(|s| s.strip_prefix("Bearer "));
        if !supplied.is_some_and(|s| bool::from(s.as_bytes().ct_eq(token.as_bytes()))) {
            return Err(ApiCode::Unauthorized.into());
        }
    }
    Ok(next.run(req).await)
}

pub(crate) async fn validate_key(req: Request, next: Next) -> Result<Response, ApiError> {
    if let Some(key) =
        single(req.headers(), "idempotency-key").map_err(|_| ApiCode::ValidationError)?
        && (!(1..=128).contains(&key.len())
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b)))
    {
        return Err(ApiCode::ValidationError.into());
    }
    Ok(next.run(req).await)
}
