/**
 * [INPUT]: 依赖独立 runtime 的私有 stdin 管道、镜像内专家目录及隔离图片探测。
 * [OUTPUT]: 把一次启动配置交给已有 init/runtime 消息入口，父进程退出时关闭能力进程。
 * [POS]: Linux 图片提供方的宿主适配；凭据只进入当前进程内存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { dirname, join } from 'node:path'
import { isSharpPreflight, type SharpPreflight } from '@monkeyai/protocol'

async function probe(directory: string): Promise<SharpPreflight> {
  return new Promise(resolve => {
    execFile(process.execPath, [join(directory, 'image-probe.cjs')], { timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 4096 }, (error, output) => {
      if (!error) {
        try { const result: unknown = JSON.parse(output); if (isSharpPreflight(result)) { resolve(result); return } } catch { /* 探测进程未返回完整结论。 */ }
      }
      resolve({ state: 'failed', reason: 'probe_failed' })
    })
  })
}

export function standaloneHost() {
  return { on(_event: 'message', listener: (event: { data: unknown }) => void) {
    const directory = dirname(process.argv[1]!)
    const lines = createInterface({ input: process.stdin })
    lines.once('close', () => process.kill(process.pid, 'SIGTERM'))
    lines.once('line', line => {
      let config: { version: string; ca: string; serverUrl: string; endpoint: unknown }
      try { config = JSON.parse(line) } catch { process.exit(2) }
      const { version, ca, serverUrl, endpoint } = config
      listener({ data: { type: 'init', version, ca, expertDir: join(directory, 'design-expert'), debug: false } })
      listener({ data: { type: 'runtime', endpoint, serverUrl } })
      void probe(directory).then(result => listener({ data: { type: 'image-preflight', result } }))
    })
  } }
}
