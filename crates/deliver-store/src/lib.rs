//! Transactional delivery storage.
#![forbid(unsafe_code)]

pub mod db;
pub mod migrate;

pub use db::{Store, StoreError};
