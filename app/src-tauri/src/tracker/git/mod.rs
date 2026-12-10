//! Local git and task running for the tracker's screens (IST-122 L) — the v1 app's git reads, its
//! one git write, its file-change proposal and its task runner, ported from
//! `desktop/src-tauri/src/runtime/`.
//!
//! Every entry point takes a directory the caller already resolved from a `wks_` workspace through
//! the base's `sandbox::root_for`, never a path off the wire. The commands that reach them are the
//! `tracker.git.*` group (`tracker::protocol::git`).

pub mod filediff;
pub mod gitdiff;
pub mod gitroutes;
pub mod gitstatus;
pub mod gitwrite;
pub mod tasks;
