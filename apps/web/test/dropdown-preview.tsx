/**
 * [INPUT]: 真实主题、选择框、菜单、弹窗、SelectField 与积分组件；本地固定选项。
 * [OUTPUT]: 冰川蓝/质感灰下拉样式及真实锚点、边缘翻转、滚动和顶层容器验收页。
 * [POS]: 仅测试，不连接账号，不保存偏好，不调用模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@monkeyai/ui/components/select'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent, DropdownMenuItem } from '@monkeyai/ui/components/dropdown-menu'
import { Dialog, DialogTrigger, DialogContent, DialogTitle } from '@monkeyai/ui/components/dialog'
import { TooltipProvider } from '@monkeyai/ui/components/tooltip'
import { ThemeProvider } from '../src/shared/theme/ThemeProvider'
import { usePrefs, type Theme } from '../src/shared/prefs/store'
import { SelectField } from '../src/shared/ui/SelectField'
import { BillingPanel } from '../src/features/billing/BillingPanel'
import { ImagePromptComposer } from '../src/features/design-canvas/ImageTools'
import type { ModelListing, ImageCanvasNode } from '@monkeyai/protocol'
import { initI18n } from '../src/shared/i18n'
import '../src/app/styles.css'
import '../src/features/design-canvas/design-canvas.css'
import '../src/features/sessions/composer.css'
import '../src/widgets/session-controls/session-controls.css'
import '../src/app/emboss.css'

await initI18n('zh-CN')
const params = new URLSearchParams(location.search)
usePrefs.setState({ theme: (params.get('theme') ?? 'textured-gray') as Theme })
const items = [
  { value: 'today', label: '今天' }, { value: '7d', label: '近 7 天' }, { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部时间' }, { value: 'custom', label: '自定义时间' },
]
const imageNode: ImageCanvasNode = { id: 'image-preview', type: 'image', x: 0, y: 0, width: 1024, height: 1024, zIndex: 1, source: '', empty: true }
const imageModels: ModelListing[] = ['图片模型一', '图片模型二'].map((name, i) => ({ id: `image-${i}`, model: `image-${i}`, display_name: name, protocol: 'image_generation', kind: 'image', source: 'system', ready: true, ownership_type: 'system', user: { id: 'preview', name: '预览', email: 'preview@example.invalid' }, credit_multiplier: 1, supports_vision: false, context_window_tokens: 0, max_output_tokens: 0, image_config: { aspect_ratios: ['1:1', '16:9'], qualities: ['1K', '2K'] } }))
const manyItems = Array.from({ length: 40 }, (_, i) => ({ value: `item-${i}`, label: `列表选项 ${i + 1}` }))
function Picker({ name, long = false, triggerClassName, menuClassName, align }: { name: string; long?: boolean; triggerClassName?: string; menuClassName?: string; align?: 'start' | 'end' }) {
  const [value, setValue] = useState(long ? 'item-30' : '30d')
  const options = long ? manyItems : items
  return <Select items={options} value={value} onValueChange={value => { if (value) setValue(value) }}>
    <SelectTrigger aria-label={name} className={triggerClassName} size="sm" style={{ width: 128 }}><SelectValue /></SelectTrigger>
    <SelectContent className={menuClassName} align={align}>
      {options.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
    </SelectContent>
  </Select>
}
function Menu() {
  const [value, setValue] = useState('30d')
  return <DropdownMenu><DropdownMenuTrigger className="composer-tool" aria-label="工具栏下拉" style={{ minWidth: 128, height: 32 }}>近 30 天 ⌄</DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="composer-menu" style={{ width: 180 }}>
      <DropdownMenuRadioGroup value={value} onValueChange={setValue}>{items.map(item => <DropdownMenuRadioItem key={item.value} value={item.value}>{item.label}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup>
      <DropdownMenuSub><DropdownMenuSubTrigger>更多格式</DropdownMenuSubTrigger><DropdownMenuSubContent><DropdownMenuItem>PNG</DropdownMenuItem><DropdownMenuItem>JPG</DropdownMenuItem></DropdownMenuSubContent></DropdownMenuSub>
      <DropdownMenuItem variant="destructive">删除</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
}
function Preview() {
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null)
  const [nativeValue, setNativeValue] = useState('30d')
  return <ThemeProvider><TooltipProvider><main style={{ padding: 24, minHeight: '100vh', background: 'var(--background)', color: 'var(--foreground)' }}>
    <nav className="flex flex-wrap gap-2 mb-5">{(['light', 'dark', 'century-blue', 'textured-gray'] as const).map(theme => <button key={theme} data-test-theme={theme} onClick={() => usePrefs.setState({ theme })}>{theme}</button>)}</nav>
    <section className="flex flex-wrap gap-4 mb-6">
      <Picker name="默认选择框" /><Picker name="媒体选择框" triggerClassName="canvas-select-trigger" menuClassName="canvas-select-menu" />
      <Select disabled value="30d" items={items}><SelectTrigger aria-label="禁用下拉" size="sm"><SelectValue /></SelectTrigger><SelectContent>{items.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent></Select>
    </section>
    <section style={{ position: 'fixed', top: 92, right: 12, zIndex: 2 }}><Menu /></section>
    <section data-test-scroll style={{ width: 'min(300px,100%)', height: 150, overflow: 'auto', border: '1px solid var(--border)' }}>
      <div style={{ height: 500, padding: '44px 12px', transform: 'translateZ(0)' }}><Picker name="滚动容器下拉" /></div>
    </section>
    <section className="mt-6 flex gap-4 flex-wrap">
      <Dialog><DialogTrigger>打开设置弹窗</DialogTrigger><DialogContent><DialogTitle>设置下拉验收</DialogTitle><Picker name="设置弹窗下拉" long /></DialogContent></Dialog>
      <button onClick={() => portalContainer?.showPopover()}>打开原生顶层</button>
    </section>
    <div ref={setPortalContainer} popover="manual" style={{ position: 'fixed', inset: 'auto 18px 90px auto', padding: 20, background: 'var(--background)', border: '1px solid var(--border)' }}>
      <button onClick={() => portalContainer?.hidePopover()}>关闭原生顶层</button>
      <SelectField value={nativeValue} options={items} label="顶层媒体下拉" onChange={setNativeValue} portalContainer={portalContainer} />
      <DropdownMenu><DropdownMenuTrigger aria-label="顶层菜单">操作 ⌄</DropdownMenuTrigger><DropdownMenuContent portalContainer={portalContainer} align="start"><DropdownMenuItem>保存</DropdownMenuItem><DropdownMenuItem>取消</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
    </div>
    <section style={{ position: 'fixed', bottom: 12, left: 24, zIndex: 2 }}><Picker name="底部下拉" long /></section>
    <section className="mt-6" style={{ maxWidth: 800 }}><BillingPanel ready={false} onSignIn={() => {}} /></section>
    <section className="mt-6" style={{ maxWidth: 360 }}><ImagePromptComposer node={imageNode} models={imageModels} /></section>
  </main></TooltipProvider></ThemeProvider>
}
createRoot(document.getElementById('root')!).render(<Preview />)
