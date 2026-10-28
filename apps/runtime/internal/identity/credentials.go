// [INPUT]: 依赖数据密钥、凭据结构、AES-GCM 与 profile 文件系统。
// [OUTPUT]: 提供凭据加密、事务内读取和带短锁的外部读取；保留 client 和设备授权回执。
// [POS]: identity 的凭据封装层；包外读取复用短锁，调用方仍核对账号归属。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/google/uuid"
)

// Seal 用数据密钥封装明文：AES-256-GCM，密文 = GCM 输出 + 16 字节 tag，nonce 单独存。
func Seal(key []byte, plaintext []byte) (ciphertext, nonce []byte, err error) {
	if len(key) != 32 {
		return nil, nil, errors.New("data key must be 32 bytes")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, nil, err
	}
	nonce = make([]byte, 12)
	if _, err := rand.Read(nonce); err != nil {
		return nil, nil, err
	}
	return gcm.Seal(nil, nonce, plaintext, nil), nonce, nil
}

// Open 解开 Seal 的信封。
func Open(key, ciphertext, nonce []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	// 随机数长度不对时 gcm.Open 会 panic；文件坏了只能算解不开
	if len(nonce) != gcm.NonceSize() {
		return nil, errors.New("invalid nonce")
	}
	return gcm.Open(nil, nonce, ciphertext, nil)
}

type envelope struct {
	Version    int    `json:"version"`
	Nonce      string `json:"nonce"`
	Ciphertext string `json:"ciphertext"`
}

// ReadStoredCredentials 给安装状态与设备证明使用；短锁避免 Windows 只读句柄阻止并发刷新落盘。
func ReadStoredCredentials(directory string, dataKey []byte) (*Credentials, error) {
	return readCredentialsLocked(directory, filepath.Join(directory, CredentialsFile), dataKey, nil)
}

// ReadCredentials 读凭据文件；没有返回 nil，格式不对或解不开报错。
func ReadCredentials(file string, dataKey []byte) (*Credentials, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	var stored envelope
	if err := json.Unmarshal(data, &stored); err != nil || stored.Version != 1 || stored.Nonce == "" || stored.Ciphertext == "" {
		return nil, errors.New("unsupported format")
	}
	nonce, err := base64.StdEncoding.DecodeString(stored.Nonce)
	if err != nil {
		return nil, errors.New("unsupported format")
	}
	ciphertext, err := base64.StdEncoding.DecodeString(stored.Ciphertext)
	if err != nil {
		return nil, errors.New("unsupported format")
	}
	plaintext, err := Open(dataKey, ciphertext, nonce)
	if err != nil {
		return nil, errors.New("cannot decrypt")
	}
	var value struct {
		Server      any             `json:"server"`
		UserID      any             `json:"userId"`
		ClientID    string          `json:"clientId"`
		DeviceGrant *DeviceGrant    `json:"deviceGrant"`
		Tokens      json.RawMessage `json:"tokens"`
		GatewayKey  *GatewayKey     `json:"gatewayKey"`
	}
	if err := json.Unmarshal(plaintext, &value); err != nil {
		return nil, errors.New("unsupported format")
	}
	if !validClient(value.ClientID) {
		return nil, errCredentialClient
	}
	server, ok := value.Server.(string)
	if !ok {
		return nil, errors.New("unsupported format")
	}
	out := &Credentials{Server: server, GatewayKey: value.GatewayKey, ClientID: value.ClientID, DeviceGrant: value.DeviceGrant}
	// TS 内核写的文件没有 userId；Go 的 login 记下它，serve 据此拒绝别的用户留下的文件
	if userID, ok := value.UserID.(string); ok {
		out.UserID = userID
	}
	if len(value.Tokens) > 0 {
		out.Tokens = parseTokenSet(value.Tokens)
	}
	return out, nil
}

func writeCredentials(file string, dataKey []byte, value *Credentials) error {
	plaintext, err := json.Marshal(value)
	if err != nil {
		return err
	}
	ciphertext, nonce, err := Seal(dataKey, plaintext)
	if err != nil {
		return err
	}
	data, err := json.MarshalIndent(envelope{Version: 1, Nonce: base64.StdEncoding.EncodeToString(nonce), Ciphertext: base64.StdEncoding.EncodeToString(ciphertext)}, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	temporary := fmt.Sprintf("%s.%s.tmp", file, uuid.NewString())
	defer os.Remove(temporary)
	if err := os.WriteFile(temporary, append(data, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(temporary, file)
}
