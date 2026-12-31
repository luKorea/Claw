import { useMemo, useState } from 'react';
import {
  BrainCircuitIcon,
  CheckCircle2Icon,
  RefreshCwIcon,
  SparklesIcon,
  WrenchIcon,
} from 'lucide-react';

import type {
  MemoryCandidate,
  MissionReflection,
  ReflectionCommitResult,
  SkillCandidate,
} from '@/lib/agi/types';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

export interface EvolutionDrawerProps {
  open: boolean;
  loading: boolean;
  reflection: MissionReflection | null;
  onClose: () => void;
  onRegenerate?: () => Promise<unknown> | void;
  onToggleMemory: (candidateId: string) => void;
  onUpdateMemory: (
    candidateId: string,
    patch: Partial<Pick<MemoryCandidate, 'content' | 'category' | 'scope' | 'selected'>>,
  ) => void;
  onToggleSkill: (candidateId: string) => void;
  onUpdateSkill: (
    candidateId: string,
    patch: Partial<
      Pick<SkillCandidate, 'name' | 'description' | 'skillMarkdown' | 'scope' | 'selected'>
    >,
  ) => void;
  onCommit: () => Promise<ReflectionCommitResult>;
}

/**
 * 主动记忆与 `SKILL.md` 自我进化审阅抽屉
 *
 * 在任务结案或手动触发复盘后展示结构化反思摘要、可勾选/微调的候选长期记忆、
 * 以及带完整 YAML frontmatter 的可编辑 `SKILL.md` 预览，支持一键落盘至 Memory 与本地 Skills。
 */
export function EvolutionDrawer({
  open,
  loading,
  reflection,
  onClose,
  onRegenerate,
  onToggleMemory,
  onUpdateMemory,
  onToggleSkill,
  onUpdateSkill,
  onCommit,
}: EvolutionDrawerProps) {
  const { t } = useI18n();
  const [committing, setCommitting] = useState(false);
  const [commitResult, setCommitResult] = useState<ReflectionCommitResult | null>(null);

  const selectedCount = useMemo(() => {
    if (!reflection) return 0;
    const memories = reflection.memoryCandidates.filter((m) => m.selected).length;
    const skills = reflection.skillCandidates.filter((s) => s.selected).length;
    return memories + skills;
  }, [reflection]);

  const handleCommit = async () => {
    if (selectedCount === 0 || committing) return;
    setCommitting(true);
    setCommitResult(null);
    try {
      const result = await onCommit();
      setCommitResult(result);
    } finally {
      setCommitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setCommitResult(null);
          onClose();
        }
      }}
    >
      <DialogContent
        data-testid="evolution-drawer"
        className="flex max-h-[88vh] max-w-3xl flex-col gap-4 overflow-hidden p-5 sm:max-w-3xl"
      >
        <DialogHeader className="shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <div className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-lg bg-primary/12 text-primary">
                <SparklesIcon className="size-4" />
              </span>
              <DialogTitle className="text-base">{t('evolution.title')}</DialogTitle>
            </div>
            {onRegenerate && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={loading}
                onClick={() => {
                  setCommitResult(null);
                  void onRegenerate();
                }}
                className="h-7 gap-1.5 text-xs"
              >
                <RefreshCwIcon className={cn('size-3', loading && 'animate-spin')} />
                {t('evolution.generate')}
              </Button>
            )}
          </div>
          <DialogDescription className="text-xs leading-relaxed">
            {t('evolution.desc')}
          </DialogDescription>
        </DialogHeader>

        {/* 主体区域 */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
          {loading ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-14 text-muted-foreground">
              <Spinner size="md" />
              <p className="text-xs">{t('evolution.generating')}</p>
            </div>
          ) : !reflection ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-surface-subtle/50 px-6 py-12 text-center">
              <SparklesIcon className="size-7 text-muted-foreground/50" />
              <p className="max-w-md text-xs text-muted-foreground">
                {t('evolution.desc')}
              </p>
              {onRegenerate && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void onRegenerate()}
                >
                  {t('evolution.generate')}
                </Button>
              )}
            </div>
          ) : (
            <>
              {/* 复盘摘要 */}
              <div className="space-y-2 rounded-xl border border-border bg-surface-subtle/60 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {t('evolution.summaryTitle')} · {reflection.sourceTitle}
                  </span>
                  {reflection.modelUsed && (
                    <Badge variant="secondary" className="text-[10px] font-normal">
                      {reflection.modelUsed}
                    </Badge>
                  )}
                </div>
                <p className="text-xs leading-relaxed text-foreground/90">
                  {reflection.summary}
                </p>
                {reflection.lessonsLearned.length > 0 && (
                  <ul className="list-disc space-y-1 pl-4 text-[11px] text-muted-foreground">
                    {reflection.lessonsLearned.map((lesson, idx) => (
                      <li key={`${idx}-${lesson.slice(0, 16)}`}>{lesson}</li>
                    ))}
                  </ul>
                )}
              </div>

              {/* 候选记忆 / 候选 SKILL.md 分页 */}
              <Tabs defaultValue="memories" className="w-full">
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="memories" className="gap-1.5 text-xs">
                    <BrainCircuitIcon className="size-3.5" />
                    {t('evolution.memoriesTab', {
                      count: reflection.memoryCandidates.length,
                    })}
                  </TabsTrigger>
                  <TabsTrigger value="skills" className="gap-1.5 text-xs">
                    <WrenchIcon className="size-3.5" />
                    {t('evolution.skillsTab', {
                      count: reflection.skillCandidates.length,
                    })}
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="memories" className="mt-3 space-y-2.5">
                  {reflection.memoryCandidates.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
                      {t('evolution.noMemories')}
                    </div>
                  ) : (
                    reflection.memoryCandidates.map((item) => (
                      <div
                        key={item.id}
                        data-testid={`evolution-memory-${item.id}`}
                        className={cn(
                          'space-y-2 rounded-xl border p-3 transition-colors',
                          item.selected
                            ? 'border-primary/45 bg-primary/5'
                            : 'border-border bg-card opacity-75',
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                            <input
                              type="checkbox"
                              checked={item.selected}
                              onChange={() => onToggleMemory(item.id)}
                              className="size-3.5 rounded border-input accent-primary"
                            />
                            <Badge variant="outline" className="text-[10px]">
                              {item.category}
                            </Badge>
                            <Badge variant="secondary" className="text-[10px]">
                              {item.scope}
                            </Badge>
                          </label>
                        </div>

                        <Textarea
                          aria-label={`记忆内容 ${item.id}`}
                          value={item.content}
                          onChange={(e) =>
                            onUpdateMemory(item.id, { content: e.target.value })
                          }
                          rows={2}
                          className="min-h-14 bg-background text-xs"
                        />

                        {item.rationale && (
                          <p className="text-[11px] text-muted-foreground">
                            {item.rationale}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </TabsContent>

                <TabsContent value="skills" className="mt-3 space-y-3">
                  {reflection.skillCandidates.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
                      {t('evolution.noSkills')}
                    </div>
                  ) : (
                    reflection.skillCandidates.map((skill) => (
                      <div
                        key={skill.id}
                        data-testid={`evolution-skill-${skill.id}`}
                        className={cn(
                          'space-y-2.5 rounded-xl border p-3.5 transition-colors',
                          skill.selected
                            ? 'border-primary/45 bg-primary/5'
                            : 'border-border bg-card opacity-75',
                        )}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-foreground">
                            <input
                              type="checkbox"
                              checked={skill.selected}
                              onChange={() => onToggleSkill(skill.id)}
                              className="size-3.5 rounded border-input accent-primary"
                            />
                            <span className="font-mono">{skill.name}</span>
                          </label>
                          <Badge variant="secondary" className="text-[10px]">
                            {skill.scope}
                          </Badge>
                        </div>

                        <div className="grid gap-2 sm:grid-cols-2">
                          <Input
                            aria-label={`Skill 名称 ${skill.id}`}
                            value={skill.name}
                            onChange={(e) =>
                              onUpdateSkill(skill.id, { name: e.target.value })
                            }
                            className="h-7 bg-background font-mono text-xs"
                          />
                          <Input
                            aria-label={`Skill 描述 ${skill.id}`}
                            value={skill.description}
                            onChange={(e) =>
                              onUpdateSkill(skill.id, {
                                description: e.target.value,
                              })
                            }
                            className="h-7 bg-background text-xs"
                          />
                        </div>

                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-muted-foreground">
                            {t('evolution.skillPreview')}
                          </div>
                          <Textarea
                            aria-label={`SKILL.md ${skill.name}`}
                            value={skill.skillMarkdown}
                            onChange={(e) =>
                              onUpdateSkill(skill.id, {
                                skillMarkdown: e.target.value,
                              })
                            }
                            rows={9}
                            className="min-h-40 bg-background font-mono text-[11px] leading-relaxed"
                          />
                        </div>
                      </div>
                    ))
                  )}
                </TabsContent>
              </Tabs>
            </>
          )}

          {commitResult && (
            <div
              data-testid="evolution-commit-feedback"
              className="flex items-start gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300"
            >
              <CheckCircle2Icon className="mt-0.5 size-4 shrink-0" />
              <div className="space-y-1">
                <div className="font-medium">
                  {t('evolution.committedToast', {
                    memories: commitResult.savedMemories,
                    skills: commitResult.savedSkills,
                  })}
                </div>
                {commitResult.errors.length > 0 && (
                  <ul className="list-disc pl-4 text-[11px] text-rose-600 dark:text-rose-400">
                    {commitResult.errors.map((err, i) => (
                      <li key={`${i}-${err.slice(0, 16)}`}>{err}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 border-t border-border/80 pt-3">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t('evolution.close')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!reflection || selectedCount === 0 || committing || loading}
            onClick={() => void handleCommit()}
          >
            {committing
              ? t('evolution.committing')
              : t('evolution.commitBtn', { count: selectedCount })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
