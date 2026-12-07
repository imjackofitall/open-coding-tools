use std::{
    ffi::CString,
    fs::Metadata,
    io,
    os::unix::{ffi::OsStrExt, fs::MetadataExt},
    path::{Component, Path, PathBuf},
    ptr::{NonNull, null_mut},
};

fn refused(path: &Path, reason: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        format!("{reason}: {}", path.display()),
    )
}

fn owner(meta: &Metadata) -> bool {
    meta.uid() == 0 || meta.uid() == unsafe { libc::getuid() }
}

pub(crate) fn directory_chain(path: &Path) -> io::Result<()> {
    if !path.is_absolute() {
        return Err(refused(path, "A trusted directory must be absolute"));
    }
    let mut at = PathBuf::new();
    for part in path.components() {
        if !matches!(part, Component::RootDir | Component::Normal(_)) {
            return Err(refused(path, "A trusted directory must be canonical"));
        }
        at.push(part);
        directory(&at)?;
    }
    Ok(())
}

pub(crate) fn directory(path: &Path) -> io::Result<()> {
    let meta = path.symlink_metadata()?;
    let mode = meta.mode();
    // The sticky bit protects existing owner-created entries. Xcode's native Git
    // also lives below the standard root:admin Applications directory.
    let system_directory = meta.uid() == 0
        && ((mode & 0o1777 == 0o1777
            && (path == Path::new("/private/tmp") || path == Path::new("/private/var/tmp")))
            || (meta.gid() == 80 && mode & 0o7777 == 0o775 && path == Path::new("/Applications")));
    if !meta.is_dir() || !owner(&meta) || (mode & 0o022 != 0 && !system_directory) {
        return Err(refused(path, "Untrusted directory"));
    }
    acl(path)
}

pub(crate) fn private_directory(path: &Path) -> io::Result<()> {
    let meta = path.symlink_metadata()?;
    if !meta.is_dir() || meta.uid() != unsafe { libc::getuid() } || meta.mode() & 0o077 != 0 {
        return Err(refused(
            path,
            "Expected a private directory owned by your user",
        ));
    }
    acl(path)
}

pub(crate) enum FileKind {
    Asset,
    Executable,
    Private,
}

pub(crate) fn file(path: &Path, kind: FileKind) -> io::Result<()> {
    let meta = path.symlink_metadata()?;
    let mode = meta.mode();
    let safe = match kind {
        FileKind::Asset => owner(&meta) && mode & 0o022 == 0,
        FileKind::Executable => owner(&meta) && mode & 0o122 == 0o100,
        FileKind::Private => meta.uid() == unsafe { libc::getuid() } && mode & 0o077 == 0,
    };
    if !meta.is_file() || meta.nlink() != 1 || !safe {
        return Err(refused(path, "Untrusted file"));
    }
    acl(path)
}

// Darwin <sys/acl.h>. ACLs can grant access despite apparently private POSIX modes.
unsafe extern "C" {
    fn acl_get_link_np(path: *const libc::c_char, kind: libc::c_uint) -> *mut libc::c_void;
    fn acl_get_entry(
        acl: *mut libc::c_void,
        index: libc::c_int,
        entry: *mut *mut libc::c_void,
    ) -> libc::c_int;
    fn acl_get_tag_type(entry: *mut libc::c_void, tag: *mut libc::c_uint) -> libc::c_int;
    fn acl_get_flagset_np(entry: *mut libc::c_void, flags: *mut *mut libc::c_void) -> libc::c_int;
    fn acl_get_flag_np(flags: *mut libc::c_void, flag: libc::c_uint) -> libc::c_int;
    fn acl_free(acl: *mut libc::c_void) -> libc::c_int;
}

struct Acl(NonNull<libc::c_void>);
impl Drop for Acl {
    fn drop(&mut self) {
        unsafe { acl_free(self.0.as_ptr()) };
    }
}

fn acl(path: &Path) -> io::Result<()> {
    const EXTENDED: libc::c_uint = 0x100;
    const DENY: libc::c_uint = 2;
    const NEXT_ENTRY: libc::c_int = -1;
    const INHERITANCE: [libc::c_uint; 5] = [1 << 4, 1 << 5, 1 << 6, 1 << 7, 1 << 8];

    let name = CString::new(path.as_os_str().as_bytes())?;
    let Some(acl) = NonNull::new(unsafe { acl_get_link_np(name.as_ptr(), EXTENDED) }).map(Acl)
    else {
        let error = io::Error::last_os_error();
        // Darwin returns ENOENT when the existing object has no extended ACL.
        return if error.raw_os_error() == Some(libc::ENOENT) {
            Ok(())
        } else {
            Err(refused(path, &format!("Cannot inspect macOS ACL: {error}")))
        };
    };
    let mut index = 0;
    loop {
        let mut entry = null_mut();
        if unsafe { acl_get_entry(acl.0.as_ptr(), index, &mut entry) } != 0 {
            let error = io::Error::last_os_error();
            return if error.raw_os_error() == Some(libc::EINVAL) {
                Ok(()) // Darwin's end of entries for the ACL returned by the filesystem.
            } else {
                Err(refused(path, &format!("Cannot inspect macOS ACL: {error}")))
            };
        }
        let mut tag = 0;
        let mut flags = null_mut();
        // Plain denies, such as the default HOME delete protection, cannot grant access.
        if unsafe { acl_get_tag_type(entry, &mut tag) } != 0
            || tag != DENY
            || unsafe { acl_get_flagset_np(entry, &mut flags) } != 0
            || INHERITANCE
                .iter()
                .any(|&flag| unsafe { acl_get_flag_np(flags, flag) } != 0)
        {
            return Err(refused(path, "Untrusted or inherited macOS ACL"));
        }
        index = NEXT_ENTRY;
    }
}
