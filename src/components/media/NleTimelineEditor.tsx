import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  FilmIcon,
  LayersIcon,
  MicIcon,
  MusicIcon,
  PlusIcon,
  SaveIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  SubtitlesIcon,
  Trash2Icon,
  VideoIcon,
  Volume2Icon,
  VolumeXIcon,
  Wand2Icon,
} from 'lucide-react';

import type { StoryboardShot } from '@/lib/storyboard';
import { cn, uuid } from '@/lib/utils';
import {
  generateTimelineCaptionFrames,
  NLE_CAPTION_PRESETS,
  renderCaptionOverlayPng,
} from '@/lib/v4/director-nle';
import type {
  NleCaptionPreset,
  NleClip,
  NleClipTransition,
  NleTrack,
  NleTrackKind,
} from '@/lib/v4/types';
import { useDirectorNleStore } from '@/stores/v4Workstation';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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

export interface NleTimelineEditorProps {
  storyboardId: string;
  storyboardTitle?: string;
  shots?: readonly StoryboardShot[];
  ffmpegAvailable?: boolean;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

const TRANSITION_OPTIONS: readonly { value: NleClipTransition; label: string }[] = [
  { value: 'cut', label: '硬切 (Cut)' },
  { value: 'fade', label: '淡入淡出 (Fade)' },
  { value: 'dissolve', label: '叠化 (Dissolve)' },
  { value: 'wipe', label: '擦除 (Wipe)' },
];

const CAPTION_PRESET_META: readonly {
  id: NleCaptionPreset;
  label: string;
  hint: string;
}[] = [
  { id: 'glow', label: '霓虹发光', hint: '柔和描边 + 发光阴影' },
  { id: 'box', label: '胶囊底框', hint: '高对比半透明底框' },
  { id: 'karaoke', label: '卡拉OK双色', hint: '逐字高亮推进效果' },
  { id: 'minimal', label: '极简字幕', hint: '清爽影视级阴影字' },
];

const TRACK_STYLE_META: Record<
  NleTrackKind,
  {
    badge: string;
    clipBg: string;
    clipBorder: string;
    clipSelected: string;
    dot: string;
  }
> = {
  video: {
    badge: 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/30',
    clipBg: 'bg-sky-500/15 hover:bg-sky-500/22 dark:bg-sky-500/20 dark:hover:bg-sky-500/30',
    clipBorder: 'border-sky-500/40',
    clipSelected: 'ring-2 ring-sky-500 border-sky-500',
    dot: 'bg-sky-500',
  },
  broll: {
    badge: 'bg-violet-500/12 text-violet-700 dark:text-violet-300 border-violet-500/30',
    clipBg:
      'bg-violet-500/15 hover:bg-violet-500/22 dark:bg-violet-500/20 dark:hover:bg-violet-500/30',
    clipBorder: 'border-violet-500/40',
    clipSelected: 'ring-2 ring-violet-500 border-violet-500',
    dot: 'bg-violet-500',
  },
  voiceover: {
    badge: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    clipBg:
      'bg-emerald-500/15 hover:bg-emerald-500/22 dark:bg-emerald-500/20 dark:hover:bg-emerald-500/30',
    clipBorder: 'border-emerald-500/40',
    clipSelected: 'ring-2 ring-emerald-500 border-emerald-500',
    dot: 'bg-emerald-500',
  },
  bgm: {
    badge: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/30',
    clipBg:
      'bg-amber-500/15 hover:bg-amber-500/22 dark:bg-amber-500/20 dark:hover:bg-amber-500/30',
    clipBorder: 'border-amber-500/40',
    clipSelected: 'ring-2 ring-amber-500 border-amber-500',
    dot: 'bg-amber-500',
  },
  caption: {
    badge: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30',
    clipBg: 'bg-rose-500/15 hover:bg-rose-500/22 dark:bg-rose-500/20 dark:hover:bg-rose-500/30',
    clipBorder: 'border-rose-500/40',
    clipSelected: 'ring-2 ring-rose-500 border-rose-500',
    dot: 'bg-rose-500',
  },
};

function TrackIcon({ kind, className }: { kind: NleTrackKind; className?: string }) {
  switch (kind) {
    case 'video':
      return <FilmIcon className={className} />;
    case 'broll':
      return <VideoIcon className={className} />;
    case 'voiceover':
      return <MicIcon className={className} />;
    case 'bgm':
      return <MusicIcon className={className} />;
    case 'caption':
      return <SubtitlesIcon className={className} />;
  }
}

function getEffectiveDuration(clip: NleClip): number {
  const speed = Math.max(0.25, clip.speed || 1);
  return Math.max(0.5, Number((clip.durationSec / speed).toFixed(2)));
}

/**
 * Claw v4.0 Pillar 4 多轨非线性剪辑台 (Multi-Track NLE Timeline Editor)：
 * - 5 轨可视化时间轴：主视频 / B-Roll 画中画 / 多角色对白 / BGM（含 sidechaincompress 自动闪避）/ 动态花字字幕
 * - 片段精修检查器：起止时间、入点/出点裁切、变速、转场、画中画坐标缩放、角色音色绑定
 * - 免 `libass` 实时 `<canvas>` 透明 PNG 动态字幕编辑器（glow / box / karaoke / minimal）
 * - 一键触发 Rust FFmpeg 多轨渲染管线
 */
export function NleTimelineEditor({
  storyboardId,
  storyboardTitle,
  shots,
  ffmpegAvailable = false,
}: NleTimelineEditorProps) {
  const loading = useDirectorNleStore((s) => s.loading);
  const rendering = useDirectorNleStore((s) => s.rendering);
  const error = useDirectorNleStore((s) => s.error);
  const casts = useDirectorNleStore((s) => s.casts);
  const timeline = useDirectorNleStore((s) => s.timeline);
  const lastRenderResult = useDirectorNleStore((s) => s.lastRenderResult);
  const hydrate = useDirectorNleStore((s) => s.hydrate);
  const updateTimeline = useDirectorNleStore((s) => s.updateTimeline);
  const updateCaptionStyle = useDirectorNleStore((s) => s.updateCaptionStyle);
  const updateClip = useDirectorNleStore((s) => s.updateClip);
  const addClip = useDirectorNleStore((s) => s.addClip);
  const removeClip = useDirectorNleStore((s) => s.removeClip);
  const toggleTrackMute = useDirectorNleStore((s) => s.toggleTrackMute);
  const saveCurrentTimeline = useDirectorNleStore((s) => s.saveCurrentTimeline);
  const renderCurrentTimeline = useDirectorNleStore((s) => s.renderCurrentTimeline);

  const [selectedRef, setSelectedRef] = useState<{
    trackId: string;
    clipId: string;
  } | null>(null);
  const [previewText, setPreviewText] = useState<string>('');
  const [karaokeProgress, setKaraokeProgress] = useState<number>(0.65);
  const [captionPngDataUrl, setCaptionPngDataUrl] = useState<string>('');
  const [bakedFrameCount, setBakedFrameCount] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    void hydrate(storyboardId);
  }, [hydrate, storyboardId]);

  const tracks = useMemo(() => timeline?.tracks ?? [], [timeline]);

  // 自动选中第一个可用片段以便检查器始终有可交互对象
  const activeSelection = useMemo(() => {
    if (selectedRef) {
      const track = tracks.find((t) => t.id === selectedRef.trackId);
      const clip = track?.clips.find((c) => c.id === selectedRef.clipId);
      if (track && clip) return { track, clip };
    }
    for (const track of tracks) {
      if (track.clips.length > 0) {
        return { track, clip: track.clips[0]! };
      }
    }
    return null;
  }, [selectedRef, tracks]);

  const totalDurationSec = useMemo(() => {
    let maxEnd = 10;
    for (const track of tracks) {
      for (const clip of track.clips) {
        const end = clip.startSec + getEffectiveDuration(clip);
        if (end > maxEnd) maxEnd = end;
      }
    }
    return Math.ceil(maxEnd);
  }, [tracks]);

  const totalClipCount = useMemo(
    () => tracks.reduce((sum, t) => sum + t.clips.length, 0),
    [tracks],
  );

  const rulerTicks = useMemo(() => {
    const step = totalDurationSec <= 16 ? 2 : totalDurationSec <= 40 ? 5 : 10;
    const ticks: number[] = [];
    for (let sec = 0; sec <= totalDurationSec; sec += step) {
      ticks.push(sec);
    }
    if (ticks[ticks.length - 1] !== totalDurationSec) {
      ticks.push(totalDurationSec);
    }
    return ticks;
  }, [totalDurationSec]);

  // 动态字幕实时预览文本：优先手动输入 -> 选中的字幕片段 -> 首个字幕片段 -> 默认示例
  const effectivePreviewText = useMemo(() => {
    if (previewText.trim()) return previewText;
    if (activeSelection?.track.kind === 'caption' && activeSelection.clip.text) {
      return activeSelection.clip.text;
    }
    const captionTrack = tracks.find((t) => t.kind === 'caption');
    const firstCaption = captionTrack?.clips[0]?.text;
    return firstCaption || 'Claw v4.0 · 多轨导演台动态花字字幕';
  }, [activeSelection, previewText, tracks]);

  // 实时渲染 `<canvas>` 预览与透明 PNG Data URL（免 libass）
  useEffect(() => {
    if (!timeline) return;
    const style = timeline.captionStyle;
    const rendered = renderCaptionOverlayPng(effectivePreviewText, style, {
      width: 640,
      height: 360,
      karaokeProgress,
    });
    setCaptionPngDataUrl(rendered.pngDataUrl);

    const canvas = canvasRef.current;
    if (!canvas) return;
    if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) {
      return;
    }
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // 绘制深色电影画幅参考背景，便于实时审阅透明花字对比度
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#0f172a');
    grad.addColorStop(1, '#1e293b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 安全框辅助线
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(24, 18, w - 48, h - 36);
    ctx.setLineDash([]);

    const fontWeight = style.bold ? '700' : '400';
    const scaledFontSize = Math.max(14, Math.round((style.fontSize * w) / 1280));
    ctx.font = `${fontWeight} ${scaledFontSize}px ${style.fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const cx = w / 2;
    const cy = (Math.max(12, Math.min(92, style.yPercent)) / 100) * h;
    const text = effectivePreviewText.trim();
    const metrics = ctx.measureText(text);
    const textW = Math.min(w - 64, metrics.width || text.length * scaledFontSize * 0.65);

    if (style.preset === 'box' || style.preset === 'karaoke') {
      ctx.save();
      ctx.fillStyle = style.backgroundColor || 'rgba(15, 23, 42, 0.78)';
      ctx.fillRect(cx - textW / 2 - 18, cy - scaledFontSize / 2 - 10, textW + 36, scaledFontSize + 20);
      ctx.restore();
    }

    if (style.preset === 'glow') {
      ctx.save();
      ctx.shadowColor = style.highlightColor || '#38bdf8';
      ctx.shadowBlur = 14;
      ctx.lineWidth = 3;
      ctx.strokeStyle = style.outlineColor || '#0284c7';
      ctx.strokeText(text, cx, cy);
      ctx.fillStyle = style.textColor || '#ffffff';
      ctx.fillText(text, cx, cy);
      ctx.restore();
    } else if (style.preset === 'karaoke') {
      const splitIdx = Math.max(1, Math.round(text.length * karaokeProgress));
      const leftPart = text.slice(0, splitIdx);
      const rightPart = text.slice(splitIdx);
      ctx.save();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = style.outlineColor || '#0f172a';
      ctx.strokeText(text, cx, cy);
      ctx.textAlign = 'left';
      const startX = cx - textW / 2;
      ctx.fillStyle = style.highlightColor || '#facc15';
      ctx.fillText(leftPart, startX, cy);
      const leftW = ctx.measureText(leftPart).width || leftPart.length * scaledFontSize * 0.65;
      ctx.fillStyle = style.textColor || '#e2e8f0';
      ctx.fillText(rightPart, startX + leftW, cy);
      ctx.restore();
    } else {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
      ctx.shadowBlur = 6;
      ctx.lineWidth = 2;
      ctx.strokeStyle = style.outlineColor || 'rgba(0, 0, 0, 0.85)';
      ctx.strokeText(text, cx, cy);
      ctx.fillStyle = style.textColor || '#ffffff';
      ctx.fillText(text, cx, cy);
      ctx.restore();
    }
  }, [effectivePreviewText, karaokeProgress, timeline]);

  const handleAddClipToTrack = useCallback(
    (track: NleTrack) => {
      const lastEnd = track.clips.reduce(
        (max, c) => Math.max(max, c.startSec + getEffectiveDuration(c)),
        0,
      );
      const newClipId = `clip_${track.kind}_${uuid().slice(0, 6)}`;
      const defaultClip: NleClip = {
        id: newClipId,
        trackId: track.id,
        label:
          track.kind === 'video'
            ? `镜头 ${track.clips.length + 1}`
            : track.kind === 'broll'
              ? `画中画 ${track.clips.length + 1}`
              : track.kind === 'voiceover'
                ? `对白 ${track.clips.length + 1}`
                : track.kind === 'bgm'
                  ? `配乐段 ${track.clips.length + 1}`
                  : `花字字幕 ${track.clips.length + 1}`,
        sourceUrl:
          track.kind === 'video' || track.kind === 'broll'
            ? `https://demo.claw.local/${track.kind}-${track.clips.length + 1}.mp4`
            : track.kind === 'bgm'
              ? timeline?.bgmUrl ?? 'https://demo.claw.local/bgm-loop.mp3'
              : undefined,
        text:
          track.kind === 'caption'
            ? '新建动态花字字幕片段'
            : track.kind === 'voiceover'
              ? '在此输入角色对白或旁白内容'
              : undefined,
        castId: track.kind === 'voiceover' ? casts[0]?.id : undefined,
        startSec: Number(lastEnd.toFixed(1)),
        durationSec: track.kind === 'bgm' ? 6 : 4,
        trimStartSec: 0,
        trimEndSec: track.kind === 'bgm' ? 6 : 4,
        speed: 1,
        volume: track.kind === 'bgm' ? 0.3 : 1,
        transition: track.kind === 'video' || track.kind === 'broll' ? 'fade' : undefined,
        pipX: track.kind === 'broll' ? 760 : undefined,
        pipY: track.kind === 'broll' ? 48 : undefined,
        pipScale: track.kind === 'broll' ? 0.32 : undefined,
      };
      addClip(track.id, defaultClip);
      setSelectedRef({ trackId: track.id, clipId: newClipId });
      setStatusMessage(`已在「${track.name}」新增片段`);
    },
    [addClip, casts, timeline?.bgmUrl],
  );

  const handleSyncFromStoryboard = useCallback(() => {
    if (!timeline || !shots || shots.length === 0) return;
    const sorted = [...shots].sort((a, b) => a.seq - b.seq);
    let cursor = 0;
    const videoClips: NleClip[] = [];
    const voClips: NleClip[] = [];
    const captionClips: NleClip[] = [];

    for (let i = 0; i < sorted.length; i += 1) {
      const shot = sorted[i]!;
      const dur = Math.max(1, shot.durationSecs || 5);
      videoClips.push({
        id: `clip_sb_v_${shot.id}`,
        trackId: 'trk_video',
        label: `Shot ${String(i + 1).padStart(2, '0')} · ${shot.prompt.slice(0, 14)}`,
        sourceUrl: shot.videoUrl ?? undefined,
        startSec: cursor,
        durationSec: dur,
        trimStartSec: 0,
        trimEndSec: dur,
        speed: 1,
        volume: 0.9,
        transition: 'fade',
      });
      if (shot.narrationText?.trim()) {
        voClips.push({
          id: `clip_sb_vo_${shot.id}`,
          trackId: 'trk_voice',
          label: `旁白 S${i + 1}`,
          castId: casts[0]?.id,
          text: shot.narrationText.trim(),
          startSec: cursor + 0.2,
          durationSec: Math.max(1, dur - 0.4),
          speed: 1,
          volume: 1,
        });
        captionClips.push({
          id: `clip_sb_cap_${shot.id}`,
          trackId: 'trk_caption',
          label: `字幕 S${i + 1}`,
          text: shot.narrationText.trim(),
          startSec: cursor + 0.2,
          durationSec: Math.max(1, dur - 0.4),
          speed: 1,
          volume: 1,
        });
      }
      cursor += dur;
    }

    const nextTracks = timeline.tracks.map((trk) => {
      if (trk.kind === 'video') return { ...trk, clips: videoClips };
      if (trk.kind === 'voiceover' && voClips.length > 0) return { ...trk, clips: voClips };
      if (trk.kind === 'caption' && captionClips.length > 0) return { ...trk, clips: captionClips };
      return trk;
    });
    updateTimeline({ tracks: nextTracks });
    if (videoClips[0]) {
      setSelectedRef({ trackId: 'trk_video', clipId: videoClips[0].id });
    }
    setStatusMessage(`已从当前分镜同步 ${videoClips.length} 段主视频与 ${captionClips.length} 条字幕`);
  }, [casts, shots, timeline, updateTimeline]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveCurrentTimeline();
      setStatusMessage('多轨 NLE 时间轴已持久化保存');
    } finally {
      setSaving(false);
    }
  };

  const handleRender = async () => {
    const safeFileName = `${(storyboardTitle || storyboardId)
      .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
      .slice(0, 36)}-nle.mp4`;
    const res = await renderCurrentTimeline(safeFileName);
    if (res?.ok) {
      setStatusMessage(
        `FFmpeg 多轨渲染完成：${res.exportPath}（${res.durationSec}s · 字幕模式 ${res.subtitleMode}）`,
      );
    }
  };

  const handleBakeCaptionFrames = () => {
    if (!timeline) return;
    const frames = generateTimelineCaptionFrames(timeline, { width: 1280, height: 720 });
    setBakedFrameCount(frames.length);
    setStatusMessage(`已预生成 ${frames.length} 帧 1280×720 透明 PNG 花字叠层（无需 libass）`);
  };

  if (loading && !timeline) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
        <Spinner size="sm" />
        <span>正在加载多轨 NLE 时间轴…</span>
      </div>
    );
  }

  if (!timeline) {
    return null;
  }

  return (
    <div
      data-testid="nle-timeline-editor"
      className="claw-panel-enter flex flex-col gap-4"
    >
      {/* Top NLE Action & Render Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/75 bg-card p-3.5 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <LayersIcon className="size-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">
              多轨非线性剪辑台 (NLE 2.0)
            </h3>
          </div>
          <Badge variant="secondary" className="font-mono text-[10.5px] tabular-nums">
            {tracks.length} 轨 · {totalClipCount} 片段 · {totalDurationSec}s
          </Badge>
          <Badge
            variant="outline"
            className={cn(
              'text-[10.5px]',
              timeline.duckingEnabled
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'text-muted-foreground',
            )}
          >
            {timeline.duckingEnabled ? 'BGM 自动闪避已开启' : 'BGM 自动闪避已关闭'}
          </Badge>
          {!ffmpegAvailable && (
            <span className="text-[11px] text-muted-foreground">
              （支持浏览器预览模拟与无 libass PNG 花字导出）
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {shots && shots.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleSyncFromStoryboard}
              className="claw-press h-7 gap-1 px-2.5 text-xs"
            >
              <Wand2Icon className="size-3" />
              <span>从分镜同步轨道</span>
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={() => void handleSave()}
            className="claw-press h-7 gap-1 px-2.5 text-xs"
          >
            {saving ? <Spinner className="size-3" /> : <SaveIcon className="size-3" />}
            <span>保存时间轴</span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={rendering}
            onClick={() => void handleRender()}
            className="claw-press h-7 gap-1.5 px-3 text-xs font-medium"
          >
            {rendering ? <Spinner className="size-3" /> : <FilmIcon className="size-3" />}
            <span>{rendering ? '多轨渲染中…' : '一键 FFmpeg 多轨渲染'}</span>
          </Button>
        </div>
      </div>

      {/* Error / Status / Render Result Banners */}
      {(error || statusMessage || lastRenderResult) && (
        <div className="space-y-1.5">
          {error && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <AlertCircleIcon className="size-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {statusMessage && (
            <div
              role="status"
              className="flex items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/8 px-3 py-1.5 text-xs text-primary"
            >
              <SparklesIcon className="size-3.5 shrink-0" />
              <span>{statusMessage}</span>
            </div>
          )}
          {lastRenderResult && (
            <div
              data-testid="nle-render-result"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200"
            >
              <div className="flex min-w-0 items-center gap-2">
                <CheckCircle2Icon className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span className="truncate font-mono text-[11px]">
                  成片输出：{lastRenderResult.exportPath}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge variant="secondary" className="font-mono text-[10px] tabular-nums">
                  {lastRenderResult.durationSec}s
                </Badge>
                <Badge
                  variant="outline"
                  className="border-emerald-500/40 font-mono text-[10px] text-emerald-700 dark:text-emerald-300"
                >
                  {lastRenderResult.subtitleMode === 'png_overlay'
                    ? 'Canvas PNG 透明叠加'
                    : lastRenderResult.subtitleMode}
                </Badge>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Multi-Track Visual Timeline Grid */}
      <section
        aria-label="多轨时间轴画布"
        className="overflow-hidden rounded-xl border border-border/75 bg-card shadow-2xs"
      >
        {/* Time Ruler */}
        <div className="flex items-center border-b border-border/70 bg-muted/30">
          <div className="flex w-44 shrink-0 items-center justify-between border-r border-border/60 px-3 py-2 text-[11px] font-medium text-muted-foreground">
            <span>轨道列表</span>
            <span className="font-mono tabular-nums">0s–{totalDurationSec}s</span>
          </div>
          <div className="h-8 min-w-0 flex-1 px-2">
            <div className="relative h-full w-full">
              {rulerTicks.map((tick, idx) => {
                const pct = (tick / totalDurationSec) * 100;
                const isFirst = idx === 0;
                const isLast = idx === rulerTicks.length - 1;
                return (
                  <div
                    key={tick}
                    style={{ left: `${pct}%` }}
                    className={cn(
                      'absolute top-0 bottom-0 flex flex-col justify-end pb-1',
                      isFirst
                        ? 'translate-x-0 items-start'
                        : isLast
                          ? '-translate-x-full items-end'
                          : '-translate-x-1/2 items-center',
                    )}
                  >
                    <span className="px-0.5 font-mono text-[10px] leading-none whitespace-nowrap text-muted-foreground tabular-nums">
                      {tick}s
                    </span>
                    <span className="mt-0.5 h-1.5 w-px bg-border" />
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Track Rows */}
        <div className="divide-y divide-border/60">
          {tracks.map((track) => {
            const meta = TRACK_STYLE_META[track.kind];
            return (
              <div
                key={track.id}
                data-testid={`nle-track-${track.kind}`}
                className={cn(
                  'flex min-h-[62px] items-stretch transition-opacity',
                  track.muted && 'opacity-55',
                )}
              >
                {/* Track Header */}
                <div className="flex w-44 shrink-0 flex-col justify-between gap-1 border-r border-border/60 bg-muted/15 px-3 py-2">
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className={cn('size-2 shrink-0 rounded-full', meta.dot)} />
                      <TrackIcon kind={track.kind} className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate text-[11.5px] font-medium text-foreground">
                        {track.name}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                      {track.clips.length} 片段
                    </span>
                    <div className="flex items-center gap-0.5">
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`${track.muted ? '取消静音' : '静音'} ${track.name}`}
                        onClick={() => toggleTrackMute(track.id)}
                        className="size-6 text-muted-foreground hover:text-foreground"
                      >
                        {track.muted ? (
                          <VolumeXIcon className="size-3 text-destructive" />
                        ) : (
                          <Volume2Icon className="size-3" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`添加片段到 ${track.name}`}
                        onClick={() => handleAddClipToTrack(track)}
                        className="size-6 text-muted-foreground hover:text-primary"
                      >
                        <PlusIcon className="size-3" />
                      </Button>
                    </div>
                  </div>
                </div>

                {/* Track Clips Lane */}
                <div className="relative min-w-0 flex-1 bg-background/50 px-2 py-2 dark:bg-rail/40">
                  {track.clips.length === 0 ? (
                    <div className="flex h-full items-center justify-center rounded-md border border-dashed border-border/60 text-[11px] text-muted-foreground">
                      暂无片段，点击左侧 + 添加
                    </div>
                  ) : (
                    <div className="relative h-11 w-full">
                      {track.clips.map((clip) => {
                        const effDur = getEffectiveDuration(clip);
                        const leftPct = Math.min(92, (clip.startSec / totalDurationSec) * 100);
                        const widthPct = Math.max(
                          8,
                          Math.min(100 - leftPct, (effDur / totalDurationSec) * 100),
                        );
                        const isSelected =
                          activeSelection?.track.id === track.id &&
                          activeSelection?.clip.id === clip.id;

                        return (
                          <button
                            key={clip.id}
                            type="button"
                            data-testid={`nle-clip-${clip.id}`}
                            aria-pressed={isSelected}
                            onClick={() => setSelectedRef({ trackId: track.id, clipId: clip.id })}
                            style={{
                              left: `${leftPct}%`,
                              width: `${widthPct}%`,
                            }}
                            className={cn(
                              'claw-press absolute top-0.5 bottom-0.5 flex flex-col justify-between overflow-hidden rounded-md border px-2 py-1 text-left transition-all cursor-pointer',
                              meta.clipBg,
                              meta.clipBorder,
                              isSelected && meta.clipSelected,
                            )}
                          >
                            <span className="truncate text-[11px] font-medium text-foreground">
                              {clip.label}
                            </span>
                            <div className="flex items-center gap-1.5 font-mono text-[9.5px] text-muted-foreground tabular-nums">
                              <span>
                                {clip.startSec.toFixed(1)}s · {effDur}s
                              </span>
                              {clip.speed !== 1 && (
                                <span className="rounded bg-background/70 px-1 text-foreground">
                                  {clip.speed}x
                                </span>
                              )}
                              {clip.transition && clip.transition !== 'cut' && (
                                <span className="rounded bg-background/70 px-1">
                                  {clip.transition}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Bottom 2-Column Inspector: Clip + BGM Ducking (Left) | Dynamic Canvas Caption Editor (Right) */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Left: Selected Clip Inspector + BGM Auto-Ducking */}
        <div className="space-y-4 xl:col-span-6">
          {/* Selected Clip Controls */}
          <section
            aria-label="片段属性检查器"
            className="rounded-xl border border-border/75 bg-card p-4 shadow-2xs"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <SlidersHorizontalIcon className="size-3.5 text-primary" />
                <h4 className="text-xs font-semibold text-foreground">片段精修与参数</h4>
                {activeSelection && (
                  <Badge
                    variant="outline"
                    className={cn(
                      'text-[10px]',
                      TRACK_STYLE_META[activeSelection.track.kind].badge,
                    )}
                  >
                    {activeSelection.track.name}
                  </Badge>
                )}
              </div>
              {activeSelection && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="删除当前片段"
                  onClick={() => {
                    removeClip(activeSelection.track.id, activeSelection.clip.id);
                    setSelectedRef(null);
                  }}
                  className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2Icon className="size-3.5" />
                  <span>移除片段</span>
                </Button>
              )}
            </div>

            {!activeSelection ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                在上方时间轴点击任意片段以编辑裁切、变速、转场或对白内容
              </p>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="nle-clip-label" className="text-[11px]">
                      片段名称
                    </Label>
                    <Input
                      id="nle-clip-label"
                      value={activeSelection.clip.label}
                      onChange={(e) =>
                        updateClip(activeSelection.track.id, activeSelection.clip.id, {
                          label: e.target.value,
                        })
                      }
                      className="h-8 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px]">播放倍速 (Speed)</Label>
                    <div
                      role="group"
                      aria-label="片段倍速"
                      className="grid grid-cols-6 gap-1 rounded-md bg-muted/55 p-0.5"
                    >
                      {SPEED_OPTIONS.map((sp) => (
                        <button
                          key={sp}
                          type="button"
                          aria-pressed={activeSelection.clip.speed === sp}
                          onClick={() =>
                            updateClip(activeSelection.track.id, activeSelection.clip.id, {
                              speed: sp,
                            })
                          }
                          className={cn(
                            'h-7 rounded font-mono text-[10.5px] tabular-nums cursor-pointer',
                            activeSelection.clip.speed === sp
                              ? 'bg-background font-semibold text-foreground shadow-2xs dark:bg-surface-elevated'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {sp}x
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Start / Duration / Trim In / Trim Out */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div className="space-y-1">
                    <Label htmlFor="nle-clip-start" className="text-[11px]">
                      起始 (s)
                    </Label>
                    <Input
                      id="nle-clip-start"
                      type="number"
                      step="0.1"
                      min="0"
                      value={activeSelection.clip.startSec}
                      onChange={(e) =>
                        updateClip(activeSelection.track.id, activeSelection.clip.id, {
                          startSec: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="h-8 font-mono text-xs tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="nle-clip-duration" className="text-[11px]">
                      时长 (s)
                    </Label>
                    <Input
                      id="nle-clip-duration"
                      type="number"
                      step="0.5"
                      min="0.5"
                      value={activeSelection.clip.durationSec}
                      onChange={(e) =>
                        updateClip(activeSelection.track.id, activeSelection.clip.id, {
                          durationSec: Math.max(0.5, Number(e.target.value) || 1),
                        })
                      }
                      className="h-8 font-mono text-xs tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="nle-clip-trim-in" className="text-[11px]">
                      入点裁切 (s)
                    </Label>
                    <Input
                      id="nle-clip-trim-in"
                      type="number"
                      step="0.1"
                      min="0"
                      value={activeSelection.clip.trimStartSec ?? 0}
                      onChange={(e) =>
                        updateClip(activeSelection.track.id, activeSelection.clip.id, {
                          trimStartSec: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="h-8 font-mono text-xs tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="nle-clip-trim-out" className="text-[11px]">
                      出点裁切 (s)
                    </Label>
                    <Input
                      id="nle-clip-trim-out"
                      type="number"
                      step="0.1"
                      min="0"
                      value={
                        activeSelection.clip.trimEndSec ?? activeSelection.clip.durationSec
                      }
                      onChange={(e) =>
                        updateClip(activeSelection.track.id, activeSelection.clip.id, {
                          trimEndSec: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="h-8 font-mono text-xs tabular-nums"
                    />
                  </div>
                </div>

                {/* Track-specific fields */}
                {(activeSelection.track.kind === 'video' ||
                  activeSelection.track.kind === 'broll') && (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label className="text-[11px]">转场效果 (Transition)</Label>
                      <Select
                        value={activeSelection.clip.transition ?? 'cut'}
                        onValueChange={(val) =>
                          updateClip(activeSelection.track.id, activeSelection.clip.id, {
                            transition: val as NleClipTransition,
                          })
                        }
                      >
                        <SelectTrigger aria-label="转场效果" className="h-8 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {TRANSITION_OPTIONS.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="nle-clip-url" className="text-[11px]">
                        素材 URL / 路径
                      </Label>
                      <Input
                        id="nle-clip-url"
                        value={activeSelection.clip.sourceUrl ?? ''}
                        onChange={(e) =>
                          updateClip(activeSelection.track.id, activeSelection.clip.id, {
                            sourceUrl: e.target.value,
                          })
                        }
                        placeholder="https://... 或本地视频路径"
                        className="h-8 font-mono text-xs"
                      />
                    </div>
                  </div>
                )}

                {activeSelection.track.kind === 'broll' && (
                  <div className="grid grid-cols-3 gap-2.5 rounded-lg border border-border/60 bg-muted/20 p-2.5">
                    <div className="space-y-1">
                      <Label htmlFor="nle-pip-x" className="text-[11px]">
                        PiP X (px)
                      </Label>
                      <Input
                        id="nle-pip-x"
                        type="number"
                        value={activeSelection.clip.pipX ?? 720}
                        onChange={(e) =>
                          updateClip(activeSelection.track.id, activeSelection.clip.id, {
                            pipX: Number(e.target.value) || 0,
                          })
                        }
                        className="h-7 font-mono text-xs tabular-nums"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="nle-pip-y" className="text-[11px]">
                        PiP Y (px)
                      </Label>
                      <Input
                        id="nle-pip-y"
                        type="number"
                        value={activeSelection.clip.pipY ?? 48}
                        onChange={(e) =>
                          updateClip(activeSelection.track.id, activeSelection.clip.id, {
                            pipY: Number(e.target.value) || 0,
                          })
                        }
                        className="h-7 font-mono text-xs tabular-nums"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="nle-pip-scale" className="text-[11px]">
                        PiP 缩放 (0.1–1)
                      </Label>
                      <Input
                        id="nle-pip-scale"
                        type="number"
                        step="0.05"
                        min="0.1"
                        max="1"
                        value={activeSelection.clip.pipScale ?? 0.34}
                        onChange={(e) =>
                          updateClip(activeSelection.track.id, activeSelection.clip.id, {
                            pipScale: Math.min(1, Math.max(0.1, Number(e.target.value) || 0.34)),
                          })
                        }
                        className="h-7 font-mono text-xs tabular-nums"
                      />
                    </div>
                  </div>
                )}

                {activeSelection.track.kind === 'voiceover' && (
                  <div className="space-y-2">
                    <div className="space-y-1">
                      <Label className="text-[11px]">绑定配音角色 (Cast Bible)</Label>
                      <Select
                        value={activeSelection.clip.castId ?? 'none'}
                        onValueChange={(val) =>
                          updateClip(activeSelection.track.id, activeSelection.clip.id, {
                            castId: val === 'none' ? undefined : val,
                          })
                        }
                      >
                        <SelectTrigger aria-label="绑定配音角色" className="h-8 text-xs">
                          <SelectValue placeholder="选择角色音色" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">默认旁白音色</SelectItem>
                          {casts.map((cast) => (
                            <SelectItem key={cast.id} value={cast.id}>
                              {cast.name} ({cast.voiceId || 'default'})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="nle-vo-text" className="text-[11px]">
                        对白台词文本
                      </Label>
                      <Textarea
                        id="nle-vo-text"
                        rows={2}
                        value={activeSelection.clip.text ?? ''}
                        onChange={(e) =>
                          updateClip(activeSelection.track.id, activeSelection.clip.id, {
                            text: e.target.value,
                          })
                        }
                        className="resize-none text-xs"
                      />
                    </div>
                  </div>
                )}

                {activeSelection.track.kind === 'caption' && (
                  <div className="space-y-1">
                    <Label htmlFor="nle-cap-text" className="text-[11px]">
                      字幕正文（同步预览至右侧 Canvas）
                    </Label>
                    <Input
                      id="nle-cap-text"
                      value={activeSelection.clip.text ?? ''}
                      onChange={(e) => {
                        updateClip(activeSelection.track.id, activeSelection.clip.id, {
                          text: e.target.value,
                        });
                        setPreviewText(e.target.value);
                      }}
                      className="h-8 text-xs"
                    />
                  </div>
                )}
              </div>
            )}
          </section>

          {/* BGM Mix & Sidechain Auto-Ducking Panel */}
          <section
            aria-label="BGM 混音与自动闪避"
            className="rounded-xl border border-border/75 bg-card p-4 shadow-2xs"
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <MusicIcon className="size-3.5 text-amber-600 dark:text-amber-400" />
                <h4 className="text-xs font-semibold text-foreground">
                  BGM 配乐与自动闪避 (Sidechain Ducking)
                </h4>
              </div>
              <label className="inline-flex items-center gap-2 text-xs">
                <span className="text-muted-foreground">人声触发闪避</span>
                <Switch
                  aria-label="BGM 自动闪避"
                  checked={timeline.duckingEnabled}
                  onCheckedChange={(checked) => updateTimeline({ duckingEnabled: checked })}
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="space-y-1 sm:col-span-7">
                <Label htmlFor="nle-bgm-url" className="text-[11px]">
                  BGM 音频 URL / 本地路径
                </Label>
                <Input
                  id="nle-bgm-url"
                  value={timeline.bgmUrl ?? ''}
                  onChange={(e) =>
                    updateTimeline({ bgmUrl: e.target.value.trim() || null })
                  }
                  placeholder="https://... 或本地 .mp3 / .wav 路径"
                  className="h-8 font-mono text-xs"
                />
              </div>
              <div className="space-y-1 sm:col-span-5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="nle-bgm-volume" className="text-[11px]">
                    BGM 音量
                  </Label>
                  <span className="font-mono text-[11px] font-medium text-foreground tabular-nums">
                    {Math.round(timeline.bgmVolume * 100)}%
                  </span>
                </div>
                <input
                  id="nle-bgm-volume"
                  aria-label="BGM 音量"
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(timeline.bgmVolume * 100)}
                  onChange={(e) =>
                    updateTimeline({ bgmVolume: Number(e.target.value) / 100 })
                  }
                  className="h-8 w-full accent-primary cursor-pointer"
                />
              </div>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              开启后，FFmpeg 将通过 <code className="font-mono">sidechaincompress</code>{' '}
              在对白轨发声时自动压低背景音乐音量，避免人声被掩蔽。
            </p>
          </section>
        </div>

        {/* Right: Dynamic Caption Style Editor + Live Canvas PNG Preview (libass-free) */}
        <section
          aria-label="动态花字字幕样式编辑器"
          className="flex flex-col gap-3.5 rounded-xl border border-border/75 bg-card p-4 shadow-2xs xl:col-span-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <SubtitlesIcon className="size-3.5 text-rose-600 dark:text-rose-400" />
              <h4 className="text-xs font-semibold text-foreground">
                动态花字字幕编辑器（Canvas PNG · 零 libass）
              </h4>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleBakeCaptionFrames}
              className="claw-press h-7 gap-1 px-2.5 text-xs"
            >
              <SparklesIcon className="size-3" />
              <span>预渲染 PNG 叠层帧</span>
            </Button>
          </div>

          {/* Live 16:9 Canvas Preview Stage */}
          <div className="relative overflow-hidden rounded-lg border border-border/80 bg-zinc-950">
            <canvas
              ref={canvasRef}
              data-testid="nle-caption-preview-canvas"
              width={640}
              height={360}
              className="block aspect-video w-full"
            />
            <div className="pointer-events-none absolute top-2 left-2 flex items-center gap-1.5">
              <span className="rounded bg-black/70 px-2 py-0.5 font-mono text-[10px] text-zinc-200">
                Preset: {timeline.captionStyle.preset}
              </span>
              <span className="rounded bg-black/70 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                {captionPngDataUrl.startsWith('data:image/png') ? 'PNG Ready' : 'Canvas Ready'}
              </span>
              {bakedFrameCount !== null && (
                <span className="rounded bg-primary/85 px-2 py-0.5 font-mono text-[10px] text-primary-foreground">
                  已烘焙 {bakedFrameCount} 帧
                </span>
              )}
            </div>
          </div>

          {/* 4 Caption Style Presets */}
          <div
            role="group"
            aria-label="花字样式预设"
            className="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
          >
            {CAPTION_PRESET_META.map((preset) => {
              const active = timeline.captionStyle.preset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => updateCaptionStyle({ ...NLE_CAPTION_PRESETS[preset.id] })}
                  className={cn(
                    'claw-press flex flex-col items-start rounded-lg border px-2.5 py-1.5 text-left transition-colors cursor-pointer',
                    active
                      ? 'border-primary bg-primary/10 text-foreground'
                      : 'border-border/70 bg-muted/20 text-muted-foreground hover:border-border hover:text-foreground',
                  )}
                >
                  <span className="text-xs font-medium">{preset.label}</span>
                  <span className="line-clamp-1 text-[10px] opacity-80">{preset.hint}</span>
                </button>
              );
            })}
          </div>

          {/* Preview Text + Font Size / Position / Karaoke / Colors */}
          <div className="space-y-2.5">
            <div className="space-y-1">
              <Label htmlFor="nle-caption-preview-input" className="text-[11px]">
                预览字幕示例文本
              </Label>
              <Input
                id="nle-caption-preview-input"
                value={effectivePreviewText}
                onChange={(e) => setPreviewText(e.target.value)}
                className="h-8 text-xs"
              />
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <Label htmlFor="nle-caption-size" className="text-[11px]">
                    字号
                  </Label>
                  <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                    {timeline.captionStyle.fontSize}px
                  </span>
                </div>
                <input
                  id="nle-caption-size"
                  aria-label="字幕字号"
                  type="range"
                  min={24}
                  max={72}
                  value={timeline.captionStyle.fontSize}
                  onChange={(e) =>
                    updateCaptionStyle({ fontSize: Number(e.target.value) })
                  }
                  className="h-7 w-full accent-primary cursor-pointer"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <Label htmlFor="nle-caption-ypos" className="text-[11px]">
                    纵向位置 Y
                  </Label>
                  <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                    {timeline.captionStyle.yPercent}%
                  </span>
                </div>
                <input
                  id="nle-caption-ypos"
                  aria-label="字幕纵向位置"
                  type="range"
                  min={15}
                  max={92}
                  value={timeline.captionStyle.yPercent}
                  onChange={(e) =>
                    updateCaptionStyle({ yPercent: Number(e.target.value) })
                  }
                  className="h-7 w-full accent-primary cursor-pointer"
                />
              </div>

              <div className="flex items-end justify-between gap-2 pb-1">
                <label className="inline-flex items-center gap-1.5 text-xs">
                  <Switch
                    aria-label="字幕加粗"
                    checked={timeline.captionStyle.bold}
                    onCheckedChange={(checked) => updateCaptionStyle({ bold: checked })}
                  />
                  <span>加粗</span>
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    aria-label="主文字颜色"
                    type="color"
                    value={timeline.captionStyle.textColor}
                    onChange={(e) => updateCaptionStyle({ textColor: e.target.value })}
                    className="size-6 rounded border border-border bg-transparent cursor-pointer"
                  />
                  <input
                    aria-label="高亮发光颜色"
                    type="color"
                    value={timeline.captionStyle.highlightColor}
                    onChange={(e) =>
                      updateCaptionStyle({ highlightColor: e.target.value })
                    }
                    className="size-6 rounded border border-border bg-transparent cursor-pointer"
                  />
                </div>
              </div>
            </div>

            {timeline.captionStyle.preset === 'karaoke' && (
              <div className="space-y-1 rounded-lg border border-border/60 bg-muted/20 p-2.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="nle-karaoke-progress" className="text-[11px]">
                    卡拉 OK 高亮进度预览
                  </Label>
                  <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                    {Math.round(karaokeProgress * 100)}%
                  </span>
                </div>
                <input
                  id="nle-karaoke-progress"
                  aria-label="卡拉 OK 高亮进度"
                  type="range"
                  min={10}
                  max={100}
                  value={Math.round(karaokeProgress * 100)}
                  onChange={(e) => setKaraokeProgress(Number(e.target.value) / 100)}
                  className="h-6 w-full accent-amber-500 cursor-pointer"
                />
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
