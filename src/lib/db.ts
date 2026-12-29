import { tauriInvoke } from '@/lib/tauri-bridge';

import type {
  Conversation,
  Message,
  NewConversationInput,
  NewMessageInput,
  UpdateConversationInput,
} from '@/types/conversation';
import type { MessageSearchHit, UsageAnalytics } from '@/types/workstation';

export const conversationApi = {
  list: () => tauriInvoke<Conversation[]>('list_conversations'),
  get: (id: string) => tauriInvoke<Conversation>('get_conversation', { id }),
  create: (input: NewConversationInput) =>
    tauriInvoke<Conversation>('create_conversation', { input }),
  update: (input: UpdateConversationInput) =>
    tauriInvoke<void>('update_conversation', { input }),
  remove: (id: string) => tauriInvoke<void>('delete_conversation', { id }),
  removeMany: (ids: string[]) => tauriInvoke<void>('delete_conversations', { ids }),
  searchMessages: (query: string, limit?: number) =>
    tauriInvoke<MessageSearchHit[]>('search_messages', { query, limit }),
  getUsageAnalytics: (days?: number) =>
    tauriInvoke<UsageAnalytics>('get_usage_analytics', days === undefined ? undefined : { days }),
};

export const messageApi = {
  list: (conversationId: string) =>
    tauriInvoke<Message[]>('list_messages', { conversationId }),
  save: (input: NewMessageInput) => tauriInvoke<Message>('save_message', { input }),
  remove: (id: string) => tauriInvoke<void>('delete_message', { id }),
};
