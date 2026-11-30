/**
 * [INPUT]: 接收设备安装页的账号与架构，以及升级指引的设备名称、上报版本和桌面发行版本。
 * [OUTPUT]: 提供设备安装、任务运行账号、ID 接入、架构选择与独立 runtime 升级步骤的中英文文案。
 * [POS]: 设备安装与升级指引的双语资源；由两种 settings 词表聚合，不读取宿主状态。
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
  invalidMachineId: '请输入完整的设备 ID。', openingWorkspace: "正在打开设备工作台…",
  waitingDevice: '正在等待该设备上线…', cancelWait: '取消等待', deviceNotOnline: '尚未找到已上线的设备，请确认设备 ID、授权账号和服务器网络后重试。',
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
  invalidMachineId: 'Enter the complete device ID.', openingWorkspace: "Opening the device workspace…",
  waitingDevice: 'Waiting for this device to come online…', cancelWait: 'Cancel waiting', deviceNotOnline: 'The device is not online yet. Check the device ID, authorized account, and server network, then retry.',
  notStandalone: 'This device does not use standalone mode. Open it from the device list.', authorizationRequired: 'This device needs authorization. Authorize it on the target device, then retry.', deviceUnavailable: 'This device is unavailable. Check its remote access status and version.', connectFailed: 'Could not connect to this device. Please retry.',
  copy: 'Copy install command', copied: 'Copied', download: 'Download installer', downloading: 'Downloading…', showCommand: 'View install command',
  failed: 'Could not load installation information. Please retry.', copyFailed: 'Could not copy. Expand the command and copy it manually.', downloadFailed: 'The installer could not be downloaded or verified. Please retry.',
  reasons: { download_not_configured: 'Installer downloads are not configured in this app. Contact your administrator.', signing_not_configured: 'Installer verification is not configured in this app. Contact your administrator.', not_published: 'The standalone installer has not been published yet.', invalid_release: 'Installer verification failed. Please retry.', release_expired: 'Installer information has expired. Please retrieve it again.', server_unsupported: 'This server does not support standalone runtimes yet.', network_error: 'Could not get the installer. Check your connection and retry.' },
} as const

export const runtimeGuideZh = {
  label: '有新版', hint: '当前桌面端的下载源已发布 runtime {{version}}。',
  open: '有新版，查看“{{name}}”的升级步骤', title: '升级“{{name}}”的 runtime',
  versions: '设备上次上报的版本为 {{installed}}，当前桌面端的下载源已发布 {{version}}。',
  terminal: '在“{{name}}”的 Linux 终端执行以下命令。已使用 root 登录时可省略 sudo。',
  systemd: 'systemd 安装由升级程序自动停止并恢复原先运行的服务。',
  manual: '手动运行时，先停用自动拉起进程的监督器，再停止前台进程。升级后按终端提示重新启动。',
  copy: '复制升级命令', copyFailed: '复制失败，请选中上方命令手动复制。',
  source: '命令从设备自己的下载源检查新版。若该源没有所需版本，请向管理员获取匹配架构的安装包，运行安装包的 upgrade 命令。设备重新上线后，刷新设备列表即可查看结果。',
} as const

export const runtimeGuideEn = {
  label: 'New release', hint: 'This desktop app’s download source has published runtime {{version}}.',
  open: 'New release. View upgrade steps for {{name}}', title: 'Upgrade the runtime on {{name}}',
  versions: 'The device last reported {{installed}}. This desktop app’s download source has published {{version}}.',
  terminal: 'Run the following command in a Linux terminal on {{name}}. If you are logged in as root, omit sudo.',
  systemd: 'For systemd installations, the upgrade stops and restarts the service if it was running.',
  manual: 'For manual installations, stop any supervisor that restarts the process, then stop the foreground process. After upgrading, follow the terminal instructions to start it again.',
  copy: 'Copy upgrade command', copyFailed: 'Select the command above and copy it manually.',
  source: 'The command checks the device’s own download source. If the version you need is unavailable there, ask your administrator for an installer matching the device architecture and run its upgrade command. Refresh the device list after the device comes back online.',
} as const
