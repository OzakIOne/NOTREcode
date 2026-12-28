package main

import (
	"bufio"
	"crypto/ecdsa"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	pauseDuration           = 30 * time.Second
	approvalReadTimeout     = time.Duration(requestSeconds)*time.Second + 5*time.Second
	defaultFirstLineTimeout = 5 * time.Second
	defaultWriteTimeout     = 5 * time.Second
	defaultShowTimeout      = 10 * time.Second
	defaultMaxConnections   = 8
	connectFailureLine      = "the helper is not installed or not running on this machine; run systemctl status notrecode-approved-command.socket to check"
	connectionLimitRefusal  = "This helper already has the most connections open; close another connection and try again."
	droppedOutputNotice     = "Some output was left out because the reader was too slow"
)

type logEvent struct {
	Event    string `json:"event"`
	Unit     string `json:"unit,omitempty"`
	Code     string `json:"code,omitempty"`
	ExitCode *int   `json:"exit_code,omitempty"`
}

type eventLogger struct {
	mu sync.Mutex
	w  io.Writer
}

func (l *eventLogger) event(ev logEvent) {
	if l == nil || l.w == nil {
		return
	}
	var buf []byte
	buf = append(buf, jsonLine(ev)...)
	l.mu.Lock()
	defer l.mu.Unlock()
	_, _ = l.w.Write(buf)
}

func jsonLine(v any) []byte {
	var b []byte
	data, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	b = append(b, data...)
	return append(b, '\n')
}

type service struct {
	paths      paths
	cfg        config
	helperKey  ed25519.PrivateKey
	machineKey string
	approver   *ecdsa.PublicKey
	clk        clock
	start      startFunc
	log        *eventLogger

	firstLineTimeout time.Duration
	writeTimeout     time.Duration
	showTimeout      time.Duration
	startTimeout     time.Duration
	maxConnections   int

	connsMu   sync.Mutex
	openConns int

	mu          sync.Mutex
	pending     bool
	pausedUntil time.Duration
}

func newService(p paths, state loadedState, clk clock, start startFunc, log *eventLogger) *service {
	return &service{
		paths:            p,
		cfg:              state.cfg,
		helperKey:        state.helperKey,
		machineKey:       state.machineKey,
		approver:         state.approver,
		clk:              clk,
		start:            start,
		log:              log,
		firstLineTimeout: defaultFirstLineTimeout,
		writeTimeout:     defaultWriteTimeout,
		showTimeout:      defaultShowTimeout,
		startTimeout:     defaultStartTimeout,
		maxConnections:   defaultMaxConnections,
	}
}

func (s *service) firstLineLimit() time.Duration {
	if s.firstLineTimeout <= 0 {
		return defaultFirstLineTimeout
	}
	return s.firstLineTimeout
}

func (s *service) writeLimit() time.Duration {
	if s.writeTimeout <= 0 {
		return defaultWriteTimeout
	}
	return s.writeTimeout
}

func (s *service) showLimit() time.Duration {
	if s.showTimeout <= 0 {
		return defaultShowTimeout
	}
	return s.showTimeout
}

func (s *service) startLimit() time.Duration {
	if s.startTimeout <= 0 {
		return defaultStartTimeout
	}
	return s.startTimeout
}

func (s *service) maxConnLimit() int {
	if s.maxConnections <= 0 {
		return defaultMaxConnections
	}
	return s.maxConnections
}

func (s *service) acquireConnection() bool {
	s.connsMu.Lock()
	defer s.connsMu.Unlock()
	if s.openConns >= s.maxConnLimit() {
		return false
	}
	s.openConns++
	return true
}

func (s *service) releaseConnection() {
	s.connsMu.Lock()
	defer s.connsMu.Unlock()
	if s.openConns > 0 {
		s.openConns--
	}
}

func (s *service) write(conn net.Conn, v any) error {
	if err := conn.SetWriteDeadline(time.Now().Add(s.writeLimit())); err != nil {
		return err
	}
	return writeMessage(conn, v)
}

func (s *service) serveListener(listener net.Listener) error {
	for {
		conn, err := listener.Accept()
		if err != nil {
			return err
		}
		uid, err := peerUID(conn)
		if err != nil {
			_ = conn.Close()
			continue
		}
		go s.handleConn(conn, uid)
	}
}

func peerUID(conn net.Conn) (uint32, error) {
	uc, ok := conn.(*net.UnixConn)
	if !ok {
		return 0, errors.New("connection is not a Unix socket")
	}
	raw, err := uc.SyscallConn()
	if err != nil {
		return 0, err
	}
	var uid uint32
	var credErr error
	if err := raw.Control(func(fd uintptr) {
		ucred, err := syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
		if err != nil {
			credErr = err
			return
		}
		uid = ucred.Uid
	}); err != nil {
		return 0, err
	}
	if credErr != nil {
		return 0, credErr
	}
	return uid, nil
}

func (s *service) logEvent(ev logEvent) {
	s.log.event(ev)
}

func (s *service) setPause() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if t, err := s.clk.Now(); err == nil {
		s.pausedUntil = t + pauseDuration
	} else {
		s.pausedUntil = time.Duration(1 << 62)
	}
}

func (s *service) sendRefused(conn net.Conn, code, message string) {
	s.logEvent(logEvent{Event: "refused", Code: code})
	_ = s.write(conn, refusedMessage{Op: "refused", Code: code, Message: message})
}

func (s *service) refuseAndPause(conn net.Conn, code, message string) {
	s.setPause()
	s.sendRefused(conn, code, message)
}

func (s *service) argv(unit string) []string {
	return []string{
		s.paths.Systemctl,
		"--no-ask-password",
		"--no-pager",
		"restart",
		"--",
		unit,
	}
}

func isTimeoutError(err error) bool {
	var ne net.Error
	return errors.As(err, &ne) && ne.Timeout()
}

func (s *service) handleConn(conn net.Conn, peerUID uint32) {
	if !s.acquireConnection() {
		s.sendRefused(conn, codeBusy, connectionLimitRefusal)
		_ = conn.Close()
		return
	}
	defer func() {
		s.releaseConnection()
		_ = conn.Close()
	}()

	if peerUID != s.cfg.UID {
		s.sendRefused(conn, codeWrongUser, "This account cannot ask this helper; ask from the account the helper was set up for.")
		return
	}

	if err := conn.SetReadDeadline(time.Now().Add(s.firstLineLimit())); err != nil {
		s.sendRefused(conn, codeBadRequest, "The helper could not set a read deadline; check the helper service and try again.")
		return
	}
	reader := bufio.NewReader(conn)
	line, err := readLine(reader)
	if err != nil {
		code := codeBadRequest
		msg := "The message was not one request line in the helper's format; send a valid request and try again."
		if errors.Is(err, errLineTooLong) {
			code = codeLineTooLong
			msg = "The request line is longer than 64 KiB; shorten it and ask again."
		} else if isTimeoutError(err) {
			code = codeTimeout
			msg = "The request did not arrive within 5 seconds; send the request line and try again."
		}
		s.refuseAndPause(conn, code, msg)
		return
	}
	_ = conn.SetReadDeadline(time.Time{})

	req, ref := parseRequestLine(line)
	if ref != nil {
		s.refuseAndPause(conn, ref.Code, ref.Message)
		return
	}
	if !s.cfg.allows(req.Unit) {
		s.refuseAndPause(conn, codeUnitNotAllowed, "That unit is not on this helper's list; add it when setting up the helper or choose a listed unit.")
		return
	}
	s.logEvent(logEvent{Event: "asked", Unit: req.Unit})

	now, err := s.clk.Now()
	if err != nil {
		s.refuseAndPause(conn, codeClockFailed, "The helper could not read its clock; check the helper service and ask again.")
		return
	}
	s.mu.Lock()
	if s.pausedUntil > now {
		s.mu.Unlock()
		s.sendRefused(conn, codeWait, "A refusal paused this helper for 30 seconds; wait and ask again.")
		return
	}
	if s.pending {
		s.mu.Unlock()
		s.sendRefused(conn, codeBusy, "Another request is waiting for approval; finish it or close its connection, then ask again.")
		return
	}
	s.pending = true
	s.mu.Unlock()

	cleared := false
	succeeded := false
	defer func() {
		s.mu.Lock()
		if !cleared {
			s.pending = false
			cleared = true
		}
		if !succeeded {
			pauseAt := now
			if t, err := s.clk.Now(); err == nil {
				pauseAt = t
			}
			s.pausedUntil = pauseAt + pauseDuration
		}
		s.mu.Unlock()
	}()

	number, err := newRequestNumber()
	if err != nil {
		s.sendRefused(conn, codeRandomFailed, "The helper could not create a request number; check the helper service and ask again.")
		return
	}
	signed, err := signedRequest{
		Machine:    s.cfg.Machine,
		MachineKey: s.machineKey,
		Systemctl:  s.paths.Systemctl,
		Unit:       req.Unit,
		UID:        s.cfg.UID,
		Number:     number,
		Seconds:    requestSeconds,
	}.bytes()
	if err != nil {
		s.sendRefused(conn, codeBadRequest, "The helper could not build the request; check its setup and ask again.")
		return
	}

	firstCheck, unitErr := checkUnit(s.paths.Systemctl, req.Unit, s.showLimit())
	if unitErr != nil {
		s.sendRefused(conn, unitErr.Code, unitErr.Message)
		return
	}

	pending := pendingMessage{
		Op:              "pending",
		Request:         base64.StdEncoding.EncodeToString(signed),
		HelperSignature: base64.StdEncoding.EncodeToString(signHelperRequest(s.helperKey, signed)),
		Reason:          req.Reason,
	}
	if err := s.write(conn, pending); err != nil {
		s.sendRefused(conn, codeDropped, "The approval connection closed before an answer; nothing ran. Wait out the pause and ask again.")
		return
	}

	_ = conn.SetReadDeadline(time.Now().Add(approvalReadTimeout))
	responseLine, err := readLine(reader)
	if err != nil {
		if errors.Is(err, errLineTooLong) {
			s.sendRefused(conn, codeLineTooLong, "The answer line is longer than 64 KiB; send approve or refuse and ask again.")
			return
		}
		s.sendRefused(conn, codeDropped, "The approval connection closed before an answer; nothing ran. Wait out the pause and ask again.")
		return
	}
	approval, isApprove, responseRef := parseApproverLine(responseLine)
	if responseRef != nil {
		s.sendRefused(conn, responseRef.Code, responseRef.Message)
		return
	}
	if !isApprove {
		s.sendRefused(conn, codeDeclined, "You refused the request; nothing ran. Ask again if you want to run it.")
		return
	}
	signature, err := decodeSignature(approval.Signature)
	if err != nil || !verifyApproval(s.approver, signed, signature) {
		s.sendRefused(conn, codeBadSignature, "The approval signature did not match this request; nothing ran. Wait out the pause and ask again.")
		return
	}
	afterSig, clockErr := s.clk.Now()
	if clockErr != nil {
		s.sendRefused(conn, codeClockFailed, "The helper could not read its clock; check the helper service and ask again.")
		return
	}
	if expiredAt(now, afterSig) {
		s.sendRefused(conn, codeExpired, "The request took longer than 120 seconds; ask again.")
		return
	}

	secondCheck, unitErr := checkUnit(s.paths.Systemctl, req.Unit, s.showLimit())
	if unitErr != nil {
		s.sendRefused(conn, unitErr.Code, unitErr.Message)
		return
	}
	if !firstCheck.equal(secondCheck) {
		s.sendRefused(conn, codeServiceChanged, "The unit or its files changed after you asked; nothing ran. Ask again to approve the new state.")
		return
	}
	beforeStart, clockErr := s.clk.Now()
	if clockErr != nil {
		s.sendRefused(conn, codeClockFailed, "The helper could not read its clock; check the helper service and ask again.")
		return
	}
	if expiredAt(now, beforeStart) {
		s.sendRefused(conn, codeExpired, "The request took longer than 120 seconds; ask again.")
		return
	}

	startGate := make(chan struct{})
	var startGateOnce sync.Once
	closeStartGate := func() {
		startGateOnce.Do(func() { close(startGate) })
	}
	var writeFailed atomic.Bool
	var outputDropped atomic.Bool
	outCh := make(chan string, 32)
	outDone := make(chan struct{})
	go func() {
		defer close(outDone)
		<-startGate
		for text := range outCh {
			if writeFailed.Load() {
				continue
			}
			if err := s.write(conn, outputMessage{Op: "output", Text: text}); err != nil {
				writeFailed.Store(true)
			}
		}
	}()
	emit := func(text string) {
		if writeFailed.Load() {
			return
		}
		select {
		case outCh <- text:
		default:
			// The reader is too far behind; drop this text, not the exit.
			outputDropped.Store(true)
		}
	}
	onStarted := func() {
		succeeded = true
		s.mu.Lock()
		s.pending = false
		cleared = true
		s.mu.Unlock()
		s.logEvent(logEvent{Event: "started", Unit: req.Unit})
		if err := s.write(conn, startedMessage{Op: "started"}); err != nil {
			writeFailed.Store(true)
		}
		closeStartGate()
	}
	exitCode, started, startErr := s.start(s.argv(req.Unit), systemctlEnv(), s.startLimit(), onStarted, emit)
	closeStartGate()
	close(outCh)
	<-outDone
	if !started {
		if startErr == nil {
			startErr = errors.New("start function did not start")
		}
		s.sendRefused(conn, codeStartFailed, "The command could not start; check the systemd service logs, then ask again.")
		return
	}
	if errors.Is(startErr, errStartTimedOut) {
		if !writeFailed.Load() {
			_ = s.write(conn, outputMessage{Op: "output", Text: startTimeoutNotice})
		}
		s.logEvent(logEvent{Event: "start-timeout", Unit: req.Unit})
		return
	}
	if outputDropped.Load() && !writeFailed.Load() {
		_ = s.write(conn, outputMessage{Op: "output", Text: droppedOutputNotice})
	}
	code := exitCode
	s.logEvent(logEvent{Event: "exit", ExitCode: &code})
	if !writeFailed.Load() {
		_ = s.write(conn, exitMessage{Op: "exit", Code: code})
	}
}

func expiredAt(start, now time.Duration) bool {
	return now-start >= time.Duration(requestSeconds)*time.Second
}

func runConnect(socketPath string, stdin io.Reader, stdout io.Writer) error {
	conn, err := net.Dial("unix", socketPath)
	if err != nil {
		return errors.New(connectFailureLine)
	}
	defer conn.Close()
	go func() {
		_, _ = io.Copy(conn, stdin)
		if uc, ok := conn.(*net.UnixConn); ok {
			_ = uc.CloseWrite()
		}
	}()
	_, outErr := io.Copy(stdout, conn)
	if outErr != nil {
		return outErr
	}
	return nil
}

func runServe(paths paths) error {
	if os.Geteuid() != 0 {
		return errors.New("serve must run as root")
	}
	if os.Getenv("LISTEN_FDS") != "1" {
		return errors.New("serve needs systemd socket activation with LISTEN_FDS=1")
	}
	pid := os.Getenv("LISTEN_PID")
	if pid == "" {
		return errors.New("serve needs systemd socket activation with LISTEN_PID set")
	}
	if pid != fmt.Sprintf("%d", os.Getpid()) {
		return errors.New("serve needs LISTEN_PID to equal its own pid")
	}
	sockType, err := syscall.GetsockoptInt(3, syscall.SOL_SOCKET, syscall.SO_TYPE)
	if err != nil || sockType != syscall.SOCK_STREAM {
		return errors.New("fd 3 must be a Unix stream socket")
	}
	addr, err := syscall.Getsockname(3)
	if err != nil {
		return errors.New("fd 3 is not a socket")
	}
	if _, ok := addr.(*syscall.SockaddrUnix); !ok {
		return errors.New("fd 3 must be a Unix stream socket")
	}
	state, err := loadState(paths.Root)
	if err != nil {
		return err
	}
	f := os.NewFile(3, "systemd-socket")
	if f == nil {
		return errors.New("fd 3 is not open")
	}
	listener, err := net.FileListener(f)
	_ = f.Close()
	if err != nil {
		return fmt.Errorf("cannot use fd 3 as a listener: %w", err)
	}
	if _, ok := listener.(*net.UnixListener); !ok {
		_ = listener.Close()
		return errors.New("fd 3 must be a Unix stream socket")
	}
	svc := newService(paths, state, systemClock{}, runStart, &eventLogger{w: os.Stderr})
	return svc.serveListener(listener)
}
