/**
 * [INPUT]: 依赖 HarmonyOS 的 SystemCapability.Startup.SystemInfo（deviceinfo.h 里的
 *          OH_GetDistributionOSName / OH_GetIncrementalVersion）。
 * [OUTPUT]: 导出 osInfo()，返回 { osName, incrementalVersion } 两个字符串。
 * [POS]: 鸿蒙独有的小原生模块；Electron 主进程用它填上报给服务端的 device 字段。
 *        桌面端用 node:os，鸿蒙上 os.release() 只给内核版本（4.19.x），不是 HarmonyOS 版本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
#include <dlfcn.h>
#include <node_api.h>

// 按符号名在进程里查找 OH_* C API。
// 不直接链接 libdeviceinfo：Electron 主进程未必已经加载它，而链接失败会让整个模块
// dlopen 失败、连 osName 都拿不到。dlsym(RTLD_DEFAULT) 找不到时返回空串即可降级。
typedef const char *(*get_string_fn)(void);

static const char *lookup(const char *symbol) {
  get_string_fn fn = (get_string_fn)dlsym(RTLD_DEFAULT, symbol);
  if (fn == NULL) {
    return "";
  }
  const char *value = fn();
  return value == NULL ? "" : value;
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
  return result;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value fn;
  if (napi_create_function(env, "osInfo", NAPI_AUTO_LENGTH, OsInfo, NULL, &fn) != napi_ok) {
    return NULL;
  }
  napi_set_named_property(env, exports, "osInfo", fn);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
