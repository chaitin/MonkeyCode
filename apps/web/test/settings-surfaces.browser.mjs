/**
 * [INPUT]: 真实设置导航、隔离账号与资源数据、生产主题样式和本机 Chromium。
 * [OUTPUT]: 逐页检查四主题的全部 16 个设置分区，验证卡片、分组、字段、仅浅色搭配壁纸时的无外框分组与次级操作底色、选中及悬停层级；覆盖门户下拉、资源列表、窄窗、输入焦点和移除壁纸恢复。
 * [POS]: WEB_PREVIEW_URL=http://localhost:5180 node apps/web/test/settings-surfaces.browser.mjs；截图和样式报告写临时目录，不访问真实账号，不代替 Win7 真机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import sharp from 'sharp'

const base = process.env.WEB_PREVIEW_URL
if (!base) throw new Error('请指定已启动前端的 WEB_PREVIEW_URL')
const audit = process.argv.includes('--audit')
const output = mkdtempSync(join(tmpdir(), 'monkeyai-settings-surfaces-'))
const sections = ['account', 'devices', 'billing', 'appearance', 'shortcuts', 'storage', 'models', 'goals', 'experts', 'rules', 'skills', 'knowledgeBases', 'tools', 'browser', 'updates', 'diagnostics']
const themes = audit ? ['light'] : ['light', 'dark', 'century-blue', 'textured-gray']
const image = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="960"><defs><linearGradient id="g" x2="100%" y2="100%"><stop stop-color="#365d40"/><stop offset=".5" stop-color="#90a8b4"/><stop offset="1" stop-color="#dabca1"/></linearGradient></defs><rect width="1440" height="960" fill="url(#g)"/><circle cx="1100" cy="340" r="220" fill="#bf9ea7"/></svg>')).png().toBuffer()
const background = { image: 'data:image/png;base64,' + image.toString('base64'), opacity: 25, blur: 3 }
const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
assert.ok(executablePath, '没有可用的本机 Chromium')
const browser = await chromium.launch({ executablePath, headless: true })
const report = {}
const failures = []
const check = (actual, expected, message) => {
  try { assert.deepEqual(actual, expected, message) }
  catch (error) { failures.push(error.message) }
}
console.log('设置逐页验收目录：' + output)

async function seed(page) {
  await page.evaluate(async () => {
    const { host } = await import('/src/services/host/index.ts')
    const { useAuth } = await import('/src/entities/account/store.ts')
    const { useSettings } = await import('/src/features/settings/store.ts')
    const { useBilling } = await import('/src/features/billing/store.ts')
    const account = useAuth.getState().account
    const accounts = [
      { ...account, loggedIn: true },
      { ...account, id: 'preview-secondary', user: { id: 'preview-secondary', name: '备用账号', email: 'second@example.invalid' }, loggedIn: false },
    ]
    host.features = { ...host.features, browserControl: true }
    host.getAuthStatus = async () => ({ loggedIn: true, account, lastServer: account.server })
    host.listAccounts = async () => ({ accounts })
    useAuth.setState({ accounts })
    const common = { ownership_type: 'system', required: false, version: '1', updated_at: '2026-11-16T00:00:00Z', user: account.user, tags: [] }
    const rule = { ...common, id: 'preview-rule', name: '输出规范', description: '先说明结果，再列出需要确认的事项。', content: '先说明结果，再列出需要确认的事项。' }
    const expert = { ...common, id: 'preview-expert', name: '文档审阅', description: '检查文档的内容和表达。', available: true, issues: [], prompt: '清楚说明需要调整的内容。', default_model_id: 'grok', skills: [] }
    const skill = { ...common, id: 'preview-skill', resourceId: 'skill/preview', name: '会议纪要', description: '整理讨论结论与待办事项。', ready: true }
    const config = useSettings.getState().config
    useSettings.setState({
      loading: false, error: null, load: async () => {},
      config: { ...config, models: { ...config.models, status: { state: 'ok', version: '1', fetchedAt: '2026-11-16T00:00:00Z', gatewayBaseUrl: null, keyPrefix: 'preview', keyExpiresAt: null, error: null } }, goals: { default_token_budget: 200000000 }, mcp: [{ name: 'workspace', transport: 'stdio', command: 'fixture' }],
        server: { ...config.server, rules: [rule], experts: [expert], skills: [skill], connectors: [{ ...common, id: 'preview-connector', runtimeName: 'preview-connector', name: '团队资料', description: '查询共享项目资料。', authorization_mode: 'none', authorization_status: 'not_required', tools: [{ name: 'read', description: '查看资料' }] }] } },
    })
    const kb = { ...common, id: 'preview-knowledge', name: '团队文档', description: '集中查看项目资料与使用说明。', enabled: true, revision: 1, embedding_configured: true,
      document_count: 12, learned_count: 12, index_job_summary: { pending: 0, running: 0, failed: 0 } }
    const originalRequest = host.accountRequest?.bind(host)
    host.accountRequest = async (method, params) => {
      if (method === '_monkeyai/kb/list') return { result: { knowledge_bases: [kb], total_count: 1, page: params.page, page_size: params.page_size, version: '1' } }
      if (originalRequest) return originalRequest(method, params)
      throw new Error('视觉夹具不支持该账号请求：' + method)
    }
    const date = '2026-11-16T00:00:00Z'
    useBilling.setState({
      overview: { account: { id: 'preview-balance', user_id: account.user.id, balance: '1280', quota: '2000', period_start_at: date, period_end_at: '2026-12-16T00:00:00Z' }, policy: { enabled: true, charging_mode: 'local' }, fetchedAt: date },
      entries: { items: [{ id: 'preview-entry', transaction_id: null, entry_type: 'charge', category: 'model', item_name: '文档整理', credit_delta: '-2.5', balance_after: '1280', mode: 'local', occurred_at: date }], total: 1, page: 1, page_size: 20 },
      overviewIssue: null, entriesIssue: null, refreshOverview: async () => {}, loadEntries: async () => {},
    })
    host.browserControl = { ...host.browserControl,
      status: async () => ({ available: true, instance: 'preview-browser', stateVersion: 1, connections: [], registered: false, extensionId: '' }), onState: () => () => {} }
    host.dataLocation = { ...host.dataLocation,
      get: async () => ({ dir: 'C:/preview/data', defaultDir: 'C:/preview/data', source: 'default', cleanup: null, lastResult: null }),
      usage: async () => ({ bytes: 125829120, files: 128 }) }
    host.getDiagnostics = async () => ({ name: '银猴', version: '0.0.0-preview', electron: '22', chrome: '108', node: '16', runtime: 'ready', packaged: false,
      userDataDir: 'C:/preview/data', arch: 'x64', osName: 'windows', osVersion: '7', hostname: '预览设备', logsDirectory: 'C:/preview/logs', logFile: 'preview.log', logFileSize: 1024 })
  })
}

async function select(page, section) {
  await page.locator('.settings-nav [data-section="' + section + '"]').click()
  await page.locator('.settings-nav [data-section="' + section + '"][aria-current="page"]').waitFor()
  await page.locator('[data-settings-scroll]').evaluate(async node => {
    node.scrollTop = 0
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  if (['experts', 'rules', 'skills', 'knowledgeBases'].includes(section)) await page.locator('[data-settings-scroll] .resource-card').first().waitFor()
  if (section === 'models') await page.locator('.model-resource').first().waitFor()
  if (section === 'tools') await page.locator('.connector-resource').first().waitFor()
}

async function read(page) {
  return page.locator('.settings-dialog').evaluate(dialog => {
    const content = dialog.querySelector('[data-settings-scroll]')
    const group = '[data-slot="card"],.resource-card,.model-resource,.connector-resource,.settings-appearance>section,[class~="bg-muted/35"],ul.rounded-md.border,ul.rounded-xl.border,div.rounded-xl.border,section.rounded-xl.border,details.rounded-xl.border,.browser-setup'
    const field = '[data-slot="input"],[data-slot="textarea"],[data-slot="select-trigger"],.resource-search'
    const snapshot = selector => [...content.querySelectorAll(selector)].filter(node => node.getBoundingClientRect().width > 0).map(node => ({
      tag: node.tagName, slot: node.dataset.slot ?? '', class: node.className, background: getComputedStyle(node).backgroundColor,
      shadow: getComputedStyle(node).boxShadow, color: getComputedStyle(node).color,
      border: getComputedStyle(node).borderColor, ordinaryAction: !node.matches('[aria-pressed], [aria-invalid="true"], .text-destructive'),
    }))
    const probe = document.createElement('span')
    dialog.append(probe)
    const resolve = variable => { probe.style.backgroundColor = 'var(' + variable + ')'; return getComputedStyle(probe).backgroundColor }
    const expected = { group: resolve('--settings-group'), field: resolve('--theme-field-veil'), highlight: resolve('--theme-highlight-veil'), primary: resolve('--theme-control-veil') }
    probe.remove()
    return { expected, groups: snapshot(group), fields: snapshot(field),
      buttons: snapshot('[data-slot="button"][data-variant="outline"],[data-slot="button"][data-variant="secondary"]'),
      selected: getComputedStyle(dialog.querySelector('[aria-current="page"]')).backgroundColor,
      overflow: content.scrollWidth > content.clientWidth + 1 }
  })
}

try {
  for (const theme of themes) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })
    await context.addInitScript(() => localStorage.setItem('monkeyai.prefs', JSON.stringify({ customBackground: null })))
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => /^https?:/.test(route.request().url()) && new URL(route.request().url()).origin !== new URL(base).origin ? route.abort() : route.continue())
    await page.goto(new URL('/test/session-controls-preview.html?scene=home&background&devices&platform=win32&settings=account&theme=' + theme, base).href)
    await page.locator('.settings-dialog').waitFor()
    await seed(page)
    await page.locator('.settings-nav [data-section="browser"]').waitFor()
    check(await page.locator('.settings-nav [data-section]').count(), 16)
    const plain = {}
    const shots = []
    report[theme] = {}
    for (const phase of audit ? ['plain', 'wallpaper'] : ['plain', 'wallpaper', 'restored']) {
      await page.evaluate(async value => {
        const { usePrefs } = await import('/src/shared/prefs/store.ts')
        usePrefs.setState({ customBackground: value })
      }, phase === 'wallpaper' ? background : null)
      await page.waitForFunction(enabled => document.documentElement.hasAttribute('data-custom-background') === enabled, phase === 'wallpaper')
      report[theme][phase] = {}
      for (const section of sections) {
        await select(page, section)
        const colors = await read(page)
        report[theme][phase][section] = colors
        if (phase === 'plain') plain[section] = colors
        if (!audit) {
          check(colors.overflow, false, theme + '：正文不横向溢出 ' + section)
          if (theme === 'light' && phase !== 'wallpaper' && section === 'account') {
            const list = colors.groups.find(group => group.tag === 'UL')
            check(Boolean(list && list.border !== 'rgba(0, 0, 0, 0)'), true, '无壁纸的账号列表保留原有描边')
          }
          if (phase === 'wallpaper') {
            for (const group of colors.groups) {
              check(group.background, colors.expected.group, theme + '：卡片与分组统一底色 ' + section + ' ' + group.class)
              if (theme === 'light') check(group.border, 'rgba(0, 0, 0, 0)', '浅色壁纸：普通分组无装饰外框 ' + section)
            }
            for (const field of colors.fields) check(field.background, colors.expected.field, theme + '：字段统一底色 ' + section + ' ' + field.class)
            if (theme === 'light' && section === 'account') check(colors.buttons.filter(b => b.ordinaryAction).length >= 3, true, '账号页三个次级操作均纳入对比检查')
            for (const button of colors.buttons) {
              if (theme === 'light' && button.ordinaryAction) {
                check(button.background !== colors.expected.field, true, '浅色壁纸下次级操作不能与字段同底色 ' + section)
                check(button.background !== colors.expected.group, true, '浅色壁纸下次级操作与分组靠底色区分 ' + section)
              } else check(button.background, colors.expected.field, theme + '：保留原有按钮底色 ' + section)
            }
            check(colors.selected, colors.expected.highlight, theme + '：导航选中统一高亮 ' + section)
          }
          if (phase === 'restored') check(colors, plain[section], theme + '：移除壁纸恢复原主题 ' + section)
        }
        if (phase === 'wallpaper') {
          const path = join(output, theme + '-' + section + '.png')
          await page.mouse.move(0, 0)
          await page.locator('.settings-dialog').screenshot({ path })
          const label = Buffer.from('<svg width="360" height="26"><rect width="360" height="26" fill="#202020"/><text x="10" y="18" fill="white" font-size="14">' + section + '</text></svg>')
          const thumbnail = await sharp(path).resize(360, 250).extend({ top: 26, bottom: 0, left: 0, right: 0, background: '#202020' }).composite([{ input: label, top: 0, left: 0 }]).png().toBuffer()
          shots.push({ input: thumbnail, left: (shots.length % 4) * 360, top: Math.floor(shots.length / 4) * 276 })
        }
      }
      if (phase === 'wallpaper' && !audit) {
        await select(page, 'billing')
        const trigger = page.locator('[data-settings-scroll] [data-slot="select-trigger"]').first()
        await trigger.click()
        await page.locator('[data-slot="select-content"]').waitFor()
        const selected = page.locator('[data-slot="select-item"][data-selected]').first()
        await selected.waitFor()
        const menuColor = await selected.evaluate(node => getComputedStyle(node).backgroundColor)
        await page.locator('[data-slot="select-content"]').screenshot({ path: join(output, theme + '-select.png') })
        check(menuColor, report[theme][phase].billing.expected.highlight, theme + '：门户下拉当前项沿用统一高亮')
        await page.keyboard.press('Escape')
        await trigger.hover()
        check(await trigger.evaluate(node => getComputedStyle(node).backgroundColor), report[theme][phase].billing.expected.highlight, theme + '：下拉框悬停沿用统一高亮')
        await select(page, 'rules')
        const toggle = page.locator('.resource-layout-toggle button').first()
        await toggle.click()
        await page.locator('[data-resource-layout="list"] .resource-card').first().hover()
        check(await page.locator('.resource-card').first().evaluate(node => getComputedStyle(node).backgroundColor), report[theme][phase].rules.expected.highlight, theme + '：资源列表悬停沿用统一高亮')
        await select(page, 'goals')
        const input = page.locator('#goal-default-budget')
        await input.fill('0')
        check(await input.getAttribute('aria-invalid'), 'true')
        await input.press('Shift+Tab')
        await page.keyboard.press('Tab')
        await page.locator('#goal-default-budget:focus-visible').waitFor()
        check(await input.evaluate(node => {
          const css = getComputedStyle(node)
          return node.matches(':focus-visible') && (css.outlineStyle !== 'none' || css.boxShadow !== 'none' || css.borderColor !== 'rgba(0, 0, 0, 0)')
        }), true, theme + '：保留可见的键盘焦点')
        check(await page.locator('[data-settings-scroll] button[type="submit"]').isDisabled(), true, '保留校验与禁用状态')
        await page.setViewportSize({ width: 390, height: 760 })
        for (const section of sections) {
          await select(page, section)
          check((await read(page)).overflow, false, theme + '：窄窗正文不横向溢出 ' + section)
        }
        await page.screenshot({ path: join(output, theme + '-narrow.png') })
        await page.setViewportSize({ width: 1280, height: 900 })
      }
    }
    await sharp({ create: { width: 1440, height: 1104, channels: 4, background: '#202020' } }).composite(shots).png().toFile(join(output, theme + '-overview.png'))
    assert.deepEqual(errors, [], theme + '：没有页面运行错误')
    await context.close()
    console.log('已逐页检查 ' + theme + ' 的 16 个分区')
  }
  assert.deepEqual(failures, [], '设置视觉检查存在差异')
  console.log(audit ? '基线记录完成' : '通过：四主题、全部设置页、门户下拉、资源列表、窄窗与关闭壁纸恢复。')
} finally {
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2))
  await browser.close()
}
