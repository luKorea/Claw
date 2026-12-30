use std::num::NonZeroU32;
use std::time::{Duration, Instant};

use chrono::Utc;
use reqwest::{Client, Method, StatusCode};
use ring::aead::{self, Aad, LessSafeKey, Nonce, UnboundKey};
use ring::digest::{self, SHA256};
use ring::hmac;
use ring::pbkdf2;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::util::{apply_configured_proxy, decode_base64, encode_base64, sanitize_secret};

const SYNC_ENVELOPE_FORMAT: &str = "claw-sync-enc-v1";
const SYNC_ENVELOPE_KDF: &str = "pbkdf2-sha256";
const SYNC_PBKDF2_ITERATIONS: u32 = 100_000;
const SYNC_MIN_ITERATIONS: u32 = 10_000;
const SYNC_MAX_ITERATIONS: u32 = 2_000_000;
const SYNC_SALT_LEN: usize = 16;
const SYNC_NONCE_LEN: usize = 12;
const SYNC_KEY_LEN: usize = 32;
const SYNC_HTTP_TIMEOUT_SECS: u64 = 30;
const SYNC_MAX_PAYLOAD_BYTES: usize = 50 * 1024 * 1024;
const SYNC_USER_AGENT: &str = "claw-client/2.1-sync";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CloudSyncProviderKind {
    Webdav,
    S3,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncRemoteConfig {
    pub provider: CloudSyncProviderKind,
    pub endpoint: String,
    #[serde(default)]
    pub bucket: Option<String>,
    #[serde(default)]
    pub region: Option<String>,
    pub path: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub remote_exists: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncPullResult {
    pub exists: bool,
    pub encrypted: bool,
    pub payload_json: Option<String>,
    pub etag: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncPushResult {
    pub ok: bool,
    pub encrypted: bool,
    pub bytes_written: usize,
    pub etag: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EncryptedSyncEnvelope {
    format: String,
    kdf: String,
    iterations: u32,
    salt: String,
    nonce: String,
    ciphertext: String,
}

/// 客户端信封加密（AES-256-GCM + PBKDF2-HMAC-SHA256 100k 次迭代 + 随机 salt/nonce）。
pub fn encrypt_sync_payload(plaintext: &str, passphrase: &str) -> AppResult<String> {
    if passphrase.is_empty() {
        return Err(AppError::InvalidInput("同步加密口令不能为空".into()));
    }

    let rng = SystemRandom::new();
    let mut salt = [0u8; SYNC_SALT_LEN];
    let mut nonce_bytes = [0u8; SYNC_NONCE_LEN];
    rng.fill(&mut salt)
        .map_err(|_| AppError::Other("生成加密随机盐失败".into()))?;
    rng.fill(&mut nonce_bytes)
        .map_err(|_| AppError::Other("生成加密随机 Nonce 失败".into()))?;

    let mut derived_key = [0u8; SYNC_KEY_LEN];
    let iterations = NonZeroU32::new(SYNC_PBKDF2_ITERATIONS).expect("non-zero iterations");
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        iterations,
        &salt,
        passphrase.as_bytes(),
        &mut derived_key,
    );

    let unbound = UnboundKey::new(&aead::AES_256_GCM, &derived_key)
        .map_err(|_| AppError::Other("初始化 AES-256-GCM 密钥失败".into()))?;
    let key = LessSafeKey::new(unbound);

    let mut in_out = plaintext.as_bytes().to_vec();
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    key.seal_in_place_append_tag(nonce, Aad::from(SYNC_ENVELOPE_FORMAT.as_bytes()), &mut in_out)
        .map_err(|_| AppError::Other("AES-256-GCM 加密失败".into()))?;

    let envelope = EncryptedSyncEnvelope {
        format: SYNC_ENVELOPE_FORMAT.to_string(),
        kdf: SYNC_ENVELOPE_KDF.to_string(),
        iterations: SYNC_PBKDF2_ITERATIONS,
        salt: encode_base64(&salt),
        nonce: encode_base64(&nonce_bytes),
        ciphertext: encode_base64(&in_out),
    };

    serde_json::to_string(&envelope).map_err(AppError::Serde)
}

/// 客户端信封解密：校验格式、迭代次数安全边界与 GCM 认证标签。
pub fn decrypt_sync_payload(raw: &str, passphrase: &str) -> AppResult<String> {
    if passphrase.is_empty() {
        return Err(AppError::InvalidInput(
            "远端同步快照已加密，请输入同步加密口令".into(),
        ));
    }

    let envelope: EncryptedSyncEnvelope = serde_json::from_str(raw)
        .map_err(|e| AppError::InvalidInput(format!("远端加密信封 JSON 格式无效: {e}")))?;

    if envelope.format != SYNC_ENVELOPE_FORMAT {
        return Err(AppError::InvalidInput(format!(
            "不支持的同步加密格式: {}",
            envelope.format
        )));
    }
    if envelope.kdf != SYNC_ENVELOPE_KDF {
        return Err(AppError::InvalidInput(format!(
            "不支持的密钥派生算法: {}",
            envelope.kdf
        )));
    }
    if !(SYNC_MIN_ITERATIONS..=SYNC_MAX_ITERATIONS).contains(&envelope.iterations) {
        return Err(AppError::InvalidInput(format!(
            "同步加密迭代次数超出安全范围: {}",
            envelope.iterations
        )));
    }

    let salt = decode_base64(&envelope.salt)?;
    if salt.len() < 8 {
        return Err(AppError::InvalidInput("加密信封 salt 长度无效".into()));
    }
    let nonce_vec = decode_base64(&envelope.nonce)?;
    let nonce_bytes: [u8; SYNC_NONCE_LEN] = nonce_vec
        .try_into()
        .map_err(|_| AppError::InvalidInput("加密信封 nonce 必须为 12 字节".into()))?;
    let mut ciphertext = decode_base64(&envelope.ciphertext)?;
    if ciphertext.len() < aead::AES_256_GCM.tag_len() {
        return Err(AppError::InvalidInput("加密信封密文长度无效".into()));
    }

    let mut derived_key = [0u8; SYNC_KEY_LEN];
    let iterations = NonZeroU32::new(envelope.iterations).expect("validated non-zero iterations");
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        iterations,
        &salt,
        passphrase.as_bytes(),
        &mut derived_key,
    );

    let unbound = UnboundKey::new(&aead::AES_256_GCM, &derived_key)
        .map_err(|_| AppError::Other("初始化 AES-256-GCM 密钥失败".into()))?;
    let key = LessSafeKey::new(unbound);

    let plaintext_bytes = key
        .open_in_place(
            Nonce::assume_unique_for_key(nonce_bytes),
            Aad::from(SYNC_ENVELOPE_FORMAT.as_bytes()),
            &mut ciphertext,
        )
        .map_err(|_| AppError::InvalidInput("解密失败：加密口令错误或远端数据已损坏".into()))?;

    String::from_utf8(plaintext_bytes.to_vec())
        .map_err(|_| AppError::InvalidInput("解密后的同步数据不是有效的 UTF-8 文本".into()))
}

fn is_encrypted_envelope(raw: &str) -> bool {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) else {
        return false;
    };
    val.get("format")
        .and_then(|v| v.as_str())
        .map(|s| s == SYNC_ENVELOPE_FORMAT)
        .unwrap_or(false)
}

fn build_sync_client() -> AppResult<Client> {
    apply_configured_proxy(Client::builder())
        .timeout(Duration::from_secs(SYNC_HTTP_TIMEOUT_SECS))
        .user_agent(SYNC_USER_AGENT)
        .build()
        .map_err(|e| AppError::Other(format!("构建云同步 HTTP 客户端失败: {e}")))
}

fn validate_sync_endpoint(raw: &str) -> AppResult<reqwest::Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("云同步服务端地址不能为空".into()));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::InvalidInput("云同步地址包含非法控制字符".into()));
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| AppError::InvalidInput(format!("云同步地址格式无效: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(AppError::InvalidInput(
            "云同步地址必须为有效的 http:// 或 https:// URL".into(),
        ));
    }
    Ok(parsed)
}

fn normalize_remote_segments(raw_path: &str) -> AppResult<Vec<String>> {
    let mut segments = Vec::new();
    for seg in raw_path.trim().replace('\\', "/").split('/') {
        let s = seg.trim();
        if s.is_empty() || s == "." {
            continue;
        }
        if s == ".." {
            return Err(AppError::InvalidInput("远端路径不允许包含 ..".into()));
        }
        segments.push(s.to_string());
    }
    if segments.is_empty() {
        segments.push("claw-sync".to_string());
        segments.push("snapshot.json".to_string());
    }
    Ok(segments)
}

/// RFC 3986 / AWS SigV4 URI 编码：保留 unreserved 字符（`A-Z a-z 0-9 - _ . ~`），其余按大写 `%XX`。
pub(crate) fn aws_uri_encode_segment(segment: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(segment.len());
    for &b in segment.as_bytes() {
        let unreserved =
            b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
        if unreserved {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0F) as usize] as char);
        }
    }
    out
}

fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0F) as usize] as char);
    }
    out
}

fn sha256_hex(bytes: &[u8]) -> String {
    let d = digest::digest(&SHA256, bytes);
    hex_lower(d.as_ref())
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let signing_key = hmac::Key::new(hmac::HMAC_SHA256, key);
    hmac::sign(&signing_key, data).as_ref().to_vec()
}

fn host_header_for_url(url: &reqwest::Url) -> AppResult<String> {
    let host = url
        .host_str()
        .ok_or_else(|| AppError::InvalidInput("URL 缺少主机名".into()))?;
    let default_port = match url.scheme() {
        "https" => Some(443),
        "http" => Some(80),
        _ => None,
    };
    match url.port() {
        Some(port) if Some(port) != default_port => Ok(format!("{host}:{port}")),
        _ => Ok(host.to_string()),
    }
}

fn extract_etag(headers: &reqwest::header::HeaderMap) -> Option<String> {
    headers
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn sanitize_sync_error(err: impl ToString, config: &CloudSyncRemoteConfig) -> AppError {
    let msg = sanitize_secret(&err.to_string(), &config.secret);
    AppError::Other(msg)
}

// ── WebDAV ──────────────────────────────────────────────────────────────────

fn build_webdav_url(endpoint: &reqwest::Url, segments: &[String]) -> String {
    let base = endpoint.as_str().trim_end_matches('/');
    if segments.is_empty() {
        return base.to_string();
    }
    let encoded: Vec<String> = segments.iter().map(|s| aws_uri_encode_segment(s)).collect();
    format!("{base}/{}", encoded.join("/"))
}

fn attach_webdav_auth(
    req: reqwest::RequestBuilder,
    config: &CloudSyncRemoteConfig,
) -> reqwest::RequestBuilder {
    if !config.username.trim().is_empty() || !config.secret.is_empty() {
        req.basic_auth(config.username.trim(), Some(&config.secret))
    } else {
        req
    }
}

async fn webdav_test(config: &CloudSyncRemoteConfig) -> AppResult<CloudSyncTestResult> {
    let started = Instant::now();
    let endpoint = validate_sync_endpoint(&config.endpoint)?;
    let segments = normalize_remote_segments(&config.path)?;
    let target_url = build_webdav_url(&endpoint, &segments);
    let client = build_sync_client()?;

    let propfind = Method::from_bytes(b"PROPFIND")
        .map_err(|e| AppError::Other(format!("构造 PROPFIND 方法失败: {e}")))?;

    let resp = attach_webdav_auth(
        client
            .request(propfind.clone(), &target_url)
            .header("Depth", "0"),
        config,
    )
    .send()
    .await
    .map_err(|e| sanitize_sync_error(format!("WebDAV 连接失败: {e}"), config))?;

    let status = resp.status();
    if status.is_success() || status.as_u16() == 207 {
        return Ok(CloudSyncTestResult {
            ok: true,
            latency_ms: started.elapsed().as_millis() as u64,
            remote_exists: true,
            message: format!("WebDAV 连接成功，已检测到远端快照（HTTP {}）", status.as_u16()),
        });
    }

    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        return Ok(CloudSyncTestResult {
            ok: false,
            latency_ms: started.elapsed().as_millis() as u64,
            remote_exists: false,
            message: format!("WebDAV 认证或权限失败（HTTP {}）", status.as_u16()),
        });
    }

    if status == StatusCode::NOT_FOUND {
        // 文件尚不存在，进一步探测根目录确认服务端连通性与凭据有效
        let root_url = endpoint.as_str().trim_end_matches('/').to_string();
        let root_resp = attach_webdav_auth(
            client.request(propfind, &root_url).header("Depth", "0"),
            config,
        )
        .send()
        .await
        .map_err(|e| sanitize_sync_error(format!("WebDAV 根目录探测失败: {e}"), config))?;
        let root_status = root_resp.status();
        let ok = root_status.is_success() || root_status.as_u16() == 207;
        return Ok(CloudSyncTestResult {
            ok,
            latency_ms: started.elapsed().as_millis() as u64,
            remote_exists: false,
            message: if ok {
                "WebDAV 连接成功，远端尚无同步快照（首次推送将自动创建）".to_string()
            } else {
                format!("WebDAV 根目录不可访问（HTTP {}）", root_status.as_u16())
            },
        });
    }

    Ok(CloudSyncTestResult {
        ok: false,
        latency_ms: started.elapsed().as_millis() as u64,
        remote_exists: false,
        message: format!("WebDAV 返回异常状态码 HTTP {}", status.as_u16()),
    })
}

async fn webdav_pull(config: &CloudSyncRemoteConfig) -> AppResult<(bool, Option<String>, Option<String>)> {
    let endpoint = validate_sync_endpoint(&config.endpoint)?;
    let segments = normalize_remote_segments(&config.path)?;
    let target_url = build_webdav_url(&endpoint, &segments);
    let client = build_sync_client()?;

    let resp = attach_webdav_auth(client.get(&target_url), config)
        .send()
        .await
        .map_err(|e| sanitize_sync_error(format!("WebDAV 拉取失败: {e}"), config))?;

    if resp.status() == StatusCode::NOT_FOUND {
        return Ok((false, None, None));
    }
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(180).collect();
        return Err(sanitize_sync_error(
            format!("WebDAV 拉取失败（HTTP {code}）: {snippet}"),
            config,
        ));
    }

    let etag = extract_etag(resp.headers());
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| sanitize_sync_error(format!("读取 WebDAV 响应体失败: {e}"), config))?;
    if bytes.len() > SYNC_MAX_PAYLOAD_BYTES {
        return Err(AppError::InvalidInput("远端同步快照超过 50MB 上限".into()));
    }
    let text = String::from_utf8(bytes.to_vec())
        .map_err(|_| AppError::InvalidInput("远端同步快照不是有效的 UTF-8 文本".into()))?;
    Ok((true, Some(text), etag))
}

async fn webdav_ensure_parent_dirs(
    client: &Client,
    endpoint: &reqwest::Url,
    segments: &[String],
    config: &CloudSyncRemoteConfig,
) -> AppResult<()> {
    if segments.len() <= 1 {
        return Ok(());
    }
    let mkcol = Method::from_bytes(b"MKCOL")
        .map_err(|e| AppError::Other(format!("构造 MKCOL 方法失败: {e}")))?;

    for idx in 1..segments.len() {
        let dir_url = build_webdav_url(endpoint, &segments[..idx]);
        let resp = attach_webdav_auth(client.request(mkcol.clone(), &dir_url), config)
            .send()
            .await
            .map_err(|e| sanitize_sync_error(format!("WebDAV 创建远端目录失败: {e}"), config))?;
        let status = resp.status();
        // 201 Created, 200/204 OK, 405 Method Not Allowed (already exists), 301/302/409 (exists)
        if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
            return Err(AppError::Other(format!(
                "WebDAV 创建目录权限不足（HTTP {}）",
                status.as_u16()
            )));
        }
    }
    Ok(())
}

async fn webdav_push(
    config: &CloudSyncRemoteConfig,
    body: String,
) -> AppResult<(usize, Option<String>)> {
    let endpoint = validate_sync_endpoint(&config.endpoint)?;
    let segments = normalize_remote_segments(&config.path)?;
    let target_url = build_webdav_url(&endpoint, &segments);
    let client = build_sync_client()?;

    webdav_ensure_parent_dirs(&client, &endpoint, &segments, config).await?;

    let bytes_len = body.len();
    let resp = attach_webdav_auth(
        client
            .put(&target_url)
            .header(reqwest::header::CONTENT_TYPE, "application/json; charset=utf-8")
            .body(body),
        config,
    )
    .send()
    .await
    .map_err(|e| sanitize_sync_error(format!("WebDAV 推送失败: {e}"), config))?;

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        let snippet: String = text.chars().take(180).collect();
        return Err(sanitize_sync_error(
            format!("WebDAV 推送失败（HTTP {code}）: {snippet}"),
            config,
        ));
    }

    let etag = extract_etag(resp.headers());
    Ok((bytes_len, etag))
}

// ── S3 Compatible (AWS Signature V4) ────────────────────────────────────────

#[derive(Debug, Clone)]
pub(crate) struct SigV4Output {
    pub authorization: String,
    pub amz_date: String,
    pub payload_sha256: String,
    #[cfg_attr(not(test), allow(dead_code))]
    pub signature: String,
}

/// 纯 Rust AWS Signature V4 签名计算（基于 `ring::hmac` + `ring::digest::SHA256`）。
#[allow(clippy::too_many_arguments)]
pub(crate) fn compute_aws_sigv4(
    method: &str,
    canonical_uri: &str,
    canonical_query: &str,
    host: &str,
    region: &str,
    service: &str,
    access_key: &str,
    secret_key: &str,
    amz_date: &str,
    payload: &[u8],
    extra_headers: &[(&str, &str)],
) -> SigV4Output {
    let date_stamp = &amz_date[..8.min(amz_date.len())];
    let payload_sha256 = sha256_hex(payload);

    let mut headers: Vec<(String, String)> = vec![
        ("host".to_string(), host.trim().to_string()),
        (
            "x-amz-content-sha256".to_string(),
            payload_sha256.clone(),
        ),
        ("x-amz-date".to_string(), amz_date.to_string()),
    ];
    for (k, v) in extra_headers {
        headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
    }
    headers.sort_by(|a, b| a.0.cmp(&b.0));

    let mut canonical_headers = String::new();
    let mut signed_header_names = Vec::with_capacity(headers.len());
    for (k, v) in &headers {
        canonical_headers.push_str(k);
        canonical_headers.push(':');
        canonical_headers.push_str(v);
        canonical_headers.push('\n');
        signed_header_names.push(k.as_str());
    }
    let signed_headers = signed_header_names.join(";");

    let canonical_request = format!(
        "{method}\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\n{payload_sha256}"
    );
    let canonical_request_hash = sha256_hex(canonical_request.as_bytes());
    let credential_scope = format!("{date_stamp}/{region}/{service}/aws4_request");
    let string_to_sign =
        format!("AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{canonical_request_hash}");

    let k_secret = format!("AWS4{secret_key}");
    let k_date = hmac_sha256(k_secret.as_bytes(), date_stamp.as_bytes());
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, service.as_bytes());
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex_lower(&hmac_sha256(&k_signing, string_to_sign.as_bytes()));

    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}"
    );

    SigV4Output {
        authorization,
        amz_date: amz_date.to_string(),
        payload_sha256,
        signature,
    }
}

struct S3ResolvedTarget {
    url: String,
    canonical_uri: String,
    host: String,
    region: String,
    bucket: String,
}

fn resolve_s3_target(
    config: &CloudSyncRemoteConfig,
    include_object_key: bool,
) -> AppResult<S3ResolvedTarget> {
    let endpoint = validate_sync_endpoint(&config.endpoint)?;
    let bucket = config
        .bucket
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::InvalidInput("S3 模式必须填写 Bucket 名称".into()))?
        .to_string();
    if config.username.trim().is_empty() || config.secret.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "S3 模式必须填写 Access Key ID 与 Secret Access Key".into(),
        ));
    }

    let region = config
        .region
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("auto")
        .to_string();

    let host = host_header_for_url(&endpoint)?;

    let mut path_segments: Vec<String> = endpoint
        .path()
        .split('/')
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect();
    path_segments.push(bucket.clone());
    if include_object_key {
        path_segments.extend(normalize_remote_segments(&config.path)?);
    }

    let encoded_segments: Vec<String> = path_segments
        .iter()
        .map(|s| aws_uri_encode_segment(s))
        .collect();
    let canonical_uri = format!("/{}", encoded_segments.join("/"));

    let origin = format!("{}://{}", endpoint.scheme(), host);
    let url = format!("{origin}{canonical_uri}");

    Ok(S3ResolvedTarget {
        url,
        canonical_uri,
        host,
        region,
        bucket,
    })
}

async fn send_s3_signed_request(
    client: &Client,
    method: Method,
    target: &S3ResolvedTarget,
    config: &CloudSyncRemoteConfig,
    payload: Vec<u8>,
    content_type: Option<&str>,
) -> AppResult<reqwest::Response> {
    let amz_date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let sig = compute_aws_sigv4(
        method.as_str(),
        &target.canonical_uri,
        "",
        &target.host,
        &target.region,
        "s3",
        config.username.trim(),
        config.secret.trim(),
        &amz_date,
        &payload,
        &[],
    );

    let mut req = client
        .request(method, &target.url)
        .header("host", &target.host)
        .header("x-amz-date", &sig.amz_date)
        .header("x-amz-content-sha256", &sig.payload_sha256)
        .header(reqwest::header::AUTHORIZATION, &sig.authorization);

    if let Some(ct) = content_type {
        req = req.header(reqwest::header::CONTENT_TYPE, ct);
    }
    if !payload.is_empty() {
        req = req.body(payload);
    }

    req.send()
        .await
        .map_err(|e| sanitize_sync_error(format!("S3 请求失败: {e}"), config))
}

async fn s3_test(config: &CloudSyncRemoteConfig) -> AppResult<CloudSyncTestResult> {
    let started = Instant::now();
    let object_target = resolve_s3_target(config, true)?;
    let client = build_sync_client()?;

    let resp = send_s3_signed_request(
        &client,
        Method::HEAD,
        &object_target,
        config,
        Vec::new(),
        None,
    )
    .await?;

    let status = resp.status();
    if status.is_success() {
        return Ok(CloudSyncTestResult {
            ok: true,
            latency_ms: started.elapsed().as_millis() as u64,
            remote_exists: true,
            message: format!(
                "S3 连接成功（Bucket: {}），已检测到远端同步快照",
                object_target.bucket
            ),
        });
    }

    if status == StatusCode::NOT_FOUND {
        let bucket_target = resolve_s3_target(config, false)?;
        let bucket_resp = send_s3_signed_request(
            &client,
            Method::HEAD,
            &bucket_target,
            config,
            Vec::new(),
            None,
        )
        .await?;
        let b_status = bucket_resp.status();
        let ok = b_status.is_success();
        return Ok(CloudSyncTestResult {
            ok,
            latency_ms: started.elapsed().as_millis() as u64,
            remote_exists: false,
            message: if ok {
                format!(
                    "S3 连接成功（Bucket: {}），远端尚无同步快照",
                    bucket_target.bucket
                )
            } else {
                format!(
                    "S3 Bucket（{}）不可访问（HTTP {}）",
                    bucket_target.bucket,
                    b_status.as_u16()
                )
            },
        });
    }

    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        return Ok(CloudSyncTestResult {
            ok: false,
            latency_ms: started.elapsed().as_millis() as u64,
            remote_exists: false,
            message: format!(
                "S3 签名或访问权限被拒绝（HTTP {}），请检查 Access Key / Secret / Region",
                status.as_u16()
            ),
        });
    }

    Ok(CloudSyncTestResult {
        ok: false,
        latency_ms: started.elapsed().as_millis() as u64,
        remote_exists: false,
        message: format!("S3 返回异常状态码 HTTP {}", status.as_u16()),
    })
}

async fn s3_pull(config: &CloudSyncRemoteConfig) -> AppResult<(bool, Option<String>, Option<String>)> {
    let target = resolve_s3_target(config, true)?;
    let client = build_sync_client()?;

    let resp = send_s3_signed_request(&client, Method::GET, &target, config, Vec::new(), None)
        .await?;

    if resp.status() == StatusCode::NOT_FOUND {
        return Ok((false, None, None));
    }
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(180).collect();
        return Err(sanitize_sync_error(
            format!("S3 拉取失败（HTTP {code}）: {snippet}"),
            config,
        ));
    }

    let etag = extract_etag(resp.headers());
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| sanitize_sync_error(format!("读取 S3 响应体失败: {e}"), config))?;
    if bytes.len() > SYNC_MAX_PAYLOAD_BYTES {
        return Err(AppError::InvalidInput("远端同步快照超过 50MB 上限".into()));
    }
    let text = String::from_utf8(bytes.to_vec())
        .map_err(|_| AppError::InvalidInput("远端同步快照不是有效的 UTF-8 文本".into()))?;
    Ok((true, Some(text), etag))
}

async fn s3_push(
    config: &CloudSyncRemoteConfig,
    body: String,
) -> AppResult<(usize, Option<String>)> {
    let target = resolve_s3_target(config, true)?;
    let client = build_sync_client()?;
    let payload = body.into_bytes();
    let bytes_len = payload.len();

    let resp = send_s3_signed_request(
        &client,
        Method::PUT,
        &target,
        config,
        payload,
        Some("application/json; charset=utf-8"),
    )
    .await?;

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        let snippet: String = text.chars().take(180).collect();
        return Err(sanitize_sync_error(
            format!("S3 推送失败（HTTP {code}）: {snippet}"),
            config,
        ));
    }

    let etag = extract_etag(resp.headers());
    Ok((bytes_len, etag))
}

// ── Tauri Commands ──────────────────────────────────────────────────────────

#[tauri::command]
pub async fn cloud_sync_test(config: CloudSyncRemoteConfig) -> AppResult<CloudSyncTestResult> {
    match config.provider {
        CloudSyncProviderKind::Webdav => webdav_test(&config).await,
        CloudSyncProviderKind::S3 => s3_test(&config).await,
    }
}

#[tauri::command]
pub async fn cloud_sync_pull(
    config: CloudSyncRemoteConfig,
    passphrase: Option<String>,
) -> AppResult<CloudSyncPullResult> {
    let (exists, raw_opt, etag) = match config.provider {
        CloudSyncProviderKind::Webdav => webdav_pull(&config).await?,
        CloudSyncProviderKind::S3 => s3_pull(&config).await?,
    };

    if !exists {
        return Ok(CloudSyncPullResult {
            exists: false,
            encrypted: false,
            payload_json: None,
            etag: None,
        });
    }

    let raw = raw_opt.unwrap_or_default();
    if is_encrypted_envelope(&raw) {
        let pass = passphrase
            .as_deref()
            .filter(|p| !p.is_empty())
            .ok_or_else(|| {
                AppError::InvalidInput("远端同步快照已加密，请先填写同步加密口令".into())
            })?;
        let decrypted = decrypt_sync_payload(&raw, pass)?;
        Ok(CloudSyncPullResult {
            exists: true,
            encrypted: true,
            payload_json: Some(decrypted),
            etag,
        })
    } else {
        Ok(CloudSyncPullResult {
            exists: true,
            encrypted: false,
            payload_json: Some(raw),
            etag,
        })
    }
}

/// Rust IPC 纵深防御：未启用端到端加密口令时，严禁将非空 `apiKeys` 明文推送到云端。
pub(crate) fn ensure_plaintext_push_has_no_api_keys(payload_json: &str) -> AppResult<()> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(payload_json) else {
        return Ok(());
    };
    let Some(obj) = val.as_object() else {
        return Ok(());
    };
    for key in ["apiKeys", "api_keys"] {
        if let Some(field) = obj.get(key) {
            let has_secret_entries = match field {
                serde_json::Value::Null => false,
                serde_json::Value::Object(map) => !map.is_empty(),
                serde_json::Value::Array(arr) => !arr.is_empty(),
                serde_json::Value::String(s) => !s.trim().is_empty(),
                serde_json::Value::Bool(b) => *b,
                serde_json::Value::Number(_) => true,
            };
            if has_secret_entries {
                return Err(AppError::InvalidInput(
                    "安全限制：未启用端到端加密口令时，禁止同步包含 API Key 的明文快照".into(),
                ));
            }
        }
    }
    Ok(())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn cloud_sync_push(
    config: CloudSyncRemoteConfig,
    payload_json: String,
    passphrase: Option<String>,
) -> AppResult<CloudSyncPushResult> {
    if payload_json.len() > SYNC_MAX_PAYLOAD_BYTES {
        return Err(AppError::InvalidInput("同步快照超过 50MB 上限".into()));
    }

    let (body, encrypted) = match passphrase.as_deref().filter(|p| !p.is_empty()) {
        Some(pass) => (encrypt_sync_payload(&payload_json, pass)?, true),
        None => {
            ensure_plaintext_push_has_no_api_keys(&payload_json)?;
            (payload_json, false)
        }
    };

    let (bytes_written, etag) = match config.provider {
        CloudSyncProviderKind::Webdav => webdav_push(&config, body).await?,
        CloudSyncProviderKind::S3 => s3_push(&config, body).await?,
    };

    Ok(CloudSyncPushResult {
        ok: true,
        encrypted,
        bytes_written,
        etag,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypt_and_decrypt_sync_payload_round_trip() {
        let plaintext = r#"{"version":1,"title":"你好 Claw 云同步 🚀","items":[1,2,3]}"#;
        let encrypted = encrypt_sync_payload(plaintext, "strong-passphrase-2026").unwrap();

        assert!(is_encrypted_envelope(&encrypted));
        assert!(!encrypted.contains("你好 Claw"));

        let envelope: EncryptedSyncEnvelope = serde_json::from_str(&encrypted).unwrap();
        assert_eq!(envelope.format, "claw-sync-enc-v1");
        assert_eq!(envelope.kdf, "pbkdf2-sha256");
        assert_eq!(envelope.iterations, 100_000);

        let decrypted = decrypt_sync_payload(&encrypted, "strong-passphrase-2026").unwrap();
        assert_eq!(decrypted, plaintext);

        // Two encryptions of the same plaintext must produce distinct ciphertexts (fresh salt + nonce)
        let encrypted2 = encrypt_sync_payload(plaintext, "strong-passphrase-2026").unwrap();
        assert_ne!(encrypted, encrypted2);
    }

    #[test]
    fn decrypt_sync_payload_rejects_wrong_passphrase_and_tampering() {
        let encrypted = encrypt_sync_payload(r#"{"secret":"data"}"#, "correct-horse").unwrap();
        let err = decrypt_sync_payload(&encrypted, "wrong-horse").unwrap_err();
        assert!(err.to_string().contains("解密失败"));

        // Tamper ciphertext byte
        let mut env: EncryptedSyncEnvelope = serde_json::from_str(&encrypted).unwrap();
        let mut raw_ct = decode_base64(&env.ciphertext).unwrap();
        raw_ct[0] ^= 0xFF;
        env.ciphertext = encode_base64(&raw_ct);
        let tampered = serde_json::to_string(&env).unwrap();
        assert!(decrypt_sync_payload(&tampered, "correct-horse").is_err());

        // Empty passphrase rejected
        assert!(encrypt_sync_payload("{}", "").is_err());
        assert!(decrypt_sync_payload(&encrypted, "").is_err());
    }

    #[test]
    fn aws_sigv4_matches_official_s3_get_object_test_vector() {
        // Official AWS S3 Signature Version 4 Test Vector (Example: GET Object)
        // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
        let out = compute_aws_sigv4(
            "GET",
            "/test.txt",
            "",
            "examplebucket.s3.amazonaws.com",
            "us-east-1",
            "s3",
            "AKIAIOSFODNN7EXAMPLE",
            "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            "20130524T000000Z",
            b"",
            &[("range", "bytes=0-9")],
        );

        assert_eq!(
            out.payload_sha256,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            out.signature,
            "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
        );
        assert_eq!(
            out.authorization,
            "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
        );
    }

    #[test]
    fn path_normalization_and_s3_target_resolution_reject_traversal() {
        assert_eq!(
            normalize_remote_segments("/claw-sync/snapshot.json").unwrap(),
            vec!["claw-sync", "snapshot.json"]
        );
        assert!(normalize_remote_segments("../etc/passwd").is_err());

        let cfg = CloudSyncRemoteConfig {
            provider: CloudSyncProviderKind::S3,
            endpoint: "https://account.r2.cloudflarestorage.com/".into(),
            bucket: Some("my-bucket".into()),
            region: Some("auto".into()),
            path: "claw sync/snap.json".into(),
            username: "AKIA123456".into(),
            secret: "secret-key".into(),
        };
        let target = resolve_s3_target(&cfg, true).unwrap();
        assert_eq!(target.canonical_uri, "/my-bucket/claw%20sync/snap.json");
        assert_eq!(
            target.url,
            "https://account.r2.cloudflarestorage.com/my-bucket/claw%20sync/snap.json"
        );
    }

    #[test]
    fn plaintext_push_guard_blocks_non_empty_api_keys_and_allows_clean_snapshots() {
        assert!(ensure_plaintext_push_has_no_api_keys(r#"{"version":1,"conversations":[]}"#).is_ok());
        assert!(ensure_plaintext_push_has_no_api_keys(r#"{"version":1,"apiKeys":{}}"#).is_ok());
        assert!(ensure_plaintext_push_has_no_api_keys(r#"{"version":1,"apiKeys":null}"#).is_ok());

        let err = ensure_plaintext_push_has_no_api_keys(
            r#"{"version":1,"apiKeys":{"openai":"sk-live-secret"}}"#,
        )
        .unwrap_err();
        assert!(err.to_string().contains("安全限制"));

        assert!(ensure_plaintext_push_has_no_api_keys(
            r#"{"version":1,"api_keys":{"anthropic":"sk-ant-123"}}"#,
        )
        .is_err());
    }
}
