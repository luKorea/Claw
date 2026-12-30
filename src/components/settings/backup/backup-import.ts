import { conversationApi, messageApi } from '@/lib/db';
import { promptApi } from '@/lib/prompts';
import { uuid } from '@/lib/utils';
import { useAgentsStore } from '@/stores/agents';
import { useAutomationsStore } from '@/stores/automations';
import { useConversationsStore } from '@/stores/conversations';
import { useCustomProvidersStore } from '@/stores/customProviders';
import { useMcpServersStore } from '@/stores/mcpServers';
import { useMemoriesStore } from '@/stores/memories';
import { usePromptsStore } from '@/stores/prompts';
import { useSettingsStore } from '@/stores/settings';
import { useToolsStore } from '@/stores/tools';
import { isCustomProviderId, type CustomProviderId } from '@/types/providers';
import type { MemoryCategory, MemoryScope } from '@/types/workstation';

import {
  isObject,
  isThemePreset,
  isValidMemoryCategory,
  normalizeBackupTransport,
  remapModelReference,
  sanitizeStringArray,
  sanitizeStringArrayRecord,
} from './backup-schema';

// ── 阶段 1：恢复自定义服务商并建立 oldId -> newId 映射表，完整还原 enabled 状态 ──
async function restoreCustomProviders(rawProviders: unknown): Promise<{
  providerIdMap: Map<string, CustomProviderId>;
  importedProviders: number;
}> {
  const providerIdMap = new Map<string, CustomProviderId>();
  let importedProviders = 0;

  if (!Array.isArray(rawProviders)) {
    return { providerIdMap, importedProviders };
  }

  const customStore = useCustomProvidersStore.getState();
  const byId = new Map(customStore.providers.map((p) => [p.id, p]));
  const byName = new Map(customStore.providers.map((p) => [p.name, p]));

  for (const item of rawProviders) {
    if (!isObject(item)) continue;
    if (
      typeof item.name !== 'string' ||
      typeof item.baseUrl !== 'string' ||
      !Array.isArray(item.modelIds)
    ) {
      continue;
    }
    const trimmedName = item.name.trim();
    const modelIds = item.modelIds
      .filter((id): id is string => typeof id === 'string')
      .map((id) => id.trim())
      .filter(Boolean);
    if (!trimmedName || modelIds.length === 0) continue;

    const oldId =
      typeof item.id === 'string' && isCustomProviderId(item.id)
        ? item.id
        : null;
    const existing =
      (oldId ? byId.get(oldId) : undefined) ?? byName.get(trimmedName);

    if (existing) {
      if (oldId) providerIdMap.set(oldId, existing.id);
      if (
        typeof item.enabled === 'boolean' &&
        existing.enabled !== item.enabled
      ) {
        await customStore.updateProvider(existing.id, {
          enabled: item.enabled,
        });
      }
      continue;
    }

    const created = await customStore.createProvider({
      name: trimmedName,
      protocol:
        item.protocol === 'anthropic-compatible'
          ? 'anthropic-compatible'
          : 'openai-compatible',
      baseUrl: item.baseUrl,
      modelIds,
      selectedModelId:
        typeof item.selectedModelId === 'string' &&
        modelIds.includes(item.selectedModelId)
          ? item.selectedModelId
          : modelIds[0]!,
      supportsThinking: Boolean(item.supportsThinking),
      supportsTools: Boolean(item.supportsTools),
      streamMode:
        item.streamMode === 'stream' || item.streamMode === 'non-stream'
          ? item.streamMode
          : 'auto',
    });
    if (oldId) providerIdMap.set(oldId, created.id);
    byId.set(created.id, created);
    byName.set(created.name, created);

    if (item.enabled === false) {
      await customStore.updateProvider(created.id, { enabled: false });
    }
    importedProviders += 1;
  }

  return { providerIdMap, importedProviders };
}

// ── 阶段 2：先恢复服务商自定义/隐藏/禁用映射，再按新 UUID 重写各角色模型引用 ──
function restoreSettingsAndTools(
  incoming: Record<string, unknown>,
  rawDisabledTools: unknown,
  providerIdMap: ReadonlyMap<string, CustomProviderId>,
): void {
  const store = useSettingsStore.getState();
  const remapProviderKey = (pid: string): string =>
    providerIdMap.get(pid) ?? pid;

  if (isObject(incoming.providerBaseUrlOverrides)) {
    for (const [providerId, url] of Object.entries(
      incoming.providerBaseUrlOverrides,
    )) {
      if (typeof url === 'string') {
        store.setProviderBaseUrlOverride(remapProviderKey(providerId), url);
      }
    }
  }
  if (Array.isArray(incoming.disabledProviders)) {
    useSettingsStore.setState({
      disabledProviders: sanitizeStringArray(incoming.disabledProviders).map(
        remapProviderKey,
      ),
    });
  }
  if (isObject(incoming.providerHiddenModels)) {
    useSettingsStore.setState({
      providerHiddenModels: sanitizeStringArrayRecord(
        incoming.providerHiddenModels,
        remapProviderKey,
      ),
    });
  }
  if (isObject(incoming.providerCustomModels)) {
    useSettingsStore.setState({
      providerCustomModels: sanitizeStringArrayRecord(
        incoming.providerCustomModels,
        remapProviderKey,
      ),
    });
  }

  if (
    incoming.theme === 'light' ||
    incoming.theme === 'dark' ||
    incoming.theme === 'system'
  ) {
    store.setTheme(incoming.theme);
  }
  if (isThemePreset(incoming.themePreset)) {
    store.setThemePreset(incoming.themePreset);
  }
  if (typeof incoming.customCss === 'string') {
    store.setCustomCss(incoming.customCss);
  }
  if (
    typeof incoming.defaultModel === 'string' &&
    incoming.defaultModel.trim()
  ) {
    store.setDefaultModel(
      remapModelReference(incoming.defaultModel, providerIdMap),
    );
  }
  if (
    typeof incoming.defaultImageModel === 'string' &&
    incoming.defaultImageModel.trim()
  ) {
    store.setDefaultImageModel(
      remapModelReference(incoming.defaultImageModel, providerIdMap),
    );
  }
  if (
    typeof incoming.defaultVideoModel === 'string' &&
    incoming.defaultVideoModel.trim()
  ) {
    store.setDefaultVideoModel(
      remapModelReference(incoming.defaultVideoModel, providerIdMap),
    );
  }
  if (typeof incoming.quickModel === 'string') {
    store.setQuickModel(
      remapModelReference(incoming.quickModel, providerIdMap),
    );
  }
  if (typeof incoming.translationModel === 'string') {
    store.setTranslationModel(
      remapModelReference(incoming.translationModel, providerIdMap),
    );
  }
  if (typeof incoming.defaultThinkingEnabled === 'boolean') {
    store.setDefaultThinkingEnabled(incoming.defaultThinkingEnabled);
  }
  if (
    typeof incoming.defaultThinkingBudget === 'number' &&
    incoming.defaultThinkingBudget >= 1024
  ) {
    store.setDefaultThinkingBudget(
      Math.min(64000, Math.round(incoming.defaultThinkingBudget)),
    );
  }
  if (
    incoming.defaultApprovalMode === 'read-only' ||
    incoming.defaultApprovalMode === 'ask' ||
    incoming.defaultApprovalMode === 'workspace-auto' ||
    incoming.defaultApprovalMode === 'full-auto'
  ) {
    store.setDefaultApprovalMode(incoming.defaultApprovalMode);
  }
  if (
    incoming.webSearchProvider === 'duckduckgo' ||
    incoming.webSearchProvider === 'tavily' ||
    incoming.webSearchProvider === 'brave' ||
    incoming.webSearchProvider === 'searxng'
  ) {
    store.setWebSearchProvider(incoming.webSearchProvider);
  }
  if (typeof incoming.webSearchBaseUrl === 'string') {
    store.setWebSearchBaseUrl(incoming.webSearchBaseUrl);
  }
  if (typeof incoming.webSearchMaxResults === 'number') {
    store.setWebSearchMaxResults(incoming.webSearchMaxResults);
  }
  if (
    incoming.fontSize === 'sm' ||
    incoming.fontSize === 'md' ||
    incoming.fontSize === 'lg'
  ) {
    store.setFontSize(incoming.fontSize);
  }
  if (
    incoming.messageDensity === 'compact' ||
    incoming.messageDensity === 'comfortable'
  ) {
    store.setMessageDensity(incoming.messageDensity);
  }
  if (
    incoming.sendShortcut === 'enter' ||
    incoming.sendShortcut === 'mod+enter'
  ) {
    store.setSendShortcut(incoming.sendShortcut);
  }
  if (typeof incoming.closeToTray === 'boolean') {
    store.setCloseToTray(incoming.closeToTray);
  }

  // 统一恢复 disabledTools 与 webFetchEnabled（确保两处开关同步）
  if (Array.isArray(rawDisabledTools)) {
    const cleanDisabled = new Set(
      rawDisabledTools.filter(
        (item): item is string =>
          typeof item === 'string' && item.trim().length > 0,
      ),
    );
    if (incoming.webFetchEnabled === false) {
      cleanDisabled.add('web_fetch');
    } else if (incoming.webFetchEnabled === true) {
      cleanDisabled.delete('web_fetch');
    }
    useToolsStore.setState({ disabled: Array.from(cleanDisabled) });
    store.setWebFetchEnabled(!cleanDisabled.has('web_fetch'));
  } else if (typeof incoming.webFetchEnabled === 'boolean') {
    store.setWebFetchEnabled(incoming.webFetchEnabled);
    useToolsStore.getState().setDisabled('web_fetch', !incoming.webFetchEnabled);
  }
}

// ── 阶段 3：完整恢复 MCP 服务器与提示词预设 ──
async function restoreMcpAndPrompts(
  rawMcpServers: unknown,
  rawPrompts: unknown,
): Promise<{ importedMcp: number; importedPrompts: number }> {
  let importedMcp = 0;
  if (Array.isArray(rawMcpServers)) {
    const mcpStore = useMcpServersStore.getState();
    const existingNames = new Set(
      mcpStore.servers.map((s) => s.name.trim().toLowerCase()),
    );
    for (const item of rawMcpServers) {
      if (!isObject(item) || typeof item.name !== 'string') continue;
      const name = item.name.trim();
      if (!name || existingNames.has(name.toLowerCase())) continue;

      const transport = normalizeBackupTransport(item.transport);
      const isRemote = transport === 'streamable-http' || transport === 'sse';
      const command =
        typeof item.command === 'string' ? item.command.trim() : '';
      const url = typeof item.url === 'string' ? item.url.trim() : '';
      if (!isRemote && !command) continue;
      if (isRemote && !url) continue;

      try {
        await mcpStore.createServer({
          name,
          transport,
          command: isRemote ? '' : command,
          args: isRemote ? [] : sanitizeStringArray(item.args),
          workingDirectory:
            !isRemote && typeof item.workingDirectory === 'string'
              ? item.workingDirectory.trim() || undefined
              : undefined,
          env: {},
          ...(isRemote ? { url, headers: {} } : {}),
          ...(typeof item.timeoutSecs === 'number' && item.timeoutSecs > 0
            ? { timeoutSecs: Math.floor(item.timeoutSecs) }
            : {}),
          enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
        });
        existingNames.add(name.toLowerCase());
        importedMcp += 1;
      } catch {
        // 单条 MCP 配置异常不阻断其余备份恢复
      }
    }
  }

  let importedPrompts = 0;
  if (Array.isArray(rawPrompts)) {
    const promptsStore = usePromptsStore.getState();
    const existingPromptNames = new Set(
      promptsStore.list.map((p) => p.name.trim().toLowerCase()),
    );
    for (const item of rawPrompts) {
      if (!isObject(item)) continue;
      if (item.builtin === 1 || item.builtin === true) continue;
      if (typeof item.name !== 'string' || typeof item.content !== 'string') {
        continue;
      }
      const name = item.name.trim();
      const content = item.content.trim();
      if (!name || !content || existingPromptNames.has(name.toLowerCase())) {
        continue;
      }
      try {
        const created = await promptApi.create({
          name,
          content,
          builtin: false,
        });
        promptsStore.upsert({ ...created, builtin: 0 });
        existingPromptNames.add(name.toLowerCase());
        importedPrompts += 1;
      } catch {
        // 忽略单条失败
      }
    }
  }

  return { importedMcp, importedPrompts };
}

// ── 阶段 4：可选恢复对话、长期记忆、Agent 角色与定时自动化 ──
async function restoreOptionalWorkspaceData(
  parsed: Record<string, unknown>,
  providerIdMap: ReadonlyMap<string, CustomProviderId>,
): Promise<{
  importedMemories: number;
  importedAgents: number;
  importedAutomations: number;
  importedConversations: number;
}> {
  let importedMemories = 0;
  if (Array.isArray(parsed.memories)) {
    const memStore = useMemoriesStore.getState();
    const existingMemKeys = new Set(
      memStore.memories.map(
        (m) => `${m.scope}|${m.category}|${m.content.trim()}`,
      ),
    );
    for (const item of parsed.memories) {
      if (!isObject(item) || typeof item.content !== 'string') continue;
      const content = item.content.trim();
      if (!content) continue;
      const scope: MemoryScope =
        item.scope === 'workspace' ? 'workspace' : 'global';
      const category: MemoryCategory = isValidMemoryCategory(item.category)
        ? item.category
        : 'fact';
      const dedupKey = `${scope}|${category}|${content}`;
      if (existingMemKeys.has(dedupKey)) continue;
      try {
        await memStore.saveMemory({
          scope,
          category,
          content,
          enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
        });
        existingMemKeys.add(dedupKey);
        importedMemories += 1;
      } catch {
        // 忽略单条失败
      }
    }
  }

  let importedAgents = 0;
  if (Array.isArray(parsed.agents)) {
    const agentStore = useAgentsStore.getState();
    const existingAgentNames = new Set(
      agentStore.profiles.map((p) => p.name.trim().toLowerCase()),
    );
    for (const item of parsed.agents) {
      if (!isObject(item) || typeof item.name !== 'string') continue;
      const name = item.name.trim();
      if (!name || existingAgentNames.has(name.toLowerCase())) continue;
      try {
        await agentStore.upsertProfile({
          name,
          avatar:
            typeof item.avatar === 'string' && item.avatar.trim()
              ? item.avatar
              : '🤖',
          description:
            typeof item.description === 'string' ? item.description : '',
          model:
            typeof item.model === 'string' && item.model.trim()
              ? remapModelReference(item.model, providerIdMap)
              : null,
          thinkingBudget:
            typeof item.thinkingBudget === 'number'
              ? item.thinkingBudget
              : null,
          systemPrompt:
            typeof item.systemPrompt === 'string' ? item.systemPrompt : '',
          enabledTools: sanitizeStringArray(item.enabledTools),
          mcpServerIds: sanitizeStringArray(item.mcpServerIds),
          skillNames: sanitizeStringArray(item.skillNames),
          kbIds: sanitizeStringArray(item.kbIds),
          builtin: false,
        });
        existingAgentNames.add(name.toLowerCase());
        importedAgents += 1;
      } catch {
        // 忽略单条失败
      }
    }
  }

  let importedAutomations = 0;
  if (Array.isArray(parsed.automations)) {
    const autoStore = useAutomationsStore.getState();
    const existingAutoNames = new Set(
      autoStore.tasks.map((t) => t.name.trim().toLowerCase()),
    );
    for (const item of parsed.automations) {
      if (
        !isObject(item) ||
        typeof item.name !== 'string' ||
        typeof item.cronExpr !== 'string' ||
        typeof item.prompt !== 'string'
      ) {
        continue;
      }
      const name = item.name.trim();
      if (!name || existingAutoNames.has(name.toLowerCase())) continue;
      try {
        await autoStore.upsertTask({
          name,
          cronExpr: item.cronExpr.trim(),
          prompt: item.prompt,
          model:
            typeof item.model === 'string' && item.model.trim()
              ? remapModelReference(item.model, providerIdMap)
              : null,
          enabled: typeof item.enabled === 'boolean' ? item.enabled : false,
        });
        existingAutoNames.add(name.toLowerCase());
        importedAutomations += 1;
      } catch {
        // 忽略单条失败
      }
    }
  }

  let importedConversations = 0;
  if (Array.isArray(parsed.conversations)) {
    const existingConvs = useConversationsStore.getState().list;
    const existingConvKeys = new Set(
      existingConvs.map((c) => `${c.title}|${c.created_at}`),
    );
    for (const item of parsed.conversations) {
      if (!isObject(item) || typeof item.title !== 'string') continue;
      const dedupKey = `${item.title}|${String(item.created_at ?? '')}`;
      if (existingConvKeys.has(dedupKey)) continue;
      try {
        const rawModel =
          typeof item.model === 'string' && item.model.trim()
            ? remapModelReference(item.model, providerIdMap)
            : useSettingsStore.getState().defaultModel;
        const createdConv = await conversationApi.create({
          title: item.title,
          model: rawModel,
          system_prompt:
            typeof item.system_prompt === 'string' ? item.system_prompt : null,
          thinking_enabled: Boolean(item.thinking_enabled),
          thinking_budget:
            typeof item.thinking_budget === 'number'
              ? item.thinking_budget
              : null,
          approval_mode:
            item.approval_mode === 'read-only' ||
            item.approval_mode === 'ask' ||
            item.approval_mode === 'workspace-auto' ||
            item.approval_mode === 'full-auto'
              ? item.approval_mode
              : undefined,
          pinned: Boolean(item.pinned),
          tags: typeof item.tags === 'string' ? item.tags : null,
        });

        if (Array.isArray(item.messages)) {
          const msgIdMap = new Map<string, string>();
          for (const rawMsg of item.messages) {
            if (!isObject(rawMsg) || typeof rawMsg.content !== 'string') {
              continue;
            }
            const role = rawMsg.role === 'assistant' ? 'assistant' : 'user';
            const newMsgId = uuid();
            if (typeof rawMsg.id === 'string' && rawMsg.id) {
              msgIdMap.set(rawMsg.id, newMsgId);
            }
            const mappedParent =
              typeof rawMsg.parent_id === 'string' && rawMsg.parent_id
                ? (msgIdMap.get(rawMsg.parent_id) ?? null)
                : null;
            await messageApi.save({
              id: newMsgId,
              conversation_id: createdConv.id,
              parent_id: mappedParent,
              role,
              content: rawMsg.content,
              thinking:
                typeof rawMsg.thinking === 'string' ? rawMsg.thinking : null,
              tool_calls:
                typeof rawMsg.tool_calls === 'string'
                  ? rawMsg.tool_calls
                  : null,
              tool_results:
                typeof rawMsg.tool_results === 'string'
                  ? rawMsg.tool_results
                  : null,
              attachments:
                typeof rawMsg.attachments === 'string'
                  ? rawMsg.attachments
                  : null,
              model:
                typeof rawMsg.model === 'string'
                  ? remapModelReference(rawMsg.model, providerIdMap)
                  : null,
              usage: typeof rawMsg.usage === 'string' ? rawMsg.usage : null,
            });
          }
        }
        existingConvKeys.add(dedupKey);
        importedConversations += 1;
      } catch {
        // 忽略单条会话失败
      }
    }
    if (importedConversations > 0) {
      const refreshedConvs = await conversationApi.list().catch(() => null);
      if (Array.isArray(refreshedConvs)) {
        useConversationsStore.getState().setList(refreshedConvs);
      }
    }
  }

  return {
    importedMemories,
    importedAgents,
    importedAutomations,
    importedConversations,
  };
}

/**
 * Parses and restores a JSON backup file across custom providers, settings,
 * MCP servers, prompt presets, and optional workspace data, returning a
 * human-readable summary message.
 */
export async function importBackupFile(file: File): Promise<string> {
  const text = await file.text();
  const parsed: unknown = JSON.parse(text);
  if (!isObject(parsed) || !isObject(parsed.settings)) {
    throw new Error('备份文件格式无效：缺少 settings 配置节点');
  }

  const { providerIdMap, importedProviders } = await restoreCustomProviders(
    parsed.customProviders,
  );

  restoreSettingsAndTools(parsed.settings, parsed.disabledTools, providerIdMap);

  const { importedMcp, importedPrompts } = await restoreMcpAndPrompts(
    parsed.mcpServers,
    parsed.prompts,
  );

  const {
    importedMemories,
    importedAgents,
    importedAutomations,
    importedConversations,
  } = await restoreOptionalWorkspaceData(parsed, providerIdMap);

  const details: string[] = [];
  if (importedProviders > 0) details.push(`${importedProviders} 个自定义服务商`);
  if (importedMcp > 0) details.push(`${importedMcp} 个 MCP 服务`);
  if (importedPrompts > 0) details.push(`${importedPrompts} 条提示词`);
  if (importedConversations > 0) details.push(`${importedConversations} 条会话`);
  if (importedMemories > 0) details.push(`${importedMemories} 条记忆`);
  if (importedAgents > 0) details.push(`${importedAgents} 个 Agent`);
  if (importedAutomations > 0) details.push(`${importedAutomations} 个自动化`);

  return details.length > 0
    ? `备份恢复成功：已同步偏好设置并新增 ${details.join('、')}`
    : '备份恢复成功：偏好设置与工具开关已同步生效';
}
