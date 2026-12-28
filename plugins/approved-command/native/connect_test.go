package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestConnectCopiesBytesBothWays(t *testing.T) {
	dir := tempDir(t)
	path := filepath.Join(dir, "connect.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	input := []byte("line one\nline two\x00\xff")
	response := []byte("reply\x00\xfe\n")
	gotInput := make(chan []byte, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			gotInput <- nil
			return
		}
		defer conn.Close()
		data, _ := io.ReadAll(conn)
		gotInput <- data
		_, _ = conn.Write(response)
	}()
	var out bytes.Buffer
	if err := runConnect(path, bytes.NewReader(input), &out); err != nil {
		t.Fatalf("runConnect: %v", err)
	}
	if !bytes.Equal(out.Bytes(), response) {
		t.Fatalf("output %q want %q", out.Bytes(), response)
	}
	if data := <-gotInput; !bytes.Equal(data, input) {
		t.Fatalf("server got %q want %q", data, input)
	}
}

func TestConnectExitsWhenSocketEndsWhileStdinOpen(t *testing.T) {
	dir := tempDir(t)
	path := filepath.Join(dir, "connect.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	serverDone := make(chan struct{})
	go func() {
		defer close(serverDone)
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		_ = conn.Close()
	}()
	pr, pw := io.Pipe()
	defer pw.Close()
	done := make(chan error, 1)
	go func() {
		done <- runConnect(path, pr, &bytes.Buffer{})
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("runConnect: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("runConnect did not exit when the socket ended while stdin stayed open")
	}
	<-serverDone
}

func TestConnectFailureLineAndArguments(t *testing.T) {
	dir := tempDir(t)
	err := runConnect(filepath.Join(dir, "missing.sock"), strings.NewReader(""), &bytes.Buffer{})
	if err == nil {
		t.Fatal("expected connect failure")
	}
	msg := err.Error()
	if strings.Contains(msg, "\n") {
		t.Fatalf("failure must be one line: %q", msg)
	}
	if !strings.Contains(msg, "not installed or not running on this machine") {
		t.Fatalf("missing explanation: %q", msg)
	}
	if !strings.Contains(msg, "systemctl status notrecode-approved-command.socket") {
		t.Fatalf("missing next step: %q", msg)
	}
	if err := run([]string{"connect", "extra"}); err == nil || !strings.Contains(err.Error(), "takes no arguments") {
		t.Fatalf("extra argument: %v", err)
	}
}

func TestConnectIgnoresEnvironmentAndFiles(t *testing.T) {
	dir := tempDir(t)
	path := filepath.Join(dir, "env.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	reached := make(chan struct{}, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		_ = conn.Close()
		reached <- struct{}{}
	}()
	// If connect read an environment variable or a file for the socket path,
	// it would reach this listener instead of the constant path it uses.
	for _, name := range []string{
		"NOTRECODE_APPROVED_COMMAND_SOCKET",
		"APPROVED_COMMAND_SOCKET",
		"NOTRECODE_SOCKET",
	} {
		t.Setenv(name, path)
	}
	if defaultSocket != "/run/notrecode-approved-command.sock" {
		t.Fatalf("defaultSocket = %q", defaultSocket)
	}
	done := make(chan error, 1)
	go func() {
		done <- run([]string{"connect"})
	}()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("connect found a helper it must not reach in a test container")
		}
		if err.Error() != connectFailureLine {
			t.Fatalf("failure line %q, want %q", err.Error(), connectFailureLine)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("connect did not fail fast when no helper runs on this machine")
	}
	select {
	case <-reached:
		t.Fatal("connect used an environment variable or a file for its socket path")
	case <-time.After(200 * time.Millisecond):
	}
}

func TestConnectDroppedClientEndsWaitingRequest(t *testing.T) {
	env := newTestEnv(t)
	path := filepath.Join(env.sockDir, "connect-wait.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	serverDone := make(chan struct{})
	go func() {
		defer close(serverDone)
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		env.svc.handleConn(conn, env.cfg.UID)
	}()
	var out bytes.Buffer
	// Stdin ends right after the request, so connect closes only its writing
	// side while the helper is waiting for an approve or refuse line.
	err = runConnect(path, strings.NewReader(requestRaw("demo.service", "waiting")), &out)
	if err != nil {
		t.Fatalf("runConnect: %v", err)
	}
	<-serverDone
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected pending and refused lines, got %q", out.String())
	}
	var pending pendingMessage
	if err := json.Unmarshal([]byte(lines[0]), &pending); err != nil || pending.Op != "pending" {
		t.Fatalf("first line not pending: %q (%v)", lines[0], err)
	}
	var refusal refusedMessage
	if err := json.Unmarshal([]byte(lines[1]), &refusal); err != nil || refusal.Op != "refused" || refusal.Code != codeDropped {
		t.Fatalf("second line not dropped refusal: %q (%v)", lines[1], err)
	}
	if len(env.startCalls()) != 0 {
		t.Fatal("start was called")
	}
	// The pending request was forgotten and the pause is set.
	c2 := env.dial(env.cfg.UID)
	c2.sendRaw(requestRaw("demo.service", "again"))
	if msg := c2.readRefusal(); msg.Code != codeWait {
		t.Fatalf("expected wait after dropped pending, got %s", msg.Code)
	}
	env.clock.advance(31 * time.Second)
	// A fresh request after the pause is accepted again.
	c := env.dial(env.cfg.UID)
	_, _ = env.requestAndPending(c, "demo.service", "after pause")
}
