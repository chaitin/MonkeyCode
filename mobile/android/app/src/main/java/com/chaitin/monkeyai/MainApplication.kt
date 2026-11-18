package com.chaitin.monkeyai

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.facebook.react.modules.network.OkHttpClientProvider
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
   * 必须分两处：HTTP 走 OkHttpClientProvider 的共享 client，而 RN 的
   * WebSocketModule 自己 new 一个 Builder，不读前者。漏掉后者时 HTTPS 能连、
   * wss 握手失败，现象很像服务端拒绝。
   *
   * 两者的应用时机不同：factory 是惰性创建 client，customClientBuilder 是每次
   * 建连都回调，所以都能读到「当时」的 pin 状态——登录后设上来源，之后新建的
   * 连接自动生效，不必重启进程。
   */
  private fun installTlsTrust() {
    OkHttpClientProvider.setOkHttpClientFactory {
      val builder = OkHttpClientProvider.createClientBuilder()
      TlsTrust.applyTo(builder, this)
      builder.build()
    }
    WebSocketModule.setCustomClientBuilder { builder ->
      TlsTrust.applyTo(builder, this)
    }
  }
}
