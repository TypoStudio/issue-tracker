<p align="center">
  <img src="web/public/logo.svg" width="64" height="64" alt="Simple Issue Tracker のロゴ">
</p>

<h1 align="center">Simple Issue Tracker</h1>

<p align="center"><b>チームと AI エージェントが並んで働く、セルフホスト型の課題トラッカー。</b></p>

<p align="center">課題、リリース、ドキュメント、カスタマーサポートを一か所にまとめます。内蔵の MCP サーバーを通じて、Claude Code や Codex などのエージェントが課題を読み、更新できます。エージェントが書き込める範囲はトークンで決まり、変更はすべて課題の履歴に残ります。</p>

<p align="center">
  <a href="#クイックスタート"><b>クイックスタート</b></a> ·
  <a href="https://demo.sitk.app/_/GUIDE"><b>ライブデモ</b></a> ·
  <a href="https://github.com/TypoStudio/issue-tracker-desktop/releases/latest"><b>アプリをダウンロード</b></a> ·
  <a href="https://sitk.app">sitk.app</a> ·
  <a href="#機能">機能</a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.ja.md">日本語</a>
</p>

<p align="center">
  <a href="#ライセンス"><img src="https://img.shields.io/badge/license-AGPL--3.0-555" alt="ライセンス: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/Docker-compose-2496ED?logo=docker&logoColor=white" alt="Docker Compose">
  <img src="https://img.shields.io/badge/MCP-server-555" alt="MCP サーバー">
  <img src="https://img.shields.io/badge/app-macOS%20%7C%20Windows-555" alt="macOS・Windows 向けデスクトップアプリ">
  <a href="https://www.opensourcealternatives.to"><img src="https://www.opensourcealternatives.to/badge-osa.svg" alt="Open Source Alternatives に掲載されました" height="20"></a>
</p>

<p align="center">
  <img src="guides/images/demo.gif" alt="デスクトップアプリのエージェント、ダッシュボード、課題、クイック検索、タイムライン" width="900">
</p>

## クイックスタート

**サーバーで、Docker を使って。** クローンもビルドも不要です。イメージは ghcr.io から取得します。

```bash
curl -fsSLO https://raw.githubusercontent.com/TypoStudio/issue-tracker/main/docker-compose.prod.yml
printf 'APP_URL=http://localhost\nPOSTGRES_PASSWORD=%s\nJWT_SECRET=%s\n' $(openssl rand -hex 24) $(openssl rand -hex 32) > .env.prod
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
```

http://localhost を開いてサインアップしてください。最初に登録したアカウントがマスターユーザーになり、サンプルプロジェクトとガイドが作成されます。ポート 80 が使用中なら、`.env.prod` に `HTTP_PORT=8080` を追加し、`APP_URL` も `http://localhost:8080` にしてください。独自ドメイン、HTTPS、バックアップについては [本番環境](#本番環境-dockercoolifyrailway) を参照してください。

**サーバーなしで、自分のコンピューターで。** macOS・Windows 向けの [デスクトップアプリをダウンロード](https://github.com/TypoStudio/issue-tracker-desktop/releases/latest) し、アプリから **スタンドアロン版** をインストールします（Apple Silicon Mac または Windows x64）。サーバーもサインアップもログインも不要で、課題はこのコンピューターにだけ保存されます。そのあと [AI エージェントを接続](#ai-エージェントを接続する) してください。

**ライセンスの要点:** [AGPL-3.0](#ライセンス) のオープンソースです。個人でも会社でも、あらゆる目的で使用、セルフホスト、改変、再配布できます。ただし、配布する場合や、改変したバージョンをネットワーク越しに他者へ提供する場合は、そのソースコードを同じライセンスで公開する必要があります。

## 主な特徴

Jira のような使い慣れたワークフローを、煩雑さなしで利用できます。

- **セルフホスト:** `docker compose up` だけでスタック全体が起動します。DynamoDB または PostgreSQL、S3 または Silo（MinIO 互換）を利用できます。クラウドアカウントは不要です。
- **絞り込まれたワークフロー:** プロジェクト、課題、サブ課題、リリース、チーム、ガントタイムライン、クエリ DSL 付きの `Cmd+K` クイック検索を備えています。読み取り専用の公開プロジェクトと機密プロジェクトにも対応します。
- **エージェントネイティブ:** MCP サーバーを内蔵し、ユーザーごとの API トークン、OAuth デバイスフロー、リモート MCP コネクタ向けの OAuth 2.1（PKCE）、Webhook とトリガーを提供します。エージェント実行による書き込みは人が承認してから反映され、MCP や API からの直接の書き込みはトークンのスコープとプロジェクトのアクセス権の範囲内に限られます。
- **マルチテナント:** 組織ごとのロール、チーム単位のプロジェクトアクセス、組織ごとに分離された監査ログ、顧客連絡先の個人情報マスキングを備えています。
- **標準機能が充実:** バージョンとバックリンク付きのドキュメント、カスタマーサポート（アカウント、連絡先、チケット、SLA）、Slack・Google Chat・Chatto・メールへの通知、プラグインテーマとアイコンパック、韓国語・英語・日本語 UI を備えています。
- **Git 連携とデータ移行:** 7 つの Git サービスの PR、コミット、ブランチを課題にリンクでき、課題、プロジェクト、ドキュメントスペース、組織全体を `.itk` ファイルとしてエクスポート／インポートできます。
- **任意の AWS デプロイ:** マネージドなホスティングが必要なときは、ワンショットのスクリプトで Lambda、API Gateway、CloudFront、S3、DynamoDB をプロビジョニングします。

機能の一覧は、下の [機能](#機能) セクションにあります。サーバーなしで単独で使う場合や、お使いのコンピューター上の AI エージェントを接続する場合は、[デスクトップアプリとスタンドアロン版](#デスクトップアプリとスタンドアロン版) を参照してください。

## スクリーンショット

| | |
|:---:|:---:|
| <img src="guides/images/screenshots/02-issues.png" alt="サイドパネル付きの課題"><br>一覧を離れずに、サイドパネルで課題の閲覧と編集ができます。 | <img src="guides/images/screenshots/03-timeline.png" alt="タイムライン"><br>課題とリリースを 1 つのガントチャートに表示します。 |
| <img src="guides/images/screenshots/04-releases.png" alt="リリース"><br>課題をリリースにまとめ、未完了のものを確認できます。 | <img src="guides/images/screenshots/05-docs.png" alt="ドキュメント"><br>ページツリーとバージョン履歴を備えたプロジェクトドキュメント。 |
| <img src="guides/images/screenshots/06-search.png" alt="クイック検索"><br>`Cmd+K` のクイック検索で、課題、ドキュメント、リリース、メニューを横断して検索できます。 | <img src="guides/images/screenshots/07-dark.png" alt="ダークモード"><br>ライトモードとダークモード、さらにテーマとアイコンパックに対応します。 |
| <img src="guides/images/screenshots/08-agent.png" alt="デスクトップアプリでのエージェントとの会話"><br>デスクトップアプリは、お使いのコンピューター上で AI エージェントを動かし、課題に対して作業させます。 | <img src="guides/images/screenshots/09-agent-settings.png" alt="デスクトップアプリの AI エージェント設定"><br>Claude Code、Codex、Ollama、API キー、内蔵のローカルモデルから選べます。 |

画面はサンプルデータです。

## はじめに

### Docker（推奨）

ここではソースから開発用スタックをビルドします。クローンもビルドもせず、公開済みイメージをそのまま実行したい場合は、[本番環境](#本番環境-dockercoolifyrailway) に進んでください。

```bash
git clone https://github.com/TypoStudio/issue-tracker.git
cd issue-tracker
cp .env.example .env
docker compose up --build
```

`init` コンテナが初回起動時にテーブルとバケットを作成して終了します。`api` と `web` の準備ができたら、次の URL にアクセスできます。

| サービス | URL |
|---|---|
| Web アプリ | http://localhost:5173 |
| API + Swagger UI | http://localhost:4000/api/docs |
| Mailpit（送信メールの保管） | http://localhost:8025 |
| Silo コンソール | http://localhost:9001 |

最初にサインアップしたアカウントがマスターユーザーとなり、自動的に承認されます。このアカウントには、サンプルプロジェクト、サンプルリリース、およびプロジェクトドキュメントとして書かれた 11 ページのガイドが用意されます。

DynamoDB Local の代わりに PostgreSQL を使うには、`.env` で `DB_BACKEND=postgres` を設定し、プロファイルを指定して起動します。

```bash
docker compose --profile postgres up --build
```

停止するには `docker compose down` を実行します（データボリュームも削除するには `-v` を付けます）。

### Docker を使わない場合

バックエンドのサービスだけを起動し、API と Web はネイティブで実行します。

```bash
docker compose up dynamodb-local silo init

cd api && npm install && cp .env.example .env && npm run dev   # http://localhost:4000
cd web && yarn && yarn dev                                     # http://localhost:5173
```

`api/.env.example` はダミーの認証情報で DynamoDB Local と Silo を指しているため、実際の AWS アカウントには何も送信されません。マネージドの DynamoDB と S3 を使うには、`api/.env` のエンドポイントと認証情報を変更してください。

### 本番環境: Docker、Coolify、Railway

上記のスタックは開発用です。実際のデプロイでは、3 つのコンテナ（web、api、PostgreSQL）を 1 つのアドレスで動かし、アップロードされたファイルはボリュームに保存します。web と api のイメージは ghcr.io で公開されており、サインインなしで pull できます。

| イメージ | 内容 |
|---|---|
| [`ghcr.io/typostudio/issue-tracker-web`](https://github.com/TypoStudio/issue-tracker/pkgs/container/issue-tracker-web) | Caddy 配下のビルド済み Web アプリ |
| [`ghcr.io/typostudio/issue-tracker-api`](https://github.com/TypoStudio/issue-tracker/pkgs/container/issue-tracker-api) | API サーバー |

どちらも `linux/amd64` と `linux/arm64` 向けにビルドされています。タグは `latest`、または両イメージ共通のリリース日（例: `2026.12.11`）です。

サーバーに必要なのは 2 つのファイルだけで、リポジトリのクローンは不要です。

```bash
mkdir issue-tracker && cd issue-tracker
curl -fsSLO https://raw.githubusercontent.com/TypoStudio/issue-tracker/main/docker-compose.prod.yml
curl -fsSL -o .env.prod https://raw.githubusercontent.com/TypoStudio/issue-tracker/main/docker/env.example
# set APP_URL, POSTGRES_PASSWORD and JWT_SECRET in .env.prod, then:
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
```

スタックはポート 80 で待ち受け、最初にサインアップしたアカウントがマスターユーザーになります。リポジトリをクローンしている場合は、`cp docker/env.example .env.prod` で 2 つのダウンロードを置き換えられます。リポジトリからイメージをビルドするには、`-f docker-compose.build.yml` と `--build` を追加します。Coolify では `docker-compose.coolify.yml`（公開イメージ）または `docker-compose.coolify.build.yml`（フォークからビルド）を使い、Railway でも同じ 2 つのイメージを実行できます。手順、設定、バックアップについては [docs/public/deploy-docker.md](docs/public/deploy-docker.md) を参照してください。

### AWS Lambda（任意）

```bash
cp deploy.example.sh deploy.sh
cp deploy.example.env deploy.acme.env   # fill in AWS_PROFILE, region, stage
./deploy.sh deploy.acme.env
```

このスクリプトは冪等で、Secrets Manager 上の JWT シークレットを含め、すべてをプロビジョニングします。前提条件、設定リファレンス、カスタムドメイン、ロールバックについては、下の [AWS Lambda へのデプロイ](#任意-aws-lambda-へのデプロイ) で説明しています。

## デスクトップアプリとスタンドアロン版

インストーラーとパッケージは、このリポジトリではなく、以下の 2 つのリポジトリからリリースされます。ソースコードはすべてこのリポジトリにあります。

| | 概要 | 入手先 | ソース |
|---|---|---|---|
| **Simple Issue Tracker**<br>（デスクトップアプリ） | macOS と Windows 向けのアプリです。複数の Issue Tracker サーバーを登録して開けるほか、このコンピューターにインストールされているコーディングエージェントやローカルモデルをトラッカーに接続できます。 | [issue-tracker-desktop のリリース](https://github.com/TypoStudio/issue-tracker-desktop/releases/latest) | `app/` |
| **スタンドアロン版** | デスクトップアプリのアドオンです。API、組み込み PostgreSQL、Web アプリを `127.0.0.1` で動かすため、サーバー、サインアップ、ログインなしで単独でトラッカーを使えます。課題、ドキュメント、添付ファイルはこのコンピューターに保存されます。 | デスクトップアプリの **Manage standalone** からインストールします。アプリが [issue-tracker-standalone](https://github.com/TypoStudio/issue-tracker-standalone) のリリースからダウンロードし、署名を検証します。 | `server/` |

- 対応プラットフォーム: デスクトップアプリは macOS 10.15 以降（Apple Silicon と Intel）と Windows x64、スタンドアロン版は macOS（Apple Silicon）と Windows x64 で動作します。
- インストール後は、アプリがアップデートを確認し、各ダウンロードの署名を検証してからインストールします。
- 機能とインストール手順は、各リポジトリの README（[デスクトップアプリ](https://github.com/TypoStudio/issue-tracker-desktop#readme)、[スタンドアロン版](https://github.com/TypoStudio/issue-tracker-standalone#readme)）と [Windows インストールガイド](guides/install-windows.ko.md)（韓国語）にあります。スタンドアロン版の README には、サーバー版と比べてスタンドアロン版にない機能も記載されています。
- 自分でビルドしてリリースするには、`app/README-release.md`（アプリ）と `server/README.md`（スタンドアロン版パッケージ）を参照してください。
- 開発環境なしでリリース版アプリから機能を変更するには、アプリのスタンドアロン版画面で **機能を直せるようにインストール** を使います（アプリ 0.3.16 以降）。アプリがこのリポジトリを取得し、Node・yarn・git をインストールしてビルドし、あなたのコピーをスタンドアロン版として実行します。変更したい内容を IST プロジェクトに課題として登録すると、このコンピューターのコーディングエージェントが変更します。
- デスクトップアプリは [Ari Base](https://github.com/TypoStudio/ari-base) のフォークで、そのエージェント機能は Ari Base のソースをこのリポジトリにマージしたものです。アプリをビルドまたは変更する前に、[デスクトップアプリと Ari Base](#デスクトップアプリと-ari-base) を読んでください。

## AI エージェントを接続する

どのデプロイでも、`/.well-known/issue-tracker-agent.json` でディスカバリーマニフェストを公開し、独自のオンボーディング CLI をホストしています。Claude Code（または任意の MCP クライアント）を、お使いのインスタンスに向けてください。

```bash
# one command: device-flow sign-in in the browser, then `claude mcp add` is printed for you
npx -y https://issues.example.com/agent/cli.tgz connect https://issues.example.com

# or wire it up by hand with a token from Settings > Agents
claude mcp add issue-tracker --transport http https://issues.example.com/api/mcp \
  --header "Authorization: Bearer $IT_TOKEN"
```

トークンには、承認画面でユーザーがチェックしたスコープ（`issues:read`、`issues:write`、`comments:write` など）だけが付与され、**Settings > Agents** でいつでも取り消せます。

MCP サーバーは 45 個のツール、4 個のリソーステンプレート、8 個のプロンプトを提供します。

- **課題:** `search_issues`、`get_issue`、`list_project_issues`、`create_issue`、`add_comment`、`create_suggestion`、`list_triage_inbox`、`list_blocked_issues`、`find_my_overdue_issues`、`attach_file`、`download_attachment`
- **プロジェクトとリリース:** `list_projects`、`list_releases`、`get_dashboard_stats`、`get_workload`、`summarize_project`
- **ドキュメント:** `list_docs`、`search_docs`、`get_doc`、`get_doc_by_code`、`create_doc`、`update_doc`、`list_doc_comments`、`add_doc_comment`
- **カスタマーサポート:** 読み取り `list_accounts`、`get_account`、`get_contact`、`list_taxonomies`、`list_resolutions`、`list_statuses`、`get_crm_stats` · 書き込み `create_ticket`、`create_account`、`create_contact`、`create_taxonomy`、`create_status`
- **拡張機能:** `install_plugin`、`update_plugin_bundle`、`save_plugin_draft`、`get_plugin_source`
- **アカウントとアプリの設定:** `get_password_reset_link`、`set_desktop_app`
- **ワークインテント:** `triage_inbox`、`propose_status_transition`、`apply_intent` — 書き込みは提案として保存され、人が Web アプリで承認した後にのみ適用されます
- **リソーステンプレート:** `issue-tracker://issue/{code}`、`issue-tracker://project/{prefix}`、`issue-tracker://doc/{code}`、`issue-tracker://space/{spaceId}`
- **プロンプト:** `triage-issue`、`release-notes`、`summarize-thread`、`summarize-doc`、`review-doc`、`issue-to-doc`、`build-plugin`、`convert-to-plugin`

Claude Desktop などのリモート MCP コネクタは、OAuth 2.1 の認可コード + PKCE で接続できます（動的クライアント登録は `POST /api/oauth/register`、同意画面は `/oauth/authorize`、トークンは `POST /api/oauth/token`）。

エージェントによる書き込み操作が、実際の書き込み経路に直接到達することはありません。各実行は、計画、ツール呼び出し、結果、承認者を記録し、適用済みの実行はドライラン プレビューの後で元に戻せます。

## API

Web アプリが行うすべての操作は、`/api` 配下の REST API を通じて実行されます。Swagger UI は `/api/docs` で提供されます。

```bash
# per-user API token from Profile > API tokens (itk_...)
export IT_TOKEN=itk_xxxxxxxx_yyyyyyyy

# an issue by code
curl -H "Authorization: Bearer $IT_TOKEN" https://issues.example.com/api/issues/APP-12

# cross-project search, server-paged
curl -H "Authorization: Bearer $IT_TOKEN" \
  "https://issues.example.com/api/manage/issues/search?status=in_progress&priority=high&pageSize=20"
```

レスポンスは共通のエンベロープ `{ success, data?, message?, error?: { code } }` を使います。プロジェクトの Webhook と複数プロジェクトにまたがるトリガーは、`issue.*`、`comment.added`、`release.completed` イベントを、Slack、Discord、Google Chat、Chatto、または署名付きシークレットを持つ任意のカスタムエンドポイントに送信します。

## 機能

公開コードベース（`api/src/routes`·`controllers`·`services` と
`web/src/views`·`components`·`stores`）に基づく機能カタログの全体です。実際に使われるパスは `/api/manage` ルーターです
（`/api/manage` では `X-Org-Id` ヘッダーで組織スコープを指定します）。

### 認証 / セッション
- ID/パスワードによるサインアップ·ログイン（`POST /api/auth/signup`、`/login`）。最初のユーザーが
  マスターとなり自動的に承認されます。以降のサインアップは、管理者が承認する（`approved`）まで
  ブロックされます
- Google OAuth（`POST /api/auth/google`）と Slack OAuth/OpenID
  （`POST /api/auth/slack`。`SLACK_CLIENT_ID/_SECRET` を設定すると有効になり、
  `slackUserId`/`slackTeamId` を紐付けます）
- JWT（`{ sub, name, email, tokenVersion }`）と、`tokenVersion` に基づく強制
  ログアウト — 単一デバイス（`/logout`）またはすべてのデバイス（`/logout-all`）。パスワードの変更/リセットでは
  `tokenVersion` を更新し、既存のトークンを無効化します
- ユーザーごとの API トークン（`itk_<tokenId>_<secret>`）の作成/一覧/失効
  （`/api/auth/me/tokens`）。有効期限は `never`/`30d`/`90d`/`1y`/任意の ISO 形式。sha256 で
  保存され、`Authorization: Bearer itk_...` として利用できます
- パスワードリセット（リクエスト/確定）と、認証済みユーザー向けのセルフサービス用リセットリンク
  （MCP で使用）
- メール送信の抽象化（`emailService`）— SES または SMTP（nodemailer。MailHog/Mailpit/Gmail）
- CLI/デスクトップアプリのオンボーディング向けの OAuth 2.0 デバイス認可グラント（RFC 8628）。
  Web 上（`/oauth/device`）で承認/拒否します
- リモート MCP コネクタ向けの、動的クライアント登録を伴う OAuth 2.1 認可コード + PKCE
  （`POST /api/oauth/register`·`/authorize`·`/token`、同意画面
  `/oauth/authorize`）。`/api/mcp` は未認証のリクエストに対し、
  `.well-known/oauth-protected-resource` の場所を返します

#### サードパーティアプリを接続する

CLI や AI クライアントは、ユーザーにパスワードのコピーやトークンの手動作成を求めることなく
接続できます。クライアントはまず有効期間の短いデバイスコードをリクエストし、その後
ブラウザーでトラッカーを開きます。ユーザーがサインインすると、承認画面にアプリの名前、
発行元、検証済みかどうか、そしてリクエストされたすべての権限が表示されます。
これらはすべて、リクエスト開始時にサーバーが記録した内容から読み取られ、URL からは
読み取られません。ユーザーは許可する権限にチェックを入れ、承認または拒否します。

承認が記録するのは同意のみです。トークンはクライアントがデバイスコードを交換した時点で発行され、
チェックされた権限だけを持ち、一度だけ返され、
有限のスケジュールで失効します。

クライアントはサーバー側に登録されます。デプロイ時に共有シークレットが設定されているクライアントは**検証済み**となり、
すべての呼び出しで自身を証明する必要があります。それ以外のクライアントは承認画面で**未検証**と表示され、
特権スコープ（`issues:delete`、`webhooks:admin`、`triggers:admin`、
`agents:admin`、`config:admin`、`widget:admin`、`triggers:me`）を一切リクエストできません。これにより、プログラムが広く知られた
`client_id` を名乗って、管理者権限をひそかに取得することはできません。`agents:jobs:update` は、サーバーがエージェントのジョブごとに
発行するトークン専用で、ユーザーやクライアントがリクエストすることはできません。

クライアントに必要な最小限のスコープセットを使用してください。たとえば、読み取り専用のアシスタントには `issues:read`、
コメントを追加するアシスタントには `issues:read comments:write` を使います。生のトークンは発行時にクライアントにのみ表示されます。
OS のキーチェーンまたは安全な環境変数に保存し、ソース管理には決して含めないでください。デバイスフローで発行されたすべてのトークンには、
どのクライアントが保持しているか、いつ同意が与えられたかが記録され、
ユーザーは **設定 > エージェント** からいつでも失効できます。失効するとクライアントは
直ちにアクセスできなくなります。同梱のオンボーディング CLI には、具体的な
デバイスフローのエンドポイントが記載されており、対応クライアント向けの接続コマンドを生成できます。

### ユーザー / プロフィール
- 自分のプロフィールの表示/編集（`GET/PATCH /api/auth/me`）：名前、メールアドレス、電話番号、
  ロケール（`ko`/`en`/`ja`）、タイムゾーン、個人用 Webhook、Slack DM の切り替え
- パスワード変更（`/me/password`）、アカウント削除（`DELETE /me`）
- プロフィール写真のアップロード（S3 の署名付き PUT/GET）
- ユーザーごとのテーマ/モード/アイコン（`themeId`/`themeMode`/`iconId`）。サイレント PATCH で同期されます
- プロフィール > 設定：サインイン後のランディングページ（ダッシュボード、プロフィール、自分の To Do、自分の進行中、
  課題一覧）、課題の開き方（自動、モーダル、ページ）、稼働日
- PWA インストールプロンプト（`PwaInstallPrompt.vue`。ブラウザーの `beforeinstallprompt` イベントに基づく）
- マスターの権限：ユーザーの一覧/詳細、アカウントの作成·承認·無効化、ロール
  変更、チーム割り当て、パスワードの強制リセット
- **メンバーの削除 = 組織からの除外/脱退（アーカイブ）。非破壊的です** —
  「削除」はアカウントの完全削除ではなく、組織のメンバーシップを脱退済みとして記録します。
  担当した/作成した課題、コメント、アクティビティログは保持され、脱退した
  ユーザーは課題ビューに「脱退したメンバー」（専用のアバター）として表示され続け、
  検索も可能です。複数の組織に所属している場合は現在の組織からのみ除外されます。
  最後の組織だった場合は、アカウントのサインインがブロックされます。復元と完全削除（作業履歴が
  ゼロの場合のみ）は **組織設定 > メンバー >
  アーカイブ済み** から行えます。実行できるのは **マスター·オーナーまたは platform_admin** のみです（ユーザー/リーダーは不可）。
  エンドポイント：`DELETE /api/orgs/:orgId/members/:userId`（脱退）、
  `POST .../restore`、`DELETE .../purge`（完全削除。作業履歴がゼロの場合のみ）。

### ロール / 権限
- 組織ごとのグレード `userRole`（master/leader/user）はメンバーシップに保存されます。
  リーダーは自分のプロジェクトにスコープが限定され、マスターは組織内で制限がありません
- プラットフォームのグレード `platformRole`（platform_admin/platform_user）は、組織の
  作成/アーカイブ/削除に使用します。付与できるのは `platform_admin` のみです（マスターは不可）
- 組織のグレード `orgRole`（owner/member）。組織情報·スラッグ·メンバーのロール変更は
  オーナー専用で、最後のオーナーは降格できません
- ミドルウェアによるガード：`requireRole`、`requireProjectAccess`、`requireScope`
- API トークンのスコープ（`api/src/config/scopes.js`）：`issues:read|write|delete`、`comments:write`、
  `webhooks:admin`、`triggers:admin`、`agents:admin`、`config:admin`、`widget:admin`、
  `triggers:me`、`agents:jobs:update`（削除はデフォルトでソフトデリートで、ハードデリートには
  `issues:delete` が必要です）。`triggers:me` を使うと、ユーザーは自分のコンピューターでプロンプトを実行する
  個人用トリガーを作成できるため、`triggers:admin` とは分けています。`agents:jobs:update` は、
  サーバーがエージェントの 1 つのジョブのために発行する有効期間の短いトークンに属し、そのジョブの進捗の
  報告のみを許可します

### 組織（マルチテナント）
- 作成（platform_admin）/ 編集（名前、アバターの色/画像）/ アーカイブ（元に戻せます）
  / ハードデリート（バッチ処理による進捗表示と S3 バックアップを伴うカスケード削除）
- スラッグの変更（オーナー）。旧スラッグ向けにリダイレクト期間を設けます
- 招待 — メール（`/api/auth/invite`）、スラッグ形式のサインアップリンク（`/<slug>/signup`）、スラッグによる
  セルフ参加、オーナー側からのメンバー追加
- 自分のメンバーシップ（`/api/orgs/me`）。組織の切り替えは、すべての
  `/api/manage` リクエストの `X-Org-Id` ヘッダーで行います
- **組織ごとのメンバープロフィール** — 表示名、色、アバターを組織ごとに保存します。
  未設定の場合はグローバルプロフィールにフォールバックします
- **組織ごとのグレード** — `userRole` をメンバーシップに保存します。別の組織に参加した場合は
  デフォルトで `user` になります（グレードは継承されません）
- **アクセスモデル C** — 実効的なプロジェクトアクセス = （自分のチームが所有するプロジェクト）∪
  （明示的な `projectIds`）。`softOrgContext` はユーザーの `projectIds` をこの
  和集合に展開します。マスター/platform_admin は制限されません

### 課題
- 課題の CRUD、1 階層のサブ課題（親への移動/親からの切り離し）、コメント、
  添付ファイル、タグ
- 自動採番コード：トップレベルは `<PREFIX>-<n>`、サブ課題は `<parentCode>-<m>`。削除による
  欠番は正常な動作です
- 複数の担当者、単一の報告者、ウォッチャー、開始日/期限日、優先度、ステータス、
  タイプ、カテゴリ、見積もりポイント
- カスタムのステータス/タイプのオプション（色、順序、完了カテゴリ）と、カスタムフィールドの
  定義/検証
- 課題の別プロジェクトへの移動（PK の移動 + サブ課題 + コードのプレフィックス再付与）
- リンク/関連（ブロック/重複 …）と、逆引き（GSI1）およびブロックされている
  課題の一覧。相互参照（`[[FON-123]]`）は双方向に同期されます
- 変更提案（エージェント/人間が直接編集する代わりに提案し、承認/却下する）、
  コメントへのリアクション
- 延期/再開（スヌーズ）と、トリアージ受信箱（`status=triage`）
- Jira Wiki マークアップ → HTML、インライン画像アップロードに対応したリッチエディター。エディターは
  リッチ / Markdown / Jira / HTML のモードを切り替えられます
- 任意の時点に戻せる課題の変更履歴（`GET /issues/:projectId/:issueId/history`、
  `POST .../revert`）
- リッチエディターに Markdown を貼り付けると、見出し、リスト、テーブル、
  リンク、コードブロックが書式付きの内容に変換されます
- 冪等性（`Idempotency-Key`）、楽観的並行制御（`ETag`/`If-Match`）、
  フィールドの射影（`?fields=`）、カーソルページネーション
- 検索 DSL — `status:`、`assignee:`、日付トークンを `keyword` 内で解析します

### 検索 / 統計 / 画面
- `GET /api/manage/issues/project/:projectId` — プロジェクトごとのページング検索
  （全件の配列は `?all=true`）
- `GET /api/manage/issues/search` — プロジェクト横断のページング検索
- 共通のクエリキー：`keyword, assigneeId, type, priority, status, tag, sortBy,
  sortOrder, startBefore, endAfter, releaseId, parentId, includeSubIssues, …`
- `GET /api/manage/stats/dashboard` — 合計、優先度別、プロジェクトステータス別、
  担当者別、リリース別、緊急、最近
- `GET /api/manage/stats/sidebar` — 期限間近/期限超過/今週/未割り当てと、
  担当者ごとのワークロード
- タグ：一覧、件数サマリー、削除。コード/プレフィックスのショートカット（`/api/issues/:code`、
  `/api/projects/:prefix`）
- クイック検索パレット（`Cmd/Ctrl+K`。サイドバーの**クイック検索**ボタンからも開けます）— 1 つの入力欄で
  課題、ドキュメント、プロジェクト、リリース、メンバー、メニューのルート、コマンドを横断して検索できます。
  課題コード（`APP-12`）を入力すると、サーバーへの往復なしで直接その課題に移動し、
  数字だけ（`12`）の場合はコード番号が一致する課題が上位に表示されます。`>` でコマンドモード
  （新規課題、自分の課題、ライト/ダーク、組織の切り替え）に切り替わり、`d ` はドキュメントのみを検索し、
  `key:value` トークンはそのフィルターで課題一覧を開きます。
  最近選択した項目はブラウザーごとに保持されます
- パレットと課題一覧画面で共通の検索 DSL：`status:`、`assignee:me`、
  `priority:`、`type:`、`tag:`、`release:`、`created:>7d`、`updated:<30d`、
  `due:<2026-12-31`、`blocked:true`、`deferred:true`
- ダッシュボード：合計、今週作成、期限間近、期限超過、未割り当て、リリースのカード。
  プロジェクトステータス、優先度別の未完了課題、チームのワークロード、本日のアクティブ、期限間近、今後の
  リリース、最近のアクティビティ。カードをクリックすると、該当する課題がポップアップで開きます
- 課題一覧（`/issues`）：サーバー側ページングによる検索、列ヘッダーのフィルター（`HeaderFilter`）、課題の詳細を
  モーダルまたはページで表示（プロフィール設定）、一覧の下部に Excel（xlsx）ダウンロード — 氏名を含むため、
  監査ログに記録される理由の入力が求められます。API には課題の一括エンドポイント
  （`POST /issues/bulk`）がありますが、Web の一覧には一括編集画面はありません
- タイムライン（`/gantt`）：タイムラインとカレンダーのモード、担当者別のグループ化、遅延のみのフィルター、リリースの
  バー（1 行にまとめるか、リリースごとに展開）、祝日と週末の網掛け、バーのドラッグによる
  日程変更
- リリース（`/releases`）：すべて / 計画中 / 進行中 / リリース済みのタブ、カードごとの遅延読み込み、リリースごとの
  公開フラグ
- チームのワークロード（`/team`）：メンバーごとの課題。公開ビューでは鍵のお知らせのみが表示されます
- エージェントの作業（`/agents`）、通知の受信箱（ヘッダーのベル：未読マーク、既読にする）、ドキュメント、
  ユーザープロフィール、デスクトップアプリのダウンロード（`/downloads`）

### ドキュメント
- 組織全体のスペース（`org`）と、プロジェクトごとに 1 つのスペース。ページはツリー構造になり、ドラッグして並べ替えや
  親の付け替えができます（`POST /api/documents/docs/reorder`）。ページはスペース間で移動できます（`.../move`）
- 共有リンクにはドキュメントコード（`DEV-1`、`ORG-3`）を使用します（`GET /api/documents/code/:code`）
- 保存のたびにバージョンが保持されます。バージョンの一覧表示、閲覧、差分表示、復元ができます（`/versions`、`/restore`）。
  バックリンク（`/backlinks`）
- コメント（編集、削除）、`@name` によるメンション通知、コメントの添付ファイル、ページの添付ファイル。
  ページへの高評価/低評価のリアクション
- 公開範囲は `org`/`team`/`private`（`team` ではチームの一覧を指定します）、タグ、ドキュメント検索（`/docs/search`）
- 公開プロジェクトの `org` 公開のドキュメントは、サインインなしで読み取り専用として閲覧できます。組織スペースは
  公開されることはありません
- MCP のドキュメントツール、リソース、プロンプトにより、エージェントが読み書きできます
  （`list_docs`、`get_doc`、`create_doc`、`update_doc`、`list_doc_comments`、`add_doc_comment`、…）
- ドキュメントスペース全体の `.itk` 形式でのエクスポートとインポートについては、[インポート / エクスポート](#インポート--エクスポート)を参照してください

### スケジューリング / 1 日のワークロード上限
- 各課題には作業時間（`workMinutes`、`1d` = 8 時間）があります。担当者の 1 日の合計が
  組織の**1 日あたりの上限**（デフォルト 8 時間、**組織設定 › 稼働日と祝日**）を超える場合、優先度の低い
  作業が後ろにずれます。保存する前に、何が移動するかを正確に確認できます
- 1 日の稼働可能量は個人ごとに決まります。週の稼働日と日付ごとの休暇（全日 / 半日 / 4 分の 1 日の休み、
  または追加の稼働日）は **プロフィール › 設定 › 稼働日** で設定します。メンバーについては、マスター、リーダー、組織管理者が
  **ユーザー管理** で設定できます。組織の祝日は年ごとに
  [Nager.Date](https://nagerholidays.com/) からインポートされ、編集もできます
- 最初に移動する対象：優先度の低いもの、次に割り当てが早いもの。進行中とレビュー中の課題は
  動きません。後ろにずれた課題は、その日にまだ余裕があれば開始日を維持して終了日が延び、
  合計時間は変わらず、ずれは後続の日にも連鎖します。**タイムライン**上で赤い `+1d` マーカーが付き、
  原因となった課題が履歴に記録されます
- スケジュールが変わるあらゆる場面でチェックされます：課題フォーム、自分に割り当て、**課題**の担当者メニュー、
  **タイムライン**でのバーのドラッグ、**拡張機能**（トラッカーがダイアログを表示します）
- API：`POST /api/manage/workload/plan` でプレビュー、`POST /api/manage/workload/apply` でずらしを適用します。
  API トークン（REST、MCP、トリガー）によるリクエストで 1 日が上限を超える場合は保存されず、
  プランとともに `409 WORKLOAD_CONFIRM_REQUIRED` が返ります。その場合は
  `workloadConfirm: "apply"`（プランどおりにずらす）または `"keep"`（保存して超過のままにする）を付けて再送します

```bash
# 1st call: refused with the plan
curl -X POST -H "Authorization: Bearer $IT_TOKEN" -H "Content-Type: application/json" \
  -d '{"projectId":"<id>","title":"Hotfix","priority":"urgent","assigneeIds":["<user>"],
       "startDate":"2026-12-14","endDate":"2026-12-14","workMinutes":240}' \
  https://issues.example.com/api/manage/issues
# → 409 { error: { code: "WORKLOAD_CONFIRM_REQUIRED" }, data: { workload: { moves: [...] } } }

# 2nd call: same body + "workloadConfirm": "apply"  → 201, the others are pushed
```

### プロジェクト / チーム / リリース
- チームの CRUD + 並び順、ユーザーとチームの対応付け、チームごとの色。チームは
  1 つの組織に属し、プロジェクトはチームから組織を継承します
- プロジェクトの CRUD + 並び順（名前、プレフィックス、色、`webhookUrl`、アップロード上限、チーム）、
  作成者/更新者の記録付き
- プロジェクトのアーカイブ（ソフト、元に戻せます）+ ハードパージ（件数のプレビュー、バッチによるパージ）
- リリースの CRUD、課題のグループ化、完了（`/complete`）
- **公開プロジェクト** — プロジェクト設定で `isPublicReadable` をオンにすると、サインインなしで
  読み取り専用として開けます：課題（`/<org slug>/public/<prefix>`）、ダッシュボード、タイムライン、リリース、
  ドキュメント。`/api/public/*` で提供され、非公開のプロジェクトと存在しないプロジェクトはどちらも 404 を返します。
  `isPublic` が付いたリリースと、`org` 公開のドキュメントのみが表示され、匿名のクエリには担当者や報告者による
  フィルターがありません。チームのワークロードには鍵のお知らせのみが表示されます
- **機密プロジェクト** — プロジェクト設定で `confidential` をオンにすると、サーバーが課題を
  1 行ずつフィルターします（`issueVisibility.js`）。マスター、platform_admin、組織のオーナー/管理者はすべてを閲覧でき、
  リーダーは同じチームのメンバーが報告した課題を閲覧でき、それ以外のユーザーは自分が
  報告した課題のみ閲覧できます。報告者は自分の課題を編集できますが、削除はプロジェクトのチームが担います。
  オフの場合はフィルターが適用されません

### カスタマーサポート（CRM）
- プロジェクトテンプレート `crm` — 会社（取引先）がないとチケットを作成できません。初回作成時に分類と
  ステータスを投入しますが、既存のものは上書きしません
- 会社と担当者連絡先の CRUD（`/api/manage/accounts`。削除はマスター専用で、課題が参照している間は 409 を返します）、
  および電話番号・氏名・メールアドレスで受付フォームから逆引きする機能（`/api/manage/contacts/lookup`）
- 分類: チャネル、サービス種別、受付種別、解決方法、原因。組織が編集します（マスター）。集計用に、受付種別には
  `isFault` フラグ、解決方法には `isTransfer` フラグがあります
- SLA: 受付種別ごとの初回応答目標と解決目標（分）。`pausesSla` を持つステータス（保留）では時計が止まり、
  完了からの再オープンでは再オープン回数が加算されます。SLA レコードはサーバーだけが書き込みます（`crmSla.js`）
- CRM ダッシュボード（`/api/manage/stats/crm`）: 受付、解決、未解決、移管、障害率、平均解決時間、
  初回応答と解決の SLA 達成率、再オープン率を、チャネル・サービス種別・会社・大分類ごとに集計します。月次 CSV ダウンロードあり
- 開発課題へのエスカレーション（`POST /issues/:projectId/:issueId/escalate`）: 担当者の氏名・電話番号・
  メールアドレスは開発課題に渡りません。開発課題では会社名とチケットコードだけで顧客を識別します。
  チケット本文は `includeDescription` を選んだときだけコピーされます。チケットは移管ステータスに移り、
  開発課題から `blocks` としてリンクされます。その課題が完了すると、リンクされたチケットに通知されます
- 個人情報のマスキング: 一覧レスポンスの担当者の氏名・電話番号・メールアドレスは、サーバー側でマスク済みで返されます
  （`홍*동`、`010-****-5678`、`gi*****@example.com`）。単一レコードの参照、マスク解除（`?reveal=1&reason=`）、
  エクスポートはいずれも理由が必須で、その理由は監査ログに保存されます（`privacyAudit.js`）
- CRM プロジェクトの `.itk` エクスポート／インポートには、会社、担当者連絡先、SLA レコードが含まれます

### Git 連携
- 7 つのサービスに対応: GitHub、GitLab、Gitea、Gogs、Gitee、Bitbucket、Azure DevOps
  （`gitIntegration/providers/`）。マスターが Git 連携画面（`/settings/git`）でリポジトリ、シークレット、トークン、
  対象プロジェクトを登録します
- Webhook 受信エンドポイント `POST /api/git/:provider/webhook` は送信元を検証します。GitHub と Bitbucket は HMAC
  `X-Hub-Signature-256`、Gitea と Gogs は HMAC 署名ヘッダー、GitLab と Gitee はシークレットトークンヘッダー、
  Azure DevOps は Basic 認証です。シークレットがない場合は拒否します
- PR/MR のタイトル、コミットメッセージ、ブランチ名に課題コード（`APP-12`）が含まれていると、その PR、コミット、
  ブランチが課題にリンクされ、アクティビティログに記録されます（`GET /api/git/refs`）
- `close/closes/closed`、`fix/fixes/fixed`、`resolve/resolves/resolved` の後に課題コードが続くと、ステータスマップに
  従って課題が移動します。マップのキーは 4 つ（PR オープン、PR マージ、PR クローズ、コミット）で、空のキーは何も移動しません
- ブランチ名テンプレート（`{code}`、`{slug}`、`{type}`。デフォルトは `{code}-{slug}`）と、課題からのブランチ作成
  （`POST /api/git/integrations/:id/branch`）。トークンが必要です。6 つのプロバイダーが実装しており、Azure DevOps は
  未対応です。課題が指定のステータスに移ったときに自動でブランチを作成することもできます（`autoBranchStatus`）
- トークンを設定すると、リンクされた PR に「Linked to issue …」コメントを投稿します（ベストエフォート、プロバイダーごと）
- 課題には、リンクされた PR、コミット、ブランチが表示されます（`GitRefSection`）。デスクトップアプリを接続している場合は、
  ローカルブランチの状態と、ローカルリポジトリの Git グラフおよび差分も表示されます
- DynamoDB と PostgreSQL のどちらのストレージでも動作します。スタンドアロン版ではこの画面は非表示です

### インポート / エクスポート
- `.itk` はブラウザーが生成して開く zip です（`manifest.json` + `data/*.json` + `files/`）。内容は分割してアップロードされるため、
  API のボディ上限は適用されません
- 4 つの単位があります: 単一の課題（`GET /issues/:projectId/:issueId/export`）、プロジェクト（課題、リリース、設定、CRM を含む）、
  ドキュメントスペース、組織全体（`/api/manage/transfer/{issues,projects,docs,org}/*`）。プロジェクトとドキュメントスペースには
  マスターまたはリーダーが必要で、組織にはオーナー/管理者を兼ねるマスターが必要です
- 何かを書き込む前に、プレビューで検証結果を確認できます。ファイル内のユーザーは現在のメンバーに対応付けられ（`mapping.users`）、
  ステータス、タイプ、優先度、解決状況、カスタムフィールドの値は、こちら側の値に対応付けられます
- プロジェクトまたはドキュメントスペースのインポートは分割して実行され、中断しても再開できます（`resume`）。プロジェクト、
  ドキュメントスペース、組織のインポートは、そのインポートで作成したものを取り消せます（`abort`、ダイアログの「元に戻す」）
- エクスポート時、個人情報は「氏名のみ」「氏名 + メールアドレス」「匿名化」から選択でき、その理由は監査ログに記録されます
- 単一の課題は PDF としてもエクスポートでき、課題一覧は Excel（xlsx）としてダウンロードできます
- 他のトラッカーのファイルを取り込むインポーターはなく、インポートできるのは `.itk` だけです

### ステータス / タイプ / カスタムフィールドの設定
- ステータスオプションの CRUD と並べ替え（`/config/statuses`） — 色、順序、完了カテゴリ
- 課題タイプオプションの CRUD と並べ替え（`/config/types`）
- カスタムフィールド定義の CRUD（`/config/custom-fields`）
- アップロード上限のメタデータ（`/config/upload-limit`）、管理者向け使用状況（`/admin/usage`）

### 監査 / アクティビティログ
- ユーザー、組織、プロジェクト、チーム、ステータス、課題タイプのイベントを、それぞれ
  `orgId`・`actor`・`ip`・`userAgent` とともに記録します
- 課題ごとのアクティビティログ（イベントソーシング） — 課題/プロジェクトのタイムライン
- **組織の分離** — `orgId` により、その組織のイベントだけが表示されます。組織に依存しない
  イベント（ログインなど）はメンバーごとに表示されます
- 照会 API: グローバル（マスター）、組織単位（オーナー/platform_admin）、ユーザー単位、本人
- CSV エクスポート — ローカル時刻、最大 1,000 行

### 通知
- アプリ内キュー — 課題の作成/更新/担当者変更/ステータス変更/ウォッチャー/リリース、コメント、
  メンションの通知。一覧 / 未読数 / 既読化
- Google Chat Webhook — プロジェクトごと（`webhookUrl`）のカード通知
- Slack DM — `SLACK_BOT_TOKEN` とユーザーの `slackUserId` を設定し、`slackNotifyEnabled` で切り替えます
- 個人 Webhook — ユーザー自身のイベントを、そのユーザーの `webhookUrl` にプッシュします
- Chatto 個人通知 — プロフィールにサーバー URL、ボットトークン、ルーム ID を設定すると、ConnectRPC
  `CreateMessage` で 1 行のテキストが送信されます（`chattoNotifyEnabled` で切り替え。トークンは
  サーバー内にとどまります）
- メール — 24 種類のメールテンプレート（サインアップ、承認、パスワードリセット、招待、課題の作成・更新・
  削除・担当者割り当て・メンション・コメント・リンク、ドキュメントのコメントとメンション、リリース、添付ファイル、エージェントの
  リスクとレポート）を、メールテンプレート画面（`/settings/email-templates`、オーナー）で組織ごと・言語（ko/en）ごとに
  編集します。各テンプレートは無効化、プレビュー、テスト送信ができます（`/api/manage/config/email-templates`）。
  送信言語は組織の言語（`emailLang`）で決まります
- メールは SES または SMTP で送信され、実行時に選択します。プラットフォーム管理者が送信方式と SMTP 接続を保存します
  （`/api/manage/config/mail-transport`。SMTP パスワードは暗号化して保存されます）。何も保存されていない場合は
  `MAIL_TRANSPORT` と `SMTP_*` 環境変数に従い、どちらもなければ何も送信せず、ログだけを出力します。
  組織ごとの SMTP 設定はありません

### プロジェクト Webhook / トリガー
- プロジェクト Webhook（`webhookService`） — プロジェクトごとに登録/削除します。イベント:
  `issue.created/updated/deleted`、`comment.added`、`release.completed`、
  `issue.linked/unlinked/unblocked`
- トリガー（`triggerService`、マスター） — 複数プロジェクト対応、シークレット署名、配信
  履歴、テスト発火。イベントは Webhook のイベントに加えて `release.created/updated/deleted`、
  `attachment.added/removed`、`agent.risk_detected`、`agent.report_ready` で、フィルター条件
  （例: `attachment.mime`）を設定できます
- トリガーの配信種別: Webhook（出力アダプター `tracker-v1`、`slack`、`discord`、`google-chat`、
  `chatto`、`custom`）、メール（to、cc、件名、`{{variable}}` 置換に対応した本文）、エージェント
  （個人トリガー、後述）
- 送信先 URL のホストチェックと、毎分の送信上限（`TRIGGER_RATE_LIMIT_PER_MIN`、デフォルト 60）が
  適用されます

### 個人トリガー
- ユーザーが自分のルールを作成します（`/api/manage/triggers/me`、トークンスコープ `triggers:me`、画面
  `PersonalTriggerPanel`）。課題やリリースのイベントなどがフィルターに一致すると、サーバーはオーナーのキューに
  ジョブを積みます
- サーバーからユーザーのコンピューターには到達できないため、デスクトップアプリがジョブを取得（`claim`）し、
  ローカルのエージェントで実行して、進捗を報告します（`PATCH /triggers/me/jobs/:id`）
- 安全対策: ジョブの生成時と取得時の両方で、オーナーの現在のロールとプロジェクトへのアクセス権を確認します。取得したジョブは
  5 分のリースを更新し続ける必要があり、報告が途絶えたジョブは失敗扱いとなって再実行されません。エージェントの書き込みが
  別のトリガーを発火させる連鎖は深さ 3 で遮断されます。各ルールにはクールダウン（デフォルト 6 時間）があり、
  キューに入ったジョブは 7 日で期限切れになります
- 各ルールでは、プロンプト（最大 8000 文字）、ランナー、権限モード、モデル、課題の既存セッションを
  継続するかどうかを設定します

### 拡張機能
- **拡張機能** — オーナーと管理者が `組織設定 > 拡張機能` で、マニフェストと単一ファイルの HTML ページをインストールします。
  インストール設定で、利用できる対象（チーム、ユーザー）と対象プロジェクトを選びます。対象のユーザーには、サイドバーの **拡張機能** セクションの下にメニューが表示されます。ページは
  `srcdoc` + sandbox の iframe（オペークオリジン、外部呼び出しは CSP でブロック）内で動作し、ホストがメッセージブリッジ
  （`/api/plugins/*`）を通じて、ページに代わって API を呼び出します。
- エージェントは MCP プロンプト `convert-to-plugin` で HTML アーティファクトを変換し、`install_plugin` でアップロードします。
  その結果は保留中のインストールとなり、管理者の承認が必要です。サンプル: `組織設定 > 拡張機能 > サンプルとマニフェスト形式`（ソース `web/src/plugins-host/samples/design-request/`）。

### サイトウィジェット
顧客の管理画面に `<script>` タグを 1 つ置くだけで、その画面から課題を収集できます。
`widget.js` は**コピーして配置するファイルではなく、このトラッカーが配信するアドレス**です。そのため、
トラッカーを更新すると、それを埋め込んでいるすべてのページのウィジェットも更新されます。

**1) ウィジェットを作成する**: `組織 > サイトウィジェット`（オーナー/管理者）で作成します。
- **プロジェクト** — ウィジェット経由で登録された課題の保存先（1 プロジェクト）
- **許可するオリジン** — 埋め込み先ページの**正確な**オリジン。ワイルドカードは使えません:
  `https://admin.example.com`、開発中は `http://localhost:3000` のようにポートも含めます。
  一覧にないサイトは、キーをコピーしてもトークンを取得できません。
- **デフォルトのタイプ / 優先度 / タグ**、および **URL ルール**（クエリを無視、パス内の ID をまとめる）
- 保存すると、キー（`wk_…`）と、そのまま使えるインストール用スニペットが表示されます。

**2) インストールする**: `</body>` の直前に置きます。
```html
<script src="https://issue.example.com/widget.js" data-key="wk_..." async></script>
```
`src` は**このトラッカー自身のアドレス**です。
- 本番: `https://<tracker-domain>/widget.js`
- 開発（`yarn dev` または docker compose）: `http://localhost:5173/widget.js`

**3) 使い方** — ボタンは右下に表示されます。
- 初回は、同意ポップアップでユーザーがサインインします（組織メンバーのみ。課題の閲覧、課題の登録、
  コメントが可能。有効期間は 30 日）。
- **このページに、自分が報告した課題、担当している課題、ウォッチしている課題がない**場合は、報告フォームがすぐに開きます。
  タイトル、詳細、優先度、タイプを入力します。URL、ページタイトル、ビューポート、ブラウザーは自動で添付されます。
- **スクリーンショットは要求に応じて撮影されます** — `Select area`（範囲をドラッグして選択）または `Whole page`
  （スクロールで隠れている部分を含む）。`Attach a file` では、ログなどを併せて添付できます
  （1 ファイル 5MB、最大 5 ファイル）。スクリーンショットは本文にもそのまま挿入されるため、その下に
  説明を書けます。
- それ以外の場合は、一覧が先に表示されます（ステータス、解決状況、自分との関係）。行を開くと
  詳細（本文、添付ファイル、**コメント**）が表示されます。
- 次回訪問時、自分の課題がその後クローズされていれば、ボタンに印が付き、お知らせが表示されます。
- 一覧の末尾には、使用中のアカウントが表示されます。ここに **Sign out** があり、ローカルの情報を消すだけでなく、発行済みの
  トークンを失効させます。そのため、共有マシンでアカウントを切り替えても、何も残りません。

**スクリーンショットに書き込む。** 添付ファイル一覧の鉛筆アイコンで、エディターが**ウィンドウ全体**に開きます。
問題の場所は、長い説明よりも 1 つの四角で早く伝わります。
- **画像上をドラッグして赤い枠を描きます。** 必要なだけ描けます。
- **枠をドラッグして移動**し、角のハンドルで**リサイズ**し、× で削除します。
- 上部のアイコンは**元に戻す**と**すべて消去**です。
- **Apply** で書き込みを画像に焼き込みます。トラッカー、メール、エクスポートのいずれでも同じ
  画像が表示され、読み手が解釈し直す必要はありません。書き込み前のオリジナルは保持されず、
  本文にすでに挿入されているコピーも、書き込み済みのものに置き換わります。

**キャプチャしたくないものを隠す。** 個人情報を含む要素に `data-it-mask` を付けると、
スクリーンショットから完全に除外されます。
```html
<td data-it-mask>010-1234-5678</td>
```

**ホストページ API**（`window.ItWidget`）
```js
ItWidget.open()                               // open without the button
ItWidget.open(myReportButton)                 // open under your own button, anchored to it
ItWidget.close()
ItWidget.setContext({ tenant: 'acme', build: '2026.09.1' })  // recorded on every report
ItWidget.mask('.customer-phone, .ssn')        // hide by selector when you cannot edit the markup
```

**デスクトップアプリでは**、管理画面をそこで開いた場合（`組織 > サイトウィジェット` の「デスクトップで開く」）、
詳細画面の **エージェントに相談** が、ページと課題のコンテキストをローカルのエージェントとの会話に渡します。
入力されるのはプロンプトだけで、送信するかどうかはユーザーが決めます。

**注意事項**
- パネルはトラッカーのオリジン上の iframe なので、顧客のページにトークンは保存されず、
  そのページで XSS が起きても取得されません。
- キャプチャには `modern-screenshot`（SVG foreignObject）を使用しており、クロスオリジンの画像や Web フォントは
  描画されない場合があります。目的は画面を認識できるようにすることです。プレビューを確認し、撮り直すか破棄してください。
- ウィジェット経由で登録された課題は、ほかの課題とまったく同じように通知、ログ記録、トリガー発火の対象になります。
- DynamoDB と PostgreSQL のどちらのストレージでも動作します。スタンドアロン版では非表示です。

### 添付ファイル
- S3 の署名付き PUT/GET + マルチパートの直接アップロード、エディターのインライン画像
- ファイルごとのメタデータ、ファイル数の上限、プロジェクトごとのサイズ上限（デフォルト 3 MB、最大
  `MAX_UPLOAD_MB`、デフォルト 50 MB）

### エージェント / MCP（AI 連携）
- ボット（エージェント）アカウントの作成/一覧/無効化（`/api/auth/agents`、マスター）。新しいエージェントのトークンは、
  それを使ってエージェントを接続する方法（MCP アドレス、ヘッダー、OAuth）とともに表示されます
- エージェントのマニフェスト、クォータ、ガイド、プロンプト、コンテキスト（`/api/agent/*`）
- インテントカタログと単一のディスパッチャー（`/api/agent/intents`） —
  `summarizeProject`、`triageInbox`、`updateIssueFields`。実行の追跡と
  取り消しに対応
- レート制限（毎分、人間 600 / エージェント 300）と月次の呼び出し量計測
- MCP HTTP トランスポート（JSON-RPC 2.0、`POST /api/mcp`、Bearer 認証） — 45 個のツール、
  4 つのリソーステンプレート（課題、プロジェクト、ドキュメント、スペース）、8 個のプロンプト
- **AI 作業エージェント（AIW）** — フローティングのエージェントボタン、課題ビュー、クイック検索から、
  自然言語で質問できます。現在の組織内を検索・移動でき、回答は Markdown で表示され、会話は
  ブラウザーにローカル保存されます
- **承認ファーストの変更** — エージェントの書き込み操作は、保存された提案になります。
  何かが変更される前に、人が承認または却下する必要があります。実行には、計画、ツール呼び出し、結果、承認者、
  アクティビティログの `actorRunId` が記録され、適用済みの実行にはドライランの取り消しプレビューを利用できます
- 組み込みの作業インテントは、課題/プロジェクト/組織の要約、セマンティック課題検索と関連課題の発見、
  リスクとブロッカーの確認、トリアージ、週次レポート、作業概況、課題の分解提案、課題の作成、
  課題フィールドの更新をカバーします。スケジュールされたチェックは読み取り専用で、
  `agent.risk_detected` / `agent.report_ready` トリガーを発火できます
- モデル使用量、ツール/スコープの権限、実行の上限、ガイド、プロンプト、動的コンテキストは
  API から利用できます。ローカルのコーディングエージェントによる作業は、デスクトップアプリから利用できます。
- サーバーモデル: `AI_PROVIDER=cloud`（デフォルト、Anthropic API）は `ANTHROPIC_API_KEY` を設定すると有効になります。
  モデル、長さ、推論の強度は `AI_MODEL`、`AI_MAX_TOKENS`、`AI_EFFORT` で指定します（`services/modelProvider/`）。
  実行の上限は `AI_RUN_TOKEN_BUDGET`（デフォルト 200,000 トークン）と `AI_RUN_MAX_STEPS`（デフォルト 12）です。
  モデルが設定されていない場合、AI の入口は非表示になります
- トークン使用量は、呼び出しごとに組織、ユーザー、月単位で集計されます（`aiUsageService`）。課金や
  クレジットの差し引きはありません
- ツールは、読み取り、書き込み、外部送信のいずれかに分類され、権限画面に表示されます
  （`toolScopeService`）。外部にデータを送信するツールには、明示的な承認が必要です
- デスクトップアプリのローカルエージェントとサーバーの間には、リレー（`/api/agent/relay`。`RELAY_AGENT_ENABLED=true` のときだけ
  有効）があります。コマンドとイベントは AES-256-GCM で暗号化され、サーバーは復号できません
  （`protocol/README.md`）。サーバーは経路制御、認可の確認、使用量の集計、30 日間のデータ保持だけを行います

#### AIW のワークフローと安全境界

1. **コンテキストを付けて質問する。** エージェントは、フローティングボタン、課題、
   クイック検索から利用できます。クライアントは現在のルート、プロジェクト、
   課題コードを送信し、サーバーは有効な組織、呼び出し元の
   権限、チームの指示、個人の指示を補います。有効な組織の外は
   検索できません。
2. **調査して画面遷移を提案する。** 通常の質問は読み取り専用です。
   モデルはプロダクトと同じインテントカタログと課題フィルターのルールを使い、
   ルート/フィルターを提案することがあります。その遷移は、ユーザーが承諾する必要があります。
   データを読み取るだけのターンでも、ツール呼び出し、トークン使用量、結果、
   エラーを含む実行レコードが残ります。
3. **要求された変更をプレビューする。** 書き込み可能なインテントは、
   ユーザーがオプトインするまで利用できません。オプトインしても、AIW はドライランとしてのみ実行し、
   プレビューとともに変更不可の提案を保存します。モデルが実際の書き込み操作への
   経路を得ることはありません。
4. **人による判断と監査。** 承認すると、保存された提案がそのまま適用されます。
   却下すると何も適用されません。承認した人がアクティビティの実行者であり続け、
   実行 ID が、適用されたすべてのイベントを対応する AIW の実行に結び付けます。取り消しは
   まずプレビューされます。トラッカーの外にデータを送信しうるツールは、
   権限ビューで別に分類され、明示的な承認が必要です。

ブラウザーでは、設定されたサーバー側モデルがトラッカーのデータを扱います。
オプションのデスクトップアプリ **Simple Issue Tracker** は、ローカルのコーディングエージェントによる作業を加えます。
サーバーモデルもデスクトップアプリも設定されていない場合、AI の入口は表示されません。

### デスクトップアプリ — Simple Issue Tracker
- オプション、macOS と Windows 対応。ソースは `app/`（Tauri v2 + Rust）、インストーラーと
  アップデートは [`TypoStudio/issue-tracker-desktop` のリリース](https://github.com/TypoStudio/issue-tracker-desktop/releases/latest)から入手できます。組織のオーナーは
  **組織設定**にダウンロードリンクを置くこともでき、ダウンロード画面に表示されます。
- 初めて使う人向けの Windows インストールガイド（韓国語、スクリーンショット付き）:
  [guides/install-windows.ko.md](guides/install-windows.ko.md)。
- この Issue Tracker のデプロイ先の URL を追加し、アプリのタブでサインインします。そのウィンドウは、
  ペアリング手順なしで同じコンピューター上のエージェントに接続するため、ローカルで設定した
  コーディングエージェントが、マッピングされたチェックアウトで作業できます。完了した作業と承認
  リクエストは Web アプリに表示されます。通常のブラウザーでも、一度ペアリングすれば（「このコンピューターを接続」）、
  このコンピューターのエージェントを使えます。
  エージェントがインストールされていない場合は、組織ドキュメントの **AI エージェントのインストールガイド**で
  インストール方法を確認できます。
- **スタンドアロン版**は、サーバーなしでトラッカーを使うためのアプリのオプションのアドオンです。
  アプリがパッケージ（`server/`: API + 組み込み Postgres + Web）をダウンロードし、
  `127.0.0.1` で実行します。ログイン画面はなく、課題、ドキュメント、添付ファイルは
  そのコンピューターに保存されたままです。
- **機能を自分で変更する（ソースインストール）:** スタンドアロン版の画面の **機能を直せるようにインストール** は、
  リリースパッケージの代わりにこのリポジトリのチェックアウトからスタンドアロン版をビルドして実行します。アプリが
  リポジトリを取得して専用の作業ブランチを作るか、既存のフォルダーを接続します。作業ブランチの名前はアプリ 0.3.17 から **詳細設定** で決められ、インストール後は **その他** の **作業ブランチを変更** で変えられます。IST プロジェクトが用意され、そこで
  **Agent working** の状態に移した課題は、そのチェックアウトで作業するコーディングエージェントに渡されます。作業の前には
  毎回データをバックアップします。**ソースを更新** は公式の `main` をマージし（変更は元のソースと分けて保存され、
  更新は元に戻せます）、**パッケージに戻す** でリリースに戻ります
  （`app/src-tauri/src/base/standalone/source/`、`app/src-tauri/src/tracker/source.rs`）
- **エージェントの自動検出:** インストール済みのコーディングエージェント CLI（Claude Code、Codex CLI、Gemini CLI、Aider、
  Cursor Agent、GitHub Copilot CLI など）とローカルモデルサーバー（Ollama、LM Studio、llama.cpp、
  Jan、LocalAI）を見つけ、ランナーとして登録します（`app/src-tauri/src/base/runtime/runners.rs`）。
  カスタムランナーも追加できます
- **組み込みローカルモデル:** カタログまたは Hugging Face から GGUF チャットモデルをダウンロードし、
  ローカルサーバーとして実行します。コンピューター上にすでにある GGUF ファイルも使えます
  （`base/localmodel/`）。Hugging Face 全体を検索でき、LoRA アダプターも使えます。作業フォルダーを
  選んだチャットでは、チャットの権限モードに従ってそのフォルダーのファイルを読み、検索し、編集します
  （`base/runtime/toolhost/folder.rs`）
- **承認プロンプト:** エージェントがツールの権限を求めると、アプリがそのリクエストを保存し、
  Web アプリで許可または拒否します。回答があるまで待機し、書き込み/実行系のツールは、このコンピューターで
  許可されるまでブラウザーから承認できません
- **自動判断モード:** チャットモードの**自動判断**と**確認しない**では、日常的な課題作業（フィールドの変更、
  コメント、課題の作成、作業の開始）がプロンプトなしで実行されます。サーバーは各ツールとインテントの
  リスクを示します（`_meta.risk`、`toolScopeService`）。削除、アカウント、設定、外部への送信は
  引き続き確認されます（**確認しない**では拒否されます）
- **作業フォルダーとローカル git:** プロジェクトをローカルのチェックアウトフォルダーにマッピングし、そこでエージェントが実行されます。
  Web アプリには、課題ごとのブランチ状態と Git グラフおよび差分が表示されます
- **スタンドアロン版で非表示になるもの:** ログイン、サインアップ、パスワードリセット画面、アプリのダウンロード、Git
  連携、サイトウィジェット、メールテンプレートの設定、公開プロジェクト画面。メールや複数ユーザーを
  必要とする機能も非表示です（`web/src/router/index.ts`、`server/README.md`）

### テーマ / アイコン（プラグイン）
- テーマ（`public/themes/<id>.css`）とアイコンパック（`public/icons/<id>.json`）の
  カタログは `public/manifest.json` で定義されます
- サーバーが保存・検証するのはユーザーごとの `themeId`/`themeMode`/`iconId` だけです。フロントエンドの
  優先順位: プロフィール DB → localStorage → マニフェストのデフォルト → ハードフォールバック。
  `bootstrapTheme` がちらつきなく適用します

### オンボーディング / Swagger
- 最初のユーザーのブートストラップ（`seedFirstUserService`） — 組織 + サンプルのプロジェクト/リリース/課題。
  新しい組織を作成したときも同じ内容が投入されます
- ガイドドキュメント（`seedGuideDocs`） — 11 ページのリファレンスマニュアル（目次、クイックスタート、
  課題、コマンドパレットと検索 DSL、画面、ドキュメント、AI エージェント、自動化、
  組織/権限、API/MCP、運用）が、サンプルプロジェクトのドキュメントとして作成されます。サンプルプロジェクトを
  削除すると、これらも削除されます
- Swagger UI は `/api/docs`、仕様は `/api/docs.json`（`src/docs/swagger.js` に手書き）

## 任意: AWS Lambda へのデプロイ

セルフホストにこれらは一切不要です。マネージドな AWS デプロイが必要な場合のために、リポジトリには、Lambda + API Gateway + CloudFront + S3 + DynamoDB をプロビジョニングする、クロスアカウント対応のワンショットデプロイスクリプト用テンプレートが含まれています。

### 前提条件

- AWS CLI v2 (`aws --version`)
- Node.js 20+、`yarn`、`npm`
- Serverless Framework v4 (`npm i -g serverless` または `npx serverless`)
- デプロイ先 AWS アカウントの認証情報 — `aws configure --profile <name>`
- IAM 権限: `lambda:*`, `apigateway:*`, `cloudfront:*`, `dynamodb:*`,
  `s3:*`, `iam:PassRole` および `iam:CreateRole/PutRolePolicy`,
  `secretsmanager:CreateSecret/GetSecretValue/DescribeSecret`, `cloudformation:*`

### ワンショットでデプロイ

```bash
cp deploy.example.sh  deploy.sh          # your working copy of the script
cp deploy.example.env deploy.acme.env    # any name works
$EDITOR deploy.acme.env                  # fill in AWS_PROFILE, region, stage
./deploy.sh deploy.acme.env
```

初回の実行には約 10〜15 分かかります (CloudFront の反映待ち)。2 回目以降はより高速です。すべての処理は冪等で、安全に再実行できます。

### 設定リファレンス

| 変数 | 必須 | 備考 |
|------|:--:|------|
| `AWS_PROFILE` | ✓ | AWS CLI のプロファイル名 |
| `AWS_REGION` | ✓ | 例: `us-east-1` |
| `STAGE` | ✓ | Serverless のステージ (`prod`, `staging`, …) |
| `AWS_ACCOUNT_ID` | 推奨 | 誤ったアカウントへのデプロイを防ぐガード。不一致の場合は中断します |
| `BUCKET` | – | 単一の S3 バケット。デフォルトは `issue-tracker-<AWS_ACCOUNT_ID>`。フォルダー: `front/` (Web)、`upload/` (ファイル) |
| `GOOGLE_CLIENT_ID` | – | 空の場合、ログイン画面の Google ボタンと区切り線を非表示にします |
| `GOOGLE_CLIENT_SECRET` | – | 認可コードを交換するデスクトップアプリのサインインでのみ必要です。Web ログインと同じ OAuth クライアントを使用します。空の場合、デスクトップアプリでのみ Google ボタンを非表示にします |
| `CLOUDFRONT_DISTRIBUTION_ID` | – | 既存のディストリビューションを再利用します。未指定の場合は自動作成され、`.deploy-state/` にキャッシュされます |
| `FRONT_URL_OVERRIDE` | – | カスタムドメイン (ACM と CloudFront の代替ドメインを自分で設定した後に指定) |

### デプロイスクリプトの処理内容

1. `aws sts get-caller-identity` によるアカウント確認 (ガード)
2. `JWT_SECRET` を生成 → AWS Secrets Manager の `issue-tracker/<STAGE>/jwt-secret` に保存 (再デプロイ時は再利用)
3. 必要な DynamoDB テーブルと、単一の S3 バケット (`front/` + `upload/`、パブリックアクセスはブロック) を作成
4. 1 回目の API デプロイ (`FRONT_URL=*`) → API Gateway のエンドポイントを取得
5. CloudFront ディストリビューションを作成 (OAC、S3 + API GW オリジン、SPA フォールバック) または再利用
6. アップロード用バケットの CORS を CloudFront のドメインに設定
7. 2 回目の API デプロイ (`FRONT_URL=<cf>`)
8. `web/.env.production` を書き出し → `yarn build` → S3 sync → CloudFront のキャッシュ無効化

### カスタムドメイン (任意)

CloudFront の自動作成では、デフォルトの `*.cloudfront.net` 証明書が使われます。カスタムドメインを使う場合:

1. ACM (us-east-1) で証明書を発行する
2. CloudFront ディストリビューションに代替ドメインと証明書を関連付ける
3. Route 53/DNS に CNAME を追加する
4. `deploy.<acme>.env` に `FRONT_URL_OVERRIDE=https://issues.example.com` を追加する
5. `./deploy.sh deploy.<acme>.env` を再実行する → API の CORS、アップロードの CORS、Web ビルドのすべてに新しいドメインが反映されます

### ロールバック / 運用メモ

- API: `cd api && serverless rollback --stage <stage>`
- フロントエンド: 以前の `dist/` を `aws s3 sync ... --delete` で再度同期し、その後キャッシュを無効化
- DynamoDB: PITR が有効なテーブルは、コンソールからポイントインタイムリストアできます
- JWT シークレットのローテーション: Secrets Manager の `issue-tracker/<STAGE>/jwt-secret` を更新 → API を再デプロイ

### セキュリティチェックリスト

- [ ] `JWT_SECRET` は Secrets Manager で自動管理される
- [ ] すべての S3 バケットでパブリックアクセスがブロックされている (スクリプトで強制)
- [ ] CloudFront → S3 は OAC のみ許可 (スクリプトで強制)
- [ ] CloudFront のビューアーは `redirect-to-https` (スクリプトで強制)
- [ ] `deploy.*.env` と `deploy.sh` の作業コピーは `.gitignore` 対象 — 絶対にコミットしないでください

## 開発

リポジトリ構成:

- `api/`: Express バックエンド。通常の Node サーバーとしても、Lambda ハンドラーとしても動作します。DynamoDB と PostgreSQL のリポジトリが 1 つのインターフェースの背後にあります。
- `web/`: Vue 3 + Vite + TypeScript + Pinia のフロントエンド。テーマとアイコンパックは `web/public/` 配下のプラグインです。
- `app/`: Simple Issue Tracker のデスクトップアプリ (Tauri v2 + Rust)。インストーラーは `TypoStudio/issue-tracker-desktop` からリリースされます。
- `server/`: スタンドアロン版のサーバーパッケージ。`TypoStudio/issue-tracker-standalone` からリリースされます。
- `cli/`: オンボーディング CLI (OAuth デバイスフロー)。`web/dist/agent/cli.tgz` にビルドされ、npm には公開されません。
- `docker-compose.yml`: ローカルのフルスタック (web、api、DynamoDB Local または PostgreSQL、Silo、Mailpit)。
- `docker-compose.prod.yml` / `docker-compose.coolify.yml` / `docker/`: ghcr.io のイメージを使った、Docker、Coolify、Railway による本番デプロイ ([ガイド](docs/public/deploy-docker.md))。`docker-compose.build.yml` と `docker-compose.coolify.build.yml` は、リポジトリからそれらをビルドします。`docker/publish-images.sh` はそれらを公開します。
- `deploy.example.sh` / `deploy.example.env`: 任意の AWS デプロイ用テンプレート。

### デスクトップアプリと Ari Base

デスクトップアプリ (`app/`) は、お使いのコンピューター上の AI エージェントと連携するデスクトップアプリのテンプレートである [Ari Base](https://github.com/TypoStudio/ari-base) のフォークです。このリポジトリは、その上に課題トラッカー機能だけを追加しています。方向は一方向で、Ari Base がアップストリームです。

- **Ari Base 由来 (エージェントに関するすべて):** エージェントとの会話、アカウントとモデルの設定を伴うランナー検出、権限プロンプト、作業フォルダー、内蔵ローカルモデル、アプリのツールを MCP 経由で提供する機能、ウィンドウ、トレイとメニュー、ストレージ、自動更新、署名とリリースのツール。`app/src/base/`、`app/src-tauri/src/base/`、`packages/agent-client/`、`packages/agent-ui/`、`protocol/` (`protocol/tracker/` を除く)、`scripts/` にあります。
- **このリポジトリ独自 (課題トラッカー機能):** サーバー接続とサインイン、ブラウザーのペアリング、ローカル git、個人用のトリガージョブなど。`app/src/tracker/`、`app/src-tauri/src/tracker/`、`protocol/tracker/`、および `server/` と `web/` にあります。完全な一覧は `fork-owned.txt` にあります。
- **デスクトップアプリのエージェント機能は、Ari Base のソースをマージして取り込みます。** ここで個別にビルドされることはありません。Ari Base で追加または修正されたエージェント機能をアプリに取り込むには、デスクトップ側の作業の前に、以下のコマンドでまず Ari Base をマージしてください。このリポジトリ内でベースのフォルダーを直接編集しないでください (次回のマージでコンフリクトします)。

```bash
git remote add ari-base https://github.com/TypoStudio/ari-base.git   # once
git fetch ari-base
bash scripts/merge-upstream.sh ari-base/main   # keeps this repository's side for the paths in fork-owned.txt; does not commit
git status                                      # resolve what is left, check, then git commit; git merge --abort backs out
```

アップストリームと履歴を共有していないリポジトリで初めてマージする場合は、`bash scripts/merge-upstream.sh --allow-unrelated-histories ari-base/main` を実行してください。マージ後は `yarn verify` を実行してすべてを検証します。`yarn check:base` は、ベースと課題トラッカー機能が分離されたままであることを確認します。詳細は [docs/public/dev-guide-ari-base.md](docs/public/dev-guide-ari-base.md) (§2.4、§6.5、§7) を参照してください。

よく使うコマンド:

```bash
# backend
cd api
npm run dev          # nodemon on :4000
npm test             # node --test

# frontend
cd web
yarn dev             # vite on :5173
yarn type-check      # vue-tsc --build
yarn build           # type-check + vite build + well-known manifest + agent tarballs
```

コントリビュートを歓迎します。まず [CONTRIBUTING.md](./CONTRIBUTING.md) と [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) をお読みください。

## スポンサー

Simple Issue Tracker がお役に立った場合は、開発を支援していただけます。

- [GitHub でスポンサーになる](https://github.com/sponsors/TypoStudio)

<a href="https://buymeacoffee.com/typ0s2d10"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="44"></a>

## ライセンス

Issue Tracker は [GNU Affero 一般公衆利用許諾書 バージョン 3](./LICENSE)（AGPL-3.0-only）に基づくフリーでオープンソースのソフトウェアです。あらゆる目的で使用、複製、改変、再配布できます。配布する場合（改変の有無を問わず）や、改変したバージョンをネットワーク越しに他者に利用させる場合は、そのバージョンの完全なソースコードを同じライセンスで提供する必要があります。アプリ 0.3.17、スタンドアロン版 0.1.18、API 1.14.3 までのリリースは Functional Source License（FSL-1.1-ALv2）で公開されており、その条件がそのまま適用されます。

[Ari Base](https://github.com/TypoStudio/ari-base) 由来の部分 — 主に、トラッカー独自のフォルダーを除く `app/`、`packages/`、`protocol/tracker/` を除く `protocol/`、および `scripts/` — には、代わりに [Apache License 2.0](./LICENSE-Ari-Base)（[NOTICE](./NOTICE) を含む）が適用されます。

このライセンスは、Simple Issue Tracker および TypoStudio の名称とロゴに関する権利を付与しません（[NOTICE](./NOTICE)）。
