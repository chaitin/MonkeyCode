// 分别生成围栏标签和源码语言索引；不改变文件树的图标分类。
import { writeFileSync } from 'node:fs'
import { EXTENSION_TO_FILE_FORMAT } from '@pierre/diffs'
import { bundledLanguagesInfo } from 'shiki/langs'
const labels = new Set(bundledLanguagesInfo.flatMap(({ id, aliases = [] }) => [id, ...aliases]))
const source = '// 由 scripts/sync-chat-syntax-labels.mjs 生成，不手动修改。\nexport const syntaxLabels = new Set(' + JSON.stringify([...labels].sort().join(' ')) + '.split(" "))\n'
writeFileSync(new URL('../src/shared/ui/chat-syntax-labels.ts', import.meta.url), source)
const aliases = new Map(bundledLanguagesInfo.flatMap(({ id, aliases = [] }) => [id, ...aliases].map(name => [name, id])))
const extensions = new Map(aliases), filenames = new Map()
for (const [name, lang] of Object.entries(EXTENSION_TO_FILE_FORMAT)) {
  if (!aliases.has(lang)) continue
  const table = name.length > 1 && (/[A-Z]/.test(name) || name === 'git-rebase-todo') ? filenames : extensions
  table.set(name.toLowerCase(), aliases.get(lang))
}
const sorted = map => Object.fromEntries([...map].sort(([a], [b]) => a < b ? -1 : 1))
writeFileSync(new URL('../src/shared/source-language-index.ts', import.meta.url), '// 自动生成的源码语法索引，不用于文件图标。\nexport default ' + JSON.stringify({ extensions: sorted(extensions), filenames: sorted(filenames) }, null, 2) + '\n')
