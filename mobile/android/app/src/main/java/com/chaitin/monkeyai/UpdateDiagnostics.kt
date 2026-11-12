package com.chaitin.monkeyai

internal data class UpdateFailureDiagnostic(val code: String, val log: String)

/** 只记录结构化阶段、异常类型与代码位置；不记录消息、地址、头部或正文。 */
internal object UpdateDiagnostics {
  fun failure(stage: String, status: Int?, error: Throwable): UpdateFailureDiagnostic {
    val safeStage = stage.takeIf { it in setOf("prepare", "tls", "connect", "body", "bridge") } ?: "unknown"
    // 限制深度，也防止异常 cause 链成环导致诊断自身卡住。
    val causes = generateSequence(error) { it.cause }.take(4).toList()
    val code = "stage=$safeStage;http=${status ?: "-"};cause=${causes.joinToString(">") { it.javaClass.simpleName }}"
    val traces = causes.joinToString(" | ") { cause ->
      val frames = cause.stackTrace.take(5).joinToString(" <- ") { frame ->
        "${frame.className}.${frame.methodName}:${frame.lineNumber}"
      }
      "${cause.javaClass.name}[$frames]"
    }
    return UpdateFailureDiagnostic(code, "$code $traces")
  }
}
