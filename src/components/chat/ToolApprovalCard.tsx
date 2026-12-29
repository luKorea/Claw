import {
  CheckCircle2Icon,
  FileDiffIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TerminalIcon,
  XCircleIcon,
} from 'lucide-react';

import { useApprovalsStore } from '@/stores/approvals';
import { cn } from '@/lib/utils';
import type { ToolApprovalRequest, ToolApprovalRisk } from '@/types/workstation';
import { Button } from '@/components/ui/button';

interface Props {
  request: ToolApprovalRequest;
}

const RISK_META: Record<
  ToolApprovalRisk,
  { label: string; badgeClass: string; borderClass: string }
> = {
  high: {
    label: '高风险',
    badgeClass:
      'bg-rose-500/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
    borderClass: 'border-rose-500/35',
  },
  medium: {
    label: '中风险',
    badgeClass:
      'bg-amber-500/14 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
    borderClass: 'border-amber-500/35',
  },
  low: {
    label: '低风险',
    badgeClass:
      'bg-primary/12 text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30',
    borderClass: 'border-primary/30',
  },
};

function asRecord(input: unknown): Record<string, unknown> {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return {};
}

/**
 * 对话流内联工具审批卡片（allow-once / allow-session / deny）
 */
export function ToolApprovalCard({ request }: Props) {
  const resolveApproval = useApprovalsStore((s) => s.resolveApproval);
  const risk = RISK_META[request.risk];
  const record = asRecord(request.input);
  const isShell = request.toolName === 'run_shell';
  const isEditFile = request.toolName === 'edit_file';

  return (
    <div
      role="region"
      aria-label={`工具审批请求：${request.toolName}`}
      data-testid={`approval-card-${request.id}`}
      className={cn(
        'claw-panel-enter mx-4 my-3 rounded-xl border bg-card p-3.5 shadow-sm transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] sm:mx-6',
        risk.borderClass,
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
          {isShell ? (
            <TerminalIcon className="size-4" />
          ) : isEditFile ? (
            <FileDiffIcon className="size-4" />
          ) : (
            <ShieldAlertIcon className="size-4" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-foreground">
              等待审批
            </span>
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold">
              {request.toolName}
            </code>
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-[10px] font-semibold',
                risk.badgeClass,
              )}
            >
              {risk.label}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{request.reason}</p>
        </div>
      </div>

      {/* 参数/命令预览 */}
      <div className="mt-2.5">
        {isShell && typeof record.command === 'string' ? (
          <div className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100">
            <div className="text-[10px] text-zinc-400">
              {typeof record.cwd === 'string' ? record.cwd : '当前工作区'}
            </div>
            <div className="mt-0.5 whitespace-pre-wrap break-all">
              <span className="mr-1.5 text-emerald-400">$</span>
              {record.command}
            </div>
          </div>
        ) : isEditFile && typeof record.path === 'string' ? (
          <div className="space-y-1.5 rounded-lg border bg-surface-subtle p-2.5 font-mono text-[11px]">
            <div className="truncate font-semibold text-foreground">
              {record.path}
            </div>
            {typeof record.target === 'string' && (
              <pre className="max-h-24 overflow-auto rounded bg-rose-500/10 p-1.5 text-rose-700 dark:text-rose-300">
                - {record.target}
              </pre>
            )}
            {typeof record.replacement === 'string' && (
              <pre className="max-h-24 overflow-auto rounded bg-emerald-500/10 p-1.5 text-emerald-700 dark:text-emerald-300">
                + {record.replacement}
              </pre>
            )}
          </div>
        ) : (
          <pre className="max-h-36 overflow-auto rounded-lg border bg-surface-subtle p-2.5 font-mono text-[11px] text-foreground">
            {request.preview?.trim() || JSON.stringify(request.input, null, 2)}
          </pre>
        )}
      </div>

      {/* 审批操作按钮 */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="claw-press h-7 gap-1.5 px-3 text-xs"
          onClick={() => resolveApproval(request.id, 'allow-once')}
        >
          <CheckCircle2Icon className="size-3.5" />
          允许本次
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="claw-press h-7 gap-1.5 px-3 text-xs"
          onClick={() => resolveApproval(request.id, 'allow-session')}
        >
          <ShieldCheckIcon className="size-3.5" />
          本会话始终允许
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="claw-press ml-auto h-7 gap-1.5 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={() => resolveApproval(request.id, 'deny')}
        >
          <XCircleIcon className="size-3.5" />
          拒绝
        </Button>
      </div>
    </div>
  );
}
