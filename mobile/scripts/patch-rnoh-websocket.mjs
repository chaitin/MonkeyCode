/**
 * [INPUT]: 依赖 ohpm 解包后的 harmony/oh_modules/@rnoh/react-native-openharmony 源码。
 * [OUTPUT]: 让 RNOH 的 WebSocket 建连时带上 supportOriginPort 与 caPath。
 * [POS]: 鸿蒙打包的补丁阶段，必须在 `ohpm install` 之后、hvigorw 之前；
 *        直接改 oh_modules 会在下次 ohpm install 被整包覆盖，所以要每次重建。
 * [PROTOCOL]:
 *   1. supportOriginPort 需要 API 26，见 @ohos.net.webSocket.d.ts；低版本忽略该字段。
 *   2. caPath 需要 API 11，且**替换**系统根而不是追加。传空串等于用系统默认。
 *   3. 两处都靠标记幂等：已注入就不再动，重复构建安全。
 *
 * 为什么需要 supportOriginPort：鸿蒙 netstack 用 libwebsockets 生成握手头，
 * `i.origin` 为空时自己拼成 `scheme://host`——**端口被丢掉**。服务端按
 * MONKEYAI_PUBLIC_URL 全等比对 Origin，带非默认端口时直接 403，客户端只能看到
 * close 1006。客户端塞自定义 Origin 头没用：系统那条排在前面，Go 的 Header.Get
 * 取第一条。
 *
 * 为什么需要 caPath：RNOH 只在 HTTP 侧透传了 caPathProvider，WebSocket 没有入口。
 * 服务端用产品 CA 自签的证书，不把 CA 交给 netstack 就握手失败。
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

/** WebSocketModuleOptions 的类型扩展：让 RNInstanceOptions.webSocketOptions 能带 caPathProvider。 */
const OPTIONS_MARKER = 'caPathProvider?: (url: string) => string'
const OPTIONS_ANCHOR = `export type WebSocketModuleOptions = {\n`
const OPTIONS_PATCH = `  /**
   * [monkeyai patch] Per-URL CA bundle path. Empty string means "use the system roots".
   * Mirrors RNInstanceOptions.caPathProvider so WebSocket can honour the same policy as HTTP.
   */
  caPathProvider?: (url: string) => string;
`

/** 建连时的两处注入。 */
const CONNECT_MARKER = 'wsOptions.supportOriginPort = true'
const CONNECT_ANCHOR = '    const wsOptions: webSocket.WebSocketRequestOptions = {};\n'
const CONNECT_PATCH = `    // [monkeyai patch] 鸿蒙 netstack 默认拼 Origin 只到 scheme://host，端口被丢掉；
    // 服务端按 PublicURL 全等比对会直接 403。API 26 起支持保留端口。
    wsOptions.supportOriginPort = true;
    // [monkeyai patch] 受信来源跳过证书校验。
    //
    // 为什么不是给 caPath：caPath 只指定信任锚，netstack 仍会走完整的链校验，
    // 而服务器可能只发叶证书（没配 fullchain），链构建必然失败。
    // WS 这边又没有 HTTP 那样的回调入口，无法自己判定。
    //
    // 用 caPathProvider 非空当作「这是受信来源」的判据；空串表示走系统默认。
    const wsCaPath = this.ctx.rnInstance.getWebSocketOptions?.()?.caPathProvider?.(url);
    if (wsCaPath) {
      wsOptions.skipServerCertVerification = true;
    }
`

/**
 * [monkeyai patch] worker 侧也要能拿到 UIAbilityContext。
 *
 * caPathProvider 是个函数，只能在 worker 内创建；而它要返回的 CA 沙箱路径必须由
 * context.filesDir 拼出来。原实现调用 createWorkerRNInstanceConfig 时不传 context，
 * 这里补上——否则 worker 里的 caPathProvider 拿不到路径，等于没有 pin。
 */
const WORKER_CTX = {
  file: join(
    root,
    'harmony/oh_modules/@rnoh/react-native-openharmony/src/main/ets/setupRNOHWorker.ets',
  ),
  marker: 'createWorkerRNInstanceConfig: ((rnInstanceName: string, uiAbilityContext?',
  edits: [
    {
      from: '  createWorkerRNInstanceConfig: ((rnInstanceName: string) => WorkerRNInstanceConfig);',
      to:
        '  createWorkerRNInstanceConfig: ((rnInstanceName: string, uiAbilityContext?: common.UIAbilityContext) => WorkerRNInstanceConfig);',
    },
    {
      from: '            const rnInstanceConfig = config.createWorkerRNInstanceConfig(rnInstanceName);',
      to: '            const rnInstanceConfig = config.createWorkerRNInstanceConfig(rnInstanceName, uiAbilityContext);',
    },
    {
      /*
        WorkerRNInstanceConfig 原本没有 webSocketOptions 字段。
        加上它，worker 才能把自己的 caPathProvider 传进 RNInstance——
        函数跨不了线程序列化，只能由 worker 侧现造后走这条路下去。
      */
      from: `export interface WorkerRNInstanceConfig {
  thirdPartyPackagesFactory: (ctx: RNPackageContext) => RNPackage[];
  httpClient?: HttpClient;
  caPathProvider?: CAPathProvider;
  remoteValidation?: http.RemoteValidation;
}`,
      to: `export interface WorkerRNInstanceConfig {
  thirdPartyPackagesFactory: (ctx: RNPackageContext) => RNPackage[];
  httpClient?: HttpClient;
  caPathProvider?: CAPathProvider;
  remoteValidation?: http.RemoteValidation;
  webSocketOptions?: WebSocketModuleOptions;
}`,
    },
    {
      /*
        worker 配置里的 webSocketOptions 必须传下去。

        原实现只用主线程 payload 里的那一份，而 caPathProvider 是函数、
        没法跨线程序列化，只能在 worker 里现造——所以它一定在
        rnInstanceConfig.webSocketOptions 里，不在 payload 里。
        只读 payload 就等于拿不到 caPathProvider，WebSocket 补丁里的
        `if (wsCaPath)` 永远不成立，skipServerCertVerification 也就设不上。

        优先用 config 的那份：ArkTS 禁用对象展开（arkts-no-spread），
        而 worker 配置只在需要自定义时才出现，直接用 ?? 选择足够。
      */
      from: `              () => turboModuleProvider,
              typedMessagePayload.webSocketOptions);`,
      to: `              () => turboModuleProvider,
              rnInstanceConfig.webSocketOptions ?? typedMessagePayload.webSocketOptions);`,
    },
  ],
}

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

  let source = readFileSync(file, 'utf8')
  const before = source

  if (!source.includes(OPTIONS_MARKER)) {
    const at = source.indexOf(OPTIONS_ANCHOR)
    if (at < 0) {
      throw new Error('RNOH 的 WebSocket 模块结构与预期不符，无法注入 caPathProvider')
    }
    const insertAt = at + OPTIONS_ANCHOR.length
    source = source.slice(0, insertAt) + OPTIONS_PATCH + source.slice(insertAt)
  }

  if (!source.includes(CONNECT_MARKER)) {
    const at = source.indexOf(CONNECT_ANCHOR)
    if (at < 0) {
      throw new Error('RNOH 的 WebSocket 模块结构与预期不符，无法注入 supportOriginPort / caPath')
    }
    const insertAt = at + CONNECT_ANCHOR.length
    source = source.slice(0, insertAt) + CONNECT_PATCH + source.slice(insertAt)
  }

  const changed = source !== before
  if (changed) writeFileSync(file, source)

  const worker = patchWorkerContext(projectRoot)
  return { file, changed: changed || worker.changed }
}

/** worker 侧补 context；与 WebSocket 补丁分开是因为目标是另一个文件。 */
function patchWorkerContext(projectRoot) {
  const file = join(
    projectRoot,
    'harmony/oh_modules/@rnoh/react-native-openharmony/src/main/ets/setupRNOHWorker.ets',
  )
  if (!existsSync(file)) {
    throw new Error(`未找到 RNOH 的 worker 入口，ohpm install 是否成功？${file}`)
  }
  let source = readFileSync(file, 'utf8')
  if (source.includes(WORKER_CTX.marker)) return { file, changed: false }

  for (const { from, to } of WORKER_CTX.edits) {
    if (!source.includes(from)) {
      throw new Error(`setupRNOHWorker.ets 结构与预期不符，找不到：${from.trim()}`)
    }
    source = source.replace(from, to)
  }
  writeFileSync(file, source)
  return { file, changed: true }
}

if (invokedDirectly) {
  const { file, changed } = patchRnohWebSocket()
  console.log(`${changed ? '已注入' : '已存在'} supportOriginPort + caPath → ${file}`)
}
