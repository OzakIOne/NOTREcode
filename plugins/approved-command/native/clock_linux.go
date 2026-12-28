//go:build linux

package main

import (
	"syscall"
	"time"
	"unsafe"
)

// clockBoottime is Linux CLOCK_BOOTTIME: monotonic time that keeps counting
// while the machine is suspended.
const clockBoottime = 7

type clock interface {
	Now() (time.Duration, error)
}

// systemClock reads CLOCK_BOOTTIME with a raw syscall.
type systemClock struct{}

func (systemClock) Now() (time.Duration, error) {
	var ts syscall.Timespec
	_, _, errno := syscall.Syscall(syscall.SYS_CLOCK_GETTIME, uintptr(clockBoottime), uintptr(unsafe.Pointer(&ts)), 0)
	if errno != 0 {
		return 0, errno
	}
	return time.Duration(ts.Sec)*time.Second + time.Duration(ts.Nsec)*time.Nanosecond, nil
}
