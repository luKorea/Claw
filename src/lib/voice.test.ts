import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { MessageInput } from '@/components/chat/MessageInput';
import { MessageItem } from '@/components/chat/MessageItem';
import { DefaultModelsPanel } from '@/components/settings/DefaultModelsPanel';
import { TooltipProvider } from '@/components/ui/tooltip';
import {
  BrowserSpeechRecognizer,
  formatRecordingDuration,
  markdownToSpeakableText,
  pickBestSpeechVoice,
  resetVoiceStateForTest,
  resolveVoiceSttTarget,
  speakMessageText,
  stopSpeaking,
  subscribeTtsState,
  transcribeRecordedBlob,
  VoiceRecorder,
  type SpeechRecognitionLike,
} from '@/lib/voice';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
} from '@/stores/customProviders';
import { useModelsStore } from '@/stores/models';
import {
  resetProviderKeysStoreForTest,
  useProviderKeysStore,
} from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import type { ChatMessage } from '@/types/claude';

const mockedInvoke = vi.mocked(invoke);

class MockSpeechSynthesisUtterance {
  text: string;
  lang = '';
  rate = 1;
  voice: SpeechSynthesisVoice | null = null;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

function installMockSpeechSynthesis(voices: SpeechSynthesisVoice[] = []) {
  const spoken: MockSpeechSynthesisUtterance[] = [];
  const cancel = vi.fn();
  const speak = vi.fn((u: MockSpeechSynthesisUtterance) => {
    spoken.push(u);
  });
  const getVoices = vi.fn(() => voices);

  vi.stubGlobal('SpeechSynthesisUtterance', MockSpeechSynthesisUtterance);
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: { speak, cancel, getVoices },
  });

  return { spoken, speak, cancel, getVoices };
}

function installMockMediaRecorder(chunks: Blob[] = [new Blob(['audio-bytes'], { type: 'audio/webm' })]) {
  const trackStop = vi.fn();
  const getUserMedia = vi.fn().mockResolvedValue({
    getTracks: () => [{ stop: trackStop }],
  });

  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });

  class MockMediaRecorder {
    static isTypeSupported = vi.fn((mime: string) => mime === 'audio/webm;codecs=opus');
    state: 'inactive' | 'recording' = 'inactive';
    mimeType: string;
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;

    constructor(_stream: MediaStream, opts?: { mimeType?: string }) {
      this.mimeType = opts?.mimeType || 'audio/webm';
    }

    start() {
      this.state = 'recording';
    }

    stop() {
      this.state = 'inactive';
      for (const chunk of chunks) {
        this.ondataavailable?.({ data: chunk });
      }
      this.onstop?.();
    }
  }

  vi.stubGlobal('MediaRecorder', MockMediaRecorder);
  return { getUserMedia, trackStop, MockMediaRecorder };
}

describe('voice.ts — Dual-Engine STT & TTS Core', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedInvoke.mockReset();
    resetVoiceStateForTest();
    resetCustomProvidersStoreForTest();
    resetProviderKeysStoreForTest();
    useModelsStore.getState().reset('openai');
    useProviderKeysStore.setState({ initialized: true });
    useSettingsStore.setState({
      disabledProviders: [],
      providerCustomModels: {},
      providerBaseUrlOverrides: {},
      voiceSttModel: '',
      voiceTtsEngine: 'system',
      voiceTtsModel: 'tts-1',
      voiceTtsVoice: 'alloy',
      voiceTtsSpeed: 1,
    });
  });

  afterEach(() => {
    resetVoiceStateForTest();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, 'SpeechRecognition');
    Reflect.deleteProperty(window, 'webkitSpeechRecognition');
  });

  it('resolveVoiceSttTarget 按显式配置 -> 自动发现语音模型 -> whisper-1 回退顺序解析', () => {
    // 0) 没有任何已配置 OpenAI / 自定义服务商 -> null
    expect(resolveVoiceSttTarget()).toBeNull();

    // 1) 仅配置自定义中转站含 SenseVoice -> 自动发现
    useCustomProvidersStore.setState({
      hydrated: true,
      providers: [
        {
          id: 'custom:relay',
          name: 'SiliconFlow',
          protocol: 'openai-compatible',
          baseUrl: 'https://api.siliconflow.cn/v1',
          modelIds: ['deepseek-ai/DeepSeek-V3', 'FunAudioLLM/SenseVoiceSmall'],
          selectedModelId: 'deepseek-ai/DeepSeek-V3',
          enabled: true,
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    expect(resolveVoiceSttTarget()).toEqual({
      providerId: 'custom:relay',
      providerLabel: 'SiliconFlow',
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'FunAudioLLM/SenseVoiceSmall',
      source: 'auto-discovered',
    });

    // 2) 配置了显式 voiceSttModel -> 优先采用显式设置
    useSettingsStore.setState({ voiceSttModel: 'paraformer-realtime-v2' });
    expect(resolveVoiceSttTarget()).toEqual({
      providerId: 'custom:relay',
      providerLabel: 'SiliconFlow',
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'paraformer-realtime-v2',
      source: 'explicit',
    });

    // 3) 清空显式配置 + 启用 OpenAI 且无动态语音模型列表 -> 若中转站无语音模型则回退 OpenAI whisper-1
    useSettingsStore.setState({ voiceSttModel: '' });
    useCustomProvidersStore.setState({
      hydrated: true,
      providers: [
        {
          id: 'custom:plain',
          name: 'PlainRelay',
          protocol: 'openai-compatible',
          baseUrl: 'https://relay.example.com/v1',
          modelIds: ['gpt-4o'],
          selectedModelId: 'gpt-4o',
          enabled: true,
          supportsThinking: false,
          supportsTools: true,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    // 无 OpenAI Key -> 回退到已启用的 OpenAI 兼容中转站 + whisper-1
    expect(resolveVoiceSttTarget()).toEqual({
      providerId: 'custom:plain',
      providerLabel: 'PlainRelay',
      baseUrl: 'https://relay.example.com/v1',
      model: 'whisper-1',
      source: 'fallback',
    });

    // 配置 OpenAI Key 后，回退优先 OpenAI whisper-1
    useProviderKeysStore.setState((s) => ({
      initialized: true,
      keys: {
        ...s.keys,
        openai: { ...s.keys.openai, configured: true },
      },
    }));
    expect(resolveVoiceSttTarget()).toEqual({
      providerId: 'openai',
      providerLabel: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      model: 'whisper-1',
      source: 'fallback',
    });

    // OpenAI 动态目录包含 gpt-4o-mini-transcribe -> 自动发现并优先选用
    useModelsStore.getState().setIds('openai', ['gpt-5', 'whisper-1', 'gpt-4o-mini-transcribe']);
    expect(resolveVoiceSttTarget()).toEqual({
      providerId: 'openai',
      providerLabel: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini-transcribe',
      source: 'auto-discovered',
    });
  });

  it('markdownToSpeakableText 干净剥离思考标签、代码块、Markdown 符号与链接 URL', () => {
    const raw = [
      '<think>这里是内部思考过程，不应被朗读</think>',
      '# 架构总结',
      '',
      '使用 **双引擎语音** 与 `transcribe_audio` 查看 [官方文档](https://example.com/docs)。',
      '',
      '```ts',
      'const secret = "do not read code";',
      '```',
      '',
      '> 提示：自动降级到系统语音。',
      '- 第一点',
      '1. 第二点',
    ].join('\n');

    const clean = markdownToSpeakableText(raw);
    expect(clean).not.toContain('内部思考过程');
    expect(clean).not.toContain('do not read code');
    expect(clean).not.toContain('https://example.com');
    expect(clean).not.toContain('**');
    expect(clean).not.toContain('`');
    expect(clean).toContain('架构总结');
    expect(clean).toContain('双引擎语音');
    expect(clean).toContain('transcribe_audio');
    expect(clean).toContain('官方文档');
    expect(clean).toContain('提示：自动降级到系统语音。');
    expect(clean).toContain('第一点');
    expect(clean).toContain('第二点');
  });

  it('VoiceRecorder 采集音频并释放麦克风轨道，transcribeRecordedBlob 调用 Rust transcribe_audio', async () => {
    const { getUserMedia, trackStop } = installMockMediaRecorder();

    useProviderKeysStore.setState((s) => ({
      initialized: true,
      keys: {
        ...s.keys,
        openai: { ...s.keys.openai, configured: true },
      },
    }));

    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'get_api_key') return 'sk-openai-voice-test';
      if (command === 'transcribe_audio') {
        return { text: '你好，请帮我分析这份代码', durationMs: 1420 };
      }
      return undefined;
    });

    const recorder = new VoiceRecorder();
    await recorder.start();
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(recorder.isRecording).toBe(true);

    const recorded = await recorder.stop();
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(recorded.blob.size).toBeGreaterThan(0);

    const result = await transcribeRecordedBlob(recorded.blob, {
      mimeType: recorded.mimeType,
    });

    expect(result.text).toBe('你好，请帮我分析这份代码');
    expect(result.model).toBe('whisper-1');
    expect(mockedInvoke).toHaveBeenCalledWith('transcribe_audio', {
      input: expect.objectContaining({
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-openai-voice-test',
        model: 'whisper-1',
        mimeType: 'audio/webm',
        filename: 'recording.webm',
        language: 'zh',
        audioBase64: expect.any(String),
      }),
    });
  });

  it('BrowserSpeechRecognizer 配置 zh-CN 与 interimResults 并完整输出最终识别文本', () => {
    let instance: SpeechRecognitionLike | null = null;
    class FakeSpeechRecognition implements SpeechRecognitionLike {
      lang = '';
      interimResults = false;
      continuous = false;
      onresult: SpeechRecognitionLike['onresult'] = null;
      onerror: SpeechRecognitionLike['onerror'] = null;
      onend: SpeechRecognitionLike['onend'] = null;
      start = vi.fn();
      stop = vi.fn(() => {
        this.onend?.();
      });
      abort = vi.fn();

      constructor() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        instance = this;
      }
    }

    Object.defineProperty(window, 'webkitSpeechRecognition', {
      configurable: true,
      value: FakeSpeechRecognition,
    });

    const onInterim = vi.fn();
    const onEnd = vi.fn();
    const recognizer = new BrowserSpeechRecognizer();
    recognizer.start({ onInterim, onEnd });

    expect(instance).not.toBeNull();
    expect(instance!.lang).toBe('zh-CN');
    expect(instance!.interimResults).toBe(true);

    instance!.onresult?.({
      results: {
        length: 2,
        0: { isFinal: true, length: 1, 0: { transcript: '帮我总结' } },
        1: { isFinal: false, length: 1, 0: { transcript: '今天的会议纪要' } },
      },
    });
    expect(onInterim).toHaveBeenCalledWith('帮我总结今天的会议纪要');

    recognizer.stop();
    expect(onEnd).toHaveBeenCalledWith('帮我总结今天的会议纪要');
  });

  it('TTS 单例播放器支持系统中文音色优选、切歌自动打断上一条以及 API 不可用自动降级', async () => {
    const zhVoice = {
      name: 'Tingting',
      lang: 'zh-CN',
      default: false,
      localService: true,
      voiceURI: 'Tingting',
    } as SpeechSynthesisVoice;
    const enVoice = {
      name: 'Samantha',
      lang: 'en-US',
      default: true,
      localService: true,
      voiceURI: 'Samantha',
    } as SpeechSynthesisVoice;

    expect(pickBestSpeechVoice([enVoice, zhVoice])?.name).toBe('Tingting');

    const { spoken, cancel } = installMockSpeechSynthesis([enVoice, zhVoice]);
    const states: string[] = [];
    const unsubscribe = subscribeTtsState((st) => {
      states.push(`${st.status}:${st.messageId ?? 'none'}:${st.engine ?? 'none'}`);
    });

    useSettingsStore.setState({ voiceTtsEngine: 'system', voiceTtsSpeed: 1.25 });

    const r1 = await speakMessageText('msg-1', '第一条 **测试消息**');
    expect(r1).toEqual({ ok: true, engine: 'system', fallback: false, notice: undefined });
    expect(spoken).toHaveLength(1);
    expect(spoken[0]!.voice?.name).toBe('Tingting');
    expect(spoken[0]!.rate).toBe(1.25);

    // 播放第二条时自动停止第一条
    await speakMessageText('msg-2', '第二条消息');
    expect(cancel).toHaveBeenCalled();
    expect(spoken).toHaveLength(2);

    // 切到 API 引擎但在无可用服务商时自动降级为系统语音并附带提示
    const onNotice = vi.fn();
    const rFallback = await speakMessageText('msg-3', '降级测试', {
      engine: 'api',
      onNotice,
    });
    expect(rFallback.ok).toBe(true);
    expect(rFallback.engine).toBe('system');
    expect(rFallback.fallback).toBe(true);
    expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('自动切换为系统语音'));

    // 配置 OpenAI 且 synthesize_speech 成功 -> 通过 Audio 播放
    useProviderKeysStore.setState((s) => ({
      initialized: true,
      keys: {
        ...s.keys,
        openai: { ...s.keys.openai, configured: true },
      },
    }));
    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'get_api_key') return 'sk-tts-key';
      if (command === 'synthesize_speech') {
        return {
          audioDataUrl: 'data:audio/mpeg;base64,SUQz',
          mimeType: 'audio/mpeg',
          sizeBytes: 3,
        };
      }
      return undefined;
    });

    const playMock = vi.fn().mockResolvedValue(undefined);
    const pauseMock = vi.fn();
    class MockAudio {
      src: string;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      play = playMock;
      pause = pauseMock;
      constructor(src: string) {
        this.src = src;
      }
    }
    vi.stubGlobal('Audio', MockAudio);

    const rApi = await speakMessageText('msg-4', 'AI 高清语音测试', {
      engine: 'api',
      model: 'tts-1',
      voice: 'nova',
      speed: 1.1,
    });
    expect(rApi).toEqual({ ok: true, engine: 'api' });
    expect(playMock).toHaveBeenCalledTimes(1);
    expect(mockedInvoke).toHaveBeenCalledWith('synthesize_speech', {
      input: expect.objectContaining({
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-tts-key',
        model: 'tts-1',
        text: 'AI 高清语音测试',
        voice: 'nova',
        speed: 1.1,
      }),
    });

    stopSpeaking();
    expect(pauseMock).toHaveBeenCalledTimes(1);
    expect(states.length).toBeGreaterThan(0);
    unsubscribe();
  });

  it('formatRecordingDuration 正确格式化 mm:ss', () => {
    expect(formatRecordingDuration(0)).toBe('00:00');
    expect(formatRecordingDuration(9)).toBe('00:09');
    expect(formatRecordingDuration(65)).toBe('01:05');
  });
});

describe('Voice UI Integration — MessageItem, MessageInput & DefaultModelsPanel', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'list_conversations') return [];
      if (command === 'list_custom_providers') return [];
      if (command === 'list_prompt_presets') return [];
      if (command === 'get_api_key') return 'sk-ui-voice';
      if (command === 'transcribe_audio') {
        return { text: '语音输入的任务描述', durationMs: 800 };
      }
      return undefined;
    });
    resetVoiceStateForTest();
    resetCustomProvidersStoreForTest();
    resetProviderKeysStoreForTest();
    useProviderKeysStore.setState((s) => ({
      initialized: true,
      keys: {
        ...s.keys,
        openai: { ...s.keys.openai, configured: true },
      },
    }));
    useSettingsStore.setState({
      disabledProviders: [],
      providerCustomModels: {},
      providerBaseUrlOverrides: {},
      voiceSttModel: '',
      voiceTtsEngine: 'system',
      voiceTtsModel: 'tts-1',
      voiceTtsVoice: 'alloy',
      voiceTtsSpeed: 1,
    });
  });

  afterEach(() => {
    resetVoiceStateForTest();
    vi.unstubAllGlobals();
  });

  it('MessageItem 展示朗读消息/停止朗读切换与生成分享图事件派发', async () => {
    const { speak, cancel } = installMockSpeechSynthesis();
    const dispatched: Array<{ messageId?: string; defaultFormat?: string }> = [];
    const onOpenExport = (ev: Event) => {
      dispatched.push(
        (ev as CustomEvent<{ messageId?: string; defaultFormat?: string }>).detail,
      );
    };
    window.addEventListener('claw:open-export-dialog', onOpenExport);

    const msg: ChatMessage = {
      id: 'assistant-tts-1',
      role: 'assistant',
      model: 'gpt-5',
      content: [{ type: 'text', text: '这是一段助手回复。' }],
      createdAt: 1,
    };

    render(React.createElement(MessageItem, { message: msg }));

    const ttsBtn = screen.getByTestId('message-tts-button');
    expect(ttsBtn).toHaveAttribute('aria-label', '朗读消息');

    fireEvent.click(ttsBtn);
    await waitFor(() => {
      expect(speak).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('message-tts-button')).toHaveAttribute(
        'aria-label',
        '停止朗读',
      );
    });

    fireEvent.click(screen.getByTestId('message-tts-button'));
    await waitFor(() => {
      expect(cancel).toHaveBeenCalled();
      expect(screen.getByTestId('message-tts-button')).toHaveAttribute(
        'aria-label',
        '朗读消息',
      );
    });

    fireEvent.click(screen.getByTestId('message-share-image-button'));
    expect(dispatched).toEqual([
      { messageId: 'assistant-tts-1', defaultFormat: 'image' },
    ]);

    window.removeEventListener('claw:open-export-dialog', onOpenExport);
  });

  it('MessageInput 麦克风按钮支持录音、显示脉冲与计时并插入转写结果', async () => {
    installMockMediaRecorder();

    render(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(MessageInput),
      ),
    );

    const trigger = screen.getByTestId('voice-input-trigger');
    expect(trigger).toHaveAttribute('aria-label', '语音输入');

    // 开始录音
    fireEvent.click(trigger);
    await waitFor(() => {
      expect(screen.getByTestId('voice-input-trigger')).toHaveAttribute(
        'aria-label',
        '停止录音',
      );
      expect(screen.getByTestId('voice-recording-pulse')).toBeInTheDocument();
      expect(screen.getByTestId('voice-input-trigger')).toHaveTextContent('00:00');
    });

    // 停止录音并转写插入输入框
    fireEvent.click(screen.getByTestId('voice-input-trigger'));
    await waitFor(() => {
      expect(screen.getByPlaceholderText(/向 Claw 提问/)).toHaveValue(
        '语音输入的任务描述',
      );
      expect(screen.getByText('语音已转写')).toBeInTheDocument();
    });
  });

  it('MessageInput 未配置语音 API 时自动降级至浏览器 SpeechRecognition 并插入文本', async () => {
    resetProviderKeysStoreForTest();
    useProviderKeysStore.setState({ initialized: true });

    let recognitionInstance: SpeechRecognitionLike | null = null;
    class FallbackRecognition implements SpeechRecognitionLike {
      lang = '';
      interimResults = false;
      continuous = false;
      onresult: SpeechRecognitionLike['onresult'] = null;
      onerror: SpeechRecognitionLike['onerror'] = null;
      onend: SpeechRecognitionLike['onend'] = null;
      start = vi.fn();
      stop = vi.fn(() => {
        this.onend?.();
      });
      abort = vi.fn();
      constructor() {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        recognitionInstance = this;
      }
    }
    Object.defineProperty(window, 'webkitSpeechRecognition', {
      configurable: true,
      value: FallbackRecognition,
    });

    render(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(MessageInput),
      ),
    );

    fireEvent.click(screen.getByTestId('voice-input-trigger'));
    await waitFor(() => {
      expect(screen.getByTestId('voice-input-trigger')).toHaveAttribute(
        'aria-label',
        '停止录音',
      );
    });

    expect(recognitionInstance).not.toBeNull();
    recognitionInstance!.onresult?.({
      results: {
        length: 1,
        0: { isFinal: true, length: 1, 0: { transcript: '系统识别语音内容' } },
      },
    });

    await waitFor(() => {
      expect(screen.getByTestId('voice-interim-bar')).toHaveTextContent(
        '系统识别语音内容',
      );
    });

    fireEvent.click(screen.getByTestId('voice-input-trigger'));
    await waitFor(() => {
      expect(screen.getByPlaceholderText(/向 Claw 提问/)).toHaveValue(
        '系统识别语音内容',
      );
      expect(screen.getByText('已通过系统语音识别插入')).toBeInTheDocument();
    });

    Reflect.deleteProperty(window, 'webkitSpeechRecognition');
  });

  it('DefaultModelsPanel 渲染语音设置卡片并支持 STT 模型、TTS 引擎、音色、语速与试听效果', async () => {
    const { speak } = installMockSpeechSynthesis();

    render(React.createElement(DefaultModelsPanel));

    const section = screen.getByTestId('voice-settings-section');
    expect(section).toBeInTheDocument();

    // STT 模型输入
    const sttInput = screen.getByLabelText('语音转写模型 (STT)');
    fireEvent.change(sttInput, { target: { value: 'gpt-4o-mini-transcribe' } });
    fireEvent.blur(sttInput);
    expect(useSettingsStore.getState().voiceSttModel).toBe('gpt-4o-mini-transcribe');

    // 切换到 AI 高清语音 -> 展开模型与 6 种音色选择
    fireEvent.click(screen.getByRole('button', { name: /AI 高清语音/ }));
    expect(useSettingsStore.getState().voiceTtsEngine).toBe('api');

    fireEvent.click(screen.getByRole('button', { name: /nova/i }));
    expect(useSettingsStore.getState().voiceTtsVoice).toBe('nova');

    fireEvent.click(screen.getByRole('button', { name: 'tts-1-hd' }));
    expect(useSettingsStore.getState().voiceTtsModel).toBe('tts-1-hd');

    // 语速滑块调整
    const slider = screen.getByLabelText('朗读语速');
    fireEvent.change(slider, { target: { value: '1.35' } });
    expect(useSettingsStore.getState().voiceTtsSpeed).toBe(1.35);

    // 切回系统免费语音并点击试听效果
    fireEvent.click(screen.getByRole('button', { name: /系统免费语音/ }));
    fireEvent.click(screen.getByTestId('voice-preview-button'));
    await waitFor(() => {
      expect(speak).toHaveBeenCalledTimes(1);
    });
  });
});
