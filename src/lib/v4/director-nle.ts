/**
 * Pillar 4: Director 2.0 Engine (Multi-Track NLE + Cast Bible + Canvas PNG Captions + Lip-Sync)
 *
 * - 与 Rust `src-tauri/src/commands/media/nle_timeline.rs` 6 个命令 1:1 契约对齐
 * - 纯前端 Canvas 2D 透明 PNG 动态花字字幕渲染器 (`renderCaptionOverlayPng`)，
 *   支持 glow / box / karaoke / minimal 四种样式，100% 免 `libass` 依赖直喂 FFmpeg overlay
 * - 角色定妆库 (Cast Bible) CRUD + 可插拔唇形同步任务提交器
 */

import { shouldUseBrowserFallback, tauriInvoke } from '@/lib/tauri-bridge';
import { now, uuid } from '@/lib/utils';
import type {
  CastProfile,
  LipSyncJobInput,
  LipSyncJobResult,
  NleCaptionFrame,
  NleCaptionPreset,
  NleCaptionStyle,
  NleRenderInput,
  NleRenderResult,
  NleTimeline,
  UpsertCastProfileInput,
} from '@/lib/v4/types';

/** 1x1 透明 PNG 兜底（用于 jsdom / 无 Canvas 2D 渲染上下文环境） */
const FALLBACK_TRANSPARENT_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** 四种内置无 `libass` 花字字幕风格预设 */
export const NLE_CAPTION_PRESETS: Readonly<Record<NleCaptionPreset, NleCaptionStyle>> = {
  glow: {
    preset: 'glow',
    fontFamily: '"PingFang SC", "Noto Sans SC", system-ui, sans-serif',
    fontSize: 44,
    textColor: '#ffffff',
    highlightColor: '#38bdf8',
    backgroundColor: 'rgba(15, 23, 42, 0)',
    outlineColor: '#0284c7',
    yPercent: 84,
    bold: true,
  },
  box: {
    preset: 'box',
    fontFamily: '"PingFang SC", "Noto Sans SC", system-ui, sans-serif',
    fontSize: 40,
    textColor: '#f8fafc',
    highlightColor: '#f59e0b',
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    outlineColor: '#0f172a',
    yPercent: 86,
    bold: true,
  },
  karaoke: {
    preset: 'karaoke',
    fontFamily: '"PingFang SC", "Noto Sans SC", system-ui, sans-serif',
    fontSize: 46,
    textColor: '#e2e8f0',
    highlightColor: '#facc15',
    backgroundColor: 'rgba(2, 6, 23, 0.55)',
    outlineColor: '#0f172a',
    yPercent: 84,
    bold: true,
  },
  minimal: {
    preset: 'minimal',
    fontFamily: '"PingFang SC", "Noto Sans SC", system-ui, sans-serif',
    fontSize: 36,
    textColor: '#ffffff',
    highlightColor: '#ffffff',
    backgroundColor: 'rgba(0, 0, 0, 0)',
    outlineColor: 'rgba(0, 0, 0, 0.8)',
    yPercent: 88,
    bold: false,
  },
};

export const DEFAULT_NLE_CAPTION_STYLE: NleCaptionStyle = { ...NLE_CAPTION_PRESETS.glow };

/** 创建初始化的 5 轨 NLE 时间轴（主视频 / B-Roll 画中画 / 多角色对白 / BGM / 动态字幕）。 */
export function createDefaultNleTimeline(storyboardId: string): NleTimeline {
  const ts = now();
  return {
    id: `nle_${storyboardId}`,
    storyboardId,
    tracks: [
      {
        id: 'trk_video',
        kind: 'video',
        name: '主视频轨 (Main)',
        muted: false,
        locked: false,
        volume: 1,
        clips: [
          {
            id: 'clip_v1',
            trackId: 'trk_video',
            label: '镜头 01 · 城市晨曦开场',
            sourceUrl: 'https://demo.claw.local/shot-01.mp4',
            startSec: 0,
            durationSec: 5,
            trimStartSec: 0,
            trimEndSec: 5,
            speed: 1,
            volume: 0.9,
            transition: 'fade',
          },
          {
            id: 'clip_v2',
            trackId: 'trk_video',
            label: '镜头 02 · 主角工作台特写',
            sourceUrl: 'https://demo.claw.local/shot-02.mp4',
            startSec: 5,
            durationSec: 5,
            trimStartSec: 0,
            trimEndSec: 5,
            speed: 1,
            volume: 0.9,
            transition: 'dissolve',
          },
        ],
      },
      {
        id: 'trk_broll',
        kind: 'broll',
        name: 'B-Roll 画中画轨',
        muted: false,
        locked: false,
        volume: 0.6,
        clips: [
          {
            id: 'clip_b1',
            trackId: 'trk_broll',
            label: '画中画 · 终端实时运行画面',
            sourceUrl: 'https://demo.claw.local/broll-code.mp4',
            startSec: 2,
            durationSec: 4,
            speed: 1,
            volume: 0,
            pipX: 720,
            pipY: 48,
            pipScale: 0.34,
          },
        ],
      },
      {
        id: 'trk_voice',
        kind: 'voiceover',
        name: '多角色对白轨 (VO)',
        muted: false,
        locked: false,
        volume: 1,
        clips: [
          {
            id: 'clip_vo1',
            trackId: 'trk_voice',
            label: '旁白 · 开场陈述',
            castId: 'cast_lin_nova',
            text: '当桌面上的每一个应用都成为 AI 的双手，效率边界从此重写。',
            startSec: 0.3,
            durationSec: 4.5,
            speed: 1,
            volume: 1,
          },
        ],
      },
      {
        id: 'trk_bgm',
        kind: 'bgm',
        name: 'BGM 配乐轨 (Auto-Ducking)',
        muted: false,
        locked: false,
        volume: 0.32,
        clips: [
          {
            id: 'clip_bgm1',
            trackId: 'trk_bgm',
            label: 'Ambient Tech Pulse.mp3',
            sourceUrl: 'https://demo.claw.local/bgm-pulse.mp3',
            startSec: 0,
            durationSec: 10,
            speed: 1,
            volume: 0.32,
          },
        ],
      },
      {
        id: 'trk_caption',
        kind: 'caption',
        name: '动态花字字幕轨 (Canvas PNG)',
        muted: false,
        locked: false,
        volume: 1,
        clips: [
          {
            id: 'clip_cap1',
            trackId: 'trk_caption',
            label: '字幕 01',
            text: 'Claw v4.0 · 桌面级全能 AGI OS',
            startSec: 0.5,
            durationSec: 4,
            speed: 1,
            volume: 1,
          },
          {
            id: 'clip_cap2',
            trackId: 'trk_caption',
            label: '字幕 02',
            text: '多轨导演台 · 零 libass 动态花字叠加',
            startSec: 5.0,
            durationSec: 4.5,
            speed: 1,
            volume: 1,
          },
        ],
      },
    ],
    bgmUrl: 'https://demo.claw.local/bgm-pulse.mp3',
    bgmVolume: 0.32,
    duckingEnabled: true,
    captionStyle: { ...DEFAULT_NLE_CAPTION_STYLE },
    exportPath: null,
    updatedAt: ts,
  };
}

// ── Pure Canvas 2D Transparent PNG Caption Generator (libass-free) ──────────

export interface RenderCaptionPngOptions {
  width?: number;
  height?: number;
  /** 卡拉 OK 高亮进度 0..1（仅 preset='karaoke' 时生效） */
  karaokeProgress?: number;
}

/**
 * 纯 Canvas 2D 透明 PNG 字幕帧生成器：
 * - 不依赖 FFmpeg `libass` / `drawtext`，输出透明背景 PNG Data URL，直接供 Rust FFmpeg `overlay=0:0:enable='between(t,s,e)'` 烧录
 * - 支持 `glow`（霓虹发光描边）、`box`（半透明圆角胶囊底框）、`karaoke`（双色进度高亮）、`minimal`（极简阴影）
 */
export function renderCaptionOverlayPng(
  text: string,
  style: NleCaptionStyle = DEFAULT_NLE_CAPTION_STYLE,
  options: RenderCaptionPngOptions = {},
): { pngDataUrl: string; width: number; height: number } {
  const width = Math.max(320, Math.round(options.width ?? 1280));
  const height = Math.max(180, Math.round(options.height ?? 720));
  const cleanText = text.trim();

  if (
    typeof document === 'undefined' ||
    !cleanText ||
    (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent))
  ) {
    return { pngDataUrl: FALLBACK_TRANSPARENT_PNG_DATA_URL, width, height };
  }

  let canvas: HTMLCanvasElement;
  try {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
  } catch {
    return { pngDataUrl: FALLBACK_TRANSPARENT_PNG_DATA_URL, width, height };
  }

  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  if (!ctx) {
    return { pngDataUrl: FALLBACK_TRANSPARENT_PNG_DATA_URL, width, height };
  }

  ctx.clearRect(0, 0, width, height);
  const fontWeight = style.bold ? '700' : '400';
  const scaledFontSize = Math.max(18, Math.round((style.fontSize * width) / 1280));
  ctx.font = `${fontWeight} ${scaledFontSize}px ${style.fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const centerX = width / 2;
  const centerY = (Math.max(10, Math.min(95, style.yPercent)) / 100) * height;
  const metrics = ctx.measureText(cleanText);
  const textWidth = Math.min(width - 80, metrics.width || cleanText.length * scaledFontSize * 0.7);
  const padX = 28;
  const padY = 14;

  // Box or Karaoke backdrop pill
  if (style.preset === 'box' || style.preset === 'karaoke') {
    const boxW = textWidth + padX * 2;
    const boxH = scaledFontSize + padY * 2;
    const boxX = centerX - boxW / 2;
    const boxY = centerY - boxH / 2;
    ctx.save();
    ctx.fillStyle = style.backgroundColor || 'rgba(15, 23, 42, 0.75)';
    if (typeof ctx.roundRect === 'function') {
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, boxH, 14);
      ctx.fill();
    } else {
      ctx.fillRect(boxX, boxY, boxW, boxH);
    }
    ctx.restore();
  }

  // Glow effect
  if (style.preset === 'glow') {
    ctx.save();
    ctx.shadowColor = style.highlightColor || '#38bdf8';
    ctx.shadowBlur = 18;
    ctx.lineWidth = 5;
    ctx.strokeStyle = style.outlineColor || '#0284c7';
    ctx.strokeText(cleanText, centerX, centerY);
    ctx.fillStyle = style.textColor || '#ffffff';
    ctx.fillText(cleanText, centerX, centerY);
    ctx.restore();
  } else if (style.preset === 'karaoke') {
    const progress = Math.max(0, Math.min(1, options.karaokeProgress ?? 0.65));
    const highlightChars = Math.max(1, Math.round(cleanText.length * progress));
    const leftText = cleanText.slice(0, highlightChars);
    const rightText = cleanText.slice(highlightChars);

    ctx.save();
    ctx.lineWidth = 4;
    ctx.strokeStyle = style.outlineColor || '#0f172a';
    ctx.strokeText(cleanText, centerX, centerY);

    ctx.textAlign = 'left';
    const startX = centerX - textWidth / 2;
    ctx.fillStyle = style.highlightColor || '#facc15';
    ctx.fillText(leftText, startX, centerY);
    const leftWidth = ctx.measureText(leftText).width || leftText.length * scaledFontSize * 0.65;
    ctx.fillStyle = style.textColor || '#e2e8f0';
    ctx.fillText(rightText, startX + leftWidth, centerY);
    ctx.restore();
  } else {
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 8;
    ctx.lineWidth = 3;
    ctx.strokeStyle = style.outlineColor || 'rgba(0, 0, 0, 0.85)';
    ctx.strokeText(cleanText, centerX, centerY);
    ctx.fillStyle = style.textColor || '#ffffff';
    ctx.fillText(cleanText, centerX, centerY);
    ctx.restore();
  }

  try {
    const dataUrl = canvas.toDataURL('image/png');
    return {
      pngDataUrl: dataUrl.startsWith('data:image/png;base64,')
        ? dataUrl
        : FALLBACK_TRANSPARENT_PNG_DATA_URL,
      width,
      height,
    };
  } catch {
    return { pngDataUrl: FALLBACK_TRANSPARENT_PNG_DATA_URL, width, height };
  }
}

/** 批量将 NLE 时间轴上的全部字幕片段渲染为透明 PNG 叠加帧。 */
export function generateTimelineCaptionFrames(
  timeline: NleTimeline,
  options: { width?: number; height?: number } = {},
): NleCaptionFrame[] {
  const frames: NleCaptionFrame[] = [];
  for (const track of timeline.tracks) {
    if (track.kind !== 'caption' || track.muted) continue;
    for (const clip of track.clips) {
      const text = clip.text?.trim() || clip.label.trim();
      if (!text) continue;
      const rendered = renderCaptionOverlayPng(text, timeline.captionStyle, options);
      frames.push({
        clipId: clip.id,
        startSec: Math.max(0, clip.startSec),
        endSec: Math.max(clip.startSec + 0.1, clip.startSec + clip.durationSec),
        text,
        pngDataUrl: rendered.pngDataUrl,
        width: rendered.width,
        height: rendered.height,
      });
    }
  }
  return frames;
}

// ── Browser Fallback State ──────────────────────────────────────────────────

interface DirectorNleFallbackState {
  casts: CastProfile[];
  timelines: Record<string, NleTimeline>;
  lipsyncJobs: LipSyncJobResult[];
}

function createInitialNleFallback(): DirectorNleFallbackState {
  const ts = now();
  return {
    casts: [
      {
        id: 'cast_lin_nova',
        name: '林诺瓦 (Lin Nova)',
        roleTag: '主角 · AI 架构师',
        promptAnchor:
          '28yo East Asian female architect, crisp slate blazer, minimalist rimless glasses, studio rim lighting, consistent facial features',
        referenceImages: [],
        voiceId: 'zh_female_narrator_warm',
        voiceModel: 'speech-02-hd',
        styleSeed: 409218,
        createdAt: ts - 86_400_000,
        updatedAt: ts - 3_600_000,
      },
      {
        id: 'cast_kai_chen',
        name: '陈凯 (Kai)',
        roleTag: '搭档 · 硬件极客',
        promptAnchor:
          '30yo male robotics engineer, olive utility jacket, clean short hair, warm tungsten workshop lighting',
        referenceImages: [],
        voiceId: 'zh_male_calm_tech',
        voiceModel: 'speech-02-hd',
        styleSeed: 778102,
        createdAt: ts - 43_200_000,
        updatedAt: ts - 1_800_000,
      },
    ],
    timelines: {},
    lipsyncJobs: [],
  };
}

let nleFallback: DirectorNleFallbackState = createInitialNleFallback();

/** 仅供单元测试重置 Pillar 4 浏览器降级状态。 */
export function resetDirectorNleFallbackForTest(): void {
  nleFallback = createInitialNleFallback();
}

// ── Raw Payload Normalizers (aligned with media/nle_timeline.rs) ────────────

function normalizeCastProfile(raw: unknown): CastProfile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    id: String(r.id ?? ''),
    name: String(r.name ?? ''),
    roleTag: String(r.roleTag ?? '角色'),
    promptAnchor: String(r.promptAnchor ?? ''),
    referenceImages: Array.isArray(r.referenceImages) ? r.referenceImages.map(String) : [],
    voiceId: typeof r.voiceId === 'string' ? r.voiceId : '',
    voiceModel: typeof r.voiceModel === 'string' ? r.voiceModel : '',
    styleSeed: typeof r.styleSeed === 'number' ? r.styleSeed : 0,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : now(),
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : now(),
  };
}

function normalizeNleTimeline(raw: unknown, storyboardId: string): NleTimeline {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawStyle = (r.captionStyle && typeof r.captionStyle === 'object'
    ? r.captionStyle
    : {}) as Record<string, unknown>;
  const presetRaw = String(rawStyle.preset ?? 'glow');
  const preset: NleCaptionPreset =
    presetRaw === 'glow' ||
    presetRaw === 'box' ||
    presetRaw === 'karaoke' ||
    presetRaw === 'minimal'
      ? presetRaw
      : 'glow';
  const baseStyle = NLE_CAPTION_PRESETS[preset];
  const captionStyle: NleCaptionStyle = {
    preset,
    fontFamily: typeof rawStyle.fontFamily === 'string' ? rawStyle.fontFamily : baseStyle.fontFamily,
    fontSize: typeof rawStyle.fontSize === 'number' ? rawStyle.fontSize : baseStyle.fontSize,
    textColor: String(rawStyle.textColor ?? rawStyle.primaryColor ?? baseStyle.textColor),
    highlightColor: String(rawStyle.highlightColor ?? rawStyle.accentColor ?? baseStyle.highlightColor),
    backgroundColor: String(rawStyle.backgroundColor ?? baseStyle.backgroundColor),
    outlineColor: String(rawStyle.outlineColor ?? baseStyle.outlineColor),
    yPercent:
      typeof rawStyle.yPercent === 'number'
        ? rawStyle.yPercent
        : typeof rawStyle.positionY === 'number'
          ? rawStyle.positionY <= 1
            ? Math.round(rawStyle.positionY * 100)
            : rawStyle.positionY
          : baseStyle.yPercent,
    bold: typeof rawStyle.bold === 'boolean' ? rawStyle.bold : baseStyle.bold,
  };

  const rawTracks = Array.isArray(r.tracks) ? (r.tracks as Array<Record<string, unknown>>) : [];
  const tracks: NleTimeline['tracks'] = rawTracks.map((trk, tIdx) => {
    const trackId = String(trk.id ?? `trk_${tIdx}`);
    const kind = String(trk.kind ?? 'video') as NleTimeline['tracks'][number]['kind'];
    const rawClips = Array.isArray(trk.clips) ? (trk.clips as Array<Record<string, unknown>>) : [];
    return {
      id: trackId,
      kind,
      name: String(trk.name ?? kind),
      muted: Boolean(trk.muted),
      locked: Boolean(trk.locked),
      volume: typeof trk.volume === 'number' ? trk.volume : 1,
      clips: rawClips.map((c, cIdx) => ({
        id: String(c.id ?? `clip_${tIdx}_${cIdx}`),
        trackId: String(c.trackId ?? trackId),
        label: String(c.label ?? `Clip ${cIdx + 1}`),
        sourceUrl: typeof c.sourceUrl === 'string' ? c.sourceUrl : undefined,
        text: typeof c.text === 'string' ? c.text : undefined,
        castId:
          typeof c.castId === 'string'
            ? c.castId
            : typeof c.castProfileId === 'string'
              ? c.castProfileId
              : undefined,
        startSec:
          typeof c.startSec === 'number'
            ? c.startSec
            : typeof c.startSecs === 'number'
              ? c.startSecs
              : 0,
        durationSec:
          typeof c.durationSec === 'number'
            ? c.durationSec
            : typeof c.durationSecs === 'number'
              ? c.durationSecs
              : 3,
        trimStartSec:
          typeof c.trimStartSec === 'number'
            ? c.trimStartSec
            : typeof c.trimStartSecs === 'number'
              ? c.trimStartSecs
              : undefined,
        trimEndSec:
          typeof c.trimEndSec === 'number'
            ? c.trimEndSec
            : typeof c.trimEndSecs === 'number'
              ? c.trimEndSecs
              : undefined,
        speed: typeof c.speed === 'number' ? c.speed : 1,
        volume: typeof c.volume === 'number' ? c.volume : 1,
        transition: typeof c.transition === 'string' ? (c.transition as 'cut' | 'fade' | 'dissolve' | 'wipe') : undefined,
        pipX: typeof c.pipX === 'number' ? c.pipX : undefined,
        pipY: typeof c.pipY === 'number' ? c.pipY : undefined,
        pipScale: typeof c.pipScale === 'number' ? c.pipScale : undefined,
      })),
    };
  });

  return {
    id: String(r.id ?? `nle_${storyboardId}`),
    storyboardId: String(r.storyboardId ?? storyboardId),
    tracks,
    bgmUrl: typeof r.bgmUrl === 'string' ? r.bgmUrl : null,
    bgmVolume: typeof r.bgmVolume === 'number' ? r.bgmVolume : 0.25,
    duckingEnabled: typeof r.duckingEnabled === 'boolean' ? r.duckingEnabled : true,
    captionStyle,
    exportPath: typeof r.exportPath === 'string' ? r.exportPath : null,
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : now(),
  };
}

function toRustNleTracks(timeline: NleTimeline): unknown[] {
  return timeline.tracks.map((track) => ({
    id: track.id,
    kind: track.kind,
    name: track.name,
    muted: track.muted,
    volume: track.volume,
    clips: track.clips.map((clip) => ({
      id: clip.id,
      trackKind: track.kind,
      label: clip.label,
      sourceUrl: clip.sourceUrl ?? null,
      startSecs: clip.startSec,
      durationSecs: clip.durationSec,
      trimStartSecs: clip.trimStartSec ?? null,
      trimEndSecs: clip.trimEndSec ?? null,
      speed: clip.speed,
      volume: clip.volume,
      transition: clip.transition ?? null,
      castProfileId: clip.castId ?? null,
      text: clip.text ?? null,
      pipX: clip.pipX ?? null,
      pipY: clip.pipY ?? null,
      pipScale: clip.pipScale ?? null,
    })),
  }));
}

// ── 7 Tauri IPC Command Wrappers ────────────────────────────────────────────

/** 1. 列出角色定妆库 (Cast Bible) 全部角色。 */
export async function listCastProfiles(): Promise<CastProfile[]> {
  if (shouldUseBrowserFallback()) {
    return nleFallback.casts.map((c) => ({ ...c, referenceImages: [...c.referenceImages] }));
  }
  const raw = await tauriInvoke<unknown[]>('list_cast_profiles');
  return Array.isArray(raw) ? raw.map(normalizeCastProfile) : [];
}

/** 2. 创建或更新角色定妆卡。 */
export async function upsertCastProfile(
  input: UpsertCastProfileInput,
): Promise<CastProfile> {
  if (shouldUseBrowserFallback()) {
    const ts = now();
    const id = input.id?.trim() || `cast_${uuid().slice(0, 8)}`;
    const idx = nleFallback.casts.findIndex((c) => c.id === id);
    const prev = idx >= 0 ? nleFallback.casts[idx] : undefined;
    const record: CastProfile = {
      id,
      name: input.name.trim(),
      roleTag: input.roleTag.trim() || '角色',
      promptAnchor: input.promptAnchor.trim(),
      referenceImages: [...input.referenceImages],
      voiceId: input.voiceId.trim() || 'default',
      voiceModel: input.voiceModel.trim() || 'speech-02-hd',
      styleSeed:
        typeof input.styleSeed === 'number' && Number.isFinite(input.styleSeed)
          ? Math.round(input.styleSeed)
          : (prev?.styleSeed ?? Math.floor(Math.random() * 900_000 + 100_000)),
      createdAt: prev?.createdAt ?? ts,
      updatedAt: ts,
    };
    if (idx >= 0) {
      nleFallback.casts[idx] = record;
    } else {
      nleFallback.casts.unshift(record);
    }
    return { ...record };
  }
  const raw = await tauriInvoke<unknown>('upsert_cast_profile', { input });
  return normalizeCastProfile(raw);
}

/** 3. 删除角色定妆卡。 */
export async function deleteCastProfile(id: string): Promise<boolean> {
  if (shouldUseBrowserFallback()) {
    const before = nleFallback.casts.length;
    nleFallback.casts = nleFallback.casts.filter((c) => c.id !== id);
    return nleFallback.casts.length < before;
  }
  await tauriInvoke<void>('delete_cast_profile', { id });
  return true;
}

/** 4. 加载指定分镜项目的多轨 NLE 时间轴（若尚未保存则初始化默认 5 轨结构）。 */
export async function getNleTimeline(storyboardId: string): Promise<NleTimeline> {
  if (shouldUseBrowserFallback()) {
    const existing = nleFallback.timelines[storyboardId];
    if (existing) {
      return structuredClone(existing);
    }
    const created = createDefaultNleTimeline(storyboardId);
    nleFallback.timelines[storyboardId] = created;
    return structuredClone(created);
  }
  const raw = await tauriInvoke<unknown | null>('get_nle_timeline', { storyboardId });
  return raw ? normalizeNleTimeline(raw, storyboardId) : createDefaultNleTimeline(storyboardId);
}

/** 5. 持久化保存多轨 NLE 时间轴到 SQLite。 */
export async function saveNleTimeline(timeline: NleTimeline): Promise<NleTimeline> {
  const next: NleTimeline = { ...timeline, updatedAt: now() };
  if (shouldUseBrowserFallback()) {
    nleFallback.timelines[next.storyboardId] = structuredClone(next);
    return structuredClone(next);
  }
  const raw = await tauriInvoke<unknown>('save_nle_timeline', {
    input: {
      id: next.id,
      storyboardId: next.storyboardId,
      tracks: toRustNleTracks(next),
      bgmUrl: next.bgmUrl,
      bgmVolume: next.bgmVolume,
      duckingEnabled: next.duckingEnabled,
      captionStyle: {
        preset: next.captionStyle.preset,
        fontSize: next.captionStyle.fontSize,
        primaryColor: next.captionStyle.textColor,
        accentColor: next.captionStyle.highlightColor,
        positionY: next.captionStyle.yPercent / 100,
      },
      exportPath: next.exportPath,
    },
  });
  return normalizeNleTimeline(raw, next.storyboardId);
}

/** 6. 调用 Rust FFmpeg 多轨渲染管线（自动预渲染 Canvas 透明 PNG 字幕帧 + BGM 自动闪避）。 */
export async function renderNleTimeline(input: NleRenderInput): Promise<NleRenderResult> {
  const captionFrames =
    input.captionFrames ??
    generateTimelineCaptionFrames(input.timeline, {
      width: input.width ?? 1280,
      height: input.height ?? 720,
    });

  if (shouldUseBrowserFallback()) {
    const durationSec = input.timeline.tracks.reduce((maxSec, track) => {
      const trackEnd = track.clips.reduce(
        (m, c) => Math.max(m, c.startSec + c.durationSec / Math.max(0.25, c.speed)),
        0,
      );
      return Math.max(maxSec, trackEnd);
    }, 0);
    const exportPath = `/tmp/claw-renders/${input.outputFileName || `${input.timeline.storyboardId}-nle.mp4`}`;
    nleFallback.timelines[input.timeline.storyboardId] = {
      ...structuredClone(input.timeline),
      exportPath,
      updatedAt: now(),
    };
    return {
      ok: true,
      exportPath,
      durationSec: Math.max(1, Number(durationSec.toFixed(2))),
      subtitleMode: captionFrames.length > 0 ? 'png_overlay' : 'mov_text',
      warnings: [],
      ffmpegCommandPreview: `ffmpeg -y [video+broll+vo+bgm${input.timeline.duckingEnabled ? '+sidechaincompress' : ''}+${captionFrames.length}png_captions] ${exportPath}`,
    };
  }

  const raw = await tauriInvoke<Record<string, unknown>>('render_nle_timeline', {
    input: {
      title: input.outputFileName || input.timeline.storyboardId,
      storyboardId: input.timeline.storyboardId,
      tracks: toRustNleTracks(input.timeline),
      bgmUrl: input.timeline.bgmUrl,
      bgmVolume: input.timeline.bgmVolume,
      duckingEnabled: input.timeline.duckingEnabled,
      captionOverlays: captionFrames.map((f) => ({
        startSecs: f.startSec,
        endSecs: f.endSec,
        pngDataUrl: f.pngDataUrl,
        text: f.text,
      })),
      burnSubtitles: captionFrames.length > 0,
    },
  });
  const captionMode = String(raw.captionMode ?? raw.subtitleMode ?? 'canvas_png');
  const subtitleMode: NleRenderResult['subtitleMode'] =
    captionMode === 'canvas_png' || captionMode === 'png_overlay'
      ? 'png_overlay'
      : captionMode === 'srt_only' || captionMode === 'srt_sidecar'
        ? 'srt_sidecar'
        : 'mov_text';
  return {
    ok: typeof raw.ok === 'boolean' ? raw.ok : true,
    exportPath: String(raw.exportPath ?? raw.outputPath ?? ''),
    durationSec:
      typeof raw.durationSec === 'number'
        ? raw.durationSec
        : typeof raw.durationSecs === 'number'
          ? raw.durationSecs
          : 0,
    subtitleMode,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map(String) : [],
  };
}

/** 7. 提交可插拔唇形同步 / 数字人合成任务（Kling / Wan / OmniHuman / Custom Relay）。 */
export async function submitLipsyncJob(
  input: LipSyncJobInput,
): Promise<LipSyncJobResult> {
  const portrait = input.portraitUrl.trim();
  const audio = input.audioUrl.trim();
  if (!/^https?:\/\//i.test(portrait) && !portrait.startsWith('data:image/')) {
    throw new Error('唇形同步肖像/视频地址必须为合法 http/https URL 或图片 Data URL');
  }
  if (!/^https?:\/\//i.test(audio) && !audio.startsWith('data:audio/')) {
    throw new Error('唇形同步音频地址必须为合法 http/https URL 或音频 Data URL');
  }
  if (input.endpointUrl && !/^https?:\/\//i.test(input.endpointUrl.trim())) {
    throw new Error('自定义唇形同步中转端点必须为合法 http/https URL');
  }

  if (shouldUseBrowserFallback()) {
    const job: LipSyncJobResult = {
      jobId: `lipsync_${uuid().slice(0, 8)}`,
      provider: input.provider,
      status: 'completed',
      outputVideoUrl: portrait,
      message: `已提交 ${input.provider} 唇形同步任务并生成预览结果`,
      createdAt: now(),
    };
    nleFallback.lipsyncJobs.unshift(job);
    return { ...job };
  }

  const raw = await tauriInvoke<Record<string, unknown>>('submit_lipsync_job', {
    input: {
      adapter: input.provider,
      endpointUrl: input.endpointUrl ?? null,
      portraitOrVideoUrl: portrait,
      audioUrl: audio,
      castProfileId: input.castId ?? null,
      prompt: input.prompt ?? null,
    },
  });
  return {
    jobId: String(raw.jobId ?? ''),
    provider: (String(raw.provider ?? raw.adapter ?? input.provider) as LipSyncJobResult['provider']),
    status: (String(raw.status ?? 'queued') as LipSyncJobResult['status']),
    outputVideoUrl: typeof raw.outputVideoUrl === 'string' ? raw.outputVideoUrl : null,
    message: String(raw.message ?? ''),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : now(),
  };
}
