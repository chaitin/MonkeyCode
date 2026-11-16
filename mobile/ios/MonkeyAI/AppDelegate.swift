import UIKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider
import MonkeyCrashLogs
import MonkeyAppLogs

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
  var window: UIWindow?

  var reactNativeDelegate: ReactNativeDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    // 运行日志先起：崩溃采集与 RN 初始化都可能产生要落盘的痕迹
    MonkeyAppLogs.start()
    MonkeyCrashLogs.start()
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

    window = UIWindow(frame: UIScreen.main.bounds)
    window?.backgroundColor = UIColor(white: 15.0 / 255.0, alpha: 1)

    factory.startReactNative(
      withModuleName: "MonkeyAI",
      in: window,
      initialProperties: [
        "appVersion": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
      ],
      launchOptions: launchOptions
    )

    return true
  }

  /**
   OAuth 回调：把 monkeyai-mobile://oauth/callback 转交给 RCTLinkingManager。

   只声明 CFBundleURLTypes 还不够——系统把 URL 交给应用后，要有人再递给 JS。
   缺这个方法时，冷启动的 getInitialURL 与运行中的 url 事件都拿不到回调，
   界面会一直停在「正在登录」。
   */
  func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    return RCTLinkingManager.application(app, open: url, options: options)
  }

  /**
   通用链接：把 https://work.baizhi.cloud/app-link/scan/... 转交给 RCTLinkingManager。

   Universal Link 走 continueUserActivity，和自定义 scheme 的 openURL 是两条路径。
   只声明 Associated Domains entitlement 而不转发时，App 不会被唤起，
   JS 的 getInitialURL / url 事件也都收不到。
   */
  func application(
    _ application: UIApplication,
    continue userActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    return RCTLinkingManager.application(
      application,
      continue: userActivity,
      restorationHandler: restorationHandler
    )
  }
}

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func customize(_ rootView: RCTRootView) {
    super.customize(rootView)
    rootView.backgroundColor = UIColor(white: 15.0 / 255.0, alpha: 1)
    // RN Fabric 的兼容根视图会在首帧挂载后自动移除 loadingView。
    // 这段时间继续显示同一张原生启动画面，不露出系统默认白底。
    rootView.loadingView = UIStoryboard(name: "MonkeySplashScreen", bundle: nil)
      .instantiateInitialViewController()?.view
  }

  override func sourceURL(for bridge: RCTBridge) -> URL? {
    self.bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
#else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}
