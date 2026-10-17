/**
 * [INPUT]: 依赖共享宿主能力契约。
 * [OUTPUT]: 定义 Win7 首版的固定能力范围。
 * [POS]: 主进程与 preload 共用；关闭的能力不启动进程，界面不显示入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { HostFeatures } from '@monkeyai/host-bridge'

export const features: HostFeatures = { design: false, browserControl: false, chromeImport: false, officePreview: true }
