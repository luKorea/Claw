import { Channel, invoke } from '@tauri-apps/api/core';

import {
  resolveAnthropicMaxTokens,
  toAnthropicMessages,
} from '@/lib/providers/anthropic';
import { parseSSEEvent, toOAIMessages, type ToolAccEntry } from '@/lib/providers/openai-compatible';
import { shouldUseBrowserFallback } from '@/lib/tauri-bridge';
import type {
  AdapterEvent,
  AdapterRequest,
  ProviderAdapter,
} from '@/lib/providers/types';
import type {
  CustomProvider,
  CustomProviderProtocol,
  CustomProviderStreamMode,
} from '@/stores/customProviders';
import type { ToolDefinition } from '@/types/tool';
import type { Usage } from '@/types/claude';

type CustomProviderChannelEvent =
  | { event: 'textDelta'; data: { text: string } }
  | { event: 'thinkingDelta'; data: { thinking: string } }
  | { event: 'toolUseStart'; data: { id: string; name: string } }
  | { event: 'toolUseDelta'; data: { id: string; inputDelta: string } }
  | { event: 'toolUseEnd'; data: { id: string; input: unknown } }
  | { event: 'usage'; data: { usage: Usage } }
  | { event: 'done'; data: { stopReason: string | null } }
  | { event: 'error'; data: { message: string } };

interface CustomProviderInvokeInput {
  requestId: string;
  protocol: CustomProviderProtocol;
  streamMode: CustomProviderStreamMode;
  fallbackProtocol?: CustomProviderProtocol;
  baseUrl: string;
  apiKey: string;
  body: Record<string, unknown>;
  fallbackBody?: Record<string, unknown>;
}

function makeRequestId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && 'randomUUID' in cryptoApi) return cryptoApi.randomUUID();
  return `custom-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function toAnthropicTool(d: ToolDefinition): {
  name: string;
  description: string;
  input_schema: ToolDefinition['parameters'];
} {
  return {
    name: d.name,
    description: d.description,
    input_schema: d.parameters,
  };
}

function toOpenAITool(d: ToolDefinition): {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: ToolDefinition['parameters'];
  };
} {
  return {
    type: 'function',
    function: {
      name: d.name,
      description: d.description,
      parameters: d.parameters,
    },
  };
}

function alternateProtocol(
  protocol: CustomProviderProtocol,
): CustomProviderProtocol {
  return protocol === 'openai-compatible'
    ? 'anthropic-compatible'
    : 'openai-compatible';
}

function buildCustomProviderRequestBodyForProtocol(
  provider: CustomProvider,
  protocol: CustomProviderProtocol,
  req: AdapterRequest,
): Record<string, unknown> {
  const model = req.model || provider.selectedModelId;
  if (protocol === 'anthropic-compatible') {
    const body: Record<string, unknown> = {
      model,
      max_tokens: resolveAnthropicMaxTokens(req.thinking),
      stream: provider.streamMode !== 'non-stream',
      messages: toAnthropicMessages(req.messages),
    };
    if (req.system) body.system = req.system;
    if (req.thinking && provider.supportsThinking) {
      body.thinking = { type: 'enabled', budget_tokens: req.thinking.budget_tokens };
    }
    if (req.tools && req.tools.length > 0 && provider.supportsTools) {
      body.tools = req.tools.map(toAnthropicTool);
    }
    return body;
  }

  const messages = toOAIMessages(req.messages);
  if (
    req.system?.trim() &&
    !messages.some((message) => message.role === 'system')
  ) {
    messages.unshift({ role: 'system', content: req.system.trim() });
  }
  const body: Record<string, unknown> = {
    model,
    messages,
    max_tokens: req.max_tokens,
    stream: provider.streamMode !== 'non-stream',
  };
  if (provider.streamMode !== 'non-stream') {
    body.stream_options = { include_usage: true };
  }
  if (req.tools && req.tools.length > 0 && provider.supportsTools) {
    body.tools = req.tools.map(toOpenAITool);
  }
  return body;
}

export function buildCustomProviderRequestBody(
  provider: CustomProvider,
  req: AdapterRequest,
): Record<string, unknown> {
  return buildCustomProviderRequestBodyForProtocol(provider, provider.protocol, req);
}

function channelEventToAdapterEvent(message: CustomProviderChannelEvent): AdapterEvent {
  switch (message.event) {
    case 'textDelta':
      return { type: 'text_delta', text: message.data.text };
    case 'thinkingDelta':
      return { type: 'thinking_delta', thinking: message.data.thinking };
    case 'toolUseStart':
      return { type: 'tool_use_start', id: message.data.id, name: message.data.name };
    case 'toolUseDelta':
      return {
        type: 'tool_use_delta',
        id: message.data.id,
        input_delta: message.data.inputDelta,
      };
    case 'toolUseEnd':
      return { type: 'tool_use_end', id: message.data.id, input: message.data.input };
    case 'usage':
      return { type: 'usage', usage: message.data.usage };
    case 'done':
      return { type: 'done', stopReason: message.data.stopReason };
    case 'error':
      return { type: 'error', error: new Error(message.data.message) };
  }
}

function errorFromUnknown(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(String(err));
}

async function cancelCustomProviderStream(requestId: string): Promise<void> {
  await invoke('cancel_custom_provider_stream', { requestId }).catch(() => undefined);
}

async function* streamViaTauri(
  input: CustomProviderInvokeInput,
  signal: AbortSignal,
): AsyncIterable<AdapterEvent> {
  const queue: CustomProviderChannelEvent[] = [];
  let done = false;
  let invokeError: unknown = null;
  let wake: (() => void) | null = null;
  const notify = () => {
    wake?.();
    wake = null;
  };

  const onEvent = new Channel<CustomProviderChannelEvent>();
  onEvent.onmessage = (message) => {
    queue.push(message);
    if (message.event === 'done' || message.event === 'error') done = true;
    notify();
  };

  const abort = () => {
    done = true;
    void cancelCustomProviderStream(input.requestId);
    notify();
  };
  signal.addEventListener('abort', abort, { once: true });

  const invokePromise = invoke<void>('stream_custom_provider', {
    input,
    onEvent,
  }).catch((err: unknown) => {
    invokeError = err;
    done = true;
    notify();
  });

  try {
    while (!done || queue.length > 0) {
      if (signal.aborted && queue.length === 0) break;
      const message = queue.shift();
      if (!message) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      yield channelEventToAdapterEvent(message);
    }

    await invokePromise;
    if (invokeError && !signal.aborted) {
      yield { type: 'error', error: errorFromUnknown(invokeError) };
    }
  } finally {
    signal.removeEventListener('abort', abort);
    if (!done && !signal.aborted) {
      void cancelCustomProviderStream(input.requestId);
    }
  }
}

function resolveBrowserChatEndpoint(
  protocol: CustomProviderProtocol,
  baseUrl: string,
): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  const lower = base.toLowerCase();
  if (protocol === 'anthropic-compatible') {
    if (lower.endsWith('/messages')) return base;
    if (lower.endsWith('/models')) return `${base.slice(0, -'/models'.length)}/messages`;
    if (lower.endsWith('/v1')) return `${base}/messages`;
    return `${base}/v1/messages`;
  }
  if (lower.endsWith('/chat/completions')) return base;
  if (lower.endsWith('/models')) return `${base.slice(0, -'/models'.length)}/chat/completions`;
  try {
    const parsed = new URL(base);
    if (parsed.pathname.replace(/^\/+|\/+$/g, '').length === 0) {
      return `${base}/v1/chat/completions`;
    }
  } catch {
    // ignore malformed URL
  }
  return `${base}/chat/completions`;
}

function parseAnthropicSseBlockForBrowser(
  raw: string,
  indexToToolId: Map<number, string>,
  toolInputAcc: Map<string, string>,
): AdapterEvent[] {
  const dataLines = raw
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart());
  if (dataLines.length === 0) return [];
  const data = dataLines.join('\n');
  if (!data || data === '[DONE]') return [];
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(data) as Record<string, unknown>;
  } catch {
    return [];
  }
  const type = typeof payload.type === 'string' ? payload.type : '';
  if (type === 'content_block_start') {
    const block = (payload.content_block ?? {}) as Record<string, unknown>;
    if (block.type === 'text' && typeof block.text === 'string' && block.text) {
      return [{ type: 'text_delta', text: block.text }];
    }
    if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
      return [{ type: 'thinking_delta', thinking: block.thinking }];
    }
    if (
      block.type === 'tool_use' &&
      typeof block.id === 'string' &&
      typeof block.name === 'string'
    ) {
      if (typeof payload.index === 'number') {
        indexToToolId.set(payload.index, block.id);
        toolInputAcc.set(block.id, '');
      }
      return [{ type: 'tool_use_start', id: block.id, name: block.name }];
    }
    return [];
  }
  if (type === 'content_block_delta') {
    const delta = (payload.delta ?? {}) as Record<string, unknown>;
    if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
      return [{ type: 'text_delta', text: delta.text }];
    }
    if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
      return [{ type: 'thinking_delta', thinking: delta.thinking }];
    }
    if (delta.type === 'input_json_delta' && typeof payload.index === 'number') {
      const id = indexToToolId.get(payload.index);
      const partial = typeof delta.partial_json === 'string' ? delta.partial_json : '';
      if (id) {
        toolInputAcc.set(id, (toolInputAcc.get(id) ?? '') + partial);
        return [{ type: 'tool_use_delta', id, input_delta: partial }];
      }
    }
    return [];
  }
  if (type === 'content_block_stop' && typeof payload.index === 'number') {
    const id = indexToToolId.get(payload.index);
    if (!id) return [];
    indexToToolId.delete(payload.index);
    const rawJson = toolInputAcc.get(id) ?? '';
    toolInputAcc.delete(id);
    let parsed: unknown = {};
    if (rawJson) {
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        parsed = { __raw: rawJson };
      }
    }
    return [{ type: 'tool_use_end', id, input: parsed }];
  }
  if (type === 'message_delta') {
    const events: AdapterEvent[] = [];
    if (payload.usage && typeof payload.usage === 'object') {
      const u = payload.usage as Record<string, unknown>;
      events.push({
        type: 'usage',
        usage: {
          input_tokens: typeof u.input_tokens === 'number' ? u.input_tokens : 0,
          output_tokens: typeof u.output_tokens === 'number' ? u.output_tokens : 0,
        },
      });
    }
    const delta = (payload.delta ?? {}) as Record<string, unknown>;
    if (typeof delta.stop_reason === 'string') {
      events.push({ type: 'done', stopReason: delta.stop_reason });
    }
    return events;
  }
  if (type === 'message_stop') {
    return [{ type: 'done', stopReason: null }];
  }
  return [];
}

function parseNonStreamJsonForBrowser(
  protocol: CustomProviderProtocol,
  data: Record<string, unknown>,
): AdapterEvent[] {
  const events: AdapterEvent[] = [];
  if (protocol === 'openai-compatible' && Array.isArray(data.choices)) {
    const choice = (data.choices[0] ?? {}) as Record<string, unknown>;
    const msg = (choice.message ?? {}) as Record<string, unknown>;
    const reasoning = msg.reasoning_content ?? msg.reasoning ?? msg.thinking;
    if (typeof reasoning === 'string' && reasoning) {
      events.push({ type: 'thinking_delta', thinking: reasoning });
    }
    if (typeof msg.content === 'string' && msg.content) {
      events.push({ type: 'text_delta', text: msg.content });
    }
    if (Array.isArray(msg.tool_calls)) {
      for (let i = 0; i < msg.tool_calls.length; i += 1) {
        const tc = msg.tool_calls[i] as Record<string, unknown>;
        const id = typeof tc.id === 'string' ? tc.id : `custom_tool_${i}`;
        const fn = (tc.function ?? {}) as Record<string, unknown>;
        const name = typeof fn.name === 'string' ? fn.name : 'unknown_tool';
        const argsRaw = typeof fn.arguments === 'string' ? fn.arguments : '';
        let parsed: unknown = {};
        if (argsRaw) {
          try {
            parsed = JSON.parse(argsRaw);
          } catch {
            parsed = { __raw: argsRaw };
          }
        }
        events.push({ type: 'tool_use_start', id, name });
        events.push({ type: 'tool_use_end', id, input: parsed });
      }
    }
    if (data.usage && typeof data.usage === 'object') {
      const u = data.usage as Record<string, unknown>;
      const compDetails = (u.completion_tokens_details ?? {}) as Record<string, unknown>;
      const promptDetails = (u.prompt_tokens_details ?? {}) as Record<string, unknown>;
      events.push({
        type: 'usage',
        usage: {
          input_tokens: typeof u.prompt_tokens === 'number' ? u.prompt_tokens : 0,
          output_tokens: typeof u.completion_tokens === 'number' ? u.completion_tokens : 0,
          reasoning_tokens:
            typeof compDetails.reasoning_tokens === 'number'
              ? compDetails.reasoning_tokens
              : undefined,
          cache_read_input_tokens:
            typeof u.cache_read_input_tokens === 'number'
              ? u.cache_read_input_tokens
              : typeof promptDetails.cached_tokens === 'number'
                ? promptDetails.cached_tokens
                : undefined,
        },
      });
    }
    events.push({
      type: 'done',
      stopReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : null,
    });
    return events;
  }

  if (Array.isArray(data.content)) {
    for (let i = 0; i < data.content.length; i += 1) {
      const block = data.content[i] as Record<string, unknown>;
      if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
        events.push({ type: 'thinking_delta', thinking: block.thinking });
      } else if (block.type === 'text' && typeof block.text === 'string' && block.text) {
        events.push({ type: 'text_delta', text: block.text });
      } else if (block.type === 'tool_use') {
        const id = typeof block.id === 'string' ? block.id : `custom_tool_${i}`;
        const name = typeof block.name === 'string' ? block.name : 'unknown_tool';
        events.push({ type: 'tool_use_start', id, name });
        events.push({ type: 'tool_use_end', id, input: block.input ?? {} });
      }
    }
  }
  if (data.usage && typeof data.usage === 'object') {
    const u = data.usage as Record<string, unknown>;
    events.push({
      type: 'usage',
      usage: {
        input_tokens: typeof u.input_tokens === 'number' ? u.input_tokens : 0,
        output_tokens: typeof u.output_tokens === 'number' ? u.output_tokens : 0,
      },
    });
  }
  events.push({
    type: 'done',
    stopReason: typeof data.stop_reason === 'string' ? data.stop_reason : null,
  });
  return events;
}

async function* streamViaBrowserFetch(
  input: CustomProviderInvokeInput,
  signal: AbortSignal,
): AsyncIterable<AdapterEvent> {
  const url = resolveBrowserChatEndpoint(input.protocol, input.baseUrl);
  const isAnthropic = input.protocol === 'anthropic-compatible';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(isAnthropic
      ? { 'x-api-key': input.apiKey.trim(), 'anthropic-version': '2023-06-01' }
      : { Authorization: `Bearer ${input.apiKey.trim()}`, 'x-api-key': input.apiKey.trim() }),
  };

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(input.body),
      signal,
    });
  } catch (err) {
    if (!signal.aborted) {
      yield { type: 'error', error: errorFromUnknown(err) };
    }
    return;
  }

  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    yield {
      type: 'error',
      error: new Error(`Custom provider HTTP ${resp.status} (${url}): ${text.slice(0, 300)}`),
    };
    return;
  }

  const contentType = (resp.headers.get('content-type') ?? '').toLowerCase();
  if (input.streamMode === 'non-stream' || contentType.includes('application/json') || !resp.body) {
    const json = (await resp.json()) as Record<string, unknown>;
    for (const ev of parseNonStreamJsonForBrowser(input.protocol, json)) {
      yield ev;
    }
    return;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  const toolAcc = new Map<number, ToolAccEntry>();
  const anthropicIndexMap = new Map<number, string>();
  const anthropicAcc = new Map<string, string>();
  let pendingStopReason: string | null = null;
  let emittedDone = false;

  try {
    while (true) {
      if (signal.aborted) return;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let sep: number;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const events = isAnthropic
          ? parseAnthropicSseBlockForBrowser(block, anthropicIndexMap, anthropicAcc)
          : parseSSEEvent(block, toolAcc);
        for (const ev of events) {
          if (!isAnthropic && ev.type === 'done') {
            if (ev.stopReason !== null) pendingStopReason = ev.stopReason;
            continue;
          }
          if (ev.type === 'done') emittedDone = true;
          yield ev;
        }
        if (!isAnthropic && block.split('\n').some((l) => l.trim() === 'data: [DONE]')) {
          emittedDone = true;
          yield { type: 'done', stopReason: pendingStopReason };
          return;
        }
      }
    }
    if (buffer.trim()) {
      const events = isAnthropic
        ? parseAnthropicSseBlockForBrowser(buffer, anthropicIndexMap, anthropicAcc)
        : parseSSEEvent(buffer, toolAcc);
      for (const ev of events) {
        if (!isAnthropic && ev.type === 'done') {
          if (ev.stopReason !== null) pendingStopReason = ev.stopReason;
          continue;
        }
        if (ev.type === 'done') emittedDone = true;
        yield ev;
      }
    }
    if (!emittedDone) {
      yield { type: 'done', stopReason: pendingStopReason };
    }
  } catch (err) {
    if (!signal.aborted) {
      yield { type: 'error', error: errorFromUnknown(err) };
    }
  } finally {
    reader.releaseLock();
  }
}

export class CustomProviderAdapter implements ProviderAdapter {
  readonly id: CustomProvider['id'];
  readonly baseUrl: string;
  readonly capabilities: { thinking: boolean; tools: boolean; system: boolean };
  private readonly provider: CustomProvider;

  constructor(provider: CustomProvider) {
    this.provider = provider;
    this.id = provider.id;
    this.baseUrl = provider.baseUrl;
    this.capabilities = {
      thinking: provider.supportsThinking,
      tools: provider.supportsTools,
      system: true,
    };
  }

  validateKey(key: string): { ok: true } | { ok: false; reason: string } {
    if (!key.trim()) return { ok: false, reason: 'API Key 不能为空' };
    return { ok: true };
  }

  previewKey(key: string): string {
    if (key.length < 4) return '…';
    return `…${key.slice(-4)}`;
  }

  stream(req: AdapterRequest, apiKey: string, signal: AbortSignal): AsyncIterable<AdapterEvent> {
    if (!apiKey) throw new Error(`缺少 ${this.provider.name} API Key`);
    const fallbackProtocol =
      this.provider.streamMode === 'auto'
        ? alternateProtocol(this.provider.protocol)
        : undefined;
    const invokeInput: CustomProviderInvokeInput = {
      requestId: makeRequestId(),
      protocol: this.provider.protocol,
      streamMode: this.provider.streamMode,
      fallbackProtocol,
      baseUrl: this.provider.baseUrl,
      apiKey,
      body: buildCustomProviderRequestBody(this.provider, req),
      fallbackBody: fallbackProtocol
        ? buildCustomProviderRequestBodyForProtocol(
            this.provider,
            fallbackProtocol,
            req,
          )
        : undefined,
    };
    if (shouldUseBrowserFallback()) {
      return streamViaBrowserFetch(invokeInput, signal);
    }
    return streamViaTauri(invokeInput, signal);
  }
}
