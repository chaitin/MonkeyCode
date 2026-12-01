/**
 * [INPUT]: 依赖知识库摘要、当前账号、知识库取图客户端和共享图片缓存。
 * [OUTPUT]: 提供 KnowledgeBaseIcon；优先展示自定义图标，失败回退，默认图标保持调用方尺寸，知识库刷新后重试。
 * [POS]: 知识库列表、详情与会话选择共用的标识；按账号取图，不依赖执行设备连接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { LibraryIcon } from '@hugeicons/core-free-icons'
import type { KnowledgeBase } from '@monkeyai/protocol'
import { useAuth } from '@/entities/account/store'
import { useKnowledgeClient } from '@/entities/account/useKnowledgeClient'
import { useResourceImage } from './useResourceImage'

export function KnowledgeBaseIcon({ kb, size = 18 }: { kb: Pick<KnowledgeBase, 'id' | 'avatar_path'>; size?: number }) {
  const account = useAuth(s => s.account)
  const client = useKnowledgeClient(account?.user.id ?? '', account?.server.url ?? '')
  // ---- 新摘要允许失败请求重试；同版本成功图片仍命中共享缓存 ----
  const load = useCallback(() => client.image(kb.id), [client, kb])
  const image = useResourceImage(kb.avatar_path ?? undefined, undefined, load)
  return image.src
    ? <img src={image.src} alt="" draggable={false} className="size-full rounded-[inherit] object-contain" onError={image.onError} />
    : <HugeiconsIcon icon={LibraryIcon} size={size} style={{ width: size, height: size }} strokeWidth={1.5} />
}
