import { useCallback, useEffect, useState } from 'react';

import { useAgentsStore } from '@/stores/agents';
import { useAutomationsStore } from '@/stores/automations';
import { useConversationsStore } from '@/stores/conversations';
import { useCustomProvidersStore } from '@/stores/customProviders';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMcpServersStore } from '@/stores/mcpServers';
import { useMemoriesStore } from '@/stores/memories';
import { usePromptsStore } from '@/stores/prompts';

import { CloudSyncCard } from './backup/CloudSyncCard';
import { JsonBackupSection } from './backup/JsonBackupSection';
import { StorageStatsSection } from './backup/StorageStatsSection';

/**
 * Settings panel orchestrating local SQLite stats, end-to-end encrypted cloud
 * sync, and local JSON backup export/restore.
 */
export function DataBackupPanel() {
  const conversations = useConversationsStore((s) => s.list);
  const knowledgeBasesCount = useKnowledgeStore((s) => s.knowledgeBases.length);
  const hydrateKnowledge = useKnowledgeStore((s) => s.hydrate);
  const memories = useMemoriesStore((s) => s.memories);
  const hydrateMemories = useMemoriesStore((s) => s.hydrate);
  const agents = useAgentsStore((s) => s.profiles);
  const hydrateAgents = useAgentsStore((s) => s.hydrate);
  const automations = useAutomationsStore((s) => s.tasks);
  const hydrateAutomations = useAutomationsStore((s) => s.hydrate);
  const prompts = usePromptsStore((s) => s.list);
  const customProviders = useCustomProvidersStore((s) => s.providers);
  const hydrateCustom = useCustomProvidersStore((s) => s.hydrate);
  const mcpServers = useMcpServersStore((s) => s.servers);
  const hydrateMcp = useMcpServersStore((s) => s.hydrate);

  const [refreshing, setRefreshing] = useState(false);

  const customAgentsCount = agents.filter((a) => !a.builtin).length;

  const refreshStats = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([
        hydrateKnowledge({ force: true }),
        hydrateMemories(undefined, { force: true }),
        hydrateCustom({ force: true }),
        hydrateMcp({ force: true }),
        hydrateAgents({ force: true }),
        hydrateAutomations({ force: true }),
      ]);
    } finally {
      setRefreshing(false);
    }
  }, [
    hydrateAgents,
    hydrateAutomations,
    hydrateCustom,
    hydrateKnowledge,
    hydrateMcp,
    hydrateMemories,
  ]);

  useEffect(() => {
    void Promise.allSettled([
      hydrateKnowledge(),
      hydrateMemories(),
      hydrateCustom(),
      hydrateMcp(),
      hydrateAgents(),
      hydrateAutomations(),
    ]);
  }, [
    hydrateAgents,
    hydrateAutomations,
    hydrateCustom,
    hydrateKnowledge,
    hydrateMcp,
    hydrateMemories,
  ]);

  return (
    <div className="space-y-6">
      <StorageStatsSection
        conversationsCount={conversations.length}
        knowledgeBasesCount={knowledgeBasesCount}
        memoriesCount={memories.length}
        promptsCount={prompts.length}
        customProvidersCount={customProviders.length}
        mcpServersCount={mcpServers.length}
        customAgentsCount={customAgentsCount}
        automationsCount={automations.length}
        refreshing={refreshing}
        onRefresh={() => void refreshStats()}
      />

      <CloudSyncCard onAfterSync={refreshStats} />

      <JsonBackupSection
        conversationsCount={conversations.length}
        memoriesCount={memories.length}
        customAgentsCount={customAgentsCount}
        automationsCount={automations.length}
      />
    </div>
  );
}
