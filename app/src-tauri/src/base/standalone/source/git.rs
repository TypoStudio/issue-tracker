//! The git a source install needs: clone, remotes, the work branch, what is uncommitted, how far
//! behind the official repository it is, and an update by merge.
//!
//! Nothing here rewrites history or remotes: an update is `git merge --no-edit`, never a rebase or a
//! force, and a conflict is taken back with `git merge --abort`. A linked folder's remotes are only
//! ever added to.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use tokio::io::{AsyncBufReadExt, BufReader};

/// One git, in one folder, with the toolchain on its PATH.
#[derive(Debug, Clone)]
pub struct Git {
    pub exe: PathBuf,
    pub dir: PathBuf,
    pub path_env: OsString,
}

/// What a quick look at the folder says.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Look {
    pub branch: Option<String>,
    pub head: Option<String>,
    pub uncommitted: u32,
}

impl Git {
    fn command(&self, args: &[&str]) -> std::process::Command {
        let mut cmd = std::process::Command::new(&self.exe);
        cmd.args(args)
            .current_dir(&self.dir)
            .env("PATH", &self.path_env)
            // Never wait on a prompt nobody can see.
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C")
            .stdin(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        cmd
    }

    /// Runs git and answers its stdout, or its stderr as the error.
    pub fn run(&self, args: &[&str]) -> Result<String, String> {
        let out = self.command(args).output().map_err(|e| format!("git: {e}"))?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        } else {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            Err(if err.is_empty() { format!("git {}: {}", args.join(" "), out.status) } else { err })
        }
    }

    /// Runs git and sends each line it prints (either stream) to `log`, answering whether it worked.
    pub async fn stream(&self, args: &[&str], log: &(dyn Fn(String) + Send + Sync)) -> Result<(), String> {
        let mut cmd = tokio::process::Command::from(self.command(args));
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        stream_command(cmd, log).await
    }

    pub fn look(&self) -> Look {
        Look {
            branch: self.run(&["symbolic-ref", "--short", "-q", "HEAD"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
            head: self.head(),
            uncommitted: self.run(&["status", "--porcelain"]).map(|s| count_changes(&s)).unwrap_or(0),
        }
    }

    pub fn head(&self) -> Option<String> {
        self.run(&["rev-parse", "HEAD"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
    }

    pub fn remotes(&self) -> Vec<(String, String)> {
        self.run(&["remote", "-v"]).map(|s| parse_remotes(&s)).unwrap_or_default()
    }

    /// Commits ahead on `upstream/main` that the work branch does not have, newest first, with titles.
    pub fn behind(&self, upstream: &str, branch: &str) -> Result<(u32, Vec<String>), String> {
        let range = format!("HEAD..{upstream}/{branch}");
        let count = self.run(&["rev-list", "--count", &range])?.trim().parse::<u32>().map_err(|e| e.to_string())?;
        let titles = self.run(&["log", "--format=%s", "-n", "30", &range]).map(|s| parse_titles(&s)).unwrap_or_default();
        Ok((count, titles))
    }

    /// The files that differ between two commits.
    pub fn changed_files(&self, from: &str, to: &str) -> Vec<String> {
        self.run(&["diff", "--name-only", from, to])
            .map(|s| s.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect())
            .unwrap_or_default()
    }

    pub fn has_branch(&self, name: &str) -> bool {
        self.run(&["rev-parse", "--verify", "-q", &format!("refs/heads/{name}")]).is_ok()
    }
}

/// Feeds every line of a child's stdout and stderr to `log`, and answers its exit.
pub async fn stream_command(mut cmd: tokio::process::Command, log: &(dyn Fn(String) + Send + Sync)) -> Result<(), String> {
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let out = child.stdout.take().map(|s| BufReader::new(s).lines());
    let err = child.stderr.take().map(|s| BufReader::new(s).split(b'\r'));
    let (mut out, mut err) = (out, err);
    let mut last = String::new();
    loop {
        tokio::select! {
            line = async { match out.as_mut() { Some(o) => o.next_line().await, None => Ok(None) } }, if out.is_some() => match line {
                Ok(Some(line)) => log(line),
                _ => out = None,
            },
            chunk = async { match err.as_mut() { Some(e) => e.next_segment().await, None => Ok(None) } }, if err.is_some() => match chunk {
                Ok(Some(bytes)) => {
                    let text = String::from_utf8_lossy(&bytes).to_string();
                    for line in text.lines().filter(|l| !l.trim().is_empty()) {
                        last = line.to_string();
                        log(line.to_string());
                    }
                }
                _ => err = None,
            },
            else => break,
        }
    }
    let status = child.wait().await.map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(if last.is_empty() { status.to_string() } else { last })
    }
}

/// Why `name` cannot be a work branch, or `None` when it can: git's own rules for a branch name
/// (`git check-ref-format --branch`), and never a branch the official repository merges into.
pub fn work_branch_problem(name: &str) -> Option<&'static str> {
    if name.is_empty() {
        return Some("empty");
    }
    if super::PROTECTED_BRANCHES.contains(&name) {
        return Some("protected");
    }
    let bad_char = |c: char| c.is_control() || c.is_whitespace() || "~^:?*[\\".contains(c);
    let bad = name.starts_with('-')
        || name.starts_with('/')
        || name.ends_with('/')
        || name.ends_with('.')
        || name == "@"
        || name == "HEAD"
        || name.contains("..")
        || name.contains("//")
        || name.contains("@{")
        || name.chars().any(bad_char)
        || name.split('/').any(|part| part.starts_with('.') || part.ends_with(".lock"));
    bad.then_some("invalid")
}

/// The folder's git directory: `.git` itself, or where a `.git` file (a worktree, a submodule)
/// points.
pub fn git_dir(dir: &Path) -> Option<PathBuf> {
    let dot = dir.join(".git");
    if dot.is_dir() {
        return Some(dot);
    }
    let text = std::fs::read_to_string(&dot).ok()?;
    let target = text.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
    let target = Path::new(target);
    Some(if target.is_absolute() { target.to_path_buf() } else { dir.join(target) })
}

/// Whether a merge, rebase, cherry-pick or revert is under way in the folder: its files may hold
/// conflict markers until it is finished or taken back. Read from the git directory, without git.
pub fn operation_in_progress(dir: &Path) -> bool {
    let Some(git_dir) = git_dir(dir) else { return false };
    ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"]
        .iter()
        .any(|name| git_dir.join(name).exists())
}

/// `git remote -v` as (name, url), one per remote.
pub fn parse_remotes(text: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let (Some(name), Some(url)) = (parts.next(), parts.next()) else { continue };
        if !out.iter().any(|(n, _)| n == name) {
            out.push((name.to_string(), url.to_string()));
        }
    }
    out
}

/// Whether `url` is the repository `owner/name` on GitHub, in any of the forms git accepts
/// (https, ssh, `git@github.com:`), with or without `.git`.
pub fn is_repo(url: &str, repo: &str) -> bool {
    let url = url.trim().trim_end_matches('/');
    let url = url.strip_suffix(".git").unwrap_or(url);
    let rest = ["https://github.com/", "http://github.com/", "ssh://git@github.com/", "git@github.com:", "git://github.com/"]
        .iter()
        .find_map(|p| url.strip_prefix(p));
    rest.is_some_and(|r| r.eq_ignore_ascii_case(repo))
}

/// The remote that points at `repo`, if any.
pub fn official_remote<'a>(remotes: &'a [(String, String)], repo: &str) -> Option<&'a str> {
    remotes.iter().find(|(_, url)| is_repo(url, repo)).map(|(n, _)| n.as_str())
}

/// Changed paths in `git status --porcelain`.
pub fn count_changes(porcelain: &str) -> u32 {
    porcelain.lines().filter(|l| !l.trim().is_empty()).count() as u32
}

pub fn parse_titles(text: &str) -> Vec<String> {
    text.lines().map(str::trim).filter(|l| !l.is_empty()).map(|l| l.chars().take(200).collect()).collect()
}

/// A name `git remote add` accepts that is not taken: `upstream`, then `upstream-2`, ….
pub fn free_remote_name(remotes: &[(String, String)], wanted: &str) -> String {
    if !remotes.iter().any(|(n, _)| n == wanted) {
        return wanted.to_string();
    }
    (2..).map(|i| format!("{wanted}-{i}")).find(|c| !remotes.iter().any(|(n, _)| n == c)).expect("a free name")
}

/// The pre-commit hook a cloned install gets: commits go to the work branch, never to the branches
/// the official repository merges into.
pub fn pre_commit_hook(product: &str) -> String {
    let branches = super::PROTECTED_BRANCHES.join("|");
    format!(
        "#!/bin/sh\n\
         # Installed by {product} (source install). Work goes on its own branch; main and develop\n\
         # follow the official repository.\n\
         branch=$(git symbolic-ref --short -q HEAD)\n\
         case \"$branch\" in\n\
         \x20 {branches})\n\
         \x20   echo \"{product}: commit on your work branch, not on $branch (git switch {work}).\" >&2\n\
         \x20   exit 1 ;;\n\
         esac\n\
         exit 0\n",
        work = super::WORK_BRANCH
    )
}

/// Writes the hook into a folder's `.git/hooks` unless one is already there (the user's own).
pub fn install_hook(git_dir: &Path, product: &str) -> std::io::Result<bool> {
    let hooks = git_dir.join("hooks");
    std::fs::create_dir_all(&hooks)?;
    let file = hooks.join("pre-commit");
    if file.exists() {
        return Ok(false);
    }
    std::fs::write(&file, pre_commit_hook(product))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755))?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remotes_are_read_once_each() {
        let text = "origin\tgit@github.com:me/issue-tracker.git (fetch)\norigin\tgit@github.com:me/issue-tracker.git (push)\nup\thttps://github.com/TypoStudio/issue-tracker (fetch)\nup\thttps://github.com/TypoStudio/issue-tracker (push)\n";
        let remotes = parse_remotes(text);
        assert_eq!(remotes.len(), 2);
        assert_eq!(official_remote(&remotes, "TypoStudio/issue-tracker"), Some("up"));
        assert_eq!(official_remote(&remotes[..1], "TypoStudio/issue-tracker"), None, "a fork is not the official one");
    }

    #[test]
    fn every_form_of_the_github_address_is_the_repository() {
        for url in [
            "https://github.com/TypoStudio/issue-tracker.git",
            "https://github.com/TypoStudio/issue-tracker",
            "https://github.com/typostudio/Issue-Tracker/",
            "git@github.com:TypoStudio/issue-tracker.git",
            "ssh://git@github.com/TypoStudio/issue-tracker.git",
        ] {
            assert!(is_repo(url, "TypoStudio/issue-tracker"), "{url}");
        }
        for url in [
            "https://github.com/TypoStudio/issue-tracker-desktop.git",
            "https://gitlab.com/TypoStudio/issue-tracker.git",
            "https://github.com/evil/TypoStudio/issue-tracker",
            "/local/TypoStudio/issue-tracker",
        ] {
            assert!(!is_repo(url, "TypoStudio/issue-tracker"), "{url}");
        }
    }

    #[test]
    fn behind_counts_and_titles_are_parsed() {
        assert_eq!(count_changes(" M a\n?? b\n\n"), 2);
        assert_eq!(count_changes(""), 0);
        assert_eq!(parse_titles("feat: a\n\nfix: b\n"), vec!["feat: a", "fix: b"]);
    }

    #[test]
    fn an_added_remote_never_takes_a_used_name() {
        let remotes = vec![("upstream".to_string(), "x".to_string()), ("upstream-2".to_string(), "y".to_string())];
        assert_eq!(free_remote_name(&remotes, "upstream"), "upstream-3");
        assert_eq!(free_remote_name(&[], "upstream"), "upstream");
    }

    #[test]
    fn a_work_branch_name_follows_gits_rules_and_is_never_main_or_develop() {
        for ok in ["my/work", "feature/x-1", "oldpiano", "작업/브랜치"] {
            assert_eq!(work_branch_problem(ok), None, "{ok}");
        }
        assert_eq!(work_branch_problem(""), Some("empty"));
        assert_eq!(work_branch_problem("main"), Some("protected"));
        assert_eq!(work_branch_problem("develop"), Some("protected"));
        for bad in ["-x", "/x", "x/", "x.", "x.lock", "a..b", "a//b", "a@{b", "a b", "a~1", "a^", "a:b", "a?", "a*", "a[b", "a\\b", ".x", "a/.x", "HEAD", "@"] {
            assert_eq!(work_branch_problem(bad), Some("invalid"), "{bad}");
        }
    }

    #[test]
    fn a_conflicted_merge_is_in_progress_until_it_is_committed() {
        let tmp = tempfile::tempdir().unwrap();
        let git = |args: &[&str]| std::process::Command::new("git").args(args).current_dir(tmp.path()).output().unwrap();
        if !git(&["--version"]).status.success() {
            return;
        }
        assert!(!operation_in_progress(tmp.path()), "no repository");
        git(&["init", "-q", "-b", "main"]);
        git(&["config", "user.email", "t@example.com"]);
        git(&["config", "user.name", "t"]);
        std::fs::write(tmp.path().join("a"), "1").unwrap();
        git(&["add", "a"]);
        git(&["commit", "-q", "-m", "one"]);
        git(&["switch", "-q", "-c", "work"]);
        std::fs::write(tmp.path().join("a"), "work").unwrap();
        git(&["commit", "-q", "-am", "work"]);
        git(&["switch", "-q", "main"]);
        std::fs::write(tmp.path().join("a"), "main").unwrap();
        git(&["commit", "-q", "-am", "main"]);
        git(&["switch", "-q", "work"]);
        assert!(!operation_in_progress(tmp.path()));
        assert!(!git(&["merge", "main"]).status.success(), "the merge conflicts");
        assert!(operation_in_progress(tmp.path()));
        std::fs::write(tmp.path().join("a"), "both").unwrap();
        git(&["commit", "-q", "-am", "merged"]);
        assert!(!operation_in_progress(tmp.path()));

        // A linked worktree keeps its merge state where its `.git` file points.
        let wt = tmp.path().join("wt");
        git(&["worktree", "add", "-q", "-b", "other", wt.to_str().unwrap(), "main~1"]);
        assert_eq!(git_dir(&wt).map(|d| d.exists()), Some(true));
        assert!(!operation_in_progress(&wt));
        std::fs::write(wt.join("a"), "other").unwrap();
        let in_wt = |args: &[&str]| std::process::Command::new("git").args(args).current_dir(&wt).output().unwrap();
        in_wt(&["commit", "-q", "-am", "other"]);
        assert!(!in_wt(&["merge", "main"]).status.success());
        assert!(operation_in_progress(&wt));
        assert!(!operation_in_progress(tmp.path()), "the main checkout is not the worktree");
    }

    #[cfg(unix)]
    #[test]
    fn the_hook_refuses_main_and_develop_and_keeps_a_users_own() {
        let tmp = tempfile::tempdir().unwrap();
        let git = |args: &[&str]| std::process::Command::new("git").args(args).current_dir(tmp.path()).output().unwrap();
        if !git(&["--version"]).status.success() {
            return;
        }
        git(&["init", "-q", "-b", "main"]);
        git(&["config", "user.email", "t@example.com"]);
        git(&["config", "user.name", "t"]);
        assert!(install_hook(&tmp.path().join(".git"), "Test App").unwrap());
        assert!(!install_hook(&tmp.path().join(".git"), "Test App").unwrap(), "an existing hook is left alone");
        std::fs::write(tmp.path().join("a"), "1").unwrap();
        git(&["add", "a"]);
        let refused = git(&["commit", "-q", "-m", "on main"]);
        assert!(!refused.status.success());
        assert!(String::from_utf8_lossy(&refused.stderr).contains("work branch"));
        git(&["switch", "-q", "-c", super::super::WORK_BRANCH]);
        assert!(git(&["commit", "-q", "-m", "on work"]).status.success());

        let g = Git { exe: "git".into(), dir: tmp.path().to_path_buf(), path_env: std::env::var_os("PATH").unwrap_or_default() };
        let look = g.look();
        assert_eq!(look.branch.as_deref(), Some(super::super::WORK_BRANCH));
        assert_eq!(look.uncommitted, 0);
        assert!(g.has_branch("my/work") && !g.has_branch("nope"));
    }
}
