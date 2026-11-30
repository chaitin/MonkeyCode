/**
 * [INPUT]: 依赖可信 IPC、当前账号、账号变化通知、偏好语言与原生知识库页面工厂。
 * [OUTPUT]: 注册 knowledge:open，未保存关闭与重载确认，同一账号的同一知识库复用原生窗口，切账号或退出登录销毁旧窗口。
 * [POS]: 知识库窗口生命周期边界；renderer 只能提交账号和资源 ID，不能指定 URL、标题或原生窗口参数。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { app, dialog, type MessageBoxOptions } from 'electron'
import { readPrefs } from './prefs'
import { resolveLocale, type Locale } from './locale'
import { DEVICE_UUID_PATTERN, ErrorCode } from '@monkeyai/protocol'
import { addAccountChangeListener, currentAccount } from './accounts'
import type { DeviceWorkbench } from './device-workbench'
import { handle, record, rendererAlive, text } from './ipc'

const uuid = new RegExp(DEVICE_UUID_PATTERN)

const discardCopy = {
  'zh-CN': {
    keep: "继续编辑", discard: "放弃修改",
    message: "放弃未保存的修改？", detail: "离开后将丢弃当前草稿。",
  },
  'en-US': {
    keep: "Keep editing", discard: "Discard changes",
    message: "Discard unsaved changes?", detail: "Leaving will discard the current draft.",
  },
  'zh-TW': {
    keep: "繼續編輯", discard: "捨棄變更",
    message: "要捨棄尚未儲存的變更嗎？", detail: "離開後會捨棄目前的草稿。",
  },
  'ja-JP': {
    keep: "編集を続ける", discard: "変更を破棄",
    message: "保存していない変更を破棄しますか？", detail: "この画面を離れると、編集中の下書きが破棄されます。",
  },
  'ko-KR': {
    keep: "계속 편집", discard: "변경 사항 버리기",
    message: "저장하지 않은 변경 사항을 버릴까요?", detail: "이 화면에서 나가면 작성 중인 초안이 삭제됩니다.",
  },
  'es-419': {
    keep: "Seguir editando", discard: "Descartar cambios",
    message: "¿Descartar los cambios sin guardar?", detail: "Si sales, se descartará el borrador actual.",
  },
  'fr-FR': {
    keep: "Continuer la modification", discard: "Abandonner les modifications",
    message: "Abandonner les modifications non enregistrées ?", detail: "Si vous quittez cette fenêtre, le brouillon en cours sera perdu.",
  },
  'de-DE': {
    keep: "Weiter bearbeiten", discard: "Änderungen verwerfen",
    message: "Ungespeicherte Änderungen verwerfen?", detail: "Wenn du dieses Fenster verlässt, wird der aktuelle Entwurf verworfen.",
  },
  'ru-RU': {
    keep: "Продолжить редактирование", discard: "Отменить изменения",
    message: "Отменить несохранённые изменения?", detail: "При выходе текущий черновик будет потерян.",
  },
  'ar': {
    keep: "متابعة التحرير", discard: "تجاهل التغييرات",
    message: "هل تريد تجاهل التغييرات غير المحفوظة؟", detail: "ستفقد المسودة الحالية إذا غادرت.",
  },
} satisfies Record<Locale, { keep: string; discard: string; message: string; detail: string }>

function discardOptions(): MessageBoxOptions {
  const copy = discardCopy[resolveLocale(readPrefs().locale, app.getLocale())]
  return {
    type: 'question', buttons: [copy.keep, copy.discard], defaultId: 0, cancelId: 0, noLink: true,
    message: copy.message, detail: copy.detail,
  }
}

function protectDraft(owner: DeviceWorkbench): void {
  const window = owner.nativeWindow()
  let closing = false
  // 工作台正文位于独立视图；父窗口关闭不会等待该视图的 beforeunload。
  window.on('close', event => {
    if (!rendererAlive(owner)) return
    event.preventDefault()
    if (closing) return
    closing = true
    void owner.webContents.executeJavaScript('window.dispatchEvent(new Event("beforeunload", { cancelable: true }))').catch(() => false).then(async allowed => {
      if (window.isDestroyed()) return
      if (allowed || (await dialog.showMessageBox(window, discardOptions())).response === 1) {
        if (!window.isDestroyed()) window.destroy()
      }
    }).finally(() => { closing = false })
  })
  owner.webContents.on('will-prevent-unload', event => {
    if (dialog.showMessageBoxSync(window, discardOptions()) === 1) event.preventDefault()
  })
}

export function setupKnowledgeWindows(create: (id: string) => DeviceWorkbench): void {
  const windows = new Map<string, DeviceWorkbench>()
  addAccountChangeListener(() => {
    for (const owner of windows.values()) {
      const window = owner.nativeWindow()
      if (!window.isDestroyed()) window.destroy()
    }
    windows.clear()
  })
  handle('knowledge:open', args => {
    const scope = record(args[0], ErrorCode.invalidRequest)
    const id = text(args[1], ErrorCode.invalidRequest, 36)
    if (!uuid.test(id)) throw new Error(ErrorCode.invalidRequest)
    return [text(scope.serverUrl, ErrorCode.invalidRequest), text(scope.userId, ErrorCode.invalidRequest, 128), id.toLowerCase()] as const
  }, (_event, serverUrl, userId, id) => {
    const account = currentAccount()
    if (!account) throw new Error(ErrorCode.noActiveAccount)
    if (account.server.url !== serverUrl || account.user.id !== userId) throw new Error(ErrorCode.deviceTargetChanged)
    const key = JSON.stringify([account.id, serverUrl, userId, id])
    let owner = windows.get(key)
    if (!owner || owner.isDestroyed()) {
      owner = create(id)
      protectDraft(owner)
      windows.set(key, owner)
      const created = owner
      owner.once('closed', () => { if (windows.get(key) === created) windows.delete(key) })
    } else if (!rendererAlive(owner)) owner.webContents.reload()
    owner.show()
  })
}
