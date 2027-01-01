import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClipboardLib from '@/lib/clipboard';
import type * as TauriBridge from '@/lib/tauri-bridge';
import type * as WorkstationLib from '@/lib/workstation';

const mockReadSmartClipboard = vi.fn<typeof ClipboardLib.readSmartClipboard>();
const mockFetchImageUrlAsDataUrl = vi.fn<typeof ClipboardLib.fetchImageUrlAsDataUrl>();

vi.mock('@/lib/clipboard', async (importOriginal) => {
  const actual = await importOriginal<typeof ClipboardLib>();
  return {
    ...actual,
    readSmartClipboard: (...args: Parameters<typeof ClipboardLib.readSmartClipboard>) =>
      mockReadSmartClipboard(...args),
    fetchImageUrlAsDataUrl: (
      ...args: Parameters<typeof ClipboardLib.fetchImageUrlAsDataUrl>
    ) => mockFetchImageUrlAsDataUrl(...args),
  };
});

vi.mock('@/hooks/useChat', () => ({
  useChat: vi.fn(),
  cancelActiveChatStream: vi.fn(),
}));

vi.mock('@/hooks/useConversations', () => ({
  useConversations: vi.fn(),
}));

vi.mock('@/hooks/usePrompts', () => ({
  usePrompts: vi.fn(() => ({ list: [], refresh: vi.fn() })),
}));

vi.mock('@/lib/tauri-bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof TauriBridge>();
  return {
    ...actual,
    isTauriRuntime: () => false,
    tauriInvoke: vi.fn(),
  };
});

vi.mock('@/lib/workstation', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkstationLib>();
  return {
    ...actual,
    extractAttachmentText: vi.fn(),
    webFetch: vi.fn(),
  };
});

import { MessageInput } from '@/components/chat/MessageInput';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useChat } from '@/hooks/useChat';
import { useConversations } from '@/hooks/useConversations';
import type { ClipboardSnapshot } from '@/lib/clipboard';
import { tauriInvoke } from '@/lib/tauri-bridge';
import { extractAttachmentText, webFetch } from '@/lib/workstation';
import { useChatStore } from '@/stores/chat';
import { resetKnowledgeStoreForTest } from '@/stores/knowledge';
import { resetMediaStoreForTest, useMediaStore } from '@/stores/media';
import { resetSkillsStoreForTest } from '@/stores/skills';
import {
  resetWorkspacesStoreForTest,
  useWorkspacesStore,
} from '@/stores/workspaces';
import {
  resetWorkstationStoreForTest,
  useWorkstationStore,
} from '@/stores/workstation';

const mockedUseChat = vi.mocked(useChat);
const mockedUseConversations = vi.mocked(useConversations);
const mockedTauriInvoke = vi.mocked(tauriInvoke);
const mockedExtractAttachmentText = vi.mocked(extractAttachmentText);
const mockedWebFetch = vi.mocked(webFetch);

const EMPTY_SNAPSHOT: ClipboardSnapshot = {
  kind: 'empty',
  image: null,
  files: [],
  text: null,
  urls: [],
  isImageUrl: false,
  lineCount: 0,
  charCount: 0,
};

function createClipboardData(options: {
  text?: string;
  files?: File[];
}): DataTransfer {
  const files = options.files ?? [];
  const items = files.map((file) => ({
    kind: 'file' as const,
    type: file.type,
    getAsFile: () => file,
  }));

  return {
    items: items as unknown as DataTransferItemList,
    files: files as unknown as FileList,
    getData: (format: string) => (format === 'text/plain' ? (options.text ?? '') : ''),
  } as unknown as DataTransfer;
}

function renderComposer() {
  return render(
    <TooltipProvider>
      <MessageInput />
    </TooltipProvider>,
  );
}

describe('Chat Composer 智能附件菜单、剪贴板感知与非阻塞粘贴条', () => {
  const send = vi.fn();
  const cancel = vi.fn();
  const compactConversation = vi.fn();
  const updateConv = vi.fn();
  const createNew = vi.fn();

  beforeEach(() => {
    resetWorkstationStoreForTest();
    resetWorkspacesStoreForTest();
    resetSkillsStoreForTest();
    resetKnowledgeStoreForTest();
    resetMediaStoreForTest();
    useChatStore.getState().clear();

    send.mockReset().mockResolvedValue(undefined);
    cancel.mockReset();
    compactConversation.mockReset().mockResolvedValue(undefined);
    updateConv.mockReset().mockResolvedValue(undefined);
    createNew.mockReset().mockResolvedValue(undefined);
    mockReadSmartClipboard.mockReset().mockResolvedValue(EMPTY_SNAPSHOT);
    mockFetchImageUrlAsDataUrl.mockReset();
    mockedTauriInvoke.mockReset();
    mockedExtractAttachmentText.mockReset();
    mockedWebFetch.mockReset();

    mockedUseChat.mockReturnValue({
      send,
      cancel,
      compactConversation,
      editAndFork: vi.fn(),
      regenerate: vi.fn(),
      switchBranch: vi.fn(),
      isStreaming: false,
      error: null,
    });

    mockedUseConversations.mockReturnValue({
      list: [],
      currentId: 'conv-attach-1',
      current: {
        id: 'conv-attach-1',
        title: '智能剪贴板验收',
        model: 'claude-sonnet-4-6',
        system_prompt: null,
        thinking_enabled: 0,
        thinking_budget: null,
        approval_mode: 'ask',
        created_at: 1,
        updated_at: 1,
      },
      loading: false,
      refresh: vi.fn(),
      selectConversation: vi.fn(),
      createNew,
      update: updateConv,
      remove: vi.fn(),
      removeMany: vi.fn(),
    });
  });

  it('点击 📎 打开智能附件菜单（而非一次性文件弹窗），读取剪贴板图片并提供附件/图生图/图生视频三种选择', async () => {
    const imgDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';
    mockReadSmartClipboard.mockResolvedValue({
      kind: 'image',
      image: {
        dataUrl: imgDataUrl,
        mimeType: 'image/png',
        width: 1280,
        height: 720,
        sizeBytes: 24_576,
        sourceName: 'screenshot.png',
      },
      files: [],
      text: null,
      urls: [],
      isImageUrl: false,
      lineCount: 0,
      charCount: 0,
    });

    renderComposer();

    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));

    const popover = await screen.findByTestId('attachment-menu-popover');
    expect(popover).toBeInTheDocument();
    expect(mockReadSmartClipboard).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('剪贴板图片')).toBeInTheDocument();
    expect(screen.getByText(/1280×720/)).toBeInTheDocument();

    // 选择 1：添加为图片附件
    fireEvent.click(screen.getByRole('button', { name: '添加为图片附件' }));
    await waitFor(() => {
      expect(screen.getByTestId('composer-chips')).toHaveTextContent('screenshot.png');
    });

    // 再次打开选择 2：图生图
    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    await screen.findByRole('button', { name: '图生图' });
    fireEvent.click(screen.getByRole('button', { name: '图生图' }));

    expect(useWorkstationStore.getState().activeNavView).toBe('media');
    expect(useMediaStore.getState().activeTab).toBe('image');
    expect(useMediaStore.getState().handoffImageReference?.url).toBe(imgDataUrl);

    // 再次打开选择 3：图生视频
    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    await screen.findByRole('button', { name: '图生视频' });
    fireEvent.click(screen.getByRole('button', { name: '图生视频' }));

    expect(useWorkstationStore.getState().activeNavView).toBe('media');
    expect(useMediaStore.getState().activeTab).toBe('video');
    expect(useMediaStore.getState().handoffFirstFrame?.url).toBe(imgDataUrl);
  });

  it('剪贴板检测到本地文件时支持“附加这 N 个文件”与“仅插入路径”', async () => {
    mockReadSmartClipboard.mockResolvedValue({
      kind: 'files',
      image: null,
      files: [
        { path: '/tmp/design.png', name: 'design.png', kind: 'image', sizeBytes: 4096 },
        { path: '/tmp/spec.pdf', name: 'spec.pdf', kind: 'pdf', sizeBytes: 12_288 },
      ],
      text: null,
      urls: [],
      isImageUrl: false,
      lineCount: 0,
      charCount: 0,
    });
    mockedTauriInvoke.mockResolvedValue('data:image/png;base64,AAAA');
    mockedExtractAttachmentText.mockResolvedValue({
      name: 'spec.pdf',
      path: '/tmp/spec.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 12_288,
      extractedText: '第 1 章 架构说明',
      truncated: false,
    });

    renderComposer();

    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    await screen.findByRole('button', { name: '附加这 2 个文件' });
    fireEvent.click(screen.getByRole('button', { name: '附加这 2 个文件' }));

    await waitFor(() => {
      expect(mockedTauriInvoke).toHaveBeenCalledWith('read_image_as_data_url', {
        path: '/tmp/design.png',
      });
      expect(mockedExtractAttachmentText).toHaveBeenCalledWith('/tmp/spec.pdf');
      expect(screen.getByTestId('composer-chips')).toHaveTextContent('design.png');
      expect(screen.getByTestId('composer-chips')).toHaveTextContent('spec.pdf');
    });

    // 再次打开选择“仅插入路径”
    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    await screen.findByRole('button', { name: '仅插入路径' });
    fireEvent.click(screen.getByRole('button', { name: '仅插入路径' }));

    const textarea = screen.getByPlaceholderText(/向 Claw 提问/);
    expect(textarea).toHaveValue('/tmp/design.png\n/tmp/spec.pdf');
  });

  it('剪贴板检测到图片 URL、网页 URL、代码片段与空剪贴板时展示对应选择项并正确执行', async () => {
    // 1) 图片 URL
    mockReadSmartClipboard.mockResolvedValueOnce({
      kind: 'url',
      image: null,
      files: [],
      text: 'https://cdn.example.com/hero.png',
      urls: ['https://cdn.example.com/hero.png'],
      isImageUrl: true,
      lineCount: 1,
      charCount: 32,
    });
    mockFetchImageUrlAsDataUrl.mockResolvedValueOnce({
      dataUrl: 'data:image/png;base64,BBBB',
      mimeType: 'image/png',
      sizeBytes: 2048,
      sourceName: 'hero.png',
    });

    renderComposer();

    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    await screen.findByRole('button', { name: '拉取为图片附件' });
    expect(screen.getByText('cdn.example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '拉取为图片附件' }));

    await waitFor(() => {
      expect(mockFetchImageUrlAsDataUrl).toHaveBeenCalledWith(
        'https://cdn.example.com/hero.png',
      );
      expect(screen.getByTestId('composer-chips')).toHaveTextContent('hero.png');
    });

    // 2) 普通网页 URL
    mockReadSmartClipboard.mockResolvedValueOnce({
      kind: 'url',
      image: null,
      files: [],
      text: 'https://docs.example.com/guide',
      urls: ['https://docs.example.com/guide'],
      isImageUrl: false,
      lineCount: 1,
      charCount: 30,
    });
    mockedWebFetch.mockResolvedValueOnce({
      url: 'https://docs.example.com/guide',
      finalUrl: 'https://docs.example.com/guide',
      status: 200,
      title: 'Claw 使用指南',
      contentMarkdown: '# Guide',
      truncated: false,
    });

    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    await screen.findByRole('button', { name: '抓取网页正文 (@上下文)' });
    fireEvent.click(screen.getByRole('button', { name: '抓取网页正文 (@上下文)' }));

    await waitFor(() => {
      expect(mockedWebFetch).toHaveBeenCalledWith('https://docs.example.com/guide');
      expect(screen.getByTestId('composer-chips')).toHaveTextContent('@Claw 使用指南');
    });

    // 3) 代码片段 -> 作为附件卡片添加（保持输入框干净）
    mockReadSmartClipboard.mockResolvedValueOnce({
      kind: 'code',
      image: null,
      files: [],
      text: 'export interface User {\n  id: string;\n  name: string;\n}',
      urls: [],
      isImageUrl: false,
      lineCount: 4,
      charCount: 54,
      detectedLanguage: 'ts',
    });

    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    await screen.findByText('4 行 · ts');
    fireEvent.click(screen.getByRole('button', { name: '作为附件卡片添加' }));

    await waitFor(() => {
      expect(screen.getByTestId('composer-chips')).toHaveTextContent(
        'clipboard-snippet.ts',
      );
    });
    expect(screen.getByPlaceholderText(/向 Claw 提问/)).toHaveValue('');

    // 4) 空剪贴板 -> 手动刷新按钮与读取按钮
    mockReadSmartClipboard.mockResolvedValueOnce(EMPTY_SNAPSHOT);
    mockReadSmartClipboard.mockResolvedValueOnce({
      kind: 'text',
      image: null,
      files: [],
      text: '简短剪贴板文本',
      urls: [],
      isImageUrl: false,
      lineCount: 1,
      charCount: 7,
    });

    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    const manualReadBtn = await screen.findByRole('button', {
      name: '读取剪贴板图片或内容',
    });
    fireEvent.click(manualReadBtn);

    await screen.findByText('简短剪贴板文本');
    fireEvent.click(screen.getByRole('button', { name: '粘贴到输入框' }));
    expect(screen.getByPlaceholderText(/向 Claw 提问/)).toHaveValue('简短剪贴板文本');
  });

  it('附件菜单 Section B 提供 5 个分类入口：图片/文档/代码过滤、@引用与 URL 抓取条', async () => {
    useWorkspacesStore.setState({
      workspaces: [
        {
          id: 'ws-1',
          name: 'claw',
          rootPath: '/repo/claw',
          approvalMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeWorkspaceId: 'ws-1',
      fileTree: [
        {
          name: 'index.ts',
          path: '/repo/claw/index.ts',
          relativePath: 'index.ts',
          isDir: false,
          size: 120,
        },
      ],
    });

    renderComposer();

    const fileInput = screen.getByLabelText('选择附件文件') as HTMLInputElement;
    const clickSpy = vi.spyOn(fileInput, 'click').mockImplementation(() => {});

    // 1) 上传图片
    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    fireEvent.click(await screen.findByRole('button', { name: /上传图片/ }));
    expect(fileInput.accept).toBe('image/*');
    expect(clickSpy).toHaveBeenCalledTimes(1);

    // 2) 上传文档 / 表格
    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    fireEvent.click(await screen.findByRole('button', { name: /上传文档 \/ 表格/ }));
    expect(fileInput.accept).toBe('.pdf,.docx,.xlsx,.csv,.md,.txt');
    expect(clickSpy).toHaveBeenCalledTimes(2);

    // 3) 上传代码 / 任意文件
    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    fireEvent.click(await screen.findByRole('button', { name: /上传代码 \/ 任意文件/ }));
    expect(fileInput.accept).toBe('');
    expect(clickSpy).toHaveBeenCalledTimes(3);

    // 4) 引用工作区 / 知识库 (@)
    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    fireEvent.click(
      await screen.findByRole('button', { name: /引用工作区 \/ 知识库 \(@\)/ }),
    );
    expect(screen.getByTestId('at-mention-popover')).toBeInTheDocument();

    // 5) 抓取网页链接 (URL)
    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    fireEvent.click(await screen.findByRole('button', { name: /抓取网页链接 \(URL\)/ }));
    expect(
      await screen.findByPlaceholderText(/输入要抓取的网页 URL/),
    ).toBeInTheDocument();
  });

  it('⌘V 粘贴图片时展示非阻塞智能粘贴条，支持转去图生图、改粘贴纯文本与撤销', async () => {
    renderComposer();
    const textarea = screen.getByPlaceholderText(/向 Claw 提问/);

    const imageFile = new File(
      [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])],
      'paste-shot.png',
      { type: 'image/png' },
    );

    fireEvent.paste(textarea, {
      clipboardData: createClipboardData({
        files: [imageFile],
        text: '同步携带的纯文本说明',
      }),
    });

    const bar = await screen.findByTestId('smart-paste-bar');
    expect(bar).toHaveTextContent('已读取剪贴板图片');
    expect(screen.getByTestId('composer-chips')).toHaveTextContent('paste-shot.png');

    // 动作：改粘贴纯文本 -> 移除图片并将纯文本填入输入框
    fireEvent.click(screen.getByRole('button', { name: '改粘贴纯文本' }));
    await waitFor(() => {
      expect(screen.queryByTestId('smart-paste-bar')).not.toBeInTheDocument();
      expect(screen.queryByTestId('composer-chips')).not.toBeInTheDocument();
      expect(textarea).toHaveValue('同步携带的纯文本说明');
    });

    // 再次粘贴图片并测试“转去 AI 图生图”（移出聊天草稿并跳转媒体工坊）
    fireEvent.paste(textarea, {
      clipboardData: createClipboardData({ files: [imageFile] }),
    });
    await screen.findByTestId('smart-paste-bar');
    fireEvent.click(screen.getByRole('button', { name: '转去 AI 图生图' }));

    await waitFor(() => {
      expect(screen.queryByTestId('composer-chips')).not.toBeInTheDocument();
      expect(useWorkstationStore.getState().activeNavView).toBe('media');
      expect(useMediaStore.getState().activeTab).toBe('image');
      expect(useMediaStore.getState().handoffImageReference?.url).toMatch(
        /^data:image\/png;base64,/,
      );
    });

    // 再次粘贴图片并测试“撤销”
    fireEvent.paste(textarea, {
      clipboardData: createClipboardData({ files: [imageFile] }),
    });
    await screen.findByTestId('smart-paste-bar');
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));

    await waitFor(() => {
      expect(screen.queryByTestId('smart-paste-bar')).not.toBeInTheDocument();
      expect(screen.queryByTestId('composer-chips')).not.toBeInTheDocument();
    });
  });

  it('macOS WKWebView 空 clipboardData 回退 readSmartClipboard 感知 Finder 文件与截图', async () => {
    mockReadSmartClipboard.mockResolvedValueOnce({
      kind: 'files',
      image: null,
      files: [
        { path: '/Users/dev/report.pdf', name: 'report.pdf', kind: 'pdf', sizeBytes: 8192 },
        { path: '/Users/dev/app.ts', name: 'app.ts', kind: 'code', sizeBytes: 1024 },
      ],
      text: null,
      urls: [],
      isImageUrl: false,
      lineCount: 0,
      charCount: 0,
    });
    mockedExtractAttachmentText
      .mockResolvedValueOnce({
        name: 'report.pdf',
        path: '/Users/dev/report.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 8192,
        extractedText: '季度报告',
        truncated: false,
      })
      .mockResolvedValueOnce({
        name: 'app.ts',
        path: '/Users/dev/app.ts',
        mimeType: 'text/plain',
        sizeBytes: 1024,
        extractedText: 'export const ok = true;',
        truncated: false,
      });

    renderComposer();
    const textarea = screen.getByPlaceholderText(/向 Claw 提问/);

    fireEvent.paste(textarea, {
      clipboardData: createClipboardData({}),
    });

    const bar = await screen.findByTestId('smart-paste-bar');
    expect(bar).toHaveTextContent('检测到剪贴板中的 2 个本地文件（report.pdf…）');

    fireEvent.click(screen.getByRole('button', { name: '全部作为附件添加' }));

    await waitFor(() => {
      expect(screen.getByTestId('composer-chips')).toHaveTextContent('report.pdf');
      expect(screen.getByTestId('composer-chips')).toHaveTextContent('app.ts');
      expect(screen.queryByTestId('smart-paste-bar')).not.toBeInTheDocument();
    });
  });

  it('⌘V 粘贴图片 URL、网页 URL 与大段代码时不阻断输入，并支持一键拉取/抓取/折叠为附件卡片', async () => {
    renderComposer();
    const textarea = screen.getByPlaceholderText(/向 Claw 提问/);

    // 1) 图片 URL -> 拉取为图片附件并替换输入框中的 URL
    const imgUrl = 'https://assets.example.com/banner.webp';
    mockFetchImageUrlAsDataUrl.mockResolvedValueOnce({
      dataUrl: 'data:image/webp;base64,CCCC',
      mimeType: 'image/webp',
      sizeBytes: 4096,
      sourceName: 'banner.webp',
    });

    fireEvent.change(textarea, { target: { value: `帮我分析 ${imgUrl}` } });
    fireEvent.paste(textarea, {
      clipboardData: createClipboardData({ text: imgUrl }),
    });

    expect(await screen.findByTestId('smart-paste-bar')).toHaveTextContent('检测到图片链接');
    fireEvent.click(screen.getByRole('button', { name: '拉取为图片附件' }));

    await waitFor(() => {
      expect(screen.getByTestId('composer-chips')).toHaveTextContent('banner.webp');
      expect(textarea).toHaveValue('帮我分析');
    });

    // 2) 网页 URL -> 抓取为 @网页上下文并替换 URL
    const webUrl = 'https://example.com/release-notes';
    mockedWebFetch.mockResolvedValueOnce({
      url: webUrl,
      finalUrl: webUrl,
      status: 200,
      title: 'Release Notes',
      contentMarkdown: '# v3.0',
      truncated: false,
    });

    fireEvent.change(textarea, { target: { value: `总结一下 ${webUrl}` } });
    fireEvent.paste(textarea, {
      clipboardData: createClipboardData({ text: webUrl }),
    });

    expect(await screen.findByTestId('smart-paste-bar')).toHaveTextContent('检测到网页链接');
    fireEvent.click(screen.getByRole('button', { name: '抓取为 @网页上下文' }));

    await waitFor(() => {
      expect(screen.getByTestId('composer-chips')).toHaveTextContent('@Release Notes');
      expect(textarea).toHaveValue('总结一下');
    });

    // 3) 长代码粘贴 (>= 10 行) -> 折叠为 clipboard-snippet.ts 附件卡片
    const longTsSnippet = [
      'export interface OrderItem {',
      '  id: string;',
      '  sku: string;',
      '  price: number;',
      '  quantity: number;',
      '}',
      'export function calcTotal(items: readonly OrderItem[]): number {',
      '  return items.reduce((sum, item) => {',
      '    return sum + item.price * item.quantity;',
      '  }, 0);',
      '}',
    ].join('\n');

    fireEvent.change(textarea, {
      target: { value: `请评审这段代码\n${longTsSnippet}` },
    });
    fireEvent.paste(textarea, {
      clipboardData: createClipboardData({ text: longTsSnippet }),
    });

    const longBar = await screen.findByTestId('smart-paste-bar');
    expect(longBar).toHaveTextContent('已粘贴大段内容（11 行');
    expect(longBar).toHaveTextContent('ts');

    fireEvent.click(screen.getByRole('button', { name: '折叠为文件附件卡片' }));

    await waitFor(() => {
      expect(screen.getByTestId('composer-chips')).toHaveTextContent(
        'clipboard-snippet.ts',
      );
      expect(textarea).toHaveValue('请评审这段代码');
      expect(screen.queryByTestId('smart-paste-bar')).not.toBeInTheDocument();
    });
  });

  it('点击已添加的附件胶囊可打开预览 Dialog，查看全文/字符数、复制内容或移除附件', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    mockReadSmartClipboard.mockResolvedValueOnce({
      kind: 'code',
      image: null,
      files: [],
      text: 'const answer: number = 42;\nconsole.log(answer);',
      urls: [],
      isImageUrl: false,
      lineCount: 2,
      charCount: 47,
      detectedLanguage: 'ts',
    });

    renderComposer();

    // 从剪贴板添加代码附件卡片
    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    fireEvent.click(await screen.findByRole('button', { name: '作为附件卡片添加' }));

    const previewTrigger = await screen.findByRole('button', {
      name: '预览附件 clipboard-snippet.ts',
    });
    fireEvent.click(previewTrigger);

    const dialog = await screen.findByTestId('attachment-preview-dialog');
    expect(dialog).toHaveTextContent('clipboard-snippet.ts');
    expect(dialog).toHaveTextContent('47 字符 · 2 行');
    expect(dialog).toHaveTextContent('const answer: number = 42;');

    // 复制内容
    fireEvent.click(screen.getByRole('button', { name: '复制' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        'const answer: number = 42;\nconsole.log(answer);',
      );
    });

    // 移除附件 -> 关闭 Dialog 并移除胶囊
    fireEvent.click(screen.getByRole('button', { name: '移除' }));
    await waitFor(() => {
      expect(screen.queryByTestId('attachment-preview-dialog')).not.toBeInTheDocument();
      expect(screen.queryByTestId('composer-chips')).not.toBeInTheDocument();
    });
  });

  it('点击已添加的图片胶囊可打开图片 Lightbox 并直接转去 AI 图生视频，刷新剪贴板按钮可重新探测', async () => {
    const imgDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';
    mockReadSmartClipboard
      .mockResolvedValueOnce(EMPTY_SNAPSHOT)
      .mockResolvedValueOnce({
        kind: 'image',
        image: {
          dataUrl: imgDataUrl,
          mimeType: 'image/png',
          width: 1920,
          height: 1080,
          sizeBytes: 51_200,
          sourceName: 'hero-frame.png',
        },
        files: [],
        text: null,
        urls: [],
        isImageUrl: false,
        lineCount: 0,
        charCount: 0,
      });

    renderComposer();

    // 打开菜单时为空，点击顶部刷新图标重新读取到剪贴板图片
    fireEvent.click(screen.getByRole('button', { name: '添加附件' }));
    await screen.findByRole('button', { name: '读取剪贴板图片或内容' });
    fireEvent.click(screen.getByRole('button', { name: '刷新剪贴板' }));

    await screen.findByText(/1920×1080/);
    fireEvent.click(screen.getByRole('button', { name: '添加为图片附件' }));

    const previewBtn = await screen.findByRole('button', {
      name: '预览附件 hero-frame.png',
    });
    fireEvent.click(previewBtn);

    const dialog = await screen.findByTestId('attachment-preview-dialog');
    expect(dialog).toHaveTextContent('hero-frame.png');
    expect(dialog.querySelector('img')).toHaveAttribute('src', imgDataUrl);

    fireEvent.click(screen.getByRole('button', { name: '转去图生视频' }));

    await waitFor(() => {
      expect(screen.queryByTestId('attachment-preview-dialog')).not.toBeInTheDocument();
      expect(screen.queryByTestId('composer-chips')).not.toBeInTheDocument();
      expect(useWorkstationStore.getState().activeNavView).toBe('media');
      expect(useMediaStore.getState().activeTab).toBe('video');
      expect(useMediaStore.getState().handoffFirstFrame?.url).toBe(imgDataUrl);
    });
  });

  it('macOS WKWebView 空 clipboardData 回退读取 AppKit 截图并展示分辨率徽章，粘贴图片 URL 可直转图生图', async () => {
    const tiffPng = 'data:image/png;base64,DDDD';
    mockReadSmartClipboard.mockResolvedValueOnce({
      kind: 'image',
      image: {
        dataUrl: tiffPng,
        mimeType: 'image/png',
        width: 1440,
        height: 900,
        sizeBytes: 32_768,
        sourceName: 'clipboard-screenshot.png',
      },
      files: [],
      text: null,
      urls: [],
      isImageUrl: false,
      lineCount: 0,
      charCount: 0,
    });

    renderComposer();
    const textarea = screen.getByPlaceholderText(/向 Claw 提问/);

    fireEvent.paste(textarea, {
      clipboardData: createClipboardData({}),
    });

    const bar = await screen.findByTestId('smart-paste-bar');
    expect(bar).toHaveTextContent('已读取剪贴板图片');
    expect(bar).toHaveTextContent('1440×900');

    // 通过胶囊 X 移除图片附件后，智能粘贴条应自动收敛关闭
    fireEvent.click(
      screen.getByRole('button', { name: '移除附件 clipboard-screenshot.png' }),
    );
    await waitFor(() => {
      expect(screen.queryByTestId('smart-paste-bar')).not.toBeInTheDocument();
    });

    // 粘贴图片 URL -> 点击“转去 AI 图生图”
    const remoteImgUrl = 'https://cdn.example.com/scene.png';
    mockFetchImageUrlAsDataUrl.mockResolvedValueOnce({
      dataUrl: 'data:image/png;base64,EEEE',
      mimeType: 'image/png',
      sizeBytes: 4096,
      sourceName: 'scene.png',
    });
    fireEvent.change(textarea, { target: { value: `改成水彩风格 ${remoteImgUrl}` } });
    fireEvent.paste(textarea, {
      clipboardData: createClipboardData({ text: remoteImgUrl }),
    });

    await screen.findByTestId('smart-paste-bar');
    fireEvent.click(screen.getByRole('button', { name: '转去 AI 图生图' }));

    await waitFor(() => {
      expect(useWorkstationStore.getState().activeNavView).toBe('media');
      expect(useMediaStore.getState().activeTab).toBe('image');
      expect(useMediaStore.getState().handoffImageReference).toEqual({
        url: 'data:image/png;base64,EEEE',
        prompt: '改成水彩风格',
      });
      expect(textarea).toHaveValue('改成水彩风格');
    });
  });

  it('回归：粘贴 Windows CRLF 大段文本后点击折叠能精准剔除 textarea 中已归一化的 LF 片段', async () => {
    renderComposer();
    const textarea = screen.getByPlaceholderText(/向 Claw 提问/);

    const lines = [
      'export interface Invoice {',
      '  id: string;',
      '  currency: string;',
      '  subtotal: number;',
      '  tax: number;',
      '}',
      'export function totalOf(inv: Invoice): number {',
      '  const base = inv.subtotal;',
      '  const tax = inv.tax;',
      '  return base + tax;',
      '}',
    ];
    const crlfSnippet = lines.join('\r\n');
    const lfNormalizedSnippet = lines.join('\n');

    // 模拟浏览器 textarea 将 CRLF 归一化为 LF，而 clipboardData 保留原始 CRLF
    fireEvent.change(textarea, {
      target: { value: `帮我检查这段 Windows 代码\n${lfNormalizedSnippet}` },
    });
    fireEvent.paste(textarea, {
      clipboardData: createClipboardData({ text: crlfSnippet }),
    });

    await screen.findByTestId('smart-paste-bar');
    fireEvent.click(screen.getByRole('button', { name: '折叠为文件附件卡片' }));

    await waitFor(() => {
      expect(screen.getByTestId('composer-chips')).toHaveTextContent(
        'clipboard-snippet.ts',
      );
      expect(textarea).toHaveValue('帮我检查这段 Windows 代码');
      expect(screen.queryByTestId('smart-paste-bar')).not.toBeInTheDocument();
    });
  });

  it('回归：同时粘贴 2 张图片后移除首图，智能粘贴条同步刷新为第 2 张图的预览与图生图交接数据', async () => {
    renderComposer();
    const textarea = screen.getByPlaceholderText(/向 Claw 提问/);

    const img1 = new File([new Uint8Array([1, 2, 3, 4])], 'first.png', {
      type: 'image/png',
    });
    const img2 = new File([new Uint8Array([9, 8, 7, 6, 5])], 'second.png', {
      type: 'image/png',
    });

    fireEvent.paste(textarea, {
      clipboardData: createClipboardData({ files: [img1, img2] }),
    });

    const bar = await screen.findByTestId('smart-paste-bar');
    expect(bar).toHaveTextContent('已读取剪贴板图片 ×2');
    expect(bar).toHaveTextContent('first.png');

    // 移除第 1 张图片 -> smartPaste 应切换到 second.png
    fireEvent.click(screen.getByRole('button', { name: '移除附件 first.png' }));

    await waitFor(() => {
      const updatedBar = screen.getByTestId('smart-paste-bar');
      expect(updatedBar).not.toHaveTextContent('×2');
      expect(updatedBar).toHaveTextContent('second.png');
    });

    // 验证粘贴条与胶囊均已刷新为 second.png，且点击“转去 AI 图生图”交接 second.png 而非已删除的 first.png
    const barThumb = within(screen.getByTestId('smart-paste-bar')).getByAltText(
      'second.png',
    ) as HTMLImageElement;
    const chipThumb = within(screen.getByTestId('composer-chips')).getByAltText(
      'second.png',
    ) as HTMLImageElement;
    expect(barThumb.src).toBe(chipThumb.src);
    expect(barThumb.src).toMatch(/^data:image\/png;base64,/);

    fireEvent.click(screen.getByRole('button', { name: '转去 AI 图生图' }));

    await waitFor(() => {
      expect(useWorkstationStore.getState().activeNavView).toBe('media');
      expect(useMediaStore.getState().activeTab).toBe('image');
      expect(useMediaStore.getState().handoffImageReference?.url).toBe(barThumb.src);
      expect(screen.queryByTestId('composer-chips')).not.toBeInTheDocument();
    });
  });

  it('发送消息后自动清理智能粘贴提示条', async () => {
    renderComposer();
    const textarea = screen.getByPlaceholderText(/向 Claw 提问/);
    const webUrl = 'https://example.com/spec';

    fireEvent.change(textarea, { target: { value: webUrl } });
    fireEvent.paste(textarea, {
      clipboardData: createClipboardData({ text: webUrl }),
    });
    expect(await screen.findByTestId('smart-paste-bar')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    await waitFor(() => {
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: webUrl }));
      expect(screen.queryByTestId('smart-paste-bar')).not.toBeInTheDocument();
    });
  });
});
