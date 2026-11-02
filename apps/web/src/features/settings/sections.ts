/**
 * [INPUT]: 依赖设置分区使用的图标、宿主平台类型、能力范围与窗口目标。
 * [OUTPUT]: 导出设置分区、分组顺序、分区标识类型与筛选函数；更新分区沿用更新入口的刷新图标。
 * [POS]: 设置导航的静态目录；路由和页面共享分区标识。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { AiBrain01Icon, BookOpen01Icon, Bug01Icon, Coins01Icon, Globe02Icon, HardDriveIcon, KeyboardIcon, McpServerIcon, PaintBoardIcon, QrCodeIcon, RefreshIcon, Shield01Icon, SparklesIcon, UserIcon } from '@hugeicons/core-free-icons'
import type { HostFeatures, HostPlatform } from '@monkeyai/host-bridge'

export const SETTINGS_SECTIONS = [
  { id: 'account', icon: UserIcon, group: 'general' },
  { id: 'devices', icon: Globe02Icon, group: 'general' },
  { id: 'pairing', icon: QrCodeIcon, group: 'general' },
  { id: 'billing', icon: Coins01Icon, group: 'general' },
  { id: 'appearance', icon: PaintBoardIcon, group: 'general' },
  { id: 'shortcuts', icon: KeyboardIcon, group: 'general' },
  { id: 'storage', icon: HardDriveIcon, group: 'general' },
  { id: 'models', icon: AiBrain01Icon, group: 'workspace' },
  { id: 'experts', icon: SparklesIcon, group: 'workspace' },
  { id: 'rules', icon: Shield01Icon, group: 'workspace' },
  { id: 'skills', icon: BookOpen01Icon, group: 'workspace' },
  { id: 'tools', icon: McpServerIcon, group: 'workspace' },
  { id: 'browser', icon: Globe02Icon, group: 'workspace' },
  { id: 'updates', icon: RefreshIcon, group: 'support' },
  { id: 'diagnostics', icon: Bug01Icon, group: 'support' },
] as const

export const SETTINGS_SECTION_GROUPS = ['general', 'workspace', 'support'] as const

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]['id']

/**
 * 当前平台能打开的分区。「存储」只在 Windows 上有：要解决的是 C 盘被占满，另有数据盘也最常见；
 * macOS/Linux 的数据目录在「诊断」里能看到，要换位置用 MONKEYAI_USER_DATA。主进程同样只在 Windows 上接受更改。
 */
export function settingsSections(platform: HostPlatform, features?: Pick<HostFeatures, 'browserControl'>, remote = false) {
  return SETTINGS_SECTIONS.filter(section =>
    (section.id !== 'storage' || (platform === 'win32' && !remote))
    && (section.id !== 'browser' || features?.browserControl !== false)
    // 配对是宿主能力：远程工作台的 IPC 白名单里没有它，显示出来只会点出错误。
    && (section.id !== 'pairing' || !remote))
}
