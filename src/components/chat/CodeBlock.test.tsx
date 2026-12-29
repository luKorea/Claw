import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CodeBlock, InlineCode } from '@/components/chat/CodeBlock';

const { mockInitialize, mockRender } = vi.hoisted(() => ({
  mockInitialize: vi.fn(),
  mockRender: vi.fn(),
}));

vi.mock('mermaid', () => ({
  default: {
    initialize: mockInitialize,
    render: mockRender,
  },
}));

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

describe('CodeBlock', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.documentElement.classList.remove('dark');
    restoreSvgBBoxStub();
    mockRender.mockResolvedValue({
      svg: '<svg data-testid="chat-mermaid-svg" viewBox="0 0 240 80"><g><text>Claw Pipeline</text></g></svg>',
    });
  });

  afterEach(() => {
    cleanup();
    document.documentElement.classList.remove('dark');
    restoreSvgBBoxStub();
  });

  it('普通代码块渲染语言标签、代码内容，并支持一键复制且不触发 Mermaid 加载', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const { container } = render(
      <CodeBlock className="language-typescript">{'const answer = 42;\n'}</CodeBlock>,
    );

    expect(screen.getByText('typescript')).toBeInTheDocument();
    expect(screen.getByText('const answer = 42;')).toBeInTheDocument();
    expect(container.querySelector('code.language-typescript')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '图表' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '源码' })).not.toBeInTheDocument();

    const copyBtn = screen.getByRole('button', { name: '复制代码' });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('const answer = 42;');
      expect(screen.getByRole('button', { name: '已复制代码' })).toBeInTheDocument();
    });
    expect(mockInitialize).not.toHaveBeenCalled();
    expect(mockRender).not.toHaveBeenCalled();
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

    // JSDOM 缺少 getBBox 时应温和降级到格式化源码，不崩溃也不渲染红框报错
    expect(screen.getByTestId('mermaid-source-view')).toHaveTextContent(
      'flowchart LR A[Start] --> B[End]',
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mockRender).not.toHaveBeenCalled();

    // 切换至源码视图与切回图表视图均正常
    fireEvent.click(sourceBtn);
    expect(sourceBtn).toHaveAttribute('aria-pressed', 'true');
    expect(diagramBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('mermaid-source-view')).toHaveTextContent('A[Start] --> B[End]');

    fireEvent.click(diagramBtn);
    expect(diagramBtn).toHaveAttribute('aria-pressed', 'true');
  });

  it('在具备 SVG getBBox 的环境中渲染净化后的内联 SVG，支持「图表 ↔ 源码」切换与 Light/Dark 自动重渲', async () => {
    enableSvgBBoxStub();
    mockRender.mockResolvedValueOnce({
      svg: '<svg data-testid="chat-mermaid-svg" onclick="alert(1)"><script>window.pwn=1</script><g><text>Light Flow</text></g></svg>',
    });

    render(<CodeBlock className="language-mermaid">{'flowchart LR\n  A --> B\n'}</CodeBlock>);

    await waitFor(() => {
      expect(screen.getByTestId('chat-mermaid-svg')).toBeInTheDocument();
    });

    // 验证 strict 安全配置与 SVG 净化结果
    expect(mockInitialize).toHaveBeenCalledWith(
      expect.objectContaining({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'default',
      }),
    );
    const svg = screen.getByTestId('chat-mermaid-svg');
    expect(svg.querySelector('script')).toBeNull();
    expect(svg.getAttribute('onclick')).toBeNull();
    expect(screen.getByTestId('mermaid-diagram-view')).toHaveClass('overflow-x-auto');

    // 切换到「源码」再切回「图表」应保留已渲染 SVG
    fireEvent.click(screen.getByRole('button', { name: '源码' }));
    expect(screen.getByTestId('mermaid-source-view')).toHaveTextContent('flowchart LR A --> B');
    expect(screen.queryByTestId('mermaid-diagram-view')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '图表' }));
    await waitFor(() => {
      expect(screen.getByTestId('chat-mermaid-svg')).toBeInTheDocument();
    });

    // 切换 document.documentElement 的 dark class 时通过 MutationObserver 自动以 dark 主题重渲
    mockRender.mockResolvedValueOnce({
      svg: '<svg data-testid="chat-mermaid-svg-dark"><g><text>Dark Flow</text></g></svg>',
    });

    await act(async () => {
      document.documentElement.classList.add('dark');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => {
      expect(mockInitialize).toHaveBeenLastCalledWith(
        expect.objectContaining({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'dark',
        }),
      );
      expect(screen.getByTestId('chat-mermaid-svg-dark')).toBeInTheDocument();
    });
  });

  it('流式不完整语法导致 mermaid.render 抛错时静默降级为格式化源码，补全后自动恢复图表', async () => {
    enableSvgBBoxStub();
    mockRender.mockRejectedValueOnce(new Error('Syntax error in text'));

    const { rerender } = render(
      <CodeBlock className="language-MERMAID">{'flowchart LR\n  A -->'}</CodeBlock>,
    );

    await waitFor(() => {
      expect(mockRender).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByTestId('mermaid-source-view')).toHaveTextContent('flowchart LR A -->');
    expect(screen.queryByTestId('mermaid-diagram-view')).not.toBeInTheDocument();
    expect(screen.queryByText(/Syntax error/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // 流式内容补全为合法语法后应无缝恢复为图表视图
    mockRender.mockResolvedValueOnce({
      svg: '<svg data-testid="chat-mermaid-recovered"><g><text>Recovered</text></g></svg>',
    });

    rerender(<CodeBlock className="language-MERMAID">{'flowchart LR\n  A --> B'}</CodeBlock>);

    await waitFor(() => {
      expect(screen.getByTestId('chat-mermaid-recovered')).toBeInTheDocument();
    });
  });

  it('拦截 Mermaid 内置错误 SVG 占位图并静默回退至格式化源码', async () => {
    enableSvgBBoxStub();
    mockRender.mockResolvedValueOnce({
      svg: '<svg aria-roledescription="error"><g class="error-icon"></g></svg>',
    });

    render(<CodeBlock className="language-mermaid">{'graph ???'}</CodeBlock>);

    await waitFor(() => {
      expect(mockRender).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByTestId('mermaid-source-view')).toHaveTextContent('graph ???');
    expect(screen.queryByTestId('mermaid-diagram-view')).not.toBeInTheDocument();
  });
});
