import {
  BookOpenIcon,
  BotIcon,
  BrainCircuitIcon,
  CalendarClockIcon,
  DatabaseIcon,
  MessageSquareIcon,
  MessageSquareTextIcon,
  PlugIcon,
  RefreshCwIcon,
  ServerIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

export interface StorageStatsSectionProps {
  conversationsCount: number;
  knowledgeBasesCount: number;
  memoriesCount: number;
  promptsCount: number;
  customProvidersCount: number;
  mcpServersCount: number;
  customAgentsCount: number;
  automationsCount: number;
  refreshing: boolean;
  onRefresh: () => void;
}

/**
 * Displays live local SQLite resource counts across conversations, knowledge
 * bases, memories, prompts, providers, MCP servers, agents, and automations.
 */
export function StorageStatsSection({
  conversationsCount,
  knowledgeBasesCount,
  memoriesCount,
  promptsCount,
  customProvidersCount,
  mcpServersCount,
  customAgentsCount,
  automationsCount,
  refreshing,
  onRefresh,
}: StorageStatsSectionProps) {
  const statCards = [
    {
      label: '本地会话',
      value: conversationsCount,
      icon: MessageSquareIcon,
      tone: 'text-primary bg-primary/10',
    },
    {
      label: '知识库',
      value: knowledgeBasesCount,
      icon: BookOpenIcon,
      tone: 'text-emerald-600 bg-emerald-500/10 dark:text-emerald-400',
    },
    {
      label: '长期记忆',
      value: memoriesCount,
      icon: BrainCircuitIcon,
      tone: 'text-indigo-600 bg-indigo-500/10 dark:text-indigo-400',
    },
    {
      label: '提示词预设',
      value: promptsCount,
      icon: MessageSquareTextIcon,
      tone: 'text-amber-600 bg-amber-500/10 dark:text-amber-400',
    },
    {
      label: '自定义服务商',
      value: customProvidersCount,
      icon: ServerIcon,
      tone: 'text-sky-600 bg-sky-500/10 dark:text-sky-400',
    },
    {
      label: 'MCP 服务器',
      value: mcpServersCount,
      icon: PlugIcon,
      tone: 'text-violet-600 bg-violet-500/10 dark:text-violet-400',
    },
    {
      label: '自定义 Agent',
      value: customAgentsCount,
      icon: BotIcon,
      tone: 'text-rose-600 bg-rose-500/10 dark:text-rose-400',
    },
    {
      label: '定时自动化',
      value: automationsCount,
      icon: CalendarClockIcon,
      tone: 'text-teal-600 bg-teal-500/10 dark:text-teal-400',
    },
  ];

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <DatabaseIcon className="size-4 text-primary" />
          <h4 className="text-sm font-semibold">本机 SQLite 数据统计</h4>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-xs"
          disabled={refreshing}
          onClick={onRefresh}
        >
          {refreshing ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3" />}
          刷新统计
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {statCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="flex items-center gap-3 rounded-xl border bg-card p-3.5 shadow-2xs"
            >
              <div
                className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${card.tone}`}
              >
                <Icon className="size-4" />
              </div>
              <div className="min-w-0">
                <div className="text-lg font-semibold leading-tight text-foreground tabular-nums">
                  {card.value}
                </div>
                <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                  {card.label}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
