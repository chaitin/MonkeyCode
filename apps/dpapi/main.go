/**
 * [INPUT]: 依赖 stdin 上的 base64 密文与平台实现 unprotectData。
 * [OUTPUT]: 在 stdout 上输出 base64 明文，失败写 stderr 并以退出码 1 结束。
 * [POS]: 宿主读取 Windows DPAPI 保护的本机密钥时的唯一外部程序；不含文件与网络访问。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// monkeyai-dpapi 按当前用户解开 Windows DPAPI 密文，对应 .NET 的
// ProtectedData.Unprotect(..., DataProtectionScope.CurrentUser)。
//
// 用法：stdin 一行 base64 密文 → stdout 一行 base64 明文。密文只经管道传递，不落盘、不进命令行，
// 所以密文不会出现在进程列表或临时目录里。只认这一个输入通道，多余的参数一律拒绝：
// 宿主（apps/desktop/src/main/dpapi.ts）在 Windows 上拉起它读 Chrome 的 Local State 密钥。
package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
)

const usage = "usage: monkeyai-dpapi < base64-ciphertext > base64-plaintext\n解开当前用户的 DPAPI 密文（Windows）；输入输出都走 stdin/stdout 的 base64。"

// 密文与明文都只有几十到几百字节（Chrome 的密钥 blob 约 100 字节）；上限只用来挡住畸形输入把内存撑大，
// 宿主按同一个上限再拦一次。
const maxPayload = 64 * 1024

// run 是入口的全部逻辑：读一行 base64、交给平台解密、写回 base64。decrypt 作为参数传入，测试可以替换。
func run(stdin io.Reader, stdout io.Writer, decrypt func([]byte) ([]byte, error)) error {
	encrypted, err := readInput(stdin)
	if err != nil {
		return err
	}
	plain, err := decrypt(encrypted)
	if err != nil {
		return err
	}
	if len(plain) == 0 {
		return errors.New("decrypted payload is empty")
	}
	_, err = fmt.Fprintln(stdout, base64.StdEncoding.EncodeToString(plain))
	return err
}

func readInput(stdin io.Reader) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(stdin, maxPayload+1))
	if err != nil {
		return nil, fmt.Errorf("read stdin: %w", err)
	}
	if len(raw) > maxPayload {
		return nil, fmt.Errorf("input is larger than %d bytes", maxPayload)
	}
	text := strings.TrimSpace(string(raw))
	if text == "" {
		return nil, errors.New("stdin is empty: pass the DPAPI ciphertext as base64")
	}
	blob, err := base64.StdEncoding.DecodeString(text)
	if err != nil {
		return nil, fmt.Errorf("stdin is not base64: %w", err)
	}
	if len(blob) == 0 {
		return nil, errors.New("stdin decodes to an empty ciphertext")
	}
	return blob, nil
}

func main() {
	if len(os.Args) > 1 {
		if len(os.Args) == 2 && (os.Args[1] == "-h" || os.Args[1] == "--help") {
			fmt.Fprintln(os.Stdout, usage)
			return
		}
		fmt.Fprintf(os.Stderr, "unexpected argument %q\n%s\n", os.Args[1], usage)
		os.Exit(2)
	}
	if err := run(os.Stdin, os.Stdout, unprotectData); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
