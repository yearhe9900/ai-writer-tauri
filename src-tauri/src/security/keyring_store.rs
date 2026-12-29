use crate::error::{AppError, AppResult};
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const KEY_FILE_NAME: &str = ".vault.key";
const VAULT_FILE_NAME: &str = "secrets.vault";

static GLOBAL_VAULT: OnceLock<Mutex<LocalSecretVault>> = OnceLock::new();

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultEnvelope {
    version: u32,
    nonce_hex: String,
    ciphertext_hex: String,
}

/// 应用数据目录下的本地加密凭据保险箱（ChaCha20-Poly1305 + 0600 权限原子落盘）。
/// 避免未签名 / ad-hoc 签名桌面构建在 macOS 上反复触发系统钥匙串密码弹窗。
pub struct LocalSecretVault {
    root: PathBuf,
    entries: BTreeMap<String, String>,
}

impl LocalSecretVault {
    pub fn open(root: PathBuf) -> AppResult<Self> {
        fs::create_dir_all(&root)?;
        let vault_path = root.join(VAULT_FILE_NAME);
        let key_path = root.join(KEY_FILE_NAME);

        let entries = if vault_path.exists() {
            let key_bytes = read_key_file(&key_path)?;
            let raw = fs::read_to_string(&vault_path)?;
            decrypt_entries(&key_bytes, &raw)?
        } else {
            BTreeMap::new()
        };

        Ok(Self { root, entries })
    }

    pub fn set(&mut self, key: &str, value: &str) -> AppResult<()> {
        if key.trim().is_empty() {
            return Err(AppError::InvalidInput("secret key must not be empty".into()));
        }
        self.entries.insert(key.to_string(), value.to_string());
        self.persist()
    }

    pub fn has(&self, key: &str) -> bool {
        self.entries.contains_key(key)
    }

    pub fn get(&self, key: &str) -> Option<String> {
        self.entries.get(key).cloned()
    }

    pub fn delete(&mut self, key: &str) -> AppResult<()> {
        if self.entries.remove(key).is_some() {
            self.persist()?;
        }
        Ok(())
    }

    fn ensure_key(&self) -> AppResult<[u8; 32]> {
        let key_path = self.root.join(KEY_FILE_NAME);
        if key_path.exists() {
            return read_key_file(&key_path);
        }
        let mut raw_key = [0u8; 32];
        OsRng.fill_bytes(&mut raw_key);
        write_private_atomic(&key_path, &raw_key)?;
        Ok(raw_key)
    }

    fn persist(&self) -> AppResult<()> {
        let key_bytes = self.ensure_key()?;
        let plaintext = serde_json::to_vec(&self.entries)?;
        let cipher = ChaCha20Poly1305::new(Key::from_slice(&key_bytes));

        let mut nonce_bytes = [0u8; 12];
        OsRng.fill_bytes(&mut nonce_bytes);
        let ciphertext = cipher
            .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_slice())
            .map_err(|e| AppError::KeyringError(format!("vault encrypt failed: {e}")))?;

        let envelope = VaultEnvelope {
            version: 1,
            nonce_hex: encode_hex(&nonce_bytes),
            ciphertext_hex: encode_hex(&ciphertext),
        };
        let encoded = serde_json::to_vec_pretty(&envelope)?;
        write_private_atomic(&self.root.join(VAULT_FILE_NAME), &encoded)
    }
}

pub fn init_store(root: PathBuf) -> AppResult<()> {
    let vault = LocalSecretVault::open(root)?;
    let _ = GLOBAL_VAULT.set(Mutex::new(vault));
    Ok(())
}

fn with_vault<T>(f: impl FnOnce(&mut LocalSecretVault) -> AppResult<T>) -> AppResult<T> {
    let lock = GLOBAL_VAULT
        .get()
        .ok_or_else(|| AppError::KeyringError("local secret vault is not initialized".into()))?;
    let mut guard = lock
        .lock()
        .map_err(|_| AppError::KeyringError("local secret vault mutex poisoned".into()))?;
    f(&mut guard)
}

pub fn set_secret(key: &str, value: &str) -> AppResult<()> {
    with_vault(|v| v.set(key, value))
}

pub fn has_secret(key: &str) -> AppResult<bool> {
    with_vault(|v| Ok(v.has(key)))
}

pub fn get_secret(key: &str) -> AppResult<Option<String>> {
    with_vault(|v| Ok(v.get(key)))
}

pub fn delete_secret(key: &str) -> AppResult<()> {
    with_vault(|v| v.delete(key))
}

fn read_key_file(path: &Path) -> AppResult<[u8; 32]> {
    let bytes = fs::read(path)
        .map_err(|e| AppError::KeyringError(format!("failed to read vault key: {e}")))?;
    if bytes.len() != 32 {
        return Err(AppError::KeyringError("invalid vault key length".into()));
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes);
    Ok(key)
}

fn decrypt_entries(key_bytes: &[u8; 32], raw: &str) -> AppResult<BTreeMap<String, String>> {
    let envelope: VaultEnvelope = serde_json::from_str(raw)
        .map_err(|e| AppError::KeyringError(format!("invalid vault envelope: {e}")))?;
    let nonce_bytes = decode_hex(&envelope.nonce_hex)?;
    if nonce_bytes.len() != 12 {
        return Err(AppError::KeyringError("invalid vault nonce length".into()));
    }
    let ciphertext = decode_hex(&envelope.ciphertext_hex)?;
    let cipher = ChaCha20Poly1305::new(Key::from_slice(key_bytes));
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce_bytes), ciphertext.as_slice())
        .map_err(|_| AppError::KeyringError("vault decryption failed".into()))?;
    serde_json::from_slice(&plaintext)
        .map_err(|e| AppError::KeyringError(format!("vault payload corrupted: {e}")))
}

fn write_private_atomic(path: &Path, bytes: &[u8]) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp_name = format!(
        ".{}.tmp.{}",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("vault"),
        std::process::id()
    );
    let tmp_path = path.with_file_name(tmp_name);

    {
        let mut opts = OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600))?;
    }

    fs::rename(&tmp_path, path)?;
    Ok(())
}

fn encode_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn decode_hex(s: &str) -> AppResult<Vec<u8>> {
    if s.len() % 2 != 0 {
        return Err(AppError::KeyringError("odd hex string length".into()));
    }
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks_exact(2) {
        let hi = hex_nibble(pair[0])?;
        let lo = hex_nibble(pair[1])?;
        out.push((hi << 4) | lo);
    }
    Ok(out)
}

fn hex_nibble(b: u8) -> AppResult<u8> {
    match b {
        b'0'..=b'9' => Ok(b - b'0'),
        b'a'..=b'f' => Ok(b - b'a' + 10),
        b'A'..=b'F' => Ok(b - b'A' + 10),
        _ => Err(AppError::KeyringError("invalid hex character".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_vault_encrypts_persists_and_reloads_with_0600() {
        let dir = std::env::temp_dir().join(format!(
            "inkwell-vault-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        {
            let mut vault = LocalSecretVault::open(dir.clone()).unwrap();
            assert!(!vault.has("llm:mimo"));
            vault.set("llm:mimo", "sk-secret-demo-999").unwrap();
            assert!(vault.has("llm:mimo"));
            assert_eq!(vault.get("llm:mimo").as_deref(), Some("sk-secret-demo-999"));
        }

        // Disk file must not expose plaintext secret
        let raw_on_disk = fs::read_to_string(dir.join(VAULT_FILE_NAME)).unwrap();
        assert!(!raw_on_disk.contains("sk-secret-demo-999"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let key_mode = fs::metadata(dir.join(KEY_FILE_NAME)).unwrap().permissions().mode() & 0o777;
            let vault_mode = fs::metadata(dir.join(VAULT_FILE_NAME)).unwrap().permissions().mode() & 0o777;
            assert_eq!(key_mode, 0o600);
            assert_eq!(vault_mode, 0o600);
        }

        // Reload in a fresh instance
        let mut reloaded = LocalSecretVault::open(dir.clone()).unwrap();
        assert_eq!(reloaded.get("llm:mimo").as_deref(), Some("sk-secret-demo-999"));
        reloaded.delete("llm:mimo").unwrap();
        assert!(!reloaded.has("llm:mimo"));

        // Reload after delete
        let after_delete = LocalSecretVault::open(dir.clone()).unwrap();
        assert!(!after_delete.has("llm:mimo"));

        // Tampering ciphertext must fail decryption
        let mut tampered = fs::read_to_string(dir.join(VAULT_FILE_NAME)).unwrap();
        tampered = tampered.replace("\"ciphertextHex\": \"", "\"ciphertextHex\": \"ff");
        fs::write(dir.join(VAULT_FILE_NAME), tampered).unwrap();
        assert!(LocalSecretVault::open(dir.clone()).is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
