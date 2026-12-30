import { describe, expect, it } from 'vitest';

import {
  PROVIDER_SHARE_PREFIX,
  decodeProviderShareCode,
  encodeProviderShareCode,
  isProviderShareCode,
  type SharedProviderTemplate,
} from '@/lib/provider-share';
import type { CustomProvider } from '@/stores/customProviders';

function encodeRawObject(payload: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  const b64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return `${PROVIDER_SHARE_PREFIX}${b64}`;
}

describe('provider-share keyless relay template codec', () => {
  const baseTemplate: SharedProviderTemplate = {
    name: '硅基流动中转站 🚀',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    streamMode: 'stream',
    modelIds: ['deepseek-ai/DeepSeek-R1', 'Qwen/Qwen2.5-72B-Instruct'],
    selectedModelId: 'deepseek-ai/DeepSeek-R1',
    supportsThinking: true,
    supportsTools: true,
  };

  it('无损往返编解码包含中文与表情的服务商模板，且前缀为 claw-provider://v1/', () => {
    const code = encodeProviderShareCode(baseTemplate);
    expect(code.startsWith(PROVIDER_SHARE_PREFIX)).toBe(true);
    expect(isProviderShareCode(code)).toBe(true);
    expect(code.slice(PROVIDER_SHARE_PREFIX.length)).not.toMatch(/[+/=]/);

    const decoded = decodeProviderShareCode(`  ${code}  `);
    expect(decoded).toEqual(baseTemplate);
  });

  it('物理隔离所有敏感字段，绝不编码 apiKey / secret / token / id / headers', () => {
    const dirtyProvider = {
      id: 'custom:internal-uuid-999',
      ...baseTemplate,
      baseUrl: 'https://relay.example.com/v1///',
      enabled: true,
      createdAt: 1700000000,
      updatedAt: 1700000100,
      apiKey: 'sk-super-secret-live-key-99999',
      secret: 'top-secret-password',
      token: 'bearer-tok-12345',
      headers: { Authorization: 'Bearer sk-leak' },
    } as CustomProvider & Record<string, unknown>;

    const code = encodeProviderShareCode(dirtyProvider);
    const payloadStr = new TextDecoder().decode(
      Uint8Array.from(
        atob(
          code
            .slice(PROVIDER_SHARE_PREFIX.length)
            .replace(/-/g, '+')
            .replace(/_/g, '/'),
        ),
        (c) => c.charCodeAt(0),
      ),
    );

    expect(payloadStr).not.toContain('sk-super-secret');
    expect(payloadStr).not.toContain('top-secret-password');
    expect(payloadStr).not.toContain('bearer-tok');
    expect(payloadStr).not.toContain('internal-uuid-999');
    expect(payloadStr).not.toContain('apiKey');
    expect(payloadStr).not.toContain('Authorization');

    const decoded = decodeProviderShareCode(code);
    expect(Object.keys(decoded).sort()).toEqual([
      'baseUrl',
      'modelIds',
      'name',
      'protocol',
      'selectedModelId',
      'streamMode',
      'supportsThinking',
      'supportsTools',
    ]);
    expect(decoded.baseUrl).toBe('https://relay.example.com/v1');
  });

  it('解码时剥离外部注入的未知字段与敏感字段', () => {
    const maliciousCode = encodeRawObject({
      ...baseTemplate,
      apiKey: 'sk-injected-secret',
      admin: true,
      extra: { evil: 1 },
    });

    const decoded = decodeProviderShareCode(maliciousCode) as unknown as Record<
      string,
      unknown
    >;
    expect(decoded.apiKey).toBeUndefined();
    expect(decoded.admin).toBeUndefined();
    expect(decoded.extra).toBeUndefined();
    expect(decoded.name).toBe(baseTemplate.name);
  });

  it('允许本机 localhost / 127.0.0.1 HTTP 地址，拒绝公网非 HTTPS、javascript: 与带凭据 URL', () => {
    const localCode = encodeProviderShareCode({
      ...baseTemplate,
      name: 'Ollama 本机',
      baseUrl: 'http://127.0.0.1:11434/v1',
    });
    expect(decodeProviderShareCode(localCode).baseUrl).toBe(
      'http://127.0.0.1:11434/v1',
    );

    const localhostCode = encodeProviderShareCode({
      ...baseTemplate,
      name: 'Localhost 网关',
      baseUrl: 'http://localhost:8080/v1',
    });
    expect(decodeProviderShareCode(localhostCode).baseUrl).toBe(
      'http://localhost:8080/v1',
    );

    expect(() =>
      decodeProviderShareCode(
        encodeRawObject({ ...baseTemplate, baseUrl: 'http://evil.example.com/v1' }),
      ),
    ).toThrow(/不安全|https/);

    expect(() =>
      decodeProviderShareCode(
        encodeRawObject({ ...baseTemplate, baseUrl: 'javascript:alert(1)' }),
      ),
    ).toThrow(/不安全|https/);

    expect(() =>
      decodeProviderShareCode(
        encodeRawObject({
          ...baseTemplate,
          baseUrl: 'https://user:secret@relay.example.com/v1',
        }),
      ),
    ).toThrow(/凭据/);
  });

  it('对空输入、错误前缀、损坏 Base64、非法协议、空名称或空模型列表抛出清晰中文错误', () => {
    expect(() => decodeProviderShareCode('   ')).toThrow('请先粘贴服务商分享码');
    expect(() => decodeProviderShareCode('https://example.com')).toThrow(
      /必须以 claw-provider:\/\/v1\/ 开头/,
    );
    expect(() => decodeProviderShareCode(`${PROVIDER_SHARE_PREFIX}!!!invalid!!!`)).toThrow(
      /损坏|非法字符/,
    );
    expect(() => decodeProviderShareCode(`${PROVIDER_SHARE_PREFIX}bm90LWpzb24`)).toThrow(
      /JSON 结构已损坏/,
    );
    expect(() =>
      decodeProviderShareCode(encodeRawObject({ ...baseTemplate, name: '   ' })),
    ).toThrow(/服务商名称/);
    expect(() =>
      decodeProviderShareCode(encodeRawObject({ ...baseTemplate, protocol: 'grpc' })),
    ).toThrow(/接口协议不受支持/);
    expect(() =>
      decodeProviderShareCode(encodeRawObject({ ...baseTemplate, modelIds: [] })),
    ).toThrow(/模型 ID/);
    expect(() =>
      decodeProviderShareCode(
        encodeRawObject({ ...baseTemplate, streamMode: 'invalid-mode' }),
      ),
    ).toThrow(/流式模式无效/);
  });
});
