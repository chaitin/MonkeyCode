package com.chaitin.monkeyai

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.zip.ZipFile

class CrashArchiveStoreTest {
  @get:Rule val temporary = TemporaryFolder()

  @Test fun `归档可解压并保留原始 JSON，重复读取不重复生成`() {
    val root = temporary.newFolder()
    val store = CrashArchiveStore(root)
    val json = """{"kind":"js-fatal","stack":"at demo (index:1:2)"}"""
    store.capture(json, 1_700_000_000_000)
    val archives = store.collect()
    assertEquals(1, archives.size)
    ZipFile(archives.single()).use { zip ->
      assertEquals(json, zip.getInputStream(zip.getEntry("report.json")).bufferedReader().readText())
    }
    assertEquals(archives.map { it.name }, store.collect().map { it.name })
    assertTrue(File(root, "pending").listFiles()!!.isEmpty())
  }

  @Test fun `最多保留十份 ZIP 并删除最旧归档`() {
    val store = CrashArchiveStore(temporary.newFolder())
    repeat(12) { index ->
      store.capture("{\"index\":$index}", 1_700_000_000_000 + index * 1000L)
      store.collect()
    }
    val archives = store.collect()
    assertEquals(10, archives.size)
    assertEquals(1_700_000_011_000, archives.first().lastModified())
    assertEquals(1_700_000_002_000, archives.last().lastModified())
  }

  @Test fun `待整理记录也限制十份并拒绝目录穿越`() {
    val root = temporary.newFolder()
    val store = CrashArchiveStore(root)
    repeat(15) { store.capture("{}", 1_700_000_000_000 + it * 1000L) }
    assertEquals(10, File(root, "pending").listFiles()!!.size)
    assertThrows(IllegalArgumentException::class.java) { store.archive("../secret.zip") }
    assertThrows(IllegalArgumentException::class.java) { store.archive("crash-123-abc.zip") }
  }
}
