/**
 * [INPUT]: 依赖 src/lib/id 的 uuid 与随机源。
 * [OUTPUT]: 验证 uuid v4 格式、版本位、变体位与随机性。
 * [POS]: 幂等键生成点回归；格式错了服务端会拒绝整个操作。
 * [PROTOCOL]: RFC 4122 v4。
 */

import { localId, uuidV4 } from '../src/lib/id';

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('uuidV4', () => {
  it('符合 RFC 4122 v4 格式', () => {
    for (let i = 0; i < 50; i++) {
      expect(uuidV4()).toMatch(UUID_V4);
    }
  });

  it('版本位固定为 4，变体位固定为 8/b', () => {
    for (let i = 0; i < 50; i++) {
      const value = uuidV4();
      expect(value[14]).toBe('4');
      expect(['8', '9', 'a', 'b']).toContain(value[19]);
    }
  });

  it('200 次生成无重复', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(uuidV4());
    expect(seen.size).toBe(200);
  });

  it('长度与分段正确', () => {
    const value = uuidV4();
    expect(value).toHaveLength(36);
    expect(value.split('-').map(part => part.length)).toEqual([8, 4, 4, 4, 12]);
    expect(value).toBe(value.toLowerCase());
  });
});

describe('localId', () => {
  it('带默认前缀', () => {
    expect(localId()).toMatch(/^local_[0-9a-f]{16}$/);
  });

  it('可自定义前缀', () => {
    expect(localId('msg')).toMatch(/^msg_[0-9a-f]{16}$/);
  });

  it('不重复', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(localId());
    expect(seen.size).toBe(200);
  });
});
