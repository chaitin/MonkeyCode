// 桌面端到端验收：只在临时账号里使用本机控制面、模型端点和真的引擎。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { startModel } from '../packages/contract/engine/harness.ts'
import {
  startControlPlane,
  ACCESS_TOKEN,
  REFRESH_TOKEN,
} from '../packages/contract/src/control-plane.ts'
import { prepareDevApp } from '../apps/desktop/scripts/dev-app.mjs'
import { electronEnvironment } from '../apps/desktop/scripts/electron-environment.mjs'
const desktop = resolve(import.meta.dirname, '../apps/desktop'),
  require = createRequire(join(desktop, 'package.json'))
const bin = prepareDevApp({
  desktopDir: desktop,
  electronPath: require('electron'),
  webURL: '',
})
console.log('工作台入口', bin)
const model = await startModel(() => '定时执行验收回执'),
  cp = await startControlPlane({
    gateway: {
      baseUrl: model.url,
      protocol: 'openai_chat_completions',
      contextWindow: 128000,
      maxOutput: 1000,
    },
  })
const dir = mkdtempSync(join(tmpdir(), 'schedules-smoke-')),
  user = { id: randomUUID(), name: '验收账号' },
  server = { url: cp.url },
  account = { id: user.id, user, server, lastUsedAt: new Date().toISOString() }
const profile = join(dir, 'profiles', user.id)
mkdirSync(profile, { recursive: true })
const write = (f, data) =>
  writeFileSync(f, JSON.stringify(data), { mode: 0o600 })
write(join(dir, 'accounts.json'), {
  accounts: [account],
  currentId: user.id,
  lastServer: server,
})
write(join(profile, 'auth.json'), {
  loggedIn: true,
  server,
  user,
  tokens: {
    cipher: 'none',
    data: Buffer.from(
      JSON.stringify({
        accessToken: ACCESS_TOKEN,
        refreshToken: REFRESH_TOKEN,
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      }),
    ).toString('base64'),
  },
})
write(join(dir, 'prefs.json'), { locale: 'zh-CN' })
// 只连接本次启动的进程所报告的页面目标；不附着背景视图、已有桌面或浏览器。
let child, ended, ws, evaluate
try {
  const env = electronEnvironment({ ...process.env, MONKEYAI_USER_DATA: dir })
  delete env.MONKEYAI_WEB_URL
  // 测试账号只使用临时凭证，不访问或修改用户的 macOS 钥匙串。
  child = spawn(bin, ['--remote-debugging-port=0', ...(process.platform==='darwin'?['--use-mock-keychain']:[]), ...(process.argv.includes('--interval')?['--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding']:[]), desktop], {
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  ended = once(child, 'exit')
  const lines = createInterface({ input: child.stderr })
  const endpoint = await new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(Error('未取得测试窗口端点')), 20000)
    lines.on('line', (l) => {
      const match = l.match(/DevTools listening on (ws:\/\/\S+)/)
      if (match) {
        clearTimeout(timer)
        ok(match[1])
      }
    })
    child.once('exit', () => {
      clearTimeout(timer)
      fail(Error('测试窗口已退出'))
    })
  })
  const deadline = Date.now() + 20000
  let target
  while (!target && Date.now() < deadline) {
    const response = await fetch(
      'http://' + new URL(endpoint).host + '/json/list', {signal:AbortSignal.timeout(20000)},
    )
    const targets = await response.json()
    target = targets.find(
      (x) => x.type === 'page' && x.url.startsWith('app://monkeyai'),
    )
    if (!target) await new Promise((r) => setTimeout(r, 150))
  }
  assert(target, '未找到应用页面')
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await once(ws, 'open')
  let seq = 0
  const pending = new Map()
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id) pending.get(msg.id)?.(msg)
  }
  function rpc(method, params) {
    const id = ++seq
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        fail(Error(method + ' 超时'))
      }, 120000)
      pending.set(id, (msg) => {
        clearTimeout(timer)
        pending.delete(id)
        if (msg.error) fail(Error(msg.error.message))
        else ok(msg.result)
      })
      ws.send(JSON.stringify({ id, method, params }))
    })
  }
  evaluate = async (expression) => {
    const result = await rpc('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })
    if (result.exceptionDetails)
      throw Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text,
      )
    return result.result.value
  }
  const wait = async (fn, arg, ms = 16000) =>
    evaluate(
      '(' +
        String(async (fn, arg, ms) => {
          const get = () => fn(arg)
          if (get()) return true
          return new Promise((ok, fail) => {
            const obs = new MutationObserver(() => {
              if (get()) {
                obs.disconnect()
                clearTimeout(timer)
                ok(true)
              }
            })
            obs.observe(document, {
              subtree: true,
              childList: true,
              attributes: true,
              characterData: true,
            })
            const timer = setTimeout(() => {
              obs.disconnect()
              fail(Error('等待元素失败 ' + String(fn) + ' ' + arg))
            }, ms)
          })
        }) +
        ')(' +
        String(fn) +
        ',' +
        JSON.stringify(arg ?? null) +
        ',' +
        ms +
        ')',
    )
  const doIt = (fn, arg) =>
    evaluate('(' + String(fn) + ')(' + JSON.stringify(arg ?? null) + ')')
  const clickText = async (label) => {
    const find = (s) =>
      [...document.querySelectorAll('button')].find(
        (e) => e.textContent.trim() === s && !e.disabled,
      )
    await wait(find, label)
    await doIt(
      (s) =>
        [...document.querySelectorAll('button')]
          .find((e) => e.textContent.trim() === s && !e.disabled)
          .click(),
      label,
    )
  }
  // 首个 app:// 文档在启动时可能重新导航。只重试只读检查，不重发点击。
  const mountedUntil=Date.now()+25000
  let mounted=false
  while(!mounted && Date.now()<mountedUntil){mounted=await evaluate("[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='定时任务')").catch(()=>false);if(!mounted)await new Promise(r=>setTimeout(r,200))}
  assert(mounted,'工作台没有显示本机定时任务入口')
  await clickText('定时任务')
  await wait(() => document.body.innerText.includes('还没有定时任务'))
  await wait(()=>document.querySelector('.sw-range'))
  await doIt(()=>document.querySelector('.sw-range').click())
  await wait(()=>document.querySelectorAll('.sw-month-grid button').length===42)
  if (process.argv.includes('--interval')) {
    await rpc('Page.bringToFront',{})
    const click = async (selector, label) => {
      const lookup=([s,text])=>[...document.querySelectorAll(s)].find(el=>!text||el.textContent.trim()===text)
      await wait(lookup,[selector,label]); const {point,hit,geometry}=await doIt(async ([s,text])=>{
        const el=[...document.querySelectorAll(s)].find(el=>!text||el.textContent.trim()===text)
        // 某些桌面合成器在窗口刚显示时会暂停动画帧，仍须允许只读布局检查结束。
        const frame=()=>new Promise(resolve=>{const timer=setTimeout(resolve,80);requestAnimationFrame(()=>{clearTimeout(timer);resolve()})}); await frame();await frame()
        el.scrollIntoView({block:'nearest'});await frame();await frame()
        const r=el.getBoundingClientRect(), point={x:r.x+r.width/2,y:r.y+r.height/2},target=document.elementFromPoint(point.x,point.y)
        return {point,hit:el.contains(target),geometry:{rect:r.toJSON(),target:target?.outerHTML.slice(0,220),selected:el.getAttribute('aria-selected'),pointer:getComputedStyle(el).pointerEvents,trigger:document.querySelector('.schedule-select')?.getBoundingClientRect().toJSON(),expanded:document.querySelector('.schedule-select')?.getAttribute('aria-expanded')}}
      },[selector,label]);
      assert.ok(hit,'点击位置未落在目标：'+[selector,label]+' '+JSON.stringify(geometry));
      await rpc('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
      for(const type of ['mousePressed','mouseReleased']) await rpc('Input.dispatchMouseEvent',{type,...point,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1})
    }
    const change = (selector,value) => doIt(([s,v])=>{const el=document.querySelector(s);Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,v);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))},[selector,value])
    await doIt(()=>document.querySelector('.sw-month-grid button[aria-pressed=true]').click());await click('.sw-layout');await clickText('新建')
    await wait(()=>document.querySelector('.schedule-editor textarea'));await change('.schedule-editor textarea','提醒我看盘')
    assert.equal(await doIt(()=>document.querySelector('.schedule-select').textContent.trim()),'每天')
    await click('.schedule-select')
    await wait(()=>document.querySelector('.schedule-select')?.getAttribute('aria-expanded')==='true')
    await click('[role=option]','间隔')
    const amount='#schedule-interval-amount',unit='.schedule-unit-trigger',unitOption='.schedule-unit-menu [role=option]';await wait(s=>document.querySelector(s),amount)
    const chooseUnit=async text=>{await click(unit);await click(unitOption,text);await wait(s=>document.querySelector(s)?.getAttribute('aria-expanded')==='false',unit)}
    const tops=await doIt(()=>[...document.querySelectorAll('.schedule-task-row > .composer-card-field')].map(el=>el.getBoundingClientRect().top));assert.equal(tops.length,3);assert.ok(Math.max(...tops)-Math.min(...tops)<1,'三个时间控件须处于同一行')
    assert.equal(await doIt(s=>document.querySelector(s).value,amount),'15');await change(amount,'0');await wait(()=>document.querySelector('.schedule-editor button[type=submit]').disabled)
    const today=new Date(), tomorrow=new Date(today);tomorrow.setDate(today.getDate()+1);tomorrow.setHours(16,30,0,0)
    const dayKey=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
    const pickDay=d=>click('.schedule-validity-grid button:not([data-other])[data-date="'+dayKey(d)+'"]')
    await change(amount,'2');const validityX=()=>document.querySelector('.schedule-validity-trigger').getBoundingClientRect().left, before=await doIt(validityX);await chooseUnit('小时');assert.ok(Math.abs(await doIt(validityX)-before)<1,'切换单位不应移动有效期');await click('.schedule-validity-trigger');await click('.schedule-clock-picker > button');
    await click('.schedule-clock-panel [role=listbox]:first-child [role=option]','16');await click('.schedule-clock-panel [role=listbox]:last-child [role=option]','30');await pickDay(tomorrow)
    await wait(()=>!document.querySelector('.schedule-validity-panel'))
    assert.match(await doIt(()=>document.querySelector('#schedule-validity-value').textContent),new RegExp(dayKey(tomorrow).replaceAll('-','/')+' – 长期有效 · 16:30'))
    // 从长期改成跨月范围；查看、收起以及保存后重新编辑均不能清除截止日。
    await click('.schedule-validity-trigger')
    await wait(()=>document.querySelector('.schedule-validity-panel'))
    await doIt(async()=>{await new Promise(requestAnimationFrame);await Promise.all(document.getAnimations().filter(a=>a.effect?.getComputedTiming().endTime<Infinity).map(a=>a.finished.catch(()=>{})))})
    await click('[data-endpoint=end]')
    await wait(()=>document.querySelector('[data-endpoint=end]')?.getAttribute('aria-pressed')==='true')
    await doIt(()=>[...document.querySelectorAll('.schedule-validity-months section:last-child .schedule-validity-grid button:not([data-other])')].at(-1).click())
    await wait(()=>!document.querySelector('.schedule-validity-panel'))
    const range=await doIt(()=>document.querySelector('.schedule-validity-trigger b').textContent.split(' · ')[0])
    assert.match(range,/^\d{4}\/\d{2}\/\d{2} – \d{4}\/\d{2}\/\d{2}$/)
    await wait(()=>!document.querySelector('.schedule-editor button[type=submit]').disabled)
    const captureEditor=async file=>{const box=await doIt(()=>document.querySelector('.schedule-editor').getBoundingClientRect().toJSON());const img=await rpc('Page.captureScreenshot',{format:'png',clip:{x:box.x,y:box.y,width:box.width,height:box.height,scale:1}});writeFileSync(file,Buffer.from(img.data,'base64'))}
    if(process.env.SCHEDULE_INTERVAL_SCREENSHOT){await doIt(()=>document.activeElement.blur());await captureEditor(process.env.SCHEDULE_INTERVAL_SCREENSHOT)}
    if(process.env.SCHEDULE_UNIT_MENU_SCREENSHOT){
      await click(unit);await wait(()=>document.querySelector('.schedule-unit-menu [role=option][aria-selected=true]')?.textContent==='小时')
      await doIt(async()=>{
        const menu=document.querySelector('.schedule-unit-menu'), frame=()=>new Promise(requestAnimationFrame)
        await frame();await frame();await Promise.all(document.getAnimations().filter(a=>a.effect?.getComputedTiming().endTime<Infinity).map(a=>a.finished.catch(()=>{})));await frame();await frame()
        const rect=menu.getBoundingClientRect();if(!menu.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)))throw Error('单位菜单未显示在最上层')
      })
      await captureEditor(process.env.SCHEDULE_UNIT_MENU_SCREENSHOT);await click(unitOption,'小时')
    }
    await click('.schedule-editor button[type=submit]');await wait(()=>document.querySelector('.sw-card time'))
    const futureDb=new DatabaseSync(join(profile,'runtime/schedules.sqlite'),{readOnly:true})
    try {
      const stored=futureDb.prepare('SELECT spec,next FROM plans WHERE deleted=0').get(), spec=JSON.parse(stored.spec)
      assert.deepEqual([spec.startDate,spec.clock,stored.next],[dayKey(tomorrow),'16:30',tomorrow.getTime()]);assert.equal(futureDb.prepare('SELECT COUNT(*) AS n FROM runs').get().n,0)
      console.log('已确认保存后首次排期为',spec.startDate,spec.clock,'，生效日前没有执行记录。')
    } finally {futureDb.close()}
    const slots = await doIt(()=>[...document.querySelectorAll('.sw-card time')].map(el=>Date.parse(el.dateTime)).sort((a,b)=>a-b))
    assert.ok(slots.length>=2);assert.equal(slots[0],tomorrow.getTime());assert.equal(slots[1]-slots[0],7200000)
    await click('.sw-layout');await wait(()=>document.querySelector('.schedule-card'));assert.match(await doIt(()=>document.querySelector('.schedule-card').innerText),/每\s*2\s*小时/);assert.equal(model.requests.length,0)
    await click('.schedule-card .schedule-more');await click('[role=menuitem]','编辑');await wait(s=>document.querySelector(s),amount)
    assert.deepEqual(await doIt(([a,u])=>[document.querySelector(a).value,document.querySelector(u).textContent],[amount,unit]),['2','小时'])
    assert.equal(await doIt(()=>document.querySelector('.schedule-validity-trigger b').textContent.split(' · ')[0]),range)
    await click('.schedule-validity-trigger');await wait(s=>document.querySelector('.schedule-validity-summary')?.textContent.endsWith(s),range)
    if(process.env.SCHEDULE_RANGE_SCREENSHOT){
      const clip=await doIt(async()=>{
        const panel=document.querySelector('.schedule-validity-panel');await new Promise(requestAnimationFrame)
        await Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})))
        const r=panel.getBoundingClientRect();return {x:Math.max(0,r.left-4),y:Math.max(0,r.top-4),width:r.width+8,height:r.height+8,scale:1}
      });const img=await rpc('Page.captureScreenshot',{format:'png',clip});writeFileSync(process.env.SCHEDULE_RANGE_SCREENSHOT,Buffer.from(img.data,'base64'))
    }
    await click('.schedule-validity-summary');await wait(()=>!document.querySelector('.schedule-validity-panel'))
    console.log('桌面保存并重新打开后，表单与日历底部均显示：',range)
    await click('.schedule-validity-trigger');await click('.schedule-clock-picker > button');await click('.schedule-clock-panel [role=listbox]:first-child [role=option]','00');await click('.schedule-clock-panel [role=listbox]:last-child [role=option]','00')
    if(today.getMonth()!==tomorrow.getMonth())await click('.schedule-validity-months section:first-child button','‹')
    await pickDay(today)
    await change(amount,'1');await chooseUnit('分钟');await wait(()=>!document.querySelector('.schedule-editor button[type=submit]').disabled);await click('.schedule-editor button[type=submit]')
    await wait(()=>!document.querySelector('.schedule-editor'));await click('.schedule-tabs button','运行记录')
    await wait(()=>document.querySelector('.schedule-record [data-status=completed]'),null,100000)
    const db=new DatabaseSync(join(profile,'runtime/schedules.sqlite'),{readOnly:true})
    try {
      const plan=db.prepare('SELECT id,next,spec FROM plans WHERE deleted=0').get()
      const run=db.prepare("SELECT due,manual FROM runs WHERE plan=? AND status='completed' ORDER BY due DESC LIMIT 1").get(plan.id)
      assert.equal(JSON.parse(plan.spec).rule,'interval:1m'); assert.equal(run.manual,0);assert.equal(plan.next-run.due,60000)
      console.log('自动运行记录',{due:new Date(run.due).toISOString(),next:new Date(plan.next).toISOString(),manual:run.manual})
      console.log('桌面已验证：选择间隔、拒绝零值、保存并回填每两小时、改为每分钟并按真实时钟自动执行。')
    } finally {db.close()}
  } else if (process.argv.includes('--saved-week-cell')) {
    const today = new Date(), day = new Date(today); day.setDate(day.getDate()+1)
    const label = day.toLocaleDateString('zh-CN',{dateStyle:'full'})
    if(!await doIt(s=>[...document.querySelectorAll('.sw-month-grid button')].some(b=>b.ariaLabel===s),label)) await doIt(()=>document.querySelector('.sw-month-head button:last-child').click())
    await doIt(s=>[...document.querySelectorAll('.sw-month-grid button')].find(b=>b.ariaLabel===s).click(),label)
    await clickText('新建');await wait(()=>document.querySelector('.schedule-editor textarea'))
    await doIt(()=>{const el=document.querySelector('.schedule-editor textarea');Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,'提醒我睡觉');el.dispatchEvent(new Event('input',{bubbles:true}))})
    await doIt(()=>document.querySelector('.schedule-validity-trigger').click())
    await wait(()=>document.querySelector('.schedule-validity-months section'))
    if(day.getMonth()!==today.getMonth()) await doIt(()=>[...document.querySelectorAll('.schedule-validity-months section:first-child button')].find(b=>b.textContent==='‹').click())
    await doIt(()=>document.querySelector('.schedule-clock-picker > button').click())
    await wait(()=>document.querySelector('.schedule-clock-panel [role=listbox]'))
    // 当天 00:00 一定已到，无需点击禁用的昨天，也不依赖执行验收的小时数。
    await doIt(()=>document.querySelector('.schedule-clock-panel [role=listbox] [role=option]').click())
    const selectToday = n => {
      const button=[...document.querySelectorAll('.schedule-validity-months section:first-child .schedule-validity-grid button:not([data-other])')].find(b=>b.textContent===String(n))
      if(!button || button.disabled) return false
      button.click();return true
    }
    assert.equal(await doIt(selectToday,today.getDate()),true,'从明天新建应允许选今天')
    await wait(()=>!document.querySelector('.schedule-validity-panel'));await doIt(()=>document.querySelector('.schedule-validity-trigger').click());await wait(()=>document.querySelector('[data-endpoint=end]'));await doIt(()=>document.querySelector('[data-endpoint=end]').click());assert.equal(await doIt(selectToday,today.getDate()),true)
    await wait(()=>document.querySelector('#schedule-timing-note')?.textContent.includes('没有可运行的时刻'))
    assert.equal(await doIt(()=>document.querySelector('.schedule-editor button[type=submit]').disabled),true)
    await doIt(()=>document.querySelector('.schedule-editor form').requestSubmit())
    assert.equal(await doIt(()=>document.querySelector('.schedule-editor textarea')?.value),'提醒我睡觉')
    await doIt(()=>document.querySelector('.schedule-validity-trigger').click())
    await clickText('设为长期有效')
    await clickText('创建')
    await wait(()=>document.body.innerText.includes('已创建，下次运行'))
    const hasCard = ()=>document.querySelector('.sw-day[data-selected] .sw-card')?.innerText.includes('提醒我睡觉')
    await wait(hasCard)
    const card = await doIt(()=>{const el=document.querySelector('.sw-day[data-selected] .sw-card'),box=el.getBoundingClientRect(),board=document.querySelector('.sw-scroll');return {text:el.innerText,visible:box.top>=board.querySelector('.sw-head').getBoundingClientRect().bottom && box.bottom<=board.getBoundingClientRect().bottom}})
    assert.ok(card.visible);assert.match(card.text,/00:00/);assert.match(card.text,/预计运行/)
    console.log('过期任务未创建，延长有效期后已定位到真实安排。')
  } else {
  await doIt(()=>document.querySelector('.sw-month-grid button[aria-pressed=true]').click())
  await doIt(()=>document.querySelector('.sw-layout').click())
  if(process.argv.includes('--editor-only')) {
    await clickText('新建')
    await wait(()=>document.querySelector('.schedule-task-title'))
    const measure=await doIt(()=>{const box=document.querySelector('.schedule-editor');return {box:box.getBoundingClientRect().toJSON(),viewport:innerWidth,title:!!box.querySelector('.schedule-task-title'),row:box.querySelector('.schedule-task-row').getBoundingClientRect().top,composer:box.querySelector('.conversation-composer').getBoundingClientRect().bottom,send:!!box.querySelector('.composer-send'),actions:[...box.querySelectorAll('footer button')].map(x=>x.textContent.trim()),closed:box.querySelector('#plan-options').hidden,workspace:!!box.querySelector('.composer-workspace'),permission:!!box.querySelector('.composer-permission-menu')}})
    console.log('桌面实测',measure)
    const sized=await doIt(()=>{const el=document.querySelector('.schedule-editor'),box=el.getBoundingClientRect(),style=getComputedStyle(el);return {cssWidth:style.width,cssMax:style.maxWidth,scale:visualViewport.scale,dpr:devicePixelRatio,box}})
    console.log('弹窗样式宽度',sized)
    assert.ok(Number.parseFloat(sized.cssWidth)>900,'弹窗未达到原型宽度')
    assert.ok(measure.box.width>Math.min(650,measure.viewport-30));assert.ok(measure.title&&measure.row>measure.composer&&!measure.send&&measure.closed&&measure.workspace&&measure.permission);assert.deepEqual(measure.actions,['取消','创建'])
    const title='设计评审跟进',date=new Date();date.setDate(date.getDate()+8);const start=[date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-')
    await doIt(({title})=>{const form=document.querySelector('.schedule-editor form');const set=(el,v)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))};set(form.querySelector('.schedule-task-title'),title);set(form.querySelector('input[type=time]'),'15:30');set(form.querySelector('textarea'),'汇总本周的设计评审结论，并列出需要跟进的事项。')},{title})
    await wait(()=>!document.querySelector('.schedule-editor button[type=submit]').disabled)
    if(process.env.SCHEDULE_EDITOR_SCREENSHOT){await evaluate('document.activeElement.blur()');const box=await doIt(()=>document.querySelector('.schedule-editor').getBoundingClientRect().toJSON());const img=await rpc('Page.captureScreenshot',{format:'png',fromSurface:true,clip:{x:box.x,y:box.y,width:box.width,height:box.height,scale:1}});writeFileSync(process.env.SCHEDULE_EDITOR_SCREENSHOT,Buffer.from(img.data,'base64'))}
    await doIt(()=>document.querySelector('.schedule-editor button[type=submit]').click());await wait(s=>document.querySelector('.schedule-name')?.textContent===s,title)
    await doIt(()=>document.querySelector('.schedule-more').click());await wait(()=>document.querySelector('[role=menuitem]'));await doIt(()=>document.querySelector('[role=menuitem]').click());await wait(()=>document.querySelector('.schedule-editor textarea'))
    const restored=await doIt(()=>{const d=document.querySelector('.schedule-editor');return [d.querySelector('input[type=time]').value,d.querySelector('textarea').value,d.querySelector('.schedule-delete').textContent,d.querySelector('[aria-label="有效期"]').value]});assert.deepEqual(restored,['15:30','汇总本周的设计评审结论，并列出需要跟进的事项。','删除计划','ongoing']);assert.equal(model.requests.length,0);console.log('正式桌面新建与编辑核验通过：',measure)
    const capture=async path=>{if(!path)return;await evaluate('document.activeElement.blur()');const img=await rpc('Page.captureScreenshot',{format:'png',fromSurface:true});writeFileSync(path,Buffer.from(img.data,'base64'))}
    await capture(process.env.SCHEDULE_EDIT_SCREENSHOT)
    assert.equal(model.requests.length,0)
    if(process.argv.includes('--week-focus')){
      await doIt(()=>document.querySelector('.sw-layout').click());await wait(()=>document.querySelector('.sw-no-events'))
      await doIt(()=>document.querySelector('.sw-range').click())
      if(date.getMonth()!==new Date().getMonth())await doIt(()=>document.querySelector('.sw-month-head button:last-child').click())
      await doIt(d=>[...document.querySelectorAll('.sw-month-grid button:not([data-other])')].find(b=>b.textContent===String(d)).click(),date.getDate())
      await wait(()=>document.querySelector('.sw-day[data-selected] .sw-slot button'))
      const shown=await doIt(()=>{const board=document.querySelector('.sw-scroll'),card=board.querySelector('.sw-day[data-selected] .sw-slot button').getBoundingClientRect();return board.scrollTop>0&&card.top>=board.querySelector('.sw-head').getBoundingClientRect().bottom&&card.bottom<=board.getBoundingClientRect().bottom});assert.ok(shown,'进入周历未定位到可见任务')
      await doIt(()=>document.querySelector('.sw-scroll').scrollTop=20)
      await doIt(()=>window.dispatchEvent(new Event('focus')))
      await doIt(()=>document.querySelector('.sw-range').click());await wait(()=>document.querySelector('.sw-month-grid'))
      assert.equal(await doIt(()=>document.querySelector('.sw-scroll').scrollTop),20)
      console.log('未来计划在周历首屏可见；切换空周不会显示空白时间轴。')
    }
  } else {
  const title = '检查本机定时运行'
  for (const [i, name] of [title, '第二个计划'].entries()) {
    await clickText('新建')
    await wait(() => document.querySelector('.schedule-editor textarea'))
    await doIt(
      ({ name, i }) => {
        const root = document.querySelector('.schedule-editor')
        function set(el, v) {
          Object.getOwnPropertyDescriptor(
            Object.getPrototypeOf(el),
            'value',
          ).set.call(el, v)
          el.dispatchEvent(new Event('input', { bubbles: true }))
          el.dispatchEvent(new Event('change', { bubbles: true }))
        }
        set(root.querySelector('textarea'), name)
        const sw = root.querySelector('[role=switch]')
        if (!sw.checked) throw Error('新聊天未默认打开')
        sw.click()
        if (!i) {
          const d = new Date(Date.now() + 85000)
          set(
            root.querySelector('input[type=time]'),
            [d.getHours(), d.getMinutes()]
              .map((n) => String(n).padStart(2, '0'))
              .join(':'),
          )
        }
      },
      { name, i },
    )
    await wait(()=>!document.querySelector('.schedule-editor button[type=submit]').disabled)
    await doIt(()=>document.querySelector('.schedule-editor button[type=submit]').click())
    await wait(
      (s) =>
        [...document.querySelectorAll('.schedule-name')].some(
          (x) => x.textContent === s,
        ),
      name,
    )
  }
  assert(
    await doIt(() => {
      const [a, b] = [...document.querySelectorAll('.schedule-card')].map((x) =>
        x.getBoundingClientRect(),
      )
      return Math.abs(a.top - b.top) < 2 && a.left !== b.left
    }),
  )
  await doIt(() =>
    document.querySelector('[aria-label="启用任务 · 第二个计划"]').click(),
  )
  await clickText('已暂停 (1)')
  assert.equal(
    await doIt(() => document.querySelectorAll('.schedule-card').length),
    1,
  )
  // 切到下一月的安排：浏览不会启动执行，返回时仍是刚选的周。
  await doIt(()=>document.querySelector('.sw-layout').click())
  await doIt(()=>document.querySelector('.sw-range').click())
  await doIt(()=>document.querySelector('.sw-month-head button:last-child').click())
  await doIt(()=>[...document.querySelectorAll('.sw-month-grid button:not([data-other])')].find(b=>b.textContent==='15').click())
  await wait(()=>document.querySelector('.sw-slot button'))
  const range=await evaluate("document.querySelector('.sw-range').textContent")
  await doIt(()=>document.querySelector('.sw-slot button').click())
  await wait(() => {
    const detail = document.querySelector('.schedule-plan-detail')
    return detail && !detail.innerText.includes('本次安排尚无运行回执') && !detail.innerText.includes('预计运行') && !detail.innerText.includes('还没有运行记录')
  })
  await doIt(()=>document.querySelector('.schedule-header button').click())
  await wait(s=>document.querySelector('.sw-range')?.textContent===s,range)
  // 离开计划页：从普通工作台观察到期会话，再从运行记录主动打开结果。
  await clickText('新建会话')
  await wait(() => document.querySelector('[data-context-session]'), null, 115000)
  await clickText('定时任务')
  await clickText('运行记录')
  await wait(
    () => document.querySelector('.schedule-record [data-status=completed]'),
    null,
    115000,
  )
  await doIt(() => document.querySelector('.schedule-record').click())
  await wait(() =>
    document
      .querySelector('.schedule-chat')
      ?.innerText.includes('定时执行验收回执'),
  )
  await wait(() => document.querySelector('.schedule-rail .schedule-record'))
  assert.equal(model.requests.length, 1)
  await doIt(()=>document.querySelector('.schedule-rail-header .schedule-more').click())
  await wait(()=>[...document.querySelectorAll('[role=menuitem]')].some(item=>item.textContent==='返回任务列表'))
  await doIt(()=>[...document.querySelectorAll('[role=menuitem]')].find(item=>item.textContent==='返回任务列表').click())
  await clickText('定时任务')
  await wait(()=>document.querySelector('.sw-layout'))
  await doIt(()=>document.querySelector('.sw-layout').click())
  await wait(s=>[...document.querySelectorAll('.schedule-name')].some(x=>x.textContent===s),title)
  await clickText(title)
  await wait(()=>document.querySelector('.schedule-chat')?.innerText.includes('定时执行验收回执'))
  await wait(()=>document.querySelector('.schedule-rail [aria-current=true]'))
  // 只为本次临时 profile 种入旧记录；确认有真实会话时也能从旁栏进入核查，而不是又打开聊天。
  const db = new DatabaseSync(join(profile, 'runtime/schedules.sqlite'))
  try {
    const { plan, session, spec } = db.prepare("SELECT plan,session,spec FROM runs WHERE status='completed' LIMIT 1").get()
    const anchor=db.prepare('SELECT message FROM run_messages JOIN runs ON run_messages.run=runs.id WHERE runs.plan=? AND runs.session=?').get(plan,session)?.message
    assert.ok(anchor,'没有保存本次执行对应的真实消息')
    const key = randomUUID(), start = Date.now() - 120 * 86400000
    const insert = db.prepare('INSERT INTO runs(id,plan,spec,due,status,session,manual) VALUES(?,?,?,?,?,?,0)')
    db.exec('BEGIN IMMEDIATE')
    insert.run(key,plan,spec,start,'unknown',session)
    for(let i=1;i<=105;i++) insert.run(randomUUID(),plan,spec,start+i*86400000,'skipped','')
    db.exec('COMMIT')
    await wait(() => document.querySelector('.schedule-rail .schedule-record')?.querySelector('[data-status=unknown]'))
    await doIt(() => document.querySelector('.schedule-rail .schedule-record').click())
    await wait(() => document.querySelector('.schedule-outcome')?.innerText.includes('确认已核查'))
    await clickText('确认已核查')
    await wait(() => document.querySelector('[role=dialog]'))
    await doIt(() => [...document.querySelectorAll('[role=dialog] button')].find(e=>e.textContent.trim()==='确认已核查').click())
    await wait(() => !document.querySelector('[role=dialog]') && !document.querySelector('.schedule-record [data-status=unknown]'))
    assert.equal(db.prepare('SELECT status FROM runs WHERE id=?').get(key).status,'reviewed')
    assert.equal(model.requests.length,1)
    console.log('已验证 105 条更新记录后仍可核查旧轮次，核查不会重发指令。')
    // 只丢弃本次隔离窗口的第一份手动受理回执，保留真的提交、运行记录及其他连接消息。
    await doIt(() => {
      const original = WebSocket.prototype.send
      WebSocket.prototype.send = function(frame) {
        const req = typeof frame === 'string' ? JSON.parse(frame) : null
        if (req?.method === '_monkeyai/schedules/run') {
          WebSocket.prototype.send = original
          const receive = this.onmessage
          this.onmessage = function(event) {
            const reply = JSON.parse(event.data)
            if (reply.id === req.id && 'result' in reply) {
              this.onmessage = receive
              document.documentElement.dataset.droppedRun = req.params.requestId
            } else receive.call(this,event)
          }
        }
        return original.call(this,frame)
      }
    })
    const manualCompleted = () => [...document.querySelectorAll('.schedule-record')].filter(e => e.innerText.includes('手动运行') && e.querySelector('[data-status=completed]')).length
    await clickText('立即运行')
    await wait(() => document.documentElement.dataset.droppedRun)
    await wait(manualCompleted, null, 30000)
    const submitted = await doIt(() => document.documentElement.dataset.droppedRun)
    assert.equal(db.prepare('SELECT status FROM runs WHERE id=?').get(submitted)?.status,'completed')
    const before = await evaluate('performance.timeOrigin')
    await rpc('Page.reload', {})
    const until = Date.now() + 25000
    let reloaded = false
    while (!reloaded && Date.now() < until) {
      reloaded = await doIt(old => performance.timeOrigin !== old && !!document.querySelector('.schedule-plan-detail'), before).catch(() => false)
      if (!reloaded) await new Promise(r => setTimeout(r,150))
    }
    assert(reloaded,'刷新后未恢复计划详情')
    await clickText('确认上次提交')
    await wait(() => [...document.querySelectorAll('.schedule-plan-detail button')].some(e => e.textContent.trim() === '立即运行' && !e.disabled))
    const countManual = () => db.prepare('SELECT count(*) AS n FROM runs WHERE plan=? AND manual=1').get(plan).n
    assert.equal(countManual(),1)
    assert.equal(model.requests.length,2)
    await clickText('立即运行')
    await wait(() => [...document.querySelectorAll('.schedule-record')].filter(e => e.innerText.includes('手动运行') && e.querySelector('[data-status=completed]')).length === 2, null, 30000)
    assert.equal(countManual(),2)
    assert.equal(model.requests.length,3)
    console.log('已验证真实受理回执丢失、轮次完成、窗口刷新后确认不重跑，主动另跑只新增一轮。')
  } finally { db.close() }
  console.log('已验证双列、设置、暂停筛选、真实到点执行、会话正文及右侧记录。')
  }
  }
} catch (e) {
  if (evaluate)
    console.error(
      '验收页面：',
      await evaluate('document.body.innerText.slice(0,1400)').catch(() => ''),
    )
  throw e
} finally {
  if (ws) ws.close()
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM')
    await ended
  }
  await cp.close()
  await model.close()
  rmSync(dir, { recursive: true, force: true })
}
