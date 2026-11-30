/**
 * [INPUT]: 依赖 React 生命周期和绑定账号的查询函数。
 * [OUTPUT]: 提供知识库查询、刷新、学习中的三秒轮询和查询失效的中止信号。
 * [POS]: 成员资源策略也复用账号切换隔离和手动刷新。 知识库视图读取状态；同一查询刷新保留内容，切换查询与卸载丢弃旧响应，失败停止轮询。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'

export function useKnowledgeQuery<T>(load: (signal: AbortSignal) => Promise<T>, pending?: (value: T) => boolean) {
  const [state, setState] = useState<{ load: typeof load; data?: T; error?: unknown; loading: boolean }>({ load, loading: true })
  const [revision, setRevision] = useState(0)
  const generation = useRef(0)
  const refresh = useCallback(() => { generation.current++; setRevision(value => value + 1) }, [])
  useEffect(() => {
    const version = ++generation.current
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    setState(previous => ({ load, loading: true, data: previous.load === load ? previous.data : undefined }))
    async function read() {
      try {
        const data = await load(controller.signal)
        if (version !== generation.current) return
        setState({ load, data, loading: false })
        if (pending?.(data)) timer = setTimeout(() => { void read() }, 3000)
      } catch (error) {
        if (version === generation.current) setState(previous => ({ ...previous, error, loading: false }))
      }
    }
    void read()
    return () => { generation.current++; controller.abort(); clearTimeout(timer) }
  }, [load, pending, revision])
  return { ...(state.load === load ? state : { data: undefined, error: undefined, loading: true }), refresh }
}
