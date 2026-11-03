/**
 * [INPUT]: 真实主题、选择框、菜单、弹窗、SelectField 与积分组件；本地固定选项。
 * [OUTPUT]: 下拉、浏览器单行菜单与三种输入框的样式验收；图片模型按预览画布记忆，composers 场景支持视频脚本参考绑定状态。
 * [POS]: 仅测试，不连接账号，不保存偏好，不调用模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef, useState } from 'react'
import { DesignBrowserChrome } from '../src/features/workspace/DesignBrowserChrome'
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
import { VideoPromptComposer } from '../src/features/design-canvas/VideoTools'
import { ConversationComposer } from '../src/features/sessions/ConversationComposer'
import type { ModelListing, ImageCanvasNode } from '@monkeyai/protocol'
import { initI18n } from '../src/shared/i18n'
import '../src/app/styles.css'
import '../src/features/design-canvas/design-canvas.css'
import '../src/shared/ui/composer.css'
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
  const addressRef = useRef<HTMLInputElement>(null)
  if (params.has('browser-menu')) {
    const noop = () => {}
    return <ThemeProvider><main style={{ padding: 12 }}>
      <DesignBrowserChrome state={{ accountId: 'preview', sessionId: 'preview', url: 'https://example.invalid', title: '预览', loading: false, canGoBack: false, canGoForward: false }}
        url="" addressRef={addressRef} tabs={[]} activeTabId="" onUrl={noop} onNavigate={noop} onAction={noop} onShowCanvas={noop} onNewTab={noop} onSelectTab={noop} onCloseTab={noop}
        onCapture={noop} onOpenExternal={noop} onCopy={noop} bookmarked={false} onImportCookies={noop} importCookiesLabel={params.get('label') ?? '导入本机 Cookie'} />
    </main></ThemeProvider>
  }
  if (params.has('composers')) {
    const videoModel: ModelListing = { ...imageModels[0]!, kind: 'video', protocol: 'video_generation', image_config: undefined, video_config: { modes: ['text_to_video', 'first_last_to_video'], params: [], defaults: {}, references: [], reference_modes: [], prompt_max_characters: 2000 } }
    return <ThemeProvider><TooltipProvider><main style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,360px),1fr))', alignItems: 'start', gap: 24, padding: 24, minHeight: '100vh', background: 'var(--background)' }}>
      <section data-composer="conversation"><ConversationComposer draftKey="canvas-composer-style-preview" appearance="canvas" mode="auto" onModeChange={() => {}} modelControl={<span>模型</span>} onSubmit={async () => {}} /></section>
      <section data-composer="image"><ImagePromptComposer sessionId="preview" node={imageNode} models={imageModels} onSubmit={() => {}} /></section>
      <section data-composer="video"><VideoPromptComposer sessionId="preview" node={{ id: 'video-preview', type: 'video', empty: true, x: 0, y: 0, width: 800, height: 450, zIndex: 0 }} models={[videoModel]} textOptions={[{ id: 'script-preview', title: '分镜 01', content: '## 分镜 01\n- 输入参考图：REF-room（顺序：1）· assets/images/room.png《room》（用途：地理；控制：本镜；不得控制：其他状态）\n### 可复制提示词\n> 镜头缓慢向前推进。' }]} onSubmit={() => {}} /></section>
    </main></TooltipProvider></ThemeProvider>
  }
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
    <section className="mt-6" style={{ maxWidth: 360 }}><ImagePromptComposer sessionId="preview" node={imageNode} models={imageModels} /></section>
  </main></TooltipProvider></ThemeProvider>
}
createRoot(document.getElementById('root')!).render(<Preview />)
