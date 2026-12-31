/**
 * Claw v3.0 长视频导演台（Storyboard Director）Zustand 状态与全链路编排引擎
 *
 * 职责：
 * 1. 分镜项目 CRUD 与 SQLite / 浏览器本地持久化同步；
 * 2. AI 一键剧本拆镜（优先调用当前已配置 LLM 生成严格 JSON 分镜，失败或未配置时确定性拆镜兜底）；
 * 3. 角色/场景定妆锚点图生成（`generateImage`）与手动上传锁定；
 * 4. 尾帧接力串行渲染队列（`generateVideo` -> 轮询至完成 -> `extractLastFrameFromVideoUrl` -> 注入下一镜首帧）；
 * 5. 单镜编辑、重绘、调序、增删；
 * 6. 本机 FFmpeg 状态探测、本地成片拼接（`stitch_storyboard_video`）与无 FFmpeg 素材包导出。
 */

import { create } from 'zustand';

import { inferModelModality } from '@/components/settings/providerCatalog';
import { runChatTurn } from '@/lib/chat-engine';
import { getApiKey, listConfiguredProviders } from '@/lib/keyring';
import {
  generateImage,
  generateVideo,
  pollVideoGeneration,
} from '@/lib/media';
import { resolveRuntimeTarget } from '@/lib/model-routing';
import {
  deleteStoryboard,
  detectFfmpegStatus,
  exportStoryboardBundle,
  getStoryboardDetail,
  listStoryboards,
  stitchStoryboardVideo,
  upsertStoryboard,
  upsertStoryboardShots,
  type FfmpegStatus,
  type StitchStoryboardVideoResult,
  type Storyboard,
  type StoryboardBundleExportResult,
  type StoryboardDetail,
  type StoryboardShot,
  type StoryboardTransition,
  type UpsertStoryboardInput,
} from '@/lib/storyboard';
import {
  BROWSER_DEMO_API_KEY,
  shouldUseBrowserFallback,
  tauriInvoke,
} from '@/lib/tauri-bridge';
import { now, uuid } from '@/lib/utils';
import { extractLastFrameFromVideoUrl } from '@/lib/video-frame';
import {
  clampVoiceSpeed,
  DEFAULT_VOICE_TTS_VOICE,
  resolveVoiceTtsApiTarget,
  type SynthesizeSpeechResponse,
} from '@/lib/voice';
import { listEnabledCustomProviders } from '@/stores/customProviders';
import { useProviderKeysStore } from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import type { ChatMessage } from '@/types/claude';
import { makeCustomModelId } from '@/types/providers';

export interface DraftShotPlan {
  prompt: string;
  cameraMotion?: string | null;
  narrationText?: string | null;
  durationSecs: number;
}

export interface CreateStoryboardDraftInput {
  title?: string;
  concept: string;
  targetDurationSecs?: number;
  aspectRatio?: string;
  resolution?: string;
  videoProvider?: string;
  videoModel?: string;
  voiceoverEnabled?: boolean;
  subtitleEnabled?: boolean;
  transition?: StoryboardTransition;
  autoPlan?: boolean;
}

export interface RenderShotOptions {
  /** 轮询间隔（毫秒），默认 1500ms（单测可传 0 或极小值）。 */
  pollIntervalMs?: number;
  /** 单镜最大轮询次数，默认 120 次。 */
  maxPollAttempts?: number;
}

export interface RenderSequenceOptions extends RenderShotOptions {
  /** 是否重绘已成功的镜头，默认 false（仅渲染 pending / failed）。 */
  forceAll?: boolean;
  /** 可选外部中止信号（供 AGI Mission 引擎取消时透传）。 */
  signal?: AbortSignal;
}

export interface StoryboardsState {
  storyboards: Storyboard[];
  shotsByStoryboardId: Record<string, StoryboardShot[]>;
  activeStoryboardId: string | null;
  hydrated: boolean;
  loading: boolean;
  planning: boolean;
  generatingAnchor: boolean;
  renderingStoryboardId: string | null;
  renderingShotId: string | null;
  stitching: boolean;
  ffmpegStatus: FfmpegStatus | null;
  error: string | null;

  hydrate: () => Promise<Storyboard[]>;
  refreshFfmpegStatus: () => Promise<FfmpegStatus>;
  selectStoryboard: (id: string | null) => Promise<StoryboardDetail | null>;
  createStoryboard: (input: CreateStoryboardDraftInput) => Promise<StoryboardDetail>;
  updateStoryboardMeta: (
    id: string,
    patch: Partial<UpsertStoryboardInput>,
  ) => Promise<Storyboard | null>;
  removeStoryboard: (id: string) => Promise<void>;
  planShotsForStoryboard: (
    storyboardId: string,
    conceptOverride?: string,
  ) => Promise<{ shots: StoryboardShot[]; usedLlm: boolean }>;
  generateStyleAnchor: (
    storyboardId: string,
    opts?: { provider?: string; model?: string; promptOverride?: string },
  ) => Promise<string>;
  setStyleAnchorImage: (
    storyboardId: string,
    dataUrl: string | null,
  ) => Promise<void>;
  updateShot: (
    storyboardId: string,
    shotId: string,
    patch: Partial<StoryboardShot>,
  ) => Promise<StoryboardShot[]>;
  addShot: (
    storyboardId: string,
    draft?: Partial<DraftShotPlan>,
  ) => Promise<StoryboardShot[]>;
  deleteShot: (
    storyboardId: string,
    shotId: string,
  ) => Promise<StoryboardShot[]>;
  reorderShot: (
    storyboardId: string,
    fromIndex: number,
    toIndex: number,
  ) => Promise<StoryboardShot[]>;
  renderSingleShot: (
    storyboardId: string,
    shotId: string,
    opts?: RenderShotOptions,
  ) => Promise<StoryboardShot>;
  renderStoryboardSequence: (
    storyboardId: string,
    opts?: RenderSequenceOptions,
  ) => Promise<StoryboardDetail>;
  cancelRender: () => void;
  stitchStoryboard: (
    storyboardId: string,
  ) => Promise<StitchStoryboardVideoResult>;
  exportBundle: (storyboardId: string) => Promise<StoryboardBundleExportResult>;
  clearError: () => void;
}

const VALID_SHOT_DURATIONS = [5, 8, 10, 15] as const;

const BEAT_TEMPLATES: ReadonlyArray<{
  beat: string;
  camera: string;
  narrationPrefix: string;
}> = [
  { beat: '开场建立环境与核心主体的整体视觉基调，电影感广角构图', camera: '缓慢推近', narrationPrefix: '故事从这一刻拉开序幕：' },
  { beat: '承接上一镜光线与构图，切入主体中景动作与核心细节变化', camera: '平滑横移', narrationPrefix: '细节在光影流转中逐渐显现，' },
  { beat: '视觉张力推进，动态展现主体最具冲击力的关键瞬间与空间纵深', camera: '环绕航拍', narrationPrefix: '节奏层层递进，带来沉浸式体验，' },
  { beat: '细腻材质与人物情绪特写，柔焦背景衬托高质感氛围层次', camera: '手持电影感', narrationPrefix: '每一处细节都经过精心雕琢，' },
  { beat: '镜头缓缓拉远定格标志性画面，留白收束并升华整体情绪余韵', camera: '固定长镜', narrationPrefix: '最终定格属于此刻的非凡瞬间。' },
  { beat: '尾声高光回眸与光影渐暗过渡，留出片尾品牌记忆点', camera: '缓慢推近', narrationPrefix: '敬请见证下一段全新篇章。' },
];

let activeRenderAbortController: AbortController | null = null;

function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function nearestAllowedDuration(raw: number): number {
  const safe = Number.isFinite(raw) ? raw : 5;
  let best: number = VALID_SHOT_DURATIONS[0];
  let bestDist = Math.abs(safe - best);
  for (const candidate of VALID_SHOT_DURATIONS) {
    const dist = Math.abs(safe - candidate);
    if (dist < bestDist) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * 解析 LLM 输出的分镜 JSON（兼容 Markdown 围栏、纯数组或 `{ shots: [...] }` 对象）。
 */
export function parseStoryboardPlanJson(
  raw: string,
  targetDurationSecs: number,
): DraftShotPlan[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fencedMatch?.[1] ?? trimmed).trim();

  const tryParse = (text: string): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };

  let parsed = tryParse(candidate);
  if (!parsed) {
    const arrStart = candidate.indexOf('[');
    const arrEnd = candidate.lastIndexOf(']');
    if (arrStart >= 0 && arrEnd > arrStart) {
      parsed = tryParse(candidate.slice(arrStart, arrEnd + 1));
    }
  }
  if (!parsed) {
    const objStart = candidate.indexOf('{');
    const objEnd = candidate.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
      parsed = tryParse(candidate.slice(objStart, objEnd + 1));
    }
  }

  let list: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    'shots' in parsed &&
    Array.isArray((parsed as { shots: unknown }).shots)
  ) {
    list = (parsed as { shots: unknown[] }).shots;
  }

  if (!list || list.length === 0) return null;

  const defaultPerShot = nearestAllowedDuration(
    Math.round(targetDurationSecs / Math.max(2, Math.min(8, list.length))),
  );

  const normalized: DraftShotPlan[] = [];
  for (const entry of list.slice(0, 12)) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const rawPrompt =
      (typeof rec.prompt === 'string' && rec.prompt) ||
      (typeof rec.visual_prompt === 'string' && rec.visual_prompt) ||
      (typeof rec.scene === 'string' && rec.scene) ||
      '';
    const prompt = rawPrompt.trim();
    if (!prompt) continue;

    const rawCamera =
      (typeof rec.cameraMotion === 'string' && rec.cameraMotion) ||
      (typeof rec.camera_motion === 'string' && rec.camera_motion) ||
      (typeof rec.camera === 'string' && rec.camera) ||
      '';
    const rawNarration =
      (typeof rec.narrationText === 'string' && rec.narrationText) ||
      (typeof rec.narration_text === 'string' && rec.narration_text) ||
      (typeof rec.narration === 'string' && rec.narration) ||
      (typeof rec.voiceover === 'string' && rec.voiceover) ||
      '';
    const rawDuration =
      typeof rec.durationSecs === 'number'
        ? rec.durationSecs
        : typeof rec.duration_secs === 'number'
          ? rec.duration_secs
          : typeof rec.duration === 'number'
            ? rec.duration
            : defaultPerShot;

    normalized.push({
      prompt,
      cameraMotion: rawCamera.trim() || null,
      narrationText: rawNarration.trim() || null,
      durationSecs: nearestAllowedDuration(rawDuration),
    });
  }

  return normalized.length > 0 ? normalized : null;
}

/**
 * 确定性分镜拆解兜底（无 API Key / 浏览器演示模式 / LLM 失败时保证 100% 可用）。
 */
export function buildDeterministicFallbackShots(
  concept: string,
  targetDurationSecs: number,
): DraftShotPlan[] {
  const safeConcept = concept.trim() || '电影级现代视觉短片';
  const safeTarget = Math.max(10, Math.min(90, Math.round(targetDurationSecs || 25)));

  let shotCount: number;
  let perShotDuration: number;
  if (safeTarget <= 15) {
    shotCount = 3;
    perShotDuration = 5;
  } else if (safeTarget <= 25) {
    shotCount = 5;
    perShotDuration = 5;
  } else if (safeTarget <= 40) {
    shotCount = 5;
    perShotDuration = 8;
  } else {
    shotCount = 6;
    perShotDuration = 10;
  }

  const shortSubject = safeConcept.slice(0, 42);
  const shots: DraftShotPlan[] = [];
  for (let i = 0; i < shotCount; i += 1) {
    const template = BEAT_TEMPLATES[i % BEAT_TEMPLATES.length]!;
    const relayHint = i === 0 ? '' : '自然承接上一镜尾帧构图与光线方向，';
    shots.push({
      prompt: `第 ${i + 1} 镜：${relayHint}围绕「${safeConcept}」，${template.beat}，电影级光影与连贯运动质感`,
      cameraMotion: template.camera,
      narrationText: `${template.narrationPrefix}${shortSubject}。`,
      durationSecs: perShotDuration,
    });
  }
  return shots;
}

/**
 * 调用当前已配置 LLM 一键将创意拆解为结构化分镜列表；
 * 不可用或解析失败时自动平滑降级为确定性高质量拆镜。
 */
export async function planShotsWithLlm(input: {
  concept: string;
  targetDurationSecs: number;
  aspectRatio: string;
  voiceoverEnabled?: boolean;
}): Promise<{ shots: DraftShotPlan[]; usedLlm: boolean }> {
  const fallback = buildDeterministicFallbackShots(
    input.concept,
    input.targetDurationSecs,
  );

  try {
    const settings = useSettingsStore.getState();
    const preferredModel =
      settings.quickModel.trim() || settings.defaultModel.trim();
    const configured = await listConfiguredProviders().catch(() => []);
    const candidates: Array<
      NonNullable<ReturnType<typeof resolveRuntimeTarget>>
    > = [];
    const seen = new Set<string>();
    const push = (target: ReturnType<typeof resolveRuntimeTarget>) => {
      if (!target) return;
      const key = `${target.provider}::${target.requestModel}`;
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push(target);
    };

    push(resolveRuntimeTarget(preferredModel, configured));
    for (const cp of listEnabledCustomProviders()) {
      const chatModel =
        [cp.selectedModelId, ...cp.modelIds].find(
          (id) => Boolean(id) && inferModelModality(id) === 'chat',
        ) ?? '';
      if (chatModel) {
        push(resolveRuntimeTarget(makeCustomModelId(cp.id, chatModel), []));
      }
    }

    if (candidates.length === 0) {
      return { shots: fallback, usedLlm: false };
    }

    const systemPrompt =
      '你是资深广告与电影分镜导演。请将用户的短片创意拆解为首尾帧可自然接力的连续分镜 JSON 数组。' +
      '严格只输出 JSON 数组，不要输出任何额外说明。每个元素必须包含字段：' +
      '{"prompt": "画面详细提示词（中文，含主体、场景、光影与构图）", "cameraMotion": "缓慢推近|环绕航拍|平滑横移|固定长镜|手持电影感", "narrationText": "简短旁白台词", "durationSecs": 5|8|10|15}。' +
      '各镜时长之和尽量贴近目标总时长，并保证前后镜头视觉连续性。';

    const userText = `短片创意：${input.concept.trim()}\n目标总时长：${input.targetDurationSecs} 秒\n画幅比例：${input.aspectRatio}\n是否需要旁白：${input.voiceoverEnabled ? '是（每镜给出精炼口播旁白）' : '可选'}`;

    const history: ChatMessage[] = [
      {
        id: uuid(),
        role: 'user',
        content: [{ type: 'text', text: userText }],
        createdAt: now(),
      },
    ];

    for (const target of candidates.slice(0, 2)) {
      let apiKey = '';
      try {
        apiKey = await getApiKey(target.provider);
      } catch {
        continue;
      }
      if (
        !apiKey ||
        (shouldUseBrowserFallback() && apiKey === BROWSER_DEMO_API_KEY)
      ) {
        continue;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      let output = '';
      let failed = false;
      try {
        const gen = runChatTurn({
          provider: target.provider,
          apiKey,
          model: target.requestModel,
          system: systemPrompt,
          thinking: null,
          maxTokens: 1536,
          tools: [],
          maxRounds: 1,
          history: () => history,
          nextAssistantId: () => uuid(),
          signal: controller.signal,
        });
        for await (const ev of gen) {
          if (ev.type === 'text_delta') {
            output += ev.text;
          } else if (ev.type === 'error' || ev.type === 'aborted') {
            failed = true;
            break;
          }
        }
      } catch {
        failed = true;
      } finally {
        clearTimeout(timer);
      }

      if (failed) continue;
      const parsed = parseStoryboardPlanJson(output, input.targetDurationSecs);
      if (parsed && parsed.length > 0) {
        return { shots: parsed, usedLlm: true };
      }
    }
  } catch {
    // fall through to deterministic fallback
  }

  return { shots: fallback, usedLlm: false };
}

/**
 * 为「续写下一段」生成自然承接上一镜尾帧的下一段剧情提示词。
 */
export function buildVideoContinuationPrompt(previousPrompt: string): string {
  const clean = previousPrompt.trim().replace(/[，,。.!！]+$/, '');
  if (!clean) {
    return '自然承接上一镜尾帧画面与光影，镜头继续向前推进，展现新的动态变化与电影级细节层次';
  }
  if (clean.startsWith('承接上一镜尾帧')) {
    return `${clean}，镜头继续延展动作节奏并引入更丰富的景深光影变化`;
  }
  return `承接上一镜尾帧画面与光线方向，延续「${clean}」的剧情与动作，镜头平滑推进展现下一阶段动态细节`;
}

function draftPlansToShots(
  storyboardId: string,
  plans: readonly DraftShotPlan[],
  styleAnchorUrl?: string | null,
): StoryboardShot[] {
  return plans.map((plan, idx) => ({
    id: `shot_${uuid().slice(0, 10)}`,
    storyboardId,
    seq: idx,
    prompt: plan.prompt.trim(),
    cameraMotion: plan.cameraMotion ?? null,
    narrationText: plan.narrationText ?? null,
    durationSecs: nearestAllowedDuration(plan.durationSecs),
    firstFrameUrl: idx === 0 && styleAnchorUrl ? styleAnchorUrl : null,
    lastFrameUrl: null,
    mediaGenerationId: null,
    videoUrl: null,
    audioPath: null,
    status: 'pending',
    errorMessage: null,
  }));
}

function resolveDefaultImageModelForAnchor(): {
  provider: string;
  model: string;
} {
  const defaultModel =
    useSettingsStore.getState().defaultImageModel.trim() || 'gpt-image-1';
  const lower = defaultModel.toLowerCase();
  const provider =
    lower.includes('image-01') || lower.includes('minimax')
      ? 'minimaxi'
      : 'openai';
  return { provider, model: defaultModel };
}

function resolveDefaultVideoModelForStoryboard(): {
  provider: string;
  model: string;
} {
  const defaultModel =
    useSettingsStore.getState().defaultVideoModel.trim() || 'MiniMax-Hailuo-02';
  const lower = defaultModel.toLowerCase();
  const provider =
    lower.includes('hailuo') || lower.includes('minimax')
      ? 'minimaxi'
      : 'openai';
  return { provider, model: defaultModel };
}

/**
 * 为单镜旁白调用 Rust `synthesize_speech` 合成音频 Data URL（`data:audio/...`）。
 * 若未配置支持 TTS 的服务商/密钥或合成异常，静默返回 `null` 以保证成片拼接不中断。
 */
async function synthesizeShotVoiceoverDataUrl(
  narrationText: string,
): Promise<string | null> {
  const text = narrationText.trim();
  if (!text || shouldUseBrowserFallback()) return null;

  try {
    if (!useProviderKeysStore.getState().initialized) {
      await useProviderKeysStore
        .getState()
        .refreshAll()
        .catch(() => {});
    }

    const target = resolveVoiceTtsApiTarget();
    if (!target) return null;

    let apiKey = '';
    try {
      apiKey = (await getApiKey(target.providerId)).trim();
    } catch {
      apiKey = '';
    }
    if (!apiKey || apiKey === BROWSER_DEMO_API_KEY) {
      return null;
    }

    const settings = useSettingsStore.getState();
    const voice =
      (settings.voiceTtsVoice || DEFAULT_VOICE_TTS_VOICE).trim() ||
      DEFAULT_VOICE_TTS_VOICE;
    const speed = clampVoiceSpeed(settings.voiceTtsSpeed ?? 1);

    const response = await tauriInvoke<SynthesizeSpeechResponse>(
      'synthesize_speech',
      {
        input: {
          baseUrl: target.baseUrl,
          apiKey,
          model: target.model,
          text: text.slice(0, 4000),
          voice,
          speed,
          responseFormat: 'mp3',
        },
      },
    );

    const audioDataUrl = response?.audioDataUrl?.trim();
    return audioDataUrl ? audioDataUrl : null;
  } catch {
    return null;
  }
}

export const useStoryboardsStore = create<StoryboardsState>((set, get) => ({
  storyboards: [],
  shotsByStoryboardId: {},
  activeStoryboardId: null,
  hydrated: false,
  loading: false,
  planning: false,
  generatingAnchor: false,
  renderingStoryboardId: null,
  renderingShotId: null,
  stitching: false,
  ffmpegStatus: null,
  error: null,

  hydrate: async () => {
    set({ loading: true, error: null });
    try {
      const list = await listStoryboards();
      const currentActive = get().activeStoryboardId;
      const nextActiveId =
        currentActive && list.some((item) => item.id === currentActive)
          ? currentActive
          : (list[0]?.id ?? null);

      const shotsMap = { ...get().shotsByStoryboardId };
      if (nextActiveId) {
        const detail = await getStoryboardDetail(nextActiveId);
        if (detail) {
          shotsMap[nextActiveId] = detail.shots;
        }
      }

      set({
        storyboards: list,
        shotsByStoryboardId: shotsMap,
        activeStoryboardId: nextActiveId,
        hydrated: true,
        loading: false,
        error: null,
      });
      return list;
    } catch (err) {
      set({ loading: false, error: errorMessageOf(err) });
      return [];
    }
  },

  refreshFfmpegStatus: async () => {
    try {
      const status = await detectFfmpegStatus();
      set({ ffmpegStatus: status });
      return status;
    } catch (err) {
      const fallback: FfmpegStatus = {
        available: false,
        ffmpegPath: null,
        ffprobePath: null,
        version: null,
        installHint: errorMessageOf(err),
      };
      set({ ffmpegStatus: fallback });
      return fallback;
    }
  },

  selectStoryboard: async (id) => {
    set({ activeStoryboardId: id, error: null });
    if (!id) return null;
    try {
      const detail = await getStoryboardDetail(id);
      if (detail) {
        set((state) => ({
          storyboards: state.storyboards.some(
            (s) => s.id === detail.storyboard.id,
          )
            ? state.storyboards.map((s) =>
                s.id === detail.storyboard.id ? detail.storyboard : s,
              )
            : [detail.storyboard, ...state.storyboards],
          shotsByStoryboardId: {
            ...state.shotsByStoryboardId,
            [id]: detail.shots,
          },
        }));
      }
      return detail;
    } catch (err) {
      set({ error: errorMessageOf(err) });
      return null;
    }
  },

  createStoryboard: async (input) => {
    const concept = input.concept.trim();
    if (!concept) {
      throw new Error('请先输入短片创意或分镜主题');
    }

    const defaultVideo = resolveDefaultVideoModelForStoryboard();
    const title =
      input.title?.trim() ||
      (concept.length > 22 ? `${concept.slice(0, 22)}…` : concept);

    set({ planning: true, error: null });
    try {
      const saved = await upsertStoryboard({
        title,
        concept,
        targetDurationSecs: input.targetDurationSecs ?? 25,
        aspectRatio: input.aspectRatio ?? '16:9',
        resolution: input.resolution ?? '1080p',
        styleAnchorImageUrl: null,
        videoProvider: input.videoProvider ?? defaultVideo.provider,
        videoModel: input.videoModel ?? defaultVideo.model,
        voiceoverEnabled: input.voiceoverEnabled ?? true,
        subtitleEnabled: input.subtitleEnabled ?? true,
        transition: input.transition ?? 'fade',
        finalVideoPath: null,
        status: 'draft',
      });

      let savedShots: StoryboardShot[] = [];
      if (input.autoPlan !== false) {
        const planned = await planShotsWithLlm({
          concept: saved.concept,
          targetDurationSecs: saved.targetDurationSecs,
          aspectRatio: saved.aspectRatio,
          voiceoverEnabled: saved.voiceoverEnabled,
        });
        savedShots = await upsertStoryboardShots(
          saved.id,
          draftPlansToShots(saved.id, planned.shots, saved.styleAnchorImageUrl),
        );
      }

      set((state) => ({
        storyboards: [
          saved,
          ...state.storyboards.filter((item) => item.id !== saved.id),
        ],
        shotsByStoryboardId: {
          ...state.shotsByStoryboardId,
          [saved.id]: savedShots,
        },
        activeStoryboardId: saved.id,
        hydrated: true,
        planning: false,
        error: null,
      }));

      return { storyboard: saved, shots: savedShots };
    } catch (err) {
      set({ planning: false, error: errorMessageOf(err) });
      throw err;
    }
  },

  updateStoryboardMeta: async (id, patch) => {
    const existing = get().storyboards.find((item) => item.id === id);
    if (!existing) return null;
    try {
      const updated = await upsertStoryboard({
        ...existing,
        ...patch,
        id: existing.id,
      });
      set((state) => ({
        storyboards: state.storyboards.map((item) =>
          item.id === id ? updated : item,
        ),
        error: null,
      }));
      return updated;
    } catch (err) {
      set({ error: errorMessageOf(err) });
      throw err;
    }
  },

  removeStoryboard: async (id) => {
    try {
      await deleteStoryboard(id);
      set((state) => {
        const remaining = state.storyboards.filter((item) => item.id !== id);
        const nextShots = { ...state.shotsByStoryboardId };
        delete nextShots[id];
        return {
          storyboards: remaining,
          shotsByStoryboardId: nextShots,
          activeStoryboardId:
            state.activeStoryboardId === id
              ? (remaining[0]?.id ?? null)
              : state.activeStoryboardId,
        };
      });
    } catch (err) {
      set({ error: errorMessageOf(err) });
      throw err;
    }
  },

  planShotsForStoryboard: async (storyboardId, conceptOverride) => {
    const existing = get().storyboards.find((item) => item.id === storyboardId);
    if (!existing) {
      throw new Error(`未找到分镜项目: ${storyboardId}`);
    }
    const concept = (conceptOverride ?? existing.concept).trim();
    if (!concept) {
      throw new Error('请先填写短片创意后再执行 AI 拆镜');
    }

    set({ planning: true, error: null });
    try {
      if (concept !== existing.concept) {
        await get().updateStoryboardMeta(storyboardId, { concept });
      }
      const planned = await planShotsWithLlm({
        concept,
        targetDurationSecs: existing.targetDurationSecs,
        aspectRatio: existing.aspectRatio,
        voiceoverEnabled: existing.voiceoverEnabled,
      });
      const savedShots = await upsertStoryboardShots(
        storyboardId,
        draftPlansToShots(
          storyboardId,
          planned.shots,
          existing.styleAnchorImageUrl,
        ),
      );
      set((state) => ({
        shotsByStoryboardId: {
          ...state.shotsByStoryboardId,
          [storyboardId]: savedShots,
        },
        planning: false,
      }));
      return { shots: savedShots, usedLlm: planned.usedLlm };
    } catch (err) {
      set({ planning: false, error: errorMessageOf(err) });
      throw err;
    }
  },

  generateStyleAnchor: async (storyboardId, opts) => {
    const existing = get().storyboards.find((item) => item.id === storyboardId);
    if (!existing) {
      throw new Error(`未找到分镜项目: ${storyboardId}`);
    }

    const fallbackImage = resolveDefaultImageModelForAnchor();
    const provider = opts?.provider ?? fallbackImage.provider;
    const model = opts?.model ?? fallbackImage.model;
    const firstShotPrompt = get().shotsByStoryboardId[storyboardId]?.[0]?.prompt;
    const anchorPrompt =
      opts?.promptOverride?.trim() ||
      `电影定妆参考图与全片视觉画风锚点：${existing.concept}${firstShotPrompt ? `。开场画面：${firstShotPrompt}` : ''}，统一色温、材质、主角外观与美术指导风格`;

    set({ generatingAnchor: true, error: null });
    try {
      const generated = await generateImage({
        provider,
        model,
        mode: 't2i',
        prompt: anchorPrompt,
        aspectRatio: existing.aspectRatio || '16:9',
        resolution: '2K',
        count: 1,
      });
      if (generated.status === 'failed') {
        throw new Error(generated.errorMessage || '定妆参考图生成失败');
      }
      const anchorUrl = generated.outputUrls[0] ?? generated.thumbnailUrl;
      if (!anchorUrl) {
        throw new Error('定妆参考图未返回有效图像地址');
      }

      await get().setStyleAnchorImage(storyboardId, anchorUrl);
      set({ generatingAnchor: false });
      return anchorUrl;
    } catch (err) {
      set({ generatingAnchor: false, error: errorMessageOf(err) });
      throw err;
    }
  },

  setStyleAnchorImage: async (storyboardId, dataUrl) => {
    const existing = get().storyboards.find((item) => item.id === storyboardId);
    if (!existing) return;
    const updated = await upsertStoryboard({
      ...existing,
      styleAnchorImageUrl: dataUrl,
    });

    const shots = get().shotsByStoryboardId[storyboardId] ?? [];
    let nextShots = shots;
    if (shots.length > 0 && dataUrl && !shots[0]!.firstFrameUrl) {
      const patched = shots.map((shot, idx) =>
        idx === 0 ? { ...shot, firstFrameUrl: dataUrl } : shot,
      );
      nextShots = await upsertStoryboardShots(storyboardId, patched);
    }

    set((state) => ({
      storyboards: state.storyboards.map((s) =>
        s.id === storyboardId ? updated : s,
      ),
      shotsByStoryboardId: {
        ...state.shotsByStoryboardId,
        [storyboardId]: nextShots,
      },
      error: null,
    }));
  },

  updateShot: async (storyboardId, shotId, patch) => {
    const current = get().shotsByStoryboardId[storyboardId] ?? [];
    const next = current.map((shot) =>
      shot.id === shotId ? { ...shot, ...patch, storyboardId } : shot,
    );
    const saved = await upsertStoryboardShots(storyboardId, next);
    set((state) => ({
      shotsByStoryboardId: {
        ...state.shotsByStoryboardId,
        [storyboardId]: saved,
      },
    }));
    return saved;
  },

  addShot: async (storyboardId, draft) => {
    const current = get().shotsByStoryboardId[storyboardId] ?? [];
    const prevShot = current[current.length - 1];
    const newShot: StoryboardShot = {
      id: `shot_${uuid().slice(0, 10)}`,
      storyboardId,
      seq: current.length,
      prompt:
        draft?.prompt?.trim() ||
        '承接上一镜尾帧画面，继续推进故事主线，保持统一光影与色调',
      cameraMotion: draft?.cameraMotion ?? '缓慢推近',
      narrationText: draft?.narrationText ?? null,
      durationSecs: nearestAllowedDuration(draft?.durationSecs ?? 5),
      firstFrameUrl: prevShot?.lastFrameUrl ?? null,
      lastFrameUrl: null,
      mediaGenerationId: null,
      videoUrl: null,
      audioPath: null,
      status: 'pending',
      errorMessage: null,
    };
    const saved = await upsertStoryboardShots(storyboardId, [
      ...current,
      newShot,
    ]);
    set((state) => ({
      shotsByStoryboardId: {
        ...state.shotsByStoryboardId,
        [storyboardId]: saved,
      },
    }));
    return saved;
  },

  deleteShot: async (storyboardId, shotId) => {
    const current = get().shotsByStoryboardId[storyboardId] ?? [];
    const filtered = current.filter((shot) => shot.id !== shotId);
    const saved = await upsertStoryboardShots(storyboardId, filtered);
    set((state) => ({
      shotsByStoryboardId: {
        ...state.shotsByStoryboardId,
        [storyboardId]: saved,
      },
    }));
    return saved;
  },

  reorderShot: async (storyboardId, fromIndex, toIndex) => {
    const current = [...(get().shotsByStoryboardId[storyboardId] ?? [])];
    if (
      fromIndex < 0 ||
      fromIndex >= current.length ||
      toIndex < 0 ||
      toIndex >= current.length ||
      fromIndex === toIndex
    ) {
      return current;
    }
    const [moved] = current.splice(fromIndex, 1);
    if (!moved) return current;
    current.splice(toIndex, 0, moved);
    const saved = await upsertStoryboardShots(storyboardId, current);
    set((state) => ({
      shotsByStoryboardId: {
        ...state.shotsByStoryboardId,
        [storyboardId]: saved,
      },
    }));
    return saved;
  },

  renderSingleShot: async (storyboardId, shotId, opts) => {
    const storyboard = get().storyboards.find(
      (item) => item.id === storyboardId,
    );
    if (!storyboard) {
      throw new Error(`未找到分镜项目: ${storyboardId}`);
    }
    const shots = get().shotsByStoryboardId[storyboardId] ?? [];
    const shotIndex = shots.findIndex((s) => s.id === shotId);
    if (shotIndex < 0) {
      throw new Error(`未找到分镜镜头: ${shotId}`);
    }
    const shot = shots[shotIndex]!;
    const prevShot = shotIndex > 0 ? shots[shotIndex - 1] : undefined;
    const inheritedFirstFrame =
      shot.firstFrameUrl ||
      prevShot?.lastFrameUrl ||
      (shotIndex === 0 ? storyboard.styleAnchorImageUrl : null) ||
      null;

    set({
      renderingStoryboardId: storyboardId,
      renderingShotId: shotId,
      error: null,
    });

    await get().updateShot(storyboardId, shotId, {
      status: 'generating',
      errorMessage: null,
      firstFrameUrl: inheritedFirstFrame,
    });

    const pollIntervalMs = opts?.pollIntervalMs ?? 1500;
    const maxPollAttempts = opts?.maxPollAttempts ?? 120;

    try {
      let media = await generateVideo({
        provider: storyboard.videoProvider,
        model: storyboard.videoModel,
        mode: inheritedFirstFrame ? 'i2v' : 't2v',
        prompt: shot.prompt,
        aspectRatio: storyboard.aspectRatio,
        resolution: storyboard.resolution,
        durationSecs: shot.durationSecs,
        cameraMotion: shot.cameraMotion ?? undefined,
        firstFrameDataUrl: inheritedFirstFrame ?? undefined,
      });

      let attempts = 0;
      while (
        (media.status === 'queued' || media.status === 'running') &&
        attempts < maxPollAttempts
      ) {
        if (activeRenderAbortController?.signal.aborted) {
          throw new Error('渲染队列已被用户取消');
        }
        await sleepMs(pollIntervalMs);
        attempts += 1;
        media = await pollVideoGeneration(media.id);
      }

      if (media.status === 'failed') {
        throw new Error(media.errorMessage || '视频模型渲染失败');
      }
      if (media.status !== 'succeeded') {
        throw new Error('视频轮询超时，请稍后重试该分镜');
      }

      const videoUrl = media.outputUrls[0] ?? media.thumbnailUrl ?? null;
      if (!videoUrl) {
        throw new Error('视频渲染已完成，但未返回可用视频地址');
      }

      let lastFrameUrl: string | null = null;
      try {
        lastFrameUrl = await extractLastFrameFromVideoUrl(videoUrl);
      } catch {
        // 若远端地址与 FFmpeg 均无法抽帧，退回缩略图作为弱锚点，不阻断整镜成功
        lastFrameUrl = media.thumbnailUrl ?? null;
      }

      const latestShots = get().shotsByStoryboardId[storyboardId] ?? [];
      const updatedList = latestShots.map((item, idx) => {
        if (item.id === shotId) {
          return {
            ...item,
            firstFrameUrl: inheritedFirstFrame,
            lastFrameUrl,
            mediaGenerationId: media.id,
            videoUrl,
            status: 'succeeded' as const,
            errorMessage: null,
          };
        }
        // 自动将当前镜尾帧接力注入下一镜首帧
        if (idx === shotIndex + 1 && lastFrameUrl) {
          return {
            ...item,
            firstFrameUrl: lastFrameUrl,
          };
        }
        return item;
      });

      const persisted = await upsertStoryboardShots(storyboardId, updatedList);
      set((state) => ({
        shotsByStoryboardId: {
          ...state.shotsByStoryboardId,
          [storyboardId]: persisted,
        },
        renderingShotId:
          state.renderingShotId === shotId ? null : state.renderingShotId,
      }));

      return persisted[shotIndex]!;
    } catch (err) {
      const msg = errorMessageOf(err);
      await get().updateShot(storyboardId, shotId, {
        status: 'failed',
        errorMessage: msg,
      });
      set((state) => ({
        error: msg,
        renderingShotId:
          state.renderingShotId === shotId ? null : state.renderingShotId,
      }));
      throw err;
    }
  },

  renderStoryboardSequence: async (storyboardId, opts) => {
    const storyboard = get().storyboards.find(
      (item) => item.id === storyboardId,
    );
    if (!storyboard) {
      throw new Error(`未找到分镜项目: ${storyboardId}`);
    }
    const shots = get().shotsByStoryboardId[storyboardId] ?? [];
    if (shots.length === 0) {
      throw new Error('当前项目尚无分镜，请先执行 AI 一键拆镜或手动添加镜头');
    }

    activeRenderAbortController?.abort();
    const controller = new AbortController();
    activeRenderAbortController = controller;

    if (opts?.signal) {
      if (opts.signal.aborted) {
        controller.abort();
      } else {
        opts.signal.addEventListener('abort', () => controller.abort(), {
          once: true,
        });
      }
    }

    await get().updateStoryboardMeta(storyboardId, { status: 'rendering' });
    set({ renderingStoryboardId: storyboardId, error: null });

    try {
      const targetIds = shots
        .filter((shot) => opts?.forceAll || shot.status !== 'succeeded')
        .map((shot) => shot.id);

      for (const shotId of targetIds) {
        if (controller.signal.aborted) {
          break;
        }
        await get().renderSingleShot(storyboardId, shotId, {
          pollIntervalMs: opts?.pollIntervalMs,
          maxPollAttempts: opts?.maxPollAttempts,
        });
      }

      const finalShots = get().shotsByStoryboardId[storyboardId] ?? [];
      const allSucceeded =
        finalShots.length > 0 &&
        finalShots.every((s) => s.status === 'succeeded');
      const nextStatus = controller.signal.aborted
        ? 'draft'
        : allSucceeded
          ? 'completed'
          : 'failed';
      const updatedBoard =
        (await get().updateStoryboardMeta(storyboardId, {
          status: nextStatus,
        })) ?? storyboard;

      set({
        renderingStoryboardId: null,
        renderingShotId: null,
      });

      return { storyboard: updatedBoard, shots: finalShots };
    } catch (err) {
      await get()
        .updateStoryboardMeta(storyboardId, { status: 'failed' })
        .catch(() => {});
      set({
        renderingStoryboardId: null,
        renderingShotId: null,
        error: errorMessageOf(err),
      });
      throw err;
    } finally {
      if (activeRenderAbortController === controller) {
        activeRenderAbortController = null;
      }
    }
  },

  cancelRender: () => {
    activeRenderAbortController?.abort();
    activeRenderAbortController = null;
    set({
      renderingStoryboardId: null,
      renderingShotId: null,
    });
  },

  stitchStoryboard: async (storyboardId) => {
    const storyboard = get().storyboards.find(
      (item) => item.id === storyboardId,
    );
    if (!storyboard) {
      throw new Error(`未找到分镜项目: ${storyboardId}`);
    }
    const shots = [...(get().shotsByStoryboardId[storyboardId] ?? [])].sort(
      (a, b) => a.seq - b.seq,
    );
    const readyShots = shots.filter(
      (s) => s.status === 'succeeded' && Boolean(s.videoUrl),
    );
    if (readyShots.length === 0) {
      throw new Error('尚无已渲染完成的分镜视频可供合成');
    }

    set({ stitching: true, error: null });
    await get().updateStoryboardMeta(storyboardId, { status: 'stitching' });

    try {
      const preparedShots = await Promise.all(
        readyShots.map(async (shot) => {
          let audioSource: string | null = shot.audioPath ?? null;
          const narration = (shot.narrationText ?? '').trim();

          if (storyboard.voiceoverEnabled && !audioSource && narration) {
            audioSource = await synthesizeShotVoiceoverDataUrl(narration);
          }

          return {
            videoSource: shot.videoUrl!,
            durationSecs: shot.durationSecs,
            narrationText:
              storyboard.subtitleEnabled || storyboard.voiceoverEnabled
                ? shot.narrationText
                : null,
            audioSource,
          };
        }),
      );

      const result = await stitchStoryboardVideo({
        title: storyboard.title,
        aspectRatio: storyboard.aspectRatio,
        resolution: storyboard.resolution,
        transition: storyboard.transition,
        burnSubtitles: storyboard.subtitleEnabled,
        shots: preparedShots,
      });

      await get().updateStoryboardMeta(storyboardId, {
        finalVideoPath: result.outputPath,
        status: 'completed',
      });
      set({ stitching: false });
      return result;
    } catch (err) {
      const msg = errorMessageOf(err);
      await get()
        .updateStoryboardMeta(storyboardId, { status: 'failed' })
        .catch(() => {});
      set({ stitching: false, error: msg });
      throw err;
    }
  },

  exportBundle: async (storyboardId) => {
    const storyboard = get().storyboards.find(
      (item) => item.id === storyboardId,
    );
    if (!storyboard) {
      throw new Error(`未找到分镜项目: ${storyboardId}`);
    }
    const shots = get().shotsByStoryboardId[storyboardId] ?? [];
    try {
      return await exportStoryboardBundle(storyboard, shots);
    } catch (err) {
      set({ error: errorMessageOf(err) });
      throw err;
    }
  },

  clearError: () => set({ error: null }),
}));

/** 仅供单元测试重置长视频导演台 store 状态。 */
export function resetStoryboardsStoreForTest(): void {
  activeRenderAbortController?.abort();
  activeRenderAbortController = null;
  useStoryboardsStore.setState({
    storyboards: [],
    shotsByStoryboardId: {},
    activeStoryboardId: null,
    hydrated: false,
    loading: false,
    planning: false,
    generatingAnchor: false,
    renderingStoryboardId: null,
    renderingShotId: null,
    stitching: false,
    ffmpegStatus: null,
    error: null,
  });
}
