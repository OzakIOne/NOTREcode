package main

import (
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"sync"
	"time"
)

const (
	maxOutputBytes      = 64 * 1024
	maxRawEmitChunk     = 4096
	outputCutMessage    = "\n[output cut after 65536 bytes]\n"
	defaultStartTimeout = 10 * time.Minute
	startWaitDelay      = 2 * time.Second
	startTimeoutNotice  = "systemctl restart was still running after 10 minutes; its result is not known"
)

var errStartTimedOut = errors.New("start timed out")

// startFunc runs argv with exactly env and reports when the process started.
type startFunc func(argv []string, env []string, timeout time.Duration, onStarted func(), emit func(text string)) (exit int, started bool, err error)

func escapeOutput(b []byte) string {
	var sb strings.Builder
	sb.Grow(len(b))
	for _, c := range b {
		if c >= 0x20 && c <= 0x7e {
			sb.WriteByte(c)
			continue
		}
		fmt.Fprintf(&sb, "\\x%02x", c)
	}
	return sb.String()
}

type outputEmitter struct {
	mu    sync.Mutex
	emit  func(text string)
	left  int
	cut   bool
	ended bool
}

func (e *outputEmitter) Write(p []byte) (int, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(p) == 0 {
		return 0, nil
	}
	if e.left <= 0 {
		e.cut = true
		return len(p), nil
	}
	take := p
	if len(take) > e.left {
		take = p[:e.left]
		e.cut = true
	}
	e.left -= len(take)
	for len(take) > 0 {
		chunk := take
		if len(chunk) > maxRawEmitChunk {
			chunk = take[:maxRawEmitChunk]
		}
		e.emit(escapeOutput(chunk))
		take = take[len(chunk):]
	}
	return len(p), nil
}

func (e *outputEmitter) finish() {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.ended {
		return
	}
	e.ended = true
	if e.cut {
		e.emit(escapeOutput([]byte(outputCutMessage)))
	}
}

func runStart(argv []string, env []string, timeout time.Duration, onStarted func(), emit func(text string)) (int, bool, error) {
	if len(argv) == 0 || argv[0] == "" {
		return 0, false, fmt.Errorf("empty argv")
	}
	if timeout <= 0 {
		timeout = defaultStartTimeout
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = "/"
	cmd.Stdin = nil
	cmd.Env = append([]string(nil), env...)
	cmd.WaitDelay = startWaitDelay
	emitter := &outputEmitter{emit: emit, left: maxOutputBytes}
	cmd.Stdout = emitter
	cmd.Stderr = emitter
	if err := cmd.Start(); err != nil {
		return 0, false, err
	}
	if onStarted != nil {
		onStarted()
	}
	waitDone := make(chan error, 1)
	go func() {
		waitDone <- cmd.Wait()
	}()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	var waitErr error
	select {
	case waitErr = <-waitDone:
	case <-timer.C:
		_ = cmd.Process.Kill()
		<-waitDone
		emitter.finish()
		return 0, true, errStartTimedOut
	}
	emitter.finish()
	if cmd.ProcessState == nil {
		return -1, true, waitErr
	}
	return cmd.ProcessState.ExitCode(), true, nil
}
