// [INPUT]: 依赖 Node 标准密码库生成的固定签名向量与 Go 消息编码。
// [OUTPUT]: 验证跨语言签名、消息篡改、只绑定的零执行授权版本和严格输入边界。
// [POS]: 设备握手的互通回归，与 TypeScript 使用同一组向量。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package tunnel

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSharedProofVectors(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "packages", "contract", "vectors", "device-proof.json"))
	if err != nil {
		t.Fatal(err)
	}
	var vectors []struct {
		Hello     json.RawMessage `json:"hello"`
		Challenge json.RawMessage `json:"challenge"`
		Input     string          `json:"input"`
		Signature string          `json:"signature"`
	}
	if json.Unmarshal(data, &vectors) != nil {
		t.Fatal("invalid vectors")
	}
	for _, vector := range vectors {
		var h Hello
		var c Challenge
		if Decode(vector.Hello, &h) != nil || Decode(vector.Challenge, &c) != nil {
			t.Fatal("decode failed")
		}
		input, err := ProofInput(h, c)
		if err != nil {
			t.Fatal(err)
		}
		if base64.RawURLEncoding.EncodeToString(input) != vector.Input {
			t.Fatalf("encoding differs: %s", input)
		}
		proof := Proof{Type: "proof", ChallengeID: c.ID, Signature: vector.Signature}
		if err := Verify(h, c, proof); err != nil {
			t.Fatal(err)
		}
		for _, field := range []string{"acp", "runtime_api"} {
			changed := h
			changed.Protocols = h.Protocols.clone()
			if field == "acp" {
				changed.Protocols.ACP = []uint64{2}
			} else {
				changed.Protocols.RuntimeAPI = []uint64{2}
			}
			if Verify(changed, c, proof) == nil {
				t.Fatal("unsigned protocol capabilities", field)
			}
		}
		h.DisplayName += " changed"
		if Verify(h, c, proof) == nil {
			t.Fatal("unsigned display name")
		}
		h.DisplayName = strings.TrimSuffix(h.DisplayName, " changed")
		c.GrantID = "77777777-7777-4777-8777-777777777777"
		if Verify(h, c, proof) == nil {
			t.Fatal("unsigned grant binding")
		}
	}
}

func TestReadyZeroGrantVersionOnlyForIdentityBinding(t *testing.T) {
	for _, intent := range []string{"bind_identity", "publish", "attach"} {
		t.Run(intent, func(t *testing.T) {
			hello := Hello{Intent: intent, MachineID: "machine", Channel: "control"}
			challenge := Challenge{ServerID: "server", RegistrationVersion: 1}
			ready := Ready{Type: "ready", Bound: true, ServerID: "server", MachineID: "machine", RegistrationVersion: 1}
			if intent != "bind_identity" {
				ready.LeaseEpoch = 1
				ready.Addresses = &Addresses{HTTPBase: "https://control.test/proxy/", FilesBase: "https://files.test/"}
			}
			if intent == "attach" {
				hello.Channel, hello.LeaseEpoch = "data", 1
			}
			if accepted := ready.Validate(hello, challenge) == nil; accepted != (intent == "bind_identity") {
				t.Fatal("zero grant version crossed the binding boundary")
			}
			ready.GrantVersion = 1
			if err := ready.Validate(hello, challenge); err != nil {
				t.Fatal("existing execution authorization rejected", err)
			}
		})
	}
}

func TestProtocolVersionsAreBoundedAndOrdered(t *testing.T) {
	for _, raw := range []string{
		`{}`, `{"acp":[],"runtime_api":[1]}`, `{"acp":[1],"runtime_api":null}`,
		`{"acp":[1],"runtime_api":[1],"other":[1]}`,
		`{"acp":[1],"ACP":[1],"runtime_api":[1]}`,
		`{"acp":[1],"acp":[2],"runtime_api":[1]}`,
		`{"acp":[1,1],"runtime_api":[1]}`, `{"acp":[2,1],"runtime_api":[1]}`,
		`{"acp":[0],"runtime_api":[1]}`, `{"acp":[-1],"runtime_api":[1]}`,
		`{"acp":[1.5],"runtime_api":[1]}`, `{"acp":["1"],"runtime_api":[1]}`,
		`{"acp":[65536],"runtime_api":[1]}`, `{"acp":[9007199254740992],"runtime_api":[1]}`,
		`{"acp":[1,2,3,4,5,6,7,8,9],"runtime_api":[1]}`,
	} {
		var protocols ProtocolVersions
		if Decode([]byte(raw), &protocols) == nil && protocols.Validate() == nil {
			t.Fatalf("invalid protocol declaration accepted: %s", raw)
		}
	}
	var protocols ProtocolVersions
	if err := Decode([]byte(`{"acp":[1,65535],"runtime_api":[1]}`), &protocols); err != nil || protocols.Validate() != nil {
		t.Fatal("valid declaration rejected", err)
	}
	first := SupportedProtocols()
	first.ACP[0] = 2
	if SupportedProtocols().ACP[0] != ACPVersion {
		t.Fatal("caller mutated the runtime's supported versions")
	}
}
func TestStrictWireJSON(t *testing.T) {
	good := `{"type":"ready_ack","registration_version":1,"lease_epoch":2}`
	var ack Acknowledge
	if Decode([]byte(good), &ack) != nil {
		t.Fatal("valid ack rejected")
	}
	if Decode([]byte(`{"type":"ready_ack","registration_version":0}`), &ack) != nil || ack.LeaseEpoch != 0 {
		t.Fatal("optional fields leaked from previous message")
	}
	for _, bad := range []string{
		`{"type":"ready_ack","registration_version":null}`,
		`{"type":"ready_ack","registration_version":-1}`,
		`{"type":"ready_ack","registration_version":9007199254740992}`,
		`{"type":"ready_ack","registration_version":1,"registration_version":2}`,
		`{"type":"ready_ack","Registration_Version":1}`,
		`{"type":"ready_ack","registration_version":1,"role":"capability"}`,
		`{"type":"\ud800","registration_version":1}`, good + good,
	} {
		if Decode([]byte(bad), &ack) == nil {
			t.Fatalf("invalid message accepted: %s", bad)
		}
	}
	if Decode([]byte(strings.Repeat(" ", HandshakeLimit)+good), &ack) == nil {
		t.Fatal("unbounded frame accepted")
	}
}
func FuzzDecodeHandshake(f *testing.F) {
	f.Add([]byte(`{"type":"ready_ack","registration_version":0}`))
	f.Add([]byte(`{"type":"\ud800"}`))
	f.Add([]byte(`null`))
	f.Fuzz(func(t *testing.T, data []byte) {
		var h Hello
		_ = Decode(data, &h)
		var c Challenge
		_ = Decode(data, &c)
		var r Ready
		_ = Decode(data, &r)
	})
}
