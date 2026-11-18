/**
 * [INPUT]: 依赖 ohpm 解包后的 harmony/oh_modules/@rnoh/react-native-openharmony 源码。
 * [OUTPUT]: 让 RNOH 的 WebSocket 建连时带上 supportOriginPort。
 * [POS]: 鸿蒙打包的补丁阶段，必须在 `ohpm install` 之后、hvigorw 之前；
 *        直接改 oh_modules 会在下次 ohpm install 被整包覆盖，所以要每次重建。
 * [PROTOCOL]: API 26 起 @ohos.net.webSocket 才有 supportOriginPort，见 SDK 的
 *             @ohos.net.webSocket.d.ts；低版本忽略该字段，不会报错。
 *
 * 为什么需要：鸿蒙 netstack 用 libwebsockets 生成握手头，`i.origin` 为空时
 * 自己拼成 `scheme://host`——**端口被丢掉**。服务端按 MONKEYAI_PUBLIC_URL
 * 全等比对 Origin，带非默认端口时直接 403，而客户端只能看到 close 1006。
 * 客户端塞自定义 Origin 头没用：系统那条排在前面，Go 的 Header.Get 取第一条。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 直接执行时跑一次；被 build.mjs import 时不自动跑。 */
const invokedDirectly =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)

const TARGET = join(
  root,
  'harmony/oh_modules/@rnoh/react-native-openharmony/src/main/ets/RNOHCorePackage/turboModules/WebSocketTurboModule.ts',
)

/** 幂等标记：已经打过就不再动。 */
const MARKER = 'supportOriginPort'

/** 插入点：紧接在 wsOptions 创建之后。 */
const ANCHOR = '    const wsOptions: webSocket.WebSocketRequestOptions = {};\n'

const PATCH = `    // [monkeyai patch] 鸿蒙 netstack 默认拼 Origin 只到 scheme://host，端口被丢掉；
    // 服务端按 PublicURL 全等比对会直接 403。API 26 起支持保留端口。
    wsOptions.supportOriginPort = true;
`

/**
 * 给解包后的 RNOH 打补丁。
 *
 * 找不到目标文件时抛错而不是静默跳过：静默跳过会产出一个「看起来构建成功、
 * 但鸿蒙仍然连不上」的包，比构建失败更难查。
 */
export function patchRnohWebSocket(projectRoot = root) {
  const file = join(
    projectRoot,
    'harmony/oh_modules/@rnoh/react-native-openharmony/src/main/ets/RNOHCorePackage/turboModules/WebSocketTurboModule.ts',
  )
  if (!existsSync(file)) {
    throw new Error(`未找到 RNOH 的 WebSocket 模块，ohpm install 是否成功？${file}`)
  }
  const source = readFileSync(file, 'utf8')
  if (source.includes(MARKER)) return { file, changed: false }

  const at = source.indexOf(ANCHOR)
  if (at < 0) {
    throw new Error('RNOH 的 WebSocket 模块结构与预期不符，无法注入 supportOriginPort')
  }
  const insertAt = at + ANCHOR.length
  writeFileSync(file, source.slice(0, insertAt) + PATCH + source.slice(insertAt))
  return { file, changed: true }
}

if (invokedDirectly) {
  const { file, changed } = patchRnohWebSocket()
  console.log(`${changed ? '已注入' : '已存在'} supportOriginPort → ${file}`)
}
