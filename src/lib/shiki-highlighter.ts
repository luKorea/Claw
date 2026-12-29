import type { BundledLanguage, Highlighter } from 'shiki';

const SHIKI_THEMES = {
  light: 'github-light-default',
  dark: 'github-dark-default',
} as const;

const MAX_HIGHLIGHT_CHARS = 200_000;
const LRU_CACHE_LIMIT = 200;

const LANG_ALIASES: Readonly<Record<string, string>> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  py: 'python',
  rs: 'rust',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  md: 'markdown',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  'c#': 'csharp',
  cs: 'csharp',
  dockerfile: 'docker',
  rb: 'ruby',
  kt: 'kotlin',
  golang: 'go',
  jsonc: 'jsonc',
  json5: 'json',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  ps1: 'powershell',
  objc: 'objective-c',
};

const PLAIN_TEXT_LANGS = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'none', 'raw']);

let highlighterPromise: Promise<Highlighter> | null = null;
const loadedLangs = new Set<string>();
const loadingLangPromises = new Map<string, Promise<boolean>>();
const unsupportedLangs = new Set<string>();
const highlightCache = new Map<string, string>();

function normalizeLanguage(rawLang: string): string {
  const cleaned = rawLang.trim().toLowerCase().replace(/^language-/, '');
  if (!cleaned) return '';
  return LANG_ALIASES[cleaned] ?? cleaned;
}

function getCacheKey(code: string, lang: string, theme: 'light' | 'dark'): string {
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

async function getHighlighterSingleton(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = import('shiki')
      .then(({ createHighlighter }) =>
        createHighlighter({
          themes: [SHIKI_THEMES.light, SHIKI_THEMES.dark],
          langs: [],
        }),
      )
      .catch((err) => {
        highlighterPromise = null;
        throw err;
      });
  }
  return highlighterPromise;
}

async function ensureLanguageLoaded(highlighter: Highlighter, lang: string): Promise<boolean> {
  if (loadedLangs.has(lang)) return true;
  if (unsupportedLangs.has(lang)) return false;

  const inflight = loadingLangPromises.get(lang);
  if (inflight) return inflight;

  const task = highlighter
    .loadLanguage(lang as BundledLanguage)
    .then(() => {
      loadedLangs.add(lang);
      return true;
    })
    .catch(() => {
      unsupportedLangs.add(lang);
      return false;
    })
    .finally(() => {
      loadingLangPromises.delete(lang);
    });

  loadingLangPromises.set(lang, task);
  return task;
}

/**
 * 懒加载 Shiki 单例并将代码片段高亮为 HTML（`github-light-default` / `github-dark-default`）。
 * - 内置 LRU 缓存（200 条）避免流式及切换主题重复着色；
 * - 未知语言、纯文本或超大代码块安全回退返回 `null`。
 */
export async function highlightCodeToHtml(
  code: string,
  lang: string,
  theme: 'light' | 'dark',
): Promise<string | null> {
  if (!code || code.length > MAX_HIGHLIGHT_CHARS) return null;

  const normalizedLang = normalizeLanguage(lang);
  if (PLAIN_TEXT_LANGS.has(normalizedLang) || unsupportedLangs.has(normalizedLang)) {
    return null;
  }

  const cacheKey = getCacheKey(code, normalizedLang, theme);
  const cached = readLruCache(cacheKey);
  if (cached !== null) return cached;

  try {
    const highlighter = await getHighlighterSingleton();
    const ok = await ensureLanguageLoaded(highlighter, normalizedLang);
    if (!ok) return null;

    const html = highlighter.codeToHtml(code, {
      lang: normalizedLang,
      theme: SHIKI_THEMES[theme],
    });
    writeLruCache(cacheKey, html);
    return html;
  } catch {
    return null;
  }
}

/** 仅供单元测试重置 Shiki 高亮器缓存与状态。 */
export function resetShikiHighlighterForTest(): void {
  highlighterPromise = null;
  loadedLangs.clear();
  loadingLangPromises.clear();
  unsupportedLangs.clear();
  highlightCache.clear();
}
