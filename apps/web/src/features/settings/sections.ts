import {
  AiBrain01Icon,
  BookOpen01Icon,
  Bug01Icon,
  Download04Icon,
  Folder01Icon,
  McpServerIcon,
  PaintBoardIcon,
  Shield01Icon,
  SparklesIcon,
  UserIcon,
} from '@hugeicons/core-free-icons'

export const SETTINGS_SECTIONS = [
  { id: 'account', icon: UserIcon },
  { id: 'models', icon: AiBrain01Icon },
  { id: 'skills', icon: BookOpen01Icon },
  { id: 'tools', icon: McpServerIcon },
  { id: 'rules', icon: Shield01Icon },
  { id: 'experts', icon: SparklesIcon },
  { id: 'workspace', icon: Folder01Icon },
  { id: 'appearance', icon: PaintBoardIcon },
  { id: 'updates', icon: Download04Icon },
  { id: 'diagnostics', icon: Bug01Icon },
] as const

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]['id']
