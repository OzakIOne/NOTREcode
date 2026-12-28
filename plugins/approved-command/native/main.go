//go:build linux

package main

import (
	"errors"
	"fmt"
	"os"
)

const (
	defaultRoot      = "/etc/notrecode-approved-command"
	defaultSocket    = "/run/notrecode-approved-command.sock"
	defaultSystemctl = "/usr/bin/systemctl"
)

type paths struct {
	Root      string
	Socket    string
	Systemctl string
}

func defaultPaths() paths {
	return paths{Root: defaultRoot, Socket: defaultSocket, Systemctl: defaultSystemctl}
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return errors.New("usage: approved-command serve | connect | services | init --machine <name> --uid <n> --approver <file> --unit <x.service>...")
	}
	switch args[0] {
	case "serve":
		if len(args) != 1 {
			return errors.New("serve takes no arguments")
		}
		return runServe(defaultPaths())
	case "connect":
		if len(args) != 1 {
			return errors.New("connect takes no arguments")
		}
		return runConnect(defaultSocket, os.Stdin, os.Stdout)
	case "services":
		if len(args) != 1 {
			return errors.New("services takes no arguments")
		}
		return runServices(defaultSystemctl, defaultShowTimeout, os.Stdout)
	case "init":
		if os.Geteuid() != 0 {
			return errors.New("init must run as root")
		}
		opts, err := parseInitArgs(args[1:])
		if err != nil {
			return err
		}
		return runInit(defaultRoot, opts, os.Stdout)
	default:
		return fmt.Errorf("unknown mode %q; use serve, connect, services or init", args[0])
	}
}
