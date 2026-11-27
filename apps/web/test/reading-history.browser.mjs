// 真实侧栏、会话页和读取状态机；只替换运行时响应，不连接用户账号。
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createServer } from 'vite'
const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({root,configFile:join(root,'vite.config.ts'),logLevel:'error',server:{host:'127.0.0.1',port:0},plugins:[{
  name:'reading-history-test',enforce:'pre', transform(source,id) {
    if (!id.endsWith('/test/session-controls-preview.ts')) return
    return source.replace('installPreviewRuntime(request => {', 'installPreviewRuntime(request => { if (window.readFixture && (request.method === "_monkeyai/session/messages" || request.method === "_monkeyai/session/tool_output")) return window.readFixture(request)')
      .replace('open: async () => {}, acknowledge:', 'open: useSessions.getState().open, acknowledge:')
  },
}]})
let browser
try {
  await server.listen()
  const executablePath=[process.env.CHROME_PATH,chromium.executablePath(),'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p=>p && existsSync(p))
  browser=await chromium.launch({executablePath,headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}})
  await page.route('**/*',route=>/^https?:/.test(route.request().url()) && !route.request().url().startsWith(server.resolvedUrls.local[0]) ? route.abort() : route.continue())
  await page.goto(new URL('/test/session-controls-preview.html?scene=session&sidebar',server.resolvedUrls.local[0]).href)
  await page.locator('a[href="/sessions/preview-weekly"]').waitFor()
  await page.evaluate(async()=>{
    const {useSessions:store}=await import('/src/features/sessions/store.ts');window.readStore=store
    window.readCounts={steps:0,detail:0}
    window.readFixture=({method,params})=>{
      const id=params.sessionId, mode=params._meta?.reading
      if(method.endsWith('/tool_output')) {window.readCounts.detail++;return {input:{command:'所选步骤的完整参数'},output:'所选步骤的完整日志',hasOutput:true,length:9}}
      const parts=[{type:'text',text:'首屏可读 '+id}];const step={type:'tool_call',toolCallId:'t'}
      const message={id:'answer-'+id,role:'assistant',at:2,endedAt:2,parts}
      const result={session:{id,cwd:'/workspace',mode:'auto',status:'idle'},readingPage:true,olderCursor:null,newerCursor:null,eventSeq:2,
        messages:[{id:'q',role:'user',at:1,parts:[{type:'text',text:'用户提问'}]},{...message,deferredSteps:1}],toolCalls:{}}
      if(mode==='steps'){window.readCounts.steps++;result.messages=[{...message,parts:[step,...parts]}];result.toolCalls={t:{id:'t',name:'Bash',title:'执行命令',kind:'execute',status:'completed',deferredDetail:true}}}
      return result
    }
  })
  const cold=[],warm=[]
  for(let i=0;i<20;i++)for(const cached of [false,true]){
    const id=cached?'preview-login':'preview-weekly'
    const ms=await page.evaluate(async({id,cached})=>{
      if(!cached){window.readStore.setState(s=>{const views={...s.views}; delete views[id];return {views}})}
      const link=document.querySelector('a[href="/sessions/'+id+'"]');const start=performance.now();link.click()
      return new Promise((resolve,reject)=>{const frame=()=>{const content=document.querySelector('.chat-history-reveal');if(content?.textContent.includes('首屏可读 '+id)&&Number(getComputedStyle(content).opacity)>=0.5)return resolve(performance.now()-start);if(performance.now()-start>5000)return reject(Error('正文未显示'));requestAnimationFrame(frame)};requestAnimationFrame(frame)})
    },{id,cached});if(cached && i>0)warm.push(ms);else if(!cached)cold.push(ms)
  }
  assert.deepEqual(await page.evaluate(()=>window.readCounts),{steps:0,detail:0})
  await page.locator('[data-role="assistant"] button').filter({hasText:'执行过程'}).first().click();await page.locator('.completed-reply-history [aria-expanded="true"]').first().waitFor()
  assert.deepEqual(await page.evaluate(()=>window.readCounts),{steps:1,detail:0})
  await page.locator('.execution-tool-trigger').first().click();await page.getByText(/所选步骤的完整日志/).first().waitFor()
  assert.deepEqual(await page.evaluate(()=>window.readCounts),{steps:1,detail:1})
  for(const [name,measurements] of [['无缓存',cold],['有缓存',warm]]){measurements.sort((a,b)=>a-b);console.log(name,measurements.length,'次，P95',Math.round(measurements[Math.ceil(measurements.length*0.95)-1]),'ms')}

  // 把预览和完整页之间的交接控制在测试里，检查屏幕位置而不只检查 DOM 是否已有消息。
  await page.evaluate(() => {
    const store = window.readStore, oldRead = window.readFixture
    window.readFixture = request => {
      const id = request.params.sessionId
      if (id !== 'preview-weekly') return oldRead(request)
      const messages = Array.from({ length: 8 }, (_, i) => ({ id: 'scroll-' + i, at: i + 1, role: i % 2 ? 'assistant' : 'user', parts: [{ type: 'text', text: Array.from({length: i === 7 ? 48 : 12}, (_, n) => '消息 ' + i + ' 行 ' + n).join('\n\n') }] }))
      messages[6].parts[0].text = '**我的问题**'
      messages[4].parts[0].text = Array.from({length:20}, (_, n) => '提问第 ' + n + ' 行').join('\n')
      messages[7].parts[0].text += '\n\n## 首屏结论\n\n**重点**\n\n| 项目 | 状态 |\n| --- | --- |\n| 排版 | 完成 |'
      const full = { session: { id, cwd: '/workspace', mode: 'auto', status: 'idle' }, readingPage: true, messages, toolCalls: {}, eventSeq: 8, olderCursor: null, newerCursor: null }
      const answer = messages[7].parts[0]
      answer.text += ' '.repeat(8192 - new TextEncoder().encode(answer.text).length)
      if (request.params._meta?.reading === 'open') return { session: { id }, readingPreview: messages.map(m => ({ id: m.id, role: m.role, text: m.parts[0].text })) }
      answer.text += '\n\n' + '完整历史补入的内容。'.repeat(100) + '\n\n| 末行 |\n| --- |\n| 已核对 |'
      if (request.params._meta?.reading === 'tail') return new Promise(resolve => {window.finishTail = () => resolve(full)})
      return full
    }
    store.setState(s => {const views = {...s.views}; delete views['preview-weekly']; return { views }})
  })
  const select = id => page.locator('a[href="/sessions/' + id + '"]').click()
  const scroll = page.locator('.chat-scroll')
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))))
  const gap = () => scroll.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
  const atEnd = async label => {
    await frames()
    const distance = await gap()
    assert.ok(distance <= 3, label + '，距底 ' + distance + ' 像素')
    const visible = await scroll.evaluate(el => {
      const last = el.querySelector('[data-message-id="scroll-7"], [data-preview-id="scroll-7"]')?.getBoundingClientRect(), viewport = el.getBoundingClientRect()
      return last && last.top < viewport.bottom && last.bottom > viewport.top
    })
    assert.ok(visible, label + '，最后一条消息必须在视口内')
  }
  await select('preview-weekly'); await page.locator('[data-preview-id="scroll-7"]').waitFor(); await atEnd('预览应贴底')
  // 挂起完整页，在渐变结束的那一帧读 DOM，而不是等标题出现才检查。
  const layout = await page.evaluate(() => new Promise(resolve => {
    const sample = () => {
      const reveal = document.querySelector('.chat-history-reveal')
      if (getComputedStyle(reveal).opacity !== '1') return requestAnimationFrame(sample)
      const row = reveal.querySelector('[data-preview-id="scroll-7"]'), cell = row.querySelector('td')
      const viewport = reveal.closest('.chat-scroll').getBoundingClientRect()
      resolve([row.querySelector('h2')?.textContent, row.querySelector('strong')?.textContent, cell?.textContent,
        !!cell && cell.getBoundingClientRect().top < viewport.bottom && cell.getBoundingClientRect().bottom > viewport.top])
    }
    requestAnimationFrame(sample)
  }))
  assert.deepEqual(layout, ['首屏结论', '重点', '排版', true], '完整页尚未返回，屏幕末尾已排成真正的标题、粗体和表格')
  const userPreview = page.locator('[data-preview-id="scroll-6"]')
  assert.equal(await userPreview.locator('strong').textContent(), '我的问题')
  await page.evaluate(async () => (await import('/src/shared/prefs/store.ts')).usePrefs.setState({renderUserMarkdown:false}))
  assert.equal(await userPreview.textContent(), '**我的问题**', '关闭用户排版不影响助手的预览')
  await page.evaluate(async () => (await import('/src/shared/prefs/store.ts')).usePrefs.setState({renderUserMarkdown:true}))
  const longQuestion = page.locator('[data-preview-id="scroll-4"] .user-message-toggle')
  assert.equal(await longQuestion.getAttribute('aria-expanded'), 'false', '长提问在预览中也默认折叠')
  const handoff = await page.evaluate(() => new Promise(resolve => {
    const s = document.querySelector('.chat-scroll'), samples = []
    const sample = () => {
      const preview = s.querySelector('[data-preview-id="scroll-7"]'), full = s.querySelector('[data-message-id="scroll-7"]')
      const visible = [preview, full].filter(row => row?.getClientRects().length)
      samples.push(visible.length === 1 && !!visible[0].querySelector('h2') && !!visible[0].querySelector('table td'))
      if (full?.getClientRects().length && !preview) { observer.disconnect(); resolve(samples) }
    }
    const observer = new MutationObserver(sample)
    observer.observe(s, {childList:true, subtree:true, attributes:true, attributeFilter:['class']})
    sample(); window.finishTail()
  }))
  assert.ok(handoff.length >= 2 && handoff.every(Boolean), '交接前后每次可见内容变化都必须保住原有标题和表格')
  assert.equal(await page.locator('[data-message-id="scroll-4"] .user-message-toggle').getAttribute('aria-expanded'), 'false')
  await atEnd('完整页应贴底')
  await scroll.hover(); await page.mouse.wheel(0, -1600); await page.waitForFunction(() => {const s=document.querySelector('.chat-scroll'); return s.scrollHeight-s.scrollTop-s.clientHeight > 500})
  await select('preview-login')
  // 缓存中只有消息，不保留排好的 DOM。暂扣空闲批次，覆盖整段原定淡入时间。
  const warmFrame = await page.evaluate(() => new Promise((resolve, reject) => {
    const idle = window.requestIdleCallback, cancel = window.cancelIdleCallback, jobs = new Map()
    let id = 0, heldAt, released = false, premature = false
    const release = () => {
      window.requestIdleCallback = idle; window.cancelIdleCallback = cancel
      for (const [cb, options] of jobs.values()) idle.call(window, cb, options)
      jobs.clear(); released = true
    }
    window.requestIdleCallback = (cb, options) => { jobs.set(--id, [cb, options]); return id }
    window.cancelIdleCallback = key => { if (!jobs.delete(key)) cancel.call(window, key) }
    const cached = window.readStore.getState().views['preview-weekly'].messages.some(m => m.id === 'scroll-7')
    const start = performance.now()
    document.querySelector('a[href="/sessions/preview-weekly"]').click()
    const sample = now => {
      const row = document.querySelector('[data-message-id="scroll-7"]')
      const reveal = row?.closest('.chat-history-reveal'), viewport = row?.closest('.chat-scroll').getBoundingClientRect()
      if (row && viewport) {
        const cell = [...row.querySelectorAll('td')].find(el => el.textContent === '已核对')?.getBoundingClientRect()
        const readable = !!cell && cell.bottom > viewport.top && cell.top < viewport.bottom
        const shown = getComputedStyle(reveal).opacity === '1'
        if (!released && jobs.size && row.querySelector('.node-placeholder')) heldAt ??= now
        if (shown && !readable) premature = true
        if (!released && now - heldAt > 450) release()
        if (released && shown && readable) return resolve({cached, premature})
      }
      if (now - start > 8000) { if (!released) release(); return reject(Error('缓存切回没有完成排版或无法贴底显示末行表格')) }
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }))
  assert.deepEqual(warmFrame, {cached:true, premature:false}, '缓存切回后的第一个完全可见帧必须已经显示末行表格')
  await atEnd('从侧栏切回应看到最新回复')
  await select('preview-login')
  await page.evaluate(() => window.readStore.setState(s => {
    const v = s.views['preview-weekly']; return { views: { ...s.views, 'preview-weekly': { ...v, newerCursor: 'older-range', messages: v.messages.slice(0, 3) } } }
  }))
  await select('preview-weekly'); await page.locator('[data-message-id="scroll-7"]').waitFor(); await atEnd('离开前停在更早的分页，切回也应读最新页')

  await select('preview-login')
  await page.evaluate(() => window.readStore.setState(s => {const views = {...s.views}; delete views['preview-weekly']; return {views}}))
  await select('preview-weekly'); await page.locator('[data-preview-id="scroll-7"]').waitFor(); await atEnd('第二次测试从预览末尾开始')
  await longQuestion.click()
  assert.equal(await longQuestion.getAttribute('aria-expanded'), 'true')
  await scroll.hover(); await page.mouse.wheel(0, -700); await page.waitForFunction(() => {const s=document.querySelector('.chat-scroll'); return s.scrollHeight-s.scrollTop-s.clientHeight > 500})
  await frames()
  const anchor = await scroll.evaluate(s => {
    const top = s.getBoundingClientRect().top, row = [...s.querySelectorAll('[data-preview-id]')].find(el => el.getBoundingClientRect().bottom > top)
    return {id: row.dataset.previewId, offset: row.getBoundingClientRect().top - top}
  })
  await page.evaluate(() => window.finishTail()); const restored = page.locator('[data-message-id="' + anchor.id + '"]'); await restored.waitFor(); await frames()
  const offset = await restored.evaluate(el => el.getBoundingClientRect().top - el.closest('.chat-scroll').getBoundingClientRect().top)
  assert.ok(Math.abs(offset - anchor.offset) <= 3, '预览期间主动上翻，补齐时不能拉走正在读的消息：' + Math.round(offset - anchor.offset))
  assert.equal(await page.locator('[data-message-id="scroll-4"] .user-message-toggle').getAttribute('aria-expanded'), 'true', '在预览中展开的长提问，交接后仍展开')
}finally{await browser?.close();await server.close()}
