package com.chaitin.monkeyai

import android.graphics.Color
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.view.animation.Animation
import android.view.animation.AnimationUtils
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import com.facebook.react.ReactApplication
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Promise
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.interfaces.fabric.ReactSurface
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.annotations.ReactProp
import org.json.JSONObject

private object NativePageReadiness {
  val ready = java.util.Collections.synchronizedSet(mutableSetOf<String>())
  /*
    首帧回执：新页面是独立 Surface，挂载与首帧比 280ms 的转场慢得多。
    没有这个信号就开滑，用户看到的是「空白页先滑进来、内容随后突然出现」。
  */
  private val painted = java.util.Collections.synchronizedSet(mutableSetOf<String>())
  private val waiters =
    java.util.concurrent.ConcurrentHashMap<String, MutableList<() -> Unit>>()
  fun markPainted(key: String) {
    painted.add(key)
    waiters.remove(key)?.forEach { it() }
  }
  fun awaitPainted(key: String, action: () -> Unit) {
    if (painted.contains(key)) action()
    else waiters.getOrPut(key) { mutableListOf() }.add(action)
  }
  fun forget(key: String) {
    painted.remove(key)
    waiters.remove(key)
    ready.remove(key)
  }
}

/** 首帧迟迟不来（Surface 启动失败）时也要放行，不能让页面永远透明。 */
private const val PAINT_FALLBACK_MS = 90L
/** 内容淡入时长：短到不会拖慢感受，长到盖住首帧的突然出现。 */
private const val REVEAL_MS = 120L

/** 独立 Fabric Surface，共用 Application 的 ReactHost。 */
class NativePageFragment : Fragment() {
  private var surface: ReactSurface? = null
  private var entering = false
  /** 内容层：Surface 画出首帧前保持透明，避免「空白页先滑进来」。 */
  private var contentView: View? = null
  private val pageKey: String get() = requireArguments().getString("pageKey")!!
  private fun markReady() {
    if (!isAdded || view == null) return
    NativePageReadiness.ready.add(pageKey)
    val context = (requireActivity().application as ReactApplication).reactHost?.currentReactContext
    context?.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      ?.emit("MonkeyNativePageReady", pageKey)
  }
  override fun onCreateAnimation(transit: Int, enter: Boolean, nextAnim: Int): Animation? {
    /*
      进退场都要放行动画。

      之前这里写的是 `if (!enter) return null` —— 只想在入场结束时发 ready，
      结果把退场动画也一起取消了：返回时 Fragment 立即被移除，
      surface.stop() 与视图销毁全挤在同一帧，实测冻结 436ms 后一帧跳完
      （录屏逐帧：关闭前 436ms 无新帧）。
    */
    if (nextAnim == 0) {
      if (enter) view?.post { markReady() }
      return null
    }
    if (enter) entering = true
    /*
      转场期间把整页缓存成硬件层：独立 Surface 是一整棵 RN 视图树，
      逐帧重录绘制指令会挤占 UI 线程；缓存后只做矩阵变换。
      动画一结束就释放，不把整屏离屏缓冲留在常驻页面上。
    */
    val animatedView = view
    animatedView?.setLayerType(View.LAYER_TYPE_HARDWARE, null)
    return AnimationUtils.loadAnimation(requireContext(), nextAnim).apply {
      setAnimationListener(object : Animation.AnimationListener {
        override fun onAnimationStart(animation: Animation?) {}
        override fun onAnimationRepeat(animation: Animation?) {}
        override fun onAnimationEnd(animation: Animation?) {
          animatedView?.setLayerType(View.LAYER_TYPE_NONE, null)
          if (!enter) return
          entering = false
          view?.post { markReady() }
        }
      })
    }
  }
  override fun onResume() {
    super.onResume()
    view?.let { androidx.core.view.ViewCompat.requestApplyInsets(it) }
    view?.post { if (!entering) markReady() }
  }

  /**
   * 内容淡入，不推迟滑动。
   *
   * 转场在 commit 当帧就开始（用户不会觉得点了没反应），但独立 Surface 的首帧
   * 往往晚 100ms 左右；这段时间内容层保持透明，画出首帧后再淡入，
   * 于是既没有「点了半天不动」，也没有「空白页滑进来再突然出现」。
   */
  private fun revealContent() {
    val target = contentView ?: return
    if (target.alpha >= 1f) return
    target.animate().cancel()
    /*
      淡入会改变整块 Surface 的 alpha；给它也加硬件层，避免 120ms 里
      反复重录整棵 RN 树。Fragment 根上的转场层与此互不替代。
    */
    target.setLayerType(View.LAYER_TYPE_HARDWARE, null)
    target.animate().alpha(1f).setDuration(REVEAL_MS)
      .withEndAction { target.setLayerType(View.LAYER_TYPE_NONE, null) }
      .start()
  }

  /** 回到前台时立刻可见：不能继承上一次退场时的透明或位移。 */
  fun showInstantly() {
    contentView?.let {
      it.animate().cancel()
      it.setLayerType(View.LAYER_TYPE_NONE, null)
      it.alpha = 1f
    }
    view?.let {
      it.alpha = 1f
      it.translationX = 0f
      it.clearAnimation()
      it.setLayerType(View.LAYER_TYPE_NONE, null)
    }
  }

  override fun onHiddenChanged(hidden: Boolean) {
    super.onHiddenChanged(hidden)
    if (hidden) view?.findFocus()?.clearFocus()
    else view?.let { androidx.core.view.ViewCompat.requestApplyInsets(it) }
  }
  override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, state: Bundle?): View {
    NativePageReadiness.forget(pageKey)
    // onResume 可能早于动画创建，先按事务意图锁住，不能提前发 ready。
    entering = requireArguments().getBoolean("animatedEntry", false)
    val host = (requireActivity().application as ReactApplication).reactHost!!
    val props = Bundle().apply { putString("pageKey", requireArguments().getString("pageKey")) }
    val created = host.createSurface(requireActivity(), "MonkeyNativePage", props)
    surface = created
    created.start()
    val surfaceView = requireNotNull(created.view)
    /*
      弹层与整页共用同一个 Surface，但内容不同：
      - 整页：Surface 铺满。
      - 弹层：Surface 也铺满，只是**内容透明**——面板本身（圆角、底色、
        内容高度）由 RN 画在底部（见 src/ui/NativePage.tsx）。

      为什么不在这里画面板：面板要「内容多高就多高，最多 60% 屏高」，
      而这只有让 Yoga 在「有界的整屏」里量一次才知道；原生把 Surface 直接
      定成 92% 高时，RN 拿到的根高度就是死的，量不出内容高度。

      遮罩仍留在宿主里（NativePageHost.scrim）：它是独立一层，
      能单独淡入淡出，不会跟着面板一起滑动。
    */
    // 整页内容自己让出导航区，弹层不自行让位，仍按整段键盘处理。
    val isSheet = requireArguments().getBoolean("sheet", false)
    return NativePageContainer(
      requireActivity(),
      reserveNavigationInset = !isSheet,
    ).apply {
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
      )
      // 弹层的整块 Surface 必须透明，否则面板下面的圆角外会是一条实色底
      setBackgroundColor(Color.TRANSPARENT)
      addView(surfaceView, FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT,
      ))
      /*
        内容层先透明：页面底色由宿主背景承担，滑进来的是一块正常底色的页面，
        内容在首帧到达后才淡入。
      */
      surfaceView.alpha = 0f
      contentView = surfaceView
    }
  }
  override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
    super.onViewCreated(view, savedInstanceState)
    // 首帧兜底：JS 回执没到（Surface 启动异常）也不能让内容一直不可见。
    view.postDelayed({ revealContent() }, PAINT_FALLBACK_MS)
    NativePageReadiness.awaitPainted(pageKey) {
      view.post { revealContent() }
    }
  }
  override fun onDestroyView() {
    NativePageReadiness.forget(pageKey)
    // 动画被中途打断时 onAnimationEnd 可能不会到，硬件层不能留给已销毁的视图。
    contentView?.setLayerType(View.LAYER_TYPE_NONE, null)
    view?.setLayerType(View.LAYER_TYPE_NONE, null)
    surface?.stop()
    surface = null
    super.onDestroyView()
  }
}

class NativePageHost(private val reactContext: ThemedReactContext) : FrameLayout(reactContext) {
  private data class Page(val key: String, val name: String, val fragment: NativePageFragment)
  private val pages = mutableListOf<Page>()
  // generateViewId 从 1 起步，会与 Fabric 的 rootTag 命中同一 ID。
  private val pageContainer = FrameLayout(reactContext).apply { id = nextContainerId++ }
  private val sheetContainer = FrameLayout(reactContext).apply { id = nextContainerId++ }
  // A window-level sibling stays outside conversation transforms, blur and opacity.
  private val sheetOverlay = FrameLayout(reactContext)
  /*
    弹层遮罩：夹在「页面层」和「弹层容器」之间。

    不能用「先 addView 再 commit」来赌层级顺序——Fragment 的视图是异步挂到
    容器里的，顺序一旦反过来，遮罩就跑到面板上面，整个弹层被压暗。
    分两个容器之后，遮罩天然位于页面之上、面板之下。

    必须吃点击：否则点遮罩会穿到下面那一页的列表上。

    点遮罩一律通知 JS（MonkeyNativeSheetDismiss）；JS 侧按弹层种类决定是否真关：
    模型与设备弹层关掉，授权类不关——被误触关掉会把登录流程卡住。
  */
  /** 点击遮罩时通知 JS，由 JS 决定是否关闭。 */
  private val scrim = object : View(reactContext) {
    override fun onTouchEvent(event: android.view.MotionEvent): Boolean {
      if (event.actionMasked == android.view.MotionEvent.ACTION_UP) {
        reactContext.reactApplicationContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("MonkeyNativeSheetDismiss", Unit)
      }
      return true
    }
  }.apply {
    setBackgroundColor(0x99000000.toInt())
    alpha = 0f
    visibility = View.GONE
    isClickable = true
  }
  private var pending: String? = null
  private var disposed = false
  companion object { private var nextContainerId = 0x00F00000 }
  init {
    addView(pageContainer, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    sheetOverlay.addView(scrim, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    sheetOverlay.addView(sheetContainer, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }


  /** 遮罩淡入；面板自己是滑入的，两者分开跑才不会被一起拖走。 */
  private fun showScrim() {
    scrim.visibility = View.VISIBLE
    scrim.animate().cancel()
    scrim.animate().alpha(1f).setDuration(200).start()
  }

  private fun hideScrim() {
    scrim.animate().cancel()
    scrim.animate().alpha(0f).setDuration(180).withEndAction {
      if (scrim.alpha == 0f) scrim.visibility = View.GONE
    }.start()
  }
  // Fabric 只管理宿主的 Yoga 布局，Fragment 添加的原生子树须由宿主明确测量。
  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    val w = right - left
    val h = bottom - top
    pageContainer.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
    pageContainer.layout(0, 0, w, h)
  }
  private fun attachSheetOverlay(activity: FragmentActivity) {
    val decor = activity.window.decorView as ViewGroup
    if (sheetOverlay.parent === decor) return
    (sheetOverlay.parent as? ViewGroup)?.removeView(sheetOverlay)
    decor.addView(sheetOverlay, ViewGroup.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    androidx.core.view.ViewCompat.requestApplyInsets(sheetOverlay)
  }
  override fun requestLayout() {
    super.requestLayout()
    post {
      if (width > 0 && height > 0) {
        measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
        layout(left, top, right, bottom)
      }
    }
  }
  fun request(value: String) { pending = value; post { reconcile() } }
  override fun onAttachedToWindow() { super.onAttachedToWindow(); post { reconcile() } }
  private fun reconcile() {
    if (!isAttachedToWindow || disposed) return
    val raw = pending ?: return
    val activity = reactContext.currentActivity as? FragmentActivity ?: return
    attachSheetOverlay(activity)
    val manager = activity.supportFragmentManager
    if (manager.isStateSaved) { postDelayed({ reconcile() }, 100); return }
    pending = null
    val request = JSONObject(raw)
    val key = request.getString("key")
    val name = request.getString("name")
    val current = pages.lastOrNull()
    if (current?.key == key) return
    val target = pages.indexOfLast { it.key == key }
    val reset = current == null || current.name == "boot" || request.optBoolean("reset")
    val returning = !reset && target >= 0
    val isSheet = name == "sheet"
    val replacingSheet = isSheet && current?.name == "sheet"
    val closingSheet = returning && pages.lastOrNull()?.name == "sheet"
    // 设置已是二级页面，与 JS ROUTE_DEPTH 保持一致，不能再按 tab 淡入。
    val tab = name in listOf("tasks", "projects") && current?.name in listOf("tasks", "projects")
    val fragmentWillAnimate = !reset && !request.optBoolean("reduced") && !tab && !isSheet
    val transaction = manager.beginTransaction().setReorderingAllowed(true)
    if (!reset && !replacingSheet && !request.optBoolean("reduced")) {
      when {
        // 弹层与它的退场都用纵向滑动：直接复用整页的左右位移会变成「又一个新页面」
        closingSheet || isSheet ->
          transaction.setCustomAnimations(R.anim.sheet_enter, R.anim.sheet_exit)
        tab -> transaction.setTransition(androidx.fragment.app.FragmentTransaction.TRANSIT_FRAGMENT_FADE)
        returning -> transaction.setCustomAnimations(R.anim.page_pop_enter, R.anim.page_pop_exit)
        else -> transaction.setCustomAnimations(R.anim.page_enter, R.anim.page_exit)
      }
    }
    if (reset) {
      pages.forEach { transaction.remove(it.fragment) }
      pages.clear()
      hideScrim()
    } else if (returning) {
      while (pages.lastIndex > target) transaction.remove(pages.removeAt(pages.lastIndex).fragment)
      val shown = pages.last().fragment
      // 之前退场时可能被视差平移过，回到前台要复位。
      shown.showInstantly()
      transaction.show(shown)
      if (closingSheet) hideScrim()
      transaction.commit()
      return
    } else if (replacingSheet) {
      // 同一遮罩只承载一个弹层：移除旧 Surface，再在同一事务中挂载新面板。
      transaction.remove(pages.removeAt(pages.lastIndex).fragment)
    } else if (!isSheet) {
      /*
        弹层不隐藏底下的页面：它要透过遮罩看得见。
        整页才隐藏，避免退场期间两页同时响应点击。
      */
      current?.let { transaction.hide(it.fragment) }
    }
    val fragment = NativePageFragment().apply {
      arguments = Bundle().apply {
        putString("pageKey", key)
        putBoolean("animatedEntry", fragmentWillAnimate)
        putBoolean("sheet", isSheet)
        request.optString("background").takeIf { it.isNotEmpty() }?.let { putString("background", it) }
      }
    }
    pages.add(Page(key, name, fragment))
    transaction.add(if (isSheet) sheetContainer.id else pageContainer.id, fragment, "monkey-page-$key-${if (isSheet) sheetContainer.id else pageContainer.id}")
    transaction.commit()
    /*
      弹层的遮罩在面板退场时才隐藏。这次提交曾把这一行换成调试日志，
      结果模型／设备弹层直接压在正文上，看起来像没有遮罩。
    */
    if (isSheet) showScrim()
  }
  fun dispose() {
    disposed = true
    scrim.animate().cancel()
    (sheetOverlay.parent as? ViewGroup)?.removeView(sheetOverlay)
    val activity = reactContext.currentActivity as? FragmentActivity ?: return
    if (activity.supportFragmentManager.isDestroyed) return
    val transaction = activity.supportFragmentManager.beginTransaction()
    pages.forEach { transaction.remove(it.fragment) }
    pages.clear()
    transaction.commitAllowingStateLoss()
  }
}

class NativePageManager : SimpleViewManager<NativePageHost>() {
  override fun getName() = "MonkeyPageHost"
  override fun createViewInstance(context: ThemedReactContext) = NativePageHost(context)
  @ReactProp(name = "request")
  fun setRequest(view: NativePageHost, value: String?) { if (value != null) view.request(value) }
  @ReactProp(name = "background")
  fun setBackground(view: NativePageHost, value: String?) { if (value != null) view.setBackgroundColor(Color.parseColor(value)) }
  override fun onDropViewInstance(view: NativePageHost) { view.dispose(); super.onDropViewInstance(view) }
}
class NativePagePackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(object : ReactContextBaseJavaModule(context) {
    override fun getName() = "NativePageTrial"
    override fun getConstants(): Map<String, Any> = mapOf("enabled" to BuildConfig.NATIVE_PAGE_TRIAL)
    @ReactMethod
    fun isPageReady(key: String, promise: Promise) { promise.resolve(NativePageReadiness.ready.contains(key)) }
    /** 页面 Surface 已画出首帧：放行等待中的入场动画。 */
    @ReactMethod
    fun pagePainted(key: String) { NativePageReadiness.markPainted(key) }
    @ReactMethod
    fun addListener(name: String) {}
    @ReactMethod
    fun removeListeners(count: Double) {}
  })
  override fun createViewManagers(context: ReactApplicationContext) = listOf(NativePageManager())
}
