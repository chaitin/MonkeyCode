package com.chaitin.monkeyai

import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import javax.net.ssl.SSLHandshakeException

class UpdateDiagnosticsTest {
  @Test fun `保留失败阶段状态和异常链但不输出原始消息`() {
    val error = IOException("https://user:password@example.invalid/file?token=private", SSLHandshakeException("secret certificate detail"))
    val diagnostic = UpdateDiagnostics.failure("connect", null, error)
    assertEquals("stage=connect;http=-;cause=IOException>SSLHandshakeException", diagnostic.code)
    assertTrue(diagnostic.log.contains("java.io.IOException"))
    assertTrue(diagnostic.log.contains("javax.net.ssl.SSLHandshakeException"))
    for (secret in listOf("password", "private", "secret certificate", "example.invalid")) {
      assertFalse(diagnostic.code.contains(secret))
      assertFalse(diagnostic.log.contains(secret))
    }
  }

  @Test fun `桥接异常保留成功 HTTP 状态避免误判为网络证书错误`() {
    val error = IllegalStateException("raw response body")
    error.stackTrace = arrayOf(StackTraceElement("com.chaitin.monkeyai.AppUpdateModule", "fetchMetadata", "AppUpdateModule.kt", 120))
    val diagnostic = UpdateDiagnostics.failure("bridge", 200, error)
    assertEquals("stage=bridge;http=200;cause=IllegalStateException", diagnostic.code)
    assertTrue(diagnostic.log.contains("AppUpdateModule.fetchMetadata:120"))
    assertFalse(diagnostic.log.contains("raw response body"))
  }

  @Test fun `循环异常链有界且未知阶段不进入诊断日志`() {
    val first = IOException("first")
    val second = IOException("second")
    first.initCause(second)
    second.initCause(first)
    val diagnostic = UpdateDiagnostics.failure("https://private.invalid/?token=secret", 403, first)
    assertTrue(diagnostic.code.startsWith("stage=unknown;http=403;"))
    assertTrue(diagnostic.code.length < 300)
    assertFalse(diagnostic.log.contains("token"))
    assertFalse(diagnostic.log.contains("private.invalid"))
  }
}
