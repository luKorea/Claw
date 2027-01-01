import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  CheckIcon,
  ClapperboardIcon,
  CopyIcon,
  DownloadIcon,
  FilmIcon,
  ImagePlusIcon,
  LayersIcon,
  Link2Icon,
  PackageIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SparklesIcon,
  SquareIcon,
  SubtitlesIcon,
  TerminalIcon,
  Trash2Icon,
  UploadIcon,
  UsersIcon,
  Volume2Icon,
  Wand2Icon,
  XIcon,
} from 'lucide-react';

import {
  getFfmpegInstallCommand,
  STORYBOARD_TARGET_DURATIONS,
  type Storyboard,
  type StoryboardShot,
  type StoryboardTransition,
} from '@/lib/storyboard';
import type { CastProfile } from '@/lib/v4/types';
import { cn } from '@/lib/utils';
import { useCustomProvidersStore } from '@/stores/customProviders';
import { useSettingsStore } from '@/stores/settings';
import { useStoryboardsStore } from '@/stores/storyboards';
import {
  PRESET_VIDEO_MODELS,
  VIDEO_ASPECT_RATIOS,
  VIDEO_CAMERA_MOTIONS,
  VIDEO_RESOLUTIONS,
} from '@/types/media';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

import { VIDEO_DURATIONS } from './composer/helpers';
import {
  copyTextSafe,
  isPlayableVideoUrl,
  readFileAsDataUrl,
} from './media-studio-helpers';

const NleTimelineEditor = lazy(() =>
  import('./NleTimelineEditor').then((m) => ({ default: m.NleTimelineEditor })),
);

const CastLibraryPanel = lazy(() =>
  import('./CastLibraryPanel').then((m) => ({ default: m.CastLibraryPanel })),
);

type DirectorWorkspaceTab = 'storyboard' | 'nle' | 'cast';

const STORYBOARD_STATUS_META: Record<
  Storyboard['status'],
  { label: string; className: string }
> = {
  draft: {
    label: '草稿',
    className: 'bg-muted text-muted-foreground border-border/60',
  },
  rendering: {
    label: '渲染中',
    className: 'bg-primary/12 text-primary border-primary/30',
  },
  stitching: {
    label: '合成中',
    className: 'bg-amber-500/12 text-amber-600 dark:text-amber-300 border-amber-500/30',
  },
  completed: {
    label: '已完成',
    className: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300 border-emerald-500/30',
  },
  failed: {
    label: '失败',
    className: 'bg-destructive/12 text-destructive border-destructive/30',
  },
};

const SHOT_STATUS_META: Record<
  StoryboardShot['status'],
  { label: string; className: string }
> = {
  pending: {
    label: '待渲染',
    className: 'bg-muted text-muted-foreground',
  },
  generating: {
    label: '渲染中',
    className: 'bg-primary/12 text-primary',
  },
  succeeded: {
    label: '已完成',
    className: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300',
  },
  failed: {
    label: '失败',
    className: 'bg-destructive/12 text-destructive',
  },
};

/**
 * 双 `<video>` 无缝连播预览器：
 * 在未安装 FFmpeg 或尚未合成单支 MP4 时，利用双 `<video>` 交替预加载下一分镜，
 * 当前镜头播放完毕瞬间切换至已预加载槽位，实现零黑屏无缝连续观看，并支持字幕实时叠显。
 */
function SeamlessStoryboardPlayer({
  shots,
  subtitleEnabled,
  finalVideoPath,
}: {
  shots: readonly StoryboardShot[];
  subtitleEnabled: boolean;
  finalVideoPath?: string | null;
}) {
  const readyShots = useMemo(
    () =>
      [...shots]
        .sort((a, b) => a.seq - b.seq)
        .filter((s) => s.status === 'succeeded' && Boolean(s.videoUrl)),
    [shots],
  );

  const [currentIndex, setCurrentIndex] = useState(0);
  const [activeSlot, setActiveSlot] = useState<0 | 1>(0);
  const [playing, setPlaying] = useState(false);

  const videoRef0 = useRef<HTMLVideoElement | null>(null);
  const videoRef1 = useRef<HTMLVideoElement | null>(null);

  const safeIndex =
    readyShots.length > 0 ? Math.min(currentIndex, readyShots.length - 1) : 0;
  const activeShot = readyShots[safeIndex] ?? null;
  const nextShot =
    readyShots.length > 1
      ? readyShots[(safeIndex + 1) % readyShots.length] ?? null
      : null;

  const slot0Shot = activeSlot === 0 ? activeShot : nextShot;
  const slot1Shot = activeSlot === 1 ? activeShot : nextShot;

  const activePlayable = isPlayableVideoUrl(activeShot?.videoUrl ?? undefined);

  useEffect(() => {
    if (readyShots.length === 0) {
      setCurrentIndex(0);
      setPlaying(false);
    } else if (currentIndex >= readyShots.length) {
      setCurrentIndex(0);
    }
  }, [currentIndex, readyShots.length]);

  const advanceToNext = useCallback(() => {
    if (readyShots.length <= 1) {
      setPlaying(false);
      return;
    }
    const nextIdx = safeIndex + 1;
    if (nextIdx >= readyShots.length) {
      setCurrentIndex(0);
      setPlaying(false);
      return;
    }
    setCurrentIndex(nextIdx);
    setActiveSlot((prev) => (prev === 0 ? 1 : 0));
  }, [readyShots.length, safeIndex]);

  // 同步驱动当前激活槽位的 `<video>` 播放/暂停；若为静态演示海报则按镜头时长定时推进
  useEffect(() => {
    if (!playing || !activeShot) return;

    if (!activePlayable) {
      const durationMs = Math.max(1500, (activeShot.durationSecs || 5) * 1000);
      const timer = window.setTimeout(advanceToNext, durationMs);
      return () => window.clearTimeout(timer);
    }

    const activeEl = activeSlot === 0 ? videoRef0.current : videoRef1.current;
    const standbyEl = activeSlot === 0 ? videoRef1.current : videoRef0.current;
    if (standbyEl) {
      try {
        standbyEl.pause();
        standbyEl.currentTime = 0;
      } catch {
        // ignore jsdom media errors
      }
    }
    if (activeEl) {
      try {
        const playResult = activeEl.play();
        if (playResult && typeof playResult.catch === 'function') {
          playResult.catch(() => {});
        }
      } catch {
        // ignore autoplay rejections in headless environments
      }
    }
    return undefined;
  }, [activePlayable, activeShot, activeSlot, advanceToNext, playing]);

  const handleTogglePlay = () => {
    if (!activeShot) return;
    if (playing) {
      setPlaying(false);
      const activeEl = activeSlot === 0 ? videoRef0.current : videoRef1.current;
      try {
        activeEl?.pause();
      } catch {
        // ignore
      }
    } else {
      setPlaying(true);
    }
  };

  const handlePrev = () => {
    if (readyShots.length === 0) return;
    setCurrentIndex((prev) => (prev <= 0 ? readyShots.length - 1 : prev - 1));
    setActiveSlot((prev) => (prev === 0 ? 1 : 0));
  };

  const handleNext = () => {
    if (readyShots.length === 0) return;
    setCurrentIndex((prev) => (prev + 1) % readyShots.length);
    setActiveSlot((prev) => (prev === 0 ? 1 : 0));
  };

  return (
    <section
      aria-label="无缝连播预览器"
      className="flex flex-col overflow-hidden rounded-xl border border-border/75 bg-card/95 shadow-2xs"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2">
        <div className="flex items-center gap-2">
          <FilmIcon className="size-3.5 text-primary" />
          <span className="text-xs font-semibold text-foreground">
            无缝连播预览
          </span>
          {readyShots.length > 0 && (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">
              镜 {safeIndex + 1} / {readyShots.length}
            </span>
          )}
        </div>
        {finalVideoPath ? (
          <span
            title={finalVideoPath}
            className="max-w-[220px] truncate rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-300"
          >
            成片：{finalVideoPath}
          </span>
        ) : (
          <span className="text-[11px] text-muted-foreground">
            双轨预加载零黑屏连播
          </span>
        )}
      </div>

      <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-zinc-950">
        {readyShots.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 text-center text-zinc-400">
            <ClapperboardIcon className="size-6 opacity-50" />
            <p className="text-xs">
              渲染任意分镜后即可在此无缝连播预览，支持无 FFmpeg 即时审片
            </p>
          </div>
        ) : (
          <>
            {/* 双 <video> 交替预加载槽位 */}
            {isPlayableVideoUrl(slot0Shot?.videoUrl ?? undefined) && (
              <video
                ref={videoRef0}
                data-testid="seamless-player-slot-0"
                src={slot0Shot?.videoUrl ?? undefined}
                playsInline
                preload="auto"
                onEnded={() => {
                  if (activeSlot === 0) advanceToNext();
                }}
                className={cn(
                  'absolute inset-0 h-full w-full object-contain transition-opacity duration-200',
                  activeSlot === 0
                    ? 'z-10 opacity-100'
                    : 'pointer-events-none z-0 opacity-0',
                )}
              />
            )}
            {isPlayableVideoUrl(slot1Shot?.videoUrl ?? undefined) && (
              <video
                ref={videoRef1}
                data-testid="seamless-player-slot-1"
                src={slot1Shot?.videoUrl ?? undefined}
                playsInline
                preload="auto"
                onEnded={() => {
                  if (activeSlot === 1) advanceToNext();
                }}
                className={cn(
                  'absolute inset-0 h-full w-full object-contain transition-opacity duration-200',
                  activeSlot === 1
                    ? 'z-10 opacity-100'
                    : 'pointer-events-none z-0 opacity-0',
                )}
              />
            )}

            {/* 浏览器演示模式海报回退展示 */}
            {!activePlayable && activeShot?.videoUrl && (
              <img
                src={activeShot.videoUrl}
                alt={activeShot.prompt}
                className="h-full w-full object-contain"
              />
            )}

            {/* 实时字幕叠层 */}
            {subtitleEnabled && activeShot?.narrationText && (
              <div
                data-testid="seamless-player-subtitle"
                className="pointer-events-none absolute right-4 bottom-3 left-4 z-20 flex justify-center"
              >
                <span className="max-w-full rounded-md bg-black/72 px-3 py-1 text-center text-xs leading-snug text-white shadow-sm backdrop-blur-xs">
                  {activeShot.narrationText}
                </span>
              </div>
            )}
          </>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/25 px-3 py-2">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="上一镜"
            disabled={readyShots.length <= 1}
            onClick={handlePrev}
            className="size-7"
          >
            <SkipBackIcon className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant={playing ? 'secondary' : 'default'}
            aria-label={playing ? '暂停连播' : '播放全片'}
            disabled={readyShots.length === 0}
            onClick={handleTogglePlay}
            className="h-7 gap-1 px-2.5 text-xs"
          >
            {playing ? (
              <>
                <PauseIcon className="size-3" />
                <span>暂停</span>
              </>
            ) : (
              <>
                <PlayIcon className="size-3" />
                <span>播放全片</span>
              </>
            )}
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="下一镜"
            disabled={readyShots.length <= 1}
            onClick={handleNext}
            className="size-7"
          >
            <SkipForwardIcon className="size-3.5" />
          </Button>
        </div>

        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {readyShots.map((shot, idx) => (
            <button
              key={shot.id}
              type="button"
              onClick={() => {
                setCurrentIndex(idx);
                setActiveSlot((prev) => (prev === 0 ? 1 : 0));
              }}
              className={cn(
                'claw-press shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums transition-colors cursor-pointer',
                idx === safeIndex
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground hover:text-foreground',
              )}
            >
              S{shot.seq + 1}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

/**
 * Claw v3.0 全链路长视频导演台（Storyboard Director Studio）：
 * - 左侧（248px）：分镜项目列表 + `+ 新建长片`
 * - 右侧主舞台：
 *   - 新建向导表单（创意、15s/25s/40s/60s 目标时长、画幅、清晰度、模型、旁白/字幕/转场开关）
 *   - 顶部操作与合成条（FFmpeg 探测状态徽章、一键复制安装命令、全部渲染、合成 MP4、导出素材包）
 *   - 上半区：定妆参考图锚点卡 + 双 `<video>` 无缝连播预览器
 *   - 下半区：分镜时间轴与尾帧接力链路（每镜支持提示词/运镜/旁白/时长编辑、单镜渲染、调序、删除）
 */
export function StoryboardDirectorView() {
  const storyboards = useStoryboardsStore((s) => s.storyboards);
  const shotsByStoryboardId = useStoryboardsStore((s) => s.shotsByStoryboardId);
  const activeStoryboardId = useStoryboardsStore((s) => s.activeStoryboardId);
  const planning = useStoryboardsStore((s) => s.planning);
  const generatingAnchor = useStoryboardsStore((s) => s.generatingAnchor);
  const renderingStoryboardId = useStoryboardsStore(
    (s) => s.renderingStoryboardId,
  );
  const renderingShotId = useStoryboardsStore((s) => s.renderingShotId);
  const stitching = useStoryboardsStore((s) => s.stitching);
  const ffmpegStatus = useStoryboardsStore((s) => s.ffmpegStatus);
  const storeError = useStoryboardsStore((s) => s.error);

  const hydrate = useStoryboardsStore((s) => s.hydrate);
  const refreshFfmpegStatus = useStoryboardsStore((s) => s.refreshFfmpegStatus);
  const selectStoryboard = useStoryboardsStore((s) => s.selectStoryboard);
  const createStoryboard = useStoryboardsStore((s) => s.createStoryboard);
  const updateStoryboardMeta = useStoryboardsStore(
    (s) => s.updateStoryboardMeta,
  );
  const removeStoryboard = useStoryboardsStore((s) => s.removeStoryboard);
  const planShotsForStoryboard = useStoryboardsStore(
    (s) => s.planShotsForStoryboard,
  );
  const generateStyleAnchor = useStoryboardsStore((s) => s.generateStyleAnchor);
  const setStyleAnchorImage = useStoryboardsStore((s) => s.setStyleAnchorImage);
  const updateShot = useStoryboardsStore((s) => s.updateShot);
  const addShot = useStoryboardsStore((s) => s.addShot);
  const deleteShot = useStoryboardsStore((s) => s.deleteShot);
  const reorderShot = useStoryboardsStore((s) => s.reorderShot);
  const renderSingleShot = useStoryboardsStore((s) => s.renderSingleShot);
  const renderStoryboardSequence = useStoryboardsStore(
    (s) => s.renderStoryboardSequence,
  );
  const cancelRender = useStoryboardsStore((s) => s.cancelRender);
  const stitchStoryboard = useStoryboardsStore((s) => s.stitchStoryboard);
  const exportBundle = useStoryboardsStore((s) => s.exportBundle);
  const clearError = useStoryboardsStore((s) => s.clearError);

  const defaultVideoModel = useSettingsStore((s) => s.defaultVideoModel);
  const customProviders = useCustomProvidersStore((s) => s.providers);
  const disabledProviders = useSettingsStore((s) => s.disabledProviders);

  const enabledCustomProviders = useMemo(
    () =>
      customProviders.filter(
        (p) => p.enabled && !disabledProviders.includes(p.id),
      ),
    [customProviders, disabledProviders],
  );

  // New storyboard form state
  const [creatingNew, setCreatingNew] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftConcept, setDraftConcept] = useState('');
  const [draftDuration, setDraftDuration] = useState<number>(25);
  const [draftAspectRatio, setDraftAspectRatio] = useState<string>('16:9');
  const [draftResolution, setDraftResolution] = useState<string>('1080p');
  const [draftVideoProvider, setDraftVideoProvider] = useState<string>('minimaxi');
  const [draftVideoModel, setDraftVideoModel] = useState<string>(
    () => defaultVideoModel.trim() || 'MiniMax-Hailuo-02',
  );
  const [draftVoiceover, setDraftVoiceover] = useState<boolean>(true);
  const [draftSubtitle, setDraftSubtitle] = useState<boolean>(true);
  const [draftTransition, setDraftTransition] =
    useState<StoryboardTransition>('fade');

  // Local UI feedback state
  const [activeTab, setActiveTab] = useState<DirectorWorkspaceTab>('storyboard');
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedInstallCmd, setCopiedInstallCmd] = useState(false);
  const [pendingDeleteBoard, setPendingDeleteBoard] =
    useState<Storyboard | null>(null);
  const anchorFileInputRef = useRef<HTMLInputElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 3000);
  }, []);

  useEffect(() => {
    void hydrate();
    void refreshFfmpegStatus();
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, [hydrate, refreshFfmpegStatus]);

  const activeStoryboard = useMemo(
    () =>
      storyboards.find((item) => item.id === activeStoryboardId) ?? null,
    [activeStoryboardId, storyboards],
  );

  const activeShots = useMemo(
    () =>
      activeStoryboard
        ? [...(shotsByStoryboardId[activeStoryboard.id] ?? [])].sort(
            (a, b) => a.seq - b.seq,
          )
        : [],
    [activeStoryboard, shotsByStoryboardId],
  );

  const installInfo = useMemo(() => getFfmpegInstallCommand(), []);
  const installCommand =
    ffmpegStatus?.installHint?.trim() || installInfo.command;

  const isCurrentRendering =
    Boolean(activeStoryboard) &&
    renderingStoryboardId === activeStoryboard?.id;

  const readyShotCount = useMemo(
    () =>
      activeShots.filter(
        (s) => s.status === 'succeeded' && Boolean(s.videoUrl),
      ).length,
    [activeShots],
  );

  const totalShotDuration = useMemo(
    () => activeShots.reduce((sum, s) => sum + Math.max(1, s.durationSecs), 0),
    [activeShots],
  );

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftConcept.trim()) {
      showNotice('请先输入一句话短片创意');
      return;
    }
    try {
      const detail = await createStoryboard({
        title: draftTitle.trim() || undefined,
        concept: draftConcept.trim(),
        targetDurationSecs: draftDuration,
        aspectRatio: draftAspectRatio,
        resolution: draftResolution,
        videoProvider: draftVideoProvider,
        videoModel: draftVideoModel.trim() || 'MiniMax-Hailuo-02',
        voiceoverEnabled: draftVoiceover,
        subtitleEnabled: draftSubtitle,
        transition: draftTransition,
        autoPlan: true,
      });
      setCreatingNew(false);
      setDraftTitle('');
      setDraftConcept('');
      showNotice(`已拆解 ${detail.shots.length} 个连续分镜，可先锁定定妆图或直接渲染`);
    } catch {
      // storeError displays error
    }
  };

  const handleCopyInstallCommand = async () => {
    await copyTextSafe(installCommand);
    setCopiedInstallCmd(true);
    showNotice(`已复制安装命令：${installCommand}`);
    window.setTimeout(() => setCopiedInstallCmd(false), 1800);
  };

  const handleUploadAnchorFile = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeStoryboard) return;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      await setStyleAnchorImage(activeStoryboard.id, dataUrl);
      showNotice('已锁定本地定妆参考图，并同步至第 1 镜首帧');
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '读取参考图失败');
    }
  };

  const handleGenerateAnchor = async () => {
    if (!activeStoryboard) return;
    try {
      await generateStyleAnchor(activeStoryboard.id);
      showNotice('已生成定妆参考图，并自动注入第 1 镜首帧');
    } catch {
      // storeError handles error
    }
  };

  const handleReplanShots = async () => {
    if (!activeStoryboard) return;
    try {
      const res = await planShotsForStoryboard(activeStoryboard.id);
      showNotice(
        res.usedLlm
          ? `AI 导演已重新规划 ${res.shots.length} 个连续分镜`
          : `已按模板重新拆解 ${res.shots.length} 个连续分镜`,
      );
    } catch {
      // storeError handles error
    }
  };

  const handleRenderAll = async () => {
    if (!activeStoryboard) return;
    try {
      await renderStoryboardSequence(activeStoryboard.id);
      showNotice('所有分镜尾帧接力渲染完成');
    } catch {
      // storeError handles error
    }
  };

  const handleRenderSingle = async (shotId: string) => {
    if (!activeStoryboard) return;
    try {
      await renderSingleShot(activeStoryboard.id, shotId);
      showNotice('该分镜已渲染完成，尾帧已自动接力至下一镜');
    } catch {
      // storeError handles error
    }
  };

  const handleStitch = async () => {
    if (!activeStoryboard) return;
    try {
      const res = await stitchStoryboard(activeStoryboard.id);
      showNotice(`成片合成成功：${res.outputPath}`);
    } catch {
      // storeError handles error
    }
  };

  const handleExportBundle = async () => {
    if (!activeStoryboard) return;
    try {
      const res = await exportBundle(activeStoryboard.id);
      showNotice(
        `已导出素材包（脚本${res.scriptExported ? '✓' : '×'} · 字幕${res.srtExported ? '✓' : '无'} · ${res.exportedClips.length} 段视频）`,
      );
    } catch {
      // storeError handles error
    }
  };

  const handleInsertCastIntoShot = useCallback(
    (cast: CastProfile) => {
      if (!activeStoryboard || activeShots.length === 0) {
        showNotice('请先在当前项目中创建至少 1 个分镜后再注入角色');
        return;
      }
      const targetIdx = activeShots.findIndex((s) => s.status !== 'succeeded');
      const idx = targetIdx >= 0 ? targetIdx : 0;
      const targetShot = activeShots[idx]!;
      const tag = `[角色:${cast.name}]`;
      const anchorFragment = cast.promptAnchor
        ? `${tag} ${cast.promptAnchor}`
        : tag;
      const nextPrompt = targetShot.prompt.includes(tag)
        ? targetShot.prompt
        : `${anchorFragment}；${targetShot.prompt}`;
      void updateShot(activeStoryboard.id, targetShot.id, {
        prompt: nextPrompt,
      });
      showNotice(`已将角色「${cast.name}」定妆锚点注入第 ${idx + 1} 镜`);
    },
    [activeShots, activeStoryboard, showNotice, updateShot],
  );

  const showNewForm = creatingNew || !activeStoryboard;

  return (
    <div
      data-testid="storyboard-director-view"
      className="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
    >
      {/* Left 248px Storyboard Project Sidebar */}
      <aside
        aria-label="长视频分镜项目列表"
        className="flex h-full w-[248px] shrink-0 flex-col border-r border-border/80 bg-sidebar text-sidebar-foreground"
      >
        <div className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <ClapperboardIcon className="size-4 shrink-0 text-primary" />
            <span className="truncate text-xs font-semibold text-foreground">
              长视频导演台
            </span>
            <Badge
              variant="secondary"
              className="px-1.5 py-0 font-mono text-[10px] tabular-nums"
            >
              {storyboards.length}
            </Badge>
          </div>
          <Button
            type="button"
            size="sm"
            variant={showNewForm ? 'secondary' : 'default'}
            aria-label="新建长片项目"
            onClick={() => {
              clearError();
              setCreatingNew(true);
            }}
            className="claw-press h-7 gap-1 px-2 text-xs"
          >
            <PlusIcon className="size-3.5" />
            <span>新建</span>
          </Button>
        </div>

        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2.5">
          {storyboards.length === 0 ? (
            <div className="mt-2 flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 bg-background/40 px-3 py-8 text-center">
              <FilmIcon className="size-5 text-muted-foreground/55" />
              <p className="mt-2 text-xs text-muted-foreground">
                还没有长视频分镜项目
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground/80">
                输入一句话创意，AI 自动拆镜并尾帧接力成片
              </p>
            </div>
          ) : (
            storyboards.map((board) => {
              const selected = !creatingNew && board.id === activeStoryboardId;
              const statusMeta = STORYBOARD_STATUS_META[board.status];
              return (
                <article
                  key={board.id}
                  className={cn(
                    'claw-press group relative rounded-xl border p-2.5 transition-all duration-150',
                    selected
                      ? 'border-primary/45 bg-background text-foreground shadow-xs dark:bg-surface-elevated'
                      : 'border-transparent hover:border-border/60 hover:bg-background/65 dark:hover:bg-white/[0.04]',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingNew(false);
                      void selectStoryboard(board.id);
                    }}
                    className="flex w-full flex-col items-start gap-1.5 pr-6 text-left cursor-pointer"
                  >
                    <span className="line-clamp-1 text-xs font-semibold text-foreground">
                      {board.title}
                    </span>
                    <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                      {board.concept}
                    </p>
                    <div className="flex w-full flex-wrap items-center gap-1.5 pt-0.5">
                      <span
                        className={cn(
                          'rounded-full border px-1.5 py-0 text-[10px] font-medium',
                          statusMeta.className,
                        )}
                      >
                        {statusMeta.label}
                      </span>
                      <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                        {board.targetDurationSecs}s · {board.aspectRatio}
                      </span>
                    </div>
                  </button>

                  <button
                    type="button"
                    aria-label={`删除分镜项目：${board.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setPendingDeleteBoard(board);
                    }}
                    className="claw-press absolute top-2 right-1.5 flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/12 hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                  >
                    <Trash2Icon className="size-3.5" />
                  </button>
                </article>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Main Director Workspace */}
      <main
        aria-label="长视频导演主工作区"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
      >
        {showNewForm ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-surface-subtle/40 p-6 dark:bg-rail">
            <div className="mx-auto w-full max-w-2xl space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-primary">
                    <SparklesIcon className="size-3" />
                    <span>AI 自动拆镜 · 尾帧接力 · 本地成片</span>
                  </div>
                  <h2 className="text-lg font-semibold tracking-tight text-foreground">
                    新建长视频分镜项目
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    输入一句话故事创意，AI 导演将自动拆解连续分镜脚本、运镜指令与旁白台词，并支持定妆图锚定与尾帧接力渲染。
                  </p>
                </div>
                {activeStoryboard && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setCreatingNew(false)}
                    className="h-7 gap-1 text-xs"
                  >
                    <XIcon className="size-3.5" />
                    <span>返回项目</span>
                  </Button>
                )}
              </div>

              <form
                onSubmit={(e) => void handleCreateSubmit(e)}
                className="space-y-4 rounded-2xl border border-border/80 bg-card p-5 shadow-xs"
              >
                <div className="space-y-1.5">
                  <Label htmlFor="sb-new-title" className="text-xs font-semibold">
                    项目标题（可选）
                  </Label>
                  <Input
                    id="sb-new-title"
                    aria-label="项目标题"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    placeholder="留空将自动从创意提炼标题"
                    className="h-9 text-xs"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="sb-new-concept" className="text-xs font-semibold">
                    短片创意 / 故事梗概
                  </Label>
                  <Textarea
                    id="sb-new-concept"
                    aria-label="短片创意"
                    value={draftConcept}
                    onChange={(e) => setDraftConcept(e.target.value)}
                    rows={4}
                    placeholder="例如：30 秒高端咖啡机品牌概念片，清晨暖光中研磨萃取，浓郁油脂缓慢流出，最后定格极简厨房台面与品牌微光。"
                    className="resize-none text-xs leading-relaxed"
                  />
                </div>

                {/* Duration / Aspect Ratio / Resolution */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <span className="text-xs font-semibold text-foreground/90">
                      目标总时长
                    </span>
                    <div
                      role="group"
                      aria-label="目标总时长"
                      className="grid grid-cols-4 gap-1 rounded-lg bg-muted/55 p-0.5"
                    >
                      {STORYBOARD_TARGET_DURATIONS.map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          aria-pressed={draftDuration === sec}
                          onClick={() => setDraftDuration(sec)}
                          className={cn(
                            'claw-press h-7 rounded-md font-mono text-xs font-medium tabular-nums transition-colors cursor-pointer',
                            draftDuration === sec
                              ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {sec}s
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="text-xs font-semibold text-foreground/90">
                      画面比例
                    </span>
                    <div
                      role="group"
                      aria-label="画面比例"
                      className="grid grid-cols-3 gap-1 rounded-lg bg-muted/55 p-0.5"
                    >
                      {VIDEO_ASPECT_RATIOS.map((ratio) => (
                        <button
                          key={ratio}
                          type="button"
                          aria-pressed={draftAspectRatio === ratio}
                          onClick={() => setDraftAspectRatio(ratio)}
                          className={cn(
                            'claw-press h-7 rounded-md font-mono text-xs font-medium tabular-nums transition-colors cursor-pointer',
                            draftAspectRatio === ratio
                              ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {ratio}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="text-xs font-semibold text-foreground/90">
                      输出清晰度
                    </span>
                    <div
                      role="group"
                      aria-label="输出清晰度"
                      className="grid grid-cols-2 gap-1 rounded-lg bg-muted/55 p-0.5"
                    >
                      {VIDEO_RESOLUTIONS.map((res) => (
                        <button
                          key={res}
                          type="button"
                          aria-pressed={draftResolution === res}
                          onClick={() => setDraftResolution(res)}
                          className={cn(
                            'claw-press h-7 rounded-md font-mono text-xs font-medium tabular-nums transition-colors cursor-pointer',
                            draftResolution === res
                              ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {res}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Video Provider & Model */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold">视频服务商</Label>
                    <Select
                      value={draftVideoProvider}
                      onValueChange={setDraftVideoProvider}
                    >
                      <SelectTrigger
                        aria-label="视频服务商"
                        className="h-9 bg-background text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="minimaxi">
                          MiniMax（海螺视频）
                        </SelectItem>
                        <SelectItem value="openai">
                          OpenAI / 兼容视频接口
                        </SelectItem>
                        {enabledCustomProviders.map((cp) => (
                          <SelectItem key={cp.id} value={cp.id}>
                            {cp.name}（自定义中转）
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label
                      htmlFor="sb-new-video-model"
                      className="text-xs font-semibold"
                    >
                      视频模型 ID
                    </Label>
                    <Input
                      id="sb-new-video-model"
                      aria-label="视频模型 ID"
                      value={draftVideoModel}
                      onChange={(e) => setDraftVideoModel(e.target.value)}
                      className="h-9 font-mono text-xs"
                    />
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {PRESET_VIDEO_MODELS.slice(0, 4).map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            setDraftVideoModel(preset.id);
                            if (!draftVideoProvider.startsWith('custom:')) {
                              setDraftVideoProvider(preset.provider);
                            }
                          }}
                          className={cn(
                            'rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors cursor-pointer',
                            draftVideoModel === preset.id
                              ? 'border-primary bg-primary/10 text-primary'
                              : 'border-border/70 text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {preset.id}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Voiceover / Subtitles / Transition */}
                <div className="grid grid-cols-1 gap-3 rounded-xl border border-border/65 bg-muted/25 p-3.5 sm:grid-cols-3">
                  <label className="flex items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                      <Volume2Icon className="size-3.5 text-muted-foreground" />
                      <span>AI 旁白配音</span>
                    </span>
                    <Switch
                      aria-label="AI 旁白配音"
                      checked={draftVoiceover}
                      onCheckedChange={setDraftVoiceover}
                    />
                  </label>

                  <label className="flex items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                      <SubtitlesIcon className="size-3.5 text-muted-foreground" />
                      <span>自动 SRT 字幕</span>
                    </span>
                    <Switch
                      aria-label="自动 SRT 字幕"
                      checked={draftSubtitle}
                      onCheckedChange={setDraftSubtitle}
                    />
                  </label>

                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-foreground">转场</span>
                    <div className="grid grid-cols-2 rounded-md bg-muted p-0.5">
                      <button
                        type="button"
                        aria-pressed={draftTransition === 'cut'}
                        onClick={() => setDraftTransition('cut')}
                        className={cn(
                          'rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer',
                          draftTransition === 'cut'
                            ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                            : 'text-muted-foreground',
                        )}
                      >
                        硬切
                      </button>
                      <button
                        type="button"
                        aria-pressed={draftTransition === 'fade'}
                        onClick={() => setDraftTransition('fade')}
                        className={cn(
                          'rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer',
                          draftTransition === 'fade'
                            ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                            : 'text-muted-foreground',
                        )}
                      >
                        淡入淡出
                      </button>
                    </div>
                  </div>
                </div>

                {storeError && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    <AlertCircleIcon className="size-3.5 shrink-0" />
                    <span className="flex-1">{storeError}</span>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <Button
                    type="submit"
                    disabled={planning}
                    className="claw-press h-9 gap-1.5 px-4 text-xs font-medium"
                  >
                    {planning ? (
                      <Spinner className="size-3.5" />
                    ) : (
                      <Wand2Icon className="size-3.5" />
                    )}
                    <span>{planning ? '正在拆解分镜…' : 'AI 一键拆镜并创建'}</span>
                  </Button>
                </div>
              </form>
            </div>
          </div>
        ) : (
          <>
            {/* Top 2-Row Director Action & Stitch Header (zero overlap at compact widths) */}
            <header className="flex shrink-0 flex-col gap-2 border-b border-border/70 bg-background/95 px-4 py-2.5">
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                  <h2 className="min-w-0 truncate text-sm font-semibold text-foreground">
                    {activeStoryboard.title}
                  </h2>
                  <span
                    title={`${activeStoryboard.aspectRatio} · ${activeStoryboard.resolution} · ${activeStoryboard.videoModel}`}
                    className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground tabular-nums"
                  >
                    {activeStoryboard.aspectRatio} · {activeStoryboard.resolution} ·{' '}
                    {activeStoryboard.videoModel}
                  </span>
                </div>
                <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-muted-foreground tabular-nums">
                  {readyShotCount}/{activeShots.length} 镜 ({totalShotDuration}s)
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={planning || isCurrentRendering}
                  onClick={() => void handleReplanShots()}
                  className="claw-press h-7 gap-1 px-2.5 text-xs"
                >
                  {planning ? (
                    <Spinner className="size-3" />
                  ) : (
                    <Wand2Icon className="size-3" />
                  )}
                  <span>AI 拆镜</span>
                </Button>

                {isCurrentRendering ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={cancelRender}
                    className="claw-press h-7 gap-1 px-2.5 text-xs"
                  >
                    <SquareIcon className="size-3" />
                    <span>停止渲染</span>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    disabled={activeShots.length === 0}
                    onClick={() => void handleRenderAll()}
                    className="claw-press h-7 gap-1 px-2.5 text-xs"
                  >
                    <PlayIcon className="size-3" />
                    <span>尾帧接力渲染</span>
                  </Button>
                )}

                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={
                    stitching ||
                    readyShotCount === 0 ||
                    !ffmpegStatus?.available
                  }
                  title={
                    ffmpegStatus?.available
                      ? '使用本机 FFmpeg 拼接单支 MP4 成片'
                      : '需先安装本机 FFmpeg，或点击右侧导出素材包'
                  }
                  onClick={() => void handleStitch()}
                  className="claw-press h-7 gap-1 px-2.5 text-xs"
                >
                  {stitching ? (
                    <Spinner className="size-3" />
                  ) : (
                    <FilmIcon className="size-3" />
                  )}
                  <span>{stitching ? '合成中…' : '合成 MP4'}</span>
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={activeShots.length === 0}
                  onClick={() => void handleExportBundle()}
                  className="claw-press h-7 gap-1 px-2.5 text-xs"
                >
                  <PackageIcon className="size-3" />
                  <span>导出素材包</span>
                </Button>
              </div>
            </header>

            {/* FFmpeg Detection & Post-Production Config Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-4 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                {ffmpegStatus?.available ? (
                  <span
                    data-testid="ffmpeg-status-badge"
                    className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                  >
                    <CheckCircle2Icon className="size-3" />
                    <span>
                      FFmpeg 已就绪
                      {ffmpegStatus.version ? ` (${ffmpegStatus.version})` : ''}
                    </span>
                  </span>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      data-testid="ffmpeg-status-badge"
                      className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300"
                    >
                      <TerminalIcon className="size-3" />
                      <span>未检测到本机 FFmpeg（已启用无损连播与素材包导出）</span>
                    </span>
                    <button
                      type="button"
                      aria-label="复制 FFmpeg 安装命令"
                      onClick={() => void handleCopyInstallCommand()}
                      className="claw-press inline-flex items-center gap-1.5 rounded-md border border-border/80 bg-background px-2 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:border-primary/45 hover:text-primary cursor-pointer"
                    >
                      <span>{installCommand}</span>
                      {copiedInstallCmd ? (
                        <CheckIcon className="size-3 text-emerald-500" />
                      ) : (
                        <CopyIcon className="size-3 opacity-70" />
                      )}
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  aria-label="重新检测 FFmpeg"
                  onClick={() => void refreshFfmpegStatus()}
                  className="claw-press inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  <RefreshCwIcon className="size-3" />
                  <span>重新检测</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Switch
                    aria-label="开启旁白"
                    checked={activeStoryboard.voiceoverEnabled}
                    onCheckedChange={(checked) =>
                      void updateStoryboardMeta(activeStoryboard.id, {
                        voiceoverEnabled: checked,
                      })
                    }
                  />
                  <span>旁白</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Switch
                    aria-label="开启字幕"
                    checked={activeStoryboard.subtitleEnabled}
                    onCheckedChange={(checked) =>
                      void updateStoryboardMeta(activeStoryboard.id, {
                        subtitleEnabled: checked,
                      })
                    }
                  />
                  <span>字幕</span>
                </label>
                <div className="inline-flex items-center rounded-md bg-muted p-0.5 text-[11px]">
                  <button
                    type="button"
                    aria-pressed={activeStoryboard.transition === 'cut'}
                    onClick={() =>
                      void updateStoryboardMeta(activeStoryboard.id, {
                        transition: 'cut',
                      })
                    }
                    className={cn(
                      'rounded px-2 py-0.5 font-medium cursor-pointer',
                      activeStoryboard.transition === 'cut'
                        ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                        : 'text-muted-foreground',
                    )}
                  >
                    硬切
                  </button>
                  <button
                    type="button"
                    aria-pressed={activeStoryboard.transition === 'fade'}
                    onClick={() =>
                      void updateStoryboardMeta(activeStoryboard.id, {
                        transition: 'fade',
                      })
                    }
                    className={cn(
                      'rounded px-2 py-0.5 font-medium cursor-pointer',
                      activeStoryboard.transition === 'fade'
                        ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                        : 'text-muted-foreground',
                    )}
                  >
                    淡入淡出
                  </button>
                </div>
              </div>
            </div>

            {/* Alerts & Toast Notice */}
            {(storeError || notice) && (
              <div className="flex flex-col gap-1.5 border-b border-border/50 px-4 py-2">
                {storeError && (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
                  >
                    <span className="flex items-center gap-1.5">
                      <AlertCircleIcon className="size-3.5 shrink-0" />
                      <span>{storeError}</span>
                    </span>
                    <button
                      type="button"
                      aria-label="关闭错误提示"
                      onClick={clearError}
                      className="rounded p-0.5 hover:bg-destructive/15 cursor-pointer"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </div>
                )}
                {notice && (
                  <div
                    role="status"
                    className="flex items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/8 px-3 py-1.5 text-xs text-primary"
                  >
                    <SparklesIcon className="size-3.5 shrink-0" />
                    <span>{notice}</span>
                  </div>
                )}
              </div>
            )}

            {/* Director v4.0 Segmented Workspace Tabs */}
            <div className="flex shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-border/60 bg-background px-4 py-2">
              <div
                role="tablist"
                aria-label="导演台工作模式"
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border/70 bg-muted/40 p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'storyboard'}
                  onClick={() => setActiveTab('storyboard')}
                  className={cn(
                    'claw-press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
                    activeTab === 'storyboard'
                      ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <ClapperboardIcon className="size-3.5" />
                  <span>分镜时间轴</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'nle'}
                  onClick={() => setActiveTab('nle')}
                  className={cn(
                    'claw-press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
                    activeTab === 'nle'
                      ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <LayersIcon className="size-3.5" />
                  <span>多轨剪辑 NLE</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'cast'}
                  onClick={() => setActiveTab('cast')}
                  className={cn(
                    'claw-press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
                    activeTab === 'cast'
                      ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <UsersIcon className="size-3.5" />
                  <span>角色定妆 & 唇形</span>
                </button>
              </div>
              <span className="hidden truncate text-[11px] text-muted-foreground md:inline">
                {activeTab === 'storyboard'
                  ? '首尾帧接力分镜与双轨无缝审片'
                  : activeTab === 'nle'
                    ? '主视频 / B-Roll 画中画 / 多角色对白 / BGM 闪避 / Canvas 花字字幕'
                    : '跨镜头角色一致性定妆库与可插拔数字人唇形驱动'}
              </span>
            </div>

            {/* Main Scrollable Stage: Storyboard | Multi-Track NLE | Cast Bible & Lip-Sync */}
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto bg-surface-subtle/40 p-4 dark:bg-rail">
              {activeTab === 'nle' ? (
                <Suspense
                  fallback={
                    <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
                      <Spinner size="sm" />
                      <span>正在载入多轨剪辑台 NLE…</span>
                    </div>
                  }
                >
                  <NleTimelineEditor
                    storyboardId={activeStoryboard.id}
                    storyboardTitle={activeStoryboard.title}
                    shots={activeShots}
                    ffmpegAvailable={Boolean(ffmpegStatus?.available)}
                  />
                </Suspense>
              ) : activeTab === 'cast' ? (
                <Suspense
                  fallback={
                    <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
                      <Spinner size="sm" />
                      <span>正在载入角色定妆库与唇形面板…</span>
                    </div>
                  }
                >
                  <CastLibraryPanel
                    onInsertCastIntoShot={handleInsertCastIntoShot}
                    activeStoryboardTitle={activeStoryboard.title}
                  />
                </Suspense>
              ) : (
                <>
              {/* Top 2-Column Grid: Style Anchor Card + Dual-Video Player */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                {/* Style Anchor Reference Card */}
                <section
                  aria-label="定妆参考图"
                  className="flex flex-col overflow-hidden rounded-xl border border-border/75 bg-card/95 shadow-2xs lg:col-span-5"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2">
                    <div className="flex items-center gap-1.5">
                      <ImagePlusIcon className="size-3.5 text-primary" />
                      <span className="text-xs font-semibold text-foreground">
                        定妆参考图（画风锚点）
                      </span>
                    </div>
                    {activeStoryboard.styleAnchorImageUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          void setStyleAnchorImage(activeStoryboard.id, null)
                        }
                        className="text-[11px] text-muted-foreground hover:text-destructive cursor-pointer"
                      >
                        清除
                      </button>
                    )}
                  </div>

                  <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
                    {activeStoryboard.styleAnchorImageUrl ? (
                      <div className="relative aspect-video w-full overflow-hidden rounded-lg border border-border/70 bg-muted/40">
                        <img
                          src={activeStoryboard.styleAnchorImageUrl}
                          alt="全片定妆参考图"
                          className="h-full w-full object-cover"
                        />
                        <span className="absolute bottom-2 left-2 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-medium text-white">
                          已锚定为第 1 镜首帧
                        </span>
                      </div>
                    ) : (
                      <div className="flex aspect-video w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border/80 bg-muted/25 px-4 text-center">
                        <ImagePlusIcon className="size-5 text-muted-foreground/60" />
                        <p className="text-xs font-medium text-foreground/85">
                          锁定角色与场景画风
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          生成或上传 1 张定妆图，自动作为第 1 镜首帧锚点
                        </p>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={generatingAnchor}
                        onClick={() => void handleGenerateAnchor()}
                        className="claw-press h-7 flex-1 gap-1.5 text-xs"
                      >
                        {generatingAnchor ? (
                          <Spinner className="size-3" />
                        ) : (
                          <SparklesIcon className="size-3" />
                        )}
                        <span>
                          {generatingAnchor ? '正在生成定妆图…' : 'AI 生成定妆图'}
                        </span>
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => anchorFileInputRef.current?.click()}
                        className="claw-press h-7 gap-1 px-2.5 text-xs"
                      >
                        <UploadIcon className="size-3" />
                        <span>上传本地图</span>
                      </Button>
                      <input
                        ref={anchorFileInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => void handleUploadAnchorFile(e)}
                      />
                    </div>
                  </div>
                </section>

                {/* Seamless Dual-Video Preview Player */}
                <div className="lg:col-span-7">
                  <SeamlessStoryboardPlayer
                    shots={activeShots}
                    subtitleEnabled={activeStoryboard.subtitleEnabled}
                    finalVideoPath={activeStoryboard.finalVideoPath}
                  />
                </div>
              </div>

              {/* Shot Timeline & Last-Frame Relay Queue */}
              <section aria-label="分镜时间轴" className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-semibold text-foreground">
                      分镜时间轴 & 尾帧接力队列
                    </h3>
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      共 {activeShots.length} 镜 · 合计 {totalShotDuration}s
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void addShot(activeStoryboard.id)}
                    className="claw-press h-7 gap-1 px-2.5 text-xs"
                  >
                    <PlusIcon className="size-3.5" />
                    <span>添加分镜</span>
                  </Button>
                </div>

                {activeShots.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/80 bg-card/60 px-6 py-10 text-center">
                    <ClapperboardIcon className="size-6 text-muted-foreground/55" />
                    <p className="text-xs text-muted-foreground">
                      当前项目暂无分镜，点击「AI 拆镜」一键生成或手动添加分镜
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {activeShots.map((shot, idx) => {
                      const statusMeta = SHOT_STATUS_META[shot.status];
                      const isShotBusy = renderingShotId === shot.id;
                      const prevShot = idx > 0 ? activeShots[idx - 1] : null;
                      const relayLinked = Boolean(
                        prevShot?.lastFrameUrl &&
                          shot.firstFrameUrl &&
                          prevShot.lastFrameUrl === shot.firstFrameUrl,
                      );

                      return (
                        <div key={shot.id} className="space-y-2">
                          {/* Last-Frame Relay Connector between consecutive shots */}
                          {idx > 0 && (
                            <div
                              data-testid={`relay-indicator-${idx}`}
                              className="flex items-center justify-center gap-1.5 text-[11px]"
                            >
                              <span
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-medium',
                                  relayLinked
                                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                    : 'border-dashed border-border/80 bg-background/70 text-muted-foreground',
                                )}
                              >
                                <Link2Icon className="size-3" />
                                <span>
                                  {relayLinked
                                    ? `已自动接力：镜 ${idx} 尾帧 → 镜 ${idx + 1} 首帧`
                                    : `尾帧接力通道：镜 ${idx} 渲染完成后自动注入镜 ${idx + 1} 首帧`}
                                </span>
                                <ArrowRightIcon className="size-3 opacity-70" />
                              </span>
                            </div>
                          )}

                          {/* Individual Shot Card */}
                          <article
                            data-testid={`storyboard-shot-card-${idx + 1}`}
                            className={cn(
                              'rounded-xl border bg-card p-3.5 shadow-2xs transition-colors',
                              isShotBusy
                                ? 'border-primary/50 ring-1 ring-primary/20'
                                : 'border-border/80',
                            )}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
                              <div className="flex items-center gap-2">
                                <span className="inline-flex h-5 items-center rounded-md bg-primary/10 px-2 font-mono text-[11px] font-semibold text-primary tabular-nums">
                                  Shot {String(idx + 1).padStart(2, '0')}
                                </span>
                                <span
                                  className={cn(
                                    'rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                                    statusMeta.className,
                                  )}
                                >
                                  {statusMeta.label}
                                </span>
                                {shot.firstFrameUrl && (
                                  <span className="inline-flex items-center gap-1 rounded bg-muted/70 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                    首帧已锁定
                                  </span>
                                )}
                                {shot.lastFrameUrl && (
                                  <span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                                    尾帧已提取
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-1">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={
                                    shot.status === 'succeeded'
                                      ? 'outline'
                                      : 'default'
                                  }
                                  disabled={isShotBusy || isCurrentRendering}
                                  onClick={() => void handleRenderSingle(shot.id)}
                                  className="claw-press h-7 gap-1 px-2 text-xs"
                                >
                                  {isShotBusy ? (
                                    <Spinner className="size-3" />
                                  ) : (
                                    <RefreshCwIcon className="size-3" />
                                  )}
                                  <span>
                                    {shot.status === 'succeeded'
                                      ? '重绘此镜'
                                      : '渲染此镜'}
                                  </span>
                                </Button>
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="ghost"
                                  aria-label={`上移第 ${idx + 1} 镜`}
                                  disabled={idx === 0 || isCurrentRendering}
                                  onClick={() =>
                                    void reorderShot(
                                      activeStoryboard.id,
                                      idx,
                                      idx - 1,
                                    )
                                  }
                                  className="size-7"
                                >
                                  <ArrowUpIcon className="size-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="ghost"
                                  aria-label={`下移第 ${idx + 1} 镜`}
                                  disabled={
                                    idx === activeShots.length - 1 ||
                                    isCurrentRendering
                                  }
                                  onClick={() =>
                                    void reorderShot(
                                      activeStoryboard.id,
                                      idx,
                                      idx + 1,
                                    )
                                  }
                                  className="size-7"
                                >
                                  <ArrowDownIcon className="size-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="ghost"
                                  aria-label={`删除第 ${idx + 1} 镜`}
                                  disabled={isCurrentRendering}
                                  onClick={() =>
                                    void deleteShot(activeStoryboard.id, shot.id)
                                  }
                                  className="size-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                >
                                  <Trash2Icon className="size-3.5" />
                                </Button>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                              {/* Frame Relay Thumbnails Column */}
                              <div className="flex gap-2 md:col-span-3 md:flex-col">
                                <div className="flex-1 space-y-1">
                                  <span className="text-[10px] font-medium text-muted-foreground">
                                    首帧 / 尾帧接力
                                  </span>
                                  <div className="grid grid-cols-2 gap-1.5">
                                    <div className="flex aspect-video items-center justify-center overflow-hidden rounded-md border border-border/70 bg-muted/40">
                                      {shot.firstFrameUrl ? (
                                        <img
                                          src={shot.firstFrameUrl}
                                          alt={`镜 ${idx + 1} 首帧`}
                                          className="h-full w-full object-cover"
                                        />
                                      ) : (
                                        <span className="text-[9.5px] text-muted-foreground">
                                          首帧
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex aspect-video items-center justify-center overflow-hidden rounded-md border border-border/70 bg-muted/40">
                                      {shot.lastFrameUrl ? (
                                        <img
                                          src={shot.lastFrameUrl}
                                          alt={`镜 ${idx + 1} 尾帧`}
                                          className="h-full w-full object-cover"
                                        />
                                      ) : (
                                        <span className="text-[9.5px] text-muted-foreground">
                                          尾帧
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                {shot.videoUrl && (
                                  <a
                                    href={shot.videoUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-[10.5px] text-primary hover:underline"
                                  >
                                    <DownloadIcon className="size-3" />
                                    <span>查看已渲染片段</span>
                                  </a>
                                )}
                              </div>

                              {/* Editable Prompt, Camera, Duration, Narration */}
                              <div className="space-y-2.5 md:col-span-9">
                                <Textarea
                                  aria-label={`第 ${idx + 1} 镜画面提示词`}
                                  value={shot.prompt}
                                  onChange={(e) =>
                                    void updateShot(
                                      activeStoryboard.id,
                                      shot.id,
                                      { prompt: e.target.value },
                                    )
                                  }
                                  rows={2}
                                  className="resize-none bg-background text-xs leading-relaxed"
                                />

                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                                  <div className="sm:col-span-3">
                                    <Select
                                      value={shot.cameraMotion || 'none'}
                                      onValueChange={(val) =>
                                        void updateShot(
                                          activeStoryboard.id,
                                          shot.id,
                                          {
                                            cameraMotion:
                                              val === 'none' ? null : val,
                                          },
                                        )
                                      }
                                    >
                                      <SelectTrigger
                                        aria-label={`第 ${idx + 1} 镜运镜`}
                                        className="h-8 bg-background text-xs"
                                      >
                                        <SelectValue placeholder="运镜指令" />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectItem value="none">
                                          默认运镜
                                        </SelectItem>
                                        {VIDEO_CAMERA_MOTIONS.map((motion) => (
                                          <SelectItem
                                            key={motion}
                                            value={motion}
                                          >
                                            {motion}
                                          </SelectItem>
                                        ))}
                                      </SelectContent>
                                    </Select>
                                  </div>

                                  <div className="sm:col-span-3">
                                    <div
                                      role="group"
                                      aria-label={`第 ${idx + 1} 镜时长`}
                                      className="grid grid-cols-4 rounded-md bg-muted/60 p-0.5"
                                    >
                                      {VIDEO_DURATIONS.map((sec) => (
                                        <button
                                          key={sec}
                                          type="button"
                                          aria-pressed={
                                            shot.durationSecs === sec
                                          }
                                          onClick={() =>
                                            void updateShot(
                                              activeStoryboard.id,
                                              shot.id,
                                              { durationSecs: sec },
                                            )
                                          }
                                          className={cn(
                                            'h-7 rounded font-mono text-[11px] tabular-nums cursor-pointer',
                                            shot.durationSecs === sec
                                              ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                                              : 'text-muted-foreground hover:text-foreground',
                                          )}
                                        >
                                          {sec}s
                                        </button>
                                      ))}
                                    </div>
                                  </div>

                                  <div className="sm:col-span-6">
                                    <Input
                                      aria-label={`第 ${idx + 1} 镜旁白台词`}
                                      value={shot.narrationText ?? ''}
                                      onChange={(e) =>
                                        void updateShot(
                                          activeStoryboard.id,
                                          shot.id,
                                          { narrationText: e.target.value },
                                        )
                                      }
                                      placeholder="旁白台词 / 字幕文本（可选）"
                                      className="h-8 bg-background text-xs"
                                    />
                                  </div>
                                </div>

                                {shot.errorMessage && (
                                  <p className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1 text-[11px] text-destructive">
                                    {shot.errorMessage}
                                  </p>
                                )}
                              </div>
                            </div>
                          </article>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
                </>
              )}
            </div>
          </>
        )}
      </main>

      <ConfirmDialog
        open={Boolean(pendingDeleteBoard)}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteBoard(null);
        }}
        title="确认删除长视频分镜项目？"
        description={
          pendingDeleteBoard
            ? `删除后将永久移除「${pendingDeleteBoard.title}」及其全部镜头脚本，无法恢复。`
            : '删除后无法恢复。'
        }
        confirmText="删除"
        destructive
        onConfirm={async () => {
          if (pendingDeleteBoard) {
            await removeStoryboard(pendingDeleteBoard.id);
            setPendingDeleteBoard(null);
          }
        }}
      />
    </div>
  );
}
