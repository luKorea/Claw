import type Anthropic from '@anthropic-ai/sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import {
  inferFamilyFromId,
  inferModelEntry,
  inferModelModality,
  QUICK_PROVIDER_PRESETS,
} from '@/components/settings/providerCatalog';
import { restoreMessage } from '@/hooks/useConversations';
import { handleEngineEvent, resolveChatTools } from '@/hooks/useChat';
import { executeAutomationTask } from '@/lib/automation-runner';
import { getModelContextLimit } from '@/lib/compaction';
import { openExternalUrl, sanitizeExternalUrl } from '@/lib/external-links';
import { saveTextFileWithDialog } from '@/lib/file-export';
import { enrichMediaPromptWithLlm } from '@/lib/media';
import { resolveModelSupportsThinking } from '@/lib/model-routing';
import { calculateMessageUsageCostUsd, getModelPricing } from '@/lib/pricing';
import {
  accumulateSdkEvent,
  resolveAnthropicMaxTokens,
  toAnthropicMessages,
  type SdkAccumulatorState,
} from '@/lib/providers/anthropic';
import {
  buildCustomProviderRequestBody,
  CustomProviderAdapter,
  parseAnthropicSseBlockForBrowser,
} from '@/lib/providers/custom';
import { minimaxiAdapter } from '@/lib/providers/minimaxi';
import {
  flushToolAcc,
  parseSSEEvent,
  toOAIMessages,
  usesMaxCompletionTokens,
  type ToolAccEntry,
} from '@/lib/providers/openai-compatible';
import { mergeStreamUsage } from '@/lib/providers/types';
import {
  highlightCodeToHtml,
  resetShikiHighlighterForTest,
} from '@/lib/shiki-highlighter';
import {
  splitInlineThinkTags,
  ThinkTagStreamSplitter,
} from '@/lib/think-tag-parser';
import { executeBuiltinTool } from '@/lib/tools/executor';
import { resetApprovalsStoreForTest, useApprovalsStore } from '@/stores/approvals';
import { resetAutomationsStoreForTest, useAutomationsStore } from '@/stores/automations';
import { useChatStore } from '@/stores/chat';
import { useConversationsStore } from '@/stores/conversations';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
  type CustomProvider,
} from '@/stores/customProviders';
import {
  getActiveMemories,
  resetMemoriesStoreForTest,
  useMemoriesStore,
} from '@/stores/memories';
import { useModelsStore } from '@/stores/models';
import { isModelKnown, useSettingsStore } from '@/stores/settings';
import { resetSkillsStoreForTest, useSkillsStore } from '@/stores/skills';
import { useToolsStore } from '@/stores/tools';
import { makeCustomModelId } from '@/types/providers';

const mockedInvoke = vi.mocked(invoke);

describe('Claw 2.0 Core Engine Commercial Hardening', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    useChatStore.getState().clear();
    useConversationsStore.setState({ list: [], currentId: null, loading: false });
    resetApprovalsStoreForTest();
    resetAutomationsStoreForTest();
    resetCustomProvidersStoreForTest();
    resetMemoriesStoreForTest();
    resetSkillsStoreForTest();
    resetShikiHighlighterForTest();
    useToolsStore.setState({ disabled: ['write_file'] });
    useSettingsStore.setState({
      defaultModel: 'MiniMax-M2.7',
      quickModel: '',
      translationModel: '',
      defaultApprovalMode: 'ask',
      disabledProviders: [],
      providerHiddenModels: {},
      providerCustomModels: {},
      providerBaseUrlOverrides: {},
      webSearchProvider: 'duckduckgo',
      webSearchApiKey: '',
      webSearchBaseUrl: '',
      webSearchMaxResults: 5,
      webFetchEnabled: true,
    });
  });

  describe('external-links & file-export & shiki-highlighter & think-tag-parser', () => {
    it('sanitizeExternalUrl 仅放行 http/https/mailto 并拦截危险协议', async () => {
      expect(sanitizeExternalUrl('https://docs.anthropic.com/guide')).toBe(
        'https://docs.anthropic.com/guide',
      );
      expect(sanitizeExternalUrl('mailto:team@example.com')).toBe('mailto:team@example.com');
      expect(sanitizeExternalUrl('javascript:alert(1)')).toBeNull();
      expect(sanitizeExternalUrl('file:///etc/passwd')).toBeNull();
      expect(sanitizeExternalUrl('data:text/html,<h1>x</h1>')).toBeNull();

      const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
      await openExternalUrl('https://korealu.top');
      expect(openSpy).toHaveBeenCalledWith(
        'https://korealu.top/',
        '_blank',
        'noopener,noreferrer',
      );
      openSpy.mockClear();
      await openExternalUrl('javascript:alert(1)');
      expect(openSpy).not.toHaveBeenCalled();
      openSpy.mockRestore();
    });

    it('saveTextFileWithDialog 在浏览器模式降级为 Blob 下载并返回 true', async () => {
      const origCreate = URL.createObjectURL;
      const origRevoke = URL.revokeObjectURL;
      const createUrlSpy = vi.fn().mockReturnValue('blob:mock-url');
      const revokeUrlSpy = vi.fn();
      URL.createObjectURL = createUrlSpy;
      URL.revokeObjectURL = revokeUrlSpy;
      const clickSpy = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => {});

      try {
        const ok = await saveTextFileWithDialog({
          defaultPath: 'backup.json',
          content: '{"ok":true}',
        });
        expect(ok).toBe(true);
        expect(createUrlSpy).toHaveBeenCalledTimes(1);
        expect(clickSpy).toHaveBeenCalledTimes(1);
        expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-url');
      } finally {
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
        clickSpy.mockRestore();
      }
    });

    it('highlightCodeToHtml 懒加载 Shiki 高亮、命中缓存且未知语言回退 null', async () => {
      expect(await highlightCodeToHtml('hello', 'plaintext', 'light')).toBeNull();
      expect(await highlightCodeToHtml('hello', 'definitely-not-a-lang-xyz', 'dark')).toBeNull();

      const htmlLight = await highlightCodeToHtml('const x: number = 1;', 'ts', 'light');
      expect(htmlLight).toContain('<pre');
      expect(htmlLight).toContain('const');

      const htmlCached = await highlightCodeToHtml('const x: number = 1;', 'typescript', 'light');
      expect(htmlCached).toBe(htmlLight);
    });

    it('ThinkTagStreamSplitter 正确处理跨 chunk 标签拆分与 flush，splitInlineThinkTags 准确拆分', () => {
      const splitter = new ThinkTagStreamSplitter();
      const chunks = [
        ...splitter.push('前导'),
        ...splitter.push('<th'),
        ...splitter.push('ink>思'),
        ...splitter.push('考中</th'),
        ...splitter.push('ink>\n最终正文 a < b'),
        ...splitter.flush(),
      ];

      const thinking = chunks
        .filter((c) => c.type === 'thinking')
        .map((c) => c.text)
        .join('');
      const text = chunks
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('');
      expect(thinking).toBe('思考中');
      expect(text).toBe('前导\n最终正文 a < b');

      expect(splitInlineThinkTags('<think>第一步\n第二步</think>\n\n最终答案')).toEqual({
        thinking: '第一步\n第二步',
        text: '最终答案',
      });
      expect(splitInlineThinkTags('无思考标签正文')).toEqual({
        thinking: '',
        text: '无思考标签正文',
      });
    });
  });

  describe('流式协议保真：mergeStreamUsage / Anthropic / OpenAI / Custom / MiniMax', () => {
    it('mergeStreamUsage 绝不以 0 或 undefined 覆盖已捕获正数 input_tokens 与缓存字段', () => {
      const u1 = mergeStreamUsage(null, {
        input_tokens: 1500,
        output_tokens: 0,
        cache_read_input_tokens: 400,
        cache_creation_input_tokens: 200,
      });
      const u2 = mergeStreamUsage(u1, {
        input_tokens: 0,
        output_tokens: 320,
      });
      expect(u2).toEqual({
        input_tokens: 1500,
        output_tokens: 320,
        cache_read_input_tokens: 400,
        cache_creation_input_tokens: 200,
      });
    });

    it('Anthropic accumulateSdkEvent 保留 message_start input_tokens、signature_delta 与 redacted_thinking，toAnthropicMessages 完整回传', () => {
      const state: SdkAccumulatorState = {
        indexToToolId: new Map(),
        toolInputAcc: new Map(),
      };
      accumulateSdkEvent(state, {
        type: 'message_start',
        message: {
          usage: {
            input_tokens: 900,
            output_tokens: 1,
            cache_read_input_tokens: 300,
          },
        },
      } as unknown as Anthropic.MessageStreamEvent);

      const sigEvs = accumulateSdkEvent(state, {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'signature_delta', signature: 'sig_abc' },
      } as unknown as Anthropic.MessageStreamEvent);
      expect(sigEvs).toEqual([{ type: 'thinking_signature_delta', signature: 'sig_abc' }]);

      const redactedEvs = accumulateSdkEvent(state, {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'redacted_thinking', data: 'enc_xyz' },
      } as unknown as Anthropic.MessageStreamEvent);
      expect(redactedEvs).toEqual([{ type: 'redacted_thinking', data: 'enc_xyz' }]);

      const deltaEvs = accumulateSdkEvent(state, {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 210 },
      } as unknown as Anthropic.MessageStreamEvent);
      const usageEv = deltaEvs.find((e) => e.type === 'usage');
      expect(usageEv).toEqual({
        type: 'usage',
        usage: {
          input_tokens: 900,
          output_tokens: 210,
          cache_read_input_tokens: 300,
        },
      });

      const msgs = toAnthropicMessages([
        {
          role: 'assistant',
          content: 'done',
          thinkingBlocks: [
            { type: 'thinking', thinking: 'step 1', signature: 'sig_abc' },
            { type: 'thinking', thinking: 'unsigned-ignored' },
            { type: 'redacted_thinking', data: 'enc_xyz' },
          ],
          tool_calls: [{ id: 't1', name: 'read_file', arguments: { path: '/a' } }],
        },
      ]);
      const blocks = msgs[0]?.content as unknown as Array<Record<string, unknown>>;
      expect(blocks.map((b) => b.type)).toEqual([
        'thinking',
        'redacted_thinking',
        'text',
        'tool_use',
      ]);
      expect(blocks[0]).toMatchObject({ thinking: 'step 1', signature: 'sig_abc' });
      expect(blocks[1]).toMatchObject({ data: 'enc_xyz' });

      expect(resolveAnthropicMaxTokens(null, 2048)).toBe(2048);
      expect(resolveAnthropicMaxTokens({ budget_tokens: 10_000 }, 4096)).toBe(20_000);
    });

    it('OpenAI 兼容：toOAIMessages 回传 reasoning_content；o3/gpt-5 用 max_completion_tokens + reasoning_effort；分片 tool_calls 不丢调用', () => {
      const oaiMsgs = toOAIMessages([
        {
          role: 'assistant',
          content: '',
          reasoning_content: '需要先读文件',
          tool_calls: [{ id: 'tc_1', name: 'read_file', arguments: { path: 'a.ts' } }],
        },
      ]);
      expect(oaiMsgs[0]).toMatchObject({
        role: 'assistant',
        reasoning_content: '需要先读文件',
      });

      expect(usesMaxCompletionTokens('gpt-5')).toBe(true);
      expect(usesMaxCompletionTokens('o3-mini')).toBe(true);
      expect(usesMaxCompletionTokens('o4-mini')).toBe(true);
      expect(usesMaxCompletionTokens('gpt-4o')).toBe(false);
      expect(usesMaxCompletionTokens('deepseek-chat')).toBe(false);

      const customProvider: CustomProvider = {
        id: 'custom:oai',
        name: 'OAI Relay',
        protocol: 'openai-compatible',
        baseUrl: 'https://relay.example.com/v1',
        modelIds: ['gpt-5', 'gpt-4o'],
        selectedModelId: 'gpt-5',
        enabled: true,
        supportsThinking: true,
        supportsTools: true,
        streamMode: 'stream',
        createdAt: 0,
        updatedAt: 0,
      };
      const gpt5Body = buildCustomProviderRequestBody(customProvider, {
        model: 'gpt-5',
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 4096,
        thinking: { budget_tokens: 10_000 },
      });
      expect(gpt5Body.max_completion_tokens).toBe(4096);
      expect(gpt5Body.max_tokens).toBeUndefined();
      expect(gpt5Body.reasoning_effort).toBe('medium');

      const gpt4oBody = buildCustomProviderRequestBody(customProvider, {
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 4096,
        thinking: { budget_tokens: 10_000 },
      });
      expect(gpt4oBody.max_tokens).toBe(4096);
      expect(gpt4oBody.max_completion_tokens).toBeUndefined();
      expect(gpt4oBody.reasoning_effort).toBeUndefined();

      // 分片 tool_calls：chunk 1 仅 id，chunk 2 空串 id + name，chunk 3 args，EOF 无 [DONE] 仍 flush
      const acc = new Map<number, ToolAccEntry>();
      const splitter = new ThinkTagStreamSplitter();
      const e1 = parseSSEEvent(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '<th', tool_calls: [{ index: 0, id: 'call_1' }] } }] })}\n\n`,
        acc,
        splitter,
      );
      const e2 = parseSSEEvent(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'ink>推演</think>答', tool_calls: [{ index: 0, id: '', function: { name: 'read_file' } }] } }] })}\n\n`,
        acc,
        splitter,
      );
      const e3 = parseSSEEvent(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":"/x"}' } }] } }] })}\n\n`,
        acc,
        splitter,
      );
      const tail = flushToolAcc(acc);

      const all = [...e1, ...e2, ...e3, ...tail];
      expect(all).toContainEqual({ type: 'thinking_delta', thinking: '推演' });
      expect(all).toContainEqual({ type: 'text_delta', text: '答' });
      expect(all).toContainEqual({ type: 'tool_use_start', id: 'call_1', name: 'read_file' });
      expect(all).toContainEqual({
        type: 'tool_use_end',
        id: 'call_1',
        input: { path: '/x' },
      });
    });

    it('streamViaTauri 在后端未发 done 直接 Ok(()) 返回时不死锁，且预中止信号立即退出', async () => {
      // 1. 预中止 signal：直接不调 invoke
      const preAborted = new AbortController();
      preAborted.abort();
      const eventsAborted: unknown[] = [];
      for await (const ev of minimaxiAdapter.stream(
        { model: 'MiniMax-M2.7', messages: [], max_tokens: 100 },
        'sk-cp-test',
        preAborted.signal,
      )) {
        eventsAborted.push(ev);
      }
      expect(mockedInvoke).not.toHaveBeenCalled();
      expect(eventsAborted).toEqual([]);

      // 2. Rust 命令直接 resolve（未发 done/error）：.finally() 正常结束循环绝不挂起
      mockedInvoke.mockResolvedValueOnce(undefined);
      const provider: CustomProvider = {
        id: 'custom:empty',
        name: 'Empty',
        protocol: 'openai-compatible',
        baseUrl: 'https://relay.example.com/v1',
        modelIds: ['m1'],
        selectedModelId: 'm1',
        enabled: true,
        supportsThinking: true,
        supportsTools: true,
        streamMode: 'stream',
        createdAt: 0,
        updatedAt: 0,
      };
      const adapter = new CustomProviderAdapter(provider);
      const eventsEmpty: unknown[] = [];
      for await (const ev of adapter.stream(
        { model: 'm1', messages: [{ role: 'user', content: 'hi' }], max_tokens: 100 },
        'sk-test',
        new AbortController().signal,
      )) {
        eventsEmpty.push(ev);
      }
      expect(eventsEmpty).toEqual([]);

      // 3. 浏览器 Anthropic SSE 解析器提取 message_start usage 且不被 message_delta 归零
      const sseState = {
        indexToToolId: new Map<number, string>(),
        toolInputAcc: new Map<string, string>(),
        capturedUsage: null,
      };
      const evStart = parseAnthropicSseBlockForBrowser(
        `data: ${JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 777, output_tokens: 0, cache_read_input_tokens: 120 } } })}`,
        sseState,
      );
      const evDelta = parseAnthropicSseBlockForBrowser(
        `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 88 } })}`,
        sseState,
      );
      expect(evStart[0]).toEqual({
        type: 'usage',
        usage: { input_tokens: 777, output_tokens: 0, cache_read_input_tokens: 120 },
      });
      expect(evDelta[0]).toEqual({
        type: 'usage',
        usage: { input_tokens: 777, output_tokens: 88, cache_read_input_tokens: 120 },
      });
    });
  });

  describe('模型能力推断、定价、上下文窗口与设置级联清理', () => {
    it('providerCatalog 精准识别 68 实测模型模态、分组与思考能力，custom 预设默认 supportsThinking=true', () => {
      const customPreset = QUICK_PROVIDER_PRESETS.find((p) => p.id === 'custom');
      expect(customPreset?.supportsThinking).toBe(true);

      // 视频模型
      expect(inferModelModality('happywan')).toBe('video');
      expect(inferModelModality('MiniMax-H3')).toBe('video');
      expect(inferModelModality('happyhorse-1.0')).toBe('video');
      expect(inferModelModality('viduq3-pro')).toBe('video');
      expect(inferModelModality('wan3.0-video')).toBe('video');

      // 图像模型
      expect(inferModelModality('gpt-image-2.5')).toBe('image');
      expect(inferModelModality('wan2.7-image')).toBe('image');
      expect(inferModelModality('wanx-v1')).toBe('image');
      expect(inferModelModality('Doubao-Seedream-5.0')).toBe('image');
      expect(inferModelModality('mj-v6')).toBe('image');

      // 非对话过滤（moderation / realtime / ocr 不混入 chat）
      expect(inferModelModality('omni-moderation-latest')).toBe('other');
      expect(inferModelModality('gpt-4o-realtime-preview')).toBe('other');
      expect(inferModelModality('deepseek-ocr')).toBe('other');

      // 思考推理识别
      for (const id of [
        'deepseek-v4-pro',
        'deepseek-flash',
        'qwen3.8-flash',
        'qwen4-max',
        'kimi-k2.5',
        'kimi-k3',
        'glm-5',
        'glm-4.5',
        'glm-z1',
        'Doubao-Seed-2.0-pro',
        'MiniMax-M2.5',
        'MiniMax-M4',
        'gemini-2.5-pro',
        'gemini-3-flash',
        'o3-mini',
        'gpt-5',
      ]) {
        expect(inferModelEntry(id).supportsThinking, id).toBe(true);
      }

      // 分组
      expect(inferFamilyFromId('kimi-k3')).toBe('Kimi');
      expect(inferFamilyFromId('glm-5')).toBe('GLM 智谱');
      expect(inferFamilyFromId('viduq3-pro')).toBe('Vidu');
      expect(inferFamilyFromId('happyhorse-1.0')).toBe('HappyHorse');
      expect(inferFamilyFromId('mimo-v2')).toBe('MiMo');
    });

    it('resolveModelSupportsThinking 即使旧自定义 Provider 标记 supportsThinking=false 仍按模型能力推断开启', () => {
      useCustomProvidersStore.setState({
        providers: [
          {
            id: 'custom:relay',
            name: 'Relay',
            protocol: 'openai-compatible',
            baseUrl: 'https://llm.quwork.cn/v1',
            modelIds: ['deepseek-v4-pro', 'gpt-4o'],
            selectedModelId: 'deepseek-v4-pro',
            enabled: true,
            supportsThinking: false,
            supportsTools: true,
            streamMode: 'auto',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        hydrated: true,
      });

      expect(resolveModelSupportsThinking('custom-model:relay:deepseek-v4-pro')).toBe(true);
      expect(resolveModelSupportsThinking('custom-model:relay:gpt-4o')).toBe(false);
    });

    it('pricing & compaction 解析 custom-model:*、主流模型费率/窗口并计入 cache_creation_input_tokens', () => {
      const customGemini = makeCustomModelId('custom:relay', 'gemini-2.5-pro');
      expect(getModelPricing(customGemini).inputPerMillion).toBe(1.25);
      expect(getModelContextLimit(customGemini)).toBe(1_000_000);
      expect(getModelContextLimit('gpt-4.1')).toBe(1_047_576);
      expect(getModelContextLimit('kimi-k3')).toBe(256_000);

      const cost = calculateMessageUsageCostUsd('claude-sonnet-4-6', {
        input_tokens: 1_000_000,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 1_000_000,
      });
      // 1M normal input ($3) + 1M cache creation ($3.75) = $6.75
      expect(cost).toBeCloseTo(6.75, 4);
    });

    it('isModelKnown 放行动态拉取模型，removeProvider 级联清理悬空引用并兜底 defaultModel', async () => {
      useModelsStore.getState().setIds('openai', ['o4-mini-2026']);
      expect(isModelKnown('o4-mini-2026')).toBe(true);
      useSettingsStore.getState().setDefaultModel('o4-mini-2026');
      expect(useSettingsStore.getState().defaultModel).toBe('o4-mini-2026');

      useCustomProvidersStore.setState({
        providers: [
          {
            id: 'custom:dead',
            name: 'DeadRelay',
            protocol: 'openai-compatible',
            baseUrl: 'https://dead.example.com/v1',
            modelIds: ['m1'],
            selectedModelId: 'm1',
            enabled: true,
            supportsThinking: true,
            supportsTools: true,
            streamMode: 'auto',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        hydrated: true,
      });
      useSettingsStore.setState({
        defaultModel: 'custom-model:dead:m1',
        quickModel: 'custom-model:dead:m1',
        disabledProviders: ['custom:dead'],
        providerHiddenModels: { 'custom:dead': ['m1'] },
        providerCustomModels: { 'custom:dead': ['m2'] },
      });
      mockedInvoke.mockResolvedValueOnce(undefined);

      await useCustomProvidersStore.getState().removeProvider('custom:dead');
      const s = useSettingsStore.getState();
      expect(s.defaultModel).toBe('MiniMax-M2.7');
      expect(s.quickModel).toBe('');
      expect(s.disabledProviders).toEqual([]);
      expect(s.providerHiddenModels['custom:dead']).toBeUndefined();
      expect(s.providerCustomModels['custom:dead']).toBeUndefined();
    });
  });

  describe('持久化、消息恢复、Web Search / Fetch 双向同步、Memory/Skills/Approvals', () => {
    it('restoreMessage 完整还原 thinking / tool_calls / tool_results 与纯文本 content', () => {
      const restored = restoreMessage({
        id: 'm1',
        conversation_id: 'c1',
        parent_id: 'u1',
        role: 'assistant',
        content: JSON.stringify([{ type: 'text', text: '正在查询' }]),
        thinking: '先调用工具',
        tool_calls: JSON.stringify([
          { type: 'tool_use', id: 'tu_1', name: 'read_file', input: { path: 'a.ts' } },
        ]),
        tool_results: JSON.stringify([
          { type: 'tool_result', tool_use_id: 'tu_1', content: 'file body', is_error: false },
        ]),
        attachments: null,
        model: 'claude-sonnet-4-6',
        usage: JSON.stringify({ input_tokens: 100, output_tokens: 50 }),
        created_at: 10,
      });
      expect(restored.content.map((b) => b.type)).toEqual([
        'thinking',
        'text',
        'tool_use',
        'tool_result',
      ]);
      expect(restored.usage).toEqual({ input_tokens: 100, output_tokens: 50 });

      const plainRestored = restoreMessage({
        id: 'm2',
        conversation_id: 'c1',
        parent_id: null,
        role: 'user',
        content: '纯文本旧消息',
        thinking: null,
        tool_calls: null,
        tool_results: null,
        model: null,
        usage: null,
        created_at: 1,
      });
      expect(plainRestored.content).toEqual([{ type: 'text', text: '纯文本旧消息' }]);
    });

    it('appendContentBlock 不篡改 streaming；text_delta 合并到最后一个块；aborted 落库部分内容', async () => {
      useChatStore.getState().setConversation('c1', []);
      useChatStore.getState().appendMessage({
        id: 'a1',
        role: 'assistant',
        content: [{ type: 'text', text: '第一段' }],
        streaming: false,
        createdAt: 1,
      });
      useChatStore.getState().appendContentBlock('a1', {
        type: 'tool_use',
        id: 'tu_1',
        name: 'read_file',
        input: {},
      });
      expect(useChatStore.getState().messages[0]?.streaming).toBe(false);

      await handleEngineEvent(
        { type: 'text_delta', messageId: 'a1', text: '第二段' },
        { onToolResult: vi.fn(), onPersist: vi.fn() },
      );
      expect(useChatStore.getState().messages[0]?.content.map((b) => b.type)).toEqual([
        'text',
        'tool_use',
        'text',
      ]);

      // aborted 对已有部分内容的 streaming 消息调用 onPersist 并结束 streaming
      useChatStore.getState().updateMessage('a1', (m) => ({ ...m, streaming: true }));
      const onPersist = vi.fn();
      await handleEngineEvent(
        { type: 'aborted' },
        { onToolResult: vi.fn(), onPersist },
      );
      expect(onPersist).toHaveBeenCalledTimes(1);
      expect(useChatStore.getState().messages[0]?.streaming).toBe(false);
    });

    it('webFetchEnabled 与 tools.disabled 双向同步并在 resolveChatTools 与 executor 双重拦截', async () => {
      useSettingsStore.getState().setWebFetchEnabled(false);
      expect(useToolsStore.getState().disabled).toContain('web_fetch');

      mockedInvoke.mockResolvedValueOnce([]); // list_mcp_tools
      const tools = await resolveChatTools([]);
      expect(tools.some((t) => t.name === 'web_fetch')).toBe(false);

      const res = await executeBuiltinTool('web_fetch', { url: 'https://example.com' });
      expect(res.ok).toBe(false);
      expect(res.content).toContain('禁用');

      useToolsStore.getState().setDisabled('web_fetch', false);
      expect(useSettingsStore.getState().webFetchEnabled).toBe(true);
    });

    it('web_search 接线完整搜索引擎配置与安全 keyring key', async () => {
      useSettingsStore.setState({
        webSearchProvider: 'tavily',
        webSearchMaxResults: 8,
        webSearchBaseUrl: 'https://api.tavily.com',
      });
      mockedInvoke.mockImplementation(async (cmd) => {
        if (cmd === 'get_api_key') return 'tvly-secret-key';
        if (cmd === 'web_search') {
          return [{ title: 'T', url: 'https://t.dev', snippet: 'S' }];
        }
        return undefined;
      });

      const res = await executeBuiltinTool('web_search', { query: 'Claw 2.0' });
      expect(res.ok).toBe(true);
      expect(mockedInvoke).toHaveBeenCalledWith('get_api_key', {
        provider: 'web_search_tavily',
      });
      expect(mockedInvoke).toHaveBeenCalledWith('web_search', {
        query: 'Claw 2.0',
        maxResults: 8,
        provider: 'tavily',
        apiKey: 'tvly-secret-key',
        baseUrl: 'https://api.tavily.com',
      });
    });

    it('Memory togglePin 持久化并在 getActiveMemories 置顶排序；Skills deleteSkill 生效；Approvals 按会话清空', async () => {
      useMemoriesStore.setState({
        memories: [
          {
            id: 'm1',
            scope: 'global',
            category: 'fact',
            content: '普通记忆',
            enabled: true,
            pinned: false,
            createdAt: 1,
            updatedAt: 20,
          },
          {
            id: 'm2',
            scope: 'global',
            category: 'preference',
            content: '重要记忆',
            enabled: true,
            pinned: false,
            createdAt: 1,
            updatedAt: 10,
          },
        ],
        hydrated: true,
      });

      mockedInvoke.mockResolvedValueOnce({
        id: 'm2',
        scope: 'global',
        category: 'preference',
        content: '重要记忆',
        enabled: true,
        pinned: true,
        createdAt: 1,
        updatedAt: 10,
      });

      await useMemoriesStore.getState().togglePin('m2', true);
      expect(mockedInvoke).toHaveBeenCalledWith('toggle_memory_pin', {
        id: 'm2',
        pinned: true,
      });
      expect(getActiveMemories().map((m) => m.id)).toEqual(['m2', 'm1']);

      // Skills deleteSkill
      useSkillsStore.setState({
        skills: [
          {
            id: 's1',
            name: 'custom-skill',
            description: 'd',
            source: 'global',
            path: '/tmp/skills/custom-skill/SKILL.md',
            updatedAt: 1,
          },
        ],
        selectedSkillNames: ['custom-skill'],
      });
      mockedInvoke.mockResolvedValueOnce(undefined);
      await useSkillsStore.getState().deleteSkill('/tmp/skills/custom-skill/SKILL.md');
      expect(useSkillsStore.getState().skills).toEqual([]);
      expect(useSkillsStore.getState().selectedSkillNames).toEqual([]);

      // Approvals 按会话重置 sessionAllowedTools
      useApprovalsStore.getState().syncConversationSession('conv_A');
      useApprovalsStore.getState().allowToolForSession('run_shell');
      expect(useApprovalsStore.getState().sessionAllowedTools).toEqual(['run_shell']);
      useApprovalsStore.getState().syncConversationSession('conv_B');
      expect(useApprovalsStore.getState().sessionAllowedTools).toEqual([]);
    });

    it('executeAutomationTask 真实建会话并记录失败/成功运行；enrichMediaPromptWithLlm 无可用模型时平滑回退本地', async () => {
      mockedInvoke.mockImplementation(async (cmd) => {
        if (cmd === 'list_configured_providers') return [];
        if (cmd === 'record_automation_run') {
          return {
            id: 'arun_1',
            automationId: 'auto_1',
            status: 'failed',
            startedAt: 1,
            finishedAt: 2,
          };
        }
        return undefined;
      });

      const autoRes = await executeAutomationTask({
        id: 'auto_1',
        name: '每日巡检',
        cronExpr: '0 9 * * *',
        prompt: '检查状态',
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      });
      expect(autoRes.ok).toBe(false);
      expect(autoRes.conversationId).toBeNull();
      expect(useAutomationsStore.getState().runningIds).toEqual([]);

      const enriched = await enrichMediaPromptWithLlm('一座混凝土建筑', 'image');
      expect(enriched.usedLlm).toBe(false);
      expect(enriched.prompt).toContain('一座混凝土建筑');
    });

    it('executeAutomationTask 成功路径真实创建会话、执行流式模型、落库消息并记录 conversationId 与摘要', async () => {
      useCustomProvidersStore.setState({
        providers: [
          {
            id: 'custom:auto_gw',
            name: 'AutoGW',
            protocol: 'openai-compatible',
            baseUrl: 'https://relay.example.com/v1',
            modelIds: ['deepseek-v4-pro'],
            selectedModelId: 'deepseek-v4-pro',
            enabled: true,
            supportsThinking: true,
            supportsTools: true,
            streamMode: 'stream',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        hydrated: true,
      });

      const savedMessages: Array<Record<string, unknown>> = [];
      const recordedRuns: Array<Record<string, unknown>> = [];

      mockedInvoke.mockImplementation(async (cmd, args) => {
        if (cmd === 'list_configured_providers') return [];
        if (cmd === 'list_mcp_tools') return [];
        if (cmd === 'get_api_key') return 'sk-auto-key';
        if (cmd === 'create_conversation') {
          return {
            id: 'conv_auto_99',
            title: '[自动化] 每日巡检',
            model: 'custom-model:auto_gw:deepseek-v4-pro',
            system_prompt: null,
            thinking_enabled: 0,
            thinking_budget: null,
            created_at: 100,
            updated_at: 100,
          };
        }
        if (cmd === 'get_conversation') {
          return {
            id: 'conv_auto_99',
            title: '[自动化] 每日巡检',
            model: 'custom-model:auto_gw:deepseek-v4-pro',
            system_prompt: null,
            thinking_enabled: 0,
            thinking_budget: null,
            created_at: 100,
            updated_at: 101,
          };
        }
        if (cmd === 'save_message') {
          const input = (args as { input: Record<string, unknown> }).input;
          savedMessages.push(input);
          return input;
        }
        if (cmd === 'stream_custom_provider') {
          const payload = args as { onEvent: { onmessage?: (ev: unknown) => void } };
          payload.onEvent.onmessage?.({
            event: 'textDelta',
            data: { text: '工作区巡检完毕：一切正常。' },
          });
          payload.onEvent.onmessage?.({
            event: 'usage',
            data: { usage: { input_tokens: 80, output_tokens: 24 } },
          });
          payload.onEvent.onmessage?.({
            event: 'done',
            data: { stopReason: 'stop' },
          });
          return undefined;
        }
        if (cmd === 'record_automation_run') {
          const input = (args as { input: Record<string, unknown> }).input;
          recordedRuns.push(input);
          return {
            id: String(input.id ?? 'arun_x'),
            automationId: String(input.automationId ?? 'auto_ok'),
            status: input.status,
            startedAt: Number(input.startedAt ?? 1),
            finishedAt: input.finishedAt ?? null,
            summary: input.summary ?? null,
            conversationId: input.conversationId ?? null,
            errorMessage: input.errorMessage ?? null,
          };
        }
        return undefined;
      });

      const res = await executeAutomationTask({
        id: 'auto_ok',
        name: '每日巡检',
        cronExpr: '0 9 * * *',
        prompt: '汇报项目健康状态',
        model: 'custom-model:auto_gw:deepseek-v4-pro',
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      });

      expect(res.ok).toBe(true);
      expect(res.conversationId).toBe('conv_auto_99');
      expect(res.summary).toContain('工作区巡检完毕');
      expect(savedMessages.some((m) => m.role === 'user')).toBe(true);
      expect(savedMessages.some((m) => m.role === 'assistant')).toBe(true);
      const finalRun = recordedRuns[recordedRuns.length - 1];
      expect(finalRun).toMatchObject({
        automationId: 'auto_ok',
        status: 'success',
        conversationId: 'conv_auto_99',
      });
    });
  });
});
