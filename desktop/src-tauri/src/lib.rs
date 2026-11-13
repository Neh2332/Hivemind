use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{Emitter, Manager, RunEvent, State};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const STDERR_TAIL: usize = 30;

#[derive(Default, Clone, Serialize)]
struct ServerInfo {
    port: Option<u16>,
    token: String,
    version: Option<String>,
    error: Option<String>,
    open: Option<String>,
}

#[derive(Default)]
struct Server {
    info: Mutex<ServerInfo>,
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    stderr_tail: Mutex<VecDeque<String>>,
}

fn new_token() -> String {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf).expect("the OS random source is unavailable");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn serve_candidates() -> Vec<(String, Vec<String>)> {
    let mut tail = ["serve", "--token-stdin", "--port", "0", "--parent-pid"].map(String::from).to_vec();
    tail.push(std::process::id().to_string());
    let repo = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let uv_run = |dev: bool| {
        let mut args: Vec<String> = ["run", "--project", repo, "hm"].map(String::from).to_vec();
        args.extend(tail.clone());
        if dev {
            args.push("--dev".into());
        }
        ("uv".to_string(), args)
    };
    let mut out = Vec::new();
    if let Ok(hm) = std::env::var("HIVEMIND_HM") {
        if !hm.trim().is_empty() {
            out.push((hm, tail.clone()));
        }
    }
    if cfg!(debug_assertions) {
        out.push(uv_run(true));
    } else {
        out.push(("hm".into(), tail.clone()));
        if std::path::Path::new(repo).join("pyproject.toml").exists() {
            out.push(uv_run(false));
        }
    }
    out
}

fn start_server(server: Arc<Server>) {
    let token = new_token();
    server.info.lock().unwrap().token = token.clone();
    let mut tried = Vec::new();
    let mut spawned = None;
    for (program, args) in serve_candidates() {
        let mut cmd = Command::new(&program);
        cmd.args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("PYTHONUTF8", "1")
            .env_remove("HIVEMIND_SERVER_TOKEN")
            .env_remove("CLAUDECODE")
            .env_remove("CLAUDE_CODE_ENTRYPOINT")
            .env_remove("HIVEMIND_DESKTOP");
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        match cmd.spawn() {
            Ok(c) => {
                spawned = Some(c);
                break;
            }
            Err(e) => tried.push(format!("{program}: {e}")),
        }
    }
    let mut child = match spawned {
        Some(c) => c,
        None => {
            server.info.lock().unwrap().error = Some(format!(
                "Couldn't start Hivemind's local server ({}). Install Hivemind with `uv tool install --editable <path to Hivemind>` so `hm` is on PATH, or set HIVEMIND_HM to the hm executable.",
                tried.join("; ")
            ));
            return;
        }
    };

    let mut stdin = child.stdin.take().expect("stdin is piped");
    if let Err(e) = writeln!(stdin, "{token}").and_then(|_| stdin.flush()) {
        server.info.lock().unwrap().error = Some(format!("Couldn't hand the access token to hm serve: {e}"));
    }
    *server.stdin.lock().unwrap() = Some(stdin);

    let stdout = child.stdout.take().expect("stdout is piped");
    let stderr = child.stderr.take().expect("stderr is piped");
    *server.child.lock().unwrap() = Some(child);

    let s = server.clone();
    thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            eprintln!("[hm serve] {line}");
            let mut tail = s.stderr_tail.lock().unwrap();
            tail.push_back(line);
            while tail.len() > STDERR_TAIL {
                tail.pop_front();
            }
        }
    });

    let s = server.clone();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
                if v.get("event").and_then(|e| e.as_str()) == Some("ready") && s.info.lock().unwrap().port.is_none() {
                    let mut info = s.info.lock().unwrap();
                    info.port = v.get("port").and_then(|p| p.as_u64()).map(|p| p as u16);
                    info.version = v.get("version").and_then(|p| p.as_str()).map(String::from);
                    continue;
                }
            }
            println!("[hm serve] {line}");
        }
        thread::sleep(Duration::from_millis(200));
        let mut info = s.info.lock().unwrap();
        if info.error.is_none() {
            let tail: Vec<String> = s.stderr_tail.lock().unwrap().iter().cloned().collect();
            let detail = if tail.is_empty() { String::new() } else { format!("\n\n{}", tail.join("\n")) };
            info.error = Some(if info.port.is_some() {
                format!("Hivemind's local server stopped. Restart the app.{detail}")
            } else {
                format!("Hivemind's local server exited before it was ready.{detail}")
            });
            info.port = None;
        }
    });
}

fn stop_server(server: &Server) {
    server.stdin.lock().unwrap().take();
    if let Some(mut child) = server.child.lock().unwrap().take() {
        for _ in 0..20 {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn open_arg<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    args.into_iter()
        .skip(1)
        .find(|a| !a.starts_with('-') && !a.trim().is_empty())
        .or_else(|| std::env::var("HIVEMIND_OPEN").ok().filter(|v| !v.trim().is_empty()))
}

#[tauri::command]
fn server_info(server: State<'_, Arc<Server>>) -> ServerInfo {
    server.info.lock().unwrap().clone()
}

pub fn run() {
    let server = Arc::new(Server::default());
    server.info.lock().unwrap().open = open_arg(std::env::args());
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(target) = open_arg(args) {
                let _ = app.emit("open-workspace", target);
            }
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .manage(server.clone())
        .setup(move |_app| {
            start_server(server.clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![server_info])
        .build(tauri::generate_context!())
        .expect("error while building Hivemind Desktop");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            let server = handle.state::<Arc<Server>>();
            stop_server(&server);
        }
    });
}
