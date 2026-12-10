use super::{
    Managed, Result, active, directory_id, exists, oid, plain, regular, resolve, safe_path,
    trim_text,
};
use super::{
    checkout,
    evidence::{sync_dir, uuid},
    process::{
        Env, Runner, Temp, env, format, git_path, literal, overlay, profile, subtree, z_fields,
    },
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    os::unix::fs::{OpenOptionsExt, PermissionsExt, symlink},
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
    time::{SystemTime, UNIX_EPOCH},
};

const WRAPPERS: &[&str] = &[
    "pre-commit",
    "prepare-commit-msg",
    "commit-msg",
    "post-commit",
    "_gate",
    "_chain",
];
const LOADER: &str = "hooks/_native";

#[derive(Default)]
struct Settings {
    allowed: Vec<(String, String)>,
    values: BTreeMap<String, String>,
}

fn settings(data: &[u8]) -> Result<Settings> {
    let mut result = Settings::default();
    for entry in z_fields(data)? {
        let (name, value) = entry.split_once('\n').unwrap_or((entry, "true"));
        result.values.insert(name.into(), value.into());
        let (section, key) = name.split_once('.').ok_or("Invalid Git setting")?;
        let keep = match section {
            "core" => matches!(
                key,
                "filemode"
                    | "ignorecase"
                    | "precomposeunicode"
                    | "symlinks"
                    | "autocrlf"
                    | "eol"
                    | "safecrlf"
                    | "checkstat"
                    | "trustctime"
                    | "abbrev"
                    | "protecthfs"
                    | "protectntfs"
                    | "quotepath"
                    | "commentchar"
                    | "commentstring"
                    | "logallrefupdates"
            ),
            "user" | "author" | "committer" => matches!(key, "name" | "email" | "useconfigonly"),
            "commit" => matches!(key, "cleanup" | "verbose" | "status"),
            "jstack" => key == "commit.hold",
            _ => false,
        };
        if keep {
            result.allowed.push((name.into(), value.into()));
            continue;
        }
        let inactive = matches!(
            value.to_ascii_lowercase().as_str(),
            "false" | "no" | "off" | "0"
        );
        if matches!(
            section,
            "branch" | "credential" | "fetch" | "init" | "pull" | "push" | "submodule"
        ) || section == "remote"
            && !key.ends_with(".promisor")
            && !key.ends_with(".partialclonefilter")
            || matches!(
                name,
                "rebase.autostash"
                    | "safe.directory"
                    | "core.hookspath"
                    | "core.repositoryformatversion"
                    | "extensions.objectformat"
                    | "extensions.worktreeconfig"
                    | "jstack.hooks.chain"
            )
            || inactive
                && matches!(
                    name,
                    "commit.gpgsign"
                        | "core.bare"
                        | "core.fsmonitor"
                        | "core.untrackedcache"
                        | "core.sparsecheckout"
                        | "core.sparsecheckoutcone"
                        | "core.splitindex"
                )
        {
            continue;
        }
        return Err(format!("Unsupported Git setting for unattended commits: {name}").into());
    }
    Ok(result)
}

// Requirement: CHIPGITCFG-1 Read configured Git settings without operational overrides.
// Relied on: settings_inspect_repository_without_command_overrides
fn read_settings(runner: &Runner<'_>, cwd: &Path, git: &Path) -> Result<Settings> {
    settings(&runner.run(
        cwd,
        git,
        &["config", "--no-includes", "--null", "--list"],
        None,
        &[0],
    )?)
}

fn copy_path(
    from: &Path,
    to: &Path,
    path: &str,
    omit_escape: impl FnOnce(&Path) -> Result<bool>,
) -> Result<()> {
    if !safe_path(path) {
        return Err(format!("Unsupported Git path: {path}").into());
    }
    let src = from.join(path);
    let target = to.join(path);
    if !exists(&src)? {
        return Ok(());
    }
    let stat = src.symlink_metadata()?;
    directory_id(src.parent().ok_or("Git path has no parent")?)?;
    let target_parent = target.parent().ok_or("Copy target has no parent")?;
    super::mkdirs_beneath(to, target_parent)?;
    if stat.is_file() {
        copy_file(&src, &target, false)?;
    } else if stat.is_symlink() {
        let link = src.read_link()?;
        if link.is_absolute() || !resolve(src.parent().unwrap(), &link).starts_with(from) {
            if omit_escape(&link)? {
                return Ok(());
            }
            return Err(format!("Git link leaves its checkout: {path}").into());
        }
        symlink(link, target)?;
    } else {
        return Err(format!("Unsupported Git file: {path}").into());
    }
    Ok(())
}

fn copy_file(from: &Path, to: &Path, replace: bool) -> Result<()> {
    let mut source = regular(from)?;
    let mode = source.metadata()?.permissions().mode() & 0o777;
    let mut options = fs::OpenOptions::new();
    options.write(true).mode(mode).custom_flags(super::NO_LINKS);
    if replace && exists(to)? {
        regular(to)?;
        options.truncate(true);
    } else {
        options.create_new(true);
    }
    let mut target = options.open(to)?;
    std::io::copy(&mut source, &mut target)?;
    target.set_permissions(fs::Permissions::from_mode(mode))?;
    Ok(())
}

fn copy_tree(from: &Path, to: &Path, allow_links: bool) -> Result<()> {
    directory_id(to.parent().ok_or("Copy directory has no parent")?)?;
    if !exists(to)? {
        fs::create_dir(to)?;
    }
    directory_id(to)?;
    for entry in from.read_dir()? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        match entry.file_type()? {
            ty if ty.is_file() => copy_file(&entry.path(), &target, true)?,
            ty if ty.is_dir() => copy_tree(&entry.path(), &target, allow_links)?,
            ty if ty.is_symlink() && allow_links => {
                let link = entry.path().read_link()?;
                if !exists(&target)? {
                    symlink(link, target)?;
                } else if target.read_link()? != link {
                    return Err("Copied hook would replace another link".into());
                }
            }
            _ => {
                return Err(format!(
                    "Unsupported linked or special entry: {}",
                    entry.path().display()
                )
                .into());
            }
        }
    }
    Ok(())
}

fn index_entries(bytes: &[u8]) -> Result<Vec<checkout::Entry<'_>>> {
    z_fields(bytes)?
        .map(|record| {
            let (header, path) = record.split_once('\t').ok_or("Invalid Git index entry")?;
            let fields: Vec<_> = header.split(' ').collect();
            match fields.as_slice() {
                [
                    "H",
                    mode @ ("100644" | "100755" | "120000" | "160000"),
                    id,
                    "0",
                ] if oid(id) && safe_path(path) => Ok(checkout::Entry { mode, id, path }),
                _ => Err("Unmerged, sparse or specially marked indexes are not supported".into()),
            }
        })
        .collect()
}

struct Generated {
    path: PathBuf,
    previous: Vec<u8>,
    next: Vec<u8>,
}

struct Install {
    common: PathBuf,
    admin: PathBuf,
    checkout: PathBuf,
    before: String,
    after: String,
    previous: Vec<u8>,
    next: Vec<u8>,
    pack: Vec<u8>,
    generated: Vec<Generated>,
}

#[derive(Deserialize, Serialize)]
struct Planned {
    message: String,
    paths: Vec<String>,
    flagged: bool,
}
#[derive(Deserialize)]
struct Held {
    path: String,
    why: String,
}
#[derive(Deserialize)]
struct Made {
    sha: String,
}
#[derive(Deserialize)]
struct Refused {
    why: String,
}
#[derive(Deserialize)]
struct Diagnostic {
    message: String,
}
#[derive(Deserialize)]
struct PlanData {
    commits: Option<Vec<Planned>>,
    held: Option<Vec<Held>>,
    made: Option<Vec<Made>>,
    refused: Option<Refused>,
}
#[derive(Deserialize)]
struct PlanResult {
    exit: i32,
    data: Option<PlanData>,
    errors: Vec<Diagnostic>,
}
impl PlanResult {
    fn reason(&self) -> String {
        if let Some(refused) = self.data.as_ref().and_then(|data| data.refused.as_ref()) {
            return refused.why.clone();
        }
        if self.errors.is_empty() {
            return "The configured jstack Git gate refused the commit".into();
        }
        self.errors
            .iter()
            .map(|e| e.message.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    }
}

struct Committer<'a> {
    cook: &'a Managed,
    kitchen: &'a super::Kitchen,
    tmp: &'a Path,
    mirror: PathBuf,
    work: PathBuf,
    mirror_git: PathBuf,
    home: PathBuf,
    git: &'a Path,
    bun: &'a Path,
    developer: &'a Path,
    read: Runner<'a>,
    replica: Runner<'a>,
    settings: Settings,
    branch: String,
}

impl Committer<'_> {
    fn owned(&self, path: &str) -> bool {
        self.cook
            .scope
            .iter()
            .any(|entry| Path::new(path).starts_with(entry))
    }

    fn source(&self, cwd: &Path, args: &[&str]) -> Result<Vec<u8>> {
        self.read.git(cwd, self.git, args, None)
    }
    fn scratch(&self, cwd: &Path, args: &[&str]) -> Result<Vec<u8>> {
        self.replica.git(cwd, self.git, args, None)
    }

    fn head(&self, cwd: &Path, admin: &Path, expected: &str) -> Result<()> {
        if trim_text(&plain(&admin.join("HEAD"))?)? != format!("ref: {}", self.branch)
            || trim_text(&self.source(cwd, &["rev-parse", "--verify", "HEAD^{commit}"])?)?
                != expected
        {
            return Err("The assigned station or submodule head changed".into());
        }
        if !self
            .read
            .run(
                cwd,
                self.git,
                &["symbolic-ref", "-q", &self.branch],
                None,
                &[0, 1],
            )?
            .is_empty()
        {
            return Err("Station branch must not redirect to another ref".into());
        }
        Ok(())
    }

    fn seed(
        &self,
        source: &Path,
        target: &Path,
        shallow: &Path,
        tips: &[&str],
        objects: BTreeSet<&str>,
    ) -> Result<()> {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(shallow)?
            .write_all(
                format!(
                    "{}\n",
                    tips.iter()
                        .copied()
                        .collect::<BTreeSet<_>>()
                        .into_iter()
                        .collect::<Vec<_>>()
                        .join("\n")
                )
                .as_bytes(),
            )?;
        let mut env = self.read.env.clone();
        env.insert("GIT_SHALLOW_FILE".into(), shallow.as_os_str().into());
        let source_git = Runner {
            env: &env,
            ..self.read
        };
        let ids = format!("{}\n", objects.into_iter().collect::<Vec<_>>().join("\n"));
        // Requirement: CHIPPACK-1 Large full-tree packs never use text capture.
        // Relied on: full_tree_pack_streams_past_text_capture_limit
        let pack = source_git.git_pack(
            source,
            self.git,
            &["pack-objects", "--stdout", "--revs"],
            ids.as_bytes(),
            self.tmp,
        )?;
        self.replica.git_from_pack(
            target,
            self.git,
            &["unpack-objects", "-q", "--strict"],
            pack,
        )?;
        Ok(())
    }

    fn run_plan(
        &self,
        verb: &str,
        gate: &Path,
        chain: &Path,
        plan: Option<&[u8]>,
    ) -> Result<PlanResult> {
        let mut config = self.settings.allowed.clone();
        for (key, value) in [
            ("core.hooksPath", git_path(gate)?),
            ("jstack.hooks.chain", git_path(chain)?),
            ("maintenance.auto", "false"),
            ("gc.auto", "0"),
        ] {
            config.push((key.into(), value.into()));
        }
        let env = overlay(self.replica.env, &config);
        let driver = format!(
            "import {{commit}} from {}; const out = await commit({verb:?}, {}); console.log(JSON.stringify(out)); process.exitCode = out.exit;",
            serde_json::to_string(git_path(&self.kitchen.trusted.join("cli/commit.ts"))?)?,
            if plan.is_some() { "{plan:'-'}" } else { "{}" }
        );
        let runner = Runner {
            env: &env,
            ..self.replica
        };
        let raw = runner.run(
            &self.work,
            self.bun,
            &[
                "--config=/dev/null",
                "--no-install",
                "--no-env-file",
                "-e",
                &driver,
            ],
            plan,
            &[0, 1, 2, 3],
        )?;
        Ok(serde_json::from_slice(&raw)?)
    }

    fn apply(&self, gate: &Path, chain: &Path, plan: &[u8], count: usize) -> Result<Vec<String>> {
        let mut output = self.run_plan("apply", gate, chain, Some(plan))?;
        let made = output
            .data
            .as_mut()
            .and_then(|data| data.made.take())
            .unwrap_or_default();
        if output.exit != 0 || made.len() != count || made.iter().any(|made| !oid(&made.sha)) {
            return Err(output.reason().into());
        }
        Ok(made.into_iter().map(|m| m.sha).collect())
    }

    fn nested(&self, entry: &checkout::Entry<'_>, name: &str) -> Result<Option<Install>> {
        let authority = &self.kitchen.authority;
        let path = entry.path;
        let before = entry.id;
        let live = authority.workspace.join(path);
        let proof = self.work.join(path);
        let checkout::Registration { common, admin, .. } = checkout::registration(
            &authority.common,
            &authority.root,
            &authority.workspace,
            path,
            name,
        )?;
        checkout::checked_store(&common.join("objects"))?;
        self.head(&live, &admin, before)?;
        let tree = self.source(
            &authority.workspace,
            &[
                "--literal-pathspecs",
                "ls-tree",
                "-z",
                &self.cook.head,
                "--",
                path,
            ],
        )?;
        if !matches!(checkout::entries(&tree)?.as_slice(),[e] if e.mode == "160000" && e.id == before && e.path == path)
        {
            return Err(format!("Submodule is not at the assigned gitlink: {path}").into());
        }
        let sub_index = admin.join("index");
        let previous = plain(&sub_index)?;
        if !self
            .source(&live, &["diff", "--cached", "--name-only", "-z"])?
            .is_empty()
        {
            return Err(format!("Submodule has staged changes: {path}").into());
        }
        let sub_settings = read_settings(&self.read, &live, self.git)?;
        let mut child_settings = self.settings.allowed.clone();
        child_settings.extend(sub_settings.allowed);
        let proof_env = overlay(self.replica.env, &child_settings);
        let proof_runner = Runner {
            env: &proof_env,
            ..self.replica
        };
        super::mkdirs_beneath(&self.work, &proof)?;
        let object_format = format!("--object-format={}", format(before));
        proof_runner.git(
            &proof,
            self.git,
            &["init", "--quiet", "--template=", &object_format],
            None,
        )?;
        let child = Temp::new(self.tmp, "child-")?;
        let shadow = child.0.join("work").join(path);
        let child_home = child.0.join("home");
        let child_scratch = child.0.join("tmp");
        for dir in [&shadow, &child_home, &child_scratch] {
            fs::create_dir_all(dir)?;
        }
        if exists(&self.home.join(".config"))? {
            copy_tree(
                &self.home.join(".config"),
                &child_home.join(".config"),
                false,
            )?;
        }
        let mut reads = vec![
            shadow.as_path(),
            child_home.as_path(),
            child_scratch.as_path(),
            self.kitchen.trusted.as_path(),
            self.kitchen.native_dir.as_path(),
            self.developer,
            self.bun,
        ];
        let mut exec = vec![
            literal(self.git)?,
            literal(self.bun)?,
            subtree(&self.developer.join("bin"))?,
            subtree(Path::new("/usr/bin"))?,
            subtree(Path::new("/bin"))?,
            subtree(&shadow)?,
        ];
        let python_link = self.developer.join("bin/python3");
        let runtime;
        if exists(&python_link)? {
            let python = python_link.canonicalize()?;
            if python.starts_with(
                self.developer
                    .parent()
                    .unwrap_or(self.developer)
                    .join("Library/Frameworks/Python3.framework/Versions"),
            ) {
                runtime = python
                    .parent()
                    .and_then(Path::parent)
                    .ok_or("Python runtime has no root")?
                    .to_owned();
                reads.push(&runtime);
                exec.push(literal(&python)?);
                exec.push(literal(
                    &runtime.join("Resources/Python.app/Contents/MacOS/Python"),
                )?);
            }
        }
        let child_profile = profile(&reads, &[&shadow, &child_home, &child_scratch], &exec)?;
        let mut child_env = proof_env.clone();
        child_env.insert("HOME".into(), child_home.as_os_str().into());
        child_env.insert("TMPDIR".into(), child_scratch.as_os_str().into());
        let child_runner = Runner {
            env: &child_env,
            sandbox: Some(&child_profile),
            cancelled: self.replica.cancelled,
        };
        let shadow_git = |args: &[&str], input: Option<&[u8]>| {
            let mut all = vec!["--literal-pathspecs"];
            all.extend_from_slice(args);
            child_runner.git(&shadow, self.git, &all, input)
        };
        let proof_git = |args: &[&str], input: Option<&[u8]>| {
            let mut all = vec!["--literal-pathspecs"];
            all.extend_from_slice(args);
            proof_runner.git(&proof, self.git, &all, input)
        };
        let files = self.source(&live, &["ls-files", "-v", "--stage", "-z"])?;
        let files = index_entries(&files)?;
        if files.iter().any(|file| file.mode == "160000") {
            // The child hook proof owns one gitlink level; unchanged nested links are checked from their registered store at hand-in.
            let changes = self.source(
                &live,
                &["ls-files", "-m", "-d", "-o", "--exclude-standard", "-z"],
            )?;
            if z_fields(&changes)?.any(|file| self.owned(&format!("{path}/{file}"))) {
                return Err(format!(
                    "Nested gitlinks cannot be modified by a submodule hook proof: {path}"
                )
                .into());
            }
        }
        let mut wanted = BTreeSet::from([before]);
        wanted.extend(
            files
                .iter()
                .filter(|file| file.mode != "160000")
                .map(|file| file.id),
        );
        let proof_repo = proof.join(".git");
        self.seed(
            &live,
            &proof,
            &proof_repo.join("shallow"),
            &[before],
            wanted,
        )?;
        copy_tree(&proof_repo, &shadow.join(".git"), false)?;
        shadow_git(&["update-ref", &self.branch, before], None)?;
        shadow_git(&["symbolic-ref", "HEAD", &self.branch], None)?;
        shadow_git(&["read-tree", before], None)?;
        for file in files.iter().filter(|file| file.mode != "160000") {
            copy_path(&live, &shadow, file.path, |_| Ok(false))?;
        }
        let fresh = self.source(&live, &["ls-files", "--others", "--exclude-standard", "-z"])?;
        for file in z_fields(&fresh)?.filter(|file| self.owned(&format!("{path}/{file}"))) {
            copy_path(&live, &shadow, file, |_| Ok(false))?;
        }
        let changes = shadow_git(
            &["ls-files", "-m", "-d", "-o", "--exclude-standard", "-z"],
            None,
        )?;
        let staged = z_fields(&changes)?
            .filter(|file| {
                self.owned(&format!("{path}/{file}"))
                    && !files
                        .iter()
                        .any(|entry| entry.mode == "160000" && entry.path == *file)
            })
            .collect::<BTreeSet<_>>();
        if staged.is_empty() {
            proof_git(&["checkout", "--quiet", "--detach", before], None)?;
            return Ok(None);
        }
        let mut add = vec!["add", "--all", "--"];
        add.extend(staged.iter().copied());
        shadow_git(&add, None)?;
        let default_hooks = common.join("hooks");
        let hooks = sub_settings.values.get("core.hookspath").map_or_else(
            || default_hooks.clone(),
            |from| resolve(&live, Path::new(from)),
        );
        let shadow_hooks = shadow.join(".git/hooks");
        if exists(&hooks)? {
            if hooks != default_hooks && !hooks.starts_with(&live) {
                return Err(format!("Unsupported submodule hooks: {path}").into());
            }
            directory_id(&hooks)?;
            copy_tree(&hooks, &shadow_hooks, true)?;
        }
        let mut before_hook = BTreeMap::new();
        for file in staged {
            let target = live.join(file);
            before_hook.insert(
                file,
                if exists(&target)? {
                    Some(plain(&target)?)
                } else {
                    None
                },
            );
        }
        let hook_var = format!("core.hooksPath={}", git_path(&shadow_hooks)?);
        let msg = format!("Update {path} for {}", self.cook.card);
        shadow_git(&["-c", &hook_var, "commit", "-m", &msg], None)?;
        let after = trim_text(&shadow_git(
            &["rev-parse", "--verify", "HEAD^{commit}"],
            None,
        )?)?
        .to_owned();
        if !oid(&after) {
            return Err("Submodule hook produced an invalid commit".into());
        }
        let pack = shadow_git(
            &["pack-objects", "--stdout", "--revs"],
            Some(format!("{after}\n^{before}\n").as_bytes()),
        )?;
        proof_git(&["unpack-objects", "-q", "--strict"], Some(&pack))?;
        if trim_text(&proof_git(&["show", "-s", "--format=%P", &after], None)?)? != before {
            return Err(format!("Submodule hook changed commit ancestry: {path}").into());
        }
        let mut generated = Vec::new();
        for file in z_fields(&proof_git(
            &["diff", "--name-only", "--no-renames", "-z", before, &after],
            None,
        )?)? {
            if !safe_path(file) || !self.owned(&format!("{path}/{file}")) {
                return Err(format!("Submodule hook changed unowned file: {path}/{file}").into());
            }
            let target = live.join(file);
            let was = match before_hook.remove(file) {
                Some(was) => was,
                None => Some(plain(&target)?),
            };
            let tree = proof_git(&["ls-tree", "-z", &after, "--", file], None)?;
            let record = checkout::entries(&tree)?;
            if was.is_none() && record.is_empty() {
                continue;
            }
            let [record] = record.as_slice() else {
                return Err(format!("Submodule hook changed the file type: {path}/{file}").into());
            };
            let Some(was) = was else {
                return Err(
                    format!("Submodule hook restored a deleted file: {path}/{file}").into(),
                );
            };
            if !matches!(record.mode, "100644" | "100755") {
                return Err(format!("Submodule hook changed the file type: {path}/{file}").into());
            }
            let mode = regular(&target)?.metadata()?.permissions().mode();
            if (mode & 0o100 != 0) != (record.mode == "100755") {
                return Err(
                    format!("Submodule hook changed the executable mode: {path}/{file}").into(),
                );
            }
            let data = proof_git(&["cat-file", "blob", record.id], None)?;
            if data != was {
                generated.push(Generated {
                    path: target,
                    previous: was,
                    next: data,
                });
            }
        }
        proof_git(&["checkout", "--quiet", "--detach", &after], None)?;
        let next = plain(&proof_repo.join("index"))?;
        Ok(Some(Install {
            common,
            admin,
            checkout: live,
            before: before.into(),
            after,
            previous,
            next,
            pack,
            generated,
        }))
    }
}

pub(super) fn scoped_styles(
    root: &Path,
    workspace: &Path,
    git: &Path,
    head: &str,
    scope: &[String],
) -> Result<String> {
    let mut args = vec![
        "--no-replace-objects",
        "--no-lazy-fetch",
        "--literal-pathspecs",
        "ls-tree",
        "-rz",
        "--name-only",
        head,
        "--",
    ];
    let prefix = args.len();
    let mut direct = Vec::new();
    for path in scope {
        if path.ends_with('/') || workspace.join(path).is_dir() {
            args.push(path.trim_end_matches('/'));
        } else {
            direct.push(path.as_str());
        }
    }
    if args.len() == prefix {
        return Ok(crate::language_styles::for_paths(direct));
    }
    let files = station_read_git(root, git, &AtomicBool::new(false), |runner| {
        runner.git(workspace, git, &args, None)
    })?;
    let listed = files
        .split(|b| *b == 0)
        .filter_map(|name| std::str::from_utf8(name).ok());
    Ok(crate::language_styles::for_paths(
        direct.into_iter().chain(listed),
    ))
}

fn station_read_git<T>(
    root: &Path,
    git: &Path,
    cancelled: &AtomicBool,
    run: impl FnOnce(Runner<'_>) -> Result<T>,
) -> Result<T> {
    let developer = git
        .parent()
        .and_then(Path::parent)
        .ok_or("Native Git has no developer directory")?;
    let empty = Path::new("/private/var/empty");
    let vars = env(git, empty, empty, None)?;
    let profile = profile(&[root, developer], &[], &[literal(git)?])?;
    run(Runner {
        sandbox: Some(&profile),
        env: &vars,
        cancelled,
    })
}

pub(super) fn verify_head(
    authority: &super::Authority,
    git: &Path,
    expected: &str,
    cancelled: &AtomicBool,
    new_commit: bool,
) -> Result<()> {
    station_read_git(&authority.root, git, cancelled, |git_run| {
        let branch = authority.branch();
        if trim_text(&plain(&authority.admin.join("HEAD"))?)? != format!("ref: {branch}")
            || trim_text(&git_run.git(
                &authority.workspace,
                git,
                &["rev-parse", "--verify", "HEAD^{commit}"],
                None,
            )?)? != expected
            || !git_run
                .run(
                    &authority.workspace,
                    git,
                    &["symbolic-ref", "-q", &branch],
                    None,
                    &[0, 1],
                )?
                .is_empty()
        {
            return Err("The approved station HEAD is not current".into());
        }
        if new_commit
            && trim_text(&git_run.git(
                &authority.workspace,
                git,
                &["rev-list", "-1", expected, "--not", "refs/heads/main"],
                None,
            )?)? != expected
        {
            return Err("Hand-in requires a station commit not already on main".into());
        }
        Ok(())
    })
}

// The replica reads Chipolata's destination answer but writes only under its commit temp. It runs as the owner, so
// this write list is all that keeps the answer unforgeable (CHP-7).
fn replica_profile(
    commit: &Path,
    answer: &Path,
    trusted: &Path,
    native_dir: &Path,
    developer: &Path,
    git: &Path,
    bun: &Path,
) -> Result<String> {
    let mut allowed = vec![
        literal(git)?,
        literal(bun)?,
        subtree(Path::new("/usr/bin"))?,
        subtree(Path::new("/bin"))?,
        subtree(&commit.join("kitchen"))?,
    ];
    for name in ["git-gate", "invariants", "jstack"] {
        allowed.push(literal(&native_dir.join(name))?);
    }
    profile(
        &[commit, answer, trusted, native_dir, developer, bun],
        &[commit],
        &allowed,
    )
}

pub(super) fn station_commit(
    cook: &Managed,
    cancelled: &AtomicBool,
    verify: impl FnOnce() -> Result<()>,
) -> Result<String> {
    active(cancelled)?;
    let super::Hold::Kitchen(kitchen) = &cook.hold else {
        return Err("A level-1 hand-in needs its kitchen authority".into());
    };
    let auth = &kitchen.authority;
    let root = &auth.root;
    let station = &auth.workspace;
    let common = &auth.common;
    let index = auth.admin.join("index");
    let initial_index = plain(&index)?;
    checkout::checked_store(&common.join("objects"))?;
    for (dir, files) in [
        (common, &["shallow", "info/grafts"][..]),
        (
            &auth.admin,
            &[
                "MERGE_HEAD",
                "CHERRY_PICK_HEAD",
                "REVERT_HEAD",
                "rebase-apply",
                "rebase-merge",
                "sequencer",
            ][..],
        ),
    ] {
        for file in files {
            if exists(&dir.join(file))? {
                return Err(format!("Unsupported station Git state: {file}").into());
            }
        }
    }
    regular(&common.join("config"))?;
    if exists(&auth.admin.join("config.worktree"))? {
        regular(&auth.admin.join("config.worktree"))?;
    }
    let temp = Temp::new(Path::new("/private/tmp"), "chipolata-commit-")?;
    let mirror = temp.0.join("kitchen");
    let work = mirror.join(".stations").join(&auth.assignment.slice);
    let mirror_git = mirror.join(".git");
    let mirror_index = mirror_git
        .join("worktrees")
        .join(&auth.assignment.slice)
        .join("index");
    let home = temp.0.join("home");
    let scratch = temp.0.join("tmp");
    for dir in [&mirror, &home, &scratch] {
        fs::create_dir(dir)?;
    }
    let xdg = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from);
    if xdg.as_ref().is_some_and(|p| !p.is_absolute()) {
        return Err("XDG_CONFIG_HOME must be absolute".into());
    }
    let git_home = xdg
        .clone()
        .unwrap_or_else(|| cook.home.join(".config"))
        .join("git");
    for file in ["attributes", "ignore"] {
        let src = git_home.join(file);
        if exists(&src)? {
            let dir = home.join(".config/git");
            fs::create_dir_all(&dir)?;
            fs::write(dir.join(file), plain(&src)?)?;
        }
    }
    let git = cook.git.as_path();
    let bun = Path::new(&cook.check[0]);
    let developer = git
        .parent()
        .and_then(Path::parent)
        .ok_or("Native Git has no developer directory")?;
    let mut vars = env(git, &home, &scratch, Some(bun))?;
    vars.insert(
        "JSTACK_NATIVE_DIR".into(),
        kitchen.native_dir.as_os_str().into(),
    );
    let now = format!(
        "@{} +0000",
        SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs()
    );
    for key in ["GIT_AUTHOR_DATE", "GIT_COMMITTER_DATE"] {
        vars.insert(key.into(), now.as_str().into());
    }
    let mut discovery_env = Env::new();
    for name in ["PATH", "LC_ALL"] {
        discovery_env.insert(name.into(), vars[std::ffi::OsStr::new(name)].clone());
    }
    discovery_env.insert("HOME".into(), cook.home.as_os_str().into());
    if let Some(xdg) = &xdg {
        discovery_env.insert("XDG_CONFIG_HOME".into(), xdg.as_os_str().into());
    }
    let real = Runner {
        env: &discovery_env,
        sandbox: None,
        cancelled,
    };
    // The gate inside the sandbox cannot reach the owner's launcher (CHP-7), so the owner's installed gate classifies
    // the station here, and the gate reads the answer from a file the sandbox can read but never write.
    let answer = Temp::new(Path::new("/private/tmp"), "chipolata-destination-")?;
    let state = real.run(
        &cook.home,
        &kitchen.native_dir.join("git-gate"),
        &["__destination", git_path(&cook.home)?, git_path(station)?],
        None,
        &[0],
    )?;
    let state = trim_text(&state)?;
    if !matches!(state, "unmanaged" | "code" | "plans") {
        return Err("The installed gate gave no commit destination".into());
    }
    let answer_file = answer.0.join("destination.json");
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o400)
        .open(&answer_file)?
        .write_all(&serde_json::to_vec(&serde_json::json!({
            "station": auth.assignment.slice,
            "allocation": auth.assignment.allocation_id,
            "state": state,
        }))?)?;
    vars.insert(
        "JSTACK_DESTINATION_ANSWER".into(),
        answer_file.as_os_str().into(),
    );
    let read_profile = profile(&[root, developer, &temp.0], &[], &[literal(git)?])?;
    let replica_sandbox = replica_profile(
        &temp.0,
        &answer.0,
        &kitchen.trusted,
        &kitchen.native_dir,
        developer,
        git,
        bun,
    )?;
    let read = Runner {
        env: &vars,
        sandbox: Some(&read_profile),
        cancelled,
    };
    let replica = Runner {
        env: &vars,
        sandbox: Some(&replica_sandbox),
        cancelled,
    };
    let system_attrs = real.run(&temp.0, git, &["var", "GIT_ATTR_SYSTEM"], None, &[0])?;
    let system_attrs = trim_text(&system_attrs)?;
    if !system_attrs.is_empty() && exists(Path::new(system_attrs))? {
        return Err("System-wide Git attributes are not supported for unattended commits".into());
    }
    let config = read_settings(&real, station, git)?;
    let hook_setting = config
        .values
        .get("core.hookspath")
        .ok_or("The station does not have the jstack Git gate configured")?;
    let hooks = resolve(station, Path::new(hook_setting));
    let hook_top = hooks
        .parent()
        .ok_or("jstack hook directory has no parent")?;
    if hooks.file_name().and_then(|name| name.to_str()) != Some("git-hooks")
        || !matches!(
            hook_top.file_name().and_then(|name| name.to_str()),
            Some("kitchen" | "jstack")
        )
        || ![
            root.as_path(),
            station.as_path(),
            station.join(".scratch").as_path(),
        ]
        .into_iter()
        .any(|p| Some(p) == hook_top.parent())
    {
        return Err("The station needs the standard Git gate directory installed by jstack".into());
    }
    directory_id(&hooks)?;
    for name in WRAPPERS {
        let path = hooks.join(name);
        if plain(&path)? != plain(&kitchen.trusted.join("git-hooks").join(name))?
            || (!name.starts_with('_')
                && regular(&path)?.metadata()?.permissions().mode() & 0o111 == 0)
        {
            return Err(
                format!("The configured {name} hook is not the installed jstack hook").into(),
            );
        }
    }
    if plain(&hook_top.join(LOADER))? != plain(&kitchen.trusted.join(LOADER))? {
        return Err("The configured jstack hook loader was changed".into());
    }
    for name in [
        "post-index-change",
        "reference-transaction",
        "fsmonitor-watchman",
    ] {
        if exists(&hooks.join(name))? {
            return Err(format!("Unsupported direct Git hook: {name}").into());
        }
    }
    let default_chain = common.join("hooks");
    let chain = config.values.get("jstack.hooks.chain").map_or_else(
        || default_chain.clone(),
        |path| resolve(station, Path::new(path)),
    );
    if !chain.starts_with(root)
        || hook_top.starts_with(&chain)
        || chain == *station
        || (chain.starts_with(common) && chain != default_chain)
    {
        return Err(
            "The chained Git hook directory must be a dedicated directory in the kitchen".into(),
        );
    }
    let mut chained = false;
    if chain != hooks && exists(&chain)? {
        directory_id(&chain)?;
        for name in &WRAPPERS[..4] {
            let hook = chain.join(name);
            if exists(&hook)? {
                chained |= regular(&hook)?.metadata()?.permissions().mode() & 0o111 != 0;
            }
        }
    }
    let gate_copy = mirror.join(hooks.strip_prefix(root)?);
    let chain_copy = mirror.join(chain.strip_prefix(root)?);
    let context = Committer {
        cook,
        kitchen,
        tmp: &temp.0,
        mirror,
        work,
        mirror_git,
        home,
        git,
        bun,
        developer,
        read,
        replica,
        settings: config,
        branch: auth.branch(),
    };
    context.head(station, &auth.admin, &cook.head)?;
    let main =
        trim_text(&context.source(root, &["rev-parse", "--verify", "refs/heads/main^{commit}"])?)?
            .to_owned();
    if !oid(&main) {
        return Err("The kitchen needs a current main commit".into());
    }
    let object_format = format!("--object-format={}", format(&cook.head));
    context.scratch(
        &context.mirror,
        &["init", "--quiet", "--template=", &object_format],
    )?;
    let root_index = context.source(root, &["ls-files", "-v", "--stage", "-z"])?;
    let work_index = context.source(station, &["ls-files", "-v", "--stage", "-z"])?;
    let root_entries = index_entries(&root_index)?;
    let work_entries = index_entries(&work_index)?;
    let mut wanted = BTreeSet::from([main.as_str(), cook.head.as_str()]);
    wanted.extend(
        root_entries
            .iter()
            .chain(&work_entries)
            .filter(|entry| entry.mode != "160000")
            .map(|entry| entry.id),
    );
    context.seed(
        station,
        &context.mirror,
        &context.mirror_git.join("shallow"),
        &[&main, &cook.head],
        wanted,
    )?;
    context.scratch(&context.mirror, &["update-ref", "refs/heads/main", &main])?;
    context.scratch(
        &context.mirror,
        &["update-ref", &context.branch, &cook.head],
    )?;
    context.scratch(
        &context.mirror,
        &["symbolic-ref", "HEAD", "refs/heads/main"],
    )?;
    context.scratch(
        &context.mirror,
        &[
            "worktree",
            "add",
            "--quiet",
            "--no-checkout",
            git_path(&context.work)?,
            context.branch.strip_prefix("refs/heads/").unwrap(),
        ],
    )?;
    // The gate binds the destination answer to the allocation leased to this station (CHP-7).
    fs::write(
        mirror_index.with_file_name("jstack-lease.json"),
        serde_json::to_vec(&auth.assignment)?,
    )?;
    fs::write(&mirror_index, &initial_index)?;
    for name in ["exclude", "attributes"] {
        let path = common.join("info").join(name);
        if exists(&path)? {
            fs::create_dir_all(context.mirror_git.join("info"))?;
            fs::write(context.mirror_git.join("info").join(name), plain(&path)?)?;
        }
    }
    for (from, to, records) in [
        (root, &context.mirror, &root_entries),
        (station, &context.work, &work_entries),
    ] {
        let mut paths: BTreeMap<&str, Option<&str>> = records
            .iter()
            .filter(|e| e.mode != "160000")
            .map(|e| (e.path, (e.mode == "120000").then_some(e.id)))
            .collect();
        let fresh = context.source(from, &["ls-files", "--others", "--exclude-standard", "-z"])?;
        for path in z_fields(&fresh)? {
            if (from == station && context.owned(path))
                || matches!(
                    path.rsplit('/').next(),
                    Some(".gitignore" | ".gitattributes")
                )
            {
                paths.insert(path, None);
            }
        }
        for (&path, &id) in &paths {
            if path == "kitchen.config" {
                continue;
            }
            copy_path(from, to, path, |link| {
                let Some(id) = id else { return Ok(false) };
                if context.owned(path)
                    || path.split('/').any(|part| {
                        part.starts_with('.')
                            || part.eq_ignore_ascii_case("AGENTS.md")
                            || part.eq_ignore_ascii_case("kitchen.config")
                    })
                    || root.join(path).starts_with(&chain)
                    || from.join(path).starts_with(&hooks)
                {
                    return Ok(false);
                }
                let tree = context.source(
                    from,
                    &["--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", path],
                )?;
                Ok(
                    matches!(checkout::entries(&tree)?.as_slice(), [e] if e.mode == "120000" && e.id == id && e.path == path)
                        && context.source(from, &["cat-file", "blob", id])?
                            == link.as_os_str().as_encoded_bytes(),
                )
            })?;
        }
        let policy = from.join("kitchen.config");
        if exists(&policy)? {
            let owner_policy = root.join("kitchen.config");
            let source = if policy.symlink_metadata()?.is_symlink() {
                if from != station || policy.canonicalize()? != owner_policy {
                    return Err("Station kitchen.config must link to the owner's policy".into());
                }
                &owner_policy
            } else {
                &policy
            };
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(to.join("kitchen.config"))?
                .write_all(&plain(source)?)?;
        }
        let formal = ".scratch/formal/results.json";
        if !paths.contains_key(formal) && exists(&from.join(formal))? {
            regular(&from.join(formal))?;
            copy_path(from, to, formal, |_| Ok(false))?;
        }
    }
    let brief = auth.brief_path();
    if plain(&brief)? != cook.brief.as_bytes() {
        return Err("The assigned station brief changed".into());
    }
    let brief_relative = git_path(brief.strip_prefix(root)?)?;
    if !exists(&context.mirror.join(brief_relative))? {
        copy_path(root, &context.mirror, brief_relative, |_| Ok(false))?;
    }
    let mut installations = Vec::new();
    let mut nested_paths = BTreeMap::new();
    if work_entries.iter().any(|entry| entry.mode == "160000") {
        let modules = context.source(station, &["show", &format!("{}:.gitmodules", cook.head)])?;
        let cfg = context.replica.git(
            &context.mirror,
            git,
            &["config", "--no-includes", "--file", "-", "--null", "--list"],
            Some(&modules),
        )?;
        let names = checkout::modules(&cfg)?;
        for entry in work_entries.iter().filter(|entry| entry.mode == "160000") {
            let name = names
                .get(entry.path)
                .ok_or("Gitlink lacks a committed registration")?;
            if let Some(child) = context.nested(entry, name)? {
                nested_paths.insert(entry.path, child.after.clone());
                installations.push(child);
            }
        }
    }
    let owned_parent = |path: &str| context.owned(path) || nested_paths.contains_key(path);
    if !nested_paths.is_empty() {
        fs::write(
            context.mirror.join(brief_relative),
            format!(
                "{}\nOwns: {}\n",
                cook.brief.trim_end(),
                nested_paths.keys().copied().collect::<Vec<_>>().join(", ")
            ),
        )?;
    }
    let wrapper_paths = WRAPPERS.iter().map(|name| format!("git-hooks/{name}"));
    for path in wrapper_paths.chain(
        [
            LOADER,
            "dashboard/core/config.ts",
            "dashboard/core/cards/proof.ts",
        ]
        .into_iter()
        .map(str::to_owned),
    ) {
        let target = gate_copy
            .parent()
            .ok_or("No mirror Git gate directory")?
            .join(&path);
        let parent = target.parent().ok_or("No mirror Git gate parent")?;
        super::mkdirs_beneath(&context.mirror, parent)?;
        if exists(&target)? {
            fs::remove_file(&target)?;
        }
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o700)
            .open(target)?
            .write_all(&plain(&kitchen.trusted.join(&path))?)?;
    }
    let disabled = Path::new("/dev/null");
    let mut proposal = context.run_plan("plan", &gate_copy, disabled, None)?;
    let reason = proposal.reason();
    let data = proposal.data.as_mut().ok_or(reason.clone())?;
    if let Some(held) = data
        .held
        .take()
        .ok_or(reason.clone())?
        .into_iter()
        .find(|held| owned_parent(&held.path))
    {
        return Err(format!("Owned path is held back ({}): {}", held.why, held.path).into());
    }
    let mut commits = data.commits.take().ok_or(reason)?;
    for commit in &mut commits {
        commit.paths.retain(|path| owned_parent(path));
    }
    commits.retain(|c| !c.paths.is_empty());
    if commits.is_empty() {
        return Err("No changed files belong to the station".into());
    }
    for commit in &commits {
        if commit.flagged {
            return Err(format!(
                "The kitchen's commit rules do not place {}",
                commit.paths.join(", ")
            )
            .into());
        }
        if commit.paths.iter().any(|p| {
            !safe_path(p)
                || p.strip_prefix(".plans/")
                    .and_then(|p| p.split_once('/'))
                    .is_some_and(|(_, p)| p.starts_with("cards/"))
        }) {
            return Err(
                "Card commits require the kitchen's separate proof and signing path".into(),
            );
        }
    }
    let plan = serde_json::to_vec(&serde_json::json!({"commits":commits}))?;
    let expected = context.apply(&gate_copy, disabled, &plan, commits.len())?;
    let sha = expected.last().ok_or("jstack did not make a commit")?;
    let next_index = plain(&mirror_index)?;
    // Save independently gated bytes before any chained project hook can touch its disposable copy.
    let pack = context.replica.git(
        &context.work,
        git,
        &["pack-objects", "--stdout", "--revs"],
        Some(format!("{sha}\n^{}\n", cook.head).as_bytes()),
    )?;
    for (path, after) in nested_paths {
        let actual = context.scratch(
            &context.work,
            &["--literal-pathspecs", "ls-tree", "-z", sha, "--", path],
        )?;
        if !matches!(checkout::entries(&actual)?.as_slice(), [e] if e.mode == "160000" && e.id == after && e.path == path)
        {
            return Err(format!(
                "Parent commit does not name the checked submodule commit: {path}"
            )
            .into());
        }
    }
    if chained {
        super::mkdirs_beneath(
            &context.mirror,
            chain_copy
                .parent()
                .ok_or("Chain copy directory has no parent")?,
        )?;
        copy_tree(&chain, &chain_copy, true)?;
        context.scratch(
            &context.work,
            &["update-ref", &context.branch, &cook.head, sha],
        )?;
        fs::write(&mirror_index, &initial_index)?;
        if context.apply(&gate_copy, &chain_copy, &plan, commits.len())? != expected {
            return Err("Configured hook result does not match the independently gated commit tree, message and ancestry".into());
        }
    }
    installations.push(Install {
        common: common.clone(),
        admin: auth.admin.clone(),
        checkout: station.clone(),
        before: cook.head.clone(),
        after: sha.clone(),
        previous: initial_index,
        next: next_index,
        pack,
        generated: Vec::new(),
    });
    auth.current()?;
    verify()?;
    if trim_text(&context.source(root, &["rev-parse", "--verify", "refs/heads/main^{commit}"])?)?
        != main
    {
        return Err("Main changed while the Git gate was running".into());
    }
    context.install(&installations, &commits.last().unwrap().message)?;
    Ok(sha.clone())
}

struct IndexLock {
    path: PathBuf,
    installed: bool,
}
impl Drop for IndexLock {
    fn drop(&mut self) {
        if !self.installed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn replace(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().ok_or("Git index path has no parent")?;
    let temp = parent.join(format!(".chipolata-{}", uuid()?));
    let mode = regular(path)?.metadata()?.permissions().mode() & 0o777;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(&temp)?;
    let mut cleanup = IndexLock {
        path: temp,
        installed: false,
    };
    file.write_all(bytes)?;
    file.sync_all()?;
    fs::rename(&cleanup.path, path)?;
    cleanup.installed = true;
    sync_dir(parent)
}

impl Committer<'_> {
    fn install(&self, items: &[Install], message: &str) -> Result<()> {
        let mut locks = Vec::with_capacity(items.len());
        for item in items {
            self.head(&item.checkout, &item.admin, &item.before)?;
            let index = item.admin.join("index");
            for file in &item.generated {
                if plain(&file.path)? != file.previous {
                    return Err(format!(
                        "Generated file changed during the Git gate: {}",
                        file.path.display()
                    )
                    .into());
                }
            }
            let mode = regular(&index)?.metadata()?.permissions().mode() & 0o777;
            let path = item.admin.join("index.lock");
            let mut fd = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(mode)
                .open(&path)?;
            locks.push(IndexLock {
                path,
                installed: false,
            });
            if plain(&index)? != item.previous {
                return Err("The station index changed while the Git gate was running".into());
            }
            fd.write_all(&item.next)?;
            fd.sync_all()?;
        }
        enum Undo<'a> {
            Ref(&'a Install),
            File(PathBuf, &'a [u8]),
        }
        let mut undo = Vec::new();
        let publication = (|| -> Result<()> {
            for (item, lock) in items.iter().zip(&mut locks) {
                active(self.replica.cancelled)?;
                self.install_git(
                    item,
                    &["unpack-objects", "-q", "--strict"],
                    Some(&item.pack),
                )?;
                // Every ref write is a CAS; don't let cancellation conceal a ref that was already moved.
                self.install_git(
                    item,
                    &[
                        "update-ref",
                        "--no-deref",
                        "-m",
                        &format!("commit: {message}"),
                        &self.branch,
                        &item.after,
                        &item.before,
                    ],
                    None,
                )?;
                undo.push(Undo::Ref(item));
                let index = item.admin.join("index");
                fs::rename(&lock.path, &index)?;
                lock.installed = true;
                undo.push(Undo::File(index, &item.previous));
                sync_dir(&item.admin)?;
                for file in &item.generated {
                    undo.push(Undo::File(file.path.clone(), &file.previous));
                    replace(&file.path, &file.next)?;
                }
            }
            active(self.replica.cancelled)
        })();
        if let Err(error) = publication {
            let mut failures = Vec::new();
            for op in undo.into_iter().rev() {
                let rollback = match op {
                    Undo::Ref(item) => self.install_git(
                        item,
                        &[
                            "update-ref",
                            "--no-deref",
                            &self.branch,
                            &item.before,
                            &item.after,
                        ],
                        None,
                    ),
                    Undo::File(path, bytes) => replace(&path, bytes),
                };
                if let Err(failure) = rollback {
                    failures.push(failure.to_string());
                }
            }
            if !failures.is_empty() {
                return Err(format!(
                    "Unresolved station commit: {error}; rollback failed: {}",
                    failures.join("; ")
                )
                .into());
            }
            return Err(error);
        }
        Ok(())
    }

    fn install_git(&self, item: &Install, args: &[&str], input: Option<&[u8]>) -> Result<()> {
        let profile = profile(
            &[&item.common, self.tmp, self.developer],
            &[&item.common],
            &[literal(self.git)?],
        )?;
        let uncancellable = AtomicBool::new(false);
        let runner = Runner {
            env: self.replica.env,
            sandbox: Some(&profile),
            cancelled: &uncancellable,
        };
        let mut command = vec!["--git-dir", git_path(&item.common)?];
        command.extend_from_slice(args);
        runner.git(&item.common, self.git, &command, input)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn replica_reads_the_destination_answer_and_cannot_change_it() -> Result<()> {
        let commit = Temp::new(Path::new("/private/tmp"), "chipolata-commit-")?;
        let answer = Temp::new(Path::new("/private/tmp"), "chipolata-destination-")?;
        let file = answer.0.join("destination.json");
        let bytes = br#"{"station":"Alpha","allocation":"alloc-1","state":"plans"}"#;
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o400)
            .open(&file)?
            .write_all(bytes)?;
        let absent = Path::new("/nonexistent");
        let sandbox = replica_profile(
            &commit.0,
            &answer.0,
            &absent.join("trusted"),
            &absent.join("native"),
            &absent.join("developer"),
            &absent.join("git"),
            &absent.join("bun"),
        )?;
        let cancelled = AtomicBool::new(false);
        let vars = Env::new();
        let replica = Runner {
            env: &vars,
            sandbox: Some(&sandbox),
            cancelled: &cancelled,
        };
        let run = |program: &str, args: &[&str], input: Option<&[u8]>| {
            replica.run(&commit.0, Path::new(program), args, input, &[0])
        };
        let name = |path: PathBuf| path.into_os_string().into_string().unwrap();
        let (answer_file, sibling) = (name(file.clone()), name(answer.0.join("sibling")));
        let (moved, link) = (name(commit.0.join("moved")), name(commit.0.join("link")));
        run("/usr/bin/touch", &[&name(commit.0.join("control"))], None)?;
        assert_eq!(run("/bin/cat", &[&answer_file], None)?, bytes);
        for (program, args, input) in [
            (
                "/usr/bin/tee",
                vec!["-a", &answer_file],
                Some(&b"forged"[..]),
            ),
            ("/bin/chmod", vec!["600", &answer_file], None),
            ("/bin/rm", vec!["-f", &answer_file], None),
            ("/bin/mv", vec![answer_file.as_str(), &moved], None),
            ("/usr/bin/touch", vec![sibling.as_str()], None),
            ("/bin/ln", vec![answer_file.as_str(), &link], None),
        ] {
            assert!(
                run(program, &args, input).is_err(),
                "the replica ran {program} {args:?}"
            );
        }
        assert_eq!(fs::read(&file)?, bytes);
        assert_eq!(fs::metadata(&file)?.permissions().mode() & 0o777, 0o400);
        let listing = fs::read_dir(&answer.0)?
            .map(|entry| entry.map(|entry| entry.file_name()))
            .collect::<std::io::Result<Vec<_>>>()?;
        assert_eq!(listing, ["destination.json"]);
        Ok(())
    }

    #[test]
    fn settings_inspect_repository_without_command_overrides() {
        let temp = Temp::new(Path::new("/private/tmp"), "chip-settings-").unwrap();
        let git = Command::new("/usr/bin/xcrun")
            .args(["--find", "git"])
            .output()
            .unwrap();
        assert!(git.status.success());
        let git = PathBuf::from(trim_text(&git.stdout).unwrap());
        let read_profile = profile(
            &[&temp.0, git.parent().unwrap()],
            &[],
            &[literal(&git).unwrap()],
        )
        .unwrap();
        let cancelled = AtomicBool::new(false);
        let config = env(&git, &temp.0, &temp.0, None).unwrap();
        let writer = Runner {
            env: &config,
            sandbox: None,
            cancelled: &cancelled,
        };
        writer
            .git(&temp.0, &git, &["init", "--quiet", "--template="], None)
            .unwrap();
        writer
            .run(
                &temp.0,
                &git,
                &["config", "core.hooksPath", "child-hooks"],
                None,
                &[0],
            )
            .unwrap();
        let read = Runner {
            sandbox: Some(&read_profile),
            ..writer
        };
        assert_eq!(
            read_settings(&read, &temp.0, &git).unwrap().values["core.hookspath"],
            "child-hooks"
        );
        writer
            .run(
                &temp.0,
                &git,
                &["config", "core.fsmonitor", "untrusted-hook"],
                None,
                &[0],
            )
            .unwrap();
        assert!(
            read_settings(&read, &temp.0, &git)
                .err()
                .unwrap()
                .to_string()
                .ends_with("core.fsmonitor")
        );
    }
}
