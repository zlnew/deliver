//! Internal MCP projections. No listener, session or JSON-RPC transport.
mod resources;
mod schema;
mod tools;

pub use resources::RESOURCES;
pub use schema::TOOLS;

use crate::{
    routes::{self, AppState, internal, validation},
    wire::ApiError,
};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
    response::Response,
};
use deliver_store::Store;
use serde_json::Value;
use std::sync::Arc;
use tower::ServiceExt;

pub struct Mapping {
    store: Arc<Store>,
    routes: Router,
    restriction: Option<String>,
    client: String,
}

impl Mapping {
    pub fn new(store: Arc<Store>, restriction: Option<&str>, client: &str) -> Self {
        // Invoke the existing REST handlers in process. No network or bearer
        // handling here: authentication belongs to the enclosing transport.
        let routes = routes::api_router(AppState::new(store.clone()))
            .layer(axum::middleware::from_fn(crate::auth::validate_key));
        Self {
            store,
            routes,
            restriction: restriction.map(str::to_owned),
            client: client.to_owned(),
        }
    }

    fn project(&self, slug: &str) -> Result<(), ApiError> {
        routes::check_slug(slug)?;
        if self.restriction.as_deref().is_some_and(|s| s != slug) {
            return Err(validation());
        }
        Ok(())
    }

    async fn execute(&self, request: Request<Body>) -> Result<Value, ApiError> {
        let response = self
            .routes
            .clone()
            .oneshot(request)
            .await
            .map_err(|_| internal())?;
        envelope(response).await
    }
}

async fn envelope(response: Response) -> Result<Value, ApiError> {
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .map_err(|_| internal())?;
    serde_json::from_slice(&bytes).map_err(|_| internal())
}
