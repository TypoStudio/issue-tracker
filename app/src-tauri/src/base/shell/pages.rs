//! Which URLs are the app's own pages. Every build has these windows, so this is core; the
//! `servers` module reads the same two answers (`servers::is_picker_url`, `servers::is_bundled_page`).

use tauri::Url;

/// `devUrl` in tauri.conf.json, the Vite dev server `yarn dev` starts.
#[cfg(debug_assertions)]
const DEV_SERVER_PORT: u16 = 1420;

/// The port this run's pages really come from, when `tauri dev` was started on another one
/// (`APP_DEV_PORT=1421 yarn dev`, or a `-c` override of `build.devUrl`). Unset, it is
/// `DEV_SERVER_PORT`.
#[cfg(debug_assertions)]
static DEV_SERVER_PORT_IN_USE: std::sync::OnceLock<u16> = std::sync::OnceLock::new();

/// Tell this module where `tauri dev` loads the app's pages from. Called once at startup with the
/// running config's `build.devUrl`.
///
/// The port used to be the constant alone. A run moved off 1420 (another app's dev server already
/// had it) then loaded its own pages from a port nothing here recognised: the settings window came
/// up blank, and the standalone page was saved into the session as if it were a server.
///
/// The configured port replaces the default rather than joining it: when this run is on 1421,
/// whatever answers on 1420 is some other program's server and must not pass as this app's page.
#[cfg(debug_assertions)]
pub fn set_dev_server(dev_url: Option<&Url>) {
    if let Some(port) = dev_url.and_then(dev_server_port_of) {
        let _ = DEV_SERVER_PORT_IN_USE.set(port);
    }
}

/// The port of a `devUrl` that is a loopback Vite server. Anything else (a remote host, https, no
/// explicit port) is not something this module vouches for, and the default stays.
#[cfg(debug_assertions)]
fn dev_server_port_of(dev_url: &Url) -> Option<u16> {
    (dev_url.scheme() == "http" && matches!(dev_url.host_str(), Some("127.0.0.1") | Some("localhost")))
        .then(|| dev_url.port())
        .flatten()
}

#[cfg(debug_assertions)]
fn dev_server_port() -> u16 {
    DEV_SERVER_PORT_IN_USE.get().copied().unwrap_or(DEV_SERVER_PORT)
}

/// Whether a URL is the app's own page rather than a server.
///
/// macOS serves the app's assets over a custom scheme (`tauri://localhost`), but Windows and Linux
/// use `http://tauri.localhost` — which looks like an ordinary server unless the host is checked.
pub fn is_picker_url(url: &Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") || url.host_str() == Some("tauri.localhost") {
        return true;
    }
    // Under `tauri dev` the app's pages come from Vite over plain http, so they are
    // indistinguishable from a server by scheme alone. Left unchecked the picker lands in the saved
    // session and the next start restores it into the address book, where it stays for good —
    // nothing listens on that port in a packaged build.
    #[cfg(debug_assertions)]
    if matches!(url.host_str(), Some("127.0.0.1") | Some("localhost"))
        && url.port() == Some(dev_server_port())
    {
        return true;
    }
    false
}

/// Whether a URL is served from this app's bundle: what the 단독버전 commands answer to. Narrower than
/// `is_picker_url`, which takes every scheme that is not http(s), `blob:` and `about:blank` included.
pub fn is_bundled_page(url: &Url) -> bool {
    if !crate::ui_update::pages().iter().any(|page| page == url.path())
        || !url.username().is_empty() || url.password().is_some()
        || url.query().is_some() || url.fragment().is_some()
    {
        return false;
    }
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost") && url.port().is_none(),
        "http" => is_dev_server_page(url) || is_webview2_bundle(url),
        _ => false,
    }
}

/// WebView2 (Windows) serves the bundle from `http://tauri.localhost`. Anywhere else that name is a
/// network host, so it is the bundle only on Windows (P2 verify T-1).
#[cfg(windows)]
fn is_webview2_bundle(url: &Url) -> bool {
    url.host_str() == Some("tauri.localhost") && url.port().is_none()
}

#[cfg(not(windows))]
fn is_webview2_bundle(_: &Url) -> bool {
    false
}

/// `yarn dev` serves the app's pages from Vite, which a release build has no reason to trust.
#[cfg(debug_assertions)]
fn is_dev_server_page(url: &Url) -> bool {
    matches!(url.host_str(), Some("127.0.0.1") | Some("localhost")) && url.port() == Some(dev_server_port())
}

#[cfg(not(debug_assertions))]
fn is_dev_server_page(_: &Url) -> bool {
    false
}


#[cfg(test)]
mod tests {
    use super::*;

    /// `DEV_SERVER_PORT` restates what the other two say; a drift would save the picker as a server.
    #[test]
    #[cfg(debug_assertions)]
    fn the_dev_server_port_matches_the_config() {
        let port = DEV_SERVER_PORT.to_string();
        assert!(include_str!("../../../tauri.conf.json").contains(&format!("localhost:{port}")));
        assert!(include_str!("../../../../vite.config.ts").contains(&format!("port: {port}")));
    }

    /// Only a loopback http `devUrl` with a port of its own moves the trusted port.
    #[test]
    #[cfg(debug_assertions)]
    fn the_dev_server_port_comes_from_a_loopback_dev_url() {
        let port = |u: &str| dev_server_port_of(&Url::parse(u).unwrap());
        assert_eq!(port("http://localhost:1421/tracker.html"), Some(1421));
        assert_eq!(port("http://127.0.0.1:1430/"), Some(1430));
        for other in ["https://localhost:1421/", "http://example.com:1421/", "http://localhost/", "tauri://localhost"] {
            assert_eq!(port(other), None, "{other}");
        }
    }
}
