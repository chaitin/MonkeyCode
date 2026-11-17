/**
 * [INPUT]: 依赖原生 worker 启动边界、平台注入的入口及现有日志归集。
 * [OUTPUT]: 装配桌面图片控制器；应用退出时回收，首次检测不阻塞窗口。
 * [POS]: 主进程图片服务入口；只监督子进程，不加载 sharp。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app } from 'electron'
import { imageUnavailable } from '@monkeyai/protocol'
import { ImageWorkerController } from '../image-worker/controller'
import { runtimeOutputLogger } from './logging'
import { forkNativeWorker } from './native-worker'

let controller: ImageWorkerController | undefined
export function setupImageWorker(entry?: string): ImageWorkerController {
  if (controller) return controller
  const stdout = runtimeOutputLogger('stdout', 'image')
  const stderr = runtimeOutputLogger('stderr', 'image')
  controller = new ImageWorkerController({
    ...(entry ? { spawn: () => {
      const child = forkNativeWorker(entry, 'monkeyai-image', line => stderr.write(line + '\n'))
      child.stdout?.on('data', (data: Buffer) => stdout.write(data))
      child.stderr?.on('data', (data: Buffer) => stderr.write(data))
      child.on('exit', () => { stdout.flush(); stderr.flush() })
      return child
    } } : {}),
    log: line => stderr.write(line + '\n'),
  })
  app.on('before-quit', () => controller?.close())
  void controller.preflight()
  return controller
}
export function desktopImages(): ImageWorkerController {
  if (!controller) throw imageUnavailable('desktop_image', 'unsupported_platform')
  return controller
}
