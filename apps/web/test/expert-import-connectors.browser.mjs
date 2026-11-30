/**
 * [INPUT]: 真实专家设置页、共享选择框、隔离的连接器目录与 Chromium 滚轮事件。
 * [OUTPUT]: 验证菜单四边位于导入弹窗内，并覆盖十语知识库映射和确认后提交、列表滚动、末项绑定、悬停箭头、键盘选择与重复映射禁用。切换到阿语后从确认导入进入导入结果。
 * [POS]: 专家 ZIP 导入的浏览器回归；测试提供文件路径、预检结果与连接器目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listenViteServer } from './helpers/vite-server.mjs'

const { chromium } = createRequire(import.meta.url)('playwright')
const root = fileURLToPath(new URL('..', import.meta.url))
const server = await listenViteServer({ root, configFile: join(root, 'vite.config.ts'), logLevel: 'error' })
let browser
try {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
  browser = await chromium.launch({ executablePath })
  for (const viewport of [{ width: 1000, height: 800 }, { width: 1100, height: 580 }, { width: 360, height: 560 }]) {
    const page = await browser.newPage({ viewport, reducedMotion: 'reduce' })
    await page.goto(`http://127.0.0.1:${server.port}/test/resource-catalog-preview.html?section=experts`)
    const createExpert = page.getByText('新建专家', { exact: true })
    await createExpert.waitFor()
    await page.evaluate(async () => {
      const { host } = await import('/src/services/host/index.ts')
      const { useSettings } = await import('/src/features/settings/store.ts')
      host.accountRequest = async method => {
        if (method !== '_monkeyai/kb/list') throw new Error(method)
        return { result: { knowledge_bases: [{ id: 'kb-1', name: '技术文档', enabled: true }], total_count: 1 } }
      }
      window.importRequests = []
      host.pickFiles = async () => [{ name: 'expert.zip', uri: 'file:///expert.zip' }]
      const connectors = Array.from({ length: 80 }, (_, i) => ({
        id: '06c7d902-1c08-47c7-9010-' + String(i + 1).padStart(12, '0'),
        name: '连接器 ' + (i + 1),
      }))
      const { config } = useSettings.getState()
      useSettings.setState({
        config: { ...config, server: { ...config.server, connectors } },
        importExpert: async (_path, _digest, connectors, _avatar, _progress, books) => {
          window.importRequests.push({ connectors, books })
          return { skills: [], rules: [], expert: { resource: { name: '招聘专家' } } }
        },
        discoverExpert: async () => ({ name: '招聘专家', sha256: 'digest', prompt: '角色设定', knowledge_bases: ['docs'], connectors: ['招聘', '文档'], skills: [], rules: [], ignoredFields: [] }),
      })
    })
    await createExpert.click()
    await page.getByText('导入专家 ZIP 包', { exact: true }).click()
    const chooseBooks = {
      'zh-CN': '选择知识库', 'en-US': 'Choose knowledge bases', 'zh-TW': '選擇知識庫', 'ja-JP': 'ナレッジベースを選択',
      'ko-KR': '지식 베이스 선택', 'es-419': 'Elegir bases de conocimiento', 'de-DE': 'Wissensdatenbanken auswählen',
      'fr-FR': 'Choisir les bases de connaissances', 'ru-RU': 'Выбрать базы знаний', ar: 'اختيار قواعد المعرفة',
    }
    async function switchLanguage(locale) {
      await page.evaluate(async locale => (await import('/src/shared/i18n/index.ts')).setLocale(locale), locale)
    }
    for (const [locale, name] of Object.entries(chooseBooks)) {
      await switchLanguage(locale)
      await page.getByRole('button', { name, exact: true }).click()
      await page.getByRole('checkbox', { name: '技术文档' }).waitFor()
      await page.waitForFunction(() => document.querySelector('[data-import-knowledge="0"] input') === document.activeElement)
      assert.equal(await page.evaluate(() => window.importRequests.length), 0)
    }
    await page.getByRole('checkbox', { name: '技术文档' }).click()
    await switchLanguage('zh-CN')
    await page.getByRole('button', { name: '选择连接器' }).click()
    const first = page.locator('#expert-import-connector-0')
    const second = page.locator('#expert-import-connector-1')
    const list = page.getByRole('listbox')
    const popup = page.locator('[data-slot="select-content"][data-open]')
    const dialog = page.getByRole('dialog', { name: '招聘专家' })
    async function openConnector(trigger) {
      await trigger.click()
      const menu = await popup.boundingBox()
      const bounds = await dialog.boundingBox()
      assert.ok(menu && bounds && menu.height > 0 && menu.height <= 320)
      assert.ok(menu.x >= bounds.x - 1 && menu.x + menu.width <= bounds.x + bounds.width + 1, '菜单左右边缘应在导入弹窗内')
      assert.ok(menu.y >= bounds.y - 1 && menu.y + menu.height <= bounds.y + bounds.height + 1, '菜单上下边缘应在导入弹窗内')
    }
    await openConnector(first)
    const down = popup.locator('[data-slot="select-scroll-down-button"]')
    await down.hover()
    await page.waitForFunction(el => el.scrollTop > 0, await list.elementHandle())
    await list.hover()
    await page.mouse.wheel(0, await list.evaluate(el => el.scrollHeight))
    await page.waitForFunction(el => el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 1, await list.elementHandle())
    assert.equal(await popup.evaluate(el => el.scrollTop), 0, '滚轮只移动选项列表')
    const last = list.getByRole('option', { name: /^连接器 80 · / })
    await last.click()
    assert.match(await first.innerText(), /连接器 80 · /)
    await openConnector(second)
    assert.equal(await last.getAttribute('aria-disabled'), 'true')
    await page.keyboard.press('End')
    await page.keyboard.press('ArrowUp')
    await page.waitForFunction(() => {
      const row = document.activeElement
      const list = row?.closest('[role="listbox"]')
      if (!list || !row.textContent.startsWith('连接器 79 · ')) return false
      const option = row.getBoundingClientRect()
      const bounds = list.getBoundingClientRect()
      return option.top >= bounds.top - 1 && option.bottom <= bounds.bottom + 1
    })
    await page.keyboard.press('Enter')
    assert.match(await second.innerText(), /连接器 79 · /, '键盘选中最后一个可用连接器')
    assert.equal(await page.evaluate(() => window.importRequests.length), 0)
    await switchLanguage('ko-KR')
    await dialog.getByRole('button', { name: '가져오기 확인', exact: true }).waitFor()
    await switchLanguage('ar')
    await dialog.getByRole('button', { name: 'تأكيد الاستيراد', exact: true }).click()
    await dialog.getByRole('region', { name: 'نتائج استيراد الخبير' }).waitFor()
    await page.waitForFunction(() => window.importRequests.length === 1)
    assert.deepEqual(await page.evaluate(() => window.importRequests[0]), {
      books: { docs: 'kb-1' },
      connectors: { 招聘: '06c7d902-1c08-47c7-9010-000000000080', 文档: '06c7d902-1c08-47c7-9010-000000000079' },
    })
    await page.close()
  }
  console.log('专家连接器长列表在桌面和窄窗均可滚动并绑定末项')
} finally {
  await browser?.close()
  await server.close()
}
