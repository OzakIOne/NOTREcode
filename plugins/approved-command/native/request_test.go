package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestSignedBytesExactOrder(t *testing.T) {
	machineKey := strings.Repeat("ab", 32)
	number := strings.Repeat("cd", 32)
	got, err := signedRequest{
		Machine:    "office-pi",
		MachineKey: machineKey,
		Systemctl:  "/usr/bin/systemctl",
		Unit:       "demo.service",
		UID:        123,
		Number:     number,
		Seconds:    120,
	}.bytes()
	if err != nil {
		t.Fatalf("bytes: %v", err)
	}
	want := "notrecode-approved-command 1\n" +
		"machine: office-pi\n" +
		"machine-key: " + machineKey + "\n" +
		"run-as: root\n" +
		"folder: /\n" +
		"argument: /usr/bin/systemctl\n" +
		"argument: --no-ask-password\n" +
		"argument: --no-pager\n" +
		"argument: restart\n" +
		"argument: --\n" +
		"argument: demo.service\n" +
		"asked-by-uid: 123\n" +
		"number: " + number + "\n" +
		"seconds: 120\n"
	if string(got) != want {
		t.Fatalf("signed bytes mismatch:\n got %q\nwant %q", string(got), want)
	}
	for i := 0; i < len(got); i++ {
		if got[i] >= 0x80 {
			t.Fatalf("signed bytes are not ASCII")
		}
	}
}

func TestSignedBytesRejectsBadFields(t *testing.T) {
	base := func() signedRequest {
		return signedRequest{
			Machine:    "m",
			MachineKey: strings.Repeat("a", 64),
			Systemctl:  "/usr/bin/systemctl",
			Unit:       "demo.service",
			UID:        1,
			Number:     strings.Repeat("b", 64),
			Seconds:    120,
		}
	}
	cases := []struct {
		name   string
		change func(*signedRequest)
	}{
		{"machine empty", func(r *signedRequest) { r.Machine = "" }},
		{"machine uppercase", func(r *signedRequest) { r.Machine = "Bad" }},
		{"machine newline", func(r *signedRequest) { r.Machine = "bad\n" }},
		{"machine too long", func(r *signedRequest) { r.Machine = strings.Repeat("a", 64) }},
		{"machine-key short", func(r *signedRequest) { r.MachineKey = "abc" }},
		{"machine-key uppercase", func(r *signedRequest) { r.MachineKey = strings.Repeat("A", 64) }},
		{"systemctl newline", func(r *signedRequest) { r.Systemctl = "/usr/bin/systemctl\nx" }},
		{"unit bad", func(r *signedRequest) { r.Unit = "-bad.service" }},
		{"number short", func(r *signedRequest) { r.Number = "12" }},
		{"seconds wrong", func(r *signedRequest) { r.Seconds = 119 }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := base()
			tc.change(&r)
			if _, err := r.bytes(); err == nil {
				t.Fatal("expected refusal")
			}
		})
	}
}

func TestValidUnitNames(t *testing.T) {
	good := []string{"a.service", "demo.service", "foo@bar.service", "A-z_0.9@x.service", "x" + strings.Repeat("a", 120) + ".service"}
	for _, u := range good {
		if !validUnit(u) {
			t.Errorf("validUnit(%q) = false", u)
		}
	}
	bad := []string{
		"-x.service", "x .service", "x\n.service", "x/y.service", "x", "x.service\n", "x.servicex",
		".service", "x..service/x", "x\t.service", strings.Repeat("a", 122) + ".service", "", "x.SERVICE",
	}
	for _, u := range bad {
		if validUnit(u) {
			t.Errorf("validUnit(%q) = true", u)
		}
	}
}

func TestParseRequestLine(t *testing.T) {
	req, ref := parseRequestLine([]byte(`{"v":1,"op":"request","kind":"systemctl-restart","unit":"demo.service","reason":"why"}`))
	if ref != nil || req.Unit != "demo.service" || req.Reason != "why" {
		t.Fatalf("good request refused: %+v %+v", req, ref)
	}
	long := strings.Repeat("é", 300)
	if req, ref := parseRequestLine([]byte(`{"v":1,"op":"request","kind":"systemctl-restart","unit":"demo.service","reason":"` + long + `"}`)); ref != nil || req.Reason != long {
		t.Fatalf("300 characters must be allowed: %+v", ref)
	}
	tooLong := strings.Repeat("é", 301)
	if _, ref := parseRequestLine([]byte(`{"v":1,"op":"request","kind":"systemctl-restart","unit":"demo.service","reason":"` + tooLong + `"}`)); ref == nil || ref.Code != codeBadReason {
		t.Fatalf("301 characters must be refused: %+v", ref)
	}
	cases := []struct {
		name string
		raw  string
		code string
	}{
		{"unknown field", `{"v":1,"op":"request","kind":"systemctl-restart","unit":"demo.service","reason":"","extra":1}`, codeUnknownField},
		{"duplicate field", `{"v":1,"op":"request","kind":"systemctl-restart","unit":"demo.service","reason":"a","reason":"b"}`, codeBadRequest},
		{"case changed key", `{"V":1,"op":"request","kind":"systemctl-restart","unit":"demo.service","reason":""}`, codeUnknownField},
		{"trailing data", `{"v":1,"op":"request","kind":"systemctl-restart","unit":"demo.service","reason":""} {}`, codeBadRequest},
		{"not object", `[1,2]`, codeBadRequest},
		{"bad version", `{"v":2,"op":"request","kind":"systemctl-restart","unit":"demo.service","reason":""}`, codeBadVersion},
		{"not request op", `{"v":1,"op":"approve","kind":"systemctl-restart","unit":"demo.service","reason":""}`, codeBadRequest},
		{"unknown kind", `{"v":1,"op":"request","kind":"systemctl-stop","unit":"demo.service","reason":""}`, codeUnknownKind},
		{"bad unit dash", `{"v":1,"op":"request","kind":"systemctl-restart","unit":"-demo.service","reason":""}`, codeBadUnit},
		{"bad unit space", `{"v":1,"op":"request","kind":"systemctl-restart","unit":"de mo.service","reason":""}`, codeBadUnit},
		{"bad unit newline", `{"v":1,"op":"request","kind":"systemctl-restart","unit":"de\nmo.service","reason":""}`, codeBadUnit},
		{"bad unit slash", `{"v":1,"op":"request","kind":"systemctl-restart","unit":"a/b.service","reason":""}`, codeBadUnit},
		{"wrong type", `{"v":"1","op":"request","kind":"systemctl-restart","unit":"demo.service","reason":""}`, codeBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, ref := parseRequestLine([]byte(tc.raw))
			if ref == nil || ref.Code != tc.code {
				t.Fatalf("got %+v, want code %s", ref, tc.code)
			}
		})
	}
}

func TestReasonRefusesControlsAndDirectionCharacters(t *testing.T) {
	makeLine := func(reason string) []byte {
		data, err := json.Marshal(map[string]any{
			"v": 1, "op": "request", "kind": "systemctl-restart",
			"unit": "demo.service", "reason": reason,
		})
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	for _, allowed := range []string{"plain reason", "é and 😀", "a b\u00a0c"} {
		if _, ref := parseRequestLine(makeLine(allowed)); ref != nil {
			t.Errorf("allowed reason %q refused: %+v", allowed, ref)
		}
	}
	bad := []string{
		"line\nbreak", "tab\there", "cr\rhere", "nul\x00here", "bell\x07", "del\x7f", "c1\u0085",
		"line sep\u2028", "para sep\u2029", "arabic letter mark\u061c", "lrm\u200e", "rlm\u200f",
		"embed\u202a", "override\u202b", "pdf\u202c", "lri\u202d", "rli\u202e",
		"lri\u2066", "rli\u2067", "fsi\u2068", "pdi\u2069",
	}
	for _, reason := range bad {
		if _, ref := parseRequestLine(makeLine(reason)); ref == nil || ref.Code != codeBadReason {
			t.Errorf("reason %q: got %+v want %s", reason, ref, codeBadReason)
		}
	}
}

func TestReadLineLimit(t *testing.T) {
	exact := bytes.Repeat([]byte("a"), maxLineBytes)
	line, err := readLine(bufio.NewReader(bytes.NewReader(append(exact, '\n'))))
	if err != nil || len(line) != maxLineBytes {
		t.Fatalf("exact 64 KiB line: len=%d err=%v", len(line), err)
	}
	tooBig := append(bytes.Repeat([]byte("a"), maxLineBytes+1), '\n')
	if _, err := readLine(bufio.NewReader(bytes.NewReader(tooBig))); err != errLineTooLong {
		t.Fatalf("over 64 KiB: %v", err)
	}
	if _, err := readLine(bufio.NewReader(bytes.NewReader(bytes.Repeat([]byte("a"), maxLineBytes+100)))); err != errLineTooLong {
		t.Fatalf("over 64 KiB without newline: %v", err)
	}
	if _, err := readLine(bufio.NewReader(bytes.NewReader([]byte("no newline")))); err != errNoNewline {
		t.Fatalf("no newline: %v", err)
	}
}

func TestEscapeOutput(t *testing.T) {
	got := escapeOutput([]byte{'a', 0x01, '\n', 0x7f, 0x80, 0xff, '~', 0x20})
	want := "a\\x01\\x0a\\x7f\\x80\\xff~ "
	if got != want {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestWriteMessageLimit(t *testing.T) {
	var buf bytes.Buffer
	if err := writeMessage(&buf, outputMessage{Op: "output", Text: strings.Repeat("x", maxLineBytes)}); err == nil {
		t.Fatal("expected refusal for a line above 64 KiB")
	}
	if err := writeMessage(&buf, outputMessage{Op: "output", Text: "ok"}); err != nil || !strings.HasSuffix(buf.String(), "\n") {
		t.Fatalf("small line failed: %v %q", err, buf.String())
	}
}

func TestJSONLineOnePerLine(t *testing.T) {
	var buf bytes.Buffer
	if err := writeMessage(&buf, refusedMessage{Op: "refused", Code: codeBusy, Message: "x"}); err != nil {
		t.Fatal(err)
	}
	if bytes.Count(buf.Bytes(), []byte("\n")) != 1 {
		t.Fatalf("expected one newline: %q", buf.String())
	}
	var m map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(buf.Bytes()), &m); err != nil {
		t.Fatal(err)
	}
	if m["op"] != "refused" || m["code"] != codeBusy {
		t.Fatalf("bad message: %v", m)
	}
}

func FuzzParseRequestLine(f *testing.F) {
	for _, seed := range []string{
		`{"v":1,"op":"request","kind":"systemctl-restart","unit":"demo.service","reason":"why"}`,
		`{}`,
		`{"v":1,"op":"request","kind":"systemctl-restart","unit":"-x.service","reason":""}`,
		`null`,
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		_, ref := parseRequestLine([]byte(raw))
		if ref != nil && ref.Code == "" {
			t.Fatalf("refusal without code")
		}
	})
}

func FuzzReadLine(f *testing.F) {
	f.Add([]byte("hello\n"))
	f.Add([]byte(strings.Repeat("x", 1000) + "\n"))
	f.Fuzz(func(t *testing.T, data []byte) {
		_, _ = readLine(bufio.NewReader(bytes.NewReader(data)))
	})
}

func FuzzEscapeOutput(f *testing.F) {
	f.Add([]byte("hello\n"))
	f.Add([]byte{0, 1, 0x7f, 0x80, 0xff})
	f.Fuzz(func(t *testing.T, data []byte) {
		out := escapeOutput(data)
		for i := 0; i < len(out); i++ {
			if out[i] < 0x20 || out[i] > 0x7e {
				t.Fatalf("unescaped byte in %q", out)
			}
		}
	})
}
