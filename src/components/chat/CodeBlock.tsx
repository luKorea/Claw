import { useEffect, useRef, useState } from 'react';
import { CheckIcon, Code2Icon, CopyIcon, GitForkIcon } from 'lucide-react';

import { sanitizeSvgElement } from '@/components/canvas/canvas-utils';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const LANG_RE = /language-([\w-]+)/;

let mermaidRenderCounter = 0;

const LIGHT_MERMAID_THEME_VARS = {
  background: 'transparent',
  mainBkg: '#ffffff',
  nodeBorder: '#d4d4d4',
  nodeTextColor: '#1f1f1f',
  primaryColor: '#ffffff',
  primaryTextColor: '#1f1f1f',
  primaryBorderColor: '#d4d4d4',
  secondaryColor: '#f5f5f5',
  tertiaryColor: '#fafafa',
  lineColor: '#737373',
  textColor: '#1f1f1f',
  actorBkg: '#ffffff',
  actorBorder: '#d4d4d4',
  actorTextColor: '#1f1f1f',
  signalColor: '#525252',
  signalTextColor: '#1f1f1f',
  noteBkgColor: '#f5f5f5',
  noteBorderColor: '#d4d4d4',
  noteTextColor: '#262626',
  edgeLabelBackground: '#f7f7f7',
  clusterBkg: '#f7f7f7',
  clusterBorder: '#e5e5e5',
} as const;

const DARK_MERMAID_THEME_VARS = {
  background: 'transparent',
  mainBkg: '#262626',
  nodeBorder: '#525252',
  nodeTextColor: '#f5f5f5',
  primaryColor: '#262626',
  primaryTextColor: '#f5f5f5',
  primaryBorderColor: '#525252',
  secondaryColor: '#1f1f1f',
  tertiaryColor: '#1c1c1c',
  lineColor: '#a3a3a3',
  textColor: '#f5f5f5',
  actorBkg: '#262626',
  actorBorder: '#525252',
  actorTextColor: '#f5f5f5',
  signalColor: '#d4d4d4',
  signalTextColor: '#f5f5f5',
  noteBkgColor: '#1f1f1f',
  noteBorderColor: '#525252',
  noteTextColor: '#e5e5e5',
  edgeLabelBackground: '#1f1f1f',
  clusterBkg: '#1c1c1c',
  clusterBorder: '#404040',
} as const;

type MermaidViewMode = 'diagram' | 'source';

interface RenderedDiagram {
  cacheKey: string;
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

/** 净化 Mermaid 输出 SVG，并拦截 Mermaid 内置错误占位图以触发温和源码降级。 */
function sanitizeMermaidSvg(svgMarkup: string): SVGElement | null {
  const cleanSvg = sanitizeSvgElement(svgMarkup);
  if (!cleanSvg) return null;

  if (
    cleanSvg.getAttribute('aria-roledescription') === 'error' ||
    cleanSvg.querySelector('.error-icon')
  ) {
    return null;
  }

  const allElements = [cleanSvg, ...Array.from(cleanSvg.querySelectorAll('*'))];
  for (const el of allElements) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name === 'href' || name === 'xlink:href') {
        const val = attr.value.trim().toLowerCase();
        if (val.startsWith('vbscript:') || val.startsWith('data:text/html')) {
          el.removeAttribute(attr.name);
        }
      }
    }
  }

  return cleanSvg;
}

/**
 * 聊天消息内联代码围栏渲染组件。
 *
 * - 普通代码块采用纯中性炭黑石墨表面，避免蓝灰偏色；
 * - `language-mermaid` 代码块懒加载 Mermaid 渲染内联 SVG 图表，支持「图表 / 源码」切换、
 *   Light/Dark 主题自动跟随与流式/JSDOM 无痛源码降级。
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

  return (
    <div
      data-language={lang}
      className="group/code border-border/80 relative my-3 w-full max-w-full min-w-0 overflow-hidden rounded-lg border bg-[#181818] dark:bg-[#141414]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-white/8 px-3 py-1.5 text-xs text-neutral-400">
        <span className="truncate font-mono">{lang}</span>
        <CopyButton text={text} tone="dark" />
      </div>
      <pre className="m-0 w-full max-w-full overflow-x-auto p-3 text-sm leading-relaxed text-neutral-100">
        <code className={`language-${lang}`}>{text}</code>
      </pre>
    </div>
  );
}

function MermaidCodeBlock({ lang, text }: { lang: string; text: string }) {
  const isDark = useIsDarkDocumentTheme();
  const [viewMode, setViewMode] = useState<MermaidViewMode>('diagram');
  const [rendered, setRendered] = useState<RenderedDiagram | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const trimmedText = text.trim();
  const canRenderDiagram = trimmedText.length > 0 && supportsSvgBBox();
  const renderKey = `${isDark ? 'dark' : 'light'}::${trimmedText}`;
  const hasMatchingDiagram = rendered !== null && rendered.cacheKey === renderKey;

  useEffect(() => {
    if (viewMode !== 'diagram' || !canRenderDiagram || hasMatchingDiagram) {
      return;
    }

    let cancelled = false;
    mermaidRenderCounter += 1;
    const renderId = `claw_chat_mermaid_${mermaidRenderCounter}`;

    const renderDiagram = async () => {
      try {
        const mermaidMod = await import('mermaid');
        const mermaid = mermaidMod.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: isDark ? 'dark' : 'default',
          suppressErrorRendering: true,
          themeVariables: isDark ? DARK_MERMAID_THEME_VARS : LIGHT_MERMAID_THEME_VARS,
        });

        const { svg } = await mermaid.render(renderId, trimmedText);
        if (cancelled) return;

        if (!sanitizeMermaidSvg(svg)) {
          setRendered(null);
          return;
        }

        setRendered({ cacheKey: renderKey, svg });
      } catch {
        if (cancelled) return;
        // 流式输出不完整语法或环境缺少 SVG 能力时静默降级为格式化源码，不渲染红色错误横幅
        setRendered(null);
      } finally {
        if (typeof document !== 'undefined') {
          document.getElementById(`d${renderId}`)?.remove();
        }
      }
    };

    void renderDiagram();

    return () => {
      cancelled = true;
    };
  }, [viewMode, canRenderDiagram, hasMatchingDiagram, isDark, trimmedText, renderKey]);

  const showDiagram = viewMode === 'diagram' && canRenderDiagram && rendered !== null;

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

  return (
    <div
      data-testid="mermaid-code-block"
      data-language={lang}
      className="group/code border-border/80 bg-card relative my-3 w-full max-w-full min-w-0 overflow-hidden rounded-lg border dark:bg-[#141414]"
    >
      <div className="border-border/80 bg-surface-subtle text-muted-foreground flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs dark:border-white/8 dark:bg-[#141414] dark:text-neutral-400">
        <span className="truncate font-mono">{lang}</span>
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
          <CopyButton text={text} tone="adaptive" />
        </div>
      </div>

      {showDiagram ? (
        <div
          key="diagram"
          data-testid="mermaid-diagram-view"
          className="claw-panel-enter bg-surface-subtle/60 w-full max-w-full min-w-0 overflow-x-auto p-4 dark:bg-[#1a1a1a]"
        >
          <div
            ref={containerRef}
            data-testid="mermaid-svg-host"
            className="mx-auto flex w-full min-w-0 items-center justify-center [&>svg]:block [&>svg]:h-auto [&>svg]:max-w-full"
          />
        </div>
      ) : (
        <div key="source" className="claw-panel-enter w-full max-w-full min-w-0 overflow-hidden bg-[#181818] dark:bg-[#141414]">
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
      {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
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
