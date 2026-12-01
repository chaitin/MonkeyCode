// 用真实的对话视图验证来源入口；搜索结果由隔离夹具提供，不访问外网。
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { listenViteServer } from './helpers/vite-server.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const server = await listenViteServer({ root, logLevel: 'error' })
let browser
try {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  browser = await chromium.launch({ executablePath })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 })
  const base = 'http://127.0.0.1:' + server.port
  const externalImages = []
  await page.route('**/*', route => {
    if (/^https?:/.test(route.request().url()) && !route.request().url().startsWith(base)) {
      if (route.request().resourceType() === 'image') externalImages.push(route.request().url())
      return route.abort()
    }
    return route.continue()
  })
  await page.goto(base + '/test/session-controls-preview.html?scene=session&reply-fold')
  await page.locator('[data-message-id="assistant"]').waitFor()
  const url = 'https://www.rareui.com/components/websearch'
  const favicon = process.env.SOURCE_FAVICON_FILE ? readFileSync(process.env.SOURCE_FAVICON_FILE, 'utf8').trim() : await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 20
    const ctx = canvas.getContext('2d'); ctx.fillRect(3,3,14,14); return canvas.toDataURL('image/png')
  })
  const update = async finished => page.evaluate(async ({finished, url, favicon}) => {
    const { useSessions } = await import('/src/features/sessions/store.ts')
    const { applyState } = await import('/src/features/sessions/transcript.ts')
    const hits = [{title:'Web Search',url},{title:'花瓣网 · 设计灵感',url:'https://huaban.com/'},{title:'SiteInspire 网页设计精选',url:'https://www.siteinspire.com/'},{title:'Rare UI',url:new URL('/',url).href},{title:'Awwwards',url:'https://www.awwwards.com/'},{title:'站酷',url:'https://www.zcool.com.cn/'}]
    for (const hit of hits) if (new URL(hit.url).origin === new URL(url).origin) hit.favicon = favicon
    const tool = {id:'search',title:'搜索',name:'browser_research',status:'completed',output:JSON.stringify({data:[{hits}]})}
    useSessions.setState(s => {const view = {...s.views['preview-session'], status:'running', toolCalls:{search:tool}, messages:[
      { id:'first', turnId:'t1', role:'assistant', at:1, endedAt:2, parts:[{type:'tool_call',toolCallId:'search'}] },
      { id:'steer', turnId:'t1', role:'user', at:2, origin:{type:'steer',state:'applied'}, parts:[{type:'text',text:'继续'}] },
      { id:'answer', turnId:'t1', role:'assistant', at:3, parts:[{type:'text',text:'搜索结果已整理。'}] },
      ...(finished ? [{ id:'offline', turnId:'t2', role:'assistant', at:5, endedAt:6, parts:[{type:'text',text:'这一轮没有搜索。'}] }] : []),
    ]};return {views:{...s.views,'preview-session':finished ? applyState(view,{state:{status:'idle'},eventSeq:7,messageTimings:[{id:'answer',startedAt:3,endedAt:4,searchSources:hits}]}) : view}}})
  }, {finished, url, favicon})
  await update(false)
  await page.locator('[data-message-id="answer"]').waitFor()
  const summaries = page.locator('summary').filter({ hasText: '搜索来源' })
  assert.equal(await summaries.count(), 0)
  await update(true)
  const panel = page.locator('[data-message-id="answer"] details').filter({ has: summaries })
  await panel.waitFor()
  assert.equal(await summaries.count(), 1)
  const count = summaries.getByText('查看 6 个搜索来源', {exact:true})
  assert.ok(await count.isVisible())
  assert.equal(await summaries.locator('.source-site-mark').count(), 1, '同站去重，缺图站点不占摘要位置')
  // 跳转读到原始历史页；再裁成只有最终回答的一页，均不提供工具来源摘要。
  for (const answerOnly of [false,true]) {
    await page.evaluate(async answerOnly => {
      const { useSessions } = await import('/src/features/sessions/store.ts')
      const { applyPage } = await import('/src/features/sessions/transcript.ts')
      useSessions.setState(s => {
        const v = s.views['preview-session']
        const page = {session:v,eventSeq:8,messages:answerOnly?v.messages.filter(m=>m.id==='answer'):v.messages.map(m=>({...m})),toolCalls:answerOnly?{}:v.toolCalls,olderCursor:null,newerCursor:null}
        return {views:{...s.views,'preview-session':applyPage(v,page,'jump',[])}}
      })
    },answerOnly)
    assert.ok(await count.isVisible())
  }
  assert.equal(await panel.evaluate(el => el.open), false)
  await summaries.focus(); await page.keyboard.press('Enter')
  const link = panel.getByRole('link', {name:'Web Search rareui.com'})
  await link.waitFor({state:'visible'})
  assert.equal(await link.getAttribute('href'), url)
  assert.equal(await panel.getByRole('link').count(), 3)
  const mark = link.locator('.source-site-mark')
  for (const image of [mark.locator('img'), summaries.locator('.source-site-mark').first().locator('img')]) {
    assert.equal(await image.getAttribute('src'), favicon)
    assert.ok(await image.evaluate(async el => { await el.decode(); return el.naturalWidth > 0 }))
  }
  const missing = panel.getByRole('link', {name:/花瓣/}).locator('.source-site-mark')
  assert.equal(await missing.locator('img').count(), 0)
  assert.ok(await missing.locator('svg').isVisible())
  if (process.env.SOURCE_BADGES_PREVIEW) {
    await summaries.evaluate(el => el.blur())
    await panel.screenshot({path:process.env.SOURCE_BADGES_PREVIEW})
  }
  await mark.locator('img').dispatchEvent('error')
  assert.ok(await mark.locator('svg').isVisible())
  await summaries.locator('.source-site-mark img').dispatchEvent('error')
  await summaries.locator('.source-site-stack').waitFor({ state: 'detached' })
  assert.ok(await count.isVisible(), '全部图标不可用时仍显示完整来源数')
  await panel.getByRole('button', {name:'另有 3 个来源'}).click()
  assert.equal(await panel.getByRole('link').count(), 6)
  await panel.getByRole('button', {name:'收起更多来源'}).click()
  assert.equal(await panel.getByRole('link').count(), 3)
  await summaries.click()
  assert.equal(await link.isVisible(), false)
  await summaries.click()
  await link.click()
  assert.deepEqual(externalImages, [])
  const opened = await page.evaluate(async () => {
    const { useWorkspacePanel } = await import('/src/features/workspace/store.ts')
    return Object.values(useWorkspacePanel.getState().views).some(view => view.tab === 'browser' && view.navigation?.url === 'https://www.rareui.com/components/websearch')
  })
  assert.ok(opened, '点标题应将原网页交给当前会话的浏览器')
  console.log('已验证：仅轮末显示、同轮跨消息归集、跨轮隔离、去重、键盘展开、网页地址及收起。')
} finally { await browser?.close(); await server.close() }
