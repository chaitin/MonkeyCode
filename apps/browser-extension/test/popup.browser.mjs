/**
 * [INPUT]: 依赖真实 Chrome、扩展 popup 源码与可控的状态及下载权限回执。
 * [OUTPUT]: 验证乱序回执、断线语言回退、下载授权拒绝及重新连接后的提示。
 * [POS]: 桌面扩展弹窗的异步交互回归；隔离 Chrome API，运行实际构建的页面代码。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('迟到的权限和状态回执不会把阿语弹窗切回旧语言', async () => {
  const bundle = await build({ entryPoints: [fileURLToPath(new URL('../src/popup.ts', import.meta.url))], bundle: true, write: false, target: 'chrome125' })
  const browser = await chromium.launch(process.env.MONKEYAI_BROWSER_EXECUTABLE ? { executablePath: process.env.MONKEYAI_BROWSER_EXECUTABLE } : { channel: 'chrome' })
  try {
    const page = await browser.newPage({ locale: 'fr-FR' })
    await page.setContent(await readFile(new URL('../src/popup.html', import.meta.url), 'utf8'))
    await page.evaluate(() => {
      window.statusReplies = []
      window.permissionReplies = []
      chrome.runtime = {
        sendMessage: () => new Promise(resolve => window.statusReplies.push(resolve)),
        onMessage: { addListener: listener => { window.refreshPopup = () => listener({ type: 'browser-control:status' }) } },
      }
      chrome.tabs = { query: async () => [{ id: 1 }] }
      chrome.permissions = { contains: () => new Promise(resolve => window.permissionReplies.push(resolve)) }
    })
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.waitForFunction(() => window.statusReplies.length === 1)
    await page.evaluate(() => window.statusReplies[0]({ connected: true, locale: 'ja-JP' }))
    await page.waitForFunction(() => window.permissionReplies.length === 1)
    await page.evaluate(() => { window.refreshPopup(); window.refreshPopup() })
    await page.evaluate(() => window.statusReplies[2]({ connected: true, locale: 'ar' }))
    await page.waitForFunction(() => window.permissionReplies.length === 2)
    await page.evaluate(() => window.permissionReplies[1](false))
    await page.waitForSelector('button.link')
    const expected = await page.locator('main').innerText()
    assert.match(expected, /التنزيلات/)
    await page.evaluate(() => {
      window.permissionReplies[0](true)
      window.statusReplies[1]({ error: 'offline' })
    })
    assert.equal(await page.locator('html').getAttribute('lang'), 'ar')
    assert.equal(await page.locator('html').getAttribute('dir'), 'rtl')
    assert.equal(await page.locator('main').innerText(), expected)

    await page.evaluate(() => {
      window.connected = true
      window.allowed = false
      chrome.runtime.sendMessage = async () => ({ connected: window.connected, locale: 'ar' })
      chrome.permissions.contains = async () => window.allowed
      chrome.permissions.request = async () => window.allowed
    })
    await page.locator('button.link').click()
    await page.waitForSelector('.feedback')
    assert.match(await page.locator('.feedback').innerText(), /لم يمنح/)
    await page.evaluate(() => { window.connected = false; window.refreshPopup() })
    await page.waitForFunction(() => document.documentElement.lang === 'fr-FR')
    assert.equal(await page.locator('html').getAttribute('dir'), 'ltr')
    assert.equal(await page.locator('.feedback,button.link').count(), 0)
    await page.evaluate(() => { window.connected = true; window.refreshPopup() })
    await page.waitForSelector('button.link')
    assert.equal(await page.locator('.feedback').count(), 0)
    await page.evaluate(() => { window.allowed = true })
    await page.locator('button.link').click()
    await page.waitForFunction(() => !document.querySelector('button.link'))
    assert.equal(await page.locator('main p').filter({ hasText: /التنزيلات/ }).count(), 1)
  } finally { await browser.close() }
})
