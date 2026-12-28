package main

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func showPropsBase(unitFile string) string {
	return "LoadState=loaded\nNeedDaemonReload=no\nFragmentPath=" + unitFile + "\nSourcePath=\nDropInPaths=\nEnvironmentFiles=\nWorkingDirectory=\n"
}

func writeShowScript(t *testing.T, env *testEnv, props string) {
	t.Helper()
	script := "#!/bin/sh\nif [ \"$1\" = \"show\" ]; then\ncat <<'EOF'\n" + props + "\nEOF\nexit 0\nfi\nexit 9\n"
	writeFile(t, env.fakeScript, []byte(script), 0o755)
}

func writeExecShow(t *testing.T, env *testEnv, workingDir, argvLine string) {
	t.Helper()
	props := showPropsBase(env.unitFile)
	if workingDir != "" {
		props = strings.Replace(props, "WorkingDirectory=\n", "WorkingDirectory="+workingDir+"\n", 1)
	}
	props += fmt.Sprintf("ExecStart={ path=%s ; argv[]=%s ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n", env.program, argvLine)
	writeShowScript(t, env, props)
}

func TestMissingAbsoluteArgumentWalksExistingParents(t *testing.T) {
	env := newTestEnv(t)
	writeExecShow(t, env, "", env.program+" /tmp/run.sh")
	_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
	if ref == nil || ref.Code != codeUntrustedPath {
		t.Fatalf("missing /tmp argument should be refused through /tmp: %+v", ref)
	}
}

func TestMissingSafeArgumentRecordedAndAppearanceRefused(t *testing.T) {
	t.Run("records missing", func(t *testing.T) {
		env := newTestEnv(t)
		missing := filepath.Join(env.parentDir, "later.sh")
		writeExecShow(t, env, "", env.program+" "+missing)
		first, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref != nil {
			t.Fatalf("first check refused: %+v", ref)
		}
		found := false
		for _, rec := range first.Records {
			if rec.Path == missing && rec.Missing {
				found = true
			}
		}
		if !found {
			t.Fatalf("missing path was not recorded: %v", first.Records)
		}
		writeFile(t, missing, []byte("now\n"), 0o644)
		second, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref != nil {
			t.Fatalf("second check refused: %+v", ref)
		}
		if first.equal(second) {
			t.Fatal("appearance of the missing file was not detected")
		}
	})
	t.Run("appears before start gives service-changed", func(t *testing.T) {
		env := newTestEnv(t)
		missing := filepath.Join(env.parentDir, "appears.sh")
		writeExecShow(t, env, "", env.program+" "+missing)
		c := env.dial(env.cfg.UID)
		_, signed := env.requestAndPending(c, "demo.service", "")
		writeFile(t, missing, []byte("now\n"), 0o644)
		env.approveGood(c, signed)
		if msg := c.readRefusal(); msg.Code != codeServiceChanged {
			t.Fatalf("got %s", msg.Code)
		}
		if len(env.startCalls()) != 0 {
			t.Fatal("start was called")
		}
	})
}

func TestRelativeArgumentUsesWorkingDirectory(t *testing.T) {
	t.Run("relative script in user folder refused", func(t *testing.T) {
		env := newTestEnv(t)
		userDir := filepath.Join(env.parentDir, "user")
		if err := os.Mkdir(userDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Chown(userDir, 4242, 4242); err != nil {
			t.Fatal(err)
		}
		serverJS := filepath.Join(userDir, "server.js")
		writeFile(t, serverJS, []byte("js\n"), 0o644)
		if err := os.Chown(serverJS, 4242, 4242); err != nil {
			t.Fatal(err)
		}
		writeExecShow(t, env, userDir, env.program+" server.js")
		_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref == nil || ref.Code != codeUntrustedPath {
			t.Fatalf("relative server.js in user folder should be refused: %+v", ref)
		}
	})
	t.Run("relative missing path skipped", func(t *testing.T) {
		env := newTestEnv(t)
		writeExecShow(t, env, env.parentDir, env.program+" does-not-exist.js")
		first, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref != nil {
			t.Fatalf("refused: %+v", ref)
		}
		for _, rec := range first.Records {
			if strings.HasSuffix(rec.Path, "does-not-exist.js") {
				t.Fatal("missing relative argument should be skipped")
			}
		}
	})
	t.Run("working directory forms", func(t *testing.T) {
		valid := map[string]string{
			"":          "/",
			"/var/lib":  "/var/lib",
			"-/var/lib": "/var/lib",
			"!/var/lib": "/var/lib",
		}
		for in, want := range valid {
			got, err := parseWorkingDirectory(in)
			if err != nil || got != want {
				t.Errorf("parseWorkingDirectory(%q) = %q, %v; want %q", in, got, err, want)
			}
		}
		bad := []string{"~", "~/sub", "relative", "!", "-", "%h", "!/~", "--/var", "!-/var"}
		for _, in := range bad {
			if _, err := parseWorkingDirectory(in); err == nil {
				t.Errorf("parseWorkingDirectory(%q) should fail", in)
			}
		}
	})
	t.Run("bad working directory in unit refused", func(t *testing.T) {
		env := newTestEnv(t)
		for _, wd := range []string{"~", "~/sub", "relative", "!", "-", "%h"} {
			props := showPropsBase(env.unitFile)
			props = strings.Replace(props, "WorkingDirectory=\n", "WorkingDirectory="+wd+"\n", 1)
			writeShowScript(t, env, props)
			_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
			if ref == nil || ref.Code != codeUnitUnreadable || !strings.Contains(ref.Message, "WorkingDirectory") {
				t.Errorf("WorkingDirectory=%q: got %+v", wd, ref)
			}
		}
	})
}

func TestRelativeArgumentResolvesThroughSymlinkedWorkingDirectory(t *testing.T) {
	cases := []struct {
		name    string
		makeBad func(t *testing.T, path string)
	}{
		{"not owned by root", func(t *testing.T, path string) {
			if err := os.Chown(path, 4242, 0); err != nil {
				t.Fatal(err)
			}
		}},
		{"group writable", func(t *testing.T, path string) {
			if err := os.Chmod(path, 0o664); err != nil {
				t.Fatal(err)
			}
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t)
			realRoot := filepath.Join(env.root, "real")
			realDeep := filepath.Join(realRoot, "deep")
			if err := os.MkdirAll(realDeep, 0o755); err != nil {
				t.Fatal(err)
			}
			realFile := filepath.Join(realRoot, "run.js")
			writeFile(t, realFile, []byte("js\n"), 0o644)
			tc.makeBad(t, realFile)
			alias := filepath.Join(env.root, "alias")
			if err := os.Symlink(realDeep, alias); err != nil {
				t.Fatal(err)
			}
			// A textual collapse of alias/../run.js lands on this safe file.
			writeFile(t, filepath.Join(env.root, "run.js"), []byte("safe\n"), 0o644)
			writeExecShow(t, env, alias, env.program+" ../run.js")
			_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
			if ref == nil || ref.Code != codeUntrustedPath {
				t.Fatalf("expected untrusted-path refusal through the symlinked working folder, got %+v", ref)
			}
		})
	}
}

func TestRelativeOptionValuePathsInspected(t *testing.T) {
	t.Run("untrusted relative values refused", func(t *testing.T) {
		for _, tc := range []struct {
			arg string
			rel string
		}{
			{"--config=conf/app.json", "conf/app.json"},
			{"--require=./x.js", "x.js"},
		} {
			t.Run(tc.arg, func(t *testing.T) {
				env := newTestEnv(t)
				path := filepath.Join(env.parentDir, tc.rel)
				writeFile(t, path, []byte("x\n"), 0o644)
				if err := os.Chown(path, 4242, 0); err != nil {
					t.Fatal(err)
				}
				writeExecShow(t, env, env.parentDir, env.program+" "+tc.arg)
				_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
				if ref == nil || ref.Code != codeUntrustedPath {
					t.Fatalf("relative option value %s should be refused: %+v", tc.arg, ref)
				}
			})
		}
	})
	t.Run("missing or empty relative values ignored", func(t *testing.T) {
		for _, arg := range []string{"--require=./missing.js", "--config=conf/missing.json", "--empty="} {
			t.Run(arg, func(t *testing.T) {
				env := newTestEnv(t)
				writeExecShow(t, env, env.parentDir, env.program+" "+arg)
				if _, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout); ref != nil {
					t.Fatalf("missing relative option value %s should be ignored: %+v", arg, ref)
				}
			})
		}
	})
}

func TestOptionValuePathsInspected(t *testing.T) {
	for _, arg := range []string{"--config=/tmp/evil", "KEY=/tmp/evil"} {
		t.Run(arg, func(t *testing.T) {
			env := newTestEnv(t)
			writeExecShow(t, env, "", env.program+" "+arg)
			_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
			if ref == nil || ref.Code != codeUntrustedPath {
				t.Fatalf("option value path should be refused: %+v", ref)
			}
		})
	}
	t.Run("safe existing option value recorded", func(t *testing.T) {
		env := newTestEnv(t)
		writeExecShow(t, env, "", env.program+" --config="+env.argFile)
		chk, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref != nil {
			t.Fatalf("refused: %+v", ref)
		}
		if !recordHasPath(chk.Records, env.argFile) {
			t.Fatalf("arg file not recorded: %v", chk.Records)
		}
	})
	t.Run("missing option value path recorded", func(t *testing.T) {
		env := newTestEnv(t)
		missing := filepath.Join(env.parentDir, "option.conf")
		writeExecShow(t, env, "", env.program+" --config="+missing)
		first, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref != nil {
			t.Fatalf("first check refused: %+v", ref)
		}
		writeFile(t, missing, []byte("conf\n"), 0o644)
		second, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref != nil {
			t.Fatalf("second check refused: %+v", ref)
		}
		if first.equal(second) {
			t.Fatal("option value file appearance not detected")
		}
	})
}

func recordHasPath(records []fileRecord, path string) bool {
	for _, rec := range records {
		if rec.Path == path {
			return true
		}
	}
	return false
}

func TestParseArgvTokensQuotes(t *testing.T) {
	cases := []struct {
		in   string
		want []string
	}{
		{`/usr/bin/foo "/opt/a b/run.sh"`, []string{"/usr/bin/foo", "/opt/a b/run.sh"}},
		{`/usr/bin/foo '/opt/a b/run.sh'`, []string{"/usr/bin/foo", "/opt/a b/run.sh"}},
		{`/usr/bin/foo $'/opt/a\x20b/run.sh'`, []string{"/usr/bin/foo", "/opt/a b/run.sh"}},
		{`/usr/bin/foo $'a\nb\t\x41'`, []string{"/usr/bin/foo", "a\nb\tA"}},
		{`/usr/bin/foo bar\ baz`, []string{"/usr/bin/foo", "bar baz"}},
		{`/usr/bin/foo ""`, []string{"/usr/bin/foo", ""}},
		{`/usr/bin/foo "a\"b" 'c'\''d'`, []string{"/usr/bin/foo", `a"b`, "c'd"}},
	}
	for _, tc := range cases {
		got, err := parseArgvTokens(tc.in)
		if err != nil {
			t.Errorf("parseArgvTokens(%q) error: %v", tc.in, err)
			continue
		}
		if !slices.Equal(got, tc.want) {
			t.Errorf("parseArgvTokens(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	bad := []string{`"/opt/a b`, `'opt`, `$'opt`, `"a\q"`, `$'a\q'`, `foo\`}
	for _, in := range bad {
		if got, err := parseArgvTokens(in); err == nil {
			t.Errorf("parseArgvTokens(%q) = %q, expected error", in, got)
		}
	}
}

func TestQuotedExecArgumentsInspected(t *testing.T) {
	env := newTestEnv(t)
	spaceDir := filepath.Join(env.parentDir, "a b")
	if err := os.Mkdir(spaceDir, 0o755); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(spaceDir, "run.sh")
	writeFile(t, other, []byte("run\n"), 0o755)
	if err := os.Chown(other, 65534, 0); err != nil {
		t.Fatal(err)
	}
	forms := []string{
		`"` + other + `"`,
		`'` + other + `'`,
		`$'` + strings.ReplaceAll(other, " ", `\x20`) + `'`,
	}
	for _, form := range forms {
		writeExecShow(t, env, "", env.program+" "+form)
		_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref == nil || ref.Code != codeUntrustedPath {
			t.Fatalf("quoted argument %s should be refused: %+v", form, ref)
		}
	}
	if err := os.Chown(other, 0, 0); err != nil {
		t.Fatal(err)
	}
	writeExecShow(t, env, "", env.program+` "`+other+`"`)
	chk, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
	if ref != nil {
		t.Fatalf("quoted root path refused: %+v", ref)
	}
	if !recordHasPath(chk.Records, other) {
		t.Fatalf("quoted path not recorded: %v", chk.Records)
	}
}

func TestMalformedQuotesInExecRefused(t *testing.T) {
	cases := []string{
		`ExecStart={ path=/bin/foo ; argv[]=/bin/foo "/opt/a b ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }`,
		`ExecStart={ path=/bin/foo ; argv[]=/bin/foo 'opt ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }`,
		`ExecStart={ path=/bin/foo ; argv[]=/bin/foo $'opt ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }`,
		`ExecStart={ path=/bin/foo ; argv[]=/bin/foo $'/opt/\q' ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }`,
	}
	for _, extra := range cases {
		out := strings.Join([]string{
			"LoadState=loaded",
			"NeedDaemonReload=no",
			"FragmentPath=/etc/systemd/system/demo.service",
			extra,
		}, "\n")
		_, ref := parseShowOutput(out)
		if ref == nil || ref.Code != codeUnitUnreadable {
			t.Errorf("line %q: got %+v", extra, ref)
		}
	}
}

func TestExecBlockDuplicatePathOrArgvRefused(t *testing.T) {
	cases := []string{
		`ExecStart={ path=/bin/a ; path=/bin/a ; argv[]=/bin/a ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }`,
		`ExecStart={ path=/bin/a ; argv[]=/bin/a ; argv[]=/bin/a ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }`,
	}
	for _, extra := range cases {
		out := strings.Join([]string{
			"LoadState=loaded",
			"NeedDaemonReload=no",
			"FragmentPath=/etc/systemd/system/demo.service",
			extra,
		}, "\n")
		_, ref := parseShowOutput(out)
		if ref == nil || ref.Code != codeUnitUnreadable {
			t.Errorf("line %q: got %+v", extra, ref)
		}
	}
}

func TestForbiddenUnitSettingsRefused(t *testing.T) {
	settings := []string{
		"RootDirectory", "RootImage", "BindPaths", "BindReadOnlyPaths",
		"MountImages", "ExtensionImages", "ExtensionDirectories",
	}
	for _, setting := range settings {
		t.Run(setting, func(t *testing.T) {
			out := "LoadState=loaded\nNeedDaemonReload=no\nFragmentPath=/etc/systemd/system/demo.service\n" + setting + "=/somewhere\n"
			_, ref := parseShowOutput(out)
			if ref == nil || ref.Code != codeUnitUnreadable || !strings.Contains(ref.Message, setting) {
				t.Fatalf("got %+v, want unit-unreadable naming %s", ref, setting)
			}
			empty := "LoadState=loaded\nNeedDaemonReload=no\nFragmentPath=/etc/systemd/system/demo.service\n" + setting + "=\n"
			if _, ref := parseShowOutput(empty); ref != nil {
				t.Fatalf("empty %s should be accepted: %+v", setting, ref)
			}
		})
	}
}

func TestUnaskedPropertyRefused(t *testing.T) {
	out := "LoadState=loaded\nNeedDaemonReload=no\nFragmentPath=/etc/systemd/system/demo.service\nId=demo.service\n"
	_, ref := parseShowOutput(out)
	if ref == nil || ref.Code != codeUnitUnreadable {
		t.Fatalf("got %+v", ref)
	}
}

func TestSystemctlShowAsksOnlyReadProperties(t *testing.T) {
	env := newTestEnv(t)
	argsFile := filepath.Join(env.root, "show-args")
	props := showPropsBase(env.unitFile) + fmt.Sprintf("ExecStart={ path=%s ; argv[]=%s ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n", env.program, env.program)
	script := "#!/bin/sh\nif [ \"$1\" = \"show\" ]; then\nprintf '%s\\n' \"$@\" > " + argsFile + "\ncat <<'EOF'\n" + props + "\nEOF\nexit 0\nfi\nexit 9\n"
	writeFile(t, env.fakeScript, []byte(script), 0o755)
	if _, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout); ref != nil {
		t.Fatalf("checkUnit refused: %+v", ref)
	}
	data, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	var want []string
	want = append(want, "show")
	for _, p := range requestedProperties {
		want = append(want, "--property="+p)
	}
	want = append(want, "demo.service")
	if !slices.Equal(lines, want) {
		t.Fatalf("systemctl args:\n got %q\nwant %q", lines, want)
	}
}

func TestSystemctlShowTimeoutRefuses(t *testing.T) {
	env := newTestEnv(t)
	writeFile(t, env.fakeScript, []byte("#!/bin/sh\nif [ \"$1\" = \"show\" ]; then\nexec sleep 2\nfi\nexit 9\n"), 0o755)
	start := time.Now()
	_, ref := checkUnit(env.paths.Systemctl, "demo.service", 50*time.Millisecond)
	if ref == nil || ref.Code != codeUnitUnreadable {
		t.Fatalf("got %+v", ref)
	}
	if time.Since(start) > 1500*time.Millisecond {
		t.Fatalf("timeout took too long: %s", time.Since(start))
	}
}

func TestFolderRecordIgnoresTimesAndSize(t *testing.T) {
	env := newTestEnv(t)
	first, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
	if ref != nil {
		t.Fatalf("first check refused: %+v", ref)
	}
	var folderRec *fileRecord
	var fileRec *fileRecord
	for i := range first.Records {
		rec := first.Records[i]
		if rec.Path == env.parentDir {
			copyRec := rec
			folderRec = &copyRec
		}
		if rec.Path == env.program {
			copyRec := rec
			fileRec = &copyRec
		}
	}
	if folderRec == nil || !isDirMode(folderRec.Mode) || folderRec.Owner != 0 || folderRec.Group != 0 {
		t.Fatalf("bad folder record: %+v", folderRec)
	}
	if fileRec == nil || fileRec.Owner != 0 || fileRec.Group != 0 || fileRec.Size == 0 {
		t.Fatalf("bad file record: %+v", fileRec)
	}
	extra := filepath.Join(env.parentDir, "unrelated.txt")
	writeFile(t, extra, []byte("x\n"), 0o644)
	second, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
	if ref != nil {
		t.Fatalf("second check refused: %+v", ref)
	}
	if !first.equal(second) {
		t.Fatal("adding an unrelated file changed a folder comparison")
	}
	if err := os.Chown(env.parentDir, 0, 1); err != nil {
		t.Fatal(err)
	}
	third, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
	if ref != nil {
		t.Fatalf("third check refused: %+v", ref)
	}
	if first.equal(third) {
		t.Fatal("folder group change was not detected")
	}
}
