/**
 * [INPUT]: 依赖 cva 与共享主题工具类。
 * [OUTPUT]: 提供 sidebarMenuButtonVariants 的外观和尺寸配方。
 * [POS]: sidebar 的按钮样式；折叠优先级保留，窄屏操作留白由 component-relations.css 提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { cva } from "class-variance-authority"

export const sidebarMenuButtonVariants = cva(
  // 只有 ⋯ 常显的窄屏才给它留出右边距：md 以上它是 hover 才出现的（见 SidebarMenuAction 的 md:opacity-0），
  // 常留一段空白会让标题提前截断，行尾空着一块。宽屏改由标题自己在 hover 时让位（见 app 的 .sidebar-title）。
  "peer/menu-button group/menu-button flex w-full items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm ring-sidebar-ring outline-hidden transition-[width,height,padding] group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:p-2! hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-open:hover:bg-sidebar-accent data-open:hover:text-sidebar-accent-foreground data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&>span:last-child]:truncate",
  {
    variants: {
      variant: {
        default: "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
        outline:
          "bg-background shadow-[0_0_0_1px_var(--sidebar-border)] hover:bg-sidebar-accent hover:text-sidebar-accent-foreground hover:shadow-[0_0_0_1px_var(--sidebar-accent)]",
      },
      size: {
        default: "h-8 text-sm",
        sm: "h-7 text-xs",
        lg: "h-12 text-sm group-data-[collapsible=icon]:p-0!",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)
