use std::{
    io::{self, Read},
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd, RawFd},
        unix::net::UnixStream,
    },
    sync::atomic::{AtomicI32, AtomicU8, Ordering},
    time::Instant,
};

use crate::Result;

pub const RESIZE: u8 = 1;
pub const INTERRUPT: u8 = 2;
pub const TERMINATE: u8 = 4;
const SIGNALS: [libc::c_int; 3] = [libc::SIGWINCH, libc::SIGINT, libc::SIGTERM];
static SIGNAL_FD: AtomicI32 = AtomicI32::new(-1);
static PENDING: AtomicU8 = AtomicU8::new(0);

pub fn child_exit_event(pid: u32) -> io::Result<Option<OwnedFd>> {
    let fd = unsafe { libc::kqueue() };
    if fd == -1 {
        return Err(io::Error::last_os_error());
    }
    let queue = unsafe { OwnedFd::from_raw_fd(fd) };
    if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } == -1 {
        return Err(io::Error::last_os_error());
    }
    let event = libc::kevent {
        ident: pid as _,
        filter: libc::EVFILT_PROC,
        flags: libc::EV_ADD | libc::EV_ONESHOT,
        fflags: libc::NOTE_EXIT,
        data: 0,
        udata: std::ptr::null_mut(),
    };
    if unsafe { libc::kevent(fd, &event, 1, std::ptr::null_mut(), 0, std::ptr::null()) } == -1 {
        let err = io::Error::last_os_error();
        if err.raw_os_error() != Some(libc::ESRCH) {
            return Err(err);
        }
        return Ok(None); // The child exited before registration; the caller still waits for it.
    }
    Ok(Some(queue))
}

extern "C" fn handle(signal: libc::c_int) {
    let flag = match signal {
        libc::SIGWINCH => RESIZE,
        libc::SIGINT => INTERRUPT,
        libc::SIGTERM => TERMINATE,
        _ => return,
    };
    PENDING.fetch_or(flag, Ordering::Relaxed);
    let fd = SIGNAL_FD.load(Ordering::Relaxed);
    if fd != -1 {
        let byte = 1_u8;
        // write is async-signal-safe; a full pipe already wakes the poller.
        unsafe {
            let errno = libc::__error();
            let saved = *errno;
            libc::write(fd, (&byte as *const u8).cast(), 1);
            *errno = saved;
        }
    }
}

pub struct Signals {
    read: UnixStream,
    _wake: UnixStream,
    old: Vec<(libc::c_int, libc::sigaction)>,
}

impl Signals {
    pub fn new() -> Result<Self> {
        let (read, wake) = UnixStream::pair()?;
        read.set_nonblocking(true)?;
        wake.set_nonblocking(true)?;
        SIGNAL_FD.store(wake.as_raw_fd(), Ordering::Relaxed);
        let mut guard = Self {
            read,
            _wake: wake,
            old: Vec::new(),
        };
        for signal in SIGNALS {
            let mut action: libc::sigaction = unsafe { std::mem::zeroed() };
            action.sa_sigaction = handle as *const () as usize;
            let mut old = unsafe { std::mem::zeroed() };
            if unsafe { libc::sigaction(signal, &action, &mut old) } != 0 {
                return Err(io::Error::last_os_error().into());
            }
            guard.old.push((signal, old));
        }
        Ok(guard)
    }
    pub fn fd(&self) -> RawFd {
        self.read.as_raw_fd()
    }
    pub fn take(&mut self) -> u8 {
        drain(&mut self.read);
        PENDING.swap(0, Ordering::Relaxed)
    }
}
impl Drop for Signals {
    fn drop(&mut self) {
        SIGNAL_FD.store(-1, Ordering::Relaxed);
        for (signal, action) in &self.old {
            unsafe {
                libc::sigaction(*signal, action, std::ptr::null_mut());
            }
        }
    }
}

pub fn drain(stream: &mut UnixStream) {
    let mut bytes = [0_u8; 64];
    loop {
        match stream.read(&mut bytes) {
            Ok(0) => return,
            Ok(_) => (),
            Err(err) if err.kind() == io::ErrorKind::Interrupted => (),
            Err(_) => return,
        }
    }
}

pub fn fd(fd: RawFd, events: libc::c_short) -> libc::pollfd {
    libc::pollfd {
        fd,
        events,
        revents: 0,
    }
}

pub fn wait(fds: &mut [libc::pollfd], deadline: Option<Instant>) -> Result<()> {
    let timeout = deadline.map_or(-1, |d| {
        let delay = d.saturating_duration_since(Instant::now());
        delay.as_micros().div_ceil(1000).min(i32::MAX as u128) as i32
    });
    if unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as libc::nfds_t, timeout) } < 0 {
        let err = io::Error::last_os_error();
        if err.kind() != io::ErrorKind::Interrupted {
            return Err(err.into());
        }
    }
    Ok(())
}
