package host

import (
	"bytes"
	"encoding/base64"
	"strings"
	"testing"
)

var key = base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32))

func TestReadInitNormalisesAndRequiresTheToken(t *testing.T) {
	init, err := ReadInit(strings.NewReader(`{"type":"init","serverUrl":"HTTPS://Server.Invalid/","userId":"u","dataKey":"` + key + `","token":"t"}` + "\n"))
	if err != nil {
		t.Fatal(err)
	}
	if init.ServerURL != "https://server.invalid" || init.DeviceName != "desktop" || init.ClientVersion != "unknown" || init.Platform != "desktop" || init.Token != "t" {
		t.Fatalf("defaults not applied: %+v", init)
	}
	for _, line := range []string{
		`{"type":"init","scheduleBackground":true,"token":"t","dataKey":"` + key + `"}`,
		`{"type":"init","dataKey":"` + key + `"}`,              // 没有 token
		`{"type":"ready","dataKey":"` + key + `","token":"t"}`, // 不是 init
		`not json`,
		`{"type":"init","serverUrl":"ftp://x","dataKey":"` + key + `","token":"t"}`, // 地址不合法
	} {
		if _, err := ReadInit(strings.NewReader(line + "\n")); err == nil {
			t.Fatalf("accepted %s", line)
		}
	}
	// 最后一行没有换行也要能读
	if _, err := ReadInit(strings.NewReader(`{"type":"init","dataKey":"` + key + `","token":"t"}`)); err != nil {
		t.Fatal(err)
	}
}

func TestLoginInitAndSaveLineShareOneReader(t *testing.T) {
	// 宿主可能把 init 和 save 两行一起写进管道：第一行读完后第二行不能丢在缓冲里
	reader := NewReader(strings.NewReader(`{"type":"init"}` + "\n" + `{"type":"save","profileDir":"/p","dataKey":"` + key + `"}` + "\n"))
	init, err := ReadLoginInit(reader)
	if err != nil || init.DataKey != "" {
		t.Fatalf("login init without a key: %+v %v", init, err)
	}
	line, err := ReadLine(reader)
	if err != nil {
		t.Fatal(err)
	}
	save, err := ParseSave(line)
	if err != nil || save.ProfileDir != "/p" || len(save.DataKeyBytes()) != 32 {
		t.Fatalf("save: %+v %v", save, err)
	}
	if _, err := ReadLine(reader); err == nil {
		t.Fatal("expected EOF after the last line")
	}
	// init 里给了密钥就必须是 32 字节
	if _, err := ReadLoginInit(NewReader(strings.NewReader(`{"type":"init","dataKey":"c2hvcnQ="}` + "\n"))); err == nil {
		t.Fatal("short key accepted")
	}
	for _, bad := range []string{`{"type":"init"}`, `{"type":"save","dataKey":"` + key + `"}`, `{"type":"save","profileDir":"/p","dataKey":"c2hvcnQ="}`, `{"type":"save"`} {
		if _, err := ParseSave([]byte(bad)); err == nil {
			t.Fatalf("accepted save line %s", bad)
		}
	}
}

func TestReadKeyInitRequiresTheKey(t *testing.T) {
	if _, err := ReadKeyInit(strings.NewReader(`{"type":"init"}` + "\n")); err == nil {
		t.Fatal("missing key accepted")
	}
	init, err := ReadKeyInit(strings.NewReader(`{"type":"init","dataKey":"` + key + `"}` + "\n"))
	if err != nil {
		t.Fatal(err)
	}
	if raw, err := init.DataKeyBytes(); err != nil || len(raw) != 32 {
		t.Fatalf("key: %v %d", err, len(raw))
	}
}

func TestWriteReadyCarriesOnlyVersionAndPort(t *testing.T) {
	var out bytes.Buffer
	if err := WriteReady(&out, "1.2.3", 4321, ""); err != nil {
		t.Fatal(err)
	}
	if out.String() != `{"event":"ready","port":4321,"version":"1.2.3"}`+"\n" {
		t.Fatalf("ready line: %q", out.String())
	}
	// init 交来凭据时报出它有没有落盘；只有这一个词，没有凭据本身
	out.Reset()
	if err := WriteReady(&out, "1.2.3", 4321, "unsaved"); err != nil {
		t.Fatal(err)
	}
	if out.String() != `{"credentials":"unsaved","event":"ready","port":4321,"version":"1.2.3"}`+"\n" {
		t.Fatalf("ready line: %q", out.String())
	}
}
