package main

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

const (
	configFileName   = "config.json"
	approverFileName = "approver.pub"
	helperKeyName    = "helper.key"

	maxConfigBytes   = 64 * 1024
	maxApproverBytes = 8 * 1024
	keySeedBytes     = ed25519.SeedSize
)

type config struct {
	Machine string   `json:"machine"`
	UID     uint32   `json:"uid"`
	Units   []string `json:"units"`
}

type loadedState struct {
	cfg        config
	approver   *ecdsa.PublicKey
	approverID []byte
	helperKey  ed25519.PrivateKey
	machineKey string
}

func validateConfig(c config) error {
	if !validMachine(c.Machine) {
		return errors.New("machine name must match ^[a-z0-9][a-z0-9-]{0,62}$")
	}
	if c.UID == 0 {
		return errors.New("uid must be a non-zero number")
	}
	if len(c.Units) == 0 {
		return errors.New("config has no units")
	}
	seen := map[string]bool{}
	for _, u := range c.Units {
		if !validUnit(u) {
			return fmt.Errorf("unit %q is not a valid unit name", u)
		}
		if seen[u] {
			return fmt.Errorf("unit %q appears twice", u)
		}
		seen[u] = true
	}
	return nil
}

func (c config) allows(unit string) bool {
	for _, u := range c.Units {
		if u == unit {
			return true
		}
	}
	return false
}

func modeBits(st *syscall.Stat_t) uint32 {
	return st.Mode & 0o7777
}

func isDirStat(st *syscall.Stat_t) bool {
	return st.Mode&syscall.S_IFMT == syscall.S_IFDIR
}

func isRegStat(st *syscall.Stat_t) bool {
	return st.Mode&syscall.S_IFMT == syscall.S_IFREG
}

// checkRootChain verifies that root and every parent are real directories
// owned by root and not writable by group or others, and that the helper
// folder itself is exactly 0700 root.
func checkRootChain(root string) error {
	if !filepath.IsAbs(root) || filepath.Clean(root) != root || root == "/" {
		return errors.New("helper folder path must be a clean absolute path below /")
	}
	parts := strings.Split(strings.TrimPrefix(root, "/"), "/")
	cur := "/"
	for i := -1; i < len(parts); i++ {
		if i >= 0 {
			cur = filepath.Join(cur, parts[i])
		}
		var st syscall.Stat_t
		if err := syscall.Lstat(cur, &st); err != nil {
			return fmt.Errorf("cannot inspect %s: %w", cur, err)
		}
		if !isDirStat(&st) {
			return fmt.Errorf("%s is not a real directory", cur)
		}
		if st.Uid != 0 {
			return fmt.Errorf("%s is not owned by root", cur)
		}
		if st.Mode&0o022 != 0 {
			return fmt.Errorf("%s is writable by group or others", cur)
		}
		if i == len(parts)-1 {
			if modeBits(&st) != 0o700 {
				return fmt.Errorf("%s must be mode 0700", cur)
			}
		}
	}
	return nil
}

// checkSafeParent checks the chain above a folder that init is about to create.
func checkSafeParent(root string) error {
	parent := filepath.Dir(root)
	if parent == root || !filepath.IsAbs(root) || filepath.Clean(root) != root || root == "/" {
		return errors.New("helper folder path must be a clean absolute path below /")
	}
	parts := strings.Split(strings.TrimPrefix(parent, "/"), "/")
	cur := "/"
	if err := checkDirSafe(cur); err != nil {
		return err
	}
	for _, p := range parts {
		if p == "" {
			continue
		}
		cur = filepath.Join(cur, p)
		if err := checkDirSafe(cur); err != nil {
			return err
		}
	}
	return nil
}

func checkDirSafe(p string) error {
	var st syscall.Stat_t
	if err := syscall.Lstat(p, &st); err != nil {
		return fmt.Errorf("cannot inspect %s: %w", p, err)
	}
	if !isDirStat(&st) {
		return fmt.Errorf("%s is not a real directory", p)
	}
	if st.Uid != 0 {
		return fmt.Errorf("%s is not owned by root", p)
	}
	if st.Mode&0o022 != 0 {
		return fmt.Errorf("%s is writable by group or others", p)
	}
	return nil
}

// readRootFile reads one regular root-owned file without following a
// symlink and checks its owner, type and mode both before and after opening.
func readRootFile(path string, maxBytes int64, exactMode uint32, forbidGroupWrite bool) ([]byte, error) {
	var before syscall.Stat_t
	if err := syscall.Lstat(path, &before); err != nil {
		return nil, fmt.Errorf("cannot inspect %s: %w", path, err)
	}
	if !isRegStat(&before) {
		return nil, fmt.Errorf("%s is not a regular file", path)
	}
	if before.Uid != 0 {
		return nil, fmt.Errorf("%s is not owned by root", path)
	}
	if exactMode != 0 {
		if modeBits(&before) != exactMode {
			return nil, fmt.Errorf("%s must be mode %04o", path, exactMode)
		}
	} else if forbidGroupWrite && before.Mode&0o022 != 0 {
		return nil, fmt.Errorf("%s is writable by group or others", path)
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, fmt.Errorf("cannot open %s: %w", path, err)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, fmt.Errorf("cannot stat %s: %w", path, err)
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return nil, fmt.Errorf("cannot stat %s", path)
	}
	if !isRegStat(st) || st.Dev != before.Dev || st.Ino != before.Ino || st.Uid != before.Uid || modeBits(st) != modeBits(&before) {
		return nil, fmt.Errorf("%s changed while being opened", path)
	}
	limited := io.LimitReader(f, maxBytes+1)
	data, err := io.ReadAll(limited)
	if err != nil {
		return nil, fmt.Errorf("cannot read %s: %w", path, err)
	}
	if int64(len(data)) > maxBytes {
		return nil, fmt.Errorf("%s is larger than %d bytes", path, maxBytes)
	}
	return data, nil
}

func loadState(root string) (loadedState, error) {
	var out loadedState
	if err := checkRootChain(root); err != nil {
		return out, err
	}
	configBytes, err := readRootFile(filepath.Join(root, configFileName), maxConfigBytes, 0, true)
	if err != nil {
		return out, err
	}
	var cfg config
	if err := decodeStrict(configBytes, []string{"machine", "uid", "units"}, &cfg); err != nil {
		return out, fmt.Errorf("config.json: %w", err)
	}
	if err := validateConfig(cfg); err != nil {
		return out, fmt.Errorf("config.json: %w", err)
	}
	approverBytes, err := readRootFile(filepath.Join(root, approverFileName), maxApproverBytes, 0, true)
	if err != nil {
		return out, err
	}
	approverPub, approverDER, err := parseApproverPublic(string(approverBytes))
	if err != nil {
		return out, fmt.Errorf("approver.pub: %w", err)
	}
	seed, err := readRootFile(filepath.Join(root, helperKeyName), keySeedBytes, 0o600, true)
	if err != nil {
		return out, err
	}
	if len(seed) != keySeedBytes {
		return out, errors.New("helper.key must contain exactly the 32-byte Ed25519 seed")
	}
	priv := ed25519.NewKeyFromSeed(seed)
	pub, ok := priv.Public().(ed25519.PublicKey)
	if !ok {
		return out, errors.New("cannot read the helper public key")
	}
	out.cfg = cfg
	out.approver = approverPub
	out.approverID = approverDER
	out.helperKey = priv
	out.machineKey = helperFingerprint(pub)
	return out, nil
}

type initOptions struct {
	Machine      string
	UID          uint32
	ApproverFile string
	Units        []string
}

func parseInitArgs(args []string) (initOptions, error) {
	var opts initOptions
	seen := map[string]bool{}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if !strings.HasPrefix(arg, "--") {
			return opts, fmt.Errorf("unexpected argument %q", arg)
		}
		name := arg[2:]
		value := ""
		hasValue := false
		if eq := strings.IndexByte(name, '='); eq >= 0 {
			value = name[eq+1:]
			name = name[:eq]
			hasValue = true
		}
		takeValue := func() (string, error) {
			if hasValue {
				return value, nil
			}
			if i+1 >= len(args) {
				return "", fmt.Errorf("--%s needs a value", name)
			}
			i++
			return args[i], nil
		}
		switch name {
		case "machine":
			if seen[name] {
				return opts, errors.New("--machine given twice")
			}
			v, err := takeValue()
			if err != nil {
				return opts, err
			}
			opts.Machine = v
			seen[name] = true
		case "uid":
			if seen[name] {
				return opts, errors.New("--uid given twice")
			}
			v, err := takeValue()
			if err != nil {
				return opts, err
			}
			var n uint64
			if _, err := fmt.Sscanf(v, "%d", &n); err != nil || fmt.Sprintf("%d", n) != v {
				return opts, fmt.Errorf("--uid must be a plain number, got %q", v)
			}
			if n > math.MaxUint32 {
				return opts, fmt.Errorf("--uid %d is too large", n)
			}
			if n == 0 {
				return opts, errors.New("--uid must not be 0")
			}
			opts.UID = uint32(n)
			seen[name] = true
		case "approver":
			if seen[name] {
				return opts, errors.New("--approver given twice")
			}
			v, err := takeValue()
			if err != nil {
				return opts, err
			}
			opts.ApproverFile = v
			seen[name] = true
		case "unit":
			v, err := takeValue()
			if err != nil {
				return opts, err
			}
			opts.Units = append(opts.Units, v)
		default:
			return opts, fmt.Errorf("unknown init flag --%s", name)
		}
	}
	if !seen["machine"] || !seen["uid"] || !seen["approver"] {
		return opts, errors.New("init needs --machine, --uid and --approver")
	}
	if len(opts.Units) == 0 {
		return opts, errors.New("init needs at least one --unit")
	}
	if !validMachine(opts.Machine) {
		return opts, errors.New("machine name must match ^[a-z0-9][a-z0-9-]{0,62}$")
	}
	seenUnit := map[string]bool{}
	for _, u := range opts.Units {
		if !validUnit(u) {
			return opts, fmt.Errorf("unit %q is not a valid unit name", u)
		}
		if seenUnit[u] {
			return opts, fmt.Errorf("unit %q given twice", u)
		}
		seenUnit[u] = true
	}
	if opts.ApproverFile == "" {
		return opts, errors.New("--approver needs a file")
	}
	return opts, nil
}

func readApproverFile(path string) (*ecdsa.PublicKey, []byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, fmt.Errorf("cannot open approver file: %w", err)
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxApproverBytes+1))
	if err != nil {
		return nil, nil, errors.New("cannot read approver file")
	}
	if len(data) > maxApproverBytes {
		return nil, nil, errors.New("approver file is too large")
	}
	return parseApproverPublic(string(data))
}

func runInit(root string, opts initOptions, out io.Writer) error {
	if err := checkSafeParent(root); err != nil {
		return err
	}
	cfg := config{Machine: opts.Machine, UID: opts.UID, Units: opts.Units}
	if err := validateConfig(cfg); err != nil {
		return err
	}
	_, approverDER, err := readApproverFile(opts.ApproverFile)
	if err != nil {
		return err
	}
	priv, err := newHelperKey()
	if err != nil {
		return errors.New("cannot create the helper key")
	}
	pub, ok := priv.Public().(ed25519.PublicKey)
	if !ok {
		return errors.New("cannot read the helper public key")
	}
	configBytes, err := json.Marshal(cfg)
	if err != nil {
		return errors.New("cannot encode config")
	}
	configBytes = append(configBytes, '\n')
	approverText := base64.StdEncoding.EncodeToString(approverDER) + "\n"
	seed := priv.Seed()

	if err := os.Mkdir(root, 0o700); err != nil {
		if errors.Is(err, os.ErrExist) {
			return fmt.Errorf("%s already exists; refusing to overwrite it", root)
		}
		return fmt.Errorf("cannot create %s: %w", root, err)
	}
	createdRoot := true
	cleanup := func(paths ...string) {
		for _, p := range paths {
			_ = os.Remove(p)
		}
		if createdRoot {
			_ = os.Remove(root)
		}
	}
	if err := os.Chmod(root, 0o700); err != nil {
		cleanup()
		return fmt.Errorf("cannot set mode on %s: %w", root, err)
	}
	files := []struct {
		name string
		data []byte
	}{
		{configFileName, configBytes},
		{approverFileName, []byte(approverText)},
		{helperKeyName, seed},
	}
	written := []string{}
	for _, f := range files {
		path := filepath.Join(root, f.name)
		fd, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0o600)
		if err != nil {
			cleanup(written...)
			return fmt.Errorf("cannot create %s: %w", path, err)
		}
		if _, err := fd.Write(f.data); err != nil {
			fd.Close()
			cleanup(append(written, path)...)
			return fmt.Errorf("cannot write %s: %w", path, err)
		}
		if err := fd.Chmod(0o600); err != nil {
			fd.Close()
			cleanup(append(written, path)...)
			return fmt.Errorf("cannot set mode on %s: %w", path, err)
		}
		if err := fd.Close(); err != nil {
			cleanup(append(written, path)...)
			return fmt.Errorf("cannot close %s: %w", path, err)
		}
		written = append(written, path)
	}
	fmt.Fprintf(out, "machine-key: %s\n", codeInGroupsOfFour(helperFingerprint(pub)))
	fmt.Fprintf(out, "approver-key: %s\n", codeInGroupsOfFour(approverFingerprint(approverDER)))
	fmt.Fprintf(out, "machine-public-key: %s\n", base64.StdEncoding.EncodeToString(pub))
	return nil
}
