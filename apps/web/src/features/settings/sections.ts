import { AiBrain01Icon, BookOpen01Icon, Bug01Icon, Coins01Icon, Download04Icon, Globe02Icon, InformationCircleIcon, KeyboardIcon, McpServerIcon, PaintBoardIcon, Shield01Icon, SparklesIcon, UserIcon } from '@hugeicons/core-free-icons'

export const SETTINGS_SECTIONS = [
  { id: 'account', icon: UserIcon, group: 'general' },
  { id: 'billing', icon: Coins01Icon, group: 'general' },
  { id: 'appearance', icon: PaintBoardIcon, group: 'general' },
  { id: 'shortcuts', icon: KeyboardIcon, group: 'general' },
  { id: 'models', icon: AiBrain01Icon, group: 'workspace' },
  { id: 'experts', icon: SparklesIcon, group: 'workspace' },
  { id: 'rules', icon: Shield01Icon, group: 'workspace' },
  { id: 'skills', icon: BookOpen01Icon, group: 'workspace' },
  { id: 'tools', icon: McpServerIcon, group: 'workspace' },
  { id: 'browser', icon: Globe02Icon, group: 'workspace' },
  { id: 'updates', icon: Download04Icon, group: 'support' },
  { id: 'diagnostics', icon: Bug01Icon, group: 'support' },
  { id: 'about', icon: InformationCircleIcon, group: 'support' },
] as const

export const SETTINGS_SECTION_GROUPS = ['general', 'workspace', 'support'] as const

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]['id']
