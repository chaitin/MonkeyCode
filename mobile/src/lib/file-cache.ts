/**
 * [INPUT]: 依赖 lib/encoding 的 utf8 与 sha256。
 * [OUTPUT]: fileCacheKey()：把「账号 + 机器 + 路径 + 大小 + 修改时间」压成一个
 *           定长十六进制串，用作本地缓存文件名。
 * [POS]: 文件缓存的身份定义；原生侧只认这个串，不参与内容拼装。
 * [PROTOCOL]:
 *   1. 五要素缺一不可。缺大小或修改时间时返回 null —— 宁可每次都下载，
 *      也不能拿一个无法判断「是否同一版」的键去复用旧文件：用户改了文件，
 *      界面却还显示上一版，比多耗流量糟糕得多。
 *   2. 键是 sha256 十六进制，只含 [0-9a-f]，可以直接当文件名用，
 *      不需要再净化，也不会因为路径里的分隔符把缓存写到目录之外。
 *   3. 换账号或换设备必然换键：不同人的同名路径不会互相命中。
 */

import { sha256, utf8 } from './encoding';

/** 参与缓存身份判定的字段。 */
export interface FileCacheIdentity {
  /** 账号标识（服务器 + 用户），null 时不缓存 */
  account: string | null;
  machineId: string;
  /** 文件在执行设备上的路径 */
  path: string;
  /** 文件大小（字节）；缺失则不缓存 */
  size?: number;
  /** 文件修改时间（毫秒）；缺失则不缓存 */
  mtimeMs?: number;
}

/** 定长十六进制键；任一必需要素缺失时返回 null。 */
export function fileCacheKey(identity: FileCacheIdentity): string | null {
  const { account, machineId, path, size, mtimeMs } = identity;
  if (!account || !machineId || !path) return null;
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null;
  if (typeof mtimeMs !== 'number' || !Number.isFinite(mtimeMs)) return null;
  /*
    用 \n 分隔并显式带上字段名：路径里可能含分隔符，只靠拼接会让
    （path="a/b", size=1）和（path="a", size=…）这类组合撞在一起。
  */
  const material = [
    `account=${account}`,
    `machine=${machineId}`,
    `path=${path}`,
    `size=${size}`,
    `mtime=${mtimeMs}`,
  ].join('\n');
  return toHex(sha256(utf8(material)));
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 1) {
    out += bytes[index].toString(16).padStart(2, '0');
  }
  return out;
}
