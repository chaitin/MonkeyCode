/**
 * [INPUT]: 依赖 PE 解析器与已知 Win8+ 静态导入清单。
 * [OUTPUT]: 拒绝不兼容静态导入；不代替动态 API 与目标机验收。
 * [POS]: Win7 PE 静态回归门禁；动态调用仍需目标机验收。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { inspectPe } from './pe-file.mjs'

// Known post-Win7 static imports. This is a regression guard, not an exhaustive
// Windows API database; delay-loaded/dynamic calls still require target tests.
const unavailable = new Set(['WaitOnAddress', 'WakeByAddressAll', 'WakeByAddressSingle', 'ProcessPrng', 'GetSystemTimePreciseAsFileTime', 'GetTempPath2W', 'GetTempPath2A', 'IsWow64Process2', 'SetThreadDescription', 'GetThreadDescription', 'GetDpiForWindow', 'GetDpiForSystem', 'GetSystemCpuSetInformation', 'CreatePseudoConsole', 'ResizePseudoConsole', 'ClosePseudoConsole', 'SetProcessInformation', 'GetThreadInformation', 'SetThreadInformation'])

export function inspectWin7Imports(data, label) {
  const pe = inspectPe(data)
  const blocked = pe.imports.flatMap(library => library.functions.filter(name => unavailable.has(name)).map(name => `${library.library}!${name}`))
  if (blocked.length) throw new Error(`${label} imports functions unavailable on Win7: ${blocked.join(', ')}`)
  return pe
}
