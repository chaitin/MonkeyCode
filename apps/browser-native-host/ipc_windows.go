//go:build windows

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
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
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
