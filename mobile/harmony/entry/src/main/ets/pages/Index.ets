import {
  AnyJSBundleProvider,
  MetroJSBundleProvider,
  RNApp,
  RNOHErrorDialog,
  ResourceJSBundleProvider,
  RNOHCoreContext,
  RNOHContext,
  RNInstance
} from '@rnoh/react-native-openharmony';
import { getRNOHPackages } from '../PackageProvider';
import { NativeNavigation } from '../navigation/NativeNavigation';

@Entry
@Component
struct Index {
  @StorageLink('RNOHCoreContext') private rnohCoreContext: RNOHCoreContext | undefined = undefined
  @State private nativeNavigationContext: RNOHContext | undefined = undefined

  /**
   * 拦截系统返回键（手势侧滑 / 三键导航的返回）。
   *
   * **必须写在 @Entry 组件里**：ArkUI 的返回键处理顺序是
   *   页面 @Entry 的 onBackPress → UIAbility.onBackPressed → 系统默认（退出）
   * 只覆写 Ability 的 onBackPressed 时，事件在这一层就被 ArkUI 的默认路由
   * 逻辑消费掉了（单页面应用没有上一页 → 直接退出），表现就是
   * 「不管在哪按返回都退回桌面」。
   *
   * 返回 true = 页面自己处理，不交给默认路由；否则走默认逻辑。
   * 这里恒 true：退出与否由 JS 的 BackHandler 决定（App.tsx 的
   * createBackExitGuard 做「再按一次退出」）。
   *
   * 用 @StorageLink 拿到的 core context 直接派发，不必再 AppStorage.get：
   * 这个字段本来就是同一个对象，少一次取值也少一处可能拿到 undefined 的地方。
   */
  onBackPress(): boolean {
    this.rnohCoreContext?.dispatchBackPress();
    return true;
  }

  build() {
    Stack() {
      if (this.rnohCoreContext) {
        if (this.rnohCoreContext?.isDebugModeEnabled) {
          RNOHErrorDialog({ ctx: this.rnohCoreContext })
        }
        RNApp({
          rnInstanceConfig: {
            name: "MonkeyAiChat",
            createRNPackages: getRNOHPackages,
            // 图标字体：键名必须与 src/ui/IconGlyph.tsx 的 ICON_FONT_FAMILY 一致。
            // 字体只经 <Text> 生效（ArkUI 限制），IconGlyph 正是用 Text 渲染字形。
            fontResourceByFontFamily: {
              "MonkeyIcon": $rawfile('fonts/MonkeyIcon.ttf'),
            },
            enableDebugger: this.rnohCoreContext?.isDebugModeEnabled,
          },
          appKey: "MonkeyAiChat",
          onSetUp: (instance: RNInstance): void => {
            this.nativeNavigationContext = RNOHContext.fromCoreContext(this.rnohCoreContext, instance);
          },
          jsBundleProvider: this.rnohCoreContext?.isDebugModeEnabled ?
            new AnyJSBundleProvider([
              new MetroJSBundleProvider(),
              new ResourceJSBundleProvider(this.rnohCoreContext.uiAbilityContext.resourceManager, 'hermes_bundle.hbc'),
            ]) :
            /**
             * NOTE: The HBC format is recommended for Hermes in a production environment. HBC provides better performance and loading times.
             */
            new ResourceJSBundleProvider(this.rnohCoreContext.uiAbilityContext.resourceManager, 'hermes_bundle.hbc'),
        })
        if (this.nativeNavigationContext) {
          NativeNavigation({ ctx: this.nativeNavigationContext })
        }
      }
    }
    .height('100%')
    .width('100%')
    /*
      页面根节点必须铺到键盘下方。

      鸿蒙默认让页面避让键盘：键盘弹起时这里被整体压扁，RN 页面区跟着缩水。
      JS 侧又按键盘高度补了一次 padding，两层各让一次，输入卡片就被顶到
      屏幕中部、与键盘之间留出一大块空白（真机布局数据：页面区底 1458，
      键盘顶 1334，输入卡片底 700）。

      RNApp 自己声明了 expandSafeArea，但它是这一层的子节点，拦不住父级
      被压扁；所以必须声明在页面根节点上。铺满后由 JS 的 padding 精确让位，
      两边只让一次。
    */
    .expandSafeArea([SafeAreaType.KEYBOARD])
  }
}
