/**
 * [INPUT]: 依赖 Electron utilityProcess、平台注入的 worker 入口及现有日志归集。
 * [OUTPUT]: 装配桌面图片控制器；应用退出时回收，首次检测不阻塞窗口。
 * [POS]: 主进程图片服务入口；只监督子进程，不加载 sharp。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app, utilityProcess } from 'electron'
import { imageUnavailable } from '@monkeyai/protocol'
import { ImageWorkerController } from '../image-worker/controller'
import { runtimeOutputLogger } from './logging'

let controller: ImageWorkerController | undefined
export function setupImageWorker(entry?: string): ImageWorkerController {
  if (controller) return controller
  const stdout = runtimeOutputLogger('stdout', 'image')
  const stderr = runtimeOutputLogger('stderr', 'image')
  controller = new ImageWorkerController({
    ...(entry ? { spawn: () => {
      const child = utilityProcess.fork(entry, [], { serviceName: 'monkeyai-image', stdio: ['ignore', 'pipe', 'pipe'] })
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
