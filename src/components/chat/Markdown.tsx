import { createContext, useContext } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';

import { openExternalUrl } from '@/lib/external-links';
import { cn } from '@/lib/utils';

import { CodeBlock, InlineCode } from './CodeBlock';

interface Props {
  className?: string;
  children: string;
}

/**
 * 标记当前 `<code>` 是否处于 Markdown `<pre>` 围栏代码块内，
 * 避免未标注语言的三反引号代码块（无 `language-*` className）坍塌为行内 `<InlineCode>`。
 */
const InsidePreContext = createContext(false);

function extractRawCodeString(children: React.ReactNode): string {
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) {
    return children.map((part) => (part == null ? '' : String(part))).join('');
  }
  return String(children ?? '');
}

function MarkdownCode({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement> & { children?: React.ReactNode }) {
  const insidePre = useContext(InsidePreContext);
  const rawText = extractRawCodeString(children);
  const isBlock = insidePre || Boolean(className) || rawText.includes('\n');

  if (isBlock) {
    return <CodeBlock className={className}>{children}</CodeBlock>;
  }

  return (
    <InlineCode className={className} {...props}>
      {children}
    </InlineCode>
  );
}

const components: Components = {
  code({ className, children, ...props }) {
    return (
      <MarkdownCode className={className} {...props}>
        {children}
      </MarkdownCode>
    );
  },
  pre({ children }) {
    return (
      <InsidePreContext.Provider value={true}>
        {children}
      </InsidePreContext.Provider>
    );
  },
  a({ href, children, onClick, ...props }) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        onClick={(event) => {
          onClick?.(event);
          if (event.defaultPrevented || !href) return;
          if (href.startsWith('#')) return;
          event.preventDefault();
          void openExternalUrl(href);
        }}
        {...props}
      >
        {children}
      </a>
    );
  },
};

/** v1.3: plugin 数组提到模块作用域，避免每次 render 新建数组触发 react-markdown 重渲 */
const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [rehypeKatex];

/**
 * 统一 Markdown 渲染：GFM + Math + Shiki/Mermaid 代码块 + 外链安全路由
 */
export function Markdown({ className, children }: Props) {
  return (
    <div
      className={cn(
        'claw-markdown min-w-0 max-w-full break-words [overflow-wrap:anywhere]',
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={components}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
