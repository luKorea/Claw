import { conversationApi, messageApi } from '@/lib/db';
import { saveTextFileWithDialog } from '@/lib/file-export';
import { useAgentsStore } from '@/stores/agents';
import { useAutomationsStore } from '@/stores/automations';
import { useConversationsStore } from '@/stores/conversations';
import { useCustomProvidersStore } from '@/stores/customProviders';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMcpServersStore } from '@/stores/mcpServers';
import { useMemoriesStore } from '@/stores/memories';
import { usePromptsStore } from '@/stores/prompts';
import { useSettingsStore } from '@/stores/settings';
import { useToolsStore } from '@/stores/tools';

import type {
  BackupExportOptions,
  ClawBackupPayload,
  ExportedConversation,
} from './backup-schema';

export interface BackupExportResult {
  saved: boolean;
  fileName: string;
  message: string;
}

/**
 * Builds a sanitized schema-v2 JSON backup payload from local stores and writes
 * it via the native/web save file dialog.
 */
export async function exportBackupJson(
  options: BackupExportOptions,
): Promise<BackupExportResult> {
  const s = useSettingsStore.getState();
  const disabledTools = useToolsStore.getState().disabled;
  const conversations = useConversationsStore.getState().list;
  const knowledgeBasesCount = useKnowledgeStore.getState().knowledgeBases.length;
  const memories = useMemoriesStore.getState().memories;
  const agents = useAgentsStore.getState().profiles;
  const automations = useAutomationsStore.getState().tasks;
  const prompts = usePromptsStore.getState().list;
  const customProviders = useCustomProvidersStore.getState().providers;
  const mcpServers = useMcpServersStore.getState().servers;
  const customAgentsCount = agents.filter((a) => !a.builtin).length;

  const payload: ClawBackupPayload = {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    settings: {
      theme: s.theme,
      themePreset: s.themePreset,
      customCss: s.customCss,
      defaultModel: s.defaultModel,
      defaultImageModel: s.defaultImageModel,
      defaultVideoModel: s.defaultVideoModel,
      quickModel: s.quickModel,
      translationModel: s.translationModel,
      defaultThinkingEnabled: s.defaultThinkingEnabled,
      defaultThinkingBudget: s.defaultThinkingBudget,
      defaultApprovalMode: s.defaultApprovalMode,
      disabledProviders: [...s.disabledProviders],
      providerHiddenModels: { ...s.providerHiddenModels },
      providerCustomModels: { ...s.providerCustomModels },
      providerBaseUrlOverrides: { ...s.providerBaseUrlOverrides },
      webSearchProvider: s.webSearchProvider,
      webSearchBaseUrl: s.webSearchBaseUrl,
      webSearchMaxResults: s.webSearchMaxResults,
      webFetchEnabled: s.webFetchEnabled,
      fontSize: s.fontSize,
      messageDensity: s.messageDensity,
      sendShortcut: s.sendShortcut,
      closeToTray: s.closeToTray,
    },
    disabledTools: [...disabledTools],
    customProviders: customProviders.map((p) => ({
      id: p.id,
      name: p.name,
      protocol: p.protocol,
      baseUrl: p.baseUrl,
      modelIds: [...p.modelIds],
      selectedModelId: p.selectedModelId,
      supportsThinking: p.supportsThinking,
      supportsTools: p.supportsTools,
      streamMode: p.streamMode,
      enabled: p.enabled,
    })),
    mcpServers: mcpServers.map((m) => ({
      name: m.name,
      transport: m.transport,
      command: m.command,
      args: [...m.args],
      workingDirectory: m.workingDirectory,
      url: m.url,
      timeoutSecs: m.timeoutSecs,
      enabled: m.enabled,
    })),
    prompts: prompts.map((p) => ({
      name: p.name,
      content: p.content,
      builtin: p.builtin,
    })),
    stats: {
      conversations: conversations.length,
      knowledgeBases: knowledgeBasesCount,
      memories: memories.length,
      agents: customAgentsCount,
      automations: automations.length,
    },
  };

  const extraSummary: string[] = [];

  if (options.includeConversations) {
    const convList = await conversationApi.list().catch(() => conversations);
    const exportedConvs: ExportedConversation[] = [];
    for (const conv of Array.isArray(convList) ? convList : []) {
      const msgs = await messageApi.list(conv.id).catch(() => []);
      exportedConvs.push({
        id: conv.id,
        title: conv.title,
        model: conv.model,
        system_prompt: conv.system_prompt,
        thinking_enabled: conv.thinking_enabled,
        thinking_budget: conv.thinking_budget,
        approval_mode: conv.approval_mode,
        pinned: conv.pinned,
        tags: conv.tags,
        created_at: conv.created_at,
        messages: (Array.isArray(msgs) ? msgs : []).map((m) => ({
          id: m.id,
          parent_id: m.parent_id,
          role: m.role,
          content: m.content,
          thinking: m.thinking,
          tool_calls: m.tool_calls,
          tool_results: m.tool_results,
          attachments: m.attachments,
          model: m.model,
          usage: m.usage,
          created_at: m.created_at,
        })),
      });
    }
    payload.conversations = exportedConvs;
    extraSummary.push(`${exportedConvs.length} 条会话`);
  }

  if (options.includeMemories) {
    payload.memories = memories.map((m) => ({
      scope: m.scope,
      category: m.category,
      content: m.content,
      enabled: m.enabled,
    }));
    extraSummary.push(`${payload.memories.length} 条记忆`);
  }

  if (options.includeAgents) {
    const customAgents = agents.filter((a) => !a.builtin);
    payload.agents = customAgents.map((a) => ({
      name: a.name,
      avatar: a.avatar,
      description: a.description,
      model: a.model ?? null,
      thinkingBudget: a.thinkingBudget ?? null,
      systemPrompt: a.systemPrompt,
      enabledTools: [...a.enabledTools],
      mcpServerIds: [...a.mcpServerIds],
      skillNames: [...a.skillNames],
      kbIds: [...a.kbIds],
    }));
    extraSummary.push(`${payload.agents.length} 个 Agent`);
  }

  if (options.includeAutomations) {
    payload.automations = automations.map((t) => ({
      name: t.name,
      cronExpr: t.cronExpr,
      prompt: t.prompt,
      model: t.model ?? null,
      enabled: t.enabled,
    }));
    extraSummary.push(`${payload.automations.length} 个自动化`);
  }

  const json = JSON.stringify(payload, null, 2);
  const dateStamp = new Date().toISOString().slice(0, 10);
  const fileName = `claw-backup-${dateStamp}.json`;

  const saved = await saveTextFileWithDialog({
    defaultPath: fileName,
    content: json,
    filters: [{ name: 'JSON 备份文件', extensions: ['json'] }],
  });

  if (!saved) {
    return { saved: false, fileName, message: '已取消导出备份文件' };
  }

  return {
    saved: true,
    fileName,
    message:
      extraSummary.length > 0
        ? `已导出配置备份文件 ${fileName}（含 ${extraSummary.join('、')}；已自动脱敏，不含 API 密钥）`
        : `已导出配置备份文件 ${fileName}（已自动脱敏，不含 API 密钥）`,
  };
}
