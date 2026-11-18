/**
 * [INPUT]: 依赖 Node 的 fetch、文件流、内容摘要与重命名。
 * [OUTPUT]: 提供 downloadFile：断点续传 + 按次重试，摘要核验通过才把临时文件改名成目标文件。
 * [POS]: 构建输入的下载层；几十 MB 的工具链归档在慢链路上一次传不完，超时不该等于重下。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** 流式摘要：归档动辄几十 MB，读进内存再算一遍没有必要。 */
export async function fileSha256(file) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}

const isTimeout = error =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')

/**
 * 下载 url 到 target。
 *
 * - 每次尝试都复用 `<target>.part` 里已有的字节，用 Range 续传；服务器不认 Range
 *   （回 200）时从头写，不会把两个响应拼成坏文件。
 * - 超时保留已下载的部分，下一次接着下；其余错误（HTTP 4xx、内容不符）先把
 *   临时文件清掉，避免把坏数据一直续上去。
 * - 只有摘要与 sha256 一致才改名为 target，调用方永远看不到半成品。
 */
export async function downloadFile(url, target, { sha256, attempts = 3, timeout = 180_000, request = fetch, label = url } = {}) {
  const partial = `${target}.part`
  const failures = []
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const have = existsSync(partial) ? statSync(partial).size : 0
    try {
      const response = await request(url, {
        headers: have > 0 ? { Range: `bytes=${have}-` } : {},
        signal: AbortSignal.timeout(timeout),
      })
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
      const resume = response.status === 206 && have > 0
      await pipeline(Readable.fromWeb(response.body), createWriteStream(partial, { flags: resume ? 'a' : 'w' }))
      if (sha256 && await fileSha256(partial) !== sha256) {
        rmSync(partial, { force: true })
        throw new Error('摘要不符')
      }
      renameSync(partial, target)
      return target
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      failures.push(`第 ${attempt}/${attempts} 次：${reason}`)
      if (!isTimeout(error)) rmSync(partial, { force: true })
    }
  }
  throw new Error(`${label} 下载失败：\n${failures.join('\n')}`)
}
