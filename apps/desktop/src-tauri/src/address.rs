//! The server address: typed by the user or read from the settings file, always checked here before it is used.

use std::fmt;
use url::{Host, Url};

/// Origin of the server's web app (`https://host[:port]`, or `http` on this computer).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerAddress(Url);

#[derive(Debug, PartialEq, Eq)]
pub enum AddressError {
    Empty,
    Invalid,
    Credentials,
    HttpsRequired,
    Reserved,
}

impl fmt::Display for AddressError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Empty => "Bitte die Adresse des Servers eingeben.",
            Self::Invalid => "Das ist keine gültige Adresse. Beispiel: https://rechnung.beispiel.at",
            Self::Credentials => "Die Adresse darf keinen Benutzernamen und kein Passwort enthalten.",
            Self::HttpsRequired => "Die Adresse muss mit https:// beginnen (http:// ist nur für localhost erlaubt).",
            Self::Reserved => "Diese Adresse ist für die App selbst reserviert.",
        })
    }
}

impl ServerAddress {
    /// Accepts an address with or without scheme and keeps only its origin (a pasted link to a page works, too).
    pub fn parse(input: &str) -> Result<Self, AddressError> {
        let input = input.trim();
        if input.is_empty() {
            return Err(AddressError::Empty);
        }
        let url = if input.contains("://") {
            Url::parse(input)
        } else {
            Url::parse(&format!("https://{input}")).and_then(|url| {
                if is_loopback(&url) {
                    Url::parse(&format!("http://{input}"))
                } else {
                    Ok(url)
                }
            })
        }
        .map_err(|_| AddressError::Invalid)?;

        if !url.username().is_empty() || url.password().is_some() {
            return Err(AddressError::Credentials);
        }
        match url.host() {
            None => return Err(AddressError::Invalid),
            // Tauri serves the bundled page and its IPC on `*.localhost` (Windows): never treat such a host as the server.
            Some(Host::Domain(host)) if host.trim_end_matches('.').ends_with(".localhost") => {
                return Err(AddressError::Reserved);
            }
            Some(_) => {}
        }
        match url.scheme() {
            "https" => {}
            "http" if is_loopback(&url) => {}
            "http" => return Err(AddressError::HttpsRequired),
            _ => return Err(AddressError::Invalid),
        }
        Url::parse(&url.origin().ascii_serialization())
            .map(Self)
            .map_err(|_| AddressError::Invalid)
    }

    pub fn url(&self) -> &Url {
        &self.0
    }

    pub fn is_local(&self) -> bool {
        is_loopback(&self.0)
    }

    /// Same scheme, host and port; `blob:` URLs count as the origin that created them.
    pub fn is_origin_of(&self, url: &Url) -> bool {
        self.0.origin() == url.origin()
    }
}

impl fmt::Display for ServerAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0.origin().ascii_serialization())
    }
}

fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(host)) => host == "localhost",
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin(input: &str) -> Result<String, AddressError> {
        ServerAddress::parse(input).map(|address| address.to_string())
    }

    #[test]
    fn keeps_the_origin_only() {
        assert_eq!(
            origin("https://rechnung.beispiel.at").unwrap(),
            "https://rechnung.beispiel.at"
        );
        assert_eq!(
            origin("  HTTPS://Rechnung.Beispiel.at/belege/12?x=1#y ").unwrap(),
            "https://rechnung.beispiel.at"
        );
        assert_eq!(origin("https://beispiel.at:443/").unwrap(), "https://beispiel.at");
        assert_eq!(origin("https://beispiel.at:8443").unwrap(), "https://beispiel.at:8443");
        assert_eq!(origin("https://10.0.0.5").unwrap(), "https://10.0.0.5");
    }

    #[test]
    fn adds_the_scheme() {
        assert_eq!(origin("rechnung.beispiel.at").unwrap(), "https://rechnung.beispiel.at");
        assert_eq!(origin("beispiel.at:8443").unwrap(), "https://beispiel.at:8443");
        assert_eq!(origin("localhost:5173").unwrap(), "http://localhost:5173");
    }

    #[test]
    fn requires_https_except_on_this_computer() {
        assert_eq!(origin("http://beispiel.at"), Err(AddressError::HttpsRequired));
        assert_eq!(origin("http://192.168.0.10:3000"), Err(AddressError::HttpsRequired));
        assert_eq!(origin("http://localhost.beispiel.at"), Err(AddressError::HttpsRequired));
        assert_eq!(origin("http://localhost:5173").unwrap(), "http://localhost:5173");
        assert_eq!(origin("http://127.0.0.1:5173").unwrap(), "http://127.0.0.1:5173");
        assert_eq!(origin("http://[::1]:5173").unwrap(), "http://[::1]:5173");
    }

    #[test]
    fn refuses_everything_else() {
        assert_eq!(origin("   "), Err(AddressError::Empty));
        assert_eq!(origin("https://"), Err(AddressError::Invalid));
        assert_eq!(origin("ftp://beispiel.at"), Err(AddressError::Invalid));
        assert_eq!(origin("file:///etc/passwd"), Err(AddressError::Invalid));
        assert_eq!(origin("javascript:alert(1)"), Err(AddressError::Invalid));
        assert_eq!(origin("tauri://localhost"), Err(AddressError::Invalid));
        assert_eq!(
            origin("https://beispiel.at@boese.example"),
            Err(AddressError::Credentials)
        );
    }

    #[test]
    fn refuses_hosts_that_tauri_treats_as_bundled_content() {
        for host in [
            "http://tauri.localhost",
            "https://tauri.localhost",
            "https://ipc.localhost.",
            "https://TAURI.localhost",
        ] {
            assert_eq!(origin(host), Err(AddressError::Reserved), "{host}");
        }
    }
}
