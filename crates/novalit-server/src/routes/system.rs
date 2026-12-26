//! §3.1 system diagnostics.
use super::{AppState, QueryParams, blocking, detail_response};
use crate::wire::ApiError;
use axum::{extract::State, response::Response as HttpResponse};

pub(crate) async fn doctor(
    State(state): State<AppState>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&[])?;
    let store = state.store.clone();
    let value = blocking(move || store.doctor()).await?;
    Ok(detail_response(value, None))
}
