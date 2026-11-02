/**
 * [INPUT]: 依赖 src/lib/encoding 的安全随机源。
 * [OUTPUT]: 提供 uuid v4 字符串与不透明短 id。
 * [POS]: 幂等键与本地临时 id 的生成点；不依赖 Node 的 crypto.randomUUID。
 * [PROTOCOL]: operationId / answerId / interactionVersion 都要求规范 UUID。
 */

import { randomBytes } from './encoding';

/**
 * 生成 RFC 4122 v4 UUID（小写，带连字符）。
 *
 * Hermes 没有 crypto.randomUUID，所以自己拼。
 * 第 7 字节高 4 位固定为 4（version），第 9 字节高 2 位固定为 10（variant）。
 */
export function uuidV4(): string {
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex: string[] = [];
  for (let i = 0; i < 16; i++) {
    hex.push(bytes[i].toString(16).padStart(2, '0'));
  }
  return (
    `${hex.slice(0, 4).join('')}-` +
    `${hex.slice(4, 6).join('')}-` +
    `${hex.slice(6, 8).join('')}-` +
    `${hex.slice(8, 10).join('')}-` +
    `${hex.slice(10, 16).join('')}`
  );
}

/** 本地临时 id（消息占位、列表 key）；不参与协议校验。 */
export function localId(prefix = 'local'): string {
  const bytes = randomBytes(8);
  const tail = Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${tail}`;
}
