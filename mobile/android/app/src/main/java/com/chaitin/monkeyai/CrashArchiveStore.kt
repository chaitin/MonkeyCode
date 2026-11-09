package com.chaitin.monkeyai

import java.io.File
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** 单个工作线程管理 ZIP；致命异常路径只同步落小文件，不在崩溃线程压缩。 */
internal class CrashArchiveStore(private val directory: File) {
  private val pending = File(directory, "pending")

  @Synchronized fun capture(text: String, timestamp: Long = System.currentTimeMillis()) {
    pending.mkdirs()
    require(text.length <= MAX_RECORD_CHARS)
    val id = "$timestamp-${UUID.randomUUID()}"
    val temporary = File(pending, "$id.tmp")
    temporary.writeText(text)
    val record = File(pending, "$id.json")
    check(temporary.renameTo(record))
    record.setLastModified(timestamp)
    records(pending, "json").drop(MAX_ARCHIVES).forEach { it.delete() }
  }

  @Synchronized fun collect(): List<File> {
    directory.mkdirs()
    records(pending, "json").forEach { record ->
      val target = File(directory, "crash-${record.nameWithoutExtension}.zip")
      val temporary = File(directory, "${target.name}.tmp")
      try {
        ZipOutputStream(temporary.outputStream()).use { zip ->
          zip.putNextEntry(ZipEntry("report.json"))
          record.inputStream().use { it.copyTo(zip) }
          zip.closeEntry()
        }
        check(temporary.renameTo(target))
        target.setLastModified(record.name.substringBefore('-').toLongOrNull() ?: record.lastModified())
        record.delete()
      } finally {
        temporary.delete()
      }
    }
    val archives = records(directory, "zip")
    archives.drop(MAX_ARCHIVES).forEach { it.delete() }
    return archives.take(MAX_ARCHIVES)
  }

  fun archive(name: String): File {
    require(name.matches(Regex("crash-[0-9]+-[a-fA-F0-9-]+\\.zip")))
    return File(directory, name).also { require(it.isFile) }
  }

  private fun records(dir: File, extension: String) =
    dir.listFiles()?.filter { it.isFile && it.extension == extension }
      ?.sortedWith(compareByDescending<File> { it.lastModified() }.thenByDescending { it.name }) ?: emptyList()

  companion object {
    const val MAX_ARCHIVES = 10
    const val MAX_RECORD_CHARS = 1024 * 1024
  }
}
