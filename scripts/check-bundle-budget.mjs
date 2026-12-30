#!/usr/bin/env node
/**
 * CI bundle budget and CSP hygiene gate for Claw desktop frontend (`dist/`).
 *
 * Zero external dependencies — runs directly on Node 20+.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(SCRIPT_DIR, '..');
const DIST_DIR = join(REPO_ROOT, 'dist');
const ASSETS_DIR = join(DIST_DIR, 'assets');
const INDEX_HTML_PATH = join(DIST_DIR, 'index.html');
const BOOT_THEME_PATH = join(DIST_DIR, 'boot-theme.js');

const MAX_ENTRY_RAW_KB = 550;
const MAX_ENTRY_RAW_BYTES = MAX_ENTRY_RAW_KB * 1024;
const MAX_TOTAL_ASSETS_MB = 9.5;
const MAX_TOTAL_ASSETS_BYTES = Math.round(MAX_TOTAL_ASSETS_MB * 1024 * 1024);

function formatKB(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function collectFilesRecursively(dir) {
  const results = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursively(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

function main() {
  const checks = [];
  const failures = [];

  const record = (name, passed, actual, budget, detail = '') => {
    checks.push({ name, passed, actual, budget });
    if (!passed) {
      failures.push(`[FAIL] ${name}: ${actual} (budget: ${budget})${detail ? `\n       ${detail}` : ''}`);
    }
  };

  if (!existsSync(DIST_DIR) || !existsSync(ASSETS_DIR) || !existsSync(INDEX_HTML_PATH)) {
    console.error(
      `Bundle budget check failed: missing build output in ${DIST_DIR}. Run "pnpm build" first.`,
    );
    process.exit(1);
  }

  // 1. dist/boot-theme.js exists & non-empty
  const bootThemeExists = existsSync(BOOT_THEME_PATH);
  let bootThemeBytes = 0;
  let bootThemeNonEmpty = false;
  if (bootThemeExists) {
    const rawBoot = readFileSync(BOOT_THEME_PATH, 'utf8');
    bootThemeBytes = Buffer.byteLength(rawBoot, 'utf8');
    bootThemeNonEmpty = rawBoot.trim().length > 0;
  }
  record(
    'boot-theme.js present & non-empty',
    bootThemeExists && bootThemeBytes > 0 && bootThemeNonEmpty,
    bootThemeExists ? `${formatKB(bootThemeBytes)} (${bootThemeBytes} B)` : 'missing',
    '> 0 B',
    'Ensure public/boot-theme.js exists and is copied to dist/boot-theme.js.',
  );

  // 2. dist/index.html CSP: zero inline <script> body & external boot-theme.js
  const indexHtml = readFileSync(INDEX_HTML_PATH, 'utf8');
  const scriptTagRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  const inlineScripts = [];
  let hasBootThemeScript = false;
  let htmlMainEntryRef = null;
  let match;
  while ((match = scriptTagRegex.exec(indexHtml)) !== null) {
    const attrs = match[1] ?? '';
    const body = (match[2] ?? '').trim();
    const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    if (body.length > 0 || !srcMatch) {
      inlineScripts.push(match[0].slice(0, 100));
    }
    if (srcMatch) {
      const src = srcMatch[1];
      if (/(?:^|\/)boot-theme\.js(?:\?.*)?$/.test(src)) {
        hasBootThemeScript = true;
      }
      const entryMatch = src.match(/(?:^|\/)assets\/(index-[^/"']+\.js)$/);
      if (entryMatch) {
        htmlMainEntryRef = entryMatch[1];
      }
    }
  }
  record(
    'index.html zero inline <script>',
    inlineScripts.length === 0 && hasBootThemeScript,
    inlineScripts.length === 0
      ? hasBootThemeScript
        ? '0 inline scripts (boot-theme.js external)'
        : '0 inline scripts (missing boot-theme.js tag)'
      : `${inlineScripts.length} inline script(s)`,
    '0 inline + external boot-theme.js',
    inlineScripts.length > 0
      ? `Inline script detected: ${inlineScripts[0]}. Move boot logic into public/boot-theme.js for strict CSP.`
      : 'Add <script src="/boot-theme.js"></script> in index.html.',
  );

  // 3. dist/index.html zero vendor-mermaid preload
  const preloadRegex = /<link\b[^>]*rel\s*=\s*["']modulepreload["'][^>]*>/gi;
  const preloadTags = indexHtml.match(preloadRegex) ?? [];
  const mermaidPreloads = preloadTags.filter((tag) => /vendor-mermaid/i.test(tag));
  const fallbackPreloads = preloadTags.filter((tag) => /browser-fallback/i.test(tag));
  record(
    'index.html zero vendor-mermaid preload',
    mermaidPreloads.length === 0,
    `${mermaidPreloads.length} preload(s)`,
    '0 preloads',
    'Mermaid must remain strictly lazy-loaded; keep vite/preload-helper out of vendor-mermaid.',
  );

  // Walk all files in dist/assets/
  const assetFiles = collectFilesRecursively(ASSETS_DIR);
  let totalAssetsBytes = 0;
  const wasmFiles = [];
  const entryCandidates = [];

  for (const fullPath of assetFiles) {
    const rel = relative(ASSETS_DIR, fullPath).replace(/\\/g, '/');
    const size = statSync(fullPath).size;
    totalAssetsBytes += size;
    if (/\.wasm$/i.test(rel)) {
      wasmFiles.push(`${rel} (${formatKB(size)})`);
    }
    if (/^index-[^/]+\.js$/.test(rel)) {
      entryCandidates.push({ rel, fullPath, size });
    }
  }

  // 4. Main entry JS chunk <= 550 KB raw (report raw + gzip)
  const mainEntry =
    (htmlMainEntryRef && entryCandidates.find((c) => c.rel === htmlMainEntryRef)) ||
    entryCandidates[0] ||
    null;

  if (!mainEntry) {
    record(
      'Main entry JS chunk size',
      false,
      'missing index-*.js',
      `<= ${MAX_ENTRY_RAW_KB}.00 KB raw`,
      'Expected dist/assets/index-*.js to exist after Vite build.',
    );
    record(
      'Zero browser-fallback static refs in main entry',
      false,
      'missing index-*.js',
      '0 static refs',
      'Cannot audit browser-fallback isolation without main entry chunk.',
    );
  } else {
    const mainBuffer = readFileSync(mainEntry.fullPath);
    const mainGzipBytes = gzipSync(mainBuffer).length;
    record(
      `Main entry JS (${mainEntry.rel})`,
      mainEntry.size <= MAX_ENTRY_RAW_BYTES,
      `${formatKB(mainEntry.size)} raw / ${formatKB(mainGzipBytes)} gzip`,
      `<= ${MAX_ENTRY_RAW_KB}.00 KB raw`,
      'Split heavy views or dependencies via lazy() / dynamic import() to bring entry chunk back under budget.',
    );

    // 7. Zero browser-fallback static references in main entry JS
    // Dynamic `import("./browser-fallback-*.js")` and Vite's `__vite__mapDeps` lazy chunk table are expected;
    // static ESM imports/re-exports, HTML modulepreloads, or inlined browser-fallback runtime code are regressions.
    const mainSource = mainBuffer.toString('utf8');
    const staticImportMatches = [
      ...mainSource.matchAll(
        /\bimport\s*(?:[\w*{}\s,$]+?\s*from\s*)?['"][^'"]*browser-fallback[^'"]*['"]/g,
      ),
      ...mainSource.matchAll(
        /\bexport\s*(?:\*|\{[^}]*\})\s*from\s*['"][^'"]*browser-fallback[^'"]*['"]/g,
      ),
    ];
    const hasInlinedFallbackRuntime = mainSource.includes('[browser-fallback]');
    const staticRefIssues = [];
    if (staticImportMatches.length > 0) {
      staticRefIssues.push(`${staticImportMatches.length} static ESM import/export(s)`);
    }
    if (hasInlinedFallbackRuntime) {
      staticRefIssues.push('inlined [browser-fallback] runtime');
    }
    if (fallbackPreloads.length > 0) {
      staticRefIssues.push(`${fallbackPreloads.length} index.html modulepreload(s)`);
    }
    record(
      'Zero browser-fallback static refs in main entry',
      staticRefIssues.length === 0,
      staticRefIssues.length === 0 ? '0 static refs (lazy chunk isolated)' : staticRefIssues.join(', '),
      '0 static refs',
      'Import @/lib/browser-fallback dynamically only when !isTauriRuntime(), never statically in runtime code.',
    );
  }

  // 5. Total dist/assets/ <= 9.5 MB
  record(
    'Total dist/assets/ size',
    totalAssetsBytes <= MAX_TOTAL_ASSETS_BYTES,
    `${formatMB(totalAssetsBytes)} (${assetFiles.length} files)`,
    `<= ${MAX_TOTAL_ASSETS_MB.toFixed(2)} MB`,
    'Audit newly added bundles/fonts/grammars in dist/assets/ and trim unused assets.',
  );

  // 6. Zero .wasm files in dist/assets/
  record(
    'Zero .wasm files in dist/assets/',
    wasmFiles.length === 0,
    `${wasmFiles.length} .wasm file(s)`,
    '0 files',
    wasmFiles.length > 0
      ? `Found .wasm assets: ${wasmFiles.join(', ')}. Use JS RegExp engines (e.g. Shiki createJavaScriptRegexEngine) instead of Oniguruma WASM.`
      : '',
  );

  // Print clean summary table
  const headers = ['Status', 'Check', 'Actual', 'Budget'];
  const rows = checks.map((c) => [c.passed ? 'PASS' : 'FAIL', c.name, c.actual, c.budget]);
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => String(r[i]).length)),
  );
  const sep = `+-${widths.map((w) => '-'.repeat(w)).join('-+-')}-+`;
  const formatRow = (cols) =>
    `| ${cols.map((val, i) => String(val).padEnd(widths[i])).join(' | ')} |`;

  console.log('\nClaw Bundle Budget Report');
  console.log(sep);
  console.log(formatRow(headers));
  console.log(sep);
  for (const row of rows) {
    console.log(formatRow(row));
  }
  console.log(sep);

  if (failures.length > 0) {
    console.error(`\nBundle budget gate failed (${failures.length} regression(s)):\n`);
    for (const msg of failures) {
      console.error(msg);
    }
    process.exit(1);
  }

  console.log('\nAll bundle budget checks passed.');
}

main();
