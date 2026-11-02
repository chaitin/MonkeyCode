/**
 * [INPUT]: 依赖 src/lib/encoding 与 Node crypto（仅作对拍基准）。
 * [OUTPUT]: 验证 base64url、SHA-256、UTF-8、随机源的边界与正确性。
 * [POS]: 纯函数层回归；这些函数错了 PKCE 会静默失败。
 * [PROTOCOL]: SHA-256 遵循 RFC 6234，base64url 为 RFC 4648 §5 无填充形式。
 */

import { createHash, randomBytes as nodeRandomBytes } from 'node:crypto';
import {
  base64UrlDecode,
  base64UrlEncode,
  hasSecureRandom,
  randomBytes,
  sha256,
  utf8,
} from '../src/lib/encoding';

const digest = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');

describe('base64UrlEncode', () => {
  it('与 Node 的 base64url 逐字节一致（0–100 字节）', () => {
    for (let length = 0; length <= 100; length++) {
      const input = new Uint8Array(nodeRandomBytes(length));
      expect(base64UrlEncode(input)).toBe(
        Buffer.from(input).toString('base64url'),
      );
    }
  });

  it('输出不含填充与 +/', () => {
    for (let length = 0; length < 40; length++) {
      const encoded = base64UrlEncode(new Uint8Array(nodeRandomBytes(length)));
      expect(encoded).not.toContain('=');
      expect(encoded).not.toContain('+');
      expect(encoded).not.toContain('/');
      expect(encoded).toMatch(/^[A-Za-z0-9_-]*$/);
    }
  });

  it('编码已知字节', () => {
    expect(base64UrlEncode(new Uint8Array([0xff]))).toBe('_w');
    expect(base64UrlEncode(new Uint8Array([0x00]))).toBe('AA');
    expect(base64UrlEncode(new Uint8Array([]))).toBe('');
  });
});

describe('base64UrlDecode', () => {
  it('能还原编码结果', () => {
    for (let length = 0; length <= 64; length++) {
      const input = new Uint8Array(nodeRandomBytes(length));
      expect(Array.from(base64UrlDecode(base64UrlEncode(input)))).toEqual(
        Array.from(input),
      );
    }
  });

  it('拒绝非法字符', () => {
    expect(() => base64UrlDecode('ab+d')).toThrow('invalid_base64url');
    expect(() => base64UrlDecode('ab/c')).toThrow('invalid_base64url');
    expect(() => base64UrlDecode('ab=c')).toThrow('invalid_base64url');
  });

  it('拒绝长度 %4 === 1 的输入', () => {
    expect(() => base64UrlDecode('a')).toThrow('invalid_base64url');
    expect(() => base64UrlDecode('abcde')).toThrow('invalid_base64url');
  });
});

describe('sha256', () => {
  it('匹配 RFC 标准向量', () => {
    expect(toHex(sha256(utf8('')))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(toHex(sha256(utf8('abc')))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  // 补位边界：>= 56 字节时块数必须进一
  it.each([0, 1, 55, 56, 57, 63, 64, 65, 127, 128, 129, 1000])(
    '在 %i 字节输入上与 Node 一致',
    length => {
      const input = 'a'.repeat(length);
      expect(toHex(sha256(utf8(input)))).toBe(digest(input));
    },
  );

  it('处理多字节字符', () => {
    for (const value of ['中文测试', '🚀'.repeat(10), 'a中b文🚀c']) {
      expect(toHex(sha256(utf8(value)))).toBe(digest(value));
    }
  });

  it('大输入（64 KiB）正确', () => {
    const input = 'x'.repeat(64 * 1024);
    expect(toHex(sha256(utf8(input)))).toBe(digest(input));
  });

  it('总是返回 32 字节', () => {
    for (let length = 0; length < 130; length++) {
      expect(sha256(new Uint8Array(length)).length).toBe(32);
    }
  });
});

describe('utf8', () => {
  it('与 Buffer 编码一致', () => {
    for (const value of ['', 'abc', '中文', '🚀', 'a中b🚀', '\u0000\u007f']) {
      expect(Array.from(utf8(value))).toEqual(Array.from(Buffer.from(value)));
    }
  });
});

describe('randomBytes', () => {
  it('返回指定长度', () => {
    for (const length of [1, 16, 32, 48, 64]) {
      expect(randomBytes(length).length).toBe(length);
    }
  });

  it('两次调用结果不同', () => {
    expect(Array.from(randomBytes(32))).not.toEqual(
      Array.from(randomBytes(32)),
    );
  });

  it('没有安全随机源时抛错，不静默降级', () => {
    const saved = (globalThis as { crypto?: unknown }).crypto;
    delete (globalThis as { crypto?: unknown }).crypto;
    try {
      expect(hasSecureRandom()).toBe(false);
      expect(() => randomBytes(32)).toThrow('secure_random_unavailable');
    } finally {
      (globalThis as { crypto?: unknown }).crypto = saved;
    }
  });
});

describe('PKCE 组合', () => {
  // RFC 7636 附录 B 的示例
  it('S256 challenge 与 RFC 7636 示例一致', () => {
    const verifier =
      'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const expected = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    expect(base64UrlEncode(sha256(utf8(verifier)))).toBe(expected);
  });

  it('43 字符 verifier 产生的 challenge 也是 43 字符', () => {
    const verifier = base64UrlEncode(randomBytes(32));
    expect(verifier).toHaveLength(43);
    expect(base64UrlEncode(sha256(utf8(verifier)))).toHaveLength(43);
  });
});
