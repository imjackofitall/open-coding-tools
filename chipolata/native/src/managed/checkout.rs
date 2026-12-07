use super::process::{Runner, Temp, env, format, git_path, literal, profile, z_fields};
use super::{Result, directory_id, exists, oid, pointer, resolve, safe_path, trim_text};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

pub(super) struct Entry<'a> {
    pub mode: &'a str,
    pub id: &'a str,
    pub path: &'a str,
}

pub(super) fn entries(bytes: &[u8]) -> Result<Vec<Entry<'_>>> {
    z_fields(bytes)?
        .map(|record| {
            let (header, path) = record.split_once('\t').ok_or("Invalid Git tree entry")?;
            let mut fields = header.split(' ');
            let mode = fields.next().unwrap_or_default();
            let kind = fields.next().unwrap_or_default();
            let id = fields.next().unwrap_or_default();
            if fields.next().is_some()
                || !oid(id)
                || !safe_path(path)
                || !matches!(
                    (mode, kind),
                    ("040000", "tree")
                        | ("160000", "commit")
                        | ("100644" | "100755" | "120000", "blob")
                )
            {
                return Err(format!("Unsafe or unsupported Git tree entry: {path}").into());
            }
            Ok(Entry { mode, id, path })
        })
        .collect()
}

pub(super) struct Registration {
    pub common: PathBuf,
    pub admin: PathBuf,
}

pub(super) fn registration(
    common: &Path,
    parent: &Path,
    station: &Path,
    path: &str,
    name: &str,
) -> Result<Registration> {
    let common = common.join("modules").join(name);
    directory_id(&common)?;
    let parent_link = parent.join(path).join(".git");
    let station_link = station.join(path).join(".git");
    let admin = pointer(&station_link, "gitdir: ")?;
    directory_id(&admin)?;
    if pointer(&parent_link, "gitdir: ")? != common
        || admin.parent() != Some(common.join("worktrees").as_path())
        || pointer(&admin.join("gitdir"), "")? != station_link
        || pointer(&admin.join("commondir"), "")? != common
    {
        return Err(format!("Gitlink lacks a registered station worktree: {path}").into());
    }
    if exists(&common.join("shallow"))? {
        return Err("Gitlink object store cannot be shallow".into());
    }
    Ok(Registration { common, admin })
}

pub(super) fn checked_store(objects: &Path) -> Result<()> {
    directory_id(objects)?;
    let info = objects.join("info");
    directory_id(&info)?;
    for name in ["alternates", "http-alternates"] {
        if exists(&info.join(name))? {
            return Err("Git object stores cannot use alternates".into());
        }
    }
    for entry in objects.read_dir()? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name != "pack" && !(name.len() == 2 && name.bytes().all(super::hex)) {
            continue;
        }
        directory_id(&entry.path())?;
        for file in entry.path().read_dir()? {
            if !file?.file_type()?.is_file() {
                return Err("Git object store contains a linked or special file".into());
            }
        }
    }
    Ok(())
}

pub(super) fn modules(config: &[u8]) -> Result<BTreeMap<&str, &str>> {
    let mut paths = BTreeMap::new();
    let mut names = BTreeSet::new();
    for item in z_fields(config)? {
        let (key, path) = item.split_once('\n').unwrap_or((item, ""));
        let Some(name) = key
            .strip_prefix("submodule.")
            .and_then(|key| key.strip_suffix(".path"))
        else {
            continue;
        };
        if !safe_path(path)
            || !safe_path(name)
            || paths.insert(path, name).is_some()
            || !names.insert(name)
        {
            return Err("Ambiguous or unsafe .gitmodules registration".into());
        }
    }
    Ok(paths)
}

pub(super) fn exact(
    git: &Path,
    common: &Path,
    root: &Path,
    station: &Path,
    commit: &str,
    cancelled: &AtomicBool,
) -> Result<Temp> {
    let checkout = Temp::new(Path::new("/private/tmp"), "chipolata-plate-")?;
    let staging = Temp::new(Path::new("/private/tmp"), "chipolata-objects-")?;
    let env = env(git, &staging.0, &staging.0, None)?;
    let exe = literal(git)?;
    let developer = git
        .parent()
        .and_then(Path::parent)
        .ok_or("Git has no developer directory")?;
    let scratch_profile = profile(
        &[developer, &staging.0, &checkout.0],
        &[&staging.0, &checkout.0],
        &[exe.clone()],
    )?;
    let runner = Runner {
        sandbox: Some(&scratch_profile),
        env: &env,
        cancelled,
    };
    let mut pending_links = vec![(
        common.to_owned(),
        root.to_owned(),
        station.to_owned(),
        checkout.0.clone(),
        commit.to_owned(),
    )];
    let mut links = Vec::new();
    let mut count = 0;
    while let Some((common, parent, station, destination, id)) = pending_links.pop() {
        count += 1;
        if count > 512 {
            return Err("Too many registered gitlinks in the final commit".into());
        }
        let objects = common.join("objects");
        checked_store(&objects)?;
        let repo = Temp::new(&staging.0, "tree-")?;
        let object_format = format!("--object-format={}", format(&id));
        runner.git(
            &repo.0,
            git,
            &["init", "--quiet", "--bare", "--template=", &object_format],
            None,
        )?;
        let source_profile = profile(&[developer, &repo.0, &objects], &[], &[exe.clone()])?;
        let mut source_env = env.clone();
        source_env.insert("GIT_OBJECT_DIRECTORY".into(), objects.as_os_str().into());
        let source = Runner {
            sandbox: Some(&source_profile),
            env: &source_env,
            cancelled,
        };
        let bytes = source.git(&repo.0, git, &["cat-file", "commit", &id], None)?;
        let hashed = runner.git(
            &repo.0,
            git,
            &["hash-object", "-t", "commit", "--stdin"],
            Some(&bytes),
        )?;
        if trim_text(&hashed)? != id {
            return Err("Final commit bytes do not match their Git object ID".into());
        }
        let tree = std::str::from_utf8(bytes.split(|b| *b == b'\n').next().unwrap_or_default())?
            .strip_prefix("tree ")
            .ok_or("Final commit has no tree")?;
        if tree.len() != id.len() || !oid(tree) {
            return Err("Final commit names an invalid tree".into());
        }
        // Reindex this closure independently. Do not follow checkout attributes, hooks, remotes or worktree metadata.
        let pack = source.git_pack(
            &repo.0,
            git,
            &[
                "-c",
                "core.multiPackIndex=false",
                "-c",
                "core.commitGraph=false",
                "pack-objects",
                "--stdout",
                "--revs",
                "--no-reuse-object",
                "--no-reuse-delta",
            ],
            format!("{tree}\n").as_bytes(),
            &staging.0,
        )?;
        let indexed = runner.git_from_pack(
            &repo.0,
            git,
            &["index-pack", "--stdin", "--strict"],
            pack,
        )?;
        if !oid(trim_text(&indexed)?
            .split_ascii_whitespace()
            .last()
            .unwrap_or_default())
        {
            return Err("Could not isolate final Git tree".into());
        }
        let tree_bytes = runner.git(&repo.0, git, &["ls-tree", "-r", "-z", tree], None)?;
        let records = entries(&tree_bytes)?;
        let gitlinks = records
            .iter()
            .filter(|entry| entry.mode == "160000")
            .collect::<Vec<_>>();
        let prefix = format!("--prefix={}/", git_path(&destination)?);
        let empty = runner.git(&repo.0, git, &["mktree"], Some(b""))?;
        let attr = format!("--attr-source={}", trim_text(&empty)?);
        let work = [
            "-c",
            "core.bare=false",
            "-c",
            "core.protectHFS=true",
            "-c",
            "core.protectNTFS=true",
            "--work-tree",
            git_path(&destination)?,
        ];
        let mut read = work.to_vec();
        read.extend(["read-tree", tree]);
        runner.git(&repo.0, git, &read, None)?;
        let mut write = work.to_vec();
        write.extend([&attr, "checkout-index", "--all", &prefix]);
        runner.git(&repo.0, git, &write, None)?;
        // Top-level links can be retained as committed; confinement still governs where the check reads.
        // Submodule registrations must not introduce links outside the assembled checkout.
        if count != 1 {
            links.extend(
                records
                    .iter()
                    .filter(|entry| entry.mode == "120000")
                    .map(|entry| destination.join(entry.path)),
            );
        }
        if gitlinks.is_empty() {
            continue;
        }
        let module = records
            .iter()
            .find(|entry| entry.path == ".gitmodules" && matches!(entry.mode, "100644" | "100755"))
            .ok_or("Gitlinks require a committed .gitmodules file")?;
        let data = runner.git(&repo.0, git, &["cat-file", "blob", module.id], None)?;
        let cfg = runner.git(
            &repo.0,
            git,
            &["config", "--no-includes", "--file", "-", "--null", "--list"],
            Some(&data),
        )?;
        let names = modules(&cfg)?;
        for link in gitlinks {
            let name = names
                .get(link.path)
                .ok_or("Gitlink has no safe, committed registration")?;
            let registration = registration(&common, &parent, &station, link.path, name)?;
            let target = destination.join(link.path);
            super::mkdirs_beneath(&checkout.0, &target)?;
            if target.read_dir()?.next().is_some() {
                return Err("Gitlink collides with another checkout path".into());
            }
            pending_links.push((
                registration.common,
                parent.join(link.path),
                station.join(link.path),
                target,
                link.id.to_owned(),
            ));
        }
    }
    for link in links {
        if !contained(&checkout.0, &link)? {
            return Err(format!(
                "Committed symlink leaves the checked content: {}",
                link.display()
            )
            .into());
        }
    }
    Ok(checkout)
}

pub(super) fn contained(root: &Path, file: &Path) -> Result<bool> {
    let link = file.read_link()?;
    let parent = file.parent().ok_or("Symlink has no parent")?;
    let inside = |target: &Path| {
        target
            .strip_prefix(root)
            .is_ok_and(|p| p.as_os_str().is_empty() || p.to_str().is_some_and(safe_path))
    };
    if link.is_absolute() || !inside(&resolve(parent, &link)) {
        return Ok(false);
    }
    let raw = parent.join(link);
    for path in raw.ancestors() {
        match path.canonicalize() {
            Ok(real) => return Ok(inside(&real)),
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                ) =>
            {
                ()
            }
            Err(e) => return Err(e.into()),
        }
    }
    Ok(false)
}

#[cfg(all(test, target_os = "macos", target_arch = "aarch64"))]
#[test]
fn exact_checkout_reads_committed_gitlink_bytes_and_mode() -> Result<()> {
    use std::{fs, os::unix::fs::PermissionsExt, process::Command};

    let found = Command::new("/usr/bin/xcrun")
        .args(["--find", "git"])
        .output()?;
    assert!(found.status.success());
    let git = Path::new(trim_text(&found.stdout)?).canonicalize()?;
    let fixture = Temp::new(Path::new("/private/tmp"), "chipolata-gitlink-")?;
    let run = |cwd: &Path, args: &[&str]| -> Result<Vec<u8>> {
        let out = Command::new(&git)
            .current_dir(cwd)
            .env_clear()
            .env("HOME", &fixture.0)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args([
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
            ])
            .args(args)
            .output()?;
        assert!(
            out.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        Ok(out.stdout)
    };
    let child = fixture.0.join("child");
    let parent = fixture.0.join("parent");
    let station = fixture.0.join("station");
    for path in [&child, &parent] {
        fs::create_dir(path)?;
        run(path, &["init", "--quiet", "--template="])?;
    }
    fs::create_dir(child.join("nested"))?;
    fs::write(
        child.join(".gitattributes"),
        b"nested/ready.txt text eol=crlf\n",
    )?;
    fs::write(child.join("nested/ready.txt"), b"committed\n")?;
    fs::set_permissions(
        child.join("nested/ready.txt"),
        fs::Permissions::from_mode(0o755),
    )?;
    run(&child, &["add", "."])?;
    run(
        &child,
        &["commit", "--quiet", "-m", "registered dependency"],
    )?;
    run(
        &parent,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            "--name",
            "registered/dependency",
            git_path(&child)?,
            "vendor/dependency",
        ],
    )?;
    run(&parent, &["commit", "--quiet", "-m", "pin the dependency"])?;
    run(
        &parent,
        &["worktree", "add", "--detach", git_path(&station)?],
    )?;
    run(
        &parent.join("vendor/dependency"),
        &[
            "worktree",
            "add",
            "--detach",
            git_path(&station.join("vendor/dependency"))?,
        ],
    )?;
    fs::write(
        station.join("vendor/dependency/nested/ready.txt"),
        b"local edit\n",
    )?;

    let head = run(&parent, &["rev-parse", "HEAD"])?;
    let checkout = exact(
        &git,
        &parent.join(".git"),
        &parent,
        &station,
        trim_text(&head)?,
        &AtomicBool::new(false),
    )?;
    let ready = checkout.0.join("vendor/dependency/nested/ready.txt");
    assert_eq!(fs::read(&ready)?, b"committed\n");
    assert_ne!(fs::metadata(ready)?.permissions().mode() & 0o111, 0);
    assert_eq!(
        fs::read(station.join("vendor/dependency/nested/ready.txt"))?,
        b"local edit\n"
    );
    Ok(())
}
