//! Warnet one-click launcher (no external crates).
//!
//! First run : finds Python, creates server/.venv, installs the dependencies,
//!            writes server/.env (with a fresh enrollment secret), starts the
//!            server in the background and opens the dashboard.
//! Next runs: the server is already up -> just opens the dashboard.
//!
//! Build:    cargo build --release   -> target/release/warnet-launcher(.exe)
//!           Windows: put warnet-launcher.exe in the warnet-management-system
//!           folder (next to "server") and double-click it.
use std::env;
use std::fs::File;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::time::{Duration, Instant};

/// Exit code 0 = the dashboard was opened (server up), 1 = setup failed, read the window.
fn main() -> ExitCode {
    let port: u16 = env::var("WARNET_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8000);
    let url = format!("http://127.0.0.1:{}", port);

    if health(port) {
        println!("Warnet server is already running - opening the dashboard.");
        open_browser(&url);
        return ExitCode::SUCCESS;
    }
    let root = match find_root() {
        Some(r) => r,
        None => {
            println!("No server folder found next to this program.");
            println!("Put warnet-launcher in the warnet-management-system folder (next to \"server\").");
            pause();
            return ExitCode::FAILURE;
        }
    };
    let server = root.join("server");
    println!("=== Premium Gaming first-time setup ===");

    // --- Python -----------------------------------------------------------------
    let mut python = find_python();
    if python.is_empty() && cfg!(windows) {
        println!("Python 3 was not found. Trying to install Python 3.12 via winget (needs internet)...");
        let _ = run(
            "winget",
            &[],
            &["install", "-e", "--id", "Python.Python.3.12", "--accept-source-agreements", "--accept-package-agreements"],
            None,
        );
        python = find_python();
    }
    if python.is_empty() {
        println!("Python 3 was not found. Install Python 3.10+ from python.org,");
        println!("tick \"Add to PATH\" in its installer, then run this program again.");
        pause();
        return ExitCode::FAILURE;
    }
    println!("[ok] Python: {}", python.join(" "));
    let program = python[0].clone();
    let mut prefix = python.clone();
    prefix.remove(0); // args that always precede the real arguments ("py -3")

    // --- private environment + dependencies ------------------------------------
    let venv_python = venv_python(&server);
    if !venv_python.exists() {
        println!("Creating the server's private Python environment (once)...");
        if !run(&program, &prefix, &["-m", "venv", ".venv"], Some(&server)) {
            println!("Could not create the environment - see the errors above.");
            pause();
            return ExitCode::FAILURE;
        }
    }
    println!("Installing the server dependencies (internet needed once)...");
    if !run(
        &venv_python.to_string_lossy(),
        &[],
        &["-m", "pip", "install", "--quiet", "-r", "requirements.txt"],
        Some(&server),
    ) {
        println!("Installing the dependencies failed - is this PC online? Run this program again when it is.");
        pause();
        return ExitCode::FAILURE;
    }
    println!("[ok] Dependencies");

    // --- configuration ----------------------------------------------------------
    let env_file = server.join(".env");
    let first_run = !env_file.exists();
    if first_run {
        let secret = capture(&venv_python.to_string_lossy(), &["-c", "import secrets; print(secrets.token_hex(24))"])
            .trim()
            .to_string();
        let text = format!(
            "WARNET_AGENT_ENROLL_SECRET={}\nWARNET_CAFE_NAME=Premium Gaming\nWARNET_TIMEZONE=Asia/Jakarta\n",
            secret
        );
        if secret.is_empty() || write_text(&env_file, &text).is_err() {
            println!("Could not write {} - is the folder writable?", env_file.display());
            pause();
            return ExitCode::FAILURE;
        }
        println!("[ok] server/.env created - enrollment secret (the dashboard's Setup tab turns it into ready-made agent setups): {}", secret);
    }
    println!("[ok] Configuration");

    // --- auto-start: the server comes back after every reboot (Windows) --------
    #[cfg(windows)]
    if first_run {
        println!("Installing auto-start (the server comes back after every reboot)...");
        let done = match Command::new(&venv_python)
            .args(["run.py", "install-autostart"])
            .current_dir(&server)
            .output()
        {
            Ok(out) => out.status.success() && String::from_utf8_lossy(&out.stdout).contains("[ok]"),
            Err(_) => false,
        };
        if done {
            println!("[ok] Auto-start installed (undo: START-HERE.bat /remove-startup).");
        } else {
            println!("Note: auto-start could not be installed - the server will not come back by itself after a reboot.");
        }
    }

    // --- firewall, best effort (Windows: needs administrator) --------------------
    #[cfg(windows)]
    {
        if open_firewall_port(port) {
            println!("[ok] Firewall: TCP port {} is open for the gaming PCs.", port);
        } else {
            println!("Note: could not open TCP port {} in the firewall (run once as administrator to do that).", port);
            println!("Without it the gaming PCs cannot connect: Windows Security > Firewall > Allow an app through firewall.");
        }
    }

    // --- start the server -------------------------------------------------------
    println!("Starting the Warnet server in the background...");
    let log = server.join(".warnet-server.log");
    let err_log = server.join(".warnet-server.err.log");
    let mut command = Command::new(&venv_python);
    command
        .arg("run.py")
        .env("WARNET_PORT", port.to_string())
        .current_dir(&server);
    if let Ok(file) = File::create(&log) {
        command.stdout(Stdio::from(file));
    }
    if let Ok(file) = File::create(&err_log) {
        command.stderr(Stdio::from(file));
    }
    detach(&mut command);
    if let Err(e) = command.spawn() {
        println!("Could not start the server: {}", e);
        pause();
        return ExitCode::FAILURE;
    }

    println!("Waiting for the server to come up...");
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(90) {
        if health(port) {
            println!("[ok] Server is up.");
            let lan_ip = detect_lan_ip().unwrap_or_else(|| "127.0.0.1".to_string());
            println!("Buka di PC ini      : http://127.0.0.1:{}", port);
            println!("Buka dari HP / Tablet: http://{}:{}", lan_ip, port);
            println!("Billboard Publik     : http://{}:{}/billboard", lan_ip, port);
            println!("Booking & Antrean HP : http://{}:{}/booking", lan_ip, port);
            println!("Layar TV Kiosk       : http://{}:{}/tv", lan_ip, port);
            println!("First admin password : server/data/initial-admin-password.txt (deleted after first sign-in).");
            println!("Gaming PCs: in the dashboard open the Setup tab and download the ready-made agent setup (no typing).");
            open_browser(&url);
            println!("Run this program any time: with the server up it just opens the dashboard.");
            pause();
            return ExitCode::SUCCESS;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    println!("The server did not come up in time - see {} and {}", log.display(), err_log.display());
    pause();
    ExitCode::FAILURE
}

fn find_root() -> Option<PathBuf> {
    if let Ok(exe) = env::current_exe() {
        if let Some(folder) = exe.parent() {
            if folder.join("server").is_dir() {
                return Some(folder.to_path_buf());
            }
        }
    }
    if let Ok(cwd) = env::current_dir() {
        if cwd.join("server").is_dir() {
            return Some(cwd);
        }
    }
    None
}

fn find_python() -> Vec<String> {
    let candidates: &[(&str, &[&str])] = if cfg!(windows) {
        &[("py", &["-3"]), ("python", &[])]
    } else {
        &[("python3", &[]), ("python", &[])]
    };
    let mut full: Vec<String> = Vec::new();
    for (program, args) in candidates {
        let ok = Command::new(program)
            .args(*args)
            .arg("-c")
            .arg("import sys")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok {
            full.push(program.to_string());
            for a in *args {
                full.push(a.to_string());
            }
            return full;
        }
    }
    full
}

fn venv_python(server: &Path) -> PathBuf {
    if cfg!(windows) {
        server.join(".venv").join("Scripts").join("python.exe")
    } else {
        server.join(".venv").join("bin").join("python")
    }
}

/// The server must keep running after this program, and its window, are gone.
#[cfg(windows)]
fn detach(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const DETACHED_PROCESS: u32 = 0x0000_0008; // no console: closing the window cannot reach it
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200; // ignores Ctrl+C typed in this window
    command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
}

#[cfg(unix)]
fn detach(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    // a new session without a controlling terminal: closing the window or a
    // hang-up of the terminal cannot reach the server
    unsafe {
        command.pre_exec(|| {
            extern "C" {
                fn setsid() -> i32;
            }
            if setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

#[cfg(windows)]
fn open_firewall_port(port: u16) -> bool {
    let local_port = format!("localport={}", port);
    run(
        "netsh",
        &[],
        &["advfirewall", "firewall", "add", "rule", "name=Premium Gaming Server", "dir=in",
          "action=allow", "protocol=TCP", &local_port],
        None,
    )
}

fn health(port: u16) -> bool {
    let addr: SocketAddr = match format!("127.0.0.1:{}", port).parse() {
        Ok(a) => a,
        Err(_) => return false,
    };
    let mut stream = match TcpStream::connect_timeout(&addr, Duration::from_secs(2)) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let request = format!("GET /api/health HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n");
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    // headers and body can arrive separately: read until the server closes the
    // connection (HTTP/1.0) or no more data comes
    let mut raw: Vec<u8> = Vec::new();
    let mut buf = [0u8; 2048];
    loop {
        match stream.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                raw.extend_from_slice(&buf[..n]);
                if raw.len() > 64 * 1024 {
                    break;
                }
            }
        }
    }
    let text = String::from_utf8_lossy(&raw);
    // the body of this server's /api/health: {"status":"ok",...}
    text.starts_with("HTTP/1.") && text.contains(" 200 ") && text.contains("\"status\":\"ok\"")
}

fn run(program: &str, prefix: &[String], args: &[&str], cwd: Option<&Path>) -> bool {
    let mut command = Command::new(program);
    for a in prefix {
        command.arg(a);
    }
    for a in args {
        command.arg(a);
    }
    if let Some(dir) = cwd {
        command.current_dir(dir);
    }
    command.status().map(|s| s.success()).unwrap_or(false)
}

fn capture(program: &str, args: &[&str]) -> String {
    let mut command = Command::new(program);
    for a in args {
        command.arg(a);
    }
    command
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default()
}

fn write_text(path: &Path, text: &str) -> std::io::Result<()> {
    let mut file = File::create(path)?;
    file.write_all(text.as_bytes())
}

fn open_browser(url: &str) {
    if cfg!(windows) {
        let _ = Command::new("cmd").args(["/C", "start", "", url]).spawn();
    } else if cfg!(target_os = "macos") {
        let _ = Command::new("open").arg(url).spawn();
    } else {
        let _ = Command::new("xdg-open").arg(url).spawn();
    }
}

fn detect_lan_ip() -> Option<String> {
    let sock = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    Some(sock.local_addr().ok()?.ip().to_string())
}

fn pause() {
    print!("Press Enter to close... ");
    let _ = std::io::stdout().flush();
    let mut line = String::new();
    let _ = std::io::stdin().read_line(&mut line);
}
