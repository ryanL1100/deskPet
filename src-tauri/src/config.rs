//! 配置档案的持久化。
//!
//! 结构：`AppConfig` 里放多套 `Profile`（通勤 / 摸鱼 / 游戏…），
//! 每套档案是一组 `Binding`（触发器 → Mac 动作）。
//! 落在 `~/Library/Application Support/com.liangyongqiang.deskpet/config.json`。

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// 一个可执行动作
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ActionSpec {
    /// play_pause | next_track | prev_track | screenshot | lock_screen
    /// | open_app | volume | notes | script | noise_toggle | none
    pub kind: String,
    #[serde(default)]
    pub arg: Option<String>,
}

impl ActionSpec {
    pub fn none() -> Self {
        Self {
            kind: "none".into(),
            arg: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Binding {
    /// 触发器 ID，见 `triggers()`：stem:left:single / head:nod / ear:out …
    pub trigger: String,
    pub action: ActionSpec,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub bindings: Vec<Binding>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PetConfig {
    #[serde(default)]
    pub model: PetModel,
    #[serde(default)]
    pub last_rotation_date: Option<String>,
    pub always_on_top: bool,
    pub scale: f32,
    #[serde(default)]
    pub follow_pointer: bool,
    #[serde(default = "default_true")]
    pub dim_on_hover: bool,
}

impl Default for PetConfig {
    fn default() -> Self {
        Self {
            model: PetModel::default(),
            last_rotation_date: None,
            always_on_top: true,
            scale: 1.0,
            follow_pointer: false,
            dim_on_hover: true,
        }
    }
}

impl PetConfig {
    pub fn rotate_for_date(&mut self, today: NaiveDate) -> bool {
        if let Some(previous) = self.last_rotation_date.as_deref()
            .and_then(|date| NaiveDate::parse_from_str(date, "%Y-%m-%d").ok())
        {
            let days = today.signed_duration_since(previous).num_days();
            if days <= 0 {
                return false;
            }
            let models = PetModel::ALL;
            let index = models.iter().position(|model| *model == self.model).unwrap_or(0);
            self.model = models[(index + days as usize) % models.len()];
        }
        self.last_rotation_date = Some(today.to_string());
        true
    }
}

#[cfg(test)]
mod tests {
    use super::{PetConfig, PetModel};
    use chrono::NaiveDate;

    #[test]
    fn older_pet_configs_ignore_removed_fields_and_enable_hover_dimming() {
        let mut value = serde_json::to_value(PetConfig::default()).unwrap();
        let fields = value.as_object_mut().unwrap();
        fields.insert("click_through".to_owned(), true.into());
        fields.insert("wander_speed".to_owned(), 42.into());
        fields.insert("wander_enabled".to_owned(), true.into());
        fields.remove("dim_on_hover");
        fields.remove("last_rotation_date");
        fields.insert("follow_pointer".to_owned(), true.into());
        let pet: PetConfig = serde_json::from_value(value).unwrap();
        let saved = serde_json::to_value(&pet).unwrap();
        assert!(saved.get("click_through").is_none());
        assert!(saved.get("wander_speed").is_none());
        assert!(saved.get("wander_enabled").is_none());
        assert!(pet.dim_on_hover);
        assert!(pet.follow_pointer);
        assert!(pet.last_rotation_date.is_none());
    }

    #[test]
    fn rotation_keeps_the_first_day_and_survives_restart() {
        let date = |day| NaiveDate::from_ymd_opt(2026, 12, day).unwrap();
        let mut pet = PetConfig { model: PetModel::Dormouse, ..PetConfig::default() };
        assert!(pet.rotate_for_date(date(7)));
        assert_eq!(pet.model, PetModel::Dormouse);

        let mut pet: PetConfig = serde_json::from_value(serde_json::to_value(&pet).unwrap()).unwrap();
        assert!(!pet.rotate_for_date(date(7)));
        assert!(pet.rotate_for_date(date(8)));
        assert_eq!(pet.model, PetModel::BlackCat);

        pet.model = PetModel::RedPanda;
        assert!(!pet.rotate_for_date(date(7)));
        assert!(!pet.rotate_for_date(date(8)));
        assert_eq!(pet.model, PetModel::RedPanda);
        assert!(pet.rotate_for_date(date(10)));
        assert_eq!(pet.model, PetModel::SeaOtter);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PetModel {
    #[default]
    BlackCat,
    Shiba,
    LopRabbit,
    RedPanda,
    Capybara,
    SeaOtter,
    Penguin,
    Fox,
    SnowLeopard,
    Hedgehog,
    SugarGlider,
    Alpaca,
    Seal,
    Platypus,
    Elephant,
    Chameleon,
    SnowyOwl,
    Dormouse,
}

impl PetModel {
    pub const ALL: [Self; 18] = [
        Self::BlackCat, Self::Shiba, Self::LopRabbit, Self::RedPanda,
        Self::Capybara, Self::SeaOtter, Self::Penguin,
        Self::Fox, Self::SnowLeopard, Self::Hedgehog, Self::SugarGlider,
        Self::Alpaca, Self::Seal, Self::Platypus, Self::Elephant,
        Self::Chameleon, Self::SnowyOwl, Self::Dormouse,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::BlackCat => "black-cat",
            Self::Shiba => "shiba",
            Self::LopRabbit => "lop-rabbit",
            Self::RedPanda => "red-panda",
            Self::Capybara => "capybara",
            Self::SeaOtter => "sea-otter",
            Self::Penguin => "penguin",
            Self::Fox => "fox",
            Self::SnowLeopard => "snow-leopard",
            Self::Hedgehog => "hedgehog",
            Self::SugarGlider => "sugar-glider",
            Self::Alpaca => "alpaca",
            Self::Seal => "seal",
            Self::Platypus => "platypus",
            Self::Elephant => "elephant",
            Self::Chameleon => "chameleon",
            Self::SnowyOwl => "snowy-owl",
            Self::Dormouse => "dormouse",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::BlackCat => "黑猫",
            Self::Shiba => "柴犬",
            Self::LopRabbit => "垂耳兔",
            Self::RedPanda => "小熊猫",
            Self::Capybara => "水豚",
            Self::SeaOtter => "海獭",
            Self::Penguin => "企鹅",
            Self::Fox => "赤狐",
            Self::SnowLeopard => "雪豹",
            Self::Hedgehog => "刺猬",
            Self::SugarGlider => "蜜袋鼯",
            Self::Alpaca => "羊驼",
            Self::Seal => "小海豹",
            Self::Platypus => "鸭嘴兽",
            Self::Elephant => "小象",
            Self::Chameleon => "变色龙",
            Self::SnowyOwl => "雪鸮",
            Self::Dormouse => "山眠",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AirpodsConfig {
    /// 目标耳机蓝牙地址（AA:BB:CC:DD:EE:FF），空表示自动选已连接的 AirPods
    #[serde(default)]
    pub device_address: Option<String>,
    /// 头部追踪传感器特性号：Pro2=14，Pro3=16
    pub head_tracking_feature: u8,
    pub head_gestures_enabled: bool,
    /// 低于该电量触发宠物“慌张”状态
    pub low_battery_threshold: u8,
    /// auto | bridge | simulator
    pub backend: String,
}

impl Default for AirpodsConfig {
    fn default() -> Self {
        Self {
            device_address: None,
            head_tracking_feature: 14,
            head_gestures_enabled: false,
            low_battery_threshold: 20,
            backend: "auto".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub active_profile: String,
    pub profiles: Vec<Profile>,
    pub pet: PetConfig,
    pub airpods: AirpodsConfig,
    #[serde(default)]
    pub launch_at_login: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            active_profile: "commute".into(),
            profiles: vec![
                Profile {
                    id: "commute".into(),
                    name: "通勤".into(),
                    bindings: vec![
                        Binding {
                            trigger: "stem:left:single".into(),
                            action: ActionSpec {
                                kind: "play_pause".into(),
                                arg: None,
                            },
                            enabled: true,
                        },
                        Binding {
                            trigger: "stem:right:single".into(),
                            action: ActionSpec {
                                kind: "next_track".into(),
                                arg: None,
                            },
                            enabled: true,
                        },
                        Binding {
                            trigger: "stem:left:long".into(),
                            action: ActionSpec {
                                kind: "screenshot".into(),
                                arg: None,
                            },
                            enabled: true,
                        },
                        Binding {
                            trigger: "ear:out".into(),
                            action: ActionSpec {
                                kind: "play_pause".into(),
                                arg: None,
                            },
                            enabled: true,
                        },
                    ],
                },
                Profile {
                    id: "slack".into(),
                    name: "摸鱼".into(),
                    bindings: vec![
                        Binding {
                            trigger: "stem:right:double".into(),
                            action: ActionSpec {
                                kind: "lock_screen".into(),
                                arg: None,
                            },
                            enabled: true,
                        },
                        Binding {
                            trigger: "head:nod".into(),
                            action: ActionSpec {
                                kind: "open_app".into(),
                                arg: Some("Notes".into()),
                            },
                            enabled: true,
                        },
                        Binding {
                            trigger: "head:shake".into(),
                            action: ActionSpec {
                                kind: "open_app".into(),
                                arg: Some("Terminal".into()),
                            },
                            enabled: true,
                        },
                    ],
                },
                Profile {
                    id: "game".into(),
                    name: "游戏".into(),
                    bindings: vec![
                        Binding {
                            trigger: "stem:left:single".into(),
                            action: ActionSpec {
                                kind: "volume".into(),
                                arg: Some("35".into()),
                            },
                            enabled: true,
                        },
                        Binding {
                            trigger: "stem:right:single".into(),
                            action: ActionSpec {
                                kind: "volume".into(),
                                arg: Some("80".into()),
                            },
                            enabled: true,
                        },
                        Binding {
                            trigger: "stem:right:long".into(),
                            action: ActionSpec {
                                kind: "noise_toggle".into(),
                                arg: None,
                            },
                            enabled: true,
                        },
                    ],
                },
            ],
            pet: PetConfig::default(),
            airpods: AirpodsConfig::default(),
            launch_at_login: false,
        }
    }
}

impl AppConfig {
    pub fn load(dir: &Path) -> Self {
        let path = dir.join("config.json");
        match fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
                eprintln!("配置文件损坏，回退默认值：{e}");
                Self::default()
            }),
            Err(_) => Self::default(),
        }
    }

    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        fs::create_dir_all(dir)?;
        let path = dir.join("config.json");
        let tmp: PathBuf = dir.join("config.json.tmp");
        fs::write(&tmp, serde_json::to_string_pretty(self)?)?;
        fs::rename(tmp, path)
    }

    pub fn profile(&self, id: &str) -> Option<&Profile> {
        self.profiles.iter().find(|p| p.id == id)
    }

    pub fn active(&self) -> Option<&Profile> {
        self.profile(&self.active_profile)
    }
}

/// 所有可用触发器，供前端渲染绑定表
pub fn triggers() -> Vec<TriggerMeta> {
    let mut out = Vec::new();
    for (side, side_cn) in [("left", "左耳"), ("right", "右耳")] {
        for (kind, kind_cn) in [
            ("single", "单击"),
            ("double", "双击"),
            ("triple", "三击"),
            ("long", "长按"),
        ] {
            out.push(TriggerMeta {
                id: format!("stem:{side}:{kind}"),
                group: "耳机柄".into(),
                label: format!("{side_cn}{kind_cn}"),
            });
        }
    }
    for (id, label) in [("nod", "点头"), ("shake", "摇头")] {
        out.push(TriggerMeta {
            id: format!("head:{id}"),
            group: "头部姿态".into(),
            label: label.into(),
        });
    }
    for (id, label) in [("in", "戴上耳机"), ("out", "摘下耳机")] {
        out.push(TriggerMeta {
            id: format!("ear:{id}"),
            group: "佩戴状态".into(),
            label: label.into(),
        });
    }
    for (id, label) in [
        ("anc", "切到降噪"),
        ("transparency", "切到通透"),
        ("off", "关闭降噪"),
    ] {
        out.push(TriggerMeta {
            id: format!("noise:{id}"),
            group: "降噪模式".into(),
            label: label.into(),
        });
    }
    out
}

#[derive(Debug, Clone, Serialize)]
pub struct TriggerMeta {
    pub id: String,
    pub group: String,
    pub label: String,
}

/// 可选动作清单，供前端下拉框
pub fn action_kinds() -> Vec<ActionMeta> {
    fn m(kind: &str, label: &str, needs_arg: bool, arg_hint: &str) -> ActionMeta {
        ActionMeta {
            kind: kind.into(),
            label: label.into(),
            needs_arg,
            arg_hint: arg_hint.into(),
        }
    }
    vec![
        m("none", "不执行", false, ""),
        m("play_pause", "播放 / 暂停", false, ""),
        m("next_track", "下一首", false, ""),
        m("prev_track", "上一首", false, ""),
        m("screenshot", "截图", false, ""),
        m("lock_screen", "锁屏", false, ""),
        m("open_app", "打开指定 App", true, "App 名称，如 Notes"),
        m("volume", "设置音量", true, "0-100"),
        m("notes", "新建备忘录", false, ""),
        m("noise_toggle", "循环切换降噪", false, ""),
        m("script", "执行本地脚本", true, "shell 命令"),
    ]
}

#[derive(Debug, Clone, Serialize)]
pub struct ActionMeta {
    pub kind: String,
    pub label: String,
    pub needs_arg: bool,
    pub arg_hint: String,
}
