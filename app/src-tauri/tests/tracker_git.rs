//! The tracker's local commands over the loopback, against real repositories (IST-122 L): the
//! `tracker.git.*` group and `tracker.templates.*`.
//!
//! Ported from the v1 app's `desktop/src-tauri/tests/{git_routes,task_routes}.rs`, with the v1
//! `workspace.*` names renamed under the feature's label. `tracker::git`'s own unit tests cover the
//! masking, the traversal check and the allow-list as functions; this file covers what they cannot:
//! that a real `git` produces the shapes the page is told to expect, that a refused command is
//! refused before anything happens (asserted on the filesystem), and **what leaves the machine** —
//! every assertion is made on the sealed plaintext, and [`no_path_leaked`] (design §5, "never send
//! an absolute path to the browser") runs over the replies.
//!
//! The commands reach the tracker's group through the real `CommandCore` and `RuntimeBackend`: the
//! app's feature (`APP_FEATURE`) is what the core decodes feature commands with.

use std::path::Path;
use std::sync::Arc;

use ari_base_lib::crypto::frame::Frame;
use ari_base_lib::crypto::session::SessionKeys;
use ari_base_lib::runtime::commands::{CommandBackend, CommandCore, RegistryScope, RuntimeBackend, ScopeCheck};
use ari_base_lib::runtime::context::RuntimeContext;
use ari_base_lib::runtime::test_ctx::InMemoryRuntimeContext;
use ari_base_lib::runtime::workspaces;
use ari_base_lib::transport::{
    ApprovedBrowsers, InMemoryHost, LocalTransportConfig, LocalTransportHandle, PausedDeployments, TransportHost,
};

mod common;
use common::{json_headers, open_sealed, send, FrameSpec, Reply, TestBrowser};

const DEPLOYMENT_A: &str = "https://issue.example-a.test";
const DEPLOYMENT_B: &str = "https://issue.example-b.test";
const BROWSER_KEY_ID: &str = "brw_19CAqY3_VUp3r-nz-R9mxA";
const PAIRING_ID: &str = "pair_eBDSuDrJ2V6vMAmsykyHJg";
const DEVICE_ID: &str = "dev_5BsJZSPshSbKBs11uZRzuQ";
const CLIENT_REQUEST_ID: &str = "req_8Tdjvus_SJ8G80rLWleiEA";
/// The control conversation (§2.3) — every command in this file rides it.
const CONTROL: &str = "-";
/// The workspace key the web registers a project's folder under: `<orgId>/<PREFIX>`.
const KEY: &str = "org_9f3c21/DEV";
/// The issue the fixture repository has a branch for.
const CODE: &str = "DEV-1";
/// Content of a file kept *outside* the workspace. If it ever appears in a reply, a path check
/// failed.
const SECRET: &str = "OUTSIDE-THE-WORKSPACE-CANARY";

// ---------------------------------------------------------------------------
// The harness
// ---------------------------------------------------------------------------

struct Harness {
    handle: LocalTransportHandle,
    ctx: Arc<InMemoryRuntimeContext>,
    browser: TestBrowser,
    session_id: String,
    keys: SessionKeys,
    pauses: Arc<PausedDeployments>,
    outbound_seq: std::cell::Cell<u64>,
    next_command: std::cell::Cell<u32>,
}

impl Harness {
    fn port(&self) -> u16 {
        self.handle.port()
    }

    fn headers(&self) -> Vec<(&str, &str)> {
        json_headers(DEPLOYMENT_A, Some(self.session_id.as_str()))
    }

    fn next_seq(&self) -> u64 {
        let seq = self.outbound_seq.get() + 1;
        self.outbound_seq.set(seq);
        seq
    }

    /// A fresh `cmd_` each call — §3.4 makes a repeated one a de-duplicated resend.
    fn command_id(&self) -> String {
        let n = self.next_command.get() + 1;
        self.next_command.set(n);
        format!("cmd_{n:0>22}")
    }

    /// Sends one control command and returns the terminal event the browser reads.
    async fn run(&self, mut inner: serde_json::Value) -> serde_json::Value {
        let command_id = self.command_id();
        let object = inner.as_object_mut().expect("an inner object");
        object.insert("commandId".into(), serde_json::json!(command_id));
        object.insert("clientRequestId".into(), serde_json::json!(CLIENT_REQUEST_ID));
        object.insert("conversationId".into(), serde_json::json!(CONTROL));
        object.insert("generation".into(), serde_json::json!(0));
        object.insert("issuedAtMs".into(), serde_json::json!(1));
        object.insert("expectedRevision".into(), serde_json::Value::Null);

        let frame = self.frame(&command_id, &inner);
        let reply: Reply = send(
            self.port(),
            "POST",
            "/v1/conversations/-/commands",
            &self.headers(),
            Some(serde_json::to_vec(&frame).unwrap().as_slice()),
        )
        .await;
        open_sealed(&self.keys, &reply)
    }

    fn frame(&self, command_id: &str, inner: &serde_json::Value) -> Frame {
        let mut spec = FrameSpec::new(
            DEPLOYMENT_A,
            BROWSER_KEY_ID,
            DEVICE_ID,
            CONTROL,
            command_id,
            CLIENT_REQUEST_ID,
            self.next_seq(),
            self.handle.transport().host.now_ms(),
        );
        spec.generation = 0;
        common::seal(&spec, &self.keys, &self.browser.identity, inner)
    }

    /// Registers `root` as the checkout of the workspace under [`KEY`], through the picker the app
    /// would have put up. The returned id is the only handle the page ever gets.
    async fn workspace_at(&self, root: &Path) -> String {
        let workspace = workspaces::ensure(self.ctx.as_ref(), DEPLOYMENT_A, KEY).await.expect("ensure");
        self.ctx.ui_script().push_folder(Some(root.to_path_buf()));
        workspaces::register_root(self.ctx.as_ref(), DEPLOYMENT_A, &workspace.workspace_id)
            .await
            .expect("register the root through the picker");
        workspace.workspace_id
    }
}

/// A listener with a session open and the **real** runtime backend attached — no git command is
/// stubbed, so this exercises the code that ships.
async fn boot() -> Harness {
    let ctx = Arc::new(InMemoryRuntimeContext::new());
    ctx.register_deployment(DEPLOYMENT_A);
    ctx.register_deployment(DEPLOYMENT_B);

    let backend = Arc::new(RuntimeBackend::new(ctx.clone() as Arc<dyn RuntimeContext>));
    let browser = TestBrowser::new();
    let browsers = Arc::new(ApprovedBrowsers::new());
    common::approve_windows(
        &browsers,
        &[
            ("main", browser.approval(DEPLOYMENT_A, BROWSER_KEY_ID, PAIRING_ID, DEVICE_ID)),
            ("server-1", browser.approval(DEPLOYMENT_B, BROWSER_KEY_ID, PAIRING_ID, DEVICE_ID)),
        ],
    );
    let scope = Arc::new(RegistryScope::new(ctx.clone() as Arc<dyn RuntimeContext>, Arc::clone(&browsers)));
    let pauses = Arc::new(PausedDeployments::new());
    let core = Arc::new(
        CommandCore::new(
            ctx.clone() as Arc<dyn RuntimeContext>,
            scope as Arc<dyn ScopeCheck>,
            backend as Arc<dyn CommandBackend>,
        )
        .with_pause_gate(Arc::clone(&pauses)),
    );
    let host: Arc<InMemoryHost> = Arc::new(InMemoryHost::new());

    let handle = ari_base_lib::transport::start(
        LocalTransportConfig { port: 0, bind_v6: false, long_poll_ms: 400, ..LocalTransportConfig::default() },
        host as Arc<dyn TransportHost>,
        browsers,
    )
    .expect("start the loopback transport");
    common::install_device_identity(&handle);
    assert!(handle.attach_core(core));

    let (session_id, keys) =
        common::open_session(handle.port(), &browser, DEPLOYMENT_A, BROWSER_KEY_ID, PAIRING_ID).await;
    Harness {
        handle,
        ctx,
        browser,
        session_id,
        keys,
        pauses,
        outbound_seq: std::cell::Cell::new(0),
        next_command: std::cell::Cell::new(0),
    }
}

// ---------------------------------------------------------------------------
// Repositories
// ---------------------------------------------------------------------------

fn git(dir: &Path, args: &[&str]) {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        // Identity and hooks per invocation: the test must not depend on, or touch, the machine's
        // global git config.
        .args(["-c", "user.name=Relay Test", "-c", "user.email=relay@test.invalid"])
        .args(["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"])
        .args(args)
        .output()
        .unwrap_or_else(|e| panic!("git {args:?}: {e}"));
    assert!(out.status.success(), "git {args:?} failed: {}", String::from_utf8_lossy(&out.stderr));
}

fn git_out(dir: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().expect("git");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// A checkout with a `develop` baseline, a `feature/DEV-1` branch with a commit on it, and an
/// uncommitted edit in the worktree — the three states the viewer distinguishes. Returns the guard
/// (which must outlive the test), the checkout, and the commit on the branch.
fn fixture_repo() -> (tempfile::TempDir, std::path::PathBuf, String) {
    let guard = tempfile::tempdir().expect("temp dir");
    // A file the workspace must never be able to reach. Outside the root, beside it.
    std::fs::write(guard.path().join("secret.txt"), SECRET).expect("secret");

    let root = guard.path().join("relay-canary-tree");
    std::fs::create_dir_all(&root).expect("root");
    git(&root, &["init", "-q", "-b", "develop"]);
    std::fs::write(root.join("app.js"), "console.log(1)\n").expect("app");
    // A file big enough that its rewrite cannot fit in one answer — the truncation case.
    std::fs::write(
        root.join("big.txt"),
        (0..20_000).map(|i| format!("line {i} aaaaaaaaaaaaaaaaaaaa\n")).collect::<String>(),
    )
    .expect("big");
    git(&root, &["add", "."]);
    git(&root, &["commit", "-q", "-m", "chore: 초기 커밋"]);

    git(&root, &["checkout", "-q", "-b", "feature/DEV-1"]);
    std::fs::write(root.join("app.js"), "console.log(2)\n").expect("app edit");
    git(&root, &["add", "."]);
    git(&root, &["commit", "-q", "-m", "DEV-1 로그를 고친다"]);
    let sha = git_out(&root, &["rev-parse", "HEAD"]);

    // Left uncommitted, which is the state an agent is in while it is still working.
    std::fs::write(root.join("app.js"), "console.log(3)\n").expect("app dirty");
    std::fs::write(
        root.join("big.txt"),
        (0..20_000).map(|i| format!("line {i} bbbbbbbbbbbbbbbbbbbb\n")).collect::<String>(),
    )
    .expect("big dirty");

    (guard, root, sha)
}

/// A project directory with a `package.json` the allow-list can read. `"lint": "true"` exits 0 —
/// the positive test is about the spawn path, not a linter.
fn project(scripts: &str) -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().expect("temp dir");
    let root = dir.path().join("relay-task-tree");
    std::fs::create_dir_all(root.join("src")).expect("project dir");
    std::fs::write(
        root.join("package.json"),
        format!("{{\n  \"name\": \"relay-task-tree\",\n  \"scripts\": {scripts}\n}}\n"),
    )
    .expect("package.json");
    (dir, root)
}

/// A project that is a git repository with one commit on `main`, so a branch has something to
/// point at.
fn git_project() -> (tempfile::TempDir, std::path::PathBuf) {
    let (dir, root) = project("{ \"lint\": \"true\" }");
    git(&root, &["init", "-q", "-b", "main"]);
    std::fs::write(root.join("README.md"), "one\n").expect("readme");
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-q", "-m", "first"]);
    (dir, root)
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Design §5, as an assertion over a whole sealed reply: the workspace's own path, its canonical
/// form, the prefixes a machine's paths start with, a `root` or `cwd` field, and the canary.
fn no_path_leaked(reply: &serde_json::Value, roots: &[&Path]) {
    let text = serde_json::to_string(reply).expect("serialise");
    for root in roots {
        let path = root.display().to_string();
        assert!(!text.contains(&path), "the root reached the browser: {text}");
        if let Ok(canonical) = std::fs::canonicalize(root) {
            let canonical = canonical.display().to_string();
            assert!(!text.contains(&canonical), "the canonical root reached the browser: {text}");
        }
    }
    for prefix in ["/Users/", "/tmp", "/private/var", "/var/folders", "\"root\"", "\"cwd\"", SECRET] {
        assert!(!text.contains(prefix), "`{prefix}` reached the browser: {text}");
    }
}

fn result_of(event: &serde_json::Value) -> &serde_json::Value {
    assert_eq!(event["type"], "command.completed", "{event}");
    &event["result"]
}

fn rejection(event: &serde_json::Value, code: &str) {
    assert_eq!(event["type"], "command.rejected", "{event}");
    assert_eq!(event["code"], code, "{event}");
}

// ---------------------------------------------------------------------------
// The git reads
// ---------------------------------------------------------------------------

/// The three scans, against a real checkout. Branch names, ahead/behind and relative file paths
/// come through; the directory they came from does not.
#[tokio::test]
async fn the_scans_answer_branches_and_relative_paths_and_never_a_directory() {
    let harness = boot().await;
    let (_guard, root, _sha) = fixture_repo();
    let workspace_id = harness.workspace_at(&root).await;

    let status = harness
        .run(serde_json::json!({ "type": "tracker.git.status", "workspaceId": workspace_id, "issueCode": CODE }))
        .await;
    let repos = result_of(&status)["repos"].as_array().expect("repos");
    assert_eq!(repos.len(), 1, "{status}");
    assert_eq!(repos[0]["name"], "relay-canary-tree", "the directory *name* is not a path");
    let branch = &repos[0]["branches"][0];
    assert_eq!(branch["branch"], "feature/DEV-1");
    assert_eq!(branch["local"], true);
    assert_eq!(branch["ahead"], 1, "one commit past develop");
    assert_eq!(branch["pushAhead"], 0);
    assert_eq!(branch["pushBehind"], 0);
    assert_eq!(branch["untouched"], false);
    assert_eq!(branch["mergedDevelop"], false);
    // The checkout has the branch out, so the scan finds a worktree — reported as a handle.
    assert_eq!(branch["worktree"]["path"], "relay-canary-tree", "{status}");
    assert_eq!(branch["worktree"]["dirty"], true);
    no_path_leaked(&status, &[&root]);

    let stages = harness
        .run(serde_json::json!({
            "type": "tracker.git.stages",
            "workspaceId": workspace_id,
            // A code from another project rides along, as it does from a mixed list screen. The
            // workspace's project is the last part of its key.
            "issueCodes": [CODE, "OPS-9"],
        }))
        .await;
    let listed = result_of(&stages)["stages"].as_array().expect("stages");
    assert_eq!(listed.len(), 1, "a foreign prefix is dropped, not guessed at: {stages}");
    assert_eq!(listed[0]["code"], CODE);
    assert_eq!(listed[0]["stage"], "working");
    assert_eq!(listed[0]["repos"][0]["name"], "relay-canary-tree");
    no_path_leaked(&stages, &[&root]);

    let changes = harness
        .run(serde_json::json!({ "type": "tracker.git.changes", "workspaceId": workspace_id, "issueCode": CODE }))
        .await;
    let repo = &result_of(&changes)["repos"][0];
    assert_eq!(repo["name"], "relay-canary-tree");
    // The handle the page sends back as `repo`, and the same one standing in for the worktree.
    assert_eq!(repo["path"], "relay-canary-tree");
    let branch = &repo["branches"][0];
    assert_eq!(branch["branch"], "feature/DEV-1");
    assert_eq!(branch["base"], "develop");
    assert_eq!(branch["worktree"], "relay-canary-tree");
    let paths: Vec<&str> =
        branch["files"].as_array().expect("files").iter().map(|f| f["path"].as_str().expect("path")).collect();
    assert!(paths.contains(&"app.js"), "{changes}");
    assert!(paths.iter().all(|p| !p.starts_with('/')), "changed files are repository-relative: {paths:?}");
    assert_eq!(branch["commits"][0]["subject"], "DEV-1 로그를 고친다");
    no_path_leaked(&changes, &[&root]);
}

/// IST-115-4. `releaseBranches` reaches the scan: naming the issue's own branch family as the
/// release turns the same checkout's `working` into `released`.
#[tokio::test]
async fn release_branches_ride_the_stages_command() {
    let harness = boot().await;
    let (_guard, root, _sha) = fixture_repo();
    let workspace_id = harness.workspace_at(&root).await;

    let stages = harness
        .run(serde_json::json!({
            "type": "tracker.git.stages",
            "workspaceId": workspace_id,
            "issueCodes": [CODE],
            "releaseBranches": [" feature/* ", ""],
        }))
        .await;
    let listed = result_of(&stages)["stages"].as_array().expect("stages");
    assert_eq!(listed.len(), 1, "{stages}");
    assert_eq!(listed[0]["stage"], "released", "{stages}");
    no_path_leaked(&stages, &[&root]);
}

/// The per-file reads. Which side is asked for is the command's `side`, and the answer is the diff
/// of that side.
#[tokio::test]
async fn the_file_reads_answer_the_side_that_was_asked_for() {
    let harness = boot().await;
    let (_guard, root, sha) = fixture_repo();
    let workspace_id = harness.workspace_at(&root).await;
    let file_diff = |side: &str, extra: serde_json::Value| {
        let mut command = serde_json::json!({
            "type": "tracker.git.file-diff",
            "workspaceId": workspace_id,
            "issueCode": CODE,
            "branch": "feature/DEV-1",
            "path": "app.js",
            "side": side,
        });
        for (key, value) in extra.as_object().expect("object") {
            command[key] = value.clone();
        }
        command
    };

    let uncommitted = harness.run(file_diff("worktree", serde_json::json!({ "repo": "relay-canary-tree" }))).await;
    let diff = result_of(&uncommitted)["diff"].as_str().expect("diff");
    assert!(diff.contains("-console.log(2)"), "{diff}");
    assert!(diff.contains("+console.log(3)"), "the worktree edit: {diff}");
    assert_eq!(result_of(&uncommitted)["truncated"], false);
    no_path_leaked(&uncommitted, &[&root]);

    let committed = harness.run(file_diff("committed", serde_json::json!({}))).await;
    let diff = result_of(&committed)["diff"].as_str().expect("diff");
    assert!(diff.contains("-console.log(1)"), "measured against develop: {diff}");
    assert!(diff.contains("+console.log(2)"), "{diff}");

    let one_commit = harness.run(file_diff("commit", serde_json::json!({ "commit": sha }))).await;
    assert!(result_of(&one_commit)["diff"].as_str().expect("diff").contains("+console.log(2)"));

    // An unknown side is refused rather than falling back to one of the three.
    let bogus = harness.run(file_diff("staged", serde_json::json!({}))).await;
    assert_eq!(bogus["type"], "command.rejected", "{bogus}");

    let files = harness
        .run(serde_json::json!({ "type": "tracker.git.commit-files", "workspaceId": workspace_id, "sha": sha }))
        .await;
    let listed = result_of(&files)["files"].as_array().expect("files");
    assert_eq!(listed.len(), 1, "{files}");
    assert_eq!(listed[0]["path"], "app.js");
    assert_eq!(listed[0]["status"], "M");
    assert_eq!(listed[0]["additions"], 1);
    assert_eq!(listed[0]["deletions"], 1);
    no_path_leaked(&files, &[&root]);
}

/// IST-33. The commit graph: every commit with its parents and refs, children first, and the
/// worktrees — including one kept beside the checkout, whose directory must not leak.
#[tokio::test]
async fn the_log_answers_the_graph_and_the_worktrees_without_a_path() {
    let harness = boot().await;
    let (guard, root, sha) = fixture_repo();
    // A merge on the baseline, so one commit has two parents, and a tag on it.
    git(&root, &["stash", "-q"]);
    git(&root, &["checkout", "-q", "develop"]);
    git(&root, &["merge", "-q", "--no-ff", "-m", "Merge DEV-1", "feature/DEV-1"]);
    git(&root, &["tag", "-a", "-m", "release", "v1.0.0"]);
    let beside = guard.path().join("relay-canary-beside");
    git(&root, &["worktree", "add", "-q", "--detach", beside.to_str().expect("utf8"), &sha]);
    let workspace_id = harness.workspace_at(&root).await;

    let log = harness.run(serde_json::json!({ "type": "tracker.git.log", "workspaceId": workspace_id })).await;
    let result = result_of(&log);
    let commits = result["commits"].as_array().expect("commits");
    // The stash is not history: merge, the feature commit, the baseline.
    assert_eq!(commits.len(), 3, "{log}");
    assert_eq!(commits[0]["subject"], "Merge DEV-1");
    assert_eq!(commits[0]["parents"].as_array().expect("parents").len(), 2);
    assert_eq!(commits[0]["parents"][1], sha.as_str());
    let refs = |commit: &serde_json::Value| -> Vec<String> {
        commit["refs"]
            .as_array()
            .expect("refs")
            .iter()
            .map(|r| format!("{}:{}", r["kind"].as_str().unwrap(), r["name"].as_str().unwrap()))
            .collect()
    };
    assert_eq!(refs(&commits[0]), ["branch:develop", "tag:v1.0.0"]);
    assert_eq!(commits[1]["sha"], sha.as_str());
    assert_eq!(refs(&commits[1]), ["branch:feature/DEV-1"]);
    assert!(commits[2]["parents"].as_array().expect("parents").is_empty());
    assert_eq!(result["hasMore"], false);
    let repos = result["repos"].as_array().expect("repos");
    assert_eq!(repos.len(), 1, "{log}");
    assert_eq!(repos[0]["name"], "relay-canary-tree");
    assert_eq!(&repos[0]["worktrees"], &result["worktrees"]);

    let worktrees = result["worktrees"].as_array().expect("worktrees");
    assert_eq!(worktrees.len(), 2, "{log}");
    assert_eq!(worktrees[0]["branch"], "develop");
    assert_eq!(worktrees[0]["current"], true);
    assert_eq!(worktrees[1]["path"], "relay-canary-beside");
    assert!(worktrees[1]["branch"].is_null());
    assert_eq!(worktrees[1]["head"], sha.as_str());
    no_path_leaked(&log, &[&root, guard.path()]);

    // A page: one commit, and the answer says there is more behind it.
    let page = harness
        .run(serde_json::json!({ "type": "tracker.git.log", "workspaceId": workspace_id, "limit": 1, "skip": 1 }))
        .await;
    let result = result_of(&page);
    assert_eq!(result["commits"].as_array().expect("commits").len(), 1);
    assert_eq!(result["commits"][0]["sha"], sha.as_str());
    assert_eq!(result["hasMore"], true);
    // The repository tree comes with the first page only.
    assert_eq!(result["repos"], serde_json::json!([]));
}

/// A submodule is one more handle on the same workspace: the answer lists it beside the root with
/// its own worktrees, and asking for it by that handle reads its own history.
#[tokio::test]
async fn a_submodule_is_listed_and_its_graph_is_read_by_handle() {
    let harness = boot().await;
    let (guard, root, _) = fixture_repo();
    let sub = root.join("web");
    std::fs::create_dir_all(&sub).expect("sub");
    git(&sub, &["init", "-q", "-b", "main"]);
    std::fs::write(sub.join("index.html"), "<p>1</p>\n").expect("index");
    git(&sub, &["add", "."]);
    git(&sub, &["commit", "-q", "-m", "web: 첫 화면"]);
    std::fs::write(root.join(".gitmodules"), "[submodule \"web\"]\n\tpath = web\n\turl = ./web\n").expect("gitmodules");
    let workspace_id = harness.workspace_at(&root).await;

    let names = |answer: &serde_json::Value| -> Vec<String> {
        answer["repos"].as_array().expect("repos").iter().map(|r| r["name"].as_str().unwrap().to_string()).collect()
    };
    let top = harness.run(serde_json::json!({ "type": "tracker.git.log", "workspaceId": workspace_id })).await;
    let top_result = result_of(&top);
    assert_eq!(names(top_result), ["relay-canary-tree", "web"], "{top}");
    assert_eq!(top_result["repos"][0]["worktrees"][0]["branch"], "feature/DEV-1");
    assert_eq!(top_result["repos"][1]["worktrees"][0]["path"], "web");
    assert_eq!(top_result["repos"][1]["worktrees"][0]["branch"], "main");
    no_path_leaked(&top, &[&root, guard.path()]);

    let log = harness
        .run(serde_json::json!({ "type": "tracker.git.log", "workspaceId": workspace_id, "repo": "web" }))
        .await;
    let result = result_of(&log);
    assert_eq!(result["name"], "web");
    // Still the root's list, so the tree does not shrink once a submodule is open.
    assert_eq!(names(result), ["relay-canary-tree", "web"]);
    let commits = result["commits"].as_array().expect("commits");
    assert_eq!(commits.len(), 1, "{log}");
    assert_eq!(commits[0]["subject"], "web: 첫 화면");
    let worktrees = result["worktrees"].as_array().expect("worktrees");
    assert_eq!(worktrees.len(), 1, "{log}");
    assert_eq!(worktrees[0]["path"], "web");
    assert_eq!(worktrees[0]["branch"], "main");
    assert_eq!(worktrees[0]["current"], true);
    no_path_leaked(&log, &[&root, guard.path()]);
}

/// The traversal check. A `path` or a `repo` that leaves the workspace is refused with a code, and
/// the canary's contents prove nothing outside was read on the way to saying so.
#[tokio::test]
async fn a_path_out_of_the_workspace_is_refused_and_nothing_outside_is_read() {
    let harness = boot().await;
    let (guard, root, sha) = fixture_repo();
    assert!(guard.path().join("secret.txt").is_file(), "the canary has to exist for this to mean anything");
    let workspace_id = harness.workspace_at(&root).await;

    for path in ["../secret.txt", "/etc/passwd", "app/../../secret.txt"] {
        let event = harness
            .run(serde_json::json!({
                "type": "tracker.git.file-diff",
                "workspaceId": workspace_id,
                "issueCode": CODE,
                "branch": "feature/DEV-1",
                "path": path,
                "side": "worktree",
            }))
            .await;
        assert_eq!(event["type"], "command.rejected", "{path}: {event}");
        assert!(event["code"].is_string(), "{path}: a refusal carries a code: {event}");
        no_path_leaked(&event, &[&root, guard.path()]);
    }

    // The same check guards the repository handle — `..` there would reach a sibling checkout.
    for repo in ["..", "../", "/etc", "sub/../../elsewhere"] {
        let event = harness
            .run(serde_json::json!({
                "type": "tracker.git.commit-files", "workspaceId": workspace_id, "sha": sha, "repo": repo,
            }))
            .await;
        assert_eq!(event["type"], "command.rejected", "{repo}: {event}");
        no_path_leaked(&event, &[&root, guard.path()]);
    }

    // And on `tracker.git.diff`, whose `path` is optional and therefore easy to forget.
    let event = harness
        .run(serde_json::json!({ "type": "tracker.git.diff", "workspaceId": workspace_id, "path": "../secret.txt" }))
        .await;
    assert_eq!(event["type"], "command.rejected", "{event}");
    no_path_leaked(&event, &[&root, guard.path()]);
}

/// D8. Another origin's workspace id is "no such workspace" for every command of the group — not
/// "that is server B's", which would confirm the id names something.
#[tokio::test]
async fn another_origins_workspace_is_not_found_for_every_command() {
    let harness = boot().await;
    let (_guard, root, _) = fixture_repo();
    let theirs = workspaces::ensure(harness.ctx.as_ref(), DEPLOYMENT_B, KEY).await.expect("ensure on B");
    harness.ctx.ui_script().push_folder(Some(root.clone()));
    workspaces::register_root(harness.ctx.as_ref(), DEPLOYMENT_B, &theirs.workspace_id).await.expect("B's root");
    let id = theirs.workspace_id;

    for command in [
        serde_json::json!({ "type": "tracker.git.status", "workspaceId": id, "issueCode": CODE }),
        serde_json::json!({ "type": "tracker.git.stages", "workspaceId": id, "issueCodes": [CODE] }),
        serde_json::json!({ "type": "tracker.git.changes", "workspaceId": id, "issueCode": CODE }),
        serde_json::json!({
            "type": "tracker.git.file-diff", "workspaceId": id, "issueCode": CODE, "path": "app.js", "side": "worktree",
        }),
        serde_json::json!({ "type": "tracker.git.commit-files", "workspaceId": id, "sha": "abc123" }),
        serde_json::json!({ "type": "tracker.git.log", "workspaceId": id }),
        serde_json::json!({ "type": "tracker.git.diff", "workspaceId": id }),
        serde_json::json!({ "type": "tracker.git.run-task", "workspaceId": id, "command": "npm test" }),
        serde_json::json!({ "type": "tracker.git.create-branch", "workspaceId": id, "name": "feature/DEV-1-x" }),
        serde_json::json!({
            "type": "tracker.git.propose-file-change", "workspaceId": id, "path": "app.js", "content": "x\n",
        }),
    ] {
        let event = harness.run(command.clone()).await;
        rejection(&event, "workspace_not_found");
        no_path_leaked(&event, &[&root]);
    }
}

/// A workspace nobody has chosen a folder for: not a silent empty answer — the page is told the
/// request is waiting on the target computer (design §3, §8).
#[tokio::test]
async fn a_workspace_without_a_root_asks_for_the_target_computer() {
    let harness = boot().await;
    let workspace = workspaces::ensure(harness.ctx.as_ref(), DEPLOYMENT_A, KEY).await.expect("ensure");

    for command in [
        serde_json::json!({ "type": "tracker.git.status", "workspaceId": workspace.workspace_id, "issueCode": CODE }),
        serde_json::json!({ "type": "tracker.git.changes", "workspaceId": workspace.workspace_id, "issueCode": CODE }),
        serde_json::json!({ "type": "tracker.git.run-task", "workspaceId": workspace.workspace_id, "command": "npm test" }),
    ] {
        let event = harness.run(command.clone()).await;
        rejection(&event, "native_confirm_required");
        assert!(event["message"].as_str().expect("message").contains("대상 컴퓨터"), "{event}");
    }
}

/// A root that became a link to somewhere else after it was registered grants nothing: the base's
/// sandbox resolves the root at every command (S-29), and the tracker's commands go through it.
#[cfg(unix)]
#[tokio::test]
async fn a_root_swapped_for_a_link_is_refused() {
    let harness = boot().await;
    let (guard, root, _) = fixture_repo();
    let workspace_id = harness.workspace_at(&root).await;
    let elsewhere = guard.path().join("elsewhere");
    std::fs::create_dir_all(&elsewhere).expect("elsewhere");
    std::fs::rename(&root, guard.path().join("moved")).expect("move the checkout away");
    std::os::unix::fs::symlink(&elsewhere, &root).expect("link in its place");

    let event = harness
        .run(serde_json::json!({ "type": "tracker.git.status", "workspaceId": workspace_id, "issueCode": CODE }))
        .await;
    assert_eq!(event["type"], "command.rejected", "{event}");
    // The sandbox's own sentence names the root and the allowed folders; the page's does not.
    no_path_leaked(&event, &[&root, &elsewhere, guard.path()]);
}

/// A diff too big to seal is cut and says so. `tracker.git.diff` with no path is the whole
/// worktree, which the fixture makes larger than the cap.
#[tokio::test]
async fn an_oversize_diff_is_cut_and_says_so() {
    let harness = boot().await;
    let (_guard, root, _sha) = fixture_repo();
    let workspace_id = harness.workspace_at(&root).await;

    let event = harness.run(serde_json::json!({ "type": "tracker.git.diff", "workspaceId": workspace_id })).await;
    let result = result_of(&event);
    assert_eq!(result["truncated"], true);
    let diff = result["diff"].as_str().expect("diff");
    assert!(diff.len() <= 512 * 1024, "cut to the cap, not past it: {}", diff.len());
    assert!(diff.contains("big.txt"), "it is still a diff of the file that overflowed");
    no_path_leaked(&event, &[&root]);

    // A caller may ask for less than the cap. It may not ask for more.
    let smaller = harness
        .run(serde_json::json!({ "type": "tracker.git.diff", "workspaceId": workspace_id, "maxBytes": 4096 }))
        .await;
    assert_eq!(result_of(&smaller)["truncated"], true);
    assert!(result_of(&smaller)["diff"].as_str().expect("diff").len() <= 4096);
    let greedy = harness
        .run(serde_json::json!({ "type": "tracker.git.diff", "workspaceId": workspace_id, "maxBytes": 64 * 1024 * 1024u64 }))
        .await;
    assert!(result_of(&greedy)["diff"].as_str().expect("diff").len() <= 512 * 1024);

    // Narrowed to one small file, nothing is cut.
    let narrow = harness
        .run(serde_json::json!({ "type": "tracker.git.diff", "workspaceId": workspace_id, "path": "app.js" }))
        .await;
    assert_eq!(result_of(&narrow)["truncated"], false, "{narrow}");
    assert!(result_of(&narrow)["diff"].as_str().expect("diff").contains("+console.log(3)"));
    no_path_leaked(&narrow, &[&root]);
}

/// Option-shaped values in every field that could reach git: refused before git runs (or, where a
/// value is matched rather than passed, simply matched against nothing), and **no file is written**
/// — `git diff --output=<file>` writes one, `-O<file>` reads one. Asserted on the filesystem.
#[tokio::test]
async fn an_option_in_any_field_is_refused_and_writes_nothing() {
    let harness = boot().await;
    let (guard, root, sha) = fixture_repo();
    let workspace_id = harness.workspace_at(&root).await;
    let id = workspace_id.as_str();
    let payloads = ["--output=pwned.txt", "--output=../pwned.txt", "-Opwned.txt", "-O", "--no-index"];

    for payload in payloads {
        // Refused, each with its code where the group names one.
        let refused = [
            (serde_json::json!({ "type": "tracker.git.status", "workspaceId": id, "issueCode": payload }), None),
            (serde_json::json!({ "type": "tracker.git.changes", "workspaceId": id, "issueCode": payload }), None),
            (serde_json::json!({ "type": "tracker.git.diff", "workspaceId": id, "ref": payload }), Some("revision_invalid")),
            (
                serde_json::json!({
                    "type": "tracker.git.file-diff", "workspaceId": id, "issueCode": CODE, "path": "app.js",
                    "side": "commit", "commit": payload,
                }),
                Some("revision_invalid"),
            ),
            (
                serde_json::json!({
                    "type": "tracker.git.file-diff", "workspaceId": id, "issueCode": CODE, "path": "app.js",
                    "side": "committed", "branch": payload,
                }),
                Some("revision_invalid"),
            ),
            (
                serde_json::json!({
                    "type": "tracker.git.file-diff", "workspaceId": id, "issueCode": CODE, "path": "app.js",
                    "side": "worktree", "branch": payload,
                }),
                Some("revision_invalid"),
            ),
            (serde_json::json!({ "type": "tracker.git.commit-files", "workspaceId": id, "sha": payload }), Some("revision_invalid")),
            (serde_json::json!({ "type": "tracker.git.log", "workspaceId": id, "repo": payload }), None),
            (
                serde_json::json!({ "type": "tracker.git.run-task", "workspaceId": id, "command": format!("npm run {payload}") }),
                Some("task_not_allowed"),
            ),
            (serde_json::json!({ "type": "tracker.git.create-branch", "workspaceId": id, "name": payload }), Some("branch_name_invalid")),
            (
                serde_json::json!({ "type": "tracker.git.create-branch", "workspaceId": id, "name": "fine", "base": payload }),
                Some("branch_name_invalid"),
            ),
        ];
        for (command, code) in refused {
            let event = harness.run(command.clone()).await;
            match code {
                Some(code) => rejection(&event, code),
                None => assert_eq!(event["type"], "command.rejected", "{command}: {event}"),
            }
            no_path_leaked(&event, &[&root, guard.path()]);
        }

        // Matched, never passed: a code that is not one is dropped, and a release-branch entry is
        // compared with ref names git listed.
        let stages = harness
            .run(serde_json::json!({
                "type": "tracker.git.stages", "workspaceId": id, "issueCodes": [payload, CODE], "releaseBranches": [payload],
            }))
            .await;
        let listed = result_of(&stages)["stages"].as_array().expect("stages");
        assert!(listed.iter().all(|s| s["code"] == CODE), "{stages}");
        // A path is a pathspec after `--`, never an option: answered, as a file that has no diff.
        let as_path = harness
            .run(serde_json::json!({
                "type": "tracker.git.file-diff", "workspaceId": id, "issueCode": CODE, "branch": "feature/DEV-1",
                "path": payload, "side": "worktree",
            }))
            .await;
        if as_path["type"] == "command.completed" {
            assert_eq!(result_of(&as_path)["diff"], "", "{as_path}");
        }
        no_path_leaked(&as_path, &[&root, guard.path()]);
    }

    for dir in [root.as_path(), guard.path()] {
        let written: Vec<String> = std::fs::read_dir(dir)
            .expect("list")
            .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains("pwned") || name.starts_with('-'))
            .collect();
        assert!(written.is_empty(), "git wrote {written:?} in {}", dir.display());
    }
    // And the one good commit still reads: the walls are on option shapes, not on commits.
    let files = harness.run(serde_json::json!({ "type": "tracker.git.commit-files", "workspaceId": id, "sha": sha })).await;
    assert_eq!(result_of(&files)["files"][0]["path"], "app.js", "{files}");
}

/// A repository's config names programs git would run on a read — an fsmonitor hook, an external
/// diff, a textconv filter. None of them runs for any of the reads.
#[cfg(unix)]
#[tokio::test]
async fn a_repositorys_config_runs_no_program_on_a_read() {
    use std::os::unix::fs::PermissionsExt;

    let harness = boot().await;
    let (guard, root, sha) = fixture_repo();
    let marker = guard.path().join("program-ran");
    let script = guard.path().join("program.sh");
    std::fs::write(&script, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).expect("script");
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    let program = script.to_str().expect("utf8");
    git(&root, &["config", "core.fsmonitor", program]);
    git(&root, &["config", "diff.external", program]);
    git(&root, &["config", "diff.evil.textconv", program]);
    std::fs::write(root.join(".git/info/attributes"), "*.js diff=evil\n").expect("attributes");
    let workspace_id = harness.workspace_at(&root).await;
    let id = workspace_id.as_str();

    for command in [
        serde_json::json!({ "type": "tracker.git.status", "workspaceId": id, "issueCode": CODE }),
        serde_json::json!({ "type": "tracker.git.changes", "workspaceId": id, "issueCode": CODE }),
        serde_json::json!({ "type": "tracker.git.diff", "workspaceId": id, "path": "app.js" }),
        serde_json::json!({ "type": "tracker.git.diff", "workspaceId": id, "ref": "develop", "path": "app.js" }),
        serde_json::json!({
            "type": "tracker.git.file-diff", "workspaceId": id, "issueCode": CODE, "branch": "feature/DEV-1",
            "path": "app.js", "side": "worktree",
        }),
        serde_json::json!({
            "type": "tracker.git.file-diff", "workspaceId": id, "issueCode": CODE, "branch": "feature/DEV-1",
            "path": "app.js", "side": "committed",
        }),
        serde_json::json!({
            "type": "tracker.git.file-diff", "workspaceId": id, "issueCode": CODE, "path": "app.js", "side": "commit",
            "commit": sha,
        }),
        serde_json::json!({ "type": "tracker.git.commit-files", "workspaceId": id, "sha": sha }),
        serde_json::json!({ "type": "tracker.git.log", "workspaceId": id }),
    ] {
        let event = harness.run(command.clone()).await;
        assert_eq!(event["type"], "command.completed", "{command}: {event}");
        assert!(!marker.exists(), "{command} ran the repository's program");
    }
}

/// `side: "worktree"` reads the checkout the branch is out in. Here that is a worktree beside the
/// repository, while the repository itself is on another branch with an edit of its own: the diff
/// is the branch's edit, not the repository's, and the beside directory is not named.
#[tokio::test]
async fn the_worktree_side_reads_the_branchs_own_checkout() {
    let harness = boot().await;
    let (guard, root) = git_project();
    std::fs::write(root.join("README.md"), "edited in the main checkout\n").expect("main edit");
    let beside = guard.path().join("relay-canary-beside");
    git(&root, &["worktree", "add", "-q", "-b", "feature/DEV-1", beside.to_str().expect("utf8")]);
    std::fs::write(beside.join("README.md"), "edited on the branch\n").expect("branch edit");
    let workspace_id = harness.workspace_at(&root).await;

    let event = harness
        .run(serde_json::json!({
            "type": "tracker.git.file-diff", "workspaceId": workspace_id, "issueCode": CODE,
            "branch": "feature/DEV-1", "path": "README.md", "side": "worktree",
        }))
        .await;
    let diff = result_of(&event)["diff"].as_str().expect("diff");
    assert!(diff.contains("+edited on the branch"), "{diff}");
    assert!(!diff.contains("main checkout"), "{diff}");
    no_path_leaked(&event, &[&root, &beside, guard.path()]);

    // A branch with no checkout anywhere is refused rather than answered from the repository's.
    git(&root, &["branch", "feature/DEV-2"]);
    let event = harness
        .run(serde_json::json!({
            "type": "tracker.git.file-diff", "workspaceId": workspace_id, "issueCode": "DEV-2",
            "branch": "feature/DEV-2", "path": "README.md", "side": "worktree",
        }))
        .await;
    assert_eq!(event["type"], "command.rejected", "{event}");
    no_path_leaked(&event, &[&root, &beside, guard.path()]);
}

/// `fetch: true` is network traffic: while the origin is paused, `status` answers the local picture
/// without it. A branch that only the remote has shows up once the pause is lifted.
#[tokio::test]
async fn a_paused_origin_answers_status_without_fetching() {
    let harness = boot().await;
    let (guard, root) = git_project();
    let remote = guard.path().join("relay-canary-remote.git");
    git(guard.path(), &["init", "-q", "--bare", remote.to_str().expect("utf8")]);
    git(&root, &["remote", "add", "origin", remote.to_str().expect("utf8")]);
    git(&root, &["branch", "feature/DEV-1"]);
    git(&root, &["push", "-q", "origin", "feature/DEV-1"]);
    // Only the remote has it now: no local branch, no remote-tracking ref.
    git(&root, &["branch", "-q", "-D", "feature/DEV-1"]);
    git(&root, &["update-ref", "-d", "refs/remotes/origin/feature/DEV-1"]);
    let workspace_id = harness.workspace_at(&root).await;
    let status = serde_json::json!({ "type": "tracker.git.status", "workspaceId": workspace_id, "issueCode": CODE, "fetch": true });

    harness.pauses.set(DEPLOYMENT_A, true);
    let paused = harness.run(status.clone()).await;
    assert_eq!(result_of(&paused)["repos"], serde_json::json!([]), "fetched while paused: {paused}");
    assert_eq!(git_out(&root, &["for-each-ref", "refs/remotes"]), "", "a remote-tracking ref appeared");

    harness.pauses.set(DEPLOYMENT_A, false);
    let fetched = harness.run(status).await;
    let branch = &result_of(&fetched)["repos"][0]["branches"][0];
    assert_eq!(branch["branch"], "feature/DEV-1", "{fetched}");
    assert_eq!(branch["local"], false);
    no_path_leaked(&fetched, &[&root, &remote]);
}

// ---------------------------------------------------------------------------
// tracker.git.run-task
// ---------------------------------------------------------------------------

/// One task per workspace: a second `run-task` while the first runs is refused with a code the page
/// may retry, and the first still finishes.
#[tokio::test]
async fn a_second_task_in_the_same_workspace_waits_its_turn() {
    let harness = boot().await;
    let (_guard, root) = project("{ \"slow\": \"sleep 2\", \"lint\": \"true\" }");
    let workspace_id = harness.workspace_at(&root).await;
    let task = |command: &str| {
        serde_json::json!({ "type": "tracker.git.run-task", "workspaceId": workspace_id, "command": command })
    };

    let (first, second) = tokio::join!(harness.run(task("npm run slow")), async {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        harness.run(task("npm run lint")).await
    });
    rejection(&second, "task_busy");
    assert_eq!(second["retryable"], true, "{second}");
    assert_eq!(result_of(&first)["exitCode"], 0, "{first}");

    let again = harness.run(task("npm run lint")).await;
    assert_eq!(result_of(&again)["exitCode"], 0, "the slot is free once the first ends: {again}");
}

/// A script the project itself declares runs, and its answer carries the output and the exit code —
/// and no directory.
#[tokio::test]
async fn an_allowed_script_runs_and_answers_without_naming_the_directory() {
    let harness = boot().await;
    let (_guard, root) = project("{ \"lint\": \"true\" }");
    let workspace_id = harness.workspace_at(&root).await;

    let event = harness
        .run(serde_json::json!({ "type": "tracker.git.run-task", "workspaceId": workspace_id, "command": "npm run lint" }))
        .await;
    let result = result_of(&event);
    assert_eq!(result["exitCode"], 0, "{event}");
    assert_eq!(result["truncated"], false);
    assert_eq!(result["timedOut"], false);
    assert!(result["durationMs"].is_number(), "{event}");
    assert!(result.get("cwd").is_none(), "{event}");
    no_path_leaked(&event, &[&root]);
}

/// Strings that would each do something if a shell saw them, refused **before a process exists** —
/// asserted on the filesystem, because the reply cannot testify about what already ran.
#[tokio::test]
async fn a_command_outside_the_allow_list_is_refused_before_anything_spawns() {
    let harness = boot().await;
    let (_guard, root) = project("{ \"lint\": \"true\" }");
    let workspace_id = harness.workspace_at(&root).await;
    let marker = root.join("marker.txt");
    std::fs::write(&marker, "still here\n").expect("marker");

    for command in [
        "rm -rf marker.txt",
        "npm run lint; touch shell-marker.txt",
        "echo $(touch subst-marker.txt)",
        "npm run publish-everything",
    ] {
        let event = harness
            .run(serde_json::json!({ "type": "tracker.git.run-task", "workspaceId": workspace_id, "command": command }))
            .await;
        rejection(&event, "task_not_allowed");
        assert_eq!(event["retryable"], false, "{command}: {event}");
        no_path_leaked(&event, &[&root]);
    }

    assert_eq!(std::fs::read_to_string(&marker).expect("read marker"), "still here\n");
    assert!(!root.join("shell-marker.txt").exists(), "a chained command ran: the `;` reached a shell");
    assert!(!root.join("subst-marker.txt").exists(), "a substituted command ran: the `$(…)` reached a shell");
}

/// Running a task and making a branch are new work: a paused origin refuses them as it refuses a
/// new turn, before anything spawns. The reads still answer — the way out of a pause is to look.
#[tokio::test]
async fn a_paused_origin_refuses_the_two_writes_and_still_answers_the_reads() {
    let harness = boot().await;
    let (_guard, root) = git_project();
    let workspace_id = harness.workspace_at(&root).await;
    harness.pauses.set(DEPLOYMENT_A, true);

    let task = harness
        .run(serde_json::json!({ "type": "tracker.git.run-task", "workspaceId": workspace_id, "command": "npm run lint" }))
        .await;
    rejection(&task, "paused");
    let branch = harness
        .run(serde_json::json!({ "type": "tracker.git.create-branch", "workspaceId": workspace_id, "name": "feature/DEV-2" }))
        .await;
    rejection(&branch, "paused");
    assert_eq!(git_out(&root, &["for-each-ref", "--format=%(refname:short)", "refs/heads"]), "main");

    let log = harness.run(serde_json::json!({ "type": "tracker.git.log", "workspaceId": workspace_id })).await;
    assert_eq!(log["type"], "command.completed", "{log}");
    let proposal = harness
        .run(serde_json::json!({
            "type": "tracker.git.propose-file-change", "workspaceId": workspace_id, "path": "README.md", "content": "two\n",
        }))
        .await;
    assert_eq!(proposal["type"], "command.completed", "{proposal}");

    harness.pauses.set(DEPLOYMENT_A, false);
    let task = harness
        .run(serde_json::json!({ "type": "tracker.git.run-task", "workspaceId": workspace_id, "command": "npm run lint" }))
        .await;
    assert_eq!(result_of(&task)["exitCode"], 0, "{task}");
}

// ---------------------------------------------------------------------------
// tracker.git.create-branch
// ---------------------------------------------------------------------------

/// Creating a ref, and only that: the branch exists afterwards, `HEAD` has not moved, and the
/// `base` the command asked for is the one it was cut from.
#[tokio::test]
async fn a_branch_is_created_from_the_base_and_nothing_is_checked_out() {
    let harness = boot().await;
    let (_guard, root) = git_project();
    let workspace_id = harness.workspace_at(&root).await;

    let first = git_out(&root, &["rev-parse", "HEAD"]);
    std::fs::write(root.join("README.md"), "two\n").expect("readme");
    git(&root, &["commit", "-q", "-am", "second"]);
    let second = git_out(&root, &["rev-parse", "HEAD"]);

    let event = harness
        .run(serde_json::json!({
            "type": "tracker.git.create-branch", "workspaceId": workspace_id, "name": "feat/DEV-1284-login", "base": first,
        }))
        .await;
    let result = result_of(&event);
    assert_eq!(result["branch"], "feat/DEV-1284-login");
    assert_eq!(result["alreadyExisted"], false);
    assert!(result.get("cwd").is_none(), "{event}");
    no_path_leaked(&event, &[&root]);

    assert_eq!(git_out(&root, &["rev-parse", "feat/DEV-1284-login"]), first);
    assert_eq!(git_out(&root, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");
    assert_eq!(git_out(&root, &["rev-parse", "HEAD"]), second);

    // A repeat is reported rather than failed — a retry after a dropped reply stays a success.
    let again = harness
        .run(serde_json::json!({ "type": "tracker.git.create-branch", "workspaceId": workspace_id, "name": "feat/DEV-1284-login" }))
        .await;
    assert_eq!(result_of(&again)["alreadyExisted"], true, "{again}");
}

/// A name git would read as something other than a branch, in `name` or in `base`.
#[tokio::test]
async fn a_name_git_would_not_read_as_a_branch_is_refused() {
    let harness = boot().await;
    let (_guard, root) = git_project();
    let workspace_id = harness.workspace_at(&root).await;

    for name in ["../x", "--upload-pack=/bin/sh", "a b", "a..b", "-f"] {
        let event = harness
            .run(serde_json::json!({ "type": "tracker.git.create-branch", "workspaceId": workspace_id, "name": name }))
            .await;
        rejection(&event, "branch_name_invalid");
    }
    let event = harness
        .run(serde_json::json!({
            "type": "tracker.git.create-branch", "workspaceId": workspace_id, "name": "fine-name", "base": "--upload-pack=/bin/sh",
        }))
        .await;
    rejection(&event, "branch_name_invalid");
    assert_eq!(git_out(&root, &["for-each-ref", "--format=%(refname:short)", "refs/heads"]), "main");
}

// ---------------------------------------------------------------------------
// tracker.git.propose-file-change
// ---------------------------------------------------------------------------

/// A proposal is not an application (design §3). The diff is real and the file is not: the bytes on disk after the
/// call are the bytes that were there before it.
#[tokio::test]
async fn a_proposal_answers_a_diff_and_leaves_the_file_alone() {
    let harness = boot().await;
    let (_guard, root) = project("{ \"lint\": \"true\" }");
    let workspace_id = harness.workspace_at(&root).await;
    let target = root.join("src/session.ts");
    let before = "export const TTL_MS = 60_000\nexport const NAME = 'session'\n";
    std::fs::write(&target, before).expect("write target");

    let event = harness
        .run(serde_json::json!({
            "type": "tracker.git.propose-file-change",
            "workspaceId": workspace_id,
            "path": "src/session.ts",
            "content": "export const TTL_MS = 900_000\nexport const NAME = 'session'\n",
        }))
        .await;
    let result = result_of(&event);
    assert_eq!(result["path"], "src/session.ts");
    assert_eq!(result["applied"], false, "a proposal is never a write: {event}");
    assert_eq!(result["isNew"], false);
    assert_eq!((result["addedLines"].as_u64(), result["removedLines"].as_u64()), (Some(1), Some(1)));
    let diff = result["diff"].as_str().expect("a diff");
    assert!(diff.contains("-export const TTL_MS = 60_000"), "{diff}");
    assert!(diff.contains("+export const TTL_MS = 900_000"), "{diff}");
    assert!(result.get("resolvedPath").is_none(), "{event}");
    no_path_leaked(&event, &[&root]);
    assert_eq!(std::fs::read_to_string(&target).expect("read back"), before);
}

/// A path that leaves the workspace, refused before the filesystem is touched.
#[tokio::test]
async fn a_proposed_path_outside_the_workspace_is_refused() {
    let harness = boot().await;
    let (guard, root) = project("{ \"lint\": \"true\" }");
    let workspace_id = harness.workspace_at(&root).await;
    let outside = guard.path().join("outside.txt");
    std::fs::write(&outside, "untouched\n").expect("outside file");

    for path in ["../outside.txt", "src/../../outside.txt", "/etc/passwd"] {
        let event = harness
            .run(serde_json::json!({
                "type": "tracker.git.propose-file-change", "workspaceId": workspace_id, "path": path, "content": "owned\n",
            }))
            .await;
        rejection(&event, "path_outside_workspace");
        no_path_leaked(&event, &[&root]);
    }
    assert_eq!(std::fs::read_to_string(&outside).expect("read back"), "untouched\n");
}

/// Inside the workspace but not proposable: git's own files, by name or through a link, and files
/// git ignores. A proposal answers the current bytes as its `-` side, so naming one would read it.
#[tokio::test]
async fn a_proposal_may_not_read_gits_files_or_ignored_ones() {
    let harness = boot().await;
    let (_guard, root) = git_project();
    std::fs::write(root.join(".gitignore"), ".env\nbuild/\n").expect("gitignore");
    std::fs::write(root.join(".env"), SECRET).expect("env");
    std::fs::create_dir_all(root.join("build")).expect("build");
    std::fs::write(root.join("build/key.pem"), SECRET).expect("key");
    git(&root, &["config", "relay.canary", SECRET]);
    #[cfg(unix)]
    std::os::unix::fs::symlink(root.join(".git"), root.join("gitlink")).expect("link");
    let workspace_id = harness.workspace_at(&root).await;

    let mut refused = vec![".env", "build/key.pem", ".git/config", "src/../.git/config", ".GIT/config"];
    if cfg!(unix) {
        refused.push("gitlink/config");
    }
    for path in refused {
        let event = harness
            .run(serde_json::json!({
                "type": "tracker.git.propose-file-change", "workspaceId": workspace_id, "path": path, "content": "x\n",
            }))
            .await;
        assert_eq!(event["type"], "command.rejected", "{path}: {event}");
        no_path_leaked(&event, &[&root]);
    }
    let event = harness
        .run(serde_json::json!({
            "type": "tracker.git.propose-file-change", "workspaceId": workspace_id, "path": ".env", "content": "x\n",
        }))
        .await;
    rejection(&event, "path_not_allowed");

    // A tracked file still proposes.
    let event = harness
        .run(serde_json::json!({
            "type": "tracker.git.propose-file-change", "workspaceId": workspace_id, "path": "README.md", "content": "two\n",
        }))
        .await;
    assert_eq!(result_of(&event)["addedLines"], 1, "{event}");
}

// ---------------------------------------------------------------------------
// tracker.templates.*
// ---------------------------------------------------------------------------

/// The settings screen's round trip: the list says nothing is edited, a save is read back, the
/// list then says so, "load the default" still answers the shipped text, and another origin's
/// copy is untouched.
#[tokio::test]
async fn a_template_is_saved_per_origin_and_the_default_stays_reachable() {
    let harness = boot().await;

    let listed = harness.run(serde_json::json!({ "type": "tracker.templates.list" })).await;
    assert_eq!(
        result_of(&listed)["templates"],
        serde_json::json!([{ "templateId": "tpl_execute", "kind": "execute", "hasCustom": false }])
    );
    let shipped = harness.run(serde_json::json!({ "type": "tracker.templates.get", "templateId": "execute" })).await;
    let shipped = result_of(&shipped)["body"].as_str().expect("body").to_string();
    assert!(shipped.contains("{{issue.code}}"), "{shipped}");

    let saved = harness
        .run(serde_json::json!({
            "type": "tracker.templates.put", "templateId": "execute", "scope": "user", "body": "## 우리 팀 지침\n",
        }))
        .await;
    assert_eq!(result_of(&saved)["saved"], true, "{saved}");

    let read = harness.run(serde_json::json!({ "type": "tracker.templates.get", "templateId": "tpl_execute" })).await;
    assert_eq!(result_of(&read)["body"], "## 우리 팀 지침\n");
    assert_eq!(result_of(&read)["templateId"], "tpl_execute");
    let listed = harness.run(serde_json::json!({ "type": "tracker.templates.list" })).await;
    assert_eq!(result_of(&listed)["templates"][0]["hasCustom"], true);
    let default = harness
        .run(serde_json::json!({ "type": "tracker.templates.get", "templateId": "execute", "fallbackToDefault": true }))
        .await;
    assert_eq!(result_of(&default)["body"], shipped.as_str());

    // Another origin reads the shipped text: the edit is A's.
    let other = ari_base_lib::tracker::templates::read(harness.ctx.as_ref(), DEPLOYMENT_B, "execute").expect("read B");
    assert_eq!(other, shipped);

    // An unknown kind is refused rather than stored.
    let unknown = harness
        .run(serde_json::json!({ "type": "tracker.templates.put", "templateId": "design", "scope": "user", "body": "x" }))
        .await;
    assert_eq!(unknown["type"], "command.rejected", "{unknown}");
}

/// The page's gate (README §3.6): `capabilities.get` names the group's rows and every command of
/// it, so a page sends a `tracker.*` command only to an app that has it.
#[tokio::test]
async fn the_capability_answer_names_the_rows_and_the_commands() {
    let harness = boot().await;
    let event = harness.run(serde_json::json!({ "type": "capabilities.get" })).await;
    let result = result_of(&event);
    for row in ["tracker.git", "tracker.gitGraph", "tracker.templates"] {
        assert_eq!(result["features"][row], "direct", "{row}: {event}");
    }
    let commands: Vec<&str> = result["commands"].as_array().expect("commands").iter().map(|c| c.as_str().unwrap()).collect();
    for name in [
        "tracker.git.status",
        "tracker.git.diff",
        "tracker.git.stages",
        "tracker.git.changes",
        "tracker.git.file-diff",
        "tracker.git.commit-files",
        "tracker.git.log",
        "tracker.git.run-task",
        "tracker.git.create-branch",
        "tracker.git.propose-file-change",
        "tracker.templates.get",
        "tracker.templates.put",
        "tracker.templates.list",
    ] {
        assert!(commands.contains(&name), "{name}: {commands:?}");
    }
}
