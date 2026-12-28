package main

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	protocolLine   = "notrecode-approved-command 1"
	requestSeconds = 120
	maxReasonRunes = 300
	maxLineBytes   = 64 * 1024
)

var (
	errLineTooLong  = errors.New("line is longer than 64 KiB")
	errNoNewline    = errors.New("line has no newline")
	errUnknownField = errors.New("unknown field")
)

type signedRequest struct {
	Machine    string
	MachineKey string
	Systemctl  string
	Unit       string
	UID        uint32
	Number     string
	Seconds    int
}

func (r signedRequest) bytes() ([]byte, error) {
	if !validMachine(r.Machine) {
		return nil, errors.New("bad machine name")
	}
	if !validHex64(r.MachineKey) {
		return nil, errors.New("bad machine key")
	}
	if r.Systemctl == "" || strings.ContainsAny(r.Systemctl, "\n\r") {
		return nil, errors.New("bad systemctl path")
	}
	if !validUnit(r.Unit) {
		return nil, errors.New("bad unit name")
	}
	if !validHex64(r.Number) {
		return nil, errors.New("bad request number")
	}
	if r.Seconds != requestSeconds {
		return nil, errors.New("bad request seconds")
	}
	var b strings.Builder
	b.WriteString(protocolLine)
	b.WriteString("\n")
	fmt.Fprintf(&b, "machine: %s\n", r.Machine)
	fmt.Fprintf(&b, "machine-key: %s\n", r.MachineKey)
	b.WriteString("run-as: root\n")
	b.WriteString("folder: /\n")
	fmt.Fprintf(&b, "argument: %s\n", r.Systemctl)
	b.WriteString("argument: --no-ask-password\n")
	b.WriteString("argument: --no-pager\n")
	b.WriteString("argument: restart\n")
	b.WriteString("argument: --\n")
	fmt.Fprintf(&b, "argument: %s\n", r.Unit)
	fmt.Fprintf(&b, "asked-by-uid: %d\n", r.UID)
	fmt.Fprintf(&b, "number: %s\n", r.Number)
	fmt.Fprintf(&b, "seconds: %d\n", r.Seconds)
	return []byte(b.String()), nil
}

func newRequestNumber() (string, error) {
	var raw [32]byte
	if _, err := io.ReadFull(rand.Reader, raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

func validHex64(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func validMachine(s string) bool {
	if len(s) < 1 || len(s) > 63 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if i == 0 {
			if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
				return false
			}
			continue
		}
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-') {
			return false
		}
	}
	return true
}

// validUnit matches ^[A-Za-z0-9][A-Za-z0-9@._-]{0,120}\.service$.
func validUnit(s string) bool {
	const suffix = ".service"
	if !strings.HasSuffix(s, suffix) {
		return false
	}
	base := strings.TrimSuffix(s, suffix)
	if len(base) < 1 || len(base) > 121 {
		return false
	}
	for i := 0; i < len(base); i++ {
		c := base[i]
		if i == 0 {
			if !isAlnum(c) {
				return false
			}
			continue
		}
		if !(isAlnum(c) || c == '@' || c == '.' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

func isAlnum(c byte) bool {
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
}

type requestLine struct {
	V      int    `json:"v"`
	Op     string `json:"op"`
	Kind   string `json:"kind"`
	Unit   string `json:"unit"`
	Reason string `json:"reason"`
}

type approveLine struct {
	Op        string `json:"op"`
	Signature string `json:"signature"`
}

type refuseLine struct {
	Op string `json:"op"`
}

type refusal struct {
	Code    string
	Message string
}

func refuse(code, message string) *refusal {
	return &refusal{Code: code, Message: message}
}

const (
	codeBusy            = "busy"
	codeWait            = "wait"
	codeWrongUser       = "wrong-user"
	codeUnknownField    = "unknown-field"
	codeBadRequest      = "bad-request"
	codeBadResponse     = "bad-response"
	codeLineTooLong     = "line-too-long"
	codeBadVersion      = "bad-version"
	codeUnknownKind     = "unknown-kind"
	codeUnitNotAllowed  = "unit-not-allowed"
	codeBadUnit         = "bad-unit"
	codeBadReason       = "bad-reason"
	codeTimeout         = "timeout"
	codeUnitUnreadable  = "unit-unreadable"
	codeUnitNotLoaded   = "unit-not-loaded"
	codeUnitNeedsReload = "unit-needs-reload"
	codeUnitNoFile      = "unit-no-file"
	codeUntrustedPath   = "untrusted-path"
	codeExpired         = "expired"
	codeBadSignature    = "bad-signature"
	codeDeclined        = "declined"
	codeServiceChanged  = "service-changed"
	codeDropped         = "dropped"
	codeStartFailed     = "start-failed"
	codeClockFailed     = "clock-failed"
	codeRandomFailed    = "random-failed"
)

type pendingMessage struct {
	Op              string `json:"op"`
	Request         string `json:"request"`
	HelperSignature string `json:"helperSignature"`
	Reason          string `json:"reason"`
}

type startedMessage struct {
	Op string `json:"op"`
}

type outputMessage struct {
	Op   string `json:"op"`
	Text string `json:"text"`
}

type exitMessage struct {
	Op   string `json:"op"`
	Code int    `json:"code"`
}

type refusedMessage struct {
	Op      string `json:"op"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// decodeStrict checks that data is one JSON object with exactly the allowed
// keys, no duplicates, then decodes it into dst without unknown fields.
func decodeStrict(data []byte, allowed []string, dst any) error {
	allowedSet := make(map[string]bool, len(allowed))
	for _, k := range allowed {
		allowedSet[k] = true
	}
	if !utf8.Valid(data) {
		return errors.New("not valid UTF-8")
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	tok, err := dec.Token()
	if err != nil {
		return fmt.Errorf("not JSON: %w", err)
	}
	delim, ok := tok.(json.Delim)
	if !ok || delim != '{' {
		return errors.New("not a JSON object")
	}
	seen := map[string]bool{}
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return fmt.Errorf("bad JSON: %w", err)
		}
		key, ok := keyTok.(string)
		if !ok {
			return errors.New("bad JSON key")
		}
		if !allowedSet[key] {
			return fmt.Errorf("%w: %s", errUnknownField, key)
		}
		if seen[key] {
			return fmt.Errorf("duplicate field: %s", key)
		}
		seen[key] = true
		var skip json.RawMessage
		if err := dec.Decode(&skip); err != nil {
			return fmt.Errorf("bad JSON value: %w", err)
		}
	}
	if _, err := dec.Token(); err != nil {
		return fmt.Errorf("bad JSON end: %w", err)
	}
	if _, err := dec.Token(); err != io.EOF {
		return errors.New("trailing data after JSON object")
	}
	if len(seen) != len(allowedSet) {
		return errors.New("a required field is missing")
	}
	strict := json.NewDecoder(bytes.NewReader(data))
	strict.DisallowUnknownFields()
	if err := strict.Decode(dst); err != nil {
		return fmt.Errorf("bad JSON: %w", err)
	}
	if _, err := strict.Token(); err != io.EOF {
		return errors.New("trailing data after JSON object")
	}
	return nil
}

func parseRequestLine(data []byte) (requestLine, *refusal) {
	var req requestLine
	err := decodeStrict(data, []string{"v", "op", "kind", "unit", "reason"}, &req)
	if err != nil {
		if errors.Is(err, errUnknownField) {
			return req, refuse(codeUnknownField, "The message has a field this helper does not know; update the client and try again.")
		}
		return req, refuse(codeBadRequest, "The message was not one request line in the helper's format; send a valid request and try again.")
	}
	if req.V != 1 {
		return req, refuse(codeBadVersion, "The request version is not supported; use version 1 of the helper request.")
	}
	if req.Op != "request" {
		return req, refuse(codeBadRequest, "The message is not a request; send a request message first.")
	}
	if req.Kind != "systemctl-restart" {
		return req, refuse(codeUnknownKind, "That kind of request is not supported; ask for a systemctl-restart of a listed unit.")
	}
	if !validUnit(req.Unit) {
		return req, refuse(codeBadUnit, "That unit name is not a plain .service name; choose one of the units the helper lists.")
	}
	if !validReason(req.Reason) {
		return req, refuse(codeBadReason, "Keep the reason to 300 characters or fewer, without control or text-direction characters, and ask again.")
	}
	return req, nil
}

func validReason(s string) bool {
	if !utf8.ValidString(s) || utf8.RuneCountInString(s) > maxReasonRunes {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) {
			return false
		}
		if r == '\u2028' || r == '\u2029' {
			return false
		}
		if r == 0x061C || r == 0x200E || r == 0x200F || (r >= 0x202A && r <= 0x202E) || (r >= 0x2066 && r <= 0x2069) {
			return false
		}
	}
	return true
}

func parseApproverLine(data []byte) (approveLine, bool, *refusal) {
	var head struct {
		Op string `json:"op"`
	}
	if err := json.Unmarshal(data, &head); err != nil {
		return approveLine{}, false, refuse(codeBadResponse, "The answer was not valid JSON; nothing ran. Ask again after the pause.")
	}
	switch head.Op {
	case "approve":
		var app approveLine
		if err := decodeStrict(data, []string{"op", "signature"}, &app); err != nil {
			if errors.Is(err, errUnknownField) {
				return approveLine{}, false, refuse(codeUnknownField, "The approval message has a field this helper does not know; update the client and try again.")
			}
			return approveLine{}, false, refuse(codeBadResponse, "The approval message was malformed; nothing ran. Ask again after the pause.")
		}
		return app, true, nil
	case "refuse":
		var ref refuseLine
		if err := decodeStrict(data, []string{"op"}, &ref); err != nil {
			if errors.Is(err, errUnknownField) {
				return approveLine{}, false, refuse(codeUnknownField, "The refusal message has a field this helper does not know; update the client and try again.")
			}
			return approveLine{}, false, refuse(codeBadResponse, "The refusal message was malformed; nothing ran. Ask again after the pause.")
		}
		return approveLine{}, false, nil
	default:
		return approveLine{}, false, refuse(codeBadResponse, "The answer was not approve or refuse; nothing ran. Ask again after the pause.")
	}
}

func readLine(r *bufio.Reader) ([]byte, error) {
	var line []byte
	for {
		frag, err := r.ReadSlice('\n')
		line = append(line, frag...)
		if len(line) > maxLineBytes+1 {
			return nil, errLineTooLong
		}
		if err == bufio.ErrBufferFull {
			continue
		}
		if err != nil {
			if err == io.EOF && len(line) > 0 {
				if len(line) > maxLineBytes {
					return nil, errLineTooLong
				}
				return nil, errNoNewline
			}
			return nil, err
		}
		if len(line) == 0 || line[len(line)-1] != '\n' {
			return nil, errNoNewline
		}
		line = line[:len(line)-1]
		if len(line) > maxLineBytes {
			return nil, errLineTooLong
		}
		return line, nil
	}
}

func writeMessage(w io.Writer, v any) error {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return err
	}
	if buf.Len()-1 > maxLineBytes {
		return errors.New("outgoing line would be longer than 64 KiB")
	}
	_, err := w.Write(buf.Bytes())
	return err
}
