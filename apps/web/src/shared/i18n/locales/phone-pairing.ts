/**
 * [INPUT]: 接收手机配对界面传入的设备名称插值。
 * [OUTPUT]: 提供 phonePairingZh、phonePairingEn 的 APP 下载、登录二维码与配对状态文案。
 * [POS]: settings.pairing 的双语资源；由两份 settings 词表聚合，不持有配对状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const phonePairingZh = {
  title: '百智办公手机 APP',
  downloadTitle: '下载 APP',
  downloadBrowserPrefix: '手机浏览器访问',
  downloadScan: '或扫描右边的二维码',
  downloadHint: '即可下载并安装。',
  downloadQrLabel: '手机 APP 下载二维码',
  installed: '我已安装好 APP',
  quickSignIn: '扫码快速登录',
  introduction: '用手机 APP 扫描右边的二维码，再在电脑上输入手机上显示的配对码，即可在手机端登录当前帐号。',
  codeHint: '在电脑上输入手机 APP 显示的 8 位配对码，即可完成手机端登录。',
  qrFailed: '暂时无法获取登录二维码，请检查网络连接后重试；若仍然失败，请更新服务端版本。',
  dialogHint: '通过 APP 可以在手机上随时随地接管电脑端的任务。',
  qrCountdown: '{{seconds}} 秒后自动刷新',
  creating: '正在获取登录二维码…',
  qrLabel: '手机 APP 登录二维码',
  scannedUnknown: '手机已扫码',
  confirm: '验证并登录',
  waitingPhone: '已确认，正在等手机完成登录…',
  doneTitle: '手机端已登录',
  done: '配对完成。手机上已经可以直接使用，不需要再登录。',
  expiredTitle: '配对已超时',
  expired: '二维码或配对码已过期，请重新扫码登录。',
  failedTitle: '暂时无法完成配对',
  denied: '这次配对已被拒绝或已失效，请重新扫码登录。',
} as const

export const phonePairingEn = {
  title: 'MonkeyAI mobile app',
  downloadTitle: 'Download app',
  downloadBrowserPrefix: 'Visit',
  downloadScan: 'or scan the QR code on the right',
  downloadHint: 'in your phone’s browser, to download and install it.',
  downloadQrLabel: 'Mobile app download QR code',
  installed: 'I have installed the app',
  quickSignIn: 'Quick sign-in with a QR code',
  introduction: 'Scan the QR code on the right with the mobile app, then enter the pairing code shown in the app on this computer to sign in to the current account on your phone.',
  codeHint: 'Enter the 8-character pairing code shown in the mobile app on this computer to finish signing in on your phone.',
  qrFailed: 'Could not load the sign-in QR code. Check your network connection and try again; if it still fails, update your server version.',
  dialogHint: 'Use the app to pick up tasks on this computer from your phone, wherever you are.',
  qrCountdown: 'Refreshes in {{seconds}}s',
  creating: 'Getting the sign-in QR code…',
  qrLabel: 'Mobile app sign-in QR code',
  scannedUnknown: 'Your phone has scanned the code',
  confirm: 'Verify and sign in',
  waitingPhone: 'Confirmed. Waiting for the phone to finish signing in…',
  doneTitle: 'Signed in on mobile',
  done: 'Paired. The phone can be used right away without signing in again.',
  expiredTitle: 'Pairing timed out',
  expired: 'The QR code or pairing code has expired. Scan a new code to sign in again.',
  failedTitle: 'Could not complete pairing',
  denied: 'This pairing was denied or has expired. Scan a new code to sign in again.',
} as const
