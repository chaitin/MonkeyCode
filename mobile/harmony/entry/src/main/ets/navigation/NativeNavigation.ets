import { RNOHContext, RNSurface } from '@rnoh/react-native-openharmony';
import { NativeNavigationBridge, NativePageRequest } from './NativeNavigationBridge';

@Component
export struct NativeNavigation {
  @Require ctx!: RNOHContext;
  private paths: NavPathStack = new NavPathStack();
  @State private root: NativePageRequest | undefined = undefined;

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
          Column() { this.page(param) }.height('92%').width('100%')
            .backgroundColor(param.background).borderRadius({ topLeft: 18, topRight: 18 }).clip(true)
        }.width('100%').height('100%').backgroundColor('#55000000')
      } else {
        this.page(param)
      }
    }
    .hideTitleBar(true)
    .backgroundColor(param.name === 'sheet' ? '#00000000' : param.background)
    .mode(param.name === 'sheet' ? NavDestinationMode.DIALOG : NavDestinationMode.STANDARD)
    // onShown 是 NavDestination 入场完成后的生命周期，不用定时器猜动画时长。
    .onShown(() => this.ready(param))
    .onDisAppear(() => { NativeNavigationBridge.ready.delete(param.key); })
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
    /*
      必须和 RNApp 的根节点一样铺到键盘下方。

      RNApp 自己声明了 expandSafeArea([KEYBOARD])，但这一层是它的兄弟节点：
      不声明时键盘弹起会把这里整体压扁，JS 再按键盘高度补一次 padding，
      内容就被抬了两遍，输入框与键盘之间空出一大块。
      让原生层铺满、由 JS 的 padding 统一让位，两边只让一次。
    */
    .expandSafeArea([SafeAreaType.KEYBOARD])
  }
}
