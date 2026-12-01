/**
 * [INPUT]: 普通文件 HTML 滚动封装、受限 iframe 与真实 Chromium；只使用合成页面。
 * [OUTPUT]: 验证固定页面和顶层裁切容器的双向滚轮、末端可达、动态内容及内部滚动保留。 验证知识库页内锚点、外部导航限制及 SVG 图片解码隔离。
 * [POS]: 独立运行 node apps/web/test/file-preview.browser.mjs；不读取或修改用户文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { htmlPreviewDocument, knowledgeHtmlDocument, scrollableHtmlPreview } from '../src/shared/file-preview.ts'

const { chromium } = createRequire(import.meta.url)('playwright')
const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
assert.ok(executablePath, '需要 Chromium，可用 CHROME_PATH 指定')
const browser = await chromium.launch({ executablePath, headless: true })
let checks = 0
const errors = []
const panelCss = readFileSync(new URL('../src/features/workspace/file-panel.css', import.meta.url), 'utf8')
const marker = '<button id="end" style="position:absolute;right:8px;bottom:8px" onclick="document.body.dataset.clicked=\'yes\'">末端</button>'
function documentFor(style, body) {
  return `<!doctype html><html><head><style>*{box-sizing:border-box}html,body{margin:0}${style}</style></head><body><button id="start" style="position:fixed;left:0;top:0;z-index:100" onclick="document.body.dataset.started='yes'">开始</button>${body}</body></html>`
}
async function render(content, sandboxed, viewport = { width: 640, height: 400 }) {
  const page = await browser.newPage({ viewport })
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  const html = htmlPreviewDocument(scrollableHtmlPreview(content))
  let frame = page
  if (!sandboxed) {
    await page.setContent(html)
  } else {
    await page.setContent(`<!doctype html><html style="height:100%"><head><style>${panelCss}</style></head><body style="margin:0;height:100%;display:flex;flex-direction:column"><div class="file-panel-body file-panel-page"><iframe title="preview" sandbox="allow-scripts"></iframe></div></body></html>`)
    assert.equal((await page.locator('iframe').boundingBox()).height, viewport.height, '文件视口必须能收缩到不足 300px，不把底部滚动条挤出窗口')
    checks++
    await page.locator('iframe').evaluate((el, source) => { el.srcdoc = source }, html)
    frame = await page.locator('iframe').elementHandle().then(handle => handle.contentFrame())
  }
  await frame.waitForFunction(() => document.documentElement.style.overflow === 'auto')
  await frame.locator('#start').click()
  await frame.waitForFunction(() => document.body.dataset.started === 'yes')
  checks++
  return { page, frame }
}
async function wheelToEnd(page, frame, selector) {
  await frame.waitForFunction(selector => {
    const el = selector ? document.querySelector(selector) : document.documentElement
    const style = getComputedStyle(el)
    return /auto|scroll/.test(style.overflowX) && /auto|scroll/.test(style.overflowY)
  }, selector)
  await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await page.mouse.move(180, 140)
  await page.mouse.wheel(450, 500)
  await frame.waitForFunction(selector => {
    const el = selector ? document.querySelector(selector) : document.scrollingElement
    return el.scrollLeft > 0 && el.scrollTop > 0
  }, selector)
  checks++
  await frame.evaluate(selector => {
    const el = selector ? document.querySelector(selector) : document.scrollingElement
    el.scrollTo(100000, 100000)
  }, selector)
  const visible = await frame.locator('#end').evaluate(el => {
    const rect = el.getBoundingClientRect()
    return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1
  })
  assert.ok(visible, '右下角内容必须可以完整滚到可视区')
  // 当前本机 Chrome 对已滚动的跨源 srcdoc 存在自动化点击偏移，未加兜底的原页也能复现；iframe 交互在滚动前验证，末端检查仍保留。
  if (frame === page) {
    await frame.locator('#end').click()
    await frame.waitForFunction(() => document.body.dataset.clicked === 'yes')
  }
  checks++
}
try {
  for (const sandboxed of [false, true]) {
    for (const viewport of [{ width: 640, height: 400 }, { width: 380, height: 240 }]) {
      const original = documentFor('html,body{overflow:hidden!important}body{position:relative;width:1440px;height:1200px}', marker)
      const { page, frame } = await render(original, sandboxed, viewport)
      console.log(`检查固定页面：${sandboxed ? '受限 iframe' : '独立页面'}，${viewport.width}×${viewport.height}`)
      await wheelToEnd(page, frame)
      assert.equal(await frame.locator('body').evaluate(el => el.getBoundingClientRect().width), 1440)
      await page.close()
    }
    {
      const { page, frame } = await render(documentFor('html,body{height:100%;overflow:hidden}#clip{width:100vw;height:100vh;overflow:hidden}.canvas{position:relative;width:1440px;height:1200px}', `<main id="clip"><div class="canvas">${marker}</div></main>`), sandboxed)
      await wheelToEnd(page, frame, '#clip')
      await page.close()
    }
    {
      const { page, frame } = await render(documentFor('body{width:100%;height:100vh}main{width:100%;height:100%;overflow:auto}.canvas{position:relative;width:1440px;height:1200px}', `<main id="native"><div class="canvas">${marker}</div></main>`), sandboxed)
      await wheelToEnd(page, frame, '#native')
      assert.equal(await frame.locator('#native').evaluate(el => el.style.overflow), '')
      await page.close()
    }
    {
      const { page, frame } = await render(documentFor('html,body{height:100%;overflow:hidden}#clip{height:100%;width:100%;overflow:hidden}.canvas{position:relative;width:1440px;height:1200px}', '<main id="clip"></main>'), sandboxed)
      await frame.locator('#clip').evaluate((el, html) => { el.innerHTML = `<div class="canvas">${html}</div>` }, marker)
      await wheelToEnd(page, frame, '#clip')
      await page.close()
    }
    {
      const { page, frame } = await render(documentFor('main{width:100%;min-height:100vh}#crop{width:60px;height:60px;overflow:hidden}#crop>div{width:300px;height:300px}', '<main><div id="crop"><div>crop</div></div><button onclick="document.body.dataset.clicked=\'yes\'">按钮</button></main>'), sandboxed)
      assert.equal(await frame.locator('#crop').evaluate(el => getComputedStyle(el).overflow), 'hidden')
      assert.ok(await frame.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth))
      await frame.getByRole('button', { name: '按钮', exact: true }).click()
      await frame.waitForFunction(() => document.body.dataset.clicked === 'yes')
      checks++
      await page.close()
    }
  }
  // ---- 知识库只在选择运行时计算。通过虚拟路由观察实际发出的请求 ----
  for (const runScripts of [false, true]) {
    const page = await browser.newPage()
    const requests = []
    await page.route('https://docs.example.test/**', route => {
      requests.push(route.request().url())
      return route.fulfill({ body: '文档资源' })
    })
    const content = '<!doctype html><base href="https://docs.example.test/"><style>output{color:rgb(30,90,60)}</style><input type="number" value="3"><output>静态</output><script>const n=document.querySelector("input");n.oninput=()=>document.querySelector("output").textContent=n.value*60;n.oninput()</script><img src="https://docs.example.test/photo.png"><a href="#install">安装部署</a><section id="install">安装说明</section><a href="https://docs.example.test/help">帮助</a>'
    await page.route('https://reader.example.test/', route => route.fulfill({
      contentType: 'text/html', body: knowledgeHtmlDocument(content, '报价', runScripts),
    }))
    await page.goto('https://reader.example.test/')
    const frame = page.frameLocator('iframe'), total = frame.locator('output')
    assert.equal(await total.textContent(), runScripts ? '180' : '静态')
    assert.equal(await total.evaluate(el => getComputedStyle(el).color), 'rgb(30, 90, 60)')
    await frame.locator('input').fill('8')
    assert.equal(await total.textContent(), runScripts ? '480' : '静态')
    await frame.getByRole('link', { name: '安装部署' }).click()
    assert.equal(await frame.locator(':target').textContent(), '安装说明')
    assert.equal(await total.textContent(), runScripts ? '480' : '静态')
    await page.evaluate(() => {
      document.addEventListener('securitypolicyviolation', event => {
        if (event.effectiveDirective === 'frame-src') document.body.dataset.blockedLink = 'yes'
      })
    })
    await frame.getByRole('link', { name: '帮助' }).click()
    await page.waitForFunction(() => document.body.dataset.blockedLink === 'yes')
    assert.deepEqual(requests, [])
    checks++
    await page.close()
  }
  // ---- SVG 图片解码保留图形，文件内脚本和外部图片不参与绘制 ----
  {
    const page = await browser.newPage()
    const external = []
    await page.route('https://docs.example.test/**', route => {
      external.push(route.request().url())
      return route.abort()
    })
    const pixel = await page.evaluate(async () => {
      const graphic = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#285b45"/><image href="https://docs.example.test/decoration.png" width="1" height="1"/><script>document.querySelector("rect").setAttribute("fill","red")</script></svg>'
      const reader = new FileReader()
      const data = new Promise(resolve => { reader.onload = () => resolve(reader.result) })
      reader.readAsDataURL(new Blob([graphic], { type: 'image/svg+xml' }))
      const image = new Image()
      image.src = await data
      await image.decode()
      const context = document.createElement('canvas').getContext('2d')
      context.drawImage(image, 0, 0)
      return [...context.getImageData(4, 4, 1, 1).data]
    })
    assert.deepEqual(pixel, [40, 91, 69, 255])
    assert.deepEqual(external, [])
    checks++
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log(`HTML 文件预览真实浏览器验证通过：${checks} 项检查，覆盖双向滚动、窄矮窗口、桌面页面与受限 iframe。`)
} finally {
  await browser.close()
}
