//go:build windows

package main

import (
	"errors"
	"fmt"
	"syscall"
	"unsafe"
)

// 不解开时也不要弹任何界面：这个程序没有窗口，DPAPI 的提示框会挂在拉起它的宿主进程上。
// Chromium 写这些密钥时带的也是这一位。
const cryptProtectUIForbidden = 0x1

// crypt32 的 CryptUnprotectData 与 DATA_BLOB 在标准库里没有导出，这里按 winapi 直接声明；
// 只用 syscall 是为了让这个模块保持零依赖，任何机器都能交叉编译（CGO_ENABLED=0）。
var (
	crypt32           = syscall.NewLazyDLL("crypt32.dll")
	procUnprotectData = crypt32.NewProc("CryptUnprotectData")
	kernel32          = syscall.NewLazyDLL("kernel32.dll")
	procLocalFree     = kernel32.NewProc("LocalFree")
)

type dataBlob struct {
	cbData uint32
	pbData *byte
}

// unprotectData 按当前用户解开 DPAPI 密文，等价于 .NET 的
// ProtectedData.Unprotect(blob, null, DataProtectionScope.CurrentUser)：没有附加熵，也不指定 LOCAL_MACHINE。
func unprotectData(encrypted []byte) ([]byte, error) {
	if len(encrypted) == 0 {
		return nil, errors.New("ciphertext is empty")
	}
	in := dataBlob{cbData: uint32(len(encrypted)), pbData: &encrypted[0]}
	var out dataBlob
	ok, _, callErr := procUnprotectData.Call(
		uintptr(unsafe.Pointer(&in)),
		0, // 描述字符串
		0, // 附加熵：Chrome 加密时没带
		0, // 保留参数
		0, // 不用提示结构
		cryptProtectUIForbidden,
		uintptr(unsafe.Pointer(&out)),
	)
	if ok == 0 {
		// 失败时 syscall 一般会给出 errno，但 errno 为 0 也可能返回 0：那样直接 %w 会打出 "%!w(<nil>)"。
		if callErr == nil {
			return nil, errors.New("CryptUnprotectData failed")
		}
		return nil, fmt.Errorf("CryptUnprotectData failed: %w", callErr)
	}
	// CryptUnprotectData 用 LocalAlloc 分配输出，必须由调用方 LocalFree。
	defer procLocalFree.Call(uintptr(unsafe.Pointer(out.pbData)))
	if out.pbData == nil || out.cbData == 0 {
		return nil, errors.New("CryptUnprotectData returned no data")
	}
	plain := make([]byte, out.cbData)
	copy(plain, unsafe.Slice(out.pbData, out.cbData))
	return plain, nil
}
