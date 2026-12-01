//! 把「动作」落到真实的 macOS 操作上。
//!
//! 全部通过系统自带命令行工具完成（osascript / open / screencapture），
//! 不引入额外 crate，也不需要额外授权（锁屏需「辅助功能」权限）。

use crate::config::ActionSpec;
use std::process::Command;

fn osa(script: &str) -> Result<String, String> {
    let out = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(script)
        .output()
        .map_err(|e| format!("osascript 启动失败: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

fn shell(script: &str) -> Result<String, String> {
    let out = Command::new("/bin/zsh")
        .arg("-lc")
        .arg(script)
        .output()
        .map_err(|e| format!("zsh 启动失败: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// 找到正在运行的播放器并执行命令；都没有时退回发送空格键
fn media(verb: &str) -> Result<String, String> {
    let players = [
        ("Music", "playpause"),
        ("Spotify", "playpause"),
        ("QQMusic", "playpause"),
        ("NeteaseMusic", "playpause"),
        ("IINA", "playpause"),
        ("VLC", "play"),
    ];
    let running = osa(
        "tell application \"System Events\" to get name of every application process",
    )?;

    for (app, fallback_verb) in players {
        if !running.contains(app) {
            continue;
        }
        let v = if verb == "playpause" { fallback_verb } else { verb };
        let script = format!("tell application \"{app}\" to {v}");
        if let Ok(_) = osa(&script) {
            return Ok(format!("{app} ← {verb}"));
        }
    }

    // 兜底：给当前前台应用发空格键
    osa("tell application \"System Events\" to key code 49")?;
    Ok("空格键 ← 无已知播放器".into())
}

pub fn run(spec: &ActionSpec) -> Result<String, String> {
    match spec.kind.as_str() {
        "none" => Ok("未绑定动作".into()),
        "play_pause" => media("playpause"),
        "next_track" => media("next track"),
        "prev_track" => media("previous track"),
        "screenshot" => {
            let ts = chrono::Local::now().format("%Y%m%d-%H%M%S");
            let dir = std::env::var("HOME").unwrap_or_default();
            let path = format!("{dir}/Desktop/DeskPet-{ts}.png");
            let out = Command::new("/usr/sbin/screencapture")
                .args(["-x", &path])
                .output()
                .map_err(|e| format!("screencapture 失败: {e}"))?;
            if out.status.success() {
                Ok(format!("已保存 {path}"))
            } else {
                Err(String::from_utf8_lossy(&out.stderr).to_string())
            }
        }
        "lock_screen" => osa(
            "tell application \"System Events\" to keystroke \"q\" using {control down, command down}",
        )
        .map(|_| "已锁屏".to_string()),
        "open_app" => {
            let app = spec.arg.as_deref().unwrap_or("").trim();
            if app.is_empty() {
                return Err("未配置 App 名称".into());
            }
            let out = Command::new("/usr/bin/open")
                .args(["-a", app])
                .output()
                .map_err(|e| format!("open 失败: {e}"))?;
            if out.status.success() {
                Ok(format!("已打开 {app}"))
            } else {
                Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
            }
        }
        "volume" => {
            let v: i32 = spec
                .arg
                .as_deref()
                .unwrap_or("50")
                .trim()
                .parse()
                .map_err(|_| "音量必须是 0-100 的整数".to_string())?;
            let v = v.clamp(0, 100);
            osa(&format!("set volume output volume {v}")).map(|_| format!("音量 → {v}"))
        }
        "notes" => osa(
            "tell application \"Notes\"\nactivate\nmake new note with properties {body:\"DeskPet 触发于 \" & (current date) as string}\nend tell",
        )
        .map(|_| "已新建备忘录".to_string()),
        "script" => {
            let s = spec.arg.as_deref().unwrap_or("").trim();
            if s.is_empty() {
                return Err("未配置脚本".into());
            }
            shell(s).map(|out| {
                if out.is_empty() {
                    "脚本执行完成".to_string()
                } else {
                    format!("脚本输出: {out}")
                }
            })
        }
        other => Err(format!("未知动作类型: {other}")),
    }
}
