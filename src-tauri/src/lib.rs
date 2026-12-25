use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use tauri::menu::{
    AboutMetadata, HELP_SUBMENU_ID, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu,
    WINDOW_SUBMENU_ID,
};
use tauri::webview::WebviewWindow;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, Theme,
    UserAttentionType, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
use tauri_plugin_window_state::StateFlags;

mod update;

const MARKDOWN_EXTS: &[&str] = &["md", "markdown", "mdown", "mkd", "txt"];
const RECENT_LIMIT: usize = 15;
const DEFAULT_INNER_WIDTH: f64 = 1180.0;
const DEFAULT_INNER_HEIGHT: f64 = 840.0;
const MIN_INNER_WIDTH: f64 = 720.0;
const MIN_INNER_HEIGHT: f64 = 520.0;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub path: String,
    pub text: String,
    pub line_ending: String,
    pub trailing_newline: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavePayload {
    pub path: String,
    pub text: String,
    pub line_ending: String,
    pub trailing_newline: bool,
}

struct AppState {
    pending: Mutex<Vec<PathBuf>>,
    dirty: Mutex<HashSet<String>>,
    occupied: Mutex<HashSet<String>>,
    ready: Mutex<HashSet<String>>,
    open_paths: Mutex<HashMap<String, String>>,
    quitting: Mutex<bool>,
    route: Mutex<()>,
    last_write: Mutex<HashMap<PathBuf, Instant>>,
    original_raw: Mutex<HashMap<String, String>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
    started: AtomicBool,
}

impl AppState {
    fn new() -> Self {
        Self {
            pending: Mutex::new(Vec::new()),
            dirty: Mutex::new(HashSet::new()),
            occupied: Mutex::new(HashSet::new()),
            ready: Mutex::new(HashSet::new()),
            open_paths: Mutex::new(HashMap::new()),
            quitting: Mutex::new(false),
            route: Mutex::new(()),
            last_write: Mutex::new(HashMap::new()),
            original_raw: Mutex::new(HashMap::new()),
            watcher: Mutex::new(None),
            started: AtomicBool::new(false),
        }
    }
}

fn is_supported(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| MARKDOWN_EXTS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn detect_line_ending(raw: &str) -> String {
    let mut saw_crlf = false;
    let mut saw_lf = false;
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
            saw_crlf = true;
            i += 2;
            continue;
        }
        if bytes[i] == b'\n' {
            saw_lf = true;
        }
        i += 1;
    }
    if saw_crlf && saw_lf {
        "mixed".into()
    } else if saw_crlf {
        "crlf".into()
    } else {
        "lf".into()
    }
}

fn encode_text(text: &str, line_ending: &str, trailing_newline: bool) -> String {
    let mut normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let has_trailing = normalized.ends_with('\n');
    if trailing_newline && !has_trailing {
        normalized.push('\n');
    } else if !trailing_newline && has_trailing {
        while normalized.ends_with('\n') {
            normalized.pop();
        }
    }
    if line_ending == "crlf" {
        normalized.replace('\n', "\r\n")
    } else {
        normalized
    }
}

fn path_key(path: &Path) -> String {
    fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

fn unchanged_original<'a>(
    original: Option<&'a str>,
    text: &str,
    line_ending: &str,
    trailing_newline: bool,
) -> Option<&'a str> {
    let original = original?;
    let (decoded, trailing) = decode_text(original);
    if decoded == text && detect_line_ending(original) == line_ending && trailing == trailing_newline
    {
        Some(original)
    } else {
        None
    }
}

fn decode_text(raw: &str) -> (String, bool) {
    let trailing_newline = raw.ends_with('\n');
    let text = raw.replace("\r\n", "\n").replace('\r', "\n");
    (text, trailing_newline)
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("File has no parent directory")?;
    let tmp = dir.join(format!(
        ".{}.mdreader-{}.tmp",
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("file"),
        std::process::id()
    ));

    {
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&tmp)
            .map_err(|err| err.to_string())?;
        file.write_all(bytes).map_err(|err| err.to_string())?;
        file.sync_all().map_err(|err| err.to_string())?;
    }

    if let Ok(meta) = fs::metadata(path) {
        let _ = fs::set_permissions(&tmp, meta.permissions());
    }

    fs::rename(&tmp, path).map_err(|err| {
        let _ = fs::remove_file(&tmp);
        err.to_string()
    })?;

    if let Ok(dir_file) = File::open(dir) {
        let _ = dir_file.sync_all();
    }

    Ok(())
}

fn recent_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|err| err.to_string())?;
    fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    Ok(dir.join("recent.json"))
}

fn load_recent(app: &AppHandle) -> Vec<String> {
    let Ok(path) = recent_file(app) else {
        return Vec::new();
    };
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_recent(app: &AppHandle, items: &[String]) -> Result<(), String> {
    let path = recent_file(app)?;
    fs::write(
        path,
        serde_json::to_vec_pretty(items).map_err(|err| err.to_string())?,
    )
    .map_err(|err| err.to_string())
}

fn window_label_for(path: &Path) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut hasher);
    format!("doc-{:x}", hasher.finish())
}

fn allow_path(app: &AppHandle, path: &Path) {
    let _ = app.asset_protocol_scope().allow_file(path);
    if let Some(parent) = path.parent() {
        let _ = app.asset_protocol_scope().allow_directory(parent, true);
    }
}

fn rects_overlap(ax: i32, ay: i32, aw: i32, ah: i32, bx: i32, by: i32, bw: i32, bh: i32) -> bool {
    aw > 0
        && ah > 0
        && bw > 0
        && bh > 0
        && ax < bx.saturating_add(bw)
        && ax.saturating_add(aw) > bx
        && ay < by.saturating_add(bh)
        && ay.saturating_add(ah) > by
}

fn window_is_off_screen(window: &WebviewWindow) -> bool {
    let Ok(pos) = window.outer_position() else {
        return false;
    };
    let Ok(size) = window.outer_size() else {
        return false;
    };
    let Ok(monitors) = window.available_monitors() else {
        return false;
    };
    if monitors.is_empty() {
        return false;
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    let chrome = ((40.0 * scale).ceil() as i32).max(24);
    let width = size.width as i32;
    let height = chrome.min(size.height as i32);
    !monitors.iter().any(|monitor| {
        let origin = monitor.position();
        let extent = monitor.size();
        rects_overlap(
            pos.x,
            pos.y,
            width,
            height,
            origin.x,
            origin.y,
            extent.width as i32,
            extent.height as i32,
        )
    })
}

fn target_monitor(window: &WebviewWindow) -> Option<tauri::Monitor> {
    let monitors = window.available_monitors().ok()?;
    if let Ok(cursor) = window.cursor_position() {
        let cx = cursor.x.round() as i32;
        let cy = cursor.y.round() as i32;
        if let Some(found) = monitors.iter().find(|monitor| {
            let origin = monitor.position();
            let extent = monitor.size();
            rects_overlap(
                cx,
                cy,
                1,
                1,
                origin.x,
                origin.y,
                extent.width as i32,
                extent.height as i32,
            )
        }) {
            return Some(found.clone());
        }
    }
    window
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| monitors.into_iter().next())
}

fn center_on_monitor(window: &WebviewWindow, monitor: &tauri::Monitor) {
    let _ = window.unmaximize();
    let origin = monitor.position();
    let extent = monitor.size();
    let Ok(size) = window.outer_size() else {
        let _ = window.center();
        return;
    };
    let x = origin.x + (extent.width as i32 - size.width as i32) / 2;
    let y = origin.y + (extent.height as i32 - size.height as i32) / 2;
    let _ = window.set_position(PhysicalPosition::new(x, y));
}

fn logical_size_is_usable(width: f64, height: f64) -> bool {
    width >= MIN_INNER_WIDTH - 1.0 && height >= MIN_INNER_HEIGHT - 1.0
}

/// window-state restores a physical size and can bring a window back below
/// `min_inner_size` — a retina scale applied more than once, or a size captured
/// while the window was closing. `set_size` does not honor the minimum, so snap
/// back to the default logical size before the window is shown.
fn ensure_usable_window_size(window: &WebviewWindow) -> bool {
    let Ok(size) = window.inner_size() else {
        return false;
    };
    if size.width == 0 || size.height == 0 {
        return false;
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let width = size.width as f64 / scale;
    let height = size.height as f64 / scale;
    if logical_size_is_usable(width, height) {
        return false;
    }

    let _ = window.set_min_size(Some(LogicalSize::new(MIN_INNER_WIDTH, MIN_INNER_HEIGHT)));
    let _ = window.set_size(LogicalSize::new(DEFAULT_INNER_WIDTH, DEFAULT_INNER_HEIGHT));
    place_default_sized(window);
    true
}

fn monitor_containing_window(window: &WebviewWindow) -> Option<tauri::Monitor> {
    let pos = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    let monitors = window.available_monitors().ok()?;
    monitors.into_iter().find(|monitor| {
        let origin = monitor.position();
        let extent = monitor.size();
        rects_overlap(
            pos.x,
            pos.y,
            size.width as i32,
            size.height as i32,
            origin.x,
            origin.y,
            extent.width as i32,
            extent.height as i32,
        )
    })
}

fn place_default_sized(window: &WebviewWindow) {
    let Some(monitor) = monitor_containing_window(window).or_else(|| target_monitor(window)) else {
        let _ = window.center();
        return;
    };
    let _ = window.unmaximize();
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let width = (DEFAULT_INNER_WIDTH * scale).round() as i32;
    let height = (DEFAULT_INNER_HEIGHT * scale).round() as i32;
    let x = work.position.x + (work.size.width as i32 - width) / 2;
    let y = work.position.y + (work.size.height as i32 - height) / 2;
    let _ = window.set_position(PhysicalPosition::new(
        x.max(work.position.x),
        y.max(work.position.y),
    ));
}

fn clamp_window_to_screens(window: &WebviewWindow) {
    if ensure_usable_window_size(window) {
        return;
    }
    if !window_is_off_screen(window) {
        return;
    }
    if let Some(monitor) = target_monitor(window) {
        center_on_monitor(window, &monitor);
    } else {
        let _ = window.unmaximize();
        let _ = window.center();
    }
}

fn finish_reveal(window: &WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    clamp_window_to_screens(window);
    #[cfg(target_os = "macos")]
    {
        let _ = window.app_handle().show();
    }
    let _ = window.set_focus();
    let _ = window.request_user_attention(Some(UserAttentionType::Informational));
}

fn reveal_window(window: &WebviewWindow) {
    finish_reveal(window);
    // tao's set_focus is a no-op until the window is visible; window-state can
    // also re-apply a saved position after the first pass.
    let delayed = window.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(120));
        let handle = delayed.app_handle().clone();
        let _ = handle.run_on_main_thread(move || {
            finish_reveal(&delayed);
        });
    });
}

fn window_for_path(app: &AppHandle, path: &Path) -> Option<WebviewWindow> {
    let key = path_key(path);
    let raw = path.to_string_lossy().to_string();
    let state = app.state::<AppState>();
    let mapped = match state.open_paths.lock() {
        Ok(map) => map.get(&key).cloned().or_else(|| map.get(&raw).cloned()),
        Err(_) => None,
    }?;
    drop(state);
    app.get_webview_window(&mapped)
}

fn remember_path(app: &AppHandle, label: &str, path: &Path) {
    let key = path_key(path);
    if let Ok(mut open_paths) = app.state::<AppState>().open_paths.lock() {
        open_paths.retain(|_, existing| existing != label);
        open_paths.insert(key, label.to_string());
    }
}

fn path_for_label(app: &AppHandle, label: &str) -> Option<String> {
    let state = app.state::<AppState>();
    let map = state.open_paths.lock().ok()?;
    map.iter()
        .find_map(|(path, existing)| (existing == label).then(|| path.clone()))
}

fn create_document_window(app: &AppHandle, path: &Path) -> Result<(), String> {
    if let Some(existing) = window_for_path(app, path) {
        reveal_window(&existing);
        return Ok(());
    }
    let mut label = window_label_for(path);
    if app.get_webview_window(&label).is_some() {
        label = format!(
            "{label}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        );
    }

    allow_path(app, path);
    let title = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("MD File Reader");

    // Bind the path before the webview starts loading. Tauri treats anything other
    // than a bare "index.html" App URL as a relative join, so the file is delivered
    // through register_window / open-file instead of a query string.
    remember_path(app, &label, path);
    if let Ok(mut occupied) = app.state::<AppState>().occupied.lock() {
        occupied.insert(label.clone());
    }

    WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(DEFAULT_INNER_WIDTH, DEFAULT_INNER_HEIGHT)
        .min_inner_size(MIN_INNER_WIDTH, MIN_INNER_HEIGHT)
        .hidden_title(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .traffic_light_position(LogicalPosition::new(16.0, 18.0))
        .center()
        .build()
        .map_err(|err| {
            forget_window(app, &label);
            err.to_string()
        })?;

    if let Some(created) = app.get_webview_window(&label) {
        reveal_window(&created);
    }

    Ok(())
}

fn with_ext_normalized(path: PathBuf) -> String {
    let text = path.to_string_lossy().to_string();
    match Path::new(&text).extension().and_then(|ext| ext.to_str()) {
        Some("md" | "markdown" | "mdown" | "mkd" | "txt") => text,
        Some(_) | None => format!("{text}.md"),
    }
}

fn find_ready_blank(app: &AppHandle) -> Option<WebviewWindow> {
    let state = app.state::<AppState>();
    let occupied = state.occupied.lock().ok()?;
    let ready = state.ready.lock().ok()?;
    app.webview_windows().into_iter().find_map(|(label, window)| {
        if ready.contains(&label) && !occupied.contains(&label) {
            Some(window)
        } else {
            None
        }
    })
}

fn deliver_files(app: &AppHandle, files: Vec<PathBuf>) {
    if files.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    let _route = state.route.lock().unwrap();
    let mut remaining = Vec::new();
    for path in files {
        if let Some(existing) = window_for_path(app, &path) {
            reveal_window(&existing);
            continue;
        }
        remaining.push(path);
    }
    if remaining.is_empty() {
        return;
    }

    if let Some(blank) = find_ready_blank(app) {
        let mut iter = remaining.into_iter();
        if let Some(first) = iter.next() {
            let label = blank.label().to_string();
            if let Ok(mut occupied) = app.state::<AppState>().occupied.lock() {
                occupied.insert(label.clone());
            }
            remember_path(app, &label, &first);
            reveal_window(&blank);
            let _ = app.emit_to(
                label.as_str(),
                "open-file",
                first.to_string_lossy().to_string(),
            );
        }
        for extra in iter {
            let _ = create_document_window(app, &extra);
        }
        return;
    }

    if app.webview_windows().is_empty() {
        let started = app.state::<AppState>().started.load(Ordering::Relaxed);
        if started {
            for path in remaining {
                let _ = create_document_window(app, &path);
            }
        } else if let Ok(mut pending) = app.state::<AppState>().pending.lock() {
            pending.extend(remaining);
        }
        return;
    }

    // Windows exist but none are ready-and-blank (launch race, or all occupied).
    let any_unready_blank = {
        let state = app.state::<AppState>();
        let occupied = state.occupied.lock().unwrap();
        let ready = state.ready.lock().unwrap();
        app.webview_windows()
            .keys()
            .any(|label| !ready.contains(label) && !occupied.contains(label))
    };

    if any_unready_blank {
        if let Ok(mut pending) = app.state::<AppState>().pending.lock() {
            pending.extend(remaining);
        }
        return;
    }

    for path in remaining {
        let _ = create_document_window(app, &path);
    }
}

fn queue_or_open(app: &AppHandle, files: Vec<PathBuf>) {
    let files: Vec<PathBuf> = files.into_iter().filter(|path| is_supported(path)).collect();
    deliver_files(app, files);
}

fn ensure_watcher(app: &AppHandle) {
    let state = app.state::<AppState>();
    let mut watcher_slot = state.watcher.lock().unwrap();
    if watcher_slot.is_some() {
        return;
    }

    let handle = app.clone();
    let watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        let Ok(event) = result else {
            return;
        };
        if !matches!(
            event.kind,
            EventKind::Modify(_) | EventKind::Create(_) | EventKind::Remove(_)
        ) {
            return;
        }
        let state = handle.state::<AppState>();
        for path in event.paths {
            let key = PathBuf::from(path_key(&path));
            let ignore = state
                .last_write
                .lock()
                .ok()
                .and_then(|map| {
                    map.get(&key)
                        .copied()
                        .or_else(|| map.get(&path).copied())
                })
                .map(|at| at.elapsed() < Duration::from_millis(900))
                .unwrap_or(false);
            if ignore {
                continue;
            }
            let _ = handle.emit("file-changed", path_key(&path));
        }
    })
    .ok();

    *watcher_slot = watcher;
}

fn add_recent_path(app: &AppHandle, path: String) -> Result<(), String> {
    let key = path_key(Path::new(&path));
    let mut items = load_recent(app);
    items.retain(|item| path_key(Path::new(item)) != key && item != &path);
    items.insert(0, key);
    items.truncate(RECENT_LIMIT);
    save_recent(app, &items)?;
    let _ = app.emit("recent-changed", items.clone());
    let _ = install_app_menu(app);
    Ok(())
}

pub(crate) fn has_dirty(app: &AppHandle) -> bool {
    app.state::<AppState>()
        .dirty
        .lock()
        .map(|set| !set.is_empty())
        .unwrap_or(false)
}

fn forget_window(app: &AppHandle, label: &str) {
    if let Ok(mut dirty) = app.state::<AppState>().dirty.lock() {
        dirty.remove(label);
    }
    if let Ok(mut occupied) = app.state::<AppState>().occupied.lock() {
        occupied.remove(label);
    }
    if let Ok(mut ready) = app.state::<AppState>().ready.lock() {
        ready.remove(label);
    }
    if let Ok(mut open_paths) = app.state::<AppState>().open_paths.lock() {
        open_paths.retain(|_, existing| existing != label);
    }
}

#[tauri::command]
fn register_window(app: AppHandle, window: WebviewWindow) -> Vec<String> {
    let label = window.label().to_string();
    app.state::<AppState>()
        .started
        .store(true, Ordering::Relaxed);
    clamp_window_to_screens(&window);
    if let Ok(mut ready) = app.state::<AppState>().ready.lock() {
        ready.insert(label.clone());
    }

    if let Some(path) = path_for_label(&app, &label) {
        if let Ok(mut occupied) = app.state::<AppState>().occupied.lock() {
            occupied.insert(label);
        }
        return vec![path];
    }

    let state = app.state::<AppState>();
    let occupied = state
        .occupied
        .lock()
        .map(|set| set.contains(&label))
        .unwrap_or(false);
    if occupied {
        return Vec::new();
    }

    let files: Vec<PathBuf> = {
        let mut pending = state.pending.lock().unwrap();
        pending.drain(..).collect()
    };
    if files.is_empty() {
        return Vec::new();
    }

    if let Ok(mut occupied_set) = state.occupied.lock() {
        occupied_set.insert(label.clone());
    }

    let mut iter = files.into_iter();
    let first = iter.next();
    if let Some(path) = &first {
        remember_path(&app, &label, path);
    }
    for extra in iter {
        let _ = create_document_window(&app, &extra);
    }
    first
        .map(|path| path.to_string_lossy().to_string())
        .into_iter()
        .collect()
}

#[tauri::command]
fn set_window_path(app: AppHandle, window: WebviewWindow, path: Option<String>) {
    let label = window.label().to_string();
    let state = app.state::<AppState>();
    let mut open_paths = state.open_paths.lock().unwrap();
    open_paths.retain(|_, existing| existing != &label);
    if let Some(path) = path {
        open_paths.insert(path_key(Path::new(&path)), label);
    }
}

#[tauri::command]
fn set_window_occupied(window: WebviewWindow, occupied: bool) {
    let label = window.label().to_string();
    let app = window.app_handle();
    let state = app.state::<AppState>();
    let mut set = state.occupied.lock().unwrap();
    if occupied {
        set.insert(label);
    } else {
        set.remove(&label);
    }
}

#[tauri::command]
fn take_pending_files(app: AppHandle, window: WebviewWindow) -> Vec<String> {
    register_window(app, window)
}

#[tauri::command]
fn read_document(app: AppHandle, path: String) -> Result<Document, String> {
    let path = PathBuf::from(&path);
    if !is_supported(&path) {
        return Err("Unsupported file type".into());
    }
    let raw = fs::read_to_string(&path).map_err(|err| err.to_string())?;
    let line_ending = detect_line_ending(&raw);
    let (text, trailing_newline) = decode_text(&raw);
    let key = path_key(&path);
    allow_path(&app, Path::new(&key));
    if let Ok(mut originals) = app.state::<AppState>().original_raw.lock() {
        originals.insert(key.clone(), raw);
    }
    add_recent_path(&app, key.clone())?;
    Ok(Document {
        path: key,
        text,
        line_ending,
        trailing_newline,
    })
}

#[tauri::command]
fn write_document(app: AppHandle, payload: SavePayload) -> Result<(), String> {
    let path = PathBuf::from(&payload.path);
    if !is_supported(&path) {
        return Err("Unsupported file type".into());
    }
    let key = path_key(&path);
    let original = app
        .state::<AppState>()
        .original_raw
        .lock()
        .ok()
        .and_then(|map| map.get(&key).cloned().or_else(|| map.get(&payload.path).cloned()));
    let bytes = if let Some(raw) = unchanged_original(
        original.as_deref(),
        &payload.text,
        &payload.line_ending,
        payload.trailing_newline,
    ) {
        raw.as_bytes().to_vec()
    } else {
        encode_text(&payload.text, &payload.line_ending, payload.trailing_newline).into_bytes()
    };
    atomic_write(&path, &bytes)?;
    allow_path(&app, Path::new(&key));
    if let Ok(written) = String::from_utf8(bytes) {
        if let Ok(mut originals) = app.state::<AppState>().original_raw.lock() {
            originals.insert(key.clone(), written);
        }
    }
    if let Ok(mut last_write) = app.state::<AppState>().last_write.lock() {
        last_write.insert(PathBuf::from(&key), Instant::now());
        last_write.insert(path, Instant::now());
    }
    add_recent_path(&app, key)?;
    Ok(())
}

#[tauri::command]
async fn pick_file(app: AppHandle, window: WebviewWindow) -> Option<String> {
    app.dialog()
        .file()
        .set_parent(&window)
        .add_filter("Markdown", &["md", "markdown", "mdown", "mkd"])
        .add_filter("Text", &["txt"])
        .blocking_pick_file()
        .and_then(|file| file.into_path().ok())
        .map(|path| path.to_string_lossy().to_string())
}

#[tauri::command]
async fn pick_save_path(app: AppHandle, window: WebviewWindow, default_name: Option<String>) -> Option<String> {
    app.dialog()
        .file()
        .set_parent(&window)
        .add_filter("Markdown", &["md", "markdown"])
        .set_file_name(default_name.as_deref().unwrap_or("Untitled.md"))
        .blocking_save_file()
        .and_then(|file| file.into_path().ok())
        .map(with_ext_normalized)
}

#[tauri::command]
fn open_blank_window(app: AppHandle) -> Result<(), String> {
    let label = format!(
        "untitled-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    );
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title("Untitled")
        .inner_size(DEFAULT_INNER_WIDTH, DEFAULT_INNER_HEIGHT)
        .min_inner_size(MIN_INNER_WIDTH, MIN_INNER_HEIGHT)
        .hidden_title(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .traffic_light_position(LogicalPosition::new(16.0, 18.0))
        .center()
        .build()
        .map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
fn open_in_new_window(app: AppHandle, path: String) -> Result<(), String> {
    create_document_window(&app, Path::new(&path))
}

#[tauri::command]
fn set_window_dirty(app: AppHandle, window: WebviewWindow, dirty: bool) {
    let label = window.label().to_string();
    let state = app.state::<AppState>();
    let mut set = state.dirty.lock().unwrap();
    if dirty {
        set.insert(label);
    } else {
        set.remove(&label);
    }
}

#[tauri::command]
async fn unsaved_dialog(app: AppHandle, window: WebviewWindow, name: String) -> String {
    let result = app
        .dialog()
        .message(format!("Do you want to save the changes you made to {name}?"))
        .kind(MessageDialogKind::Warning)
        .title("MD File Reader")
        .parent(&window)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            "Save".into(),
            "Don't Save".into(),
            "Cancel".into(),
        ))
        .blocking_show_with_result();

    match result {
        MessageDialogResult::Yes => "save".into(),
        MessageDialogResult::No => "discard".into(),
        MessageDialogResult::Custom(label) if label == "Save" => "save".into(),
        MessageDialogResult::Custom(label) if label == "Don't Save" => "discard".into(),
        _ => "cancel".into(),
    }
}

#[tauri::command]
fn cancel_quit(app: AppHandle) {
    if let Ok(mut quitting) = app.state::<AppState>().quitting.lock() {
        *quitting = false;
    }
}

#[tauri::command]
fn print_document(window: WebviewWindow) -> Result<(), String> {
    window.print().map_err(|err| err.to_string())
}

#[tauri::command]
fn list_recent(app: AppHandle) -> Vec<String> {
    load_recent(&app)
        .into_iter()
        .filter(|path| Path::new(path).exists())
        .collect()
}

#[tauri::command]
fn clear_recent(app: AppHandle) -> Result<(), String> {
    save_recent(&app, &[])?;
    let _ = app.emit("recent-changed", Vec::<String>::new());
    let _ = install_app_menu(&app);
    Ok(())
}

#[tauri::command]
fn remove_recent(app: AppHandle, path: String) -> Result<(), String> {
    let key = path_key(Path::new(&path));
    let mut items = load_recent(&app);
    items.retain(|item| item != &path && path_key(Path::new(item)) != key);
    save_recent(&app, &items)?;
    let _ = app.emit("recent-changed", items);
    let _ = install_app_menu(&app);
    Ok(())
}

fn open_with_system(args: &[&str]) -> Result<(), String> {
    std::process::Command::new("open")
        .args(args)
        .spawn()
        .map(|_| ())
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://")
        || trimmed.starts_with("http://")
        || trimmed.starts_with("mailto:"))
    {
        return Err("Unsupported link".into());
    }
    open_with_system(&[trimmed])
}

#[tauri::command]
fn reveal_in_finder(path: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("No file path".into());
    }
    open_with_system(&["-R", &path])
}

#[tauri::command]
async fn pick_export_path(
    app: AppHandle,
    window: WebviewWindow,
    default_name: Option<String>,
) -> Option<String> {
    app.dialog()
        .file()
        .set_parent(&window)
        .add_filter("HTML", &["html", "htm"])
        .set_file_name(default_name.as_deref().unwrap_or("Untitled.html"))
        .blocking_save_file()
        .and_then(|file| file.into_path().ok())
        .map(|path| {
            let text = path.to_string_lossy().to_string();
            match Path::new(&text).extension().and_then(|ext| ext.to_str()) {
                Some("html" | "htm") => text,
                _ => format!("{text}.html"),
            }
        })
}

#[tauri::command]
fn write_export(path: String, contents: String) -> Result<(), String> {
    let path = PathBuf::from(&path);
    match path.extension().and_then(|ext| ext.to_str()) {
        Some("html" | "htm") => {}
        _ => return Err("Export path must be an HTML file".into()),
    }
    atomic_write(&path, contents.as_bytes())
}

fn note_stem(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    for ext in MARKDOWN_EXTS {
        let suffix = format!(".{ext}");
        if lower.ends_with(&suffix) {
            return name[..name.len() - suffix.len()].to_string();
        }
    }
    name.to_string()
}

fn resolve_note_in_dir(dir: &Path, target: &str) -> Option<PathBuf> {
    if target.split(['/', '\\']).any(|part| part == "..") {
        return None;
    }
    let mut names = vec![target.to_string()];
    let lower = target.to_ascii_lowercase();
    if !MARKDOWN_EXTS
        .iter()
        .any(|ext| lower.ends_with(&format!(".{ext}")))
    {
        names.push(format!("{target}.md"));
        names.push(format!("{target}.markdown"));
    }
    for name in &names {
        let path = dir.join(name);
        if path.is_file() && is_supported(&path) {
            return Some(path);
        }
    }
    let wanted = note_stem(target).to_ascii_lowercase();
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || !is_supported(&path) {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default();
        if note_stem(name).to_ascii_lowercase() == wanted {
            return Some(path);
        }
    }
    None
}

#[tauri::command]
fn resolve_note(from: Option<String>, target: String) -> Option<String> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return None;
    }
    let direct = PathBuf::from(trimmed);
    if direct.is_absolute() && direct.is_file() && is_supported(&direct) {
        return Some(direct.to_string_lossy().to_string());
    }
    let from = PathBuf::from(from.as_deref()?);
    let dir = from.parent()?;
    resolve_note_in_dir(dir, trimmed).map(|path| path_key(&path))
}

#[tauri::command]
fn watch_file(app: AppHandle, path: String) -> Result<(), String> {
    ensure_watcher(&app);
    let path = PathBuf::from(path_key(Path::new(&path)));
    let state = app.state::<AppState>();
    let mut watcher = state.watcher.lock().unwrap();
    let Some(watcher) = watcher.as_mut() else {
        return Err("Could not start the file watcher".into());
    };
    watcher
        .watch(&path, RecursiveMode::NonRecursive)
        .map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
fn set_native_theme(app: AppHandle, night: bool) {
    for (_, window) in app.webview_windows() {
        let _ = window.set_theme(Some(if night { Theme::Dark } else { Theme::Light }));
    }
}

fn focused_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.webview_windows()
        .into_values()
        .find(|window| window.is_focused().unwrap_or(false))
        .or_else(|| app.webview_windows().into_values().next())
}

fn emit_menu_action(app: &AppHandle, action: &str) {
    if let Some(window) = focused_window(app) {
        let _ = app.emit_to(window.label(), "menu-action", action.to_string());
    }
}

fn install_app_menu(app: &AppHandle) -> tauri::Result<()> {
    let about = AboutMetadata {
        name: Some("MD File Reader".into()),
        version: Some(update::version().to_string()),
        short_version: Some(update::build_label()),
        ..Default::default()
    };

    let recents = load_recent(app)
        .into_iter()
        .filter(|path| Path::new(path).exists())
        .collect::<Vec<_>>();
    let recent_items: Vec<MenuItem<_>> = recents
        .iter()
        .map(|path| {
            let name = Path::new(path)
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or(path);
            MenuItem::with_id(app, format!("recent:{path}"), name, true, None::<&str>)
        })
        .collect::<tauri::Result<Vec<_>>>()?;
    let recent_refs: Vec<&dyn IsMenuItem<_>> = recent_items
        .iter()
        .map(|item| item as &dyn IsMenuItem<_>)
        .collect();
    let recent_menu = if recent_refs.is_empty() {
        let empty = MenuItem::with_id(app, "recent-empty", "No Recent Files", false, None::<&str>)?;
        Submenu::with_id_and_items(app, "open-recent", "Open Recent", true, &[&empty])?
    } else {
        let clear = MenuItem::with_id(app, "clear-recent", "Clear Menu", true, None::<&str>)?;
        let mut items = recent_refs;
        items.push(&clear);
        Submenu::with_id_and_items(app, "open-recent", "Open Recent", true, &items)?
    };

    let new_item = MenuItem::with_id(app, "new", "New", true, Some("CmdOrCtrl+N"))?;
    let open_item = MenuItem::with_id(app, "open", "Open…", true, Some("CmdOrCtrl+O"))?;
    let save_item = MenuItem::with_id(app, "save", "Save", true, Some("CmdOrCtrl+S"))?;
    let save_as_item = MenuItem::with_id(app, "save-as", "Save As…", true, Some("CmdOrCtrl+Shift+S"))?;
    let export_item = MenuItem::with_id(app, "export-html", "Export as HTML…", true, None::<&str>)?;
    let reveal_item = MenuItem::with_id(app, "reveal", "Reveal in Finder", true, None::<&str>)?;
    let print_item = MenuItem::with_id(app, "print", "Print…", true, Some("CmdOrCtrl+P"))?;
    let find_item = MenuItem::with_id(app, "find", "Find…", true, Some("CmdOrCtrl+F"))?;

    let window_menu = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;

    let updates_item = MenuItem::with_id(app, "check-updates", "Check for Updates…", true, None::<&str>)?;
    let help_menu = Submenu::with_id_and_items(
        app,
        HELP_SUBMENU_ID,
        "Help",
        true,
        &[
            #[cfg(not(target_os = "macos"))]
            &PredefinedMenuItem::about(app, None, Some(about.clone()))?,
            &updates_item,
        ],
    )?;

    let menu = Menu::with_items(
        app,
        &[
            #[cfg(target_os = "macos")]
            &Submenu::with_items(
                app,
                "MD File Reader",
                true,
                &[
                    &PredefinedMenuItem::about(app, None, Some(about))?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::services(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::hide(app, None)?,
                    &PredefinedMenuItem::hide_others(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::quit(app, None)?,
                ],
            )?,
            #[cfg(not(any(
                target_os = "linux",
                target_os = "dragonfly",
                target_os = "freebsd",
                target_os = "netbsd",
                target_os = "openbsd"
            )))]
            &Submenu::with_items(
                app,
                "File",
                true,
                &[
                    &new_item,
                    &open_item,
                    &recent_menu,
                    &PredefinedMenuItem::separator(app)?,
                    &save_item,
                    &save_as_item,
                    &export_item,
                    &reveal_item,
                    &PredefinedMenuItem::separator(app)?,
                    &print_item,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::close_window(app, None)?,
                    #[cfg(not(target_os = "macos"))]
                    &PredefinedMenuItem::quit(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(app, None)?,
                    &PredefinedMenuItem::redo(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &find_item,
                ],
            )?,
            #[cfg(target_os = "macos")]
            &Submenu::with_items(
                app,
                "View",
                true,
                &[&PredefinedMenuItem::fullscreen(app, None)?],
            )?,
            &window_menu,
            &help_menu,
        ],
    )?;
    app.set_menu(menu)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::VISIBLE)
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let files = argv
                .into_iter()
                .skip(1)
                .filter(|arg| !arg.starts_with('-'))
                .map(PathBuf::from)
                .collect();
            queue_or_open(app, files);
        }))
        .manage(AppState::new())
        .invoke_handler(tauri::generate_handler![
            register_window,
            take_pending_files,
            set_window_occupied,
            set_window_path,
            read_document,
            write_document,
            pick_file,
            pick_save_path,
            open_in_new_window,
            open_blank_window,
            set_window_dirty,
            unsaved_dialog,
            cancel_quit,
            print_document,
            list_recent,
            clear_recent,
            remove_recent,
            watch_file,
            resolve_note,
            set_native_theme,
            open_external,
            reveal_in_finder,
            pick_export_path,
            write_export,
            update::check_for_update
        ])
        .on_menu_event(|app, event| {
            let id = event.id().0.as_str();
            if let Some(path) = id.strip_prefix("recent:") {
                queue_or_open(app, vec![PathBuf::from(path)]);
                return;
            }
            if id == "clear-recent" {
                let _ = clear_recent(app.clone());
                return;
            }
            emit_menu_action(app, id);
        })
        .on_window_event(|window, event| {
            match event {
                WindowEvent::Focused(true) => {
                    if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
                        clamp_window_to_screens(&webview);
                    }
                }
                WindowEvent::Destroyed => {
                    let label = window.label().to_string();
                    let app = window.app_handle().clone();
                    forget_window(&app, &label);
                    let quitting = app
                        .state::<AppState>()
                        .quitting
                        .lock()
                        .map(|flag| *flag)
                        .unwrap_or(false);
                    if quitting && !has_dirty(&app) {
                        app.exit(0);
                    }
                }
                _ => {}
            }
        })
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            install_app_menu(app.handle())?;
            for (_, window) in app.webview_windows() {
                ensure_usable_window_size(&window);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app, event| match event {
        tauri::RunEvent::ExitRequested { api, .. } => {
            let labels: Vec<String> = app.webview_windows().keys().cloned().collect();
            if labels.is_empty() {
                return;
            }
            api.prevent_exit();
            if let Ok(mut quitting) = app.state::<AppState>().quitting.lock() {
                *quitting = true;
            }
            for label in labels {
                let _ = app.emit_to(label.as_str(), "quit-requested", ());
            }
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        tauri::RunEvent::Opened { urls } => {
            let files = urls
                .into_iter()
                .filter_map(|url| url.to_file_path().ok())
                .collect();
            queue_or_open(app, files);
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if has_visible_windows {
                for (_, window) in app.webview_windows() {
                    reveal_window(&window);
                }
            } else {
                let pending = if let Ok(mut pending) = app.state::<AppState>().pending.lock() {
                    pending.drain(..).collect::<Vec<_>>()
                } else {
                    Vec::new()
                };
                if pending.is_empty() {
                    let _ = open_blank_window(app.clone());
                } else {
                    deliver_files(app, pending);
                }
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::{decode_text, encode_text};
    use std::fs;

    #[test]
    fn roundtrip_preserves_crlf_and_trailing_newline() {
        let original = "---\ntitle: x\n---\n\n- [ ] a\n";
        let encoded = encode_text(original, "crlf", true);
        assert!(encoded.contains("\r\n"));
        let (text, trailing) = decode_text(&encoded);
        let again = encode_text(&text, "crlf", trailing);
        assert_eq!(encoded, again);
    }

    #[test]
    fn atomic_write_replaces_file() {
        let dir = std::env::temp_dir().join("md-reader-test");
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("note.md");
        fs::write(&path, "old").unwrap();
        super::atomic_write(&path, b"new content\n").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new content\n");
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn resolve_note_finds_md_in_same_folder() {
        let dir = std::env::temp_dir().join("md-reader-wiki");
        let _ = fs::create_dir_all(&dir);
        let note = dir.join("Welcome.md");
        fs::write(&note, "# hi\n").unwrap();
        let found = super::resolve_note_in_dir(&dir, "welcome").unwrap();
        assert!(found.is_file());
        assert_eq!(
            found.file_stem().unwrap().to_string_lossy().to_ascii_lowercase(),
            "welcome"
        );
        let _ = fs::remove_file(&note);
    }

    #[test]
    fn offscreen_rects_do_not_overlap() {
        assert!(!super::rects_overlap(-964, -1050, 1920, 969, 0, 0, 1470, 956));
        assert!(super::rects_overlap(80, 60, 1180, 840, 0, 0, 1470, 956));
        assert!(super::rects_overlap(1920, 0, 1180, 840, 1920, 0, 1920, 1080));
    }

    #[test]
    fn tiny_restored_sizes_are_not_usable() {
        assert!(!super::logical_size_is_usable(147.5, 105.0));
        assert!(!super::logical_size_is_usable(590.0, 420.0));
        assert!(!super::logical_size_is_usable(700.0, 800.0));
        assert!(super::logical_size_is_usable(720.0, 520.0));
        assert!(super::logical_size_is_usable(1180.0, 840.0));
    }

    #[test]
    fn mixed_line_endings_are_detected() {
        assert_eq!(super::detect_line_ending("a\nb\n"), "lf");
        assert_eq!(super::detect_line_ending("a\r\nb\r\n"), "crlf");
        assert_eq!(super::detect_line_ending("a\r\nb\nc\n"), "mixed");
    }

    #[test]
    fn unchanged_mixed_file_keeps_original_bytes() {
        let original = "alpha\r\nbeta\ngamma\n";
        let (text, trailing) = super::decode_text(original);
        let kept = super::unchanged_original(Some(original), &text, "mixed", trailing);
        assert_eq!(kept, Some(original));
        assert!(super::unchanged_original(Some(original), "changed\n", "mixed", true).is_none());
    }

    #[test]
    fn encode_does_not_force_crlf_on_mixed() {
        let encoded = super::encode_text("a\nb\n", "mixed", true);
        assert_eq!(encoded, "a\nb\n");
    }

    #[test]
    fn supported_extensions_are_case_insensitive() {
        assert!(super::is_supported(std::path::Path::new("Note.MD")));
        assert!(super::is_supported(std::path::Path::new("readme.markdown")));
        assert!(!super::is_supported(std::path::Path::new("photo.png")));
    }

    #[test]
    fn save_as_appends_md_only_when_needed() {
        assert_eq!(
            super::with_ext_normalized(std::path::PathBuf::from("notes.markdown")),
            "notes.markdown"
        );
        assert_eq!(
            super::with_ext_normalized(std::path::PathBuf::from("notes")),
            "notes.md"
        );
    }

    #[test]
    fn resolve_note_misses_unknown_and_ignores_parent_escape_as_filename() {
        let dir = std::env::temp_dir().join("md-reader-wiki-miss");
        let _ = fs::create_dir_all(&dir);
        assert!(super::resolve_note_in_dir(&dir, "missing-note").is_none());
        assert!(super::resolve_note_in_dir(&dir, "../secret").is_none());
    }

    #[test]
    fn atomic_write_preserves_permissions() {
        let dir = std::env::temp_dir().join("md-reader-perms");
        let _ = fs::create_dir_all(&dir);
        let path = dir.join("note.md");
        fs::write(&path, "old").unwrap();
        let before = fs::metadata(&path).unwrap().permissions();
        super::atomic_write(&path, b"new\n").unwrap();
        let after = fs::metadata(&path).unwrap().permissions();
        assert_eq!(before, after);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn fidelity_sample_roundtrip_is_stable() {
        let raw = fs::read_to_string("../samples/fidelity.md").expect("samples/fidelity.md");
        let ending = super::detect_line_ending(&raw);
        let (text, trailing) = super::decode_text(&raw);
        let encoded = super::encode_text(&text, &ending, trailing);
        assert_eq!(encoded, raw);
        assert_eq!(
            super::unchanged_original(Some(&raw), &text, &ending, trailing),
            Some(raw.as_str())
        );
    }
}
