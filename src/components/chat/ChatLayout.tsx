import { useEffect } from 'react';

import { conversationApi, messageApi } from '@/lib/db';
import { autoTitle, now, uuid } from '@/lib/utils';
import { useChatStore } from '@/stores/chat';
import { useConversationsStore } from '@/stores/conversations';
import { useSettingsStore } from '@/stores/settings';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useAgentsStore } from '@/stores/agents';
import { useWorkstationStore } from '@/stores/workstation';
import type { ChatMessage } from '@/types/claude';

import { ChatHeader } from './ChatHeader';
import { MessageList } from './MessageList';
import { MessageInput } from './MessageInput';

interface ChatLayoutProps {
  sidebarCollapsed?: boolean;
  onExpandSidebar?: () => void;
}

export function ChatLayout({
  sidebarCollapsed = false,
  onExpandSidebar,
}: ChatLayoutProps) {
  const pendingSpotlightPrompt = useWorkstationStore(
    (s) => s.pendingSpotlightPrompt,
  );
  const consumePendingSpotlightPrompt = useWorkstationStore(
    (s) => s.consumePendingSpotlightPrompt,
  );

  // 当 Spotlight 提升一条已经带有回复的问答到主工作台时，直接落库并切到该会话；
  // 若仅携带 prompt（无 reply），留给 MessageInput 消费并预填输入框。
  useEffect(() => {
    if (!pendingSpotlightPrompt || !pendingSpotlightPrompt.reply?.trim()) {
      return;
    }
    const payload = consumePendingSpotlightPrompt();
    if (!payload || !payload.prompt.trim()) return;

    const promote = async () => {
      const convState = useConversationsStore.getState();
      const currentConv =
        convState.list.find((c) => c.id === convState.currentId) ?? null;
      const defaultModel = useSettingsStore.getState().defaultModel;
      const activeWorkspaceId = useWorkspacesStore.getState().activeWorkspaceId;
      const activeProfileId = useAgentsStore.getState().activeProfileId;

      const created = await conversationApi.create({
        title: autoTitle(payload.prompt, 24),
        model: currentConv?.model ?? defaultModel,
        system_prompt: null,
        thinking_enabled: false,
        thinking_budget: null,
        workspace_id: activeWorkspaceId ?? null,
        agent_profile_id: activeProfileId ?? null,
      });

      const userMsg: ChatMessage = {
        id: uuid(),
        parentId: null,
        role: 'user',
        content: [{ type: 'text', text: payload.prompt.trim() }],
        createdAt: now(),
      };
      const assistantMsg: ChatMessage = {
        id: uuid(),
        parentId: userMsg.id,
        role: 'assistant',
        content: [{ type: 'text', text: payload.reply!.trim() }],
        model: created.model,
        createdAt: now() + 1,
      };

      await messageApi.save({
        id: userMsg.id,
        conversation_id: created.id,
        parent_id: null,
        role: 'user',
        content: JSON.stringify(userMsg.content),
        thinking: null,
        tool_calls: null,
        tool_results: null,
        model: null,
        usage: null,
      });
      await messageApi.save({
        id: assistantMsg.id,
        conversation_id: created.id,
        parent_id: userMsg.id,
        role: 'assistant',
        content: JSON.stringify(assistantMsg.content),
        thinking: null,
        tool_calls: null,
        tool_results: null,
        model: created.model,
        usage: null,
      });

      useConversationsStore.getState().upsert(created);
      useConversationsStore.getState().setCurrent(created.id);
      useChatStore.getState().setConversation(created.id, [userMsg, assistantMsg]);
    };

    void promote().catch((err) => {
      console.warn('promote spotlight conversation failed', err);
    });
  }, [pendingSpotlightPrompt, consumePendingSpotlightPrompt]);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      <ChatHeader
        sidebarCollapsed={sidebarCollapsed}
        onExpandSidebar={onExpandSidebar}
      />
      <MessageList />
      <MessageInput />
    </div>
  );
}
