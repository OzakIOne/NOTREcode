package main

import (
	"os"
	"strings"
	"testing"
)

func TestReadmeDocumentsPublicKeyLimitsAndConnect(t *testing.T) {
	data, err := os.ReadFile("README.md")
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	for _, want := range []string{
		"machine-public-key",
		"files a service opens by itself",
		`sh -c "..."`,
		"Requires=",
		"PartOf=",
		"Wants=",
		"`connect`",
		"systemctl status notrecode-approved-command.socket",
		"LISTEN_PID",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("README.md does not mention %q", want)
		}
	}
}
