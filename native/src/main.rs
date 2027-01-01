#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WebviewWindow,
};
use tauri_plugin_updater::{Update, UpdaterExt};
mod db;
#[path = "../geo.rs"]
mod geo;
mod media;
mod migration;
mod network;
const PRODUCTION: &str = "cn.yingzhengyu.manji";

#[cfg(windows)]
fn migration_error(reason: &str) {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(hwnd: isize, text: *const u16, caption: *const u16, flags: u32) -> i32;
    }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    let msg = wide(&format!(
        "旧版数据未导入。{reason}。请退出旧版，检查照片和可用空间后重新启动。旧版数据仍保留。"
    ));
    let title = wide("漫迹");
    // Both NUL-terminated UTF-16 buffers live until the modal dialog closes.
    unsafe {
        MessageBoxW(0, msg.as_ptr(), title.as_ptr(), 0x10);
    }
}
#[derive(Debug, serde::Serialize)]
#[serde(transparent)]
struct Fail(Value);
type Result<T> = std::result::Result<T, Fail>;
impl From<&str> for Fail {
    fn from(s: &str) -> Self {
        Self(json!({"status":400,"error":s}))
    }
}
impl From<rusqlite::Error> for Fail {
    fn from(e: rusqlite::Error) -> Self {
        eprintln!("{e}");
        Self::from("无法读写本地数据库")
    }
}
impl From<std::io::Error> for Fail {
    fn from(_: std::io::Error) -> Self {
        Self::from("无法读写本地文件")
    }
}
fn conflict(s: &str) -> Fail {
    Fail(json!({"status":409,"error":s}))
}
fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
fn read(p: &Path) -> Value {
    fs::read(p)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(json!({}))
}
fn write(p: &Path, v: &Value) -> Result<()> {
    let tmp = p.with_extension("tmp");
    fs::write(&tmp, v.to_string())?;
    fs::rename(tmp, p)?;
    Ok(())
}
struct State {
    root: PathBuf,
    db: Mutex<rusqlite::Connection>,
    tiles: Mutex<rusqlite::Connection>,
    epoch: AtomicU64,
    editing: AtomicBool,
    prefs: Mutex<Value>,
    key: Mutex<String>,
    http: reqwest::Client,
    pool: rayon::ThreadPool,
    pending: Mutex<HashMap<String, (Instant, Vec<u8>)>>,
    update: Mutex<Option<(Update, Vec<u8>)>>,
}
impl State {
    fn new(root: PathBuf) -> Result<Self> {
        fs::create_dir_all(root.join("data"))?;
        fs::create_dir_all(root.join("uploads"))?;
        let mut key = read(&root.join("data/settings.json"))["amapKey"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        key.retain(|c| c.is_ascii_alphanumeric());
        let tiles = network::open(&root.join("tile-cache.sqlite"))
            .or_else(|_| network::open(Path::new(":memory:")))?;
        Ok(Self {
            db: Mutex::new(db::open(&root.join("data/travel.db"))?),
            tiles: Mutex::new(tiles),
            epoch: AtomicU64::new(0),
            editing: AtomicBool::new(false),
            key: Mutex::new(key),
            prefs: Mutex::new(read(&root.join("preview.json"))),
            root,
            http: reqwest::Client::builder()
                .timeout(Duration::from_millis(6500))
                .redirect(reqwest::redirect::Policy::none())
                .user_agent("Manji/2.0 (travel map)")
                .build()
                .map_err(|_| "网络初始化失败")?,
            pool: rayon::ThreadPoolBuilder::new()
                .num_threads(3)
                .build()
                .map_err(|_| "线程初始化失败")?,
            pending: Mutex::new(Default::default()),
            update: Mutex::new(None),
        })
    }
}
// 大册以紧凑 JSON 字节流传送，避免 WebView2 对大对象再封装。
#[tauri::command]
async fn snapshot(app: AppHandle, book: i64) -> Result<tauri::ipc::Response> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        let bytes = db::snapshot(&mut state.db.lock().unwrap(), book)?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|_| "足迹载入失败")?
}
#[tauri::command]
async fn request(
    app: AppHandle,
    path: String,
    method: String,
    book: Option<i64>,
    body: Value,
) -> Result<tauri::ipc::Response> {
    let json_response = |v: Value| tauri::ipc::Response::new(v.to_string());
    if path.starts_with("/api/search?")
        || path.starts_with("/api/reverse?")
        || path == "/api/settings/amap"
    {
        return network::places(&app.state::<State>(), &path, &method, &body)
            .await
            .map(json_response);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<State>();
        if path == "/api/local/tile-cache" {
            return network::cache(&state, method == "DELETE").map(json_response);
        }
        db::run(&state, &path, &method, book, &body)
    })
    .await
    .map_err(|_| "后台任务失败")?
}
fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}
fn request_quit(app: &AppHandle) {
    if app.state::<State>().editing.load(Ordering::Relaxed) {
        show(app);
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.eval("window.manjiDesktop?.askClose()");
            return;
        }
    }
    quit(app)
}
fn quit(app: &AppHandle) {
    app.remove_tray_by_id("manji");
    app.exit(0);
}
#[tauri::command]
fn discard(state: tauri::State<State>, tokens: Vec<String>) {
    let mut pending = state.pending.lock().unwrap();
    for token in tokens {
        pending.remove(&token);
    }
}
#[tauri::command]
fn desktop(window: WebviewWindow, action: String, remember: bool) -> Result<Value> {
    let app = window.app_handle();
    let state = app.state::<State>();
    if action == "protect" || action == "unprotect" {
        state.editing.store(action == "protect", Ordering::Relaxed);
        return Ok(Value::Null);
    }
    let mut prefs = state.prefs.lock().unwrap();
    if action == "notice" {
        return Ok(json!(prefs["notice"] == true));
    }
    if action == "mark" {
        prefs["notice"] = json!(true);
    }
    if remember && matches!(action.as_str(), "tray" | "quit") {
        prefs["close"] = json!(action);
    }
    if action == "mark" || remember {
        write(&state.root.join("preview.json"), &prefs)?;
    }
    drop(prefs);
    match action.as_str() {
        "quit" => quit(app),
        "tray" => {
            window.hide().map_err(|_| "隐藏失败")?;
        }
        "console" => {
            std::process::Command::new("explorer.exe")
                .arg("https://console.amap.com/dev/key/app")
                .spawn()?;
        }
        _ => {}
    }
    Ok(Value::Null)
}
#[tauri::command]
async fn updates(app: AppHandle, action: String) -> Result<Value> {
    let state = app.state::<State>();
    let enabled = app.config().identifier == PRODUCTION
        && std::env::var("MANJI_DISABLE_UPDATE").as_deref() != Ok("1");
    let mut v = json!({"currentVersion":app.package_info().version.to_string(),"enabled":enabled,"status":"idle"});
    if !enabled {
        return Ok(v);
    }
    if action == "install" {
        let (pkg, bytes) = state.update.lock().unwrap().take().ok_or("更新尚未就绪")?;
        pkg.install(bytes).map_err(|_| "安装失败")?;
        return Ok(json!(true));
    }
    if action == "check" {
        let updater = app.updater().map_err(|_| "更新配置无效")?;
        v["status"] = json!("not-available");
        if let Some(pkg) = updater.check().await.map_err(|_| "检查更新失败")? {
            let mut done = 0usize;
            let mut last = None;
            let bytes = pkg.download(|n, total| {
                done += n;
                let percent = total.filter(|size| *size > 0).map_or(0, |size| ((done as u64 * 100) / size).min(100));
                if last != Some(percent) {
                    last = Some(percent);
                    if let Some(w) = app.get_webview_window("main") {
                        let event = json!({"status":"downloading","percent":percent,"version":pkg.version});
                        let _ = w.eval(format!("window.manjiDesktop.progress({event})"));
                    }
                }
            }, || {}).await.map_err(|_| "下载或签名验证失败")?;
            v["status"] = json!("downloaded");
            v["version"] = json!(pkg.version);
            *state.update.lock().unwrap() = Some((pkg, bytes));
        }
    }
    Ok(v)
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            snapshot,
            request,
            desktop,
            updates,
            discard,
            media::stage,
            media::photo
        ])
        .register_asynchronous_uri_scheme_protocol("manji", |ctx, req, responder| {
            let app = ctx.app_handle().clone();
            let path = req.uri().path().to_owned();
            let retry = req
                .uri()
                .query()
                .and_then(|q| q.strip_prefix("retry=")?.parse().ok())
                .unwrap_or(0);
            tauri::async_runtime::spawn(async move {
                let mut r = tauri::http::Response::builder()
                    .header("Access-Control-Allow-Origin", "http://tauri.localhost")
                    .header("Cache-Control", "no-store")
                    .header("X-Content-Type-Options", "nosniff");
                let response = if let Some((kind, data)) = network::media(app, path, retry).await {
                    r = r.header("Content-Type", kind);
                    r.body(data)
                } else {
                    r.status(404).body(vec![])
                };
                responder.respond(response.unwrap());
            });
        })
        .setup(|app| {
            let dir = std::env::var_os("MANJI_DATA_DIR")
                .filter(|p| !p.is_empty())
                .map(PathBuf::from);
            let test = dir.is_some() && std::env::var("MANJI_TEST_NO_TRAY").as_deref() == Ok("1");
            let root = if app.config().identifier == PRODUCTION {
                let (old, target) = match dir {
                    Some(d) => (d.join("Manji"), d.join("library")),
                    None => (
                        app.path().data_dir()?.join("Manji"),
                        app.path().app_data_dir()?.join("library"),
                    ),
                };
                if let Err(e) = migration::import(&old, &target) {
                    #[cfg(windows)]
                    migration_error(e.0["error"].as_str().unwrap_or("迁移失败"));
                    return Err("迁移失败".into());
                }
                target
            } else {
                dir.unwrap_or(app.path().app_data_dir()?)
            };
            app.manage(State::new(root).map_err(|e| format!("{e:?}"))?);
            if !test {
                let open = MenuItem::with_id(app, "open", "打开漫迹", true, None::<&str>)?;
                let exit = MenuItem::with_id(app, "quit", "退出漫迹", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&open, &exit])?;
                TrayIconBuilder::with_id("manji")
                    .icon(app.default_window_icon().unwrap().clone())
                    .tooltip("漫迹 · 旅行足迹地图")
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, e| {
                        if e.id.as_ref() == "quit" {
                            request_quit(app)
                        } else {
                            show(app)
                        }
                    })
                    .on_tray_icon_event(|tray, e| {
                        if matches!(
                            e,
                            TrayIconEvent::Click {
                                button: MouseButton::Left,
                                button_state: MouseButtonState::Up,
                                ..
                            }
                        ) {
                            show(tray.app_handle())
                        }
                    })
                    .build(app)?;
            }
            Ok(())
        })
        .on_window_event(|w, e| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                let app = w.app_handle();
                let action = app.state::<State>().prefs.lock().unwrap()["close"].clone();
                match action.as_str() {
                    Some("quit") => request_quit(app),
                    Some("tray") => {
                        let _ = w.hide();
                    }
                    _ => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.eval("window.manjiDesktop?.askClose()");
                        }
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("无法启动漫迹");
}
