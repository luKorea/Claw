/**
 * Claw 2.0 工作台启动编排 Hook
 *
 * 在应用根组件调用一次，负责：
 * 1. 并发 hydrate 工作区、Agent Profiles、Skills、知识库、长期记忆、定时自动化、MCP Server 与自定义 Provider；
 * 2. 自动探测本机 Ollama / LM Studio 模型；
 * 3. 注册 Tauri 实时事件监听（`shell-output`、`automation-due`、`spotlight-promote`）并在卸载时清理。
 */

import { useEffect, useRef } from 'react';

import { useAgentsStore } from '@/stores/agents';
import { useApprovalsStore } from '@/stores/approvals';
import { useAutomationsStore } from '@/stores/automations';
import { useCustomProvidersStore } from '@/stores/customProviders';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMcpServersStore } from '@/stores/mcpServers';
import { useMemoriesStore } from '@/stores/memories';
import { useSkillsStore } from '@/stores/skills';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useWorkstationStore } from '@/stores/workstation';
import {
  onAutomationDue,
  onShellOutput,
  onSpotlightPromote,
  sendDesktopNotification,
} from '@/lib/workstation';
import { now, uuid } from '@/lib/utils';
import type { AutomationDueEvent } from '@/types/workstation';

export interface WorkstationBootstrapOptions {
  /** 可选：收到 `automation-due` 事件时的自定义执行回调（未传则记录运行日志并通知） */
  onExecuteAutomation?: (event: AutomationDueEvent) => Promise<{
    summary?: string;
    conversationId?: string | null;
  }>;
}

/**
 * 一次性初始化全部 Claw 2.0 工作台 store 并挂载事件总线。
 */
export function useWorkstationBootstrap(options: WorkstationBootstrapOptions = {}): void {
  const onExecuteRef = useRef(options.onExecuteAutomation);
  onExecuteRef.current = options.onExecuteAutomation;

  const activeWorkspaceRoot = useWorkspacesStore((s) => {
    const active = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
    return active?.rootPath ?? null;
  });

  // 1. 首次启动并发 hydrate 全量工作台实体与本地模型
  useEffect(() => {
    let disposed = false;

    const bootstrap = async () => {
      await Promise.allSettled([
        useWorkspacesStore.getState().hydrate(),
        useAgentsStore.getState().hydrate(),
        useKnowledgeStore.getState().hydrate(),
        useMemoriesStore.getState().hydrate(),
        useAutomationsStore.getState().hydrate(),
        useMcpServersStore.getState().hydrate(),
        useCustomProvidersStore.getState().hydrate(),
        useWorkstationStore.getState().refreshLocalModels(),
      ]);

      if (disposed) return;

      const wsState = useWorkspacesStore.getState();
      const root =
        wsState.workspaces.find((w) => w.id === wsState.activeWorkspaceId)?.rootPath ?? null;
      await useSkillsStore.getState().hydrate(root, { force: true }).catch(() => {});
    };

    void bootstrap();

    return () => {
      disposed = true;
    };
  }, []);

  // 2. 切换工作区时同步刷新工作区级 Skills
  useEffect(() => {
    if (!useWorkspacesStore.getState().hydrated) return;
    void useSkillsStore.getState().hydrate(activeWorkspaceRoot, { force: true });
  }, [activeWorkspaceRoot]);

  // 3. 绑定 Tauri / Browser 事件流（shell-output / automation-due / spotlight-promote）
  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];

    const register = async () => {
      const offShell = await onShellOutput((event) => {
        if (!active) return;
        useApprovalsStore.getState().appendShellOutput(event);
      });
      unlisteners.push(offShell);

      const offSpotlight = await onSpotlightPromote((event) => {
        if (!active) return;
        const ws = useWorkstationStore.getState();
        ws.setPendingSpotlightPrompt(event);
        ws.setActiveNavView('chat');
      });
      unlisteners.push(offSpotlight);

      const offAutomation = await onAutomationDue(async (event) => {
        if (!active) return;
        const autoStore = useAutomationsStore.getState();
        const runId = `arun_${uuid().slice(0, 8)}`;
        const startedAt = now();
        autoStore.markRunning(event.automationId, true);

        await autoStore
          .recordRun({
            id: runId,
            automationId: event.automationId,
            status: 'running',
            startedAt,
          })
          .catch(() => {});

        try {
          const result = onExecuteRef.current
            ? await onExecuteRef.current(event)
            : {
                summary: `已触发定时任务「${event.name}」：${event.prompt.slice(0, 120)}`,
                conversationId: null,
              };

          await autoStore
            .recordRun({
              id: runId,
              automationId: event.automationId,
              status: 'success',
              startedAt,
              finishedAt: now(),
              summary: result.summary ?? '执行完成',
              conversationId: result.conversationId ?? null,
            })
            .catch(() => {});

          await sendDesktopNotification(
            `自动化完成：${event.name}`,
            result.summary ?? '任务已成功执行',
          ).catch(() => {});
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          await autoStore
            .recordRun({
              id: runId,
              automationId: event.automationId,
              status: 'failed',
              startedAt,
              finishedAt: now(),
              errorMessage: message,
            })
            .catch(() => {});

          await sendDesktopNotification(
            `自动化失败：${event.name}`,
            message,
          ).catch(() => {});
        } finally {
          autoStore.markRunning(event.automationId, false);
        }
      });
      unlisteners.push(offAutomation);
    };

    void register();

    return () => {
      active = false;
      for (const unlisten of unlisteners) {
        try {
          unlisten();
        } catch {
          // ignore
        }
      }
    };
  }, []);
}
