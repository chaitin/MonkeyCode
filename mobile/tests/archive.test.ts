/**
 * [INPUT]: 依赖 src/store/archive 的纯函数与读写接口、AsyncStorage 的 jest 替身。
 * [OUTPUT]: 覆盖缓存写入/读回、容量淘汰、换设备不串、格式版本不匹配时忽略。
 * [POS]: 离线可读的回归；缓存写坏或淘汰出错会让用户看到别人的或空的任务列表。
 * [PROTOCOL]: 键名与上限见 src/store/archive.ts 头部。
 */

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  ARCHIVE_VERSION,
  MAX_CHATS,
  MAX_MESSAGES,
  chatKey,
  clearScope,
  loadChat,
  loadSessions,
  resetArchiveForTests,
  saveChat,
  saveSessions,
  sessionsKey,
  touchIndex,
  trimMessages,
} from '../src/store/archive';
import type { ChatMessage, SessionSummary } from '../src/types';

/**
 * 缓存作用域：服务器 + 用户 + 设备。
 * 这里用一个可读的字符串代表，真实值由 devices.archiveScopeFor 生成。
 */
const MACHINE = 'https://work.chaitin.net#user-1#m-1';

function message(id: string): ChatMessage {
  return { id, role: 'assistant', at: 1, parts: [{ type: 'text', text: id }] };
}

function session(id: string): SessionSummary {
  return {
    sessionId: id,
    title: id,
    cwd: '/repo',
    updatedAt: '2026-10-29T04:00:00Z',
    status: 'idle',
    isDefaultWorkspace: false,
  };
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

afterAll(async () => {
  await resetArchiveForTests(MACHINE);
});

describe('trimMessages', () => {
  it('不超过上限时原样返回', () => {
    const list = [message('a'), message('b')];
    expect(trimMessages(list, 5)).toBe(list);
  });

  it('超过上限时砍掉最早的，保留最后几条', () => {
    const list = [message('a'), message('b'), message('c'), message('d')];
    const kept = trimMessages(list, 2);
    expect(kept.map(item => item.id)).toEqual(['c', 'd']);
  });

  it('默认上限是 MAX_MESSAGES', () => {
    const list = Array.from({ length: MAX_MESSAGES + 10 }, (_, i) => message(`m${i}`));
    expect(trimMessages(list)).toHaveLength(MAX_MESSAGES);
  });
});

describe('touchIndex', () => {
  it('把会话提到最前，去重', () => {
    expect(touchIndex(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c']);
  });

  it('超过上限时丢掉最久没打开的', () => {
    const index = Array.from({ length: MAX_CHATS }, (_, i) => `s${i}`);
    const next = touchIndex(index, 'new');
    expect(next).toHaveLength(MAX_CHATS);
    expect(next[0]).toBe('new');
    expect(next).not.toContain(`s${MAX_CHATS - 1}`);
  });
});

describe('会话列表缓存', () => {
  it('存进去能原样读回', async () => {
    await saveSessions(MACHINE, [session('a'), session('b')]);
    const loaded = await loadSessions(MACHINE);
    expect(loaded?.map(item => item.sessionId)).toEqual(['a', 'b']);
  });

  it('没存过时返回 null', async () => {
    expect(await loadSessions('never-saved')).toBeNull();
  });

  it('形状不完整的条目被过滤，不让列表页崩', async () => {
    await AsyncStorage.setItem(
      sessionsKey(MACHINE),
      JSON.stringify({
        version: ARCHIVE_VERSION,
        savedAt: 1,
        data: [session('ok'), { sessionId: 'bad' }, null],
      }),
    );
    const loaded = await loadSessions(MACHINE);
    expect(loaded?.map(item => item.sessionId)).toEqual(['ok']);
  });

  it('版本号不匹配时忽略（老格式不兼容）', async () => {
    await AsyncStorage.setItem(
      sessionsKey(MACHINE),
      JSON.stringify({ version: 999, savedAt: 1, data: [session('a')] }),
    );
    expect(await loadSessions(MACHINE)).toBeNull();
  });

  it('不同设备互不干扰', async () => {
    await saveSessions('m-1', [session('a')]);
    await saveSessions('m-2', [session('b')]);
    expect((await loadSessions('m-1'))?.[0].sessionId).toBe('a');
    expect((await loadSessions('m-2'))?.[0].sessionId).toBe('b');
  });
});

describe('对话正文缓存', () => {
  it('存进去能原样读回，消息按上限裁剪', async () => {
    const messages = Array.from({ length: MAX_MESSAGES + 5 }, (_, i) => message(`m${i}`));
    await saveChat(MACHINE, 's1', messages, {});
    const loaded = await loadChat(MACHINE, 's1');
    expect(loaded?.messages).toHaveLength(MAX_MESSAGES);
    // 留下的是最后几条
    expect(loaded?.messages[loaded.messages.length - 1].id).toBe(`m${MAX_MESSAGES + 4}`);
  });

  it('工具详情一起缓存', async () => {
    await saveChat(MACHINE, 's1', [message('a')], {
      call1: {
        id: 'call1',
        name: 'bash',
        title: 'Bash',
        kind: 'execute',
        status: 'completed',
      },
    });
    const loaded = await loadChat(MACHINE, 's1');
    expect(loaded?.toolCalls.call1.name).toBe('bash');
  });

  it('超过会话数上限时淘汰最久没打开的，正文一起删', async () => {
    for (let i = 0; i < MAX_CHATS; i += 1) {
      await saveChat(MACHINE, `s${i}`, [message('a')], {});
    }
    // 第一个写进去的 s0 应该被挤掉
    await saveChat(MACHINE, 'newest', [message('a')], {});

    expect(await loadChat(MACHINE, 'newest')).not.toBeNull();
    expect(await loadChat(MACHINE, 's0')).toBeNull();
    expect(await AsyncStorage.getItem(chatKey(MACHINE, 's0'))).toBeNull();
  });

  it('同一个会话反复保存不会重复占位', async () => {
    await saveChat(MACHINE, 's1', [message('a')], {});
    await saveChat(MACHINE, 's1', [message('a'), message('b')], {});
    expect((await loadChat(MACHINE, 's1'))?.messages).toHaveLength(2);
  });

  it('游标一起落盘：下次打开可以只拉增量', async () => {
    await saveChat(MACHINE, 's1', [message('a')], {}, {
      newerCursor: 'forward',
      olderCursor: 'back',
    });
    const loaded = await loadChat(MACHINE, 's1');
    expect(loaded?.newerCursor).toBe('forward');
    expect(loaded?.olderCursor).toBe('back');
  });

  it('没给游标时读回来是 null，而不是缺字段', async () => {
    await saveChat(MACHINE, 's1', [message('a')], {});
    const loaded = await loadChat(MACHINE, 's1');
    expect(loaded?.newerCursor).toBeNull();
    expect(loaded?.olderCursor).toBeNull();
  });

  it('读回时带上落盘时间，调用方据此判断缓存新旧', async () => {
    const before = Date.now();
    await saveChat(MACHINE, 's1', [message('a')], {});
    const loaded = await loadChat(MACHINE, 's1');
    expect(loaded?.savedAt).toBeGreaterThanOrEqual(before);
  });

  it('旧格式（上一版）缓存直接读不出来，不会当成有效内容', async () => {
    await AsyncStorage.setItem(
      chatKey(MACHINE, 's1'),
      JSON.stringify({
        version: ARCHIVE_VERSION - 1,
        savedAt: Date.now(),
        data: { messages: [message('stale')], toolCalls: {} },
      }),
    );
    expect(await loadChat(MACHINE, 's1')).toBeNull();
  });
});

describe('clearScope', () => {
  it('清掉该设备的列表、索引与全部正文', async () => {
    await saveSessions(MACHINE, [session('a')]);
    await saveChat(MACHINE, 's1', [message('a')], {});
    await clearScope(MACHINE);

    expect(await loadSessions(MACHINE)).toBeNull();
    expect(await loadChat(MACHINE, 's1')).toBeNull();
  });

  it('不影响其他设备', async () => {
    await saveSessions('m-2', [session('b')]);
    await clearScope(MACHINE);
    expect(await loadSessions('m-2')).not.toBeNull();
  });
});

describe('作用域隔离', () => {
  const SCOPE_A = 'https://work.chaitin.net#user-a#machine-1';
  const SCOPE_B_SERVER = 'https://other.chaitin.net#user-a#machine-1';
  const SCOPE_B_USER = 'https://work.chaitin.net#user-b#machine-1';
  const SCOPE_B_MACHINE = 'https://work.chaitin.net#user-a#machine-2';

  it('换服务器：同名 deviceId 不会串', async () => {
    await saveSessions(SCOPE_A, [session('a-only')]);
    expect(await loadSessions(SCOPE_B_SERVER)).toBeNull();
    expect((await loadSessions(SCOPE_A))?.[0].sessionId).toBe('a-only');
  });

  it('同一服务器换用户：不会看到上一个人的任务', async () => {
    await saveSessions(SCOPE_A, [session('a-only')]);
    expect(await loadSessions(SCOPE_B_USER)).toBeNull();
  });

  it('换设备：对话正文各自独立', async () => {
    await saveChat(SCOPE_A, 's1', [message('a-msg')], {});
    await saveChat(SCOPE_B_MACHINE, 's1', [message('b-msg')], {});

    expect((await loadChat(SCOPE_A, 's1'))?.messages[0].id).toBe('a-msg');
    expect((await loadChat(SCOPE_B_MACHINE, 's1'))?.messages[0].id).toBe('b-msg');
  });

  it('清一个作用域不影响其他', async () => {
    await saveSessions(SCOPE_A, [session('a')]);
    await saveSessions(SCOPE_B_USER, [session('b')]);
    await clearScope(SCOPE_A);

    expect(await loadSessions(SCOPE_A)).toBeNull();
    expect(await loadSessions(SCOPE_B_USER)).not.toBeNull();
  });
});
