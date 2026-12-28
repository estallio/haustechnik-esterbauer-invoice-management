//! The server address in the app's settings folder (`server.json`).

use crate::address::ServerAddress;
use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path};

const FILE: &str = "server.json";

#[derive(Serialize, Deserialize)]
struct Settings {
    address: String,
}

/// `None` when nothing is stored or the stored value is no longer valid (the file may have been edited by hand).
pub fn load(dir: &Path) -> Option<ServerAddress> {
    let text = fs::read_to_string(dir.join(FILE)).ok()?;
    let settings: Settings = serde_json::from_str(&text).ok()?;
    ServerAddress::parse(&settings.address).ok()
}

pub fn save(dir: &Path, server: &ServerAddress) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let text = serde_json::to_string_pretty(&Settings {
        address: server.to_string(),
    })?;
    // Write and rename, so an interrupted write does not lose the old address.
    let temporary = dir.join(format!("{FILE}.tmp"));
    fs::write(&temporary, text)?;
    fs::rename(temporary, dir.join(FILE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_and_validates() {
        let dir = std::env::temp_dir().join(format!("hte-desktop-test-{}", std::process::id()));
        assert_eq!(load(&dir), None);
        let server = ServerAddress::parse("https://rechnung.beispiel.at").unwrap();
        save(&dir, &server).unwrap();
        save(&dir, &server).unwrap();
        assert_eq!(load(&dir), Some(server));
        for broken in [
            r#"{"address":"http://beispiel.at"}"#,
            r#"{"address":"file:///etc/passwd"}"#,
            "{}",
            "x",
        ] {
            fs::write(dir.join(FILE), broken).unwrap();
            assert_eq!(load(&dir), None, "{broken}");
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}
