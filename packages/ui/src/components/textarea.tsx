/**
 * [INPUT]: 依赖 React、共享类名工具与内容尺寸 hook。
 * [OUTPUT]: 提供 Textarea，保持原生属性和调用方 ref。
 * [POS]: 共享多行输入组件；现代浏览器原生增高，旧浏览器使用兼容高度。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import * as React from "react"
import { cn } from "cn"
import { useFieldSizing } from "../hooks/use-field-sizing"

function Textarea({ className, ref, ...props }: React.ComponentProps<"textarea">) {
  const attach = useFieldSizing(ref, props.value, props.defaultValue, className)
  return (
    <textarea
      data-slot="textarea"
      ref={attach}
      className={cn(
        "flex field-sizing-content min-h-16 w-full rounded-md border border-input bg-transparent px-2.5 py-2 text-base shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
