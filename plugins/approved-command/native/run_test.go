package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestHelperProcess(t *testing.T) {
	sep := slices.Index(os.Args, "--")
	if sep < 0 {
		return
	}
	args := os.Args[sep+1:]
	if len(args) == 0 {
		os.Exit(2)
	}
	switch args[0] {
	case "dump":
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{
			"args": os.Args,
			"env":  os.Environ(),
		})
	case "big":
		_, _ = os.Stdout.Write([]byte{0x01, 0x7f, 0x80, 'a', '\n'})
		_, _ = os.Stdout.Write(bytes.Repeat([]byte{'x'}, 70000))
		_, _ = os.Stderr.Write([]byte("err\n"))
		os.Exit(3)
	case "fail":
		os.Exit(5)
	case "sleep":
		if len(args) < 2 {
			os.Exit(2)
		}
		time.Sleep(300 * time.Millisecond)
		_ = os.WriteFile(args[1], []byte("done"), 0o644)
		os.Exit(0)
	}
	os.Exit(0)
}

func unescapeForTest(t *testing.T, escaped string) string {
	t.Helper()
	var b strings.Builder
	for i := 0; i < len(escaped); i++ {
		if escaped[i] == '\\' && i+3 < len(escaped) && escaped[i+1] == 'x' {
			var v byte
			if _, err := fmt.Sscanf(escaped[i+2:i+4], "%02x", &v); err != nil {
				t.Fatalf("bad escape in %q", escaped)
			}
			b.WriteByte(v)
			i += 3
			continue
		}
		b.WriteByte(escaped[i])
	}
	return b.String()
}

func TestRunStartExactArgvAndEnvironment(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	argv := []string{exe, "-test.run=^TestHelperProcess$", "--", "dump", "alpha", "beta gamma"}
	env := []string{"PATH=/usr/bin:/bin", "LANG=C", "SYSTEMD_COLORS=0", "SYSTEMD_PAGER="}
	var emitted []string
	startedCount := 0
	exit, started, err := runStart(argv, env, defaultStartTimeout, func() { startedCount++ }, func(text string) {
		emitted = append(emitted, text)
	})
	if err != nil || !started || exit != 0 {
		t.Fatalf("runStart: exit=%d started=%v err=%v", exit, started, err)
	}
	if startedCount != 1 {
		t.Fatalf("onStarted called %d times", startedCount)
	}
	raw := unescapeForTest(t, strings.Join(emitted, ""))
	var got struct {
		Args []string `json:"args"`
		Env  []string `json:"env"`
	}
	if err := json.Unmarshal([]byte(raw), &got); err != nil {
		t.Fatalf("helper output %q: %v", raw, err)
	}
	if strings.Join(got.Args, "\x00") != strings.Join(argv, "\x00") {
		t.Fatalf("argv %q want %q", got.Args, argv)
	}
	if len(got.Env) != len(env) {
		t.Fatalf("environment %q want exactly %q", got.Env, env)
	}
	for _, e := range env {
		if !slices.Contains(got.Env, e) {
			t.Fatalf("missing env %q in %q", e, got.Env)
		}
	}
}

func TestRunStartOutputCutAndEscaped(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	argv := []string{exe, "-test.run=^TestHelperProcess$", "--", "big"}
	env := []string{"PATH=/usr/bin:/bin", "LANG=C", "SYSTEMD_COLORS=0", "SYSTEMD_PAGER="}
	var emitted []string
	exit, started, err := runStart(argv, env, defaultStartTimeout, nil, func(text string) {
		emitted = append(emitted, text)
	})
	if err != nil || !started || exit != 3 {
		t.Fatalf("runStart: exit=%d started=%v err=%v", exit, started, err)
	}
	for _, text := range emitted {
		for i := 0; i < len(text); i++ {
			if text[i] < 0x20 || text[i] > 0x7e {
				t.Fatalf("output text has unescaped byte: %q", text)
			}
		}
	}
	joined := strings.Join(emitted, "")
	wantFirst := escapeOutput(append([]byte{0x01, 0x7f, 0x80, 'a', '\n'}, bytes.Repeat([]byte{'x'}, maxOutputBytes-5)...))
	want := wantFirst + escapeOutput([]byte(outputCutMessage))
	if joined != want {
		t.Fatalf("escaped output mismatch: got %d bytes want %d bytes", len(joined), len(want))
	}
	if !strings.HasSuffix(joined, escapeOutput([]byte(outputCutMessage))) {
		t.Fatal("missing cut line")
	}
}

func TestRunStartFailureDoesNotStart(t *testing.T) {
	startedCalled := false
	exit, started, err := runStart([]string{"/nonexistent/approved-command-test"}, []string{"PATH=/usr/bin:/bin"}, defaultStartTimeout, func() {
		startedCalled = true
	}, func(string) {})
	if err == nil || started || startedCalled || exit != 0 {
		t.Fatalf("exit=%d started=%v called=%v err=%v", exit, started, startedCalled, err)
	}
}

func TestDropAfterStartLetsCommandFinish(t *testing.T) {
	env := newTestEnv(t)
	marker := filepath.Join(env.root, "finished")
	script := strings.Replace(defaultFakeSystemctl(env.unitFile, env.program, env.argFile), "exit 9", fmt.Sprintf("sleep 0.3\nprintf done > %s\nexit 0", marker), 1)
	writeFile(t, env.fakeScript, []byte(script), 0o755)
	env.setStart(runStart)
	c := env.dial(env.cfg.UID)
	_, signed := env.requestAndPending(c, "demo.service", "")
	env.approveGood(c, signed)
	line, err := c.readLine()
	if err != nil {
		t.Fatal(err)
	}
	var msg startedMessage
	if err := json.Unmarshal(line, &msg); err != nil || msg.Op != "started" {
		t.Fatalf("expected started, got %s (%v)", line, err)
	}
	_ = c.conn.Close()
	deadline := time.Now().Add(4 * time.Second)
	for {
		data, err := os.ReadFile(marker)
		if err == nil && string(data) == "done" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("command did not finish after the connection dropped")
		}
		time.Sleep(5 * time.Millisecond)
	}
	// A completed start leaves no pause and no pending request behind.
	env.clock.advance(time.Second)
	c2 := env.dial(env.cfg.UID)
	_, _ = env.requestAndPending(c2, "demo.service", "")
}
