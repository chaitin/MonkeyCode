/**
 * [INPUT]: 依赖设计能力的 design_resource_media 工具。
 * [OUTPUT]: 提供媒体地址 token 拼接与带一次刷新重试的媒体 hook。
 * [POS]: 界面侧媒体 token 的唯一入口；token 只出现在 URL 里，不写入状态或日志。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { designCall } from '@/services/design'

/** 只保留一个 token；保留 snapshot、publisher_id 等原有参数。 */
export function withMediaToken(value: string, token: string): string {
  const url = new URL(value)
  url.searchParams.set('token', token)
  return url.href
}

interface MediaLease {
  src: string
  expiresAt: string
}

/**
 * 给服务端生成的媒体地址补短期 token；加载失败时刷新一次，仍失败就报告不可用。
 * 已经带 token 的地址原样使用，避免重复请求。
 */
export function useDesignMedia(value: string | undefined, refreshOnError = true): { src?: string; failed: boolean; retry(): void } {
  const [lease, setLease] = useState<MediaLease>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  // 已带 token 的地址直接同步返回，避免首帧闪一下占位。
  const ready = value && value.includes('token=') ? value : undefined
  useEffect(() => {
    setFailed(false)
    if (!value) { setLease(undefined); return }
    if (value.includes('token=')) { setLease(undefined); return }
    let active = true
    void designCall<{ url: string; expiresAt: string }>('design_resource_media', { url: value, refresh: attempt > 0 })
      .then(result => { if (active) setLease({ src: result.url, expiresAt: result.expiresAt }) })
      .catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [value, attempt])

  return {
    ...(ready ? { src: ready } : lease ? { src: lease.src } : {}),
    failed,
    retry() {
      if (!refreshOnError || attempt > 0) { setFailed(true); return }
      setAttempt(value => value + 1)
    },
  }
}
