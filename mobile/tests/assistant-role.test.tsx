/**
 * [INPUT]: 依赖 store/role 的读写与 AssistantMessage 的渲染。
 * [OUTPUT]: 覆盖角色键构造、归一（截断/空白）、按账号隔离、默认回落与名行渲染。
 * [POS]: 助手角色的回归；它只影响名行，不该动消息正文或时间戳。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

import AssistantMessage from '../src/components/AssistantMessage';
import { SettingsScope } from '../src/ui/settings/controls';
import {
  DEFAULT_ROLE_NAME,
  NICKNAME_MAX,
  bindAssistantRole,
  currentAssistantRole,
  normalizeRole,
  resetAssistantRoleForTests,
  roleDisplayName,
  roleKey,
  saveAssistantRole,
} from '../src/store/role';
import type { ChatMessage } from '../src/types';

/** 等一轮微任务，让角色读盘的回调跑完。 */
async function flush(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  });
}

const SERVER = 'https://Work.Chaitin.Net/';
const USER = 'user-1';

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (node: ReactTestRenderer.ReactTestInstance | string): void => {
    if (typeof node === 'string') {
      out.push(node);
      return;
    }
    for (const child of node.children) walk(child);
  };
  walk(tree.root);
  return out;
}

function assistantMessage(): ChatMessage {
  return {
    id: 'a1',
    role: 'assistant',
    at: Date.parse('2026-10-30T03:52:00Z'),
    parts: [{ type: 'text', text: '好的' }],
  };
}

describe('角色键', () => {
  it('按服务器 + 用户隔离，服务器归一成小写并去掉尾斜杠', () => {
    expect(roleKey(SERVER, USER)).toBe(
      'ui.assistantRole.https://work.chaitin.net#user-1',
    );
    expect(roleKey('https://work.chaitin.net', USER)).toBe(
      roleKey(SERVER, USER),
    );
  });

  it('不同账号不共用一条记录', () => {
    expect(roleKey(SERVER, 'a')).not.toBe(roleKey(SERVER, 'b'));
  });
});

describe('normalizeRole', () => {
  it('去首尾空白、截断超长昵称、丢掉空图片', () => {
    const long = 'x'.repeat(NICKNAME_MAX + 10);
    expect(normalizeRole({ nickname: `  ${long}  `, avatarUri: '  ' })).toEqual(
      {
        nickname: long.slice(0, NICKNAME_MAX),
      },
    );
  });

  it('两项都空时视为未设置', () => {
    expect(normalizeRole({ nickname: '   ' })).toBeNull();
    expect(normalizeRole(null)).toBeNull();
  });
});

describe('读写与默认值', () => {
  beforeEach(() => {
    resetAssistantRoleForTests();
    return AsyncStorage.clear();
  });

  it('没设置时名行用默认名', () => {
    bindAssistantRole(roleKey(SERVER, USER));
    expect(currentAssistantRole()).toBeNull();
    expect(roleDisplayName(currentAssistantRole())).toBe(DEFAULT_ROLE_NAME);
  });

  it('保存后立刻生效，并写入存储', async () => {
    bindAssistantRole(roleKey(SERVER, USER));
    await saveAssistantRole({ nickname: '小猴', avatarUri: 'content://img/1' });
    expect(currentAssistantRole()).toEqual({
      nickname: '小猴',
      avatarUri: 'content://img/1',
    });
    const raw = await AsyncStorage.getItem(roleKey(SERVER, USER));
    expect(raw).toContain('小猴');
  });

  it('重新绑定同一账号能读回上次的值', async () => {
    bindAssistantRole(roleKey(SERVER, USER));
    await saveAssistantRole({ nickname: '小猴' });
    resetAssistantRoleForTests();
    bindAssistantRole(roleKey(SERVER, USER));
    await flush();
    expect(currentAssistantRole()).toEqual({ nickname: '小猴' });
  });

  it('换账号不串角色', async () => {
    bindAssistantRole(roleKey(SERVER, 'a'));
    await saveAssistantRole({ nickname: 'A 的助手' });

    bindAssistantRole(roleKey(SERVER, 'b'));
    await flush();
    expect(currentAssistantRole()).toBeNull();

    bindAssistantRole(roleKey(SERVER, 'a'));
    await flush();
    expect(currentAssistantRole()).toEqual({ nickname: 'A 的助手' });
  });

  it('恢复默认会删掉存储，名行回到 MonkeyAI', async () => {
    bindAssistantRole(roleKey(SERVER, USER));
    await saveAssistantRole({ nickname: '小猴' });
    await saveAssistantRole(null);
    expect(currentAssistantRole()).toBeNull();
    expect(await AsyncStorage.getItem(roleKey(SERVER, USER))).toBeNull();
  });
});

describe('AssistantMessage 名行', () => {
  it('未设置角色时显示默认名与品牌块', async () => {
    let tree: ReactTestRenderer.ReactTestRenderer | null = null;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <SettingsScope>
          <AssistantMessage message={assistantMessage()} toolCalls={{}} />
        </SettingsScope>,
      );
    });
    expect(texts(tree!)).toContain(DEFAULT_ROLE_NAME);
    expect(
      tree!.root.findAll(
        node =>
          node.props.testID === 'assistant-avatar-brand' &&
          typeof node.type === 'string',
      ),
    ).toHaveLength(1);
  });

  it('设置昵称后名行换成新名字，且名行不再显示时间', async () => {
    let tree: ReactTestRenderer.ReactTestRenderer | null = null;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <SettingsScope>
          <AssistantMessage
            message={assistantMessage()}
            toolCalls={{}}
            role={{ nickname: '审稿人' }}
          />
        </SettingsScope>,
      );
    });
    const all = texts(tree!);
    expect(all).toContain('审稿人');
    expect(all).not.toContain(DEFAULT_ROLE_NAME);
    // 时间改由操作行右侧的「结束于 X · 用时 Y」承担；这条消息没有 endedAt，名行与操作行都不出现时分
    expect(all.some(text => /\d{2}:\d{2}/.test(text))).toBe(false);
  });

  it('有头像地址时渲染图片块而不是品牌块', async () => {
    let tree: ReactTestRenderer.ReactTestRenderer | null = null;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <SettingsScope>
          <AssistantMessage
            message={assistantMessage()}
            toolCalls={{}}
            role={{ nickname: '小猴', avatarUri: 'content://img/1' }}
          />
        </SettingsScope>,
      );
    });
    expect(
      tree!.root.findAll(
        node =>
          node.props.testID === 'assistant-avatar-image' &&
          typeof node.type === 'string',
      ),
    ).toHaveLength(1);
    expect(
      tree!.root.findAll(
        node =>
          node.props.testID === 'assistant-avatar-brand' &&
          typeof node.type === 'string',
      ),
    ).toHaveLength(0);
  });
});
