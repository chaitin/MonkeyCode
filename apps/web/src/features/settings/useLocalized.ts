/**
 * [INPUT]: 依赖设置仓库的配置、界面语言与 localized.ts 的展示投影。
 * [OUTPUT]: 导出 useLocalizedConfig、useLocalizedExpert。
 * [POS]: 组件取服务端资源展示文本的入口；切换语言后跟着重算，引用按配置和语言缓存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { ExpertSummary } from '@monkeyai/protocol'
import { localizeConfig, localizeExpert } from '@/features/settings/localized'
// 经别名引用仓库，测试按别名替换
import { useSettings, type ConfigView } from '@/features/settings/store'

/** 展示用的配置：名称和描述已按界面语言替换 */
export function useLocalizedConfig(): ConfigView | null {
  const config = useSettings(s => s.config)
  const { i18n } = useTranslation()
  return config ? localizeConfig(config, i18n.language) : null
}

/** 会话里的专家摘要（来自资源状态，不在配置里）按界面语言本地化 */
export function useLocalizedExpert<T extends ExpertSummary>(expert: T | undefined): T | undefined {
  const { i18n } = useTranslation()
  return useMemo(() => expert && localizeExpert(expert, i18n.language), [expert, i18n.language])
}
