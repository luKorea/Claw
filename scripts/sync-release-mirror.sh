#!/usr/bin/env bash
# 将指定 GitHub Release（默认最新正式版）的全部跨平台安装包与 latest.json 同步镜像至 korealu.top，
# 重写 latest.json 的下载地址为国内直连 HTTPS（保留原始 Tauri minisign 签名），让国内用户免代理检查与极速更新。
#
# 用法：
#   bash scripts/sync-release-mirror.sh               # 自动同步最新正式 Release
#   bash scripts/sync-release-mirror.sh v2.1.1        # 同步指定 Tag
#   DEPLOY_HOST=8.138.128.168 bash scripts/sync-release-mirror.sh v2.1.1
set -euo pipefail

DEPLOY_HOST="${DEPLOY_HOST:-8.138.128.168}"
DEPLOY_USER="${DEPLOY_USER:-root}"
REMOTE_DIR="${REMOTE_DIR:-/var/www/claw-releases}"
PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-https://korealu.top/claw-releases}"
REPO="${REPO:-luKorea/Claw}"

TAG="${1:-}"
if [ -z "$TAG" ]; then
  TAG="$(gh release view --repo "$REPO" --json tagName --jq '.tagName')"
fi

if [ -z "$TAG" ]; then
  echo "无法解析目标 Release Tag。" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

RELEASE_DIR="$TMP_DIR/$TAG"
mkdir -p "$RELEASE_DIR"

echo ">>> [1/4] 从 GitHub Release ($REPO @ $TAG) 拉取构建产物..."
gh release download "$TAG" --repo "$REPO" --dir "$RELEASE_DIR" --clobber

if [ ! -f "$RELEASE_DIR/latest.json" ]; then
  echo "错误：$TAG Release 缺少 latest.json。" >&2
  exit 1
fi

echo ">>> [2/4] 生成国内直连镜像 latest.json 与下载引导页 index.html..."
python3 - "$RELEASE_DIR" "$TMP_DIR" "$TAG" "$PUBLIC_BASE_URL" "$REPO" <<'PY'
import html
import json
import os
import sys
from urllib.parse import urlparse

release_dir, out_root, tag, base_url, repo = sys.argv[1:6]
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

files = sorted(
    name for name in os.listdir(release_dir)
    if not name.endswith(".sig") and name != "latest.json"
)

def classify(name: str):
    low = name.lower()
    if low.endswith(".dmg"):
        return ("macOS 通用安装包 (.dmg)", "Apple Silicon & Intel 通用", 1)
    if low.endswith(".app.tar.gz"):
        return ("macOS 自动更新归档 (.app.tar.gz)", "内置更新器使用", 2)
    if low.endswith("-setup.exe"):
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
    rows.append((order, label, desc, name, f"{size_mb:.1f} MB"))
rows.sort(key=lambda r: (r[0], r[3]))

items_html = "\n".join(
    f'''      <a class="card" href="{html.escape(base_url)}/{html.escape(tag)}/{html.escape(name)}">
        <div>
          <div class="title">{html.escape(label)}</div>
          <div class="meta">{html.escape(desc)} · {html.escape(name)}</div>
        </div>
        <span class="badge">{size}</span>
      </a>'''
    for _, label, desc, name, size in rows
)

version = manifest.get("version", tag.lstrip("v"))
pub_date = manifest.get("pub_date", "")

page = f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Claw v{html.escape(version)} 官方国内高速下载</title>
  <style>
    :root {{ color-scheme: light dark; --bg:#f8fafc; --card:#fff; --text:#0f172a; --muted:#64748b; --border:#e2e8f0; --accent:#10b981; }}
    @media (prefers-color-scheme: dark) {{ :root {{ --bg:#0b0f14; --card:#111827; --text:#f1f5f9; --muted:#94a3b8; --border:#1f2937; --accent:#34d399; }} }}
    body {{ margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--text); }}
    main {{ max-width:760px; margin:48px auto; padding:0 20px; }}
    h1 {{ font-size:28px; margin:0 0 8px; }}
    p.sub {{ color:var(--muted); margin:0 0 28px; font-size:14px; line-height:1.6; }}
    .list {{ display:grid; gap:12px; }}
    .card {{ display:flex; align-items:center; justify-content:space-between; gap:16px; padding:16px 20px; background:var(--card); border:1px solid var(--border); border-radius:14px; text-decoration:none; color:inherit; transition:border-color .15s, transform .15s; }}
    .card:hover {{ border-color:var(--accent); transform:translateY(-1px); }}
    .title {{ font-weight:600; font-size:15px; }}
    .meta {{ color:var(--muted); font-size:12px; margin-top:4px; word-break:break-all; }}
    .badge {{ shrink:0; font-size:12px; font-weight:600; padding:4px 10px; border-radius:999px; background:rgba(16,185,129,.12); color:var(--accent); white-space:nowrap; }}
    footer {{ margin-top:28px; font-size:12px; color:var(--muted); display:flex; gap:16px; flex-wrap:wrap; }}
    footer a {{ color:var(--accent); text-decoration:none; }}
  </style>
</head>
<body>
  <main>
    <h1>Claw v{html.escape(version)} 官方国内高速下载</h1>
    <p class="sub">国内阿里云直连镜像（免代理高速下载 · 原始 Tauri 签名校验一致）· 发布时间：{html.escape(pub_date)}</p>
    <div class="list">
{items_html}
    </div>
    <footer>
      <a href="https://github.com/{html.escape(repo)}/releases/tag/{html.escape(tag)}" target="_blank" rel="noreferrer">GitHub Release 原页</a>
      <a href="{html.escape(base_url)}/latest.json" target="_blank" rel="noreferrer">自动更新清单 (latest.json)</a>
      <a href="https://korealu.top/ai-agent-docs/products">返回产品矩阵</a>
    </footer>
  </main>
</body>
</html>
"""

with open(os.path.join(out_root, "index.html"), "w", encoding="utf-8") as f:
    f.write(page)
PY

echo ">>> [3/4] 同步至 ${DEPLOY_USER}@${DEPLOY_HOST}:${REMOTE_DIR} ..."
ssh "${DEPLOY_USER}@${DEPLOY_HOST}" "mkdir -p '${REMOTE_DIR}/${TAG}'"
rsync -avz --progress "$RELEASE_DIR/" "${DEPLOY_USER}@${DEPLOY_HOST}:${REMOTE_DIR}/${TAG}/"
rsync -avz "$TMP_DIR/latest.json" "$TMP_DIR/index.html" "${DEPLOY_USER}@${DEPLOY_HOST}:${REMOTE_DIR}/"

echo ">>> [4/4] 校验线上镜像可达性..."
curl -fsSL -m 8 "${PUBLIC_BASE_URL}/latest.json" | head -c 400
echo ""
echo ">>> 同步完成：${PUBLIC_BASE_URL}/"
