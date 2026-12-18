//! Which build steps a source folder needs, and running the ones that are commands.
//!
//! A new clone needs all of them. A linked folder needs only what `dev_source::check` finds
//! missing (its own `node_modules` and web build stay as they are). An update needs what its
//! changed files touch: a lockfile, the web or the shared packages, or a new Node.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use super::toolchain::Toolchain;
use super::{Mode, Step};

/// What a linked folder lacks, as `dev_source::check` sees it.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Missing {
    pub root_deps: bool,
    pub server_deps: bool,
    pub api_deps: bool,
    pub web: bool,
}

impl Missing {
    pub fn of(dir: &Path) -> Missing {
        let web_ok = dir.join("web").join("dist").join("index.html").is_file() && super::super::dev_source::web_api_base(dir).is_none_or(|b| b == "/api");
        Missing {
            root_deps: !dir.join("node_modules").is_dir(),
            server_deps: !dir.join("server").join("node_modules").is_dir(),
            api_deps: !dir.join("api").join("node_modules").is_dir(),
            web: !web_ok,
        }
    }
}

/// The steps of a first install, in order.
pub fn install_plan(mode: Mode, missing: Missing) -> Vec<Step> {
    let mut steps = Vec::new();
    if mode == Mode::Cloned {
        steps.push(Step::Clone);
    }
    steps.extend([Step::Prepare, Step::Node, Step::Yarn]);
    let all = mode == Mode::Cloned;
    // The web is built with the root's packages, so a web build needs them.
    if all || missing.root_deps || missing.web {
        steps.push(Step::RootDeps);
    }
    if all || missing.server_deps {
        steps.push(Step::ServerDeps);
    }
    if all || missing.api_deps {
        steps.push(Step::ApiDeps);
    }
    if all || missing.web {
        steps.push(Step::Web);
    }
    steps.push(Step::Check);
    steps
}

/// The steps an update needs after a merge that changed `changed` (paths from the repository
/// root). `node_changed`: the source now wants another Node, which every dependency is rebuilt for.
pub fn rebuild_plan(changed: &[String], node_changed: bool) -> Vec<Step> {
    let touches = |f: &dyn Fn(&str) -> bool| changed.iter().any(|p| f(p.as_str()));
    let root_deps = node_changed
        || touches(&|p| {
            p == "yarn.lock"
                || p == "package.json"
                || ((p.starts_with("web/") || p.starts_with("packages/") || p.starts_with("app/")) && p.ends_with("/package.json"))
        });
    let server_deps = node_changed || touches(&|p| p == "server/package-lock.json" || p == "server/package.json");
    let api_deps = node_changed || touches(&|p| p == "api/package-lock.json" || p == "api/package.json");
    let web = root_deps || touches(&|p| p.starts_with("web/") || p.starts_with("packages/"));
    let mut steps = Vec::new();
    if node_changed {
        steps.extend([Step::Node, Step::Yarn]);
    }
    if root_deps {
        steps.push(Step::RootDeps);
    }
    if server_deps {
        steps.push(Step::ServerDeps);
    }
    if api_deps {
        steps.push(Step::ApiDeps);
    }
    if web {
        steps.push(Step::Web);
    }
    steps.push(Step::Check);
    steps
}

/// The steps of an install that are left, keeping their order.
pub fn remaining(plan: &[Step], done: &[Step]) -> Vec<Step> {
    plan.iter().copied().filter(|s| !done.contains(s)).collect()
}

/// A command a step runs: the toolchain's Node on a script, in a folder of the source.
#[derive(Debug, Clone, PartialEq)]
pub struct Invocation {
    pub cwd: PathBuf,
    pub script: PathBuf,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

/// The commands of a step, in order: none for Node, Prepare, Clone and Check (the app's own work).
pub fn invocations(step: Step, dir: &Path, tools: &Toolchain, node_version: &str) -> Vec<Invocation> {
    let Some(first) = invocation(step, dir, tools, node_version) else {
        return Vec::new();
    };
    let mut all = vec![first];
    if step == Step::Web {
        // What `yarn build` does after vite and the server reads: the agent discovery file, with the
        // API base the build was made for (`dev_source::check` compares it).
        all.push(Invocation {
            cwd: dir.join("web"),
            script: dir.join("web").join("scripts").join("build-wellknown.mjs"),
            args: Vec::new(),
            env: vec![("VITE_API_URL".to_string(), "/api".to_string())],
        });
    }
    all
}

fn invocation(step: Step, dir: &Path, tools: &Toolchain, node_version: &str) -> Option<Invocation> {
    let npm = tools.npm_cli(node_version);
    let yarn = tools.yarn_js();
    let quiet = |mut v: Vec<&str>| {
        v.extend(["--no-audit", "--no-fund", "--loglevel=error"]);
        v.into_iter().map(str::to_string).collect::<Vec<_>>()
    };
    let call = |cwd: PathBuf, script: &PathBuf, args: Vec<String>| Invocation { cwd, script: script.clone(), args, env: Vec::new() };
    match step {
        Step::Yarn => Some(call(
            dir.to_path_buf(),
            &npm,
            quiet(vec!["install", "--global", "--prefix", &tools.yarn_prefix().to_string_lossy(), &format!("yarn@{}", super::toolchain::YARN_VERSION)]),
        )),
        Step::RootDeps => Some(call(
            dir.to_path_buf(),
            &yarn,
            ["install", "--frozen-lockfile", "--non-interactive", "--network-timeout", "600000"].map(str::to_string).to_vec(),
        )),
        Step::ServerDeps => Some(call(dir.join("server"), &npm, quiet(vec!["ci"]))),
        Step::ApiDeps => Some(call(dir.join("api"), &npm, quiet(vec!["ci"]))),
        Step::Web => Some(Invocation {
            env: vec![("VITE_API_URL".to_string(), "/api".to_string())],
            ..call(dir.join("web"), &yarn, ["run", "build-only"].map(str::to_string).to_vec())
        }),
        Step::Clone | Step::Prepare | Step::Node | Step::Check => None,
    }
}

/// Runs one invocation with the toolchain's Node, the toolchain first on PATH, and every line it
/// prints sent to `log`. Stopped when `cancel` is set.
pub async fn run(
    invocation: &Invocation,
    node: &Path,
    path_env: &OsString,
    cancel: &std::sync::atomic::AtomicBool,
    log: &(dyn Fn(String) + Send + Sync),
) -> Result<(), String> {
    let mut cmd = tokio::process::Command::new(node);
    cmd.arg(&invocation.script)
        .args(&invocation.args)
        .current_dir(&invocation.cwd)
        .env("PATH", path_env)
        .env("npm_config_update_notifier", "false")
        .env("YARN_IGNORE_PATH", "1")
        .envs(invocation.env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let work = super::git::stream_command(cmd, log);
    tokio::pin!(work);
    loop {
        tokio::select! {
            result = &mut work => return result,
            _ = tokio::time::sleep(std::time::Duration::from_millis(300)) => {
                if cancel.load(std::sync::atomic::Ordering::SeqCst) {
                    // Dropping the future kills the child (kill_on_drop).
                    return Err("CANCELLED".to_string());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_clone_builds_everything_and_a_linked_folder_only_what_it_lacks() {
        let all = install_plan(Mode::Cloned, Missing::default());
        assert_eq!(all, Step::ALL.to_vec());
        let linked = install_plan(Mode::Linked, Missing::default());
        assert_eq!(linked, vec![Step::Prepare, Step::Node, Step::Yarn, Step::Check], "a ready folder is only checked");
        let linked = install_plan(Mode::Linked, Missing { api_deps: true, web: true, ..Default::default() });
        assert_eq!(linked, vec![Step::Prepare, Step::Node, Step::Yarn, Step::RootDeps, Step::ApiDeps, Step::Web, Step::Check]);
    }

    #[test]
    fn an_update_rebuilds_what_its_files_touch() {
        let f = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(rebuild_plan(&f(&["api/src/app.js", "server/start.js"]), false), vec![Step::Check], "code only: restart is enough");
        assert_eq!(rebuild_plan(&f(&["web/src/App.vue"]), false), vec![Step::Web, Step::Check]);
        assert_eq!(rebuild_plan(&f(&["packages/agent-ui/src/x.ts"]), false), vec![Step::Web, Step::Check]);
        assert_eq!(rebuild_plan(&f(&["yarn.lock"]), false), vec![Step::RootDeps, Step::Web, Step::Check]);
        assert_eq!(rebuild_plan(&f(&["web/package.json"]), false), vec![Step::RootDeps, Step::Web, Step::Check]);
        assert_eq!(rebuild_plan(&f(&["api/package-lock.json"]), false), vec![Step::ApiDeps, Step::Check]);
        assert_eq!(rebuild_plan(&f(&["server/package-lock.json"]), false), vec![Step::ServerDeps, Step::Check]);
        assert_eq!(
            rebuild_plan(&[], true),
            vec![Step::Node, Step::Yarn, Step::RootDeps, Step::ServerDeps, Step::ApiDeps, Step::Web, Step::Check],
            "a new Node rebuilds every dependency"
        );
    }

    #[test]
    fn an_interrupted_install_goes_on_where_it_stopped() {
        let plan = install_plan(Mode::Cloned, Missing::default());
        assert_eq!(remaining(&plan, &[Step::Clone, Step::Prepare, Step::Node]), vec![Step::Yarn, Step::RootDeps, Step::ServerDeps, Step::ApiDeps, Step::Web, Step::Check]);
        assert!(remaining(&plan, &Step::ALL).is_empty());
    }

    #[test]
    fn steps_run_the_toolchains_npm_and_yarn() {
        let tools = Toolchain::at(PathBuf::from("/t"));
        let dir = Path::new("/src");
        let web = invocation(Step::Web, dir, &tools, "26.15.1").unwrap();
        assert_eq!(web.cwd, dir.join("web"));
        assert_eq!(web.script, tools.yarn_js());
        assert_eq!(web.env, vec![("VITE_API_URL".to_string(), "/api".to_string())]);
        let api = invocation(Step::ApiDeps, dir, &tools, "26.15.1").unwrap();
        assert_eq!((api.cwd, api.script, api.args[0].as_str()), (dir.join("api"), tools.npm_cli("26.15.1"), "ci"));
        let root = invocation(Step::RootDeps, dir, &tools, "26.15.1").unwrap();
        assert!(root.args.contains(&"--frozen-lockfile".to_string()));
        let yarn = invocation(Step::Yarn, dir, &tools, "26.15.1").unwrap();
        assert!(yarn.args.iter().any(|a| a == "yarn@1.22.22"));
        assert!(invocation(Step::Check, dir, &tools, "26.15.1").is_none());
        let web = invocations(Step::Web, dir, &tools, "26.15.1");
        assert_eq!(web.len(), 2, "vite, then the discovery file");
        assert!(web[1].script.ends_with("web/scripts/build-wellknown.mjs"));
        assert!(invocations(Step::Node, dir, &tools, "26.15.1").is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_step_streams_its_output_and_a_cancel_stops_it() {
        let tmp = tempfile::tempdir().unwrap();
        let script = tmp.path().join("s.sh");
        std::fs::write(&script, "echo one\necho two >&2\nexit 0\n").unwrap();
        let lines = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = lines.clone();
        let log = move |l: String| sink.lock().unwrap().push(l);
        let call = Invocation { cwd: tmp.path().into(), script: script.clone(), args: vec![], env: vec![] };
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let path = std::env::var_os("PATH").unwrap_or_default();
        run(&call, Path::new("/bin/sh"), &path, &cancel, &log).await.unwrap();
        let got = lines.lock().unwrap().clone();
        assert!(got.contains(&"one".to_string()) && got.contains(&"two".to_string()), "{got:?}");

        std::fs::write(&script, "echo bad >&2\nexit 3\n").unwrap();
        assert_eq!(run(&call, Path::new("/bin/sh"), &path, &cancel, &log).await, Err("bad".to_string()));

        std::fs::write(&script, "sleep 30\n").unwrap();
        cancel.store(true, std::sync::atomic::Ordering::SeqCst);
        let started = std::time::Instant::now();
        assert_eq!(run(&call, Path::new("/bin/sh"), &path, &cancel, &log).await, Err("CANCELLED".to_string()));
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
    }
}
