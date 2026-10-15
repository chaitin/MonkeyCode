//go:build windows

// [INPUT]: 依赖 Windows 进程令牌、go-winio 命名管道与 bridgeName。
// [OUTPUT]: 提供当前用户的管道地址、连接与监听。
// [POS]: 浏览器桥接的 Windows 传输；真实令牌句柄在读取 SID 后关闭。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"crypto/sha256"
	"fmt"
	"net"
	"time"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

func identity() (string, string, error) {
	token, err := windows.OpenCurrentProcessToken()
	if err != nil {
		return "", "", err
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil {
		return "", "", err
	}
	sid := user.User.Sid.String()
	hash := sha256.Sum256([]byte(sid))
	return fmt.Sprintf(`\\.\pipe\com.chaitin.%s.%x`, bridgeName(), hash[:12]), sid, nil
}
func dialLocal(timeout time.Duration) (net.Conn, error) {
	path, _, err := identity()
	if err != nil {
		return nil, err
	}
	return winio.DialPipe(path, &timeout)
}
func listenLocal() (net.Listener, func(), error) {
	path, sid, err := identity()
	if err != nil {
		return nil, nil, err
	}
	listener, err := winio.ListenPipe(path, &winio.PipeConfig{SecurityDescriptor: "D:P(A;;GA;;;" + sid + ")", InputBufferSize: maxFrame, OutputBufferSize: maxFrame})
	return listener, func() {}, err
}
