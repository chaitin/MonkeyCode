/**
 * 鸿蒙版 Electron 应用入口。
 *
 * 原 Electron 入口是 ./out/main/index.js（electron-vite 产物）。
 * 这里插入一层引导：先装兼容层，再加载主进程，并保证启动期异常能落到日志里
 * ——鸿蒙侧进程崩溃只会留下 "process gone"，没有堆栈就无从定位。
 *
 * package.json 的 main 指向本文件。
 */
'use strict'

// 先挂异常兜底，再加载任何业务代码。两个 handler 都不吞异常后的流程控制，
// 只负责把堆栈写进 hilog（monkeyai 自己的 logging 会另行落文件）。
process.on('uncaughtException', (error) => {
  console.error('[oh-bootstrap] uncaughtException:', (error && error.stack) || error)
})
process.on('unhandledRejection', (reason) => {
  console.error('[oh-bootstrap] unhandledRejection:', (reason && reason.stack) || reason)
})

// ── 原生模块加载路径 ────────────────────────────────────────────────────────
// 鸿蒙的 musl 链接器有 namespace 隔离：应用资源目录（resfile/...）里的 ELF 无法 dlopen
// （日志：MUSL-LDSO: check ns accessible failed namespace=moduleNs_default），
// 只有随包原生库目录 libs/arm64/ 下的才允许加载。所以自编译的 .node 全部放那里，
// 这里把两个模块的查找路径指过去。必须在加载 main 之前设置（design-provider 会继承 env）。
const NATIVE_LIB_DIR = '/data/storage/el1/bundle/libs/arm64'
process.env.NAPI_RS_NATIVE_LIBRARY_PATH = `${NATIVE_LIB_DIR}/vectorizer/vectorizer.node`
process.env.MONKEYAI_NATIVE_LIB_DIR = `${NATIVE_LIB_DIR}/node-pty`
// ripgrep：ohmyagent 原本把内嵌的 rg 解压到用户数据目录再执行，鸿蒙不允许，故用随包的那份
process.env.OHMYAGENT_RIPGREP_BIN = `${NATIVE_LIB_DIR}/rg`
// sharp 的 WASM 构建在 preRun 里读这个变量决定 libvips 并发
process.env.VIPS_CONCURRENCY = process.env.VIPS_CONCURRENCY || '1'
console.log('[oh-bootstrap] 原生模块路径已设置:', NATIVE_LIB_DIR)

// ── console 接到 hilog ──────────────────────────────────────────────────────
// 打包版主进程的 stdout 被 ACE 接走，console.* 既不进 hilog 也不落到能读的位置，
// 设备上等于全静默。fileshare.node 里有 OH_LOG_Print 的绑定，在最早的位置接上，
// 之后所有 console 输出都能用 `hdc shell hilog | grep MonkeyAI` 看到。
// 只做回显转发：logging.ts 仍然照原样落 main.log，异常的转发不影响启动。
/**
 * 启动探针：把这一步的结果落到 userData/bootstrap.log（644，hdc shell 可读）。
 * 不依赖 logging.ts —— 它要等主进程初始化完才接管，而问题恰恰常出在那之前。
 */
function probe(message) {
  try {
    const { app } = require('electron')
    const fs = require('node:fs')
    const file = `${app.getPath('userData')}/bootstrap.log`
    fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`, { mode: 0o644 })
    try { fs.chmodSync(file, 0o644) } catch {}
  } catch {}
}

let ohlog = null
try {
  const util = require('node:util')
  ohlog = require(`${NATIVE_LIB_DIR}/fileshare.node`)
  const levels = { log: 3, info: 3, debug: 3, warn: 4, error: 5 }
  for (const [name, level] of Object.entries(levels)) {
    const passthrough = console[name].bind(console)
    console[name] = (...args) => {
      passthrough(...args)
      try { ohlog.log(level, util.format(...args)) } catch {}
    }
  }
  probe(`fileshare.node 已加载，hilog 转发就绪（platform=${process.platform} isPackaged=${require('electron').app.isPackaged}）`)
} catch (error) {
  // 接不上就维持原样：启动流程不因诊断通道失败而中断
  probe(`fileshare.node 加载失败：${(error && error.stack) || error}`)
  console.error('[oh-bootstrap] fileshare.node 加载失败，hilog 转发不可用:', (error && error.message) || error)
}

if (ohlog) {
  let packaged = 'unknown'
  try { packaged = String(require('electron').app.isPackaged) } catch {}
  // WARN 级别：确保在 hilog 默认过滤下也看得见
  ohlog.log(4, `[oh-bootstrap] ohlog 就绪 platform=${process.platform} isPackaged=${packaged}`)
}
console.log('[oh-bootstrap] 加载平台兼容层')
require('./shim.js')

console.log('[oh-bootstrap] 加载主进程 out/main/index.js')
try {
  require('./out/main/index.js')
  probe('主进程模块已加载')
  console.log('[oh-bootstrap] 主进程模块已加载（异步初始化见后续日志）')
} catch (error) {
  probe(`主进程加载失败：${(error && error.stack) || error}`)
  console.error('[oh-bootstrap] 主进程加载失败:', (error && error.stack) || error)
  throw error
}

