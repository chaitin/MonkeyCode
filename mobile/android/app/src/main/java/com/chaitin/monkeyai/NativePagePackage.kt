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
}

/** 独立 Fabric Surface，共用 Application 的 ReactHost。 */
class NativePageFragment : Fragment() {
  private var surface: ReactSurface? = null
  private var entering = false
  private val pageKey: String get() = requireArguments().getString("pageKey")!!
  private fun markReady() {
    if (!isAdded || view == null) return
    NativePageReadiness.ready.add(pageKey)
    val context = (requireActivity().application as ReactApplication).reactHost?.currentReactContext
    context?.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      ?.emit("MonkeyNativePageReady", pageKey)
  }
  override fun onCreateAnimation(transit: Int, enter: Boolean, nextAnim: Int): Animation? {
    if (!enter) return null
    if (nextAnim == 0) {
      view?.post { markReady() }
      return null
    }
    entering = true
    return AnimationUtils.loadAnimation(requireContext(), nextAnim).apply {
      setAnimationListener(object : Animation.AnimationListener {
        override fun onAnimationStart(animation: Animation?) {}
        override fun onAnimationRepeat(animation: Animation?) {}
        override fun onAnimationEnd(animation: Animation?) {
          entering = false
          view?.post { markReady() }
        }
      })
    }
  }
  override fun onResume() {
    super.onResume()
    view?.post { if (!entering) markReady() }
  }
  override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, state: Bundle?): View {
    NativePageReadiness.ready.remove(pageKey)
    // onResume 可能早于动画创建，先按事务意图锁住，不能提前发 ready。
    entering = requireArguments().getBoolean("animatedEntry", false)
    val host = (requireActivity().application as ReactApplication).reactHost!!
    val props = Bundle().apply { putString("pageKey", requireArguments().getString("pageKey")) }
    val created = host.createSurface(requireActivity(), "MonkeyNativePage", props)
    surface = created
    created.start()
    return FrameLayout(requireContext()).apply {
      layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
      addView(requireNotNull(created.view), FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    }
  }
  override fun onDestroyView() {
    NativePageReadiness.ready.remove(pageKey)
    surface?.stop()
    surface = null
    super.onDestroyView()
  }
}

class NativePageHost(private val reactContext: ThemedReactContext) : FrameLayout(reactContext) {
  private data class Page(val key: String, val name: String, val fragment: NativePageFragment)
  private val pages = mutableListOf<Page>()
  // generateViewId 从 1 起步，会与 Fabric 的 rootTag 命中同一 ID。
  private val container = FrameLayout(reactContext).apply { id = nextContainerId++ }
  private var pending: String? = null
  private var disposed = false
  companion object { private var nextContainerId = 0x00F00000 }
  init { addView(container, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)) }
  // Fabric 只管理宿主的 Yoga 布局，Fragment 添加的原生子树须由宿主明确测量。
  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    container.measure(MeasureSpec.makeMeasureSpec(right - left, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(bottom - top, MeasureSpec.EXACTLY))
    container.layout(0, 0, right - left, bottom - top)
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
    val tab = name in listOf("tasks", "projects", "settings") && current?.name in listOf("tasks", "projects", "settings")
    val transaction = manager.beginTransaction().setReorderingAllowed(true)
    if (!reset && !request.optBoolean("reduced")) {
      if (tab) transaction.setTransition(androidx.fragment.app.FragmentTransaction.TRANSIT_FRAGMENT_FADE)
      else if (returning) transaction.setCustomAnimations(R.anim.page_pop_enter, R.anim.page_pop_exit)
      else transaction.setCustomAnimations(R.anim.page_enter, R.anim.page_exit)
    }
    if (reset) {
      pages.forEach { transaction.remove(it.fragment) }
      pages.clear()
    } else if (returning) {
      while (pages.lastIndex > target) transaction.remove(pages.removeAt(pages.lastIndex).fragment)
      transaction.show(pages.last().fragment)
      transaction.commit()
      return
    } else current?.let { transaction.hide(it.fragment) }
    val fragment = NativePageFragment().apply {
      arguments = Bundle().apply {
        putString("pageKey", key)
        putBoolean("animatedEntry", !reset && !request.optBoolean("reduced") && !tab)
      }
    }
    pages.add(Page(key, name, fragment))
    transaction.add(container.id, fragment, "monkey-page-$key-${container.id}")
    transaction.commit()
  }
  fun dispose() {
    disposed = true
    val activity = reactContext.currentActivity as? FragmentActivity ?: return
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
    @ReactMethod
    fun addListener(name: String) {}
    @ReactMethod
    fun removeListeners(count: Double) {}
  })
  override fun createViewManagers(context: ReactApplicationContext) = listOf(NativePageManager())
}
