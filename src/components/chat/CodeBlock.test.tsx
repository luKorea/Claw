import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockInitialize,
  mockRender,
  mockHighlightCodeToHtml,
  mockSaveTextFileWithDialog,
  mockOpenExternalUrl,
} = vi.hoisted(() => ({
  mockInitialize: vi.fn(),
  mockRender: vi.fn(),
  mockHighlightCodeToHtml: vi.fn(),
  mockSaveTextFileWithDialog: vi.fn(),
  mockOpenExternalUrl: vi.fn(),
}));

vi.mock('mermaid', () => ({
  default: {
    initialize: mockInitialize,
    render: mockRender,
  },
}));

vi.mock('@/lib/shiki-highlighter', () => ({
  highlightCodeToHtml: mockHighlightCodeToHtml,
}));

vi.mock('@/lib/file-export', () => ({
  saveTextFileWithDialog: mockSaveTextFileWithDialog,
}));

vi.mock('@/lib/external-links', () => ({
  openExternalUrl: mockOpenExternalUrl,
}));

import { CodeBlock, InlineCode } from '@/components/chat/CodeBlock';
import { Markdown } from '@/components/chat/Markdown';

const originalSvgGetBBox = (SVGElement.prototype as SVGElement & { getBBox?: unknown }).getBBox;

function enableSvgBBoxStub() {
  Object.defineProperty(SVGElement.prototype, 'getBBox', {
    configurable: true,
    writable: true,
    value: () => ({ x: 0, y: 0, width: 120, height: 48 }),
  });
}

function restoreSvgBBoxStub() {
  if (originalSvgGetBBox === undefined) {
    delete (SVGElement.prototype as SVGElement & { getBBox?: unknown }).getBBox;
  } else {
    Object.defineProperty(SVGElement.prototype, 'getBBox', {
      configurable: true,
      writable: true,
      value: originalSvgGetBBox,
    });
  }
}

describe('CodeBlock & Markdown', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.documentElement.classList.remove('dark');
    restoreSvgBBoxStub();
    mockHighlightCodeToHtml.mockResolvedValue(null);
    mockSaveTextFileWithDialog.mockResolvedValue(true);
    mockOpenExternalUrl.mockResolvedValue(undefined);
    mockRender.mockResolvedValue({
      svg: '<svg data-testid="chat-mermaid-svg" viewBox="0 0 240 80"><g><text>Claw Pipeline</text></g></svg>',
    });
  });

  afterEach(() => {
    cleanup();
    document.documentElement.classList.remove('dark');
    restoreSvgBBoxStub();
  });

  it('普通代码块渲染语言标签、行数、换行开关、Shiki 高亮并支持一键复制且不触发 Mermaid 加载', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    mockHighlightCodeToHtml.mockResolvedValueOnce(
      '<pre class="shiki"><code><span class="line"><span style="color:#cf222e">const</span><span> answer = 42;</span></span></code></pre>',
    );

    const { container } = render(
      <CodeBlock className="language-typescript">{'const answer = 42;\n'}</CodeBlock>,
    );

    expect(screen.getByText('typescript')).toBeInTheDocument();
    expect(screen.getByText('1 行')).toBeInTheDocument();
    expect(container.querySelector('code.language-typescript')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '图表' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '源码' })).not.toBeInTheDocument();

    await waitFor(() => {
      expect(mockHighlightCodeToHtml).toHaveBeenCalledWith(
        'const answer = 42;',
        'typescript',
        'light',
      );
      expect(screen.getByTestId('shiki-code-content')).toHaveTextContent(
        'const answer = 42;',
      );
    });

    const wrapBtn = screen.getByRole('button', { name: '开启自动换行' });
    fireEvent.click(wrapBtn);
    expect(screen.getByTestId('shiki-code-content')).toHaveAttribute('data-wrap', 'true');

    const copyBtn = screen.getByRole('button', { name: '复制代码' });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('const answer = 42;');
      expect(screen.getByRole('button', { name: '已复制代码' })).toBeInTheDocument();
    });
    expect(mockInitialize).not.toHaveBeenCalled();
    expect(mockRender).not.toHaveBeenCalled();
  });

  it('Markdown 无语言三反引号围栏代码块走 CodeBlock 而非坍塌为 InlineCode，且外链统一走 openExternalUrl', () => {
    const md = [
      '请执行以下命令：',
      '',
      '```',
      'line-1',
      'line-2',
      '```',
      '',
      '查看 [官方文档](https://docs.example.com/guide) 以及 `inline-cmd`。',
    ].join('\n');

    const { container } = render(<Markdown>{md}</Markdown>);

    const block = container.querySelector('[data-language="text"]');
    expect(block).not.toBeNull();
    expect(block).toHaveTextContent('line-1');
    expect(block).toHaveTextContent('line-2');
    expect(block).toHaveTextContent('2 行');

    // 行内代码仍保持 InlineCode
    expect(screen.getByText('inline-cmd').tagName).toBe('CODE');

    // 外链点击走 openExternalUrl
    fireEvent.click(screen.getByRole('link', { name: '官方文档' }));
    expect(mockOpenExternalUrl).toHaveBeenCalledWith('https://docs.example.com/guide');
  });

  it('InlineCode 保持行内代码样式与内容透传', () => {
    render(<InlineCode data-testid="inline-sample">pnpm test</InlineCode>);
    const el = screen.getByTestId('inline-sample');
    expect(el.tagName).toBe('CODE');
    expect(el).toHaveTextContent('pnpm test');
    expect(el).toHaveClass('font-mono');
  });

  it('JSDOM 缺少 SVG getBBox 时，Mermaid 块渲染「图表 / 源码」切换并温和降级为源码且无报错', () => {
    const diagramSource = 'flowchart LR\n  A[Start] --> B[End]\n';
    render(<CodeBlock className="language-mermaid">{diagramSource}</CodeBlock>);

    const diagramBtn = screen.getByRole('button', { name: '图表' });
    const sourceBtn = screen.getByRole('button', { name: '源码' });
    expect(diagramBtn).toHaveAttribute('aria-pressed', 'true');
    expect(sourceBtn).toHaveAttribute('aria-pressed', 'false');

    expect(screen.getByTestId('mermaid-source-view')).toHaveTextContent(
      'flowchart LR A[Start] --> B[End]',
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mockRender).not.toHaveBeenCalled();

    fireEvent.click(sourceBtn);
    expect(sourceBtn).toHaveAttribute('aria-pressed', 'true');
    expect(diagramBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('mermaid-source-view')).toHaveTextContent('A[Start] --> B[End]');

    fireEvent.click(diagramBtn);
    expect(diagramBtn).toHaveAttribute('aria-pressed', 'true');
  });

  it('具备 SVG getBBox 时采用 theme: base 渲染净化 SVG，支持导出 SVG、切换与暗色重渲', async () => {
    enableSvgBBoxStub();
    mockRender.mockResolvedValueOnce({
      svg: '<svg data-testid="chat-mermaid-svg" onclick="alert(1)"><script>window.pwn=1</script><g><text>Light Flow</text></g></svg>',
    });

    render(<CodeBlock className="language-mermaid">{'flowchart LR\n  A --> B\n'}</CodeBlock>);

    // 300ms 防抖期间展示加载态
    expect(screen.getByTestId('mermaid-loading-view')).toBeInTheDocument();

    await waitFor(
      () => {
        expect(screen.getByTestId('chat-mermaid-svg')).toBeInTheDocument();
      },
      { timeout: 1500 },
    );

    expect(mockInitialize).toHaveBeenCalledWith(
      expect.objectContaining({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'base',
        themeVariables: expect.objectContaining({ mainBkg: '#ffffff' }),
      }),
    );
    const svg = screen.getByTestId('chat-mermaid-svg');
    expect(svg.querySelector('script')).toBeNull();
    expect(svg.getAttribute('onclick')).toBeNull();
    expect(screen.getByTestId('mermaid-diagram-view')).toHaveClass('overflow-x-auto');

    // 支持导出 SVG
    fireEvent.click(screen.getByRole('button', { name: '导出 SVG' }));
    await waitFor(() => {
      expect(mockSaveTextFileWithDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultPath: 'mermaid-diagram.svg',
          content: expect.stringContaining('chat-mermaid-svg'),
        }),
      );
    });

    // 切换到「源码」再切回「图表」保留已渲染 SVG
    fireEvent.click(screen.getByRole('button', { name: '源码' }));
    expect(screen.getByTestId('mermaid-source-view')).toHaveTextContent('flowchart LR A --> B');
    expect(screen.queryByTestId('mermaid-diagram-view')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '图表' }));
    await waitFor(() => {
      expect(screen.getByTestId('chat-mermaid-svg')).toBeInTheDocument();
    });

    // 切换 document.documentElement 的 dark class 时以 theme: 'base' + 暗色变量 0ms 即时重渲（不等待 300ms 防抖且过渡期隐去旧主题 SVG）
    let resolveDarkRender: ((v: { svg: string }) => void) | null = null;
    mockRender.mockImplementationOnce(
      () =>
        new Promise<{ svg: string }>((resolve) => {
          resolveDarkRender = resolve;
        }),
    );

    await act(async () => {
      document.documentElement.classList.add('dark');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    // 20ms 内即已触发暗色重绘（远小于 300ms 流式防抖），且旧浅色 SVG 已置为 opacity-0 避免闪烁
    expect(mockInitialize).toHaveBeenLastCalledWith(
      expect.objectContaining({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'base',
        themeVariables: expect.objectContaining({ mainBkg: '#262626' }),
      }),
    );
    expect(screen.getByTestId('mermaid-svg-host')).toHaveClass('opacity-0');
    expect(screen.getByTestId('mermaid-theme-switching')).toBeInTheDocument();

    await act(async () => {
      resolveDarkRender?.({
        svg: '<svg data-testid="chat-mermaid-svg-dark"><g><text>Dark Flow</text></g></svg>',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('chat-mermaid-svg-dark')).toBeInTheDocument();
      expect(screen.getByTestId('mermaid-svg-host')).toHaveClass('opacity-100');
    });
  });

  it('语法错误展示诊断卡与重试按钮，补全后恢复图表；已有有效图表流式更新报错时保留上一帧 SVG', async () => {
    enableSvgBBoxStub();
    mockRender.mockRejectedValueOnce(new Error('Syntax error in text'));

    const { rerender } = render(
      <CodeBlock className="language-MERMAID">{'flowchart LR\n  A -->'}</CodeBlock>,
    );

    await waitFor(
      () => {
        expect(screen.getByTestId('mermaid-error-card')).toBeInTheDocument();
      },
      { timeout: 1500 },
    );
    expect(screen.getByTestId('mermaid-error-card')).toHaveTextContent('Syntax error in text');
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();

    // 补全合法语法后无缝恢复为图表视图
    mockRender.mockResolvedValueOnce({
      svg: '<svg data-testid="chat-mermaid-recovered"><g><text>Recovered</text></g></svg>',
    });

    rerender(<CodeBlock className="language-MERMAID">{'flowchart LR\n  A --> B'}</CodeBlock>);

    await waitFor(
      () => {
        expect(screen.getByTestId('chat-mermaid-recovered')).toBeInTheDocument();
      },
      { timeout: 1500 },
    );

    // 流式新增半截语法失败时保留上一有效 SVG，不闪回源码
    mockRender.mockRejectedValueOnce(new Error('Unexpected EOF'));
    rerender(
      <CodeBlock className="language-MERMAID">{'flowchart LR\n  A --> B\n  B -->'}</CodeBlock>,
    );

    await waitFor(
      () => {
        expect(screen.getByText(/已保留上一帧有效图表/)).toBeInTheDocument();
      },
      { timeout: 1500 },
    );
    expect(screen.getByTestId('chat-mermaid-recovered')).toBeInTheDocument();
  });

  it('拦截 Mermaid 内置错误 SVG 占位图并展示诊断提示', async () => {
    enableSvgBBoxStub();
    mockRender.mockResolvedValueOnce({
      svg: '<svg aria-roledescription="error"><g class="error-icon"></g></svg>',
    });

    render(<CodeBlock className="language-mermaid">{'graph ???'}</CodeBlock>);

    await waitFor(
      () => {
        expect(screen.getByTestId('mermaid-error-card')).toBeInTheDocument();
      },
      { timeout: 1500 },
    );
    expect(screen.getByTestId('mermaid-source-view')).toHaveTextContent('graph ???');
    expect(screen.queryByTestId('mermaid-diagram-view')).not.toBeInTheDocument();
  });
});
