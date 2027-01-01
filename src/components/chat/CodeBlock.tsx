import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircleIcon,
  CheckIcon,
  Code2Icon,
  CopyIcon,
  DownloadIcon,
  GitForkIcon,
  RefreshCwIcon,
  WrapTextIcon,
} from 'lucide-react';

import {
  buildSafeShikiLineFragments,
  DARK_MERMAID_THEME_VARS,
  enqueueMermaidRender,
  LIGHT_MERMAID_THEME_VARS,
  sanitizeMermaidSvg,
} from '@/components/canvas/code-render-utils';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { saveTextFileWithDialog } from '@/lib/file-export';
import { highlightCodeToHtml } from '@/lib/shiki-highlighter';
import { cn } from '@/lib/utils';

const LANG_RE = /language-([\w+-]+)/;
const MERMAID_DEBOUNCE_MS = 300;

let mermaidRenderCounter = 0;

type MermaidViewMode = 'diagram' | 'source';

interface RenderedDiagram {
  cacheKey: string;
  theme: 'light' | 'dark';
  source: string;
  svg: string;
}

function extractCodeText(children: React.ReactNode): string {
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) {
    return children.map((part) => (part == null ? '' : String(part))).join('');
  }
  return String(children ?? '');
}

function readIsDarkDocument(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('dark');
}

function useIsDarkDocumentTheme(): boolean {
  const [isDark, setIsDark] = useState<boolean>(readIsDarkDocument);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return;
    }

    const root = document.documentElement;
    const sync = () => {
      const next = root.classList.contains('dark');
      setIsDark((prev) => (prev === next ? prev : next));
    };

    sync();

    const observer = new MutationObserver(sync);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ['class'],
    });

    return () => {
      observer.disconnect();
    };
  }, []);

  return isDark;
}

/** 检测宿主环境是否具备真实 SVG 几何测量能力（JSDOM 默认缺失 getBBox）。 */
function supportsSvgBBox(): boolean {
  if (typeof document === 'undefined' || typeof SVGElement === 'undefined') {
    return false;
  }
  const svgProto = SVGElement.prototype as SVGElement & { getBBox?: unknown };
  if (typeof svgProto.getBBox === 'function') {
    return true;
  }
  if (
    typeof SVGGraphicsElement !== 'undefined' &&
    typeof SVGGraphicsElement.prototype.getBBox === 'function'
  ) {
    return true;
  }
  const probe = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGElement & {
    getBBox?: unknown;
  };
  return typeof probe.getBBox === 'function';
}

/**
 * 聊天消息内联代码围栏渲染组件。
 *
 * - 普通代码块接入懒加载 Shiki 语法高亮（随文档主题自动切换 `light` / `dark`），
 *   带语言/行数标签、自动换行开关与一键复制；
 * - `language-mermaid` 代码块走全局串行队列 + 300ms 防抖 + `theme: 'base'` 自定义中性主题，
 *   流式期间保留上一有效 SVG 避免闪回源码，支持加载态、错误诊断重试与导出 SVG。
 */
export function CodeBlock({
  className,
  children,
}: {
  className?: string;
  children?: React.ReactNode;
}) {
  const match = LANG_RE.exec(className ?? '');
  const lang = match?.[1] ?? 'text';
  const text = extractCodeText(children).replace(/\n$/, '');

  if (lang.toLowerCase() === 'mermaid') {
    return <MermaidCodeBlock lang={lang} text={text} />;
  }

  return <SyntaxHighlightedCodeBlock lang={lang} text={text} />;
}

function SyntaxHighlightedCodeBlock({
  lang,
  text,
}: {
  lang: string;
  text: string;
}) {
  const isDark = useIsDarkDocumentTheme();
  const [softWrap, setSoftWrap] = useState(false);
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(null);
  const highlightedHostRef = useRef<HTMLElement | null>(null);

  const lineCount = useMemo(
    () => (text.length === 0 ? 0 : text.replace(/\r\n/g, '\n').split('\n').length),
    [text],
  );

  const theme: 'light' | 'dark' = isDark ? 'dark' : 'light';

  useEffect(() => {
    let cancelled = false;
    if (!text) {
      setHighlightedHtml(null);
      return;
    }

    void highlightCodeToHtml(text, lang, theme)
      .then((html) => {
        if (!cancelled) {
          setHighlightedHtml(html);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHighlightedHtml(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [lang, text, theme]);

  useEffect(() => {
    const host = highlightedHostRef.current;
    if (!host || !highlightedHtml) return;
    const fragments = buildSafeShikiLineFragments(highlightedHtml, host.ownerDocument);
    if (!fragments || fragments.length === 0) return;

    const container = host.ownerDocument.createDocumentFragment();
    fragments.forEach((frag, idx) => {
      const lineEl = host.ownerDocument.createElement('span');
      lineEl.className = 'claw-shiki-line';
      lineEl.appendChild(frag);
      container.appendChild(lineEl);
      if (idx < fragments.length - 1) {
        container.appendChild(host.ownerDocument.createTextNode('\n'));
      }
    });
    host.replaceChildren(container);
  }, [highlightedHtml]);

  return (
    <div
      data-language={lang}
      className={cn(
        'group/code relative my-3 w-full max-w-full min-w-0 overflow-hidden rounded-xl border transition-colors',
        'border-border/85 bg-[#f8f8f8] text-[#1f2328]',
        'dark:border-white/10 dark:bg-[#141414] dark:text-neutral-100',
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/75 bg-surface-subtle/85 px-3 py-1.5 text-xs text-muted-foreground dark:border-white/8 dark:bg-[#1a1a1a] dark:text-neutral-400">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono font-medium text-foreground/85 dark:text-neutral-200">
            {lang}
          </span>
          {lineCount > 0 && (
            <span className="tabular-nums shrink-0 font-mono text-[10.5px] text-muted-foreground/80">
              {lineCount} 行
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label={softWrap ? '关闭自动换行' : '开启自动换行'}
            aria-pressed={softWrap}
            title={softWrap ? '关闭自动换行' : '开启自动换行'}
            onClick={() => setSoftWrap((v) => !v)}
            className={cn(
              'claw-press inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors',
              softWrap
                ? 'bg-primary/12 text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground dark:text-neutral-400 dark:hover:bg-white/10 dark:hover:text-neutral-100',
            )}
          >
            <WrapTextIcon className="size-3" />
            <span className="hidden sm:inline">换行</span>
          </button>
          <CopyButton text={text} tone="adaptive" />
        </div>
      </div>

      <pre className="m-0 w-full max-w-full overflow-x-auto p-3.5 text-[13px] leading-relaxed">
        {highlightedHtml ? (
          <code
            ref={highlightedHostRef}
            data-testid="shiki-code-content"
            data-wrap={softWrap ? 'true' : 'false'}
            className={cn(`language-${lang}`, 'claw-shiki-code')}
          />
        ) : (
          <code
            data-wrap={softWrap ? 'true' : 'false'}
            className={cn(
              `language-${lang}`,
              'claw-shiki-code',
              softWrap
                ? 'whitespace-pre-wrap break-words [overflow-wrap:anywhere]'
                : 'whitespace-pre',
            )}
          >
            {text}
          </code>
        )}
      </pre>
    </div>
  );
}

function MermaidCodeBlock({ lang, text }: { lang: string; text: string }) {
  const isDark = useIsDarkDocumentTheme();
  const [viewMode, setViewMode] = useState<MermaidViewMode>('diagram');
  const [rendered, setRendered] = useState<RenderedDiagram | null>(null);
  const [rendering, setRendering] = useState<boolean>(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [exported, setExported] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const currentTheme: 'light' | 'dark' = isDark ? 'dark' : 'light';
  const trimmedText = text.trim();
  const canRenderDiagram = trimmedText.length > 0 && supportsSvgBBox();
  const renderKey = `${currentTheme}::${trimmedText}`;
  const hasMatchingDiagram = rendered !== null && rendered.cacheKey === renderKey;
  const isThemeMismatch = rendered !== null && rendered.theme !== currentTheme;
  const isPureThemeSwitch =
    isThemeMismatch && rendered.source === trimmedText;

  useEffect(() => {
    if (!exported) return;
    const t = window.setTimeout(() => setExported(false), 1600);
    return () => window.clearTimeout(t);
  }, [exported]);

  useEffect(() => {
    if (viewMode !== 'diagram' || !canRenderDiagram) {
      setRendering(false);
      return;
    }
    if (hasMatchingDiagram && !renderError) {
      setRendering(false);
      return;
    }

    let cancelled = false;
    setRendering(true);

    const runRender = () => {
      void enqueueMermaidRender(async () => {
        if (cancelled) return;
        mermaidRenderCounter += 1;
        const renderId = `claw_chat_mermaid_${mermaidRenderCounter}`;
        try {
          const mermaidMod = await import('mermaid');
          const mermaid = mermaidMod.default;
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            theme: 'base',
            suppressErrorRendering: true,
            themeVariables: isDark ? DARK_MERMAID_THEME_VARS : LIGHT_MERMAID_THEME_VARS,
          });

          const { svg } = await mermaid.render(renderId, trimmedText);
          if (cancelled) return;

          if (!sanitizeMermaidSvg(svg)) {
            setRenderError('Mermaid 语法暂不完整或存在解析错误');
            setRendering(false);
            return;
          }

          setRenderError(null);
          setRendered({
            cacheKey: renderKey,
            theme: currentTheme,
            source: trimmedText,
            svg,
          });
          setRendering(false);
        } catch (err) {
          if (cancelled) return;
          const msg = err instanceof Error ? err.message : String(err);
          setRenderError(msg || 'Mermaid 图表渲染失败');
          setRendering(false);
        } finally {
          if (typeof document !== 'undefined') {
            document.getElementById(`d${renderId}`)?.remove();
          }
        }
      });
    };

    // 纯明暗主题切换立即 0ms 重绘，避免旧主题深/浅色 SVG 停留在新主题底板上闪烁；
    // 仅文本流式更新或首次挂载走 300ms 防抖。
    if (isPureThemeSwitch) {
      runRender();
      return () => {
        cancelled = true;
      };
    }

    const debounceTimer = window.setTimeout(runRender, MERMAID_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(debounceTimer);
    };
  }, [
    viewMode,
    canRenderDiagram,
    hasMatchingDiagram,
    isDark,
    currentTheme,
    isPureThemeSwitch,
    trimmedText,
    renderKey,
    retryToken,
    renderError,
  ]);

  const showDiagram = viewMode === 'diagram' && canRenderDiagram && rendered !== null;
  const showErrorCard =
    viewMode === 'diagram' && canRenderDiagram && rendered === null && Boolean(renderError);
  const showInitialLoading =
    viewMode === 'diagram' && canRenderDiagram && rendered === null && !renderError;

  useEffect(() => {
    if (!showDiagram || !rendered) return;
    const container = containerRef.current;
    if (!container) return;

    const cleanSvg = sanitizeMermaidSvg(rendered.svg);
    if (!cleanSvg) {
      container.replaceChildren();
      return;
    }

    const imported = document.importNode(cleanSvg, true);
    const prevStyle = imported.getAttribute('style');
    imported.setAttribute('style', `${prevStyle ? `${prevStyle};` : ''}height:auto;`);
    container.replaceChildren(imported);
  }, [showDiagram, rendered]);

  const handleExportSvg = async () => {
    if (!rendered?.svg) return;
    const saved = await saveTextFileWithDialog({
      defaultPath: 'mermaid-diagram.svg',
      content: rendered.svg,
      filters: [{ name: 'SVG Image', extensions: ['svg'] }],
    });
    if (saved) {
      setExported(true);
    }
  };

  const handleRetry = () => {
    setRenderError(null);
    setRetryToken((n) => n + 1);
  };

  return (
    <div
      data-testid="mermaid-code-block"
      data-language={lang}
      className="group/code border-border/80 bg-card relative my-3 w-full max-w-full min-w-0 overflow-hidden rounded-xl border dark:border-white/10 dark:bg-[#141414]"
    >
      <div className="border-border/80 bg-surface-subtle text-muted-foreground flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs dark:border-white/8 dark:bg-[#1a1a1a] dark:text-neutral-400">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono font-medium text-foreground/85 dark:text-neutral-200">
            {lang}
          </span>
          {rendering && rendered !== null && viewMode === 'diagram' && (
            <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-muted-foreground">
              <Spinner size="sm" className="size-2.5" />
              更新中…
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div
            role="group"
            aria-label="Mermaid 视图切换"
            className="border-border/70 bg-muted/70 relative inline-grid grid-cols-2 items-center rounded-md border p-0.5 dark:border-white/10 dark:bg-white/6"
          >
            <span
              aria-hidden="true"
              className={cn(
                'pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded bg-background shadow-2xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] dark:bg-white/14',
                viewMode === 'source' ? 'translate-x-full' : 'translate-x-0',
              )}
            />
            <button
              type="button"
              aria-pressed={viewMode === 'diagram'}
              onClick={() => setViewMode('diagram')}
              className={cn(
                'claw-press relative z-10 inline-flex cursor-pointer items-center justify-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors duration-180',
                viewMode === 'diagram'
                  ? 'text-foreground dark:text-neutral-100'
                  : 'text-muted-foreground hover:text-foreground dark:text-neutral-400 dark:hover:text-neutral-200',
              )}
            >
              <GitForkIcon className="size-3" aria-hidden="true" />
              <span>图表</span>
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'source'}
              onClick={() => setViewMode('source')}
              className={cn(
                'claw-press relative z-10 inline-flex cursor-pointer items-center justify-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors duration-180',
                viewMode === 'source'
                  ? 'text-foreground dark:text-neutral-100'
                  : 'text-muted-foreground hover:text-foreground dark:text-neutral-400 dark:hover:text-neutral-200',
              )}
            >
              <Code2Icon className="size-3" aria-hidden="true" />
              <span>源码</span>
            </button>
          </div>

          {rendered !== null && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-6 text-muted-foreground hover:bg-muted hover:text-foreground dark:text-neutral-400 dark:hover:bg-white/10 dark:hover:text-neutral-100"
              onClick={() => void handleExportSvg()}
              aria-label={exported ? '已导出 SVG' : '导出 SVG'}
              title="导出 SVG"
            >
              {exported ? (
                <CheckIcon className="size-3.5 text-emerald-500" />
              ) : (
                <DownloadIcon className="size-3.5" />
              )}
            </Button>
          )}

          <CopyButton text={text} tone="adaptive" />
        </div>
      </div>

      {showDiagram ? (
        <div
          key="diagram"
          data-testid="mermaid-diagram-view"
          className="claw-panel-enter bg-surface-subtle/60 w-full max-w-full min-w-0 overflow-x-auto p-4 dark:bg-[#1a1a1a]"
        >
          {renderError && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
              <span>最新内容存在语法错误，已保留上一帧有效图表</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleRetry}
                  className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-medium hover:bg-amber-500/15"
                >
                  <RefreshCwIcon className="size-3" />
                  重试
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('source')}
                  className="cursor-pointer rounded px-1.5 py-0.5 font-medium hover:bg-amber-500/15"
                >
                  查看源码
                </button>
              </div>
            </div>
          )}
          <div className="relative mx-auto w-full min-w-0">
            {isThemeMismatch && (
              <div
                data-testid="mermaid-theme-switching"
                className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-1.5 text-xs text-muted-foreground"
              >
                <Spinner size="sm" />
                <span>适配主题中…</span>
              </div>
            )}
            <div
              ref={containerRef}
              data-testid="mermaid-svg-host"
              className={cn(
                'mx-auto flex w-full min-w-0 items-center justify-center transition-opacity duration-150 [&>svg]:block [&>svg]:h-auto [&>svg]:max-w-full',
                isThemeMismatch ? 'opacity-0' : 'opacity-100',
              )}
            />
          </div>
        </div>
      ) : showInitialLoading ? (
        <div
          key="loading"
          data-testid="mermaid-loading-view"
          className="flex items-center justify-center gap-2 bg-surface-subtle/50 px-4 py-8 text-xs text-muted-foreground dark:bg-[#1a1a1a]"
        >
          <Spinner size="sm" />
          <span>正在渲染 Mermaid 图表…</span>
        </div>
      ) : showErrorCard ? (
        <div
          key="error"
          data-testid="mermaid-error-card"
          className="claw-panel-enter space-y-2.5 bg-surface-subtle/60 p-3.5 dark:bg-[#1a1a1a]"
        >
          <div className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="min-w-0 space-y-0.5">
                <div className="font-medium">Mermaid 图表渲染失败</div>
                <p className="font-mono text-[11px] break-words opacity-85">
                  {renderError}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 gap-1 px-2 text-[11px]"
                onClick={handleRetry}
              >
                <RefreshCwIcon className="size-3" />
                重试
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px]"
                onClick={() => setViewMode('source')}
              >
                查看源码
              </Button>
            </div>
          </div>
          <pre
            data-testid="mermaid-source-view"
            className="m-0 w-full max-w-full overflow-x-auto rounded-lg bg-[#181818] p-3 text-xs leading-relaxed text-neutral-100 dark:bg-[#121212]"
          >
            <code className={`language-${lang}`}>{text}</code>
          </pre>
        </div>
      ) : (
        <div
          key="source"
          className="claw-panel-enter w-full max-w-full min-w-0 overflow-hidden bg-[#181818] dark:bg-[#141414]"
        >
          <pre
            data-testid="mermaid-source-view"
            className="m-0 w-full max-w-full overflow-x-auto p-3 text-sm leading-relaxed text-neutral-100"
          >
            <code className={`language-${lang}`}>{text}</code>
          </pre>
        </div>
      )}
    </div>
  );
}

function CopyButton({ text, tone }: { text: string; tone: 'dark' | 'adaptive' }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className={cn(
        'size-6',
        tone === 'dark'
          ? 'text-neutral-400 hover:bg-white/10 hover:text-neutral-100'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground dark:text-neutral-400 dark:hover:bg-white/10 dark:hover:text-neutral-100',
      )}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
        } catch {
          // ignore
        }
      }}
      aria-label={copied ? '已复制代码' : '复制代码'}
      title="复制代码"
    >
      {copied ? (
        <CheckIcon className="size-3.5 text-emerald-500" />
      ) : (
        <CopyIcon className="size-3.5" />
      )}
    </Button>
  );
}

/** 行内代码片段样式组件。 */
export function InlineCode({ className, children, ...props }: React.HTMLAttributes<HTMLElement>) {
  return (
    <code
      className={cn(
        'bg-muted relative rounded px-[0.3rem] py-[0.15rem] font-mono text-[0.85em]',
        className,
      )}
      {...props}
    >
      {children}
    </code>
  );
}
