//! Reachability check: `GET /health` of the API, which answers `{"status":"ok"|"error","db":"up"|"down"}`.

use crate::address::ServerAddress;
use reqwest::{StatusCode, redirect};
use serde::Deserialize;
use std::{fmt, time::Duration};

const PATH: &str = "health";
const MAX_BODY: usize = 16 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum HealthError {
    Unreachable,
    Timeout,
    /// Something answers, but it is not this app.
    NotTheApp,
    Redirect,
    /// The API runs without its database, or the reverse proxy does not reach the API.
    Unhealthy,
}

impl fmt::Display for HealthError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Unreachable => {
                "Es konnte keine sichere Verbindung aufgebaut werden. Bitte Internetverbindung und Adresse prüfen."
            }
            Self::Timeout => "Der Server antwortet nicht (Zeitüberschreitung).",
            Self::NotTheApp => "Unter dieser Adresse antwortet nicht die Rechnungsverwaltung.",
            Self::Redirect => "Diese Adresse leitet auf eine andere weiter. Bitte die endgültige Adresse eingeben.",
            Self::Unhealthy => "Der Server antwortet, ist aber gerade gestört. Bitte später erneut versuchen.",
        })
    }
}

#[derive(Deserialize)]
struct Health {
    status: String,
    db: String,
}

pub async fn check(server: &ServerAddress, timeout: Duration) -> Result<(), HealthError> {
    let mut client = reqwest::Client::builder()
        .timeout(timeout)
        .redirect(redirect::Policy::none());
    if server.is_local() {
        client = client.no_proxy();
    }
    let client = client.build().map_err(|_| HealthError::Unreachable)?;
    let url = server.url().join(PATH).map_err(|_| HealthError::Unreachable)?;
    let failed = |e: reqwest::Error| {
        if e.is_timeout() {
            HealthError::Timeout
        } else {
            HealthError::Unreachable
        }
    };

    let mut response = client.get(url).send().await.map_err(failed)?;
    let status = response.status();
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(failed)? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_BODY {
            break;
        }
    }
    evaluate(status, &body)
}

fn evaluate(status: StatusCode, body: &[u8]) -> Result<(), HealthError> {
    if status.is_redirection() {
        return Err(HealthError::Redirect);
    }
    match serde_json::from_slice::<Health>(body) {
        Ok(health) if status.is_success() && health.status == "ok" && health.db == "up" => Ok(()),
        Ok(_) => Err(HealthError::Unhealthy),
        Err(_) if matches!(status.as_u16(), 502..=504) => Err(HealthError::Unhealthy),
        Err(_) => Err(HealthError::NotTheApp),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(status: u16, body: &str) -> Result<(), HealthError> {
        evaluate(StatusCode::from_u16(status).unwrap(), body.as_bytes())
    }

    #[test]
    fn recognizes_the_app() {
        assert_eq!(answer(200, r#"{"status":"ok","db":"up"}"#), Ok(()));
        assert_eq!(
            answer(503, r#"{"status":"error","db":"down"}"#),
            Err(HealthError::Unhealthy)
        );
        assert_eq!(answer(502, "Bad Gateway"), Err(HealthError::Unhealthy));
        assert_eq!(answer(301, ""), Err(HealthError::Redirect));
    }

    #[test]
    fn refuses_other_servers() {
        // e.g. the web app's index.html, when the reverse proxy does not pass /health on to the API
        assert_eq!(answer(200, "<!doctype html><html></html>"), Err(HealthError::NotTheApp));
        assert_eq!(answer(200, r#"{"ok":true}"#), Err(HealthError::NotTheApp));
        assert_eq!(answer(404, r#"{"error":"not_found"}"#), Err(HealthError::NotTheApp));
    }
}
