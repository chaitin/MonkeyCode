import { isSourceSelection, MAX_SOURCE_SELECTIONS, type MessagePart, type SourceSelection } from '@monkeyai/protocol'

type FilePart = Extract<MessagePart, { type: 'file' }>
type Entry = { selection: SourceSelection; file?: FilePart }
const firstHeader = '文件选段 1 · '
const header = /^文件选段 ([1-9]\d*) · ([^:\r\n]+):(\d+):(\d+)–(\d+):(\d+)（不含结束位置）$/u

/** 旧运行时把选段追加到提问末尾。只投影完整、连续的旧格式，不改写历史。 */
export function splitLegacyFileSelections(text: string, files: FilePart[]) {
  const marker = text.lastIndexOf('\n\n' + firstHeader)
  if (marker < 0 && !text.startsWith(firstHeader)) return
  const lines = text.slice(marker < 0 ? 0 : marker + 2).split('\n')
  const entries: Entry[] = []
  let i = 0
  while (i < lines.length) {
    const match = header.exec(lines[i++]!)
    const index = entries.length + 1
    if (!match || index > MAX_SOURCE_SELECTIONS || match[1] !== String(index)) return
    const [, , path, sl, sc, el, ec] = match
    const selection: SourceSelection = { path: path!, startLine: Number(sl), startColumn: Number(sc), endLine: Number(el), endColumn: Number(ec) }
    let file: FilePart | undefined
    if (lines[i]?.startsWith('> ')) {
      const excerpt: string[] = []
      while (lines[i]?.startsWith('> ')) excerpt.push(lines[i++]!.slice(2))
      if (lines[i++] !== '（选段结束）') return
      selection.text = excerpt.join('\n')
    } else {
      const name = '选段' + index + '-' + path!.split('/').at(-1) + '.txt'
      const prefix = '完整原文在附件 ' + JSON.stringify(name) + ' 中，请分段读取。原文件 SHA-256：'
      const line = lines[i++]
      if (!line?.startsWith(prefix)) return
      const digest = /^([a-f0-9]{64})；修改前请核对版本，若已变化请用户重新选择。$/u.exec(line.slice(prefix.length))
      file = files.find(part => part.name === name)
      if (!file || !digest) return
      selection.sha256 = digest[1]
    }
    if (!isSourceSelection(selection)) return
    entries.push({ selection, file })
    if (i < lines.length && (lines[i++] !== '' || i === lines.length)) return
  }
  return { body: marker < 0 ? '' : text.slice(0, marker), entries }
}
