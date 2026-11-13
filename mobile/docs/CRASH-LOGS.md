# 本机崩溃日志

Android、iOS 的设置 → 诊断和反馈 → 反馈问题提供「崩溃日志」。
运行日志（每次启动一个文件、最多 20 份）在同页的「APP 运行数据」，
两套归档都在应用数据目录、都由用户主动分享；事件与字段见 [APP-LOGGING.md](APP-LOGGING.md)。
仅保存在应用私有目录，最多保留 10 个 ZIP；超过上限自动删除最旧的。
用户点击 ZIP 调用系统文件分享框，无后台自动上传、无需设备服务在线。
卸载应用会删除本机日志；仅升级应用不会清空。

## 采集入口

- JS：入口安装 ErrorUtils 全局处理器，同步保存堆栈后始终调用原处理器。不会吞掉崩溃。
- Android：Application 启动时接管未捕获 Java/Kotlin 异常，同步落 JSON，再执行原处理器。
  下次启动或进入反馈页整理成标准 ZIP。Android 11+ 额外读取 ApplicationExitInfo 的崩溃、原生崩溃及 ANR 退出摘要。
  **系统退出摘要不包含 NDK/Hermes 原生堆栈**；Android 10 及以下没有这项系统能力。
- iOS：AppDelegate 启动时注册 NSException 与 MetricKit 观察器。未捕获异常同步保存；
  MetricKit 的 crash/hang 诊断按事件保存并生成 ZIP，可能延迟送达，调试器下不保证采集。
  SIGKILL、用户强退及所有 OOM 不保证产生崩溃诊断。没有自行安装不安全的 POSIX 信号处理器。

每个 ZIP 包含 `report.json`，包括平台、采集时间、应用版本、系统版本和技术诊断。
JS 只保留堆栈帧，不保存异常正文；Java/Kotlin 不保存 message；NSException 不保存 reason/userInfo。
不主动采集对话、附件、认证信息、logcat、内存或网络请求正文。
系统诊断仍可能包含路径和技术标识，分享前请确认接收方。

## 平台边界

Android 用 FileProvider 分享 `application/zip`，只为本次文件授予临时读取权限。
iOS 用 UIActivityViewController 分享文件 URL，并设置 iPad popover 锚点。
鸿蒙不安装全局采集器，也不显示该节。

iOS 新增本地 Pod `MonkeyCrashLogs`；在 macOS 执行 `pod install` 更新工作区与 Podfile.lock 后构建。
Linux 环境不能编译、运行 iOS，不能用 Android 测试通过代替 iOS 验收。
定位还需要保存对应构建的 JS source map、R8 mapping、dSYM 和原生符号；本功能不负责符号化。

## 验收

1. 在专用测试安装中触发 JS／Java 异常，确认原错误行为保留；重启后反馈页出现可解压 ZIP。
2. 连续生成 12 份，确认仅保留最新 10 份；ZIP 的 `report.json` 可解析。
3. 分享到文件应用或聊天软件，确认对方能读到 ZIP，而非只有文件路径文字。
4. iOS 在脱离调试器的真机验证异常、MetricKit 送达及 iPhone／iPad 分享与取消；不要为测试崩溃破坏用户正在进行的会话。
