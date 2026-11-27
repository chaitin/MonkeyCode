/**
 * [INPUT]: 依赖 Base UI Select、React 上下文、共享类名工具与 Hugeicons 图标。
 * [OUTPUT]: 提供可替换展开图标的选择框、菜单、选项及布局默认值 Provider。菜单可指定定位边界与 Portal 容器，选项列表负责滚动并驱动上下箭头。
 * [POS]: 共享选择控件；Base UI 负责选中状态与键盘交互，本层统一外观和视口定位。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import * as React from "react"
import { Select as SelectPrimitive } from "@base-ui/react/select"
import { cn } from "cn"
import { HugeiconsIcon } from "@hugeicons/react"
import { UnfoldMoreIcon, Tick02Icon, ArrowUp01Icon, ArrowDown01Icon } from "@hugeicons/core-free-icons"

const Select = SelectPrimitive.Root

const SelectContentDefaults = React.createContext<
  Pick<SelectPrimitive.Positioner.Props, "align" | "alignItemWithTrigger">
>({})

// 由应用主题指定默认布局；调用方的显式定位参数仍优先。
const SelectContentDefaultsProvider = SelectContentDefaults.Provider

function SelectGroup({ className, ...props }: SelectPrimitive.Group.Props) {
  return (
    <SelectPrimitive.Group
      data-slot="select-group"
      className={cn("scroll-my-1 p-1", className)}
      {...props}
    />
  )
}

function SelectValue({ className, ...props }: SelectPrimitive.Value.Props) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      className={cn("flex flex-1 text-left", className)}
      {...props}
    />
  )
}

function SelectTrigger({
  className,
  size = "default",
  indicator,
  children,
  ...props
}: SelectPrimitive.Trigger.Props & {
  size?: "sm" | "default"
  indicator?: React.ReactElement
}) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "flex w-fit items-center justify-between gap-1.5 rounded-md border border-input bg-transparent py-2 pr-2 pl-2.5 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-placeholder:text-muted-foreground data-[size=default]:h-9 data-[size=sm]:h-8 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 dark:bg-input/30 dark:hover:bg-input/50 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {children}
      {indicator ?? <SelectPrimitive.Icon
        render={
          <HugeiconsIcon icon={UnfoldMoreIcon} strokeWidth={2} className="pointer-events-none size-4 text-muted-foreground" />
        }
      />}
    </SelectPrimitive.Trigger>
  )
}

function SelectContent({
  className,
  positionerClassName,
  portalContainer,
  collisionBoundary,
  // 弹窗用 translate 居中后，absolute 会把视口坐标再叠一次偏移。固定用视口定位。
  positionMethod = "fixed",
  children,
  side = "bottom",
  sideOffset = 4,
  align,
  alignOffset = 0,
  alignItemWithTrigger,
  ...props
}: SelectPrimitive.Popup.Props &
  Pick<
    SelectPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset" | "alignItemWithTrigger" | "positionMethod" | "collisionBoundary"
  > & {
    /** 定位层自带 isolate + z-50 并形成层叠上下文，浮层比调用处面板更高时必须由调用方指定层级 */
    positionerClassName?: string
    /** Native top-layer popovers must keep their menus inside the same top-layer subtree. */
    portalContainer?: React.ComponentProps<typeof SelectPrimitive.Portal>["container"]
  }) {
  const defaults = React.useContext(SelectContentDefaults)
  // 贴着触发器左缘展开。把选中项盖到触发器上会按文字再平移，弹窗的 transform 会让这个视口坐标错位。
  const resolvedAlign = align ?? defaults.align ?? "start"
  const resolvedAlignItemWithTrigger = alignItemWithTrigger ?? defaults.alignItemWithTrigger ?? false
  return (
    <SelectPrimitive.Portal container={portalContainer}>
      <SelectPrimitive.Positioner
        positionMethod={positionMethod}
        collisionBoundary={collisionBoundary}
        side={side}
        sideOffset={sideOffset}
        align={resolvedAlign}
        alignOffset={alignOffset}
        alignItemWithTrigger={resolvedAlignItemWithTrigger}
        className={cn("isolate z-50", positionerClassName)}
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className={cn("relative isolate z-50 flex max-h-(--available-height) w-(--anchor-width) min-w-36 flex-col overflow-hidden rounded-md border border-transparent bg-popover text-popover-foreground shadow-(--shadow-floating) ring-1 ring-(--border-floating) data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0", className)}
          {...props}
        >
          <SelectScrollUpButton />
          <SelectPrimitive.List className="relative min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain">{children}</SelectPrimitive.List>
          <SelectScrollDownButton />
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  )
}

function SelectLabel({
  className,
  ...props
}: SelectPrimitive.GroupLabel.Props) {
  return (
    <SelectPrimitive.GroupLabel
      data-slot="select-label"
      className={cn("px-2 py-1.5 text-xs text-muted-foreground", className)}
      {...props}
    />
  )
}

function SelectItem({
  className,
  children,
  ...props
}: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex w-full cursor-default items-center gap-3 rounded-sm py-1.5 pr-8 pl-2.5 text-sm outline-hidden select-none data-[highlighted]:bg-[color-mix(in_oklab,var(--foreground)_9%,var(--popover))] data-[highlighted]:text-foreground data-[selected]:bg-[color-mix(in_oklab,var(--foreground)_6%,var(--popover))] hover:bg-[color-mix(in_oklab,var(--foreground)_9%,var(--popover))] hover:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2",
        className
      )}
      {...props}
    >
      <SelectPrimitive.ItemText className="flex flex-1 shrink-0 gap-2 whitespace-nowrap">
        {children}
      </SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator
        render={
          <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center" />
        }
      >
        <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} className="pointer-events-none" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  )
}

function SelectSeparator({
  className,
  ...props
}: SelectPrimitive.Separator.Props) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("pointer-events-none mx-2 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpArrow>) {
  return (
    <SelectPrimitive.ScrollUpArrow
      data-slot="select-scroll-up-button"
      className={cn(
        "top-0 z-10 flex w-full cursor-default items-center justify-center bg-popover py-1 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <HugeiconsIcon icon={ArrowUp01Icon} strokeWidth={2} />
    </SelectPrimitive.ScrollUpArrow>
  )
}

function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownArrow>) {
  return (
    <SelectPrimitive.ScrollDownArrow
      data-slot="select-scroll-down-button"
      className={cn(
        "bottom-0 z-10 flex w-full cursor-default items-center justify-center bg-popover py-1 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <HugeiconsIcon icon={ArrowDown01Icon} strokeWidth={2} />
    </SelectPrimitive.ScrollDownArrow>
  )
}

export {
  Select,
  SelectContent,
  SelectContentDefaultsProvider,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
