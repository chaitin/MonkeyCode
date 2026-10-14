/**
 * [INPUT]: 依赖随包程序 monkeyai-dpapi（runtime-bin.ts 定位）与 Node 子进程。
 * [OUTPUT]: 提供 decryptDpapi，把 DPAPI 密文交给随包程序解开。
 * [POS]: 主进程与 Windows DPAPI 的唯一进程边界；密文经 stdin 传、明文从 stdout 读回，不进命令行、不落盘。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { spawn } from 'node:child_process'
import { ErrorCode } from '@monkeyai/protocol'
import { dpapiBin } from './runtime-bin'

// 密文与明文都只有几十到几百字节（Chrome 的密钥 blob 约 100 字节）；上限与超时只用来挡住异常输入，正常流程碰不到。
const MAX_PAYLOAD = 64 * 1024
const TIMEOUT_MS = 10_000

function unavailable(detail: string): Error {
  // 跨 IPC 的失败以错误码起头，前端据此翻译；detail 只进日志，用来区分是程序缺失、超时还是解不开。
  return new Error(`${ErrorCode.chromeImportUnavailable}: ${detail}`)
}

function helperPath(helper?: string): string {
  if (helper) return helper
  try {
    return dpapiBin()
  } catch (error) {
    throw unavailable(error instanceof Error ? error.message : String(error))
  }
}

/** 解开当前用户的 DPAPI 密文。helper 缺省是随包程序，测试可以换成编好的二进制。 */
export async function decryptDpapi(encrypted: Buffer, helper = helperPath()): Promise<Buffer> {
  if (encrypted.length === 0 || encrypted.length > MAX_PAYLOAD) throw unavailable(`ciphertext of ${encrypted.length} bytes is out of range`)
  return new Promise<Buffer>((resolve, reject) => {
    // windowsHide 必须为真：这个程序没有界面，宿主是无窗口进程，弹出的控制台窗口会闪在用户面前。
    const child = spawn(helper, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let stdout = Buffer.alloc(0)
    let stderr = Buffer.alloc(0)
    const finish = (error?: Error, value?: Buffer) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value as Buffer)
    }
    timer = setTimeout(() => {
      child.kill()
      finish(unavailable(`helper timed out after ${TIMEOUT_MS} ms`))
    }, TIMEOUT_MS)
    child.on('error', error => finish(unavailable(`helper failed to start: ${error.message}`)))
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length + chunk.length > MAX_PAYLOAD) {
        child.kill()
        return finish(unavailable('helper returned more data than expected'))
      }
      stdout = Buffer.concat([stdout, chunk])
    })
    // stderr 只用来给日志定位问题，超过上限就不再收，免得坏掉的程序把内存撑大。
    child.stderr?.on('data', (chunk: Buffer) => { if (stderr.length < MAX_PAYLOAD) stderr = Buffer.concat([stderr, chunk]) })
    child.on('close', code => {
      if (code !== 0) return finish(unavailable(`helper exited with code ${String(code)}: ${stderr.toString('utf8').trim() || 'no output'}`))
      const text = stdout.toString('utf8').trim()
      const plain = /^[A-Za-z0-9+/]+={0,2}$/.test(text) ? Buffer.from(text, 'base64') : Buffer.alloc(0)
      if (plain.length === 0) return finish(unavailable('helper did not return base64 plaintext'))
      finish(undefined, plain)
    })
    // 程序先退出时写 stdin 会拿到 EPIPE；这里已经按 close 收尾，不必再报一次。
    child.stdin?.on('error', () => {})
    child.stdin?.end(encrypted.toString('base64'))
  })
}
