/**
 * [INPUT]: 依赖 AsyncStorage 与登录会话的服务器地址 / 用户 id。
 * [OUTPUT]: 角色配置（用户与助手两套昵称 + 头像）的本机读写，以及
 *           useRoleConfig / useAssistantRole 两个订阅入口。
 * [POS]: 对话页名行（助手侧 WhoRow、用户侧气泡上方一行）的唯一数据来源；
 *        设置页「角色配置」写这里。
 * [PROTOCOL]: 键按「服务器 + 用户」隔离——换账号不该看到别人的角色配置。
 *             服务端没有这个字段（见 api/agent.yaml 的 UserModel），所以只存本机。
 *             存储格式 v2：{ assistant?, user? }；读到 v1（只有一套助手角色）时迁移。
 */

import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { t } from '../i18n';

/** 昵称上限；再长会把时间戳挤出名行。 */
export const NICKNAME_MAX = 24;

/** 助手默认名。用户没设昵称时名行显示它。 */
export const DEFAULT_ROLE_NAME = 'MonkeyAI';

/** 用户自己那套的默认名：没设昵称时显示「我」。 */
export const DEFAULT_USER_ROLE_NAME = t('c7.me');

/** 一套角色的展示配置。 */
export interface RoleProfile {
  /** 空串或缺失表示用默认名 */
  nickname?: string;
  /** 本机可读的图片 uri（Android 的 content://）；缺失时用品牌块 */
  avatarUri?: string;
}

/** 兼容旧名字：助手角色就是一套 RoleProfile。 */
export type AssistantRole = RoleProfile;

/** 两个可配置的角色：助手（AI 消息）与用户（自己的消息）。 */
export interface RoleConfig {
  assistant?: RoleProfile;
  user?: RoleProfile;
}

/** 存储键：同一台服务器上的同一个账号共用一份角色配置。 */
export function roleKey(serverUrl: string, userId: string): string {
  const server = serverUrl.trim().replace(/\/+$/, '').toLowerCase();
  const user = userId.trim();
  return `ui.assistantRole.${server}#${user}`;
}

interface Envelope {
  version: number;
  data: unknown;
}

const VERSION = 2;

/** 取当前作用域的键；未登录时返回 null（不读写任何东西）。 */
let currentKey: string | null = null;
let current: RoleConfig = {};
/**
 * 读盘版本号。
 *
 * 用户可能刚进页面就点保存：读盘的 Promise 还没回来，写已经开始。
 * 每次写都让版本号 +1，在途的读回包看到版本不同就丢弃——
 * 否则旧值会把刚保存的角色盖回去（表现为「保存了但没生效」）。
 */
let readToken = 0;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach(listener => listener());
}

/** 归一：去掉首尾空白、截断超长昵称、丢掉空的图片地址。 */
export function normalizeRole(
  value: RoleProfile | null | undefined,
): RoleProfile | null {
  if (!value) return null;
  const nickname = (value.nickname ?? '').trim().slice(0, NICKNAME_MAX);
  const avatarUri = value.avatarUri?.trim() ?? '';
  if (!nickname && !avatarUri) return null;
  return {
    ...(nickname ? { nickname } : {}),
    ...(avatarUri ? { avatarUri } : {}),
  };
}

/** 归一整套配置：两个角色各自归一，空的丢掉。 */
export function normalizeRoleConfig(
  value: RoleConfig | null | undefined,
): RoleConfig {
  if (!value) return {};
  const assistant = normalizeRole(value.assistant);
  const user = normalizeRole(value.user);
  return {
    ...(assistant ? { assistant } : {}),
    ...(user ? { user } : {}),
  };
}

function parse(raw: string | null): RoleConfig {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Envelope;
    if (!parsed) return {};
    /*
      v1 只有一套助手角色，data 直接就是 { nickname, avatarUri }。
      老用户的设置不能丢：读到 v1 就当成 assistant 那一段。
    */
    if (parsed.version === 1) {
      const legacy = normalizeRole(parsed.data as RoleProfile);
      return legacy ? { assistant: legacy } : {};
    }
    if (parsed.version !== VERSION) return {};
    return normalizeRoleConfig(parsed.data as RoleConfig);
  } catch {
    return {};
  }
}

/**
 * 绑定当前账号并读一次角色配置。
 *
 * App 在登录态变化时调用。传 null 表示退出登录：清掉内存值，
 * 但不动磁盘（下次同一个账号登录还能读回来）。
 */
export function bindRoleConfig(key: string | null): void {
  if (key === currentKey) return;
  currentKey = key;
  current = {};
  const token = ++readToken;
  emit();
  if (!key) return;

  AsyncStorage.getItem(key)
    .then(raw => {
      // 读盘期间可能又换了账号、或者用户已经保存了新值：两种都丢弃这次结果
      if (currentKey !== key || token !== readToken) return;
      current = parse(raw);
      emit();
    })
    .catch(() => {
      if (currentKey !== key || token !== readToken) return;
      current = {};
      emit();
    });
}

/** 保存整套配置；传 null 表示恢复默认（删除这条记录）。 */
export async function saveRoleConfig(config: RoleConfig | null): Promise<void> {
  const key = currentKey;
  const next = normalizeRoleConfig(config);
  current = next;
  // 让在途的读盘回包失效，别用旧值盖掉这次写入
  readToken += 1;
  emit();
  if (!key) return;
  try {
    if (!next.assistant && !next.user) await AsyncStorage.removeItem(key);
    else
      await AsyncStorage.setItem(
        key,
        JSON.stringify({ version: VERSION, data: next } satisfies Envelope),
      );
  } catch {
    // 写盘失败只影响下次启动：本次会话界面已经用上了新值
  }
}

/** 当前配置；未设置时是空对象（两处都走默认样式）。 */
export function currentRoleConfig(): RoleConfig {
  return current;
}

/** 订阅整份配置；组件卸载后自动退订。 */
export function useRoleConfig(): RoleConfig {
  const [, setTick] = useState(0);
  useEffect(() => {
    const listener = () => setTick(value => value + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return current;
}

/** 只订阅助手那一段（对话页名行用）。 */
export function useAssistantRole(): RoleProfile | null {
  const config = useRoleConfig();
  return config.assistant ?? null;
}

/** 只订阅用户那一段（用户气泡上方的身份行用）。 */
export function useUserRole(): RoleProfile | null {
  const config = useRoleConfig();
  return config.user ?? null;
}

/** 显示名：没设昵称就是默认名。 */
export function roleDisplayName(role: RoleProfile | null): string {
  return role?.nickname?.trim() || DEFAULT_ROLE_NAME;
}

/** 用户侧显示名：没设昵称就是「我」。 */
export function userDisplayName(role: RoleProfile | null): string {
  return role?.nickname?.trim() || DEFAULT_USER_ROLE_NAME;
}

/**
 * 兼容旧名：现在绑的是整份配置（两个角色），保留这个导出是为了不动老调用点。
 * 新代码请用 bindRoleConfig。
 */
export const bindAssistantRole = bindRoleConfig;

/** 兼容旧调用：等价于保存 assistant 那一段。 */
export async function saveAssistantRole(role: RoleProfile | null): Promise<void> {
  return saveRoleConfig({ ...current, assistant: role ?? undefined });
}

/** 兼容旧调用：等价于读 assistant 那一段。 */
export function currentAssistantRole(): RoleProfile | null {
  return current.assistant ?? null;
}

/** 测试用：清空内存值。 */
export function resetAssistantRoleForTests(): void {
  currentKey = null;
  current = {};
  readToken += 1;
  listeners.clear();
}
