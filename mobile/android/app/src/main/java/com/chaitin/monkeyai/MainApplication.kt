package com.chaitin.monkeyai

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.facebook.react.modules.network.NetworkingModule
import com.facebook.react.modules.websocket.WebSocketModule

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // 导航栏图标明暗：RN 的 StatusBar 只管状态栏，导航栏要自己补
          add(SystemBarsPackage())
          // 系统文件选择、SHA-256 与分块上传：RN 没有选择器，字节也不该经 JS 中转
          add(FileTransferPackage())
          add(CrashLogsPackage())
          // 运行日志：实时落盘 + 生命周期/内存/网络/温控事件
          add(AppLogsPackage())
          add(AppUpdatePackage())
          // 触觉反馈：Vibration 只能控时长，系统的手感常量要原生拿
          add(HapticsPackage())
          // 设备信息：客户端上报要真实 ABI 与机型，RN 的 Platform 常量里都没有
          add(DeviceInfoPackage())
          add(HeaderBlurPackage())
          add(TitleContextMenuPackage())
          // 原生页面容器：页面转场交给系统，JS 只管内容
          add(NativePagePackage())
          // 扫码配对：CameraX + ML Kit 内置模型，界面由原生 dialog 绘制
          add(QrScannerPackage())
          // TLS 信任：产品 CA 只对本机服务端来源生效（见 TlsTrust.kt）
          add(TlsPackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    // 运行日志先起：后面的崩溃采集与 RN 初始化都可能产生要落盘的痕迹
    AppLogs.start(this)
    CrashLogs.start(this)
    installTlsTrust()
    loadReactNative(this)
  }

  /**
   * 把 TLS 判定挂到两条网络栈上。
   *
   * HTTP 基础 client 可能早于账号恢复而创建。不能把当时的空来源固定下来；
   * 每个请求从基础 client 派生 builder 时再应用当前来源，WebSocket 同理。
   */
  private fun installTlsTrust() {
    NetworkingModule.setCustomClientBuilder { builder ->
      TlsTrust.applyTo(builder, this)
    }
    WebSocketModule.setCustomClientBuilder { builder ->
      TlsTrust.applyTo(builder, this)
    }
  }
}
