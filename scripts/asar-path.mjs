/**
 * [INPUT]: 依赖进程平台；不读写文件。
 * [OUTPUT]: 提供 archivePath：把 asar 归档里的正斜杠路径转成当前平台的分隔符。
 * [POS]: 读 app.asar 的脚本共用；@electron/asar 内部按 path.sep 拆路径，必须与它一致。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

/**
 * @electron/asar 的 Filesystem.searchNodeFromDirectory 用 `p.split(path.sep)` 逐级查表，
 * 而归档里的路径习惯写成正斜杠。Windows 上 `path.sep` 是反斜杠，于是
 * `node_modules/@scope/pkg/package.json` 的目录部分会被当成**一个**键名，
 * 查不到就新建一个空目录节点，最后报 `"..." was not found in this archive`。
 * 一层路径（`out/build-info.json`）碰巧不受影响，两层以上才会炸，所以这个坑很隐蔽。
 * 传给 asar 的路径一律经过这里；只用于比较的路径保持正斜杠。
 */
export function archivePath(file, platform = process.platform) {
  return platform === 'win32' ? file.replaceAll('/', '\\') : file
}
