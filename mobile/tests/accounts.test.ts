/**
 * [INPUT]: 依赖 src/lib/accounts 的纯函数与 src/lib/time 的相对时间。
 * [OUTPUT]: 覆盖 host 归一化、分组排序、头像取字与毫秒时间戳换算。
 * [POS]: 登录页数据层回归；分组错了用户会以为账号丢了。
 * [PROTOCOL]: 分组规则见 src/lib/accounts.ts 头部。
 */

import {
  avatarText,
  groupAccounts,
  hostKeyOf,
  labelAccountGroups,
} from '../src/lib/accounts';
import { relativeFromMs } from '../src/lib/time';
import type { AccountSummary } from '../src/services';

const NOW = Date.parse('2026-10-27T02:00:00Z');

function account(patch: Partial<AccountSummary> = {}): AccountSummary {
  return {
    accountKey: 'k',
    serverUrl: 'http://115.159.57.250',
    userId: 'u1',
    userName: '吴权轩',
    lastUsedAt: NOW,
    loggedIn: true,
    isCurrent: false,
    ...patch,
  };
}

describe('hostKeyOf', () => {
  it('去掉协议，只留 host', () => {
    expect(hostKeyOf('http://115.159.57.250')).toBe('115.159.57.250');
    expect(hostKeyOf('https://work.chaitin.net')).toBe('work.chaitin.net');
  });

  it('http 与 https 视为同一台服务器', () => {
    expect(hostKeyOf('http://a.com')).toBe(hostKeyOf('https://a.com'));
  });

  it('保留端口：不同端口的服务是不同后端', () => {
    expect(hostKeyOf('http://localhost:8080')).toBe('localhost:8080');
    expect(hostKeyOf('http://localhost:8080')).not.toBe(
      hostKeyOf('http://localhost:9090'),
    );
  });

  it('丢掉路径与查询串', () => {
    expect(hostKeyOf('https://a.com/api/v1')).toBe('a.com');
    expect(hostKeyOf('https://a.com?x=1')).toBe('a.com');
  });

  it('大小写归一', () => {
    expect(hostKeyOf('https://Work.Chaitin.Net')).toBe('work.chaitin.net');
  });

  it('空串与脏数据不崩', () => {
    expect(hostKeyOf('')).toBe('');
    expect(hostKeyOf('   ')).toBe('');
    expect(hostKeyOf('not a url')).toBe('not a url');
  });
});

describe('groupAccounts', () => {
  it('同一 host 的账号归到一组', () => {
    const groups = groupAccounts([
      account({ accountKey: 'a', userId: 'u1' }),
      account({ accountKey: 'b', userId: 'u2' }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].host).toBe('115.159.57.250');
    expect(groups[0].accounts).toHaveLength(2);
  });

  it('协议不同但 host 相同，仍然是一组', () => {
    const groups = groupAccounts([
      account({ accountKey: 'a', serverUrl: 'http://a.com' }),
      account({ accountKey: 'b', serverUrl: 'https://a.com', userId: 'u2' }),
    ]);
    expect(groups).toHaveLength(1);
  });

  it('不同 host 分成多组，按最近使用倒序', () => {
    const groups = groupAccounts([
      account({
        accountKey: 'old',
        serverUrl: 'https://old.com',
        lastUsedAt: NOW - 86_400_000,
      }),
      account({
        accountKey: 'new',
        serverUrl: 'https://new.com',
        lastUsedAt: NOW,
      }),
    ]);
    expect(groups.map(group => group.host)).toEqual(['new.com', 'old.com']);
  });

  it('组内按最后使用时间倒序', () => {
    const groups = groupAccounts([
      account({ accountKey: 'a', userId: 'u1', lastUsedAt: NOW - 1000 }),
      account({ accountKey: 'b', userId: 'u2', lastUsedAt: NOW }),
      account({ accountKey: 'c', userId: 'u3', lastUsedAt: NOW - 500 }),
    ]);
    expect(groups[0].accounts.map(item => item.accountKey)).toEqual([
      'b',
      'c',
      'a',
    ]);
  });

  it('组的 lastUsedAt 取组内最新值', () => {
    const groups = groupAccounts([
      account({ accountKey: 'a', lastUsedAt: NOW - 5000 }),
      account({ accountKey: 'b', userId: 'u2', lastUsedAt: NOW }),
    ]);
    expect(groups[0].lastUsedAt).toBe(NOW);
  });

  it('空列表得到空分组', () => {
    expect(groupAccounts([])).toEqual([]);
  });

  it('不改动传入的数组顺序', () => {
    const input = [
      account({ accountKey: 'a', lastUsedAt: NOW - 1000 }),
      account({ accountKey: 'b', userId: 'u2', lastUsedAt: NOW }),
    ];
    const order = input.map(item => item.accountKey);
    groupAccounts(input);
    expect(input.map(item => item.accountKey)).toEqual(order);
  });
});

describe('avatarText', () => {
  it('中文取姓氏', () => {
    expect(avatarText('吴权轩')).toBe('吴');
  });

  it('英文名取首字母并大写', () => {
    expect(avatarText('fn ln')).toBe('F');
    expect(avatarText('Alice')).toBe('A');
  });

  it('空名退回问号', () => {
    expect(avatarText('')).toBe('?');
    expect(avatarText('   ')).toBe('?');
  });

  it('不会把 emoji 劈成半个字符', () => {
    // 🐒 占两个 UTF-16 单元，charAt(0) 会得到半个代理对，渲染成方框
    expect(avatarText('🐒猴')).toBe('🐒');
  });
});

describe('relativeFromMs', () => {
  it('按分钟/小时/天给出相对时间', () => {
    expect(relativeFromMs(NOW - 30_000, NOW)).toBe('刚刚');
    expect(relativeFromMs(NOW - 5 * 60_000, NOW)).toBe('5 分钟前');
    expect(relativeFromMs(NOW - 3 * 3_600_000, NOW)).toBe('3 小时前');
    expect(relativeFromMs(NOW - 2 * 86_400_000, NOW)).toBe('2 天前');
  });

  it('非法时间戳给空串，不显示 Invalid Date', () => {
    expect(relativeFromMs(0, NOW)).toBe('');
    expect(relativeFromMs(Number.NaN, NOW)).toBe('');
    expect(relativeFromMs(-1, NOW)).toBe('');
  });
});

describe('团队名称分组标题', () => {
  it('账号列表始终展示团队名与 host，保留端口并去掉团队名前后空白', () => {
    const groups = groupAccounts([
      account({ serverUrl: 'https://work.chaitin.net:8443' }),
    ]);
    expect(
      labelAccountGroups(
        groups,
        { 'work.chaitin.net:8443': '  长亭科技  ' },
        true,
      )[0].label,
    ).toBe('长亭科技 (work.chaitin.net:8443)');
    expect(labelAccountGroups(groups, {}, true)[0].label).toBe(
      'work.chaitin.net:8443',
    );
  });
  it('同一服务器的多个账号只显示团队名，不增加 host', () => {
    const groups = groupAccounts([
      account({ serverUrl: 'https://team.test' }),
      account({ accountKey: 'other', serverUrl: 'http://team.test' }),
    ]);
    expect(
      labelAccountGroups(groups, { 'team.test': '研发团队' }).map(
        group => group.label,
      ),
    ).toEqual(['研发团队']);
  });
  it('同名团队在不同服务器才附加 host，保留端口', () => {
    const groups = groupAccounts([
      account({ serverUrl: 'https://one.test' }),
      account({ serverUrl: 'https://two.test:8443' }),
      account({ serverUrl: 'https://three.test' }),
    ]);
    expect(
      labelAccountGroups(groups, {
        'one.test': '研发',
        'two.test:8443': '研发',
        'three.test': '设计',
      }).map(group => group.label),
    ).toEqual(['研发 (one.test)', '研发 (two.test:8443)', '设计']);
  });
  it('缺失或空白团队名退回 host', () => {
    const groups = groupAccounts([
      account({ serverUrl: 'https://unknown.test' }),
    ]);
    expect(labelAccountGroups(groups, {})[0].label).toBe('unknown.test');
    expect(labelAccountGroups(groups, { 'unknown.test': '  ' })[0].label).toBe(
      'unknown.test',
    );
  });
});
