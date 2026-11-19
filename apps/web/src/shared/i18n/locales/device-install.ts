/**
 * [INPUT]: 接收设备安装页传入的目标架构、账号名称和服务器插值。
 * [OUTPUT]: 提供设备安装、任务运行账号、ID 接入、架构选择与失败提示的中英文文案。
 * [POS]: settings.devices.install 的双语资源；由两种 settings 词表聚合，不读取宿主状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const deviceInstallZh = {
  account: '{{name}} · {{server}}', desktop: '桌面客户端', desktopTitle: '通过桌面客户端接入', standalone: '独立运行', standaloneTitle: '独立运行',
  desktopSteps: '在另一台设备安装桌面客户端，登录同一账号，并开启「设置 → 设备 → 远程访问」。',
  checking: '正在获取安装包…', retry: '重试', back: '返回', viewDevices: '查看已有设备',
  architecture: '目标设备架构',
  run: '在 Linux {{arch}} 设备上执行安装命令。', transfer: '将安装文件传到 Linux {{arch}} 设备，保留下载时的文件名，再执行安装命令。',
  runAs: '首次安装时，直接用 root 执行会让任务以 root 权限运行。普通用户通过 sudo 安装时，任务使用该用户的权限。',
  authorize: '按终端提示，在浏览器确认设备授权。', finish: '按终端提示启动后，返回设备列表打开。前台运行需保持终端连接。',
  connectInstalled: '通过设备 ID 连接', machineId: '设备 ID', machineIdPlaceholder: '粘贴安装终端中的设备 ID',
  invalidMachineId: '请输入完整的设备 ID。', waitingDevice: '正在等待该设备上线…', cancelWait: '取消等待', deviceNotOnline: '尚未找到已上线的设备，请确认设备 ID、授权账号和服务器网络后重试。',
  notStandalone: '此设备未使用独立运行方式，请从设备列表打开。', authorizationRequired: '该设备需要重新授权，请在目标设备上完成授权后重试。', deviceUnavailable: '该设备暂不可访问，请检查远程访问状态和版本。', connectFailed: '暂时无法连接该设备，请稍后重试。',
  copy: '复制安装命令', copied: '已复制', download: '下载安装文件', downloading: '正在下载…', showCommand: '查看安装命令',
  failed: '暂时无法获取安装信息，请重试。', copyFailed: '复制失败，可以展开安装命令后手动复制。', downloadFailed: '安装文件下载或校验失败，请重试。',
  reasons: { download_not_configured: '当前客户端未配置安装包下载，请联系管理员。', signing_not_configured: '当前客户端缺少安装包验证配置，请联系管理员。', not_published: '独立运行安装包尚未发布。', invalid_release: '安装包校验失败，请重试。', release_expired: '安装包信息已过期，请重新获取。', server_unsupported: '当前服务端暂不支持独立运行。', network_error: '无法获取安装包，请检查网络后重试。' },
} as const

export const deviceInstallEn = {
  account: '{{name}} · {{server}}', desktop: 'Desktop app', desktopTitle: 'Connect through the desktop app', standalone: 'Standalone runtime', standaloneTitle: 'Standalone runtime',
  desktopSteps: 'Install the desktop app on the other device, sign in to the same account, and enable Settings → Devices → Remote access.',
  checking: 'Getting the installer…', retry: 'Retry', back: 'Back', viewDevices: 'View existing devices',
  architecture: 'Target device architecture',
  run: 'Run the installation command on your Linux {{arch}} device.', transfer: 'Transfer the installer to your Linux {{arch}} device, keep its downloaded filename, then run the installation command.',
  runAs: 'On first install, running the command directly as root gives tasks root privileges. Installing through sudo as a regular user runs tasks with that user’s privileges.',
  authorize: 'Follow the terminal instructions to authorize the device in your browser.', finish: 'Start as instructed, then return to the device list. Keep the terminal connected when running in the foreground.',
  connectInstalled: 'Connect by device ID', machineId: 'Device ID', machineIdPlaceholder: 'Paste the device ID from the installation terminal',
  invalidMachineId: 'Enter the complete device ID.', waitingDevice: 'Waiting for this device to come online…', cancelWait: 'Cancel waiting', deviceNotOnline: 'The device is not online yet. Check the device ID, authorized account, and server network, then retry.',
  notStandalone: 'This device does not use standalone mode. Open it from the device list.', authorizationRequired: 'This device needs authorization. Authorize it on the target device, then retry.', deviceUnavailable: 'This device is unavailable. Check its remote access status and version.', connectFailed: 'Could not connect to this device. Please retry.',
  copy: 'Copy install command', copied: 'Copied', download: 'Download installer', downloading: 'Downloading…', showCommand: 'View install command',
  failed: 'Could not load installation information. Please retry.', copyFailed: 'Could not copy. Expand the command and copy it manually.', downloadFailed: 'The installer could not be downloaded or verified. Please retry.',
  reasons: { download_not_configured: 'Installer downloads are not configured in this app. Contact your administrator.', signing_not_configured: 'Installer verification is not configured in this app. Contact your administrator.', not_published: 'The standalone installer has not been published yet.', invalid_release: 'Installer verification failed. Please retry.', release_expired: 'Installer information has expired. Please retrieve it again.', server_unsupported: 'This server does not support standalone runtimes yet.', network_error: 'Could not get the installer. Check your connection and retry.' },
} as const
