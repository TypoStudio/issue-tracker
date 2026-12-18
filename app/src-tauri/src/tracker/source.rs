//! The tracker's part of 소스 설치 (the base's `standalone::source`): the product's own project,
//! IST, is where the user writes down a change, and an agent makes it in the source folder.
//!
//! While the Standalone server runs from a source install, [`sync`] keeps three things in place on
//! that server: the workspace `<orgId>/IST` mapped to the source folder (no picker: the folder is
//! the app's own install), one personal trigger that hands an IST issue entering 에이전트 작업
//! (`agent_work`) to an agent, and the trigger worker's rule that the folder takes one job at a
//! time, each after a backup of the data. The server makes the project itself on the first source
//! run (`server/start.js`); a project the user deleted is not made again, and then neither is the
//! trigger.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::future::BoxFuture;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::runtime::SharedRuntime;
use crate::standalone::source::{self as base, SourceState};

/// The product's own project, as the server seeds it.
pub const PROJECT: &str = "IST";
/// The status that hands an issue to the agent.
pub const AGENT_STATUS: &str = "agent_work";
/// The personal trigger's name, by which it is found again (and left alone when the user changed
/// it into something else).
pub const TRIGGER_NAME: &str = "소스 설치 · 에이전트 작업 (IST)";
/// How often a missing trigger or workspace is tried again.
const RETRY_EVERY: Duration = Duration::from_secs(60);

async fn api(origin: &str, token: &str, org: Option<&str>, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, String> {
    let base = crate::tracker::net::base_url(origin)?;
    let client = crate::tracker::net::builder().timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
    let mut request = client.request(method, format!("{base}{path}")).bearer_auth(token);
    if let Some(org) = org {
        request = request.header("X-Org-Id", org);
    }
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().await.map_err(|e| e.to_string())?;
    let status = response.status();
    let json: Value = response.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let message = json.get("message").and_then(Value::as_str).unwrap_or_default();
        return Err(format!("{path}: {status} {message}"));
    }
    Ok(json.get("data").cloned().unwrap_or(Value::Null))
}

fn list(value: &Value) -> Vec<Value> {
    value
        .as_array()
        .cloned()
        .or_else(|| ["items", "triggers", "projects"].iter().find_map(|k| value.get(k).and_then(Value::as_array).cloned()))
        .unwrap_or_default()
}

/// The admin's org: its id and slug (`GET /api/orgs/me`, the first that is not the system org).
async fn org_of(origin: &str, token: &str) -> Result<(String, String), String> {
    let orgs = api(origin, token, None, reqwest::Method::GET, "/api/orgs/me", None).await?;
    let own = list(&orgs)
        .into_iter()
        .find(|o| o.get("slug").and_then(Value::as_str) != Some("_"))
        .ok_or("no org")?;
    let id = ["orgId", "id", "OrgID"].iter().find_map(|k| own.get(*k).and_then(Value::as_str)).ok_or("no org id")?;
    let slug = own.get("slug").and_then(Value::as_str).unwrap_or_default();
    Ok((id.to_string(), slug.to_string()))
}

/// The IST project's id, when the org still has it.
async fn project_id(origin: &str, token: &str, org: &str) -> Result<Option<String>, String> {
    let projects = api(origin, token, Some(org), reqwest::Method::GET, "/api/manage/projects", None).await?;
    Ok(list(&projects)
        .into_iter()
        .find(|p| p.get("prefix").and_then(Value::as_str).is_some_and(|x| x.eq_ignore_ascii_case(PROJECT)))
        .and_then(|p| p.get("id").and_then(Value::as_str).map(str::to_string)))
}

/// What the agent is told for each IST job. `{{…}}` are the server's variables;
/// `{{project.sourcePath}}` is the app's, the folder the job runs in.
pub fn prompt() -> String {
    if crate::shell::menu::ui_lang().pick("ko", "en", "en") == "ko" {
        "{{issue.code}} 를 처리하세요: {{issue.title}}\n\n{{issue.description}}\n\n\
         이 작업은 이 앱 자체의 소스 폴더({{project.sourcePath}})에서 합니다(소스 설치).\n\
         - 먼저 AGENTS.md 와 CONTRIBUTING.md 를 읽고 그 규칙을 따르세요.\n\
         - 이슈의 댓글도 이슈트래커 도구로 읽고 반영하세요.\n\
         - 지금 있는 작업 브랜치에서 그대로 작업하세요. 브랜치를 바꾸거나 main·develop 에 커밋하지 마세요.\n\
         - 커밋 메시지에 이슈 키를 넣으세요. 예: feat(web): 버튼 문구 정리 ({{issue.code}})\n\
         - 바꾼 부분의 테스트를 돌려 통과시키세요.\n\
         - 새 데이터베이스 마이그레이션은 되도록 만들지 마세요. 만들면 패키지로 돌아갈 때 백업으로 되돌려야 합니다. 꼭 필요하면 이유를 댓글로 남기세요.\n\
         - push 하거나 PR 을 열지 마세요.\n\
         - 진행 상황과 결과를 이 이슈에 댓글로 남기고, 끝나면 상태를 리뷰 중(review)으로 바꾸세요."
            .to_string()
    } else {
        "Work on {{issue.code}}: {{issue.title}}\n\n{{issue.description}}\n\n\
         This work happens in this app's own source folder ({{project.sourcePath}}), a source install.\n\
         - Read AGENTS.md and CONTRIBUTING.md first and follow their rules.\n\
         - Read the issue's comments too, with the issue tracker tools.\n\
         - Work on the work branch you are on. Do not switch branches or commit to main or develop.\n\
         - Put the issue key in commit messages, e.g. feat(web): tidy the button labels ({{issue.code}})\n\
         - Run the tests for what you changed and make them pass.\n\
         - Avoid new database migrations: with one, going back to the package needs a backup restored. If one is needed, say why in a comment.\n\
         - Do not push or open a pull request.\n\
         - Comment your progress and result on the issue, and when done move it to Review (review)."
            .to_string()
    }
}

/// The runner a new trigger names: Claude Code when it is set up, else the first runner there is.
async fn default_runner(ctx: &SharedRuntime) -> Option<String> {
    let runners = crate::runtime::runners::load(ctx.as_ref()).await.ok()?;
    runners
        .iter()
        .find(|r| r.id().contains("claude"))
        .or_else(|| runners.first())
        .map(|r| r.id().to_string())
}

/// Makes the personal trigger unless one by [`TRIGGER_NAME`] is there. `Ok(false)`: not now (no
/// project, no runner), asked again later.
async fn ensure_trigger(ctx: &SharedRuntime, origin: &str, token: &str, org: &str) -> Result<bool, String> {
    let mine = api(origin, token, Some(org), reqwest::Method::GET, "/api/manage/triggers/me", None).await?;
    if list(&mine).iter().any(|t| t.get("name").and_then(Value::as_str) == Some(TRIGGER_NAME)) {
        return Ok(true);
    }
    let Some(project) = project_id(origin, token, org).await? else {
        return Ok(false);
    };
    let Some(runner) = default_runner(ctx).await else {
        return Ok(false);
    };
    let body = json!({
        "name": TRIGGER_NAME,
        "projectIds": [project],
        "events": ["issue.updated"],
        "filter": { "changes.status.to": AGENT_STATUS },
        "delivery": { "kind": "agent", "agent": { "prompt": prompt(), "runnerId": runner, "permissionMode": "acceptEdits" } },
    });
    api(origin, token, Some(org), reqwest::Method::POST, "/api/manage/triggers/me", Some(body)).await?;
    eprintln!("[standalone] 소스 설치의 에이전트 트리거를 만들었습니다 ({PROJECT})");
    Ok(true)
}

/// What [`sync`] has already done for a (server, folder), so a loop of five seconds asks the server
/// once a minute at most.
#[derive(Default)]
pub struct Synced {
    at: Option<(String, PathBuf)>,
    workspace: Option<String>,
    trigger: bool,
    tried: Option<Instant>,
}

/// Keeps the source install's workspace, trigger and job rule in place on the server at `origin`
/// (org `org`), while that server runs from a source install. Called by `watch_standalone`.
pub async fn sync(
    app: &AppHandle,
    ctx: &SharedRuntime,
    worker: &Arc<crate::tracker::jobs::triggers::TriggerWorker>,
    tokens: &(dyn Fn(&str) -> Option<String> + Send + Sync),
    origin: &str,
    org: &str,
    synced: &mut Synced,
) {
    let Some(layout) = crate::standalone::layout_of(app) else {
        return;
    };
    let Some(source) = base::active(&layout) else {
        if let Some(id) = synced.workspace.take() {
            worker.clear_exclusive(&id);
        }
        *synced = Synced::default();
        return;
    };
    let here = (origin.to_string(), source.dir.clone());
    if synced.at.as_ref() != Some(&here) {
        if let Some(id) = synced.workspace.take() {
            worker.clear_exclusive(&id);
        }
        *synced = Synced { at: Some(here), ..Synced::default() };
    }
    if synced.workspace.is_some() && synced.trigger {
        return;
    }
    if synced.tried.is_some_and(|at| at.elapsed() < RETRY_EVERY) {
        return;
    }
    synced.tried = Some(Instant::now());

    if synced.workspace.is_none() {
        let key = format!("{org}/{PROJECT}");
        // The origin's row every workspace hangs off. A Standalone window's attach makes it too; the
        // source run may come up before any window has.
        if let Err(e) = crate::runtime::origins::ensure_origin(
            ctx.as_ref(),
            origin,
            crate::runtime::origins::TrustKind::Standalone,
            crate::standalone::entry_label(),
        ) {
            eprintln!("[standalone] 단독버전 서버를 기록하지 못했습니다: {e}");
            return;
        }
        match crate::runtime::workspaces::register_app_root(ctx.as_ref(), origin, &key, &source.dir).await {
            Ok(workspace) => {
                let backup_app = app.clone();
                let before: crate::tracker::jobs::triggers::BeforeLaunch = Arc::new(move |_deployment: String| {
                    let app = backup_app.clone();
                    Box::pin(async move { crate::standalone::source::commands::backup_now(&app, "agent").await })
                });
                worker.set_exclusive(&workspace.workspace_id, Some(before));
                synced.workspace = Some(workspace.workspace_id);
            }
            Err(e) => eprintln!("[standalone] 소스 폴더를 {key} 작업 폴더로 등록하지 못했습니다: {}", e.message()),
        }
    }
    if !synced.trigger {
        let Some(token) = tokens(origin) else {
            return;
        };
        match ensure_trigger(ctx, origin, &token, org).await {
            Ok(done) => synced.trigger = done,
            Err(e) => eprintln!("[standalone] 소스 설치의 에이전트 트리거를 만들지 못했습니다: {e}"),
        }
    }
}

/// The product's answers to the base's source install.
pub struct Feature {
    pub app: AppHandle,
}

impl Feature {
    fn token(&self, origin: &str) -> Result<String, String> {
        crate::standalone::token_for(&self.app, origin).ok_or_else(|| "단독버전 서버가 실행 중이 아닙니다".to_string())
    }
}

impl base::Feature for Feature {
    /// The new-issue page on IST, with the user as assignee: a personal trigger fires only on its
    /// owner's issues.
    fn new_issue_path(&self, origin: String) -> BoxFuture<'static, Result<String, String>> {
        let token = self.token(&origin);
        Box::pin(async move {
            let token = token?;
            let (_, slug) = org_of(&origin, &token).await?;
            Ok(format!("/{slug}/issues/new?project={PROJECT}&assignee=me"))
        })
    }

    /// An IST issue describing the conflict, assigned to the user and moved to 에이전트 작업, so
    /// the trigger hands it on. Answers the issue's page.
    fn conflict_to_agent(&self, origin: String, detail: String) -> BoxFuture<'static, Result<String, String>> {
        let token = self.token(&origin);
        let app = self.app.clone();
        Box::pin(async move {
            let token = token?;
            let (org, slug) = org_of(&origin, &token).await?;
            let project = project_id(&origin, &token, &org).await?.ok_or_else(|| {
                crate::shell::menu::ui_lang().pick("IST 프로젝트가 없습니다", "There is no IST project", "IST プロジェクトがありません").to_string()
            })?;
            let me = api(&origin, &token, Some(&org), reqwest::Method::GET, "/api/auth/me", None).await?;
            let me = me.get("user").cloned().unwrap_or(me);
            let user = ["userId", "UserID", "id"].iter().find_map(|k| me.get(*k).and_then(Value::as_str)).unwrap_or_default().to_string();
            if user.is_empty() {
                return Err("no user".to_string());
            }
            let lang = crate::shell::menu::ui_lang();
            let title = lang.pick("소스 업데이트 충돌 해결", "Resolve the source update conflict", "ソース更新の競合を解決").to_string();
            let description = format!(
                "{}\n\n```\n{detail}\n```\n\n{}",
                lang.pick(
                    "공식 저장소의 main 을 작업 브랜치에 합치다가 충돌이 나서, 앱이 합치기를 되돌렸습니다.",
                    "Merging the official repository's main into the work branch conflicted, so the app took the merge back.",
                    "公式リポジトリの main を作業ブランチにマージしたところ競合したため、アプリがマージを取り消しました。",
                ),
                lang.pick(
                    "작업 브랜치에서 `git merge --no-edit upstream/main` 을 다시 하고, 충돌을 양쪽 의도를 살려 풀어 커밋하세요. 리베이스나 강제 push 는 하지 마세요. 테스트를 돌리고, 끝나면 리뷰 중으로 옮기세요. 그 뒤 단독버전 화면의 소스 실행 카드에서 다시 빌드합니다.",
                    "On the work branch, run `git merge --no-edit upstream/main` again, resolve the conflicts keeping both sides' intent, and commit. No rebase, no force push. Run the tests and move this to Review when done. The source run card on the Standalone page then rebuilds.",
                    "作業ブランチで `git merge --no-edit upstream/main` をもう一度行い、双方の意図を生かして競合を解決しコミットしてください。リベースや強制 push はしないでください。テストを実行し、終わったらレビュー中に移してください。",
                ),
            );
            let created = api(
                &origin,
                &token,
                Some(&org),
                reqwest::Method::POST,
                "/api/manage/issues",
                Some(json!({
                    "projectId": project, "title": title, "description": description, "type": "task",
                    "status": "planned", "priority": "high", "assigneeId": user, "assigneeIds": [user],
                })),
            )
            .await?;
            let id = created.get("id").and_then(Value::as_str).ok_or("no issue id")?;
            let code = created.get("code").and_then(Value::as_str).unwrap_or_default().to_string();
            api(&origin, &token, Some(&org), reqwest::Method::PATCH, &format!("/api/manage/issues/{project}/{id}"), Some(json!({ "status": AGENT_STATUS }))).await?;
            // The queue is read now rather than at the end of the wait.
            if let Some(worker) = app.try_state::<SharedRuntime>().and_then(|ctx| crate::tracker::jobs::of(ctx.inner())).and_then(|w| w.trigger_worker()) {
                worker.poll_now(&origin);
            }
            Ok(format!("/{slug}/issues/{code}"))
        })
    }
}

/// Hands the product's part to the base, once at startup.
pub fn install(app: &AppHandle) {
    base::set_feature(Box::new(Feature { app: app.clone() }));
}

/// Whether `dir` is the folder of the source install `state` describes (for tests and callers that
/// hold a state already).
pub fn is_source_folder(state: &SourceState, dir: &std::path::Path) -> bool {
    state.dir.canonicalize().ok().zip(dir.canonicalize().ok()).is_some_and(|(a, b)| a == b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_prompt_names_the_rules_and_the_folder() {
        let prompt = prompt();
        for needle in ["{{issue.code}}", "{{project.sourcePath}}", "AGENTS.md", "CONTRIBUTING.md", "review"] {
            assert!(prompt.contains(needle), "{needle}");
        }
    }

    #[test]
    fn a_list_is_read_in_the_shapes_the_server_answers() {
        assert_eq!(list(&json!([{ "a": 1 }])).len(), 1);
        assert_eq!(list(&json!({ "items": [1, 2] })).len(), 2);
        assert_eq!(list(&json!({ "triggers": [1] })).len(), 1);
        assert!(list(&Value::Null).is_empty());
    }
}
