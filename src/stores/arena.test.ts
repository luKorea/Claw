import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resetBrowserDemoState } from '@/lib/browser-fallback';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import { resetArenaStoreForTest, useArenaStore } from '@/stores/arena';
import { useChatStore } from '@/stores/chat';
import { useConversationsStore } from '@/stores/conversations';
import { useSettingsStore } from '@/stores/settings';

describe('stores/arena (browser demo thinking & concurrency)', () => {
  beforeEach(() => {
    setBrowserFallbackOverrideForTest(true);
    resetBrowserDemoState();
    resetArenaStoreForTest();
    useChatStore.getState().clear();
    useConversationsStore.setState({ list: [], currentId: null, loading: false });
    useSettingsStore.setState({
      disabledProviders: [],
      defaultApprovalMode: 'ask',
      defaultThinkingBudget: 10_000,
    });
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
  });

  it('浏览器演示模式开启深度思考时先流式输出 thinking_delta 再输出 text_delta，并记录 reasoning_tokens', async () => {
    useArenaStore.getState().setModels(['claude-sonnet-4-6', 'gpt-5']);

    const observedThinkingBeforeText = new Map<string, boolean>();
    const unsub = useArenaStore.subscribe((state) => {
      for (const col of state.columns) {
        if (col.thinking.length > 0 && col.text.length === 0) {
          observedThinkingBeforeText.set(col.id, true);
        }
      }
    });

    try {
      await useArenaStore.getState().runAll('对比 Rust 与 Go 的并发原语', {
        thinkingBudget: 8000,
      });
    } finally {
      unsub();
    }

    const { columns, running } = useArenaStore.getState();
    expect(running).toBe(false);
    expect(columns).toHaveLength(2);

    for (const col of columns) {
      expect(col.status).toBe('done');
      expect(col.thinking.length).toBeGreaterThan(20);
      expect(col.text).toContain(col.model);
      expect(col.usage?.reasoning_tokens).toBeGreaterThan(0);
      expect(observedThinkingBeforeText.get(col.id)).toBe(true);
    }
  });

  it('浏览器演示模式未开启深度思考时不输出 thinking_delta，且支持单列重试保留思考设置', async () => {
    useArenaStore.getState().setModels(['claude-sonnet-4-6', 'MiniMax-M2.7']);

    await useArenaStore.getState().runAll('解释 React 19 Compiler', {
      thinkingBudget: null,
    });

    const { columns } = useArenaStore.getState();
    for (const col of columns) {
      expect(col.status).toBe('done');
      expect(col.thinking).toBe('');
      expect(col.text.length).toBeGreaterThan(20);
      expect(col.usage?.reasoning_tokens).toBeUndefined();
    }

    // 开启思考跑一轮后，retryColumn 复用上次的 thinkingBudget 配置
    await useArenaStore.getState().runAll('对比 FTS5 与向量检索', {
      thinkingBudget: 8000,
    });
    const secondColId = useArenaStore.getState().columns[1]!.id;
    await useArenaStore.getState().retryColumn(secondColId);

    const retried = useArenaStore.getState().columns.find((c) => c.id === secondColId);
    expect(retried?.status).toBe('done');
    expect(retried?.thinking.length).toBeGreaterThan(20);
    expect(retried?.text.length).toBeGreaterThan(20);
  });
});
