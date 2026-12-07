//! Where Chiperus keeps its actor keys: the login Keychain, through the Security framework's API. No tool is run, so
//! nothing on PATH chooses what answers, and no secret is ever a command-line argument. Every item is a generic
//! password under one service; its account names the kitchen and the key. Tests inject their own store.

use crate::Result;

/// The Keychain service that holds every kitchen's Chiperus keys.
pub const SERVICE: &str = "jstack chiperus actor";

/// A store of secrets by account, under Chiperus's service.
pub trait Credentials {
    /// Every account the store holds.
    fn accounts(&self) -> Result<Vec<String>>;
    fn get(&self, account: &str) -> Result<Vec<u8>>;
    fn add(&self, account: &str, secret: &[u8]) -> Result<()>;
    fn delete(&self, account: &str) -> Result<()>;
}

/// The login Keychain.
pub struct Keychain;

/// The Security framework's "no such item".
const NOT_FOUND: i32 = -25300;

impl Credentials for Keychain {
    fn accounts(&self) -> Result<Vec<String>> {
        use security_framework::item::{ItemClass, ItemSearchOptions, Limit};
        let found = ItemSearchOptions::new()
            .class(ItemClass::generic_password())
            .service(SERVICE)
            .load_attributes(true)
            .limit(Limit::All)
            .search();
        match found {
            Ok(items) => Ok(items
                .iter()
                .filter_map(|item| item.simplify_dict()?.remove("acct"))
                .collect()),
            Err(e) if e.code() == NOT_FOUND => Ok(Vec::new()),
            Err(e) => Err(format!("The Keychain could not be searched ({e})").into()),
        }
    }
    fn get(&self, account: &str) -> Result<Vec<u8>> {
        security_framework::passwords::get_generic_password(SERVICE, account)
            .map_err(|e| format!("The Keychain did not give the Chiperus key ({e})").into())
    }
    fn add(&self, account: &str, secret: &[u8]) -> Result<()> {
        security_framework::passwords::set_generic_password(SERVICE, account, secret)
            .map_err(|e| format!("The Keychain did not store the Chiperus key ({e})").into())
    }
    fn delete(&self, account: &str) -> Result<()> {
        match security_framework::passwords::delete_generic_password(SERVICE, account) {
            Err(e) if e.code() != NOT_FOUND => {
                Err(format!("The Keychain did not remove a retired Chiperus key ({e})").into())
            }
            _ => Ok(()),
        }
    }
}

/// A test store: one file per item in a folder, named by the account's digest, holding the account's line and then
/// the secret.
pub struct Files(pub std::path::PathBuf);

impl Files {
    fn path(&self, account: &str) -> std::path::PathBuf {
        use sha2::{Digest, Sha256};
        let name: String = Sha256::digest(account.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        self.0.join(name)
    }
    fn item(&self, path: &std::path::Path) -> Result<(String, Vec<u8>)> {
        let data = std::fs::read(path)?;
        let at = data
            .iter()
            .position(|&b| b == b'\n')
            .ok_or("bad test item")?;
        Ok((
            String::from_utf8(data[..at].to_vec())?,
            data[at + 1..].to_vec(),
        ))
    }
}

impl Credentials for Files {
    fn accounts(&self) -> Result<Vec<String>> {
        let mut accounts = Vec::new();
        for entry in std::fs::read_dir(&self.0)? {
            accounts.push(self.item(&entry?.path())?.0);
        }
        accounts.sort();
        Ok(accounts)
    }
    fn get(&self, account: &str) -> Result<Vec<u8>> {
        Ok(self.item(&self.path(account))?.1)
    }
    fn add(&self, account: &str, secret: &[u8]) -> Result<()> {
        let mut data = format!("{account}\n").into_bytes();
        data.extend_from_slice(secret);
        Ok(std::fs::write(self.path(account), data)?)
    }
    fn delete(&self, account: &str) -> Result<()> {
        match std::fs::remove_file(self.path(account)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }
}

/// The store this process uses: the login Keychain. A debug build, which only tests run, takes a test store from
/// CHIPOLATA_TEST_KEYCHAIN instead, so a test never touches the real Keychain.
pub fn backend() -> Box<dyn Credentials> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("CHIPOLATA_TEST_KEYCHAIN") {
        return Box::new(Files(dir.into()));
    }
    Box::new(Keychain)
}
