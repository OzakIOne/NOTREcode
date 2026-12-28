package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestServeGoodPath(t *testing.T) {
	env := newTestEnv(t)
	c := env.dial(env.cfg.UID)
	reason := "need to restart after a config change"
	pending, signed := env.requestAndPending(c, "demo.service", reason)
	if pending.Reason != reason {
		t.Fatalf("reason changed: %q", pending.Reason)
	}
	if strings.Contains(string(signed), reason) {
		t.Fatal("reason must not be part of the signed bytes")
	}
	helperSig, err := base64.StdEncoding.DecodeString(pending.HelperSignature)
	if err != nil {
		t.Fatalf("helper signature base64: %v", err)
	}
	pub := env.state.helperKey.Public().(ed25519.PublicKey)
	msg := append([]byte(helperSignaturePrefix), signed...)
	if !ed25519.Verify(pub, msg, helperSig) {
		t.Fatal("helper signature does not verify over the prefix and signed bytes")
	}
	wantSigned, err := signedRequest{
		Machine:    env.cfg.Machine,
		MachineKey: env.state.machineKey,
		Systemctl:  env.paths.Systemctl,
		Unit:       "demo.service",
		UID:        env.cfg.UID,
		Number:     requestNumberOf(t, string(signed)),
		Seconds:    120,
	}.bytes()
	if err != nil {
		t.Fatal(err)
	}
	if string(signed) != string(wantSigned) {
		t.Fatalf("signed bytes mismatch:\n got %q\nwant %q", string(signed), string(wantSigned))
	}
	env.approveGood(c, signed)
	started, outputs, exitCode := env.readUntilExit(c)
	if !started {
		t.Fatal("started message was not seen")
	}
	if len(outputs) != 1 || outputs[0] != "hello\\x0a" {
		t.Fatalf("unexpected outputs: %v", outputs)
	}
	if exitCode != 7 {
		t.Fatalf("exit code %d", exitCode)
	}
	calls := env.startCalls()
	if len(calls) != 1 {
		t.Fatalf("start called %d times, want 1", len(calls))
	}
	wantArgv := []string{env.paths.Systemctl, "--no-ask-password", "--no-pager", "restart", "--", "demo.service"}
	if strings.Join(calls[0].argv, "\x00") != strings.Join(wantArgv, "\x00") {
		t.Fatalf("argv %q want %q", calls[0].argv, wantArgv)
	}
	wantEnv := []string{"PATH=/usr/bin:/bin", "LANG=C", "SYSTEMD_COLORS=0", "SYSTEMD_PAGER="}
	if strings.Join(calls[0].env, "\x00") != strings.Join(wantEnv, "\x00") {
		t.Fatalf("env %q want %q", calls[0].env, wantEnv)
	}
	logText := env.logBuf.String()
	if strings.Contains(logText, reason) || strings.Contains(logText, "hello") {
		t.Fatalf("log contains reason or output text: %s", logText)
	}
	events := env.logLines()
	if len(events) != 3 {
		t.Fatalf("expected 3 log events, got %v", events)
	}
	if events[0]["event"] != "asked" || events[0]["unit"] != "demo.service" {
		t.Fatalf("bad asked event: %v", events[0])
	}
	if events[1]["event"] != "started" {
		t.Fatalf("bad started event: %v", events[1])
	}
	if events[2]["event"] != "exit" || events[2]["exit_code"] != float64(7) {
		t.Fatalf("bad exit event: %v", events[2])
	}
}

func requestNumberOf(t *testing.T, signed string) string {
	t.Helper()
	for _, line := range strings.Split(signed, "\n") {
		if strings.HasPrefix(line, "number: ") {
			return strings.TrimPrefix(line, "number: ")
		}
	}
	t.Fatal("no number line in signed bytes")
	return ""
}

func TestMustRunNothingCases(t *testing.T) {
	type tc struct {
		name  string
		run   func(t *testing.T, env *testEnv)
		code  string
		calls int
	}
	cases := []tc{
		{
			name: "one byte of an argument changed",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				_, signed := env.requestAndPending(c, "demo.service", "")
				changed := bytes.Replace(signed, []byte("demo.service"), []byte("demo.servjce"), 1)
				if bytes.Equal(changed, signed) {
					t.Fatal("mutation did not apply")
				}
				c.sendJSON(map[string]any{"op": "approve", "signature": signBytesBase64(env.approver, changed)})
				if msg := c.readRefusal(); msg.Code != codeBadSignature {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "signature signed with another key",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				_, signed := env.requestAndPending(c, "demo.service", "")
				other, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
				if err != nil {
					t.Fatal(err)
				}
				c.sendJSON(map[string]any{"op": "approve", "signature": signBytesBase64(other, signed)})
				if msg := c.readRefusal(); msg.Code != codeBadSignature {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "signature for another machine key",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				_, signed := env.requestAndPending(c, "demo.service", "")
				changed := bytes.Replace(signed, []byte(env.state.machineKey), []byte(strings.Repeat("0", 64)), 1)
				if bytes.Equal(changed, signed) {
					t.Fatal("machine-key mutation did not apply")
				}
				c.sendJSON(map[string]any{"op": "approve", "signature": signBytesBase64(env.approver, changed)})
				if msg := c.readRefusal(); msg.Code != codeBadSignature {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "expired",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				_, signed := env.requestAndPending(c, "demo.service", "")
				env.clock.advance(120 * time.Second)
				env.approveGood(c, signed)
				if msg := c.readRefusal(); msg.Code != codeExpired {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "expired across a suspend",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				_, signed := env.requestAndPending(c, "demo.service", "")
				env.clock.advance(2 * time.Hour)
				env.approveGood(c, signed)
				if msg := c.readRefusal(); msg.Code != codeExpired {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "unit not listed",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				c.sendJSON(map[string]any{"v": 1, "op": "request", "kind": "systemctl-restart", "unit": "notlisted.service", "reason": "x"})
				if msg := c.readRefusal(); msg.Code != codeUnitNotAllowed {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "unit name leading dash",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				c.sendJSON(map[string]any{"v": 1, "op": "request", "kind": "systemctl-restart", "unit": "-demo.service", "reason": "x"})
				if msg := c.readRefusal(); msg.Code != codeBadUnit {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "unit name with space",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				c.sendJSON(map[string]any{"v": 1, "op": "request", "kind": "systemctl-restart", "unit": "de mo.service", "reason": "x"})
				if msg := c.readRefusal(); msg.Code != codeBadUnit {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "unit name with newline",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				c.sendJSON(map[string]any{"v": 1, "op": "request", "kind": "systemctl-restart", "unit": "de\nmo.service", "reason": "x"})
				if msg := c.readRefusal(); msg.Code != codeBadUnit {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "unit name with slash",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				c.sendJSON(map[string]any{"v": 1, "op": "request", "kind": "systemctl-restart", "unit": "a/b.service", "reason": "x"})
				if msg := c.readRefusal(); msg.Code != codeBadUnit {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "unit program changed between asking and starting",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				_, signed := env.requestAndPending(c, "demo.service", "")
				writeFile(t, env.program, []byte("program changed after asking\n"), 0o755)
				env.approveGood(c, signed)
				if msg := c.readRefusal(); msg.Code != codeServiceChanged {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "unit file changed between asking and starting",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				_, signed := env.requestAndPending(c, "demo.service", "")
				writeFile(t, env.unitFile, []byte("unit changed after asking\n"), 0o644)
				env.approveGood(c, signed)
				if msg := c.readRefusal(); msg.Code != codeServiceChanged {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "unit parent folder changed between asking and starting",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				_, signed := env.requestAndPending(c, "demo.service", "")
				if err := os.Chmod(env.parentDir, 0o750); err != nil {
					t.Fatal(err)
				}
				env.approveGood(c, signed)
				if msg := c.readRefusal(); msg.Code != codeServiceChanged {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "unit symlink changed between asking and starting",
			run: func(t *testing.T, env *testEnv) {
				link := filepath.Join(env.parentDir, "link.service")
				real1 := filepath.Join(env.parentDir, "real1.service")
				real2 := filepath.Join(env.parentDir, "real2.service")
				writeFile(t, real1, []byte("one\n"), 0o644)
				writeFile(t, real2, []byte("two\n"), 0o644)
				if err := os.Symlink(real1, link); err != nil {
					t.Fatal(err)
				}
				writeFile(t, env.fakeScript, []byte(defaultFakeSystemctl(link, env.program, env.argFile)), 0o755)
				c := env.dial(env.cfg.UID)
				_, signed := env.requestAndPending(c, "demo.service", "")
				_ = os.Remove(link)
				if err := os.Symlink(real2, link); err != nil {
					t.Fatal(err)
				}
				env.approveGood(c, signed)
				if msg := c.readRefusal(); msg.Code != codeServiceChanged {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "program owned by another uid",
			run: func(t *testing.T, env *testEnv) {
				if err := os.Chown(env.program, 65534, 0); err != nil {
					t.Fatal(err)
				}
				c := env.dial(env.cfg.UID)
				c.sendRaw(requestRaw("demo.service", "x"))
				if msg := c.readRefusal(); msg.Code != codeUntrustedPath {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "need daemon reload",
			run: func(t *testing.T, env *testEnv) {
				writeFile(t, env.fakeScript, []byte(strings.Replace(defaultFakeSystemctl(env.unitFile, env.program, env.argFile), "NeedDaemonReload=no", "NeedDaemonReload=yes", 1)), 0o755)
				c := env.dial(env.cfg.UID)
				c.sendRaw(requestRaw("demo.service", "x"))
				if msg := c.readRefusal(); msg.Code != codeUnitNeedsReload {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "wrong peer uid",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID + 1)
				c.sendRaw(requestRaw("demo.service", "x"))
				if msg := c.readRefusal(); msg.Code != codeWrongUser {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "line over 64 KiB",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				c.sendRaw(strings.Repeat("a", maxLineBytes+1) + "\n")
				if msg := c.readRefusal(); msg.Code != codeLineTooLong {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "unknown field",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				c.sendRaw(`{"v":1,"op":"request","kind":"systemctl-restart","unit":"demo.service","reason":"","extra":1}` + "\n")
				if msg := c.readRefusal(); msg.Code != codeUnknownField {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "unknown kind",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				c.sendRaw(`{"v":1,"op":"request","kind":"systemctl-stop","unit":"demo.service","reason":""}` + "\n")
				if msg := c.readRefusal(); msg.Code != codeUnknownKind {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
		{
			name: "declined by asker",
			run: func(t *testing.T, env *testEnv) {
				c := env.dial(env.cfg.UID)
				env.requestAndPending(c, "demo.service", "")
				c.sendJSON(map[string]any{"op": "refuse"})
				if msg := c.readRefusal(); msg.Code != codeDeclined {
					t.Fatalf("got %s", msg.Code)
				}
			},
			calls: 0,
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			env := newTestEnv(t)
			c.run(t, env)
			if got := len(env.startCalls()); got != c.calls {
				t.Fatalf("start called %d times, want %d", got, c.calls)
			}
		})
	}
}

func TestSignatureReuseAndOneTry(t *testing.T) {
	env := newTestEnv(t)
	c1 := env.dial(env.cfg.UID)
	_, signed1 := env.requestAndPending(c1, "demo.service", "")
	env.approveGood(c1, signed1)
	started, _, code := env.readUntilExit(c1)
	if !started || code != 7 {
		t.Fatal("good flow did not finish")
	}
	oldSignature := signBytesBase64(env.approver, signed1)

	c2 := env.dial(env.cfg.UID)
	c2.sendRaw(requestRaw("demo.service", ""))
	pending2, signed2 := c2.readPending()
	if bytes.Equal(signed1, signed2) {
		t.Fatal("new connection reused signed bytes")
	}
	if pending2.HelperSignature == "" {
		t.Fatal("missing old signature")
	}
	c2.sendJSON(map[string]any{"op": "approve", "signature": oldSignature})
	if msg := c2.readRefusal(); msg.Code != codeBadSignature {
		t.Fatalf("reused signature got %s", msg.Code)
	}
	if len(env.startCalls()) != 1 {
		t.Fatalf("start called %d times", len(env.startCalls()))
	}

	env.clock.advance(31 * time.Second)
	env.resetService()
	c3 := env.dial(env.cfg.UID)
	_, signed3 := env.requestAndPending(c3, "demo.service", "")
	otherSig := signBytesBase64(env.approver, append([]byte{}, append(signed3, 'x')...))
	c3.sendJSON(map[string]any{"op": "approve", "signature": otherSig})
	if msg := c3.readRefusal(); msg.Code != codeBadSignature {
		t.Fatalf("first wrong signature got %s", msg.Code)
	}
	// A second signature on the same request must not be accepted.
	_, _ = c3.conn.Write([]byte(`{"op":"approve","signature":"` + signBytesBase64(env.approver, signed3) + `"}` + "\n"))
	if _, err := c3.readLine(); err == nil {
		t.Fatal("connection accepted a second signature try")
	}
	if len(env.startCalls()) != 0 {
		t.Fatalf("start called %d times after wrong signatures", len(env.startCalls()))
	}
}

func TestHelperRestartForgetsPendingRequest(t *testing.T) {
	env := newTestEnv(t)
	c1 := env.dial(env.cfg.UID)
	_, oldSigned := env.requestAndPending(c1, "demo.service", "")
	oldSignature := signBytesBase64(env.approver, oldSigned)
	env.resetService()
	c2 := env.dial(env.cfg.UID)
	_, newSigned := env.requestAndPending(c2, "demo.service", "")
	if bytes.Equal(oldSigned, newSigned) {
		t.Fatal("restarted helper reused the old request number")
	}
	c2.sendJSON(map[string]any{"op": "approve", "signature": oldSignature})
	if msg := c2.readRefusal(); msg.Code != codeBadSignature {
		t.Fatalf("old signature after restart got %s", msg.Code)
	}
	if len(env.startCalls()) != 0 {
		t.Fatal("start was called")
	}
}

func TestSecondRequestWhileOneWaits(t *testing.T) {
	env := newTestEnv(t)
	c1 := env.dial(env.cfg.UID)
	_, signed := env.requestAndPending(c1, "demo.service", "")
	c2 := env.dial(env.cfg.UID)
	c2.sendRaw(requestRaw("demo.service", ""))
	if msg := c2.readRefusal(); msg.Code != codeBusy {
		t.Fatalf("got %s", msg.Code)
	}
	env.approveGood(c1, signed)
	started, _, code := env.readUntilExit(c1)
	if !started || code != 7 {
		t.Fatal("first request did not finish")
	}
	if len(env.startCalls()) != 1 {
		t.Fatalf("start called %d times", len(env.startCalls()))
	}
}

func TestPauseAfterRefusalAndDrop(t *testing.T) {
	t.Run("after bad signature", func(t *testing.T) {
		env := newTestEnv(t)
		c := env.dial(env.cfg.UID)
		env.requestAndPending(c, "demo.service", "")
		c.sendJSON(map[string]any{"op": "approve", "signature": base64.StdEncoding.EncodeToString([]byte("not a der signature"))})
		if msg := c.readRefusal(); msg.Code != codeBadSignature {
			t.Fatalf("got %s", msg.Code)
		}
		c2 := env.dial(env.cfg.UID)
		c2.sendRaw(requestRaw("demo.service", ""))
		if msg := c2.readRefusal(); msg.Code != codeWait {
			t.Fatalf("within pause got %s", msg.Code)
		}
		env.clock.advance(30 * time.Second)
		c3 := env.dial(env.cfg.UID)
		_, _ = env.requestAndPending(c3, "demo.service", "")
		if len(env.startCalls()) != 0 {
			t.Fatal("start called")
		}
	})
	t.Run("after decline", func(t *testing.T) {
		env := newTestEnv(t)
		c := env.dial(env.cfg.UID)
		env.requestAndPending(c, "demo.service", "")
		c.sendJSON(map[string]any{"op": "refuse"})
		if msg := c.readRefusal(); msg.Code != codeDeclined {
			t.Fatalf("got %s", msg.Code)
		}
		c2 := env.dial(env.cfg.UID)
		c2.sendRaw(requestRaw("demo.service", ""))
		if msg := c2.readRefusal(); msg.Code != codeWait {
			t.Fatalf("got %s", msg.Code)
		}
	})
	t.Run("after dropped pending connection", func(t *testing.T) {
		env := newTestEnv(t)
		c := env.dial(env.cfg.UID)
		env.requestAndPending(c, "demo.service", "")
		_ = c.conn.Close()
		deadline := time.Now().Add(3 * time.Second)
		for {
			found := false
			for _, ev := range env.logLines() {
				if ev["event"] == "refused" && ev["code"] == codeDropped {
					found = true
				}
			}
			if found {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("dropped pending connection was not logged")
			}
			time.Sleep(2 * time.Millisecond)
		}
		c2 := env.dial(env.cfg.UID)
		c2.sendRaw(requestRaw("demo.service", ""))
		if msg := c2.readRefusal(); msg.Code != codeWait {
			t.Fatalf("got %s", msg.Code)
		}
		env.clock.advance(30 * time.Second)
		c3 := env.dial(env.cfg.UID)
		_, _ = env.requestAndPending(c3, "demo.service", "")
		if len(env.startCalls()) != 0 {
			t.Fatal("start called")
		}
	})
	t.Run("wrong peer uid does not pause", func(t *testing.T) {
		env := newTestEnv(t)
		bad := env.dial(env.cfg.UID + 1)
		bad.sendRaw(requestRaw("demo.service", ""))
		if msg := bad.readRefusal(); msg.Code != codeWrongUser {
			t.Fatalf("got %s", msg.Code)
		}
		good := env.dial(env.cfg.UID)
		_, _ = env.requestAndPending(good, "demo.service", "")
	})
}

type seqClock struct {
	mu   sync.Mutex
	vals []time.Duration
	idx  int
}

func (s *seqClock) Now() (time.Duration, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.vals) == 0 {
		return 0, nil
	}
	if s.idx >= len(s.vals) {
		return s.vals[len(s.vals)-1], nil
	}
	v := s.vals[s.idx]
	s.idx++
	return v, nil
}

func TestExpiredImmediatelyBeforeStart(t *testing.T) {
	env := newTestEnv(t)
	env.svc.clk = &seqClock{vals: []time.Duration{1000 * time.Second, 1119 * time.Second, 1121 * time.Second}}
	c := env.dial(env.cfg.UID)
	_, signed := env.requestAndPending(c, "demo.service", "")
	env.approveGood(c, signed)
	if msg := c.readRefusal(); msg.Code != codeExpired {
		t.Fatalf("got %s", msg.Code)
	}
	if len(env.startCalls()) != 0 {
		t.Fatal("start called on expired request")
	}
}

func TestReasonLimitsAndEcho(t *testing.T) {
	env := newTestEnv(t)
	c := env.dial(env.cfg.UID)
	reason := strings.Repeat("é", 300)
	c.sendJSON(map[string]any{"v": 1, "op": "request", "kind": "systemctl-restart", "unit": "demo.service", "reason": reason})
	pending, signed := c.readPending()
	if pending.Reason != reason {
		t.Fatalf("reason was not echoed exactly")
	}
	if strings.Contains(string(signed), "é") || strings.Contains(string(signed), "reason") {
		t.Fatal("reason leaked into signed bytes")
	}
	env.clock.advance(31 * time.Second)
	env.resetService()
	c2 := env.dial(env.cfg.UID)
	tooLong := strings.Repeat("a", 301)
	c2.sendRaw(requestRaw("demo.service", tooLong))
	if msg := c2.readRefusal(); msg.Code != codeBadReason {
		t.Fatalf("got %s", msg.Code)
	}
}

func TestStartFailureAndPause(t *testing.T) {
	env := newTestEnv(t)
	env.setStart(func(argv []string, envList []string, timeout time.Duration, onStarted func(), emit func(string)) (int, bool, error) {
		return 0, false, os.ErrPermission
	})
	c := env.dial(env.cfg.UID)
	_, signed := env.requestAndPending(c, "demo.service", "")
	env.approveGood(c, signed)
	if msg := c.readRefusal(); msg.Code != codeStartFailed {
		t.Fatalf("got %s", msg.Code)
	}
	if len(env.startCalls()) != 1 {
		t.Fatalf("expected one start attempt, got %d", len(env.startCalls()))
	}
	// The helper frees its slot after the answer and before it hangs up.
	if line, err := c.readLine(); err == nil {
		t.Fatalf("got another line: %s", line)
	}
	c2 := env.dial(env.cfg.UID)
	c2.sendRaw(requestRaw("demo.service", ""))
	if msg := c2.readRefusal(); msg.Code != codeWait {
		t.Fatalf("got %s", msg.Code)
	}
}

func TestRunServeNeedsSocketActivation(t *testing.T) {
	t.Setenv("LISTEN_FDS", "")
	if err := runServe(defaultPaths()); err == nil {
		t.Fatal("runServe should refuse without LISTEN_FDS=1")
	}
	t.Setenv("LISTEN_FDS", "1")
	t.Setenv("LISTEN_PID", "1")
	if err := runServe(defaultPaths()); err == nil {
		t.Fatal("runServe should refuse a wrong LISTEN_PID")
	}
}

func TestRefusedJSONShape(t *testing.T) {
	env := newTestEnv(t)
	c := env.dial(env.cfg.UID + 1)
	c.sendRaw(requestRaw("demo.service", ""))
	line, err := c.readLine()
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(line, &m); err != nil {
		t.Fatal(err)
	}
	if m["op"] != "refused" || m["code"] != codeWrongUser || m["message"] == "" {
		t.Fatalf("bad refusal: %s", line)
	}
}
