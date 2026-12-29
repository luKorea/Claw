import { useState } from 'react';
import { PanelLeftCloseIcon, PlusIcon } from 'lucide-react';

import { useConversations } from '@/hooks/useConversations';
import { cancelActiveChatStream } from '@/hooks/useChat';
import { useChatStore } from '@/stores/chat';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useAgentsStore } from '@/stores/agents';

import { ConversationList } from './ConversationList';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

import { Button } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

interface SidebarProps {
  onCollapse?: () => void;
}

/**
 * 248px 会话与工作区侧栏（Cherry Studio × Claude Desktop 极简聚焦布局）
 *
 * 100% 聚焦工作区切换、新建对话与按时间分组的会话列表；
 * 品牌标识、主题与设置由左侧 ActivityRail 唯一承载，模型切换统一收口至 ChatHeader。
 */
export function Sidebar({ onCollapse }: SidebarProps) {
  const conv = useConversations();
  const isStreaming = useChatStore((s) => s.isStreaming);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const activeProfileId = useAgentsStore((s) => s.activeProfileId);
  const [confirmInterruptOpen, setConfirmInterruptOpen] = useState(false);

  const createConversation = async () => {
    if (activeWorkspaceId || activeProfileId) {
      await conv.createNew({
        workspaceId: activeWorkspaceId,
        agentProfileId: activeProfileId,
      });
      return;
    }
    await conv.createNew();
  };

  const handleNew = async () => {
    if (isStreaming) {
      setConfirmInterruptOpen(true);
      return;
    }
    await createConversation();
  };

  return (
    <aside
      data-testid="chat-sidebar"
      className="flex h-full w-[248px] shrink-0 flex-col border-r border-border/80 bg-sidebar text-sidebar-foreground"
    >
      {/* 顶部紧凑工作区栏（与右侧 52px ChatHeader 水平对齐） */}
      <div className="flex h-[52px] shrink-0 items-center gap-1 border-b border-border/60 px-2.5">
        <WorkspaceSwitcher />
        {onCollapse && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="收起侧栏"
                onClick={onCollapse}
                className="claw-press size-7 shrink-0 text-muted-foreground transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:text-foreground"
              >
                <PanelLeftCloseIcon className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>收起侧栏 (⌘B)</TooltipContent>
          </Tooltip>
        )}
      </div>

      {/* 主操作：新建对话按钮 */}
      <div className="px-3 pt-3 pb-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              className="claw-press group/new h-9 w-full justify-between gap-2 rounded-lg bg-primary font-medium text-primary-foreground shadow-2xs transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-primary/90 hover:shadow-xs"
              onClick={() => void handleNew()}
            >
              <span className="flex items-center gap-1.5">
                <PlusIcon
                  className="size-4 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/new:scale-110"
                  strokeWidth={2.2}
                />
                新建对话
              </span>
              <kbd className="rounded bg-primary-foreground/15 px-1.5 py-0.5 font-mono text-[10px] text-primary-foreground/90">
                ⌘N
              </kbd>
            </Button>
          </TooltipTrigger>
          <TooltipContent>新建对话 (⌘N)</TooltipContent>
        </Tooltip>
      </div>

      {/* 85%+ 垂直空间专注于按时间分组的会话列表与内联筛选 */}
      <ConversationList />

      <ConfirmDialog
        open={confirmInterruptOpen}
        onOpenChange={setConfirmInterruptOpen}
        title="中断当前回复?"
        description="正在生成回复中，新建对话会中断当前回复。继续?"
        confirmText="继续"
        onConfirm={async () => {
          cancelActiveChatStream();
          await createConversation();
        }}
      />
    </aside>
  );
}
