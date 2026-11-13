package com.chaitin.monkeyai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** 运行日志落盘：命名、追加、上限与保留策略。 */
class AppLogStoreTest {
  @get:Rule
  val temporary = TemporaryFolder()

  private fun store(): AppLogStore = AppLogStore(File(temporary.root, "app-logs"))

  @Test
  fun fileNameStartsWithMillisAndParses() {
    val store = store()
    val file = store.fileFor("l-abcdef123456", 1_700_000_000_123)
    assertEquals("app-1700000000123-abcdef12.log", file.name)
  }

  @Test
  fun appendWritesImmediately() {
    val store = store()
    val file = store.current("l-abcdef123456", 1_700_000_000_123)
    assertTrue(store.append(file, "{\"event\":\"a\"}", AppLogStore.MAX_BYTES))
    assertEquals("{\"event\":\"a\"}\n", file.readText())
  }

  @Test
  fun sizeLimitWritesTruncatedRecordThenStops() {
    val store = store()
    val file = store.current("l-abcdef123456", 1_700_000_000_123)
    assertTrue(store.append(file, "x".repeat(64), 32))
    assertTrue(file.readText().contains("log.truncated"))
    assertFalse(store.append(file, "more", 32))
  }

  @Test
  fun keepsAtMostTwentyNewestFiles() {
    val store = store()
    repeat(24) { index ->
      val file = store.fileFor("l-abcdef123456", 1_700_000_000_000 + index)
      file.parentFile?.mkdirs()
      file.writeText("{}\n")
    }
    store.trim()
    assertEquals(AppLogStore.MAX_FILES, store.list().size)
    assertEquals("app-1700000000023-abcdef12.log", store.list().first().name)
  }

  @Test
  fun archiveNameMapsToOneZip() {
    val store = store()
    assertEquals(
      "app-1700000000123-abcdef12.zip",
      store.archiveNameFor("app-1700000000123-abcdef12.log"),
    )
  }
}
