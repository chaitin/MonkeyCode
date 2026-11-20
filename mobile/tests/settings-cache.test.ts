jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  accountArchiveBytes,
  accountArchiveUsage,
  recalculateAccountArchiveSize,
  loadChat,
  saveChat,
  saveSessions,
  clearScope,
  clearAccountArchives,
} from '../src/store/archive';
test('cache cleaning spans current account devices and leaves other accounts and preferences intact', async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem('archive.chat.https://a#u#device1.task', '中文');
  await AsyncStorage.setItem('archive.chat.https://a#u#device2.task', 'body');
  await AsyncStorage.setItem('archive.chat.https://b#u#device1.task', 'other');
  await AsyncStorage.setItem(
    'archive.chat.https://a#u2#device1.task',
    'other user',
  );
  await AsyncStorage.setItem('ui.customAccent', '#123456');
  // 未计量的旧归档不因打开设置而被读回。
  expect(await accountArchiveUsage('https://a', 'u')).toEqual({
    bytes: 0,
    partial: true,
  });
  await recalculateAccountArchiveSize('https://a', 'u');
  expect(await accountArchiveUsage('https://a', 'u')).toEqual({
    bytes: 10,
    partial: false,
  });
  expect(await accountArchiveUsage('https://b', 'u')).toEqual({
    bytes: 0,
    partial: true,
  });
  await clearAccountArchives('https://a', 'u');
  expect(await accountArchiveBytes('https://a', 'u')).toBe(0);
  expect(
    await AsyncStorage.getItem('archive.chat.https://b#u#device1.task'),
  ).toBe('other');
  expect(
    await AsyncStorage.getItem('archive.chat.https://a#u2#device1.task'),
  ).toBe('other user');
  expect(await AsyncStorage.getItem('ui.customAccent')).toBe('#123456');
});

test('覆盖已有会话时总量反映新快照，不读旧正文；清理设备同步移除计量', async () => {
  await AsyncStorage.clear();
  const scope = 'https://a#u#d';
  await saveSessions(scope, []);
  await saveChat(scope, 's', [], {});
  const read = jest.spyOn(AsyncStorage, 'getItem');
  try {
    await saveChat(
      scope,
      's',
      [],
      {},
      { newerCursor: '中文😀', olderCursor: null },
    );
    expect(read).not.toHaveBeenCalledWith('archive.chat.' + scope + '.s');
    const keys = (await AsyncStorage.getAllKeys()).filter(
      k => !k.startsWith('archive.size.'),
    );
    const raw = await AsyncStorage.getMany(keys);
    expect(await accountArchiveUsage('https://a', 'u')).toEqual({
      bytes: Object.values(raw).reduce(
        (n, v) => n + Buffer.byteLength(v ?? ''),
        0,
      ),
      partial: false,
    });
    await clearScope(scope);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  } finally {
    read.mockRestore();
  }
});

test('设置只读计量键；旧对话在正常打开后按原始 UTF-8 大小补记', async () => {
  await AsyncStorage.clear();
  const scope = 'https://a#u#machine',
    key = 'archive.chat.' + scope + '.task';
  const raw = JSON.stringify({
    version: 2,
    savedAt: 23,
    data: { messages: [], toolCalls: {}, sample: '中😀'.repeat(24000) },
  });
  await AsyncStorage.setItem(key, raw);
  const reads = jest.spyOn(AsyncStorage, 'getMany');
  try {
    expect(await accountArchiveUsage('https://a', 'u')).toEqual({
      bytes: 0,
      partial: true,
    });
    expect(reads.mock.calls.flatMap(call => call[0])).not.toContain(key);
    await loadChat(scope, 'task');
    // 同一作用域的下一次正常读取排在异步补记之后。
    await loadChat(scope, 'task');
    expect(await accountArchiveUsage('https://a', 'u')).toEqual({
      bytes: Buffer.byteLength(raw),
      partial: false,
    });
    await clearAccountArchives('https://a', 'u');
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  } finally {
    reads.mockRestore();
  }
});
