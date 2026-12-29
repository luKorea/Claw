import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';

import { runChatTurn, type EngineEvent } from '@/lib/chat-engine';
import { testCustomProviderChat } from '@/lib/customProviders';
import { listCustomProviderModels, setApiKey } from '@/lib/keyring';
import {
  generateImage,
  generateVideo,
  pollVideoGeneration,
  resetBrowserMediaDemoStateForTest,
} from '@/lib/media';
import { CustomProviderAdapter } from '@/lib/providers/custom';
import { resetBrowserDemoState } from '@/lib/browser-fallback';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import { BUILTIN_TOOLS } from '@/lib/tools/builtin';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
  type CustomProvider,
} from '@/stores/customProviders';
import type { ChatMessage, ContentBlock, Usage } from '@/types/claude';

const BASE_URL = process.env.CLAW_E2E_BASE_URL?.trim() ?? '';
const API_KEY = process.env.CLAW_E2E_API_KEY?.trim() ?? '';
const HAS_LIVE_ENV = Boolean(BASE_URL && API_KEY);

/** 生成合法的纯色 PNG（用于真实多模态视觉测试，不依赖外部图床）。 */
function makeSolidPngDataUrl(width: number, height: number, rgb: [number, number, number]): string {
  const rowLen = 1 + width * 3;
  const raw = Buffer.alloc(rowLen * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowLen;
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      raw[px] = rgb[0];
      raw[px + 1] = rgb[1];
      raw[px + 2] = rgb[2];
    }
  }

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (tag: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const type = Buffer.from(tag, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([type, data])), 0);
    return Buffer.concat([len, type, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

describe.runIf(HAS_LIVE_ENV)('Claw 2.0 Live Gateway E2E (Browser-Live + Agent Engine)', () => {
  let oaiProvider: CustomProvider;
  let anthropicProvider: CustomProvider;
  let discoveredModels: string[] = [];

  beforeAll(async () => {
    setBrowserFallbackOverrideForTest(true);
    resetBrowserDemoState();
    resetBrowserMediaDemoStateForTest();
    resetCustomProvidersStoreForTest();

    discoveredModels = await listCustomProviderModels({
      protocol: 'openai-compatible',
      baseUrl: BASE_URL,
      apiKey: API_KEY,
    });
    expect(discoveredModels.length).toBeGreaterThanOrEqual(10);

    oaiProvider = await useCustomProvidersStore.getState().createProvider({
      name: 'QuWork OpenAI E2E',
      protocol: 'openai-compatible',
      baseUrl: BASE_URL,
      modelIds: discoveredModels,
      selectedModelId: 'qwen3.8-flash',
      supportsThinking: true,
      supportsTools: true,
      streamMode: 'auto',
    });
    await setApiKey(oaiProvider.id, API_KEY);

    anthropicProvider = await useCustomProvidersStore.getState().createProvider({
      name: 'QuWork Anthropic E2E',
      protocol: 'anthropic-compatible',
      baseUrl: BASE_URL,
      modelIds: ['qwen3.8-flash'],
      selectedModelId: 'qwen3.8-flash',
      supportsThinking: true,
      supportsTools: true,
      streamMode: 'auto',
    });
    await setApiKey(anthropicProvider.id, API_KEY);
  }, 60_000);

  afterAll(() => {
    setBrowserFallbackOverrideForTest(null);
    resetBrowserDemoState();
    resetBrowserMediaDemoStateForTest();
    resetCustomProvidersStoreForTest();
  });

  it('1. 连通性探测同时通过 OpenAI 与 Anthropic 兼容协议', async () => {
    const oaiRes = await testCustomProviderChat({
      protocol: 'openai-compatible',
      streamMode: 'auto',
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      model: 'qwen3.8-flash',
    });
    expect(oaiRes.hasText).toBe(true);
    expect(oaiRes.preview?.toUpperCase()).toContain('OK');

    const antRes = await testCustomProviderChat({
      protocol: 'anthropic-compatible',
      streamMode: 'auto',
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      model: 'qwen3.8-flash',
    });
    expect(antRes.hasText).toBe(true);
    expect(antRes.preview?.toUpperCase()).toContain('OK');
  }, 45_000);

  it('2. OpenAI & Anthropic 流式对话 + 深度思考 + 尾部 Usage 完整捕获', async () => {
    const oaiAdapter = new CustomProviderAdapter(oaiProvider);
    let oaiText = '';
    let oaiThinking = '';
    let oaiUsage: Usage | null = null;
    for await (const ev of oaiAdapter.stream(
      {
        model: 'qwen3.8-flash',
        messages: [{ role: 'user', content: 'Say "Claw 2.0 Ready" in one short sentence.' }],
        max_tokens: 256,
        thinking: { budget_tokens: 4096 },
      },
      API_KEY,
      new AbortController().signal,
    )) {
      if (ev.type === 'text_delta') oaiText += ev.text;
      if (ev.type === 'thinking_delta') oaiThinking += ev.thinking;
      if (ev.type === 'usage') oaiUsage = ev.usage;
      if (ev.type === 'error') throw ev.error;
    }
    expect(oaiText.length).toBeGreaterThan(0);
    expect(oaiUsage).not.toBeNull();
    expect(oaiUsage!.input_tokens).toBeGreaterThan(0);
    expect(oaiUsage!.output_tokens).toBeGreaterThan(0);
    console.info(
      `[TS E2E OpenAI Stream] text=${JSON.stringify(oaiText.slice(0, 60))} thinkingLen=${oaiThinking.length} usage=${JSON.stringify(oaiUsage)}`,
    );

    const antAdapter = new CustomProviderAdapter(anthropicProvider);
    let antText = '';
    let antThinking = '';
    for await (const ev of antAdapter.stream(
      {
        model: 'qwen3.8-flash',
        messages: [{ role: 'user', content: 'Reply exactly: ANTHROPIC_OK' }],
        max_tokens: 128,
        thinking: { budget_tokens: 2048 },
      },
      API_KEY,
      new AbortController().signal,
    )) {
      if (ev.type === 'text_delta') antText += ev.text;
      if (ev.type === 'thinking_delta') antThinking += ev.thinking;
      if (ev.type === 'error') throw ev.error;
    }
    expect(antText).toContain('ANTHROPIC_OK');
    console.info(
      `[TS E2E Anthropic Stream] text=${JSON.stringify(antText.trim())} thinkingLen=${antThinking.length}`,
    );
  }, 60_000);

  it('3. Agent 2.0 多轮自主工具调用 + 审批门禁 + 文件补丁 Checkpoint', async () => {
    const history: ChatMessage[] = [
      {
        id: 'u_tool_1',
        role: 'user',
        content: [
          {
            type: 'text',
            text: 'Use read_file to inspect /Users/demo/projects/claw-client/package.json, then use edit_file to change "2.0.0" to "2.0.1" in that file, and finally report the new version.',
          },
        ],
        createdAt: Date.now(),
      },
    ];

    const approvals: string[] = [];
    const checkpoints: string[] = [];
    const events: EngineEvent[] = [];
    let counter = 0;
    let activeAssistant: ChatMessage | null = null;

    const selectedTools = BUILTIN_TOOLS.filter((t) =>
      ['read_file', 'edit_file', 'grep_search'].includes(t.name),
    );

    for await (const ev of runChatTurn({
      provider: oaiProvider.id,
      apiKey: API_KEY,
      model: 'qwen3.8-flash',
      system: 'You are a coding agent. Always call the requested tools directly.',
      thinking: null,
      maxTokens: 512,
      tools: selectedTools,
      history: () => history,
      nextAssistantId: () => `a_tool_${++counter}`,
      signal: new AbortController().signal,
      approvalMode: 'ask',
      workspaceRoot: '/Users/demo/projects/claw-client',
      conversationId: 'conv_demo_architecture',
      requestApproval: async (req) => {
        approvals.push(req.toolName);
        return 'allow-once';
      },
      onCheckpointCreated: (cpId) => {
        checkpoints.push(cpId);
      },
    })) {
      events.push(ev);
      if (ev.type === 'turn_start') {
        activeAssistant = {
          id: ev.messageId,
          role: 'assistant',
          content: [],
          createdAt: Date.now(),
        };
        history.push(activeAssistant);
      } else if (ev.type === 'text_delta' && activeAssistant) {
        const last = activeAssistant.content[activeAssistant.content.length - 1];
        if (last && last.type === 'text') last.text += ev.text;
        else activeAssistant.content.push({ type: 'text', text: ev.text });
      } else if (ev.type === 'tool_use_start' && activeAssistant) {
        activeAssistant.content.push({
          type: 'tool_use',
          id: ev.id,
          name: ev.name,
          input: {},
        });
      } else if (ev.type === 'tool_use_end' && activeAssistant) {
        const tu = activeAssistant.content.find(
          (b): b is Extract<ContentBlock, { type: 'tool_use' }> =>
            b.type === 'tool_use' && b.id === ev.id,
        );
        if (tu) tu.input = ev.input;
      } else if (ev.type === 'tool_result' && activeAssistant) {
        activeAssistant.content.push({
          type: 'tool_result',
          tool_use_id: ev.toolUseId,
          content: ev.content,
          is_error: ev.isError,
        });
      }
    }

    const errorEvents = events.filter((e) => e.type === 'error');
    expect(errorEvents).toEqual([]);
    const toolNames = events
      .filter((e): e is Extract<EngineEvent, { type: 'tool_executing' }> => e.type === 'tool_executing')
      .map((e) => e.name);
    expect(toolNames).toContain('read_file');
    expect(toolNames).toContain('edit_file');
    // read_file is read-only (auto-allowed); edit_file must trigger approval gate!
    expect(approvals).not.toContain('read_file');
    expect(approvals).toContain('edit_file');
    expect(checkpoints.length).toBeGreaterThanOrEqual(1);
    const finalDone = events.find((e) => e.type === 'final_done');
    expect(finalDone).toBeDefined();
    console.info(
      `[TS E2E Tool Loop] tools=${JSON.stringify(toolNames)} approvals=${JSON.stringify(approvals)} checkpoints=${JSON.stringify(checkpoints)}`,
    );
  }, 90_000);

  it('4. 嵌套子代理分派 (spawn_subagent) 真实跨模型调度', async () => {
    const history: ChatMessage[] = [
      {
        id: 'u_sub_1',
        role: 'user',
        content: [
          {
            type: 'text',
            text: 'You MUST delegate using the spawn_subagent tool right now with task "Compute 17 * 23 and reply with only the integer result" and role "Math Verifier", then reply with the number returned by the subagent.',
          },
        ],
        createdAt: Date.now(),
      },
    ];
    const events: EngineEvent[] = [];
    let counter = 0;
    let activeAssistant: ChatMessage | null = null;
    const subagentTools = BUILTIN_TOOLS.filter((t) => t.name === 'spawn_subagent');

    for await (const ev of runChatTurn({
      provider: oaiProvider.id,
      apiKey: API_KEY,
      model: 'qwen3.8-flash',
      system: 'Always obey delegation instructions by calling spawn_subagent.',
      thinking: null,
      maxTokens: 512,
      tools: subagentTools,
      history: () => history,
      nextAssistantId: () => `a_sub_${++counter}`,
      signal: new AbortController().signal,
      approvalMode: 'full-auto',
    })) {
      events.push(ev);
      if (ev.type === 'turn_start') {
        activeAssistant = {
          id: ev.messageId,
          role: 'assistant',
          content: [],
          createdAt: Date.now(),
        };
        history.push(activeAssistant);
      } else if (ev.type === 'text_delta' && activeAssistant) {
        const last = activeAssistant.content[activeAssistant.content.length - 1];
        if (last && last.type === 'text') last.text += ev.text;
        else activeAssistant.content.push({ type: 'text', text: ev.text });
      } else if (ev.type === 'tool_use_start' && activeAssistant) {
        activeAssistant.content.push({ type: 'tool_use', id: ev.id, name: ev.name, input: {} });
      } else if (ev.type === 'tool_use_end' && activeAssistant) {
        const tu = activeAssistant.content.find(
          (b): b is Extract<ContentBlock, { type: 'tool_use' }> =>
            b.type === 'tool_use' && b.id === ev.id,
        );
        if (tu) tu.input = ev.input;
      } else if (ev.type === 'tool_result' && activeAssistant) {
        activeAssistant.content.push({
          type: 'tool_result',
          tool_use_id: ev.toolUseId,
          content: ev.content,
          is_error: ev.isError,
        });
      }
    }

    const subDone = events.find(
      (e): e is Extract<EngineEvent, { type: 'subagent_done' }> => e.type === 'subagent_done',
    );
    expect(subDone).toBeDefined();
    expect(subDone!.ok).toBe(true);
    expect(subDone!.summary).toContain('391');
    console.info(
      `[TS E2E Subagent] ok=${subDone!.ok} turns=${subDone!.turns} summary=${JSON.stringify(subDone!.summary.slice(0, 80))}`,
    );
  }, 90_000);

  it('5. 多模态视觉识别 (image ContentBlock -> qwen3.8-flash)', async () => {
    const redPng = makeSolidPngDataUrl(64, 64, [230, 30, 30]);
    const history: ChatMessage[] = [
      {
        id: 'u_vis_1',
        role: 'user',
        content: [
          { type: 'text', text: 'What solid color is this image? Reply with one English word.' },
          {
            type: 'image',
            mime_type: 'image/png',
            data_url: redPng,
            name: 'solid-red.png',
          },
        ],
        createdAt: Date.now(),
      },
    ];

    let reply = '';
    for await (const ev of runChatTurn({
      provider: oaiProvider.id,
      apiKey: API_KEY,
      model: 'qwen3.8-flash',
      thinking: null,
      maxTokens: 128,
      tools: [],
      history: () => history,
      nextAssistantId: () => 'a_vis_1',
      signal: new AbortController().signal,
    })) {
      if (ev.type === 'text_delta') reply += ev.text;
      if (ev.type === 'error') throw new Error(ev.message);
    }
    expect(reply.toLowerCase()).toContain('red');
    console.info(`[TS E2E Vision] reply=${JSON.stringify(reply.trim())}`);
  }, 45_000);

  it('6. 多模型 Arena 并发竞技（qwen3.8-flash / deepseek-v4-flash / kimi-k2.5）', async () => {
    const arenaModels = ['qwen3.8-flash', 'deepseek-v4-flash', 'kimi-k2.5'];
    const adapter = new CustomProviderAdapter(oaiProvider);
    const results = await Promise.all(
      arenaModels.map(async (model) => {
        const started = Date.now();
        let text = '';
        let thinkingLen = 0;
        let usage: Usage | null = null;
        for await (const ev of adapter.stream(
          {
            model,
            messages: [{ role: 'user', content: 'In 8 words or less, define SQLite WAL mode.' }],
            max_tokens: 1024,
            thinking: null,
          },
          API_KEY,
          new AbortController().signal,
        )) {
          if (ev.type === 'text_delta') text += ev.text;
          if (ev.type === 'thinking_delta') thinkingLen += ev.thinking.length;
          if (ev.type === 'usage') usage = ev.usage;
          if (ev.type === 'error') throw ev.error;
        }
        return { model, ms: Date.now() - started, text: text.trim(), thinkingLen, usage };
      }),
    );

    for (const r of results) {
      console.info(
        `[TS E2E Arena] ${r.model}: ${r.ms}ms, thinkingLen=${r.thinkingLen}, tokens=${r.usage?.input_tokens ?? 0}/${r.usage?.output_tokens ?? 0}, text=${JSON.stringify(r.text.slice(0, 80))}`,
      );
      expect(r.text.length).toBeGreaterThan(0);
    }
  }, 90_000);

  it('7. 浏览器模式真实中转生图 + 视频提交与轮询（不再落入 SVG 假数据）', async () => {
    const img = await generateImage({
      provider: oaiProvider.id,
      model: 'qwen-image-2.0',
      mode: 't2i',
      prompt: 'Minimalist brushed titanium desk lamp in warm studio light',
      aspectRatio: '1:1',
      resolution: '1K',
      count: 1,
    });
    expect(img.status).toBe('succeeded');
    expect(img.outputUrls[0]).toMatch(/^https?:\/\//);
    console.info(`[TS E2E Live Browser Image] url=${img.outputUrls[0]?.slice(0, 90)}...`);

    const vid = await generateVideo({
      provider: oaiProvider.id,
      model: 'wan3.0-video',
      mode: 't2v',
      prompt: 'Soft ripples over dark slate water at dawn',
      aspectRatio: '16:9',
      resolution: '720p',
      durationSecs: 5,
    });
    expect(vid.status).not.toBe('failed');
    expect(vid.remoteTaskId).toBeTruthy();
    const polled = await pollVideoGeneration(vid.id);
    expect(['queued', 'running', 'succeeded']).toContain(polled.status);
    console.info(
      `[TS E2E Live Browser Video] taskId=${vid.remoteTaskId} polledStatus=${polled.status} progress=${polled.progress}%`,
    );
  }, 120_000);
});
