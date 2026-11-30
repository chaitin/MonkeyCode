/**
 * [INPUT]: 读取 EntryAbility 选定的随包文档，调用 ArkWeb、窗口和隐私同意存储。
 * [OUTPUT]: 展示离线政策，接受后进入工作台，拒绝后退出当前 Ability。
 * [POS]: 两种鸿蒙桌面主窗口在首次启动时共用的原生页面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { webview } from '@kit.ArkWeb';
import hilog from '@ohos.hilog';
import { window } from '@kit.ArkUI';
import { ConfigurationConstant } from '@kit.AbilityKit';
import { acceptPrivacy } from '../util/Privacy';

const DOMAIN: number = 0x0A11;
const TAG: string = '[privacy]';
/** 拖动节流：moveWindowToAsync 会排队，按 30fps 采样避免积压 */
const DRAG_INTERVAL_MS: number = 33;

@Component
export struct PrivacyOverlay {
  @StorageLink('privacyAccepted') agreed: boolean = false;
  /**
   * 跟随系统深浅色。隐私页在 Electron 起来之前显示，用不了应用自己的主题状态，
   * 所以直接读 UIAbilityContext 的 configuration。
   */
  @State colorMode: ConfigurationConstant.ColorMode = ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT;
  // 文件名与按钮由同一套系统资源选定，首次展示不依赖 Electron 或网络。
  @StorageProp('privacyDocument') @Watch('reloadDocument') policyFile: string = 'privacy_en.html';
  private webReady: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();
  private dragLeft: number = 0;
  private dragTop: number = 0;
  private dragX: number = 0;
  private dragY: number = 0;
  private dragAt: number = 0;
  private dragging: boolean = false;

  private get dark(): boolean {
    return this.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
  }

  aboutToAppear(): void {
    const abilityContext = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.colorMode = abilityContext.config.colorMode ?? ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT;
    // 首次启动时把窗口居中放大一些，政策全文更好读；同意后主界面仍按 Electron 的尺寸显示
    this.resizeForReading();
  }

  private reloadDocument(): void {
    if (this.webReady) {
      this.controller.loadUrl($rawfile(this.policyFile));
    }
  }

  private resizeForReading(): void {
    window.getLastWindow(getContext(this) as common.UIAbilityContext).then((win: window.Window) => {
      const rect = win.getWindowProperties().windowRect;
      if (rect.width < 900) {
        win.resizeAsync(900, Math.min(760, rect.height)).catch((error: BusinessError) => {
          hilog.warn(DOMAIN, 'MonkeyAI', '%{public}s', `${TAG} 调整窗口失败：${error.code}`);
        });
      }
    }).catch(() => { /* 拿不到窗口就算了，用户仍能读到政策 */ });
  }

  /** ArkWeb 只显示政策正文，标题栏由 ArkUI 响应拖动。 */
  private beginDrag(): void {
    window.getLastWindow(getContext(this) as common.UIAbilityContext).then((win: window.Window) => {
      const rect = win.getWindowProperties().windowRect;
      this.dragLeft = rect.left;
      this.dragTop = rect.top;
      this.dragging = true;
    }).catch(() => {});
  }

  private moveDrag(offsetX: number, offsetY: number): void {
    const now = Date.now();
    if (now - this.dragAt < DRAG_INTERVAL_MS) return;
    this.dragAt = now;
    const x = Math.round(this.dragLeft + offsetX);
    const y = Math.round(this.dragTop + offsetY);
    if (x === this.dragX && y === this.dragY) return;
    this.dragX = x;
    this.dragY = y;
    window.getLastWindow(getContext(this) as common.UIAbilityContext).then((win: window.Window) => {
      win.moveWindowToAsync(x, y).catch(() => { /* 越界等失败忽略，下次手势再试 */ });
    }).catch(() => {});
  }

  private agree(): void {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    acceptPrivacy(context);
    // @StorageLink 写回 AppStorage，条件渲染随之切到主界面
    this.agreed = true;
  }

  /**
   * 不同意就退出。合规要求用户能明确拒绝；拒绝后不保留任何同意状态，
   * 下次启动仍会再次询问。terminateSelf 结束当前 UIAbility，
   * 此时 Electron 主进程还没起来，没有需要收尾的子进程。
   */
  private disagree(): void {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    hilog.warn(DOMAIN, 'MonkeyAI', '%{public}s', '[privacy] 用户拒绝隐私政策，退出应用');
    context.terminateSelf().catch((error: BusinessError) => {
      hilog.warn(DOMAIN, 'MonkeyAI', '%{public}s', `${TAG} 退出失败：${error.code} ${error.message}`);
    });
  }

  build() {
    Column() {
      // 标题条：拖动区 + 产品名
      Row() {
        Text($r('app.string.EntryAbility_label'))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.dark ? '#f2f2f2' : '#1a1a1a')
          .layoutWeight(1)
      }
      .width('100%')
      .height(37)
      .padding({ left: 16, right: 16 })
      .backgroundColor(this.dark ? '#1a1a1a' : '#fafafa')
      .gesture(
        PanGesture({ direction: PanDirection.Vertical | PanDirection.Horizontal, distance: 1 })
          .onActionStart(() => this.beginDrag())
          .onActionUpdate((event: GestureEvent) => {
            if (this.dragging) this.moveDrag(event.offsetX, event.offsetY);
          })
          .onActionEnd(() => { this.dragging = false; })
          .onActionCancel(() => { this.dragging = false; })
      )

      // 政策全文由 ArkWeb 渲染。用随包 rawfile 而不是在线地址：
      // 首次启动时还没有任何网络授权，也不该为了合规展示去依赖外网可达性。
      Web({ src: '', controller: this.controller })
        .onControllerAttached(() => {
          this.webReady = true;
          this.reloadDocument();
        })
        .width('100%')
        .layoutWeight(1)
        .onErrorReceive(() => {
          hilog.warn(DOMAIN, 'MonkeyAI', '%{public}s', `${TAG} 政策页加载失败`);
        })

      Row({ space: 12 }) {
        Text($r('app.string.privacy_hint'))
          .fontSize(12)
          .fontColor(this.dark ? '#a8a8a8' : '#666666')
          .layoutWeight(1)
        Button($r('app.string.privacy_disagree'))
          .fontSize(14)
          .height(36)
          .padding({ left: 20, right: 20 })
          .backgroundColor(this.dark ? '#2e2e2e' : '#e6e6e6')
          .fontColor(this.dark ? '#f2f2f2' : '#1a1a1a')
          .onClick(() => this.disagree())
        Button($r('app.string.privacy_agree'))
          .fontSize(14)
          .height(36)
          .padding({ left: 20, right: 20 })
          .onClick(() => this.agree())
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 12 })
      .backgroundColor(this.dark ? '#1a1a1a' : '#fafafa')
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.dark ? '#121212' : '#ffffff')
  }
}
