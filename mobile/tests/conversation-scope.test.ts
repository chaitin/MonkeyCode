/**
 * [INPUT]: 依赖 lib/conversation-scope 与 App 的 Route 形状。
 * [OUTPUT]: 作用域身份串与「是否停在对话页」的回归：换设备 / 换账号要能把人带回新对话页。
 * [POS]: App 路由规则的纯函数测试，不挂载整棵树。
 * [PROTOCOL]: 作用域三元组任一变化都必须产生新 key；只有 chat / workspace 属于对话页。
 */

import {
  conversationScopeKey,
  isConversationRoute,
} from '../src/lib/conversation-scope';

const base = {
  serverUrl: 'https://a.example.com',
  userId: 'u1',
  machineId: 'm1',
};

it('换设备、换账号、换服务器都会得到新的作用域', () => {
  const key = conversationScopeKey(base);
  expect(conversationScopeKey({ ...base })).toBe(key);
  expect(conversationScopeKey({ ...base, machineId: 'm2' })).not.toBe(key);
  expect(conversationScopeKey({ ...base, userId: 'u2' })).not.toBe(key);
  expect(conversationScopeKey({ ...base, serverUrl: 'https://b' })).not.toBe(
    key,
  );
});

it('缺值不会和别的组合撞成同一个 key，首尾空白也不影响判定', () => {
  const empty = conversationScopeKey({});
  expect(conversationScopeKey({ machineId: '' })).toBe(empty);
  expect(conversationScopeKey({ serverUrl: ' https://a ' })).not.toBe(
    conversationScopeKey({ serverUrl: 'https://a.example.com' }),
  );
  expect(conversationScopeKey({ serverUrl: ' https://a ' })).toBe(
    conversationScopeKey({ serverUrl: 'https://a' }),
  );
});

it('只有对话正文与工作区算停在对话页', () => {
  expect(isConversationRoute({ name: 'chat' })).toBe(true);
  expect(isConversationRoute({ name: 'workspace' })).toBe(true);
  for (const name of [
    'tasks',
    'newTask',
    'sheet',
    'settings',
    'projects',
  ] as const) {
    expect(isConversationRoute({ name })).toBe(false);
  }
});
