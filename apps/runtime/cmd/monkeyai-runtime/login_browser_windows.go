// [INPUT]: 从标准输入读取本次 HTTP(S) 授权地址，调用 Windows Shell 的 URI 打开方式选择器。
// [OUTPUT]: 返回选择器调用状态。用户关闭选择器视为正常结束。
// [POS]: 桌面宿主按登录请求启动的短生命周期进程。授权地址仅在内存中传递。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"io"
	"net/url"
	"os"
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// OPENASINFO 对应 shlobj_core.h，URI 由 Shell 按协议交给用户选定的应用。
type openAsInfo struct {
	file  *uint16
	class *uint16
	flags uint32
}

func chooseLoginBrowser() int {
	const maxURLBytes = 64 * 1024
	data, err := io.ReadAll(io.LimitReader(os.Stdin, maxURLBytes+1))
	if err != nil || len(data) > maxURLBytes {
		return 2
	}
	address := string(data)
	parsed, err := url.Parse(address)
	if err != nil || parsed.Hostname() == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") {
		return 2
	}
	file, err := windows.UTF16PtrFromString(address)
	if err != nil {
		return 2
	}
	// Shell 按协议列出浏览器。授权路径本身可能没有扩展名。
	protocol, _ := windows.UTF16PtrFromString(parsed.Scheme) // 上面已限定为 http 或 https。
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	// S_FALSE 表示线程已经在同一个 COM 单元中，也需要配对释放。
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil && err != syscall.Errno(1) {
		return 1
	}
	defer windows.CoUninitialize()
	const (
		oaifExec        = 0x04
		oaifURLProtocol = 0x40
		oaifFileIsURI   = 0x80
		cancelled       = 0x800704C7 // HRESULT_FROM_WIN32(ERROR_CANCELLED)
	)
	info := openAsInfo{file: file, class: protocol, flags: oaifExec | oaifURLProtocol | oaifFileIsURI}
	dialog := windows.NewLazySystemDLL("shell32.dll").NewProc("SHOpenWithDialog")
	result, _, _ := dialog.Call(0, uintptr(unsafe.Pointer(&info)))
	if int32(result) < 0 && uint32(result) != cancelled {
		return 1
	}
	return 0
}
