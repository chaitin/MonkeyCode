/**
 * [INPUT]: 依赖 Hermes 内置的 Uint8Array 与 TextEncoder。
 * [OUTPUT]: 提供 base64url 编解码、随机字节与 SHA-256（PKCE 用）。
 * [POS]: 纯 JS 密码学小工具；不依赖 Node API，鸿蒙端同样可用。
 * [PROTOCOL]: PKCE 按 RFC 7636 S256 实现。
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const LOOKUP: Record<string, number> = {};
for (let i = 0; i < ALPHABET.length; i++) LOOKUP[ALPHABET[i]] = i;

/** 无填充 base64url 编码。 */
export function base64UrlEncode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += ALPHABET[b0 >> 2];
    out += ALPHABET[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)];
    if (b1 === undefined) break;
    out += ALPHABET[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)];
    if (b2 === undefined) break;
    out += ALPHABET[b2 & 0x3f];
  }
  return out;
}

/** 无填充 base64url 解码；非法字符抛错。 */
export function base64UrlDecode(value: string): Uint8Array {
  if (value.length % 4 === 1) throw new Error('invalid_base64url');
  const out = new Uint8Array(Math.floor((value.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < value.length; i += 4) {
    const n0 = LOOKUP[value[i]];
    const n1 = LOOKUP[value[i + 1]];
    if (n0 === undefined || n1 === undefined) throw new Error('invalid_base64url');
    out[o++] = (n0 << 2) | (n1 >> 4);
    const c2 = value[i + 2];
    if (c2 === undefined) break;
    const n2 = LOOKUP[c2];
    if (n2 === undefined) throw new Error('invalid_base64url');
    out[o++] = ((n1 & 0x0f) << 4) | (n2 >> 2);
    const c3 = value[i + 3];
    if (c3 === undefined) break;
    const n3 = LOOKUP[c3];
    if (n3 === undefined) throw new Error('invalid_base64url');
    out[o++] = ((n2 & 0x03) << 6) | n3;
  }
  return out.subarray(0, o);
}

/**
 * 随机字节。优先用平台提供的 getRandomValues（react-native-get-random-values
 * 会在入口注入）；没有时退回 Math.random 并明确标注不安全 —— 只用于 state 这类
 * 非密码学场景，绝不用于生成 code_verifier。
 */
export function randomBytes(length: number): Uint8Array {
  const cryptoApi = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoApi?.getRandomValues) {
    const out = new Uint8Array(length);
    cryptoApi.getRandomValues(out);
    return out;
  }
  throw new Error('secure_random_unavailable');
}

/** 判断当前环境是否有密码学安全的随机源。 */
export function hasSecureRandom(): boolean {
  const cryptoApi = (globalThis as { crypto?: Crypto }).crypto;
  return Boolean(cryptoApi?.getRandomValues);
}

/* ---------------- SHA-256（RFC 6234），纯 JS 实现 ---------------- */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/** 对字节串做 SHA-256，返回 32 字节摘要。 */
export function sha256(input: Uint8Array): Uint8Array {
  const bitLength = input.length * 8;
  // 补位后总长必须是 64 的整数倍，且至少追加 9 字节（1 字节 0x80 + 8 字节长度）。
  const blocks = Math.ceil((input.length + 9) / 64);
  const withPadding = new Uint8Array(blocks * 64);
  withPadding.set(input);
  withPadding[input.length] = 0x80;
  // 末尾 8 字节写入大端 bit 长度；安全整数范围内的输入足够
  const view = new DataView(withPadding.buffer);
  view.setUint32(withPadding.length - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(withPadding.length - 4, bitLength >>> 0);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);

  for (let offset = 0; offset < withPadding.length; offset += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, H[i]);
  return out;
}

/** UTF-8 编码；Hermes 有 TextEncoder，缺失时用最小实现兜底。 */
export function utf8(value: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value);
  const bytes: number[] = [];
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return new Uint8Array(bytes);
}
