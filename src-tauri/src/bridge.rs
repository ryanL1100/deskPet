//! 蓝牙数据源。
//!
//! 真实链路交给同目录下编译出来的 Swift 辅助进程 `aap-bridge`：
//! 它用 IOBluetooth 打开 L2CAP PSM 0x1001 通道，收发 AAP 帧，
//! 用 JSON Lines 与主进程通信，AAP 协议由本 crate 的 `aap` 模块解析。
//!
//! ```text
//! bridge → app : {"type":"status","state":"connected","message":"AirPods Pro"}
//!                {"type":"frame","hex":"0400040004000302..."}
//! app → bridge : {"cmd":"set_noise_mode","mode":2}
//!                {"cmd":"start_head_tracking","feature":16}
//!                {"cmd":"quit"}
//! ```
//!
//! 没有硬件（或桥接进程缺失）时退化为 `simulator`：按真实协议格式
//! 产生同样的字节流，UI 与业务逻辑完全一致，方便先联调动效。

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::Deserialize;

use crate::aap::{self, AapEvent};

pub type EventSink = Arc<dyn Fn(AapEvent) + Send + Sync>;
pub type StatusSink = Arc<dyn Fn(&str, &str) + Send + Sync>;
pub type SystemAirPodsSink = Arc<dyn Fn(SystemAirPodsStatus) + Send + Sync>;

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct SystemAirPodsStatus {
    pub connected: bool,
    pub name: String,
    pub firmware: String,
    pub battery_left: Option<u8>,
    pub battery_right: Option<u8>,
    pub battery_case: Option<u8>,
}

struct Bridge {
    child: Child,
    stdin: ChildStdin,
}

pub struct BtRuntime {
    bridge: Mutex<Option<Bridge>>,
    sim_stop: Arc<AtomicBool>,
    mode: Mutex<String>,
}

impl BtRuntime {
    pub fn new() -> Self {
        Self {
            bridge: Mutex::new(None),
            sim_stop: Arc::new(AtomicBool::new(false)),
            mode: Mutex::new("off".into()),
        }
    }

    pub fn mode(&self) -> String {
        self.mode.lock().unwrap().clone()
    }

    fn set_mode(&self, m: &str) {
        *self.mode.lock().unwrap() = m.to_string();
    }

    /// 启动真实桥接进程
    pub fn start_bridge(
        &self,
        bin: &std::path::Path,
        address: Option<String>,
        allow_system: bool,
        on_event: EventSink,
        on_status: StatusSink,
        on_system_airpods: SystemAirPodsSink,
    ) -> Result<(), String> {
        self.stop();

        if !bin.exists() {
            return Err(format!("找不到桥接进程：{}", bin.display()));
        }

        let mut cmd = Command::new(bin);
        if allow_system {
            cmd.arg("--allow-system");
        }
        if let Some(addr) = address {
            if !addr.trim().is_empty() {
                cmd.arg("--address").arg(addr.trim());
            }
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("启动 aap-bridge 失败: {e}"))?;

        let stdin = child.stdin.take().ok_or("无法写入桥接进程 stdin")?;
        let stdout = child.stdout.take().ok_or("无法读取桥接进程 stdout")?;

        // stderr 单独转发，方便调试协议
        if let Some(err) = child.stderr.take() {
            let on_status = on_status.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(err).lines().map_while(Result::ok) {
                    if !line.trim().is_empty() {
                        on_status("log", &line);
                    }
                }
            });
        }

        let on_event_reader = on_event.clone();
        let on_status_reader = on_status.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
                    on_status_reader("log", line);
                    continue;
                };
                match value.get("type").and_then(|v| v.as_str()) {
                    Some("frame") => {
                        if let Some(hex) = value.get("hex").and_then(|v| v.as_str()) {
                            if let Some(bytes) = hex_to_bytes(hex) {
                                if let Some(ev) = aap::parse(&bytes) {
                                    on_event_reader(ev);
                                } else if bytes.len() > 4 {
                                    // 握手/特性回执：只记日志
                                    on_status_reader(
                                        "log",
                                        &format!("← {}", hex.to_uppercase()),
                                    );
                                }
                            }
                        }
                    }
                    Some("status") => {
                        let state = value.get("state").and_then(|v| v.as_str()).unwrap_or("?");
                        let msg = value.get("message").and_then(|v| v.as_str()).unwrap_or("");
                        on_status_reader(state, msg);
                    }
                    Some("system_airpods") => {
                        if let Ok(status) = serde_json::from_value(value) {
                            on_system_airpods(status);
                        }
                    }
                    _ => on_status_reader("log", line),
                }
            }
            on_status_reader("disconnected", "桥接进程已退出");
        });

        *self.bridge.lock().unwrap() = Some(Bridge { child, stdin });
        self.set_mode("bridge");
        Ok(())
    }

    /// 向桥接进程下发命令（JSON 字符串）
    pub fn send_cmd(&self, json: &str) -> Result<(), String> {
        let mut guard = self.bridge.lock().unwrap();
        let Some(b) = guard.as_mut() else {
            return Err("桥接进程未运行".into());
        };
        b.stdin
            .write_all(json.as_bytes())
            .and_then(|_| b.stdin.write_all(b"\n"))
            .and_then(|_| b.stdin.flush())
            .map_err(|e| format!("写入桥接进程失败: {e}"))
    }

    /// 启动模拟器：产生与真机同格式的 AAP 帧
    pub fn start_simulator(&self, on_event: EventSink, on_status: StatusSink) {
        self.stop();
        self.set_mode("simulator");
        self.sim_stop.store(false, Ordering::SeqCst);
        let stop = self.sim_stop.clone();
        on_status("connected", "模拟器模式（未接真机）");

        std::thread::spawn(move || {
            let mut tick: u32 = 0;
            let mut wearing = true;
            let mut left: u8 = 92;
            let mut right: u8 = 88;
            let mut case: u8 = 64;
            let mut mode: u8 = 0x02;

            // 初始：设备信息 + 电量
            on_event(AapEvent::DeviceInfo {
                name: "AirPods Pro (模拟)".into(),
                model: "A2698".into(),
                manufacturer: "Apple Inc.".into(),
                firmware: "8B39".into(),
            });

            while !stop.load(Ordering::SeqCst) {
                tick += 1;
                std::thread::sleep(std::time::Duration::from_millis(1500));

                // 电量缓慢变化
                if tick % 7 == 0 {
                    left = left.saturating_sub(1).max(6);
                    right = right.saturating_sub(2).max(4);
                    case = case.saturating_sub(1).max(3);
                    on_event(battery_frame(left, right, case));
                }

                // 佩戴状态每 12 拍切换一次，验证宠物 活力/睡眠 联动
                if tick % 12 == 0 {
                    wearing = !wearing;
                    on_event(aap::AapEvent::Ear {
                        primary: if wearing {
                            aap::EarStatus::InEar
                        } else {
                            aap::EarStatus::OutOfEar
                        },
                        secondary: if wearing {
                            aap::EarStatus::InEar
                        } else {
                            aap::EarStatus::OutOfEar
                        },
                        wearing,
                    });
                }

                // 每 9 拍模拟一次耳机柄敲击
                if tick % 9 == 0 {
                    let side = if tick % 18 == 0 {
                        aap::Side::Left
                    } else {
                        aap::Side::Right
                    };
                    let press = match tick % 36 {
                        9 => aap::PressKind::Single,
                        18 => aap::PressKind::Double,
                        27 => aap::PressKind::Triple,
                        _ => aap::PressKind::Long,
                    };
                    on_event(AapEvent::StemPress { side, press });
                }

                // 每 15 拍切换一次降噪模式
                if tick % 15 == 0 {
                    mode = match mode {
                        0x02 => 0x03,
                        0x03 => 0x01,
                        _ => 0x02,
                    };
                    if let Some(m) = aap::NoiseMode::from_byte(mode) {
                        on_event(AapEvent::NoiseMode { mode: m, echo: true });
                    }
                }
            }
            on_status("disconnected", "模拟器已停止");
        });
    }

    pub fn stop(&self) {
        self.sim_stop.store(true, Ordering::SeqCst);
        if let Some(mut b) = self.bridge.lock().unwrap().take() {
            let _ = b.stdin.write_all(b"{\"cmd\":\"quit\"}\n");
            let _ = b.stdin.flush();
            std::thread::sleep(std::time::Duration::from_millis(120));
            let _ = b.child.kill();
            let _ = b.child.wait();
        }
        self.set_mode("off");
    }
}

impl Drop for BtRuntime {
    fn drop(&mut self) {
        self.sim_stop.store(true, Ordering::SeqCst);
        if let Some(mut b) = self.bridge.lock().unwrap().take() {
            let _ = b.child.kill();
            let _ = b.child.wait();
        }
    }
}

fn battery_frame(left: u8, right: u8, case: u8) -> AapEvent {
    let _ = (left, right, case);
    // 直接构造事件比拼字节更省事，语义与解析结果一致
    AapEvent::Battery {
        left: Some(left),
        right: Some(right),
        case: Some(case),
        charging_left: left < 20,
        charging_right: right < 20,
        charging_case: false,
    }
}

pub fn hex_to_bytes(hex: &str) -> Option<Vec<u8>> {
    let cleaned: Vec<u8> = hex
        .bytes()
        .filter(|b| b.is_ascii_hexdigit())
        .collect();
    if cleaned.len() % 2 != 0 {
        return None;
    }
    cleaned
        .chunks(2)
        .map(|pair| {
            let s = std::str::from_utf8(pair).ok()?;
            u8::from_str_radix(s, 16).ok()
        })
        .collect()
}

/// 供日志/调试用的十六进制输出（当前 UI 由桥接进程直接给 hex，本函数保留给后续 BLE 路径）
#[allow(dead_code)]
pub fn bytes_to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02X}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_roundtrip() {
        let bytes = vec![0x04, 0x00, 0x04, 0x00, 0x09, 0x00];
        let hex = bytes_to_hex(&bytes);
        assert_eq!(hex, "040004000900");
        assert_eq!(hex_to_bytes(&hex).unwrap(), bytes);
    }

    #[test]
    fn hex_tolerates_spaces() {
        assert_eq!(
            hex_to_bytes("04 00 04 00").unwrap(),
            vec![0x04, 0x00, 0x04, 0x00]
        );
    }
}
