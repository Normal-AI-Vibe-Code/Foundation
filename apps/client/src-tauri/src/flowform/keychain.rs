//! Where the flowform-server session token is kept between launches: the OS keychain
//! (macOS Keychain, Windows Credential Manager, the Secret Service on Linux), one entry per
//! server origin. The token never reaches the webview, a file or a log.
//!
//! [`TokenStore`] is the seam: [`OsStore`] in the app, [`MemoryStore`] in tests and the e2e
//! harness. [`SessionKeychain`] is what the rest of the module uses.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use url::Url;

use super::SessionToken;

/// The keychain service name entries are filed under: Foundation Beta's own (its bundle id), so it never
/// shares an entry with the Electron app (`co.normallab.flowform.desktop`) or another Foundation build.
pub const SERVICE: &str = "co.normallab.foundation.beta.flowform-session";

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("keychain: {0}")]
pub struct KeychainError(pub String);

/// A secret store keyed by account name.
pub trait TokenStore: Send + Sync {
    fn load(&self, account: &str) -> Result<Option<String>, KeychainError>;
    fn save(&self, account: &str, secret: &str) -> Result<(), KeychainError>;
    /// Removing an entry that isn't there is not an error.
    fn delete(&self, account: &str) -> Result<(), KeychainError>;
}

/// The OS keychain through the `keyring` crate.
pub struct OsStore {
    service: String,
}

impl OsStore {
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
        }
    }

    fn entry(&self, account: &str) -> Result<keyring::Entry, KeychainError> {
        keyring::Entry::new(&self.service, account).map_err(|e| KeychainError(e.to_string()))
    }
}

impl TokenStore for OsStore {
    fn load(&self, account: &str) -> Result<Option<String>, KeychainError> {
        match self.entry(account)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(KeychainError(e.to_string())),
        }
    }

    fn save(&self, account: &str, secret: &str) -> Result<(), KeychainError> {
        self.entry(account)?
            .set_password(secret)
            .map_err(|e| KeychainError(e.to_string()))
    }

    fn delete(&self, account: &str) -> Result<(), KeychainError> {
        match self.entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(KeychainError(e.to_string())),
        }
    }
}

/// The app's store: the OS keychain under [`SERVICE`].
pub fn shared_os_store() -> Arc<dyn TokenStore> {
    Arc::new(OsStore::new(SERVICE))
}

/// An in-memory store for tests and the e2e harness. `fail` makes every call fail, to check
/// what the app does when the keychain is locked or refuses.
#[derive(Default)]
pub struct MemoryStore {
    entries: Mutex<HashMap<String, String>>,
    fail: Mutex<bool>,
}

impl MemoryStore {
    pub fn set_failing(&self, fail: bool) {
        *self.fail.lock().unwrap() = fail;
    }

    pub fn raw(&self, account: &str) -> Option<String> {
        self.entries.lock().unwrap().get(account).cloned()
    }

    pub fn put_raw(&self, account: &str, secret: &str) {
        self.entries
            .lock()
            .unwrap()
            .insert(account.into(), secret.into());
    }

    pub fn len(&self) -> usize {
        self.entries.lock().unwrap().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    fn check(&self) -> Result<(), KeychainError> {
        if *self.fail.lock().unwrap() {
            Err(KeychainError("locked".into()))
        } else {
            Ok(())
        }
    }
}

impl TokenStore for MemoryStore {
    fn load(&self, account: &str) -> Result<Option<String>, KeychainError> {
        self.check()?;
        Ok(self.raw(account))
    }

    fn save(&self, account: &str, secret: &str) -> Result<(), KeychainError> {
        self.check()?;
        self.put_raw(account, secret);
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<(), KeychainError> {
        self.check()?;
        self.entries.lock().unwrap().remove(account);
        Ok(())
    }
}

/// Session tokens by server, on a [`TokenStore`].
#[derive(Clone)]
pub struct SessionKeychain {
    store: Arc<dyn TokenStore>,
}

/// The entry's account name: the server's origin (`https://server.formresearch.ai`), so a
/// token is only ever offered back to the server that issued it.
pub fn account_for(server: &Url) -> String {
    server.origin().ascii_serialization()
}

impl SessionKeychain {
    pub fn new(store: Arc<dyn TokenStore>) -> Self {
        Self { store }
    }

    /// The token kept for `server`. An entry that isn't a token (damaged, or written by
    /// something else) is removed and reads as none.
    pub fn load(&self, server: &Url) -> Result<Option<SessionToken>, KeychainError> {
        let account = account_for(server);
        let Some(raw) = self.store.load(&account)? else {
            return Ok(None);
        };
        match SessionToken::parse(&raw) {
            Some(token) => Ok(Some(token)),
            None => {
                self.store.delete(&account)?;
                Ok(None)
            }
        }
    }

    pub fn save(&self, server: &Url, token: &SessionToken) -> Result<(), KeychainError> {
        self.store.save(&account_for(server), &token.secret())
    }

    pub fn forget(&self, server: &Url) -> Result<(), KeychainError> {
        self.store.delete(&account_for(server))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn keychain() -> (Arc<MemoryStore>, SessionKeychain) {
        let store = Arc::new(MemoryStore::default());
        (store.clone(), SessionKeychain::new(store))
    }

    #[test]
    fn keeps_one_token_per_server_origin() {
        let (store, kc) = keychain();
        let prod = Url::parse("https://server.formresearch.ai/some/path").unwrap();
        let local = Url::parse("http://127.0.0.1:1234").unwrap();
        let a = SessionToken::from_uuid(Uuid::new_v4());
        let b = SessionToken::from_uuid(Uuid::new_v4());
        assert_eq!(kc.load(&prod).unwrap(), None);
        kc.save(&prod, &a).unwrap();
        kc.save(&local, &b).unwrap();
        assert_eq!(kc.load(&prod).unwrap(), Some(a));
        assert_eq!(
            kc.load(&Url::parse("https://server.formresearch.ai").unwrap())
                .unwrap(),
            Some(a)
        );
        assert_eq!(kc.load(&local).unwrap(), Some(b));
        assert_eq!(store.len(), 2);
        assert!(store.raw("https://server.formresearch.ai").is_some());
        kc.forget(&prod).unwrap();
        assert_eq!(kc.load(&prod).unwrap(), None);
        assert_eq!(kc.load(&local).unwrap(), Some(b));
        // forgetting twice is fine
        kc.forget(&prod).unwrap();
    }

    #[test]
    fn a_damaged_entry_is_removed() {
        let (store, kc) = keychain();
        let server = Url::parse("http://127.0.0.1:9").unwrap();
        store.put_raw(&account_for(&server), "not a token");
        assert_eq!(kc.load(&server).unwrap(), None);
        assert!(store.is_empty());
    }

    #[test]
    fn a_locked_keychain_is_an_error_not_a_session() {
        let (store, kc) = keychain();
        let server = Url::parse("http://127.0.0.1:9").unwrap();
        store.set_failing(true);
        assert!(kc.load(&server).is_err());
        assert!(kc
            .save(&server, &SessionToken::from_uuid(Uuid::new_v4()))
            .is_err());
        store.set_failing(false);
        assert_eq!(kc.load(&server).unwrap(), None);
    }
}
