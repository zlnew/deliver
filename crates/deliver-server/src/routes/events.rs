//! §3.8 historical events (the global SSE stream is TASK-019).
use super::{AppState, JsonPath, QueryParams, blocking, check_slug, list_response};
use crate::wire::ApiError;
use axum::{extract::State, response::Response as HttpResponse};

pub(crate) async fn list_events(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["since", "limit", "cursor"])?;
    check_slug(&slug)?;
    let limit = query.limit()?;
    let since = query.opt("since")?.map(str::to_owned);
    let cursor = query.opt("cursor")?.map(str::to_owned);
    let store = state.store.clone();
    let envelope =
        blocking(move || store.list_events(&slug, since.as_deref(), limit, cursor.as_deref()))
            .await?;
    list_response(envelope)
}
