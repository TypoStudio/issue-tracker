//! How much of this computer the Standalone server may use: the level the 단독버전 page offers, and
//! how long it may sit unused before the app stops it. Kept beside the package
//! (`<root>/resources.json`) so removing the package or the data keeps it.
//!
//! The app names the level; the server package turns it into numbers (run contract:
//! `STANDALONE_RESOURCES`, and `STANDALONE_DB_CONNECTIONS` / `STANDALONE_DB_CACHE_MB` for `custom`).
//! Only the node flags are the app's own, since it starts the process. A package that predates the
//! level ignores the variables and runs as it always did.

use std::path::Path;

use serde::{Deserialize, Serialize};

const FILE: &str = "resources.json";
pub const CONNECTIONS: (u8, u8) = (2, 10);
pub const CACHE_MB: (u16, u16) = (16, 512);
/// The choices the page offers for `auto_stop_minutes`; 0 is 항상 켜 두기.
pub const AUTO_STOP_CHOICES: [u32; 4] = [10, 30, 60, 0];
const CLIENTS_FILE: &str = "clients-seen";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// As little memory as it can run with; slower under load.
    Saver,
    /// Sized by the server from this computer's memory.
    #[default]
    Normal,
    /// More memory and parallel query, for speed.
    Max,
    /// The two numbers below, as the person set them.
    Custom,
}

impl Level {
    fn as_str(self) -> &'static str {
        match self {
            Level::Saver => "saver",
            Level::Normal => "normal",
            Level::Max => "max",
            Level::Custom => "custom",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Resources {
    pub level: Level,
    /// `custom` only: the most database connections the server keeps open at once.
    pub connections: u8,
    /// `custom` only: the database's shared cache, in MB.
    pub cache_mb: u16,
    /// Stop the server after this many minutes with no window on it and no use; 0 never does.
    pub auto_stop_minutes: u32,
}

impl Default for Resources {
    fn default() -> Self {
        Resources { level: Level::Normal, connections: 4, cache_mb: 32, auto_stop_minutes: 10 }
    }
}

impl Resources {
    /// The numbers kept in the range the server accepts.
    pub fn clamped(self) -> Self {
        Resources {
            level: self.level,
            connections: self.connections.clamp(CONNECTIONS.0, CONNECTIONS.1),
            cache_mb: self.cache_mb.clamp(CACHE_MB.0, CACHE_MB.1),
            auto_stop_minutes: if AUTO_STOP_CHOICES.contains(&self.auto_stop_minutes) { self.auto_stop_minutes } else { 10 },
        }
    }

    /// What the server process is told.
    pub fn env(&self) -> Vec<(&'static str, String)> {
        let mut env = vec![("STANDALONE_RESOURCES", self.level.as_str().to_string())];
        if self.level == Level::Custom {
            env.push(("STANDALONE_DB_CONNECTIONS", self.connections.to_string()));
            env.push(("STANDALONE_DB_CACHE_MB", self.cache_mb.to_string()));
        }
        env
    }

    /// Node's own flags. Below `max`, a small young generation: the server idles most of the time,
    /// and V8's default semi-spaces keep ~20 MB resident for allocation bursts it rarely has.
    pub fn node_args(&self) -> &'static [&'static str] {
        match self.level {
            Level::Max => &[],
            _ => &["--max-semi-space-size=1"],
        }
    }
}

/// The saved level, or the default when there is none or it cannot be read.
pub fn load(root: &Path) -> Resources {
    std::fs::read(root.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Resources>(&bytes).ok())
        .unwrap_or_default()
        .clamped()
}

pub fn save(root: &Path, resources: Resources) -> std::io::Result<Resources> {
    let resources = resources.clamped();
    std::fs::create_dir_all(root)?;
    let tmp = root.join(format!("{FILE}.tmp"));
    std::fs::write(&tmp, serde_json::to_vec_pretty(&resources).expect("plain struct"))?;
    std::fs::rename(&tmp, root.join(FILE))?;
    Ok(resources)
}

/// How many API tokens for outside agents the server last said it had, for deciding at launch, before it runs, whether to
/// start it. None when it never said.
pub fn clients_seen(root: &Path) -> Option<u32> {
    std::fs::read_to_string(root.join(CLIENTS_FILE)).ok()?.trim().parse().ok()
}

pub fn remember_clients(root: &Path, clients: u32) {
    if clients_seen(root) != Some(clients) {
        let _ = std::fs::write(root.join(CLIENTS_FILE), clients.to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_broken_is_normal() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path()), Resources::default());
        std::fs::write(dir.path().join(FILE), b"{not json").unwrap();
        assert_eq!(load(dir.path()), Resources::default());
    }

    #[test]
    fn saved_level_comes_back_in_range() {
        let dir = tempfile::tempdir().unwrap();
        let saved = save(dir.path(), Resources { level: Level::Custom, connections: 1, cache_mb: 9999, auto_stop_minutes: 7 }).unwrap();
        assert_eq!(saved, Resources { level: Level::Custom, connections: 2, cache_mb: 512, auto_stop_minutes: 10 });
        assert_eq!(load(dir.path()), saved);
    }

    #[test]
    fn a_file_from_before_auto_stop_gets_the_default_and_clients_are_remembered() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FILE), br#"{"level":"saver","connections":2,"cacheMb":16}"#).unwrap();
        assert_eq!(load(dir.path()).auto_stop_minutes, 10);
        assert_eq!(clients_seen(dir.path()), None);
        remember_clients(dir.path(), 3);
        assert_eq!(clients_seen(dir.path()), Some(3));
    }

    #[test]
    fn only_custom_sends_numbers_and_max_keeps_node_defaults() {
        let custom = Resources { level: Level::Custom, connections: 6, cache_mb: 64, ..Resources::default() };
        assert_eq!(
            custom.env(),
            vec![
                ("STANDALONE_RESOURCES", "custom".to_string()),
                ("STANDALONE_DB_CONNECTIONS", "6".to_string()),
                ("STANDALONE_DB_CACHE_MB", "64".to_string()),
            ]
        );
        let saver = Resources { level: Level::Saver, ..custom };
        assert_eq!(saver.env(), vec![("STANDALONE_RESOURCES", "saver".to_string())]);
        assert!(Resources { level: Level::Max, ..custom }.node_args().is_empty());
        assert_eq!(saver.node_args(), ["--max-semi-space-size=1"]);
    }
}
