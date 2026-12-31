/**
 * Claw v3.0 长视频导演台（Storyboard Director）数据契约、IPC 桥接、
 * 浏览器本地持久化降级、SRT 字幕生成与素材包导出工具。
 *
 * - Tauri 桌面端 & Vitest 单测：调用 Rust `mission.rs` 与 `media/ffmpeg_stitch.rs` 命令。
 * - 纯浏览器预览 (`shouldUseBrowserFallback()`)：通过 localStorage 完整持久化分镜脚本与镜头，
 *   并在无 FFmpeg 环境下支持无缝连播与素材包（脚本 + SRT + 分镜素材）导出。
 */

import { saveTextFileWithDialog } from '@/lib/file-export';
import { saveMediaToDisk } from '@/lib/media';
import { shouldUseBrowserFallback, tauriInvoke } from '@/lib/tauri-bridge';
import { now, uuid } from '@/lib/utils';
import { extractVideoLastFrameViaRust } from '@/lib/video-frame';

export { extractVideoLastFrameViaRust };

export type StoryboardTransition = 'cut' | 'fade';

export type StoryboardStatus =
  | 'draft'
  | 'rendering'
  | 'stitching'
  | 'completed'
  | 'failed';

export type StoryboardShotStatus =
  | 'pending'
  | 'generating'
  | 'succeeded'
  | 'failed';

export interface Storyboard {
  id: string;
  title: string;
  concept: string;
  targetDurationSecs: number;
  aspectRatio: string;
  resolution: string;
  styleAnchorImageUrl?: string | null;
  videoProvider: string;
  videoModel: string;
  voiceoverEnabled: boolean;
  subtitleEnabled: boolean;
  transition: StoryboardTransition;
  finalVideoPath?: string | null;
  status: StoryboardStatus;
  createdAt: number;
  updatedAt: number;
}

export interface StoryboardShot {
  id: string;
  storyboardId: string;
  seq: number;
  prompt: string;
  cameraMotion?: string | null;
  narrationText?: string | null;
  durationSecs: number;
  firstFrameUrl?: string | null;
  lastFrameUrl?: string | null;
  mediaGenerationId?: string | null;
  videoUrl?: string | null;
  audioPath?: string | null;
  status: StoryboardShotStatus;
  errorMessage?: string | null;
}

export interface StoryboardDetail {
  storyboard: Storyboard;
  shots: StoryboardShot[];
}

export interface UpsertStoryboardInput {
  id?: string;
  title: string;
  concept: string;
  targetDurationSecs: number;
  aspectRatio: string;
  resolution: string;
  styleAnchorImageUrl?: string | null;
  videoProvider: string;
  videoModel: string;
  voiceoverEnabled: boolean;
  subtitleEnabled: boolean;
  transition: StoryboardTransition;
  finalVideoPath?: string | null;
  status: StoryboardStatus;
  createdAt?: number;
  updatedAt?: number;
}

export interface FfmpegStatus {
  available: boolean;
  ffmpegPath?: string | null;
  ffprobePath?: string | null;
  version?: string | null;
  installHint?: string | null;
}

export interface StitchShotInput {
  videoSource: string;
  durationSecs?: number;
  narrationText?: string | null;
  audioSource?: string | null;
}

export interface StitchStoryboardVideoInput {
  title: string;
  shots: StitchShotInput[];
  aspectRatio?: string;
  resolution?: string;
  transition?: StoryboardTransition;
  burnSubtitles?: boolean;
  outputDir?: string | null;
}

export interface StitchStoryboardVideoResult {
  outputPath: string;
  srtPath?: string | null;
  durationSecs: number;
  shotCount: number;
  fileSizeBytes: number;
  width: number;
  height: number;
  transition: string;
  hasAudio: boolean;
  hasSubtitles: boolean;
}

export interface StoryboardBundleExportResult {
  scriptExported: boolean;
  srtExported: boolean;
  exportedClips: string[];
  scriptFilename: string;
  srtFilename: string;
}

export interface FfmpegInstallCommandInfo {
  platform: 'macos' | 'windows' | 'linux';
  command: string;
  label: string;
}

export const STORYBOARD_TARGET_DURATIONS = [15, 25, 40, 60] as const;

const STORAGE_KEY = 'claw:storyboards:v1';

interface LocalStoryboardStoreData {
  storyboards: Storyboard[];
  shotsByStoryboard: Record<string, StoryboardShot[]>;
}

function createSeedStoryboardData(): LocalStoryboardStoreData {
  const ts = now();
  const id = 'sb_demo_brand_launch';
  const storyboard: Storyboard = {
    id,
    title: '极简桌面 AI 工作站概念片',
    concept: '清晨第一缕阳光穿过落地玻璃照亮桌面工作站，镜头推近屏幕中的多智能体协同画面，最后拉远呈现整个极简工作室。',
    targetDurationSecs: 25,
    aspectRatio: '16:9',
    resolution: '1080p',
    styleAnchorImageUrl: null,
    videoProvider: 'minimaxi',
    videoModel: 'MiniMax-Hailuo-02',
    voiceoverEnabled: true,
    subtitleEnabled: true,
    transition: 'fade',
    finalVideoPath: null,
    status: 'draft',
    createdAt: ts - 60_000,
    updatedAt: ts - 60_000,
  };

  const shots: StoryboardShot[] = [
    {
      id: `${id}_shot_1`,
      storyboardId: id,
      seq: 0,
      prompt: '清晨金色阳光斜射进入极简建筑工作室，落地玻璃与浅木色桌面映出柔和轮廓光，35mm 电影广角开场镜头',
      cameraMotion: '缓慢推近',
      narrationText: '当清晨第一缕光线唤醒桌面，一切灵感开始流动。',
      durationSecs: 5,
      firstFrameUrl: null,
      lastFrameUrl: null,
      mediaGenerationId: null,
      videoUrl: null,
      audioPath: null,
      status: 'pending',
      errorMessage: null,
    },
    {
      id: `${id}_shot_2`,
      storyboardId: id,
      seq: 1,
      prompt: '承接上一镜光线角度，特写阳极氧化铝笔记本屏幕亮起，界面呈现优雅流畅的流体光影与任务卡片',
      cameraMotion: '平滑横移',
      narrationText: '无需反复切换工具，多智能体协同一气呵成。',
      durationSecs: 5,
      firstFrameUrl: null,
      lastFrameUrl: null,
      mediaGenerationId: null,
      videoUrl: null,
      audioPath: null,
      status: 'pending',
      errorMessage: null,
    },
    {
      id: `${id}_shot_3`,
      storyboardId: id,
      seq: 2,
      prompt: '镜头从屏幕平滑拉升至中景，咖啡热气在逆光中缓缓升腾，温暖高质感商业广告色调',
      cameraMotion: '环绕航拍',
      narrationText: '把繁琐留给系统，把创造力留给自己。',
      durationSecs: 5,
      firstFrameUrl: null,
      lastFrameUrl: null,
      mediaGenerationId: null,
      videoUrl: null,
      audioPath: null,
      status: 'pending',
      errorMessage: null,
    },
  ];

  return {
    storyboards: [storyboard],
    shotsByStoryboard: { [id]: shots },
  };
}

function readLocalStore(): LocalStoryboardStoreData {
  if (typeof localStorage === 'undefined') {
    return createSeedStoryboardData();
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const seed = createSeedStoryboardData();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(seed));
      return seed;
    }
    const parsed = JSON.parse(raw) as Partial<LocalStoryboardStoreData>;
    return {
      storyboards: Array.isArray(parsed.storyboards) ? parsed.storyboards : [],
      shotsByStoryboard:
        parsed.shotsByStoryboard && typeof parsed.shotsByStoryboard === 'object'
          ? parsed.shotsByStoryboard
          : {},
    };
  } catch {
    return { storyboards: [], shotsByStoryboard: {} };
  }
}

function writeLocalStore(data: LocalStoryboardStoreData): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // ignore storage quota failures in constrained environments
  }
}

/** 仅供单元测试重置浏览器本地分镜缓存。 */
export function resetLocalStoryboardStorageForTest(): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(STORAGE_KEY);
  }
}

/** 按运行平台返回推荐的 FFmpeg 一键安装命令。 */
export function getFfmpegInstallCommand(
  platformOverride?: string,
): FfmpegInstallCommandInfo {
  const raw = (
    platformOverride ??
    (typeof navigator !== 'undefined'
      ? `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`
      : '')
  ).toLowerCase();

  if (raw.includes('win')) {
    return {
      platform: 'windows',
      command: 'winget install Gyan.FFmpeg',
      label: 'Windows (winget)',
    };
  }
  if (raw.includes('mac') || raw.includes('darwin')) {
    return {
      platform: 'macos',
      command: 'brew install ffmpeg',
      label: 'macOS (Homebrew)',
    };
  }
  return {
    platform: 'linux',
    command: 'sudo apt install ffmpeg',
    label: 'Linux (apt)',
  };
}

/** 列出所有分镜导演项目（按更新时间倒序）。 */
export async function listStoryboards(): Promise<Storyboard[]> {
  if (shouldUseBrowserFallback()) {
    const data = readLocalStore();
    return [...data.storyboards].sort((a, b) => b.updatedAt - a.updatedAt);
  }
  return tauriInvoke<Storyboard[]>('list_storyboards');
}

/** 读取单个分镜项目的完整详情（项目配置 + 有序镜头列表）。 */
export async function getStoryboardDetail(
  id: string,
): Promise<StoryboardDetail | null> {
  if (shouldUseBrowserFallback()) {
    const data = readLocalStore();
    const storyboard = data.storyboards.find((item) => item.id === id);
    if (!storyboard) return null;
    const shots = [...(data.shotsByStoryboard[id] ?? [])].sort(
      (a, b) => a.seq - b.seq,
    );
    return { storyboard: { ...storyboard }, shots: shots.map((s) => ({ ...s })) };
  }
  return tauriInvoke<StoryboardDetail | null>('get_storyboard_detail', { id });
}

/** 新建或更新分镜项目主记录。 */
export async function upsertStoryboard(
  input: UpsertStoryboardInput,
): Promise<Storyboard> {
  const timestamp = now();
  const normalized: Storyboard = {
    id: input.id?.trim() || `sb_${uuid().slice(0, 12)}`,
    title: input.title.trim() || '未命名长视频项目',
    concept: input.concept.trim(),
    targetDurationSecs: Math.max(5, Math.round(input.targetDurationSecs || 25)),
    aspectRatio: input.aspectRatio || '16:9',
    resolution: input.resolution || '1080p',
    styleAnchorImageUrl: input.styleAnchorImageUrl ?? null,
    videoProvider: input.videoProvider || 'minimaxi',
    videoModel: input.videoModel || 'MiniMax-Hailuo-02',
    voiceoverEnabled: Boolean(input.voiceoverEnabled),
    subtitleEnabled: Boolean(input.subtitleEnabled),
    transition: input.transition === 'fade' ? 'fade' : 'cut',
    finalVideoPath: input.finalVideoPath ?? null,
    status: input.status ?? 'draft',
    createdAt: input.createdAt ?? timestamp,
    updatedAt: timestamp,
  };

  if (shouldUseBrowserFallback()) {
    const data = readLocalStore();
    const idx = data.storyboards.findIndex((s) => s.id === normalized.id);
    if (idx >= 0) {
      normalized.createdAt = data.storyboards[idx]!.createdAt;
      data.storyboards[idx] = normalized;
    } else {
      data.storyboards.unshift(normalized);
      if (!data.shotsByStoryboard[normalized.id]) {
        data.shotsByStoryboard[normalized.id] = [];
      }
    }
    writeLocalStore(data);
    return { ...normalized };
  }

  return tauriInvoke<Storyboard>('upsert_storyboard', { input: normalized });
}

/** 全量替换保存某个分镜项目的有序镜头列表。 */
export async function upsertStoryboardShots(
  storyboardId: string,
  shots: readonly StoryboardShot[],
): Promise<StoryboardShot[]> {
  const normalizedShots: StoryboardShot[] = shots.map((shot, idx) => ({
    ...shot,
    id: shot.id?.trim() || `shot_${uuid().slice(0, 10)}`,
    storyboardId,
    seq: idx,
    durationSecs: Math.max(3, Math.min(30, Math.round(shot.durationSecs || 5))),
    cameraMotion: shot.cameraMotion?.trim() || null,
    narrationText: shot.narrationText?.trim() || null,
    firstFrameUrl: shot.firstFrameUrl ?? null,
    lastFrameUrl: shot.lastFrameUrl ?? null,
    mediaGenerationId: shot.mediaGenerationId ?? null,
    videoUrl: shot.videoUrl ?? null,
    audioPath: shot.audioPath ?? null,
    errorMessage: shot.errorMessage ?? null,
  }));

  if (shouldUseBrowserFallback()) {
    const data = readLocalStore();
    data.shotsByStoryboard[storyboardId] = normalizedShots;
    const sb = data.storyboards.find((s) => s.id === storyboardId);
    if (sb) {
      sb.updatedAt = now();
    }
    writeLocalStore(data);
    return normalizedShots.map((s) => ({ ...s }));
  }

  return tauriInvoke<StoryboardShot[]>('upsert_storyboard_shots', {
    storyboardId,
    shots: normalizedShots,
    replaceExisting: true,
  });
}

/** 删除分镜项目及其所有关联镜头。 */
export async function deleteStoryboard(id: string): Promise<void> {
  if (shouldUseBrowserFallback()) {
    const data = readLocalStore();
    data.storyboards = data.storyboards.filter((s) => s.id !== id);
    delete data.shotsByStoryboard[id];
    writeLocalStore(data);
    return;
  }
  await tauriInvoke<void>('delete_storyboard', { id });
}

/** 探测本机 FFmpeg / FFprobe 可用状态与版本信息。 */
export async function detectFfmpegStatus(): Promise<FfmpegStatus> {
  if (shouldUseBrowserFallback()) {
    const install = getFfmpegInstallCommand();
    return {
      available: false,
      ffmpegPath: null,
      ffprobePath: null,
      version: null,
      installHint: install.command,
    };
  }
  return tauriInvoke<FfmpegStatus>('detect_ffmpeg_status');
}

/** 调用本机 FFmpeg 将所有已完成分镜拼接、混音并烧录字幕为单支完整 MP4。 */
export async function stitchStoryboardVideo(
  input: StitchStoryboardVideoInput,
): Promise<StitchStoryboardVideoResult> {
  if (shouldUseBrowserFallback()) {
    throw new Error(
      '浏览器预览模式不可直接调用本机 FFmpeg，请使用内置无缝连播播放器或导出素材包。',
    );
  }
  return tauriInvoke<StitchStoryboardVideoResult>('stitch_storyboard_video', {
    input,
  });
}

// ── Pure SRT & Asset Bundle Helpers ─────────────────────────────────────────

/** 将秒数格式化为标准 SRT 时间码 (`HH:MM:SS,mmm`)。 */
export function formatSrtTimestamp(totalSeconds: number): string {
  const safeMs = Math.max(0, Math.round((Number.isFinite(totalSeconds) ? totalSeconds : 0) * 1000));
  const hours = Math.floor(safeMs / 3_600_000);
  const minutes = Math.floor((safeMs % 3_600_000) / 60_000);
  const seconds = Math.floor((safeMs % 60_000) / 1000);
  const millis = safeMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

/**
 * 基于分镜时间轴生成标准 UTF-8 `.srt` 字幕内容。
 * 按 `seq` 排序累加时长，仅为包含有效 `narrationText` 的镜头输出字幕条目。
 */
export function buildStoryboardSrt(shots: readonly StoryboardShot[]): string {
  const ordered = [...shots].sort((a, b) => a.seq - b.seq);
  const cues: string[] = [];
  let cursorSecs = 0;
  let cueIndex = 1;

  for (const shot of ordered) {
    const duration = Math.max(1, Number.isFinite(shot.durationSecs) ? shot.durationSecs : 5);
    const startSecs = cursorSecs;
    const endSecs = cursorSecs + duration;
    cursorSecs = endSecs;

    const text = (shot.narrationText ?? '').trim();
    if (!text) continue;

    cues.push(
      `${cueIndex}\n${formatSrtTimestamp(startSecs)} --> ${formatSrtTimestamp(endSecs)}\n${text}`,
    );
    cueIndex += 1;
  }

  return cues.length > 0 ? `${cues.join('\n\n')}\n` : '';
}

/** 生成结构化分镜导演脚本 Markdown（`script.md`）。 */
export function buildStoryboardScriptMarkdown(
  storyboard: Storyboard,
  shots: readonly StoryboardShot[],
): string {
  const ordered = [...shots].sort((a, b) => a.seq - b.seq);
  const totalDuration = ordered.reduce((acc, s) => acc + Math.max(1, s.durationSecs || 5), 0);
  const lines: string[] = [
    `# ${storyboard.title}`,
    '',
    '## 项目概览',
    `- **核心创意**：${storyboard.concept}`,
    `- **目标时长 / 实际分镜总长**：${storyboard.targetDurationSecs}s / ${totalDuration}s`,
    `- **画幅与分辨率**：${storyboard.aspectRatio} · ${storyboard.resolution}`,
    `- **视频引擎**：${storyboard.videoProvider} / ${storyboard.videoModel}`,
    `- **转场方式**：${storyboard.transition === 'fade' ? '柔和淡入淡出 (xfade 0.35s)' : '硬切 (cut)'}`,
    `- **旁白与字幕**：旁白 ${storyboard.voiceoverEnabled ? '开启' : '关闭'} · 字幕 ${storyboard.subtitleEnabled ? '开启' : '关闭'}`,
    '',
    '## 分镜时间轴',
    '',
  ];

  let cursor = 0;
  ordered.forEach((shot, index) => {
    const duration = Math.max(1, shot.durationSecs || 5);
    const start = cursor;
    const end = cursor + duration;
    cursor = end;

    lines.push(`### Shot ${index + 1}（${start}s – ${end}s · ${duration}s）`);
    lines.push(`- **画面提示词**：${shot.prompt}`);
    if (shot.cameraMotion) {
      lines.push(`- **运镜指令**：${shot.cameraMotion}`);
    }
    if (shot.narrationText) {
      lines.push(`- **旁白台词**：${shot.narrationText}`);
    }
    lines.push(`- **状态**：${shot.status}`);
    if (shot.videoUrl) {
      lines.push(`- **视频片段**：${shot.videoUrl}`);
    }
    lines.push('');
  });

  return lines.join('\n');
}

function slugifyStoryboardName(title: string): string {
  const cleaned = title
    .trim()
    .replace(/[<>:"/\\|?*\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
  return cleaned || 'storyboard';
}

/**
 * 优雅无 FFmpeg 降级方案：一键导出导演台素材包
 * （分镜脚本 `script.md` + 字幕文件 `subtitles.srt` + 所有已渲染分镜视频片段）。
 */
export async function exportStoryboardBundle(
  storyboard: Storyboard,
  shots: readonly StoryboardShot[],
): Promise<StoryboardBundleExportResult> {
  const ordered = [...shots].sort((a, b) => a.seq - b.seq);
  const slug = slugifyStoryboardName(storyboard.title);
  const scriptFilename = `${slug}-script.md`;
  const srtFilename = `${slug}-subtitles.srt`;

  const scriptContent = buildStoryboardScriptMarkdown(storyboard, ordered);
  const scriptExported = await saveTextFileWithDialog({
    defaultPath: scriptFilename,
    content: scriptContent,
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  });

  const srtContent = buildStoryboardSrt(ordered);
  let srtExported = false;
  if (srtContent.trim()) {
    srtExported = await saveTextFileWithDialog({
      defaultPath: srtFilename,
      content: srtContent,
      filters: [{ name: 'SubRip Subtitle', extensions: ['srt'] }],
    });
  }

  const exportedClips: string[] = [];
  for (let i = 0; i < ordered.length; i += 1) {
    const shot = ordered[i]!;
    if (!shot.videoUrl) continue;
    const clipName = `${slug}-shot-${String(i + 1).padStart(2, '0')}.mp4`;
    const saved = await saveMediaToDisk(shot.videoUrl, clipName);
    exportedClips.push(saved || clipName);
  }

  return {
    scriptExported,
    srtExported,
    exportedClips,
    scriptFilename,
    srtFilename,
  };
}
