import { fileType } from './file-type'
import index from './source-language-index'

const extensions = new Map(Object.entries(index.extensions)), names = new Map(Object.entries(index.filenames))
const configs = new Map(Object.entries({ '.editorconfig': 'ini', '.npmrc': 'ini', '.gitconfig': 'ini', '.bashrc': 'bash', '.zshrc': 'bash', 'cargo.lock': 'toml', 'composer.lock': 'json', 'tsconfig.json': 'jsonc', 'jsconfig.json': 'jsonc' }))
const interpreters = new Map(Object.entries({ sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'fish', python: 'python', node: 'javascript', ruby: 'ruby', perl: 'perl', php: 'php', pwsh: 'powershell', deno: 'typescript' }))

/** 只判定文字的语法，不改变文件类型、目录图标或打开方式。 */
export function sourceLanguage(path: string, content = '') {
  const { kind, language } = fileType(path)
  const name = path.replaceAll('\\', '/').split('/').at(-1)!.toLowerCase(), parts = name.split('.')
  const ext = parts.length > 1 ? parts.at(-1)! : ''
  const id = configs.get(name) ?? names.get(name) ?? (parts.length > 2 ? extensions.get(parts.slice(-2).join('.')) : undefined)
    ?? (typeof language === 'string' ? language : undefined) ?? (!['txt', 'log', 'conf', 'config', 'lock'].includes(ext) ? extensions.get(ext) : undefined)
  if (id || kind !== 'file' || !content.startsWith('#!')) return id
  const words = content.slice(2, 258).split(/[\r\n]/, 1)[0].trim().split(/\s+/)
  const command = words[0].split('/').pop(), exe = command === 'env' ? words[words[1] === '-S' ? 2 : 1] : command
  return interpreters.get(exe?.replace(/^python\d+(?:\.\d+)*$/, 'python') ?? '')
}
