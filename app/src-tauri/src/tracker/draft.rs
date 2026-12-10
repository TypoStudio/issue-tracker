//! `<scheme>://draft` (IST-122 D): what a third-party page outside the app gets — a link that fills a
//! composer in one of this app's server windows, and nothing else. Ported from the v1 app's
//! `desktop/src-tauri/src/auth/deeplink.rs` (RLY-3-9).
//!
//! ```text
//! <scheme>://draft?deployment=<origin>&issue=<CODE>&text=<≤2 KiB>&source=<page origin>
//! ```
//!
//! The site widget's loader (`web/src/widget/loader.ts`) makes one when the page is not in this app's
//! own external window. The order of the checks is the security property, and it is what the tests
//! pin:
//!
//! 1. **`deployment` is a server the user connected to on the picker** (`servers::link_target`), and
//!    is checked before anything else happens. Not "a valid origin", not "ask the user": this link
//!    arrives from a page on somebody else's site, and a dialog it could raise is a dialog it could
//!    raise a hundred times. An unknown server is logged and dropped — no window, no draft.
//! 2. **`issue` is an issue code**, by shape. It ends up in the address the app opens.
//! 3. **`text` is capped and stripped**: 2 KiB as it arrived, and no control or invisible formatting
//!    characters but a newline and a tab ([`strip_invisible`]). It is written into a composer in front
//!    of a person, and then perhaps to an agent: what the person cannot see must not be there.
//! 4. **`source` is recorded, never trusted.** A page can claim any origin; the composer shows it as a
//!    claim, and it decides nothing. Anything that is not an http(s) origin is dropped.
//! 5. **One link per [`LINK_INTERVAL`].** A page needs no gesture to fire the scheme again and again.
//!
//! Then the text is put **in this app's memory**, and a server window on that origin is sent to
//! `<origin>/agent/draft?issue=…&draft=dft_…` — a window already on that page, or the picker, else a
//! new tab beside the front window (`servers::open_link_beside`): a page the user is working in is
//! never moved. The text never rides that address: an address lands in history and in logs. The page
//! fetches it with `tracker.draft.take` ([`crate::tracker::protocol::draft`]) over the window's own
//! agent connection, and the draft is filed under **that window**: only the document the window's
//! agent approval is for — on that origin, as whichever account the window is attached as when it
//! asks — takes it, once, within [`DRAFT_TTL_MS`]. The link names no account, so no other binding is
//! there to make. v1 opened the system browser and handed the draft to any browser paired with the
//! server; the app's server windows are where its agent is now.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand_core::{OsRng, RngCore};

/// The deep-link action this module answers to.
pub const DRAFT_ACTION: &str = "draft";

/// How much draft text the link may carry, in bytes as it arrived. A page selection, not a document.
pub const MAX_TEXT_BYTES: usize = 2 * 1024;

/// How long a stored draft stays takeable: long enough for a window to load and sign in, short enough
/// that an app nobody looked at is not holding a page's text.
pub const DRAFT_TTL_MS: u64 = 10 * 60 * 1000;

/// `dft_` + 22 base64url characters.
pub const DRAFT_ID_PREFIX: &str = "dft_";

/// The path on the server's web app that takes the draft and fills the composer.
pub const DRAFT_PATH: &str = "/agent/draft";

/// A claimed source longer than this is no origin anyone types.
const MAX_SOURCE_BYTES: usize = 256;

/// At most one link handled per this long; the rest are dropped.
pub const LINK_INTERVAL: std::time::Duration = std::time::Duration::from_secs(3);

/// Most drafts held at once. Every one is an unopened link; without a cap a page that emits links in
/// a loop would grow this map for as long as the app runs.
const MAX_DRAFTS: usize = 32;

// ---------------------------------------------------------------------------
// The link
// ---------------------------------------------------------------------------

/// A parsed, validated `draft` link. Holding one means the grammar was met — not that the server is
/// one the user connected to, which [`handle_link`] asks first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DraftLink {
    /// The server, as an origin (`https://host[:port]`).
    pub origin: String,
    pub issue_code: String,
    /// Already capped and stripped of control characters.
    pub text: String,
    /// The origin the page says it is. Recorded, never trusted; absent when not given.
    pub source: Option<String>,
}

/// Parses a `draft` link of the scheme prefix `prefix` (`<scheme>://`), or `None` for anything that is
/// not one — another action, a missing or malformed parameter, a server that is not an http(s)
/// origin, an issue code of the wrong shape, text over the cap.
///
/// Taken apart by hand: a custom scheme has no authority, so `<scheme>://draft?x` reads with "draft"
/// as the host in some stacks and as the first path segment in others, and both are the same link.
pub fn parse_draft_link(prefix: &str, url: &str) -> Option<DraftLink> {
    if prefix.is_empty() {
        return None;
    }
    let rest = url.strip_prefix(prefix)?;
    let (path, query) = match rest.split_once('?') {
        Some((path, query)) => (path, query.split('#').next().unwrap_or_default()),
        None => (rest.split('#').next().unwrap_or_default(), ""),
    };
    let action = path.trim_matches('/').split('/').next().unwrap_or_default();
    if !action.eq_ignore_ascii_case(DRAFT_ACTION) {
        return None;
    }

    let (mut deployment, mut issue, mut text, mut source) = (None, None, None, None);
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match key.as_ref() {
            "deployment" => deployment = Some(value.into_owned()),
            "issue" => issue = Some(value.into_owned()),
            "text" => text = Some(value.into_owned()),
            "source" => source = Some(value.into_owned()),
            // Ignored rather than refused: a parameter a later page adds must not break this build.
            _ => {}
        }
    }

    let issue_code = issue?;
    if !is_issue_code(&issue_code) {
        return None;
    }
    // Measured on what arrived, not on what survives stripping — otherwise 2 KiB of NULs would pass
    // as an empty draft and a page would have found a way to spend the cap.
    let raw_text = text.unwrap_or_default();
    if raw_text.len() > MAX_TEXT_BYTES {
        return None;
    }
    Some(DraftLink {
        origin: http_origin(&deployment?)?,
        issue_code,
        text: strip_invisible(&raw_text),
        source: source.as_deref().filter(|s| s.len() <= MAX_SOURCE_BYTES).and_then(http_origin),
    })
}

/// The origin of an http(s) address, or `None`: a draft opens a server window, and a server is an
/// http(s) origin.
fn http_origin(value: &str) -> Option<String> {
    let url = url::Url::parse(value).ok()?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none_or(str::is_empty) {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

/// `^[A-Z][A-Z0-9]{1,9}-[0-9]{1,6}(-[0-9]{1,4})?$` — an issue code, a sub-issue included.
fn is_issue_code(code: &str) -> bool {
    let mut parts = code.split('-');
    let (Some(prefix), Some(number)) = (parts.next(), parts.next()) else {
        return false;
    };
    let sub = parts.next();
    if parts.next().is_some() || !(2..=10).contains(&prefix.len()) {
        return false;
    }
    let mut chars = prefix.chars();
    if !chars.next().is_some_and(|c| c.is_ascii_uppercase()) || !chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()) {
        return false;
    }
    let digits = |value: &str, max: usize| (1..=max).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit());
    digits(number, 6) && sub.is_none_or(|s| digits(s, 4))
}

/// Drops control characters and the invisible formatting ones — bidi controls, zero-width characters,
/// the byte-order mark, interlinear annotation and tag characters — keeping the two a person types on
/// purpose. `\r` goes too, which collapses CRLF to LF. A terminal escape, a NUL or text hidden in tag
/// characters would be a page we do not control deciding what a person reads, or what an agent reads
/// that the person did not. Also used for the site widget's text (`tracker::widget`).
pub fn strip_invisible(raw: &str) -> String {
    raw.chars()
        .filter(|&c| {
            c == '\n'
                || c == '\t'
                || !(c.is_control()
                    || matches!(c as u32, 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x2064 | 0x2066..=0x2069
                        | 0xFEFF | 0xFFF9..=0xFFFB | 0xE0000..=0xE007F))
        })
        .collect()
}

/// Whether a link may be handled now. Records it when the answer is yes.
fn admit_link(last: &Mutex<Option<std::time::Instant>>, now: std::time::Instant) -> bool {
    let Ok(mut last) = last.lock() else {
        return false;
    };
    if last.is_some_and(|at| now.saturating_duration_since(at) < LINK_INTERVAL) {
        return false;
    }
    *last = Some(now);
    true
}

// ---------------------------------------------------------------------------
// The drafts
// ---------------------------------------------------------------------------

/// One stored draft.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Draft {
    /// The server whose link made it.
    pub origin: String,
    pub issue_code: String,
    pub text: String,
    pub source_origin: Option<String>,
    pub created_at_ms: u64,
    /// The server window it was opened in ([`DraftStore::bind`]); none until the window is chosen, and
    /// then nobody takes it.
    pub window: Option<String>,
}

/// The drafts waiting to be taken. In memory only — a draft is a half-written message, not a record,
/// and one that outlived a restart would be a page's text sitting on disk.
#[derive(Debug, Default)]
pub struct DraftStore {
    inner: Mutex<HashMap<String, Draft>>,
}

impl DraftStore {
    pub fn new() -> DraftStore {
        DraftStore::default()
    }

    /// Stores a draft at `now_ms` and answers its id. The oldest goes first when the store is full, so
    /// a burst of links cannot push out the draft the user is about to open by arriving after it.
    pub fn put_at(&self, draft: Draft, now_ms: u64) -> String {
        let id = mint_id();
        let mut held = self.inner.lock().expect("draft store lock");
        held.retain(|_, d| !expired(d, now_ms));
        while held.len() >= MAX_DRAFTS {
            let Some(oldest) = held.iter().min_by_key(|(_, d)| d.created_at_ms).map(|(k, _)| k.clone()) else {
                break;
            };
            held.remove(&oldest);
        }
        held.insert(id.clone(), draft);
        id
    }

    /// Files the draft under the server window it was opened in.
    pub fn bind(&self, draft_id: &str, window: &str) {
        if let Some(draft) = self.inner.lock().expect("draft store lock").get_mut(draft_id) {
            draft.window = Some(window.to_string());
        }
    }

    /// Hands the draft over **once** to the window it was filed under, on the server whose link made
    /// it. `None` for an unknown, expired or taken id, another server's, or one asked for from any
    /// other window — and those last two stay where they are rather than be consumed by a request
    /// that was not allowed to see them.
    pub fn take_at(&self, origin: &str, window: Option<&str>, draft_id: &str, now_ms: u64) -> Option<Draft> {
        let mut held = self.inner.lock().expect("draft store lock");
        held.retain(|_, d| !expired(d, now_ms));
        let draft = held.get(draft_id)?;
        if draft.origin != origin || draft.window.is_none() || draft.window.as_deref() != window {
            return None;
        }
        held.remove(draft_id)
    }

    /// How many drafts are held.
    pub fn len(&self) -> usize {
        self.inner.lock().expect("draft store lock").len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

fn expired(draft: &Draft, now_ms: u64) -> bool {
    now_ms.saturating_sub(draft.created_at_ms) >= DRAFT_TTL_MS
}

/// The one store the deep link writes into and `tracker.draft.take` reads from. Process-wide because
/// its two ends never meet: the link arrives on the deep-link callback, the command runs in the
/// command core built before any link existed.
pub fn drafts() -> &'static DraftStore {
    static DRAFTS: OnceLock<DraftStore> = OnceLock::new();
    DRAFTS.get_or_init(DraftStore::new)
}

fn mint_id() -> String {
    let mut raw = [0u8; 16];
    OsRng.fill_bytes(&mut raw);
    format!("{DRAFT_ID_PREFIX}{}", URL_SAFE_NO_PAD.encode(raw))
}

/// Whether `value` has the shape of a draft id.
pub fn is_draft_id(value: &str) -> bool {
    value
        .strip_prefix(DRAFT_ID_PREFIX)
        .is_some_and(|body| body.len() == 22 && body.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

/// The address the server window is sent to: the draft's id, never its text.
pub fn draft_address(origin: &str, issue_code: &str, draft_id: &str) -> String {
    let encode = |v: &str| url::form_urlencoded::byte_serialize(v.as_bytes()).collect::<String>();
    format!("{origin}{DRAFT_PATH}?issue={}&draft={}", encode(issue_code), encode(draft_id))
}

// ---------------------------------------------------------------------------
// The flow
// ---------------------------------------------------------------------------

/// Handles one `<scheme>://draft` link: validate, check the server, store the text, show it in a
/// server window. Every refusal goes to the log and none to the page — a link that reports why it was
/// refused is a link a page can probe with. The text is never logged.
#[cfg(feature = "servers")]
pub fn handle_link(app: &tauri::AppHandle, url: &str) {
    const PREFIX: &str = env!("BRAND_DEEP_LINK_PREFIX");
    static LAST_LINK: Mutex<Option<std::time::Instant>> = Mutex::new(None);
    if !admit_link(&LAST_LINK, std::time::Instant::now()) {
        eprintln!("[relay] 초안 링크 거부: 너무 잦습니다");
        return;
    }
    let Some(link) = parse_draft_link(PREFIX, url) else {
        eprintln!("[relay] 초안 링크 거부: 링크를 읽을 수 없습니다");
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        use crate::shell::servers;
        // Before anything is stored or raised: a page on somebody else's site does not get to bring
        // up a window by naming a server the user has not connected to here.
        if let Err(e) = servers::link_target(&app, &link.origin).await {
            eprintln!("[relay] 초안 링크 거부: {e}");
            return;
        }
        // The link may be what started the app: the window it belongs in may be on its way back.
        crate::shell::ensure_session_restored(&app).await;
        let store = drafts();
        let draft_id = store.put_at(
            Draft {
                origin: link.origin.clone(),
                issue_code: link.issue_code.clone(),
                text: link.text,
                source_origin: link.source,
                created_at_ms: now_ms(),
                window: None,
            },
            now_ms(),
        );
        match servers::open_link_beside(&app, &draft_address(&link.origin, &link.issue_code, &draft_id)).await {
            Ok(label) => {
                store.bind(&draft_id, &label);
                eprintln!("[relay] 초안을 {} 의 창 {label} 에 열었습니다", link.origin);
            }
            Err(e) => eprintln!("[relay] 초안 링크를 열지 못했습니다: {e}"),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const PREFIX: &str = "brand://";
    const A: &str = "https://issue.example-a.test";
    const B: &str = "https://issue.example-b.test";

    fn encode(v: &str) -> String {
        url::form_urlencoded::byte_serialize(v.as_bytes()).collect()
    }

    fn link(deployment: &str, issue: &str, text: &str) -> String {
        format!(
            "brand://draft?deployment={}&issue={issue}&text={}&source={}",
            encode(deployment),
            encode(text),
            encode("https://admin.customer.test"),
        )
    }

    fn draft(created_at_ms: u64) -> Draft {
        Draft {
            origin: A.into(),
            issue_code: "DEV-1".into(),
            text: "hello".into(),
            source_origin: Some("https://admin.customer.test".into()),
            created_at_ms,
            window: Some("main".into()),
        }
    }

    // -- the grammar ---------------------------------------------------------

    #[test]
    fn parses_both_spellings_of_the_action() {
        for url in [
            "brand://draft?deployment=https%3A%2F%2Fa.test&issue=DEV-1",
            "brand:///draft?deployment=https%3A%2F%2Fa.test&issue=DEV-1",
            "brand://DRAFT?deployment=https%3A%2F%2Fa.test&issue=DEV-1",
        ] {
            let parsed = parse_draft_link(PREFIX, url).unwrap_or_else(|| panic!("{url}"));
            assert_eq!(parsed.issue_code, "DEV-1");
            assert_eq!(parsed.origin, "https://a.test");
            assert!(parsed.text.is_empty());
        }
        assert!(parse_draft_link(PREFIX, "brand://pair?pairingId=x").is_none());
        assert!(parse_draft_link(PREFIX, "brand://open?url=https%3A%2F%2Fa.test").is_none());
        assert!(parse_draft_link(PREFIX, "other://draft?deployment=https%3A%2F%2Fa.test&issue=DEV-1").is_none());
        assert!(parse_draft_link("", "draft?deployment=https%3A%2F%2Fa.test&issue=DEV-1").is_none());
    }

    #[test]
    fn the_server_is_an_http_origin_and_nothing_else() {
        for (given, origin) in [
            ("https://a.test/", "https://a.test"),
            ("https://a.test/acme/issues?x=1", "https://a.test"),
            ("http://localhost:5173", "http://localhost:5173"),
            ("HTTPS://A.TEST:443", "https://a.test"),
        ] {
            assert_eq!(parse_draft_link(PREFIX, &link(given, "DEV-1", "hi")).map(|l| l.origin).as_deref(), Some(origin), "{given}");
        }
        for bad in ["file:///etc/passwd", "javascript:alert(1)", "brand://open", "data:text/html,x", "not a url", ""] {
            assert!(parse_draft_link(PREFIX, &link(bad, "DEV-1", "hi")).is_none(), "{bad}");
        }
        assert!(parse_draft_link(PREFIX, "brand://draft?issue=DEV-1").is_none(), "no server at all");
    }

    #[test]
    fn accepts_issue_codes_and_refuses_everything_else() {
        for good in ["DEV-1", "FON-123", "DEV-1284-2", "AB1-999999", "ABCDEFGHIJ-1"] {
            assert!(is_issue_code(good), "{good}");
        }
        for bad in [
            "dev-1", "D-1", "ABCDEFGHIJK-1", "DEV-", "DEV-1234567", "DEV-1-2-3", "DEV-1-12345", "DEV-1x", "1EV-1",
            "../../etc/hosts", "DEV-1 OR 1=1", "",
        ] {
            assert!(!is_issue_code(bad), "{bad}");
        }
        assert!(parse_draft_link(PREFIX, &link(A, "not-an-issue", "hi")).is_none());
    }

    #[test]
    fn text_over_the_cap_does_not_parse() {
        assert!(parse_draft_link(PREFIX, &link(A, "DEV-1", &"x".repeat(MAX_TEXT_BYTES))).is_some());
        assert!(parse_draft_link(PREFIX, &link(A, "DEV-1", &"x".repeat(MAX_TEXT_BYTES + 1))).is_none());
        // Measured as it arrived: NULs that stripping would remove still count.
        assert!(parse_draft_link(PREFIX, &link(A, "DEV-1", &"\u{0}".repeat(MAX_TEXT_BYTES + 1))).is_none());
    }

    #[test]
    fn control_characters_are_stripped_and_newlines_are_not() {
        let parsed = parse_draft_link(PREFIX, &link(A, "DEV-1", "before\u{0}\u{7}\u{1b}[31mred\r\nafter\tend")).expect("parses");
        assert_eq!(parsed.text, "before[31mred\nafter\tend");
        // Invisible formatting: bidi overrides, zero-width characters, a BOM and tag characters.
        let hidden = "a\u{202e}b\u{200b}c\u{2066}d\u{feff}e\u{e0041}\u{e0042}f\u{2063}g";
        assert_eq!(parse_draft_link(PREFIX, &link(A, "DEV-1", hidden)).expect("parses").text, "abcdefg");
        assert_eq!(strip_invisible("한글 ✓ é"), "한글 ✓ é", "visible text stays");
    }

    #[test]
    fn the_source_is_kept_as_a_claim_and_an_empty_one_is_dropped() {
        let parsed = parse_draft_link(PREFIX, &link(A, "DEV-1", "hi")).expect("parses");
        assert_eq!(parsed.source.as_deref(), Some("https://admin.customer.test"));
        let no_source = format!("brand://draft?deployment={}&issue=DEV-1&source=", encode(A));
        assert_eq!(parse_draft_link(PREFIX, &no_source).expect("parses").source, None);
        // Kept as an origin only: a path is cut, and anything else is no claim at all.
        let with = |source: &str| format!("brand://draft?deployment={}&issue=DEV-1&source={}", encode(A), encode(source));
        assert_eq!(parse_draft_link(PREFIX, &with("https://x.test/a/b")).expect("parses").source.as_deref(), Some("https://x.test"));
        for bad in ["Trusted by your admin", "javascript:alert(1)", &format!("https://{}.test", "x".repeat(300))] {
            assert_eq!(parse_draft_link(PREFIX, &with(bad)).and_then(|l| l.source), None, "{bad:.40}");
        }
    }

    #[test]
    fn one_link_is_handled_per_interval() {
        let last = Mutex::new(None);
        let now = std::time::Instant::now();
        assert!(admit_link(&last, now));
        assert!(!admit_link(&last, now + std::time::Duration::from_millis(500)));
        assert!(admit_link(&last, now + LINK_INTERVAL));
    }

    #[test]
    fn the_address_carries_the_id_and_never_the_text() {
        let address = draft_address(A, "DEV-1284", "dft_AAAAAAAAAAAAAAAAAAAAAA");
        assert_eq!(address, format!("{A}/agent/draft?issue=DEV-1284&draft=dft_AAAAAAAAAAAAAAAAAAAAAA"));
    }

    // -- the store -----------------------------------------------------------

    #[test]
    fn a_draft_is_taken_once_by_the_window_it_was_opened_in() {
        let store = DraftStore::new();
        let id = store.put_at(Draft { window: None, ..draft(0) }, 0);
        assert!(store.take_at(A, Some("main"), &id, 1).is_none(), "not yet filed under a window");
        store.bind(&id, "main");
        assert!(store.take_at(A, Some("server-2"), &id, 1).is_none(), "another window");
        assert!(store.take_at(A, None, &id, 1).is_none(), "no window at all");
        let taken = store.take_at(A, Some("main"), &id, 1).expect("its own window");
        assert_eq!((taken.issue_code.as_str(), taken.text.as_str()), ("DEV-1", "hello"));
        assert_eq!(taken.source_origin.as_deref(), Some("https://admin.customer.test"));
        assert!(store.take_at(A, Some("main"), &id, 1).is_none(), "taken means gone");
    }

    #[test]
    fn a_draft_belongs_to_the_server_whose_link_made_it() {
        let store = DraftStore::new();
        let id = store.put_at(draft(0), 0);
        assert!(store.take_at(B, Some("main"), &id, 0).is_none());
        assert!(store.take_at(A, Some("main"), &id, 0).is_some(), "and is still there for its own");
    }

    #[test]
    fn a_draft_expires() {
        let store = DraftStore::new();
        let id = store.put_at(draft(0), 0);
        assert!(store.take_at(A, Some("main"), &id, DRAFT_TTL_MS - 1).is_some());
        let id = store.put_at(draft(0), 0);
        assert!(store.take_at(A, Some("main"), &id, DRAFT_TTL_MS).is_none());
        assert!(store.is_empty(), "an expired draft is dropped, not kept");
    }

    #[test]
    fn the_map_is_bounded() {
        let store = DraftStore::new();
        let ids: Vec<String> = (0..(MAX_DRAFTS as u64 + 5)).map(|i| store.put_at(draft(i), i)).collect();
        assert_eq!(store.len(), MAX_DRAFTS);
        let now = MAX_DRAFTS as u64 + 5;
        assert!(store.take_at(A, Some("main"), &ids[0], now).is_none(), "the oldest went");
        assert!(store.take_at(A, Some("main"), ids.last().expect("id"), now).is_some(), "the newest stayed");
    }

    #[test]
    fn ids_are_the_protocol_shape() {
        let id = mint_id();
        assert!(is_draft_id(&id), "{id}");
        assert_ne!(mint_id(), mint_id());
        for bad in ["dft_short", "dft_AAAAAAAAAAAAAAAAAAAAA!", "cmd_AAAAAAAAAAAAAAAAAAAAAA", "", "dft_"] {
            assert!(!is_draft_id(bad), "{bad}");
        }
    }
}
