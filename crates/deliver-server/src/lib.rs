//! Delivery transports and HTTP clients.

pub mod assets;
pub mod auth;
pub mod client;
#[cfg(test)]
#[path = "../tests/support/client.rs"]
mod client_tests;
pub mod events;
pub mod mcp;
pub mod routes;
pub mod webhooks;
pub mod wire;

pub use assets::{UiMode, serve_router};
pub use events::SseConfig;
