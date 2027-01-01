/**
 * 代码高亮与 Mermaid 渲染安全辅助函数
 *
 * 与 Workbench Canvas 其它重型工具（Diff 解析、HTML/React 沙箱模板构建等）解耦，
 * 使主入口 `CodeBlock` 不把整个 `canvas-utils.ts` 拖入首屏分包。
 */

/** 净化 Mermaid 生成的 SVG DOM 节点（使用 HTML5 SVG 命名空间解析，移除潜在脚本与事件处理器）。 */
export function sanitizeSvgElement(svgMarkup: string): SVGElement | null {
  if (typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(svgMarkup, 'text/html');
  const svg = doc.querySelector('svg');
  if (!svg) return null;

  svg.querySelectorAll('script, iframe, object, embed').forEach((node) => node.remove());
  const allElements = [svg, ...Array.from(svg.querySelectorAll('*'))];
  for (const el of allElements) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith('on') || val.startsWith('javascript:')) {
        el.removeAttribute(attr.name);
      } else if (
        (name === 'href' || name === 'xlink:href') &&
        (val.startsWith('vbscript:') || val.startsWith('data:text/html'))
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }
  return svg;
}

/** 净化 Mermaid 输出 SVG，并拦截 Mermaid 内置错误占位图。 */
export function sanitizeMermaidSvg(svgMarkup: string): SVGElement | null {
  const cleanSvg = sanitizeSvgElement(svgMarkup);
  if (!cleanSvg) return null;

  if (
    cleanSvg.getAttribute('aria-roledescription') === 'error' ||
    cleanSvg.querySelector('.error-icon')
  ) {
    return null;
  }

  return cleanSvg;
}

export const LIGHT_MERMAID_THEME_VARS = {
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

export const DARK_MERMAID_THEME_VARS = {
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

/**
 * 全局 Mermaid 串行渲染队列：
 * Mermaid 的全局单例 `initialize` + `render` 在并发流式渲染或多图同时挂载时会互相覆盖配置与临时 DOM，
 * 通过单一 Promise 链串行化所有调用并隔离单次异常，避免互相污染。
 */
let mermaidSerialTail: Promise<unknown> = Promise.resolve();

export function enqueueMermaidRender<T>(task: () => Promise<T>): Promise<T> {
  const next = mermaidSerialTail.then(task, task);
  mermaidSerialTail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

const SAFE_STYLE_PROP_RE = /^(color|font-style|font-weight|text-decoration|--shiki-[a-z-]+)$/i;

function sanitizeInlineStyle(rawStyle: string): string {
  const safeDecls: string[] = [];
  for (const part of rawStyle.split(';')) {
    const colonIdx = part.indexOf(':');
    if (colonIdx <= 0) continue;
    const prop = part.slice(0, colonIdx).trim();
    const val = part.slice(colonIdx + 1).trim();
    if (!SAFE_STYLE_PROP_RE.test(prop)) continue;
    if (/url\s*\(|expression\s*\(|javascript:/i.test(val)) continue;
    safeDecls.push(`${prop}:${val}`);
  }
  return safeDecls.join(';');
}

function cloneSafeShikiNode(node: Node, targetDoc: Document): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return targetDoc.createTextNode(node.textContent ?? '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (tag === 'br') {
    return targetDoc.createElement('br');
  }
  if (tag !== 'span') {
    const frag = targetDoc.createDocumentFragment();
    for (const child of Array.from(el.childNodes)) {
      const cloned = cloneSafeShikiNode(child, targetDoc);
      if (cloned) frag.appendChild(cloned);
    }
    return frag;
  }
  const span = targetDoc.createElement('span');
  const styleAttr = el.getAttribute('style');
  if (styleAttr) {
    const cleanStyle = sanitizeInlineStyle(styleAttr);
    if (cleanStyle) span.setAttribute('style', cleanStyle);
  }
  for (const child of Array.from(el.childNodes)) {
    const cloned = cloneSafeShikiNode(child, targetDoc);
    if (cloned) span.appendChild(cloned);
  }
  return span;
}

/**
 * 将 Shiki 生成的 HTML 经由 DOMParser 白名单净化为按行组织的 DOM 片段数组，
 * 避免使用 `dangerouslySetInnerHTML`，并支持代码区与带行号预览区复用。
 */
export function buildSafeShikiLineFragments(
  shikiHtml: string,
  targetDoc: Document = document,
): DocumentFragment[] | null {
  if (typeof DOMParser === 'undefined' || !shikiHtml) return null;
  const parsed = new DOMParser().parseFromString(shikiHtml, 'text/html');
  const codeEl = parsed.querySelector('pre code') ?? parsed.querySelector('code');
  if (!codeEl) return null;

  const lineSpans = Array.from(codeEl.querySelectorAll(':scope > span.line'));
  if (lineSpans.length > 0) {
    return lineSpans.map((lineSpan) => {
      const frag = targetDoc.createDocumentFragment();
      for (const child of Array.from(lineSpan.childNodes)) {
        const cloned = cloneSafeShikiNode(child, targetDoc);
        if (cloned) frag.appendChild(cloned);
      }
      return frag;
    });
  }

  const single = targetDoc.createDocumentFragment();
  for (const child of Array.from(codeEl.childNodes)) {
    const cloned = cloneSafeShikiNode(child, targetDoc);
    if (cloned) single.appendChild(cloned);
  }
  return [single];
}
