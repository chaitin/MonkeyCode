/**
 * [INPUT]: 依赖 @monkeyai/ui 的侧栏组件、React DOM 与隔离 DOM。
 * [OUTPUT]: 验证独立 rail 插槽、逐帧合并和局部预览、边界去重、松手前未绘制的最终宽度，以及取消和卸载清理；保留单击不折叠与折叠态先钉开。
 * [POS]: 侧栏手柄交互回归；布局几何由替身给定，样式不参与。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader } from './helpers/load-source.ts'
import { UI_TEST_TIMEOUT } from './helpers/timeouts.ts'

const require = createRequire(import.meta.url)

// 手柄一直画着调宽光标，用户照着拖却没反应就是 bug：这里把"拖"和"点"两条路都走一遍。
test('侧栏手柄：拖动调宽并在松手时保存，单击不切换折叠，折叠态拖动先钉开', { timeout: UI_TEST_TIMEOUT }, async t => {
  const dom = createMarkdownDom()
  // jsdom 没有 PointerEvent；React 只按事件名分发，再从原生事件上读 pointerId
  const win = window as any
  win.PointerEvent = class PointerEvent extends win.MouseEvent {
    pointerId: number
    pointerType: string
    constructor(type: string, init: Record<string, unknown> = {}) {
      super(type, init)
      this.pointerId = (init.pointerId as number) ?? 0
      this.pointerType = (init.pointerType as string) ?? 'mouse'
    }
  }
  const { createRoot } = await import('react-dom/client')
  const Pass = ({ children }: React.PropsWithChildren) => React.createElement(React.Fragment, null, children)
  const dependencies: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    cn: { cn: (...args: unknown[]) => args.flat().filter(a => typeof a === 'string').join(' ') },
    'class-variance-authority': { cva: () => () => '' },
    '@base-ui/react/merge-props': { mergeProps: Object.assign },
    '@base-ui/react/use-render': { useRender: () => null },
    '@monkeyai/ui/hooks/use-mobile': { useIsMobile: () => false },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
  }
  for (const name of ['button', 'input', 'separator', 'sheet', 'skeleton', 'tooltip']) dependencies['@monkeyai/ui/components/' + name] = new Proxy({}, { get: () => Pass })
  dependencies['@monkeyai/ui/components/button'] = { Button: ({ variant, size, ...props }: any) => React.createElement('button', props) }
  const loader = createSourceLoader(dependencies)
  const { SidebarProvider, Sidebar, SidebarRail, SidebarTrigger } = loader.load(fileURLToPath(new URL('../../../packages/ui/src/components/sidebar.tsx', import.meta.url)))

  const widths: number[] = []
  const opens: boolean[] = []
  function Harness({ initialOpen, resizable }: { initialOpen: boolean; resizable: boolean }) {
    const [open, setOpen] = React.useState(initialOpen)
    return React.createElement(
      SidebarProvider,
      { open, onOpenChange: (next: boolean) => { opens.push(next); setOpen(next) } },
      React.createElement(Sidebar, { collapsible: 'icon', rail: React.createElement(SidebarRail, resizable ? { onResize: (width: number) => widths.push(width), minWidth: 200, maxWidth: 480 } : {}) }, React.createElement(SidebarTrigger)),
    )
  }
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  // 先卸载再关 DOM：after 钩子按注册顺序执行
  t.after(async () => { await React.act(async () => root.unmount()); container.remove(); dom.close() })
  const mount = async (props: { initialOpen: boolean; resizable: boolean }) => {
    await React.act(async () => root.render(React.createElement(Harness, { key: JSON.stringify(props), ...props })))
    const wrapper = container.querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')!
    const sidebar = container.querySelector<HTMLElement>('[data-slot="sidebar"]')!
    const panel = container.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!
    const rail = container.querySelector<HTMLElement>('[data-slot="sidebar-rail"]')!
    assert.equal(rail.parentElement, panel, '手柄挂在侧栏定位层，不进入内容和壁纸裁切层')
    // jsdom 不算布局：侧栏当前 256px 宽
    panel.getBoundingClientRect = () => ({ width: 256, height: 800, left: 0, top: 0, right: 256, bottom: 800, x: 0, y: 0, toJSON() {} }) as DOMRect
    return { wrapper, sidebar, rail }
  }
  const pointer = async (target: EventTarget, type: string, clientX: number, paint = true) => {
    await React.act(async () => { target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, clientX, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 7 })) })
    if (paint) await dom.settle()
  }
  const click = async (target: EventTarget) => {
    await React.act(async () => { target.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })) })
  }
  const width = (wrapper: HTMLElement) => wrapper.querySelector<HTMLElement>('[data-slot="sidebar"]')?.style.getPropertyValue('--sidebar-width') || wrapper.style.getPropertyValue('--sidebar-width')
  const shield = () => [...document.body.children].find(node => node !== container && (node as HTMLElement).style.cursor === 'col-resize')

  // 展开态：抖动不算拖，过了阈值开始跟手，两头夹在范围内，松手只保存一次，补上来的 click 不折叠
  let { wrapper, sidebar, rail } = await mount({ initialOpen: true, resizable: true })
  assert.equal(width(wrapper), '16rem', '组件默认宽度')
  await pointer(rail, 'pointerdown', 256)
  await pointer(window, 'pointermove', 258)
  assert.equal(width(wrapper), '16rem', '2px 的抖动还算点击')
  assert.equal(sidebar.hasAttribute('data-resizing'), false)
  await pointer(window, 'pointermove', 316)
  assert.equal(width(wrapper), '316px')
  assert.ok(sidebar.hasAttribute('data-resizing'), '拖动中关掉宽度过渡')
  assert.ok(shield(), '拖动中有全页遮罩稳定光标')
  await pointer(window, 'pointermove', 1000)
  assert.equal(width(wrapper), '480px', '不超过 maxWidth')
  await pointer(window, 'pointermove', 100)
  assert.equal(width(wrapper), '200px', '不小于 minWidth')
  await pointer(window, 'pointermove', 350)
  assert.deepEqual(widths, [], '拖动中不保存')
  await pointer(window, 'pointerup', 350)
  assert.deepEqual(widths, [350], '松手保存最终宽度')
  assert.equal(width(wrapper), '350px', '松手后宽度留在拖到的位置')
  assert.equal(sidebar.hasAttribute('data-resizing'), false)
  assert.equal(shield(), undefined, '遮罩撤掉')
  await click(rail)
  assert.deepEqual(opens, [], '拖完补上来的 click 不切换折叠')
  await click(rail)
  assert.deepEqual(opens, [], '普通点击不折叠')
  await pointer(rail, 'pointerdown', 350)
  await pointer(window, 'pointermove', 352)
  await pointer(window, 'pointerup', 352)
  await click(rail)
  assert.deepEqual(opens, [], '轻微抖动后松手不折叠')
  const trigger = container.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]')!
  await click(trigger)
  assert.equal(sidebar.dataset.state, 'collapsed', '专门按钮仍可收起')
  await click(rail)
  assert.equal(sidebar.dataset.state, 'collapsed', '折叠态单击边缘也不展开')
  await click(trigger)
  assert.equal(sidebar.dataset.state, 'expanded', '专门按钮仍可展开')
  assert.deepEqual(widths, [350], '点击不碰宽度')

  // 折叠态：拖动先把侧栏钉开再调宽；窗口失焦取消拖动，宽度退回按下前的值，不保存
  opens.length = 0
  ;({ wrapper, sidebar, rail } = await mount({ initialOpen: false, resizable: true }))
  assert.equal(sidebar.dataset.state, 'collapsed')
  await pointer(rail, 'pointerdown', 256)
  await pointer(window, 'pointermove', 300)
  assert.deepEqual(opens, [true], '折叠态拖动先展开')
  assert.equal(width(wrapper), '300px')
  await React.act(async () => { window.dispatchEvent(new win.Event('blur')) })
  assert.equal(width(wrapper), '16rem', '取消后回到按下前的宽度')
  assert.deepEqual(widths, [350], '取消不保存')
  assert.equal(sidebar.hasAttribute('data-resizing'), false)
  assert.equal(shield(), undefined)

  // 不接 onResize 时既不调宽，也不因单击切换折叠
  opens.length = 0
  ;({ wrapper, sidebar, rail } = await mount({ initialOpen: true, resizable: false }))
  await pointer(rail, 'pointerdown', 256)
  await pointer(window, 'pointermove', 400)
  await pointer(window, 'pointerup', 400)
  assert.equal(width(wrapper), '16rem')
  assert.equal(sidebar.hasAttribute('data-resizing'), false)
  await click(rail)
  assert.deepEqual(opens, [], '没有 onResize 时点击也不切换')

  ;({ wrapper, sidebar, rail } = await mount({ initialOpen: true, resizable: true }))
  // 同一帧多次移动只应用最新位置，主区不继承逐帧变化的宽度变量。
  await pointer(rail, 'pointerdown', 256)
  for (let x = 300; x < 320; x++) await pointer(window, 'pointermove', x, false)
  assert.equal(width(wrapper), '16rem', '下一帧前不重复写样式')
  await dom.settle()
  assert.equal(width(wrapper), '319px', '一帧使用最新位置')
  assert.equal(wrapper.style.getPropertyValue('--sidebar-width'), '16rem', '拖动不改整个壳层的继承变量')

  // 统计实际样式写入，而不只验证请求了多少个动画帧。
  const writes: string[] = []
  const setProperty = sidebar.style.setProperty.bind(sidebar.style)
  sidebar.style.setProperty = (name, value, priority) => {
    if (name === '--sidebar-width') writes.push(value ?? '')
    setProperty(name, value, priority)
  }
  for (let x = 320; x < 340; x++) await pointer(window, 'pointermove', x, false)
  await dom.settle()
  assert.deepEqual(writes, ['339px'], '二十次移动只写一次宽度')
  await pointer(window, 'pointermove', 1000)
  writes.length = 0
  await pointer(window, 'pointermove', 1100)
  await pointer(window, 'pointermove', 1200)
  assert.deepEqual(writes, [], '到达宽度上限后不重复写相同值')

  const saved = [...widths]
  await pointer(window, 'pointermove', 350, false)
  await pointer(window, 'pointerup', 350, false)
  assert.deepEqual(widths, [...saved, 350], '松手早于下一帧也保存最新位置')
  assert.equal(wrapper.style.getPropertyValue('--sidebar-width'), '350px')
  assert.equal(sidebar.style.getPropertyValue('--sidebar-width'), '', '松手移除临时宽度')
  writes.length = 0
  await dom.settle()
  assert.deepEqual(writes, [], '松手取消未执行帧')

  for (const cancel of ['pointercancel', 'blur']) {
    await pointer(rail, 'pointerdown', 256)
    await pointer(window, 'pointermove', 320)
    await pointer(window, 'pointermove', 360, false)
    if (cancel === 'blur') await React.act(async () => { window.dispatchEvent(new win.Event('blur')) })
    else await pointer(window, cancel, 360, false)
    writes.length = 0
    await dom.settle()
    assert.equal(width(wrapper), '350px', cancel + ' 恢复保存的宽度')
    assert.equal(sidebar.style.getPropertyValue('--sidebar-width'), '')
    assert.equal(sidebar.hasAttribute('data-resizing'), false)
    assert.equal(shield(), undefined)
    assert.deepEqual(widths, [...saved, 350], cancel + ' 不提交')
    assert.deepEqual(writes, [], cancel + ' 不留下迟到的宽度更新')
  }

  await pointer(rail, 'pointerdown', 256)
  await pointer(window, 'pointermove', 400, false)
  await React.act(async () => root.render(null))
  writes.length = 0
  await dom.settle()
  assert.deepEqual(writes, [], '卸载取消未执行帧')
  assert.deepEqual(widths, [...saved, 350], '卸载不提交宽度')
  assert.equal(sidebar.hasAttribute('data-resizing'), false)
  assert.equal(sidebar.style.getPropertyValue('--sidebar-width'), '')
  assert.equal(shield(), undefined)
})
