/**
 * [INPUT]: 依赖 contractFiles 生成的协议文本与文件写入能力。
 * [OUTPUT]: 更新 generated 目录中的跨语言契约文件。
 * [POS]: 协议导出命令入口，生成内容由协议包和契约组装器决定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { contractFiles } from '../src/contract-files.ts'

const dir = new URL('../generated/', import.meta.url)
mkdirSync(dir, { recursive: true })
for (const [name, text] of Object.entries(contractFiles())) {
  writeFileSync(new URL(name, dir), text)
  console.log('wrote generated/' + name)
}
