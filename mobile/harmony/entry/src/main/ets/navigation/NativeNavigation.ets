import { RNOHContext, RNSurface } from '@rnoh/react-native-openharmony';
import { NativeNavigationBridge, NativePageRequest } from './NativeNavigationBridge';

/** 弹层遮罩色，以及遮罩淡入淡出 / 面板退场下滑的共用时长。 */
const SHEET_MASK_COLOR = '#55000000';
const SHEET_MASK_DURATION = 260;
/**
 * 退场时 Surface 下移的距离。
 *
 * Surface 自身铺满整屏且背景透明，只有底部的面板可见，所以把整块往下推
 * 在视觉上就是「面板滑出屏幕」。取一个大于任何手机屏高的值即可，
 * 不用精确等于面板高度——多出来的部分本来就在屏幕外。
 */
const SHEET_EXIT_OFFSET = 1000;

@Component
export struct NativeNavigation {
  @Require ctx!: RNOHContext;
  private paths: NavPathStack = new NavPathStack();
  @State private root: NativePageRequest | undefined = undefined;
  /**
   * 弹层遮罩的透明度。
   *
   * 遮罩是铺满整屏的独立一层，只做 0→1 淡入，不跟着面板位移。
   * 以前遮罩是 destination 容器的背景色，系统入场动画会把整个容器一起
   * 从底部推上来，看起来就是「遮罩跟着 sheet 一起弹起」；面板还要等
   * RN Surface 挂载后才有内容，于是再闪现一次。
   */
  @State private sheetMaskOpacity: number = 0;
  /**
   * 退场时给 Surface 施加的下滑位移。
   *
   * 入场由 JS 的 SheetPanel 自己上弹（它知道面板精确高度），退场时 React
   * 已经卸载内容、播不了退场动画，所以在原生侧把整块 Surface 下移。
   * 不这么做就是「遮罩淡出完，面板瞬间消失」。
   */
  @State private sheetSurfaceOffset: number = 0;

  aboutToAppear(): void {
    NativeNavigationBridge.onNavigate = (request: NativePageRequest): void => this.navigate(request);
    if (NativeNavigationBridge.pending) this.navigate(NativeNavigationBridge.pending);
  }
  aboutToDisappear(): void {
    NativeNavigationBridge.onNavigate = undefined;
    NativeNavigationBridge.ready.clear();
  }
  private ready(request: NativePageRequest): void {
    NativeNavigationBridge.ready.add(request.key);
    this.ctx.rnInstance.emitDeviceEvent('MonkeyNativePageReady', request.key);
  }
  private navigate(request: NativePageRequest): void {
    if (request.name === 'boot') return;
    const animated = !request.reduced;
    if (!this.root || request.reset) {
      this.paths.clear(false);
      this.root = request;
      return;
    }
    const names = this.paths.getAllPathName();
    const index = names.lastIndexOf(request.key);
    if (index >= 0) {
      if (index !== names.length - 1) this.paths.popToIndex(index, animated);
      return;
    }
    /*
      返回根 tab 时栈顶要播放退场动画。

      根页面在 navBar 里，不在 NavPathStack 中，所以它的 key 查不到；
      之前把这种情况当成「换 tab」用 clear(false) 直接替换，
      表现为进入有滑入、返回却是硬切。栈里有二级页时一律按返回处理。
    */
    const isTab = ['tasks', 'settings', 'projects'].includes(request.name);
    if (isTab) {
      const sameRoot = this.root.key === request.key;
      if (this.paths.size() > 0) this.paths.clear(animated);
      if (!sameRoot) this.root = request;
      return;
    }
    NativeNavigationBridge.ready.delete(request.key);
    this.paths.pushPath({ name: request.key, param: request }, animated);
  }

  @Builder
  private page(request: NativePageRequest) {
    RNSurface({ ctx: this.ctx, surfaceConfig: { appKey: 'MonkeyNativePage', initialProps: { pageKey: request.key } } })
      .width('100%').height('100%')
  }
  @Builder
  private destination(name: string, param: NativePageRequest) {
    NavDestination() {
      if (param.name === 'sheet') {
        Stack({ alignContent: Alignment.Bottom }) {
          /*
            遮罩单独成层：铺满整屏、不接受触摸（触摸仍由 JS 侧的空白区处理），
            只改 opacity，所以它淡入而不位移。
          */
          Column()
            .width('100%')
            .height('100%')
            .backgroundColor(SHEET_MASK_COLOR)
            .opacity(this.sheetMaskOpacity)
            .hitTestBehavior(HitTestMode.None)
          // Surface 铺满且保持透明；面板高度、底色、圆角由 JS SheetPanel 管理。
          // 退场下滑也作用在这一层：位移它等于位移可见的面板。
          Column() { this.page(param) }
            .height('100%')
            .width('100%')
            .translate({ y: this.sheetSurfaceOffset })
        }.width('100%').height('100%').backgroundColor('#00000000')
      } else {
        this.page(param)
      }
    }
    .hideTitleBar(true)
    .backgroundColor(param.name === 'sheet' ? '#00000000' : param.background)
    .mode(param.name === 'sheet' ? NavDestinationMode.DIALOG : NavDestinationMode.STANDARD)
    /*
      弹层不用系统默认的整页位移：
      - 入场：遮罩淡入，面板由 RN 侧 SheetPanel 自己上弹（它知道精确高度）。
      - 退场：遮罩淡出 + Surface 下移，两条一起播，不会出现「背景淡完面板闪没」。
      其它页面返回 undefined，沿用系统动画。
    */
    .customTransition((operation, isEnter) => {
      if (param.name !== 'sheet') return undefined
      if (isEnter) {
        // 入场前先归零（非动画）：上弹交给 JS，Surface 本身不应该位移。
        this.sheetSurfaceOffset = 0
      }
      const duration = param.reduced ? 0 : SHEET_MASK_DURATION
      return [{
        duration: duration,
        curve: Curve.EaseOut,
        event: () => {
          animateTo({ duration: duration, curve: Curve.EaseOut }, () => {
            this.sheetMaskOpacity = isEnter ? 1 : 0
            if (!isEnter) this.sheetSurfaceOffset = SHEET_EXIT_OFFSET
          })
        },
      }] as NavDestinationTransition[]
    })
    // onShown 是 NavDestination 入场完成后的生命周期，不用定时器猜动画时长。
    .onShown(() => this.ready(param))
    .onDisAppear(() => {
      NativeNavigationBridge.ready.delete(param.key);
      this.sheetMaskOpacity = 0
    })
    .onBackPressed(() => { this.ctx.dispatchBackPress(); return true; })
  }
  build() {
    Navigation(this.paths) {
      if (this.root) {
        ForEach([this.root], (request: NativePageRequest) => {
          Column() { this.page(request) }.height('100%').width('100%')
        }, (request: NativePageRequest) => request.key)
      }
    }
    .hideTitleBar(true).hideNavBar(false).navBarWidth('100%')
    .mode(NavigationMode.Stack)
    .navDestination(this.destination)
    .visibility(this.root ? Visibility.Visible : Visibility.Hidden)
    .width('100%').height('100%')
  }
}
