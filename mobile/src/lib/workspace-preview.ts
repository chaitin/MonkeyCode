/**
 * [INPUT]: 依赖工作区文件路径和字节数。
 * [OUTPUT]: 提供文件类型判断、内联大小上限、预览能力判断和大小格式化。
 * [POS]: 工作区页面用 fetchViaLink 选择取数通道，预览组件复用相同的文件类型判断。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 *   1. 只有「常见文本格式 且 不超过 INLINE_PREVIEW_MAX_BYTES」才走 read。
 *      其余一律走 link——read 会把整个文件塞进 JSON 走 ACP 回环，图片这类
 *      二进制还会 base64 膨胀 33%，大文件足以把连接拖垮。
 *   2. 新增可内联的文本格式改 TEXT_EXTENSIONS；两处（本文件与 CodeView 的
 *      图片渲染）都从 here 取判据，不要各写一份正则。
 */

/**
 * 能被当文本内联渲染的扩展名。
 *
 * 只列「打开后是想读它」的类型：源码、配置、文档、纯文本数据。图片、音视频、
 * 压缩包、可执行文件都不在其中，它们走 link。
 */
const TEXT_EXTENSIONS = new Set([
  'txt', 'text', 'log', 'md', 'markdown', 'mdx',
  'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'properties',
  'csv', 'tsv', 'xml', 'plist', 'proto', 'graphql', 'gql',
  'html', 'htm', 'css', 'scss', 'sass', 'less', 'styl',
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts', 'vue', 'svelte', 'astro',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'scala', 'groovy', 'clj', 'cljs',
  'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hxx', 'cs', 'm', 'mm', 'swift', 'dart',
  'php', 'pl', 'pm', 'lua', 'r', 'jl', 'ex', 'exs', 'erl', 'hrl', 'hs', 'lhs', 'ml', 'mli',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'psm1', 'bat', 'cmd',
  'sql', 'graphqls', 'tf', 'tfvars', 'hcl', 'nix', 'cmake', 'gradle', 'sbt',
  'diff', 'patch', 'rej', 'gitignore', 'gitattributes', 'gitmodules', 'npmrc', 'nvmrc',
  'editorconfig', 'prettierrc', 'eslintrc', 'babelrc', 'lock',
]);

/** 没有扩展名但按文本看的常见文件名（小写比较）。 */
const TEXT_BASENAMES = new Set([
  'dockerfile', 'makefile', 'gnumakefile', 'justfile', 'rakefile', 'gemfile',
  'procfile', 'vagrantfile', 'jenkinsfile', 'brewfile', 'cmakelists.txt',
  'license', 'licence', 'readme', 'changelog', 'authors', 'contributors',
  'notice', 'copying', 'todo', 'gitignore', 'gitattributes', 'gitmodules',
  'npmrc', 'nvmrc', 'yarnrc', 'editorconfig', 'env', 'lock',
]);

/**
 * 内联预览的大小上限。
 *
 * 512 KiB：一份 5 万行的源码或几千行日志，够用；再大就该让用户下载而不是
 * 在手机上逐行渲染。也远低于服务端 maxPreviewBytes（2 MiB），留出余量。
 */
export const INLINE_PREVIEW_MAX_BYTES = 512 * 1024;

/** 取路径最后一段，小写。 */
function baseName(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf(String.fromCharCode(92)));
  return (cut >= 0 ? path.slice(cut + 1) : path).toLowerCase();
}

/** 这个路径是可直接内联的图片（决定渲染方式，不参与路由判断）。 */
export function isImagePath(path: string): boolean {
  return /\.(png|jpe?g|gif|webp|heic|bmp|avif)$/i.test(baseName(path));
}

/** 这个路径看起来是常见文本格式。 */
export function isTextPath(path: string): boolean {
  const name = baseName(path);
  if (!name) return false;
  if (TEXT_BASENAMES.has(name)) return true;
  // .gitignore 这类点开头的文件：整名当扩展名查一次
  const dot = name.lastIndexOf('.');
  if (dot < 0) return false;
  if (dot === 0) return TEXT_EXTENSIONS.has(name.slice(1));
  return TEXT_EXTENSIONS.has(name.slice(dot + 1));
}

/**
 * 这个路径是 Markdown 文档（决定按文档渲染还是纯文本）。
 *
 * 服务端只把 .md / .markdown 标成 kind=markdown，.mdx 落到 text；老版本执行端
 * 甚至可能整类都报 text。渲染方式按扩展名再判一次，与服务端的 kind 取并集，
 * 这样两种服务端都能得到文档视图。只看扩展名，不看内容。
 */
export function isMarkdownPath(path: string): boolean {
  return /\.(?:md|markdown|mdx)$/i.test(baseName(path));
}

/**
 * 怎么取这个文件的内容：走 ACP 的 workspace/read，还是签一个 link 走 HTTP。
 *
 * **只影响取数通道，不决定能否预览。** 能不能预览看 canPreview —— 两者是
 * 独立的：一份 800 KiB 的 markdown 仍然「支持预览」，只是不该塞进 ACP 回环。
 *
 * 走 link 的两种情形：
 *   1. 非文本（图片、音视频、压缩包、可执行文件）。read 会把整个文件塞进
 *      JSON，图片再 base64 膨胀 33%，一张几 MB 的图就能拖断连接。
 *   2. 文本但超过 INLINE_PREVIEW_MAX_BYTES。逐行渲染几千行已经到手机的上限，
 *      再大不如让用户下载。
 *
 * size 未知（stat 拿不到）时只按格式判断，不让一次 stat 失败毁掉整个预览。
 */
export function fetchViaLink(path: string, size?: number): boolean {
  if (!isTextPath(path)) return true;
  return typeof size === 'number' && size > INLINE_PREVIEW_MAX_BYTES;
}

/**
 * 这个文件在应用内有没有可用的展示方式。
 *
 * 与取数通道无关：文本走代码视图、图片走 Image，其余格式一律提示用
 * 【打开】/【下载】。
 */
export function canPreview(path: string): boolean {
  return isTextPath(path) || isImagePath(path);
}

/**
 * 人类可读的字节数，用于「文件太大」提示。
 *
 * 只到 MB：再大的单位对这个提示没有意义，用户只需要知道「这不是给内联看的」。
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
