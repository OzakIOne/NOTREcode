package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// nameEnv points the searched folders at three scratch folders and makes the
// demo unit run the bare name "tool" before its real program.
func nameEnv(t *testing.T, name, extra string) (*testEnv, []string) {
	t.Helper()
	env := newTestEnv(t)
	folders := []string{}
	for _, f := range []string{"local", "sbin", "bin"} {
		dir := filepath.Join(env.parentDir, f)
		if err := os.Mkdir(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		folders = append(folders, dir)
	}
	before := programFolders
	programFolders = folders
	t.Cleanup(func() { programFolders = before })
	props := showPropsBase(env.unitFile) + extra +
		"ExecStartPre={ path=" + name + " ; argv[]=" + name + " settle --timeout=10 ; ignore_errors=yes }\n" +
		"ExecStart={ path=" + env.program + " ; argv[]=" + env.program + " ; ignore_errors=no }\n"
	writeShowScript(t, env, props)
	return env, folders
}

func check(env *testEnv) (unitCheck, *refusal) {
	return checkUnit(env.paths.Systemctl, "demo.service", defaultShowTimeout)
}

func TestProgramNameAccepted(t *testing.T) {
	env, folders := nameEnv(t, "tool", "")
	tool := filepath.Join(folders[2], "tool")
	writeFile(t, tool, []byte("tool\n"), 0o755)
	first, ref := check(env)
	if ref != nil {
		t.Fatalf("refused: %+v", ref)
	}
	if !recordHasPath(first.Records, tool) {
		t.Fatal("the program that would run was not recorded")
	}
	for _, folder := range folders[:2] {
		missing := false
		for _, rec := range first.Records {
			missing = missing || (rec.Path == filepath.Join(folder, "tool") && rec.Missing)
		}
		if !missing {
			t.Fatalf("the empty place in %s was not recorded", folder)
		}
	}
	writeFile(t, filepath.Join(folders[0], "tool"), []byte("other\n"), 0o755)
	second, ref := check(env)
	if ref != nil {
		t.Fatalf("second check refused: %+v", ref)
	}
	if first.equal(second) {
		t.Fatal("a program that appeared in an earlier folder was not detected")
	}
}

func TestProgramNameChangeBeforeStartRefused(t *testing.T) {
	env, folders := nameEnv(t, "tool", "")
	writeFile(t, filepath.Join(folders[2], "tool"), []byte("tool\n"), 0o755)
	c := env.dial(env.cfg.UID)
	_, signed := env.requestAndPending(c, "demo.service", "")
	writeFile(t, filepath.Join(folders[1], "tool"), []byte("other\n"), 0o755)
	env.approveGood(c, signed)
	if msg := c.readRefusal(); msg.Code != codeServiceChanged {
		t.Fatalf("got %s", msg.Code)
	}
	if len(env.startCalls()) != 0 {
		t.Fatal("start was called")
	}
}

func TestProgramNameRefusals(t *testing.T) {
	place := func(t *testing.T, folder string, mode os.FileMode) string {
		path := filepath.Join(folder, "tool")
		writeFile(t, path, []byte("tool\n"), mode)
		return path
	}
	cases := map[string]struct {
		code string
		prep func(t *testing.T, folders []string)
	}{
		"in no folder":   {codeUnitUnreadable, func(*testing.T, []string) {}},
		"not executable": {codeUnitUnreadable, func(t *testing.T, f []string) { place(t, f[2], 0o644) }},
		"a folder": {codeUnitUnreadable, func(t *testing.T, f []string) {
			if err := os.Mkdir(filepath.Join(f[2], "tool"), 0o755); err != nil {
				t.Fatal(err)
			}
		}},
		"a later match owned by a user": {codeUntrustedPath, func(t *testing.T, f []string) {
			place(t, f[0], 0o755)
			if err := os.Chown(place(t, f[2], 0o755), 4242, 4242); err != nil {
				t.Fatal(err)
			}
		}},
		"an earlier match that is not executable and writable by others": {codeUntrustedPath, func(t *testing.T, f []string) {
			place(t, f[2], 0o755)
			place(t, f[0], 0o666)
		}},
		"an empty folder writable by its group": {codeUntrustedPath, func(t *testing.T, f []string) {
			place(t, f[2], 0o755)
			if err := os.Chmod(f[0], 0o775); err != nil {
				t.Fatal(err)
			}
		}},
		"an empty folder owned by a user": {codeUntrustedPath, func(t *testing.T, f []string) {
			place(t, f[2], 0o755)
			if err := os.Chown(f[0], 4242, 4242); err != nil {
				t.Fatal(err)
			}
		}},
		"a link into a user's folder": {codeUntrustedPath, func(t *testing.T, f []string) {
			home := filepath.Join(filepath.Dir(f[0]), "home")
			if err := os.Mkdir(home, 0o755); err != nil {
				t.Fatal(err)
			}
			target := place(t, home, 0o755)
			if err := os.Chown(home, 4242, 4242); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(target, filepath.Join(f[2], "tool")); err != nil {
				t.Fatal(err)
			}
		}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			env, folders := nameEnv(t, "tool", "")
			tc.prep(t, folders)
			if _, ref := check(env); ref == nil || ref.Code != tc.code {
				t.Fatalf("got %+v, want %s", ref, tc.code)
			}
		})
	}
}

func TestProgramFoldersAreTheOnesSystemdSearches(t *testing.T) {
	want := []string{"/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"}
	if !slices.Equal(programFolders, want) {
		t.Fatalf("got %v", programFolders)
	}
}

func TestExecFieldsAreKnownAndOnce(t *testing.T) {
	const good = "path=/bin/true ; argv[]=/bin/true ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0"
	for name, tc := range map[string]struct {
		block string
		ok    bool
	}{
		"as systemd prints it":   {good, true},
		"an unknown field":       {"path=/bin/true ; argv[]=/bin/true ; A=1 /srv/x.sh ; ignore_errors=no", false},
		"a field after path":     {"path=true ; x= ; argv[]=true ; ignore_errors=no", false},
		"a known field repeated": {"path=/bin/true ; argv[]=/bin/true ; status=1 /srv/x.sh ; ignore_errors=no ; status=0/0", false},
	} {
		var props showProps
		if err := parseExecProperty(&props, "{ "+tc.block+" }"); (err == nil) != tc.ok {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

func TestProgramNameMissingFolderIsFine(t *testing.T) {
	env, folders := nameEnv(t, "tool", "")
	writeFile(t, filepath.Join(folders[2], "tool"), []byte("tool\n"), 0o755)
	if err := os.Remove(folders[1]); err != nil {
		t.Fatal(err)
	}
	if _, ref := check(env); ref != nil {
		t.Fatalf("refused: %+v", ref)
	}
}

func TestProgramNameWithOwnSearchPathRefused(t *testing.T) {
	env, folders := nameEnv(t, "tool", "")
	writeFile(t, filepath.Join(folders[2], "tool"), []byte("tool\n"), 0o755)
	if _, ref := check(env); ref != nil {
		t.Fatalf("refused without ExecSearchPath: %+v", ref)
	}
	props := showPropsBase(env.unitFile) + "ExecSearchPath=" + folders[2] + "\n" +
		"ExecStart={ path=tool ; argv[]=tool ; ignore_errors=no }\n"
	writeShowScript(t, env, props)
	if _, ref := check(env); ref == nil || ref.Code != codeUnitUnreadable || !strings.Contains(ref.Message, "ExecSearchPath") {
		t.Fatalf("got %+v", ref)
	}
}

func TestProgramNameOddShapesRefused(t *testing.T) {
	for _, name := range []string{"bin/tool", "./tool", "../tool", ".", "..", "-tool", "~tool", "%h", "$TOOL", "to*l"} {
		if validProgramName(name) {
			t.Errorf("%q was accepted as a program name", name)
		}
		env, _ := nameEnv(t, name, "")
		if _, ref := check(env); ref == nil || ref.Code != codeUnitUnreadable {
			t.Errorf("%q: got %+v", name, ref)
		}
	}
}

func TestServicesListsRunningServices(t *testing.T) {
	env := newTestEnv(t)
	other := filepath.Join(env.parentDir, "user-program")
	writeFile(t, other, []byte("x\n"), 0o755)
	if err := os.Chown(other, 4242, 4242); err != nil {
		t.Fatal(err)
	}
	base := showPropsBase(env.unitFile)
	script := "#!/bin/sh\nif [ \"$1\" = list-units ]; then\ncat <<'EOF'\n" +
		"demo.service loaded active running Demo service\n" +
		"mine.service loaded active running Someone's program\n" +
		"broken.service\n" +
		"stopped.service loaded inactive dead Stopped\n" +
		"demo.service loaded active running Named twice\n" +
		"odd\\x2dname.service loaded active running Odd\n" +
		"notrecode-approved-command.service loaded active running Helper\n" +
		"EOF\nexit 0\nfi\nfor unit; do :; done\nprogram=" + env.program + "\n" +
		"[ \"$unit\" = mine.service ] && program=" + other + "\ncat <<EOF\n" + base +
		"ExecStart={ path=$program ; argv[]=$program ; ignore_errors=no }\nEOF\n"
	writeFile(t, env.fakeScript, []byte(script), 0o755)
	var out bytes.Buffer
	if err := runServices(env.paths.Systemctl, defaultShowTimeout, &out); err != nil {
		t.Fatal(err)
	}
	var got servicesAnswer
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.V != 1 || len(got.Services) != 2 {
		t.Fatalf("got %s", out.String())
	}
	if s := got.Services[0]; s.Unit != "demo.service" || !s.OK || s.Code != "" {
		t.Errorf("demo: %+v", s)
	}
	if s := got.Services[1]; s.Unit != "mine.service" || s.OK || s.Code != codeUntrustedPath || s.Message == "" {
		t.Errorf("mine: %+v", s)
	}
}

func TestServicesFailureNamesTheCommand(t *testing.T) {
	env := newTestEnv(t)
	writeFile(t, env.fakeScript, []byte("#!/bin/sh\nexit 1\n"), 0o755)
	var out bytes.Buffer
	err := runServices(env.paths.Systemctl, defaultShowTimeout, &out)
	if err == nil || !strings.Contains(err.Error(), "list-units") || out.Len() != 0 {
		t.Fatalf("err %v, out %q", err, out.String())
	}
}
