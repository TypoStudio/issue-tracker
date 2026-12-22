//! The update offer: a small window of its own that says a newer app is published, what changed in
//! it, and installs it on request.
//!
//! The automatic check (`updater::run_check`, at startup and every six hours) used to put the offer
//! in a native message box. That box can only show plain text, so it showed the release changes as
//! they are published — the `### ko` and `### en` headings, both languages, the `**` around every
//! emphasis — with the update address on a line of its own, all in the system's small grey alert.
//! This window shows the same offer as one of the app's own pages (`update.html`): the reader's
//! language only, the changes drawn as a list, and two buttons. The native box is still there, cleaned
//! up (`updater::offer_in_a_message_box`), for a build that cannot open the window.
//!
//! The window is opened by the check and nothing else: no page may ask for it (`app_windows::request`
//! refuses it). One at a time — it is one labelled window, which a later check only brings forward —
//! and closing it closes it.
//!
//! Its page holds [`crate::command_names::UPDATE_OFFER`] and [`crate::command_names::UI_BOOT`] and
//! nothing else: what the last check found (the settings window's own view of it), installing that
//! update, and closing its own window. The install goes through [`crate::updater::start_install`],
//! the settings window's path, which claims the update under the status store's lock: whichever of
//! the two windows asks first installs it, and the other is told there is nothing to install.

use tauri::{AppHandle, Manager};

use crate::updater::{self, UpdateStatusView};

/// The window, and the one page whose document may call `command_names::UPDATE_OFFER`.
pub const LABEL: &str = "update";
pub const PAGE: &str = "/update.html";

/// What the last check found and what this app is, for the window to draw. The same view the settings
/// window's 업데이트 section reads, so the two never disagree about the version on offer.
#[tauri::command]
pub fn update_offer_status(app: AppHandle) -> UpdateStatusView {
    updater::status_view(&app)
}

/// 지금 설치: installs the update the last check found and restarts into it. Refused when there is
/// none to install any more — installed from the settings window meanwhile, or replaced by a later
/// check — which the page shows as it is.
#[tauri::command]
pub fn update_offer_install(app: AppHandle) -> Result<(), String> {
    updater::start_install(&app)
}

/// 나중에, and Escape: closes the update offer. Acts on that window alone, whoever asks — and only its
/// page may (`command_names::UPDATE_OFFER`).
#[tauri::command]
pub fn update_offer_close(app: AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell::app_windows::AppWindow;

    #[test]
    fn the_window_is_the_app_windows_update_offer() {
        assert_eq!(AppWindow::from_label(LABEL), Some(AppWindow::Update));
        assert_eq!(PAGE, format!("/{LABEL}.html"));
        assert!(crate::ui_update::pages().iter().any(|page| page == PAGE), "a bundled page");
        assert!(crate::shell::tracks_commits(LABEL), "its commands answer only its own page");
    }
}
