//go:build linux

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"
)

const ownUnit = "notrecode-approved-command.service"

type serviceAnswer struct {
	Unit    string `json:"unit"`
	OK      bool   `json:"ok"`
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
}

type servicesAnswer struct {
	V        int             `json:"v"`
	Services []serviceAnswer `json:"services"`
}

// runServices prints one JSON line with every running service and whether the
// helper would accept a restart of it now. It only reads, asks for nothing and
// needs no root. An ordinary user sees less than root, so a service whose files
// sit in a closed folder is reported as unreadable here.
func runServices(systemctlPath string, timeout time.Duration, out io.Writer) error {
	if r := inspectPath(systemctlPath, map[string]fileRecord{}); r != nil {
		return errors.New(r.Message)
	}
	text, r := runSystemctlRead(systemctlPath, timeout, []string{
		"list-units", "--type=service", "--state=running", "--plain", "--no-legend", "--full", "--no-pager",
	})
	if r != nil {
		return fmt.Errorf("cannot list the running services: systemctl list-units gave no answer; try it by hand with: %s list-units --type=service", systemctlPath)
	}
	answer := servicesAnswer{V: 1, Services: []serviceAnswer{}}
	seen := map[string]bool{ownUnit: true}
	for _, line := range strings.Split(text, "\n") {
		fields := strings.Fields(line)
		// A description may hold a line break; what follows it is not a row.
		if len(fields) < 4 || !slices.Equal(fields[1:4], []string{"loaded", "active", "running"}) {
			continue
		}
		if !validUnit(fields[0]) || seen[fields[0]] {
			continue
		}
		seen[fields[0]] = true
		item := serviceAnswer{Unit: fields[0], OK: true}
		if _, r := checkUnit(systemctlPath, item.Unit, timeout); r != nil {
			item.OK, item.Code, item.Message = false, r.Code, r.Message
		}
		answer.Services = append(answer.Services, item)
	}
	return json.NewEncoder(out).Encode(answer)
}
