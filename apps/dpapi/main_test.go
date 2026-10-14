package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"strings"
	"testing"
)

func encode(value []byte) string {
	return base64.StdEncoding.EncodeToString(value) + "\n"
}

func TestRunRoundTripsBase64ThroughTheDecryptor(t *testing.T) {
	var stdout bytes.Buffer
	var seen []byte
	err := run(strings.NewReader(encode([]byte("ciphertext"))), &stdout, func(encrypted []byte) ([]byte, error) {
		seen = encrypted
		return []byte("cleartext-key"), nil
	})
	if err != nil {
		t.Fatalf("run returned %v", err)
	}
	if string(seen) != "ciphertext" {
		t.Fatalf("decryptor received %q", seen)
	}
	plain, err := base64.StdEncoding.DecodeString(strings.TrimSpace(stdout.String()))
	if err != nil {
		t.Fatalf("stdout is not base64: %v", err)
	}
	if string(plain) != "cleartext-key" {
		t.Fatalf("stdout decoded to %q", plain)
	}
}

func TestRunRejectsBadInput(t *testing.T) {
	oversized := encode(bytes.Repeat([]byte("A"), maxPayload))
	cases := map[string]string{
		"empty":       "",
		"whitespace":  "   \n",
		"not base64":  "not base64 at all\n",
		"empty value": "\n",
		"too large":   oversized,
	}
	for name, input := range cases {
		t.Run(name, func(t *testing.T) {
			var stdout bytes.Buffer
			err := run(strings.NewReader(input), &stdout, func([]byte) ([]byte, error) {
				t.Fatal("the decryptor must not be reached")
				return nil, nil
			})
			if err == nil {
				t.Fatal("expected an error")
			}
			if stdout.Len() != 0 {
				t.Fatalf("wrote %q to stdout", stdout.String())
			}
		})
	}
}

func TestRunReportsDecryptorFailures(t *testing.T) {
	failure := errors.New("cannot decrypt")
	var stdout bytes.Buffer
	err := run(strings.NewReader(encode([]byte("ciphertext"))), &stdout, func([]byte) ([]byte, error) { return nil, failure })
	if !errors.Is(err, failure) {
		t.Fatalf("run returned %v", err)
	}
	if stdout.Len() != 0 {
		t.Fatalf("wrote %q to stdout", stdout.String())
	}
}

func TestRunRefusesEmptyPlaintext(t *testing.T) {
	var stdout bytes.Buffer
	err := run(strings.NewReader(encode([]byte("ciphertext"))), &stdout, func([]byte) ([]byte, error) { return nil, nil })
	if err == nil {
		t.Fatal("expected an error")
	}
	if stdout.Len() != 0 {
		t.Fatalf("wrote %q to stdout", stdout.String())
	}
}
