/**
 * [INPUT]: 读取 Electron 启动参数、版本、主工作台首次内容绘制与进程退出原因，复用设备偏好与主进程日志。
 * [OUTPUT]: prepareWindowsRendererStartup 在 ready 前应用软件渲染，返回本次首屏的绘制与崩溃处理器。
 * [POS]: 标准 Windows 主实例的首屏恢复。成功的软件渲染按版本记忆，失败由原生窗口提示后正常退出。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app, dialog } from 'electron'
import { productName, resolveDeviceLocale, type Locale } from './locale'
import { currentLogFile, writeLog } from './logging'
import { readPrefs, writePrefsPatch } from './prefs'
import { RELOAD_STABLE_MS } from './renderer-recovery'

// --- 重启标记独立于磁盘写入，偏好不可写也只会自动重启一次 ---
const SOFTWARE_RETRY = 'monkeyai-software-rendering'
const STATUS_BREAKPOINT = 0x80000003

const failureText: Record<Locale, string> = {
  'zh-CN': '主窗口未能启动。请将下面的错误码和日志文件提供给技术支持。',
  'zh-TW': '主視窗無法啟動。請將下列錯誤碼與記錄檔提供給技術支援。',
  'en-US': 'The main window could not start. Send the error code and log file below to support.',
  'ja-JP': 'メインウィンドウを起動できませんでした。以下のエラーコードとログファイルをサポートにお送りください。',
  'ko-KR': '기본 창을 열 수 없습니다. 아래 오류 코드와 로그 파일을 기술 지원팀에 보내 주세요.',
  'es-419': 'No se pudo abrir la ventana principal. Envía el código de error y el archivo de registro al equipo de soporte.',
  'fr-FR': 'La fenêtre principale n’a pas pu s’ouvrir. Envoyez le code d’erreur et le fichier journal ci-dessous au support.',
  'de-DE': 'Das Hauptfenster konnte nicht geöffnet werden. Senden Sie den Fehlercode und die Protokolldatei an den Support.',
  'ru-RU': 'Не удалось открыть главное окно. Отправьте код ошибки и файл журнала в службу поддержки.',
  ar: 'تعذّر فتح النافذة الرئيسية. أرسل رمز الخطأ وملف السجل أدناه إلى فريق الدعم.',
}

function saveSoftwareRenderingVersion(version: string | null): void {
  try { writePrefsPatch({ softwareRenderingVersion: version }) }
  catch (error) { writeLog('warn', 'main', `[renderer-startup] could not save software rendering preference: ${String(error)}`) }
}

export function prepareWindowsRendererStartup() {
  const version = app.getVersion()
  const remembered = readPrefs().softwareRenderingVersion === version
  const retry = app.commandLine.hasSwitch(SOFTWARE_RETRY)
  const software = retry || remembered || app.commandLine.hasSwitch('disable-gpu')
  if (software) {
    app.disableHardwareAcceleration()
    writeLog('info', 'main', '[renderer-startup] hardware acceleration disabled')
  }
  let phase: 'loading' | 'painted' | 'stopping' = 'loading'
  let lastBreakpoint: number | undefined

  return {
    painted(): void {
      if (phase !== 'loading') return
      phase = 'painted'
      if (retry && !remembered) saveSoftwareRenderingVersion(version)
    },
    /** reset 要求重新导航到首页；handled 表示宿主已接管退出，其余交给常规恢复。 */
    handleCrash(reason: string, exitCode: number, now: number): 'reset' | 'handled' | undefined {
      if (phase === 'stopping') return 'handled'
      if (phase === 'painted') return
      if (reason === 'clean-exit') {
        lastBreakpoint = undefined
        return
      }
      // 仅本轮自动重启第一次失败就结束。日常启动时，已记住的软件模式也允许一次临时崩溃。
      if (!retry) {
        if (reason !== 'crashed' || (exitCode >>> 0) !== STATUS_BREAKPOINT) {
          lastBreakpoint = undefined
          return
        }
        const previous = lastBreakpoint
        lastBreakpoint = now
        // 第一次导航可能尚未提交；reload() 此时没有可恢复的首页。
        if (previous === undefined || now - previous > RELOAD_STABLE_MS) return 'reset'
      }
      phase = 'stopping'
      if (!software) {
        writeLog('warn', 'main', '[renderer-startup] repeated startup breakpoint; restarting with hardware acceleration disabled')
        try {
          // Electron 44 的原生方法返回调度结果，但 TypeScript 声明为 void。
          const scheduled: unknown = app.relaunch({ args: [`--${SOFTWARE_RETRY}`, ...process.argv.slice(1)] })
          if (scheduled === false) throw new Error('Electron declined the relaunch request')
          app.quit()
          return 'handled'
        } catch (error) {
          writeLog('error', 'main', `[renderer-startup] could not relaunch: ${String(error)}`)
        }
      }
      // 上次有效的模式这次也无法启动，让用户下次手动打开时重新尝试默认模式。
      if (remembered) saveSoftwareRenderingVersion(null)
      const code = '0x' + (exitCode >>> 0).toString(16).padStart(8, '0').toUpperCase()
      const locale = resolveDeviceLocale(readPrefs().locale, app)
      writeLog('error', 'main', `[renderer-startup] stopping after startup failure: ${reason} (${code})`)
      dialog.showErrorBox(productName(locale), `${failureText[locale]}\n\n${code}\n${currentLogFile()}`)
      app.quit()
      return 'handled'
    },
  }
}
