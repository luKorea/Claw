/**
 * 流式 `<think>...</think>` 思考标签解析状态机 (Claw 2.0)
 *
 * 用于处理 DeepSeek-R1 / QwQ / Qwen3 / Ollama / LM Studio / 第三方中转站
 * 将 `<think>...</think>` 内联混入 `delta.content` 输出的场景：
 * - 正确处理跨 chunk 边界拆分（如 `<th` + `ink>`、`</th` + `ink>`）
 * - 支持不区分大小写的 `<think>` / `</think>` 标签
 * - 结束时通过 `flush()` 输出剩余缓冲，不丢失尾部字符
 */

export interface ThinkTagChunk {
  type: 'text' | 'thinking';
  text: string;
}

const OPEN_TAG = '<think>';
const CLOSE_TAG = '</think>';

function findPartialTagTailLength(buffer: string, tag: string): number {
  const lower = buffer.toLowerCase();
  const maxCheck = Math.min(lower.length, tag.length - 1);
  for (let len = maxCheck; len >= 1; len -= 1) {
    if (lower.endsWith(tag.slice(0, len))) {
      return len;
    }
  }
  return 0;
}

function appendChunk(out: ThinkTagChunk[], type: 'text' | 'thinking', text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === type) {
    last.text += text;
  } else {
    out.push({ type, text });
  }
}

/**
 * 增量式 `<think>...</think>` 拆分状态机。
 * 每次 `push(chunk)` 返回可立即派发的 `text` / `thinking` 片段；流结束调用 `flush()` 清空尾部缓冲。
 */
export class ThinkTagStreamSplitter {
  private inThink = false;
  private buffer = '';

  push(chunk: string): ThinkTagChunk[] {
    if (!chunk) return [];
    this.buffer += chunk;
    const out: ThinkTagChunk[] = [];

    while (this.buffer.length > 0) {
      const targetTag = this.inThink ? CLOSE_TAG : OPEN_TAG;
      const lower = this.buffer.toLowerCase();
      const idx = lower.indexOf(targetTag);

      if (idx !== -1) {
        if (idx > 0) {
          appendChunk(out, this.inThink ? 'thinking' : 'text', this.buffer.slice(0, idx));
        }
        this.buffer = this.buffer.slice(idx + targetTag.length);
        this.inThink = !this.inThink;
        continue;
      }

      const partialLen = findPartialTagTailLength(this.buffer, targetTag);
      const safeEnd = this.buffer.length - partialLen;
      if (safeEnd > 0) {
        appendChunk(out, this.inThink ? 'thinking' : 'text', this.buffer.slice(0, safeEnd));
        this.buffer = this.buffer.slice(safeEnd);
      }
      break;
    }

    return out;
  }

  flush(): ThinkTagChunk[] {
    if (!this.buffer) return [];
    const rest = this.buffer;
    this.buffer = '';
    return [{ type: this.inThink ? 'thinking' : 'text', text: rest }];
  }

  reset(): void {
    this.inThink = false;
    this.buffer = '';
  }
}

/**
 * 纯函数：将完整文本中的 `<think>...</think>` 内联标签拆分为 `{ thinking, text }`。
 * - 若文本不含 `<think>` 标签，原样返回 `{ thinking: '', text: rawText }`；
 * - 若包含多段 `<think>...</think>`，按顺序拼接思考内容并清理首尾多余空白。
 */
export function splitInlineThinkTags(rawText: string): { thinking: string; text: string } {
  if (!rawText || !/<think>/i.test(rawText)) {
    return { thinking: '', text: rawText };
  }

  const splitter = new ThinkTagStreamSplitter();
  const chunks = [...splitter.push(rawText), ...splitter.flush()];

  const thinkingParts: string[] = [];
  const textParts: string[] = [];

  for (const chunk of chunks) {
    if (chunk.type === 'thinking') {
      if (chunk.text.trim()) thinkingParts.push(chunk.text.trim());
    } else {
      textParts.push(chunk.text);
    }
  }

  const thinking = thinkingParts.join('\n\n');
  const text = textParts.join('').replace(/^\s*\n+/, '');
  return { thinking, text };
}
