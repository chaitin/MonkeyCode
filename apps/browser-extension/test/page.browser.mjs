/**
 * [INPUT]: 依赖 node:test、本地 HTTP fixture、esbuild 与工作区 Playwright；需要 Chrome 或指定浏览器路径。
 * [OUTPUT]: 验证真实 CDP 中自定义菜单、快照预算、引用失效、OOPIF 与 Shadow DOM 祖先状态。
 * [POS]: 页面执行器的浏览器回归；加载按扩展目标构建的代码，覆盖替身测试无法验证的浏览器行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
body { margin: 20px; font: 16px sans-serif; }
nav > div, nav > span, #overview, #disabled { display: inline-block; padding: 12px; }
.delegated, button span, #disabled, input { cursor: pointer; }
</style></head><body>
<nav id="nav"><div class="delegated" data-panel="stats"><span>统计报表</span></div><span id="logs">日志分析</span><div id="security">安全管理</div><div class="delegated" data-panel="monitor"><span>系统监控</span></div><div class="delegated" data-panel="settings"><span>系统设置</span></div></nav>
<div id="overview">防护状态总览</div><button id="native"><span>查看详情</span></button>
<input aria-label="普通输入"><input type="password" aria-label="密码" value="PRIVATE-VALUE">
<p>普通正文</p><p id="result">尚未点击</p><div id="disabled" aria-disabled="true">禁用菜单</div>
<div style="display:none" onclick="record('hidden')">隐藏菜单</div>
<div style="opacity:0"><span style="cursor:pointer" onclick="record('transparent')">透明菜单</span></div>
<div id="shadow"></div><iframe name="child" src="/child" style="display:block;width:600px;height:160px;margin-top:20px;border:4px solid"></iframe>
<script>
window.clicks = [];
function record(value) { clicks.push(value); document.querySelector('#result').textContent = value; }
document.querySelector('#nav').addEventListener('click', event => { const item = event.target.closest('[data-panel]'); if (item) record(item.dataset.panel); });
document.querySelector('#security').addEventListener('click', () => record('security'));
document.querySelector('#logs').onclick = () => record('logs');
document.querySelector('#overview').addEventListener('click', () => record('overview'));
document.querySelector('#native').onclick = () => record('native');
document.querySelector('#disabled').onclick = () => record('disabled');
document.querySelector('input[type=password]').onclick = () => record('password');
const shadow = document.querySelector('#shadow').attachShadow({ mode: 'closed' });
shadow.innerHTML = '<div style="display:inline-block;padding:12px;cursor:pointer">影子菜单</div>';
shadow.querySelector('div').addEventListener('click', () => record('shadow'));
</script></body></html>`

let browser, server, url, BrowserPageController
before(async () => {
  const output = await build({ entryPoints: [fileURLToPath(new URL('../src/page.ts', import.meta.url))], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'chrome125' })
  const bundle = await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].text).toString('base64'))
  BrowserPageController = bundle.BrowserPageController
  browser = await chromium.launch({ headless: true, args: ['--site-per-process'], ...(process.env.MONKEYAI_BROWSER_EXECUTABLE ? { executablePath: process.env.MONKEYAI_BROWSER_EXECUTABLE } : { channel: 'chrome' }) })
  server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    if (request.url === '/cross') {
      response.end('<!doctype html><div style="display:inline-block;padding:20px;cursor:pointer" onclick="document.body.dataset.clicked=\'yes\'">跨域菜单</div>')
      return
    }
    response.end(request.url === '/child' ? '<!doctype html><div style="display:inline-block;padding:20px;cursor:pointer" onclick="parent.record(\'frame\')">框架菜单</div>' : html)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  url = 'http://127.0.0.1:' + server.address().port
})
after(async () => {
  await browser?.close()
  if (server) await new Promise(resolve => server.close(resolve))
})

async function fixture(t) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  t.after(() => context.close())
  const page = await context.newPage()
  await page.goto(url)
  const session = await context.newCDPSession(page)
  const childSessions = new Map()
  const inputs = []
  const cdp = {
    tab: async () => ({ url: page.url(), title: await page.title() }),
    send: async (_tabId, method, params, sessionId) => {
      const target = sessionId ? childSessions.get(sessionId) : session
      assert.ok(target, '未知 CDP 会话：' + sessionId)
      if (method.startsWith('Input.')) inputs.push({ method, params })
      return target.send(method, params)
    },
  }
  const controller = new BrowserPageController(cdp, { id: 'grant', tabId: 1, revision: 1, expiresAt: Date.now() + 60_000 })
  await controller.initialize()
  const execute = (tool, args = {}) => controller.execute(tool, { tabId: 'tab', ...args }, 1, Date.now() + 10_000, new AbortController().signal)
  const snapshot = async args => (await execute('browser_snapshot', args)).data
  const reference = (observed, name) => {
    const matches = observed.nodes.filter(node => node.name === name && node.ref)
    assert.equal(matches.length, 1, JSON.stringify({ name, targets: observed.nodes.filter(node => node.ref).slice(0, 30).map(node => ({ ...node, name: node.name.slice(0, 128) })) }))
    return { snapshotId: observed.snapshotId, ref: matches[0].ref }
  }
  const attachFrame = async frame => {
    const id = frame.name()
    childSessions.set(id, await context.newCDPSession(frame))
    await controller.attachedFrame(id)
  }
  return { page, execute, snapshot, reference, inputs, attachFrame }
}

test('无角色的顶部导航和侧边菜单获得引用，原生按钮和输入继续可用', async t => {
  const f = await fixture(t), observed = await f.snapshot()
  for (const label of ['安全管理', '日志分析', '统计报表', '系统监控', '系统设置', '防护状态总览']) {
    await f.execute('browser_click', f.reference(observed, label))
  }
  assert.deepEqual(await f.page.evaluate(() => window.clicks), ['security', 'logs', 'stats', 'monitor', 'settings', 'overview'])
  await f.execute('browser_click', f.reference(observed, '查看详情'))
  assert.equal(await f.page.evaluate(() => window.clicks.at(-1)), 'native')
  const fill = await f.execute('browser_fill', { ...f.reference(observed, '普通输入'), text: '演示内容' })
  assert.equal(fill.data.valueMatches, true)
  assert.equal(await f.page.locator('input[aria-label="普通输入"]').inputValue(), '演示内容')
  for (const label of ['普通正文', '隐藏菜单', '透明菜单']) assert.ok(!observed.nodes.some(node => node.name === label && node.ref), label)
  assert.ok(!observed.nodes.some(node => node.role === 'clickable' && node.name === '密码'), '密码框不能被 DOM 补充逻辑重新编号')
  const password = observed.nodes.find(node => node.name === '密码' && node.ref)
  if (password) {
    const before = f.inputs.length
    await assert.rejects(f.execute('browser_fill', { snapshotId: observed.snapshotId, ref: password.ref, text: '禁止填写' }), /unsupported_target/)
    assert.equal(f.inputs.length, before)
  }
  assert.ok(!JSON.stringify(observed).includes('PRIVATE-VALUE'))
  assert.ok(!observed.nodes.some(node => node.role === 'clickable' && node.name.includes('统计报表') && node.name.includes('系统设置')), '事件委托根节点不重复编号')
})

test('自定义目标改名或替换后，旧引用不会发送点击', async t => {
  const f = await fixture(t), observed = await f.snapshot(), args = f.reference(observed, '安全管理')
  await f.page.locator('#security').evaluate(node => { node.textContent = '删除全部' })
  await assert.rejects(f.execute('browser_click', args), /stale_ref/)
  await f.page.locator('#security').evaluate(node => { node.textContent = '安全管理'; node.replaceWith(node.cloneNode(true)) })
  await assert.rejects(f.execute('browser_click', args))
  assert.equal(f.inputs.length, 0)
  assert.deepEqual(await f.page.evaluate(() => window.clicks), [])
})

test('自定义目标被遮挡或禁用时不发送点击，正文引用也不能凭空构造', async t => {
  const f = await fixture(t), observed = await f.snapshot()
  assert.equal(observed.nodes.find(node => node.name === '禁用菜单' && node.ref).disabled, true)
  await assert.rejects(f.execute('browser_click', f.reference(observed, '禁用菜单')), /target_not_interactable/)
  await f.page.locator('#security').evaluate(node => {
    const rect = node.getBoundingClientRect(), cover = document.createElement('div')
    Object.assign(cover.style, { position: 'fixed', zIndex: '9999', left: rect.x + 'px', top: rect.y + 'px', width: rect.width + 'px', height: rect.height + 'px', background: 'white' })
    document.body.append(cover)
  })
  await assert.rejects(f.execute('browser_click', f.reference(observed, '安全管理')), /target_not_interactable/)
  await f.page.locator('#nav').evaluate(node => { node.style.opacity = '0' })
  await assert.rejects(f.execute('browser_click', f.reference(observed, '系统监控')), /target_not_interactable/)
  await assert.rejects(f.execute('browser_click', { snapshotId: observed.snapshotId, ref: '普通正文' }), /stale_ref/)
  assert.equal(f.inputs.length, 0)
})

test('关闭的 Shadow DOM 和指定 iframe 内的自定义菜单可以点击，引用不跨 frame', async t => {
  const f = await fixture(t), observed = await f.snapshot()
  await f.execute('browser_click', f.reference(observed, '影子菜单'))
  assert.ok(!observed.nodes.some(node => node.name === '框架菜单' && node.ref))
  const frames = (await f.execute('browser_frames')).data, child = frames.find(frame => frame.name === 'child')
  assert.ok(child)
  const inside = await f.snapshot({ frameId: child.id })
  assert.ok(!inside.nodes.some(node => node.name === '安全管理' && node.ref))
  await f.execute('browser_click', f.reference(inside, '框架菜单'))
  assert.deepEqual(await f.page.evaluate(() => window.clicks), ['shadow', 'frame'])
  await assert.rejects(f.execute('browser_click', f.reference(observed, '安全管理')), /stale_ref/)
})

test('额外 DOM 目标达到上限时，快照明确报告截断', async t => {
  const f = await fixture(t)
  await f.page.evaluate(() => {
    document.body.replaceChildren()
    for (let index = 0; index < 205; index++) {
      const node = document.createElement('div')
      node.textContent = '菜单 ' + index
      node.style.cursor = 'pointer'
      document.body.append(node)
    }
  })
  const observed = await f.snapshot()
  assert.equal(observed.nodes.filter(node => node.ref && node.role === 'clickable').length, 200)
  assert.equal(observed.truncated, true)
  assert.equal(observed.omitted, 5)
})

test('菜单内的无名装饰图标不会挤掉菜单本身的引用', async t => {
  const f = await fixture(t)
  await f.page.locator('#security').evaluate(node => {
    node.style.cursor = 'pointer'
    node.innerHTML = '安全管理 <svg width="16" height="16"><path d="M0 0 L16 0 L8 16 Z"></path></svg>'
  })
  const observed = await f.snapshot()
  await f.execute('browser_click', f.reference(observed, '安全管理'))
  assert.deepEqual(await f.page.evaluate(() => window.clicks), ['security'])
})

for (const [kind, count, length] of [['节点', 1100, 0], ['字节', 400, 30]]) {
  test(`正文达到${kind}上限时，自定义菜单仍有可用引用`, async t => {
    const f = await fixture(t)
    await f.page.evaluate(({ count, length }) => {
      for (let index = 0; index < count; index++) {
        const text = document.createElement('p')
        text.textContent = '正文'.repeat(length) + index
        document.body.append(text)
      }
    }, { count, length })
    const observed = await f.snapshot()
    assert.equal(observed.truncated, true)
    assert.ok(observed.nodes.length <= 1000)
    assert.ok(observed.nodes.reduce((size, node) => size + Buffer.byteLength(JSON.stringify(node)), 0) <= 60 * 1024)
    await f.execute('browser_click', f.reference(observed, '安全管理'))
    await f.execute('browser_click', f.reference(observed, '查看详情'))
    assert.deepEqual(await f.page.evaluate(() => window.clicks), ['security', 'native'])
  })
}

test('Shadow DOM 的宿主被禁用后，旧引用不能继续点击内部菜单', async t => {
  const f = await fixture(t), observed = await f.snapshot()
  await f.page.locator('#shadow').evaluate(node => node.setAttribute('aria-disabled', 'true'))
  await assert.rejects(f.execute('browser_click', f.reference(observed, '影子菜单')), /target_not_interactable/)
  assert.equal(f.inputs.length, 0)
})

test('跨进程 iframe 的自定义菜单使用自己的 CDP 会话与文档引用', async t => {
  const f = await fixture(t)
  await f.page.evaluate(src => new Promise(resolve => {
    const iframe = document.createElement('iframe')
    iframe.name = 'cross'
    iframe.src = src
    iframe.style.cssText = 'display:block;width:600px;height:160px;border:4px solid'
    iframe.onload = () => resolve()
    document.body.append(iframe)
  }), url.replace('127.0.0.1', 'localhost') + '/cross')
  const child = f.page.frames().find(frame => frame.name() === 'cross')
  assert.ok(child)
  await f.attachFrame(child)
  const frames = (await f.execute('browser_frames')).data, frame = frames.find(frame => frame.name === 'cross')
  assert.ok(frame?.allowed)
  assert.equal(frame.main, false)
  const root = await f.snapshot()
  assert.ok(!root.nodes.some(node => node.name === '跨域菜单' && node.ref))
  const observed = await f.snapshot({ frameId: frame.id })
  await f.execute('browser_click', f.reference(observed, '跨域菜单'))
  assert.equal(await child.locator('body').getAttribute('data-clicked'), 'yes')
})
