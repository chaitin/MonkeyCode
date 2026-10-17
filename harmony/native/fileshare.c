/**
 * [INPUT]: 依赖 HarmonyOS 的 libohfileshare.so（filemanagement/fileshare/oh_file_share.h 里的
 *          OH_FileShare_ActivatePermission / OH_FileShare_CheckPersistentPermission）。
 * [OUTPUT]: 导出 check(uris) 与 activate(uris)：前者返回每个 URI 的持久权限是否生效，
 *           后者重新激活已持久化的授权并返回失败明细。
 * [POS]: 鸿蒙独有的小原生模块。用 dialog.showOpenDialog 选的目录只是临时授权，
 *        C++ 层的 DialogAdapter 会调 persistPermission 把它持久化，但重启后没有任何人调
 *        activatePermission，访问就变 EACCES。Electron 只在下载/书签/扩展三个内置场景激活，
 *        应用自己的项目目录不在其中，所以只能自己补。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
#include <dlfcn.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include <node_api.h>

// 与 oh_file_share.h 保持一致的类型定义。
// 不直接 include 该头文件：SDK 的 sysroot 里有，但只为了这几个结构引入整个头文件
// 会让模块编译依赖具体 SDK 版本；这里按 ABI 复刻，字段顺序与头文件一致。
typedef struct {
  char *uri;
  unsigned int length;
  unsigned int operationMode;
} FileShare_PolicyInfo;

typedef struct {
  char *uri;
  int code;
  char *message;
} FileShare_PolicyErrorResult;

#define READ_WRITE_MODE ((1u << 0) | (1u << 1))

typedef int (*persist_fn)(const FileShare_PolicyInfo *, unsigned int,
                          FileShare_PolicyErrorResult **, unsigned int *);
typedef int (*activate_fn)(const FileShare_PolicyInfo *, unsigned int,
                           FileShare_PolicyErrorResult **, unsigned int *);
typedef int (*check_fn)(const FileShare_PolicyInfo *, unsigned int, bool **,
                        unsigned int *);
typedef void (*release_fn)(FileShare_PolicyErrorResult *, unsigned int);

// hilog：Electron 主进程的 console.log 在鸿蒙上不进 hilog（stdout 被 ACE 接走），
// 应用私有目录里的 main.log 又读不到，设备上只剩这一条可见通道。
// libhilog_ndk.z.so 已经是 libadapter.so 的依赖，dlsym 即可拿到。
typedef int (*logprint_fn)(int, int, unsigned int, const char *, const char *, ...);
// domain 不能用 0：LOG_APP 落在 core domain 里，hilog 会按域过滤掉，
// hdc hilog 上完全看不到。用一个自建域，配合 tag 就能直接 grep。
#define LOG_DOMAIN 0x0A11
#define LOG_INFO 3
#define LOG_WARN 4
#define LOG_ERROR 5

/**
 * 符号在 libohfileshare.so 里，而它已经是 libadapter.so 的 NEEDED 依赖，
 * Electron 主进程启动时就加载了。RTLD_DEFAULT 能直接找到，不需要额外 dlopen；
 * 找不到时返回 NULL，由调用方降级（当作「没有持久权限」处理）。
 */
static void *lookup(const char *symbol) {
  void *found = dlsym(RTLD_DEFAULT, symbol);
  if (found != NULL) {
    return found;
  }
  // libhilog / libohfileshare 可能是以 RTLD_LOCAL 加载进别的命名空间，
  // RTLD_DEFAULT 的全局作用域里查不到。按库名显式打开再查一次；
  // dlopen 同一个库只会增加引用计数，不会重复加载。
  static const char *const libraries[] = {
    "libhilog_ndk.z.so",
    "libohfileshare.so",
  };
  for (size_t i = 0; i < sizeof(libraries) / sizeof(libraries[0]); i++) {
    void *handle = dlopen(libraries[i], RTLD_NOW | RTLD_GLOBAL);
    if (handle == NULL) {
      continue;
    }
    found = dlsym(handle, symbol);
    if (found != NULL) {
      return found;
    }
  }
  return NULL;
}

/** 把 JS 的 string[] 读成 malloc 的 char* 数组；失败时返回 NULL 并已清理 */
static char **read_uris(napi_env env, napi_value value, uint32_t *count) {
  bool is_array = false;
  if (napi_is_array(env, value, &is_array) != napi_ok || !is_array) {
    return NULL;
  }
  if (napi_get_array_length(env, value, count) != napi_ok || *count == 0) {
    return NULL;
  }
  char **uris = (char **)calloc(*count, sizeof(char *));
  if (uris == NULL) {
    return NULL;
  }
  for (uint32_t i = 0; i < *count; i++) {
    napi_value item;
    size_t length = 0;
    if (napi_get_element(env, value, i, &item) != napi_ok) {
      goto fail;
    }
    if (napi_get_value_string_utf8(env, item, NULL, 0, &length) != napi_ok) {
      goto fail;
    }
    uris[i] = (char *)calloc(length + 1, sizeof(char));
    if (uris[i] == NULL) {
      goto fail;
    }
    if (napi_get_value_string_utf8(env, item, uris[i], length + 1, &length) != napi_ok) {
      goto fail;
    }
  }
  return uris;

fail:
  for (uint32_t i = 0; i < *count; i++) {
    free(uris[i]);
  }
  free(uris);
  return NULL;
}

static void free_uris(char **uris, uint32_t count) {
  if (uris == NULL) {
    return;
  }
  for (uint32_t i = 0; i < count; i++) {
    free(uris[i]);
  }
  free(uris);
}

/** 构造 policies：uri 直接指向 uris 里的缓冲，不复制 */
static FileShare_PolicyInfo *make_policies(char **uris, uint32_t count) {
  FileShare_PolicyInfo *policies =
      (FileShare_PolicyInfo *)calloc(count, sizeof(FileShare_PolicyInfo));
  if (policies == NULL) {
    return NULL;
  }
  for (uint32_t i = 0; i < count; i++) {
    policies[i].uri = uris[i];
    policies[i].length = (unsigned int)strlen(uris[i]);
    policies[i].operationMode = READ_WRITE_MODE;
  }
  return policies;
}

/** fileshare.log(level, message)：把诊断写进 hilog，tag 固定 MonkeyAI */
static napi_value Log(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);

  napi_value undefined;
  napi_get_undefined(env, &undefined);
  if (argc < 2) {
    return undefined;
  }

  int32_t level = LOG_INFO;
  napi_get_value_int32(env, argv[0], &level);

  char message[1024];
  size_t length = 0;
  if (napi_get_value_string_utf8(env, argv[1], message, sizeof(message), &length) != napi_ok) {
    return undefined;
  }

  logprint_fn print = (logprint_fn)lookup("OH_LOG_Print");
  if (print != NULL) {
    print(LOG_DOMAIN, level, 0x0, "MonkeyAI", "%{public}s", message);
  }
  return undefined;
}

/** fileshare.check(uris: string[]) → boolean[]；符号不可用时全部 false */
static napi_value Check(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_value result;
  uint32_t count = 0;

  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (napi_create_array(env, &result) != napi_ok) {
    return NULL;
  }

  char **uris = argc >= 1 ? read_uris(env, argv[0], &count) : NULL;
  if (uris == NULL) {
    return result;
  }

  check_fn fn = (check_fn)lookup("OH_FileShare_CheckPersistentPermission");
  bool *flags = NULL;
  uint32_t flag_count = 0;
  int ret = -1;
  if (fn != NULL) {
    FileShare_PolicyInfo *policies = make_policies(uris, count);
    if (policies != NULL) {
      ret = fn(policies, count, &flags, &flag_count);
      free(policies);
    }
  }

  for (uint32_t i = 0; i < count; i++) {
    bool granted = ret == 0 && i < flag_count && flags != NULL && flags[i];
    napi_value item;
    if (napi_get_boolean(env, granted, &item) == napi_ok) {
      napi_set_element(env, result, i, item);
    }
  }

  free(flags);
  free_uris(uris, count);
  return result;
}

static napi_value ApplyPolicies(napi_env env, napi_value uris_value, const char *symbol) {
  napi_value result;
  uint32_t count = 0;

  napi_create_object(env, &result);
  napi_value ok_value;
  napi_value errors;
  napi_create_array(env, &errors);
  napi_set_named_property(env, result, "errors", errors);

  char **uris = read_uris(env, uris_value, &count);
  if (uris == NULL) {
    napi_get_boolean(env, true, &ok_value);
    napi_set_named_property(env, result, "ok", ok_value);
    return result;
  }

  activate_fn apply = (activate_fn)lookup(symbol);
  release_fn release = (release_fn)lookup("OH_FileShare_ReleasePolicyErrorResult");
  if (apply == NULL) {
    // 符号缺失是环境问题，不是权限问题：报告失败但不伪装成成功
    napi_get_boolean(env, false, &ok_value);
    napi_set_named_property(env, result, "ok", ok_value);
    for (uint32_t i = 0; i < count; i++) {
      napi_value item, uri_value, code_value;
      napi_create_object(env, &item);
      napi_create_string_utf8(env, uris[i], NAPI_AUTO_LENGTH, &uri_value);
      napi_create_int32(env, -1, &code_value);
      napi_set_named_property(env, item, "uri", uri_value);
      napi_set_named_property(env, item, "code", code_value);
      napi_set_element(env, errors, i, item);
    }
    free_uris(uris, count);
    return result;
  }

  FileShare_PolicyInfo *policies = make_policies(uris, count);
  FileShare_PolicyErrorResult *failures = NULL;
  uint32_t failure_count = 0;
  int ret = policies != NULL ? apply(policies, count, &failures, &failure_count) : -1;
  free(policies);

  uint32_t index = 0;
  for (uint32_t i = 0; i < failure_count; i++) {
    if (failures == NULL || failures[i].uri == NULL) {
      continue;
    }
    napi_value item, uri_value, code_value;
    napi_create_object(env, &item);
    napi_create_string_utf8(env, failures[i].uri, NAPI_AUTO_LENGTH, &uri_value);
    napi_create_int32(env, failures[i].code, &code_value);
    napi_set_named_property(env, item, "uri", uri_value);
    napi_set_named_property(env, item, "code", code_value);
    napi_set_element(env, errors, index++, item);
  }
  if (release != NULL && failures != NULL) {
    release(failures, failure_count);
  }

  napi_get_boolean(env, ret == 0 && index == 0, &ok_value);
  napi_set_named_property(env, result, "ok", ok_value);
  free_uris(uris, count);
  return result;
}

/** fileshare.persist(uris)：picker 刚返回时把临时授权固定下来 */
static napi_value Persist(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 1) {
    napi_value result;
    napi_create_object(env, &result);
    return result;
  }
  return ApplyPolicies(env, argv[0], "OH_FileShare_PersistPermission");
}

/** fileshare.activate(uris)：重启后重新激活已持久化的授权 */
static napi_value Activate(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 1) {
    napi_value result;
    napi_create_object(env, &result);
    return result;
  }
  return ApplyPolicies(env, argv[0], "OH_FileShare_ActivatePermission");
}

static void Export(napi_env env, napi_value exports, const char *name, napi_callback callback) {
  napi_value fn;
  if (napi_create_function(env, name, NAPI_AUTO_LENGTH, callback, NULL, &fn) == napi_ok) {
    napi_set_named_property(env, exports, name, fn);
  }
}

static napi_value Init(napi_env env, napi_value exports) {
  Export(env, exports, "log", Log);
  Export(env, exports, "check", Check);
  Export(env, exports, "persist", Persist);
  Export(env, exports, "activate", Activate);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
