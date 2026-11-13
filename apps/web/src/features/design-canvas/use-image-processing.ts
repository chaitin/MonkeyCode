/**
 * [INPUT]: 依赖当前账号、设备目标和设计状态订阅。
 * [OUTPUT]: 提供图片状态及新操作是否禁用；切换连接后重新查询。
 * [POS]: 画布图片入口的轻量订阅，不阻止原文件读取或旧任务恢复。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useAuth } from '@/entities/account/store'
import { windowTarget } from '@/services/host'
import { watchImageFeatures, type ImageFeaturesView } from '@/services/design/image-features'

export function useImageProcessing(sessionId: string) {
  const accountId = useAuth(state => state.account?.id)
  const target = JSON.stringify(windowTarget())
  const [view, setView] = useState<ImageFeaturesView>({ checking: true })
  useEffect(() => watchImageFeatures(setView), [accountId, target, sessionId])
  return { ...view, disabled: view.checking || view.status?.state === 'unavailable' }
}
