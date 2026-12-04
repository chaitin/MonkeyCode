package directory

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
)

func key(dir string, create bool) (cipher.AEAD, error) {
	if dir == "" {
		return nil, errors.New("未配置目录密钥存储")
	}
	path := filepath.Join(dir, "ldap.key")
	data, e := os.ReadFile(path)
	if errors.Is(e, os.ErrNotExist) && create {
		if e = os.MkdirAll(dir, 0700); e != nil {
			return nil, e
		}
		tmp, e := os.CreateTemp(dir, ".ldap-key-")
		if e != nil {
			return nil, e
		}
		defer os.Remove(tmp.Name())
		b := make([]byte, 32)
		rand.Read(b)
		_, e = tmp.Write(b)
		if e == nil {
			e = tmp.Sync()
		}
		ce := tmp.Close()
		if e != nil {
			return nil, e
		}
		if ce != nil {
			return nil, ce
		}
		if e = os.Link(tmp.Name(), path); e != nil && !errors.Is(e, os.ErrExist) {
			return nil, e
		}
		return key(dir, false)
	}
	if e != nil {
		return nil, e
	}
	if len(data) != 32 {
		return nil, errors.New("目录密钥文件无效")
	}
	block, e := aes.NewCipher(data)
	if e != nil {
		return nil, e
	}
	return cipher.NewGCMWithRandomNonce(block)
}
func Seal(dir, secret string) ([]byte, error) {
	a, e := key(dir, true)
	if e != nil {
		return nil, e
	}
	return a.Seal(nil, nil, []byte(secret), nil), nil
}
func Open(dir string, data []byte) (string, error) {
	a, e := key(dir, false)
	if e != nil {
		return "", e
	}
	b, e := a.Open(nil, nil, data, nil)
	return string(b), e
}
