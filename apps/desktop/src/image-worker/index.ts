/**
 * [INPUT]: 依赖 utilityProcess 的 parentPort、私有请求校验及图片操作。
 * [OUTPUT]: 串行执行有界图片请求并返回规范化结果；不导入 Electron。
 * [POS]: 隔离原生加载与像素故障的 worker 入口，原生致命退出由宿主监督。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { imageCapabilityFailure } from '@monkeyai/protocol'
import { createImageOperations } from './operations'
import { isImageRequest, type ImageWorkerResponse } from './protocol'

type ParentPort = { on(type: 'message', listener: (event: { data: unknown }) => void): void; postMessage(message: ImageWorkerResponse): void }
const port = (process as unknown as { parentPort?: ParentPort }).parentPort
if (!port) process.exit(2)
const execute = createImageOperations(undefined, undefined, line => process.stderr.write(`[image] ${line}\n`))
let busy = false
port.on('message', ({ data }) => {
  if (!isImageRequest(data)) return
  const identity = { version: 1 as const, generation: data.generation, requestId: data.requestId }
  if (busy) { port.postMessage({ ...identity, ok: false, error: { code: 'image_queue_full' } }); return }
  busy = true
  void execute(data.job).then(result => {
    port.postMessage({ ...identity, ok: true, result })
  }, error => {
    const failure = imageCapabilityFailure(error)
    const code = (error as { code?: unknown })?.code
    port.postMessage({ ...identity, ok: false, error: failure ?? { code: code === 'canvas_preview_blank' || code === 'html_preview_unavailable' || code === 'image_resource_limit' ? code : 'image_input_invalid' } })
  }).finally(() => { busy = false }).catch(() => { process.exit(1) })
})
