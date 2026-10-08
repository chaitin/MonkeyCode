#!/usr/bin/env node
// Dev/CI exporter. Desktop export uses Electron's BrowserWindow and the same core.
import { realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { exportEditablePptx, insideExportRoot } from './editable_export_core.mjs'

const fail = message => { throw new Error(message) }
const [manifestArg, outputArg] = process.argv.slice(2)
if (!manifestArg || !outputArg) fail('usage: node export_editable_pptx.mjs <slide-manifest.json> <output.pptx>')

const result = await exportEditablePptx({
  manifestFile: manifestArg,
  output: outputArg,
  openBrowser: async ({ workspace, temp }) => {
    let browser
    try {
      browser = await chromium.launch({
        ...(process.env.MONKEYAI_PPT_CHROMIUM ? { executablePath: process.env.MONKEYAI_PPT_CHROMIUM } : {}),
        headless: true,
      })
    } catch (error) {
      fail(`pptx_chromium_unavailable: ${error instanceof Error ? error.message : String(error)}`)
    }
    const sourceContext = await browser.newContext({ viewport: { width: 1920, height: 1080 }, javaScriptEnabled: false, deviceScaleFactor: 1 })
    const exportContext = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })
    const restrictRequests = async route => {
      const url = route.request().url()
      if (route.request().resourceType() === 'script') return route.abort()
      if (url.startsWith('data:')) return route.continue()
      if (url.startsWith('file:')) {
        try {
          const file = await realpath(fileURLToPath(url))
          if (insideExportRoot(workspace, file) || insideExportRoot(temp, file)) return route.continue()
        } catch { /* Missing file: abort below. */ }
      }
      return route.abort()
    }
    await sourceContext.route('**/*', restrictRequests)
    await exportContext.route('**/*', restrictRequests)
    return {
      openSourcePage: () => sourceContext.newPage(),
      openExportPage: () => exportContext.newPage(),
      close: async () => {
        await sourceContext.close()
        await exportContext.close()
        await browser.close()
      },
    }
  },
})
console.log(JSON.stringify(result))
