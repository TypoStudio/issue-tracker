//! How the tracker's own server calls are made (IST-122 J): the app's agent with **no redirects**,
//! to `https`, or `http` on loopback only — the rule `server::checks` holds the T3 checks to, for
//! the calls a job, a quick chat or an attachment upload makes.

/// The server's origin as a URL base, when this app may talk to it.
pub fn base_url(origin: &str) -> Result<String, String> {
    let trimmed = origin.trim().trim_end_matches('/');
    let url = url::Url::parse(trimmed).map_err(|_| format!("not a server address: {trimmed}"))?;
    match url.scheme() {
        "https" => Ok(trimmed.to_string()),
        "http" if matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]" | "::1")) => Ok(trimmed.to_string()),
        _ => Err(format!("{trimmed} is neither https nor this computer")),
    }
}

/// The client builder every call starts from. A 3xx is a failure like any other: followed, it would
/// carry a credential to an address nothing checked.
pub fn builder() -> reqwest::ClientBuilder {
    crate::http::builder().redirect(reqwest::redirect::Policy::none())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_https_or_loopback_http_is_a_base() {
        assert_eq!(base_url("https://a.test/").unwrap(), "https://a.test");
        assert!(base_url("http://127.0.0.1:4000").is_ok());
        assert!(base_url("http://a.test").is_err());
        assert!(base_url("file:///etc").is_err());
    }
}
