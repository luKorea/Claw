import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as TauriBridge from '@/lib/tauri-bridge';

vi.mock('@/lib/file-export', () => ({
  saveTextFileWithDialog: vi.fn(),
}));

vi.mock('@/lib/tauri-bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof TauriBridge>();
  return {
    ...actual,
    isTauriRuntime: vi.fn(() => false),
    tauriInvoke: vi.fn(),
  };
});

import {
  buildExportFilename,
  copyPngBlobToClipboard,
  escapeHtml,
  exportConversationToHtml,
  exportConversationToMarkdown,
  renderConversationToPngCard,
  saveExportedPngFile,
  saveExportedTextFile,
  selectExportMessages,
  wrapCanvasText,
} from '@/lib/conversation-export';
import {
  MAX_TAGS_PER_CONVERSATION,
  PRESET_CONVERSATION_TAGS,
  addConversationTag,
  collectConversationTagStats,
  getTagDotClass,
  getTagToneClass,
  parseConversationTags,
  serializeConversationTags,
  toggleConversationTag,
} from '@/lib/conversation-tags';
import { saveTextFileWithDialog } from '@/lib/file-export';
import { isTauriRuntime, tauriInvoke } from '@/lib/tauri-bridge';
import type { ChatMessage } from '@/types/claude';

const mockedSaveTextFileWithDialog = vi.mocked(saveTextFileWithDialog);
const mockedIsTauriRuntime = vi.mocked(isTauriRuntime);
const mockedTauriInvoke = vi.mocked(tauriInvoke);

const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function makeSampleMessages(): ChatMessage[] {
  return [
    {
      id: 'u1',
      parentId: null,
      role: 'user',
      content: [{ type: 'text', text: '请帮我设计一个高可用缓存架构' }],
      createdAt: Date.UTC(2026, 5, 1, 10, 0),
    },
    {
      id: 'a1',
      parentId: 'u1',
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: [
        { type: 'thinking', thinking: '先评估 L1 本地缓存与 L2 Redis 集群的一致性策略。' },
        {
          type: 'tool_use',
          id: 'tu-1',
          name: 'read_file',
          input: { path: 'src/cache.ts' },
        },
        {
          type: 'tool_result',
          tool_use_id: 'tu-1',
          content: 'export const TTL = 60;',
        },
        {
          type: 'text',
          text: '### 分层方案\n\n采用 **本地 LRU + Redis** 双层结构。\n\n```ts\nexport const ttlSeconds = 60;\n```',
        },
      ],
      createdAt: Date.UTC(2026, 5, 1, 10, 1),
    },
    {
      id: 'u2',
      parentId: 'a1',
      role: 'user',
      content: [{ type: 'text', text: '如何防止缓存击穿？' }],
      createdAt: Date.UTC(2026, 5, 1, 10, 2),
    },
    {
      id: 'a2',
      parentId: 'u2',
      role: 'assistant',
      model: 'claude-sonnet-4-6',
      content: [
        { type: 'text', text: '使用 `singleflight` 合并回源请求，并配合逻辑过期。' },
      ],
      createdAt: Date.UTC(2026, 5, 1, 10, 3),
    },
  ];
}

interface MockCanvasLog {
  fillStyles: string[];
  fillTexts: string[];
  scaleCalls: Array<[number, number]>;
  canvasSizes: Array<{ width: number; height: number }>;
}

function installMockCanvas2D(): MockCanvasLog {
  const log: MockCanvasLog = {
    fillStyles: [],
    fillTexts: [],
    scaleCalls: [],
    canvasSizes: [],
  };

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    contextId: string,
  ) {
    if (contextId !== '2d') return null;
    const readSize = () => ({ width: this.width, height: this.height });
    let currentFillStyle = '#000000';
    const fakeCtx = {
      font: '14px sans-serif',
      textBaseline: 'top',
      strokeStyle: '#000000',
      lineWidth: 1,
      get fillStyle() {
        return currentFillStyle;
      },
      set fillStyle(val: string) {
        currentFillStyle = val;
        log.fillStyles.push(val);
      },
      scale: (x: number, y: number) => {
        log.scaleCalls.push([x, y]);
        log.canvasSizes.push(readSize());
      },
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      clip: vi.fn(),
      fillText: (text: string) => {
        log.fillTexts.push(text);
      },
      measureText: (text: string) => ({ width: text.length * 10 }),
    };
    return fakeCtx as unknown as CanvasRenderingContext2D;
  });

  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    SAMPLE_PNG_DATA_URL,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
    cb(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
  });

  return log;
}

describe('conversation-tags', () => {
  it('安全解析、去重、截断 16 字并限制最多 6 个标签', () => {
    expect(parseConversationTags(null)).toEqual([]);
    expect(parseConversationTags('{invalid-json')).toEqual([]);
    expect(parseConversationTags('{"not":"array"}')).toEqual([]);

    const raw = JSON.stringify([
      ' #开发 ',
      '开发',
      'Architecture',
      'architecture',
      '超长标签名称测试超过十六个字符将被自动截断处理',
      '调研',
      '产品',
      '待跟进',
      '第七个会被截断',
      123,
    ]);
    const parsed = parseConversationTags(raw);
    expect(parsed).toHaveLength(MAX_TAGS_PER_CONVERSATION);
    expect(parsed[0]).toBe('开发');
    expect(parsed[1]).toBe('Architecture');
    expect(Array.from(parsed[2]!).length).toBe(16);
    expect(parsed).not.toContain('第七个会被截断');
  });

  it('序列化空列表返回 null，非空返回 JSON 字符串，并支持切换/添加与稳定配色', () => {
    expect(serializeConversationTags([])).toBeNull();
    expect(serializeConversationTags(['  ', '#'])).toBeNull();
    expect(serializeConversationTags(['架构', '开发'])).toBe('["架构","开发"]');

    const toggledOn = toggleConversationTag([], '架构');
    expect(toggledOn).toEqual(['架构']);
    expect(toggleConversationTag(toggledOn, '架构')).toEqual([]);

    expect(addConversationTag(['架构'], '架构')).toEqual({
      tags: ['架构'],
      added: false,
      reason: 'duplicate',
    });
    expect(addConversationTag([...PRESET_CONVERSATION_TAGS], '额外')).toEqual({
      tags: [...PRESET_CONVERSATION_TAGS],
      added: false,
      reason: 'limit',
    });

    expect(getTagToneClass('开发')).toContain('emerald');
    expect(getTagToneClass('架构')).toContain('blue');
    expect(getTagToneClass('自定义标签')).toBe(getTagToneClass('自定义标签'));
    expect(getTagDotClass('写作')).toContain('violet');

    const stats = collectConversationTagStats([
      { tags: JSON.stringify(['自定义A', '架构']) },
      { tags: JSON.stringify(['开发', '架构']) },
      { tags: null },
    ]);
    expect(stats).toEqual([
      { tag: '开发', count: 1 },
      { tag: '架构', count: 2 },
      { tag: '自定义A', count: 1 },
    ]);
  });
});

describe('conversation-export', () => {
  beforeEach(() => {
    mockedSaveTextFileWithDialog.mockReset();
    mockedIsTauriRuntime.mockReturnValue(false);
    mockedTauriInvoke.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('导出结构化 Markdown，精确控制思考过程折叠块、工具摘要与单条精选问答范围', () => {
    const messages = makeSampleMessages();

    const mdWithoutThinking = exportConversationToMarkdown({
      title: '缓存架构设计',
      model: 'claude-sonnet-4-6',
      messages,
      includeThinking: false,
      exportedAt: Date.UTC(2026, 5, 1, 12, 0),
    });
    expect(mdWithoutThinking).toContain('# 缓存架构设计');
    expect(mdWithoutThinking).toContain('整个会话 (4 条消息)');
    expect(mdWithoutThinking).toContain('`read_file` (完成)');
    expect(mdWithoutThinking).not.toContain('<summary>深度思考</summary>');

    const mdWithThinking = exportConversationToMarkdown({
      title: '缓存架构设计',
      model: 'claude-sonnet-4-6',
      messages,
      includeThinking: true,
      exportedAt: Date.UTC(2026, 5, 1, 12, 0),
    });
    expect(mdWithThinking).toContain('<details>\n<summary>深度思考</summary>');
    expect(mdWithThinking).toContain('先评估 L1 本地缓存与 L2 Redis 集群的一致性策略。');

    // 单条精选问答范围：选中 a2 时应自动配对前一条 u2
    const scoped = selectExportMessages(messages, 'a2');
    expect(scoped.isSingleScope).toBe(true);
    expect(scoped.messages.map((m) => m.id)).toEqual(['u2', 'a2']);

    const singleMd = exportConversationToMarkdown({
      title: '缓存架构设计',
      model: 'claude-sonnet-4-6',
      messages,
      focusMessageId: 'a2',
    });
    expect(singleMd).toContain('单条精选问答 (2 条消息)');
    expect(singleMd).toContain('如何防止缓存击穿？');
    expect(singleMd).not.toContain('请帮我设计一个高可用缓存架构');
  });

  it('导出独立单文件 HTML 支持浅色/深色主题且对所有输入执行严格 HTML 转义（零 XSS）', () => {
    expect(escapeHtml(`<script>alert("x")</script>'&`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&#39;&amp;',
    );

    const xssMessages: ChatMessage[] = [
      {
        id: 'x1',
        role: 'user',
        content: [
          {
            type: 'text',
            text: '<script>alert(1)</script> [点我](javascript:alert(2))',
          },
        ],
        createdAt: Date.UTC(2026, 5, 1, 9, 0),
      },
      {
        id: 'x2',
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '<img src=x onerror=alert(3)>' },
          {
            type: 'text',
            text: '安全示例：[官网](https://korealu.top)\n\n```html\n<svg onload=alert(4)>\n```',
          },
        ],
        createdAt: Date.UTC(2026, 5, 1, 9, 1),
      },
    ];

    const darkHtml = exportConversationToHtml({
      title: 'XSS <script> 测试',
      model: 'MiniMax-M2.7',
      messages: xssMessages,
      includeThinking: true,
      theme: 'dark',
    });

    expect(darkHtml).toContain('data-theme="dark"');
    expect(darkHtml).toContain('--bg: #181818');
    expect(darkHtml).toContain('--sheet: #202020');
    expect(darkHtml).toContain('<details class="thinking-block"><summary>深度思考</summary>');
    expect(darkHtml).toContain('由 Claw 导出');
    // 严格校验未注入任何未转义脚本或 javascript: 协议
    expect(darkHtml).not.toContain('<script>');
    expect(darkHtml).not.toContain('<img src=x onerror=');
    expect(darkHtml).not.toContain('<svg onload=');
    expect(darkHtml).not.toContain('href="javascript:');
    expect(darkHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(darkHtml).toContain('href="https://korealu.top"');

    const lightHtml = exportConversationToHtml({
      title: '浅色卡片',
      messages: xssMessages,
      theme: 'light',
    });
    expect(lightHtml).toContain('data-theme="light"');
    expect(lightHtml).toContain('--bg: #f7f7f7');
    expect(lightHtml).toContain('--sheet: #ffffff');
  });

  it('带属性与空格的围栏代码块（如 mermaid title="..."）在 HTML 与 Canvas PNG 中均正确解析且严格转义', async () => {
    const log = installMockCanvas2D();
    const messages: ChatMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [
          {
            type: 'text',
            text: [
              '以下是执行架构图：',
              '',
              '```mermaid title="Claw 2.0 Execution Architecture"',
              'flowchart LR',
              '  UI[Chat UI] --> Engine[Agent Loop]',
              '```',
              '',
              '```ts title="<script>evil()</script>"',
              'export const ok = true;',
              '```',
            ].join('\n'),
          },
        ],
        createdAt: Date.UTC(2026, 5, 1, 11, 0),
      },
    ];

    const html = exportConversationToHtml({
      title: '围栏代码块回归测试',
      model: 'claude-sonnet-4-6',
      messages,
      theme: 'light',
    });

    // 不得退化为字面反引号段落
    expect(html).not.toContain('```mermaid');
    expect(html).not.toContain('```ts');
    expect(html).toContain('<span class="code-lang">mermaid</span>');
    expect(html).toContain(
      '<span class="code-title">Claw 2.0 Execution Architecture</span>',
    );
    expect(html).toContain('flowchart LR');
    // title 中的 HTML 标签必须被严格转义
    expect(html).not.toContain('<script>evil()</script>');
    expect(html).toContain(
      '<span class="code-title">&lt;script&gt;evil()&lt;/script&gt;</span>',
    );

    await renderConversationToPngCard({
      title: '围栏代码块长图回归',
      model: 'claude-sonnet-4-6',
      messages,
      theme: 'dark',
    });
    expect(log.fillTexts.some((t) => t.includes('mermaid · Claw 2.0 Execution Architecture'))).toBe(
      true,
    );
    expect(log.fillTexts.some((t) => t.includes('flowchart LR'))).toBe(true);
    expect(log.fillTexts.some((t) => t.includes('```mermaid'))).toBe(false);
  });

  it('Canvas 2D 渲染 2x Retina 1600px 长图卡片，支持浅色/深色主题、中英文换行与单条精选模式', async () => {
    const log = installMockCanvas2D();
    const messages = makeSampleMessages();

    const lightCard = await renderConversationToPngCard({
      title: 'Claw 缓存架构设计实战',
      model: 'claude-sonnet-4-6',
      messages,
      includeThinking: true,
      theme: 'light',
      exportedAt: Date.UTC(2026, 5, 1, 12, 0),
    });

    expect(lightCard.logicalWidth).toBe(800);
    expect(lightCard.physicalWidth).toBe(1600);
    expect(lightCard.dpr).toBe(2);
    expect(lightCard.physicalHeight).toBe(lightCard.logicalHeight * 2);
    expect(lightCard.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(lightCard.blob).toBeInstanceOf(Blob);
    expect(log.scaleCalls[0]).toEqual([2, 2]);
    expect(log.canvasSizes[0]?.width).toBe(1600);
    expect(log.fillStyles).toContain('#f7f7f7');
    expect(log.fillStyles).toContain('#ffffff');
    expect(log.fillTexts.some((t) => t.includes('Claw 缓存架构设计实战'))).toBe(true);
    expect(log.fillTexts.some((t) => t.includes('深度思考'))).toBe(true);
    expect(log.fillTexts.some((t) => t.includes('多 Provider AI 桌面工作台'))).toBe(true);

    log.fillStyles.length = 0;
    log.fillTexts.length = 0;

    const darkSingleCard = await renderConversationToPngCard({
      title: '精选问答卡片',
      model: 'claude-sonnet-4-6',
      messages,
      focusMessageId: 'a2',
      theme: 'dark',
    });

    expect(darkSingleCard.physicalWidth).toBe(1600);
    expect(log.fillStyles).toContain('#181818');
    expect(log.fillStyles).toContain('#202020');
    expect(log.fillTexts.some((t) => t.includes('单条精选问答'))).toBe(true);
    expect(log.fillTexts.some((t) => t.includes('如何防止缓存击穿'))).toBe(true);
    expect(log.fillTexts.some((t) => t.includes('请帮我设计一个高可用缓存架构'))).toBe(false);
  });

  it('wrapCanvasText 正确折行中英文混排与超长无空格令牌', () => {
    const fakeCtx = {
      measureText: (t: string) => ({ width: t.length * 10 }),
    } as unknown as CanvasRenderingContext2D;

    const wrapped = wrapCanvasText(
      fakeCtx,
      '你好世界 HelloWorldVeryLongTokenWithoutSpaces 测试',
      120,
      10,
    );
    expect(wrapped.length).toBeGreaterThan(2);
    for (const line of wrapped) {
      expect(line.length * 10).toBeLessThanOrEqual(120);
    }
  });

  it('文件保存与剪贴板写入：支持 MD/HTML 对话框、Tauri PNG save_media_to_disk、ClipboardItem 与降级提示', async () => {
    expect(buildExportFilename('架构 / 评审?', 'markdown', false, Date.UTC(2026, 5, 2))).toMatch(
      /^架构-评审-\d{8}\.md$/,
    );
    expect(buildExportFilename('精选', 'image', true, Date.UTC(2026, 5, 2))).toMatch(
      /^精选-snippet-\d{8}\.png$/,
    );

    mockedSaveTextFileWithDialog.mockResolvedValue(true);
    const mdSave = await saveExportedTextFile({
      title: '设计文档',
      format: 'markdown',
      content: '# Hello',
    });
    expect(mdSave.saved).toBe(true);
    expect(mockedSaveTextFileWithDialog).toHaveBeenCalledWith(
      expect.objectContaining({ content: '# Hello' }),
    );

    mockedIsTauriRuntime.mockReturnValue(true);
    mockedTauriInvoke.mockResolvedValue('/Users/demo/Downloads/card.png');
    const pngSave = await saveExportedPngFile({
      title: '长图分享',
      dataUrl: SAMPLE_PNG_DATA_URL,
      blob: new Blob(['png'], { type: 'image/png' }),
    });
    expect(pngSave).toMatchObject({
      saved: true,
      path: '/Users/demo/Downloads/card.png',
      method: 'tauri',
    });
    expect(mockedTauriInvoke).toHaveBeenCalledWith('save_media_to_disk', {
      urlOrData: SAMPLE_PNG_DATA_URL,
      suggestedName: expect.stringMatching(/\.png$/),
    });

    // ClipboardItem 不可用时优雅返回降级提示
    const originalClipboardItem = (globalThis as Record<string, unknown>).ClipboardItem;
    delete (globalThis as Record<string, unknown>).ClipboardItem;
    const fallbackRes = await copyPngBlobToClipboard(
      new Blob(['png'], { type: 'image/png' }),
    );
    expect(fallbackRes.ok).toBe(false);
    expect(fallbackRes.fallbackReason).toContain('导出保存');

    // 模拟支持 ClipboardItem + navigator.clipboard.write
    const writeSpy = vi.fn().mockResolvedValue(undefined);
    class FakeClipboardItem {
      items: Record<string, Blob>;
      constructor(items: Record<string, Blob>) {
        this.items = items;
      }
    }
    (globalThis as Record<string, unknown>).ClipboardItem = FakeClipboardItem;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write: writeSpy, writeText: vi.fn().mockResolvedValue(undefined) },
    });

    const okRes = await copyPngBlobToClipboard(
      new Blob(['png'], { type: 'image/png' }),
    );
    expect(okRes.ok).toBe(true);
    expect(writeSpy).toHaveBeenCalledTimes(1);

    if (originalClipboardItem !== undefined) {
      (globalThis as Record<string, unknown>).ClipboardItem = originalClipboardItem;
    } else {
      delete (globalThis as Record<string, unknown>).ClipboardItem;
    }
  });
});
