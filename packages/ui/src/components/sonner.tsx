/**
 * [INPUT]: 依赖 Sonner 通知组件、Hugeicons 图标、共享主题变量和弹层挂载状态。
 * [OUTPUT]: 导出 Toaster，提供通知卡片主题与状态图标。
 * [POS]: 共享 UI 的通知适配层；弹窗期间将顶部位置映射到底部，由 Sonner 统一控制定位、堆叠与动画。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
"use client"

import { Toaster as Sonner, type ToasterProps } from "sonner"
import { useAnyDialogOpen } from "@monkeyai/ui/hooks/use-dialog-presence"
import { HugeiconsIcon } from "@hugeicons/react"
import { CheckmarkCircle02Icon, InformationCircleIcon, Alert02Icon, MultiplicationSignCircleIcon, Loading03Icon } from "@hugeicons/core-free-icons"

const dialogPositions = {
  "top-left": "bottom-left",
  "top-center": "bottom-center",
  "top-right": "bottom-right",
  "bottom-left": "bottom-left",
  "bottom-center": "bottom-center",
  "bottom-right": "bottom-right",
} as const

const Toaster = ({ theme = "system", position = "bottom-right", ...props }: ToasterProps) => {
  const dialogOpen = useAnyDialogOpen()
  return (
    <Sonner
      theme={theme}
      position={dialogOpen ? dialogPositions[position] : position}
      className="toaster group"
      icons={{
        success: (
          <HugeiconsIcon icon={CheckmarkCircle02Icon} strokeWidth={2} className="size-4" />
        ),
        info: (
          <HugeiconsIcon icon={InformationCircleIcon} strokeWidth={2} className="size-4" />
        ),
        warning: (
          <HugeiconsIcon icon={Alert02Icon} strokeWidth={2} className="size-4" />
        ),
        error: (
          <HugeiconsIcon icon={MultiplicationSignCircleIcon} strokeWidth={2} className="size-4" />
        ),
        loading: (
          <HugeiconsIcon icon={Loading03Icon} strokeWidth={2} className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
