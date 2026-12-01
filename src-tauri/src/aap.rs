//! AirPods AAP（Apple Accessory Protocol）帧编解码。
//!
//! 传输层是**经典蓝牙 L2CAP 连接式通道，PSM 0x1001**，不是 BLE GATT。
//! 协议事实来源：librepods / auricle / airpods-ctl 的公开逆向文档。
//! 本文件只做纯字节处理，不涉及任何平台 API，方便单元测试。
//!
//! 帧结构（握手之后）：
//! ```text
//! 04 00 04 00 | opcode: u16 LE | payload...
//! ```

// 本模块同时充当 AAP 协议常量表：握手帧等有一部分只在 Swift 桥接进程里实际使用，
// 保留在这里是为了让协议事实集中一处、并可用单测固定下来。
#![allow(dead_code)]

use serde::{Deserialize, Serialize};

/// L2CAP 服务端点（AAP Server，AirPods 通过 SDP 声明）
pub const PSM: u16 = 0x1001;

/// 会话建立序列：顺序不能变，耳机会忽略握手前的一切包。
pub const HANDSHAKE: &[u8] = &[
    0x00, 0x00, 0x04, 0x00, 0x01, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
];
/// 声明主机侧支持的特性（解锁自适应降噪 / 对话感知）
pub const SET_FEATURES: &[u8] = &[
    0x04, 0x00, 0x04, 0x00, 0x4d, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
];
/// 订阅通知（电量、入耳、降噪、敲击都靠它推送）
pub const REQUEST_NOTIFICATIONS: &[u8] = &[
    0x04, 0x00, 0x04, 0x00, 0x0f, 0x00, 0xff, 0xff, 0xff, 0xff,
];
/// 声明主机能力（Apple 主机都会发）
pub const HOST_CAPS: &[u8] = &[
    0x04, 0x00, 0x04, 0x00, 0x29, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
];

pub const OP_BATTERY: u16 = 0x0004;
pub const OP_EAR: u16 = 0x0006;
pub const OP_SETTING: u16 = 0x0009;
pub const OP_HEAD_TRACKING: u16 = 0x0017;
pub const OP_STEM_PRESS: u16 = 0x0019;
pub const OP_DEVICE_INFO: u16 = 0x001d;
pub const OP_CONVERSATION: u16 = 0x004b;

/// 0x0009 下面的设置项 ID
pub const SETTING_LISTENING_MODE: u8 = 0x0d;
pub const SETTING_CONVERSATION_AWARENESS: u8 = 0x28;
pub const SETTING_EAR_DETECTION: u8 = 0x0a;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NoiseMode {
    Off,
    Anc,
    Transparency,
    Adaptive,
}

impl NoiseMode {
    pub fn byte(self) -> u8 {
        match self {
            NoiseMode::Off => 0x01,
            NoiseMode::Anc => 0x02,
            NoiseMode::Transparency => 0x03,
            NoiseMode::Adaptive => 0x04,
        }
    }

    pub fn from_byte(b: u8) -> Option<Self> {
        match b {
            0x01 => Some(NoiseMode::Off),
            0x02 => Some(NoiseMode::Anc),
            0x03 => Some(NoiseMode::Transparency),
            0x04 => Some(NoiseMode::Adaptive),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            NoiseMode::Off => "关闭降噪",
            NoiseMode::Anc => "主动降噪",
            NoiseMode::Transparency => "通透模式",
            NoiseMode::Adaptive => "自适应",
        }
    }

    /// 长按耳机柄时系统的循环顺序
    pub fn next(self) -> Self {
        match self {
            NoiseMode::Off => NoiseMode::Anc,
            NoiseMode::Anc => NoiseMode::Transparency,
            NoiseMode::Transparency => NoiseMode::Off,
            NoiseMode::Adaptive => NoiseMode::Anc,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EarStatus {
    InEar,
    OutOfEar,
    InCase,
    Disconnected,
}

impl EarStatus {
    fn from_byte(b: u8) -> Self {
        match b {
            0x00 => EarStatus::InEar,
            0x01 => EarStatus::OutOfEar,
            0x02 => EarStatus::InCase,
            _ => EarStatus::Disconnected,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Left,
    Right,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PressKind {
    Single,
    Double,
    Triple,
    Long,
}

impl PressKind {
    fn from_byte(b: u8) -> Option<Self> {
        match b {
            0x05 => Some(PressKind::Single),
            0x06 => Some(PressKind::Double),
            0x07 => Some(PressKind::Triple),
            0x08 => Some(PressKind::Long),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AapEvent {
    Battery {
        left: Option<u8>,
        right: Option<u8>,
        case: Option<u8>,
        charging_left: bool,
        charging_right: bool,
        charging_case: bool,
    },
    Ear {
        primary: EarStatus,
        secondary: EarStatus,
        /// 任一耳在耳内
        wearing: bool,
    },
    NoiseMode {
        mode: NoiseMode,
        /// true 表示这是我们自己发出的命令的回显
        echo: bool,
    },
    StemPress {
        side: Side,
        press: PressKind,
    },
    DeviceInfo {
        name: String,
        model: String,
        manufacturer: String,
        firmware: String,
    },
    Conversation {
        speaking: bool,
    },
    HeadMotion {
        yaw: i16,
        pitch: i16,
        roll: i16,
        accel_h: i16,
        accel_v: i16,
    },
    Unknown {
        opcode: u16,
        len: usize,
    },
}

fn opcode(frame: &[u8]) -> Option<u16> {
    if frame.len() < 6 {
        return None;
    }
    Some(u16::from_le_bytes([frame[4], frame[5]]))
}

fn read_i16(frame: &[u8], off: usize) -> i16 {
    if frame.len() < off + 2 {
        return 0;
    }
    i16::from_le_bytes([frame[off], frame[off + 1]])
}

/// 解析一个入站帧
pub fn parse(frame: &[u8]) -> Option<AapEvent> {
    // 握手回执 / 特性回执 不是业务事件
    if frame.len() >= 4 && frame[0] == 0x01 && frame[1] == 0x00 && frame[2] == 0x04 && frame[3] == 0x00
    {
        return None;
    }

    let op = opcode(frame)?;

    match op {
        OP_BATTERY => {
            let count = *frame.get(6)? as usize;
            let (mut left, mut right, mut case) = (None, None, None);
            let (mut cl, mut cr, mut cc) = (false, false, false);
            for i in 0..count.min(3) {
                let base = 7 + i * 5;
                if frame.len() < base + 5 {
                    break;
                }
                let comp = frame[base];
                let level = frame[base + 2];
                let status = frame[base + 3];
                let charging = status == 0x01;
                match comp {
                    0x04 => {
                        left = Some(level);
                        cl = charging;
                    }
                    0x02 => {
                        right = Some(level);
                        cr = charging;
                    }
                    0x08 => {
                        case = Some(level);
                        cc = charging;
                    }
                    _ => {}
                }
            }
            Some(AapEvent::Battery {
                left,
                right,
                case,
                charging_left: cl,
                charging_right: cr,
                charging_case: cc,
            })
        }
        OP_EAR => {
            let primary = EarStatus::from_byte(*frame.get(6)?);
            let secondary = EarStatus::from_byte(frame.get(7).copied().unwrap_or(0x02));
            Some(AapEvent::Ear {
                wearing: primary == EarStatus::InEar || secondary == EarStatus::InEar,
                primary,
                secondary,
            })
        }
        OP_SETTING => {
            let id = *frame.get(6)?;
            let value = *frame.get(7)?;
            if id == SETTING_LISTENING_MODE {
                NoiseMode::from_byte(value).map(|mode| AapEvent::NoiseMode { mode, echo: true })
            } else if id == SETTING_CONVERSATION_AWARENESS {
                Some(AapEvent::Conversation {
                    speaking: value == 0x01,
                })
            } else {
                Some(AapEvent::Unknown {
                    opcode: op,
                    len: frame.len(),
                })
            }
        }
        OP_STEM_PRESS => {
            let press = PressKind::from_byte(*frame.get(6)?)?;
            let side = match frame.get(7).copied().unwrap_or(0) {
                0x01 => Side::Left,
                0x02 => Side::Right,
                _ => Side::Unknown,
            };
            Some(AapEvent::StemPress { side, press })
        }
        OP_DEVICE_INFO => {
            let body = frame.get(6..)?;
            let strings: Vec<String> = body
                .split(|b| *b == 0x00)
                .map(|s| String::from_utf8_lossy(s).trim().to_string())
                .filter(|s| !s.is_empty() && s.chars().filter(|c| c.is_ascii_graphic()).count() > s.len() / 2)
                .collect();
            Some(AapEvent::DeviceInfo {
                name: strings.first().cloned().unwrap_or_default(),
                model: strings.get(1).cloned().unwrap_or_default(),
                manufacturer: strings.get(2).cloned().unwrap_or_default(),
                firmware: strings.get(4).cloned().unwrap_or_default(),
            })
        }
        OP_CONVERSATION => {
            let level = *frame.get(9)?;
            Some(AapEvent::Conversation {
                speaking: matches!(level, 0x01 | 0x02),
            })
        }
        OP_HEAD_TRACKING => {
            if frame.len() < 55 {
                return None;
            }
            Some(AapEvent::HeadMotion {
                yaw: read_i16(frame, 43),
                pitch: read_i16(frame, 45),
                roll: read_i16(frame, 47),
                accel_h: read_i16(frame, 51),
                accel_v: read_i16(frame, 53),
            })
        }
        _ => Some(AapEvent::Unknown {
            opcode: op,
            len: frame.len(),
        }),
    }
}

/// 构造“切换降噪模式”命令
pub fn cmd_set_noise_mode(mode: NoiseMode) -> Vec<u8> {
    vec![
        0x04,
        0x00,
        0x04,
        0x00,
        0x09,
        0x00,
        SETTING_LISTENING_MODE,
        mode.byte(),
        0x00,
        0x00,
        0x00,
    ]
}

/// 构造“开始头部追踪”命令。
///
/// 帧体形如 `17 00 | 00 00 10 00 | <len> | <protobuf body>`，
/// body 里的 `field1` 是传感器特性号：AirPods Pro 2 用 14(0x0E)，
/// Pro 3 固件会拒绝 14、接受 16(0x10)。
/// 当前由 Swift 桥接进程直接构造下发，本函数保留作为协议参考实现并供单测验证。
#[allow(dead_code)]
pub fn cmd_start_head_tracking(feature: u8) -> Vec<u8> {
    let mut body = vec![
        0x08, 0xA1, 0x02, // field200 = 289
        0x42, 0x0B, // field8, len 11
        0x08, feature, //   .field1 = feature
        0x10, 0x02, //   .field2 = 2
        0x1A, 0x05, //   .field3, len 5
        0x01, 0x40, 0x9C, 0x00, 0x00,
    ];
    let mut out = vec![0x04, 0x00, 0x04, 0x00, 0x17, 0x00, 0x00, 0x00, 0x10, 0x00];
    out.extend_from_slice(&(body.len() as u16).to_le_bytes());
    out.append(&mut body);
    out
}

/// 构造“停止头部追踪”命令（同样作为协议参考实现保留）
#[allow(dead_code)]
pub fn cmd_stop_head_tracking() -> Vec<u8> {
    vec![
        0x04, 0x00, 0x04, 0x00, 0x17, 0x00, 0x00, 0x00, 0x10, 0x00, 0x11, 0x00, 0x08, 0x7E, 0x10,
        0x02, 0x42, 0x0B, 0x08, 0x4E, 0x10, 0x02, 0x1A, 0x05, 0x01, 0x00, 0x00, 0x00, 0x00,
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_battery_report() {
        let frame = [
            0x04, 0x00, 0x04, 0x00, 0x04, 0x00, 0x03, 0x02, 0x01, 0x64, 0x02, 0x01, 0x04, 0x01,
            0x63, 0x01, 0x01, 0x08, 0x01, 0x11, 0x02, 0x01,
        ];
        match parse(&frame).unwrap() {
            AapEvent::Battery {
                left,
                right,
                case,
                charging_left,
                charging_right,
                ..
            } => {
                // 该帧顺序为「右 100% 放电 / 左 99% 充电 / 仓 17% 放电」，
                // 说明条目顺序不固定，解析必须按 component 字节分派。
                assert_eq!(left, Some(99));
                assert_eq!(right, Some(100));
                assert_eq!(case, Some(17));
                assert!(!charging_right, "右耳 status 0x02 是放电中");
                assert!(charging_left, "左耳 status 0x01 是充电中");
            }
            other => panic!("预期电量事件，实际 {:?}", other),
        }
    }

    #[test]
    fn parses_ear_detection() {
        match parse(&[0x04, 0x00, 0x04, 0x00, 0x06, 0x00, 0x00, 0x01]).unwrap() {
            AapEvent::Ear {
                primary, secondary, wearing, ..
            } => {
                assert_eq!(primary, EarStatus::InEar);
                assert_eq!(secondary, EarStatus::OutOfEar);
                assert!(wearing);
            }
            other => panic!("预期入耳事件，实际 {:?}", other),
        }
    }

    #[test]
    fn parses_stem_press() {
        match parse(&[0x04, 0x00, 0x04, 0x00, 0x19, 0x00, 0x06, 0x02]).unwrap() {
            AapEvent::StemPress { side, press } => {
                assert_eq!(side, Side::Right);
                assert_eq!(press, PressKind::Double);
            }
            other => panic!("预期敲击事件，实际 {:?}", other),
        }
    }

    #[test]
    fn builds_noise_command() {
        assert_eq!(
            cmd_set_noise_mode(NoiseMode::Transparency),
            vec![0x04, 0x00, 0x04, 0x00, 0x09, 0x00, 0x0D, 0x03, 0x00, 0x00, 0x00]
        );
    }

    #[test]
    fn noise_mode_roundtrip() {
        for m in [
            NoiseMode::Off,
            NoiseMode::Anc,
            NoiseMode::Transparency,
            NoiseMode::Adaptive,
        ] {
            assert_eq!(NoiseMode::from_byte(m.byte()), Some(m));
        }
    }

    #[test]
    fn head_tracking_frame_has_length_prefix() {
        let f = cmd_start_head_tracking(16);
        assert_eq!(&f[4..6], &[0x17, 0x00]);
        let declared = u16::from_le_bytes([f[10], f[11]]) as usize;
        assert_eq!(declared, f.len() - 12);
    }
}
