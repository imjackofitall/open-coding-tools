use super::*;

fn invoke(root: &Path, args: &[&str]) -> Vec<u8> {
    let output = fixture_git(root, args);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

fn fixture_git(root: &Path, args: &[&str]) -> std::process::Output {
    Command::new("/usr/bin/git")
        .current_dir(root)
        .env_clear()
        .envs([
            ("PATH", "/usr/bin:/bin"),
            ("HOME", "/private/var/empty"),
            ("GIT_CONFIG_GLOBAL", "/dev/null"),
            ("GIT_CONFIG_NOSYSTEM", "1"),
            ("GIT_ALLOW_PROTOCOL", "file"),
        ])
        .args(["-c", "core.hooksPath=/dev/null"])
        .args(args)
        .output()
        .unwrap()
}

#[test]
fn exact_checked_bundle_never_touches_the_live_checkout() {
    let fixture = TempDir::new(Path::new("/private/tmp"), "chipolata-native-proof-").unwrap();
    let workspace = fixture.0.join("project");
    let home = fixture.0.join("home");
    make_private(&workspace).unwrap();
    make_private(&home).unwrap();
    invoke(&workspace, &["init", "-q", "--template="]);
    fs::write(workspace.join(".gitattributes"), b"script.sh text eol=lf\n").unwrap();
    fs::write(workspace.join("note.txt"), b"old note\n").unwrap();
    fs::write(workspace.join("script.sh"), b"old\r\n").unwrap();
    invoke(&workspace, &["add", ".gitattributes", "note.txt"]);
    let blob = invoke(
        &workspace,
        &["hash-object", "-w", "--no-filters", "script.sh"],
    );
    let index_info = format!(
        "100755,{},script.sh",
        String::from_utf8(blob).unwrap().trim()
    );
    invoke(
        &workspace,
        &["update-index", "--add", "--cacheinfo", &index_info],
    );
    invoke(
        &workspace,
        &[
            "-c",
            "user.name=Chipolata Test",
            "-c",
            "user.email=chipolata@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "Base",
        ],
    );
    let scopes = ["note.txt".into(), "script.sh".into()];
    let cancelled = std::sync::atomic::AtomicBool::new(false);
    let candidate = Candidate::open(&workspace, &scopes, &cancelled).unwrap();
    let base = candidate.base().to_owned();
    fs::write(workspace.join("note.txt"), b"local changes must survive\n").unwrap();
    invoke(&workspace, &["add", "note.txt"]);
    let original_index = fs::read(workspace.join(".git/index")).unwrap();
    let original_refs = invoke(&workspace, &["for-each-ref"]);
    let store = ReviewStore::open(&home).unwrap();
    let store_path = home.join(".chipolata-reviews");
    make_private(&store_path).unwrap();
    assert!(
        Command::new("/bin/chmod")
            .arg("+a")
            .arg("everyone allow list")
            .arg(&store_path)
            .status()
            .unwrap()
            .success()
    );
    assert!(
        candidate
            .check_store(&store)
            .unwrap_err()
            .to_string()
            .contains("ACL")
    );
    assert!(
        Command::new("/bin/chmod")
            .arg("-N")
            .arg(&store_path)
            .status()
            .unwrap()
            .success()
    );
    candidate.check_store(&store).unwrap();
    let edits = [
        PreparedEdit {
            path: "note.txt".into(),
            before: b"old note\n".to_vec(),
            after: b"reviewed note\n".to_vec(),
        },
        PreparedEdit {
            path: "script.sh".into(),
            before: b"old\r\n".to_vec(),
            after: b"reviewed\r\n".to_vec(),
        },
    ];
    let checks = BTreeMap::from([("contents".into(), "authorised check".into())]);
    let review = candidate
        .seal(&store, &edits, &checks, &cancelled, |cwd, command| {
            assert_eq!(command, "authorised check");
            assert_eq!(fs::read(cwd.join("note.txt"))?, b"reviewed note\n");
            assert_eq!(fs::read(cwd.join("script.sh"))?, b"reviewed\r\n");
            assert_ne!(
                fs::metadata(cwd.join("script.sh"))?.permissions().mode() & 0o111,
                0
            );
            Ok(CheckOutput {
                status: Some(0),
                failure: None,
                stdout: b"verified exact candidate\n".to_vec(),
                stderr: Vec::new(),
            })
        })
        .unwrap();
    assert!(store.publish(&review.id, None).is_err());
    assert!(
        store
            .publish(&review.id, Some("not the reviewed digest"))
            .is_err()
    );
    let path = home
        .join(".chipolata-reviews")
        .join(format!("{}.bundle", review.id));
    symlink(workspace.join("note.txt"), &path).unwrap();
    assert!(
        store
            .publish(&review.id, review.record_hash.as_deref())
            .is_err()
    );
    assert_eq!(fs::read_link(&path).unwrap(), workspace.join("note.txt"));
    fs::remove_file(&path).unwrap();
    let first = store
        .publish(&review.id, review.record_hash.as_deref())
        .unwrap();
    let reopened = ReviewStore::open(&home).unwrap();
    let retry = reopened.publish(&review.id, None).unwrap();
    assert_eq!(retry.path, first.path);
    assert_eq!(retry.commit, first.commit);
    assert_eq!(first.path, path);
    assert_eq!(first.checks[0].status, Some(0));
    assert_eq!(
        reopened
            .inspect(&review.id)
            .unwrap()
            .log("contents", "stdout", 1, 1)
            .unwrap()
            .lines,
        ["verified exact candidate"]
    );
    let import = fixture.0.join("import");
    make_private(&import).unwrap();
    invoke(&import, &["init", "-q", "--bare", "--template="]);
    assert!(
        !fixture_git(&import, &["bundle", "verify", first.path.to_str().unwrap()])
            .status
            .success()
    );
    invoke(
        &import,
        &["fetch", "-q", workspace.to_str().unwrap(), &base],
    );
    invoke(
        &import,
        &[
            "fetch",
            "-q",
            first.path.to_str().unwrap(),
            "refs/heads/review",
        ],
    );
    assert_eq!(
        invoke(&import, &["rev-parse", "FETCH_HEAD^"]),
        format!("{base}\n").into_bytes()
    );
    assert_eq!(
        invoke(&import, &["show", "FETCH_HEAD:script.sh"]),
        b"reviewed\r\n"
    );
    assert_eq!(
        invoke(&import, &["show", "FETCH_HEAD:note.txt"]),
        b"reviewed note\n"
    );
    assert!(invoke(&import, &["ls-tree", "FETCH_HEAD", "script.sh"]).starts_with(b"100755 blob "));
    assert_eq!(
        fs::read(workspace.join(".git/index")).unwrap(),
        original_index
    );
    assert_eq!(invoke(&workspace, &["for-each-ref"]), original_refs);
    assert_eq!(
        fs::read(workspace.join("note.txt")).unwrap(),
        b"local changes must survive\n"
    );
    assert_eq!(fs::read(workspace.join("script.sh")).unwrap(), b"old\r\n");
}

#[test]
fn retry_completes_interrupted_consent_without_regenerating() {
    let fixture = TempDir::new(Path::new("/private/tmp"), "chipolata-native-consent-").unwrap();
    let workspace = fixture.0.join("project");
    let home = fixture.0.join("home");
    make_private(&workspace).unwrap();
    make_private(&home).unwrap();
    invoke(&workspace, &["init", "-q", "--template="]);
    fs::write(workspace.join("note.txt"), b"old\n").unwrap();
    invoke(&workspace, &["add", "note.txt"]);
    invoke(
        &workspace,
        &[
            "-c",
            "user.name=Chipolata Test",
            "-c",
            "user.email=chipolata@example.invalid",
            "commit",
            "-qm",
            "Base",
        ],
    );
    let cancelled = std::sync::atomic::AtomicBool::new(false);
    let candidate = Candidate::open(&workspace, &["note.txt".into()], &cancelled).unwrap();
    let store = ReviewStore::open(&home).unwrap();
    let review = candidate
        .seal(
            &store,
            &[PreparedEdit {
                path: "note.txt".into(),
                before: b"old\n".to_vec(),
                after: b"new\n".to_vec(),
            }],
            &BTreeMap::new(),
            &cancelled,
            |_, _| panic!("no checks were authorised"),
        )
        .unwrap();
    let evidence = home.join(".chipolata-reviews").join(&review.id);
    fs::hard_link(evidence.join("review.json"), evidence.join("consent")).unwrap();
    fs::rename(&workspace, fixture.0.join("project-no-longer-present")).unwrap();
    let reopened = ReviewStore::open(&home).unwrap();
    let result = reopened.publish(&review.id, None).unwrap();
    assert_eq!(
        fs::read(result.path).unwrap(),
        fs::read(evidence.join("candidate.bundle")).unwrap()
    );
}
