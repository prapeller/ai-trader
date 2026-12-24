#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::Duration,
};
use tauri::{Manager, webview::{PermissionKind, PermissionResponse}};

struct Core {
    child: Mutex<Child>,
    port: u16,
    token: String,
}

impl Drop for Core {
    fn drop(&mut self) {
        if let Ok(child) = self.child.get_mut() {
            drop(child.stdin.take());
        }
    }
}

fn launch(dir: PathBuf) -> Result<Core, String> {
    let path = dir.join("runtime").join("core").join(if cfg!(windows) {
        "trader-core.exe"
    } else {
        "trader-core"
    });
    let mut command = if cfg!(debug_assertions) {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut python = Command::new(root.join(if cfg!(windows) {
            ".venv/Scripts/python.exe"
        } else {
            ".venv/bin/python"
        }));
        python.arg(root.join("core/main.py"));
        python
    } else {
        Command::new(path)
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()
        .map_err(|e| format!("Не удалось открыть ядро. {e}"))?;
    let token = format!("{:032x}{:032x}", rand::random::<u128>(), rand::random::<u128>());
    writeln!(child.stdin.as_mut().unwrap(), "{token}").map_err(|e| e.to_string())?;
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).map_err(|e| e.to_string())?;
    let info: Value = serde_json::from_str(&line).map_err(|_| "Ядро не запустилось. Проверьте установку.")?;
    let port = info["port"].as_u64().and_then(|n| u16::try_from(n).ok())
        .ok_or_else(|| info["error"].as_str().unwrap_or("Ошибка при запуске").to_owned())?;
    Ok(Core { child: Mutex::new(child), port, token })
}

#[tauri::command]
async fn request(window: tauri::Window, core: tauri::State<'_, Result<Core, String>>, action: String, data: Value) -> Result<Value, String> {
    if window.label() != "main" { return Err("Доступ запрещён".into()); }
    let core = core.inner().as_ref().map_err(Clone::clone)?;
    let address = format!("http://127.0.0.1:{}/command", core.port);
    let auth = format!("Bearer {}", core.token);
    tauri::async_runtime::spawn_blocking(move || {
        let agent = ureq::Agent::config_builder()
            .proxy(None).max_redirects(0).timeout_global(Some(Duration::from_secs(165)))
            .build().new_agent();
        let body = serde_json::json!({"action":action,"data":data}).to_string();
        let mut result = agent.post(address).header("Authorization", auth)
            .header("Content-Type","application/json").send(body.as_bytes())
            .map_err(|_| "Нет связи с ядром. Сверьте заявки в Bybit до любых повторных действий.")?;
        let bytes = result.body_mut().read_to_vec().map_err(|_| "Ошибка чтения ответа")?;
        serde_json::from_slice(&bytes).map_err(|_| "Не удалось прочитать ответ ядра".into())
    }).await.map_err(|e| e.to_string())?
}

fn main() {
    tauri::Builder::default()
        .on_permission_request(|webview, kind| {
            let local = webview.url().is_ok_and(|url| {
                let origin = (url.scheme(), url.host_str(), url.port());
                matches!(origin, ("tauri", Some("localhost"), None) |
                    ("http" | "https", Some("tauri.localhost"), None))
                    || (cfg!(debug_assertions) && origin == ("http", Some("127.0.0.1"), Some(5173)))
            });
            match kind {
                PermissionKind::Microphone if local && webview.label() == "main" => PermissionResponse::Allow,
                PermissionKind::Microphone | PermissionKind::Camera => PermissionResponse::Deny,
                _ => PermissionResponse::Default,
            }
        })
        .setup(|app| {
            #[cfg(target_os = "linux")]
            if let Some(window) = app.get_webview_window("main") {
                window.with_webview(|webview| {
                    use webkit2gtk::{SettingsExt, WebViewExt};

                    if let Some(settings) = webview.inner().settings() {
                        settings.set_enable_media_stream(true);
                    }
                })?;
            }
            app.manage(launch(app.path().resource_dir()?));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![request])
        .run(tauri::generate_context!())
        .expect("Ошибка запуска AI Trader");
}
