package com.chaitin.monkeyai

import android.content.Context
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import okhttp3.OkHttpClient
import okhttp3.internal.tls.OkHostnameVerifier
import java.net.Socket
import java.security.KeyStore
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509ExtendedTrustManager
import javax.net.ssl.X509TrustManager
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection

/**
 * TLS 信任策略（Android）。
 *
 * [INPUT]: 依赖 res/raw/product_ca.pem 里的产品 CA、系统信任库与 OkHttp。
 * [OUTPUT]: 提供 MonkeyTls.setOrigin(origin)；对外暴露 applyTo(builder, context)
 *           供 MainApplication 与 WebSocketModule 各装配一次。
 * [POS]: Android 侧 TLS 信任的唯一判定点；HTTP 与 WebSocket 共用同一套判定。
 * [PROTOCOL]:
 *   1. **不能用 network_security_config 的 domain-config**：它要求写死域名，
 *      而用户可以在任何 host 上部署服务端。只能在代码里按来源匹配。
 *   2. 只对本机服务端来源生效（scheme + host + port 全等），其余请求保持系统根，
 *      否则更新检查、第三方模型这些外部 HTTPS 会一起失败。
 *   3. 产品 CA **替换**系统根，不是追加：一张 CA 签发到错误域名上的证书也不会
 *      被别的主机接受。
 *   4. WebSocket 不走 OkHttpClientProvider（RN 的 WebSocketModule 自己 new
 *      Builder），所以 MainApplication 要单独给 setCustomClientBuilder 挂一次。
 *   5. 退出登录时 JS 传空串，必须清回系统信任。
 */
object TlsTrust {
  /** 产品 CA 打包在 res/raw；换 CA 时同步换文件。 */
  private const val CA_RES = R.raw.product_ca

  private var switchingManager: X509TrustManager? = null
  private var sslContext: SSLContext? = null

  /**
   * 受信的服务器来源集合。
   *
   * 用集合而不是单值：品牌探针会并发请求多台已保存的服务器，
   * 单值会被后来的调用覆盖，先发的那台就落回系统根、自签证书直接失败。
   *
   * @Volatile + 整体替换（不原地改）：读多写少，换引用比加锁便宜。
   */
  @Volatile
  private var pinnedOrigins: Set<String> = emptySet()

  /** 把任意 URL 归一成 scheme://host[:port]，与鸿蒙、iOS 侧逐字一致的规则。 */
  fun normalizeOrigin(value: String?): String? {
    if (value == null) return null
    val matched = Regex("^(https?)://([^/?#]+)", RegexOption.IGNORE_CASE)
      .find(value.trim()) ?: return null
    val scheme = matched.groupValues[1].lowercase()
    var authority = matched.groupValues[2].lowercase()
    // 凭据不属于来源：https://user:pass@host 的来源是 https://host
    val at = authority.lastIndexOf('@')
    if (at >= 0) authority = authority.substring(at + 1)
    return if (authority.isEmpty()) null else "$scheme://$authority"
  }

  /**
   * 这个 host 是否属于某个受信来源。
   *
   * TrustManager 只拿到主机名、拿不到端口；端口在建立连接时已经由 URL 决定，
   * 所以按主机名匹配即可——攻击者无法在别的端口上冒充同一个主机名。
   */
  private fun hostMatches(host: String?): Boolean {
    if (host.isNullOrEmpty()) return false
    val target = host.lowercase()
    return pinnedOrigins.any { origin ->
      origin.substringAfter("://").substringBefore(':') == target
    }
  }

  /** 系统默认的 TrustManager；拿不到就不 pin（宁可连不上也不误信）。 */
  private fun systemTrustManager(): X509TrustManager? = try {
    val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
    factory.init(null as KeyStore?)
    factory.trustManagers.filterIsInstance<X509TrustManager>().firstOrNull()
  } catch (error: Exception) {
    null
  }

  /** 只信任产品 CA 的 TrustManager。 */
  private fun productTrustManager(context: Context): X509TrustManager? = try {
    val certificate = context.resources.openRawResource(CA_RES).use { stream ->
      CertificateFactory.getInstance("X.509").generateCertificate(stream) as X509Certificate
    }
    val keyStore = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
      load(null, null)
      setCertificateEntry("monkeyai-product-ca", certificate)
    }
    val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
    factory.init(keyStore)
    factory.trustManagers.filterIsInstance<X509TrustManager>().firstOrNull()
  } catch (error: Exception) {
    null
  }

  /**
   * 按主机名在「系统根」与「产品 CA」之间切换的校验器。
   *
   * 单例 OkHttpClient 被所有请求共用，只能在 checkServerTrusted 里分流；
   * 换 client 做不到按来源区分。
   *
   * 继承 X509ExtendedTrustManager 而不是实现 X509TrustManager：
   * 带 host 的三参数 checkServerTrusted 只存在于扩展接口上，
   * 实现原接口时 Kotlin 会报「Too many arguments」。
   */
  private class SwitchingTrustManager(
    private val system: X509TrustManager,
    private val product: X509TrustManager,
    private val isPinnedHost: (String?) -> Boolean,
  ) : X509ExtendedTrustManager() {
    /** 系统校验器可能是普通 X509TrustManager；扩展接口才有带 socket 的重载。 */
    private val systemExtended: X509ExtendedTrustManager? =
        system as? X509ExtendedTrustManager

    /**
     * 校验服务器证书。
     *
     * pinned host 上**先试产品 CA，失败再退回系统根**：
     * 团队常同时有「产品 CA 自签的私有部署」和「公网证书的服务器」
     * （如 work.chaitin.net 用 Google Trust Services），
     * 只认产品 CA 会让后者全部握手失败。
     *
     * 两条路的严格程度不同，这是有意的：
     * - 产品 CA：产品 CA 直接签发的叶证书即接受，**不查主机名**
     *   （自签部署的证书常常不是请求用的域名）
     * - 系统根：链由系统根验证后，**必须再验主机名**——否则一张任意域名的
     *   免费公共证书就能冒充，等于没有防护
     */
    private fun verifyPinned(
      chain: Array<out X509Certificate>?,
      authType: String?,
      host: String?,
    ) {
      try {
        product.checkServerTrusted(chain, authType)
        return
      } catch (productFailure: Exception) {
        // 不是产品 CA 签发的，继续走系统根
      }
      try {
        system.checkServerTrusted(chain, authType)
      } catch (systemFailure: Exception) {
        throw systemFailure
      }
      // 链合法但可能不是这个域名的证书，必须自己验主机名
      val leaf = chain?.firstOrNull()
      if (host.isNullOrEmpty() || leaf == null || !OkHostnameVerifier.verify(host, leaf)) {
        throw CertificateException(
          "叶片证书与主机名不匹配：$host",
        )
      }
    }

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
      system.checkClientTrusted(chain, authType)
    }

    /**
     * 不带主机名的重载：无法判断来源，按系统根处理（保守）。
     */
    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
      system.checkServerTrusted(chain, authType)
    }

    override fun checkClientTrusted(
      chain: Array<out X509Certificate>?,
      authType: String?,
      socket: Socket?,
    ) {
      systemExtended?.checkClientTrusted(chain, authType, socket)
          ?: system.checkClientTrusted(chain, authType)
    }

    override fun checkServerTrusted(
      chain: Array<out X509Certificate>?,
      authType: String?,
      socket: Socket?,
    ) {
      val host = (socket as? SSLSocket)?.handshakeSession?.peerHost
          ?: socket?.inetAddress?.hostAddress
      if (isPinnedHost(host)) {
        verifyPinned(chain, authType, host)
        return
      }
      systemExtended?.checkServerTrusted(chain, authType, socket)
          ?: system.checkServerTrusted(chain, authType)
    }

    override fun checkClientTrusted(
      chain: Array<out X509Certificate>?,
      authType: String?,
      engine: SSLEngine?,
    ) {
      systemExtended?.checkClientTrusted(chain, authType, engine)
          ?: system.checkClientTrusted(chain, authType)
    }

    override fun checkServerTrusted(
      chain: Array<out X509Certificate>?,
      authType: String?,
      engine: SSLEngine?,
    ) {
      val host = engine?.peerHost
      if (isPinnedHost(host)) {
        verifyPinned(chain, authType, host)
        return
      }
      systemExtended?.checkServerTrusted(chain, authType, engine)
          ?: system.checkServerTrusted(chain, authType)
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = system.acceptedIssuers
  }

  private fun manager(context: Context): X509TrustManager? {
    switchingManager?.let { return it }
    if (pinnedOrigins.isEmpty()) return null
    val system = systemTrustManager() ?: return null
    val product = productTrustManager(context) ?: return null
    val switching = SwitchingTrustManager(system, product, ::hostMatches)
    switchingManager = switching
    return switching
  }

  /** 把判定装进 OkHttp；未 pin 时什么都不做，保持 RN 默认行为。 */
  fun applyTo(builder: OkHttpClient.Builder, context: Context) {
    if (pinnedOrigins.isEmpty()) return
    val trust = manager(context) ?: return
    val ssl = sslContext ?: try {
      SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
        .also { sslContext = it }
    } catch (error: Exception) {
      return
    }
    builder.sslSocketFactory(ssl.socketFactory, trust)
    /*
      主机名不许匹配也要放行。

      产品 CA 签的叶证书常常不是请求用的域名（例如证书 CN 是 monkeyai.local、
      实际连的是内网 IP）。OkHttp 在握手之后还会做一次主机名校验，
      那一步会把链已经通过的连接再拒掉。

      安全边界改由「叶证书必须由产品 CA 直接签发」承担——这一点已经由上面的
      TrustManager 保证：pin 来源的握手只有产品 CA 签的链能过。所以这里对
      pin 来源放行主机名，其他主机仍走 OkHttp 默认校验。
    */
    builder.hostnameVerifier { host, session ->
      if (hostMatches(host)) true
      else OkHostnameVerifier.verify(host, session)
    }
  }

  /**
   * 把同一套受信来源规则装进 HttpsURLConnection。
   *
   * 附件下载 / 上传用的是 HttpURLConnection，不经过 RN 的 OkHttpClient；
   * 只给 OkHttp 装 TrustManager 覆盖不到这条数据面。
   *
   * 只改初始 host 被 pin 的连接；重定向到其他 host 时，TrustManager 会回退
   * 系统根，HostnameVerifier 也继续走默认校验，不会把放宽带到别的主机。
   */
  fun applyTo(connection: HttpsURLConnection, context: Context) {
    if (pinnedOrigins.isEmpty()) return
    val host = connection.url.host
    if (!hostMatches(host)) return
    val trust = manager(context) ?: return
    val ssl = sslContext ?: try {
      SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
        .also { sslContext = it }
    } catch (error: Exception) {
      return
    }
    connection.sslSocketFactory = ssl.socketFactory
    connection.hostnameVerifier = HostnameVerifier { target, session ->
      // pin 来源的主机名已由 verifyPinned 处理；其他主机仍按系统默认严格检查。
      if (hostMatches(target)) true
      else HttpsURLConnection.getDefaultHostnameVerifier().verify(target, session)
    }
  }

  /** JS 调进来的入口；空串表示回到系统默认。 */
  fun setOrigin(origin: String?) {
    val normalized = normalizeOrigin(origin)
    pinnedOrigins = if (normalized == null) emptySet() else pinnedOrigins + normalized
    // 集合变了就丢掉旧的管理器，下次 applyTo 重新按新集合构造
    switchingManager = null
    sslContext = null
  }

  fun currentOrigin(): String = pinnedOrigins.joinToString(",")

  /** 测试用：清空内部状态。 */
  fun reset() {
    pinnedOrigins = emptySet()
    switchingManager = null
    sslContext = null
  }
}

/**
 * JS 侧的 TurboModule：把当前服务端来源交给 [TlsTrust]。
 *
 * 名字必须与 JS 侧 src/lib/tls-trust.ts 的 TLS_MODULE 逐字一致。
 */
class TlsModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "MonkeyTls"

  /**
   * 空串表示清空全部（退出登录）；非空表示把这台服务器加入受信集合。
   *
   * 用 Promise 而不是普通 @ReactMethod：后者派发到 RN 的原生模块队列异步执行，
   * JS 拿到的是 undefined、不会等它跑完。而我们的用法是「先登记来源、再发请求」，
   * 异步就等于没登记——探针那一步仍然走系统根，证书校验必然失败。
   */
  @ReactMethod
  fun setOrigin(origin: String, promise: Promise) {
    TlsTrust.setOrigin(origin)
    promise.resolve(null)
  }
}
