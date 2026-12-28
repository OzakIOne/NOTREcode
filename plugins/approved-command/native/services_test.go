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
		"ExecStartPre={ path=" + name + " ; argv[]=" + name + " settle --timeout=10 ; ignore_errors=yes ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n" +
		"ExecStart={ path=" + env.program + " ; argv[]=" + env.program + " ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n"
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
		"as systemd prints it":    {good, true},
		"after a run":             {"path=/bin/true ; argv[]=/bin/true x ; ignore_errors=yes ; start_time=[Mon 2026-12-28 10:00:00 CET] ; stop_time=[Mon 2026-12-28 10:00:01 +0530] ; pid=12 ; code=killed ; status=15/TERM", true},
		"after an exit":           {"path=/bin/true ; argv[]=/bin/true ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=12 ; code=exited ; status=1", true},
		"a semicolon argument":    {strings.Replace(good, "argv[]=/bin/true", "argv[]=/bin/true a ; b", 1), true},
		"a missing field":         {strings.Replace(good, " ; pid=0", "", 1), false},
		"a field after path":      {strings.Replace(good, "path=/bin/true", "path=/bin/true ; x=", 1), false},
		"path twice":              {"path=/bin/true ; " + good, false},
		"argv twice":              {strings.Replace(good, " ; ignore", " ; argv[]=/bin/true ; ignore", 1), false},
		"a field after the last":  {good + " ; x=1", false},
		"text after the line":     {good + " } /srv/x.sh", false},
		"no zone in a time":       {strings.Replace(good, "start_time=[n/a]", "start_time=[Mon 2026-12-28 10:00:00]", 1), true},
		"a year out of range":     {strings.Replace(good, "start_time=[n/a]", "start_time=[--- XXXX-XX-XX XX:XX:XX]", 1), true},
		"a path in a time":        {strings.Replace(good, "start_time=[n/a]", "start_time=[a /srv/x.sh b]", 1), false},
		"a path in the stop time": {strings.Replace(good, "stop_time=[n/a]", "stop_time=[a /srv/x.sh b]", 1), false},
		"an empty first argument": {strings.Replace(good, "argv[]=/bin/true", "argv[]= /srv/x.sh", 1), false},
		"an empty later argument": {strings.Replace(good, "argv[]=/bin/true", "argv[]=/bin/true  x", 1), true},
		"text in a status field":  {strings.Replace(good, "code=(null)", "code=/srv/x.sh", 1), false},
		"a quote in the path":     {`path=/bin/"true" ; ` + good[len("path=/bin/true ; "):], false},
		"a backslash in the path": {`path=/bin/tru\x65 ; ` + good[len("path=/bin/true ; "):], false},
	} {
		var props showProps
		if err := parseExecProperty(&props, "{ "+tc.block+" }"); (err == nil) != tc.ok {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

// An argument can hold any text, also text that looks like the end of the line.
func TestArgumentsAreReadToTheEndOfTheLine(t *testing.T) {
	const tail = " ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }"
	for name, args := range map[string]string{
		"a line inside an argument":    "x" + tail + " { path=/bin/true ; argv[]=/bin/true %s",
		"fields inside an argument":    "x" + tail[:len(tail)-2] + " %s",
		"a line break and a false end": "x ; ignore_errors=no ; start_time=[a %s b] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\nExecStop={ path=/bin/true ; argv[]=/bin/true",
		"a backslash before a space":   `A=\\ %s`,
		"a quote around the path":      `A=' %s B='`,
	} {
		t.Run(name, func(t *testing.T) {
			env := newTestEnv(t)
			other := filepath.Join(env.parentDir, "other")
			writeFile(t, other, []byte("x\n"), 0o755)
			if err := os.Chown(other, 4242, 4242); err != nil {
				t.Fatal(err)
			}
			writeExecShow(t, env, "", env.program+" "+fmt.Sprintf(args, other))
			if _, ref := check(env); ref == nil {
				t.Fatal("accepted")
			}
		})
	}
}

func TestWordsAfterTheArgumentsAreCheckedToo(t *testing.T) {
	const fields = " ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }"
	for name, first := range map[string]string{"direct": "", "through env": "/usr/bin/env "} {
		t.Run(name, func(t *testing.T) {
			env := newTestEnv(t)
			work := filepath.Join(env.parentDir, "work")
			if err := os.Mkdir(work, 0o755); err != nil {
				t.Fatal(err)
			}
			args := first + env.program + "  --rcfile" + fields + "\nExecStop={ path=" + env.program + " ; argv[]=" + env.program
			writeExecShow(t, env, work, args)
			if _, ref := check(env); ref != nil {
				t.Fatalf("no such file, yet refused: %+v", ref)
			}
			file := filepath.Join(work, "ignore_errors=no")
			writeFile(t, file, []byte("x\n"), 0o644)
			if err := os.Chown(file, 4242, 4242); err != nil {
				t.Fatal(err)
			}
			if _, ref := check(env); ref == nil || ref.Code != codeUntrustedPath {
				t.Fatalf("a file of another user: %+v", ref)
			}
		})
	}
}

func TestEveryExecLineNamesTheProgramThatRuns(t *testing.T) {
	for _, key := range []string{"ExecCondition", "ExecStartPre", "ExecStart", "ExecStartPost", "ExecReload", "ExecStop", "ExecStopPost"} {
		line := func(argv string) string {
			return key + "={ path=/usr/bin/env ; argv[]=" + argv + " ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n"
		}
		base := showPropsBase("/etc/systemd/system/demo.service")
		good := line("/usr/bin/env /usr/bin/tool")
		if _, ref := parseShowOutput(base + good + good); ref != nil {
			t.Errorf("%s twice: %+v", key, ref)
		}
		if _, ref := parseShowOutput(base + good + line("/usr/bin/env tool")); ref == nil {
			t.Errorf("%s: accepted", key)
		}
	}
}

func TestStartCommandsNameTheProgramThatRuns(t *testing.T) {
	const shell = "through the login shell"
	const env = "through env and the word after"
	for name, tc := range map[string]struct{ path, argv, why string }{
		"a script run by sh":              {"/bin/sh", "/bin/sh /srv/x.sh", ""},
		"sh without its folder":           {"sh", "sh /srv/x.sh", ""},
		"another first argument":          {"/usr/bin/tool", "other --now", ""},
		"the shell prefix":                {"/bin/sh", "sh tool --now", shell},
		"the shell prefix, login shell":   {"/bin/sh", "-sh tool --now", shell},
		"the shell prefix alone":          {"/bin/sh", "sh", shell},
		"the shell at another path":       {"/usr/bin/bash", "sh tool", shell},
		"env with a full path":            {"/usr/bin/env", "/usr/bin/env /usr/bin/tool x", ""},
		"env with assignments":            {"/usr/bin/env", "/usr/bin/env -i A=1 B=/x /usr/bin/tool x", ""},
		"env with an end of options":      {"/usr/bin/env", "/usr/bin/env -- A=1 /usr/bin/tool", ""},
		"env without its folder":          {"env", "env /usr/bin/tool", ""},
		"env with a name":                 {"/usr/bin/env", "/usr/bin/env tool", env},
		"env with assignments and a name": {"/usr/bin/env", "/usr/bin/env A=1 tool /usr/bin/x", env},
		"env, both without a folder":      {"env", "env tool", env},
		"env under another first name":    {"/usr/bin/env", "x tool", env},
		"env with a relative path":        {"/usr/bin/env", "/usr/bin/env ./tool", env},
		"env with a variable":             {"/usr/bin/env", "/usr/bin/env ${TOOL}", env},
		"env with a variable in a path":   {"/usr/bin/env", "/usr/bin/env /opt/$X/tool", env},
		"env with a path that assigns":    {"/usr/bin/env", "/usr/bin/env /a=b tool", env},
		"env with an option and a value":  {"/usr/bin/env", "/usr/bin/env -u /usr/bin/x tool", env},
		"env with a split string":         {"/usr/bin/env", "/usr/bin/env -S/usr/bin/x tool", env},
		"env with a joined option":        {"/usr/bin/env", "/usr/bin/env --chdir=/ tool", env},
		"env starting env":                {"/usr/bin/env", "/usr/bin/env /usr/bin/env tool", env},
		"env with -":                      {"/usr/bin/env", "/usr/bin/env -i - A=1 /usr/bin/tool", ""},
		"env with the long option":        {"/usr/bin/env", "/usr/bin/env --ignore-environment /usr/bin/tool", ""},
		"env with a variable value":       {"/usr/bin/env", "/usr/bin/env A=${X} /usr/bin/tool", ""},
		"env with a variable first":       {"/usr/bin/env", "/usr/bin/env ${X}=1 /usr/bin/tool", env},
		"env with an option after -":      {"/usr/bin/env", "/usr/bin/env - -i /usr/bin/tool", env},
		"env with an option after --":     {"/usr/bin/env", "/usr/bin/env -- -i /usr/bin/tool", env},
		"env with a long split string":    {"/usr/bin/env", "/usr/bin/env --split-string=tool /usr/bin/x", env},
		"env with a quoted path":          {"/usr/bin/env", `/usr/bin/env "/usr/bin/tool"`, env},
		"env alone":                       {"/usr/bin/env", "/usr/bin/env", env},
	} {
		_, ref := parseShowOutput(showPropsBase("/etc/systemd/system/demo.service") +
			"ExecStart={ path=" + tc.path + " ; argv[]=" + tc.argv + " ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n")
		if tc.why == "" {
			if ref != nil {
				t.Errorf("%s: got %+v", name, ref)
			}
		} else if ref == nil || ref.Code != codeUnitUnreadable || !strings.Contains(ref.Message, tc.why) {
			t.Errorf("%s: got %+v", name, ref)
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
		"ExecStart={ path=tool ; argv[]=tool ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n"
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
		"ExecStart={ path=$program ; argv[]=$program ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\nEOF\n"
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
