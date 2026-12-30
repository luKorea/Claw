import type {
  DynamicImportLanguageRegistration,
  HighlighterCore,
  ThemeRegistrationRaw,
} from 'shiki/core';

type ShikiThemeMode = 'light' | 'dark';
type DynamicImportThemeRaw = () => Promise<{ default: ThemeRegistrationRaw }>;

const SHIKI_THEMES: Readonly<Record<ShikiThemeMode, string>> = {
  light: 'github-light-default',
  dark: 'github-dark-default',
};

const SHIKI_THEME_LOADERS: Readonly<Record<ShikiThemeMode, DynamicImportThemeRaw>> = {
  light: () => import('shiki/themes/github-light-default.mjs'),
  dark: () => import('shiki/themes/github-dark-default.mjs'),
};

const MAX_HIGHLIGHT_CHARS = 200_000;
const LRU_CACHE_LIMIT = 200;

/**
 * 精选高频开发语言表（显式按需动态导入，避免 Vite 将 200+ 全量 TextMate 语法全部打入产物）。
 */
const CURATED_LANGUAGE_LOADERS = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsonc: () => import('shiki/langs/jsonc.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  bash: () => import('shiki/langs/bash.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  docker: () => import('shiki/langs/docker.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  ini: () => import('shiki/langs/ini.mjs'),
  powershell: () => import('shiki/langs/powershell.mjs'),
  vue: () => import('shiki/langs/vue.mjs'),
} as const satisfies Readonly<Record<string, DynamicImportLanguageRegistration>>;

type CuratedLanguage = keyof typeof CURATED_LANGUAGE_LOADERS;

const LANG_ALIASES: Readonly<Record<string, CuratedLanguage>> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  py: 'python',
  python3: 'python',
  rs: 'rust',
  sh: 'bash',
  shell: 'bash',
  shellscript: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  md: 'markdown',
  mdx: 'markdown',
  h: 'c',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  'c#': 'csharp',
  cs: 'csharp',
  dockerfile: 'docker',
  rb: 'ruby',
  kt: 'kotlin',
  kts: 'kotlin',
  golang: 'go',
  jsonc: 'jsonc',
  json5: 'json',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  ps: 'powershell',
  ps1: 'powershell',
  pwsh: 'powershell',
  gql: 'graphql',
  properties: 'ini',
  conf: 'ini',
  cfg: 'ini',
  env: 'ini',
  dotenv: 'ini',
};

const PLAIN_TEXT_LANGS = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'none', 'raw']);

let stateVersion = 0;
let highlighterPromise: Promise<HighlighterCore> | null = null;
const loadedThemes = new Set<ShikiThemeMode>();
const loadingThemePromises = new Map<ShikiThemeMode, Promise<void>>();
const loadedLangs = new Set<CuratedLanguage>();
const loadingLangPromises = new Map<CuratedLanguage, Promise<boolean>>();
const failedLangs = new Set<CuratedLanguage>();
const highlightCache = new Map<string, string>();

function isCuratedLanguage(lang: string): lang is CuratedLanguage {
  return Object.hasOwn(CURATED_LANGUAGE_LOADERS, lang);
}

function resolveCuratedLanguage(rawLang: string): CuratedLanguage | null {
  const cleaned = rawLang.trim().toLowerCase().replace(/^language-/, '');
  if (!cleaned || PLAIN_TEXT_LANGS.has(cleaned)) return null;
  if (Object.hasOwn(LANG_ALIASES, cleaned)) {
    return LANG_ALIASES[cleaned] ?? null;
  }
  return isCuratedLanguage(cleaned) ? cleaned : null;
}

function getCacheKey(code: string, lang: CuratedLanguage, theme: ShikiThemeMode): string {
  return `${theme}\0${lang}\0${code}`;
}

function readLruCache(key: string): string | null {
  const hit = highlightCache.get(key);
  if (hit === undefined) return null;
  highlightCache.delete(key);
  highlightCache.set(key, hit);
  return hit;
}

function writeLruCache(key: string, html: string): void {
  if (highlightCache.has(key)) {
    highlightCache.delete(key);
  } else if (highlightCache.size >= LRU_CACHE_LIMIT) {
    const oldestKey = highlightCache.keys().next().value;
    if (oldestKey !== undefined) {
      highlightCache.delete(oldestKey);
    }
  }
  highlightCache.set(key, html);
}

async function getHighlighterSingleton(version: number): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    // 延迟加载 shiki/core 与纯 JS 正则引擎（forgiving 模式），完全消除 608 KB Oniguruma WASM 打包开销
    const created = Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
    ])
      .then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
        createHighlighterCore({
          themes: [],
          langs: [],
          engine: createJavaScriptRegexEngine({ forgiving: true }),
        }),
      )
      .catch((err: unknown) => {
        if (stateVersion === version && highlighterPromise === created) {
          highlighterPromise = null;
        }
        throw err;
      });
    highlighterPromise = created;
  }
  return highlighterPromise;
}

async function ensureThemeLoaded(
  highlighter: HighlighterCore,
  theme: ShikiThemeMode,
  version: number,
): Promise<void> {
  if (loadedThemes.has(theme)) return;

  const inflight = loadingThemePromises.get(theme);
  if (inflight) return inflight;

  const task = highlighter
    .loadTheme(SHIKI_THEME_LOADERS[theme])
    .then(() => {
      if (stateVersion === version) {
        loadedThemes.add(theme);
      }
    })
    .finally(() => {
      if (stateVersion === version) {
        loadingThemePromises.delete(theme);
      }
    });

  loadingThemePromises.set(theme, task);
  return task;
}

async function ensureLanguageLoaded(
  highlighter: HighlighterCore,
  lang: CuratedLanguage,
  version: number,
): Promise<boolean> {
  if (loadedLangs.has(lang)) return true;
  if (failedLangs.has(lang)) return false;

  const inflight = loadingLangPromises.get(lang);
  if (inflight) return inflight;

  const loader = CURATED_LANGUAGE_LOADERS[lang];
  const task = highlighter
    .loadLanguage(loader)
    .then(() => {
      if (stateVersion === version) {
        loadedLangs.add(lang);
      }
      return true;
    })
    .catch(() => {
      if (stateVersion === version) {
        failedLangs.add(lang);
      }
      return false;
    })
    .finally(() => {
      if (stateVersion === version) {
        loadingLangPromises.delete(lang);
      }
    });

  loadingLangPromises.set(lang, task);
  return task;
}

/**
 * 懒加载 Shiki Core（纯 JS 正则引擎 + 精选语言按需加载）并将代码片段高亮为 HTML（`github-light-default` / `github-dark-default`）。
 * - 仅按需懒加载当前请求使用的主题与精选语言，避免引入 200+ 全量语法与 Oniguruma WASM；
 * - 内置 LRU 缓存（200 条）避免流式及切换主题重复着色；
 * - 未收录语言、纯文本或超大代码块安全回退返回 `null`（由调用方渲染转义后的纯文本）。
 */
export async function highlightCodeToHtml(
  code: string,
  lang: string,
  theme: ShikiThemeMode,
): Promise<string | null> {
  if (!code || code.length > MAX_HIGHLIGHT_CHARS) return null;

  const normalizedLang = resolveCuratedLanguage(lang);
  if (!normalizedLang || failedLangs.has(normalizedLang)) {
    return null;
  }

  const cacheKey = getCacheKey(code, normalizedLang, theme);
  const cached = readLruCache(cacheKey);
  if (cached !== null) return cached;

  const version = stateVersion;
  try {
    const highlighter = await getHighlighterSingleton(version);
    const [, langOk] = await Promise.all([
      ensureThemeLoaded(highlighter, theme, version),
      ensureLanguageLoaded(highlighter, normalizedLang, version),
    ]);
    if (!langOk) return null;

    const html = highlighter.codeToHtml(code, {
      lang: normalizedLang,
      theme: SHIKI_THEMES[theme],
    });
    if (stateVersion === version) {
      writeLruCache(cacheKey, html);
    }
    return html;
  } catch {
    return null;
  }
}

/** 仅供单元测试重置 Shiki 高亮器缓存与状态。 */
export function resetShikiHighlighterForTest(): void {
  const prev = highlighterPromise;
  stateVersion += 1;
  highlighterPromise = null;
  loadedThemes.clear();
  loadingThemePromises.clear();
  loadedLangs.clear();
  loadingLangPromises.clear();
  failedLangs.clear();
  highlightCache.clear();
  if (prev) {
    void prev.then((instance) => instance.dispose()).catch(() => {});
  }
}
