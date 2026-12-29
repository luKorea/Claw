use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// 增量 UTF-8 流式解码器：保留末尾未完整的多字节 UTF-8 序列到下一个 chunk，
/// 彻底消除中文 / Emoji 跨网络包或 pipe 块边界产生 `\u{FFFD}` 乱码。
#[derive(Default, Debug)]
pub struct Utf8StreamDecoder {
    pending: Vec<u8>,
}

impl Utf8StreamDecoder {
    pub fn new() -> Self {
        Self {
            pending: Vec::new(),
        }
    }

    pub fn push(&mut self, bytes: &[u8]) -> String {
        if bytes.is_empty() {
            return String::new();
        }
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();

        loop {
            match std::str::from_utf8(&self.pending) {
                Ok(valid) => {
                    out.push_str(valid);
                    self.pending.clear();
                    break;
                }
                Err(err) => {
                    let valid_up_to = err.valid_up_to();
                    if valid_up_to > 0 {
                        // SAFETY: valid_up_to is guaranteed to be a valid UTF-8 boundary.
                        let prefix = std::str::from_utf8(&self.pending[..valid_up_to])
                            .unwrap_or_default();
                        out.push_str(prefix);
                    }
                    match err.error_len() {
                        Some(invalid_len) => {
                            out.push('\u{FFFD}');
                            self.pending.drain(..valid_up_to + invalid_len);
                        }
                        None => {
                            // Trailing incomplete multi-byte sequence: keep for next chunk.
                            if valid_up_to > 0 {
                                self.pending.drain(..valid_up_to);
                            }
                            break;
                        }
                    }
                }
            }
        }

        out
    }

    pub fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let tail = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        tail
    }
}

/// 纯 Rust RFC 4648 标准 Base64 编码器。
pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    if input.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut chunks = input.chunks_exact(3);
    for chunk in &mut chunks {
        let n = ((chunk[0] as u32) << 16) | ((chunk[1] as u32) << 8) | (chunk[2] as u32);
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
        out.push(TABLE[(n & 0x3F) as usize] as char);
    }
    let rem = chunks.remainder();
    match rem.len() {
        1 => {
            let n = (rem[0] as u32) << 16;
            out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((rem[0] as u32) << 16) | ((rem[1] as u32) << 8);
            out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}

/// 统一规范化 OpenAI / 自定义代理 API Key（去除首尾空白、`Authorization:`、`Bearer ` 与引号）。
pub fn normalize_openai_api_key(raw: &str) -> String {
    let mut value = raw.trim();
    if let Some(rest) = value
        .strip_prefix("Authorization:")
        .or_else(|| value.strip_prefix("authorization:"))
    {
        value = rest.trim();
    }
    if value.len() >= 2
        && ((value.starts_with('"') && value.ends_with('"'))
            || (value.starts_with('\'') && value.ends_with('\'')))
    {
        value = &value[1..value.len() - 1];
    }
    if value.len() >= 7 && value[..7].eq_ignore_ascii_case("bearer ") {
        value = value[7..].trim();
    }
    value.to_string()
}

/// 从错误文本中脱敏 API Key（同时替换原始值与规范化后的值）。
pub fn sanitize_secret(message: &str, api_key: &str) -> String {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return message.to_string();
    }
    let mut out = message.replace(trimmed, "[secret]");
    let normalized = normalize_openai_api_key(trimmed);
    if !normalized.is_empty() && normalized != trimmed {
        out = out.replace(&normalized, "[secret]");
    }
    out
}

/// 构建增强后的 PATH（主要面向 macOS/Unix Finder 脱离终端启动 `.app` 的场景），
/// 合并当前 PATH + Homebrew / Cargo / Volta / Local / NVM / Bun / pnpm / pyenv 等工具链目录。
pub fn enriched_path() -> String {
    let current = std::env::var("PATH").ok();
    let home = dirs::home_dir();
    build_enriched_path(current.as_deref(), home.as_deref())
}

pub fn build_enriched_path(current_path: Option<&str>, home_dir: Option<&Path>) -> String {
    #[cfg(windows)]
    let sep = ";";
    #[cfg(not(windows))]
    let sep = ":";

    let mut seen = HashSet::new();
    let mut entries: Vec<String> = Vec::new();

    let mut push_unique = |dir: String| {
        let trimmed = dir.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            entries.push(trimmed.to_string());
        }
    };

    if let Some(cur) = current_path {
        for part in cur.split(sep) {
            push_unique(part.to_string());
        }
    }

    #[cfg(not(windows))]
    {
        for static_dir in [
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/usr/local/sbin",
        ] {
            push_unique(static_dir.to_string());
        }

        if let Some(home) = home_dir {
            for rel in [
                ".cargo/bin",
                ".volta/bin",
                ".local/bin",
                ".bun/bin",
                ".deno/bin",
                ".fnm/current/bin",
                ".pyenv/shims",
                ".asdf/shims",
                ".pnpm",
                "Library/pnpm",
            ] {
                push_unique(home.join(rel).to_string_lossy().to_string());
            }

            // 扫描 ~/.nvm/versions/node/*/bin，按版本号倒序优先较新 Node
            let nvm_root = home.join(".nvm").join("versions").join("node");
            if let Ok(read_dir) = std::fs::read_dir(&nvm_root) {
                let mut versions: Vec<PathBuf> = read_dir
                    .flatten()
                    .map(|entry| entry.path().join("bin"))
                    .filter(|bin_dir| bin_dir.is_dir())
                    .collect();
                versions.sort();
                versions.reverse();
                for bin_dir in versions {
                    push_unique(bin_dir.to_string_lossy().to_string());
                }
            }
        }

        for sys_dir in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
            push_unique(sys_dir.to_string());
        }
    }

    #[cfg(windows)]
    {
        if let Some(home) = home_dir {
            for rel in [
                ".cargo\\bin",
                ".volta\\bin",
                ".local\\bin",
                "AppData\\Roaming\\npm",
            ] {
                push_unique(home.join(rel).to_string_lossy().to_string());
            }
        }
    }

    entries.join(sep)
}

/// 检查路径是否命中高危系统敏感目录或用户凭据目录（`/etc`、`/System`、`~/.ssh`、`~/.aws` 等）。
pub fn is_sensitive_system_path(path: &Path) -> bool {
    is_sensitive_system_path_with_home(path, dirs::home_dir().as_deref())
}

/// 对可能尚不存在的路径做尽力规范化：向上找到最近的已存在祖先并 `canonicalize`，
/// 再拼回剩余尾部组件（避免 macOS `/etc -> /private/etc`、`/var -> /private/var` symlink 漏检）。
fn canonicalize_best_effort(path: &Path) -> PathBuf {
    if let Ok(canon) = path.canonicalize() {
        return canon;
    }
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = path;
    while let Some(parent) = cur.parent() {
        if let Some(name) = cur.file_name() {
            tail.push(name.to_os_string());
        }
        if parent.exists() {
            let mut base = parent
                .canonicalize()
                .unwrap_or_else(|_| parent.to_path_buf());
            for seg in tail.into_iter().rev() {
                base.push(seg);
            }
            return base;
        }
        cur = parent;
    }
    path.to_path_buf()
}

pub fn is_sensitive_system_path_with_home(path: &Path, home_dir: Option<&Path>) -> bool {
    let canonical = canonicalize_best_effort(path);

    // 裸文件系统根目录（如 `/` 或 `C:\`）
    if canonical.parent().is_none() {
        return true;
    }

    #[cfg(unix)]
    {
        const UNIX_SENSITIVE_ROOTS: &[&str] = &[
            "/etc",
            "/private/etc",
            "/System",
            "/Library/Keychains",
            "/sbin",
            "/usr/sbin",
            "/boot",
            "/proc",
            "/sys",
            "/dev",
            "/root",
            "/var/db",
            "/private/var/db",
            "/var/root",
            "/private/var/root",
        ];
        for blocked in UNIX_SENSITIVE_ROOTS {
            let blocked_path = Path::new(blocked);
            if canonical == blocked_path || canonical.starts_with(blocked_path) {
                return true;
            }
        }
    }

    #[cfg(windows)]
    {
        let lower = canonical.to_string_lossy().to_ascii_lowercase();
        for blocked in [
            "c:\\windows",
            "c:\\program files",
            "c:\\program files (x86)",
            "c:\\programdata",
        ] {
            if lower == blocked || lower.starts_with(&format!("{blocked}\\")) {
                return true;
            }
        }
    }

    if let Some(home) = home_dir {
        let canon_home = home.canonicalize().unwrap_or_else(|_| home.to_path_buf());
        const HOME_SENSITIVE_RELS: &[&str] = &[
            ".ssh",
            ".aws",
            ".gnupg",
            ".kube",
            ".docker",
            ".netrc",
            ".npmrc",
            ".pypirc",
            ".git-credentials",
            ".config/gh",
            "Library/Keychains",
        ];
        for rel in HOME_SENSITIVE_RELS {
            let target = canon_home.join(rel);
            if canonical == target || canonical.starts_with(&target) {
                return true;
            }
        }
    }

    false
}

/// 拒绝过宽的根目录或敏感系统目录作为 `workspace_root`。
pub fn is_safe_workspace_root(path: &Path) -> bool {
    let canonical = match path.canonicalize() {
        Ok(p) if p.is_dir() => p,
        _ => return false,
    };
    if is_sensitive_system_path(&canonical) {
        return false;
    }
    #[cfg(unix)]
    {
        const TOO_BROAD_ROOTS: &[&str] = &[
            "/",
            "/Users",
            "/home",
            "/Volumes",
            "/var",
            "/private",
            "/private/var",
            "/Library",
            "/Applications",
            "/usr",
            "/bin",
            "/opt",
        ];
        if TOO_BROAD_ROOTS
            .iter()
            .any(|broad| canonical == Path::new(broad))
        {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn utf8_stream_decoder_handles_split_cjk_and_emoji_without_replacement_char() {
        let sample = "你好世界🚀Claw 2.0测试🎉";
        let bytes = sample.as_bytes();
        let mut decoder = Utf8StreamDecoder::new();
        let mut reconstructed = String::new();

        // Feed 1 byte at a time to stress every multi-byte boundary
        for b in bytes {
            reconstructed.push_str(&decoder.push(&[*b]));
        }
        reconstructed.push_str(&decoder.finish());

        assert_eq!(reconstructed, sample);
        assert!(!reconstructed.contains('\u{FFFD}'));
    }

    #[test]
    fn utf8_stream_decoder_replaces_genuinely_invalid_bytes_and_recovers() {
        let mut decoder = Utf8StreamDecoder::new();
        let mut out = decoder.push(&[0xE4, 0xBD, 0xA0, 0xFF, 0xE5]);
        out.push_str(&decoder.push(&[0xA5, 0xBD]));
        out.push_str(&decoder.finish());
        assert_eq!(out, "你\u{FFFD}好");
    }

    #[test]
    fn encode_base64_matches_rfc4648_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"hello"), "aGVsbG8=");
    }

    #[test]
    fn sanitize_secret_redacts_raw_and_normalized_keys() {
        assert_eq!(
            sanitize_secret("HTTP 401 with sk-abc123", "Bearer sk-abc123"),
            "HTTP 401 with [secret]"
        );
        assert_eq!(
            sanitize_secret("bad Bearer sk-abc123 token", "Bearer sk-abc123"),
            "bad [secret] token"
        );
    }

    #[test]
    fn build_enriched_path_merges_homebrew_toolchains_and_nvm() {
        let dir = tempdir().unwrap();
        let nvm_v20 = dir.path().join(".nvm/versions/node/v20.11.0/bin");
        let nvm_v22 = dir.path().join(".nvm/versions/node/v22.5.0/bin");
        fs::create_dir_all(&nvm_v20).unwrap();
        fs::create_dir_all(&nvm_v22).unwrap();

        let path = build_enriched_path(Some("/usr/bin:/bin"), Some(dir.path()));
        #[cfg(not(windows))]
        {
            assert!(path.contains("/opt/homebrew/bin"));
            assert!(path.contains("/usr/local/bin"));
            assert!(path.contains(".cargo/bin"));
            assert!(path.contains(".volta/bin"));
            assert!(path.contains(".local/bin"));
            let idx22 = path.find("v22.5.0/bin").unwrap();
            let idx20 = path.find("v20.11.0/bin").unwrap();
            assert!(idx22 < idx20, "newer nvm node should appear first");
        }
    }

    #[test]
    fn sensitive_system_path_blocks_system_and_credential_dirs() {
        let fake_home = tempdir().unwrap();
        let ssh_dir = fake_home.path().join(".ssh");
        let aws_dir = fake_home.path().join(".aws");
        let proj_dir = fake_home.path().join("project");
        fs::create_dir_all(&ssh_dir).unwrap();
        fs::create_dir_all(&aws_dir).unwrap();
        fs::create_dir_all(&proj_dir).unwrap();

        assert!(is_sensitive_system_path_with_home(
            &ssh_dir.join("id_rsa"),
            Some(fake_home.path())
        ));
        assert!(is_sensitive_system_path_with_home(
            &aws_dir.join("credentials"),
            Some(fake_home.path())
        ));
        assert!(!is_sensitive_system_path_with_home(
            &proj_dir.join("main.rs"),
            Some(fake_home.path())
        ));

        #[cfg(unix)]
        {
            assert!(is_sensitive_system_path_with_home(
                Path::new("/"),
                Some(fake_home.path())
            ));
            assert!(is_sensitive_system_path_with_home(
                Path::new("/etc/hosts"),
                Some(fake_home.path())
            ));
            assert!(is_sensitive_system_path_with_home(
                Path::new("/System/Library"),
                Some(fake_home.path())
            ));
            assert!(!is_safe_workspace_root(Path::new("/")));
        }
    }
}
