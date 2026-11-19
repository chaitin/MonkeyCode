/**
 * [INPUT]: 依赖进度条的格式化函数与可注入的时钟、输出流。
 * [OUTPUT]: 验证字节/速率/时长格式、终端就地刷新与非终端逐行、节流与幂等更新。
 * [POS]: 长传输可观测性的回归；进度只能写 stderr，且不能因为重复或乱序的累计值倒退。
 * [PROTOCOL]: 变更时检查 scripts/guidelines.md。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createProgress, formatBytes, formatDuration, formatRate, progressReporter } from './progress.mjs'

function sink({ tty = false } = {}) {
  const chunks = []
  return { isTTY: tty, chunks, write(text) { chunks.push(text) }, text: () => chunks.join('') }
}

test('字节数按 1024 进制换算，单位随量级变化', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(999), '999 B')
  assert.equal(formatBytes(1024), '1.0 KiB')
  assert.equal(formatBytes(1536), '1.5 KiB')
  assert.equal(formatBytes(250 * 1024 ** 2), '250 MiB')
  assert.equal(formatBytes(3 * 1024 ** 3), '3.0 GiB')
  assert.equal(formatBytes(-1), '未知')
  assert.equal(formatBytes(Number.NaN), '未知')
})

test('速率固定用 MiB/s，零或负数不显示 NaN', () => {
  assert.equal(formatRate(0), '0 MiB/s')
  assert.equal(formatRate(Number.NaN), '0 MiB/s')
  assert.equal(formatRate(1024 ** 2 / 2), '0.5 MiB/s')
  assert.equal(formatRate(30 * 1024 ** 2), '30 MiB/s')
})

test('剩余时间按量级取舍，超过一小时不再精确到秒', () => {
  assert.equal(formatDuration(0), '0s')
  assert.equal(formatDuration(0.4), '1s')
  assert.equal(formatDuration(75), '1m15s')
  assert.equal(formatDuration(3600 + 125), '1h02m')
  assert.equal(formatDuration(Number.POSITIVE_INFINITY), '0s')
})

test('非终端日志按整行输出，不出现回车符', () => {
  let clock = 0
  const stream = sink()
  const reporter = progressReporter({ label: '上传 APK', total: 1000, stream, intervalMs: 100, now: () => clock })
  clock = 50
  reporter.update(500)
  assert.equal(stream.text(), '', '节流期内不输出')
  clock = 150
  reporter.update(500)
  assert.match(stream.text(), /上传 APK 50\.0% 500 B\/1000 B/)
  reporter.done()
  assert.doesNotMatch(stream.text(), /\r/)
  assert.match(stream.text(), /上传 APK 100\.0%/)
})

test('终端里就地刷新并清掉上一次的尾巴', () => {
  let clock = 0
  const stream = sink({ tty: true })
  const reporter = progressReporter({ label: '下载', total: 2048, stream, intervalMs: 10, now: () => clock })
  clock = 100
  reporter.update(1024)
  assert.match(stream.chunks[0], /^\r下载 50\.0% 1\.0 KiB\/2\.0 KiB/)
  assert.match(stream.chunks[0], /\x1b\[K$/)
  reporter.done()
  assert.equal(stream.chunks.at(-1), '\n', '结束后另起一行，后面的日志才不会接在进度条上')
})

test('重复或倒退的累计值不会让进度回退', () => {
  let clock = 0
  const stream = sink()
  const reporter = progressReporter({ label: '上传', total: 100, stream, intervalMs: 1, now: () => clock })
  clock = 10
  reporter.update(80)
  clock = 20
  reporter.update(30)
  assert.match(stream.text(), /80\.0%/, '较小的累计值被忽略')
  clock = 30
  reporter.update(500)
  assert.match(stream.text(), /100\.0%/, '超过总量时封顶')
})

test('总量未知时退化成空实现，调用点不必判空', () => {
  const stream = sink()
  for (const total of [0, -1, Number.NaN, undefined]) {
    const reporter = progressReporter({ label: '上传', total, stream })
    reporter.update(10)
    reporter.done()
    reporter.fail()
    assert.equal(stream.text(), '')
  }
})

test('失败时只补一个换行，不打印假的完成百分比', () => {
  let clock = 0
  const stream = sink({ tty: true })
  const reporter = progressReporter({ label: '上传', total: 100, stream, intervalMs: 1, now: () => clock })
  clock = 10
  reporter.update(40)
  reporter.fail()
  assert.equal(stream.chunks.at(-1), '\n')
  assert.doesNotMatch(stream.text(), /100\.0%/)
})

test('createProgress 关闭时返回空实现的工厂', () => {
  const progress = createProgress({ enabled: false })
  const reporter = progress('上传', 100)
  assert.equal(typeof reporter.update, 'function')
  assert.equal(typeof reporter.done, 'function')
})
