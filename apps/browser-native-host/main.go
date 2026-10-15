// monkeyai-browser-host implements Native Messaging framing and a per-user local
// bridge. It never interprets browser commands or owns an account/session grant.
// [INPUT]: 依赖标准库帧编解码、扩展来源白名单与平台 IPC。
// [OUTPUT]: 提供 Native Messaging 客户端与桌面多连接转发入口。
// [POS]: 本机桥接入口；不解释浏览器命令，不持有账号或会话授权。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

var allowedExtensionIDs = "libpbmcohgkicjmbieofcjgkkgpdgfje"
var componentVersion = "1.0.0"

// Must match BROWSER_PROTOCOL_VERSION: the desktop refuses a helper it cannot talk to.
const protocolVersion = 3
const maxFrame = 256 * 1024

type envelope struct {
	Type         string          `json:"type"`
	ConnectionID string          `json:"connectionId,omitempty"`
	Origin       string          `json:"origin,omitempty"`
	Message      json.RawMessage `json:"message,omitempty"`
	Protocol     int             `json:"protocol,omitempty"`
	Version      string          `json:"version,omitempty"`
}

func readFrame(r io.Reader) ([]byte, error) {
	var header [4]byte
	if _, err := io.ReadFull(r, header[:]); err != nil {
		return nil, err
	}
	n := binary.NativeEndian.Uint32(header[:])
	if n == 0 || n > maxFrame {
		return nil, errors.New("invalid frame length")
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return nil, err
	}
	if !utf8.Valid(buf) || !json.Valid(buf) {
		return nil, errors.New("invalid frame JSON")
	}
	return buf, nil
}

func writeFrame(w io.Writer, value []byte) error {
	if len(value) == 0 || len(value) > maxFrame {
		return errors.New("invalid frame length")
	}
	var header [4]byte
	binary.NativeEndian.PutUint32(header[:], uint32(len(value)))
	for _, part := range [][]byte{header[:], value} {
		for len(part) > 0 {
			n, err := w.Write(part)
			if err != nil {
				return err
			}
			if n == 0 {
				return io.ErrShortWrite
			}
			part = part[n:]
		}
	}
	return nil
}

func allowed(origin string) bool {
	for _, id := range strings.Split(allowedExtensionIDs, ",") {
		if len(id) == 32 && origin == "chrome-extension://"+id+"/" {
			return true
		}
	}
	return false
}

func client(origin string, input io.Reader, output io.Writer) error {
	if !allowed(origin) {
		return errors.New("extension origin is not allowed")
	}
	conn, err := dialLocal(2 * time.Second)
	if err != nil {
		return errors.New("MonkeyAI desktop is not running")
	}
	defer conn.Close()
	hello, _ := json.Marshal(envelope{Type: "hello", Origin: origin, Protocol: protocolVersion, Version: componentVersion})
	if err := writeFrame(conn, hello); err != nil {
		return err
	}
	errs := make(chan error, 2)
	forward := func(dst io.Writer, src io.Reader) {
		for {
			frame, err := readFrame(src)
			if err != nil {
				errs <- err
				return
			}
			if err = writeFrame(dst, frame); err != nil {
				errs <- err
				return
			}
		}
	}
	go forward(conn, input)
	go forward(output, conn)
	return <-errs
}

type peer struct {
	conn net.Conn
	mu   sync.Mutex
}

func broker(input io.Reader, output io.Writer) error {
	listener, cleanup, err := listenLocal()
	if err != nil {
		return err
	}
	defer cleanup()
	defer listener.Close()
	var peersMu, outputMu sync.Mutex
	peers := map[string]*peer{}
	defer func() {
		peersMu.Lock()
		defer peersMu.Unlock()
		for _, p := range peers {
			p.conn.Close()
		}
	}()
	emit := func(event envelope) error {
		value, err := json.Marshal(event)
		if err != nil {
			return err
		}
		outputMu.Lock()
		defer outputMu.Unlock()
		return writeFrame(output, value)
	}
	if err := emit(envelope{Type: "ready", Protocol: protocolVersion, Version: componentVersion}); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() {
		for {
			value, err := readFrame(input)
			if err != nil {
				done <- err
				return
			}
			var message envelope
			if err := json.Unmarshal(value, &message); err != nil || message.Type != "send" || len(message.Message) == 0 {
				done <- errors.New("invalid desktop message")
				return
			}
			peersMu.Lock()
			p := peers[message.ConnectionID]
			peersMu.Unlock()
			if p != nil {
				p.mu.Lock()
				_ = p.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
				err = writeFrame(p.conn, message.Message)
				p.mu.Unlock()
				if err != nil {
					p.conn.Close()
				}
			}
		}
	}()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
				value, err := readFrame(conn)
				if err != nil {
					return
				}
				var hello envelope
				if json.Unmarshal(value, &hello) != nil || hello.Type != "hello" || !allowed(hello.Origin) || (hello.Protocol != 0 && hello.Protocol != protocolVersion) {
					return
				}
				_ = conn.SetReadDeadline(time.Time{})
				var random [16]byte
				if _, err := rand.Read(random[:]); err != nil {
					return
				}
				id := hex.EncodeToString(random[:])
				peersMu.Lock()
				if len(peers) >= 16 {
					peersMu.Unlock()
					return
				}
				peers[id] = &peer{conn: conn}
				peersMu.Unlock()
				defer func() {
					peersMu.Lock()
					delete(peers, id)
					peersMu.Unlock()
					_ = emit(envelope{Type: "disconnect", ConnectionID: id})
				}()
				if emit(envelope{Type: "connect", ConnectionID: id, Origin: hello.Origin}) != nil {
					return
				}
				for {
					frame, err := readFrame(conn)
					if err != nil {
						return
					}
					if emit(envelope{Type: "message", ConnectionID: id, Message: frame}) != nil {
						return
					}
				}
			}(conn)
		}
	}()
	return <-done
}

func main() {
	var err error
	if len(os.Args) == 2 && os.Args[1] == "--listen" {
		err = broker(os.Stdin, os.Stdout)
	} else if len(os.Args) >= 2 {
		err = client(os.Args[1], os.Stdin, os.Stdout)
	} else {
		err = errors.New("native messaging origin required")
	}
	if err != nil && !errors.Is(err, io.EOF) {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
