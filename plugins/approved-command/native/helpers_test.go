package main

import (
	"bufio"
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func tempDir(t *testing.T) string {
	t.Helper()
	if os.Geteuid() != 0 {
		t.Skip("ownership tests need root in a throwaway container")
	}
	dir, err := os.MkdirTemp("/run", "ac-test-")
	if err != nil {
		t.Fatalf("mkdir temp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	return dir
}

func writeFile(t *testing.T, path string, data []byte, perm os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, data, perm); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
	if err := os.Chmod(path, perm); err != nil {
		t.Fatalf("chmod %s: %v", path, err)
	}
}

type fakeClock struct {
	mu  sync.Mutex
	now time.Duration
	err error
}

func (f *fakeClock) Now() (time.Duration, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.now, f.err
}

func (f *fakeClock) advance(d time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.now += d
}

func (f *fakeClock) set(d time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.now = d
}

func (f *fakeClock) setErr(err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.err = err
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

func (s *syncBuffer) bytesCopy() []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]byte(nil), s.b.Bytes()...)
}

type startCall struct {
	argv []string
	env  []string
}

type testEnv struct {
	t          *testing.T
	root       string
	sockDir    string
	paths      paths
	cfg        config
	state      loadedState
	approver   *ecdsa.PrivateKey
	clock      *fakeClock
	logBuf     *syncBuffer
	svc        *service
	mu         sync.Mutex
	calls      []startCall
	startFn    startFunc
	sockCount  int
	unitFile   string
	program    string
	argFile    string
	parentDir  string
	fakeScript string
}

func defaultStartRecorder() startFunc {
	return func(argv []string, env []string, timeout time.Duration, onStarted func(), emit func(text string)) (int, bool, error) {
		onStarted()
		emit("hello\\x0a")
		return 7, true, nil
	}
}

func defaultFakeSystemctl(unitFile, program, argFile string) string {
	return fmt.Sprintf(`#!/bin/sh
if [ "$1" = "show" ]; then
cat <<'EOF'
LoadState=loaded
NeedDaemonReload=no
FragmentPath=%s
SourcePath=
DropInPaths=
EnvironmentFiles=
WorkingDirectory=
ExecStart={ path=%s ; argv[]=%s %s ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }
EOF
exit 0
fi
exit 9
`, unitFile, program, program, argFile)
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	root := tempDir(t)
	// The helper folder path itself must be 0700 root; keep a parent so the
	// root folder is inside it.
	base := filepath.Join(root, "etc")
	if err := os.Mkdir(base, 0o700); err != nil {
		t.Fatalf("mkdir base: %v", err)
	}
	configRoot := filepath.Join(base, "notrecode-approved-command")
	unitDir := filepath.Join(base, "units")
	if err := os.MkdirAll(unitDir, 0o755); err != nil {
		t.Fatalf("mkdir units: %v", err)
	}
	unitFile := filepath.Join(unitDir, "demo.service")
	program := filepath.Join(base, "program")
	argFile := filepath.Join(base, "argfile")
	writeFile(t, unitFile, []byte("unit\n"), 0o644)
	writeFile(t, program, []byte("program\n"), 0o755)
	writeFile(t, argFile, []byte("arg\n"), 0o644)
	sockDir := filepath.Join(root, "sock")
	if err := os.Mkdir(sockDir, 0o700); err != nil {
		t.Fatalf("mkdir sock: %v", err)
	}
	script := filepath.Join(base, "systemctl")
	writeFile(t, script, []byte(defaultFakeSystemctl(unitFile, program, argFile)), 0o755)
	cfg := config{Machine: "test-machine", UID: 4242, Units: []string{"demo.service", "other.service"}}
	_, helperPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	approver, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pub := helperPriv.Public().(ed25519.PublicKey)
	env := &testEnv{
		t:          t,
		root:       root,
		sockDir:    sockDir,
		paths:      paths{Root: configRoot, Socket: filepath.Join(sockDir, "socket"), Systemctl: script},
		cfg:        cfg,
		state:      loadedState{cfg: cfg, approver: &approver.PublicKey, helperKey: helperPriv, machineKey: helperFingerprint(pub)},
		approver:   approver,
		clock:      &fakeClock{now: 1000 * time.Second},
		logBuf:     &syncBuffer{},
		startFn:    defaultStartRecorder(),
		unitFile:   unitFile,
		program:    program,
		argFile:    argFile,
		parentDir:  unitDir,
		fakeScript: script,
	}
	env.svc = newService(env.paths, env.state, env.clock, wrapStart(env), &eventLogger{w: env.logBuf})
	t.Cleanup(func() { _ = os.RemoveAll(root) })
	return env
}

func wrapStart(e *testEnv) startFunc {
	return func(argv []string, envList []string, timeout time.Duration, onStarted func(), emit func(string)) (int, bool, error) {
		e.mu.Lock()
		e.calls = append(e.calls, startCall{argv: append([]string(nil), argv...), env: append([]string(nil), envList...)})
		e.mu.Unlock()
		return e.startFn(argv, envList, timeout, onStarted, emit)
	}
}

func (e *testEnv) resetService() {
	e.mu.Lock()
	e.calls = nil
	e.mu.Unlock()
	e.svc = newService(e.paths, e.state, e.clock, wrapStart(e), &eventLogger{w: e.logBuf})
}

func (e *testEnv) startCalls() []startCall {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := make([]startCall, len(e.calls))
	copy(out, e.calls)
	return out
}

func (e *testEnv) setStart(fn startFunc) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.startFn = fn
}

type client struct {
	conn net.Conn
	r    *bufio.Reader
}

func (e *testEnv) dial(peerUID uint32) *client {
	e.t.Helper()
	e.mu.Lock()
	e.sockCount++
	n := e.sockCount
	e.mu.Unlock()
	path := filepath.Join(e.sockDir, fmt.Sprintf("s%d", n))
	listener, err := net.Listen("unix", path)
	if err != nil {
		e.t.Fatalf("listen: %v", err)
	}
	accepted := make(chan struct{})
	go func() {
		srv, err := listener.Accept()
		_ = listener.Close()
		if err != nil {
			close(accepted)
			return
		}
		close(accepted)
		e.svc.handleConn(srv, peerUID)
	}()
	conn, err := net.Dial("unix", path)
	if err != nil {
		e.t.Fatalf("dial: %v", err)
	}
	<-accepted
	e.t.Cleanup(func() { _ = conn.Close() })
	return &client{conn: conn, r: bufio.NewReader(conn)}
}

func (c *client) sendRaw(raw string) {
	c.conn.Write([]byte(raw))
}

func (c *client) sendJSON(v any) {
	data, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	data = append(data, '\n')
	if _, err := c.conn.Write(data); err != nil {
		panic(err)
	}
}

func (c *client) readLine() ([]byte, error) {
	return readLine(c.r)
}

func (c *client) readRefusal() refusedMessage {
	line, err := c.readLine()
	if err != nil {
		panic(fmt.Sprintf("read refusal: %v", err))
	}
	var msg refusedMessage
	if err := json.Unmarshal(line, &msg); err != nil {
		panic(fmt.Sprintf("decode refusal: %v line=%s", err, line))
	}
	if msg.Op != "refused" {
		panic(fmt.Sprintf("expected refused, got %s", line))
	}
	if msg.Code == "" || msg.Message == "" {
		panic(fmt.Sprintf("refusal needs a code and a message: %s", line))
	}
	return msg
}

func (c *client) readPending() (pendingMessage, []byte) {
	line, err := c.readLine()
	if err != nil {
		panic(fmt.Sprintf("read pending: %v", err))
	}
	var msg pendingMessage
	if err := json.Unmarshal(line, &msg); err != nil {
		panic(fmt.Sprintf("decode pending: %v line=%s", err, line))
	}
	if msg.Op != "pending" {
		panic(fmt.Sprintf("expected pending, got %s", line))
	}
	signed, err := base64.StdEncoding.DecodeString(msg.Request)
	if err != nil {
		panic(fmt.Sprintf("decode request: %v", err))
	}
	return msg, signed
}

func signBytesDER(priv *ecdsa.PrivateKey, bytesToSign []byte) []byte {
	digest := sha256.Sum256(bytesToSign)
	sig, err := ecdsa.SignASN1(rand.Reader, priv, digest[:])
	if err != nil {
		panic(err)
	}
	return sig
}

func signBytesBase64(priv *ecdsa.PrivateKey, bytesToSign []byte) string {
	return base64.StdEncoding.EncodeToString(signBytesDER(priv, bytesToSign))
}

func requestRaw(unit, reason string) string {
	return fmt.Sprintf(`{"v":1,"op":"request","kind":"systemctl-restart","unit":%q,"reason":%q}`+"\n", unit, reason)
}

func (e *testEnv) requestAndPending(c *client, unit, reason string) (pendingMessage, []byte) {
	c.sendRaw(requestRaw(unit, reason))
	return c.readPending()
}

func (e *testEnv) approveGood(c *client, signed []byte) {
	c.sendJSON(map[string]any{"op": "approve", "signature": signBytesBase64(e.approver, signed)})
}

func (e *testEnv) readUntilExit(c *client) (started bool, outputs []string, exitCode int) {
	for {
		line, err := c.readLine()
		if err != nil {
			e.t.Fatalf("read until exit: %v", err)
		}
		var head struct {
			Op   string `json:"op"`
			Text string `json:"text"`
			Code int    `json:"code"`
		}
		if err := json.Unmarshal(line, &head); err != nil {
			e.t.Fatalf("decode message: %v (%s)", err, line)
		}
		switch head.Op {
		case "started":
			started = true
		case "output":
			outputs = append(outputs, head.Text)
		case "exit":
			return started, outputs, head.Code
		default:
			e.t.Fatalf("unexpected message: %s", line)
		}
	}
}

func (e *testEnv) logLines() []map[string]any {
	data := e.logBuf.bytesCopy()
	var out []map[string]any
	for _, line := range bytes.Split(bytes.TrimSpace(data), []byte("\n")) {
		if len(line) == 0 {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal(line, &m); err != nil {
			e.t.Fatalf("bad log line %q: %v", line, err)
		}
		out = append(out, m)
	}
	return out
}
