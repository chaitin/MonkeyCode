/**
 * [INPUT]: 依赖 HarmonyOS 的 SystemCapability.Startup.SystemInfo（libdeviceinfo_ndk.z.so）与
 *          SystemCapability.DistributedHardware.DeviceManager（libdevicemanager_ndk.so）。
 * [OUTPUT]: 导出 osInfo()，返回 { osName, incrementalVersion, marketName, displayVersion, distVersion } 与 deviceName()。
 * [POS]: 鸿蒙独有的小原生模块；Electron 主进程用它填上报给服务端的 device 字段。
 *        桌面端用 node:os，鸿蒙上 os.release() 只给内核版本（4.19.x），不是 HarmonyOS 版本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
#include <dlfcn.h>
#include <stdbool.h>
#include <stdlib.h>
#include <node_api.h>

// 按符号名在进程里查找 OH_* C API。
// 不直接链接这些库：Electron 主进程未必已经加载它们，而链接失败会让整个模块
// dlopen 失败、连 osName 都拿不到。dlsym 找不到时返回空串即可降级。
typedef const char *(*get_string_fn)(void);

/**
 * libdeviceinfo_ndk 通常已由适配层加载，RTLD_DEFAULT 就能查到；
 * libdevicemanager_ndk 不一定，需要显式 dlopen。两者都试一遍。
 */
typedef int32_t (*get_local_device_name_fn)(char **name, unsigned int *length);

static void *lookup_handle(const char *library) {
  return dlopen(library, RTLD_NOW | RTLD_LOCAL);
}

static const char *lookup(const char *symbol) {
  get_string_fn fn = (get_string_fn)dlsym(RTLD_DEFAULT, symbol);
  if (fn == NULL) {
    void *handle = lookup_handle("libdeviceinfo_ndk.z.so");
    if (handle == NULL) {
      return "";
    }
    fn = (get_string_fn)dlsym(handle, symbol);
    if (fn == NULL) {
      return "";
    }
  }
  const char *value = fn();
  return value == NULL ? "" : value;
}

/**
 * 设备显示名（系统设置「关于本机」里显示的那个）。
 *
 * `OH_DeviceManager_GetLocalDeviceNameC` 在具备 ohos.permission.READ_LOCAL_DEVICE_NAME 时
 * 返回用户设置的显示名，否则返回出厂默认名 —— 正是需要的语义。
 * C++ 版本 `OH_DeviceManager_GetLocalDeviceName` 的引用参数在 ABI 上也是指针，
 * 两个符号指向同一实现（SDK 里地址相同），所以任取其一都能按同一签名调用。
 *
 * 注意这里不能像 osInfo 那样忽略返回值：拿到的字符串是 malloc 出来的，必须 free。
 */
static napi_value LocalDeviceName(napi_env env, napi_callback_info info) {
  napi_value result;
  if (napi_create_string_utf8(env, "", 0, &result) != napi_ok) {
    return NULL;
  }

  void *handle = lookup_handle("libdevicemanager_ndk.so");
  if (handle == NULL) {
    return result;
  }
  get_local_device_name_fn fn = (get_local_device_name_fn)dlsym(handle, "OH_DeviceManager_GetLocalDeviceNameC");
  if (fn == NULL) {
    fn = (get_local_device_name_fn)dlsym(handle, "OH_DeviceManager_GetLocalDeviceName");
  }
  if (fn == NULL) {
    return result;
  }

  char *name = NULL;
  unsigned int length = 0;
  if (fn(&name, &length) != 0 || name == NULL) {
    // 失败时不返回半截值：调用方会退到出厂传播名
    free(name);
    return result;
  }
  napi_create_string_utf8(env, name, length > 0 ? length : NAPI_AUTO_LENGTH, &result);
  free(name);
  return result;
}

static napi_value OsInfo(napi_env env, napi_callback_info info) {
  napi_value result, value;

  if (napi_create_object(env, &result) != napi_ok) {
    return NULL;
  }

  // 未指定 ISV 时 OH_GetDistributionOSName 返回空串，调用方负责回退
  if (napi_create_string_utf8(env, lookup("OH_GetDistributionOSName"), NAPI_AUTO_LENGTH, &value) == napi_ok) {
    napi_set_named_property(env, result, "osName", value);
  }
  if (napi_create_string_utf8(env, lookup("OH_GetIncrementalVersion"), NAPI_AUTO_LENGTH, &value) == napi_ok) {
    napi_set_named_property(env, result, "incrementalVersion", value);
  }
  // 用户可见的软件版本（const.product.software.version），形如
  // "MNT-W54 6.1.0.135(SP57ENTC302E111R1P3)"；系统设置「关于本机」显示的就是从它解析出来的
  // 6.1.0.135 SP57。incrementalVersion 是构建号（如 6.1.1.125），与用户看到的版本不是一回事。
  if (napi_create_string_utf8(env, lookup("OH_GetDisplayVersion"), NAPI_AUTO_LENGTH, &value) == napi_ok) {
    napi_set_named_property(env, result, "displayVersion", value);
  }
  // ISV 发行版版本（const.product.os.dist.version，如 6.1.0），作解析失败时的候选
  if (napi_create_string_utf8(env, lookup("OH_GetDistributionOSVersion"), NAPI_AUTO_LENGTH, &value) == napi_ok) {
    napi_set_named_property(env, result, "distVersion", value);
  }
  // 出厂传播名（const.product.name，例如 HUAWEI MateBook Pro）
  if (napi_create_string_utf8(env, lookup("OH_GetMarketName"), NAPI_AUTO_LENGTH, &value) == napi_ok) {
    napi_set_named_property(env, result, "marketName", value);
  }
  return result;
}

static void Export(napi_env env, napi_value exports, const char *name, napi_callback callback) {
  napi_value fn;
  if (napi_create_function(env, name, NAPI_AUTO_LENGTH, callback, NULL, &fn) == napi_ok) {
    napi_set_named_property(env, exports, name, fn);
  }
}

static napi_value Init(napi_env env, napi_value exports) {
  Export(env, exports, "osInfo", OsInfo);
  Export(env, exports, "deviceName", LocalDeviceName);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
