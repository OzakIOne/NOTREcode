package main

import (
	"bufio"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWrongPeerUIDBeforeReadingBytes(t *testing.T) {
	env := newTestEnv(t)
	c := env.dial(env.cfg.UID + 1)
	_ = c.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	start := time.Now()
	msg := c.readRefusal()
	if msg.Code != codeWrongUser {
		t.Fatalf("got %s", msg.Code)
	}
	if time.Since(start) > time.Second {
		t.Fatal("wrong peer was not refused before waiting for a line")
	}
}

func TestFirstLineReadDeadline(t *testing.T) {
	env := newTestEnv(t)
	env.svc.firstLineTimeout = 50 * time.Millisecond
	c := env.dial(env.cfg.UID)
	_ = c.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	msg := c.readRefusal()
	if msg.Code != codeTimeout {
		t.Fatalf("got %s", msg.Code)
	}
	if len(env.startCalls()) != 0 {
		t.Fatal("start was called")
	}
}

func waitOpenConns(t *testing.T, env *testEnv, want int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		env.svc.connsMu.Lock()
		got := env.svc.openConns
		env.svc.connsMu.Unlock()
		if got == want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("open connections = %d, want %d", got, want)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

func TestConnectionLimitAnswersBusyAndCloses(t *testing.T) {
	env := newTestEnv(t)
	env.svc.maxConnections = 2
	env.svc.firstLineTimeout = 2 * time.Second
	c1 := env.dial(env.cfg.UID)
	c2 := env.dial(env.cfg.UID)
	waitOpenConns(t, env, 2)
	c3 := env.dial(env.cfg.UID)
	_ = c3.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	msg := c3.readRefusal()
	if msg.Code != codeBusy {
		t.Fatalf("got %s", msg.Code)
	}
	_ = c3.conn.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := c3.readLine(); err == nil {
		t.Fatal("extra connection was not closed after busy")
	}
	_ = c1.conn.Close()
	_ = c2.conn.Close()
	waitOpenConns(t, env, 0)
}

func TestWriteDeadlineOnPending(t *testing.T) {
	env := newTestEnv(t)
	env.svc.writeTimeout = 50 * time.Millisecond
	serverConn, clientConn := net.Pipe()
	defer clientConn.Close()
	done := make(chan struct{})
	go func() {
		defer close(done)
		env.svc.handleConn(serverConn, env.cfg.UID)
	}()
	go func() {
		_, _ = clientConn.Write([]byte(requestRaw("demo.service", "no reader")))
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("handleConn blocked on a write with no reader")
	}
	if len(env.startCalls()) != 0 {
		t.Fatal("start was called")
	}
}

func TestStoppedReaderDoesNotBlockStartedCommand(t *testing.T) {
	env := newTestEnv(t)
	env.svc.writeTimeout = 2 * time.Second
	marker := filepath.Join(env.root, "command-finished")
	script := strings.Replace(defaultFakeSystemctl(env.unitFile, env.program, env.argFile), "exit 9", "head -c 200000 /dev/zero | tr '\\0' 'x'\nprintf done > "+marker+"\nexit 0", 1)
	writeFile(t, env.fakeScript, []byte(script), 0o755)
	env.setStart(runStart)

	serverConn, clientConn := net.Pipe()
	defer clientConn.Close()
	serverDone := make(chan struct{})
	go func() {
		defer close(serverDone)
		env.svc.handleConn(serverConn, env.cfg.UID)
	}()
	reader := bufio.NewReader(clientConn)
	go func() {
		_, _ = clientConn.Write([]byte(requestRaw("demo.service", "stop reading")))
	}()
	line, err := readLine(reader)
	if err != nil {
		t.Fatalf("read pending: %v", err)
	}
	var pending pendingMessage
	if err := json.Unmarshal(line, &pending); err != nil || pending.Op != "pending" {
		t.Fatalf("bad pending: %s", line)
	}
	signed, err := base64.StdEncoding.DecodeString(pending.Request)
	if err != nil {
		t.Fatal(err)
	}
	approve, _ := json.Marshal(map[string]any{"op": "approve", "signature": signBytesBase64(env.approver, signed)})
	go func() {
		_, _ = clientConn.Write(append(approve, '\n'))
	}()
	// From here on the asker never reads again.
	deadline := time.Now().Add(time.Second)
	for {
		if data, err := os.ReadFile(marker); err == nil && string(data) == "done" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("command was blocked by an asker that stopped reading")
		}
		time.Sleep(5 * time.Millisecond)
	}
	select {
	case <-serverDone:
	case <-time.After(4 * time.Second):
		t.Fatal("handleConn did not finish after the command")
	}
}

func TestFullOutputQueueStillSendsExit(t *testing.T) {
	env := newTestEnv(t)
	emitted := make(chan struct{})
	env.setStart(func(argv []string, envList []string, timeout time.Duration, onStarted func(), emit func(string)) (int, bool, error) {
		onStarted()
		for i := 0; i < 200; i++ {
			emit("line")
		}
		close(emitted)
		return 3, true, nil
	})
	c := env.dial(env.cfg.UID)
	_, signed := env.requestAndPending(c, "demo.service", "many outputs")
	env.approveGood(c, signed)
	select {
	case <-emitted:
	case <-time.After(2 * time.Second):
		t.Fatal("start was blocked by a reader that had not read yet")
	}
	started, _, code := env.readUntilExit(c)
	if !started {
		t.Fatal("no started message")
	}
	if code != 3 {
		t.Fatalf("exit code = %d, want 3", code)
	}
}

func TestDroppedOutputNoticeBeforeExit(t *testing.T) {
	env := newTestEnv(t)
	emitted := make(chan struct{})
	env.setStart(func(argv []string, envList []string, timeout time.Duration, onStarted func(), emit func(string)) (int, bool, error) {
		onStarted()
		for i := 0; i < 200; i++ {
			emit("line")
		}
		close(emitted)
		return 5, true, nil
	})
	c := env.dial(env.cfg.UID)
	_, signed := env.requestAndPending(c, "demo.service", "slow reader")
	env.approveGood(c, signed)
	select {
	case <-emitted:
	case <-time.After(2 * time.Second):
		t.Fatal("start was blocked by a slow reader")
	}
	started, outputs, code := env.readUntilExit(c)
	if !started {
		t.Fatal("no started message")
	}
	if code != 5 {
		t.Fatalf("exit code = %d, want 5", code)
	}
	if len(outputs) == 0 || !strings.Contains(outputs[len(outputs)-1], "left out") {
		t.Fatalf("last output before exit should say some output was left out, got %q", outputs)
	}
}

func TestStartTimeoutEndsConnectionWithoutExit(t *testing.T) {
	env := newTestEnv(t)
	env.svc.startTimeout = 150 * time.Millisecond
	script := strings.Replace(defaultFakeSystemctl(env.unitFile, env.program, env.argFile), "exit 9", "sleep 30", 1)
	writeFile(t, env.fakeScript, []byte(script), 0o755)
	env.setStart(runStart)
	c := env.dial(env.cfg.UID)
	_, signed := env.requestAndPending(c, "demo.service", "never ends")
	env.approveGood(c, signed)
	_ = c.conn.SetReadDeadline(time.Now().Add(8 * time.Second))
	sawStarted := false
	sawNotice := false
	sawExit := false
	for {
		line, err := c.readLine()
		if err != nil {
			break
		}
		var msg struct {
			Op   string `json:"op"`
			Text string `json:"text"`
		}
		if err := json.Unmarshal(line, &msg); err != nil {
			t.Fatalf("decode %s: %v", line, err)
		}
		switch msg.Op {
		case "started":
			sawStarted = true
		case "output":
			if strings.Contains(msg.Text, "still running") && strings.Contains(msg.Text, "not known") {
				sawNotice = true
			}
		case "exit":
			sawExit = true
		}
	}
	if !sawStarted {
		t.Fatal("no started message")
	}
	if !sawNotice {
		t.Fatal("no output line saying the restart was still running and its result is not known")
	}
	if sawExit {
		t.Fatal("an exit line was sent although the result is not known")
	}
	logged := false
	for _, entry := range env.logLines() {
		if entry["event"] == "start-timeout" {
			logged = true
		}
	}
	if !logged {
		t.Fatalf("no start-timeout log event: %v", env.logLines())
	}
	c2 := env.dial(env.cfg.UID)
	_, _ = env.requestAndPending(c2, "demo.service", "after timeout")
}

func TestServeRequiresLISTENPID(t *testing.T) {
	t.Setenv("LISTEN_FDS", "1")
	t.Setenv("LISTEN_PID", "")
	if err := runServe(defaultPaths()); err == nil || !strings.Contains(err.Error(), "LISTEN_PID") {
		t.Fatalf("empty LISTEN_PID: %v", err)
	}
	os.Unsetenv("LISTEN_PID")
	if err := runServe(defaultPaths()); err == nil || !strings.Contains(err.Error(), "LISTEN_PID") {
		t.Fatalf("missing LISTEN_PID: %v", err)
	}
	t.Setenv("LISTEN_PID", "1")
	if err := runServe(defaultPaths()); err == nil || !strings.Contains(err.Error(), "LISTEN_PID") {
		t.Fatalf("wrong LISTEN_PID: %v", err)
	}
}

func TestHelperRequestSignature(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	requestBytes := []byte("notrecode-approved-command 1\nmachine: m\n")
	sig := signHelperRequest(priv, requestBytes)
	msg := append([]byte(helperSignaturePrefix), requestBytes...)
	if !ed25519.Verify(pub, msg, sig) {
		t.Fatal("helper request signature does not verify")
	}
}
