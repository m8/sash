use super::*;

fn test_rt() -> &'static tokio::runtime::Runtime {
    static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("test tokio runtime")
    })
}

fn block_on<F: std::future::Future>(f: F) -> F::Output {
    test_rt().block_on(f)
}

#[test]
fn branch_list_puts_local_first_and_adds_remote_only_once() {
    let out = " \trefs/heads/feature\n*\trefs/heads/main\n \trefs/remotes/origin/HEAD\n \trefs/remotes/origin/main\n \trefs/remotes/origin/fix/a\n \trefs/remotes/fork/fix/a\n";
    let b = |name: &str, current, remote| RepoBranch { name: name.into(), current, remote };
    assert_eq!(
        parse_branch_refs(out),
        vec![b("feature", false, false), b("main", true, false), b("fix/a", false, true)]
    );
}

#[test]
fn branch_switch_rejects_flags() {
    assert!(validate_rev("--orphan").is_err());
    assert!(validate_rev("a b").is_err());
    assert!(validate_rev("fix/a").is_ok());
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sash-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::canonicalize(&dir).unwrap()
}

#[test]
fn temp_dir_is_new_and_empty() {
    let a = create_temp_dir(None).unwrap();
    let b = create_temp_dir(None).unwrap();
    assert_ne!(a, b);
    for p in [&a, &b] {
        assert_eq!(std::fs::read_dir(p).unwrap().count(), 0);
        std::fs::remove_dir(p).unwrap();
    }
}

fn git_in(dir: &std::path::Path, args: &[&str]) {
    let ok = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@t"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap()
        .status
        .success();
    assert!(ok, "git {args:?}");
}

#[test]
fn original_and_commit_file_content_is_returned() {
    let dir = scratch("orig");
    git_in(&dir, &["init", "-q"]);
    std::fs::write(dir.join("a.txt"), "one\n").unwrap();
    git_in(&dir, &["add", "-A"]);
    git_in(&dir, &["commit", "-qm", "x"]);
    std::fs::write(dir.join("a.txt"), "two\n").unwrap();
    let cwd = dir.to_string_lossy().into_owned();
    let (orig, at, absent) = block_on(async {
        (
            repo_original_file(cwd.clone(), "a.txt".into(), None).await.unwrap(),
            repo_file_at(cwd.clone(), "HEAD".into(), "a.txt".into(), None).await.unwrap(),
            repo_original_file(cwd, "new.txt".into(), None).await.unwrap(),
        )
    });
    assert_eq!((orig.as_str(), at.as_str(), absent.as_str()), ("one\n", "one\n", ""));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_actions_in_a_subfolder_space_hit_the_listed_file() {
    if !in_test_home("git_actions_in_a_subfolder_space_hit_the_listed_file") { return }
    let dir = scratch("subrepo");
    let sub = dir.join("sub");
    std::fs::create_dir_all(&sub).unwrap();
    git_in(&dir, &["init", "-q"]);
    for f in [dir.join("a.txt"), sub.join("a.txt")] {
        std::fs::write(f, "old\n").unwrap();
    }
    git_in(&dir, &["add", "-A"]);
    git_in(&dir, &["commit", "-qm", "x"]);
    for f in [dir.join("a.txt"), sub.join("a.txt")] {
        std::fs::write(f, "new\n").unwrap();
    }
    let cwd = sub.to_string_lossy().into_owned();
    let root = dir.to_string_lossy().into_owned();
    block_on(async {
        assert_eq!(repo_status(cwd.clone(), None).await.unwrap().root, root);
        assert_eq!(repo_status(root.clone(), None).await.unwrap().root, "");
        assert_eq!(repo_discover(cwd.clone(), None).await.unwrap()[0].path, root);
        repo_discard(cwd.clone(), vec!["a.txt".into()], false, false, None, None).await.unwrap();
        repo_stage(cwd.clone(), Some("sub/a.txt".into()), true, None).await.unwrap();
    });
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "old\n");
    assert_eq!(std::fs::read_to_string(sub.join("a.txt")).unwrap(), "new\n");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn rename_refuses_to_replace_an_existing_file() {
    let dir = scratch("rename");
    std::fs::write(dir.join("x"), "X").unwrap();
    std::fs::write(dir.join("y"), "Y").unwrap();
    let p = |n: &str| dir.join(n).to_string_lossy().into_owned();
    block_on(async {
        assert!(fs_mv(p("x"), p("y"), None).await.unwrap_err().contains("already exists"));
        fs_mv(p("x"), p("z"), None).await.unwrap();
    });
    assert_eq!(std::fs::read_to_string(dir.join("y")).unwrap(), "Y");
    assert_eq!(std::fs::read_to_string(dir.join("z")).unwrap(), "X");
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn user_file_write_keeps_links_and_permissions() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let dir = scratch("write");
    let real = dir.join("real.sh");
    std::fs::write(&real, "old").unwrap();
    std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o750)).unwrap();
    std::os::unix::fs::symlink(&real, dir.join("link")).unwrap();
    write_file(&dir.join("link"), b"new").unwrap();
    assert!(std::fs::symlink_metadata(dir.join("link")).unwrap().file_type().is_symlink());
    assert_eq!(std::fs::read_to_string(&real).unwrap(), "new");
    assert_eq!(std::fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o750);
    std::fs::hard_link(&real, dir.join("hard")).unwrap();
    write_file(&real, b"both").unwrap();
    assert_eq!(std::fs::read_to_string(dir.join("hard")).unwrap(), "both");
    assert_eq!(std::fs::metadata(&real).unwrap().nlink(), 2);
    write_file(&dir.join("fresh"), b"f").unwrap();
    // No temporary files stay behind.
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 4);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn many_folders_are_listed_in_one_command() {
    let dir = scratch("listdirs");
    std::fs::create_dir_all(dir.join("a b/sub")).unwrap();
    std::fs::write(dir.join("a b/OK"), "").unwrap();
    std::fs::create_dir_all(dir.join("empty")).unwrap();
    let p = |n: &str| dir.join(n).to_string_lossy().into_owned();
    let paths = [p("a b"), p("gone"), p("empty")];
    let want = vec![Some(vec!["OK".to_string(), "sub/".to_string()]), None, Some(vec![])];
    let args: Vec<&str> = std::iter::once(ls_flags(false)).chain(paths.iter().map(String::as_str)).collect();
    let out = run_shell_at("/", None, LIST_DIRS_SCRIPT, &args).unwrap();
    assert_eq!(parse_list_dirs(&out, 3), want);
    let local = block_on(list_dirs(paths.to_vec(), 0, None, None)).unwrap();
    assert_eq!(local, want);
    let limited = block_on(list_dirs(paths.to_vec(), 1, None, None)).unwrap();
    assert_eq!(limited, vec![None, None, Some(vec![])]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn newest_first_lists_the_last_changed_file_first() {
    let dir = std::env::temp_dir().join(format!("sash-newest-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    for (name, secs) in [("a", 100), ("b", 300), ("c", 200)] {
        let f = std::fs::File::create(dir.join(name)).unwrap();
        f.set_modified(std::time::UNIX_EPOCH + Duration::from_secs(secs)).unwrap();
    }
    let p = dir.to_string_lossy().into_owned();
    let out = run_shell_at("/", None, LIST_DIRS_SCRIPT, &[ls_flags(true), &p]).unwrap();
    let local = list_local_dir(&p, true).unwrap();
    let by_name = list_local_dir(&p, false).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(local, ["b", "c", "a"]);
    assert_eq!(parse_list_dirs(&out, 1), [Some(local)]);
    assert_eq!(by_name, ["a", "b", "c"]);
}

#[test]
fn hc_installer_comes_from_herdr_over_https() {
    assert!(HC_INSTALL_CMD.starts_with("curl -fsSL https://releases.herdr.dev/"));
    assert!(HC_INSTALL_CMD.ends_with("| sh"));
}

#[test]
fn remote_home_wrapper_expands_tilde() {
    // Regression: "~/x" was expanded to "$HOME/~/x" (the tilde in ${1#~/} was itself expanded).
    let w = remote_home_wrapper(r#"printf %s "$1""#);
    for sh in ["sh", "bash", "dash"] {
        let Ok(out) = std::process::Command::new(sh)
            .args(["-c", &w, "sash", "~/proj/x"])
            .env("HOME", "/h")
            .output()
        else {
            continue; // that shell is not installed
        };
        assert_eq!(String::from_utf8_lossy(&out.stdout), "/h/proj/x", "{sh}");
    }
}

#[test]
fn repo_status_reports_missing_folder() {
    // Regression: a Space whose folder was deleted looked like an unreachable machine.
    let dir = std::env::temp_dir().join(format!("sash-repo-status-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let present = dir.to_string_lossy().into_owned();
    let gone = dir.join("gone").to_string_lossy().into_owned();
    let (a, b) = block_on(async {
        (repo_status(present, None).await.unwrap(), repo_status(gone, None).await.unwrap())
    });
    std::fs::remove_dir_all(&dir).ok();
    assert!(!a.missing);
    assert!(b.missing);
}

#[test]
fn memory_dir_must_be_absolute_without_dotdot_or_flags() {
    assert!(validate_memory_dir("/home/u/.config/agents").is_ok());
    assert!(validate_memory_dir("-rf").is_err());
    assert!(validate_memory_dir("relative/agents").is_err());
    assert!(validate_memory_dir("/home/u/../../etc").is_err());
    assert!(validate_memory_dir("/home/u/a\nb").is_err());
}
use std::time::{Duration, Instant};

/// Runs the test again in a process of its own, with an empty home folder, and returns false here.
/// Such a test may use the trash: it is then a folder inside that home.
fn in_test_home(test: &str) -> bool {
    if std::env::var_os("SASH_TEST_HOME").is_some() {
        return true;
    }
    let home = make_temp_dir("home");
    let out = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", &format!("tests::{test}"), "--nocapture"])
        .envs([("HOME", &home), ("SASH_TEST_HOME", &home), ("XDG_DATA_HOME", &home.join("data"))])
        .output()
        .unwrap();
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    assert!(out.status.success() && text.contains("1 passed"), "{text}");
    let _ = std::fs::remove_dir_all(&home);
    false
}

/// What is in the trash of the test home.
fn trashed() -> Vec<String> {
    let dir = PathBuf::from(std::env::var("XDG_DATA_HOME").unwrap()).join("Trash/files");
    let mut names: Vec<String> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

fn make_temp_dir(prefix: &str) -> PathBuf {
    let seq = NEXT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "sash-test-{prefix}-{}-{seq}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

#[test]
fn validates_flags_revs_and_repo_paths() {
    assert!(validate_non_flag("devbox", "machine").is_ok());
    assert!(validate_non_flag("host:2222", "target").is_ok());
    assert!(validate_non_flag("", "target").is_err());
    assert!(validate_non_flag("-oProxyCommand=id", "target").is_err());
    assert!(validate_non_flag("--evil", "target").is_err());
    assert!(validate_non_flag("bad\nline", "target").is_err());

    assert!(validate_rev("HEAD").is_ok());
    assert!(validate_rev("abc1234").is_ok());
    assert!(validate_rev("main~2").is_ok());
    assert!(validate_rev("-p").is_err());
    assert!(validate_rev("--output=/tmp/x").is_err());
    assert!(validate_rev("HEAD && id").is_err());
    assert!(validate_rev("").is_err());

    assert!(validate_repo_rel_path("src/main.ts").is_ok());
    assert!(validate_repo_rel_path("dir/file with spaces.md").is_ok());
    assert!(validate_repo_rel_path("").is_err());
    assert!(validate_repo_rel_path("/etc/passwd").is_err());
    assert!(validate_repo_rel_path("~/secret").is_err());
    assert!(validate_repo_rel_path("../escape").is_err());
    assert!(validate_repo_rel_path("a/../../escape").is_err());
}

#[test]
fn shell_quotes_dangerous_paths() {
    assert_eq!(shell_quote_path("/tmp/simple_file-1.png"), "/tmp/simple_file-1.png");
    assert_eq!(shell_quote_path("/tmp/a b.png"), "'/tmp/a b.png'");
    assert_eq!(shell_quote_path("/tmp/it's$(id).png"), "'/tmp/it'\\''s$(id).png'");
    assert_eq!(shell_quote_path("/tmp/`whoami`.png"), "'/tmp/`whoami`.png'");
}

#[test]
fn config_path_allowlist_blocks_traversal() {
    assert!(workbench_config_path("state.json").is_ok());
    assert!(workbench_config_path("settings.json").is_ok());
    assert!(workbench_config_path("sash.log").is_ok());
    assert!(workbench_config_path("keys.json").is_ok());
    assert!(workbench_config_path("../.bashrc").is_err());
    assert!(workbench_config_path("other.json").is_err());
}

#[test]
fn run_cmd_stdin_large_payload_never_deadlocks() {
    // 256 KiB exceeds Linux's 64 KiB pipe buffer; single-threaded write+wait would deadlock.
    let payload = vec![b'A'; 256 * 1024];
    let out = run_cmd_stdin("cat", &[], &payload).expect("cat large stdin");
    assert_eq!(out.len(), payload.len());
    assert!(out.as_bytes() == payload.as_slice());
}

#[test]
fn atomic_write_concurrent_leaves_no_tmp_files_or_corruption() {
    let dir = make_temp_dir("atomic");
    let target = dir.join("state.json");

    std::thread::scope(|s| {
        for i in 0..16 {
            let p = target.clone();
            s.spawn(move || {
                for j in 0..20 {
                    let body = format!("{{\"thread\":{i},\"iter\":{j},\"pad\":\"{}\"}}", "x".repeat(512));
                    atomic_write_file(&p, body.as_bytes()).expect("atomic write");
                }
            });
        }
    });

    // Final file must be complete valid JSON
    let raw = std::fs::read_to_string(&target).expect("read final state");
    let parsed: Value = serde_json::from_str(&raw).expect("valid JSON");
    assert!(parsed.get("thread").is_some());

    // Zero leftover .tmp files
    let entries: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(entries, vec!["state.json".to_string()]);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pty_reap_kills_and_reaps_child_without_zombie() {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .expect("openpty");

    let mut cmd = CommandBuilder::new("sleep");
    cmd.arg("30");
    let child = pair.slave.spawn_command(cmd).expect("spawn sleep");
    let pid = child.process_id();
    drop(pair.slave);

    let writer = pair.master.take_writer().expect("take writer");
    let gen = NEXT_PTY_GEN.fetch_add(1, Ordering::Relaxed);
    let sess = PtySession {
        gen,
        backend: PtyBackend::LocalPty {
            master: Arc::new(Mutex::new(pair.master)),
            writer: Arc::new(Mutex::new(writer)),
            child: Arc::new(Mutex::new(child)),
        },
    };

    // Reap the session and verify the process disappears completely (not lingering or <defunct>)
    reap_pty_session(sess);

    #[cfg(target_os = "linux")]
    if let Some(pid) = pid {
        let proc_stat = PathBuf::from(format!("/proc/{pid}/stat"));
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut reaped = false;
        while Instant::now() < deadline {
            if !proc_stat.exists() {
                reaped = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(
            reaped,
            "child pid {pid} was not killed and reaped (possible zombie leak)"
        );
    }
}

#[test]
fn pty_generation_guard_protects_reopened_session() {
    let map: Arc<Mutex<HashMap<String, u64>>> = Arc::new(Mutex::new(HashMap::new()));
    let old_gen = NEXT_PTY_GEN.fetch_add(1, Ordering::Relaxed);
    let new_gen = NEXT_PTY_GEN.fetch_add(1, Ordering::Relaxed);

    map.lock().unwrap().insert("pane-1".into(), new_gen);

    // Simulated stale reader exit check from old_gen must NOT remove new_gen
    {
        let mut m = map.lock().unwrap();
        if m.get("pane-1").copied() == Some(old_gen) {
            m.remove("pane-1");
        }
    }
    assert_eq!(map.lock().unwrap().get("pane-1").copied(), Some(new_gen));
}

#[test]
fn file_crud_and_delete_protection() {
    let dir = make_temp_dir("files");

    block_on(async {
        // Refuses root, home and empty. Only the check runs here, never the delete itself.
        let home = std::env::var("HOME").unwrap();
        for p in ["/", "///", "~", "~/", "", "relative", "/home/..", home.as_str()] {
            assert!(rm_target(p, std::path::Path::new(&home)).is_err(), "{p}");
        }

        // Handles tricky filenames (leading dash, spaces, quotes)
        let tricky = dir.join("-tricky 'name'.txt");
        let renamed = dir.join("renamed file.txt");
        fs_touch(tricky.to_string_lossy().into_owned(), None)
            .await
            .expect("create tricky file");
        assert!(tricky.is_file());

        fs_mv(
            tricky.to_string_lossy().into_owned(),
            renamed.to_string_lossy().into_owned(),
            None,
        )
        .await
        .expect("rename tricky file");
        assert!(!tricky.exists());
        assert!(renamed.is_file());

        fs_rm(renamed.to_string_lossy().into_owned(), Some(true), None)
            .await
            .expect("delete renamed file");
        assert!(!renamed.exists());

        // file_download: file + collision-free "(1)" suffix + root rejection
        let src_file = dir.join("report.pdf");
        let dl_dir = dir.join("downloads");
        std::fs::write(&src_file, b"%PDF-1.4 sample").unwrap();
        let first = file_download(
            src_file.to_string_lossy().into_owned(),
            None,
            Some(dl_dir.to_string_lossy().into_owned()),
        )
        .await
        .expect("first download");
        assert!(first.ends_with("report.pdf"), "first: {first}");
        assert_eq!(std::fs::read(&first).unwrap(), b"%PDF-1.4 sample");

        let second = file_download(
            src_file.to_string_lossy().into_owned(),
            None,
            Some(dl_dir.to_string_lossy().into_owned()),
        )
        .await
        .expect("collision-free second download");
        assert!(second.ends_with("report (1).pdf"), "second: {second}");

        let bad_dl =
            file_download("/".into(), None, Some(dl_dir.to_string_lossy().into_owned())).await;
        assert!(bad_dl.is_err(), "root path download must be rejected");
    });

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn repo_commit_lines_commits_only_the_selected_change() {
    let dir = make_temp_dir("commit_lines");
    let sub = dir.join("docs");
    std::fs::create_dir_all(&sub).unwrap();
    let cwd = sub.to_string_lossy().into_owned();
    run_shell_at(
        &cwd,
        None,
        r#"
cd -- "$1" || exit 1
git init -q ..
git config user.email "test@sash.local"
git config user.name "Sash Test"
printf '1\n2\n3\n4\n5\n6\n7\n8\n' > p.tex
git add p.tex && git commit -q -m first
printf '1\nTWO\n3\n4\n5\n6\nSEVEN\n8\n' > p.tex
"#,
        &[],
    )
    .expect("init");
    block_on(async {
        let no = repo_commit_lines(cwd.clone(), "p.tex".into(), 4, 5, "m".into(), false, None).await;
        assert!(no.unwrap_err().contains("No change on these lines"));
        assert!(repo_commit_lines(cwd.clone(), "../x".into(), 1, 2, "m".into(), false, None).await.is_err());
        let out = repo_commit_lines(cwd.clone(), "p.tex".into(), 6, 7, "seven".into(), false, None)
            .await
            .expect("commit lines");
        assert!(out.starts_with("Committed "));
    });
    let show = |script: &str| run_shell_at(&cwd, None, script, &[]).unwrap();
    // The commit holds line 7 only; line 2 is still an uncommitted change of the same file.
    assert_eq!(show(r#"cd -- "$1" && git show HEAD:docs/p.tex | tr '\n' ' '"#).trim(), "1 2 3 4 5 6 SEVEN 8");
    assert_eq!(show(r#"cd -- "$1" && tr '\n' ' ' < p.tex"#).trim(), "1 TWO 3 4 5 6 SEVEN 8");
    assert!(show(r#"cd -- "$1" && git status --porcelain"#).contains(" M docs/p.tex"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn git_repo_handles_quoted_paths_root_commit_and_safe_discard() {
    if !in_test_home("git_repo_handles_quoted_paths_root_commit_and_safe_discard") { return }
    let dir = make_temp_dir("git");
    let cwd = dir.to_string_lossy().into_owned();

    // Init repo with a file containing spaces + non-ASCII
    run_shell_at(
        &cwd,
        None,
        r#"
cd -- "$1" || exit 1
git init -q
git config user.email "test@sash.local"
git config user.name "Sash Test"
printf 'hello\n' > 'café notes.txt'
git add -- 'café notes.txt'
git commit -q -m 'initial root commit'
printf 'untracked\n' > 'temp file.txt'
"#,
        &[],
    )
    .expect("init git repo");

    block_on(async {
        // 1. repo_status must return unquoted filename for untracked file
        let st = repo_status(cwd.clone(), None).await.expect("repo_status");
        assert!(!st.is_jj);
        assert!(
            st.files.iter().any(|f| f.path == "temp file.txt" && f.status == "U"),
            "expected unquoted untracked path in {:?}",
            st.files.iter().map(|f| (&f.status, &f.path)).collect::<Vec<_>>()
        );

        // 2. repo_commit_files on the ROOT commit must list the initial file (--root)
        let log = repo_log(cwd.clone(), 5, None).await.expect("repo_log");
        assert_eq!(log.len(), 1);
        let root_files = repo_commit_files(cwd.clone(), log[0].id.clone(), None)
            .await
            .expect("repo_commit_files on root");
        assert!(
            root_files.iter().any(|f| f.path == "café notes.txt"),
            "root commit files missing café notes.txt: {:?}",
            root_files.iter().map(|f| &f.path).collect::<Vec<_>>()
        );

        // 3. repo_discard rejects path traversal
        assert!(
            repo_discard(cwd.clone(), vec!["../escape".into()], true, false, None, None)
                .await
                .is_err()
        );

        // 4. repo_discard cleans untracked file safely via git clean
        repo_discard(cwd.clone(), vec!["temp file.txt".into()], true, false, None, None)
            .await
            .expect("discard untracked");
        assert!(!dir.join("temp file.txt").exists());
        assert!(dir.join("café notes.txt").exists());
    });

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn repo_status_lists_ignored_paths_relative_to_the_folder() {
    let dir = make_temp_dir("ignored");
    let cwd = dir.to_string_lossy().into_owned();
    run_shell_at(
        &cwd,
        None,
        r#"
cd -- "$1" || exit 1
git init -q
printf 'build/\n*.log\n' > .gitignore
mkdir -p build/deep src
printf 'x\n' > build/deep/out.o
printf 'x\n' > src/a.log
printf 'x\n' > src/main.c
"#,
        &[],
    )
    .expect("setup");
    let (top, sub) = block_on(async {
        (
            repo_status(cwd.clone(), None).await.expect("repo_status"),
            repo_status(format!("{cwd}/src"), None).await.expect("repo_status in src"),
        )
    });
    assert!(top.ignored.contains(&"build/".to_string()), "{:?}", top.ignored);
    assert!(top.ignored.contains(&"src/a.log".to_string()), "{:?}", top.ignored);
    assert!(!top.ignored.iter().any(|p| p.contains("main.c") || p.contains("out.o")), "{:?}", top.ignored);
    assert_eq!(sub.ignored, vec!["a.log".to_string()]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn file_delete_refuses_dot_paths() {
    // Only paths inside the temporary folder: a failing guard must not reach anything else.
    let dir = make_temp_dir("deldot");
    let inner = dir.join("inner");
    std::fs::create_dir_all(inner.join("sub")).unwrap();
    std::fs::write(inner.join("keep.txt"), "x").unwrap();
    let base = inner.to_string_lossy().into_owned();
    block_on(async {
        for p in [format!("{base}/."), format!("{base}/sub/..")] {
            assert!(fs_rm(p.clone(), Some(true), None).await.is_err(), "{p} was accepted");
        }
    });
    assert!(inner.join("keep.txt").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn automatic_git_status_does_not_run_a_command_from_the_repo_config() {
    let dir = make_temp_dir("fsmonitor");
    let cwd = dir.to_string_lossy().into_owned();
    run_shell_at(
        &cwd,
        None,
        r#"
cd -- "$1" || exit 1
mkdir -p outer/inner && cd outer || exit 1
for d in . inner; do
  git -C "$d" init -q
  printf 'x\n' > "$d/f.txt"
  git -C "$d" config core.fsmonitor "touch '$1/ran'; false"
done
"#,
        &[],
    )
    .expect("setup");
    block_on(async {
        let outer = format!("{cwd}/outer");
        repo_status(outer.clone(), None).await.expect("repo_status");
        repo_discover(cwd.clone(), None).await.expect("repo_discover");
        repo_discover(outer, None).await.expect("repo_discover in the repo");
    });
    assert!(!dir.join("ran").exists(), "the fsmonitor command of the folder ran");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn repo_discover_finds_root_and_nested_repos_and_find_files_skips_git() {
    let dir = make_temp_dir("multirepo");
    let cwd = dir.to_string_lossy().into_owned();

    run_shell_at(
        &cwd,
        None,
        r#"
cd -- "$1" || exit 1
git init -q
git config user.email "t@wb.local"
git config user.name "WB"
printf 'root\n' > README.md
git add README.md
git commit -q -m 'root'

mkdir -p code/subrepo docs/paper/src build node_modules/pkg
printf '*.pdf\n*.aux\n*.o\nbuild/\n' > .gitignore
printf 'ignored\n' > node_modules/pkg/index.js
printf 'paper\n' > docs/paper/src/main.tex
printf '%PDF-1.4\n' > docs/paper/p.pdf
printf '%PDF-1.4\n' > build/paper.pdf
printf 'aux\n' > docs/paper/main.aux
printf 'obj\n' > build/main.o

git -C code/subrepo init -q
git -C code/subrepo config user.email "t@wb.local"
git -C code/subrepo config user.name "WB"
printf 'fn main() {}\n' > code/subrepo/main.rs
git -C code/subrepo add main.rs
git -C code/subrepo commit -q -m 'sub init'
printf 'dirty\n' >> code/subrepo/main.rs
"#,
        &[],
    )
    .expect("init nested repos");

    block_on(async {
        let repos = repo_discover(cwd.clone(), None).await.expect("repo_discover");
        let rels: Vec<&str> = repos.iter().map(|r| r.rel.as_str()).collect();
        assert!(rels.contains(&"."), "missing root repo: {rels:?}");
        assert!(
            rels.contains(&"code/subrepo"),
            "missing nested repo code/subrepo: {rels:?}"
        );
        let sub = repos.iter().find(|r| r.rel == "code/subrepo").unwrap();
        assert_eq!(sub.dirty_count, 1);
        assert!(!sub.is_jj);

        let files = find_files(cwd.clone(), None, Some(200))
            .await
            .expect("find_files");
        assert!(files.iter().any(|f| f == "README.md"), "files: {files:?}");
        assert!(
            files.iter().any(|f| f == "docs/paper/src/main.tex"),
            "files: {files:?}"
        );
        assert!(
            files.iter().any(|f| f == "docs/paper/p.pdf"),
            "expected gitignored PDF docs/paper/p.pdf in files: {files:?}"
        );
        assert!(
            files.iter().any(|f| f == "build/paper.pdf"),
            "expected gitignored PDF build/paper.pdf in files: {files:?}"
        );
        assert!(
            !files.iter().any(|f| f.ends_with(".aux") || f.ends_with(".o")),
            "find_files leaked build junk: {files:?}"
        );
        assert!(
            !files.iter().any(|f| f.contains(".git/") || f.contains("node_modules/")),
            "find_files leaked ignored dirs: {files:?}"
        );
    });

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn search_files_finds_all_tokens_beyond_index_cap() {
    let dir = make_temp_dir("searchfiles");
    let root = dir.to_string_lossy().into_owned();
    std::fs::create_dir_all(dir.join("code/cxl_frag/controller/sim")).unwrap();
    std::fs::create_dir_all(dir.join("vendor/linux")).unwrap();
    for i in 0..50 {
        std::fs::write(dir.join(format!("vendor/linux/file_{i}.c")), b"x").unwrap();
    }
    std::fs::write(dir.join("code/cxl_frag/controller/sim/sim.py"), b"x").unwrap();
    std::fs::write(dir.join("code/cxl_frag/controller/main.py"), b"x").unwrap();

    block_on(async {
        let hits = search_files(root.clone(), "Controller/SIM".into(), None, Some(20))
            .await
            .expect("search_files");
        assert_eq!(hits, vec!["code/cxl_frag/controller/sim/sim.py".to_string()]);

        let multi = search_files(root.clone(), "cxl main".into(), None, Some(20))
            .await
            .expect("search_files multi-token");
        assert_eq!(multi, vec!["code/cxl_frag/controller/main.py".to_string()]);

        assert!(search_files(root.clone(), "   ".into(), None, None)
            .await
            .unwrap()
            .is_empty());
    });

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn collect_perf_stats_reports_process_metrics() {
    let stats = collect_perf_stats(3);
    assert_eq!(stats.active_ptys, 3);
    #[cfg(target_os = "linux")]
    {
        assert!(stats.rss_kb > 0, "expected positive process RSS");
        assert!(stats.open_fds > 0, "expected positive open FD count");
        assert!(stats.threads >= 1, "expected >= 1 thread");
    }
}

#[test]
fn pty_coalescer_batches_spinner_chunks_preserves_bytes_and_orders_exit() {
    let (tx, rx) = mpsc::sync_channel::<PtyEmitMsg>(128);
    let frames: Arc<Mutex<Vec<(String, Vec<u8>)>>> = Arc::new(Mutex::new(Vec::new()));
    let events: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let frames_bg = frames.clone();
    let events_bg = events.clone();

    let handle = std::thread::spawn(move || {
        run_pty_coalescer_loop(
            rx,
            || Duration::from_millis(25),
            |id, buf| {
                events_bg.lock().unwrap().push(format!("data:{id}:{}", buf.len()));
                frames_bg.lock().unwrap().push((id, buf));
            },
            |id| {
                events_bg.lock().unwrap().push(format!("exit:{id}"));
            },
        );
    });

    // Simulate 50 rapid small TUI spinner redraws followed by process exit
    let mut expected = Vec::new();
    for i in 0..50u32 {
        let chunk = format!("\rspinner-{i:02}").into_bytes();
        expected.extend_from_slice(&chunk);
        tx.send(PtyEmitMsg::Data {
            id: "pane1".into(),
            bytes: chunk,
        })
        .unwrap();
    }
    tx.send(PtyEmitMsg::Exit { id: "pane1".into() }).unwrap();
    drop(tx);
    handle.join().unwrap();

    let emitted = frames.lock().unwrap();
    // 50 tiny reads must collapse into <= 3 batched frames (typically 1)
    assert!(
        emitted.len() <= 3,
        "expected heavy coalescing, got {} frames",
        emitted.len()
    );
    let combined: Vec<u8> = emitted.iter().flat_map(|(_, b)| b.iter().copied()).collect();
    assert_eq!(combined, expected, "coalescer must preserve exact byte stream");

    let ev = events.lock().unwrap();
    assert_eq!(
        ev.last().map(String::as_str),
        Some("exit:pane1"),
        "exit must arrive strictly after final data batch: {ev:?}"
    );
}

#[test]
fn pty_adaptive_pacing_switches_between_interactive_and_streaming() {
    let now = 10_000u64;
    // Keystroke 20ms ago -> fast 8ms interactive echo
    assert_eq!(pty_coalesce_window(now, now - 20), PTY_COALESCE_INTERACTIVE);
    // No keystroke for 500ms -> 33ms (~30fps) streaming coalesce
    assert_eq!(pty_coalesce_window(now, now - 500), PTY_COALESCE_STREAMING);
    // Zero timestamp -> streaming
    assert_eq!(pty_coalesce_window(now, 0), PTY_COALESCE_STREAMING);
}

#[test]
fn file_upload_copies_files_and_dirs_and_rejects_invalid_paths() {
    let src_root = make_temp_dir("upload-src");
    let dst_root = make_temp_dir("upload-dst");
    let file_a = src_root.join("notes.txt");
    let sub_dir = src_root.join("bundle");
    std::fs::create_dir_all(&sub_dir).unwrap();
    std::fs::write(&file_a, b"hello upload").unwrap();
    std::fs::write(sub_dir.join("kernel.cu"), b"__global__ void k() {}").unwrap();

    block_on(async {
        // Empty list rejected
        assert!(file_upload(vec![], dst_root.to_string_lossy().into_owned(), false, None)
            .await
            .is_err());
        // Nonexistent source rejected
        assert!(file_upload(
            vec![src_root.join("missing.bin").to_string_lossy().into_owned()],
            dst_root.to_string_lossy().into_owned(),
            false,
            None
        )
        .await
        .is_err());

        // Upload file + directory into destination
        let uploaded = file_upload(
            vec![
                file_a.to_string_lossy().into_owned(),
                sub_dir.to_string_lossy().into_owned(),
            ],
            dst_root.to_string_lossy().into_owned(),
            false,
            None,
        )
        .await
        .expect("upload file and dir");
        assert_eq!(uploaded.uploaded.len(), 2);
        assert_eq!(std::fs::read(dst_root.join("notes.txt")).unwrap(), b"hello upload");
        assert_eq!(
            std::fs::read(dst_root.join("bundle/kernel.cu")).unwrap(),
            b"__global__ void k() {}"
        );

        // Copying a folder into itself is rejected
        assert!(file_upload(
            vec![src_root.to_string_lossy().into_owned()],
            sub_dir.to_string_lossy().into_owned(),
            false,
            None
        )
        .await
        .is_err());
    });

    let _ = std::fs::remove_dir_all(&src_root);
    let _ = std::fs::remove_dir_all(&dst_root);
}

#[test]
fn extract_tailscale_auth_url_parses_and_validates() {
    assert_eq!(
        extract_tailscale_auth_url(
            "# To authenticate, visit: https://login.tailscale.com/a/l0123456789abc"
        ).as_deref(),
        Some("https://login.tailscale.com/a/l0123456789abc")
    );
    assert_eq!(
        extract_tailscale_auth_url(
            "Please open https://login.tailscale.com/a/abc123."
        ).as_deref(),
        Some("https://login.tailscale.com/a/abc123")
    );
    assert_eq!(
        extract_tailscale_auth_url("https://evil.example.com/a/123"),
        None
    );
    assert_eq!(
        extract_tailscale_auth_url("http://login.tailscale.com/a/123"),
        None
    );
    assert_eq!(
        extract_tailscale_auth_url("https://login.tailscale.com/"),
        None
    );
}

#[test]
fn parse_ssh_config_handles_hosts_wildcards_and_includes() {
    let dir = make_temp_dir("sshcfg");
    let inc_dir = dir.join("conf.d");
    std::fs::create_dir_all(&inc_dir).unwrap();
    std::fs::write(
        inc_dir.join("work.conf"),
        r#"
Host gpu-box
  HostName 10.0.0.5
  User alice
"#,
    )
    .unwrap();

    let main_cfg = r#"
Include conf.d/*.conf

Host devbox devbox-alias
  HostName devbox.tail.ts.net
  User dev

Host *.internal *
  User root
"#;
    let mut out = Vec::new();
    parse_ssh_config_text(main_cfg, &dir, 0, &mut out);

    assert_eq!(out.len(), 3);
    assert_eq!(
        out[0],
        SshConfigHost {
            alias: "gpu-box".into(),
            hostname: Some("10.0.0.5".into()),
            user: Some("alice".into()),
        }
    );
    assert_eq!(out[1].alias, "devbox");
    assert_eq!(out[1].hostname.as_deref(), Some("devbox.tail.ts.net"));
    assert_eq!(out[1].user.as_deref(), Some("dev"));
    assert_eq!(out[2].alias, "devbox-alias");
    assert_eq!(out[2].hostname.as_deref(), Some("devbox.tail.ts.net"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn repo_worktrees_add_and_remove_works_in_local_repo() {
    if !in_test_home("repo_worktrees_add_and_remove_works_in_local_repo") { return }
    let dir = make_temp_dir("wt");
    let repo_dir = dir.join("repo");
    let wt_dir = dir.join("wt-feat");
    std::fs::create_dir_all(&repo_dir).unwrap();
    let cwd = repo_dir.to_string_lossy().into_owned();

    run_shell_at(
        &cwd,
        None,
        r#"
cd -- "$1" || exit 1
git init -q
git config user.email "t@wb.local"
git config user.name "WB"
printf 'hi\n' > README.md
git add README.md
git commit -q -m 'init'
"#,
        &[],
    )
    .expect("init repo");

    block_on(async {
        let added = repo_worktree_add(
            cwd.clone(),
            "feat/test".into(),
            Some(wt_dir.to_string_lossy().into_owned()),
            true,
            None,
        )
        .await
        .expect("add worktree");
        assert!(wt_dir.join("README.md").exists());

        let list = repo_worktrees(cwd.clone(), None).await.expect("list worktrees");
        assert_eq!(list.len(), 2);
        assert!(list.iter().any(|w| w.branch.as_deref() == Some("feat/test") && !w.is_main));

        std::fs::write(wt_dir.join("dirty.txt"), b"x").unwrap();
        let err = repo_worktree_remove(cwd.clone(), added.clone(), false, None, None)
            .await
            .unwrap_err();
        assert!(err.contains("Would be lost:\n1 uncommitted"), "{err}");

        repo_worktree_remove(cwd.clone(), added, true, None, None)
            .await
            .expect("force remove worktree");
        assert!(!wt_dir.exists());
    });

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn sandbox_names_fit_docker_and_hc() {
    assert_eq!(sandbox_name("/home/dev/atlas"), "box-atlas");
    assert_eq!(sandbox_name("/home/dev/My Project!"), "box-my-project");
    assert_eq!(sandbox_name("/home/dev/日本"), "box-folder");
    let long = sandbox_name(&format!("/home/dev/{}", "a".repeat(80)));
    assert!(long.len() + "-12".len() <= 32 && is_sandbox_name(&long));
    for bad in ["atlas", "box-", "box-a b", "box-a;rm", "--box", "box-A"] {
        assert!(!is_sandbox_name(bad), "{bad}");
    }
}

#[test]
fn sandbox_never_gets_the_home_folder() {
    let home = scratch("box-home");
    let atlas = home.join("atlas");
    let tree = home.join("tree");
    std::fs::create_dir_all(&atlas).unwrap();
    std::fs::create_dir_all(&tree).unwrap();
    std::fs::write(tree.join(".git"), "gitdir: /elsewhere").unwrap();
    let boxes = home.join(".local/share/sash/sandbox/boxes");
    for bad in [std::path::Path::new("/"), home.parent().unwrap(), &home, &home.join(".local"), &boxes, &tree] {
        assert!(check_sandbox_folder(bad, &home).is_err(), "{bad:?}");
    }
    assert!(check_sandbox_folder(&atlas, &home).is_ok());
    std::fs::remove_dir_all(home).unwrap();
}

#[test]
fn sandbox_can_write_only_its_own_folders() {
    let home = scratch("box-args");
    for d in [".ssh", ".cargo/bin", ".config/gh", "atlas"] {
        std::fs::create_dir_all(home.join(d)).unwrap();
    }
    std::fs::write(home.join(".npmrc"), "token").unwrap();
    let args: Vec<String> = sandbox_bwrap_args(&home, "box-atlas", &home.join("atlas"))
        .into_iter()
        .map(|a| a.into_string().unwrap())
        .collect();
    let after = |flag: &str| -> Vec<String> {
        args.windows(3).filter(|w| w[0] == flag).map(|w| w[2].replace(home.to_str().unwrap(), "~")).collect()
    };
    assert_eq!(after("--bind"), ["~", "~/.local/state/herdr-core", "~/.local/state/opencode", "~/atlas"]);
    assert_eq!(after("--ro-bind"), ["/", "~/.cargo/bin"]);
    assert!(args.windows(2).any(|w| w == ["--tmpfs", "/run"]), "the Docker socket is hidden");
    assert!(args.iter().any(|a| a == "--clearenv"));
    std::fs::remove_dir_all(home).unwrap();
}

#[test]
fn sandbox_shares_agent_logins_but_not_their_settings() {
    let home = scratch("box-agents");
    let project = home.join("a.b");
    let slug = project.to_string_lossy().replace(['/', '.'], "-");
    let slug: String = slug.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    for d in [".claude/projects/other", ".claude/skills", ".codex/ipc", "dots", "a.b", ".config/opencode"] {
        std::fs::create_dir_all(home.join(d)).unwrap();
    }
    std::fs::create_dir_all(home.join(".claude/projects").join(&slug)).unwrap();
    std::fs::write(home.join(".claude/settings.json"), "{}").unwrap();
    std::fs::write(home.join("dots/rules.md"), "").unwrap();
    std::fs::write(home.join(".config/opencode/service.json"), "outside password").unwrap();
    std::os::unix::fs::symlink(home.join("dots/rules.md"), home.join(".claude/CLAUDE.md")).unwrap();
    std::fs::write(
        home.join(".claude.json"),
        r#"{"hasCompletedOnboarding":true,"oauthAccount":{"id":1},"projects":{"/secret":{}},"mcpServers":{"x":"key"}}"#,
    )
    .unwrap();
    prepare_sandbox_home(&home).unwrap();
    let own = home.join(".local/share/sash/sandbox/home");
    let seeded: Value = serde_json::from_slice(&std::fs::read(own.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(seeded, serde_json::json!({"hasCompletedOnboarding": true, "oauthAccount": {"id": 1}}));

    let h = home.to_str().unwrap();
    let args: Vec<String> = sandbox_bwrap_args(&home, "box-a", &project)
        .into_iter()
        .map(|a| a.into_string().unwrap().replace(h, "~"))
        .collect();
    let at = |flag: &str, from: &str, to: &str| args.windows(3).position(|w| w == [flag, from, to]);
    let shared = at("--bind", "~/.claude", "~/.claude").unwrap();
    let own_chats = at("--bind", "~/.local/share/sash/sandbox/home/.claude/projects", "~/.claude/projects").unwrap();
    let this_chat = format!("~/.claude/projects/{slug}");
    assert!(shared < own_chats && own_chats < at("--bind", &this_chat, &this_chat).unwrap());
    assert!(at("--bind", "~/.local/share/sash/sandbox/home/.codex/ipc", "~/.codex/ipc").is_some());
    let service = "~/.config/opencode/service.json";
    let own_service = "~/.local/share/sash/sandbox/boxes/box-a/opencode-service.json";
    assert!(at("--ro-bind", own_service, service).unwrap() > at("--ro-bind", "~/.config/opencode", "~/.config/opencode").unwrap());
    for ro in ["~/.claude/settings.json", "~/.claude/skills", "~/dots/rules.md"] {
        assert!(at("--ro-bind", ro, ro).unwrap() > shared, "{ro}");
    }
    std::fs::remove_dir_all(home).unwrap();
}

/// Needs bwrap, a built Sash and a HOME of its own that has hc in `.local/bin`:
/// `HOME=/tmp/x SASH_EXE=.../sash cargo test real_sandbox -- --ignored`
#[test]
#[ignore]
fn real_sandbox_changes_one_folder_only() {
    let home = PathBuf::from(std::env::var("HOME").unwrap());
    let exe = std::env::var("SASH_EXE").unwrap();
    let dir = home.join("Sandbox Check");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("a.txt"), "inside").unwrap();
    std::fs::write(home.join("secret.txt"), "outside").unwrap();
    let path = dir.to_str().unwrap();

    let sb = create_sandbox(path, &exe).unwrap();
    assert_eq!(create_sandbox(path, &exe).unwrap().machine, sb.machine, "the same folder keeps its sandbox");
    let sh = |script: &str| {
        run_cmd(&find_hc(), &["exec", "--on", &sb.machine, "--", "sh", "-c", script, "sh", path].map(String::from))
    };
    let mut outside = Command::new("sleep").arg("4321").spawn().unwrap();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        assert_eq!(sh(r#"cat "$1/a.txt""#).unwrap(), "inside");
        assert!(sh("cat ~/secret.txt").is_err());
        assert!(sh("touch /etc/x || touch /usr/x || touch ~/.local/bin/x").is_err());
        assert!(sh("ls /run/docker.sock").is_err());
        assert!(sh("pgrep -x sleep -a | grep 4321").is_err(), "it sees no outside programs");
        // The wrong command an agent may run some day. "outside" must survive it.
        let _ = sh("rm -rf ~/* ; pkill -x sleep -f 4321; true");
        sh(r#"echo new > "$1/b.txt""#).unwrap();
    }));
    remove_sandbox(&sb.machine, &sb.machine).unwrap();
    assert!(outside.try_wait().unwrap().is_none(), "the outside program still runs");
    outside.kill().unwrap();
    let _ = outside.wait();
    result.unwrap();
    assert_eq!(std::fs::read_to_string(home.join("secret.txt")).unwrap(), "outside");
    assert_eq!(std::fs::read_to_string(dir.join("b.txt")).unwrap(), "new\n");
    assert!(!home.join(".local/share/sash/sandbox/boxes").join(&sb.machine).exists());
}

#[test]
fn an_appimage_gives_started_programs_the_users_own_environment() {
    let dir = "/tmp/.mount_SashAb";
    let vars = [
        ("PATH", "/tmp/.mount_SashAb/usr/bin/:/tmp/.mount_SashAb/bin/:/home/dev/.local/bin:/usr/bin"),
        ("LD_LIBRARY_PATH", "/tmp/.mount_SashAb/usr/lib/:/tmp/.mount_SashAb/lib/"),
        ("PYTHONHOME", "/tmp/.mount_SashAb/usr/"),
        ("XDG_DATA_DIRS", "/tmp/.mount_SashAb/usr/share/:/usr/share:"),
        ("GTK_THEME", "Adwaita:light"),
        ("APPIMAGE", "/home/dev/Sash.AppImage"),
        ("HOME", "/home/dev"),
        ("LANG", "en_US.UTF-8"),
    ];
    let changes = appimage_env_changes(dir, vars.iter().map(|(k, v)| (k.into(), v.into())));
    let got: Vec<(&str, Option<&str>)> =
        changes.iter().map(|(k, v)| (k.to_str().unwrap(), v.as_ref().map(|v| v.to_str().unwrap()))).collect();
    assert_eq!(
        got,
        [
            ("PATH", Some("/home/dev/.local/bin:/usr/bin")),
            ("LD_LIBRARY_PATH", None),
            ("PYTHONHOME", None),
            ("XDG_DATA_DIRS", Some("/usr/share")),
            ("GTK_THEME", None),
            ("APPIMAGE", None),
        ]
    );
}

#[test]
fn another_sash_starts_from_the_appimage_file_and_not_from_its_mount() {
    let var = |k: &str| match k {
        "APPDIR" => Some("/tmp/.mount_SashAb".into()),
        "APPIMAGE" => Some("/home/dev/Sash.AppImage".into()),
        _ => None,
    };
    let (exe, dir) = own_exe("/tmp/.mount_SashAb/usr/bin/sash".into(), var);
    assert_eq!((exe.to_str().unwrap(), dir.as_deref()), ("/home/dev/Sash.AppImage", Some("/tmp/.mount_SashAb")));
    // An installed Sash that another AppImage started, for example its terminal.
    assert_eq!(own_exe("/usr/bin/sash".into(), var), ("/usr/bin/sash".into(), None));
}

#[test]
fn every_program_starts_through_program() {
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    for entry in std::fs::read_dir(src).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if name == "tests.rs" {
            continue;
        }
        let text = std::fs::read_to_string(&path).unwrap();
        let code = text.split("#[cfg(test)]\nmod").next().unwrap();
        let direct = code.matches(" Command::new(").count();
        assert_eq!(direct, usize::from(name == "shell.rs"), "{name}: use program() instead of Command::new");
    }
}

#[test]
fn latex_index_reads_the_whole_paper_from_a_subfolder() {
    let dir = make_temp_dir("latexindex");
    std::fs::create_dir_all(dir.join("paper/my sections")).unwrap();
    std::fs::write(dir.join("paper/main.tex"), "\\label{sec:intro} x \\label{fig:a}\n").unwrap();
    std::fs::write(dir.join("paper/my sections/eval.tex"), "\\label{sec:eval}\n").unwrap();
    std::fs::write(dir.join("paper/a.bib"), "@book{one,\n title={A}}").unwrap(); // no line end
    std::fs::write(dir.join("paper/b.bib"), "@book{two,\n title={B}}\n").unwrap();
    let from = dir.join("paper/my sections").to_string_lossy().into_owned();
    let check = || {
        let got = block_on(latex_index(from.clone(), None)).unwrap();
        let mut labels: Vec<_> = got.labels.iter().map(|(l, f)| format!("{l} {f}")).collect();
        labels.sort();
        (labels, got.bib)
    };
    let (labels, bib) = check(); // no git: the highest folder with LaTeX files
    assert_eq!(labels, ["fig:a main.tex", "sec:eval my sections/eval.tex", "sec:intro main.tex"]);
    assert!(bib.contains("@book{one") && bib.contains("\n@book{two"), "{bib}");
    run_shell_at(&dir.to_string_lossy(), None, "cd -- \"$1\" && git init -q", &[]).unwrap();
    assert_eq!(check().0[0], "fig:a paper/main.tex"); // the repository
    let _ = std::fs::remove_dir_all(&dir);
}

fn git_dir(name: &str, script: &str) -> (PathBuf, String) {
    let dir = make_temp_dir(name);
    let cwd = dir.to_string_lossy().into_owned();
    let start = "cd -- \"$1\" || exit 1\ngit init -q -b main\ngit config user.email t@sash.local\ngit config user.name T\n";
    run_shell_at(&cwd, None, &format!("{start}{script}"), &[]).expect("init");
    (dir, cwd)
}

// Regression: git read "[id].tsx" as a pattern, so discard also deleted and reverted i.tsx and d.tsx.
#[test]
fn discard_and_stage_take_a_name_with_brackets_literally() {
    if !in_test_home("discard_and_stage_take_a_name_with_brackets_literally") { return }
    let (dir, cwd) = git_dir("literal", "echo a > '[id].t'; echo a > i.t; git add .; git commit -qm x; echo b > '[id].t'; echo b > i.t; echo n > '[xy].n'; echo n > x.n; echo n > '*.n'\n");
    let read = |f: &str| std::fs::read_to_string(dir.join(f)).unwrap_or_default();
    block_on(async {
        for (f, new) in [("[id].t", false), ("[xy].n", true), ("*.n", true)] {
            repo_discard(cwd.clone(), vec![f.into()], new, false, None, None).await.unwrap();
        }
        assert_eq!((read("[id].t").as_str(), read("i.t").as_str()), ("a\n", "b\n"));
        assert_eq!((read("[xy].n").as_str(), read("*.n").as_str(), read("x.n").as_str()), ("", "", "n\n"));
        std::fs::write(dir.join("[id].t"), "c\n").unwrap();
        repo_stage(cwd.clone(), Some("[id].t".into()), true, None).await.unwrap();
        let staged = || run_shell_at(&cwd, None, "cd -- \"$1\" && git diff --cached --name-only", &[]).unwrap();
        assert_eq!(staged().trim(), "[id].t");
        repo_stage(cwd.clone(), Some("[id].t".into()), false, None).await.unwrap();
        assert_eq!(staged().trim(), "");
    });
    let _ = std::fs::remove_dir_all(&dir);
}

// Regression: with an earlier change left out, the committed line landed three lines too low.
#[test]
fn commit_lines_after_a_change_that_stays_out() {
    let (dir, cwd) = git_dir("lines2", "seq 12 > f; git add f; git commit -qm x; { echo A; echo B; echo C; seq 10; echo NEW; echo 11; echo 12; } > f\n");
    block_on(repo_commit_lines(cwd.clone(), "f".into(), 14, 14, "m".into(), false, None)).unwrap();
    let got = run_shell_at(&cwd, None, "cd -- \"$1\" && git show HEAD:f | tr '\\n' ' '", &[]).unwrap();
    assert_eq!(got.trim(), "1 2 3 4 5 6 7 8 9 10 NEW 11 12");
    let _ = std::fs::remove_dir_all(&dir);
}

// Regression: a branch or a pull that tracks .env replaced the user's own ignored .env.
#[test]
fn switch_and_pull_keep_an_ignored_file() {
    let (dir, cwd) = git_dir("ignored", "mkdir r && cd r && git init -q -b main && git config user.email t@s && git config user.name T && echo .env > .gitignore && git add . && git commit -qm x && git clone -q . ../c && git switch -qc other && echo theirs > .env && git add -f .env && git commit -qm env && git switch -q main && echo mine > .env && cd ../c && echo mine > .env && cd ../r && mv .env ../keep && git merge -q other && cd .. && git -C c fetch -q\n");
    let c = format!("{cwd}/c");
    let env = || std::fs::read_to_string(dir.join("c/.env")).unwrap();
    block_on(async {
        assert!(repo_sync(c.clone(), "pull".into(), None).await.is_err());
        assert_eq!(env(), "mine\n");
        run_shell_at(&c, None, "cd -- \"$1\" && git branch -q other origin/other", &[]).unwrap();
        assert!(repo_switch(c.clone(), "other".into(), false, None).await.is_err());
        assert_eq!(env(), "mine\n");
        std::fs::remove_file(dir.join("c/.env")).unwrap();
        repo_sync(c.clone(), "pull".into(), None).await.unwrap();
        assert_eq!(env(), "theirs\n");
    });
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn stage_all_refuses_merge_conflicts() {
    let (dir, cwd) = git_dir("conflict", "echo a > f; git add f; git commit -qm x; git switch -qc o; echo o > f; git commit -qam o; git switch -q main; echo m > f; git commit -qam m; git merge -q o || true\n");
    block_on(async {
        assert!(repo_stage(cwd.clone(), None, true, None).await.unwrap_err().contains("merge conflicts"));
        repo_stage(cwd.clone(), Some("f".into()), true, None).await.unwrap(); // the user's own choice
        assert!(repo_commit_lines(cwd.clone(), "f".into(), 1, 9, "m".into(), false, None).await.is_err());
        assert!(dir.join(".git/MERGE_HEAD").exists());
    });
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn worktree_remove_names_ignored_files_and_loose_commits() {
    if !in_test_home("worktree_remove_names_ignored_files_and_loose_commits") { return }
    let (dir, cwd) = git_dir("wtlost", "echo res > .gitignore; git add .; git commit -qm x; git worktree add -q --detach w; cd w; echo 1 > res; git commit -q --allow-empty -m loose\n");
    let w = format!("{cwd}/w");
    block_on(async {
        let err = repo_worktree_remove(cwd.clone(), w.clone(), false, None, None).await.unwrap_err();
        assert!(err.contains("1 ignored") && err.contains("no branch"), "{err}");
        assert!(dir.join("w/res").exists());
        std::fs::remove_file(dir.join("w/res")).unwrap();
        run_shell_at(&w, None, "cd -- \"$1\" && git switch -qc kept", &[]).unwrap();
        repo_worktree_remove(cwd.clone(), w.clone(), false, None, None).await.unwrap(); // nothing is lost: the branch stays
    });
    let _ = std::fs::remove_dir_all(&dir);
}

// Regression: a copy replaced files without a question, and a copy onto a link to itself emptied the file.
#[test]
fn upload_reports_existing_files_and_never_empties_the_source() {
    let dir = make_temp_dir("upexist");
    let (src, dst) = (dir.join("s"), dir.join("d"));
    std::fs::create_dir_all(&src).unwrap();
    std::fs::create_dir_all(&dst).unwrap();
    for f in ["a", "soft", "hard"] {
        std::fs::write(src.join(f), "new").unwrap();
    }
    std::fs::write(dst.join("a"), "old").unwrap();
    std::os::unix::fs::symlink(src.join("soft"), dst.join("soft")).unwrap();
    std::fs::hard_link(src.join("hard"), dst.join("hard")).unwrap();
    let up = |names: &[&str], overwrite: bool| {
        let paths = names.iter().map(|n| src.join(n).to_string_lossy().into_owned()).collect();
        block_on(file_upload(paths, dst.to_string_lossy().into_owned(), overwrite, None))
    };
    let first = up(&["a", "soft", "hard"], false).unwrap();
    assert_eq!((first.uploaded.len(), first.existing), (0, vec!["a".to_string()]));
    assert_eq!(std::fs::read_to_string(dst.join("a")).unwrap(), "old");
    assert_eq!(up(&["a", "soft", "hard"], true).unwrap().uploaded.len(), 3);
    assert_eq!(std::fs::read_to_string(dst.join("a")).unwrap(), "new");
    for f in ["soft", "hard"] {
        assert_eq!(std::fs::read_to_string(src.join(f)).unwrap(), "new", "{f}");
    }
    assert_eq!(std::fs::read_dir(&dst).unwrap().count(), 3); // no .part left
    assert!(up(&["a", "a"], true).is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

// Regression: changing one key in Settings replaced a keys.json with a typing mistake, and all own keys were lost.
#[test]
fn a_broken_json_file_is_kept() {
    let dir = make_temp_dir("badjson");
    let (keys, bad) = (dir.join("keys.json"), dir.join("keys.json.bad"));
    std::fs::write(&keys, "{\"a\": [\"ctrl+x\"]}").unwrap();
    keep_broken_json(&keys);
    assert!(keys.exists() && !bad.exists());
    std::fs::write(&keys, "{\"a\": [\"ctrl+x\"],,}").unwrap();
    keep_broken_json(&keys);
    assert_eq!(std::fs::read_to_string(&bad).unwrap(), "{\"a\": [\"ctrl+x\"],,}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn tmux_conf_is_read_from_the_places_of_tmux() {
    let home = make_temp_dir("tmux-conf");
    assert_eq!(read_tmux_conf(&home, None), None);
    std::fs::create_dir_all(home.join(".config/tmux")).unwrap();
    std::fs::write(home.join(".config/tmux/tmux.conf"), "set -g prefix C-a\n").unwrap();
    assert_eq!(read_tmux_conf(&home, None).as_deref(), Some("set -g prefix C-a\n"));
    // The file in the home folder comes first, also with bytes that are not UTF-8.
    std::fs::write(home.join(".tmux.conf"), b"set -g prefix C-Space # \xff\n").unwrap();
    assert!(read_tmux_conf(&home, None).unwrap().starts_with("set -g prefix C-Space"));
    let _ = std::fs::remove_dir_all(&home);
}

// Regression: only the home folder itself was refused, so Delete on /home would have emptied it.
#[test]
fn delete_refuses_every_folder_above_home() {
    if !in_test_home("delete_refuses_every_folder_above_home") { return }
    // Only the checks run on a folder that holds the home folder; nothing in reach is the user's.
    let home = PathBuf::from(std::env::var("HOME").unwrap());
    let dir = home.join("t");
    std::fs::create_dir_all(dir.join("users/dev/a b")).unwrap();
    std::fs::create_dir_all(dir.join("users/dev2")).unwrap();
    std::os::unix::fs::symlink(dir.join("users"), dir.join("link")).unwrap();
    let dev = dir.join("users/dev");
    for p in ["users/dev", "users", "users/dev2/..", "link/dev"] {
        assert!(rm_target(&dir.join(p).to_string_lossy(), &dev).is_err(), "{p}");
    }
    for p in ["users/dev/a b", "users/dev2", "link"] {
        assert!(rm_target(&dir.join(p).to_string_lossy(), &dev).is_ok(), "{p}");
    }
    // The commands for a machine. The test home itself is the only one it may refuse.
    let text = home.to_string_lossy().into_owned();
    for p in [text.clone(), format!("{text}/t/.."), "~".into(), "x".into()] {
        assert!(rm_by_command(&p, true, None).is_err(), "{p}");
    }
    assert!(dev.exists());
    rm_by_command("~/t/link", true, None).unwrap(); // the link goes, its target stays
    assert!(dev.exists() && dir.join("link").symlink_metadata().is_err());
    rm_by_command("~/t/users/dev/a b", true, None).unwrap();
    assert!(dev.exists() && !dev.join("a b").exists());
}

#[test]
fn fs_rm_moves_to_the_trash_and_only_deletes_when_told() {
    if !in_test_home("fs_rm_moves_to_the_trash_and_only_deletes_when_told") { return }
    let dir = make_temp_dir("trash");
    std::fs::create_dir_all(dir.join("real/sub")).unwrap();
    std::fs::write(dir.join("real/f"), "x").unwrap();
    std::fs::write(dir.join("f"), "outer").unwrap();
    std::os::unix::fs::symlink(dir.join("real/sub"), dir.join("link")).unwrap();
    let p = |n: &str| dir.join(n).to_string_lossy().into_owned();
    block_on(async {
        fs_rm(p("link/../f"), None, None).await.unwrap(); // real/f, as the system reads it, not the outer f
        assert!(dir.join("f").exists() && !dir.join("real/f").exists());
        fs_rm(p("link/"), None, None).await.unwrap(); // the link, not its target
        assert!(dir.join("real/sub").exists() && dir.join("link").symlink_metadata().is_err());
        assert_eq!(trashed(), ["f", "link"]);
        // The commands for a machine, run here: the item is in the trash of that home.
        std::fs::write(dir.join("-a 'b'"), "x").unwrap();
        assert_eq!(rm_by_command(&p("-a 'b'"), false, None).unwrap(), "~/.local/share/Trash/files");
        let there = PathBuf::from(std::env::var("HOME").unwrap()).join(".local/share/Trash/files");
        let name = std::fs::read_dir(&there).unwrap().flatten().next().unwrap().file_name();
        assert!(name.to_string_lossy().starts_with("-a 'b'.") && !dir.join("-a 'b'").exists());
        // Without a usable trash nothing is deleted.
        let trash = PathBuf::from(std::env::var("XDG_DATA_HOME").unwrap()).join("Trash");
        std::fs::remove_dir_all(&trash).unwrap();
        std::fs::write(&trash, "").unwrap();
        std::fs::write(dir.join("keep"), "x").unwrap();
        assert!(fs_rm(p("keep"), None, None).await.unwrap_err().contains(NO_TRASH));
        std::fs::remove_dir_all(there.parent().unwrap()).unwrap();
        std::fs::write(there.parent().unwrap(), "").unwrap();
        assert!(rm_by_command(&p("keep"), false, None).unwrap_err().contains(NO_TRASH));
        assert!(dir.join("keep").exists());
        fs_rm(p("keep"), Some(true), None).await.unwrap();
        assert!(!dir.join("keep").exists());
        assert!(fs_rm("keep".into(), Some(true), None).await.is_err()); // relative to what?
    });
    let _ = std::fs::remove_dir_all(&dir);
}

// Regression: two downloads of one name got the same target, and the one that failed deleted the other.
#[test]
fn a_failed_copy_removes_only_its_own_files() {
    let dir = make_temp_dir("part");
    {
        let (a, b) = (Part::new(&dir).unwrap(), Part::new(&dir).unwrap());
        let (x, y) = (a.write("x", b"1").unwrap(), b.write("x", b"2").unwrap());
        assert!(a.place(&x, &dir, "r.pdf").unwrap().ends_with("r.pdf"));
        assert!(b.place(&y, &dir, "r.pdf").unwrap().ends_with("r (1).pdf"));
        b.write("cut", b"half").unwrap(); // never finished
    }
    let mut names: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name()).collect();
    names.sort();
    assert_eq!(names, ["r (1).pdf", "r.pdf"]);
    std::fs::write(dir.join("new"), "n").unwrap();
    assert!(mv(&dir.join("new"), &dir.join("r.pdf"), false).is_err());
    assert_eq!(std::fs::read(dir.join("r.pdf")).unwrap(), b"1");
    // An upload over a slow connection replaces a file whole.
    let put = |to: &str| put_bytes(&dir.join(to).to_string_lossy(), b"new", None);
    put("r.pdf").unwrap();
    assert_eq!(std::fs::read(dir.join("r.pdf")).unwrap(), b"new");
    std::fs::create_dir(dir.join("d")).unwrap();
    assert!(put("d").is_err());
    assert_eq!(std::fs::read_dir(dir.join("d")).unwrap().count(), 0);
    let _ = std::fs::remove_dir_all(&dir);
}

// Before: new files were deleted with `git clean`, and edits were gone after a discard.
#[test]
fn discard_can_be_undone() {
    if !in_test_home("discard_can_be_undone") { return }
    let (dir, cwd) = git_dir("undo", "mkdir d; echo 1 > a; echo 1 > d/b; echo 1 > gone; echo 1 > s; git add .; git commit -qm x; echo 2 > a; echo 2 > d/b; rm gone; echo 2 > s; git add s; echo 3 > s; mkdir -p new/in; echo n > new/in/f; echo n > '[n].t'; echo n > n.t\n");
    let read = |f: &str| std::fs::read_to_string(dir.join(f)).unwrap_or_default();
    let text = || ["a", "d/b", "gone", "s"].map(|f| read(f).trim().to_string()).join(",");
    let sh = |s: &str| run_shell_at(&cwd, None, &format!("cd -- \"$1\" && {s}"), &[]).unwrap();
    let discard = |p: &[&str], new: bool| {
        repo_discard(format!("{cwd}/d"), p.iter().map(|x| x.to_string()).collect(), new, false, None, None) // from a subfolder
    };
    block_on(async {
        discard(&["new/", "[n].t"], true).await.unwrap();
        assert_eq!(trashed(), ["[n].t", "new"]);
        assert_eq!(read("n.t"), "n\n");
        assert!(discard(&["a"], true).await.is_err() && read("a") == "2\n"); // tracked, so not a new file
        assert!(discard(&[], true).await.is_err());
        discard(&["a"], false).await.unwrap();
        assert_eq!(text(), "1,2,,3");
        sh("git stash pop -q");
        assert_eq!(text(), "2,2,,3");
        discard(&["s", "gone"], false).await.unwrap();
        assert_eq!(text(), "2,2,1,2"); // what was staged stays
        assert_eq!(sh("git diff --cached --name-only").trim(), "s");
        assert!(sh("git show stash@{0}:s").trim() == "3" && sh("git stash list").contains("Discarded in Sash: s"));
        // `git stash pop` stops here, because "s" is also staged. The edit still comes back like this:
        sh("git restore --source=stash@{0} s");
        assert_eq!(read("s"), "3\n");
        sh("git restore s");
        discard(&["a", "d/b"], false).await.unwrap();
        assert_eq!(text(), "1,1,1,2");
        assert!(discard(&["a"], false).await.unwrap_err().contains("nothing to discard"));
        assert_eq!(sh("git show stash@{0}:d/b").trim(), "2");
        assert_eq!(sh("git status --porcelain"), "M  s\n?? n.t\n");
    });
    let _ = std::fs::remove_dir_all(&dir);
}

// Regression: a file with a merge conflict is listed like a new file, and must not go to the trash.
#[test]
fn discard_as_new_leaves_a_conflicted_file() {
    if !in_test_home("discard_as_new_leaves_a_conflicted_file") { return }
    let (dir, cwd) = git_dir("conflict2", "echo a > f; git add f; git commit -qm x; git switch -qc o; echo o > f; git commit -qam o; git switch -q main; echo m > f; git commit -qam m; git merge -q o || true\n");
    let res = block_on(repo_discard(cwd, vec!["f".into()], true, false, None, None));
    assert!(res.unwrap_err().contains("not a new file") && dir.join("f").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

// Regression: with status.showUntrackedFiles=no, new files in a worktree were deleted without a word.
#[test]
fn worktree_remove_sees_new_files_and_keeps_them_in_the_trash() {
    if !in_test_home("worktree_remove_sees_new_files_and_keeps_them_in_the_trash") { return }
    let (dir, cwd) = git_dir("wtnew", "git commit -q --allow-empty -m x; git config status.showUntrackedFiles no; git worktree add -q -b b w; echo n > w/new.txt; git worktree lock w\n");
    let w = format!("{cwd}/w");
    let remove = |force: bool| repo_worktree_remove(cwd.clone(), w.clone(), force, None, None);
    block_on(async {
        assert!(remove(true).await.unwrap_err().contains("locked"));
        assert!(dir.join("w/new.txt").exists());
        run_shell_at(&cwd, None, "cd -- \"$1\" && git worktree unlock w && mkdir other", &[]).unwrap();
        assert!(remove(false).await.unwrap_err().contains("1 uncommitted"));
        assert!(dir.join("w/new.txt").exists());
        assert!(repo_worktree_remove(cwd.clone(), format!("{cwd}/other"), true, None, None).await.is_err());
        remove(true).await.unwrap();
        assert_eq!(trashed(), ["w"]);
        let list = run_shell_at(&cwd, None, "git -C \"$1\" worktree list", &[]).unwrap();
        assert!(!dir.join("w").exists() && list.lines().count() == 1, "{list}");
    });
    let _ = std::fs::remove_dir_all(&dir);
}

/// Every write, move and delete of the user's files goes through fs.rs, so its rules hold everywhere.
/// sandbox.rs and clipboard.rs only touch files that Sash itself made.
#[test]
fn only_fs_changes_files() {
    let bad = [
        "fs::write(", "fs::rename(", "fs::remove_", "fs::copy(", "File::create", "OpenOptions",
        "\"rm\"", "\"mv\"", "\"dd\"", "File::options", "rm -", "mv -", "cp -", "git clean", " clean -", "cat > ", "-delete",
    ];
    let fine = [
        "\"machine\".into(), \"rm\"", // hc forgets a machine
        "rm --cached",                 // the index, not the file
        "trap 'rm -f \"$tmp\"' EXIT",  // the script's own mktemp file
    ];
    let mut found = vec![];
    for e in std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/src")).unwrap().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if ["fs.rs", "tests.rs", "sandbox.rs", "clipboard.rs"].contains(&name.as_str()) {
            continue;
        }
        for (i, line) in std::fs::read_to_string(e.path()).unwrap().lines().enumerate() {
            let code = line.trim();
            if !code.starts_with("//") && !fine.iter().any(|f| code.contains(f)) && bad.iter().any(|b| code.contains(b)) {
                found.push(format!("{name}:{}: {code}", i + 1));
            }
        }
    }
    assert!(found.is_empty(), "use fs.rs for these:\n{}", found.join("\n"));
}

// Regression: "Discard all" let Git reset the whole folder. A file that Git no longer tracks was deleted,
// an edit that Git was told not to see was lost, and an open merge was ended.
#[test]
fn discard_leaves_everything_that_was_not_named() {
    if !in_test_home("discard_leaves_everything_that_was_not_named") { return }
    let (dir, cwd) = git_dir("named", "for f in a b c m; do echo 1 > $f; done; git add .; git commit -qm x; git switch -qc o; echo o > m; git commit -qam o; git switch -q main; echo n > m; git commit -qam n; git merge -q o || true; echo solved > m; git add m; echo mine > b; git rm -q --cached b; git update-index --assume-unchanged c; echo hidden > c; echo 2 > a\n");
    let read = |f: &str| std::fs::read_to_string(dir.join(f)).unwrap_or_default();
    block_on(repo_discard(cwd, vec!["a".into()], false, false, None, None)).unwrap();
    assert_eq!(["a", "b", "c", "m"].map(read), ["1\n", "mine\n", "hidden\n", "solved\n"]);
    assert!(dir.join(".git/MERGE_HEAD").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_merge_conflict_is_not_listed_as_a_new_file() {
    let (dir, cwd) = git_dir("conflict3", "echo a > f; git add f; git commit -qm x; git switch -qc o; echo o > f; git commit -qam o; git switch -q main; echo m > f; git commit -qam m; git merge -q o || true; echo n > n\n");
    let files = block_on(repo_status(cwd, None)).unwrap().files;
    let got: Vec<_> = files.iter().map(|f| (f.path.as_str(), f.status.as_str(), f.staged)).collect();
    assert_eq!(got, [("f", "!", false), ("n", "U", false)]);
    let _ = std::fs::remove_dir_all(&dir);
}

// Regression: in a jj workspace inside another repository, the outer one was restored. A rename did nothing.
#[test]
fn jj_discard_restores_the_workspace_that_was_listed() {
    assert_eq!(jj_names("src/{a => b}.rs"), ["src/a.rs", "src/b.rs"]);
    assert_eq!(jj_names("a/{ => b}/c"), ["a/c", "a/b/c"]);
    assert_eq!(jj_names("plain {x}"), ["plain {x}"]);
    if Command::new("jj").arg("--version").output().is_err() { return }
    if !in_test_home("jj_discard_restores_the_workspace_that_was_listed") { return }
    let (dir, cwd) = git_dir("jj", "echo 1 > a; echo 1 > old; git add .; git commit -qm x; jj config set --user user.name T; jj config set --user user.email t@s; jj git init --colocate 2>&1; jj workspace add ws -r main --no-colocate 2>&1 || jj workspace add ws -r main 2>&1; echo outer > a; cd ws; echo inner > a; echo inner > 'all()'; mv old new\n");
    let read = |f: &str| std::fs::read_to_string(dir.join(f)).unwrap_or_default();
    let ws = format!("{cwd}/ws");
    block_on(async {
        let status = repo_status(ws.clone(), None).await.unwrap();
        assert!(status.is_jj);
        let renamed = status.files.iter().find(|f| f.status == "R").expect("a rename").path.clone();
        repo_discard(ws.clone(), vec!["all()".into(), renamed], false, true, None, None).await.unwrap();
        assert_eq!([read("ws/all()"), read("ws/old"), read("ws/new"), read("ws/a")], ["", "1\n", "", "inner\n"]);
        repo_discard(ws.clone(), vec!["a".into()], false, true, None, None).await.unwrap();
        assert_eq!([read("ws/a"), read("a")], ["1\n", "outer\n"]);
    });
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn worktree_remove_keeps_what_git_does_not_show() {
    if !in_test_home("worktree_remove_keeps_what_git_does_not_show") { return }
    let (dir, cwd) = git_dir("wthid", "echo 1 > a; git add .; git commit -qm x; git worktree add -q -b b w; cd w; mkdir sub; git update-index --skip-worktree a; echo edit > a; cd ..; git worktree add -q --detach l; cd l; git commit -q --allow-empty -m loose; echo 2 > a; git stash -q\n");
    let remove = |p: &str| repo_worktree_remove(cwd.clone(), format!("{cwd}/{p}"), false, None, None);
    block_on(async {
        assert!(remove("w/sub").await.unwrap_err().contains("only a folder inside"));
        assert!(remove("l").await.unwrap_err().contains("no branch")); // the stash alone does not keep it
        remove("w").await.unwrap();
        let trash = PathBuf::from(std::env::var("XDG_DATA_HOME").unwrap()).join("Trash/files/w/a");
        assert_eq!(std::fs::read_to_string(trash).unwrap(), "edit\n");
    });
    let _ = std::fs::remove_dir_all(&dir);
}

// Regressions from a review: a merge of folders wrote through a link, a read-only folder could not be
// downloaded, and a replaced file on a machine lost its permissions.
#[test]
fn copies_keep_links_permissions_and_other_files() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    if !in_test_home("copies_keep_links_permissions_and_other_files") { return }
    let dir = make_temp_dir("copies");
    let write = |f: &str, s: &str| {
        std::fs::create_dir_all(dir.join(f).parent().unwrap()).unwrap();
        std::fs::write(dir.join(f), s).unwrap();
    };
    let read = |f: &str| std::fs::read_to_string(dir.join(f)).unwrap_or_default();
    let mode = |f: &str| std::fs::metadata(dir.join(f)).unwrap().permissions().mode() & 0o777;
    let chmod = |f: &str, m: u32| std::fs::set_permissions(dir.join(f), PermissionsExt::from_mode(m)).unwrap();
    write("src/p/x", "new");
    write("src/p/in/y", "new");
    write("dst/p/x", "old");
    write("dst/p/keep", "keep");
    write("outside", "outside");
    std::fs::create_dir_all(dir.join("dst/p/in")).unwrap();
    symlink(dir.join("outside"), dir.join("dst/p/in/y")).unwrap();
    assert!(cp(&dir.join("src/p"), &dir.join("dst"), false).is_err());
    cp(&dir.join("src/p"), &dir.join("dst"), true).unwrap();
    assert_eq!(["dst/p/x", "dst/p/in/y", "dst/p/keep", "outside"].map(read), ["new", "new", "keep", "outside"]);
    // A read-only folder: copied with its permissions, and nothing hidden stays behind.
    chmod("src/p", 0o555);
    let to = dir.join("down").to_string_lossy().into_owned();
    let got = block_on(file_download(dir.join("src/p").to_string_lossy().into_owned(), None, Some(to)));
    assert_eq!((got.is_ok(), read("down/p/x").as_str(), mode("down/p")), (true, "new", 0o555), "{got:?}");
    assert_eq!(std::fs::read_dir(dir.join("down")).unwrap().count(), 1);
    // On a machine.
    let path = |f: &str| dir.join(f).to_string_lossy().into_owned();
    write("m/secret", "old");
    chmod("m/secret", 0o600);
    symlink(dir.join("m/secret"), dir.join("m/link")).unwrap();
    put_bytes(&path("m/link"), b"new", None).unwrap();
    assert!(dir.join("m/link").symlink_metadata().unwrap().is_symlink());
    assert_eq!((read("m/secret").as_str(), mode("m/secret")), ("new", 0o600));
    assert!(put(&path("m/secret"), None, |_| Err("the connection broke".into())).is_err());
    assert_eq!((read("m/secret").as_str(), std::fs::read_dir(dir.join("m")).unwrap().count()), ("new", 2));
    symlink("missing/file", dir.join("m/dangling")).unwrap();
    rm_by_command(&path("m/dangling"), true, None).unwrap();
    assert_eq!(std::fs::read_dir(dir.join("m")).unwrap().count(), 2);
    for d in ["src/p", "down/p"] { chmod(d, 0o755) }
    let _ = std::fs::remove_dir_all(&dir);
}

// Verus proves `may_delete`, but not that the system resolves a path as we think. So: many random paths
// with links, ".." and odd names in a temporary folder. Only the check runs, nothing is deleted.
#[test]
fn no_random_path_reaches_the_home_folder() {
    let dir = std::fs::canonicalize(make_temp_dir("random")).unwrap();
    let home = dir.join("a/b/home");
    std::fs::create_dir_all(home.join("a")).unwrap();
    std::fs::create_dir_all(dir.join("a/ b/home2")).unwrap();
    for (link, to) in [("up", ".."), ("a/top", "../.."), ("a/b/h", "home"), ("a/b/home/out", "../..")] {
        std::os::unix::fs::symlink(to, dir.join(link)).unwrap();
    }
    let names = ["a", "b", " b", "home", "home2", "up", "top", "h", "out", ".", "..", "", " ", "a/", "~"];
    let mut seed = 7u64;
    let mut pick = |n: usize| {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (seed >> 33) as usize % n
    };
    let (mut allowed, mut refused) = (0, 0);
    for _ in 0..20_000 {
        let mut path = dir.to_string_lossy().into_owned();
        for _ in 0..1 + pick(6) {
            path = format!("{path}/{}", names[pick(names.len())]);
        }
        let Ok(meta) = std::fs::symlink_metadata(path.trim_end_matches('/')) else { continue };
        // What the system would reach: a link goes alone, a folder with everything in it.
        let reaches = !meta.is_symlink() && home.starts_with(std::fs::canonicalize(&path).unwrap());
        match rm_target(&path, &home) {
            Ok(_) => { assert!(!reaches, "{path}"); allowed += 1 }
            Err(_) => refused += 1,
        }
    }
    assert!(allowed > 100 && refused > 100, "{allowed} {refused}");
    let _ = std::fs::remove_dir_all(&dir);
}

// Regression: hc gives at most about 8 MB of a file on a machine. Sash showed that part, and a save deleted the rest.
#[test]
fn a_file_that_arrived_only_in_part_is_not_opened() {
    let answer = |last: u64, lines: u64| serde_json::json!({ "first": 1, "last": last, "lines": lines, "text": "a\n" });
    assert_eq!(whole_text(&answer(1, 1)).unwrap(), "a\n");
    assert!(whole_text(&answer(1, 2)).unwrap_err().contains("only 1 of 2 lines"));
    assert!(whole_text(&serde_json::json!({ "text": "a" })).is_err());
}

// A Space folder chosen under "~" on a machine is stored as a full path: a terminal cannot start in "~/x".
#[test]
fn pwd_gives_the_folder_without_links() {
    let dir = std::fs::canonicalize(make_temp_dir("pwd")).unwrap();
    std::fs::create_dir(dir.join("a b")).unwrap();
    std::os::unix::fs::symlink("a b", dir.join("link")).unwrap();
    let out = block_on(fs_pwd(dir.join("link").to_string_lossy().into(), None)).unwrap();
    assert_eq!(PathBuf::from(&out), dir.join("a b"));
    let _ = std::fs::remove_dir_all(&dir);
}

// Regression: an upload over an existing folder wrote into the old files, also through links to other folders,
// and a broken connection left them half old and half new.
#[test]
fn a_folder_upload_is_complete_or_changes_nothing_and_never_writes_through_a_link() {
    let dir = std::fs::canonicalize(make_temp_dir("putfolder")).unwrap();
    let (proj, other) = (dir.join("proj"), dir.join("other"));
    std::fs::create_dir_all(proj.join("deep")).unwrap();
    std::fs::create_dir_all(&other).unwrap();
    std::fs::write(proj.join("a"), "old").unwrap();
    std::fs::write(proj.join("mine"), "mine").unwrap();
    std::fs::write(other.join("conf"), "other").unwrap();
    std::os::unix::fs::symlink("../other/conf", proj.join("conf")).unwrap();
    std::os::unix::fs::symlink("../other", proj.join("sub")).unwrap();
    let fill = |part: &str| {
        let new = PathBuf::from(part).join("proj");
        std::fs::create_dir_all(new.join("sub")).unwrap();
        for f in ["a", "conf", "sub/conf"] {
            std::fs::write(new.join(f), "new").unwrap();
        }
        Ok(())
    };
    let read = |p: PathBuf| std::fs::read_to_string(p).unwrap();
    let at = dir.to_string_lossy().into_owned();
    assert!(put_folder(&at, "proj", None, |part| fill(part).and(Err("connection lost".into()))).is_err());
    assert_eq!(read(proj.join("a")), "old");
    put_folder(&at, "proj", None, fill).unwrap();
    assert_eq!((read(proj.join("a")), read(proj.join("conf")), read(proj.join("sub/conf"))), ("new".into(), "new".into(), "new".into()));
    assert_eq!((read(proj.join("mine")), read(other.join("conf"))), ("mine".into(), "other".into()));
    put_folder(&at, "copy of", None, |part| { std::fs::create_dir(PathBuf::from(part).join("copy of")).unwrap(); Ok(()) }).unwrap();
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 3, "nothing is left over");
    let _ = std::fs::remove_dir_all(&dir);
}

// Regression: a download over 8 MB was cut and still reported as saved.
#[test]
fn a_big_download_comes_in_blocks_and_a_cut_answer_is_an_error() {
    let dir = make_temp_dir("blocks");
    let block = 4usize << 20;
    let data: Vec<u8> = (0..2 * block + 5).map(|i| (i % 251) as u8).collect();
    for size in [0, 5, block, data.len()] {
        fetch_blocks(&dir.join("f"), |n| Ok(data[..size].iter().skip(n as usize * block).take(block).copied().collect())).unwrap();
        assert!(std::fs::read(dir.join("f")).unwrap() == data[..size], "{size}");
    }
    assert!(fetch_blocks(&dir.join("f"), |n| if n == 0 { Ok(data[..block].to_vec()) } else { Err("lost".into()) }).is_err());
    let cut = "echo '[hc] output cut: kept the first 8 MB of stdout, 1 MB of stderr' >&2";
    assert_eq!(run_cmd("sh", &["-c".into(), cut.into()]).unwrap_err(), CUT);
    assert_eq!(scp_literal("/a/data[1]*.csv"), r"/a/data\[1\]\*.csv");
    let _ = std::fs::remove_dir_all(&dir);
}

// Regression: closing a pane stopped `make &`, a stopped Vim and `bash build.sh`, because only the name of the
// program in front was looked at.
#[test]
fn a_shell_is_idle_only_without_any_program_of_its_own() {
    let t = |fg: i64, name: &str, argv: &[&str]| serde_json::json!({ "pid": 10, "foreground": { "pid": fg, "name": name, "argv": argv } });
    let shell = t(10, "zsh", &["-zsh"]);
    assert_eq!(busy_with(&shell, "    1 systemd\n   11 make\n").unwrap(), "");
    assert_eq!(busy_with(&shell, "   10 gitstatusd-linux\n").unwrap(), "");
    assert_eq!(busy_with(&shell, "    1 init\n   10 /usr/bin/vim\n").unwrap(), "vim in the background");
    assert_eq!(busy_with(&t(12, "bash", &["bash", "build.sh"]), "   10 bash\n").unwrap(), "bash build.sh");
    assert_eq!(busy_with(&t(10, "make", &["make"]), "").unwrap(), "make");
    assert!(busy_with(&serde_json::json!({ "pid": 10, "foreground": null }), "").is_none());
}

// Regressions: "Unstage" removed the only copy of a new file that was deleted on disk; "Unstage all" ended an
// open merge; "Commit all" took conflict markers; "Discard" of such a file failed after removing it.
#[test]
fn unstage_commit_and_discard_never_drop_the_only_copy() {
    if !in_test_home("unstage_commit_and_discard_never_drop_the_only_copy") { return }
    let (dir, cwd) = git_dir("only", "echo 1 > a; echo 1 > c; git add .; git commit -qm x; git switch -qc other; echo o > c; echo o > theirs; git add .; git commit -qm o; git switch -q -; echo m > c; git commit -qam m; echo new > n; git add n; rm n\n");
    let sh = |s: &str| run_shell_at(&cwd, None, &format!("cd -- \"$1\" && {s}"), &[]).unwrap();
    block_on(async {
        for path in [Some("n".to_string()), None] {
            assert!(repo_stage(cwd.clone(), path, false, None).await.unwrap_err().contains("only copy"));
        }
        repo_discard(cwd.clone(), vec!["n".into()], false, false, None, None).await.unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("n")).unwrap(), "new\n");
        assert_eq!(sh("git status --porcelain"), "A  n\n");
        repo_stage(cwd.clone(), Some("n".into()), false, None).await.unwrap();
        assert_eq!(sh("git status --porcelain"), "?? n\n");
        sh("git merge -q other || true");
        assert!(repo_stage(cwd.clone(), None, false, None).await.unwrap_err().contains("merge"));
        assert!(repo_commit(cwd.clone(), "m".into(), true, None).await.unwrap_err().contains("conflicts"));
        assert!(sh("git status --porcelain").contains("UU c") && dir.join(".git/MERGE_HEAD").exists());
        sh("git merge --abort && git switch -q --detach && git commit -q --allow-empty -m loose");
        assert!(repo_switch(cwd.clone(), "other".into(), false, None).await.unwrap_err().contains("no branch"));
        repo_switch(cwd.clone(), "kept".into(), true, None).await.unwrap();
        repo_switch(cwd.clone(), "other".into(), false, None).await.unwrap();
        sh("git remote add origin /nowhere; git config remote.origin.push '+refs/heads/*:refs/heads/*'");
        assert!(repo_sync(cwd.clone(), "push".into(), None).await.unwrap_err().contains("force"));
        sh("git config --unset remote.origin.push && git config remote.origin.mirror yes");
        assert!(repo_sync(cwd.clone(), "push".into(), None).await.unwrap_err().contains("force"));
    });
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn docker_containers_are_read_and_only_plain_names_reach_docker() {
    let out = "web-1\tnginx:1\trunning\tUp 2 hours\t0.0.0.0:8080->80/tcp, [::]:8080->80/tcp\tatlas\nold\tubuntu\texited\tExited (0) 2 days ago\t\t\n\n";
    let got = parse_containers(out);
    assert_eq!(got.len(), 2);
    assert_eq!((got[0].name.as_str(), got[0].state.as_str(), got[0].project.as_str()), ("web-1", "running", "atlas"));
    assert_eq!((got[1].name.as_str(), got[1].ports.as_str(), got[1].project.as_str()), ("old", "", ""));
    assert!(validate_container("atlas-web_1.x").is_ok());
    for bad in ["", "-f", "a b", "a;b", "a\n", "--all"] {
        assert!(validate_container(bad).is_err(), "{bad:?}");
    }
    let run = |a: &str, n: &str| block_on(docker_action(a.into(), n.into(), None)).unwrap_err();
    assert_eq!(run("rm", "web-1"), "unknown Docker action");
    assert_eq!(run("stop", "--all"), "invalid container name");
}

#[test]
fn rpc_framing_and_dispatch_roundtrip() {
    let mut wire = Vec::new();
    let payload = rpc::encode_pty_payload("pane_42", b"\x1b[32mhello\x1b[0m");
    rpc::write_rpc_frame(&mut wire, 7, rpc::OUT_PTY_DATA, &payload).unwrap();
    let mut cursor = std::io::Cursor::new(wire);
    let (id, kind, decoded) = rpc::read_rpc_frame(&mut cursor).unwrap();
    assert_eq!((id, kind), (7, rpc::OUT_PTY_DATA));
    let (pane_id, raw) = rpc::decode_pty_payload(&decoded).unwrap();
    assert_eq!(pane_id, "pane_42");
    assert_eq!(raw, b"\x1b[32mhello\x1b[0m");

    let mut resize_buf = Vec::new();
    resize_buf.extend_from_slice(&120u16.to_le_bytes());
    resize_buf.extend_from_slice(&40u16.to_le_bytes());
    resize_buf.extend_from_slice(b"pane_9");
    assert_eq!(
        rpc::decode_pty_resize_payload(&resize_buf),
        Some((120, 40, "pane_9".to_string()))
    );

    let state = rpc::AppState {
        events: EventSink::noop(),
        pty: PtyManager(Arc::new(Mutex::new(HashMap::new()))),
        hc: HcClient::new(),
        watch: Arc::new(BinaryWatchState {
            exe_path: PathBuf::from("/usr/bin/sash"),
            backend_path: PathBuf::from("/usr/lib/sash/sash-backend"),
            initial_sig: String::new(),
        }),
    };
    block_on(async {
        let home = rpc::dispatch("get_home", Value::Null, &state).await.unwrap();
        assert!(home.as_str().is_some_and(|s| !s.is_empty()));
        let exe = rpc::dispatch("sash_exe_path", Value::Null, &state).await.unwrap();
        assert_eq!(exe.as_str(), Some("/usr/bin/sash"));
        let cmd = rpc::dispatch("hc_install_command", Value::Null, &state).await.unwrap();
        assert_eq!(cmd.as_str(), Some(HC_INSTALL_CMD));
        let stats = rpc::dispatch("sash_perf_stats", Value::Null, &state).await.unwrap();
        assert_eq!(stats.get("active_ptys").and_then(Value::as_u64), Some(0));
        let err = rpc::dispatch("does_not_exist", Value::Null, &state).await.unwrap_err();
        assert!(err.contains("unknown command"));
    });
}
