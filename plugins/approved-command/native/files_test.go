package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func makeApproverFile(t *testing.T, dir string) (string, *ecdsa.PrivateKey, []byte) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(&priv.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "approver.pub")
	writeFile(t, path, []byte(base64.StdEncoding.EncodeToString(der)+"\n"), 0o644)
	return path, priv, der
}

func initTestRoot(t *testing.T) (*testEnv, string, *ecdsa.PrivateKey) {
	t.Helper()
	env := newTestEnv(t)
	approverPath, priv, _ := makeApproverFile(t, env.root)
	var out bytes.Buffer
	opts := initOptions{Machine: "office-pi", UID: 4242, ApproverFile: approverPath, Units: []string{"demo.service", "other.service"}}
	if err := runInit(env.paths.Root, opts, &out); err != nil {
		t.Fatalf("runInit: %v", err)
	}
	return env, out.String(), priv
}

func TestInitAndLoadState(t *testing.T) {
	env, out, _ := initTestRoot(t)
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) != 3 || !strings.HasPrefix(lines[0], "machine-key: ") || !strings.HasPrefix(lines[1], "approver-key: ") || !strings.HasPrefix(lines[2], "machine-public-key: ") {
		t.Fatalf("bad init output: %q", out)
	}
	for _, line := range lines[:2] {
		parts := strings.Fields(strings.TrimPrefix(strings.TrimPrefix(line, "machine-key: "), "approver-key: "))
		if len(parts) != 16 {
			t.Fatalf("expected 16 groups of four, got %q", line)
		}
		for _, p := range parts {
			if len(p) != 4 {
				t.Fatalf("group is not four characters: %q", p)
			}
		}
	}
	state, err := loadState(env.paths.Root)
	if err != nil {
		t.Fatalf("loadState: %v", err)
	}
	if state.cfg.Machine != "office-pi" || state.cfg.UID != 4242 || len(state.cfg.Units) != 2 {
		t.Fatalf("bad config: %+v", state.cfg)
	}
	if !strings.Contains(out, codeInGroupsOfFour(state.machineKey)) {
		t.Fatalf("printed machine-key does not match loaded key")
	}
	if !strings.Contains(out, codeInGroupsOfFour(approverFingerprint(state.approverID))) {
		t.Fatalf("printed approver-key does not match loaded key")
	}
	pub := state.helperKey.Public().(ed25519.PublicKey)
	wantMachinePublic := "machine-public-key: " + base64.StdEncoding.EncodeToString(pub)
	if !strings.Contains(out, wantMachinePublic) {
		t.Fatalf("missing machine-public-key line %q in %q", wantMachinePublic, out)
	}
	var st os.FileMode
	if info, err := os.Stat(env.paths.Root); err != nil {
		t.Fatal(err)
	} else {
		st = info.Mode().Perm()
	}
	if st != 0o700 {
		t.Fatalf("folder mode %o", st)
	}
	for _, name := range []string{configFileName, approverFileName, helperKeyName} {
		info, err := os.Stat(filepath.Join(env.paths.Root, name))
		if err != nil {
			t.Fatalf("stat %s: %v", name, err)
		}
		if info.Mode().Perm() != 0o600 {
			t.Fatalf("%s mode %o", name, info.Mode().Perm())
		}
	}
	var raw map[string]any
	data, _ := os.ReadFile(filepath.Join(env.paths.Root, configFileName))
	if err := json.Unmarshal(data, &raw); err != nil {
		t.Fatalf("config.json not JSON: %v", err)
	}
	seed, _ := os.ReadFile(filepath.Join(env.paths.Root, helperKeyName))
	if len(seed) != 32 {
		t.Fatalf("helper key seed length %d", len(seed))
	}
}

func TestInitRefusesOverwrite(t *testing.T) {
	env, _, _ := initTestRoot(t)
	before, _ := os.ReadFile(filepath.Join(env.paths.Root, configFileName))
	approverPath, _, _ := makeApproverFile(t, env.root)
	opts := initOptions{Machine: "other-pi", UID: 1, ApproverFile: approverPath, Units: []string{"demo.service"}}
	var out bytes.Buffer
	if err := runInit(env.paths.Root, opts, &out); err == nil {
		t.Fatal("expected refusal to overwrite")
	}
	after, _ := os.ReadFile(filepath.Join(env.paths.Root, configFileName))
	if !bytes.Equal(before, after) {
		t.Fatal("config was overwritten")
	}
}

func TestInitArgs(t *testing.T) {
	approver := "/some/file"
	cases := []struct {
		name string
		args []string
		ok   bool
	}{
		{"good", []string{"--machine", "m", "--uid", "123", "--approver", approver, "--unit", "a.service"}, true},
		{"equals form", []string{"--machine=m", "--uid=123", "--approver=" + approver, "--unit=a.service", "--unit", "b.service"}, true},
		{"missing machine", []string{"--uid", "1", "--approver", approver, "--unit", "a.service"}, false},
		{"missing uid", []string{"--machine", "m", "--approver", approver, "--unit", "a.service"}, false},
		{"missing approver", []string{"--machine", "m", "--uid", "1", "--unit", "a.service"}, false},
		{"no units", []string{"--machine", "m", "--uid", "1", "--approver", approver}, false},
		{"bad machine", []string{"--machine", "M", "--uid", "1", "--approver", approver, "--unit", "a.service"}, false},
		{"bad unit", []string{"--machine", "m", "--uid", "1", "--approver", approver, "--unit", "-a.service"}, false},
		{"duplicate unit", []string{"--machine", "m", "--uid", "1", "--approver", approver, "--unit", "a.service", "--unit", "a.service"}, false},
		{"bad uid", []string{"--machine", "m", "--uid", "12x", "--approver", approver, "--unit", "a.service"}, false},
		{"negative uid", []string{"--machine", "m", "--uid", "-1", "--approver", approver, "--unit", "a.service"}, false},
		{"uid zero", []string{"--machine", "m", "--uid", "0", "--approver", approver, "--unit", "a.service"}, false},
		{"unknown flag", []string{"--machine", "m", "--uid", "1", "--approver", approver, "--unit", "a.service", "--x", "y"}, false},
		{"positional", []string{"--machine", "m", "--uid", "1", "--approver", approver, "--unit", "a.service", "extra"}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := parseInitArgs(tc.args)
			if tc.ok && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if !tc.ok && err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func TestInitRejectsUIDZeroDirectly(t *testing.T) {
	env := newTestEnv(t)
	approverPath, _, _ := makeApproverFile(t, env.root)
	opts := initOptions{Machine: "m", UID: 0, ApproverFile: approverPath, Units: []string{"a.service"}}
	var out bytes.Buffer
	if err := runInit(env.paths.Root, opts, &out); err == nil {
		t.Fatal("expected refusal for uid 0")
	}
	if _, err := os.Stat(env.paths.Root); !os.IsNotExist(err) {
		t.Fatal("folder should not exist after a failed init")
	}
}

func TestInitRejectsBadApproverFile(t *testing.T) {
	env := newTestEnv(t)
	bad := filepath.Join(env.root, "bad.pub")
	writeFile(t, bad, []byte("not base64!!\n"), 0o644)
	opts := initOptions{Machine: "m", UID: 1, ApproverFile: bad, Units: []string{"a.service"}}
	var out bytes.Buffer
	if err := runInit(env.paths.Root, opts, &out); err == nil {
		t.Fatal("expected refusal")
	}
	if _, err := os.Stat(env.paths.Root); !os.IsNotExist(err) {
		t.Fatal("folder should not exist after a failed init")
	}
}

func TestLoadStateRejectsLooseSetup(t *testing.T) {
	type mutation func(t *testing.T, root string)
	cases := []struct {
		name string
		mut  mutation
	}{
		{"missing folder", func(t *testing.T, root string) { _ = os.RemoveAll(root) }},
		{"missing config", func(t *testing.T, root string) { _ = os.Remove(filepath.Join(root, configFileName)) }},
		{"missing approver", func(t *testing.T, root string) { _ = os.Remove(filepath.Join(root, approverFileName)) }},
		{"missing key", func(t *testing.T, root string) { _ = os.Remove(filepath.Join(root, helperKeyName)) }},
		{"folder 0755", func(t *testing.T, root string) { _ = os.Chmod(root, 0o755) }},
		{"folder group writable", func(t *testing.T, root string) { _ = os.Chmod(root, 0o770) }},
		{"key 0644", func(t *testing.T, root string) { _ = os.Chmod(filepath.Join(root, helperKeyName), 0o644) }},
		{"key 0660", func(t *testing.T, root string) { _ = os.Chmod(filepath.Join(root, helperKeyName), 0o660) }},
		{"config group writable", func(t *testing.T, root string) { _ = os.Chmod(filepath.Join(root, configFileName), 0o660) }},
		{"config other writable", func(t *testing.T, root string) { _ = os.Chmod(filepath.Join(root, configFileName), 0o602) }},
		{"approver group writable", func(t *testing.T, root string) { _ = os.Chmod(filepath.Join(root, approverFileName), 0o664) }},
		{"config owned by another uid", func(t *testing.T, root string) {
			if err := os.Chown(filepath.Join(root, configFileName), 65534, 0); err != nil {
				t.Fatal(err)
			}
		}},
		{"key owned by another uid", func(t *testing.T, root string) {
			if err := os.Chown(filepath.Join(root, helperKeyName), 65534, 0); err != nil {
				t.Fatal(err)
			}
		}},
		{"key is a symlink", func(t *testing.T, root string) {
			other := filepath.Join(filepath.Dir(root), "other.key")
			writeFile(t, other, []byte(strings.Repeat("x", 32)), 0o600)
			_ = os.Remove(filepath.Join(root, helperKeyName))
			if err := os.Symlink(other, filepath.Join(root, helperKeyName)); err != nil {
				t.Fatal(err)
			}
		}},
		{"config is a symlink", func(t *testing.T, root string) {
			other := filepath.Join(filepath.Dir(root), "other.json")
			data, _ := os.ReadFile(filepath.Join(root, configFileName))
			writeFile(t, other, data, 0o600)
			_ = os.Remove(filepath.Join(root, configFileName))
			if err := os.Symlink(other, filepath.Join(root, configFileName)); err != nil {
				t.Fatal(err)
			}
		}},
		{"bad key size", func(t *testing.T, root string) {
			writeFile(t, filepath.Join(root, helperKeyName), []byte("short"), 0o600)
		}},
		{"bad config json", func(t *testing.T, root string) {
			writeFile(t, filepath.Join(root, configFileName), []byte(`{"machine":"m","uid":1,"units":["a.service"],"x":1}`), 0o600)
		}},
		{"config machine bad", func(t *testing.T, root string) {
			data, _ := os.ReadFile(filepath.Join(root, configFileName))
			data = bytes.ReplaceAll(data, []byte("office-pi"), []byte("Office"))
			writeFile(t, filepath.Join(root, configFileName), data, 0o600)
		}},
		{"config uid zero", func(t *testing.T, root string) {
			writeFile(t, filepath.Join(root, configFileName), []byte(`{"machine":"office-pi","uid":0,"units":["demo.service"]}`), 0o600)
		}},
		{"config uid null", func(t *testing.T, root string) {
			writeFile(t, filepath.Join(root, configFileName), []byte(`{"machine":"office-pi","uid":null,"units":["demo.service"]}`), 0o600)
		}},
		{"approver not P256", func(t *testing.T, root string) {
			writeFile(t, filepath.Join(root, approverFileName), []byte(base64.StdEncoding.EncodeToString([]byte("junk"))), 0o600)
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env, _, _ := initTestRoot(t)
			tc.mut(t, env.paths.Root)
			if _, err := loadState(env.paths.Root); err == nil {
				t.Fatal("expected loadState refusal")
			}
		})
	}
}

func TestLoadStateRejectsUnsafeParents(t *testing.T) {
	t.Run("writable parent", func(t *testing.T) {
		env := newTestEnv(t)
		parent := filepath.Join(env.root, "p")
		if err := os.Mkdir(parent, 0o777); err != nil {
			t.Fatal(err)
		}
		_ = os.Chmod(parent, 0o777)
		approverPath, _, _ := makeApproverFile(t, env.root)
		root := filepath.Join(parent, "root")
		opts := initOptions{Machine: "m", UID: 1, ApproverFile: approverPath, Units: []string{"a.service"}}
		var out bytes.Buffer
		if err := runInit(root, opts, &out); err == nil {
			t.Fatal("runInit should refuse a writable parent")
		}
	})
	t.Run("symlink parent", func(t *testing.T) {
		env := newTestEnv(t)
		real := filepath.Join(env.root, "real")
		if err := os.Mkdir(real, 0o700); err != nil {
			t.Fatal(err)
		}
		link := filepath.Join(env.root, "link")
		if err := os.Symlink(real, link); err != nil {
			t.Fatal(err)
		}
		approverPath, _, _ := makeApproverFile(t, env.root)
		root := filepath.Join(link, "root")
		opts := initOptions{Machine: "m", UID: 1, ApproverFile: approverPath, Units: []string{"a.service"}}
		var out bytes.Buffer
		if err := runInit(root, opts, &out); err == nil {
			t.Fatal("runInit should refuse a symlink parent")
		}
	})
	t.Run("symlink helper folder", func(t *testing.T) {
		env, _, _ := initTestRoot(t)
		moved := filepath.Join(env.root, "moved")
		if err := os.Rename(env.paths.Root, moved); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(moved, env.paths.Root); err != nil {
			t.Fatal(err)
		}
		if _, err := loadState(env.paths.Root); err == nil {
			t.Fatal("loadState should refuse a symlink folder")
		}
	})
}
