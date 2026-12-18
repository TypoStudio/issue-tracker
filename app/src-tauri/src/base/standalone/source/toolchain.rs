//! The tools a source install builds and runs with, in `<standalone>/toolchain/`, so nothing has to
//! be installed on the computer first.
//!
//! - **Node** at the version the source's `server/package.json` names (`standalone.nodeVersion`):
//!   the owner moves it, so the app pins nothing. It comes from nodejs.org/dist and is checked
//!   against that release's `SHASUMS256.txt` before it is unpacked; only https to `nodejs.org` is
//!   followed.
//! - **yarn 1** ([`YARN_VERSION`]): the repository's root lockfile is yarn v1's, and Node 25 and
//!   later have no corepack. Installed with that Node's npm into its own prefix.
//! - **git**: the system's when it works. On Windows otherwise MinGit, pinned here with its
//!   SHA-256; on macOS the Command Line Tools (`xcode-select --install`), which the page offers and
//!   then waits for.
//!
//! Every command a build step or an agent runs in the folder gets [`Toolchain::path_dirs`] first on
//! its PATH.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use crate::download::{self, DownloadError};

/// The yarn the repository's lockfile is written by.
pub const YARN_VERSION: &str = "1.22.22";
const NODE_DIST: &str = "https://nodejs.org/dist";
/// Far above any real Node archive: a HEAD answer cannot make the app download more than this.
const MAX_NODE_BYTES: u64 = 200 * 1024 * 1024;

/// MinGit for Windows, pinned: (arch, file, bytes, sha256).
pub const MINGIT_VERSION: &str = "2.56.1.windows.2";
pub const MINGIT: [(&str, &str, u64, &str); 2] = [
    ("x64", "MinGit-2.56.1.2-64-bit.zip", 52_686_313, "e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28"),
    ("arm64", "MinGit-2.56.1.2-arm64.zip", 50_605_000, "84ae1d8b39131a6ad363004a3681cc9fa7490ce8eb82bc4f956fa047a2701caf"),
];

/// nodejs.org's name for this platform and processor, or `None` where it publishes no build.
pub fn node_platform(os: &str, arch: &str) -> Option<(&'static str, &'static str, &'static str)> {
    // (platform, arch, archive extension)
    let arch = match arch {
        "aarch64" | "arm64" => "arm64",
        "x86_64" | "x64" => "x64",
        _ => return None,
    };
    match os {
        "macos" | "darwin" => Some(("darwin", arch, "tar.xz")),
        "linux" => Some(("linux", arch, "tar.xz")),
        "windows" | "win" => Some(("win", arch, "zip")),
        _ => None,
    }
}

/// The archive's file name and the folder it unpacks to: `node-v26.15.1-darwin-arm64.tar.xz`,
/// `node-v26.15.1-darwin-arm64`.
pub fn node_dist_name(version: &str, os: &str, arch: &str) -> Option<(String, String)> {
    let (platform, arch, ext) = node_platform(os, arch)?;
    let top = format!("node-v{version}-{platform}-{arch}");
    Some((format!("{top}.{ext}"), top))
}

/// The SHA-256 `SHASUMS256.txt` lists for `file`, lowercase.
pub fn shasum_for(shasums: &str, file: &str) -> Option<String> {
    shasums.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let (hash, name) = (parts.next()?, parts.next()?);
        (name.trim_start_matches('*') == file && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()))
            .then(|| hash.to_ascii_lowercase())
    })
}

fn here() -> (&'static str, &'static str) {
    (std::env::consts::OS, std::env::consts::ARCH)
}

/// Where the toolchain lives.
#[derive(Debug, Clone)]
pub struct Toolchain {
    root: PathBuf,
}

impl Toolchain {
    pub fn new(layout: &super::super::package::Layout) -> Self {
        Toolchain { root: layout.root().join("toolchain") }
    }

    pub fn at(root: PathBuf) -> Self {
        Toolchain { root }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn node_root(&self, version: &str) -> PathBuf {
        self.root.join(format!("node-v{version}"))
    }

    /// The `node` executable of one version.
    pub fn node_exe(&self, version: &str) -> PathBuf {
        let root = self.node_root(version);
        if cfg!(windows) {
            root.join("node.exe")
        } else {
            root.join("bin").join("node")
        }
    }

    /// The directory holding `node` (and npm's shims), for PATH.
    pub fn node_bin(&self, version: &str) -> PathBuf {
        let root = self.node_root(version);
        if cfg!(windows) {
            root
        } else {
            root.join("bin")
        }
    }

    pub fn npm_cli(&self, version: &str) -> PathBuf {
        let root = self.node_root(version);
        if cfg!(windows) {
            root.join("node_modules").join("npm").join("bin").join("npm-cli.js")
        } else {
            root.join("lib").join("node_modules").join("npm").join("bin").join("npm-cli.js")
        }
    }

    pub fn yarn_prefix(&self) -> PathBuf {
        self.root.join("yarn")
    }

    pub fn yarn_js(&self) -> PathBuf {
        let prefix = self.yarn_prefix();
        if cfg!(windows) {
            prefix.join("node_modules").join("yarn").join("bin").join("yarn.js")
        } else {
            prefix.join("lib").join("node_modules").join("yarn").join("bin").join("yarn.js")
        }
    }

    pub fn yarn_bin(&self) -> PathBuf {
        let prefix = self.yarn_prefix();
        if cfg!(windows) {
            prefix
        } else {
            prefix.join("bin")
        }
    }

    pub fn mingit_root(&self) -> PathBuf {
        self.root.join("git")
    }

    /// The Node a source wants, when it is here.
    pub fn node_for(&self, source: &Path) -> Option<PathBuf> {
        let version = super::wanted_node_version(source)?;
        let exe = self.node_exe(&version);
        exe.is_file().then_some(exe)
    }

    pub fn has_node(&self, version: &str) -> bool {
        self.node_exe(version).is_file() && self.npm_cli(version).is_file()
    }

    pub fn has_yarn(&self) -> bool {
        self.yarn_js().is_file()
    }

    /// The directories put first on every build or agent command's PATH, for a source wanting
    /// `version`.
    pub fn path_dirs(&self, version: &str) -> Vec<PathBuf> {
        let mut dirs = vec![self.node_bin(version), self.yarn_bin()];
        if cfg!(windows) && self.mingit_root().join("cmd").join("git.exe").is_file() {
            dirs.push(self.mingit_root().join("cmd"));
        }
        dirs
    }
}

/// `dirs` before `rest` (the separator of this platform), skipping what is already there.
pub fn prepend_path(dirs: &[PathBuf], rest: Option<&std::ffi::OsStr>) -> std::ffi::OsString {
    let mut all: Vec<PathBuf> = dirs.to_vec();
    if let Some(rest) = rest {
        for p in std::env::split_paths(rest) {
            if !all.contains(&p) {
                all.push(p);
            }
        }
    }
    std::env::join_paths(all).unwrap_or_default()
}

#[derive(Debug, Clone, PartialEq)]
pub enum ToolError {
    Unsupported,
    Download(DownloadError),
    NoChecksum(String),
    Unpack(String),
}

impl std::fmt::Display for ToolError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ToolError::Unsupported => write!(f, "{}", super::tr("이 컴퓨터용 Node 가 없습니다", "No Node build for this computer", "このコンピューター向けの Node がありません")),
            ToolError::Download(e) => write!(f, "{e}"),
            ToolError::NoChecksum(file) => write!(f, "SHASUMS256.txt: {file}"),
            ToolError::Unpack(e) => write!(f, "{e}"),
        }
    }
}

/// A client that follows https to `allowed` hosts only.
fn client_for(allowed: fn(&str) -> bool) -> Result<reqwest::Client, ToolError> {
    let policy = reqwest::redirect::Policy::custom(move |attempt| {
        let ok = attempt.url().scheme() == "https" && attempt.url().host_str().is_some_and(allowed);
        if attempt.previous().len() >= 5 {
            attempt.error("too many redirects")
        } else if ok {
            attempt.follow()
        } else {
            attempt.error("redirect to a host that is not allowed")
        }
    });
    crate::http::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .redirect(policy)
        .build()
        .map_err(|e| ToolError::Download(DownloadError::Network(e.to_string())))
}

pub fn is_node_host(host: &str) -> bool {
    host == "nodejs.org"
}

pub fn is_github_host(host: &str) -> bool {
    host == "github.com" || host.ends_with(".githubusercontent.com")
}

/// Downloads Node `version` for this computer, checks it against nodejs.org's list and unpacks it
/// into the toolchain. Nothing is left under the final name unless all of that worked.
pub async fn install_node(
    tools: &Toolchain,
    version: &str,
    cancel: &AtomicBool,
    progress: &mut download::Report<'_>,
) -> Result<(), ToolError> {
    let (os, arch) = here();
    let (file, top) = node_dist_name(version, os, arch).ok_or(ToolError::Unsupported)?;
    let client = client_for(is_node_host)?;
    let base = format!("{NODE_DIST}/v{version}");
    let shasums = client
        .get(format!("{base}/SHASUMS256.txt"))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| ToolError::Download(DownloadError::Network(e.to_string())))?
        .text()
        .await
        .map_err(|e| ToolError::Download(DownloadError::Network(e.to_string())))?;
    let sha = shasum_for(&shasums, &file).ok_or_else(|| ToolError::NoChecksum(file.clone()))?;
    let url = format!("{base}/{file}");
    let head = client
        .head(&url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| ToolError::Download(DownloadError::Network(e.to_string())))?;
    // The header itself: a HEAD response has no body, so reqwest's `content_length()` answers 0.
    let bytes = declared_length(head.headers()).filter(|n| *n > 0 && *n <= MAX_NODE_BYTES).ok_or(ToolError::Download(DownloadError::TooLarge))?;
    let downloads = tools.root().join("downloads");
    fs::create_dir_all(&downloads).map_err(|e| ToolError::Unpack(e.to_string()))?;
    let archive = downloads.join(&file);
    if !archive.is_file() {
        let pin = download::Pin { url: &url, bytes, sha256: Some(&sha) };
        download::fetch(&client, &pin, &archive, cancel, progress).await.map_err(ToolError::Download)?;
    }
    let dest = tools.node_root(version);
    let tools = tools.clone();
    let result = tokio::task::spawn_blocking(move || unpack_into(&archive, &top, &dest, &tools))
        .await
        .map_err(|e| ToolError::Unpack(e.to_string()))?;
    result.map_err(|e| ToolError::Unpack(e.to_string()))
}

/// The `Content-Length` a response declares.
fn declared_length(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    headers.get(reqwest::header::CONTENT_LENGTH)?.to_str().ok()?.trim().parse().ok()
}

/// Downloads and unpacks the pinned MinGit (Windows only).
pub async fn install_mingit(tools: &Toolchain, cancel: &AtomicBool, progress: &mut download::Report<'_>) -> Result<(), ToolError> {
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        _ => "x64",
    };
    let (_, file, bytes, sha) = MINGIT.iter().find(|(a, ..)| *a == arch).copied().ok_or(ToolError::Unsupported)?;
    let client = client_for(is_github_host)?;
    let url = format!("https://github.com/git-for-windows/git/releases/download/v{MINGIT_VERSION}/{file}");
    let downloads = tools.root().join("downloads");
    fs::create_dir_all(&downloads).map_err(|e| ToolError::Unpack(e.to_string()))?;
    let archive = downloads.join(file);
    let pin = download::Pin { url: &url, bytes, sha256: Some(sha) };
    download::fetch(&client, &pin, &archive, cancel, progress).await.map_err(ToolError::Download)?;
    let dest = tools.mingit_root();
    let result = tokio::task::spawn_blocking(move || {
        let staging = dest.with_extension("unpacking");
        let _ = fs::remove_dir_all(&staging);
        fs::create_dir_all(&staging)?;
        unzip(&archive, &staging)?;
        let _ = fs::remove_dir_all(&dest);
        fs::rename(&staging, &dest)?;
        let _ = fs::remove_file(&archive);
        io::Result::Ok(())
    })
    .await
    .map_err(|e| ToolError::Unpack(e.to_string()))?;
    result.map_err(|e| ToolError::Unpack(e.to_string()))
}

/// Unpacks a Node archive whose one top folder is `top` and puts that folder at `dest`.
fn unpack_into(archive: &Path, top: &str, dest: &Path, tools: &Toolchain) -> io::Result<()> {
    let staging = tools.root().join(format!("{top}.unpacking"));
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging)?;
    let name = archive.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    if name.ends_with(".zip") {
        unzip(archive, &staging)?;
    } else {
        let file = fs::File::open(archive)?;
        let mut tar = tar::Archive::new(xz2::read::XzDecoder::new(io::BufReader::new(file)));
        tar.set_preserve_permissions(true);
        for entry in tar.entries()? {
            // `unpack_in` refuses a path leaving `staging`.
            entry?.unpack_in(&staging)?;
        }
    }
    let inner = staging.join(top);
    if !inner.is_dir() {
        return Err(io::Error::other(format!("{top}: not in the archive")));
    }
    let _ = fs::remove_dir_all(dest);
    fs::rename(&inner, dest)?;
    let _ = fs::remove_dir_all(&staging);
    let _ = fs::remove_file(archive);
    Ok(())
}

/// Only Windows archives are zips (Node's and MinGit's), and only Windows builds carry `zip`.
#[cfg(not(windows))]
fn unzip(_archive: &Path, _into: &Path) -> io::Result<()> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "zip"))
}

#[cfg(windows)]
fn unzip(archive: &Path, into: &Path) -> io::Result<()> {
    let mut zip = zip::ZipArchive::new(fs::File::open(archive)?).map_err(io::Error::other)?;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(io::Error::other)?;
        let Some(relative) = entry.enclosed_name() else {
            continue;
        };
        let out = into.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&out)?;
            continue;
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut file = fs::File::create(&out)?;
        io::copy(&mut entry, &mut file)?;
    }
    Ok(())
}

/// A git that works here: the toolchain's MinGit on Windows, else one on the login shell's PATH or
/// in the usual places. On macOS `/usr/bin/git` is only a stub until the Command Line Tools are
/// installed (running it then opens Apple's installer), so it counts only once `xcode-select -p`
/// answers.
pub fn find_git(tools: Option<&Toolchain>) -> Option<PathBuf> {
    if cfg!(windows) {
        if let Some(exe) = tools.map(|t| t.mingit_root().join("cmd").join("git.exe")).filter(|p| p.is_file()) {
            return Some(exe);
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(path) = crate::runtime::shellenv::login_path() {
        candidates.extend(std::env::split_paths(path).map(|d| d.join(git_name())));
    }
    if let Some(path) = std::env::var_os("PATH") {
        candidates.extend(std::env::split_paths(&path).map(|d| d.join(git_name())));
    }
    candidates.extend(["/opt/homebrew/bin/git", "/usr/local/bin/git", "/usr/bin/git"].map(PathBuf::from));
    #[cfg(windows)]
    if let Some(files) = std::env::var_os("ProgramFiles").map(PathBuf::from) {
        candidates.push(files.join("Git").join("cmd").join("git.exe"));
    }
    candidates.into_iter().find(|p| p.is_file() && (!is_macos_stub(p) || command_line_tools()) && runs(p))
}

fn git_name() -> &'static str {
    if cfg!(windows) {
        "git.exe"
    } else {
        "git"
    }
}

fn is_macos_stub(path: &Path) -> bool {
    cfg!(target_os = "macos") && path == Path::new("/usr/bin/git")
}

/// Whether the macOS Command Line Tools are installed (`xcode-select -p` answers a folder).
pub fn command_line_tools() -> bool {
    if !cfg!(target_os = "macos") {
        return false;
    }
    std::process::Command::new("/usr/bin/xcode-select")
        .arg("-p")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn runs(git: &Path) -> bool {
    let mut cmd = std::process::Command::new(git);
    cmd.arg("--version").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.status().is_ok_and(|s| s.success())
}

/// Opens Apple's installer for the Command Line Tools (macOS). The page then waits for `find_git`.
pub fn ask_for_command_line_tools() -> io::Result<()> {
    std::process::Command::new("/usr/bin/xcode-select").arg("--install").spawn().map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_declared_length_is_read_from_the_header() {
        let mut headers = reqwest::header::HeaderMap::new();
        assert_eq!(declared_length(&headers), None);
        headers.insert(reqwest::header::CONTENT_LENGTH, "58495756".parse().unwrap());
        assert_eq!(declared_length(&headers), Some(58_495_756));
    }

    #[test]
    fn the_archive_is_named_as_nodejs_org_names_it() {
        assert_eq!(
            node_dist_name("26.15.1", "macos", "aarch64"),
            Some(("node-v26.15.1-darwin-arm64.tar.xz".into(), "node-v26.15.1-darwin-arm64".into()))
        );
        assert_eq!(node_dist_name("26.15.1", "macos", "x86_64").unwrap().0, "node-v26.15.1-darwin-x64.tar.xz");
        assert_eq!(node_dist_name("26.15.1", "windows", "x86_64").unwrap().0, "node-v26.15.1-win-x64.zip");
        assert_eq!(node_dist_name("26.15.1", "windows", "aarch64").unwrap().1, "node-v26.15.1-win-arm64");
        assert_eq!(node_dist_name("26.15.1", "linux", "x86_64").unwrap().0, "node-v26.15.1-linux-x64.tar.xz");
        assert_eq!(node_dist_name("26.15.1", "freebsd", "x86_64"), None);
        assert_eq!(node_dist_name("26.15.1", "macos", "riscv64"), None);
    }

    #[test]
    fn the_checksum_is_the_listed_files_and_nothing_else() {
        let list = "61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515  node-v26.15.1-darwin-arm64.tar.gz\n\
                    6C0BB15DEFE2F5CE840456C1FBB47A9E53A5783AE6A6DA0014B73BB81F0D2D20  node-v26.15.1-darwin-arm64.tar.xz\n\
                    d2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e *node-v26.15.1-win-x64.zip\n\
                    nothex  node-v26.15.1-linux-x64.tar.xz\n";
        assert_eq!(
            shasum_for(list, "node-v26.15.1-darwin-arm64.tar.xz").as_deref(),
            Some("6c0bb15defe2f5ce840456c1fbb47a9e53a5783ae6a6da0014b73bb81f0d2d20")
        );
        assert!(shasum_for(list, "node-v26.15.1-win-x64.zip").is_some(), "binary-mode marker");
        assert_eq!(shasum_for(list, "node-v26.15.1-linux-x64.tar.xz"), None, "not a hash");
        assert_eq!(shasum_for(list, "node-v26.15.1-darwin-arm64"), None, "the whole name");
    }

    #[test]
    fn the_toolchain_goes_first_on_path_once() {
        let tools = Toolchain::at(PathBuf::from("/t"));
        let dirs = tools.path_dirs("26.15.1");
        assert_eq!(dirs[0], tools.node_bin("26.15.1"));
        let rest = std::env::join_paths([PathBuf::from("/usr/bin"), tools.node_bin("26.15.1")]).unwrap();
        let path = prepend_path(&dirs, Some(&rest));
        let parts: Vec<PathBuf> = std::env::split_paths(&path).collect();
        assert_eq!(parts.iter().filter(|p| **p == tools.node_bin("26.15.1")).count(), 1);
        assert_eq!(parts.last(), Some(&PathBuf::from("/usr/bin")));
    }

    #[test]
    fn mingit_is_pinned_for_both_windows_processors() {
        for (arch, file, bytes, sha) in MINGIT {
            assert!(file.ends_with(".zip") && bytes > 10_000_000, "{arch}");
            assert_eq!(sha.len(), 64);
        }
    }

    #[test]
    fn only_nodejs_org_serves_node() {
        assert!(is_node_host("nodejs.org"));
        assert!(!is_node_host("nodejs.org.evil.example"));
        assert!(!is_node_host("evil.example"));
    }

    /// The whole download against nodejs.org: `STANDALONE_TEST_NODE=26.15.1 cargo test --features
    /// standalone -- --ignored node_downloads`.
    #[ignore = "downloads Node from nodejs.org: STANDALONE_TEST_NODE"]
    #[tokio::test]
    async fn node_downloads_verifies_and_runs() {
        let Ok(version) = std::env::var("STANDALONE_TEST_NODE") else { return };
        let tmp = tempfile::tempdir().unwrap();
        let tools = Toolchain::at(tmp.path().join("toolchain"));
        let cancel = AtomicBool::new(false);
        install_node(&tools, &version, &cancel, &mut |_, _, _| {}).await.unwrap();
        let out = std::process::Command::new(tools.node_exe(&version)).arg("--version").output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), format!("v{version}"));
        assert!(tools.has_node(&version));
    }
}
