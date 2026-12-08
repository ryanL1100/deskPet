// macOS 自用工具，不需要控制台窗口
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod aap;
mod actions;
mod bridge;
mod config;
mod input;
mod logging;
mod tray;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State};

use aap::{AapEvent, NoiseMode, PressKind, Side};
use bridge::{BtRuntime, EventSink, StatusSink, SystemAirPodsStatus};
use config::{ActionSpec, AppConfig, PetConfig, PetModel, Profile};
use logging::{LogEntry, LogStore};

/// 宠物当前该表演什么
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mood {
    Idle,
    Active,
    Sleep,
    Panic,
    Celebrate,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct AirPodsView {
    pub connected: bool,
    pub backend: String,
    pub device: String,
    pub model: String,
    pub firmware: String,
    pub battery_left: Option<u8>,
    pub battery_right: Option<u8>,
    pub battery_case: Option<u8>,
    pub charging_left: bool,
    pub charging_right: bool,
    pub charging_case: bool,
    pub wearing: bool,
    pub noise_mode: String,
}

pub struct HeadDetector {
    v_side: i8,
    h_side: i8,
    v_flips: Vec<Instant>,
    h_flips: Vec<Instant>,
    last_fire: Instant,
}

impl HeadDetector {
    pub fn new() -> Self {
        Self {
            v_side: 0,
            h_side: 0,
            v_flips: Vec::new(),
            h_flips: Vec::new(),
            last_fire: Instant::now() - Duration::from_secs(10),
        }
    }

    fn reset(&mut self) {
        self.v_side = 0;
        self.h_side = 0;
        self.v_flips.clear();
        self.h_flips.clear();
    }

    /// 输入加速度采样，返回识别到的头部手势
    pub fn feed(&mut self, accel_h: i16, accel_v: i16) -> Option<&'static str> {
        const THRESHOLD: i16 = 1100;
        const WINDOW: Duration = Duration::from_millis(900);
        const COOLDOWN: Duration = Duration::from_millis(1400);

        let now = Instant::now();
        if now.duration_since(self.last_fire) < COOLDOWN {
            return None;
        }

        let v_side = if accel_v > THRESHOLD {
            1
        } else if accel_v < -THRESHOLD {
            -1
        } else {
            0
        };
        let h_side = if accel_h > THRESHOLD {
            1
        } else if accel_h < -THRESHOLD {
            -1
        } else {
            0
        };

        if v_side != 0 && v_side != self.v_side {
            self.v_side = v_side;
            self.v_flips.push(now);
        }
        if h_side != 0 && h_side != self.h_side {
            self.h_side = h_side;
            self.h_flips.push(now);
        }
        self.v_flips.retain(|t| now.duration_since(*t) <= WINDOW);
        self.h_flips.retain(|t| now.duration_since(*t) <= WINDOW);

        if self.v_flips.len() >= 2 {
            self.last_fire = now;
            self.reset();
            return Some("head:nod");
        }
        if self.h_flips.len() >= 2 {
            self.last_fire = now;
            self.reset();
            return Some("head:shake");
        }
        None
    }
}

pub struct AppState {
    pub cfg: Mutex<AppConfig>,
    pub cfg_dir: PathBuf,
    pub logs: LogStore,
    pub bt: BtRuntime,
    pub airpods: Mutex<AirPodsView>,
    pub head: Mutex<HeadDetector>,
}

fn log(app: &AppHandle, level: &str, source: &str, message: impl Into<String>) {
    let state = app.state::<AppState>();
    let entry: LogEntry = state.logs.push(level, source, message);
    let _ = app.emit("app://log", entry);
}

fn set_mood(app: &AppHandle, mood: Mood, reason: &str) {
    let _ = app.emit("pet://mood", json!({ "mood": mood, "reason": reason }));
}

fn bubble(app: &AppHandle, text: &str) {
    let _ = app.emit("pet://bubble", json!({ "text": text }));
}

fn emit_airpods_state(app: &AppHandle) {
    let state = app.state::<AppState>();
    let view = state.airpods.lock().unwrap().clone();
    let _ = app.emit("airpods://state", view);
}

fn update_airpods<F: FnOnce(&mut AirPodsView)>(app: &AppHandle, f: F) {
    let state = app.state::<AppState>();
    {
        let mut view = state.airpods.lock().unwrap();
        f(&mut view);
    }
    emit_airpods_state(app);
}

// ---------------------------------------------------------------- AAP 事件

pub fn handle_aap_event(app: &AppHandle, ev: AapEvent) {
    match ev {
        AapEvent::Battery {
            left,
            right,
            case,
            charging_left,
            charging_right,
            charging_case,
        } => {
            log(
                app,
                "debug",
                "bt",
                format!(
                    "电量 左 {} 右 {} 仓 {}",
                    fmt_level(left),
                    fmt_level(right),
                    fmt_level(case)
                ),
            );
            update_airpods(app, |v| {
                if left.is_some() {
                    v.battery_left = left;
                }
                if right.is_some() {
                    v.battery_right = right;
                }
                if case.is_some() {
                    v.battery_case = case;
                }
                v.charging_left = charging_left;
                v.charging_right = charging_right;
                v.charging_case = charging_case;
            });
            let threshold = app
                .state::<AppState>()
                .cfg
                .lock()
                .unwrap()
                .airpods
                .low_battery_threshold;
            let low = |lv: Option<u8>| lv.map(|l| l <= threshold).unwrap_or(false);
            if low(left) || low(right) {
                set_mood(app, Mood::Panic, "耳机电量偏低");
                bubble(
                    app,
                    &format!("电量只剩 {}% 了！", left.or(right).unwrap_or(0)),
                );
            }
        }

        AapEvent::Ear { wearing, .. } => {
            log(
                app,
                "info",
                "bt",
                if wearing { "检测到戴上耳机" } else { "检测到摘下耳机" },
            );
            update_airpods(app, |v| v.wearing = wearing);
            if wearing {
                set_mood(app, Mood::Active, "戴上耳机");
                bubble(app, "精神了！");
                dispatch_trigger(app, "ear:in");
            } else {
                set_mood(app, Mood::Sleep, "摘下耳机");
                bubble(app, "先眯一会儿…");
                dispatch_trigger(app, "ear:out");
            }
        }

        AapEvent::NoiseMode { mode, echo } => {
            log(
                app,
                "info",
                "bt",
                format!(
                    "降噪模式 → {}{}",
                    mode.label(),
                    if echo { "（回执）" } else { "" }
                ),
            );
            update_airpods(app, |v| v.noise_mode = mode.label().to_string());
            set_mood(app, Mood::Celebrate, mode.label());
            bubble(app, mode.label());
            let trigger = match mode {
                NoiseMode::Anc => "noise:anc",
                NoiseMode::Transparency => "noise:transparency",
                NoiseMode::Off | NoiseMode::Adaptive => "noise:off",
            };
            dispatch_trigger(app, trigger);
        }

        AapEvent::StemPress { side, press } => {
            let side_str = match side {
                Side::Left => "left",
                Side::Right => "right",
                Side::Unknown => "unknown",
            };
            let press_str = match press {
                PressKind::Single => "single",
                PressKind::Double => "double",
                PressKind::Triple => "triple",
                PressKind::Long => "long",
            };
            log(
                app,
                "info",
                "gesture",
                format!("耳机柄 {side_str} {press_str}"),
            );
            set_mood(app, Mood::Celebrate, "手势触发");
            dispatch_trigger(app, &format!("stem:{side_str}:{press_str}"));
        }

        AapEvent::DeviceInfo {
            name,
            model,
            manufacturer,
            firmware,
        } => {
            log(
                app,
                "info",
                "bt",
                format!("设备 {name} / {model} / {manufacturer} / 固件 {firmware}"),
            );
            update_airpods(app, |v| {
                v.connected = true;
                v.device = name;
                v.model = model;
                v.firmware = firmware;
            });
        }

        AapEvent::Conversation { speaking } => {
            log(
                app,
                "debug",
                "bt",
                if speaking {
                    "对话感知：开始说话"
                } else {
                    "对话感知：停止说话"
                },
            );
            if speaking {
                set_mood(app, Mood::Celebrate, "对话感知");
            }
        }

        AapEvent::HeadMotion { accel_h, accel_v, .. } => {
            let trigger = {
                let state = app.state::<AppState>();
                let enabled = state.cfg.lock().unwrap().airpods.head_gestures_enabled;
                if !enabled {
                    return;
                }
                let mut guard = state.head.lock().unwrap();
                guard.feed(accel_h, accel_v)
            };
            if let Some(t) = trigger {
                let label = if t == "head:nod" { "点头" } else { "摇头" };
                log(app, "info", "gesture", format!("识别到头部手势：{label}"));
                set_mood(app, Mood::Celebrate, label);
                bubble(app, label);
                dispatch_trigger(app, t);
            }
        }

        AapEvent::Unknown { opcode, len } => {
            log(
                app,
                "debug",
                "bt",
                format!("未解析帧 opcode=0x{opcode:04X} len={len}"),
            );
        }
    }
}

fn fmt_level(v: Option<u8>) -> String {
    v.map(|l| format!("{l}%")).unwrap_or_else(|| "-".into())
}

// ---------------------------------------------------------------- 动作派发

fn dispatch_trigger(app: &AppHandle, trigger: &str) {
    let state = app.state::<AppState>();
    let binding = {
        let cfg = state.cfg.lock().unwrap();
        cfg.active().and_then(|p: &Profile| {
            p.bindings
                .iter()
                .find(|b| b.trigger == trigger && b.enabled)
                .cloned()
        })
    };

    let Some(b) = binding else {
        log(app, "debug", "bind", format!("{trigger} 无绑定，忽略"));
        return;
    };
    run_action(app, &b.action);
}

pub fn run_action(app: &AppHandle, spec: &ActionSpec) {
    if spec.kind == "none" {
        return;
    }
    if spec.kind == "noise_toggle" {
        let current = {
            let state = app.state::<AppState>();
            let view = state.airpods.lock().unwrap();
            parse_mode_label(&view.noise_mode)
        };
        let next = current.next();
        log(
            app,
            "info",
            "action",
            format!("循环切换降噪 → {}", next.label()),
        );
        apply_noise_mode(app, next);
        return;
    }

    match actions::run(spec) {
        Ok(msg) => {
            log(app, "info", "action", format!("{} → {msg}", spec.kind));
            bubble(app, &msg);
            set_mood(app, Mood::Celebrate, "动作完成");
        }
        Err(err) => {
            log(app, "error", "action", format!("{} 失败: {err}", spec.kind));
            bubble(app, "啊…失败了");
        }
    }
}

fn parse_mode_label(label: &str) -> NoiseMode {
    match label {
        "主动降噪" => NoiseMode::Anc,
        "通透模式" => NoiseMode::Transparency,
        "自适应" => NoiseMode::Adaptive,
        _ => NoiseMode::Off,
    }
}

/// 切换降噪：桥接进程下发 AAP 命令；模拟器模式下本地回放
pub fn apply_noise_mode(app: &AppHandle, mode: NoiseMode) {
    let state = app.state::<AppState>();
    if state.airpods.lock().unwrap().backend == "system" {
        log(app, "warn", "bt", "请在 macOS 控制中心切换降噪模式");
        return;
    }
    if state.bt.mode() == "bridge" {
        let cmd = json!({ "cmd": "set_noise_mode", "mode": mode.byte() }).to_string();
        match state.bt.send_cmd(&cmd) {
            Ok(_) => log(app, "debug", "bt", format!("→ 切换降噪 0x{:02X}", mode.byte())),
            Err(e) => log(app, "error", "bt", e),
        }
    } else {
        update_airpods(app, |v| v.noise_mode = mode.label().to_string());
        set_mood(app, Mood::Celebrate, mode.label());
        bubble(app, mode.label());
    }
}

// ---------------------------------------------------------------- 后端启动

fn bridge_path(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join("aap-bridge"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("aap-bridge"));
            candidates.push(dir.join("../../../bridge/bin/aap-bridge"));
        }
    }
    candidates.into_iter().find(|p| p.exists())
}

fn update_system_airpods(app: &AppHandle, report: SystemAirPodsStatus) {
    let state = app.state::<AppState>();
    let previous = {
        let view = state.airpods.lock().unwrap();
        (view.backend == "system", view.connected, view.device.clone())
    };
    let connected = report.connected;
    let name = report.name;
    let battery = (report.battery_left, report.battery_right, report.battery_case);
    update_airpods(app, |view| {
        *view = AirPodsView {
            connected,
            backend: "system".into(),
            device: name.clone(),
            firmware: report.firmware,
            battery_left: battery.0,
            battery_right: battery.1,
            battery_case: battery.2,
            noise_mode: "未知".into(),
            ..Default::default()
        };
    });
    if previous != (true, connected, name.clone()) {
        if connected {
            log(app, "info", "system", format!("已读取系统连接的耳机：{name}"));
            set_mood(app, Mood::Active, "已连接耳机");
        } else {
            log(app, "info", "system", "等待系统连接 AirPods");
            set_mood(app, Mood::Idle, "未连接耳机");
        }
    }
    if connected && (battery.0.is_some() || battery.1.is_some() || battery.2.is_some()) {
        handle_aap_event(
            app,
            AapEvent::Battery {
                left: battery.0,
                right: battery.1,
                case: battery.2,
                charging_left: false,
                charging_right: false,
                charging_case: false,
            },
        );
    }
}

fn start_backend(app: &AppHandle, requested: &str) {
    let handle = app.clone();
    let on_event: EventSink = Arc::new(move |ev| handle_aap_event(&handle, ev));

    let handle = app.clone();
    let on_status: StatusSink = Arc::new(move |state_name: &str, msg: &str| {
        let level = match state_name {
            "connected" => "info",
            "error" | "disconnected" => "warn",
            _ => "debug",
        };
        log(&handle, level, "bridge", format!("[{state_name}] {msg}"));
        if matches!(state_name, "connected" | "disconnected" | "error") {
            update_airpods(&handle, |v| {
                if state_name != "connected" && v.backend == "system" {
                    *v = AirPodsView::default();
                }
                v.connected = state_name == "connected";
                v.backend = handle.state::<AppState>().bt.mode();
            });
            if state_name == "connected" {
                set_mood(&handle, Mood::Active, "已连接耳机");
            } else {
                set_mood(&handle, Mood::Idle, "未连接耳机");
            }
        }
    });

    let state = app.state::<AppState>();
    let address = state.cfg.lock().unwrap().airpods.device_address.clone();

    let want_bridge = requested != "simulator";

    if want_bridge {
        if let Some(path) = bridge_path(app) {
            let handle = app.clone();
            match state
                .bt
                .start_bridge(
                    &path,
                    address,
                    requested == "auto",
                    on_event.clone(),
                    on_status.clone(),
                    Arc::new(move |report| update_system_airpods(&handle, report)),
                )
            {
                Ok(_) => {
                    log(
                        app,
                        "info",
                        "bridge",
                        format!("已启动桥接进程 {}", path.display()),
                    );
                    return;
                }
                Err(e) => log(
                    app,
                    "warn",
                    "bridge",
                    format!("桥接启动失败，退化到模拟器: {e}"),
                ),
            }
        } else {
            log(app, "warn", "bridge", "未找到 aap-bridge，退化到模拟器");
        }
        if requested == "bridge" {
            return;
        }
    }

    state.bt.start_simulator(on_event, on_status);
}

// ---------------------------------------------------------------- 命令

#[tauri::command]
fn get_config(state: State<'_, AppState>) -> AppConfig {
    state.cfg.lock().unwrap().clone()
}

#[tauri::command]
fn save_config(app: AppHandle, state: State<'_, AppState>, mut cfg: AppConfig) -> Result<(), String> {
    let want_autostart = cfg.launch_at_login;
    let (changed, pet) = {
        let mut current = state.cfg.lock().unwrap();
        let changed = want_autostart != current.launch_at_login;
        // The settings window may have opened before the last automatic or tray switch.
        cfg.pet.model = current.pet.model;
        cfg.pet.last_rotation_date.clone_from(&current.pet.last_rotation_date);
        let pet = cfg.pet.clone();
        cfg.save(&state.cfg_dir).map_err(|error| error.to_string())?;
        *current = cfg;
        (changed, pet)
    };
    if changed {
        apply_autostart(&app, want_autostart);
    }

    publish_pet_config(&app, &pet);
    log(&app, "info", "config", "配置已保存");
    Ok(())
}

fn publish_pet_config(app: &AppHandle, pet: &PetConfig) {
    let _ = app.emit("pet://config", pet);
    tray::sync_model(app, pet.model);
}

#[cfg(target_os = "macos")]
fn toggle_follow_pointer(app: AppHandle) -> Result<bool, String> {
    let state = app.state::<AppState>();
    let pet = {
        let mut cfg = state.cfg.lock().unwrap();
        let mut next = cfg.clone();
        next.pet.follow_pointer = !next.pet.follow_pointer;
        next.save(&state.cfg_dir).map_err(|error| error.to_string())?;
        *cfg = next;
        cfg.pet.clone()
    };
    publish_pet_config(&app, &pet);
    Ok(pet.follow_pointer)
}

#[tauri::command]
fn set_pet_model(app: AppHandle, model: PetModel) -> Result<(), String> {
    let state = app.state::<AppState>();
    let pet = {
        let mut cfg = state.cfg.lock().unwrap();
        let mut next = cfg.clone();
        next.pet.model = model;
        next.pet.last_rotation_date = Some(chrono::Local::now().date_naive().to_string());
        next.save(&state.cfg_dir).map_err(|error| error.to_string())?;
        *cfg = next;
        cfg.pet.clone()
    };
    publish_pet_config(&app, &pet);
    Ok(())
}

fn rotate_pet(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let pet = {
        let mut cfg = state.cfg.lock().unwrap();
        let today = chrono::Local::now().date_naive();
        let mut next = cfg.clone();
        if !next.pet.rotate_for_date(today) {
            return Ok(());
        }
        next.save(&state.cfg_dir).map_err(|error| error.to_string())?;
        *cfg = next;
        cfg.pet.clone()
    };
    publish_pet_config(app, &pet);
    Ok(())
}

fn check_pet_rotation(app: &AppHandle) {
    if let Err(error) = rotate_pet(app) {
        log(app, "warn", "appearance", format!("每日宠物轮换保存失败：{error}"));
    }
}

fn apply_autostart(app: &AppHandle, enable: bool) {
    use tauri_plugin_autostart::ManagerExt;
    let manager = app.autolaunch();
    let result = if enable {
        manager.enable()
    } else {
        manager.disable()
    };
    match result {
        Ok(_) => log(
            app,
            "info",
            "system",
            if enable {
                "已开启开机自启"
            } else {
                "已关闭开机自启"
            },
        ),
        Err(e) => log(app, "error", "system", format!("设置开机自启失败: {e}")),
    }
}

#[tauri::command]
fn set_active_profile(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    {
        let mut cfg = state.cfg.lock().unwrap();
        if cfg.profile(&id).is_none() {
            return Err(format!("档案不存在: {id}"));
        }
        cfg.active_profile = id.clone();
        cfg.save(&state.cfg_dir).map_err(|e| e.to_string())?;
    }
    log(&app, "info", "config", format!("切换到档案 {id}"));
    bubble(&app, &format!("切换到「{id}」方案"));
    Ok(())
}

#[tauri::command]
fn upsert_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    profile: Profile,
) -> Result<(), String> {
    {
        let mut cfg = state.cfg.lock().unwrap();
        match cfg.profiles.iter_mut().find(|p| p.id == profile.id) {
            Some(existing) => *existing = profile.clone(),
            None => cfg.profiles.push(profile.clone()),
        }
        cfg.save(&state.cfg_dir).map_err(|e| e.to_string())?;
    }
    log(&app, "info", "config", format!("保存档案 {}", profile.id));
    Ok(())
}

#[tauri::command]
fn delete_profile(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    {
        let mut cfg = state.cfg.lock().unwrap();
        if cfg.profiles.len() <= 1 {
            return Err("至少保留一套档案".into());
        }
        cfg.profiles.retain(|p| p.id != id);
        if cfg.active_profile == id {
            cfg.active_profile = cfg.profiles[0].id.clone();
        }
        cfg.save(&state.cfg_dir).map_err(|e| e.to_string())?;
    }
    log(&app, "info", "config", format!("删除档案 {id}"));
    Ok(())
}

#[tauri::command]
fn get_meta() -> serde_json::Value {
    json!({
        "triggers": config::triggers(),
        "actions": config::action_kinds(),
    })
}

#[tauri::command]
fn get_airpods_state(state: State<'_, AppState>) -> AirPodsView {
    state.airpods.lock().unwrap().clone()
}

#[tauri::command]
fn get_logs(state: State<'_, AppState>) -> Vec<LogEntry> {
    state.logs.list()
}

#[tauri::command]
fn clear_logs(app: AppHandle, state: State<'_, AppState>) {
    state.logs.clear();
    log(&app, "info", "app", "日志已清空");
}

#[tauri::command]
fn bt_start(app: AppHandle, backend: String) {
    log(&app, "info", "bridge", format!("启动后端: {backend}"));
    start_backend(&app, &backend);
}

#[tauri::command]
fn bt_stop(app: AppHandle, state: State<'_, AppState>) {
    state.bt.stop();
    update_airpods(&app, |v| {
        v.connected = false;
        v.backend = "off".into();
    });
    set_mood(&app, Mood::Idle, "后端已停止");
    log(&app, "info", "bridge", "后端已停止");
}

#[tauri::command]
fn bt_set_noise_mode(app: AppHandle, mode: String) {
    let parsed = match mode.as_str() {
        "anc" => NoiseMode::Anc,
        "transparency" => NoiseMode::Transparency,
        "adaptive" => NoiseMode::Adaptive,
        _ => NoiseMode::Off,
    };
    apply_noise_mode(&app, parsed);
}

#[tauri::command]
fn bt_head_tracking(app: AppHandle, state: State<'_, AppState>, enable: bool) {
    if state.airpods.lock().unwrap().backend == "system" {
        log(&app, "warn", "bt", "头部追踪需要 AAP 桥接通道");
        return;
    }
    let feature = state.cfg.lock().unwrap().airpods.head_tracking_feature;
    let cmd = if enable {
        json!({ "cmd": "start_head_tracking", "feature": feature }).to_string()
    } else {
        json!({ "cmd": "stop_head_tracking" }).to_string()
    };
    match state.bt.send_cmd(&cmd) {
        Ok(_) => log(
            &app,
            "info",
            "bt",
            if enable {
                format!("开始头部追踪（feature={feature}）")
            } else {
                "停止头部追踪".to_string()
            },
        ),
        Err(e) => log(&app, "warn", "bt", format!("头部追踪命令未送达: {e}")),
    }
}

/// 手动注入一个事件，用于在无硬件时验证动效与绑定
#[tauri::command]
fn simulate_event(app: AppHandle, kind: String) {
    let ev = match kind.as_str() {
        "wear" => AapEvent::Ear {
            primary: aap::EarStatus::InEar,
            secondary: aap::EarStatus::InEar,
            wearing: true,
        },
        "unwear" => AapEvent::Ear {
            primary: aap::EarStatus::OutOfEar,
            secondary: aap::EarStatus::OutOfEar,
            wearing: false,
        },
        "stem_single" => AapEvent::StemPress {
            side: Side::Left,
            press: PressKind::Single,
        },
        "stem_double" => AapEvent::StemPress {
            side: Side::Right,
            press: PressKind::Double,
        },
        "noise_anc" => AapEvent::NoiseMode {
            mode: NoiseMode::Anc,
            echo: false,
        },
        "noise_transparency" => AapEvent::NoiseMode {
            mode: NoiseMode::Transparency,
            echo: false,
        },
        "low_battery" => AapEvent::Battery {
            left: Some(9),
            right: Some(8),
            case: Some(40),
            charging_left: false,
            charging_right: false,
            charging_case: false,
        },
        "battery" => AapEvent::Battery {
            left: Some(86),
            right: Some(79),
            case: Some(55),
            charging_left: false,
            charging_right: false,
            charging_case: true,
        },
        other => {
            log(&app, "warn", "debug", format!("未知模拟事件: {other}"));
            return;
        }
    };
    handle_aap_event(&app, ev);
}

#[tauri::command]
fn open_settings(app: AppHandle) {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn set_pet_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    let win = app.get_webview_window("pet").ok_or("宠物窗口未创建")?;
    if visible {
        keep_pet_on_screen(&win);
        win.show()
    } else {
        win.hide()
    }
    .map_err(|error| error.to_string())?;
    input::invalidate_hover(&app);
    tray::sync_visibility(&app, visible);
    let _ = app.emit_to("pet", "pet://visibility", visible);
    Ok(())
}

const PET_WIDTH: f64 = 280.0;
const PET_HEIGHT: f64 = 252.0;
const PET_MAX_SCALE: f64 = 2.5;

#[cfg(target_os = "macos")]
fn install_pet_pinch(app: &AppHandle) {
    extern "C" {
        fn deskpet_install_pinch(view: *mut std::ffi::c_void, width: f64, height: f64, maximum_scale: f64);
    }
    if let Some(window) = app.get_webview_window("pet") {
        let _ = window.with_webview(|view| unsafe {
            deskpet_install_pinch(view.inner(), PET_WIDTH, PET_HEIGHT, PET_MAX_SCALE);
        });
    }
}

#[tauri::command]
fn resize_pet(window: tauri::WebviewWindow, scale: f64) -> Result<(), String> {
    if window.label() != "pet" || !scale.is_finite() {
        return Err("无效的宠物缩放请求".into());
    }
    let dpi = window.scale_factor().map_err(|error| error.to_string())?;
    let old = window.outer_size().map_err(|error| error.to_string())?;
    let position = window.outer_position().map_err(|error| error.to_string())?;
    let monitor = window.current_monitor().ok().flatten();
    let work = monitor.as_ref().map(|monitor| monitor.work_area());
    let maximum = work.map_or(PET_MAX_SCALE, |work| {
        (f64::from(work.size.width) / (PET_WIDTH * dpi))
            .min(f64::from(work.size.height) / (PET_HEIGHT * dpi))
            .clamp(0.7, PET_MAX_SCALE)
    });
    let scale = scale.clamp(0.7, maximum);
    let width = (PET_WIDTH * scale * dpi).round() as u32;
    let height = (PET_HEIGHT * scale * dpi).round() as u32;
    if old.width != width || old.height != height {
        let x = position.x + (old.width as i32 - width as i32) / 2;
        let y = position.y + old.height as i32 - height as i32;
        let (x, y) = work.map_or((x, y), |work| {
            let max_x = (work.position.x + work.size.width as i32 - width as i32).max(work.position.x);
            let max_y = (work.position.y + work.size.height as i32 - height as i32).max(work.position.y);
            (x.clamp(work.position.x, max_x), y.clamp(work.position.y, max_y))
        });
        window.set_size(tauri::PhysicalSize::new(width, height)).map_err(|error| error.to_string())?;
        window.set_position(tauri::PhysicalPosition::new(x, y)).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn save_pet_scale(window: tauri::WebviewWindow, scale: f32) -> Result<(), String> {
    if window.label() != "pet" || !scale.is_finite() {
        return Err("无效的宠物缩放请求".into());
    }
    let scale = scale.clamp(0.7, PET_MAX_SCALE as f32);
    let state = window.state::<AppState>();
    let mut cfg = state.cfg.lock().unwrap();
    if cfg.pet.scale == scale {
        return Ok(());
    }
    let mut next = cfg.clone();
    next.pet.scale = scale;
    next.save(&state.cfg_dir).map_err(|error| error.to_string())?;
    *cfg = next;
    let pet = cfg.pet.clone();
    drop(cfg);
    publish_pet_config(window.app_handle(), &pet);
    Ok(())
}

// ---------------------------------------------------------------- 入口

fn keep_pet_on_screen(win: &tauri::WebviewWindow) {
    let Some(monitor) = win.current_monitor().ok().flatten().or_else(|| win.primary_monitor().ok().flatten()) else {
        return;
    };
    let Ok(size) = win.outer_size() else { return };
    let work = monitor.work_area();
    let min = work.position;
    let max_x = min.x + work.size.width.saturating_sub(size.width) as i32;
    let max_y = min.y + work.size.height.saturating_sub(size.height) as i32;
    let Ok(position) = win.outer_position() else { return };
    if (min.x..=max_x).contains(&position.x) && (min.y..=max_y).contains(&position.y) {
        return;
    }
    let margin = (24.0 * monitor.scale_factor()).round() as i32;
    let _ = win.set_position(tauri::PhysicalPosition::new(
        (max_x - margin).max(min.x),
        (max_y - margin).max(min.y),
    ));
}

fn main() {
    let show_on_launch = std::env::args_os().any(|arg| arg == "--show-pet");
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let handle = app.handle().clone();
            let cfg_dir = handle
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let cfg = AppConfig::load(&cfg_dir);

            app.manage(AppState {
                cfg: Mutex::new(cfg.clone()),
                cfg_dir,
                logs: LogStore::new(800),
                bt: BtRuntime::new(),
                airpods: Mutex::new(AirPodsView {
                    backend: "off".into(),
                    noise_mode: "未知".into(),
                    ..Default::default()
                }),
                head: Mutex::new(HeadDetector::new()),
            });

            app.manage(input::HoverState::default());
            tray::build(&handle, &cfg.pet)?;
            check_pet_rotation(&handle);
            let rotation_app = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(15));
                let app = rotation_app.clone();
                if rotation_app.run_on_main_thread(move || check_pet_rotation(&app)).is_err() {
                    break;
                }
            });
            #[cfg(target_os = "macos")]
            install_pet_pinch(&handle);
            if show_on_launch {
                set_pet_visible(handle.clone(), true)?;
            }
            input::start(handle.clone());
            #[cfg(target_os = "macos")]
            input::register_follow_hotkey(&handle);

            log(&handle, "info", "app", "DeskPet 已启动");
            start_backend(&handle, &cfg.airpods.backend);

            if cfg.launch_at_login {
                apply_autostart(&handle, true);
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            set_active_profile,
            upsert_profile,
            delete_profile,
            get_meta,
            get_airpods_state,
            input::keyboard_input_allowed,
            input::request_keyboard_input,
            input::pet_hovered,
            input::set_pet_power,
            get_logs,
            clear_logs,
            bt_start,
            bt_stop,
            bt_set_noise_mode,
            bt_head_tracking,
            simulate_event,
            open_settings,
            set_pet_visible,
            resize_pet,
            save_pet_scale,
            set_pet_model,
        ])
        .on_window_event(|window, event| {
            if window.label() == "pet"
                && matches!(
                    event,
                    tauri::WindowEvent::Moved(_)
                        | tauri::WindowEvent::Resized(_)
                        | tauri::WindowEvent::ScaleFactorChanged { .. }
                )
            {
                input::invalidate_hover(window.app_handle());
            }
            // 关掉设置窗口不退出程序，只是隐藏
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "settings" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("DeskPet 启动失败")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Reopen { has_visible_windows: false, .. }) {
                if let Err(error) = set_pet_visible(app.clone(), true) {
                    log(app, "warn", "appearance", error);
                }
            }
        });
}
