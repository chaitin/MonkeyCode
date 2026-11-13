/**
 * [INPUT]: 依赖现代平台、设计进程和图片 worker 产物路径、平台安装接口，以及本进程的 IPC 通道与 ELECTRON_RUN_AS_NODE。
 * [OUTPUT]: 在模块求值时安装现代平台；被主进程 fork 出来的实例直接退出。
 * [POS]: 现代主进程的首个副作用依赖；先安装，再求值主进程业务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import designProviderEntry from '@monkeyai/design-provider?modulePath'
import imageWorkerEntry from '../image-worker/index.ts?modulePath'
import { installDesktopPlatform } from './index'
import { modernPlatform } from './modern'

// RunAsNode 熔断关闭后，主进程（或其依赖）用 child_process.fork 启动的是一个完整的应用，而不是 Node 脚本：
// 它会去抢单实例锁、唤起主窗口，主进程先退出时还会留下来占着 exe，挡住更新安装器替换文件。
// 这样的实例带着 fork 建好的 IPC 通道和 ELECTRON_RUN_AS_NODE；快捷方式、深链、第二实例的正常启动都没有 IPC 通道。什么都不装配，直接退出
export function forkedChild(env: NodeJS.ProcessEnv = process.env, send: unknown = process.send): boolean {
  return typeof send === 'function' && Boolean(env.ELECTRON_RUN_AS_NODE)
}

if (forkedChild()) process.exit(0)

installDesktopPlatform({ ...modernPlatform, designProviderEntry, imageWorkerEntry })
