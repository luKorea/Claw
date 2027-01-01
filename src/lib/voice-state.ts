/**
 * 语音播放状态订阅与轻量格式化模块
 *
 * 与完整 STT/TTS 引擎 (`voice.ts`) 解耦，使主入口仅保留极小的响应式订阅状态与
 * 录音时长格式化函数；实际录音/朗读引擎在用户首次点击语音按钮时按需懒加载。
 */

import type { VoiceTtsEngine } from '@/types/workstation';

export type TtsStatus = 'idle' | 'loading' | 'speaking';

export interface TtsPlaybackState {
  status: TtsStatus;
  messageId: string | null;
  engine: VoiceTtsEngine | null;
  notice: string | null;
  error: string | null;
}

export const IDLE_TTS_STATE: TtsPlaybackState = Object.freeze({
  status: 'idle',
  messageId: null,
  engine: null,
  notice: null,
  error: null,
});

let currentTtsState: TtsPlaybackState = IDLE_TTS_STATE;
const ttsListeners = new Set<(state: TtsPlaybackState) => void>();

/** 更新全局 TTS 朗读状态快照并广播订阅者。 */
export function setTtsState(next: TtsPlaybackState): void {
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

/** 仅供单元测试清空 TTS 状态与订阅表。 */
export function clearTtsStateForTest(): void {
  currentTtsState = IDLE_TTS_STATE;
  ttsListeners.clear();
}

/** 将录音秒数格式化为 `mm:ss`。 */
export function formatRecordingDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
