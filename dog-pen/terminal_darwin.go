package main

/*
#include <limits.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <termios.h>
#include <unistd.h>
#include <util.h>

static int copy_window_size(int from, int to) {
	struct winsize size;
	if (ioctl(from, TIOCGWINSZ, &size) < 0) return -1;
	return ioctl(to, TIOCSWINSZ, &size);
}

static int raw_terminal(int fd, struct termios *saved) {
	if (tcgetattr(fd, saved) < 0) return -1;
	struct termios raw = *saved;
	cfmakeraw(&raw);
	return tcsetattr(fd, TCSANOW, &raw);
}
*/
import "C"

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"
)

func openPTY() (master, slave *os.File, err error) {
	var m, s C.int
	syscall.ForkLock.Lock()
	defer syscall.ForkLock.Unlock()
	if rc, err := C.openpty(&m, &s, nil, nil, nil); rc != 0 {
		return nil, nil, fmt.Errorf("open cook PTY: %w", err)
	}
	syscall.CloseOnExec(int(m))
	syscall.CloseOnExec(int(s))
	if err := syscall.SetNonblock(int(m), true); err != nil {
		syscall.Close(int(m))
		syscall.Close(int(s))
		return nil, nil, err
	}
	return os.NewFile(uintptr(m), "cook PTY master"), os.NewFile(uintptr(s), "cook PTY slave"), nil
}

func terminalControl(file *os.File, use func(C.int) error) error {
	conn, err := file.SyscallConn()
	if err != nil {
		return err
	}
	if err := conn.Control(func(fd uintptr) { err = use(C.int(fd)) }); err != nil {
		return err
	}
	return err
}

func foregroundTTY() (*os.File, error) {
	// /dev/tty is an alias that Darwin's kqueue cannot watch. Open the underlying tty.
	info, ok := processInfo(os.Getpid())
	var name [C.PATH_MAX]C.char
	if !ok || C.devname_r(C.dev_t(info.e_tdev), C.S_IFCHR, &name[0], C.int(len(name))) == nil {
		return nil, errors.New("open the cook in a foreground terminal")
	}
	path := filepath.Join("/dev", C.GoString(&name[0]))
	tty, err := os.OpenFile(path, os.O_RDWR|syscall.O_NOCTTY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, fmt.Errorf("open the cook in a foreground terminal: %w", err)
	}
	st, err := tty.Stat()
	if err != nil || st.Mode()&os.ModeCharDevice == 0 || uint32(st.Sys().(*syscall.Stat_t).Rdev) != uint32(info.e_tdev) {
		tty.Close()
		return nil, errors.New("controlling terminal device changed")
	}
	if err := terminalControl(tty, func(fd C.int) error {
		if int(C.tcgetpgrp(fd)) != syscall.Getpgrp() {
			return errors.New("the cook needs the terminal's foreground process group")
		}
		return nil
	}); err != nil {
		tty.Close()
		return nil, err
	}
	return tty, nil
}

func sizePTY(outer, master *os.File) error {
	return terminalControl(outer, func(from C.int) error {
		return terminalControl(master, func(to C.int) error {
			if rc, err := C.copy_window_size(from, to); rc != 0 {
				return fmt.Errorf("resize cook PTY: %w", err)
			}
			return nil
		})
	})
}

// Requirement: PEN-6 A visible worker has a controlling terminal, not a log pipe.
// Relied on: PEN-6 TestPEN_6TerminalCarriesInputAndSizeToControllingTTY
// Relied on: PEN-6 TestPEN_6WithoutTTYDoesNotAdmitCook
// Relied on: PEN-6 TestPEN_6ReplayDoesNotStartAnotherCook
func attachPTY(cmd *exec.Cmd, slave *os.File) {
	cmd.Stdin, cmd.Stdout, cmd.Stderr = slave, slave, slave
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true, Ctty: 0}
}

func relayPTY(outer, master *os.File) (err error) {
	events := make(chan os.Signal, 4)
	signal.Notify(events, syscall.SIGWINCH, syscall.SIGHUP, syscall.SIGTERM, os.Interrupt)
	defer signal.Stop(events)
	var saved C.struct_termios
	if err := terminalControl(outer, func(fd C.int) error {
		if rc, err := C.raw_terminal(fd, &saved); rc != 0 {
			return fmt.Errorf("set foreground terminal raw: %w", err)
		}
		return nil
	}); err != nil {
		return err
	}
	defer func() {
		restore := terminalControl(outer, func(fd C.int) error {
			if rc, err := C.tcsetattr(fd, C.TCSANOW, &saved); rc != 0 {
				return err
			}
			return nil
		})
		if restore != nil && !errors.Is(restore, syscall.EIO) {
			err = errors.Join(err, fmt.Errorf("restore foreground terminal: %w", restore))
		}
	}()
	in, out := make(chan error, 1), make(chan error, 1)
	go func() { _, err := io.Copy(master, outer); in <- err }()
	go func() { _, err := io.Copy(outer, master); out <- err }()
	for {
		select {
		case err := <-out:
			var read *os.PathError
			if errors.As(err, &read) && read.Op == "read" && read.Path == master.Name() && errors.Is(err, syscall.EIO) {
				return nil // Darwin can report hangup as EIO on the master.
			}
			return err
		case err := <-in:
			return errors.Join(errors.New("foreground terminal input closed"), err)
		case event := <-events:
			if event != syscall.SIGWINCH {
				return fmt.Errorf("foreground terminal interrupted: %s", event)
			}
			if err := sizePTY(outer, master); err != nil {
				return err
			}
		}
	}
}
