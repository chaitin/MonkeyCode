import { AiBrain01Icon, BookOpen01Icon, Bug01Icon, Coins01Icon, Download04Icon, Globe02Icon, KeyboardIcon, McpServerIcon, PaintBoardIcon, Shield01Icon, SparklesIcon, UserIcon } from '@hugeicons/core-free-icons'

export const SETTINGS_SECTIONS = [
  { id: 'account', icon: UserIcon },
  { id: 'billing', icon: Coins01Icon },
  { id: 'models', icon: AiBrain01Icon },
  { id: 'skills', icon: BookOpen01Icon },
  { id: 'tools', icon: McpServerIcon },
  { id: 'browser', icon: Globe02Icon },
  { id: 'rules', icon: Shield01Icon },
  { id: 'experts', icon: SparklesIcon },
  { id: 'appearance', icon: PaintBoardIcon },
  { id: 'shortcuts', icon: KeyboardIcon },
  { id: 'updates', icon: Download04Icon },
  { id: 'diagnostics', icon: Bug01Icon },
] as const

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]['id']
