/**
 * [INPUT]: 依赖 Node 文件 API 的原生路径解析与原子替换、随机临时文件名、Electron 图标缩放、安装包共用的十语桌面入口文案、XDG 目录约定和进程环境。
 * [OUTPUT]: 导出入口检测、.desktop 内容生成（按需带 --password-store）、旧入口文案迁移、安装函数与原生提示；写入保留链接和已有权限位。
 * [POS]: Linux Wayland 的窗口图标来源；AppImage 不自带系统菜单入口，合成器按 app_id 找不到图标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fchmodSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { dialog, nativeImage, type BrowserWindow } from 'electron'
import { ErrorCode } from '@monkeyai/protocol'
import type { LinuxDesktopEntryStatus } from '@monkeyai/host-bridge'
import { linux } from '../../resources/linux-desktop-entry.json'
import { oemBrand, type Locale } from './locale'
import { readPrefs, writePrefsPatch } from './prefs'
import { resourcesDir } from './paths'
import { writeLog } from './logging'

// Wayland 协议里没有“设置窗口图标”这回事：合成器拿窗口的 app_id（这里是 monkeyai）去找同名 .desktop，
// 再按它的 Icon= 到 hicolor 主题取图。deb 安装包会装上这份文件，AppImage 里的那份不会进系统，
// 所以只有 AppImage + Wayland 才需要在用户目录补一份，X11 和 Windows 直接用窗口属性里的图标。
//
// 入口里的 Exec 也要跟着走：AppImage 每次更新都是一个新文件名，旧入口会一直指向上一版，
// 从应用菜单点开就启动了过期的可执行文件。所以除了“有没有”，还要看“指向谁”。

export const DESKTOP_ENTRY_FILE = 'monkeyai.desktop'
const ICON_NAME = 'monkeyai'
const WM_CLASS = 'monkeyai'
// 记下已经问过的那份可执行文件；换了 AppImage（文件名跟着版本走）就是新的情况，可以再问一次
const DISMISS_KEY = 'linuxDesktopEntryDismissed'
// 安装包与用户级入口共用 XDG 键；地区匹配由桌面环境完成。
const brand = oemBrand()
const entryCopy = brand.id === 'default' ? { ...linux.desktop.entry, Comment: linux.description } : {
  'Name[zh]': brand.names['zh-CN'], Comment: brand.names['en-US'] + ' - ' + brand.comment.en,
  'Comment[zh]': brand.names['zh-CN'] + ' · ' + brand.comment.zh,
}
const LOCALIZED_KEY = 'linuxDesktopEntryLocalized'
// 第一版保存 true，只补过中文名。第二版增加工作台简介。
const ENTRY_COPY_VERSION = 2
const OLD_COMMENT = 'MonkeyAI - Enterprise AI Workbench'
const OLD_CHINESE_COMMENT = '百智办公 · 企业 AI 办公工作台'
// hicolor 的尺寸档位；源图是 1024 的 icon.png，按档位缩放，避免 16px 时拿大图硬缩。
// 最高 256 档与打包产物一致（electron-builder.yml 的 linux.icon 用 256 源图）。
const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256] as const

/** Wayland 会话：X11 下合成器直接读窗口属性里的图标，不需要 .desktop */
export function isWaylandSession(env: NodeJS.ProcessEnv): boolean {
  return env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY)
}

/** 只有 AppImage 需要用户级入口：deb 自带，开发进程 / 浏览器版没有这个问题 */
export function needsDesktopEntry(platform: NodeJS.Platform | string, env: NodeJS.ProcessEnv): boolean {
  return platform === 'linux' && Boolean(env.APPIMAGE) && isWaylandSession(env)
}

/** XDG 数据目录：XDG_DATA_HOME 只接受绝对路径，否则按规范回落到 ~/.local/share */
export function xdgDataHome(env: NodeJS.ProcessEnv, home: string): string {
  const configured = env.XDG_DATA_HOME
  return configured && isAbsolute(configured) ? configured : join(home, '.local', 'share')
}

export function desktopEntryPath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return join(xdgDataHome(env, home), 'applications', DESKTOP_ENTRY_FILE)
}

/**
 * 生成的入口与 electron-builder 给 deb 装的那份保持同样的名字（含中文名）、图标和 WM_CLASS。
 * passwordStore 只在确认自动选择拿不到密钥库时才给：从菜单启动时 Chromium 的会话探测可能落到 basic_text，
 * 显式后端才能和当前这份配置用同一个密钥库。
 */
export function desktopEntryContents(executable: string, passwordStore: string | null = null): string {
  const exec = [`"${executable}"`, ...(passwordStore ? [`--password-store=${passwordStore}`] : []), '%U'].join(' ')
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${brand.names['en-US']}`,
    ...Object.entries(entryCopy).map(([key, value]) => `${key}=${value}`),
    // 路径可能带空格，按 spec 加引号；后端参数只接受固定取值，%U 交给应用处理
    `Exec=${exec}`,
    `Icon=${ICON_NAME}`,
    `StartupWMClass=${WM_CLASS}`,
    'Terminal=false',
    'MimeType=x-scheme-handler/monkeyai;',
    'Categories=Utility;',
    '',
  ].join('\n')
}

/** 只迁移主组中的产品文案。自定义简介、启动命令和动作组按原文保留。 */
export function localizedDesktopEntry(contents: string, addChineseName = true): string {
  const newline = contents.includes('\r\n') ? '\r\n' : '\n'
  const lines = contents.split(newline)
  const group = lines.findIndex(line => /^\[Desktop Entry\]\s*$/.test(line))
  if (group < 0) return contents
  const keys = new Map<string, { index: number; value: string }>()
  for (let i = group + 1; i < lines.length && !lines[i].startsWith('['); i++) {
    const field = /^([^#=\s]+)\s*=(.*)$/.exec(lines[i])
    if (field) keys.set(field[1], { index: i, value: field[2].trim() })
  }
  const comment = keys.get('Comment')
  if (comment?.value === OLD_COMMENT) {
    const oldChinese = keys.get('Comment[zh_CN]')
    if (oldChinese?.value === OLD_CHINESE_COMMENT) {
      lines[oldChinese.index] = `Comment[zh_CN]=${entryCopy['Comment[zh]']}`
    }
    const translations = Object.entries(entryCopy)
      .filter(([key]) => key.startsWith('Comment[') && !keys.has(key))
      .map(([key, value]) => `${key}=${value}`)
    lines[comment.index] = [`Comment=${entryCopy.Comment}`, ...translations].join(newline)
  }
  if (addChineseName && !keys.has('Name[zh]')) {
    lines.splice((keys.get('Name')?.index ?? group) + 1, 0, `Name[zh]=${entryCopy['Name[zh]']}`)
  }
  return lines.join(newline)
}

/** 从已有的入口里读出 --password-store 的取值；没有或读不出来返回 null */
export function readDesktopEntryPasswordStore(contents: string): string | null {
  const line = contents.split('\n').find((entry) => entry.startsWith('Exec='))
  if (!line) return null
  return /--password-store=([^\s"']+)/.exec(line.slice('Exec='.length))?.[1] ?? null
}

/** 从已有的入口里取出 Exec 指向的可执行文件；读不出来返回 null（当成需要重写） */
export function desktopEntryExecutable(contents: string): string | null {
  const line = contents.split('\n').find((entry) => entry.startsWith('Exec='))
  if (!line) return null
  const value = line.slice('Exec='.length).trim()
  if (!value) return null
  if (!value.startsWith('"')) return value.split(/\s+/)[0] ?? null
  const end = value.indexOf('"', 1)
  return end < 0 ? null : value.slice(1, end)
}

/** 路径可能经过软链接（~/.local/bin 里的 symlink）：按真实路径比，避免误报过期 */
function sameExecutable(written: string, running: string): boolean {
  if (written === running) return true
  try {
    return realpathSync(written) === realpathSync(running)
  } catch {
    return false
  }
}

export function linuxDesktopEntryStatus(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform | string = process.platform,
  home: string = homedir(),
  passwordStore: string | null = null,
): LinuxDesktopEntryStatus {
  const path = desktopEntryPath(env, home)
  const applicable = needsDesktopEntry(platform, env)
  const running = env.APPIMAGE
  let written: string | null = null
  let backend: string | null = null
  if (existsSync(path)) {
    try {
      const contents = readFileSync(path, 'utf8')
      written = desktopEntryExecutable(contents)
      backend = readDesktopEntryPasswordStore(contents)
    } catch (error) {
      writeLog('warn', 'main', `could not read the desktop entry: ${String(error)}`)
    }
  }
  return {
    applicable,
    installed: written !== null,
    // 入口还要带上当前确实需要的后端参数：缺了它从菜单打开仍回到用不了的安全存储
    current: Boolean(applicable && written && running && sameExecutable(written, running) && (!passwordStore || backend === passwordStore)),
    path,
  }
}

/** 提示分两种：从来没有入口，和入口还指着旧的 AppImage */
export type DesktopEntryAction = 'create' | 'update'

export interface DesktopEntryDialog {
  title: string
  message: string
  detail: string
  buttons: string[]
  /** 确认（创建 / 更新）在 buttons 里的下标 */
  createIndex: number
  cancelId: number
  dismiss: string
}

const DIALOG_TEXT: Record<Locale, Record<DesktopEntryAction, { message: string; detail: string; confirm: string }> & { title: string; later: string; dismiss: string; failed: string; ok: string }> = {
  'zh-TW': {
    title: "百智办公圖示", later: "稍後", dismiss: "不再提示",
    create: { message: "要在應用程式選單中加入百智办公嗎？", detail: "在 Wayland 上，建立 .desktop 項目後，Dock 才會顯示正確的百智办公圖示。建立後請重新啟動應用程式。", confirm: "建立" },
    update: { message: "要更新應用程式選單中的百智办公項目嗎？", detail: "目前的選單項目指向另一份百智办公檔案，會啟動舊版。更新後將開啟目前這個版本。", confirm: "更新" },
    failed: "無法寫入應用程式選單項目。請前往「設定 → 外觀」重試。", ok: "確定",
  },
  'ja-JP': {
    title: "MonkeyAI のアイコン", later: "後で", dismiss: "今後は表示しない",
    create: { message: "アプリケーションメニューに MonkeyAI を追加しますか？", detail: "Wayland でドックに正しいアイコンを表示するには .desktop ファイルが必要です。作成後、アプリを再起動してください。", confirm: "作成" },
    update: { message: "アプリケーションメニューの MonkeyAI の登録内容を更新しますか？", detail: "現在の項目は別のファイルを指しているため、メニューから起動すると旧バージョンが開きます。更新すると、このバージョンが開くようになります。", confirm: "更新" },
    failed: "メニュー項目を書き込めませんでした。「設定 → 外観」からもう一度お試しください。", ok: "OK",
  },
  'ko-KR': {
    title: "MonkeyAI 아이콘", later: "나중에", dismiss: "다시 묻지 않기",
    create: { message: "애플리케이션 메뉴에 MonkeyAI를 추가할까요?", detail: "Wayland에서 독에 올바른 아이콘을 표시하려면 .desktop 항목이 필요합니다. 만든 후 앱을 다시 시작하세요.", confirm: "만들기" },
    update: { message: "애플리케이션 메뉴의 MonkeyAI 항목을 업데이트할까요?", detail: "현재 항목이 다른 파일을 가리켜 메뉴에서 앱을 열면 이전 버전이 실행됩니다. 업데이트하면 현재 버전이 열립니다.", confirm: "업데이트" },
    failed: "애플리케이션 메뉴 항목을 저장할 수 없습니다. 설정 → 화면 설정에서 다시 시도하세요.", ok: "확인",
  },
  'es-419': {
    title: "Ícono de MonkeyAI", later: "Más tarde", dismiss: "No volver a preguntar",
    create: { message: "¿Agregar MonkeyAI al menú de aplicaciones?", detail: "En Wayland, el panel necesita una entrada .desktop para mostrar el ícono correcto. Reinicia la aplicación después de crearla.", confirm: "Crear" },
    update: { message: "¿Actualizar la entrada de MonkeyAI en el menú de aplicaciones?", detail: "La entrada actual abre otro archivo de MonkeyAI e inicia una versión anterior. Actualízala para abrir esta versión desde el menú.", confirm: "Actualizar" },
    failed: "No se pudo guardar la entrada del menú de aplicaciones. Vuelve a intentarlo desde Configuración → Apariencia.", ok: "Aceptar",
  },
  'fr-FR': {
    title: "Icône de MonkeyAI", later: "Plus tard", dismiss: "Ne plus demander",
    create: { message: "Ajouter MonkeyAI au menu des applications ?", detail: "Sous Wayland, une entrée .desktop est nécessaire pour afficher la bonne icône dans le dock. Redémarrez l’application après sa création.", confirm: "Créer" },
    update: { message: "Mettre à jour l’entrée de MonkeyAI dans le menu des applications ?", detail: "L’entrée actuelle pointe vers un autre fichier et lance une ancienne version de MonkeyAI. Après la mise à jour, elle lancera cette version.", confirm: "Mettre à jour" },
    failed: "Impossible d’enregistrer l’entrée du menu des applications. Réessayez depuis Paramètres → Apparence.", ok: "OK",
  },
  'de-DE': {
    title: "MonkeyAI-Symbol", later: "Später", dismiss: "Nicht erneut fragen",
    create: { message: "MonkeyAI zum Anwendungsmenü hinzufügen?", detail: "Unter Wayland benötigt das Dock einen .desktop-Eintrag, um das richtige Symbol anzuzeigen. Starte die App nach dem Erstellen neu.", confirm: "Erstellen" },
    update: { message: "MonkeyAI-Eintrag im Anwendungsmenü aktualisieren?", detail: "Der vorhandene Eintrag verweist auf eine andere Datei und startet eine ältere Version von MonkeyAI. Nach der Aktualisierung öffnet er diese Version.", confirm: "Aktualisieren" },
    failed: "Der Menüeintrag konnte nicht gespeichert werden. Versuche es unter Einstellungen → Darstellung erneut.", ok: "OK",
  },
  'ru-RU': {
    title: "Значок MonkeyAI", later: "Позже", dismiss: "Больше не спрашивать",
    create: { message: "Добавить MonkeyAI в меню приложений?", detail: "В Wayland для правильного отображения значка на панели нужен файл .desktop. После его создания перезапустите приложение.", confirm: "Создать" },
    update: { message: "Обновить ярлык MonkeyAI в меню приложений?", detail: "Текущий ярлык указывает на другой файл и запускает прежнюю версию MonkeyAI. После обновления он будет открывать эту версию.", confirm: "Обновить" },
    failed: "Не удалось сохранить ярлык в меню приложений. Попробуйте ещё раз в разделе «Настройки → Оформление».", ok: "ОК",
  },
  'ar': {
    title: "أيقونة MonkeyAI", later: "لاحقًا", dismiss: "عدم السؤال مجددًا",
    create: { message: "هل تريد إضافة MonkeyAI إلى قائمة التطبيقات؟", detail: "في Wayland، يلزم وجود ملف ‎.desktop لعرض الأيقونة الصحيحة في شريط التطبيقات. أعِد تشغيل التطبيق بعد إنشاء الملف.", confirm: "إنشاء" },
    update: { message: "هل تريد تحديث اختصار MonkeyAI في قائمة التطبيقات؟", detail: "يشير الاختصار الحالي إلى ملف آخر ويفتح إصدارًا أقدم من MonkeyAI. بعد تحديثه سيفتح هذا الإصدار.", confirm: "تحديث" },
    failed: "تعذّر حفظ اختصار قائمة التطبيقات. حاول مجددًا من «الإعدادات ← المظهر».", ok: "موافق",
  },
  'zh-CN': {
    failed: '应用菜单入口写入失败，可以在「设置 → 外观」里重试。', ok: '确定',
    title: '百智办公图标',
    later: '稍后',
    dismiss: '不再提示',
    create: {
      message: '为百智办公创建应用菜单入口？',
      detail: 'Wayland 环境下需要 .desktop 才能在状态栏显示正确的百智办公图标。创建后重启应用生效。',
      confirm: '创建',
    },
    update: {
      message: '更新百智办公应用菜单入口？',
      detail: '现有的应用菜单入口指向另一个百智办公文件，从应用菜单打开会启动旧版本。更新后指向当前这份。',
      confirm: '更新',
    },
  },
  'en-US': {
    failed: 'Could not write the application menu entry. Retry from Settings → Appearance.', ok: 'OK',
    title: 'MonkeyAI icon',
    later: 'Later',
    dismiss: 'Don’t ask again',
    create: {
      message: 'Create an application menu entry for MonkeyAI?',
      detail: 'On Wayland the dock shows the correct MonkeyAI icon only after a .desktop entry exists. Restart the app after creating it.',
      confirm: 'Create',
    },
    update: {
      message: 'Update the MonkeyAI application menu entry?',
      detail: 'The existing menu entry points to a different MonkeyAI file, so opening it from the application menu starts an old version. Updating points it at this one.',
      confirm: 'Update',
    },
  },
}

export function desktopEntryDialog(locale: Locale, action: DesktopEntryAction): DesktopEntryDialog {
  const text = DIALOG_TEXT[locale]
  return {
    title: text.title,
    message: text[action].message,
    detail: text[action].detail,
    buttons: [text[action].confirm, text.later],
    createIndex: 0,
    cancelId: 1,
    dismiss: text.dismiss,
  }
}

type RunCommand = (command: string, args: string[]) => void

// 缓存刷新只在文件刚写完之后跑一次，失败不影响入口是否可用：合成器自己也会扫。
const runQuietly: RunCommand = (command, args) => {
  execFile(command, args, { timeout: 5_000 }, () => {})
}

function installIcons(): void {
  const source = join(resourcesDir, 'icon.png')
  const image = nativeImage.createFromPath(source)
  if (image.isEmpty()) {
    writeLog('warn', 'main', `desktop entry icon is missing: ${source}`)
    return
  }
  const root = join(xdgDataHome(process.env, homedir()), 'icons', 'hicolor')
  for (const size of ICON_SIZES) {
    const directory = join(root, `${size}x${size}`, 'apps')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, `${ICON_NAME}.png`), image.resize({ width: size, height: size, quality: 'best' }).toPNG())
  }
}

function statOrNull(path: string): Stats | null {
  try {
    return statSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

// 顺着符号链接最多走这么多跳，和内核的 ELOOP 上限一个量级
const LINK_HOPS = 40

/** 只解析已经存在的父目录；链接目标内部的目录链接和 .. 留给文件系统解释 */
function realDirectory(path: string): string {
  return realpathSync.native(dirname(path))
}

/**
 * 逐跳读取链接，保留目标中的 ..，由原生文件 API 解析目录链接；现存文件返回真实路径，缺失目标保留原路径供写入时校验父目录。
 * 循环按链接的真实位置识别。只有 ENOENT 表示缺失，权限、目录类型等错误直接交给调用方。
 */
function replaceTarget(path: string): string {
  const visited = new Set<string>()
  let current = path
  for (;;) {
    let info: Stats
    try {
      info = lstatSync(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return current
      throw error
    }
    if (!info.isSymbolicLink()) return realpathSync.native(current)
    const directory = realDirectory(current)
    const link = join(directory, basename(current))
    if (visited.has(link) || visited.size >= LINK_HOPS) throw new Error(`desktop entry symlink loop at ${path}`)
    visited.add(link)
    const target = readlinkSync(current)
    // resolve/join 会提前折叠 target 内部的 alias/..；这里只补上相对路径的基准目录。
    current = isAbsolute(target) ? target : `${directory}${sep}${target}`
  }
}

/**
 * 独占创建同目录随机临时文件，写完、恢复权限并落盘后原子替换；只清理本次创建的文件。
 * openSync 的 mode 受 umask 影响，已有目标的权限位由 fchmod 恢复。
 * 写入、改权限、fsync 和关闭使用同一个可写 fd；Windows 的 FlushFileBuffers 不接受只读句柄。
 */
function replaceFile(path: string, contents: string): void {
  const target = replaceTarget(path)
  const existing = statOrNull(target)
  // 父目录保留 ..；固定长度的临时文件名不受目标文件名长度影响。
  const temporary = `${dirname(target)}${sep}.${DESKTOP_ENTRY_FILE}.${randomUUID()}.tmp`
  // 创建失败时不进入清理分支：重名文件或链接不属于本次写入。
  const fd = openSync(temporary, 'wx', existing ? existing.mode & 0o777 : 0o644)
  try {
    try {
      writeFileSync(fd, contents)
      if (existing) fchmodSync(fd, existing.mode & 0o777)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, target)
  } catch (error) {
    try {
      rmSync(temporary, { force: true })
    } catch {
      // 清理失败保留现场，向调用方返回最初的写入错误。
    }
    throw error
  }
}

/** 写入用户级菜单入口并安装图标；已存在时整个覆盖，所以创建和更新是同一条路径 */
export async function installLinuxDesktopEntry(run: RunCommand = runQuietly, passwordStore: string | null = null): Promise<LinuxDesktopEntryStatus> {
  const executable = process.env.APPIMAGE
  if (!needsDesktopEntry(process.platform, process.env) || !executable) throw new Error(ErrorCode.desktopEntryUnavailable)
  const path = desktopEntryPath()
  mkdirSync(dirname(path), { recursive: true })
  replaceFile(path, desktopEntryContents(executable, passwordStore))
  installIcons()
  const dataHome = xdgDataHome(process.env, homedir())
  run('update-desktop-database', [join(dataHome, 'applications')])
  run('gtk-update-icon-cache', ['-f', '-t', join(dataHome, 'icons', 'hicolor')])
  writeLog('info', 'main', `installed the desktop entry at ${path}`)
  return linuxDesktopEntryStatus(process.env, process.platform, homedir(), passwordStore)
}

/** 入口已指向当前 AppImage 时，按版本迁移产品文案；读写失败后下次启动再试 */
function refreshDesktopEntryCopy(path: string, run: RunCommand, env: NodeJS.ProcessEnv): void {
  const previous = readPrefs()[LOCALIZED_KEY]
  if (previous === ENTRY_COPY_VERSION) return
  try {
    // 用符号链接托管的入口不碰：静默迁移会改到链接指向的源文件，那是用户自己维护的
    if (lstatSync(path).isSymbolicLink()) return
    const contents = readFileSync(path, 'utf8')
    const next = localizedDesktopEntry(contents, previous !== true)
    if (next !== contents) {
      replaceFile(path, next)
      run('update-desktop-database', [join(xdgDataHome(env, homedir()), 'applications')])
      writeLog('info', 'main', `updated the desktop entry translations at ${path}`)
    }
  } catch (error) {
    // 权限之类的失败不算补过：入口照常可用，下次启动再试
    writeLog('warn', 'main', `could not refresh the desktop entry: ${String(error)}`)
    return
  }
  // 记录文案版本，后续保留用户对入口的编辑。
  writePrefsPatch({ [LOCALIZED_KEY]: ENTRY_COPY_VERSION })
}

/**
 * 启动时提示一次：缺入口或入口指向旧的 AppImage 时出现；入口已是当前的只迁移文案。调用方在窗口可见后再调。
 * “不再提示”按具体可执行文件记：换了一份 AppImage 就是新的情况，不再被之前的勾选压掉。
 */
export async function promptLinuxDesktopEntry(
  window: BrowserWindow | null,
  locale: Locale,
  options: { env?: NodeJS.ProcessEnv; run?: RunCommand; passwordStore?: string | null } = {},
): Promise<void> {
  const env = options.env ?? process.env
  const passwordStore = options.passwordStore ?? null
  const status = linuxDesktopEntryStatus(env, process.platform, homedir(), passwordStore)
  if (!status.applicable) return
  if (status.current) {
    refreshDesktopEntryCopy(status.path, options.run ?? runQuietly, env)
    return
  }
  if (readPrefs()[DISMISS_KEY] === env.APPIMAGE) return
  const text = desktopEntryDialog(locale, status.installed ? 'update' : 'create')
  const dialogOptions: Electron.MessageBoxOptions = {
    type: 'info',
    title: text.title,
    message: text.message,
    detail: text.detail,
    buttons: text.buttons,
    defaultId: text.createIndex,
    cancelId: text.cancelId,
    checkboxLabel: text.dismiss,
    noLink: true,
  }
  const result = window && !window.isDestroyed() ? await dialog.showMessageBox(window, dialogOptions) : await dialog.showMessageBox(dialogOptions)
  if (result.response !== text.createIndex) {
    if (result.checkboxChecked) writePrefsPatch({ [DISMISS_KEY]: env.APPIMAGE })
    return
  }
  try {
    await installLinuxDesktopEntry(options.run, passwordStore)
  } catch (error) {
    writeLog('error', 'main', `could not install the desktop entry: ${String(error)}`)
    const failureOptions: Electron.MessageBoxOptions = { type: 'error', title: text.title, message: DIALOG_TEXT[locale].failed, buttons: [DIALOG_TEXT[locale].ok], noLink: true }
    await dialog.showMessageBox(failureOptions)
  }
}
