/** Runtime 的调试端口独立于 renderer 和 Electron main；仅供开发环境使用。 */
export function runtimeDebugArguments(isPackaged: boolean, port: string | undefined): string[] {
  if (isPackaged || !port) return []
  if (!/^\d+$/.test(port) || Number(port) > 65535) {
    throw new Error('MONKEYAI_RUNTIME_INSPECT_PORT must be an integer between 0 and 65535')
  }
  return [`--inspect=127.0.0.1:${Number(port)}`, '--experimental-network-inspection', '--enable-source-maps']
}
