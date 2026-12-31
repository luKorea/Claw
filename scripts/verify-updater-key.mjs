#!/usr/bin/env node
/**
 * 校验 Tauri Updater 签名私钥（TAURI_SIGNING_PRIVATE_KEY / TAURI_SIGNING_PRIVATE_KEY_PATH）
 * 与 src-tauri/tauri.conf.json 中 plugins.updater.pubkey 的 minisign Key ID 完全一致。
 *
 * 在 CI 耗时构建前秒级阻断公私钥错配，彻底避免发布后客户端验签失败。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const tauriConfPath = path.join(repoRoot, 'src-tauri', 'tauri.conf.json');

/**
 * 从 minisign 公钥或签名文件（原始两行文本或外层 base64 编码）中提取 8 字节 Key ID（大写十六进制）。
 * @param {string} raw
 * @param {string} label
 * @returns {string}
 */
function extractMinisignKeyId(raw, label) {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`${label} is empty`);
  }
  const text = trimmed.includes('\n')
    ? trimmed
    : Buffer.from(trimmed, 'base64').toString('utf8');
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new Error(`${label} is not valid minisign format`);
  }
  const bin = Buffer.from(lines[1], 'base64');
  if (bin.length < 10) {
    throw new Error(`${label} binary payload too short (${bin.length} bytes)`);
  }
  return Buffer.from(bin.subarray(2, 10)).reverse().toString('hex').toUpperCase();
}

const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
const pubkey = tauriConf?.plugins?.updater?.pubkey;
if (typeof pubkey !== 'string' || !pubkey.trim()) {
  console.error('[verify-updater-key] FAIL: plugins.updater.pubkey missing in src-tauri/tauri.conf.json');
  process.exit(1);
}

const expectedKeyId = extractMinisignKeyId(pubkey, 'tauri.conf.json pubkey');

const hasInlineKey = Boolean(process.env.TAURI_SIGNING_PRIVATE_KEY?.trim());
const hasKeyPath = Boolean(process.env.TAURI_SIGNING_PRIVATE_KEY_PATH?.trim());
if (!hasInlineKey && !hasKeyPath) {
  console.error(
    '[verify-updater-key] FAIL: neither TAURI_SIGNING_PRIVATE_KEY nor TAURI_SIGNING_PRIVATE_KEY_PATH is set',
  );
  process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claw-key-check-'));
const probeFile = path.join(tmpDir, 'probe.txt');
const sigFile = `${probeFile}.sig`;

try {
  fs.writeFileSync(probeFile, 'claw-updater-key-consistency-probe\n', 'utf8');
  const isWin = process.platform === 'win32';
  execFileSync(isWin ? 'pnpm.cmd' : 'pnpm', ['tauri', 'signer', 'sign', probeFile], {
    cwd: repoRoot,
    shell: isWin,
    env: {
      ...process.env,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (!fs.existsSync(sigFile)) {
    throw new Error('tauri signer did not produce .sig file');
  }

  const sigRaw = fs.readFileSync(sigFile, 'utf8');
  const actualKeyId = extractMinisignKeyId(sigRaw, 'generated probe signature');

  if (actualKeyId !== expectedKeyId) {
    console.error(
      `[verify-updater-key] FAIL: signing key mismatch! tauri.conf.json pubkey Key ID = ${expectedKeyId}, private key Key ID = ${actualKeyId}`,
    );
    process.exit(1);
  }

  console.log(`[verify-updater-key] PASS: updater keypair verified (Key ID = ${expectedKeyId})`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
