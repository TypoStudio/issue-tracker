// The app's own feature's command groups. The app launches into its server windows (brand.json
// "launch": "servers"), and its feature window has no command of its own.
//
// Included by build.rs with `include!` (with the base's `command_names.rs`), so it must stay free of
// `use` statements and anything that needs the crate around it.

/// The feature page's own commands: none.
pub const COMMANDS: &[&str] = &[];

/// What a connected server's page may call beside the base's (`AppFeature::server_commands`,
/// registered only with the `servers` module): signing in through the system browser
/// (`tracker::oauth`), ending this computer's connection to the signed-in account
/// (`tracker::server`), taking a site widget's request left for the window (`tracker::widget`), and
/// the account's 원격 접근 and paired browsers (`tracker::relay::commands`).
/// Each is answered only to the window's committed document, for its origin.
pub const SERVER_COMMANDS: &[&str] = &[
    "start_google_oauth",
    "start_slack_oauth",
    "cancel_oauth",
    "agent_window_disconnect",
    "widget_take_pending",
    "agent_window_remote_state",
    "agent_window_remote_access",
    "agent_window_revoke_browser",
];

/// The part of [`SERVER_COMMANDS`] a server window's sign-in page calls before this computer is
/// connected to that server (`AppFeature::server_login_commands`): signing in through the system
/// browser, since the webview cannot (Google refuses it, passkeys do not show).
/// (`build.rs` includes this file too and has no use for it.)
#[allow(dead_code)]
pub const SERVER_LOGIN_COMMANDS: &[&str] = &["start_google_oauth", "start_slack_oauth", "cancel_oauth"];

/// What a third-party page in an external window may call (`AppFeature::external_commands`, the
/// `servers` module's): the site widget's request for a server window the user is on
/// (`tracker::widget`). Answered only to the window's committed document, from its own origin.
pub const EXTERNAL_COMMANDS: &[&str] = &["widget_open_agent"];
