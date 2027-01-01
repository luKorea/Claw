import { useCallback, useEffect, useRef, useState } from 'react';

import { shouldUseBrowserFallback } from '@/lib/tauri-bridge';
import type {
  BrowserSpeechRecognizer,
  VoiceRecorder,
} from '@/lib/voice';

import type { VoicePhase } from './types';

interface UseVoiceInputOptions {
  insertTextIntoComposer: (snippet: string) => void;
  showToast: (message: string) => void;
}

export interface UseVoiceInputResult {
  voicePhase: VoicePhase;
  voiceSeconds: number;
  voiceInterimText: string;
  handleVoiceToggle: () => Promise<void>;
}

/**
 * Manages chat composer voice recording, API STT transcription, and browser SpeechRecognition fallback.
 */
export function useVoiceInput({
  insertTextIntoComposer,
  showToast,
}: UseVoiceInputOptions): UseVoiceInputResult {
  const [voicePhase, setVoicePhase] = useState<VoicePhase>('idle');
  const [voiceSeconds, setVoiceSeconds] = useState(0);
  const [voiceInterimText, setVoiceInterimText] = useState('');

  const voiceEngineRef = useRef<'api' | 'browser' | null>(null);
  const voiceRecorderRef = useRef<VoiceRecorder | null>(null);
  const speechRecognizerRef = useRef<BrowserSpeechRecognizer | null>(null);
  const voiceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(
    () => () => {
      if (voiceTimerRef.current) {
        clearInterval(voiceTimerRef.current);
        voiceTimerRef.current = null;
      }
      voiceRecorderRef.current?.cancel();
      voiceRecorderRef.current = null;
      speechRecognizerRef.current?.cancel();
      speechRecognizerRef.current = null;
    },
    [],
  );

  const clearVoiceTimer = useCallback(() => {
    if (voiceTimerRef.current) {
      clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
  }, []);

  const startVoiceTimer = useCallback(() => {
    clearVoiceTimer();
    setVoiceSeconds(0);
    voiceTimerRef.current = setInterval(() => {
      setVoiceSeconds((prev) => prev + 1);
    }, 1000);
  }, [clearVoiceTimer]);

  const startBrowserVoiceRecognition = useCallback(async () => {
    try {
      const { BrowserSpeechRecognizer: SpeechRecognizerCtor } = await import('@/lib/voice');
      const recognizer = new SpeechRecognizerCtor();
      speechRecognizerRef.current = recognizer;
      voiceEngineRef.current = 'browser';
      setVoiceInterimText('');
      setVoicePhase('recording');
      startVoiceTimer();

      recognizer.start({
        onInterim: (interim) => {
          setVoiceInterimText(interim);
        },
        onError: (message) => {
          clearVoiceTimer();
          speechRecognizerRef.current = null;
          voiceEngineRef.current = null;
          setVoiceInterimText('');
          setVoicePhase('idle');
          showToast(message);
        },
        onEnd: (finalText) => {
          clearVoiceTimer();
          speechRecognizerRef.current = null;
          voiceEngineRef.current = null;
          setVoiceInterimText('');
          setVoicePhase('idle');
          if (finalText.trim()) {
            insertTextIntoComposer(finalText.trim());
            showToast('已通过系统语音识别插入');
          } else {
            showToast('未识别到语音内容，请重试');
          }
        },
      });
    } catch (err) {
      clearVoiceTimer();
      speechRecognizerRef.current = null;
      voiceEngineRef.current = null;
      setVoiceInterimText('');
      setVoicePhase('idle');
      showToast(
        err instanceof Error
          ? err.message
          : '无法启动系统语音识别，请检查麦克风权限',
      );
    }
  }, [clearVoiceTimer, insertTextIntoComposer, showToast, startVoiceTimer]);

  const handleVoiceToggle = useCallback(async () => {
    if (voicePhase === 'transcribing') return;

    if (voicePhase === 'recording') {
      clearVoiceTimer();
      const activeEngine = voiceEngineRef.current;

      if (activeEngine === 'browser') {
        const recognizer = speechRecognizerRef.current;
        voiceEngineRef.current = null;
        if (recognizer) {
          recognizer.stop();
        } else {
          setVoiceInterimText('');
          setVoicePhase('idle');
        }
        return;
      }

      const recorder = voiceRecorderRef.current;
      voiceRecorderRef.current = null;
      voiceEngineRef.current = null;
      if (!recorder) {
        setVoicePhase('idle');
        return;
      }

      setVoicePhase('transcribing');
      try {
        const recorded = await recorder.stop();
        const { transcribeRecordedBlob } = await import('@/lib/voice');
        const result = await transcribeRecordedBlob(recorded.blob, {
          mimeType: recorded.mimeType,
        });
        if (result.text) {
          insertTextIntoComposer(result.text);
          showToast('语音已转写');
        } else {
          showToast('未识别到有效语音内容，请重试');
        }
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : '语音转写失败，请检查语音模型配置',
        );
      } finally {
        setVoicePhase('idle');
        setVoiceSeconds(0);
      }
      return;
    }

    const {
      isBrowserSpeechRecognitionSupported,
      resolveVoiceSttTarget,
      VoiceRecorder: VoiceRecorderCtor,
    } = await import('@/lib/voice');
    const apiTarget = resolveVoiceSttTarget();
    const canUseApiRecorder =
      Boolean(apiTarget) &&
      !shouldUseBrowserFallback() &&
      VoiceRecorderCtor.isSupported();

    if (canUseApiRecorder) {
      const recorder = new VoiceRecorderCtor();
      try {
        await recorder.start();
        voiceRecorderRef.current = recorder;
        voiceEngineRef.current = 'api';
        setVoicePhase('recording');
        startVoiceTimer();
        return;
      } catch (err) {
        recorder.cancel();
        const message =
          err instanceof Error ? err.message : '无法启动麦克风录音';
        if (
          !message.includes('权限被拒绝') &&
          isBrowserSpeechRecognitionSupported()
        ) {
          await startBrowserVoiceRecognition();
          return;
        }
        showToast(message);
        return;
      }
    }

    if (isBrowserSpeechRecognitionSupported()) {
      await startBrowserVoiceRecognition();
      return;
    }

    showToast(
      apiTarget
        ? '当前环境暂不支持麦克风录音或系统语音识别，请检查麦克风权限'
        : '请先在设置中配置 OpenAI 或兼容中转站模型，或使用支持系统语音识别的运行环境',
    );
  }, [
    clearVoiceTimer,
    insertTextIntoComposer,
    showToast,
    startBrowserVoiceRecognition,
    startVoiceTimer,
    voicePhase,
  ]);

  return {
    voicePhase,
    voiceSeconds,
    voiceInterimText,
    handleVoiceToggle,
  };
}
