/**
 * [INPUT]: 依赖演示文稿清单、实际读取的本地资源、导出器版本与输出文件。
 * [OUTPUT]: 分别核对交付内容与排版报告摘要；命中后继承完整产物依赖，复检提前失败也不丢失资源摘要，输入或检查后输出变化时拒绝提交。
 * [POS]: 桌面 PPTX 缓存边界；不使用画布时间戳，不把失败或导出中变化的输入记为最新。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { ErrorCode } from '@monkeyai/protocol'
import type { SlideDeckValidation } from '@monkeyai/host-bridge'

interface DeliveryRecord {
  version: 1
  runtime: string
  inputs: Array<{ path: string; digest: string }>
  output: string
  slideCount: number
  validation?: SlideDeckValidation
}

function inside(root: string, file: string): boolean {
  const path = relative(root, file)
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

export class PptxDeliveryCache {
  private readonly inputs = new Map<string, Promise<string>>()
  private readonly cacheFile: string

  constructor(private readonly roots: string[], private readonly manifest: string, private readonly output: string, private readonly runtime: string) {
    this.cacheFile = join(dirname(manifest), 'pptx-delivery.json')
  }

  private async digest(file: string): Promise<string> {
    const target = await realpath(file)
    if (!this.roots.some(root => inside(root, target))) throw new Error(ErrorCode.invalidPath)
    return createHash('sha256').update(await readFile(target)).digest('hex')
  }

  async capture(file: string): Promise<void> {
    const path = resolve(file)
    if (!this.inputs.has(path)) this.inputs.set(path, this.digest(path))
    await this.inputs.get(path)
  }

  async prepare(exporterFiles: string[]): Promise<void> {
    await this.capture(this.manifest)
    const manifest = JSON.parse(await readFile(this.manifest, 'utf8')) as { slides: Array<{ artifact_path: string }> }
    for (const slide of manifest.slides) await this.capture(join(slide.artifact_path, 'index.html'))
    for (const file of exporterFiles) await this.capture(file)
  }

  async current(): Promise<number | null> {
    try {
      const record = JSON.parse(await readFile(this.cacheFile, 'utf8')) as DeliveryRecord
      if (record.version !== 1 || record.runtime !== this.runtime || !Number.isInteger(record.slideCount) || record.slideCount < 1 || !Array.isArray(record.inputs)) return null
      const cached = new Map(record.inputs.map(input => [input.path, input.digest]))
      for (const [path, digest] of this.inputs) if (cached.get(path) !== await digest) return null
      const report = record.validation?.reportPath ? resolve(this.roots[0]!, record.validation.reportPath) : undefined
      for (const input of record.inputs) if (input.path !== report && await this.digest(input.path) !== input.digest) return null
      if (await this.digest(this.output) !== record.output) return null
      // 仅完整命中后继承旧摘要；复检可能在资源读取前失败，仍须保留依赖并检测期间变化。
      for (const input of record.inputs) if (input.path !== report && !this.inputs.has(input.path)) this.inputs.set(input.path, Promise.resolve(input.digest))
      return record.slideCount
    } catch { return null }
  }

  async validation(): Promise<SlideDeckValidation | null> {
    try {
      const record = JSON.parse(await readFile(this.cacheFile, 'utf8')) as DeliveryRecord
      const validation = record.validation
      if (!validation || validation.version !== 1 || validation.outputDigest !== record.output || !['passed', 'warning', 'failed', 'unavailable'].includes(validation.status) || !Array.isArray(validation.issues)) return null
      if (!validation.reportPath) return validation.status === 'unavailable' ? validation : null
      const report = resolve(this.roots[0]!, validation.reportPath)
      const captured = record.inputs.find(input => input.path === report)
      if (!captured || await this.digest(report) !== captured.digest) return null
      return validation
    } catch { return null }
  }

  async commit(slideCount: number, validation?: SlideDeckValidation): Promise<boolean> {
    try {
      const inputs = []
      for (const [path, initial] of this.inputs) {
        const digest = await initial
        if (digest !== await this.digest(path)) return false
        inputs.push({ path, digest })
      }
      const output = await this.digest(this.output)
      if (validation && validation.outputDigest !== output) return false
      const record: DeliveryRecord = { version: 1, runtime: this.runtime, inputs, output, slideCount, ...(validation ? { validation } : {}) }
      const temporary = `${this.cacheFile}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, JSON.stringify(record), { flag: 'wx' })
        await rename(temporary, this.cacheFile)
        return true
      } finally { await rm(temporary, { force: true }).catch(() => {}) }
    } catch {
      // 缓存未能记录时不能把本轮交付当作经过稳定输入校验的结果。
      return false
    }
  }
}
