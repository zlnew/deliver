//! §3.8 historical events (the global SSE stream is TASK-019).
use super::{AppState, JsonPath, QueryParams, blocking, check_slug, list_response};
use crate::wire::ApiError;
use axum::{extract::State, response::Response as HttpResponse};

pub(crate) async fn list_events(
    State(state): State<AppState>,
    JsonPath(slug): JsonPath<String>,
    query: QueryParams,
) -> Result<HttpResponse, ApiError> {
    query.ensure_only(&["since", "limit", "cursor", "order", "type", "q", "event_id"])?;
    check_slug(&slug)?;
    let limit = query.limit()?;
    let since = query.opt("since")?.map(str::to_owned);
    let cursor = query.opt("cursor")?.map(str::to_owned);
    let store = state.store.clone();
    let order = query.opt("order")?.map(str::to_owned);
    let kind = query.opt("type")?.map(str::to_owned);
    let q = query.opt("q")?.map(str::to_owned);
    let event_id = query.opt("event_id")?.map(str::to_owned);
    let envelope = blocking(move || {
        store.search_events(
            &slug,
            novalit_store::EventFilter {
                since: since.as_deref(),
                order: order.as_deref(),
                kind: kind.as_deref(),
                q: q.as_deref(),
                event_id: event_id.as_deref(),
            },
            limit,
            cursor.as_deref(),
        )
    })
    .await?;
    list_response(envelope)
}
