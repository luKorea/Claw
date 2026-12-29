use std::time::Duration;

use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, USER_AGENT};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};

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

fn build_http_client(timeout_secs: u64) -> AppResult<reqwest::Client> {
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

    reqwest::Client::builder()
        .default_headers(headers)
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::limited(5))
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
        (r"(?is)</(p|div|section|article|tr|blockquote|ul|ol|li|header|main)>", "\n"),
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
            // 合并行内多空格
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

#[tauri::command(rename_all = "camelCase")]
pub async fn web_fetch(url: String, max_chars: Option<usize>) -> AppResult<WebFetchResult> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err(AppError::InvalidInput(
            "URL 必须以 http:// 或 https:// 开头".into(),
        ));
    }

    let client = build_http_client(20)?;
    let mut resp = client
        .get(trimmed)
        .send()
        .await
        .map_err(|e| AppError::Other(format!("网页抓取失败: {e}")))?;

    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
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

#[tauri::command(rename_all = "camelCase")]
pub async fn web_search(
    query: String,
    max_results: Option<usize>,
) -> AppResult<Vec<WebSearchHit>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("搜索关键词不能为空".into()));
    }
    let limit = max_results.unwrap_or(8).clamp(1, 20);
    let client = build_http_client(15)?;
    let encoded = percent_encode_query(trimmed);

    // 优先请求 DuckDuckGo HTML 端点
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

    // 回退 DuckDuckGo Lite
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
    let client = reqwest::Client::builder()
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
}
