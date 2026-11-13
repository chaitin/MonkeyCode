package com.chaitin.monkeyai

import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * [INPUT]: 依赖应用私有目录与文件系统。
 * [OUTPUT]: 按「一次启动一个文件」实时追加 NDJSON，最多保留 20 个文件。
 * [POS]: 运行日志的落盘层；只做写、列、清理，不含事件语义。
 * [PROTOCOL]: 命名与保留策略见 docs/APP-LOGGING.md 第 6 节。
 */
internal class AppLogStore(private val directory: File) {
  private val lock = Any()

  /** 文件名以 13 位毫秒开头，字典序降序即时间降序，与崩溃归档一致。 */
  fun fileFor(launchId: String, startedAt: Long): File {
    directory.mkdirs()
    // 去掉 launch id 的 "l-" 前缀后再取 8 位，文件名里才是有信息的那一段
    val short = launchId.removePrefix("l-").replace("-", "").take(8).ifEmpty { "unknown" }
    return File(directory, "app-${millis(startedAt)}-$short.log")
  }

  private fun millis(value: Long): String = String.format(Locale.US, "%013d", value)

  /**
   * 追加一批行。
   *
   * 同步写：进程随时可能被系统杀死，异步队列里的内容会丢。
   * 单文件超过上限后写一条截断记录并停止，避免异常刷屏撑满磁盘。
   */
  fun append(file: File, lines: String, limitBytes: Long): Boolean = synchronized(lock) {
    try {
      directory.mkdirs()
      if (!file.exists()) file.createNewFile()
      if (file.length() >= limitBytes) return false
      file.appendText(lines + "\n")
      file.setLastModified(System.currentTimeMillis())
      if (file.length() >= limitBytes) {
        file.appendText(truncatedRecord(limitBytes) + "\n")
      }
      true
    } catch (_: Throwable) {
      // 日志写不进去不能影响业务
      false
    }
  }

  private fun truncatedRecord(limitBytes: Long): String {
    val ts = System.currentTimeMillis()
    return """{"ts":$ts,"event":"log.truncated","level":"warn","scope":"applog",""" +
      """"reason":"size_limit","bytes":$limitBytes}"""
  }

  /** 本次启动的文件；目录里没有就新建。 */
  fun current(launchId: String, startedAt: Long): File {
    val target = fileFor(launchId, startedAt)
    if (!target.exists()) {
      try {
        directory.mkdirs()
        target.createNewFile()
      } catch (_: Throwable) {
        /* 创建失败时 append 会再试一次 */
      }
      trim()
    }
    return target
  }

  /** 时间倒序的全部日志文件。 */
  fun list(): List<File> {
    directory.mkdirs()
    return directory.listFiles()
      ?.filter { it.isFile && it.name.startsWith("app-") && it.name.endsWith(".log") }
      ?.sortedWith(compareByDescending<File> { it.name })
      ?: emptyList()
  }

  /** 只保留最新 [MAX_FILES] 个；其余删除。 */
  fun trim() {
    list().drop(MAX_FILES).forEach { runCatching { it.delete() } }
  }

  fun archive(name: String): File {
    require(name.matches(Regex("""app-[0-9]{13}-[A-Za-z0-9]+\.log""")))
    return File(directory, name).also { require(it.isFile) }
  }

  /** 导出名：把 .log 换成 .zip，保留时间前缀。 */
  fun archiveNameFor(name: String): String = name.removeSuffix(".log") + ".zip"

  companion object {
    const val MAX_FILES = 20
    const val MAX_BYTES = 2L * 1024 * 1024

    fun displayTime(file: File): String =
      SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date(startOf(file)))

    private fun startOf(file: File): Long =
      file.name.removePrefix("app-").substringBefore('-').toLongOrNull() ?: file.lastModified()
  }
}
