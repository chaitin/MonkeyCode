/**
 * [INPUT]: 文件路径或文件名；不读取文件内容。
 * [OUTPUT]: 文件图标类别与语法语言，未知类型返回普通文件。
 * [POS]: 目录树、改动列表和源码读取器共用的文件类型规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export type FileKind = 'file' | 'code' | 'config' | 'text' | 'image' | 'audio' | 'video' | 'pdf' | 'sheet' | 'slides' | 'archive' | 'terminal'

const languages: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx', ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  json: 'json', jsonc: 'jsonc', json5: 'json5', yaml: 'yaml', yml: 'yaml', toml: 'toml', ini: 'ini', xml: 'xml',
  py: 'python', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift', rb: 'ruby', php: 'php',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', dart: 'dart', lua: 'lua', r: 'r', sql: 'sql',
  html: 'html', htm: 'html', vue: 'vue', svelte: 'svelte', css: 'css', scss: 'scss', sass: 'sass', less: 'less',
  md: 'markdown', markdown: 'markdown', mdx: 'mdx', sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'fish', ps1: 'powershell', bat: 'bat', cmd: 'bat',
  graphql: 'graphql', gql: 'graphql', proto: 'proto', diff: 'diff', patch: 'diff', svg: 'xml',
}
const groups: [FileKind, string[]][] = [
  ['image', ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'avif', 'bmp', 'tif', 'tiff', 'heic']],
  ['audio', ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'aiff']],
  ['video', ['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v']],
  ['pdf', ['pdf']], ['sheet', ['csv', 'tsv', 'xls', 'xlsx', 'ods']], ['slides', ['ppt', 'pptx', 'odp']],
  ['archive', ['zip', 'gz', 'tar', 'rar', '7z', 'bz2', 'xz', 'tgz']],
  ['config', ['json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'xml', 'conf', 'config', 'lock']],
  ['terminal', ['sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd']],
  ['text', ['md', 'markdown', 'mdx', 'txt', 'log', 'rtf', 'doc', 'docx', 'odt']],
]
const kinds = new Map(groups.flatMap(([kind, extensions]) => extensions.map(extension => [extension, kind] as const)))

export function fileType(path: string): { kind: FileKind; language?: string } {
  const name = path.replaceAll('\\', '/').split('/').at(-1)!.toLowerCase()
  if (/^(dockerfile|containerfile)(\.|$)/.test(name)) return { kind: 'config', language: 'dockerfile' }
  if (/^(makefile|gnumakefile)$/.test(name)) return { kind: 'config', language: 'makefile' }
  if (/^\.env($|\.)/.test(name)) return { kind: 'config', language: 'dotenv' }
  if (/^\.(gitignore|gitattributes|editorconfig|npmrc|prettierrc|eslintrc)$/.test(name)) return { kind: 'config' }
  const extension = name.includes('.') ? name.split('.').at(-1)! : ''
  const language = languages[extension]
  return { kind: kinds.get(extension) ?? (language ? 'code' : 'file'), language }
}
