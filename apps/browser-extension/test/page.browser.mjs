/**
 * [INPUT]: 依赖 node:test、本地 HTTP fixture、esbuild 与工作区 Playwright；需要 Chrome 或指定浏览器路径。
 * [OUTPUT]: 验证真实 CDP 的密码与表单、正文与搜索提取、键鼠与脚本、快照预算、跨 frame 引用和 OOPIF 输入路由。
 * [POS]: 页面执行器的浏览器回归；加载按扩展目标构建的代码，覆盖替身测试无法验证的浏览器行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { readPageText, readSearchContent } from '../src/content.ts'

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

async function fixture(t, mac) {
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
      if (method.startsWith('Input.')) inputs.push({ method, params, sessionId })
      return target.send(method, params)
    },
  }
  const controller = new BrowserPageController(cdp, { id: 'grant', tabId: 1, revision: 1, expiresAt: Date.now() + 60_000 }, mac)
  page.on('dialog', () => {})
  session.on('Page.javascriptDialogOpening', event => controller.openDialog(event))
  session.on('Page.javascriptDialogClosed', () => controller.closeDialog())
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
  return { page, controller, execute, snapshot, reference, inputs, attachFrame }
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
  assert.ok(password, '密码框必须提供可填写引用')
  assert.equal(password.protected, true)
  assert.equal(password.value, undefined)
  const result = await f.execute('browser_fill', { snapshotId: observed.snapshotId, ref: password.ref, text: 'user-provided-password' })
  assert.equal(result.data.valueMatches, true)
  assert.equal(await f.page.locator('input[type=password]').inputValue(), 'user-provided-password')
  const filled = await f.snapshot()
  assert.ok(!JSON.stringify(filled).includes('user-provided-password'))
  assert.equal(filled.nodes.find(node => node.name === '普通输入' && node.ref).value, '演示内容')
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
  await f.execute('browser_click', f.reference(observed, '安全管理'))
  assert.equal(await f.page.evaluate(() => window.clicks.at(-1)), 'security')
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
  assert.ok(f.inputs.filter(input => input.method === 'Input.dispatchMouseEvent').every(input => input.sessionId === 'cross'), 'OOPIF 鼠标输入必须发给该 frame 的 CDP 会话')
})

test('结构化表单值、组合键和长正文可以完整读取与填写', async t => {
  const f = await fixture(t)
  await f.page.evaluate(() => {
    document.body.innerHTML = '<label>日期<input type="date" aria-label="日期"></label><label>时间<input type="time" aria-label="时间"></label><input type="range" aria-label="范围" min="100" max="1000" step="50"><select aria-label="状态"><option value="draft">草稿</option><option value="done">完成</option></select><input aria-label="快捷键"><p id="body"></p>'
    document.querySelector('#body').textContent = '正文'.repeat(20000)
    window.events = []
    document.addEventListener('change', event => window.events.push(event.target.value))
  })
  const observed = await f.snapshot()
  for (const [name, text] of [['日期', '2026-10-23'], ['时间', '12:34'], ['范围', '500']]) {
    assert.equal((await f.execute('browser_fill', { ...f.reference(observed, name), text })).data.valueMatches, true)
  }
  assert.equal((await f.execute('browser_select', { ...f.reference(observed, '状态'), values: ['done'] })).data.valueMatches, true)
  assert.deepEqual(await f.page.evaluate(() => window.events), ['2026-10-23', '12:34', '500', 'done'])
  await f.execute('browser_click', f.reference(observed, '快捷键'))
  await f.execute('browser_press_key', { snapshotId: observed.snapshotId, key: 'a' })
  await f.execute('browser_press_key', { snapshotId: observed.snapshotId, key: 'Space' })
  await f.execute('browser_press_key', { snapshotId: observed.snapshotId, key: 'Shift+b' })
  assert.equal(await f.page.locator('[aria-label="快捷键"]').inputValue(), 'a B')
  const all = await f.page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '))
  let offset = 0, combined = ''
  do {
    const result = (await f.execute('browser_read', { offset, limit: 7000 })).data
    assert.equal(result.total, all.length)
    combined += result.text
    offset = result.nextOffset
  } while (offset !== undefined)
  assert.equal(combined, all)
  const first = await f.page.evaluate('(' + readPageText.toString() + ')(0, 20)')
  const next = async () => (await f.execute('browser_read', { offset: first.nextOffset, limit: 20, textVersion: first.textVersion })).data
  assert.equal((await next()).textVersion, first.textVersion)
  await f.page.evaluate(() => { document.body.innerText = 'B'.repeat(100) })
  assert.notEqual((await next()).textVersion, first.textVersion)
})

test('悬停、右键和双击派发对应的真实浏览器事件', async t => {
  const f = await fixture(t)
  await f.page.evaluate(() => {
    document.body.innerHTML = '<button>操作</button>'
    window.events = []
    const button = document.querySelector('button')
    for (const name of ['mouseenter', 'contextmenu', 'dblclick']) button.addEventListener(name, event => { event.preventDefault(); window.events.push(name) })
  })
  const observed = await f.snapshot(), args = f.reference(observed, '操作')
  await f.execute('browser_hover', args)
  await f.execute('browser_click', { ...args, button: 'right' })
  await f.execute('browser_click', { ...args, clickCount: 2 })
  const events = await f.page.evaluate(() => window.events)
  for (const name of ['mouseenter', 'contextmenu', 'dblclick']) assert.ok(events.includes(name), name)
})

test('拖拽产生按住鼠标的移动，页面脚本支持 Promise、frame 定位和错误详情', async t => {
  const f = await fixture(t)
  await f.page.evaluate(() => {
    document.body.innerHTML = '<button id="source">拖动</button><button id="target" style="margin-left:200px">放下</button><iframe name="child" src="/child"></iframe>'
    window.moves = []
    document.addEventListener('mousemove', event => { if (event.buttons === 1) window.moves.push(event.clientX) })
    document.querySelector('#target').addEventListener('mouseup', () => { document.body.dataset.dropped = 'yes' })
  })
  const observed = await f.snapshot()
  await f.execute('browser_drag', { ...f.reference(observed, '拖动'), targetRef: f.reference(observed, '放下').ref })
  assert.equal(await f.page.locator('body').getAttribute('data-dropped'), 'yes')
  assert.ok((await f.page.evaluate(() => window.moves)).length > 1)
  const result = await f.execute('browser_evaluate', { expression: 'Promise.resolve({dropped: document.body.dataset.dropped, count: document.querySelectorAll("button").length})' })
  assert.deepEqual(result.data.value, { dropped: 'yes', count: 2 })
  await f.page.frame({ name: 'child' }).waitForLoadState()
  const frames = (await f.execute('browser_frames')).data
  const child = frames.find(frame => frame.name === 'child')
  assert.ok(child)
  const frameResult = await f.execute('browser_evaluate', { frameId: child.id, expression: 'location.pathname' })
  assert.equal(frameResult.data.value, '/child')
  await assert.rejects(f.execute('browser_evaluate', { expression: 'document.body.dataset.changed="yes"; throw new Error("script-fixture-error")' }), error => {
    assert.equal(error.code, 'page_script_failed')
    assert.match(error.recovery, /script-fixture-error/)
    assert.match(error.recovery, /Earlier changes were not rolled back/)
    assert.equal(error.uncertain, false)
    return true
  })
  assert.equal(await f.page.locator('body').getAttribute('data-changed'), 'yes')
})

test('三种搜索页面分别提取候选链接，百度嵌套标题不重复返回', async t => {
  const f = await fixture(t)
  const pages = {
    baidu: '<input name="wd" value="检索词"><div id="content_left"><div class="result c-container" mu="https://source.example/direct"><h3><a href="/redirect">候选</a></h3><div class="c-abstract">摘要</div></div></div>',
    bing: '<input name="q" value="检索词"><ul id="b_results"><li class="b_algo"><h2><a href="https://source.example/direct">候选</a></h2><div class="b_caption"><p>摘要</p></div></li></ul>',
    google: '<textarea name="q">检索词</textarea><div id="search"><a href="https://source.example/direct"><h3>候选</h3></a></div>',
  }
  for (const [engine, html] of Object.entries(pages)) {
    await f.page.setContent(html)
    const result = await f.page.evaluate('(' + readSearchContent.toString() + ')(' + JSON.stringify(engine) + ',8)')
    assert.equal(result.pageQuery, '检索词')
    assert.deepEqual(result.hits, [{ title: '候选', url: 'https://source.example/direct', snippet: engine === 'google' ? '' : '摘要' }])
    // 不可读像素的站点图仍应带出地址，但不传旁边的内容缩略图。
    const iconPath = new URL('/favicon.ico', url).href
    await f.page.evaluate(({engine, iconPath}) => {
      const parent = document.querySelector('h3 a, h2 a, a:has(h3)')
      parent.insertAdjacentHTML('beforeend', '<img src="/cover"><img>')
      const icon = parent.lastElementChild
      icon.className = {baidu:'c-img-source', bing:'b_favicon', google:'XNo5Ab'}[engine]; icon.src = iconPath
    }, {engine, iconPath})
    const withIcon = await f.page.evaluate('(' + readSearchContent.toString() + ')(' + JSON.stringify(engine) + ',8)')
    assert.equal(withIcon.hits[0].faviconUrl, iconPath)
  }
})

test('平台组合键按词或整行删除，移动选择遵循修饰键', async t => {
  for (const [mac, key, expected] of [[true, 'Alt+Backspace', 'one '], [true, 'Meta+Backspace', ''], [false, 'Control+Backspace', 'one '], [true, 'Meta+Shift+ArrowLeft', 'one two']]) {
    const f = await fixture(t, mac)
    const observed = await f.snapshot()
    await f.execute('browser_fill', { ...f.reference(observed, '普通输入'), text: 'one two' })
    await f.execute('browser_press_key', { snapshotId: observed.snapshotId, key })
    const input = f.page.locator('input[aria-label="普通输入"]')
    assert.equal(await input.inputValue(), expected, key)
    if (key.includes('ArrowLeft')) assert.deepEqual(await input.evaluate(node => [node.selectionStart, node.selectionEnd]), [0, 7])
  }
})

test('脚本弹窗返回待处理状态；未知结果下仍可关闭弹窗，手动暂停则拒绝', async t => {
  const f = await fixture(t)
  const result = await f.execute('browser_evaluate', { expression: 'document.body.dataset.before="once"; document.body.dataset.choice=confirm("Continue?")?"yes":"no"' })
  assert.equal(result.data.executionPending, true)
  assert.equal(result.data.dialog.message, 'Continue?')
  await f.execute('browser_handle_dialog', { dialogId: result.data.dialog.id, action: 'dismiss' })
  await f.page.waitForFunction(() => document.body.dataset.choice === 'no')
  assert.equal(await f.page.locator('body').getAttribute('data-before'), 'once')
  await f.snapshot()
  const pending = await f.execute('browser_evaluate', { expression: 'alert("Observe before recovery")' })
  f.controller.pause(true)
  assert.equal((await f.execute('browser_dialogs')).data[0].id, pending.data.dialog.id)
  await f.execute('browser_handle_dialog', { dialogId: pending.data.dialog.id, action: 'accept' })
  await f.snapshot()
  f.controller.pause()
  await assert.rejects(f.execute('browser_handle_dialog', { dialogId: pending.data.dialog.id, action: 'accept' }), error => error.code === 'paused')
})
