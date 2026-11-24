/**
 * [INPUT]: 依赖 HarmonyOS 的 NetConnection C API（libnet_connection.so）与 GET_NETWORK_INFO 权限。
 * [OUTPUT]: 导出 dnsServers()，返回 { servers: string[], code: number }；
 *           servers 是当前默认网络的 DNS 服务器地址，code 是原生接口的返回码（0 为成功）。
 * [POS]: 鸿蒙独有的小原生模块；Electron 主进程用它取系统实际生效的 DNS，
 *        再交给只会读 /etc/resolv.conf 的纯 Go 子进程。
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
#include <dlfcn.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <node_api.h>
#include <network/netmanager/net_connection.h>
#include <network/netmanager/net_connection_type.h>

/**
 * 按符号名在进程里查 OH_NetConn_*。
 *
 * 与 deviceinfo.c 同样的理由：不直接链接 libnet_connection.so。Electron 主进程未必
 * 已经加载它，而链接失败会让整个模块 dlopen 失败、连空数组都拿不到。dlsym 找不到时
 * 返回 0 条地址，调用方按「读不到」降级。
 */
typedef int32_t (*get_default_net_fn)(NetConn_NetHandle *);
typedef int32_t (*get_connection_properties_fn)(NetConn_NetHandle *, NetConn_ConnectionProperties *);

static void *lookup_handle(const char *library) {
    return dlopen(library, RTLD_NOW | RTLD_LOCAL);
}

/** 先查已加载的符号，没有再显式打开 libnet_connection.so。 */
static void lookup_symbols(get_default_net_fn *get_default_net,
                           get_connection_properties_fn *get_properties) {
    *get_default_net = (get_default_net_fn)dlsym(RTLD_DEFAULT, "OH_NetConn_GetDefaultNet");
    *get_properties = (get_connection_properties_fn)dlsym(RTLD_DEFAULT, "OH_NetConn_GetConnectionProperties");
    if (*get_default_net != NULL && *get_properties != NULL) {
        return;
    }
    void *handle = lookup_handle("libnet_connection.so");
    if (handle == NULL) {
        return;
    }
    if (*get_default_net == NULL) {
        *get_default_net = (get_default_net_fn)dlsym(handle, "OH_NetConn_GetDefaultNet");
    }
    if (*get_properties == NULL) {
        *get_properties = (get_connection_properties_fn)dlsym(handle, "OH_NetConn_GetConnectionProperties");
    }
}

/**
 * 读当前默认网络的 DNS 服务器。
 *
 * 两个原生接口都要 ohos.permission.GET_NETWORK_INFO：缺权限时它们返回 201，
 * 这里把返回码原样带出去，主进程据此区分「没权限」与「当前没网络」——
 * 两种情况都只能降级，但排查方向完全不同。
 */
static napi_value DnsServers(napi_env env, napi_callback_info info) {
    napi_value result;
    napi_value servers;
    napi_value code;
    if (napi_create_object(env, &result) != napi_ok) {
        return NULL;
    }
    if (napi_create_array(env, &servers) != napi_ok) {
        return result;
    }
    if (napi_set_named_property(env, result, "servers", servers) != napi_ok) {
        return result;
    }
    if (napi_create_int32(env, 0, &code) == napi_ok) {
        napi_set_named_property(env, result, "code", code);
    }

    get_default_net_fn get_default_net = NULL;
    get_connection_properties_fn get_properties = NULL;
    lookup_symbols(&get_default_net, &get_properties);
    if (get_default_net == NULL || get_properties == NULL) {
        if (napi_create_int32(env, -1, &code) == napi_ok) {
            napi_set_named_property(env, result, "code", code);
        }
        return result;
    }

    NetConn_NetHandle handle;
    memset(&handle, 0, sizeof(handle));
    int32_t status = get_default_net(&handle);
    // netId 为 0 表示当前没有已连接的网络，这是正常状态而不是错误。
    if (status != 0 || handle.netId == 0) {
        if (napi_create_int32(env, status, &code) == napi_ok) {
            napi_set_named_property(env, result, "code", code);
        }
        return result;
    }

    NetConn_ConnectionProperties properties;
    memset(&properties, 0, sizeof(properties));
    status = get_properties(&handle, &properties);
    if (status != 0) {
        if (napi_create_int32(env, status, &code) == napi_ok) {
            napi_set_named_property(env, result, "code", code);
        }
        return result;
    }

    int32_t count = properties.dnsListSize;
    if (count < 0) {
        count = 0;
    }
    if (count > NETCONN_MAX_ADDR_SIZE) {
        count = NETCONN_MAX_ADDR_SIZE;
    }
    uint32_t index = 0;
    for (int32_t i = 0; i < count; i++) {
        const char *address = properties.dnsList[i].address;
        if (address[0] == '\0') {
            continue;
        }
        napi_value value;
        if (napi_create_string_utf8(env, address, NAPI_AUTO_LENGTH, &value) != napi_ok) {
            continue;
        }
        if (napi_set_element(env, servers, index, value) == napi_ok) {
            index++;
        }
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
    Export(env, exports, "dnsServers", DnsServers);
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
