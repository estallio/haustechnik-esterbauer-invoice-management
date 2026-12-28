//! What a window that shows the server's web app may load, open, download and use.

use crate::address::ServerAddress;
use url::Url;

#[derive(Debug, PartialEq, Eq)]
pub enum Navigation {
    /// The server's origin (pages, PDFs, `blob:` previews).
    Stay,
    /// Any other website: opens in the default browser.
    Browser,
    Refuse,
}

pub fn decide(server: &ServerAddress, target: &Url) -> Navigation {
    match target.scheme() {
        "http" | "https" if server.is_origin_of(target) => Navigation::Stay,
        "http" | "https" => Navigation::Browser,
        // The PDF preview is an iframe with a blob URL (WebKit reports navigations of frames, too).
        "blob" if server.is_origin_of(target) => Navigation::Stay,
        "about" if matches!(target.path(), "blank" | "srcdoc") => Navigation::Stay,
        _ => Navigation::Refuse,
    }
}

/// Files of other websites are not downloaded by the app. Schemes other than http(s) are the web app's own content
/// (`blob:`) or the PDF viewer of the WebView ("save").
pub fn may_download(server: &ServerAddress, source: &Url) -> bool {
    !matches!(source.scheme(), "http" | "https") || server.is_origin_of(source)
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, PartialEq, Eq)]
pub enum Permission {
    Allow,
    /// The WebView's own prompt.
    Ask,
    Deny,
}

/// Permission requests of WebView2: the microphone for the server without a prompt, nothing for other origins.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn permission(server: &ServerAddress, requested_by: &str, microphone: bool) -> Permission {
    match Url::parse(requested_by) {
        Ok(url) if server.is_origin_of(&url) => {
            if microphone {
                Permission::Allow
            } else {
                Permission::Ask
            }
        }
        _ => Permission::Deny,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server() -> ServerAddress {
        ServerAddress::parse("https://rechnung.beispiel.at").unwrap()
    }

    fn go(target: &str) -> Navigation {
        decide(&server(), &Url::parse(target).unwrap())
    }

    #[test]
    fn stays_on_the_server() {
        assert_eq!(go("https://rechnung.beispiel.at/"), Navigation::Stay);
        assert_eq!(
            go("https://rechnung.beispiel.at:443/api/documents/1/preview.pdf"),
            Navigation::Stay
        );
        assert_eq!(go("blob:https://rechnung.beispiel.at/7f1c#toolbar=0"), Navigation::Stay);
        assert_eq!(go("about:blank"), Navigation::Stay);
        assert_eq!(go("about:srcdoc"), Navigation::Stay);
    }

    #[test]
    fn opens_other_websites_in_the_browser() {
        for target in [
            "https://www.beispiel.at/",
            "http://rechnung.beispiel.at/",
            "https://rechnung.beispiel.at:8443/",
            "https://rechnung.beispiel.at.boese.example/",
            "https://rechnung.beispiel.at@boese.example/",
        ] {
            assert_eq!(go(target), Navigation::Browser, "{target}");
        }
    }

    #[test]
    fn refuses_other_schemes() {
        for target in [
            "file:///etc/passwd",
            "tauri://localhost/index.html",
            "ms-settings:privacy",
            "mailto:a@beispiel.at",
            "javascript:alert(1)",
            "data:text/html,x",
            "blob:https://boese.example/1",
            "blob:null/1",
            "about:config",
        ] {
            assert_eq!(go(target), Navigation::Refuse, "{target}");
        }
    }

    #[test]
    fn downloads_only_from_the_server() {
        let may = |source: &str| may_download(&server(), &Url::parse(source).unwrap());
        assert!(may("https://rechnung.beispiel.at/api/files/1/content"));
        assert!(may("blob:https://rechnung.beispiel.at/1"));
        assert!(!may("https://boese.example/setup.exe"));
    }

    #[test]
    fn grants_the_microphone_to_the_server_only() {
        let ask = |origin: &str, microphone| permission(&server(), origin, microphone);
        assert_eq!(ask("https://rechnung.beispiel.at/", true), Permission::Allow);
        assert_eq!(ask("https://rechnung.beispiel.at/", false), Permission::Ask);
        assert_eq!(ask("https://boese.example/", true), Permission::Deny);
        assert_eq!(ask("https://boese.example/", false), Permission::Deny);
        assert_eq!(ask("", true), Permission::Deny);
    }
}
