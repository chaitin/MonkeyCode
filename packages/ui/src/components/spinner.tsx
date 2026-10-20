import { cn } from "cn"

/**
 * 只用于真正在等加载的地方（读历史、提交、打开文件）。细弧线：浅色整圈打底，四分之一圈转动；
 * 线宽随尺寸缩放，16px 时约 1.3px，和界面里 1.6 线宽的图标同一分量。
 * "任务还在跑"不用它：执行过程用静态节点，状态行用文字扫光。
 */
function Spinner({ className, strokeWidth = 2, ...props }: Omit<React.ComponentProps<"svg">, "strokeWidth"> & { strokeWidth?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" data-slot="spinner" role="status" aria-label="Loading" className={cn("size-4 animate-spin", className)} {...props}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth={strokeWidth} opacity="0.2" />
      <path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" />
    </svg>
  )
}

export { Spinner }
