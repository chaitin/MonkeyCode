/**
 * [INPUT]: 展开后才挂载的内容。
 * [OUTPUT]: 挂载时标记待展开状态并先提交收起布局，再在下一帧过渡到完整高度，避免首次展开被合帧跳过。
 * [POS]: 执行过程、思考、工具和文件改动共用的展开层。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import './execution-trace.css'

export function ExecutionReveal({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // 先提交收起态的布局，否则首次挂载和展开可能在同一帧合并成直接弹出。
    ref.current?.getBoundingClientRect()
    const frame = requestAnimationFrame(() => setOpen(true))
    return () => cancelAnimationFrame(frame)
  }, [])
  return (
    <div ref={ref} className={open ? 'execution-motion is-open' : 'execution-motion'} data-execution-starting={!open || undefined}>
      <div className="execution-reveal">{children}</div>
    </div>
  )
}
