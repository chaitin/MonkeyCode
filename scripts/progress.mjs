/**
 * [INPUT]: 依赖 process.stderr 的可写性与可注入的单调时钟。
 * [OUTPUT]: 提供 createProgress 与进度行格式化：按字节渲染百分比、速率与剩余时间。
 * [POS]: 长传输的可观测性；只写 stderr，不干扰 stdout 的机器可读输出。
 * [PROTOCOL]: 变更时检查 scripts/guidelines.md。
 */

const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB']

/** 人类可读的字节数；进度行与日志共用同一套单位。 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知'
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) { value /= 1024; unit += 1 }
  return `${unit === 0 ? value.toFixed(0) : value.toFixed(value >= 100 ? 0 : 1)} ${UNITS[unit]}`
}

/** 速率固定用 MiB/s：GitHost 的链路通常在几十 KB/s 到几十 MB/s 之间。 */
export function formatRate(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 MiB/s'
  const mib = bytesPerSecond / 1024 ** 2
  return `${mib >= 10 ? mib.toFixed(0) : mib.toFixed(1)} MiB/s`
}

/** 剩余时间只给粗略量级：超过 1 小时不再精确到秒，免得数字一直跳。 */
export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s'
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}m`
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m${String(Math.floor(seconds % 60)).padStart(2, '0')}s`
  return `${Math.ceil(seconds)}s`
}

/** 不知道总量的传输不显示进度条，但保留结束语，调用方不必处处判空。 */
function inert() {
  return { update() {}, done() {}, fail() {} }
}

/**
 * 单条传输的进度条。
 *
 * - 终端里用 \r 就地刷新，行尾 \x1b[K 清掉上一次更长的尾巴；
 * - 非终端（CI 日志）按 intervalMs 打完整行，避免出现一堆回车符。
 *
 * update 收「已传输字节数的绝对值」而不是增量：调用方可能拿到累计值，
 * 重复调用同一个数字必须是幂等的。
 */
export function progressReporter({ label, total, stream = process.stderr, intervalMs = 1000, now = Date.now, tty } = {}) {
  if (!Number.isSafeInteger(total) || total <= 0 || !stream?.write) return inert()
  const interactive = tty ?? Boolean(stream.isTTY)
  const startedAt = now()
  let transferred = 0
  let lastRenderedAt = startedAt
  let finished = false
  const line = () => {
    const elapsed = Math.max(0.001, (now() - startedAt) / 1000)
    const rate = transferred / elapsed
    const percent = Math.min(100, (transferred / total) * 100)
    const remaining = rate > 0 ? Math.max(0, total - transferred) / rate : Number.POSITIVE_INFINITY
    const text = `${label} ${percent.toFixed(1)}% ${formatBytes(transferred)}/${formatBytes(total)} ${formatRate(rate)} ETA ${formatDuration(remaining)}`
    stream.write(interactive ? `\r${text}\x1b[K` : `${text}\n`)
  }
  return {
    update(bytes) {
      if (finished || !Number.isFinite(bytes)) return
      // 传输不会倒退；乱序或重复的累计值不能把进度拉回去。
      transferred = Math.min(total, Math.max(transferred, bytes))
      const at = now()
      if (at - lastRenderedAt < intervalMs) return
      lastRenderedAt = at
      line()
    },
    done() {
      if (finished) return
      finished = true
      transferred = total
      line()
      if (interactive) stream.write('\n')
    },
    fail() {
      if (finished) return
      finished = true
      // 失败时只补一个换行，让后续的错误信息从行首开始。
      if (interactive) stream.write('\n')
    },
  }
}

/**
 * 给一次运行生成进度条工厂：enabled=false 时全部退化成空实现，
 * 测试与 --no-progress 都走这条路径，调用点不必写条件。
 */
export function createProgress({ enabled = true, stream = process.stderr, intervalMs = 1000, now = Date.now, tty } = {}) {
  if (!enabled) return () => inert()
  return (label, total) => progressReporter({ label, total, stream, intervalMs, now, tty })
}
