#!/usr/bin/env bash
# 将指定 GitHub Release（默认最新正式版）的全部跨平台安装包与 latest.json 同步镜像至 korealu.top，
# 重写 latest.json 的下载地址为国内直连 HTTPS（保留原始 Tauri minisign 签名），计算安装包 SHA-256 校验码
# 并生成含免证书首次安装安全指南的下载引导页，让国内用户免代理极速下载与更新。
#
# 用法：
#   bash scripts/sync-release-mirror.sh                 # 自动同步最新正式 Release
#   bash scripts/sync-release-mirror.sh v4.0.0          # 同步指定 Tag
#   DRY_RUN=1 OUT_DIR=/tmp/claw-mirror bash scripts/sync-release-mirror.sh v4.0.0
#   SSH_KEY=~/.ssh/aliyun_ed25519 DEPLOY_HOST=8.138.128.168 bash scripts/sync-release-mirror.sh v4.0.0
set -euo pipefail

DEPLOY_HOST="${DEPLOY_HOST:-8.138.128.168}"
DEPLOY_USER="${DEPLOY_USER:-root}"
DEPLOY_PORT="${DEPLOY_PORT:-22}"
SSH_KEY="${SSH_KEY:-}"
REMOTE_DIR="${REMOTE_DIR:-/var/www/claw-releases}"
PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-https://korealu.top/claw-releases}"
REPO="${REPO:-luKorea/Claw}"
DRY_RUN="${DRY_RUN:-0}"
OUT_DIR="${OUT_DIR:-}"

TAG=""
for arg in "$@"; do
  case "$arg" in
    --dry-run)
      DRY_RUN=1
      ;;
    *)
      if [ -z "$TAG" ]; then
        TAG="$arg"
      fi
      ;;
  esac
done

SSH_OPTS=(-p "$DEPLOY_PORT" -o StrictHostKeyChecking=accept-new)
if [ -n "$SSH_KEY" ]; then
  SSH_OPTS+=(-i "$SSH_KEY")
fi
RSYNC_RSH="ssh -p ${DEPLOY_PORT} -o StrictHostKeyChecking=accept-new"
if [ -n "$SSH_KEY" ]; then
  RSYNC_RSH="${RSYNC_RSH} -i ${SSH_KEY}"
fi

compute_sha256() {
  local file_path="$1"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file_path" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file_path" | awk '{print $1}'
  else
    python3 -c 'import hashlib, sys; h=hashlib.sha256(); f=open(sys.argv[1], "rb"); [h.update(c) for c in iter(lambda: f.read(1048576), b"")]; f.close(); print(h.hexdigest())' "$file_path"
  fi
}

if [ -z "$TAG" ]; then
  TAG="$(gh release view --repo "$REPO" --json tagName --jq '.tagName')"
fi

if [ -z "$TAG" ]; then
  echo "无法解析目标 Release Tag。" >&2
  exit 1
fi

if [ -n "$OUT_DIR" ]; then
  mkdir -p "$OUT_DIR"
  TMP_DIR="$OUT_DIR"
else
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
fi

RELEASE_DIR="$TMP_DIR/$TAG"
mkdir -p "$RELEASE_DIR"

echo ">>> [1/4] 从 GitHub Release ($REPO @ $TAG) 拉取构建产物..."
gh release download "$TAG" --repo "$REPO" --dir "$RELEASE_DIR" --clobber

if [ ! -f "$RELEASE_DIR/latest.json" ]; then
  echo "错误：$TAG Release 缺少 latest.json。" >&2
  exit 1
fi

echo ">>> [2/4] 计算安装包 SHA-256 校验码并生成国内直连镜像 latest.json 与 index.html..."
SHA256_FILE="$RELEASE_DIR/SHA256SUMS.txt"
: > "$SHA256_FILE"

while IFS= read -r -d '' asset_path; do
  asset_name="$(basename "$asset_path")"
  asset_lower="$(printf '%s' "$asset_name" | tr '[:upper:]' '[:lower:]')"
  case "$asset_lower" in
    *.dmg|*.exe|*.msi|*.appimage|*.deb|*.rpm)
      digest="$(compute_sha256 "$asset_path")"
      printf '%s  %s\n' "$digest" "$asset_name" >> "$SHA256_FILE"
      ;;
  esac
done < <(find "$RELEASE_DIR" -maxdepth 1 -type f -print0 | LC_ALL=C sort -z)

python3 - "$RELEASE_DIR" "$TMP_DIR" "$TAG" "$PUBLIC_BASE_URL" "$REPO" "$SHA256_FILE" <<'PY'
import html
import json
import os
import sys
from urllib.parse import urlparse

release_dir, out_root, tag, base_url, repo, sha256_file = sys.argv[1:7]
base_url = base_url.rstrip("/")

with open(os.path.join(release_dir, "latest.json"), "r", encoding="utf-8") as f:
    manifest = json.load(f)

platforms = manifest.get("platforms", {})
for key, entry in platforms.items():
    raw_url = entry.get("url", "")
    filename = os.path.basename(urlparse(raw_url).path)
    if filename and os.path.exists(os.path.join(release_dir, filename)):
        entry["url"] = f"{base_url}/{tag}/{filename}"

with open(os.path.join(out_root, "latest.json"), "w", encoding="utf-8") as f:
    json.dump(manifest, f, ensure_ascii=False, indent=2)
    f.write("\n")

sha_map = {}
if os.path.exists(sha256_file):
    with open(sha256_file, "r", encoding="utf-8") as f:
        for raw_line in f:
            line = raw_line.strip()
            if not line:
                continue
            parts = line.split(None, 1)
            if len(parts) == 2:
                digest, fname = parts[0].strip(), parts[1].strip()
                sha_map[fname] = digest

files = sorted(
    name for name in os.listdir(release_dir)
    if not name.endswith(".sig")
    and name != "latest.json"
    and name != "SHA256SUMS.txt"
)

def classify(name: str):
    low = name.lower()
    if low.endswith(".dmg"):
        return ("macOS 通用安装包 (.dmg)", "Apple Silicon & Intel 通用", 1)
    if low.endswith(".app.tar.gz"):
        return ("macOS 自动更新归档 (.app.tar.gz)", "内置更新器使用", 2)
    if low.endswith("-setup.exe") or low.endswith(".exe"):
        return ("Windows 安装向导 (.exe)", "Windows 10/11 x64 推荐", 3)
    if low.endswith(".msi"):
        return ("Windows MSI 安装包 (.msi)", "企业/静默部署", 4)
    if low.endswith(".appimage"):
        return ("Linux AppImage", "Linux x64 通用免安装", 5)
    if low.endswith(".deb"):
        return ("Linux Debian / Ubuntu (.deb)", "Ubuntu / Debian x64", 6)
    if low.endswith(".rpm"):
        return ("Linux Fedora / RHEL (.rpm)", "Fedora / CentOS x64", 7)
    return (name, "安装文件", 9)

rows = []
for name in files:
    label, desc, order = classify(name)
    size_mb = os.path.getsize(os.path.join(release_dir, name)) / (1024 * 1024)
    rows.append((order, label, desc, name, f"{size_mb:.1f} MB", sha_map.get(name, "")))
rows.sort(key=lambda r: (r[0], r[3]))

items_html = "\n".join(
    f'''      <a class="card" href="{html.escape(base_url)}/{html.escape(tag)}/{html.escape(name)}">
        <div class="card-main">
          <div class="title">{html.escape(label)}</div>
          <div class="meta">{html.escape(desc)} · {html.escape(name)}</div>
        </div>
        <span class="badge">{size}</span>
      </a>'''
    for _, label, desc, name, size, _ in rows
)

checksum_rows = [r for r in rows if r[5]]
if checksum_rows:
    checksum_items_html = "\n".join(
        f'''        <div class="sha-row">
          <div class="sha-info">
            <div class="sha-name">{html.escape(name)} <span class="sha-label">({html.escape(label)})</span></div>
            <code class="sha-hash">{html.escape(digest)}</code>
          </div>
          <button type="button" class="copy-btn" data-copy="{html.escape(digest, quote=True)}" onclick="copySnippet(this)">复制 SHA256</button>
        </div>'''
        for _, label, _, name, _, digest in checksum_rows
    )
    checksum_section_html = f'''    <section class="panel" id="checksums">
      <div class="panel-head">
        <div>
          <h2>SHA-256 完整性校验码</h2>
          <p class="panel-sub">下载后可使用终端核对哈希值，确认安装包完整且未被篡改。</p>
        </div>
        <a class="text-link" href="{html.escape(base_url)}/{html.escape(tag)}/SHA256SUMS.txt" target="_blank" rel="noreferrer">下载 SHA256SUMS.txt</a>
      </div>
      <div class="sha-list">
{checksum_items_html}
      </div>
    </section>'''
else:
    checksum_section_html = ""

version = manifest.get("version", tag.lstrip("v"))
pub_date = manifest.get("pub_date", "")
macos_fix_cmd = "xattr -cr /Applications/Claw.app"

page = f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Claw v{html.escape(version)} 官方国内高速下载</title>
  <style>
    :root {{
      color-scheme: light dark;
      --bg:#f8fafc;
      --card:#ffffff;
      --subtle:#f1f5f9;
      --text:#0f172a;
      --muted:#64748b;
      --border:#e2e8f0;
      --accent:#10b981;
      --accent-soft:rgba(16,185,129,.12);
      --warn-bg:#fffbeb;
      --warn-border:#fcd34d;
      --warn-text:#92400e;
      --code-bg:#0f172a;
      --code-text:#e2e8f0;
    }}
    @media (prefers-color-scheme: dark) {{
      :root {{
        --bg:#0b0f14;
        --card:#111827;
        --subtle:#161f2e;
        --text:#f1f5f9;
        --muted:#94a3b8;
        --border:#1f2937;
        --accent:#34d399;
        --accent-soft:rgba(52,211,153,.14);
        --warn-bg:rgba(245,158,11,.10);
        --warn-border:rgba(245,158,11,.35);
        --warn-text:#fde68a;
        --code-bg:#090d16;
        --code-text:#e2e8f0;
      }}
    }}
    * {{ box-sizing:border-box; }}
    body {{ margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif; background:var(--bg); color:var(--text); }}
    main {{ max-width:820px; margin:44px auto; padding:0 20px 56px; }}
    h1 {{ font-size:28px; margin:0 0 8px; letter-spacing:-0.02em; }}
    h2 {{ font-size:16px; margin:0; font-weight:700; }}
    h3 {{ font-size:14px; margin:0 0 8px; font-weight:600; }}
    p.sub {{ color:var(--muted); margin:0 0 26px; font-size:14px; line-height:1.6; }}
    .list {{ display:grid; gap:12px; }}
    .card {{ display:flex; align-items:center; justify-content:space-between; gap:16px; padding:16px 20px; background:var(--card); border:1px solid var(--border); border-radius:14px; text-decoration:none; color:inherit; transition:border-color .15s, transform .15s, box-shadow .15s; }}
    .card:hover {{ border-color:var(--accent); transform:translateY(-1px); box-shadow:0 8px 24px rgba(15,23,42,.06); }}
    .card-main {{ min-width:0; }}
    .title {{ font-weight:600; font-size:15px; }}
    .meta {{ color:var(--muted); font-size:12px; margin-top:4px; word-break:break-all; }}
    .badge {{ flex-shrink:0; font-size:12px; font-weight:600; padding:4px 10px; border-radius:999px; background:var(--accent-soft); color:var(--accent); white-space:nowrap; font-variant-numeric:tabular-nums; }}
    .panel {{ margin-top:24px; padding:20px; background:var(--card); border:1px solid var(--border); border-radius:16px; }}
    .panel.guide {{ border-color:var(--warn-border); background:linear-gradient(180deg, var(--warn-bg), var(--card) 92px); }}
    .panel-head {{ display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:14px; }}
    .panel-sub {{ color:var(--muted); font-size:12.5px; margin:4px 0 0; line-height:1.55; }}
    .guide-badge {{ display:inline-flex; align-items:center; gap:6px; font-size:11.5px; font-weight:600; padding:3px 10px; border-radius:999px; background:var(--warn-bg); color:var(--warn-text); border:1px solid var(--warn-border); }}
    .guide-grid {{ display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:14px; }}
    .guide-box {{ padding:14px 16px; background:var(--subtle); border:1px solid var(--border); border-radius:12px; }}
    .guide-box p, .guide-box li {{ font-size:12.5px; line-height:1.65; color:var(--muted); margin:0; }}
    .guide-box ol {{ margin:8px 0 0; padding-left:18px; display:grid; gap:6px; }}
    .guide-box strong {{ color:var(--text); }}
    .cmd-bar {{ margin-top:10px; display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px 12px; border-radius:10px; background:var(--code-bg); color:var(--code-text); }}
    .cmd-bar code {{ font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace; font-size:12px; word-break:break-all; }}
    .sha-list {{ display:grid; gap:10px; }}
    .sha-row {{ display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 14px; border-radius:12px; background:var(--subtle); border:1px solid var(--border); flex-wrap:wrap; }}
    .sha-info {{ min-width:0; flex:1; }}
    .sha-name {{ font-size:12.5px; font-weight:600; color:var(--text); word-break:break-all; }}
    .sha-label {{ font-weight:400; color:var(--muted); }}
    .sha-hash {{ display:block; margin-top:4px; font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace; font-size:11.5px; color:var(--muted); word-break:break-all; }}
    .copy-btn {{ flex-shrink:0; cursor:pointer; border:1px solid var(--border); background:var(--card); color:var(--text); font-size:12px; font-weight:600; padding:6px 12px; border-radius:8px; transition:border-color .15s, background .15s, color .15s; }}
    .copy-btn:hover {{ border-color:var(--accent); color:var(--accent); }}
    .copy-btn.copied {{ border-color:var(--accent); background:var(--accent-soft); color:var(--accent); }}
    .cmd-bar .copy-btn {{ background:rgba(255,255,255,.08); color:#f8fafc; border-color:rgba(255,255,255,.18); }}
    .cmd-bar .copy-btn:hover {{ border-color:var(--accent); color:var(--accent); }}
    .text-link {{ color:var(--accent); font-size:12.5px; font-weight:600; text-decoration:none; }}
    .text-link:hover {{ text-decoration:underline; }}
    footer {{ margin-top:28px; font-size:12.5px; color:var(--muted); display:flex; gap:16px; flex-wrap:wrap; }}
    footer a {{ color:var(--accent); text-decoration:none; }}
    footer a:hover {{ text-decoration:underline; }}
  </style>
</head>
<body>
  <main>
    <h1>Claw v{html.escape(version)} 官方国内高速下载</h1>
    <p class="sub">国内阿里云直连镜像（免代理高速下载 · 原始 Tauri 签名校验一致）· 发布时间：{html.escape(pub_date)}</p>
    <div class="list">
{items_html}
    </div>

    <section class="panel guide" id="first-install-guide">
      <div class="panel-head">
        <div>
          <h2>首次安装安全提示（免证书版）</h2>
          <p class="panel-sub">Claw 当前开源桌面版为免付费商业签名证书构建，首次启动时操作系统可能触发安全拦截，按以下 10 秒步骤放行即可。</p>
        </div>
        <span class="guide-badge">仅首次安装需要</span>
      </div>
      <div class="guide-grid">
        <div class="guide-box">
          <h3>macOS 提示“已损坏”或“无法验证开发者”</h3>
          <ol>
            <li>打开 <strong>.dmg</strong> 后，将 <strong>Claw.app</strong> 拖入 <strong>应用程序（Applications）</strong> 文件夹。</li>
            <li>打开系统「终端（Terminal）」，复制并执行下方命令清除下载隔离标记：</li>
          </ol>
          <div class="cmd-bar">
            <code>{html.escape(macos_fix_cmd)}</code>
            <button type="button" class="copy-btn" data-copy="{html.escape(macos_fix_cmd, quote=True)}" onclick="copySnippet(this)">一键复制</button>
          </div>
          <p style="margin-top:8px;">也可以在「应用程序」中 <strong>右键点击 Claw.app → 打开 → 再次点击「打开」</strong>（或在「系统设置 → 隐私与安全性」底部点击「仍要打开」）。</p>
        </div>
        <div class="guide-box">
          <h3>Windows 提示 SmartScreen 保护</h3>
          <ol>
            <li>双击运行 <strong>.exe / .msi</strong> 安装包时，若出现蓝色 <strong>「Windows 已保护你的电脑」</strong> 窗口：</li>
            <li>点击弹窗中段左侧的 <strong>「更多信息（More info）」</strong> 文字链接；</li>
            <li>展开应用发布者信息后，点击右下角出现的 <strong>「仍要运行（Run anyway）」</strong> 按钮即可完成安装。</li>
          </ol>
          <p style="margin-top:10px;">建议安装前核对下方 <strong>SHA-256 完整性校验码</strong>，确保文件来自官方镜像源。</p>
        </div>
      </div>
    </section>

{checksum_section_html}

    <footer>
      <a href="https://github.com/{html.escape(repo)}/releases/tag/{html.escape(tag)}" target="_blank" rel="noreferrer">GitHub Release 原页</a>
      <a href="{html.escape(base_url)}/latest.json" target="_blank" rel="noreferrer">自动更新清单 (latest.json)</a>
      <a href="{html.escape(base_url)}/{html.escape(tag)}/SHA256SUMS.txt" target="_blank" rel="noreferrer">SHA256SUMS.txt</a>
      <a href="https://korealu.top/ai-agent-docs/products">返回产品矩阵</a>
    </footer>
  </main>
  <script>
    function copySnippet(btn) {{
      var text = btn.getAttribute("data-copy") || "";
      if (!text) return;
      var orig = btn.getAttribute("data-orig-label") || btn.textContent;
      btn.setAttribute("data-orig-label", orig);
      function markCopied() {{
        btn.textContent = "已复制 ✓";
        btn.classList.add("copied");
        setTimeout(function () {{
          btn.textContent = orig;
          btn.classList.remove("copied");
        }}, 1800);
      }}
      if (navigator.clipboard && navigator.clipboard.writeText) {{
        navigator.clipboard.writeText(text).then(markCopied, function () {{
          fallbackCopy(text, markCopied);
        }});
      }} else {{
        fallbackCopy(text, markCopied);
      }}
    }}
    function fallbackCopy(text, done) {{
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {{
        document.execCommand("copy");
        done();
      }} finally {{
        document.body.removeChild(ta);
      }}
    }}
  </script>
</body>
</html>
"""

with open(os.path.join(out_root, "index.html"), "w", encoding="utf-8") as f:
    f.write(page)
PY

if [ "$DRY_RUN" = "1" ]; then
  echo ">>> [3/4] DRY_RUN=1：跳过 SSH/rsync 上传，已生成国内镜像清单与引导页："
  echo "    - ${TMP_DIR}/latest.json"
  echo "    - ${TMP_DIR}/index.html"
  echo "    - ${RELEASE_DIR}/SHA256SUMS.txt"
  head -c 400 "${TMP_DIR}/latest.json"
  echo ""
  echo ">>> [4/4] 校验完成（干跑模式）。推送到服务器请执行："
  echo "    bash scripts/sync-release-mirror.sh ${TAG}"
  exit 0
fi

echo ">>> [3/4] 同步至 ${DEPLOY_USER}@${DEPLOY_HOST}:${REMOTE_DIR} ..."
ssh "${SSH_OPTS[@]}" "${DEPLOY_USER}@${DEPLOY_HOST}" "mkdir -p '${REMOTE_DIR}/${TAG}'"
rsync -avz --progress -e "$RSYNC_RSH" "$RELEASE_DIR/" "${DEPLOY_USER}@${DEPLOY_HOST}:${REMOTE_DIR}/${TAG}/"
rsync -avz -e "$RSYNC_RSH" "$TMP_DIR/latest.json" "$TMP_DIR/index.html" "${DEPLOY_USER}@${DEPLOY_HOST}:${REMOTE_DIR}/"

echo ">>> [4/4] 校验线上镜像可达性..."
curl -fsSL -m 8 "${PUBLIC_BASE_URL}/latest.json" | head -c 400
echo ""
echo ">>> 同步完成：${PUBLIC_BASE_URL}/"
