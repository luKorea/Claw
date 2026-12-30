use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::Duration;

use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, USER_AGENT};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::commands::settings::get_api_key_from_pool;
use crate::db;
use crate::error::{AppError, AppResult};
use crate::util::sanitize_secret;

const DEFAULT_MAX_CHARS: usize = 24_000;
const MAX_FETCH_BODY_BYTES: usize = 2 * 1024 * 1024;
const BROWSER_UA: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 ClawAgent/2.0";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebFetchResult {
    pub url: String,
    pub final_url: String,
    pub status: u16,
    pub title: String,
    pub content_markdown: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchHit {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelDiscovery {
    pub runtime: String,
    pub base_url: String,
    pub available: bool,
    pub models: Vec<String>,
}

fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || ip.is_multicast()
        // 0.0.0.0/8 ("this network")
        || octets[0] == 0
        // 100.64.0.0/10 (Carrier-Grade NAT / Tailscale / internal cloud)
        || (octets[0] == 100 && (64..=127).contains(&octets[1]))
        // 198.18.0.0/15 (benchmarking / internal)
        || (octets[0] == 198 && (octets[1] == 18 || octets[1] == 19))
        // 240.0.0.0/4 (reserved)
        || octets[0] >= 240
}

fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(v4);
    }
    if let Some(v4) = ip.to_ipv4() {
        return is_blocked_ipv4(v4);
    }
    let segs = ip.segments();
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        // fc00::/7 Unique Local Addresses (ULA)
        || (segs[0] & 0xfe00) == 0xfc00
        // fe80::/10 Link-Local
        || (segs[0] & 0xffc0) == 0xfe80
        // fec0::/10 Site-Local (deprecated)
        || (segs[0] & 0xffc0) == 0xfec0
}

pub(crate) fn is_blocked_ssrf_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

pub(crate) fn validate_public_fetch_url_lexical(raw: &str) -> AppResult<reqwest::Url> {
    let trimmed = raw.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err(AppError::InvalidInput(
            "URL 必须以 http:// 或 https:// 开头".into(),
        ));
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| AppError::InvalidInput(format!("URL 格式无效: {e}")))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::InvalidInput("URL 缺少主机名".into()))?;
    let host_trimmed = host.trim_matches(|c| c == '[' || c == ']');
    let host_lower = host_trimmed.to_ascii_lowercase();

    if host_lower == "localhost"
        || host_lower.ends_with(".localhost")
        || host_lower.ends_with(".local")
        || host_lower.ends_with(".internal")
        || host_lower == "metadata"
        || host_lower == "metadata.google.internal"
        || host_lower == "instance-data"
    {
        return Err(AppError::InvalidInput(format!(
            "安全限制：禁止抓取本机或内网元数据地址 ({host})"
        )));
    }

    if let Ok(ip) = host_trimmed.parse::<IpAddr>() {
        if is_blocked_ssrf_ip(ip) {
            return Err(AppError::InvalidInput(format!(
                "安全限制：禁止抓取私网、回环或元数据 IP ({ip})"
            )));
        }
    }

    Ok(parsed)
}

async fn validate_public_fetch_url(raw: &str) -> AppResult<reqwest::Url> {
    let parsed = validate_public_fetch_url_lexical(raw)?;
    let host = parsed
        .host_str()
        .unwrap_or_default()
        .trim_matches(|c| c == '[' || c == ']');
    let port = parsed.port_or_known_default().unwrap_or(80);

    // 若为域名，先做 DNS 解析并校验所有解析结果均非私网 / 回环 / 云元数据 IP
    if host.parse::<IpAddr>().is_err() {
        let lookup = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::lookup_host((host, port)),
        )
        .await
        .map_err(|_| AppError::Other(format!("DNS 解析超时: {host}")))?
        .map_err(|e| AppError::Other(format!("DNS 解析失败 ({host}): {e}")))?;

        for addr in lookup {
            if is_blocked_ssrf_ip(addr.ip()) {
                return Err(AppError::InvalidInput(format!(
                    "安全限制：域名 {host} 解析到受限内网/回环地址 ({})",
                    addr.ip()
                )));
            }
        }
    }

    Ok(parsed)
}

fn build_http_client(timeout_secs: u64, enforce_ssrf_redirects: bool) -> AppResult<reqwest::Client> {
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static(BROWSER_UA));
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"),
    );
    headers.insert(
        ACCEPT_LANGUAGE,
        HeaderValue::from_static("zh-CN,zh;q=0.9,en;q=0.8"),
    );

    let redirect_policy = if enforce_ssrf_redirects {
        reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 {
                return attempt.error("too many redirects");
            }
            if let Err(err) = validate_public_fetch_url_lexical(attempt.url().as_str()) {
                return attempt.error(err.to_string());
            }
            attempt.follow()
        })
    } else {
        reqwest::redirect::Policy::limited(5)
    };

    crate::util::apply_configured_proxy(reqwest::Client::builder())
        .default_headers(headers)
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(redirect_policy)
        .build()
        .map_err(|e| AppError::Other(format!("构建 HTTP 客户端失败: {e}")))
}

pub(crate) fn decode_html_entities(input: &str) -> String {
    let mut out = input
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&#x27;", "'")
        .replace("&#x2F;", "/")
        .replace("&mdash;", "—")
        .replace("&ndash;", "–")
        .replace("&hellip;", "…")
        .replace("&copy;", "©");

    // 数值实体 &#1234; / &#x1F600;
    if let Ok(re_dec) = Regex::new(r"&#(\d+);") {
        out = re_dec
            .replace_all(&out, |caps: &regex::Captures| {
                caps[1]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| caps[0].to_string())
            })
            .into_owned();
    }
    if let Ok(re_hex) = Regex::new(r"(?i)&#x([0-9a-f]+);") {
        out = re_hex
            .replace_all(&out, |caps: &regex::Captures| {
                u32::from_str_radix(&caps[1], 16)
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| caps[0].to_string())
            })
            .into_owned();
    }
    out
}

pub(crate) fn strip_html_tags(input: &str) -> String {
    let re = Regex::new(r"(?s)<[^>]+>").unwrap();
    decode_html_entities(&re.replace_all(input, ""))
}

pub(crate) fn html_to_markdown(html: &str) -> (String, String) {
    // 提取 <title>
    let title = Regex::new(r"(?is)<title[^>]*>(.*?)</title>")
        .ok()
        .and_then(|re| re.captures(html))
        .and_then(|c| c.get(1))
        .map(|m| {
            strip_html_tags(m.as_str())
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        })
        .unwrap_or_default();

    // 移除噪声块
    let mut cleaned = html.to_string();
    for pattern in [
        r"(?is)<script\b[^>]*>.*?</script>",
        r"(?is)<style\b[^>]*>.*?</style>",
        r"(?is)<noscript\b[^>]*>.*?</noscript>",
        r"(?is)<svg\b[^>]*>.*?</svg>",
        r"(?is)<!--.*?-->",
    ] {
        if let Ok(re) = Regex::new(pattern) {
            cleaned = re.replace_all(&cleaned, " ").into_owned();
        }
    }

    // 保留链接语义 <a href="...">text</a>
    if let Ok(re_a) = Regex::new(r#"(?is)<a\b[^>]*href=["']([^"'#][^"']*)["'][^>]*>(.*?)</a>"#) {
        cleaned = re_a
            .replace_all(&cleaned, |caps: &regex::Captures| {
                let href = decode_html_entities(&caps[1]);
                let label = strip_html_tags(&caps[2])
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ");
                if label.is_empty() {
                    String::new()
                } else if href.starts_with("http://") || href.starts_with("https://") {
                    format!("[{label}]({href})")
                } else {
                    label
                }
            })
            .into_owned();
    }

    // 标题转换为 Markdown
    for (level, prefix) in [
        ("h1", "\n# "),
        ("h2", "\n## "),
        ("h3", "\n### "),
        ("h4", "\n#### "),
        ("h5", "\n##### "),
        ("h6", "\n###### "),
    ] {
        let pat = format!(r"(?is)<{level}\b[^>]*>(.*?)</{level}>");
        if let Ok(re) = Regex::new(&pat) {
            cleaned = re
                .replace_all(&cleaned, |caps: &regex::Captures| {
                    let text = strip_html_tags(&caps[1])
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ");
                    if text.is_empty() {
                        String::new()
                    } else {
                        format!("{prefix}{text}\n")
                    }
                })
                .into_owned();
        }
    }

    // 代码块 <pre><code>
    if let Ok(re_pre) = Regex::new(r"(?is)<pre\b[^>]*>(.*?)</pre>") {
        cleaned = re_pre
            .replace_all(&cleaned, |caps: &regex::Captures| {
                let code = strip_html_tags(&caps[1]);
                format!("\n```\n{}\n```\n", code.trim())
            })
            .into_owned();
    }

    // 列表与段落边界
    for (pat, rep) in [
        (r"(?is)<li\b[^>]*>", "\n- "),
        (r"(?is)<br\s*/?>", "\n"),
        (
            r"(?is)</(p|div|section|article|tr|blockquote|ul|ol|li|header|main)>",
            "\n",
        ),
        (r"(?is)</(td|th)>", " | "),
    ] {
        if let Ok(re) = Regex::new(pat) {
            cleaned = re.replace_all(&cleaned, rep).into_owned();
        }
    }

    let plain = strip_html_tags(&cleaned);

    // 压缩连续空白与空行
    let mut lines: Vec<String> = Vec::new();
    let mut blank_streak = 0usize;
    for raw_line in plain.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            blank_streak += 1;
            if blank_streak <= 1 && !lines.is_empty() {
                lines.push(String::new());
            }
        } else {
            blank_streak = 0;
            let collapsed = line.split_whitespace().collect::<Vec<_>>().join(" ");
            lines.push(collapsed);
        }
    }

    (title, lines.join("\n").trim().to_string())
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn unwrap_ddg_url(raw: &str) -> String {
    let decoded = decode_html_entities(raw.trim());
    if let Some(pos) = decoded.find("uddg=") {
        let rest = &decoded[pos + 5..];
        let encoded = rest.split('&').next().unwrap_or(rest);
        let unwrapped = percent_decode(encoded);
        if unwrapped.starts_with("http://") || unwrapped.starts_with("https://") {
            return unwrapped;
        }
    }
    if decoded.starts_with("//") {
        return format!("https:{decoded}");
    }
    decoded
}

pub(crate) fn parse_ddg_html(html: &str, max_results: usize) -> Vec<WebSearchHit> {
    let mut hits = Vec::new();
    let link_re = Regex::new(
        r#"(?is)<a[^>]*class=["'][^"']*result__a[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>(.*?)</a>"#,
    )
    .unwrap();
    let snippet_re = Regex::new(
        r#"(?is)<(?:a|div|span)[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>(.*?)</(?:a|div|span)>"#,
    )
    .unwrap();

    // 按 result__body 或 result 块切分，保证 title/url 与 snippet 对齐
    let blocks: Vec<&str> = if html.contains("result__body") {
        html.split("result__body").skip(1).collect()
    } else {
        vec![html]
    };

    for block in blocks {
        if hits.len() >= max_results {
            break;
        }
        for cap in link_re.captures_iter(block) {
            if hits.len() >= max_results {
                break;
            }
            let url = unwrap_ddg_url(&cap[1]);
            if !url.starts_with("http://") && !url.starts_with("https://") {
                continue;
            }
            let title = strip_html_tags(&cap[2])
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if title.is_empty() {
                continue;
            }
            let snippet = snippet_re
                .captures(block)
                .and_then(|c| c.get(1))
                .map(|m| {
                    strip_html_tags(m.as_str())
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .unwrap_or_default();

            hits.push(WebSearchHit {
                title,
                url,
                snippet,
            });
            break;
        }
    }

    // 兜底：若 DDG Lite 页面结构（result-link / result-snippet）
    if hits.is_empty() {
        let lite_link = Regex::new(
            r#"(?is)<a[^>]*class=["'][^"']*result-link[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>(.*?)</a>"#,
        )
        .unwrap();
        let lite_snip = Regex::new(
            r#"(?is)<td[^>]*class=["'][^"']*result-snippet[^"']*["'][^>]*>(.*?)</td>"#,
        )
        .unwrap();
        let snippets: Vec<String> = lite_snip
            .captures_iter(html)
            .map(|c| {
                strip_html_tags(&c[1])
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .collect();

        for (idx, cap) in lite_link.captures_iter(html).enumerate() {
            if hits.len() >= max_results {
                break;
            }
            let url = unwrap_ddg_url(&cap[1]);
            let title = strip_html_tags(&cap[2])
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if !title.is_empty() && (url.starts_with("http://") || url.starts_with("https://")) {
                hits.push(WebSearchHit {
                    title,
                    url,
                    snippet: snippets.get(idx).cloned().unwrap_or_default(),
                });
            }
        }
    }

    hits
}

pub(crate) fn parse_tavily_response(body: &Value, max_results: usize) -> Vec<WebSearchHit> {
    body.get("results")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let url = item.get("url").and_then(Value::as_str)?.trim();
                    if url.is_empty() {
                        return None;
                    }
                    let title = item
                        .get("title")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(url);
                    let snippet = item
                        .get("content")
                        .or_else(|| item.get("snippet"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    Some(WebSearchHit {
                        title: title.to_string(),
                        url: url.to_string(),
                        snippet: snippet.to_string(),
                    })
                })
                .take(max_results)
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn parse_brave_response(body: &Value, max_results: usize) -> Vec<WebSearchHit> {
    body.pointer("/web/results")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let url = item.get("url").and_then(Value::as_str)?.trim();
                    if url.is_empty() {
                        return None;
                    }
                    let title = item
                        .get("title")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(url);
                    let snippet = item
                        .get("description")
                        .or_else(|| item.get("snippet"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    Some(WebSearchHit {
                        title: strip_html_tags(title),
                        url: url.to_string(),
                        snippet: strip_html_tags(snippet),
                    })
                })
                .take(max_results)
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn parse_searxng_response(body: &Value, max_results: usize) -> Vec<WebSearchHit> {
    body.get("results")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let url = item.get("url").and_then(Value::as_str)?.trim();
                    if url.is_empty() {
                        return None;
                    }
                    let title = item
                        .get("title")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(url);
                    let snippet = item
                        .get("content")
                        .or_else(|| item.get("snippet"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    Some(WebSearchHit {
                        title: strip_html_tags(title),
                        url: url.to_string(),
                        snippet: strip_html_tags(snippet),
                    })
                })
                .take(max_results)
                .collect()
        })
        .unwrap_or_default()
}

fn percent_encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            b' ' => out.push('+'),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

async fn resolve_search_api_key(provider: &str, api_key_param: Option<String>) -> Option<String> {
    if let Some(k) = api_key_param
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        return Some(k);
    }
    let pool = db::pool().ok()?;
    let db_key_name = format!("web_search_{provider}");
    get_api_key_from_pool(&pool, &db_key_name)
        .await
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn web_fetch(url: String, max_chars: Option<usize>) -> AppResult<WebFetchResult> {
    let validated = validate_public_fetch_url(&url).await?;
    let trimmed = validated.as_str();

    let client = build_http_client(20, true)?;
    let mut resp = client
        .get(trimmed)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("网页抓取失败: {e}")))?;

    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
    // 复核重定向后的最终地址非内网/元数据
    let _ = validate_public_fetch_url_lexical(&final_url)?;

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();

    let mut bytes = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| AppError::Other(format!("读取网页响应失败: {e}")))?
    {
        if bytes.len() + chunk.len() > MAX_FETCH_BODY_BYTES {
            let take = MAX_FETCH_BODY_BYTES.saturating_sub(bytes.len());
            bytes.extend_from_slice(&chunk[..take]);
            break;
        }
        bytes.extend_from_slice(&chunk);
    }

    let body = String::from_utf8_lossy(&bytes).into_owned();
    let is_html = content_type.contains("html")
        || body.trim_start().starts_with("<!DOCTYPE")
        || body.trim_start().starts_with("<!doctype")
        || body.trim_start().starts_with("<html");

    let (title, full_markdown) = if is_html {
        html_to_markdown(&body)
    } else {
        (String::new(), body)
    };

    let limit = max_chars.unwrap_or(DEFAULT_MAX_CHARS).clamp(500, 200_000);
    let mut chars = full_markdown.chars();
    let bounded: String = chars.by_ref().take(limit).collect();
    let truncated = chars.next().is_some();

    Ok(WebFetchResult {
        url: trimmed.to_string(),
        final_url,
        status,
        title,
        content_markdown: bounded,
        truncated,
    })
}

async fn search_duckduckgo(
    client: &reqwest::Client,
    query: &str,
    limit: usize,
) -> AppResult<Vec<WebSearchHit>> {
    let encoded = percent_encode_query(query);
    let html_url = format!("https://html.duckduckgo.com/html/?q={encoded}");
    if let Ok(resp) = client.get(&html_url).send().await {
        if resp.status().is_success() {
            if let Ok(body) = resp.text().await {
                let hits = parse_ddg_html(&body, limit);
                if !hits.is_empty() {
                    return Ok(hits);
                }
            }
        }
    }

    let lite_url = format!("https://lite.duckduckgo.com/lite/?q={encoded}");
    let resp = client
        .get(&lite_url)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("联网搜索请求失败: {e}")))?;
    let body = resp
        .text()
        .await
        .map_err(|e| AppError::Other(format!("读取搜索结果失败: {e}")))?;
    Ok(parse_ddg_html(&body, limit))
}

async fn search_tavily(
    client: &reqwest::Client,
    query: &str,
    limit: usize,
    api_key: Option<String>,
    base_url: Option<String>,
) -> AppResult<Vec<WebSearchHit>> {
    let key = api_key
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::InvalidInput("Tavily 搜索需要配置 API Key".into()))?;

    let endpoint = match base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(custom) => {
            let trimmed = custom.trim_end_matches('/');
            if trimmed.to_ascii_lowercase().ends_with("/search") {
                trimmed.to_string()
            } else {
                format!("{trimmed}/search")
            }
        }
        None => "https://api.tavily.com/search".to_string(),
    };

    let resp = client
        .post(&endpoint)
        .header(ACCEPT, "application/json")
        .bearer_auth(&key)
        .json(&json!({
            "api_key": key,
            "query": query,
            "max_results": limit,
            "search_depth": "basic",
            "include_answer": false
        }))
        .send()
        .await
        .map_err(|e| {
            AppError::Other(sanitize_secret(
                &format!("Tavily 搜索请求失败: {e}"),
                &key,
            ))
        })?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let snippet: String = text.chars().take(240).collect();
        return Err(AppError::Other(sanitize_secret(
            &format!("Tavily 搜索返回 HTTP {status}: {snippet}"),
            &key,
        )));
    }
    let body: Value = serde_json::from_str(&text).map_err(|e| {
        AppError::Other(sanitize_secret(
            &format!("Tavily 响应 JSON 解析失败: {e}"),
            &key,
        ))
    })?;
    Ok(parse_tavily_response(&body, limit))
}

async fn search_brave(
    client: &reqwest::Client,
    query: &str,
    limit: usize,
    api_key: Option<String>,
    base_url: Option<String>,
) -> AppResult<Vec<WebSearchHit>> {
    let key = api_key
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::InvalidInput("Brave Search 需要配置 API Key".into()))?;

    let encoded = percent_encode_query(query);
    let base = base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.trim_end_matches('/'))
        .unwrap_or("https://api.search.brave.com/res/v1/web/search");
    let endpoint = if base.contains('?') {
        format!("{base}&q={encoded}&count={limit}")
    } else {
        format!("{base}?q={encoded}&count={limit}")
    };

    let resp = client
        .get(&endpoint)
        .header(ACCEPT, "application/json")
        .header("X-Subscription-Token", &key)
        .send()
        .await
        .map_err(|e| {
            AppError::Other(sanitize_secret(
                &format!("Brave 搜索请求失败: {e}"),
                &key,
            ))
        })?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let snippet: String = text.chars().take(240).collect();
        return Err(AppError::Other(sanitize_secret(
            &format!("Brave 搜索返回 HTTP {status}: {snippet}"),
            &key,
        )));
    }
    let body: Value = serde_json::from_str(&text).map_err(|e| {
        AppError::Other(sanitize_secret(
            &format!("Brave 响应 JSON 解析失败: {e}"),
            &key,
        ))
    })?;
    Ok(parse_brave_response(&body, limit))
}

async fn search_searxng(
    client: &reqwest::Client,
    query: &str,
    limit: usize,
    api_key: Option<String>,
    base_url: Option<String>,
) -> AppResult<Vec<WebSearchHit>> {
    let raw_base = base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::InvalidInput("SearXNG 搜索需要配置实例 Base URL".into()))?;
    if !raw_base.starts_with("http://") && !raw_base.starts_with("https://") {
        return Err(AppError::InvalidInput(
            "SearXNG 实例地址必须以 http:// 或 https:// 开头".into(),
        ));
    }

    let trimmed = raw_base.trim_end_matches('/');
    let search_base = if trimmed.to_ascii_lowercase().ends_with("/search") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/search")
    };
    let encoded = percent_encode_query(query);
    let url = format!("{search_base}?q={encoded}&format=json");

    let mut req = client.get(&url).header(ACCEPT, "application/json");
    if let Some(key) = api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        req = req.bearer_auth(key);
    }

    let resp = req.send().await.map_err(|e| {
        AppError::Other(sanitize_secret(
            &format!("SearXNG 搜索请求失败: {e}"),
            api_key.as_deref().unwrap_or(""),
        ))
    })?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let snippet: String = text.chars().take(240).collect();
        return Err(AppError::Other(format!(
            "SearXNG 搜索返回 HTTP {status}: {snippet}"
        )));
    }
    let body: Value = serde_json::from_str(&text)
        .map_err(|e| AppError::Other(format!("SearXNG 响应 JSON 解析失败（请确认实例已开启 format=json）: {e}")))?;
    Ok(parse_searxng_response(&body, limit))
}

#[tauri::command(rename_all = "camelCase")]
pub async fn web_search(
    query: String,
    max_results: Option<usize>,
    provider: Option<String>,
    api_key: Option<String>,
    base_url: Option<String>,
) -> AppResult<Vec<WebSearchHit>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("搜索关键词不能为空".into()));
    }
    let limit = max_results.unwrap_or(8).clamp(1, 20);
    let provider_norm = provider
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("duckduckgo")
        .to_ascii_lowercase();
    let resolved_key = resolve_search_api_key(&provider_norm, api_key).await;
    let client = build_http_client(15, false)?;

    match provider_norm.as_str() {
        "duckduckgo" | "ddg" => search_duckduckgo(&client, trimmed, limit).await,
        "tavily" => search_tavily(&client, trimmed, limit, resolved_key, base_url).await,
        "brave" => search_brave(&client, trimmed, limit, resolved_key, base_url).await,
        "searxng" => search_searxng(&client, trimmed, limit, resolved_key, base_url).await,
        other => Err(AppError::InvalidInput(format!(
            "不支持的搜索引擎: {other}（可选 duckduckgo / tavily / brave / searxng）"
        ))),
    }
}

async fn probe_ollama(client: &reqwest::Client) -> LocalModelDiscovery {
    let base_url = "http://127.0.0.1:11434".to_string();
    let url = format!("{base_url}/api/tags");
    match client.get(&url).send().await {
        Ok(resp) if resp.status().is_success() => {
            let models = resp
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| v.get("models").and_then(Value::as_array).cloned())
                .map(|arr| {
                    arr.into_iter()
                        .filter_map(|item| {
                            item.get("name")
                                .and_then(Value::as_str)
                                .map(ToOwned::to_owned)
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            LocalModelDiscovery {
                runtime: "ollama".to_string(),
                base_url,
                available: true,
                models,
            }
        }
        _ => LocalModelDiscovery {
            runtime: "ollama".to_string(),
            base_url,
            available: false,
            models: Vec::new(),
        },
    }
}

async fn probe_lmstudio(client: &reqwest::Client) -> LocalModelDiscovery {
    let base_url = "http://127.0.0.1:1234".to_string();
    let url = format!("{base_url}/v1/models");
    match client.get(&url).send().await {
        Ok(resp) if resp.status().is_success() => {
            let models = resp
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| v.get("data").and_then(Value::as_array).cloned())
                .map(|arr| {
                    arr.into_iter()
                        .filter_map(|item| {
                            item.get("id")
                                .and_then(Value::as_str)
                                .map(ToOwned::to_owned)
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            LocalModelDiscovery {
                runtime: "lmstudio".to_string(),
                base_url,
                available: true,
                models,
            }
        }
        _ => LocalModelDiscovery {
            runtime: "lmstudio".to_string(),
            base_url,
            available: false,
            models: Vec::new(),
        },
    }
}

#[tauri::command]
pub async fn discover_local_models() -> AppResult<Vec<LocalModelDiscovery>> {
    // 本机 Ollama / LM Studio 恒定访问 127.0.0.1，强制直连避免被全局代理误路由
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(1500))
        .build()
        .map_err(|e| AppError::Other(format!("构建本地模型探测客户端失败: {e}")))?;

    let (ollama, lmstudio) = tokio::join!(probe_ollama(&client), probe_lmstudio(&client));
    Ok(vec![ollama, lmstudio])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_to_markdown_strips_scripts_and_preserves_headings_and_links() {
        let html = r#"
            <html>
              <head><title>Claw &amp; Docs</title><script>alert("xss")</script></head>
              <body>
                <h1>Hello World</h1>
                <p>Visit <a href="https://example.com/guide">Guide</a> &amp; learn.</p>
                <ul><li>Item 1</li><li>Item 2</li></ul>
              </body>
            </html>
        "#;
        let (title, md) = html_to_markdown(html);
        assert_eq!(title, "Claw & Docs");
        assert!(!md.contains("alert"));
        assert!(md.contains("# Hello World"));
        assert!(md.contains("[Guide](https://example.com/guide)"));
        assert!(md.contains("- Item 1"));
    }

    #[test]
    fn parse_ddg_html_extracts_unwrapped_urls_and_snippets() {
        let sample = r#"
            <div class="result">
              <div class="result__body">
                <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Ftauri.app%2Fv2%2F&amp;rut=123">Tauri <b>v2</b> Docs</a>
                <a class="result__snippet">Build smaller, faster desktop apps.</a>
              </div>
            </div>
        "#;
        let hits = parse_ddg_html(sample, 5);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Tauri v2 Docs");
        assert_eq!(hits[0].url, "https://tauri.app/v2/");
        assert_eq!(hits[0].snippet, "Build smaller, faster desktop apps.");
    }

    #[test]
    fn parses_tavily_brave_and_searxng_search_payloads() {
        let tavily = json!({
            "results": [
                { "title": "Tauri 2", "url": "https://v2.tauri.app", "content": "Fast desktop apps" },
                { "title": "Rust", "url": "https://www.rust-lang.org", "content": "Systems language" }
            ]
        });
        let t_hits = parse_tavily_response(&tavily, 1);
        assert_eq!(t_hits.len(), 1);
        assert_eq!(t_hits[0].title, "Tauri 2");
        assert_eq!(t_hits[0].snippet, "Fast desktop apps");

        let brave = json!({
            "web": {
                "results": [
                    { "title": "Brave <b>API</b>", "url": "https://brave.com", "description": "Independent <em>index</em>" }
                ]
            }
        });
        let b_hits = parse_brave_response(&brave, 5);
        assert_eq!(b_hits.len(), 1);
        assert_eq!(b_hits[0].title, "Brave API");
        assert_eq!(b_hits[0].snippet, "Independent index");

        let searx = json!({
            "results": [
                { "title": "SearXNG Docs", "url": "https://docs.searxng.org", "content": "Self-hosted metasearch" }
            ]
        });
        let s_hits = parse_searxng_response(&searx, 5);
        assert_eq!(s_hits.len(), 1);
        assert_eq!(s_hits[0].url, "https://docs.searxng.org");
    }

    #[test]
    fn ssrf_validator_blocks_private_loopback_and_cloud_metadata_targets() {
        for bad in [
            "http://127.0.0.1:8080/secret",
            "http://localhost/admin",
            "http://169.254.169.254/latest/meta-data/",
            "http://metadata.google.internal/computeMetadata/v1/",
            "http://10.0.0.1/",
            "http://172.16.0.5/",
            "http://192.168.1.1/",
            "http://[::1]:3000/",
            "http://[::ffff:169.254.169.254]/",
            "http://100.64.0.1/",
            "file:///etc/passwd",
        ] {
            assert!(
                validate_public_fetch_url_lexical(bad).is_err(),
                "SSRF guard should block {bad}"
            );
        }

        assert!(validate_public_fetch_url_lexical("https://93.184.216.34/index.html").is_ok());
        assert!(validate_public_fetch_url_lexical("https://docs.rs/tauri").is_ok());
    }
}
