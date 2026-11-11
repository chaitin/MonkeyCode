/**
 * [INPUT]: 真实公共弹窗、确认框、菜单、子菜单、右键菜单与浮层及生产主题。
 * [OUTPUT]: 提供独立的弹层交互夹具，不连接账号或运行时。
 * [POS]: 公共动效浏览器回归入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { StrictMode, useCallback, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogTrigger, DialogContent, DialogTitle, DialogDescription, DialogClose } from '@monkeyai/ui/components/dialog'
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogCancel } from '@monkeyai/ui/components/alert-dialog'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuCheckboxItem, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from '@monkeyai/ui/components/dropdown-menu'
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem } from '@monkeyai/ui/components/context-menu'
import { Popover, PopoverTrigger, PopoverContent, PopoverTitle } from '@monkeyai/ui/components/popover'
import '@monkeyai/ui/styles.css'

function Confirm({ label }: { label: string }) {
  return <AlertDialog>
    <AlertDialogTrigger render={<Button />}>{label}</AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogTitle>确认操作</AlertDialogTitle>
      <AlertDialogDescription>检查确认框的渐显和焦点恢复。</AlertDialogDescription>
      <AlertDialogCancel>取消</AlertDialogCancel>
    </AlertDialogContent>
  </AlertDialog>
}

function Preview() {
  const [extra, setExtra] = useState(false)
  const [selected, setSelected] = useState('')
  const menuRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    node.dataset.forwardedRef = 'true'
    document.body.dataset.menuRefCleaned = 'false'
    return () => { document.body.dataset.menuRefCleaned = 'true' }
  }, [])
  return <main className="flex min-h-svh flex-col items-start gap-4 bg-background p-6 text-foreground">
    <Dialog>
      <DialogTrigger render={<Button />}>打开弹窗</DialogTrigger>
      <DialogContent closeLabel="关闭弹窗">
        <DialogTitle>测试弹窗</DialogTitle>
        <DialogDescription>输入、滚动、嵌套确认与关闭行为保持不变。</DialogDescription>
        <input aria-label="测试输入" className="border p-2" />
        <div data-scroll-body style={{ maxHeight: 96, overflowY: 'auto' }}>
          {Array.from({ length: 20 }, (_, i) => <p key={i}>可滚动内容 {i + 1}</p>)}
        </div>
        <img alt="完成图片" width="64" height="64" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='64' height='64'%3E%3Crect width='64' height='64' fill='%23888'/%3E%3C/svg%3E" />
        <Confirm label="嵌套确认" />
        <DialogClose render={<Button />}>完成</DialogClose>
      </DialogContent>
    </Dialog>
    <Confirm label="打开确认框" />
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button />}>打开菜单</DropdownMenuTrigger>
      <DropdownMenuContent ref={menuRef} className="w-52">
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={() => setSelected('第一项')}>第一项</DropdownMenuItem>
          <DropdownMenuItem disabled>不可用项</DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuGroup>
          <DropdownMenuCheckboxItem checked>已勾选项</DropdownMenuCheckboxItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>更多选项</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem>子项一</DropdownMenuItem>
              <DropdownMenuItem>子项二</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {extra && Array.from({ length: 30 }, (_, i) => <DropdownMenuItem key={i}>新增项 {i + 1}</DropdownMenuItem>)}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
    <Button data-add-items onClick={() => setExtra(true)}>添加菜单项</Button>
    <output data-selection>{selected}</output>
    <ContextMenu>
      <ContextMenuTrigger className="border p-6">右键区域</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem>右键第一项</ContextMenuItem>
        <ContextMenuItem>右键第二项</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
    <Popover>
      <PopoverTrigger render={<Button />}>打开浮层</PopoverTrigger>
      <PopoverContent><PopoverTitle>浮层标题</PopoverTitle><input aria-label="浮层输入" /></PopoverContent>
    </Popover>
  </main>
}

createRoot(document.getElementById('root')!).render(<StrictMode><Preview /></StrictMode>)
