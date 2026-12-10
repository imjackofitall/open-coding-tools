mod app;
mod args;
mod chef;
mod claims;
mod host;
mod keychain;
mod language_styles;
mod managed;
mod poll;
mod proposal;
mod provider;
mod tools;
mod trusted_path;
mod ui;
mod work;

use std::{
    collections::BTreeMap,
    ffi::CString,
    io::{self, IsTerminal, Read},
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
    process::ExitCode,
};

pub type Result<T, E = Box<dyn std::error::Error + Send + Sync>> = std::result::Result<T, E>;

fn home_dir() -> Result<PathBuf> {
    let value = std::env::var_os("HOME").ok_or("HOME is not set")?;
    let path = PathBuf::from(value);
    if !path.is_absolute() || !path.is_dir() {
        return Err("HOME must name an existing absolute directory".into());
    }
    Ok(path)
}
fn bytes_from_stdin(max: usize) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    io::stdin().take((max + 1) as u64).read_to_end(&mut data)?;
    if data.len() > max {
        return Err("The private handoff exceeds the input limit".into());
    }
    Ok(data)
}
fn local_libexec() -> Result<PathBuf> {
    let exe = std::env::current_exe()?.canonicalize()?;
    let prefix = exe
        .parent()
        .and_then(Path::parent)
        .ok_or("Missing private installation directory")?;
    Ok(prefix.join("libexec"))
}
fn tty(output_only: bool) -> Result<()> {
    if !io::stdout().is_terminal()
        || !output_only && !io::stdin().is_terminal()
        || ui::ghostty_host().is_err()
    {
        return Err("Chipolata needs an interactive colour terminal. Open it in Ghostty or a jstack canvas pane.".into());
    }
    Ok(())
}
fn display_path(path: &Path, home: &Path) -> String {
    if let Ok(suffix) = path.strip_prefix(home) {
        if suffix.as_os_str().is_empty() {
            "~".into()
        } else {
            format!("~/{}", suffix.display())
        }
    } else {
        path.display().to_string()
    }
}
fn activate_install(values: &[String]) -> Result<i32> {
    if values.len() != 3 {
        return Err("Invalid installer activation request".into());
    }
    let source = Path::new(&values[0]);
    let destination = Path::new(&values[1]);
    let parent = destination.parent().ok_or("Invalid installation prefix")?;
    if !source.is_absolute()
        || !destination.is_absolute()
        || source.file_name().is_none_or(|x| x != "install")
        || source.parent().and_then(Path::parent) != Some(parent)
        || !source
            .parent()
            .and_then(Path::file_name)
            .is_some_and(|x| x.as_encoded_bytes().starts_with(b".chipolata-stage."))
    {
        return Err("Invalid installation staging path".into());
    }
    let flags = match values[2].as_str() {
        "true" => 2,
        "false" => 4,
        _ => return Err("Invalid installation activation mode".into()),
    };
    managed::verify_staged_install(source)?;
    let source = CString::new(source.as_os_str().as_bytes())?;
    let destination = CString::new(destination.as_os_str().as_bytes())?;
    // The trusted installer built and checked the stage on this same volume.
    if unsafe { libc::renamex_np(source.as_ptr(), destination.as_ptr(), flags) } != 0 {
        return Err(io::Error::last_os_error().into());
    }
    Ok(0)
}

fn run(argv: Vec<String>) -> Result<i32> {
    match argv.as_slice() {
        [role] if role == "--native-file-worker" => return Ok(host::file_worker()),
        [role] if role == "--managed-idle" => {
            tty(true)?;
            let view = serde_json::from_slice(&bytes_from_stdin(256 * 1024)?)?;
            return app::idle(view);
        }
        [role] if role == "--managed-cook" => {
            tty(true)?;
            let home = home_dir()?;
            let (open, grant, access, workspace, card, task, model, scope, timeout) =
                match managed::Managed::load()? {
                    managed::Cook::Write(m) => {
                        let fields = (m.workspace.clone(), m.card.clone(), m.task.clone());
                        let (model, scope, timeout) = (m.model.clone(), m.scope.clone(), m.timeout);
                        let open = work::Open::Managed(m);
                        (
                            open,
                            tools::Grant::Managed,
                            "Scoped",
                            fields.0,
                            fields.1,
                            fields.2,
                            model,
                            scope,
                            timeout,
                        )
                    }
                    managed::Cook::Review(r) => {
                        let fields = (r.workspace.clone(), r.card.clone(), r.task.clone());
                        let (model, timeout) = (r.model.clone(), r.timeout);
                        let open = work::Open::Review(Box::new(r));
                        (
                            open,
                            tools::Grant::Review,
                            "Review",
                            fields.0,
                            fields.1,
                            fields.2,
                            model,
                            Vec::new(),
                            timeout,
                        )
                    }
                };
            let screen = ui::Config {
                path: display_path(&workspace, &home),
                access: access.into(),
                saved_sign_in: provider::has_saved_subscription(&home),
                card: Some(card),
                kitchen: None,
            };
            return app::run(app::Start {
                open,
                screen,
                grant,
                workspace: Some(workspace),
                home,
                libexec: local_libexec()?,
                task: Some(task),
                model: Some(model),
                scope,
                checks: BTreeMap::new(),
                timeout: Some(timeout),
            });
        }
        [role, values @ ..] if role == "--activate-install" => return activate_install(values),
        // jstack's trust boundary check: print the profile a check run in ROOT gets, writing only SCRATCH.
        [role, root, scratch] if role == "--managed-profile" => {
            print!(
                "{}",
                host::check_profile(Path::new(root), Path::new(scratch))?
            );
            return Ok(0);
        }
        [role, rest @ ..] if role == "--executive-chef" => return executive_chef(rest),
        _ => (),
    }
    let options = args::parse(argv)?;
    if options.help {
        println!("{}\n\n{}", args::HELP, args::command_help());
        return Ok(0);
    }
    if options.version {
        println!("chipolata {}", env!("CARGO_PKG_VERSION"));
        return Ok(0);
    }
    let home = home_dir()?;
    let saved_sign_in = provider::has_saved_subscription(&home);
    if let Some(id) = options.resume {
        tty(false)?;
        return app::run(app::Start {
            open: work::Open::Resume {
                home: home.clone(),
                id,
            },
            home,
            libexec: local_libexec()?,
            grant: tools::Grant::Read,
            workspace: None,
            screen: ui::Config {
                path: "Saved review".into(),
                access: "Review".into(),
                saved_sign_in,
                card: None,
                kitchen: None,
            },
            task: None,
            model: None,
            scope: Vec::new(),
            checks: BTreeMap::new(),
            timeout: None,
        });
    }
    let path = options
        .workspace
        .unwrap_or(std::env::current_dir()?)
        .canonicalize()?;
    if !path.is_dir() {
        return Err("The workspace must be a directory".into());
    }
    let scope = host::proposal_scope(&options.scope)?;
    if options.validate {
        let scope_text =
            |v: &str| serde_json::to_string(v).expect("serialising strings is infallible");
        println!("Configuration valid. Path syntax only; no session started or checks run.");
        println!("Workspace: {}", scope_text(&path.to_string_lossy()));
        println!(
            "Access: {}",
            if scope.is_empty() {
                "read-only"
            } else {
                "proposal-only"
            }
        );
        if !scope.is_empty() {
            println!(
                "Allowed proposal paths: {}",
                scope
                    .iter()
                    .map(|item| scope_text(item))
                    .collect::<Vec<_>>()
                    .join(", ")
            );
        }
        println!(
            "Checks: {}",
            if options.checks.is_empty() {
                "none".into()
            } else {
                options
                    .checks
                    .keys()
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(", ")
            }
        );
        return Ok(0);
    }
    tty(false)?;
    let screen = ui::Config {
        path: display_path(&path, &home),
        access: if scope.is_empty() {
            "Read-only".into()
        } else {
            "Proposal scope".into()
        },
        saved_sign_in,
        card: None,
        kitchen: None,
    };
    let grant = if scope.is_empty() {
        tools::Grant::Read
    } else {
        tools::Grant::Proposal
    };
    app::run(app::Start {
        open: work::Open::Workspace {
            root: path.clone(),
            scope: scope.clone(),
            checks: options.checks.clone(),
            home: home.clone(),
        },
        screen,
        grant,
        workspace: Some(path),
        home,
        libexec: local_libexec()?,
        task: options.task,
        model: None,
        scope,
        checks: options.checks,
        timeout: None,
    })
}
fn main() -> ExitCode {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let managed = argv
        .first()
        .is_some_and(|role| role == "--managed-cook" || role == "--managed-idle");
    match run(argv) {
        Ok(code) => ExitCode::from(code as u8),
        Err(err) => {
            let text: String = err
                .to_string()
                .chars()
                .filter(|c| !c.is_control())
                .collect();
            if managed {
                eprintln!(
                    "Cook blocked: {text}\nNext: Review the station or ask jstack for a current assignment."
                );
            } else {
                eprintln!(
                    "Refused [launch-refused]: {text}\nNext: Check --help and the workspace path."
                );
            }
            ExitCode::from(if managed { 3 } else { 2 })
        }
    }
}

/// Chiperus. Every refusal comes before any pane opens or model connects: it exits 2 with the reason and next step.
fn executive_chef(rest: &[String]) -> Result<i32> {
    let validate = match rest {
        [] => false,
        [flag] if flag == "--validate-config" => true,
        _ => return Err("chipolata --executive-chef takes only --validate-config".into()),
    };
    let refuse = |r: &chef::Refused| {
        eprintln!("Refused [{}]: {}\nNext: {}", r.code, r.reason, r.next);
        Ok(2)
    };
    let root = match chef::root(&std::env::current_dir()?) {
        Ok(root) => root,
        Err(refused) => return refuse(&refused),
    };
    // The installed jstack comes from the system's account record, never $HOME; Chipolata's own state stays in $HOME.
    let account = chef::account_home()?;
    let home = home_dir()?;
    let credentials = keychain::backend();
    let refused = |error: Box<dyn std::error::Error + Send + Sync>| {
        error
            .downcast::<chef::Refused>()
            .map_or_else(Err, |r| refuse(&r))
    };
    if validate {
        let (report, status) = match chef::report(&root, &account, credentials.as_ref()) {
            Ok(found) => found,
            Err(error) => return refused(error),
        };
        print!("{}", chef::describe(&report, status.as_ref()));
        return Ok(if report.problems.is_empty() { 0 } else { 2 });
    }
    // Recover before opening the pane or connecting a model. The first tick reads anything added during startup.
    let session = match chef::open(root, &account, credentials.as_ref())
        .and_then(|kitchen| chef::Session::open(kitchen, &home))
    {
        Ok(session) => session,
        Err(error) => return refused(error),
    };
    tty(false)?;
    let status = session.kitchen_status().clone();
    let screen = ui::Config {
        path: display_path(session.root(), &home),
        access: "Executive chef".into(),
        saved_sign_in: provider::has_saved_subscription(&home),
        card: None,
        kitchen: Some(ui::Kitchen::from(&status)),
    };
    let workspace = Some(session.root().to_owned());
    app::run(app::Start {
        open: work::Open::Chef(Box::new(session)),
        screen,
        grant: tools::Grant::Chef,
        workspace,
        home,
        libexec: local_libexec()?,
        task: None,
        model: None,
        scope: Vec::new(),
        checks: BTreeMap::new(),
        timeout: None,
    })
}
