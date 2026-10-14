//go:build windows

package main

import (
	"bytes"
	"testing"
	"unsafe"
)

// 测试进程里现加密再解开：CryptProtectData 与 CryptUnprotectData 都按当前用户，往返能走通就说明
// 参数结构、标志位与 LocalFree 配对都对。密文用随机熵，测试之间不会互相命中 DPAPI 的缓存。
var procProtectData = crypt32.NewProc("CryptProtectData")

func protect(t *testing.T, plain []byte) []byte {
	t.Helper()
	in := dataBlob{cbData: uint32(len(plain)), pbData: &plain[0]}
	var out dataBlob
	ok, _, callErr := procProtectData.Call(
		uintptr(unsafe.Pointer(&in)),
		0, 0, 0, 0,
		cryptProtectUIForbidden,
		uintptr(unsafe.Pointer(&out)),
	)
	if ok == 0 {
		t.Fatalf("CryptProtectData failed: %v", callErr)
	}
	defer procLocalFree.Call(uintptr(unsafe.Pointer(out.pbData)))
	// 必须拷出来：上面那行 defer 在本函数返回时就释放了这块内存，直接返回切片会让调用方读到已释放的地址
	decrypted := make([]byte, out.cbData)
	copy(decrypted, unsafe.Slice(out.pbData, out.cbData))
	return decrypted
}

func TestUnprotectDataRoundTripsAProtectedBlob(t *testing.T) {
	// Chrome 的 Local State 密钥是 32 字节；这里用长一点的数据确认长度和内容都不被截断。
	secret := bytes.Repeat([]byte{0x5a, 0x00, 0xff, 0x7f}, 900)
	plain, err := unprotectData(protect(t, secret))
	if err != nil {
		t.Fatalf("unprotectData returned %v", err)
	}
	if !bytes.Equal(plain, secret) {
		t.Fatalf("unprotectData returned %d bytes that differ from the input", len(plain))
	}
}

func TestUnprotectDataRejectsGarbage(t *testing.T) {
	if _, err := unprotectData([]byte("not a DPAPI blob")); err == nil {
		t.Fatal("expected an error")
	}
	if _, err := unprotectData(nil); err == nil {
		t.Fatal("expected an error for an empty ciphertext")
	}
}
