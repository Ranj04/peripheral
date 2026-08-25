// Keychain-backed secret storage (Track C, C1 / ADR-009).
//
// tauri-plugin-keychain 2.0.2 registers no commands on desktop, so this is a
// first-party command surface over the `keyring` crate. It backs two stores
// that were previously plaintext:
//
//   * the BYOK provider secrets the frontend kept in localStorage, via the
//     `keychain_get` / `keychain_save` / `keychain_remove` commands, and
//   * the license data from secure_storage.json, via the internal
//     `load_secure_storage` / `store_secure_storage` helpers used by
//     activate.rs and api.rs.
//
// Secrets must never reach a log line or an error string: every error path in
// this file forwards only our own messages or keyring's Display output (which
// does not print credential data), never the stored values.

use keyring::Entry;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// The localStorage keys the frontend may mirror into the Keychain. Anything
/// else is rejected so the IPC surface cannot be used as a general probe of
/// the app's Keychain entries.
const FRONTEND_KEYS: &[&str] = &[
    "curl_custom_ai_providers",
    "curl_custom_speech_providers",
    "curl_selected_ai_provider",
    "curl_selected_stt_provider",
];

/// Keychain account holding the license blob previously kept in
/// secure_storage.json. Deliberately absent from FRONTEND_KEYS: the license
/// store is reachable only through the secure_storage_* commands.
const SECURE_STORAGE_KEY: &str = "secure_storage";

// No Debug derive: this struct holds the license key, and a stray `{:?}` in
// an error path must not be able to print it. PartialEq exists solely so a
// surviving legacy file can be compared against the Keychain copy before
// deletion; it prints nothing.
#[derive(Serialize, Deserialize, Default, PartialEq)]
pub struct SecureStorage {
    pub license_key: Option<String>,
    pub instance_id: Option<String>,
    pub selected_pluely_model: Option<String>,
}

pub enum LoadedStorage {
    Found(SecureStorage),
    Absent,
    /// secure_storage.json exists but does not parse. The payload is the
    /// serde error text (position information only, never file content).
    CorruptLegacy(String),
}

/// Minimal seam over the OS keychain so the migration logic is testable from
/// `cargo test` without touching the real Keychain.
pub trait SecretStore {
    fn get(&self, key: &str) -> Result<Option<String>, String>;
    fn set(&self, key: &str, value: &str) -> Result<(), String>;
    fn delete(&self, key: &str) -> Result<(), String>;
}

pub struct KeychainStore {
    service: String,
}

impl KeychainStore {
    pub fn from_app(app: &AppHandle) -> Self {
        Self {
            service: app.config().identifier.clone(),
        }
    }
}

fn entry(service: &str, key: &str) -> Result<Entry, String> {
    Entry::new(service, key).map_err(|e| format!("Keychain unavailable: {}", e))
}

impl SecretStore for KeychainStore {
    fn get(&self, key: &str) -> Result<Option<String>, String> {
        match entry(&self.service, key)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            // BadEncoding carries the raw stored bytes. Its Display does not
            // print them, but never forward that variant anyway.
            Err(keyring::Error::BadEncoding(_)) => {
                Err("Keychain entry is not valid UTF-8".to_string())
            }
            Err(e) => Err(format!("Keychain read failed: {}", e)),
        }
    }

    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        entry(&self.service, key)?
            .set_password(value)
            .map_err(|e| format!("Keychain write failed: {}", e))
    }

    fn delete(&self, key: &str) -> Result<(), String> {
        match entry(&self.service, key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("Keychain delete failed: {}", e)),
        }
    }
}

/// Path of the plaintext store this module replaces. Still consulted so users
/// upgrading from the file-based store come across with their license intact.
pub fn legacy_storage_path(app: &AppHandle) -> Result<PathBuf, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {}", e))?;

    fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data directory: {}", e))?;

    Ok(app_data_dir.join("secure_storage.json"))
}

/// Load license storage: the Keychain first, then the legacy plaintext file.
/// Finding a legacy file migrates it into the Keychain; the file is deleted
/// only after the Keychain write is read back and matches. On any migration
/// failure the file stays put and migration is retried on the next load.
/// A deletion that failed after a verified migration is retried on every
/// later load — but only when the file still matches the Keychain copy
/// field for field. A file that differs was not written by our migration
/// (e.g. a downgrade to a file-based release saved a different license), so
/// which copy the user wants is unknowable here: the file is preserved and
/// the mismatch reported, never resolved by deletion.
pub fn load_secure_storage(
    store: &dyn SecretStore,
    legacy_path: &Path,
) -> Result<LoadedStorage, String> {
    if let Some(json) = store.get(SECURE_STORAGE_KEY)? {
        let storage: SecureStorage = serde_json::from_str(&json)
            .map_err(|e| format!("Failed to parse storage file: {}", e))?;
        if legacy_file_matches(legacy_path, &storage) {
            remove_legacy_file(legacy_path);
        } else if legacy_path.exists() {
            // Deliberately content-free: which values differ must never
            // reach a log line.
            eprintln!(
                "secure_storage.json does not match the Keychain copy; keeping the file untouched"
            );
        }
        return Ok(LoadedStorage::Found(storage));
    }

    if !legacy_path.exists() {
        return Ok(LoadedStorage::Absent);
    }

    let content = fs::read_to_string(legacy_path)
        .map_err(|e| format!("Failed to read storage file: {}", e))?;

    let storage: SecureStorage = match serde_json::from_str(&content) {
        Ok(storage) => storage,
        Err(e) => return Ok(LoadedStorage::CorruptLegacy(e.to_string())),
    };

    match store_secure_storage(store, &storage) {
        Ok(true) => remove_legacy_file(legacy_path),
        Ok(false) => {
            eprintln!("Keychain write could not be verified; keeping secure_storage.json")
        }
        Err(e) => eprintln!("Secure storage migration failed: {}", e),
    }

    Ok(LoadedStorage::Found(storage))
}

/// Write the license blob to the Keychain and read it back. Returns
/// Ok(true) only when the read-back matches what was written — the one state
/// in which a plaintext copy may be deleted.
pub fn store_secure_storage(
    store: &dyn SecretStore,
    storage: &SecureStorage,
) -> Result<bool, String> {
    let serialized = serde_json::to_string(storage)
        .map_err(|e| format!("Failed to serialize storage: {}", e))?;
    store.set(SECURE_STORAGE_KEY, &serialized)?;
    Ok(matches!(store.get(SECURE_STORAGE_KEY)?, Some(read_back) if read_back == serialized))
}

/// True only when the legacy file exists, parses, and its fields equal the
/// Keychain copy — the one state in which the file is provably the stale
/// duplicate our own migration left behind. Absent, unreadable, or
/// unparseable files, and files with different content, all return false:
/// never delete what could not be compared.
fn legacy_file_matches(legacy_path: &Path, keychain_copy: &SecureStorage) -> bool {
    if !legacy_path.exists() {
        return false;
    }
    match fs::read_to_string(legacy_path) {
        Ok(content) => matches!(
            serde_json::from_str::<SecureStorage>(&content),
            Ok(file_copy) if file_copy == *keychain_copy
        ),
        Err(_) => false,
    }
}

/// Delete the legacy plaintext file. Call only after a verified Keychain
/// write, so a failed write can never strand a user without their license.
pub fn remove_legacy_file(legacy_path: &Path) {
    if legacy_path.exists() {
        if let Err(e) = fs::remove_file(legacy_path) {
            eprintln!("Failed to remove legacy secure storage file: {}", e);
        }
    }
}

fn ensure_frontend_key(key: &str) -> Result<(), String> {
    if FRONTEND_KEYS.contains(&key) {
        Ok(())
    } else {
        Err(format!("Invalid storage key: {}", key))
    }
}

#[tauri::command]
pub async fn keychain_get(app: AppHandle, key: String) -> Result<Option<String>, String> {
    ensure_frontend_key(&key)?;
    KeychainStore::from_app(&app).get(&key)
}

#[tauri::command]
pub async fn keychain_save(app: AppHandle, key: String, value: String) -> Result<(), String> {
    ensure_frontend_key(&key)?;
    KeychainStore::from_app(&app).set(&key, &value)
}

#[tauri::command]
pub async fn keychain_remove(app: AppHandle, key: String) -> Result<(), String> {
    ensure_frontend_key(&key)?;
    KeychainStore::from_app(&app).delete(&key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default)]
    struct MemStore {
        entries: Mutex<HashMap<String, String>>,
        fail_writes: bool,
        drop_writes: bool,
    }

    impl SecretStore for MemStore {
        fn get(&self, key: &str) -> Result<Option<String>, String> {
            Ok(self.entries.lock().unwrap().get(key).cloned())
        }

        fn set(&self, key: &str, value: &str) -> Result<(), String> {
            if self.fail_writes {
                return Err("Keychain write failed: test".to_string());
            }
            if !self.drop_writes {
                self.entries
                    .lock()
                    .unwrap()
                    .insert(key.to_string(), value.to_string());
            }
            Ok(())
        }

        fn delete(&self, key: &str) -> Result<(), String> {
            self.entries.lock().unwrap().remove(key);
            Ok(())
        }
    }

    struct TempFile(PathBuf);

    impl TempFile {
        fn named(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "aside-keychain-test-{}-{}.json",
                std::process::id(),
                name
            ));
            let _ = fs::remove_file(&path);
            Self(path)
        }

        fn write(&self, content: &str) {
            fs::write(&self.0, content).unwrap();
        }
    }

    impl Drop for TempFile {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }

    const LEGACY_JSON: &str =
        r#"{"license_key":"lk-1","instance_id":"id-1","selected_pluely_model":null}"#;

    #[test]
    fn load_is_absent_with_no_keychain_entry_and_no_file() {
        let store = MemStore::default();
        let file = TempFile::named("absent");
        assert!(matches!(
            load_secure_storage(&store, &file.0),
            Ok(LoadedStorage::Absent)
        ));
    }

    #[test]
    fn load_migrates_legacy_file_and_deletes_it_once_verified() {
        let store = MemStore::default();
        let file = TempFile::named("migrate");
        file.write(LEGACY_JSON);

        let loaded = load_secure_storage(&store, &file.0).unwrap();
        let LoadedStorage::Found(storage) = loaded else {
            panic!("expected Found");
        };
        assert_eq!(storage.license_key.as_deref(), Some("lk-1"));
        assert_eq!(storage.instance_id.as_deref(), Some("id-1"));

        // The Keychain holds the blob and the plaintext file is gone.
        assert!(store.get(SECURE_STORAGE_KEY).unwrap().is_some());
        assert!(!file.0.exists());
    }

    #[test]
    fn later_loads_read_from_the_keychain() {
        let store = MemStore::default();
        let file = TempFile::named("reload");
        file.write(LEGACY_JSON);

        load_secure_storage(&store, &file.0).unwrap();
        let loaded = load_secure_storage(&store, &file.0).unwrap();
        let LoadedStorage::Found(storage) = loaded else {
            panic!("expected Found");
        };
        assert_eq!(storage.license_key.as_deref(), Some("lk-1"));
    }

    #[test]
    fn failed_keychain_write_keeps_the_legacy_file() {
        let store = MemStore {
            fail_writes: true,
            ..MemStore::default()
        };
        let file = TempFile::named("failwrite");
        file.write(LEGACY_JSON);

        let loaded = load_secure_storage(&store, &file.0).unwrap();
        assert!(matches!(loaded, LoadedStorage::Found(_)));
        assert!(file.0.exists());
    }

    #[test]
    fn unverified_keychain_write_keeps_the_legacy_file() {
        let store = MemStore {
            drop_writes: true,
            ..MemStore::default()
        };
        let file = TempFile::named("dropwrite");
        file.write(LEGACY_JSON);

        let loaded = load_secure_storage(&store, &file.0).unwrap();
        assert!(matches!(loaded, LoadedStorage::Found(_)));
        assert!(file.0.exists());
    }

    #[test]
    fn keychain_hit_deletes_a_leftover_legacy_file() {
        // The state a failed migration-time deletion leaves behind: the blob
        // verified in the Keychain, the plaintext file still on disk.
        let store = MemStore::default();
        store.set(SECURE_STORAGE_KEY, LEGACY_JSON).unwrap();
        let file = TempFile::named("leftover");
        file.write(LEGACY_JSON);

        let loaded = load_secure_storage(&store, &file.0).unwrap();
        let LoadedStorage::Found(storage) = loaded else {
            panic!("expected Found");
        };
        assert_eq!(storage.license_key.as_deref(), Some("lk-1"));
        assert!(!file.0.exists());
    }

    #[test]
    fn keychain_hit_keeps_a_legacy_file_with_different_content() {
        // Migrate licence A, downgrade to a file-based release that writes
        // licence B, upgrade again: the Keychain answers with A, and the
        // file holding B is the only copy of B in existence.
        let store = MemStore::default();
        store.set(SECURE_STORAGE_KEY, LEGACY_JSON).unwrap();
        let file = TempFile::named("conflict");
        file.write(
            r#"{"license_key":"lk-other","instance_id":"id-other","selected_pluely_model":null}"#,
        );

        let loaded = load_secure_storage(&store, &file.0).unwrap();
        let LoadedStorage::Found(storage) = loaded else {
            panic!("expected Found");
        };
        // The Keychain copy is served, and the differing file survives.
        assert_eq!(storage.license_key.as_deref(), Some("lk-1"));
        assert!(file.0.exists());
        assert!(fs::read_to_string(&file.0).unwrap().contains("lk-other"));
    }

    #[test]
    fn keychain_hit_deletes_a_matching_legacy_file_despite_formatting() {
        // Same fields, different key order and whitespace: still provably
        // the stale duplicate, so the retry-deletion must go through.
        let store = MemStore::default();
        store.set(SECURE_STORAGE_KEY, LEGACY_JSON).unwrap();
        let file = TempFile::named("reformatted");
        file.write("{ \"instance_id\": \"id-1\",\n  \"license_key\": \"lk-1\" }");

        let loaded = load_secure_storage(&store, &file.0).unwrap();
        assert!(matches!(loaded, LoadedStorage::Found(_)));
        assert!(!file.0.exists());
    }

    #[test]
    fn keychain_hit_keeps_an_unparseable_legacy_file() {
        let store = MemStore::default();
        store.set(SECURE_STORAGE_KEY, LEGACY_JSON).unwrap();
        let file = TempFile::named("uncomparable");
        file.write("not json");

        let loaded = load_secure_storage(&store, &file.0).unwrap();
        assert!(matches!(loaded, LoadedStorage::Found(_)));
        assert!(file.0.exists());
    }

    #[cfg(unix)]
    #[test]
    fn failed_legacy_deletion_is_retried_on_the_next_load() {
        use std::os::unix::fs::PermissionsExt;

        struct TempDir(PathBuf);
        impl Drop for TempDir {
            fn drop(&mut self) {
                let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(0o755));
                let _ = fs::remove_dir_all(&self.0);
            }
        }

        let dir = TempDir(std::env::temp_dir().join(format!(
            "aside-keychain-test-{}-retry-delete",
            std::process::id()
        )));
        let _ = fs::remove_dir_all(&dir.0);
        fs::create_dir_all(&dir.0).unwrap();
        let path = dir.0.join("secure_storage.json");
        fs::write(&path, LEGACY_JSON).unwrap();
        // A read-only parent directory makes remove_file fail, the same
        // shape as an immutable file or broken directory permissions.
        fs::set_permissions(&dir.0, fs::Permissions::from_mode(0o555)).unwrap();

        let store = MemStore::default();
        let loaded = load_secure_storage(&store, &path).unwrap();
        assert!(matches!(loaded, LoadedStorage::Found(_)));
        assert!(store.get(SECURE_STORAGE_KEY).unwrap().is_some());
        assert!(path.exists());

        fs::set_permissions(&dir.0, fs::Permissions::from_mode(0o755)).unwrap();
        let loaded = load_secure_storage(&store, &path).unwrap();
        assert!(matches!(loaded, LoadedStorage::Found(_)));
        assert!(!path.exists());
    }

    #[test]
    fn corrupt_legacy_file_is_reported_and_not_deleted() {
        let store = MemStore::default();
        let file = TempFile::named("corrupt");
        file.write("not json");

        let loaded = load_secure_storage(&store, &file.0).unwrap();
        assert!(matches!(loaded, LoadedStorage::CorruptLegacy(_)));
        assert!(file.0.exists());
        assert!(store.get(SECURE_STORAGE_KEY).unwrap().is_none());
    }

    #[test]
    fn corrupt_legacy_error_carries_no_file_content() {
        let store = MemStore::default();
        let file = TempFile::named("corrupt-content");
        file.write(r#"{"license_key": sk-secret-value}"#);

        let loaded = load_secure_storage(&store, &file.0).unwrap();
        let LoadedStorage::CorruptLegacy(err) = loaded else {
            panic!("expected CorruptLegacy");
        };
        assert!(!err.contains("sk-secret-value"));
    }

    #[test]
    fn store_roundtrips_through_load() {
        let store = MemStore::default();
        let file = TempFile::named("roundtrip");

        let verified = store_secure_storage(
            &store,
            &SecureStorage {
                license_key: Some("lk-2".to_string()),
                instance_id: Some("id-2".to_string()),
                selected_pluely_model: None,
            },
        )
        .unwrap();
        assert!(verified);

        let loaded = load_secure_storage(&store, &file.0).unwrap();
        let LoadedStorage::Found(storage) = loaded else {
            panic!("expected Found");
        };
        assert_eq!(storage.license_key.as_deref(), Some("lk-2"));
        assert_eq!(storage.instance_id.as_deref(), Some("id-2"));
    }

    #[test]
    fn store_reports_unverified_when_the_write_does_not_stick() {
        let store = MemStore {
            drop_writes: true,
            ..MemStore::default()
        };
        let verified = store_secure_storage(&store, &SecureStorage::default()).unwrap();
        assert!(!verified);
    }

    #[test]
    fn frontend_key_whitelist_accepts_only_the_provider_keys() {
        for key in FRONTEND_KEYS {
            assert!(ensure_frontend_key(key).is_ok());
        }
        assert!(ensure_frontend_key(SECURE_STORAGE_KEY).is_err());
        assert!(ensure_frontend_key("arbitrary").is_err());
        assert!(ensure_frontend_key("").is_err());
    }
}
