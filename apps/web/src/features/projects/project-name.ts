/**
 * [INPUT]: 接收用户输入的项目名或所选目录的路径。
 * [OUTPUT]: 提供目录建议名和超长名称判断，按执行端的 80 个 Unicode 码点计数。
 * [POS]: 创建和重命名表单共用的名称规则，目录校验仍由执行设备负责。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
const projectNameLimit = 80

export function folderName(path: string): string {
  const lastSegment = path.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
  return Array.from(lastSegment).slice(0, projectNameLimit).join('')
}

export const projectNameTooLong = (name: string) => Array.from(name.trim()).length > projectNameLimit
