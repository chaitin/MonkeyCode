// [INPUT]: 依赖完整 hello、challenge 和 Ed25519 密钥。
// [OUTPUT]: 提供覆盖协议能力的固定顺序证明输入、签名和验证。
// [POS]: 上线证明的唯一编码；用途前缀与字段顺序由共享测试向量固定。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package tunnel

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
)

const ProofPurpose = "monkeyai.endpoint.proof.v1"

// ProofInput 使用固定数组而非对象，避免 JSON 对象成员顺序影响跨语言签名。
// 字符串使用 encoding/json 的转义，包括 <、>、&、U+2028 与 U+2029。
func ProofInput(h Hello, c Challenge) ([]byte, error) {
	if h.Validate() != nil || c.Validate() != nil {
		return nil, ErrMessage
	}
	return json.Marshal([]any{ProofPurpose,
		[]any{h.Version, h.Channel, h.Intent, h.MachineID, h.PublicKey, h.BootID, h.DisplayName, h.Platform, h.Arch, h.DeploymentMode, h.LeaseEpoch, h.RestoreRevoked, h.Protocols.ACP, h.Protocols.RuntimeAPI},
		[]any{c.ServerID, c.OwnerID, c.ID, c.Nonce, c.TTLMS, c.ServerTime, c.GrantID, c.RegistrationVersion},
	})
}
func Sign(h Hello, c Challenge, key ed25519.PrivateKey) (Proof, error) {
	if len(key) != ed25519.PrivateKeySize {
		return Proof{}, ErrMessage
	}
	input, err := ProofInput(h, c)
	if err != nil {
		return Proof{}, err
	}
	if base64.RawURLEncoding.EncodeToString(key.Public().(ed25519.PublicKey)) != h.PublicKey {
		return Proof{}, ErrMessage
	}
	return Proof{Type: "proof", ChallengeID: c.ID, Signature: base64.RawURLEncoding.EncodeToString(ed25519.Sign(key, input))}, nil
}
func Verify(h Hello, c Challenge, p Proof) error {
	if p.Type != "proof" || p.ChallengeID != c.ID {
		return failure("invalid_device_proof")
	}
	key, keyOK := base64Bytes(h.PublicKey, ed25519.PublicKeySize)
	sig, sigOK := base64Bytes(p.Signature, ed25519.SignatureSize)
	input, err := ProofInput(h, c)
	if err != nil || !keyOK || !sigOK || !ed25519.Verify(ed25519.PublicKey(key), input, sig) {
		return failure("invalid_device_proof")
	}
	return nil
}
