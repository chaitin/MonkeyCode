/**
 * [INPUT]: 依赖右键目标解析、共享菜单、语言资源和宿主编辑命令。
 * [OUTPUT]: 提供 EditContextMenu；保存右键选区，菜单关闭归还焦点后执行命令。
 * [POS]: 桌面页面的全局右键入口；浏览器保留原生菜单，组件自行拦截的右键不接管。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Fragment, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut } from '@monkeyai/ui/components/dropdown-menu'
import { host } from '@/services/host'
import { pointAnchor } from '@/shared/ui/pointAnchor'
import { describeEditTarget, editMenuGroups, editShortcut, type EditAction, type EditMenuItem, type EditTarget } from './edit-menu'

// Electron 不带默认右键菜单，输入框右键什么都不弹。这份菜单和终端那套用同样的组件画在页面里，
// 动作仍交给宿主的原生命令：撤销栈归浏览器管，粘贴也还是真正的 paste 事件，
// composer 才能继续把剪贴板里的图片变成附件。终端自己处理右键（preventDefault），这里就不接管。

async function runEditAction(action: EditAction, target: EditTarget): Promise<void> {
  if (action === 'openLink') return host.openExternal(target.link)
  if (action === 'copyLink') return navigator.clipboard.writeText(target.link)
  if (action === 'copyImage') return target.image ? host.edit.copyImage(target.image.x, target.image.y) : undefined
  const field = target.field
  // 只读区域的复制用菜单打开时记下的文字：菜单拿走焦点后那份选区未必还在
  if (!field) return action === 'copy' ? navigator.clipboard.writeText(target.text) : undefined
  // 原生命令作用在焦点元素上，所以先把焦点和选区还回右键的那个输入框
  field.focus()
  if (target.selection) field.setSelectionRange(target.selection.start, target.selection.end)
  return host.edit.command(action)
}

export function EditContextMenu() {
  // 浏览器里有系统自带的右键菜单，这套只补桌面端缺的那一份
  if (host.kind !== 'electron') return null
  return <DesktopEditMenu />
}

function DesktopEditMenu() {
  const { t } = useTranslation()
  const [menu, setMenu] = useState<{ groups: EditMenuItem[][]; x: number; y: number } | null>(null)
  const target = useRef<EditTarget | null>(null)
  const pending = useRef<EditAction | null>(null)
  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      // 页面自己处理过右键（终端有自己的菜单）就不插手
      if (event.defaultPrevented) return
      const next = describeEditTarget(event)
      const groups = next ? editMenuGroups(next) : []
      if (!next || !groups.length) return
      event.preventDefault()
      target.current = next
      setMenu({ groups, x: event.clientX, y: event.clientY })
    }
    document.addEventListener('contextmenu', onContextMenu)
    return () => document.removeEventListener('contextmenu', onContextMenu)
  }, [])
  // 菜单彻底关掉、焦点还回去之后再执行，原生命令才有正确的作用对象
  const finish = (open: boolean) => {
    if (open) return
    const action = pending.current
    const context = target.current
    pending.current = null
    if (action && context) void runEditAction(action, context).catch(() => {})
  }
  return (
    <DropdownMenu open={menu !== null} onOpenChange={(open) => { if (!open) setMenu(null) }} onOpenChangeComplete={finish}>
      <DropdownMenuContent
        anchor={menu ? pointAnchor(menu.x, menu.y) : undefined}
        side="bottom"
        align="start"
        sideOffset={2}
        className="w-auto min-w-40"
      >
        {(menu?.groups ?? []).map((group, index) => (
          <Fragment key={index}>
            {index > 0 && <DropdownMenuSeparator />}
            {group.map((item) => {
              const shortcut = editShortcut(item.action, host.platform)
              return (
                <DropdownMenuItem key={item.action} disabled={!item.enabled} onClick={() => { pending.current = item.action }}>
                  {t('edit.' + item.action)}
                  {/* 快捷键的间距对齐终端那套菜单（ContextMenuShortcut） */}
                  {shortcut && <DropdownMenuShortcut className="pl-4 tracking-normal">{shortcut}</DropdownMenuShortcut>}
                </DropdownMenuItem>
              )
            })}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
