/**
 * [INPUT]: 依赖当前工作台的宿主端点供给和 TerminalClient。
 * [OUTPUT]: 提供当前工作台唯一的 clientTerminals。
 * [POS]: ACP 初始化与终端界面的组合点；票据始终向宿主取得。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { host } from '@/services/host'
import { TerminalClient } from './client.ts'
export const clientTerminals = new TerminalClient(rejected => host.getRuntimeEndpoint(rejected))
export type { TerminalDisplay, TerminalViewState, TerminalScope } from './client'
