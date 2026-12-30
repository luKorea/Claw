/**
 * Claw 双引擎语音核心层（STT 语音输入 + TTS 消息朗读）
 *
 * - STT（语音转文字）：优先读取用户配置的 `voiceSttModel` 或自动发现 OpenAI / 兼容中转站的
 *   音频转写模型（whisper / transcribe / sensevoice / paraformer / asr），通过 MediaRecorder
 *   采集音频并调用 Rust `transcribe_audio`；若未配置或麦克风录音不可用，自动降级到浏览器
 *   `SpeechRecognition` / `webkitSpeechRecognition`（`zh-CN`，支持实时 interim 预览）。
 * - TTS（消息朗读）：支持「系统免费语音 (`window.speechSynthesis`)」与「AI 高清语音
 *   (Rust `synthesize_speech` -> `HTMLAudioElement`)」双引擎；AI 引擎不可用时自动无缝降级到
 *   系统语音并给出提示。全局单例播放状态确保点击另一条消息的「朗读」自动停止前一条。
 */

import { getApiKey } from '@/lib/keyring';
import { getEffectiveProviderEndpoint } from '@/lib/model-routing';
import { shouldUseBrowserFallback, tauriInvoke } from '@/lib/tauri-bridge';
import {
  getCustomProvider,
  listEnabledCustomProviders,
  normalizeBaseUrl,
} from '@/stores/customProviders';
import { useModelsStore } from '@/stores/models';
import { useProviderKeysStore } from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import {
  isCustomModelId,
  parseCustomModelId,
  type ProviderId,
} from '@/types/providers';
import type { VoiceTtsEngine } from '@/types/workstation';

export type { VoiceTtsEngine };

export interface VoiceTtsVoiceOption {
  id: string;
  label: string;
  hint: string;
}

export const VOICE_TTS_VOICES: readonly VoiceTtsVoiceOption[] = [
  { id: 'alloy', label: 'Alloy', hint: '均衡自然' },
  { id: 'nova', label: 'Nova', hint: '明快女声' },
  { id: 'shimmer', label: 'Shimmer', hint: '柔和细腻' },
  { id: 'echo', label: 'Echo', hint: '沉稳男声' },
  { id: 'onyx', label: 'Onyx', hint: '深沉播音' },
  { id: 'fable', label: 'Fable', hint: '叙事风格' },
] as const;

export const VOICE_TTS_MODEL_PRESETS = [
  'tts-1',
  'tts-1-hd',
  'gpt-4o-mini-tts',
] as const;

export const VOICE_STT_MODEL_PRESETS = [
  'whisper-1',
  'gpt-4o-mini-transcribe',
  'gpt-4o-transcribe',
] as const;

export const DEFAULT_VOICE_STT_FALLBACK_MODEL = 'whisper-1';
export const DEFAULT_VOICE_TTS_MODEL = 'tts-1';
export const DEFAULT_VOICE_TTS_VOICE = 'alloy';
export const MIN_VOICE_TTS_SPEED = 0.75;
export const MAX_VOICE_TTS_SPEED = 1.75;

const MAX_API_TTS_CHARS = 4000;
const STT_DISCOVERY_RE = /(whisper|transcribe|sensevoice|paraformer|asr)/i;
const PREFERRED_STT_PRIORITY = [
  'gpt-4o-mini-transcribe',
  'gpt-4o-transcribe',
  'whisper-1',
] as const;

const AUDIO_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
] as const;

export interface VoiceEndpointTarget {
  providerId: ProviderId;
  providerLabel: string;
  baseUrl: string;
  model: string;
  source: 'explicit' | 'auto-discovered' | 'fallback';
}

export interface DiscoveredVoiceModel {
  id: string;
  modelId: string;
  providerId: ProviderId;
  providerLabel: string;
}

export interface TranscribeAudioResponse {
  text: string;
  durationMs: number;
}

export interface SynthesizeSpeechResponse {
  audioDataUrl: string;
  mimeType: string;
  sizeBytes: number;
}

export interface TranscribeBlobResult {
  text: string;
  durationMs: number;
  model: string;
  providerLabel: string;
}

export interface RecordedAudioResult {
  blob: Blob;
  mimeType: string;
  durationMs: number;
}

export type TtsStatus = 'idle' | 'loading' | 'speaking';

export interface TtsPlaybackState {
  status: TtsStatus;
  messageId: string | null;
  engine: VoiceTtsEngine | null;
  notice: string | null;
  error: string | null;
}

export interface SpeakMessageOptions {
  engine?: VoiceTtsEngine;
  model?: string;
  voice?: string;
  speed?: number;
  onNotice?: (notice: string) => void;
}

export interface SpeakMessageResult {
  ok: boolean;
  engine: VoiceTtsEngine | null;
  fallback?: boolean;
  notice?: string;
  error?: string;
}

interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
  readonly confidence?: number;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  [index: number]: SpeechRecognitionResultLike | undefined;
}

interface SpeechRecognitionEventLike {
  readonly resultIndex?: number;
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike {
  readonly error?: string;
  readonly message?: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

interface WindowWithSpeechRecognition extends Window {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
}

/** 限制语速到安全范围（默认 1.0）。 */
export function clampVoiceSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1;
  return Math.min(2, Math.max(0.5, Math.round(speed * 100) / 100));
}

/** 将录音秒数格式化为 `mm:ss`。 */
export function formatRecordingDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** 获取当前已启用且支持 OpenAI 音频协议的自定义服务商。 */
function listOpenAiCompatibleCustomProviders() {
  return listEnabledCustomProviders().filter(
    (provider) => provider.protocol === 'openai-compatible' && Boolean(provider.baseUrl.trim()),
  );
}

/** 判断内置 OpenAI 是否已配置密钥且未被用户禁用。 */
function isOpenAiVoiceEnabled(): boolean {
  const disabled = new Set(useSettingsStore.getState().disabledProviders);
  if (disabled.has('openai')) return false;
  return Boolean(useProviderKeysStore.getState().keys.openai?.configured);
}

/** 枚举当前已配置服务商中发现的音频转写（STT）模型，供设置面板快速选择。 */
export function discoverVoiceSttModels(): DiscoveredVoiceModel[] {
  const settings = useSettingsStore.getState();
  const seen = new Set<string>();
  const results: DiscoveredVoiceModel[] = [];

  if (isOpenAiVoiceEnabled()) {
    const openaiIds = [
      ...(useModelsStore.getState().byProvider.openai?.ids ?? []),
      ...(settings.providerCustomModels.openai ?? []),
    ];
    for (const modelId of openaiIds) {
      if (STT_DISCOVERY_RE.test(modelId) && !seen.has(`openai:${modelId}`)) {
        seen.add(`openai:${modelId}`);
        results.push({
          id: modelId,
          modelId,
          providerId: 'openai',
          providerLabel: 'OpenAI',
        });
      }
    }
  }

  for (const provider of listOpenAiCompatibleCustomProviders()) {
    const candidateIds = [
      ...provider.modelIds,
      ...(settings.providerCustomModels[provider.id] ?? []),
    ];
    for (const modelId of candidateIds) {
      const key = `${provider.id}:${modelId}`;
      if (STT_DISCOVERY_RE.test(modelId) && !seen.has(key)) {
        seen.add(key);
        results.push({
          id: modelId,
          modelId,
          providerId: provider.id,
          providerLabel: provider.name,
        });
      }
    }
  }

  return results;
}

function pickBestDiscoveredSttModel(matches: readonly string[]): string {
  for (const preferred of PREFERRED_STT_PRIORITY) {
    const exact = matches.find((id) => id.toLowerCase() === preferred);
    if (exact) return exact;
  }
  return matches[0]!;
}

/**
 * 解析语音转写（STT）的 API 端点与模型：
 * 1. 优先读取设置项 `voiceSttModel`（或显式传入覆盖值）；
 * 2. 否则从已配置 OpenAI 或已启用 OpenAI 兼容中转站自动发现匹配
 *    `whisper | transcribe | sensevoice | paraformer | asr` 的语音模型；
 * 3. 否则回退到已配置 OpenAI（`whisper-1`）或首个已启用 OpenAI 兼容中转站（`whisper-1`）；
 * 4. 若均未配置则返回 `null`，由调用方降级至浏览器系统语音识别。
 */
export function resolveVoiceSttTarget(
  preferredModelOverride?: string,
): VoiceEndpointTarget | null {
  const settings = useSettingsStore.getState();
  const disabledSet = new Set(settings.disabledProviders);
  const openaiEnabled = isOpenAiVoiceEnabled();
  const openaiEndpoint = getEffectiveProviderEndpoint('openai');
  const customProviders = listOpenAiCompatibleCustomProviders();

  const explicit = (preferredModelOverride ?? settings.voiceSttModel ?? '').trim();

  if (explicit) {
    if (isCustomModelId(explicit)) {
      const parsed = parseCustomModelId(explicit);
      if (parsed) {
        const provider = getCustomProvider(parsed.providerId);
        if (
          provider &&
          provider.enabled &&
          !disabledSet.has(provider.id) &&
          provider.protocol === 'openai-compatible'
        ) {
          return {
            providerId: provider.id,
            providerLabel: provider.name,
            baseUrl: normalizeBaseUrl(provider.baseUrl),
            model: parsed.rawModelId,
            source: 'explicit',
          };
        }
      }
      return null;
    }

    for (const provider of customProviders) {
      const ids = [
        ...provider.modelIds,
        ...(settings.providerCustomModels[provider.id] ?? []),
      ];
      if (ids.includes(explicit)) {
        return {
          providerId: provider.id,
          providerLabel: provider.name,
          baseUrl: normalizeBaseUrl(provider.baseUrl),
          model: explicit,
          source: 'explicit',
        };
      }
    }

    if (openaiEnabled) {
      return {
        providerId: 'openai',
        providerLabel: openaiEndpoint.providerLabel,
        baseUrl: openaiEndpoint.baseUrl,
        model: explicit,
        source: 'explicit',
      };
    }

    const firstCustom = customProviders[0];
    if (firstCustom) {
      return {
        providerId: firstCustom.id,
        providerLabel: firstCustom.name,
        baseUrl: normalizeBaseUrl(firstCustom.baseUrl),
        model: explicit,
        source: 'explicit',
      };
    }

    return null;
  }

  // 自动发现：先查已配置 OpenAI 动态/自定义模型，再查已启用中转站模型
  if (openaiEnabled) {
    const openaiCandidates = [
      ...(useModelsStore.getState().byProvider.openai?.ids ?? []),
      ...(settings.providerCustomModels.openai ?? []),
    ].filter((id) => STT_DISCOVERY_RE.test(id));
    if (openaiCandidates.length > 0) {
      return {
        providerId: 'openai',
        providerLabel: openaiEndpoint.providerLabel,
        baseUrl: openaiEndpoint.baseUrl,
        model: pickBestDiscoveredSttModel(openaiCandidates),
        source: 'auto-discovered',
      };
    }
  }

  for (const provider of customProviders) {
    const matches = [
      ...provider.modelIds,
      ...(settings.providerCustomModels[provider.id] ?? []),
    ].filter((id) => STT_DISCOVERY_RE.test(id));
    if (matches.length > 0) {
      return {
        providerId: provider.id,
        providerLabel: provider.name,
        baseUrl: normalizeBaseUrl(provider.baseUrl),
        model: pickBestDiscoveredSttModel(matches),
        source: 'auto-discovered',
      };
    }
  }

  // 回退默认 whisper-1：OpenAI 优先，其次首个已启用 OpenAI 兼容中转站
  if (openaiEnabled) {
    return {
      providerId: 'openai',
      providerLabel: openaiEndpoint.providerLabel,
      baseUrl: openaiEndpoint.baseUrl,
      model: DEFAULT_VOICE_STT_FALLBACK_MODEL,
      source: 'fallback',
    };
  }

  const firstCustom = customProviders[0];
  if (firstCustom) {
    return {
      providerId: firstCustom.id,
      providerLabel: firstCustom.name,
      baseUrl: normalizeBaseUrl(firstCustom.baseUrl),
      model: DEFAULT_VOICE_STT_FALLBACK_MODEL,
      source: 'fallback',
    };
  }

  return null;
}

/** 解析 AI 语音合成（TTS）API 端点与模型。 */
export function resolveVoiceTtsApiTarget(
  preferredModelOverride?: string,
): VoiceEndpointTarget | null {
  const settings = useSettingsStore.getState();
  const disabledSet = new Set(settings.disabledProviders);
  const openaiEnabled = isOpenAiVoiceEnabled();
  const openaiEndpoint = getEffectiveProviderEndpoint('openai');
  const customProviders = listOpenAiCompatibleCustomProviders();

  const requested =
    (preferredModelOverride ?? settings.voiceTtsModel ?? DEFAULT_VOICE_TTS_MODEL).trim() ||
    DEFAULT_VOICE_TTS_MODEL;

  if (isCustomModelId(requested)) {
    const parsed = parseCustomModelId(requested);
    if (parsed) {
      const provider = getCustomProvider(parsed.providerId);
      if (
        provider &&
        provider.enabled &&
        !disabledSet.has(provider.id) &&
        provider.protocol === 'openai-compatible'
      ) {
        return {
          providerId: provider.id,
          providerLabel: provider.name,
          baseUrl: normalizeBaseUrl(provider.baseUrl),
          model: parsed.rawModelId,
          source: 'explicit',
        };
      }
    }
    return null;
  }

  for (const provider of customProviders) {
    const ids = [
      ...provider.modelIds,
      ...(settings.providerCustomModels[provider.id] ?? []),
    ];
    if (ids.includes(requested)) {
      return {
        providerId: provider.id,
        providerLabel: provider.name,
        baseUrl: normalizeBaseUrl(provider.baseUrl),
        model: requested,
        source: 'explicit',
      };
    }
  }

  if (openaiEnabled) {
    return {
      providerId: 'openai',
      providerLabel: openaiEndpoint.providerLabel,
      baseUrl: openaiEndpoint.baseUrl,
      model: requested,
      source: 'fallback',
    };
  }

  const firstCustom = customProviders[0];
  if (firstCustom) {
    return {
      providerId: firstCustom.id,
      providerLabel: firstCustom.name,
      baseUrl: normalizeBaseUrl(firstCustom.baseUrl),
      model: requested,
      source: 'fallback',
    };
  }

  return null;
}

/** 挑选当前环境支持的最佳音频录制 MIME 类型。 */
export function pickSupportedAudioMimeType(): string {
  if (
    typeof MediaRecorder === 'undefined' ||
    typeof MediaRecorder.isTypeSupported !== 'function'
  ) {
    return '';
  }
  for (const mime of AUDIO_MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

/** 按音频 MIME 推导 multipart 上传文件名。 */
export function mimeTypeToAudioFilename(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a')) return 'recording.m4a';
  if (lower.includes('ogg')) return 'recording.ogg';
  if (lower.includes('wav')) return 'recording.wav';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'recording.mp3';
  return 'recording.webm';
}

/** 将录音 Blob 编码为纯 base64 字符串（不含 `data:...;base64,` 前缀）。 */
export async function blobToBase64(blob: Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const raw = String(reader.result ?? '');
        const commaIdx = raw.indexOf(',');
        resolve(commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw);
      };
      reader.onerror = () => reject(new Error('读取录音数据失败'));
      reader.readAsDataURL(blob);
    });
  }

  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function formatMicrophoneError(err: unknown): string {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name: unknown }).name)
      : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return '麦克风权限被拒绝，请在系统隐私设置中允许 Claw 访问麦克风';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '未检测到可用的麦克风设备';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '麦克风正被其他应用占用，请关闭后重试';
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  return '无法启动麦克风录音，请检查录音权限与设备状态';
}

/** 基于 `MediaDevices.getUserMedia` + `MediaRecorder` 的轻量音频采集器。 */
export class VoiceRecorder {
  #stream: MediaStream | null = null;
  #recorder: MediaRecorder | null = null;
  #chunks: Blob[] = [];
  #mimeType = '';
  #startedAt = 0;

  static isSupported(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== 'undefined'
    );
  }

  get isRecording(): boolean {
    return this.#recorder !== null && this.#recorder.state === 'recording';
  }

  async start(): Promise<void> {
    if (!VoiceRecorder.isSupported()) {
      throw new Error('当前环境不支持麦克风 MediaRecorder 录音');
    }
    this.cancel();

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      throw new Error(formatMicrophoneError(err));
    }

    const mimeType = pickSupportedAudioMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
    } catch (err) {
      stream.getTracks().forEach((track) => track.stop());
      throw new Error(formatMicrophoneError(err));
    }

    this.#stream = stream;
    this.#recorder = recorder;
    this.#chunks = [];
    this.#mimeType = recorder.mimeType || mimeType || 'audio/webm';
    this.#startedAt = Date.now();

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        this.#chunks.push(event.data);
      }
    };

    recorder.start();
  }

  async stop(): Promise<RecordedAudioResult> {
    const recorder = this.#recorder;
    if (!recorder) {
      throw new Error('当前没有正在进行的录音');
    }

    const durationMs = Math.max(0, Date.now() - this.#startedAt);
    const mimeType = recorder.mimeType || this.#mimeType || 'audio/webm';

    if (recorder.state === 'inactive') {
      const blob = new Blob(this.#chunks, { type: mimeType });
      this.#cleanup();
      return { blob, mimeType, durationMs };
    }

    return new Promise<RecordedAudioResult>((resolve, reject) => {
      recorder.onstop = () => {
        const blob = new Blob(this.#chunks, { type: mimeType });
        this.#cleanup();
        resolve({ blob, mimeType, durationMs });
      };
      recorder.onerror = () => {
        this.#cleanup();
        reject(new Error('录音结束时发生异常'));
      };
      try {
        recorder.stop();
      } catch (err) {
        this.#cleanup();
        reject(new Error(formatMicrophoneError(err)));
      }
    });
  }

  cancel(): void {
    const recorder = this.#recorder;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
    }
    this.#cleanup();
  }

  #cleanup(): void {
    if (this.#stream) {
      this.#stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
    }
    this.#stream = null;
    this.#recorder = null;
    this.#chunks = [];
  }
}

/** 将录制的音频 Blob 经 Rust `transcribe_audio` 转写为中文/多语言文字。 */
export async function transcribeRecordedBlob(
  blob: Blob,
  options?: {
    model?: string;
    mimeType?: string;
    language?: string;
  },
): Promise<TranscribeBlobResult> {
  if (!blob || blob.size === 0) {
    throw new Error('未采集到有效语音内容，请靠近麦克风重试');
  }

  if (
    !useProviderKeysStore.getState().initialized &&
    !shouldUseBrowserFallback()
  ) {
    await useProviderKeysStore
      .getState()
      .refreshAll()
      .catch(() => {});
  }

  const target = resolveVoiceSttTarget(options?.model);
  if (!target) {
    throw new Error(
      '未配置支持语音转写的 OpenAI 或兼容中转站模型，请先在设置中配置服务商。',
    );
  }

  let apiKey = '';
  try {
    apiKey = (await getApiKey(target.providerId)).trim();
  } catch {
    apiKey = '';
  }

  if (!apiKey) {
    throw new Error(`未读取到 ${target.providerLabel} 的 API Key，请先在设置中保存密钥。`);
  }

  const mimeType = (options?.mimeType || blob.type || 'audio/webm').split(';')[0]!.trim();
  const audioBase64 = await blobToBase64(blob);
  if (!audioBase64) {
    throw new Error('音频数据编码为空，请重新录音');
  }

  const result = await tauriInvoke<TranscribeAudioResponse>('transcribe_audio', {
    input: {
      baseUrl: target.baseUrl,
      apiKey,
      model: target.model,
      audioBase64,
      mimeType,
      filename: mimeTypeToAudioFilename(mimeType),
      language: options?.language ?? 'zh',
    },
  });

  return {
    text: (result?.text ?? '').trim(),
    durationMs: result?.durationMs ?? 0,
    model: target.model,
    providerLabel: target.providerLabel,
  };
}

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as WindowWithSpeechRecognition;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

/** 检测当前 WebView / 浏览器是否支持原生 SpeechRecognition 语音识别。 */
export function isBrowserSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionConstructor() !== null;
}

export interface BrowserSpeechCallbacks {
  onInterim?: (text: string) => void;
  onEnd?: (finalText: string) => void;
  onError?: (message: string) => void;
}

function formatSpeechRecognitionError(code?: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return '系统语音识别权限被拒绝，请在系统设置中允许麦克风与语音识别权限';
    case 'audio-capture':
      return '未检测到可用麦克风，无法启动系统语音识别';
    case 'no-speech':
      return '未检测到说话内容，请重试';
    case 'network':
      return '系统语音识别网络不可用，建议配置 OpenAI / 中转站语音模型';
    default:
      return '系统语音识别异常，请检查麦克风权限或配置云端语音模型';
  }
}

/** 浏览器原生 `SpeechRecognition` / `webkitSpeechRecognition` 降级识别器。 */
export class BrowserSpeechRecognizer {
  #recognition: SpeechRecognitionLike | null = null;
  #finalText = '';
  #interimText = '';
  #cancelled = false;
  #ended = false;
  #callbacks: BrowserSpeechCallbacks = {};

  start(callbacks: BrowserSpeechCallbacks = {}): void {
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      throw new Error(
        '当前环境不支持系统语音识别，请在「设置 → 模型服务」中配置 OpenAI 或兼容中转站后使用语音输入。',
      );
    }

    this.cancel();
    this.#callbacks = callbacks;
    this.#finalText = '';
    this.#interimText = '';
    this.#cancelled = false;
    this.#ended = false;

    const recognition = new Ctor();
    recognition.lang = 'zh-CN';
    recognition.interimResults = true;
    recognition.continuous = true;

    recognition.onresult = (event) => {
      let finals = '';
      let interims = '';
      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript ?? '';
        if (!transcript) continue;
        if (result?.isFinal) {
          finals += transcript;
        } else {
          interims += transcript;
        }
      }
      this.#finalText = finals;
      this.#interimText = interims;
      const combined = `${finals}${interims}`.trim();
      if (combined) {
        this.#callbacks.onInterim?.(combined);
      }
    };

    recognition.onerror = (event) => {
      if (this.#cancelled || event.error === 'aborted') return;
      this.#callbacks.onError?.(formatSpeechRecognitionError(event.error));
    };

    recognition.onend = () => {
      if (this.#ended) return;
      this.#ended = true;
      this.#recognition = null;
      if (this.#cancelled) return;
      const text = `${this.#finalText}${this.#interimText}`.trim();
      this.#callbacks.onEnd?.(text);
    };

    this.#recognition = recognition;
    recognition.start();
  }

  stop(): string {
    const combined = `${this.#finalText}${this.#interimText}`.trim();
    const recognition = this.#recognition;
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        // ignore
      }
    }
    return combined;
  }

  cancel(): void {
    this.#cancelled = true;
    const recognition = this.#recognition;
    this.#recognition = null;
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.abort();
      } catch {
        // ignore
      }
    }
  }
}

/**
 * 将 Markdown 回复正文清洗为适合语音朗读的自然纯文本：
 * - 移除 `<think>...</think>` 思考过程与围栏代码块；
 * - 剥离链接 URL、标题 `#`、引用 `>`、列表符、加粗/斜体/删除线与表格分隔线；
 * - 保留行内代码文字与图片 alt 说明，输出流畅易懂的朗读段落。
 */
export function markdownToSpeakableText(rawMarkdown: string): string {
  if (!rawMarkdown) return '';

  let text = rawMarkdown.replace(/\r\n?/g, '\n');

  // 1. 移除内联 <think>...</think> 思考段（兼容未闭合流式标签）
  text = text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, ' ');

  // 2. 移除围栏代码块 (```...``` / ~~~...~~~)
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/~~~[\s\S]*?~~~/g, ' ');

  // 3. 图片与链接：保留人类可读文字，去掉 URL
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt: string) =>
    alt.trim() ? `${alt.trim()} ` : ' ',
  );
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');
  text = text.replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, '');

  // 4. 去掉行内代码反引号但保留标识符
  text = text.replace(/`([^`]+)`/g, '$1');

  // 5. 去掉表格对齐分隔行并将单元格分隔符替换为停顿逗号
  text = text.replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/gm, '');
  text = text.replace(/\|/g, '，');

  // 6. 去掉水平分隔线、HTML 标签、标题/引用/列表前缀与强调符号（保留 snake_case 下划线）
  text = text.replace(/^\s*(?:[-*_]\s*){3,}$/gm, '');
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, ' ');
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  text = text.replace(/^\s*>\s?/gm, '');
  text = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '');
  text = text
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '$1')
    .replace(/(?<![A-Za-z0-9])_([^_\n]+)_(?![A-Za-z0-9])/g, '$1');

  // 7. 规范化空白与换行
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

/** 优先挑选中文自然音色（`zh-CN` > 任意 `zh` > 系统默认）。 */
export function pickBestSpeechVoice(
  voices: readonly SpeechSynthesisVoice[],
): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;
  const zhCn = voices.filter((v) => /^zh[-_]cn$/i.test(v.lang));
  if (zhCn.length > 0) {
    const preferred = zhCn.find((v) =>
      /tingting|xiaoxiao|yunxi|meijia|google|siri|natural|enhanced/i.test(v.name),
    );
    return preferred ?? zhCn[0]!;
  }
  const anyZh = voices.find((v) => /^zh/i.test(v.lang));
  if (anyZh) return anyZh;
  return voices.find((v) => v.default) ?? voices[0] ?? null;
}

// ── Singleton Dual-Engine TTS Playback Manager ──────────────────────────────

const IDLE_TTS_STATE: TtsPlaybackState = Object.freeze({
  status: 'idle',
  messageId: null,
  engine: null,
  notice: null,
  error: null,
});

let currentTtsState: TtsPlaybackState = IDLE_TTS_STATE;
const ttsListeners = new Set<(state: TtsPlaybackState) => void>();
let activeAudioElement: HTMLAudioElement | null = null;
let playbackToken = 0;

function setTtsState(next: TtsPlaybackState): void {
  currentTtsState = Object.freeze(next);
  for (const listener of ttsListeners) {
    try {
      listener(currentTtsState);
    } catch {
      // ignore subscriber errors
    }
  }
}

/** 读取当前全局 TTS 朗读状态快照（兼容 React `useSyncExternalStore`）。 */
export function getTtsState(): TtsPlaybackState {
  return currentTtsState;
}

/** 订阅全局 TTS 朗读状态变化。 */
export function subscribeTtsState(
  listener: (state: TtsPlaybackState) => void,
): () => void {
  ttsListeners.add(listener);
  return () => {
    ttsListeners.delete(listener);
  };
}

function stopActiveMediaHandles(): void {
  if (activeAudioElement) {
    const audio = activeAudioElement;
    activeAudioElement = null;
    audio.onended = null;
    audio.onerror = null;
    try {
      audio.pause();
      audio.src = '';
    } catch {
      // ignore
    }
  }
  if (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.speechSynthesis?.cancel === 'function'
  ) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

/** 立即停止当前所有语音朗读（含取消进行中的 AI 合成请求）。 */
export function stopSpeaking(): void {
  playbackToken += 1;
  stopActiveMediaHandles();
  if (currentTtsState !== IDLE_TTS_STATE) {
    setTtsState(IDLE_TTS_STATE);
  }
}

function speakViaSystemSynthesis(
  messageId: string,
  speakableText: string,
  speed: number,
  token: number,
  fallbackNotice: string | null,
): SpeakMessageResult {
  if (
    typeof window === 'undefined' ||
    !('speechSynthesis' in window) ||
    typeof window.speechSynthesis?.speak !== 'function' ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    const error = '当前运行环境不支持系统语音朗读';
    setTtsState({
      status: 'idle',
      messageId,
      engine: null,
      notice: fallbackNotice,
      error,
    });
    return { ok: false, engine: null, error };
  }

  const utterance = new SpeechSynthesisUtterance(speakableText);
  utterance.lang = 'zh-CN';
  utterance.rate = speed;

  try {
    const voices = window.speechSynthesis.getVoices?.() ?? [];
    const picked = pickBestSpeechVoice(voices);
    if (picked) {
      utterance.voice = picked;
    }
  } catch {
    // ignore getVoices quirks
  }

  utterance.onend = () => {
    if (token !== playbackToken) return;
    setTtsState(IDLE_TTS_STATE);
  };
  utterance.onerror = (event) => {
    if (token !== playbackToken) return;
    const errCode =
      event && typeof event === 'object' && 'error' in event
        ? String((event as { error: unknown }).error)
        : '';
    if (errCode === 'canceled' || errCode === 'interrupted') {
      setTtsState(IDLE_TTS_STATE);
      return;
    }
    setTtsState({
      status: 'idle',
      messageId,
      engine: null,
      notice: null,
      error: '系统语音朗读中断，请重试',
    });
  };

  setTtsState({
    status: 'speaking',
    messageId,
    engine: 'system',
    notice: fallbackNotice,
    error: null,
  });

  window.speechSynthesis.speak(utterance);
  return {
    ok: true,
    engine: 'system',
    fallback: Boolean(fallbackNotice),
    notice: fallbackNotice ?? undefined,
  };
}

/**
 * 朗读指定消息正文：
 * - 自动停止正在朗读的其他消息；
 * - 清洗 Markdown 符号为自然口语文本；
 * - 支持 `system`（浏览器 SpeechSynthesis）与 `api`（Rust `synthesize_speech` -> Audio）；
 * - `api` 引擎未配置或接口失败时自动降级到 `system` 引擎并给出提示。
 */
export async function speakMessageText(
  messageId: string,
  rawMarkdown: string,
  opts?: SpeakMessageOptions,
): Promise<SpeakMessageResult> {
  stopSpeaking();
  const token = ++playbackToken;

  const speakable = markdownToSpeakableText(rawMarkdown);
  if (!speakable) {
    const error = '当前消息没有可朗读的文本内容';
    setTtsState({
      status: 'idle',
      messageId,
      engine: null,
      notice: null,
      error,
    });
    return { ok: false, engine: null, error };
  }

  const settings = useSettingsStore.getState();
  const engine: VoiceTtsEngine = opts?.engine ?? settings.voiceTtsEngine ?? 'system';
  const model = (opts?.model ?? settings.voiceTtsModel ?? DEFAULT_VOICE_TTS_MODEL).trim() || DEFAULT_VOICE_TTS_MODEL;
  const voice = (opts?.voice ?? settings.voiceTtsVoice ?? DEFAULT_VOICE_TTS_VOICE).trim() || DEFAULT_VOICE_TTS_VOICE;
  const speed = clampVoiceSpeed(opts?.speed ?? settings.voiceTtsSpeed ?? 1);

  if (engine === 'api') {
    setTtsState({
      status: 'loading',
      messageId,
      engine: 'api',
      notice: null,
      error: null,
    });

    let fallbackReason: string | null = null;

    if (shouldUseBrowserFallback()) {
      fallbackReason = '纯浏览器预览模式暂不可用 AI 语音接口，已自动切换为系统语音朗读';
    } else {
      if (!useProviderKeysStore.getState().initialized) {
        await useProviderKeysStore
          .getState()
          .refreshAll()
          .catch(() => {});
      }
      if (token !== playbackToken) {
        return { ok: false, engine: null };
      }

      const target = resolveVoiceTtsApiTarget(model);
      if (!target) {
        fallbackReason = '未配置支持 AI 语音的服务商，已自动切换为系统语音朗读';
      } else {
        let apiKey = '';
        try {
          apiKey = (await getApiKey(target.providerId)).trim();
        } catch {
          apiKey = '';
        }

        if (token !== playbackToken) {
          return { ok: false, engine: null };
        }

        if (!apiKey) {
          fallbackReason = `未读取到 ${target.providerLabel} 密钥，已自动切换为系统语音朗读`;
        } else {
          try {
            const payloadText =
              speakable.length > MAX_API_TTS_CHARS
                ? speakable.slice(0, MAX_API_TTS_CHARS)
                : speakable;

            const response = await tauriInvoke<SynthesizeSpeechResponse>(
              'synthesize_speech',
              {
                input: {
                  baseUrl: target.baseUrl,
                  apiKey,
                  model: target.model,
                  text: payloadText,
                  voice,
                  speed,
                  responseFormat: 'mp3',
                },
              },
            );

            if (token !== playbackToken) {
              return { ok: false, engine: null };
            }

            if (!response?.audioDataUrl) {
              throw new Error('语音合成接口未返回音频数据');
            }

            if (typeof Audio === 'undefined') {
              throw new Error('当前环境不支持 Audio 播放');
            }

            const audio = new Audio(response.audioDataUrl);
            activeAudioElement = audio;
            audio.onended = () => {
              if (token !== playbackToken) return;
              activeAudioElement = null;
              setTtsState(IDLE_TTS_STATE);
            };
            audio.onerror = () => {
              if (token !== playbackToken) return;
              activeAudioElement = null;
              setTtsState({
                status: 'idle',
                messageId,
                engine: null,
                notice: null,
                error: 'AI 语音播放失败',
              });
            };

            await audio.play();
            if (token !== playbackToken) {
              stopActiveMediaHandles();
              return { ok: false, engine: null };
            }

            setTtsState({
              status: 'speaking',
              messageId,
              engine: 'api',
              notice: null,
              error: null,
            });
            return { ok: true, engine: 'api' };
          } catch {
            if (token !== playbackToken) {
              return { ok: false, engine: null };
            }
            stopActiveMediaHandles();
            fallbackReason = 'AI 语音合成失败，已自动切换为系统语音朗读';
          }
        }
      }
    }

    if (fallbackReason) {
      opts?.onNotice?.(fallbackReason);
      return speakViaSystemSynthesis(messageId, speakable, speed, token, fallbackReason);
    }
  }

  return speakViaSystemSynthesis(messageId, speakable, speed, token, null);
}

/** 仅供单元测试重置全局语音播放状态。 */
export function resetVoiceStateForTest(): void {
  stopSpeaking();
  currentTtsState = IDLE_TTS_STATE;
  ttsListeners.clear();
  playbackToken = 0;
}
