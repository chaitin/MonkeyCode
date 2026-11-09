/**
 * [INPUT]: 依赖 src/acp/frame 与 src/config 的帧上限常量。
 * [OUTPUT]: 验证帧预算在 1 MiB 边界上的行为，以及 UTF-8 多字节计法。
 * [POS]: 传输层回归测试；与真实服务端 FrameLimit 对齐。
 * [PROTOCOL]: 预算形状见 src/acp/frame.ts 头部说明。
 */

import { REMOTE_ACP_FRAME_BYTES } from '../src/config';
import {
  assertFrameSize,
  assertPayloadSize,
  FrameTooLargeError,
  frameBytes,
  payloadBytes,
  REMOTE_REQUEST_TOO_LARGE,
  utf8Bytes,
} from '../src/acp/frame';

/** 构造一段文本参数，让整个帧（含 id、method 等固定开销）正好达到目标字节数。 */
function paramsOfBytes(method: string, target: number): { text: string } {
  const base = frameBytes(method, { text: '' });
  const textLength = target - base;
  if (textLength < 0) throw new Error('target smaller than frame overhead');
  return { text: 'a'.repeat(textLength) };
}

describe('frameBytes', () => {
  it('按 id 最大长度估算预算', () => {
    const strict = JSON.stringify({
      jsonrpc: '2.0',
      id: Number.MAX_SAFE_INTEGER,
      method: 'ping',
    });
    expect(frameBytes('ping')).toBe(strict.length);
  });

  it('params 为 undefined 时不带字段', () => {
    expect(frameBytes('ping')).toBe(frameBytes('ping', undefined));
  });

  it('中文与 emoji 按 UTF-8 字节计', () => {
    // 3 个中文 = 9 字节，1 个 emoji = 4 字节
    expect(utf8Bytes('中文字')).toBe(9);
    expect(utf8Bytes('😀')).toBe(4);
    const cn = frameBytes('echo', { text: '中文字' });
    const ascii = frameBytes('echo', { text: 'aaaaaaa' });
    expect(cn - ascii).toBe(9 - 7);
  });
});

describe('assertFrameSize 边界', () => {
  const method = 'session/prompt';

  it('刚好 1 MiB 通过', () => {
    const params = paramsOfBytes(method, REMOTE_ACP_FRAME_BYTES);
    expect(frameBytes(method, params)).toBe(REMOTE_ACP_FRAME_BYTES);
    expect(() => assertFrameSize(method, params)).not.toThrow();
  });

  it('超出一字节就抛 remote_request_too_large', () => {
    const params = paramsOfBytes(method, REMOTE_ACP_FRAME_BYTES + 1);
    expect(frameBytes(method, params)).toBe(REMOTE_ACP_FRAME_BYTES + 1);
    expect(() => assertFrameSize(method, params)).toThrow(FrameTooLargeError);
    try {
      assertFrameSize(method, params);
      throw new Error('should have thrown');
    } catch (error) {
      expect((error as FrameTooLargeError).code).toBe(REMOTE_REQUEST_TOO_LARGE);
      expect((error as FrameTooLargeError).bytes).toBe(REMOTE_ACP_FRAME_BYTES + 1);
      expect((error as FrameTooLargeError).limit).toBe(REMOTE_ACP_FRAME_BYTES);
    }
  });

  it('多字节字符按字节而不是字符数计', () => {
    // 用中文填充：字符数约为上限的 1/3，但字节数必须仍被判定越界
    const base = frameBytes(method, { text: '' });
    const chars = Math.floor((REMOTE_ACP_FRAME_BYTES - base) / 3) + 1;
    const params = { text: '中'.repeat(chars) };
    expect(params.text.length).toBeLessThan(REMOTE_ACP_FRAME_BYTES);
    expect(frameBytes(method, params)).toBeGreaterThan(REMOTE_ACP_FRAME_BYTES);
    expect(() => assertFrameSize(method, params)).toThrow(FrameTooLargeError);
  });

  it('UTF-8 边界上的中文刚好通过', () => {
    const base = frameBytes(method, { text: '' });
    // 取能被 3 整除的最大字符数，保证正好落回上限内
    const chars = Math.floor((REMOTE_ACP_FRAME_BYTES - base) / 3);
    const params = { text: '中'.repeat(chars) };
    expect(frameBytes(method, params)).toBeLessThanOrEqual(REMOTE_ACP_FRAME_BYTES);
    expect(() => assertFrameSize(method, params)).not.toThrow();
  });
});

describe('assertPayloadSize', () => {
  it('对任意出站帧同样生效', () => {
    const ok = { jsonrpc: '2.0', id: 1, result: { text: 'a'.repeat(100) } };
    expect(() => assertPayloadSize(ok)).not.toThrow();
    const tooBig = { jsonrpc: '2.0', id: 1, result: { text: 'a'.repeat(REMOTE_ACP_FRAME_BYTES) } };
    expect(() => assertPayloadSize(tooBig)).toThrow(FrameTooLargeError);
    expect(payloadBytes(ok)).toBe(JSON.stringify(ok).length);
  });
});
