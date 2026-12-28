package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

const (
	maxShowBytes   = 1 << 20
	maxSymlinkHops = 40
	maxWalkSteps   = 10000
)

var requestedProperties = []string{
	"LoadState",
	"NeedDaemonReload",
	"FragmentPath",
	"SourcePath",
	"DropInPaths",
	"EnvironmentFiles",
	"WorkingDirectory",
	"RootDirectory",
	"RootImage",
	"BindPaths",
	"BindReadOnlyPaths",
	"MountImages",
	"ExtensionImages",
	"ExtensionDirectories",
	"ExecCondition",
	"ExecStartPre",
	"ExecStart",
	"ExecStartPost",
	"ExecReload",
	"ExecStop",
	"ExecStopPost",
	"ExecPaths",
	"ExecSearchPath",
}

var requestedPropertySet = func() map[string]bool {
	set := make(map[string]bool, len(requestedProperties))
	for _, p := range requestedProperties {
		set[p] = true
	}
	return set
}()

func systemctlEnv() []string {
	return []string{
		"PATH=/usr/bin:/bin",
		"LANG=C",
		"SYSTEMD_COLORS=0",
		"SYSTEMD_PAGER=",
	}
}

type fileRecord struct {
	Path    string
	Device  uint64
	Inode   uint64
	Size    int64
	Mode    uint32
	MtimeNS int64
	CtimeNS int64
	Owner   uint32
	Group   uint32
	Missing bool
}

type unitCheck struct {
	Records []fileRecord
}

func isDirMode(mode uint32) bool {
	return mode&syscall.S_IFMT == syscall.S_IFDIR
}

func recordsEqual(a, b fileRecord) bool {
	if a.Path != b.Path || a.Missing != b.Missing {
		return false
	}
	if a.Missing {
		return true
	}
	if a.Device != b.Device || a.Inode != b.Inode || a.Mode != b.Mode || a.Owner != b.Owner || a.Group != b.Group {
		return false
	}
	if isDirMode(a.Mode) {
		return true
	}
	return a.Size == b.Size && a.MtimeNS == b.MtimeNS && a.CtimeNS == b.CtimeNS
}

func (a unitCheck) equal(b unitCheck) bool {
	if len(a.Records) != len(b.Records) {
		return false
	}
	for i := range a.Records {
		if !recordsEqual(a.Records[i], b.Records[i]) {
			return false
		}
	}
	return true
}

func recordOf(path string, st *syscall.Stat_t) fileRecord {
	return fileRecord{
		Path:    path,
		Device:  uint64(st.Dev),
		Inode:   uint64(st.Ino),
		Size:    st.Size,
		Mode:    uint32(st.Mode),
		MtimeNS: st.Mtim.Nano(),
		CtimeNS: st.Ctim.Nano(),
		Owner:   st.Uid,
		Group:   st.Gid,
	}
}

func untrustedPath(path, why string) *refusal {
	return refuse(codeUntrustedPath, fmt.Sprintf("The path %s is not trusted (%s); fix its owner or permissions, then ask again.", path, why))
}

func inspectPath(path string, records map[string]fileRecord) *refusal {
	return inspectPathMode(path, records, false)
}

func inspectPathMaybeMissing(path string, records map[string]fileRecord) *refusal {
	return inspectPathMode(path, records, true)
}

// inspectPathMode walks every component of an absolute path from /,
// following symlinks one at a time, and refuses any component that is not
// owned by root or that group or others can write. A writable directory is
// allowed only when it has the sticky bit and the next entry belongs to root
// (the /nix/store case). When allowMissing is true, a missing entry under a
// safe path is recorded as missing and accepted, so its later appearance is
// caught by the second check.
func inspectPathMode(path string, records map[string]fileRecord, allowMissing bool) *refusal {
	if path == "" || path[0] != '/' {
		return refuse(codeUnitUnreadable, "A path used by the unit is not absolute; fix the unit file, then ask again.")
	}
	var rootSt syscall.Stat_t
	if err := syscall.Lstat("/", &rootSt); err != nil {
		return refuse(codeUnitUnreadable, "The root folder cannot be inspected; check the system and ask again.")
	}
	records["/"] = recordOf("/", &rootSt)

	todo := splitPathComponents(path)
	if len(todo) == 0 {
		if rootSt.Uid != 0 || rootSt.Mode&0o022 != 0 {
			return untrustedPath(path, "the root folder is not root-only")
		}
		return nil
	}
	cur := "/"
	hops := 0
	steps := 0
	var final *syscall.Stat_t
	finalIsDir := false
	for len(todo) > 0 {
		name := todo[0]
		todo = todo[1:]
		if name == "" || name == "." {
			continue
		}
		if name == ".." {
			if cur != "/" {
				cur = filepath.Dir(cur)
			}
			continue
		}
		steps++
		if steps > maxWalkSteps {
			return untrustedPath(path, "the path has too many components")
		}
		next := filepath.Join(cur, name)
		var dirSt syscall.Stat_t
		if err := syscall.Lstat(cur, &dirSt); err != nil {
			return refuse(codeUnitUnreadable, fmt.Sprintf("The folder %s cannot be inspected; check the unit files, then ask again.", cur))
		}
		if !isDirStat(&dirSt) {
			return untrustedPath(path, fmt.Sprintf("%s is not a folder", cur))
		}
		var nextSt syscall.Stat_t
		nextErr := syscall.Lstat(next, &nextSt)
		if dirSt.Uid != 0 {
			return untrustedPath(path, fmt.Sprintf("%s is not owned by root", cur))
		}
		if dirSt.Mode&0o002 != 0 {
			return untrustedPath(path, fmt.Sprintf("%s is writable by others", cur))
		}
		if dirSt.Mode&0o020 != 0 {
			sticky := dirSt.Mode&0o1000 != 0
			if nextErr != nil || !sticky || nextSt.Uid != 0 {
				return untrustedPath(path, fmt.Sprintf("%s is writable by its group", cur))
			}
		}
		if nextErr != nil {
			if errors.Is(nextErr, os.ErrNotExist) {
				if allowMissing {
					records[next] = fileRecord{Path: next, Missing: true}
					return nil
				}
				return refuse(codeUnitUnreadable, fmt.Sprintf("A file this unit uses is missing (%s); fix the unit files, then ask again.", next))
			}
			return refuse(codeUnitUnreadable, fmt.Sprintf("A file this unit uses cannot be inspected (%s); fix its permissions, then ask again.", next))
		}
		if nextSt.Uid != 0 {
			return untrustedPath(path, fmt.Sprintf("%s is not owned by root", next))
		}
		records[next] = recordOf(next, &nextSt)
		typ := nextSt.Mode & syscall.S_IFMT
		switch typ {
		case syscall.S_IFLNK:
			hops++
			if hops > maxSymlinkHops {
				return untrustedPath(path, "the path has a symlink loop or more than 40 links")
			}
			target, err := os.Readlink(next)
			if err != nil {
				return refuse(codeUnitUnreadable, fmt.Sprintf("The link %s cannot be read; fix the link, then ask again.", next))
			}
			if target == "" {
				return untrustedPath(path, fmt.Sprintf("the link %s has an empty target", next))
			}
			parts := splitPathComponents(target)
			combined := make([]string, 0, len(parts)+len(todo))
			combined = append(combined, parts...)
			combined = append(combined, todo...)
			todo = combined
			if strings.HasPrefix(target, "/") {
				cur = "/"
			}
		case syscall.S_IFDIR:
			final = &nextSt
			finalIsDir = true
			cur = next
		case syscall.S_IFREG:
			if nextSt.Mode&0o022 != 0 {
				return untrustedPath(path, fmt.Sprintf("%s is writable by group or others", next))
			}
			final = &nextSt
			finalIsDir = false
			if len(todo) > 0 {
				hasMore := false
				for _, t := range todo {
					if t != "" && t != "." {
						hasMore = true
						break
					}
				}
				if hasMore {
					return untrustedPath(path, fmt.Sprintf("%s is not a folder", next))
				}
			}
		default:
			return untrustedPath(path, fmt.Sprintf("%s is not a regular file or folder", next))
		}
	}
	if final == nil {
		return refuse(codeUnitUnreadable, fmt.Sprintf("The path %s names no file; fix the unit files, then ask again.", path))
	}
	if finalIsDir {
		if final.Uid != 0 || final.Mode&0o022 != 0 {
			return untrustedPath(path, fmt.Sprintf("%s is writable by group or others", path))
		}
	}
	return nil
}

func splitPathComponents(p string) []string {
	parts := strings.Split(p, "/")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if part == "" {
			continue
		}
		out = append(out, part)
	}
	return out
}

type showProps struct {
	loadState        string
	needDaemonReload string
	fragmentPath     string
	sourcePath       string
	dropInPaths      []string
	environmentFiles []string
	workingDirectory string
	execPaths        []string
	execSearchPaths  []string
	execPrograms     []string
	execNames        []string
	execArgv         [][]string
}

func unitUnreadable(why string) *refusal {
	return refuse(codeUnitUnreadable, fmt.Sprintf("The unit could not be inspected (%s); check it with systemctl status, then ask again.", why))
}

func decodeSystemdValue(s string) (string, error) {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c != '\\' {
			b.WriteByte(c)
			continue
		}
		if i+1 >= len(s) {
			return "", errors.New("trailing backslash")
		}
		i++
		switch s[i] {
		case '\\':
			b.WriteByte('\\')
		case '"':
			b.WriteByte('"')
		case '\'':
			b.WriteByte('\'')
		case 'n':
			b.WriteByte('\n')
		case 't':
			b.WriteByte('\t')
		case 'r':
			b.WriteByte('\r')
		case 'x':
			if i+2 >= len(s) {
				return "", errors.New("short hex escape")
			}
			hex := s[i+1 : i+3]
			n, err := strconv.ParseUint(hex, 16, 8)
			if err != nil {
				return "", errors.New("bad hex escape")
			}
			b.WriteByte(byte(n))
			i += 2
		default:
			return "", errors.New("unknown escape")
		}
	}
	return b.String(), nil
}

func splitSystemdList(value string) ([]string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil, nil
	}
	var out []string
	for _, field := range strings.Fields(value) {
		decoded, err := decodeSystemdValue(field)
		if err != nil {
			return nil, err
		}
		if decoded == "" {
			return nil, errors.New("empty list item")
		}
		out = append(out, decoded)
	}
	return out, nil
}

func parseEnvironmentFiles(value string) ([]string, error) {
	fieldsRaw := strings.Fields(value)
	var fields []string
	for _, raw := range fieldsRaw {
		decoded, err := decodeSystemdValue(raw)
		if err != nil {
			return nil, err
		}
		fields = append(fields, decoded)
	}
	var out []string
	for _, field := range fields {
		if strings.HasPrefix(field, "(") && strings.HasSuffix(field, ")") {
			if len(out) == 0 {
				return nil, errors.New("flags without a path")
			}
			continue
		}
		out = append(out, field)
	}
	return out, nil
}

func splitExecBlocks(value string) ([]string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil, nil
	}
	var blocks []string
	rest := value
	for rest != "" {
		rest = strings.TrimSpace(rest)
		if rest == "" {
			break
		}
		if rest[0] != '{' {
			return nil, errors.New("exec value does not start with a block")
		}
		found := -1
		for i := 1; i < len(rest); i++ {
			if rest[i] != '}' {
				continue
			}
			after := strings.TrimSpace(rest[i+1:])
			if after == "" || after[0] == '{' {
				found = i
				break
			}
		}
		if found < 0 {
			return nil, errors.New("unterminated exec block")
		}
		blocks = append(blocks, rest[1:found])
		rest = strings.TrimSpace(rest[found+1:])
	}
	return blocks, nil
}

func splitExecFields(block string) ([]string, error) {
	var fields []string
	var cur strings.Builder
	mode := byte(0)
	for i := 0; i < len(block); i++ {
		c := block[i]
		if mode == 0 {
			switch c {
			case ';':
				fields = append(fields, cur.String())
				cur.Reset()
				continue
			case '\\':
				cur.WriteByte(c)
				if i+1 < len(block) {
					i++
					cur.WriteByte(block[i])
				}
				continue
			case '\'':
				mode = '\''
				cur.WriteByte(c)
				continue
			case '"':
				mode = '"'
				cur.WriteByte(c)
				continue
			case '$':
				if i+1 < len(block) && block[i+1] == '\'' {
					mode = 'A'
					cur.WriteByte(c)
					i++
					cur.WriteByte(block[i])
					continue
				}
			}
			cur.WriteByte(c)
			continue
		}
		cur.WriteByte(c)
		switch mode {
		case '\'':
			if c == '\'' {
				mode = 0
			}
		case '"':
			if c == '\\' && i+1 < len(block) {
				i++
				cur.WriteByte(block[i])
				continue
			}
			if c == '"' {
				mode = 0
			}
		case 'A':
			if c == '\\' && i+1 < len(block) {
				i++
				cur.WriteByte(block[i])
				continue
			}
			if c == '\'' {
				mode = 0
			}
		}
	}
	if mode != 0 {
		return nil, errors.New("unclosed quote in exec block")
	}
	fields = append(fields, cur.String())
	return fields, nil
}

func hexNibble(c byte) (byte, bool) {
	switch {
	case c >= '0' && c <= '9':
		return c - '0', true
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10, true
	case c >= 'A' && c <= 'F':
		return c - 'A' + 10, true
	}
	return 0, false
}

func parseHexByte(s string, i int) (byte, int, error) {
	if i+2 > len(s) {
		return 0, i, errors.New("short hex escape")
	}
	hi, ok := hexNibble(s[i])
	if !ok {
		return 0, i, errors.New("bad hex escape")
	}
	lo, ok := hexNibble(s[i+1])
	if !ok {
		return 0, i, errors.New("bad hex escape")
	}
	return hi<<4 | lo, i + 2, nil
}

func decodeDoubleQuoteEscape(s string, i int) (string, int, error) {
	if i+1 >= len(s) {
		return "", i, errors.New("trailing backslash")
	}
	c := s[i+1]
	switch c {
	case '"', '\\', '$', '`':
		return string(c), i + 2, nil
	case 'x':
		b, next, err := parseHexByte(s, i+2)
		if err != nil {
			return "", i, err
		}
		return string([]byte{b}), next, nil
	case 'n':
		return "\n", i + 2, nil
	case 't':
		return "\t", i + 2, nil
	case 'r':
		return "\r", i + 2, nil
	case '\n':
		return "", i + 2, nil
	default:
		return "", i, errors.New("unknown escape in double quotes")
	}
}

func decodeOutsideEscape(s string, i int) (string, int, error) {
	if i+1 >= len(s) {
		return "", i, errors.New("trailing backslash")
	}
	c := s[i+1]
	if c == 'x' {
		b, next, err := parseHexByte(s, i+2)
		if err != nil {
			return "", i, err
		}
		return string([]byte{b}), next, nil
	}
	return string(c), i + 2, nil
}

func decodeAnsiCEscape(s string, i int) (string, int, error) {
	if i+1 >= len(s) {
		return "", i, errors.New("trailing backslash")
	}
	c := s[i+1]
	switch c {
	case 'a':
		return "\a", i + 2, nil
	case 'b':
		return "\b", i + 2, nil
	case 'e', 'E':
		return "\x1b", i + 2, nil
	case 'f':
		return "\f", i + 2, nil
	case 'n':
		return "\n", i + 2, nil
	case 'r':
		return "\r", i + 2, nil
	case 't':
		return "\t", i + 2, nil
	case 'v':
		return "\v", i + 2, nil
	case '\\', '\'', '"', '?':
		return string(c), i + 2, nil
	case 'x':
		j := i + 2
		if j >= len(s) {
			return "", i, errors.New("bad hex escape")
		}
		hi, ok := hexNibble(s[j])
		if !ok {
			return "", i, errors.New("bad hex escape")
		}
		val := hi
		j++
		if j < len(s) {
			if lo, ok := hexNibble(s[j]); ok {
				val = hi<<4 | lo
				j++
			}
		}
		return string([]byte{val}), j, nil
	case 'u', 'U':
		digits := 4
		if c == 'U' {
			digits = 8
		}
		if i+2+digits > len(s) {
			return "", i, errors.New("short unicode escape")
		}
		var val uint32
		for _, h := range []byte(s[i+2 : i+2+digits]) {
			n, ok := hexNibble(h)
			if !ok {
				return "", i, errors.New("bad unicode escape")
			}
			val = val<<4 | uint32(n)
		}
		if val > utf8.MaxRune || !utf8.ValidRune(rune(val)) {
			return "", i, errors.New("bad unicode escape")
		}
		return string(rune(val)), i + 2 + digits, nil
	case '0', '1', '2', '3', '4', '5', '6', '7':
		j := i + 1
		val := 0
		for n := 0; n < 3 && j < len(s) && s[j] >= '0' && s[j] <= '7'; n++ {
			val = val*8 + int(s[j]-'0')
			j++
		}
		if val > 255 {
			return "", i, errors.New("bad octal escape")
		}
		return string([]byte{byte(val)}), j, nil
	default:
		return "", i, errors.New("unknown escape in $'...'")
	}
}

// parseArgvTokens splits a systemd argv[] string into arguments, honouring
// single quotes, double quotes and $'...' escapes. Anything uncertain is an
// error rather than a skipped argument.
func parseArgvTokens(value string) ([]string, error) {
	var tokens []string
	var b strings.Builder
	inToken := false
	flush := func() {
		if inToken {
			tokens = append(tokens, b.String())
			b.Reset()
			inToken = false
		}
	}
	i := 0
	for i < len(value) {
		c := value[i]
		if c == ' ' || c == '\t' || c == '\n' || c == '\r' {
			if inToken {
				flush()
			}
			i++
			continue
		}
		inToken = true
		switch {
		case c == '\'':
			i++
			start := i
			for i < len(value) && value[i] != '\'' {
				i++
			}
			if i >= len(value) {
				return nil, errors.New("unclosed single quote")
			}
			b.WriteString(value[start:i])
			i++
		case c == '"':
			i++
			closed := false
			for i < len(value) {
				ch := value[i]
				if ch == '"' {
					i++
					closed = true
					break
				}
				if ch == '\\' {
					dec, next, err := decodeDoubleQuoteEscape(value, i)
					if err != nil {
						return nil, err
					}
					b.WriteString(dec)
					i = next
					continue
				}
				b.WriteByte(ch)
				i++
			}
			if !closed {
				return nil, errors.New("unclosed double quote")
			}
		case c == '$' && i+1 < len(value) && value[i+1] == '\'':
			i += 2
			closed := false
			for i < len(value) {
				ch := value[i]
				if ch == '\'' {
					i++
					closed = true
					break
				}
				if ch == '\\' {
					dec, next, err := decodeAnsiCEscape(value, i)
					if err != nil {
						return nil, err
					}
					b.WriteString(dec)
					i = next
					continue
				}
				b.WriteByte(ch)
				i++
			}
			if !closed {
				return nil, errors.New("unclosed $'...' quote")
			}
		case c == '\\':
			dec, next, err := decodeOutsideEscape(value, i)
			if err != nil {
				return nil, err
			}
			b.WriteString(dec)
			i = next
		default:
			b.WriteByte(c)
			i++
		}
	}
	flush()
	for _, tok := range tokens {
		if !utf8.ValidString(tok) {
			return nil, errors.New("argument is not UTF-8")
		}
	}
	return tokens, nil
}

func parseExecPathValue(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", errors.New("empty exec path")
	}
	if value[0] == '\'' || value[0] == '"' || strings.HasPrefix(value, "$'") {
		tokens, err := parseArgvTokens(value)
		if err != nil {
			return "", err
		}
		if len(tokens) != 1 {
			return "", errors.New("exec path is not one value")
		}
		return tokens[0], nil
	}
	return decodeSystemdValue(value)
}

func parseExecProperty(props *showProps, value string) error {
	blocks, err := splitExecBlocks(value)
	if err != nil {
		return err
	}
	for _, block := range blocks {
		var program string
		haveProgram := false
		var argv []string
		haveArgv := false
		seen := map[string]bool{}
		fields, err := splitExecFields(block)
		if err != nil {
			return err
		}
		for _, rawField := range fields {
			field := strings.TrimSpace(rawField)
			if field == "" {
				continue
			}
			eq := strings.IndexByte(field, '=')
			if eq <= 0 {
				return errors.New("exec field has no value")
			}
			key := strings.TrimSpace(field[:eq])
			val := strings.TrimSpace(field[eq+1:])
			switch key {
			case "path":
				if haveProgram {
					return errors.New("exec block has path twice")
				}
				decoded, err := parseExecPathValue(val)
				if err != nil {
					return err
				}
				program = decoded
				haveProgram = true
			case "argv[]":
				if haveArgv {
					return errors.New("exec block has argv[] twice")
				}
				decodedArgv, err := parseArgvTokens(val)
				if err != nil {
					return err
				}
				if len(decodedArgv) == 0 {
					return errors.New("empty argv")
				}
				argv = decodedArgv
				haveArgv = true
			case "ignore_errors", "start_time", "stop_time", "pid", "code", "status":
				if seen[key] {
					return errors.New("exec block has a field twice")
				}
				seen[key] = true
			default:
				return errors.New("exec block has an unknown field")
			}
		}
		if !haveProgram || program == "" {
			return errors.New("exec block has no path")
		}
		if !haveArgv || len(argv) == 0 {
			return errors.New("exec block has no argv")
		}
		switch {
		case strings.HasPrefix(program, "/"):
			props.execPrograms = append(props.execPrograms, program)
		case validProgramName(program):
			props.execNames = append(props.execNames, program)
		default:
			return errors.New("exec path is neither absolute nor a plain program name")
		}
		props.execArgv = append(props.execArgv, argv)
	}
	return nil
}

func parseWorkingDirectory(value string) (string, error) {
	if value == "" {
		return "/", nil
	}
	v := value
	if strings.HasPrefix(v, "!") || strings.HasPrefix(v, "-") {
		v = v[1:]
	}
	if v == "" {
		return "", errors.New("is empty after its prefix")
	}
	if strings.Contains(v, "~") {
		return "", errors.New("uses ~")
	}
	if !strings.HasPrefix(v, "/") {
		return "", errors.New("is not absolute")
	}
	if strings.Contains(v, "%") {
		return "", errors.New("contains a specifier")
	}
	if strings.ContainsAny(v, "\n\r\x00") {
		return "", errors.New("contains a control character")
	}
	return v, nil
}

func parseShowOutput(out string) (showProps, *refusal) {
	var props showProps
	haveLoad, haveReload, haveFragment := false, false, false
	haveSource, haveWorking := false, false
	seenLists := map[string]bool{}
	for _, line := range strings.Split(out, "\n") {
		if line == "" {
			continue
		}
		eq := strings.IndexByte(line, '=')
		if eq <= 0 {
			return props, unitUnreadable("a property line has no value")
		}
		key := line[:eq]
		value := line[eq+1:]
		for i := 0; i < len(key); i++ {
			c := key[i]
			if !(isAlnum(c) || c == '_') {
				return props, unitUnreadable("a property name is invalid")
			}
		}
		if !requestedPropertySet[key] {
			return props, unitUnreadable("the unit inspection returned a property the helper did not ask for")
		}
		switch key {
		case "LoadState":
			if haveLoad {
				return props, unitUnreadable("LoadState appears twice")
			}
			haveLoad = true
			props.loadState = value
		case "NeedDaemonReload":
			if haveReload {
				return props, unitUnreadable("NeedDaemonReload appears twice")
			}
			haveReload = true
			props.needDaemonReload = value
		case "FragmentPath":
			if haveFragment {
				return props, unitUnreadable("FragmentPath appears twice")
			}
			haveFragment = true
			props.fragmentPath = value
		case "SourcePath":
			if haveSource {
				return props, unitUnreadable("SourcePath appears twice")
			}
			haveSource = true
			props.sourcePath = value
		case "WorkingDirectory":
			if haveWorking {
				return props, unitUnreadable("WorkingDirectory appears twice")
			}
			haveWorking = true
			props.workingDirectory = value
		case "DropInPaths":
			if seenLists[key] {
				return props, unitUnreadable("DropInPaths appears twice")
			}
			seenLists[key] = true
			list, err := splitSystemdList(value)
			if err != nil {
				return props, unitUnreadable("DropInPaths cannot be parsed")
			}
			props.dropInPaths = append(props.dropInPaths, list...)
		case "EnvironmentFiles":
			if seenLists[key] {
				return props, unitUnreadable("EnvironmentFiles appears twice")
			}
			seenLists[key] = true
			list, err := parseEnvironmentFiles(value)
			if err != nil {
				return props, unitUnreadable("EnvironmentFiles cannot be parsed")
			}
			props.environmentFiles = append(props.environmentFiles, list...)
		case "ExecPaths":
			if seenLists[key] {
				return props, unitUnreadable("ExecPaths appears twice")
			}
			seenLists[key] = true
			list, err := splitSystemdList(value)
			if err != nil {
				return props, unitUnreadable("ExecPaths cannot be parsed")
			}
			props.execPaths = append(props.execPaths, list...)
		case "ExecSearchPath":
			if seenLists[key] {
				return props, unitUnreadable("ExecSearchPath appears twice")
			}
			seenLists[key] = true
			list, err := splitSystemdList(value)
			if err != nil {
				return props, unitUnreadable("ExecSearchPath cannot be parsed")
			}
			props.execSearchPaths = append(props.execSearchPaths, list...)
		case "RootDirectory", "RootImage", "BindPaths", "BindReadOnlyPaths", "MountImages", "ExtensionImages", "ExtensionDirectories":
			if value != "" {
				return props, unitUnreadable(fmt.Sprintf("the unit sets %s, so the path checked is not the path that runs; remove %s or choose another unit", key, key))
			}
		case "ExecCondition", "ExecStartPre", "ExecStart", "ExecStartPost", "ExecReload", "ExecStop", "ExecStopPost":
			if value != "" {
				if err := parseExecProperty(&props, value); err != nil {
					return props, unitUnreadable("an Exec property cannot be parsed")
				}
			}
		default:
			return props, unitUnreadable("a property cannot be parsed")
		}
	}
	if !haveLoad || !haveReload || !haveFragment {
		return props, unitUnreadable("a property is missing")
	}
	if props.loadState != "loaded" {
		return props, refuse(codeUnitNotLoaded, "The unit is not loaded; check it is installed and loaded, then ask again.")
	}
	switch props.needDaemonReload {
	case "no":
	case "yes":
		return props, refuse(codeUnitNeedsReload, "The unit changed since systemd last read it; run systemctl daemon-reload, then ask again.")
	default:
		return props, unitUnreadable("NeedDaemonReload is not yes or no")
	}
	if props.fragmentPath == "" {
		return props, refuse(codeUnitNoFile, "The unit has no unit file; install one, then ask again.")
	}
	if !strings.HasPrefix(props.fragmentPath, "/") {
		return props, unitUnreadable("FragmentPath is not absolute")
	}
	if props.sourcePath != "" && !strings.HasPrefix(props.sourcePath, "/") {
		return props, unitUnreadable("SourcePath is not absolute")
	}
	if haveWorking {
		wd, err := parseWorkingDirectory(props.workingDirectory)
		if err != nil {
			return props, unitUnreadable("WorkingDirectory " + err.Error())
		}
		props.workingDirectory = wd
	} else {
		props.workingDirectory = "/"
	}
	for _, p := range append(append(append(append(append([]string{}, props.dropInPaths...), props.environmentFiles...), props.execPaths...), props.execSearchPaths...), props.execPrograms...) {
		if p != "" && !strings.HasPrefix(p, "/") {
			return props, unitUnreadable("a path property is not absolute")
		}
	}
	if len(props.execNames) > 0 && len(props.execSearchPaths) > 0 {
		return props, unitUnreadable("the unit names a program without its folder and sets ExecSearchPath; write the full path of the program in the unit file")
	}
	return props, nil
}

type cappedBuffer struct {
	buf bytes.Buffer
	max int
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	if c.buf.Len()+len(p) > c.max {
		return 0, errors.New("output too large")
	}
	return c.buf.Write(p)
}

func runSystemctlShow(systemctlPath, unit string, timeout time.Duration) (string, *refusal) {
	args := []string{"show"}
	for _, p := range requestedProperties {
		args = append(args, "--property="+p)
	}
	return runSystemctlRead(systemctlPath, timeout, append(args, unit))
}

// runSystemctlRead runs one reading systemctl command; args[0] is its verb.
func runSystemctlRead(systemctlPath string, timeout time.Duration, args []string) (string, *refusal) {
	if timeout <= 0 {
		timeout = defaultShowTimeout
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, systemctlPath, args...)
	cmd.Dir = "/"
	cmd.Stdin = nil
	cmd.Env = systemctlEnv()
	cmd.WaitDelay = time.Second
	buf := &cappedBuffer{max: maxShowBytes}
	cmd.Stdout = buf
	cmd.Stderr = io.Discard
	err := cmd.Run()
	if ctx.Err() == context.DeadlineExceeded {
		return "", unitUnreadable("systemctl " + args[0] + " took too long")
	}
	if err != nil {
		return "", unitUnreadable("systemctl " + args[0] + " failed")
	}
	return buf.buf.String(), nil
}

// programFolders are the folders systemd searches for a program a unit names
// without its folder: the longest list upstream systemd is built with. A
// system built with fewer only makes the helper look at more than can run.
// Only tests change it.
var programFolders = []string{"/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"}

func validProgramName(name string) bool {
	if name == "" || len(name) > 255 || !(isAlnum(name[0]) || name[0] == '_') {
		return false
	}
	for i := 0; i < len(name); i++ {
		c := name[i]
		if !(isAlnum(c) || c == '.' || c == '_' || c == '+' || c == '@' || c == '-') {
			return false
		}
	}
	return true
}

// inspectProgramName checks a program named without its folder in every folder
// systemd would search, not only in the first that has it: whichever match
// runs, it was checked. A folder without the program is recorded as missing,
// so a match that appears there before the start is a change.
func inspectProgramName(name string, records map[string]fileRecord) *refusal {
	found := false
	for _, folder := range programFolders {
		candidate := folder + "/" + name
		if r := inspectPathMaybeMissing(candidate, records); r != nil {
			return r
		}
		info, err := os.Stat(candidate)
		if err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0o111 != 0 {
			found = true
		}
	}
	if !found {
		return unitUnreadable(fmt.Sprintf("the program %s is in none of the folders systemd searches", name))
	}
	return nil
}

func inspectExistingPath(path string, records map[string]fileRecord) *refusal {
	if _, err := os.Lstat(path); err == nil {
		return inspectPath(path, records)
	} else if !errors.Is(err, os.ErrNotExist) {
		return refuse(codeUnitUnreadable, fmt.Sprintf("A file this unit uses cannot be inspected (%s); fix its permissions, then ask again.", path))
	}
	return nil
}

func inspectExecArguments(argv []string, workingDir string, records map[string]fileRecord) *refusal {
	for i := 1; i < len(argv); i++ {
		arg := argv[i]
		if strings.HasPrefix(arg, "/") {
			if r := inspectPathMaybeMissing(arg, records); r != nil {
				return r
			}
		} else if !strings.HasPrefix(arg, "-") {
			if r := inspectExistingPath(workingDir+"/"+arg, records); r != nil {
				return r
			}
		}
		if eq := strings.IndexByte(arg, '='); eq >= 0 {
			val := arg[eq+1:]
			if val == "" {
				continue
			}
			if strings.HasPrefix(val, "/") {
				if r := inspectPathMaybeMissing(val, records); r != nil {
					return r
				}
			} else if r := inspectExistingPath(workingDir+"/"+val, records); r != nil {
				return r
			}
		}
	}
	return nil
}

// The check sees the unit's file and the files its current Exec* lines name
// before the command starts. It cannot see files a service opens later by
// itself, such as data files, runtime config or shared libraries loaded at
// start, text inside sh -c, or the programs of other units that restart with
// this one.
func checkUnit(systemctlPath, unit string, timeout time.Duration) (unitCheck, *refusal) {
	var out unitCheck
	records := map[string]fileRecord{}
	if r := inspectPath(systemctlPath, records); r != nil {
		return out, r
	}
	text, r := runSystemctlShow(systemctlPath, unit, timeout)
	if r != nil {
		return out, r
	}
	props, r := parseShowOutput(text)
	if r != nil {
		return out, r
	}
	required := []string{props.fragmentPath}
	if props.sourcePath != "" {
		required = append(required, props.sourcePath)
	}
	required = append(required, props.dropInPaths...)
	required = append(required, props.environmentFiles...)
	required = append(required, props.execPaths...)
	required = append(required, props.execSearchPaths...)
	required = append(required, props.execPrograms...)
	seen := map[string]bool{}
	for _, p := range required {
		if p == "" || seen[p] {
			continue
		}
		seen[p] = true
		if r := inspectPath(p, records); r != nil {
			return out, r
		}
	}
	for _, name := range props.execNames {
		if r := inspectProgramName(name, records); r != nil {
			return out, r
		}
	}
	for _, argv := range props.execArgv {
		if r := inspectExecArguments(argv, props.workingDirectory, records); r != nil {
			return out, r
		}
	}
	out.Records = make([]fileRecord, 0, len(records))
	for _, rec := range records {
		out.Records = append(out.Records, rec)
	}
	sort.Slice(out.Records, func(i, j int) bool {
		if out.Records[i].Path != out.Records[j].Path {
			return out.Records[i].Path < out.Records[j].Path
		}
		return out.Records[i].Inode < out.Records[j].Inode
	})
	return out, nil
}
