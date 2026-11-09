/**
 * [INPUT]: 依赖 services 的 AccountSummary 类型。
 * [OUTPUT]: 把账号按服务器 host 分组，并给出稳定的展示顺序。
 * [POS]: 登录页账号列表的唯一数据来源；页面只负责渲染，不做分组。
 * [PROTOCOL]: 分组规则见下方注释；分组键的取舍有实测依据，改动需同步测试。
 */

import type { AccountSummary } from '../services';

export interface AccountGroup {
  /** 分组键：归一化后的 host，用于 React key 与判断是否同一台服务器 */
  host: string;
  /** 组内最后使用时间的最新值，用于组之间排序 */
  lastUsedAt: number;
  /** 组内账号，按最后使用时间倒序 */
  accounts: AccountSummary[];
}

/**
 * 从 serverUrl 取分组用的 host。
 *
 * 只保留 host[:port]，丢掉协议与路径：
 *   http://115.159.57.250 与 https://115.159.57.250 是同一台服务器，
 *   分成两组会让用户以为有两个地方要管。
 * 端口要保留：同一台机器上不同端口的服务确实是两个不同的后端。
 *
 * 解析失败（用户手改过存储里的脏数据）时退回原始字符串，
 * 宁可显示得难看，也不能让账号从列表里消失。
 */
export function hostKeyOf(serverUrl: string): string {
  const raw = serverUrl.trim();
  if (!raw) return '';
  const withoutScheme = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const hostPart = withoutScheme.split(/[/?#]/)[0] ?? '';
  return hostPart.toLowerCase();
}

/**
 * 按 host 分组。
 *
 * 排序规则：
 * - 组内按 lastUsedAt 倒序 —— 常用账号永远在最上面；
 * - 组之间按组内最新一次使用时间倒序 —— 最近用过的服务器排前面。
 *
 * 不按「当前账号所在的组」强制置顶：那会让组的顺序随着切换账号而跳动，
 * 用户刚记下的位置就变了。当前账号所在的组通常在第一位，
 * 因为它刚刚被使用过，自然就排前面。
 */
export function groupAccounts(accounts: AccountSummary[]): AccountGroup[] {
  const map = new Map<string, AccountSummary[]>();

  for (const account of accounts) {
    const host = hostKeyOf(account.serverUrl);
    const bucket = map.get(host);
    if (bucket) {
      bucket.push(account);
    } else {
      map.set(host, [account]);
    }
  }

  const groups: AccountGroup[] = [];
  for (const [host, list] of map) {
    const sorted = [...list].sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    groups.push({
      host,
      lastUsedAt: sorted[0]?.lastUsedAt ?? 0,
      accounts: sorted,
    });
  }

  return groups.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

/** Account lists can always show the host; compact pickers only disambiguate duplicate team names. */
export function labelAccountGroups(
  groups: AccountGroup[],
  teamNames: Readonly<Record<string, string>>,
  alwaysShowHost = false,
): Array<AccountGroup & { label: string }> {
  const counts = new Map<string, number>();
  for (const group of groups) {
    const name = teamNames[group.host];
    const team = typeof name === 'string' ? name.trim() : '';
    if (team) counts.set(team, (counts.get(team) ?? 0) + 1);
  }
  return groups.map(group => {
    const name = teamNames[group.host];
    const team = typeof name === 'string' ? name.trim() : '';
    return {
      ...group,
      label: !team
        ? group.host
        : alwaysShowHost || (counts.get(team) ?? 0) > 1
        ? `${team} (${group.host})`
        : team,
    };
  });
}

/**
 * 头像里显示的字。
 *
 * 取首个字符：中文取姓氏（「吴权轩」→「吴」），英文取首字母大写。
 * 之所以不取最后一个字：首字是最可预测的位置，用户扫一眼就能对上人，
 * 取末字要先把名字读完才能确认。空名退回问号，不留一个空圆圈。
 */
export function avatarText(userName: string): string {
  const name = userName.trim();
  if (!name) return '?';
  // 用 Array.from 而不是 charAt：emoji 与部分生僻字占两个 UTF-16 单元，
  // 直接切会把代理对劈成半个字符，显示成方框。
  const first = Array.from(name)[0] ?? '?';
  // 拉丁字母统一大写，中文与日文原样
  return /[a-z]/i.test(first) ? first.toUpperCase() : first;
}
