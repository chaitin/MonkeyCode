/**
 * [INPUT]: React 订阅和系统键盘；弹层打开前统一退出当前输入。
 * [OUTPUT]: 底部弹层（模型选择 / 设备切换 / 内嵌授权页）的请求状态：谁要弹、弹什么、选中后回给谁。
 * [POS]: 弹层的唯一状态源。弹层现在是原生栈里的一个 screen（T27），
 *        而 screen 只能从 App 层渲染，拿不到页面里的闭包，所以请求经这里中转。
 * [PROTOCOL]:
 *   - 页面调 `openSheet(request)`，App 看到请求就 push `sheet` 路由；
 *   - 选中后 `onSelect` 是页面自己给的闭包，弹层关闭由 App 负责；
 *   - 关闭动画结束后 App 调 `closeSheet()` 清空请求。**不能**在点选时立刻清空：
 *     那样弹层会在退场动画里变成空白。
 *   - 同一时刻只允许一个弹层：后开的覆盖先开的（两个弹层叠着没有意义）。
 *   - 授权页是唯一一个「关闭要分两种」的弹层：授权完成时不能触发 onCancel，
 *     否则会把刚拿到的凭据当成用户放弃。
 */

import { useEffect, useState } from 'react';
import { Keyboard } from 'react-native';

import type { ModelOption } from '../session/models';
import type { VersionInfo } from '../update/protocol';

export interface AppUpdateSheetRequest {
  kind: 'app-update';
  info: VersionInfo;
}

export interface ModelSheetRequest {
  kind: 'model';
  current: string | null;
  models: ModelOption[];
  loading: boolean;
  /** 打开时刷新一次目录 */
  onLoad(): void;
  onSelect(modelId: string): void;
}

export interface DeviceSheetRequest {
  kind: 'device';
  machineId: string;
  onSelect(machineId: string): void;
}

export interface ServerSheetRequest {
  kind: 'server';
  serverUrl: string;
  onSubmit(serverUrl: string): void;
}

/**
 * 内嵌授权页（原型 14）。
 *
 * 与另外两个弹层同理：回调都是页面里的闭包，没法序列化进路由参数，
 * 只能经 store 中转。它比前两个复杂一点——关闭要区分「用户放弃」与
 * 「授权完成」，两者对登录流程的意义相反。
 */
export interface WebAuthSheetRequest {
  kind: 'webauth';
  /** 授权页完整地址 */
  url: string;
  /** 正在登录的服务器地址，标题下方显示 host */
  serverUrl: string;
  /** 探针读到的团队名称，标题写「登录到 X」 */
  teamName: string;
  /** WebView 拦到回调：交给 auth.handleCallback 换票 */
  onCallback(url: string): void;
  /** 改用系统浏览器继续同一次登录 */
  onSystemBrowser(): void;
  /** 用户主动关闭（放弃本次登录） */
  onCancel(): void;
  /**
   * 弹层被关掉了，但不知道是谁关的。
   *
   * 原生 sheet 可以被手势下拉关闭，那条路径没有按钮回调。App 在路由离开
   * `sheet` 时补调这个，让编排层自己判断「这次关闭算不算放弃」：
   * 已经拦到回调、或已经转去系统浏览器时都不算。
   */
  onDismiss(): void;
}

export interface WorkspacePreviewRequest {
  kind: 'workspace-preview';
  cwd: string;
  path: string;
  machineId: string;
  sessionId: string;
  accountKey?: string;
  call<T>(fn: (client: import('../services').AcpClient) => Promise<T>): Promise<T>;
  downloadTarget(path: string, purpose?: 'download' | 'resource'): Promise<import('../api/file-target').FileTarget>;
}

export type SheetRequest =
  | WorkspacePreviewRequest
  | { kind: 'attachment-source'; onChoose(source: import('../upload/attachments').AttachmentSource): void | Promise<void> }
  | {kind:'workspace-download';name:string;job:ReturnType<typeof import('../components/WorkspaceDownloadSheet').createDownloadState>}
  | { kind: 'scan-guide'; onStart(): void }
  | {
      kind: 'settings-choices';
      title: string;
      options: { id: string; label: string; subtitle?: string }[];
      onSelect(id: string): void;
    }
  | ModelSheetRequest
  | DeviceSheetRequest
  | ServerSheetRequest
  | AppUpdateSheetRequest
  | WebAuthSheetRequest
  | ChatStatusSheetRequest;

export type ChatStatusSheetKind =
  | 'chat-plan'
  | 'chat-tasks'
  | 'chat-context'
  | 'chat-workspace';
export interface ChatStatusSheetRequest {
  kind: ChatStatusSheetKind;
  machineId: string;
  sessionId: string;
  cwd?: string;
}

let request: SheetRequest | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

export function openSheet(next: SheetRequest): void {
  Keyboard.dismiss();
  request = next;
  emit();
}

/** 关闭动画之后才调：此刻清空会让退场中的弹层变空白。 */
export function closeSheet(): void {
  if (request === null) return;
  request = null;
  emit();
}

export function sheetRequest(): SheetRequest | null {
  return request;
}

/** 订阅当前请求；App 用它决定是否 push 弹层路由。 */
export function useSheetRequest(): SheetRequest | null {
  const [current, setCurrent] = useState<SheetRequest | null>(() => request);
  useEffect(() => {
    const listener = () => setCurrent(request);
    listeners.add(listener);
    listener();
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return current;
}

/**
 * 弹层自己的返回键处理（可选）。
 *
 * 有的弹层内容自带历史：授权页是个 WebView，用户点进去几步之后按返回，
 * 期望的是后退一页而不是把整个弹层关掉。注册在这里而不是塞进请求对象，
 * 是因为它要读组件内部状态（WebView 的 canGoBack），不是一份可序列化的数据。
 *
 * 返回 true 表示「这次返回我消费了」，App 不要再关弹层。
 */
let backHandler: (() => boolean) | null = null;

/** 弹层挂载时注册；返回注销函数。后注册的覆盖先注册的（同时只有一个弹层）。 */
export function registerSheetBackHandler(handler: () => boolean): () => void {
  backHandler = handler;
  return () => {
    if (backHandler === handler) backHandler = null;
  };
}

/** 让当前弹层先处理返回键；没有弹层或它不消费时返回 false。 */
export function handleSheetBack(): boolean {
  return backHandler?.() ?? false;
}

/** 测试与调试用。 */
export function resetSheetsForTests(): void {
  request = null;
  backHandler = null;
  listeners.clear();
}
