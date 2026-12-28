package main

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestParseShowOutputRealShape(t *testing.T) {
	out := strings.Join([]string{
		"LoadState=loaded",
		"NeedDaemonReload=no",
		"FragmentPath=/etc/systemd/system/demo.service",
		"WorkingDirectory=",
		"EnvironmentFiles=/etc/foo.env (ignore_errors=yes)",
		"DropInPaths=/etc/systemd/system/demo.service.d/10-test.conf",
		"ExecStartPre={ path=/bin/echo ; argv[]=/bin/echo hello ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }",
		"ExecStart={ path=/usr/bin/sleep ; argv[]=/usr/bin/sleep 300 ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }",
	}, "\n")
	props, ref := parseShowOutput(out)
	if ref != nil {
		t.Fatalf("refused: %+v", ref)
	}
	if props.loadState != "loaded" || props.needDaemonReload != "no" || props.fragmentPath != "/etc/systemd/system/demo.service" {
		t.Fatalf("bad props: %+v", props)
	}
	if len(props.dropInPaths) != 1 || props.dropInPaths[0] != "/etc/systemd/system/demo.service.d/10-test.conf" {
		t.Fatalf("bad dropins: %v", props.dropInPaths)
	}
	if len(props.environmentFiles) != 1 || props.environmentFiles[0] != "/etc/foo.env" {
		t.Fatalf("bad envfiles: %v", props.environmentFiles)
	}
	if !slices.Contains(props.execPrograms, "/bin/echo") || !slices.Contains(props.execPrograms, "/usr/bin/sleep") {
		t.Fatalf("bad exec programs: %v", props.execPrograms)
	}
}

func TestParseShowOutputRefusals(t *testing.T) {
	base := []string{
		"LoadState=loaded",
		"NeedDaemonReload=no",
		"FragmentPath=/etc/systemd/system/demo.service",
	}
	with := func(extra ...string) string { return strings.Join(append(append([]string{}, base...), extra...), "\n") }
	cases := []struct {
		name string
		out  string
		code string
	}{
		{"not loaded", "LoadState=inactive\nNeedDaemonReload=no\nFragmentPath=/x.service", codeUnitNotLoaded},
		{"need reload", "LoadState=loaded\nNeedDaemonReload=yes\nFragmentPath=/x.service", codeUnitNeedsReload},
		{"bad need reload value", "LoadState=loaded\nNeedDaemonReload=maybe\nFragmentPath=/x.service", codeUnitUnreadable},
		{"no fragment line", "LoadState=loaded\nNeedDaemonReload=no", codeUnitUnreadable},
		{"empty fragment", "LoadState=loaded\nNeedDaemonReload=no\nFragmentPath=", codeUnitNoFile},
		{"relative fragment", "LoadState=loaded\nNeedDaemonReload=no\nFragmentPath=relative.service", codeUnitUnreadable},
		{"property without value", with("BrokenLine"), codeUnitUnreadable},
		{"bad property name", with("Bad-Name=x"), codeUnitUnreadable},
		{"missing loadstate", "NeedDaemonReload=no\nFragmentPath=/x.service", codeUnitUnreadable},
		{"duplicate loadstate", with("LoadState=loaded"), codeUnitUnreadable},
		{"exec bad block", with("ExecStart={ path=/bin/true ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }"), codeUnitUnreadable},
		{"exec relative path", with("ExecStart={ path=bin/true ; argv[]=bin/true ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }"), codeUnitUnreadable},
		{"exec no braces", with("ExecStart=/bin/true"), codeUnitUnreadable},
		{"dropin not absolute", with("DropInPaths=relative.conf"), codeUnitUnreadable},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, ref := parseShowOutput(tc.out)
			if ref == nil || ref.Code != tc.code {
				t.Fatalf("got %+v want %s", ref, tc.code)
			}
		})
	}
}

func TestCheckUnitGoodAndSorted(t *testing.T) {
	env := newTestEnv(t)
	chk, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
	if ref != nil {
		t.Fatalf("checkUnit refused: %+v", ref)
	}
	paths := map[string]bool{}
	for i, rec := range chk.Records {
		paths[rec.Path] = true
		if i > 0 && chk.Records[i-1].Path > rec.Path {
			t.Fatalf("records not sorted: %s after %s", rec.Path, chk.Records[i-1].Path)
		}
	}
	for _, want := range []string{"/", env.fakeScript, env.unitFile, env.program, env.argFile} {
		if !paths[want] {
			t.Errorf("missing recorded path %s in %v", want, chk.Records)
		}
	}
}

func TestCheckUnitDetectsChangesBetweenChecks(t *testing.T) {
	cases := []struct {
		name  string
		setup func(t *testing.T, env *testEnv)
		mut   func(t *testing.T, env *testEnv)
	}{
		{
			name: "unit file changed",
			mut: func(t *testing.T, env *testEnv) {
				writeFile(t, env.unitFile, []byte("unit changed a lot\n"), 0o644)
			},
		},
		{
			name: "program changed",
			mut: func(t *testing.T, env *testEnv) {
				writeFile(t, env.program, []byte("program changed a lot\n"), 0o755)
			},
		},
		{
			name: "parent folder changed",
			mut: func(t *testing.T, env *testEnv) {
				if err := os.Chmod(env.parentDir, 0o750); err != nil {
					t.Fatal(err)
				}
			},
		},
		{
			name: "symlink retargeted",
			setup: func(t *testing.T, env *testEnv) {
				real1 := filepath.Join(env.parentDir, "real1.service")
				real2 := filepath.Join(env.parentDir, "real2.service")
				writeFile(t, real1, []byte("one\n"), 0o644)
				writeFile(t, real2, []byte("two\n"), 0o644)
				link := filepath.Join(env.parentDir, "link.service")
				if err := os.Symlink(real1, link); err != nil {
					t.Fatal(err)
				}
				writeFile(t, env.fakeScript, []byte(defaultFakeSystemctl(link, env.program, env.argFile)), 0o755)
			},
			mut: func(t *testing.T, env *testEnv) {
				link := filepath.Join(env.parentDir, "link.service")
				_ = os.Remove(link)
				if err := os.Symlink(filepath.Join(env.parentDir, "real2.service"), link); err != nil {
					t.Fatal(err)
				}
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t)
			if tc.setup != nil {
				tc.setup(t, env)
			}
			first, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
			if ref != nil {
				t.Fatalf("first check refused: %+v", ref)
			}
			tc.mut(t, env)
			second, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
			if ref != nil {
				t.Fatalf("second check refused: %+v", ref)
			}
			if first.equal(second) {
				t.Fatal("change between checks was not detected")
			}
		})
	}
}

func TestCheckUnitRefusesUntrustedPrograms(t *testing.T) {
	t.Run("exec program owned by another uid", func(t *testing.T) {
		env := newTestEnv(t)
		if err := os.Chown(env.program, 65534, 0); err != nil {
			t.Fatal(err)
		}
		_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref == nil || ref.Code != codeUntrustedPath {
			t.Fatalf("got %+v want %s", ref, codeUntrustedPath)
		}
	})
	t.Run("exec program group writable", func(t *testing.T) {
		env := newTestEnv(t)
		if err := os.Chmod(env.program, 0o775); err != nil {
			t.Fatal(err)
		}
		_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref == nil || ref.Code != codeUntrustedPath {
			t.Fatalf("got %+v", ref)
		}
	})
	t.Run("systemctl owned by another uid is refused before running", func(t *testing.T) {
		env := newTestEnv(t)
		marker := filepath.Join(env.root, "ran")
		script := fmt.Sprintf("#!/bin/sh\ntouch %s\nexit 0\n", marker)
		writeFile(t, env.fakeScript, []byte(script), 0o755)
		if err := os.Chown(env.fakeScript, 65534, 0); err != nil {
			t.Fatal(err)
		}
		_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref == nil || ref.Code != codeUntrustedPath {
			t.Fatalf("got %+v", ref)
		}
		if _, err := os.Stat(marker); !os.IsNotExist(err) {
			t.Fatal("systemctl was executed even though it was not root-owned")
		}
	})
	t.Run("symlink owned by another uid", func(t *testing.T) {
		env := newTestEnv(t)
		link := filepath.Join(env.parentDir, "link.service")
		if err := os.Symlink(env.unitFile, link); err != nil {
			t.Fatal(err)
		}
		if err := os.Lchown(link, 65534, 0); err != nil {
			t.Fatal(err)
		}
		writeFile(t, env.fakeScript, []byte(defaultFakeSystemctl(link, env.program, env.argFile)), 0o755)
		_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref == nil || ref.Code != codeUntrustedPath {
			t.Fatalf("got %+v", ref)
		}
	})
	t.Run("symlink loop", func(t *testing.T) {
		env := newTestEnv(t)
		loop := filepath.Join(env.parentDir, "loop.service")
		if err := os.Symlink("loop.service", loop); err != nil {
			t.Fatal(err)
		}
		if ref := inspectPath(loop, map[string]fileRecord{}); ref == nil || ref.Code != codeUntrustedPath {
			t.Fatalf("got %+v", ref)
		}
	})
}

func TestCheckUnitRefusals(t *testing.T) {
	t.Run("need daemon reload", func(t *testing.T) {
		env := newTestEnv(t)
		writeFile(t, env.fakeScript, []byte(strings.Replace(defaultFakeSystemctl(env.unitFile, env.program, env.argFile), "NeedDaemonReload=no", "NeedDaemonReload=yes", 1)), 0o755)
		_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref == nil || ref.Code != codeUnitNeedsReload {
			t.Fatalf("got %+v", ref)
		}
	})
	t.Run("systemctl show fails", func(t *testing.T) {
		env := newTestEnv(t)
		writeFile(t, env.fakeScript, []byte("#!/bin/sh\nexit 1\n"), 0o755)
		_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref == nil || ref.Code != codeUnitUnreadable {
			t.Fatalf("got %+v", ref)
		}
	})
	t.Run("missing fragment file", func(t *testing.T) {
		env := newTestEnv(t)
		writeFile(t, env.fakeScript, []byte(defaultFakeSystemctl(filepath.Join(env.parentDir, "nope.service"), env.program, env.argFile)), 0o755)
		_, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
		if ref == nil || ref.Code != codeUnitUnreadable {
			t.Fatalf("got %+v", ref)
		}
	})
	t.Run("missing absolute argument is skipped", func(t *testing.T) {
		env := newTestEnv(t)
		missing := filepath.Join(env.parentDir, "missing-arg")
		script := defaultFakeSystemctl(env.unitFile, env.program, env.argFile)
		script = strings.Replace(script, env.argFile, env.argFile+" "+missing, 1)
		writeFile(t, env.fakeScript, []byte(script), 0o755)
		if _, ref := checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout); ref != nil {
			t.Fatalf("missing absolute argument should be skipped: %+v", ref)
		}
	})
}

func TestInspectPathStickyRule(t *testing.T) {
	env := newTestEnv(t)
	sticky := filepath.Join(env.root, "store")
	if err := os.Mkdir(sticky, 0o775); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(sticky, 0o775|os.ModeSticky); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(sticky, "prog")
	writeFile(t, file, []byte("x\n"), 0o755)
	if ref := inspectPath(file, map[string]fileRecord{}); ref != nil {
		t.Fatalf("sticky group-writable folder with root entry should be allowed: %+v", ref)
	}
	if err := os.Chmod(sticky, 0o0775); err != nil {
		t.Fatal(err)
	}
	if ref := inspectPath(file, map[string]fileRecord{}); ref == nil || ref.Code != codeUntrustedPath {
		t.Fatalf("non-sticky group-writable folder should be refused: %+v", ref)
	}
	if err := os.Chmod(sticky, 0o777|os.ModeSticky); err != nil {
		t.Fatal(err)
	}
	if ref := inspectPath(file, map[string]fileRecord{}); ref == nil {
		t.Fatalf("other-writable folder should be refused: %+v", ref)
	}
}
