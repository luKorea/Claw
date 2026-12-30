use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::Path;
use std::sync::OnceLock;

use keyring::Entry;
use ring::aead::{self, Aad, LessSafeKey, Nonce, UnboundKey};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::db;
use crate::error::{AppError, AppResult};
use crate::util::{decode_base64, encode_base64};

const SERVICE: &str = "com.claw.client";

/// 旧版本(v1.0)用的单一 account name,首次启动时自动迁移到 `api-key:{provider}` 命名。
const LEGACY_ACCOUNT: &str = "anthropic-api-key";

/// 支持的 provider 列表(v1.1+)。
const ALL_PROVIDERS: &[&str] = &["anthropic", "deepseek", "openai", "minimaxi"];

const STORAGE_PLAIN: &str = "plain";
const STORAGE_ENC_V1: &str = "enc-v1";
const ENC_V1_PREFIX: &str = "v1:";
const MASTER_KEY_LEN: usize = 32;
const API_KEY_NONCE_LEN: usize = 12;
const API_KEY_AAD_PREFIX: &str = "claw-api-key:enc-v1:";

static RUNTIME_MASTER_KEY: OnceLock<[u8; MASTER_KEY_LEN]> = OnceLock::new();

fn account_name(provider: &str) -> String {
    format!("api-key:{provider}")
}

fn is_custom_provider(provider: &str) -> bool {
    let Some(id) = provider.strip_prefix("custom:") else {
        return false;
    };
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_web_search_provider(provider: &str) -> bool {
    let Some(id) = provider.strip_prefix("web_search_") else {
        return false;
    };
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_sync_secret_key(provider: &str) -> bool {
    let Some(id) = provider.strip_prefix("sync:") else {
        return false;
    };
    (2..=48).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

fn validate_provider(provider: &str) -> AppResult<()> {
    if ALL_PROVIDERS.contains(&provider)
        || is_custom_provider(provider)
        || is_web_search_provider(provider)
        || is_sync_secret_key(provider)
    {
        Ok(())
    } else {
        Err(AppError::InvalidInput(format!(
            "未知 provider: {provider}。可选: {}、custom:<id>、web_search_<engine> 或 sync:<key>",
            ALL_PROVIDERS.join(", ")
        )))
    }
}

/// 校验 set_api_key 输入:provider 白名单 + trim + 非空。
/// MiniMax 目前走 `sk-cp-...` / `sk-` 风格 Key,但不同 Provider 的 Key 格式可能继续变化。
/// 通用检查仅 trim + 非空,不再硬要求 `sk-` 前缀(避免 MiniMax 用户配不上)。
/// 返回 trim 后的 key 字符串(可直接写入本机配置)。
/// **公开**给单元测试,业务命令复用同一份校验逻辑。
pub fn validate_input(provider: &str, api_key: &str) -> AppResult<String> {
    validate_provider(provider)?;
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("API Key 不能为空".into()));
    }
    Ok(trimmed.to_string())
}

fn entry(provider: &str) -> AppResult<Entry> {
    Ok(Entry::new(SERVICE, &account_name(provider))?)
}

fn read_secret_uncached(provider: &str) -> AppResult<Option<String>> {
    let entry = entry(provider)?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => {
            // 旧 v1.0 用户:尝试读 LEGACY_ACCOUNT
            if provider == "anthropic" {
                if let Ok(legacy) = Entry::new(SERVICE, LEGACY_ACCOUNT) {
                    if let Ok(legacy_secret) = legacy.get_password() {
                        return Ok(Some(legacy_secret));
                    }
                }
            }
            Ok(None)
        }
        Err(e) => Err(AppError::Keyring(e)),
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyStatus {
    pub configured: bool,
    /// 脱敏预览:按 provider 决定前缀
    pub preview: Option<String>,
    /// false 表示旧版本 Keychain 里可能已有 Key,但用户还未显式导入。
    pub metadata_known: bool,
}

fn preview_for(provider: &str, secret: &str) -> String {
    let len = secret.len();
    let suffix = if len >= 4 { &secret[len - 4..] } else { "" };
    // minimaxi 走 Anthropic 兼容协议,key 是 sk-cp-...(Anthropic 风格)。
    // 与 anthropic / openai / deepseek 都 sk- 前缀对齐。
    match provider {
        "anthropic" | "deepseek" | "openai" | "minimaxi" => format!("sk-…{suffix}"),
        p if is_custom_provider(p) => format!("…{suffix}"),
        _ => format!("…{suffix}"),
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

async fn get_api_key_status_from_pool(
    pool: &SqlitePool,
    provider: &str,
) -> AppResult<ApiKeyStatus> {
    validate_provider(provider)?;
    let key_row = sqlx::query_as::<_, (Option<String>,)>(
        "SELECT preview
         FROM api_keys
         WHERE provider = ?1",
    )
    .bind(provider)
    .fetch_optional(pool)
    .await?;

    if let Some((preview,)) = key_row {
        return Ok(ApiKeyStatus {
            configured: true,
            preview,
            metadata_known: true,
        });
    }

    let metadata_row = sqlx::query_as::<_, (i64, i64)>(
        "SELECT configured, metadata_known
         FROM api_key_metadata
         WHERE provider = ?1",
    )
    .bind(provider)
    .fetch_optional(pool)
    .await?;

    let Some((legacy_configured, metadata_known)) = metadata_row else {
        return Ok(ApiKeyStatus {
            configured: false,
            preview: None,
            metadata_known: false,
        });
    };

    Ok(ApiKeyStatus {
        configured: false,
        preview: None,
        metadata_known: legacy_configured == 0 && metadata_known != 0,
    })
}

async fn upsert_api_key_metadata(
    pool: &SqlitePool,
    provider: &str,
    configured: bool,
    preview: Option<&str>,
    metadata_known: bool,
) -> AppResult<()> {
    validate_provider(provider)?;
    sqlx::query(
        "INSERT INTO api_key_metadata
          (provider, configured, preview, metadata_known, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(provider) DO UPDATE SET
          configured = excluded.configured,
          preview = excluded.preview,
          metadata_known = excluded.metadata_known,
          updated_at = excluded.updated_at",
    )
    .bind(provider)
    .bind(if configured { 1_i64 } else { 0_i64 })
    .bind(preview)
    .bind(if metadata_known { 1_i64 } else { 0_i64 })
    .bind(now_ms())
    .execute(pool)
    .await?;
    Ok(())
}

async fn write_metadata_from_secret(
    pool: &SqlitePool,
    provider: &str,
    secret: Option<&str>,
) -> AppResult<ApiKeyStatus> {
    let preview = secret.map(|value| preview_for(provider, value));
    upsert_api_key_metadata(pool, provider, secret.is_some(), preview.as_deref(), true).await?;
    Ok(ApiKeyStatus {
        configured: secret.is_some(),
        preview,
        metadata_known: true,
    })
}

enum ReadMasterKeyOutcome {
    Found([u8; MASTER_KEY_LEN]),
    NotFound,
}

fn open_create_new_restricted(path: &Path) -> std::io::Result<std::fs::File> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
}

fn parse_master_key_content(raw: &str) -> AppResult<[u8; MASTER_KEY_LEN]> {
    let decoded = decode_base64(raw.trim()).map_err(|_| {
        AppError::Other("本地设备主密钥文件格式损坏，请检查或重新配置 API Key".into())
    })?;
    decoded.try_into().map_err(|_| {
        AppError::Other("本地设备主密钥长度无效（预期 32 字节），请检查或重新配置 API Key".into())
    })
}

fn try_read_master_key_file(path: &Path) -> AppResult<ReadMasterKeyOutcome> {
    let raw = match std::fs::read_to_string(path) {
        Ok(content) => content,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(ReadMasterKeyOutcome::NotFound);
        }
        Err(err) => {
            return Err(AppError::Other(format!(
                "读取本地设备主密钥文件失败 ({})，请检查文件权限后重试",
                err.kind()
            )));
        }
    };

    let key = parse_master_key_content(&raw)?;
    if let Err(err) = db::tighten_file_permissions(path) {
        log::warn!(
            "failed to tighten master key file permissions to 0600 for {}: {err}",
            path.display()
        );
    }
    Ok(ReadMasterKeyOutcome::Found(key))
}

fn read_existing_master_key_file(path: &Path) -> AppResult<[u8; MASTER_KEY_LEN]> {
    match try_read_master_key_file(path)? {
        ReadMasterKeyOutcome::Found(key) => Ok(key),
        ReadMasterKeyOutcome::NotFound => Err(AppError::Other(
            "并发创建后未能读取本地设备主密钥文件，请重试".into(),
        )),
    }
}

/// 从指定路径加载或原子创建 32 字节设备主密钥（Unix 严格 `0600` 权限，并发启动绝不覆盖已有密钥）。
pub(crate) fn load_or_create_master_key_at(path: &Path) -> AppResult<[u8; MASTER_KEY_LEN]> {
    if let ReadMasterKeyOutcome::Found(existing) = try_read_master_key_file(path)? {
        return Ok(existing);
    }

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let rng = SystemRandom::new();
    let mut key = [0u8; MASTER_KEY_LEN];
    rng.fill(&mut key)
        .map_err(|_| AppError::Other("生成设备主密钥随机数失败".into()))?;
    let encoded = encode_base64(&key);

    // 通过同目录临时文件 + sync_all + hard_link 实现崩溃安全且并发安全的 create-if-missing：
    // - 文件自创建起即具备 Unix 0600 权限（无 TOCTOU 窗口）
    // - hard_link 遇到已有目标返回 AlreadyExists，绝不覆盖并发写入的密钥
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let tmp_path = parent.join(format!(".claw.master.key.{}.tmp", uuid::Uuid::new_v4()));

    let write_tmp_res = (|| -> AppResult<()> {
        let mut file = open_create_new_restricted(&tmp_path)?;
        file.write_all(encoded.as_bytes())?;
        file.sync_all()?;
        db::tighten_file_permissions(&tmp_path)?;
        Ok(())
    })();

    if let Err(err) = write_tmp_res {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }

    let link_res = std::fs::hard_link(&tmp_path, path);
    let _ = std::fs::remove_file(&tmp_path);

    match link_res {
        Ok(()) => {
            if let Err(err) = db::tighten_file_permissions(path) {
                log::warn!(
                    "failed to tighten newly created master key permissions for {}: {err}",
                    path.display()
                );
            }
            Ok(key)
        }
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            read_existing_master_key_file(path)
        }
        Err(_) => {
            // 极少数不支持 hard_link 的文件系统（如 FAT32/exFAT）退化到 create_new 原子建文件
            match open_create_new_restricted(path) {
                Ok(mut file) => {
                    file.write_all(encoded.as_bytes())?;
                    file.sync_all()?;
                    if let Err(err) = db::tighten_file_permissions(path) {
                        log::warn!(
                            "failed to tighten newly created master key permissions for {}: {err}",
                            path.display()
                        );
                    }
                    Ok(key)
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    read_existing_master_key_file(path)
                }
                Err(err) => Err(AppError::Io(err)),
            }
        }
    }
}

/// 在应用启动阶段预热设备主密钥并缓存至进程内存（只缓存成功结果）。
pub(crate) fn init_runtime_master_key_at(path: &Path) -> AppResult<()> {
    let key = load_or_create_master_key_at(path)?;
    let _ = RUNTIME_MASTER_KEY.set(key);
    Ok(())
}

fn runtime_master_key() -> AppResult<[u8; MASTER_KEY_LEN]> {
    if let Some(key) = RUNTIME_MASTER_KEY.get() {
        return Ok(*key);
    }
    let path = db::master_key_path()?;
    let key = load_or_create_master_key_at(&path)?;
    let _ = RUNTIME_MASTER_KEY.set(key);
    Ok(*RUNTIME_MASTER_KEY.get().unwrap_or(&key))
}

fn api_key_aad(provider: &str) -> Vec<u8> {
    let mut aad = Vec::with_capacity(API_KEY_AAD_PREFIX.len() + provider.len());
    aad.extend_from_slice(API_KEY_AAD_PREFIX.as_bytes());
    aad.extend_from_slice(provider.as_bytes());
    aad
}

fn decryption_failed_error(provider: &str) -> AppError {
    AppError::Other(format!(
        "本地加密的 API Key ({provider}) 解密失败（密文已损坏、被篡改或设备密钥不匹配），请在设置中重新配置该 Key"
    ))
}

/// 使用 AES-256-GCM 加密 API Key，输出 `"v1:" + base64(nonce_12 || ciphertext_plus_16byte_tag)`，
/// 并将 `provider` 绑定到 AAD 以防跨 Provider 密文移植攻击。
pub(crate) fn encrypt_api_key_with_key(
    provider: &str,
    secret: &str,
    master_key: &[u8; MASTER_KEY_LEN],
) -> AppResult<String> {
    let rng = SystemRandom::new();
    let mut nonce_bytes = [0u8; API_KEY_NONCE_LEN];
    rng.fill(&mut nonce_bytes)
        .map_err(|_| AppError::Other("生成 API Key 加密随机 Nonce 失败".into()))?;

    let unbound = UnboundKey::new(&aead::AES_256_GCM, master_key)
        .map_err(|_| AppError::Other("初始化 AES-256-GCM 密钥失败".into()))?;
    let key = LessSafeKey::new(unbound);

    let mut in_out = secret.as_bytes().to_vec();
    let aad = api_key_aad(provider);
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce_bytes),
        Aad::from(aad.as_slice()),
        &mut in_out,
    )
    .map_err(|_| AppError::Other("AES-256-GCM 加密 API Key 失败".into()))?;

    let mut payload = Vec::with_capacity(API_KEY_NONCE_LEN + in_out.len());
    payload.extend_from_slice(&nonce_bytes);
    payload.extend_from_slice(&in_out);

    Ok(format!("{ENC_V1_PREFIX}{}", encode_base64(&payload)))
}

/// 使用 AES-256-GCM 解密 `storage = 'enc-v1'` 的 API Key，校验 `"v1:"` 封装、GCM 认证标签及 `provider` AAD。
/// 任何格式异常或认证失败一律 fail-closed，绝不返回乱码或静默覆盖。
pub(crate) fn decrypt_api_key_with_key(
    provider: &str,
    stored: &str,
    master_key: &[u8; MASTER_KEY_LEN],
) -> AppResult<String> {
    let Some(encoded) = stored.strip_prefix(ENC_V1_PREFIX) else {
        return Err(decryption_failed_error(provider));
    };
    if encoded.is_empty() || encoded.bytes().any(|b| b.is_ascii_whitespace()) {
        return Err(decryption_failed_error(provider));
    }

    let payload = decode_base64(encoded).map_err(|_| decryption_failed_error(provider))?;
    let min_len = API_KEY_NONCE_LEN + aead::AES_256_GCM.tag_len();
    if payload.len() < min_len {
        return Err(decryption_failed_error(provider));
    }

    let nonce_bytes: [u8; API_KEY_NONCE_LEN] = payload[..API_KEY_NONCE_LEN]
        .try_into()
        .map_err(|_| decryption_failed_error(provider))?;
    let mut ciphertext = payload[API_KEY_NONCE_LEN..].to_vec();

    let unbound = UnboundKey::new(&aead::AES_256_GCM, master_key)
        .map_err(|_| AppError::Other("初始化 AES-256-GCM 密钥失败".into()))?;
    let key = LessSafeKey::new(unbound);

    let aad = api_key_aad(provider);
    let plaintext = key
        .open_in_place(
            Nonce::assume_unique_for_key(nonce_bytes),
            Aad::from(aad.as_slice()),
            &mut ciphertext,
        )
        .map_err(|_| decryption_failed_error(provider))?;

    String::from_utf8(plaintext.to_vec()).map_err(|_| decryption_failed_error(provider))
}

pub(crate) async fn write_api_key_to_pool_with_key(
    pool: &SqlitePool,
    provider: &str,
    secret: &str,
    master_key: &[u8; MASTER_KEY_LEN],
) -> AppResult<ApiKeyStatus> {
    validate_provider(provider)?;
    let preview = preview_for(provider, secret);
    let encrypted = encrypt_api_key_with_key(provider, secret, master_key)?;

    sqlx::query(
        "INSERT INTO api_keys
          (provider, api_key, storage, preview, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(provider) DO UPDATE SET
          api_key = excluded.api_key,
          storage = excluded.storage,
          preview = excluded.preview,
          updated_at = excluded.updated_at",
    )
    .bind(provider)
    .bind(&encrypted)
    .bind(STORAGE_ENC_V1)
    .bind(&preview)
    .bind(now_ms())
    .execute(pool)
    .await?;

    write_metadata_from_secret(pool, provider, Some(secret)).await
}

async fn write_api_key_to_pool(
    pool: &SqlitePool,
    provider: &str,
    secret: &str,
) -> AppResult<ApiKeyStatus> {
    let master_key = runtime_master_key()?;
    write_api_key_to_pool_with_key(pool, provider, secret, &master_key).await
}

async fn delete_api_key_from_pool(pool: &SqlitePool, provider: &str) -> AppResult<ApiKeyStatus> {
    validate_provider(provider)?;
    sqlx::query("DELETE FROM api_keys WHERE provider = ?1")
        .bind(provider)
        .execute(pool)
        .await?;
    write_metadata_from_secret(pool, provider, None).await
}

async fn get_api_key_from_pool_resolved(
    pool: &SqlitePool,
    provider: &str,
    master_key: Result<&[u8; MASTER_KEY_LEN], &AppError>,
) -> AppResult<Option<String>> {
    validate_provider(provider)?;
    let row = sqlx::query_as::<_, (String, String)>(
        "SELECT api_key, storage FROM api_keys WHERE provider = ?1",
    )
    .bind(provider)
    .fetch_optional(pool)
    .await?;

    let Some((stored_value, storage)) = row else {
        return Ok(None);
    };

    match storage.as_str() {
        STORAGE_ENC_V1 => {
            let key = master_key.map_err(|err| {
                AppError::Other(format!(
                    "无法加载本地设备主密钥以解密 {provider} 的 API Key，请在设置中重新配置：{err}"
                ))
            })?;
            let plaintext = decrypt_api_key_with_key(provider, &stored_value, key)?;
            Ok(Some(plaintext))
        }
        STORAGE_PLAIN => {
            match master_key {
                Ok(key) => match encrypt_api_key_with_key(provider, &stored_value, key) {
                    Ok(encrypted) => {
                        // 使用 CAS 条件防止并发 set_api_key / delete_api_key 被旧明文懒升级覆盖
                        if let Err(err) = sqlx::query(
                            "UPDATE api_keys
                             SET api_key = ?1, storage = ?2, updated_at = ?3
                             WHERE provider = ?4 AND storage = ?5 AND api_key = ?6",
                        )
                        .bind(&encrypted)
                        .bind(STORAGE_ENC_V1)
                        .bind(now_ms())
                        .bind(provider)
                        .bind(STORAGE_PLAIN)
                        .bind(&stored_value)
                        .execute(pool)
                        .await
                        {
                            log::warn!(
                                "failed to lazily upgrade legacy plain api_key for provider '{provider}': {err}"
                            );
                        }
                    }
                    Err(err) => {
                        log::warn!(
                            "failed to encrypt legacy plain api_key during lazy upgrade for provider '{provider}': {err}"
                        );
                    }
                },
                Err(err) => {
                    log::warn!(
                        "skipping lazy api_key encryption upgrade for provider '{provider}' (master key unavailable): {err}"
                    );
                }
            }
            Ok(Some(stored_value))
        }
        other => Err(AppError::Other(format!(
            "不支持的 API Key 存储格式 ({other})，请在设置中重新配置 {provider} 的 Key"
        ))),
    }
}

pub(crate) async fn get_api_key_from_pool_with_key(
    pool: &SqlitePool,
    provider: &str,
    master_key: &[u8; MASTER_KEY_LEN],
) -> AppResult<Option<String>> {
    get_api_key_from_pool_resolved(pool, provider, Ok(master_key)).await
}

pub(crate) async fn get_api_key_from_pool(
    pool: &SqlitePool,
    provider: &str,
) -> AppResult<Option<String>> {
    let master_key_res = runtime_master_key();
    get_api_key_from_pool_resolved(pool, provider, master_key_res.as_ref()).await
}

async fn list_configured_providers_from_pool(pool: &SqlitePool) -> AppResult<Vec<String>> {
    let mut out = Vec::new();
    for &provider in ALL_PROVIDERS {
        let present = sqlx::query_scalar::<_, i64>(
            "SELECT 1 FROM api_keys WHERE provider = ?1 LIMIT 1",
        )
        .bind(provider)
        .fetch_optional(pool)
        .await?;
        if present.is_some() {
            out.push(provider.to_string());
        }
    }
    Ok(out)
}

async fn list_api_key_statuses_from_pool(
    pool: &SqlitePool,
) -> AppResult<HashMap<String, ApiKeyStatus>> {
    let mut statuses = HashMap::new();
    for &provider in ALL_PROVIDERS {
        statuses.insert(
            provider.to_string(),
            get_api_key_status_from_pool(pool, provider).await?,
        );
    }
    Ok(statuses)
}

#[tauri::command]
pub async fn get_api_key_status(provider: String) -> AppResult<ApiKeyStatus> {
    validate_provider(&provider)?;
    let pool = db::pool()?;
    get_api_key_status_from_pool(&pool, &provider).await
}

#[tauri::command]
pub async fn list_api_key_statuses() -> AppResult<HashMap<String, ApiKeyStatus>> {
    let pool = db::pool()?;
    list_api_key_statuses_from_pool(&pool).await
}

#[tauri::command]
pub async fn set_api_key(provider: String, api_key: String) -> AppResult<()> {
    let trimmed = validate_input(&provider, &api_key)?;
    let pool = db::pool()?;
    write_api_key_to_pool(&pool, &provider, &trimmed).await?;
    Ok(())
}

#[tauri::command]
pub async fn delete_api_key(provider: String) -> AppResult<()> {
    validate_provider(&provider)?;
    let pool = db::pool()?;
    delete_api_key_from_pool(&pool, &provider).await?;
    Ok(())
}

#[tauri::command]
pub async fn get_api_key(provider: String) -> AppResult<String> {
    validate_provider(&provider)?;
    let pool = db::pool()?;
    match get_api_key_from_pool(&pool, &provider).await? {
        Some(secret) => Ok(secret),
        None => Err(AppError::NotFound("API Key 未配置".into())),
    }
}

/// 显式从旧 Keychain 导入某个 provider 的 Key。
/// 仅由用户点击“从旧 Keychain 导入”触发,会读取一次 Keychain 明文并写入 SQLite 配置。
#[tauri::command]
pub async fn sync_api_key_status(provider: String) -> AppResult<ApiKeyStatus> {
    validate_provider(&provider)?;
    let secret = read_secret_uncached(&provider)?;
    let pool = db::pool()?;
    match secret {
        Some(value) => write_api_key_to_pool(&pool, &provider, &value).await,
        None => delete_api_key_from_pool(&pool, &provider).await,
    }
}

/// 启动时前端调用,用于知道哪些 provider 已有 key。
/// 仅读取 SQLite 配置,不扫描 Keychain;旧 Key 需用户显式导入。
#[tauri::command]
pub async fn list_configured_providers() -> AppResult<Vec<String>> {
    let pool = db::pool()?;
    list_configured_providers_from_pool(&pool).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn fresh_pool() -> (SqlitePool, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("test.db");
        let url = format!("sqlite://{}?mode=rwc", db_path.display());
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect(&url)
            .await
            .unwrap();
        let init_sql = include_str!("../db/migrations/0001_init.sql");
        sqlx::query(init_sql).execute(&pool).await.unwrap();
        (pool, dir)
    }

    #[test]
    fn account_name_namespace_prefix() {
        assert_eq!(account_name("anthropic"), "api-key:anthropic");
        assert_eq!(account_name("minimaxi"), "api-key:minimaxi");
    }

    #[test]
    fn validate_provider_accepts_all_v11() {
        for p in ALL_PROVIDERS {
            assert!(validate_provider(p).is_ok(), "{p} 应被接受");
        }
    }

    #[test]
    fn validate_provider_accepts_custom_provider_ids() {
        assert!(validate_provider("custom:local_1").is_ok());
        assert!(validate_provider("custom:anthropic-proxy").is_ok());
        assert!(validate_provider("web_search_tavily").is_ok());
        assert!(validate_provider("web_search_brave").is_ok());
        assert!(validate_provider("web_search_searxng").is_ok());
        assert!(validate_provider("web_search_duckduckgo").is_ok());
        assert!(validate_provider("sync:webdav-password").is_ok());
        assert!(validate_provider("sync:s3-secret").is_ok());
        assert!(validate_provider("sync:passphrase").is_ok());
        assert!(validate_provider("sync:ab").is_ok());
    }

    #[test]
    fn validate_provider_rejects_malformed_custom_provider_ids() {
        let too_long_sync = format!("sync:{}", "a".repeat(49));
        for p in [
            "custom:",
            "custom:../x",
            "custom:abc/def",
            "custom:abc def",
            "web_search_",
            "web_search_../x",
            "sync:",
            "sync:a",
            "sync:UpperCase",
            "sync:../secret",
            "sync:a b",
            too_long_sync.as_str(),
        ] {
            assert!(validate_provider(p).is_err(), "{p} 应被拒绝");
        }
    }

    #[test]
    fn validate_provider_rejects_unknown() {
        let r = validate_provider("gemini");
        assert!(r.is_err());
        let msg = r.unwrap_err().to_string();
        assert!(msg.contains("gemini"), "应提到非法 provider 名");
        assert!(msg.contains("可选"), "应给出可选列表");
    }

    #[test]
    fn preview_for_sk_providers_use_sk_prefix() {
        // v1.3 修正:minimaxi 走 Anthropic 兼容协议,key 是 sk-cp-... 格式,
        // 跟其他三家一起走 sk-… 后缀。
        for p in ["anthropic", "deepseek", "openai", "minimaxi"] {
            let s = preview_for(p, "sk-anything-1234");
            assert!(s.starts_with("sk-"), "{p} 预览应 sk-: {s}");
            assert!(s.ends_with("1234"), "{p} 应保留后 4 位");
        }
    }

    #[test]
    fn preview_for_unknown_provider_falls_back() {
        let s = preview_for("gemini", "xxxx1234");
        assert_eq!(s, "…1234");
    }

    #[test]
    fn preview_for_custom_provider_hides_prefix() {
        let s = preview_for("custom:local_1", "secret-value-9876");
        assert_eq!(s, "…9876");
    }

    #[test]
    fn preview_for_short_key_safe_degrade() {
        let s = preview_for("anthropic", "abc");
        // len=3 < 4,slice 越界 → 应安全降级
        assert!(s.starts_with("sk-"));
    }

    #[tokio::test]
    async fn metadata_missing_returns_unknown_without_keychain_read() {
        let (pool, _dir) = fresh_pool().await;
        let status = get_api_key_status_from_pool(&pool, "anthropic")
            .await
            .unwrap();

        assert_eq!(
            status,
            ApiKeyStatus {
                configured: false,
                preview: None,
                metadata_known: false,
            }
        );
    }

    #[tokio::test]
    async fn write_api_key_to_pool_records_configured_status() {
        let (pool, dir) = fresh_pool().await;
        let master_key = load_or_create_master_key_at(&dir.path().join("claw.master.key")).unwrap();

        let written = write_api_key_to_pool_with_key(&pool, "deepseek", "sk-test-1234", &master_key)
            .await
            .unwrap();
        let status = get_api_key_status_from_pool(&pool, "deepseek")
            .await
            .unwrap();

        assert_eq!(written, status);
        assert_eq!(
            status,
            ApiKeyStatus {
                configured: true,
                preview: Some("sk-…1234".to_string()),
                metadata_known: true,
            }
        );
        assert_eq!(
            get_api_key_from_pool_with_key(&pool, "deepseek", &master_key)
                .await
                .unwrap(),
            Some("sk-test-1234".to_string())
        );
    }

    #[tokio::test]
    async fn delete_api_key_marks_known_absent() {
        let (pool, dir) = fresh_pool().await;
        let master_key = load_or_create_master_key_at(&dir.path().join("claw.master.key")).unwrap();

        write_api_key_to_pool_with_key(&pool, "openai", "sk-proj-1234", &master_key)
            .await
            .unwrap();
        delete_api_key_from_pool(&pool, "openai").await.unwrap();
        let status = get_api_key_status_from_pool(&pool, "openai").await.unwrap();

        assert_eq!(
            status,
            ApiKeyStatus {
                configured: false,
                preview: None,
                metadata_known: true,
            }
        );
        assert_eq!(
            get_api_key_from_pool_with_key(&pool, "openai", &master_key)
                .await
                .unwrap(),
            None
        );
    }

    #[tokio::test]
    async fn legacy_metadata_configured_without_api_key_prompts_import() {
        let (pool, _dir) = fresh_pool().await;

        write_metadata_from_secret(&pool, "anthropic", Some("sk-ant-1234"))
            .await
            .unwrap();
        let status = get_api_key_status_from_pool(&pool, "anthropic")
            .await
            .unwrap();

        assert_eq!(
            status,
            ApiKeyStatus {
                configured: false,
                preview: None,
                metadata_known: false,
            }
        );
    }

    #[tokio::test]
    async fn list_configured_providers_reads_static_api_keys_only() {
        let (pool, dir) = fresh_pool().await;
        let master_key = load_or_create_master_key_at(&dir.path().join("claw.master.key")).unwrap();

        write_api_key_to_pool_with_key(&pool, "anthropic", "sk-ant-1234", &master_key)
            .await
            .unwrap();
        write_api_key_to_pool_with_key(&pool, "custom:local_1", "secret-5678", &master_key)
            .await
            .unwrap();
        write_metadata_from_secret(&pool, "deepseek", Some("sk-old-metadata"))
            .await
            .unwrap();

        let configured = list_configured_providers_from_pool(&pool).await.unwrap();

        assert_eq!(configured, vec!["anthropic".to_string()]);
    }

    #[tokio::test]
    async fn list_api_key_statuses_returns_all_static_providers() {
        let (pool, dir) = fresh_pool().await;
        let master_key = load_or_create_master_key_at(&dir.path().join("claw.master.key")).unwrap();

        write_api_key_to_pool_with_key(&pool, "minimaxi", "sk-cp-1234", &master_key)
            .await
            .unwrap();
        let statuses = list_api_key_statuses_from_pool(&pool).await.unwrap();

        assert_eq!(statuses.len(), ALL_PROVIDERS.len());
        assert!(statuses.get("minimaxi").unwrap().configured);
        assert!(!statuses.get("openai").unwrap().configured);
    }

    #[test]
    fn validate_input_valid_anthropic_trims() {
        let r = validate_input("anthropic", "  sk-ant-1234  ");
        assert!(r.is_ok());
        assert_eq!(r.unwrap(), "sk-ant-1234");
    }

    #[test]
    fn validate_input_rejects_empty() {
        let r = validate_input("anthropic", "   ");
        assert!(r.is_err());
        assert!(r.unwrap_err().to_string().contains("不能为空"));
    }

    #[test]
    fn validate_input_accepts_minimaxi_sk_cp_prefix() {
        // v1.3 修正:MiniMax 走 Anthropic 兼容协议,key 格式是 sk-cp-...。
        // 后端只校验非空 + trim,不强制任何具体前缀。
        let r = validate_input("minimaxi", "sk-cp-w8Wej...1234");
        assert!(r.is_ok());
        assert_eq!(r.unwrap(), "sk-cp-w8Wej...1234");
    }

    #[test]
    fn validate_input_accepts_legacy_sk_prefix() {
        // 兼容:sk- 前缀(Anthropic / OpenAI / 旧 MiniMax 账号)仍接受
        let r = validate_input("openai", "sk-proj-1234");
        assert!(r.is_ok());
        assert_eq!(r.unwrap(), "sk-proj-1234");
    }

    #[test]
    fn validate_input_rejects_unknown_provider_before_trim() {
        let r = validate_input("gemini", "sk-abc");
        assert!(r.is_err());
    }

    #[tokio::test]
    async fn write_and_read_encrypts_at_rest_with_enc_v1_and_unique_nonces() {
        let (pool, dir) = fresh_pool().await;
        let master_key = load_or_create_master_key_at(&dir.path().join("claw.master.key")).unwrap();

        let cases = [
            ("anthropic", "sk-ant-api03-super-secret-1234", "sk-…1234"),
            ("custom:local_1", "custom-token-value-5678", "…5678"),
            ("web_search_tavily", "tvly-prod-key-9012", "…9012"),
            ("sync:passphrase", "my-e2ee-sync-passphrase-3456", "…3456"),
        ];

        for (provider, secret, expected_preview) in cases {
            let status = write_api_key_to_pool_with_key(&pool, provider, secret, &master_key)
                .await
                .unwrap();
            assert!(status.configured);
            assert_eq!(status.preview.as_deref(), Some(expected_preview));

            let (raw_stored, storage, preview) = sqlx::query_as::<_, (String, String, Option<String>)>(
                "SELECT api_key, storage, preview FROM api_keys WHERE provider = ?1",
            )
            .bind(provider)
            .fetch_one(&pool)
            .await
            .unwrap();

            assert_eq!(storage, "enc-v1", "{provider} must use enc-v1 storage");
            assert!(
                raw_stored.starts_with("v1:"),
                "{provider} encrypted payload must have v1: prefix"
            );
            assert!(
                !raw_stored.contains(secret),
                "{provider} raw SQLite row must never contain plaintext secret"
            );
            assert_eq!(preview.as_deref(), Some(expected_preview));

            let round_trip = get_api_key_from_pool_with_key(&pool, provider, &master_key)
                .await
                .unwrap();
            assert_eq!(round_trip.as_deref(), Some(secret));
        }

        // Re-writing the identical secret must use a fresh random 12-byte nonce
        let (first_ct,) =
            sqlx::query_as::<_, (String,)>("SELECT api_key FROM api_keys WHERE provider = 'anthropic'")
                .fetch_one(&pool)
                .await
                .unwrap();
        write_api_key_to_pool_with_key(
            &pool,
            "anthropic",
            "sk-ant-api03-super-secret-1234",
            &master_key,
        )
        .await
        .unwrap();
        let (second_ct,) =
            sqlx::query_as::<_, (String,)>("SELECT api_key FROM api_keys WHERE provider = 'anthropic'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_ne!(
            first_ct, second_ct,
            "re-encrypting identical secret must produce distinct ciphertext via random nonce"
        );
    }

    #[tokio::test]
    async fn legacy_plain_row_is_transparently_read_and_lazily_upgraded_to_enc_v1() {
        let (pool, dir) = fresh_pool().await;
        let master_key = load_or_create_master_key_at(&dir.path().join("claw.master.key")).unwrap();
        let legacy_secret = "sk-legacy-plain-9999";

        sqlx::query(
            "INSERT INTO api_keys (provider, api_key, storage, preview, updated_at)
             VALUES ('openai', ?1, 'plain', 'sk-…9999', 100)",
        )
        .bind(legacy_secret)
        .execute(&pool)
        .await
        .unwrap();

        let first_read = get_api_key_from_pool_with_key(&pool, "openai", &master_key)
            .await
            .unwrap();
        assert_eq!(first_read.as_deref(), Some(legacy_secret));

        // Verify in-place upgrade happened atomically
        let (upgraded_raw, upgraded_storage) = sqlx::query_as::<_, (String, String)>(
            "SELECT api_key, storage FROM api_keys WHERE provider = 'openai'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(upgraded_storage, "enc-v1");
        assert!(upgraded_raw.starts_with("v1:"));
        assert!(!upgraded_raw.contains(legacy_secret));

        // Subsequent read decrypts the upgraded enc-v1 row cleanly
        let second_read = get_api_key_from_pool_with_key(&pool, "openai", &master_key)
            .await
            .unwrap();
        assert_eq!(second_read.as_deref(), Some(legacy_secret));
    }

    #[tokio::test]
    async fn legacy_plain_row_still_returns_plaintext_when_master_key_unavailable() {
        let (pool, _dir) = fresh_pool().await;
        let legacy_secret = "sk-fallback-plain-7777";

        sqlx::query(
            "INSERT INTO api_keys (provider, api_key, storage, preview, updated_at)
             VALUES ('deepseek', ?1, 'plain', 'sk-…7777', 100)",
        )
        .bind(legacy_secret)
        .execute(&pool)
        .await
        .unwrap();

        let key_err = AppError::Other("master key unavailable".into());
        let read = get_api_key_from_pool_resolved(&pool, "deepseek", Err(&key_err))
            .await
            .unwrap();
        assert_eq!(read.as_deref(), Some(legacy_secret));

        // Row remains intact for future upgrade
        let (raw, storage) = sqlx::query_as::<_, (String, String)>(
            "SELECT api_key, storage FROM api_keys WHERE provider = 'deepseek'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(raw, legacy_secret);
        assert_eq!(storage, "plain");
    }

    #[tokio::test]
    async fn tampered_ciphertext_fails_closed_without_overwriting_row() {
        let (pool, dir) = fresh_pool().await;
        let master_key = load_or_create_master_key_at(&dir.path().join("claw.master.key")).unwrap();
        let secret = "sk-ant-tamper-check-4321";

        write_api_key_to_pool_with_key(&pool, "anthropic", secret, &master_key)
            .await
            .unwrap();

        let (orig_stored,) = sqlx::query_as::<_, (String,)>(
            "SELECT api_key FROM api_keys WHERE provider = 'anthropic'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let mut raw_bytes = decode_base64(orig_stored.strip_prefix("v1:").unwrap()).unwrap();
        let last = raw_bytes.len() - 1;
        raw_bytes[last] ^= 0x01;
        let tampered = format!("v1:{}", encode_base64(&raw_bytes));

        sqlx::query("UPDATE api_keys SET api_key = ?1 WHERE provider = 'anthropic'")
            .bind(&tampered)
            .execute(&pool)
            .await
            .unwrap();

        let err = get_api_key_from_pool_with_key(&pool, "anthropic", &master_key)
            .await
            .unwrap_err();
        let msg = err.to_string();
        assert!(msg.contains("重新配置"), "error should tell user to reconfigure: {msg}");
        assert!(!msg.contains(secret), "error must never leak secret");
        assert!(!msg.contains(&tampered), "error must never leak ciphertext");

        // Row must NOT be overwritten or deleted on fail-closed read
        let (after_raw, after_storage) = sqlx::query_as::<_, (String, String)>(
            "SELECT api_key, storage FROM api_keys WHERE provider = 'anthropic'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(after_raw, tampered);
        assert_eq!(after_storage, "enc-v1");
    }

    #[tokio::test]
    async fn cross_provider_aad_swap_and_wrong_master_key_fail_closed() {
        let (pool, dir) = fresh_pool().await;
        let key_a = load_or_create_master_key_at(&dir.path().join("key-a.key")).unwrap();
        let key_b = load_or_create_master_key_at(&dir.path().join("key-b.key")).unwrap();
        assert_ne!(key_a, key_b);

        write_api_key_to_pool_with_key(&pool, "anthropic", "sk-ant-bound-1111", &key_a)
            .await
            .unwrap();

        let (ct,) = sqlx::query_as::<_, (String,)>(
            "SELECT api_key FROM api_keys WHERE provider = 'anthropic'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();

        // Transplant anthropic ciphertext into openai row
        sqlx::query(
            "INSERT INTO api_keys (provider, api_key, storage, preview, updated_at)
             VALUES ('openai', ?1, 'enc-v1', 'sk-…1111', 200)",
        )
        .bind(&ct)
        .execute(&pool)
        .await
        .unwrap();

        assert!(
            get_api_key_from_pool_with_key(&pool, "openai", &key_a)
                .await
                .is_err(),
            "ciphertext transplanted to another provider must fail AAD check"
        );
        assert!(
            get_api_key_from_pool_with_key(&pool, "anthropic", &key_b)
                .await
                .is_err(),
            "decrypting with wrong master key must fail closed"
        );
    }

    #[tokio::test]
    async fn corrupted_payload_and_unknown_storage_fail_closed() {
        let (pool, dir) = fresh_pool().await;
        let master_key = load_or_create_master_key_at(&dir.path().join("claw.master.key")).unwrap();

        for (provider, api_key, storage) in [
            ("anthropic", "no-v1-prefix", "enc-v1"),
            ("openai", "v1:!!!not-base64!!!", "enc-v1"),
            ("deepseek", "v1:YWJjZA==", "enc-v1"), // too short (< 12 nonce + 16 tag)
            ("minimaxi", "sk-plain-value", "enc-v2"),
            ("custom:bad_storage", "sk-plain-value", "unknown"),
        ] {
            sqlx::query(
                "INSERT OR REPLACE INTO api_keys (provider, api_key, storage, preview, updated_at)
                 VALUES (?1, ?2, ?3, '…0000', 300)",
            )
            .bind(provider)
            .bind(api_key)
            .bind(storage)
            .execute(&pool)
            .await
            .unwrap();

            assert!(
                get_api_key_from_pool_with_key(&pool, provider, &master_key)
                    .await
                    .is_err(),
                "provider={provider} storage={storage} must fail closed"
            );
        }

        // enc-v1 with unavailable master key must also fail closed
        write_api_key_to_pool_with_key(&pool, "anthropic", "sk-ant-locked-8888", &master_key)
            .await
            .unwrap();
        let missing_key_err = AppError::Other("master key missing".into());
        assert!(
            get_api_key_from_pool_resolved(&pool, "anthropic", Err(&missing_key_err))
                .await
                .is_err(),
            "enc-v1 row must fail closed when master key cannot be loaded"
        );
    }

    #[test]
    fn master_key_file_created_with_0600_reused_idempotently_and_race_safe() {
        let dir = tempfile::tempdir().unwrap();
        let key_path = dir.path().join("claw.master.key");

        let key1 = load_or_create_master_key_at(&key_path).unwrap();
        assert!(key_path.exists());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&key_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "master key file must be created with 0600 perms");
        }

        // Idempotent reload returns identical bytes
        let key2 = load_or_create_master_key_at(&key_path).unwrap();
        assert_eq!(key1, key2);

        // Reloading re-tightens loosened permissions on Unix
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&key_path, std::fs::Permissions::from_mode(0o644)).unwrap();
            let key3 = load_or_create_master_key_at(&key_path).unwrap();
            assert_eq!(key1, key3);
            let mode = std::fs::metadata(&key_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "existing master key perms must be tightened back to 0600");
        }

        // Corrupted existing key file must fail closed and NOT be overwritten
        let bad_path = dir.path().join("corrupt.master.key");
        std::fs::write(&bad_path, "corrupted-key-content").unwrap();
        assert!(load_or_create_master_key_at(&bad_path).is_err());
        assert_eq!(
            std::fs::read_to_string(&bad_path).unwrap(),
            "corrupted-key-content",
            "corrupted key file must never be silently overwritten"
        );

        // Concurrent startup calls must converge on a single key without overwriting
        let race_dir = tempfile::tempdir().unwrap();
        let race_path = race_dir.path().join("claw.master.key");
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let p = race_path.clone();
                std::thread::spawn(move || load_or_create_master_key_at(&p).unwrap())
            })
            .collect();
        let results: Vec<[u8; 32]> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        for key in &results[1..] {
            assert_eq!(key, &results[0], "all concurrent threads must agree on one master key");
        }
        let entries: Vec<_> = std::fs::read_dir(race_dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["claw.master.key".to_string()]);
    }
}
