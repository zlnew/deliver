//! Delivery transports and HTTP clients.

pub mod auth;
pub mod client;
#[cfg(test)]
#[path = "../tests/support/client.rs"]
mod client_tests;
pub mod routes;
pub mod webhooks;
pub mod wire;
