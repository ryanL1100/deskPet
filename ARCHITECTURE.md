# DeskPet 技术方案

> macOS 本地自用桌面宠物 + AirPods 手势联动的完整技术设计。
> 目标形态：`DeskPet.app` 双击即用，常驻菜单栏，无 Dock 图标。

---

## 1. 一个必须先讲清楚的硬约束

AirPods 的私有协议是 **AAP（Apple Accessory Protocol）**，跑在**经典蓝牙 L2CAP 连接式通道，PSM 0x1001**（不是 BLE GATT）。这决定了三件事：

| 事实 | 影响 |
|---|---|
| macOS 的蓝牙栈自己占着这条通道 | 第三方进程在耳机"已连接稳态"时调用 `openL2CAPChannelSync(psm: 0x1001)` 会拿到 `kIOReturnError`，约 3.1s 后超时 |
| 但在蓝牙链路**刚建立**的时间窗内，同一个调用能成功 | 必须让用户在"耳机刚连上"时启动，或用开合仓盖触发重连 |
| 电量可以完全不碰 L2CAP | AirPods 持续广播 Apple 厂商数据（company `0x004C`, type `0x07`），电量 nibble 是明文的，BLE 被动扫描就能读 |

所以本项目的分层原则是：**能被动读到的不主动连，必须主动连的做可降级设计**。

---

## 2. 总体架构

```mermaid
graph TB
  subgraph UI["前端 (TypeScript + Vite)"]
    PET["pet 窗口<br/>悬浮宠物 / 五态动画 / 游走"]
    SET["settings 窗口<br/>手势方案 / 协议 / 日志"]
  end

  subgraph CORE["主进程 (Rust / Tauri v2)"]
    STATE["AppState<br/>配置 · 状态 · 日志 · 情绪机"]
    AAPM["aap.rs<br/>AAP 帧编解码（纯函数 + 单测）"]
    ACT["actions.rs<br/>osascript / open / screencapture"]
    BR["bridge.rs<br/>桥接进程管理 · 模拟器"]
    TRAY["tray.rs<br/>菜单栏常驻"]
    CFG["config.rs<br/>多套档案持久化"]
  end

  BRIDGE["aap-bridge (Swift)<br/>IOBluetooth L2CAP 收发"]
  PODS[("AirPods")]

  PET <-->|"invoke / emit"| STATE
  SET <-->|"invoke / emit"| STATE
  STATE --> AAPM
  STATE --> ACT
  STATE --> CFG
  BR -->|"JSON Lines (stdin/stdout)"| BRIDGE
  BRIDGE -->|"L2CAP PSM 0x1001"| PODS
  AAPM -.->|"字节流"| BR
```

**为什么把 L2CAP 拆成一个 Swift 子进程？**

1. Rust 侧没有成熟的 IOBluetooth 绑定，`objc2` 手写 delegate 回调容易踩坑；
2. Swift 直接调 `IOBluetoothDevice` 最贴近 `PacketLogger` 抓到的现象，调试成本最低；
3. **协议解析只留在 Rust 一份**，桥接进程只搬字节，避免两套解析逻辑漂移；
4. 桥接进程崩了不影响主程序，主程序可以退化到模拟器继续演示动效。

---

## 3. 模块划分

```
deskpet/
├── src/                         前端
│   ├── main.ts                  按 hash 分流两个窗口
│   ├── pet.ts                   悬浮宠物：游走、拖动、五态动画、气泡
│   ├── pet.css                  纯 CSS 绘制的宠物与动画
│   ├── settings.ts              配置面板（三个 tab）
│   ├── settings.css
│   └── styles/base.css
├── src-tauri/
│   ├── src/
│   │   ├── main.rs              AppState、事件处理、动作派发、Tauri 命令
│   │   ├── aap.rs               AAP 帧编解码 + 6 个单元测试
│   │   ├── bridge.rs            桥接进程生命周期 + 模拟器 + hex 工具
│   │   ├── actions.rs           8 类 Mac 动作实现
│   │   ├── config.rs            档案 / 触发器 / 动作元数据 + 持久化
│   │   ├── logging.rs           800 条环形日志
│   │   └── tray.rs              菜单栏菜单
│   ├── capabilities/default.json
│   ├── Info.plist               蓝牙权限 + LSUIElement
│   └── tauri.conf.json
└── bridge/
    ├── aap-bridge.swift         L2CAP 收发（唯一接触 IOBluetooth 的地方）
    ├── build.sh
    └── gen-icon.swift           图标生成
```

### 3.1 数据流

```mermaid
sequenceDiagram
  participant P as AirPods
  participant B as aap-bridge
  participant R as Rust 主进程
  participant W as 前端窗口

  P->>B: AAP 帧（电量/入耳/敲击/降噪/头姿）
  B->>R: {"type":"frame","hex":"04000400..."}
  R->>R: aap::parse() → AapEvent
  R->>W: emit "airpods://state" / "pet://mood" / "pet://bubble"
  R->>R: dispatch_trigger() → 匹配当前档案
  R->>P: actions::run()（osascript / open / …）
  W->>W: 播放对应状态动画
```

### 3.2 宠物情绪状态机

| 触发 | 情绪 | 动画 |
|---|---|---|
| 戴上耳机 | `active` | 弹跳 + 耳朵摆动 + 光晕脉冲 |
| 摘下耳机 | `sleep` | 蜷缩 + 闭眼 + zZz 上浮 |
| 降噪/通透切换 | `celebrate` | 旋转跳跃 + 六向粒子 + 冲击波 |
| 手势触发成功 | `celebrate` | 同上 |
| 任一耳电量 ≤ 阈值 | `panic` | 高频抖动 + 红色告警 + 张嘴 |
| 无事件 | `idle` | 呼吸缩放 |

---

## 4. 协议实现清单

已实现并通过单元测试的编解码（`aap.rs`）：

| 方向 | opcode | 内容 |
|---|---|---|
| → 耳机 | — | 握手 `00 00 04 00 01 00 02 00…`、特性声明 `0x4D`、订阅通知 `0x0F`、主机能力 `0x29` |
| → 耳机 | `0x0009`/id`0x0D` | 切换降噪（01 关 / 02 降噪 / 03 通透 / 04 自适应） |
| → 耳机 | `0x0017` | 开始/停止头部追踪（Pro2 feature=14，Pro3 feature=16） |
| ← 耳机 | `0x0004` | 左/右/仓电量 + 充电状态 |
| ← 耳机 | `0x0006` | 入耳检测（primary/secondary） |
| ← 耳机 | `0x0009` | 设置回显（降噪模式 / 对话感知状态） |
| ← 耳机 | `0x0019` | 耳机柄按压（05 单击 / 06 双击 / 07 三击 / 08 长按 × 左 01 / 右 02） |
| ← 耳机 | `0x001D` | 设备信息（名称 / 型号 / 厂商 / 固件） |
| ← 耳机 | `0x004B` | 对话感知 |
| ← 耳机 | `0x0017` | 陀螺仪姿态流（offset 43/45/47 姿态，51/53 加速度，约 25~100Hz） |

点头/摇头识别在 `HeadDetector`：对 `accel_v`（点头）/ `accel_h`（摇头）做过阈值（±1100）的翻转计数，900ms 窗口内翻转 ≥2 次即判定，带 1.4s 冷却。

---

## 5. 迭代开发顺序

按"每一轮都能跑、都能给人看"来切：

| 里程碑 | 内容 | 验收 |
|---|---|---|
| **M0 骨架**（已完成） | Tauri v2 工程、双窗口、菜单栏、透明置顶、拖动、配置持久化、开机自启 | 双击 .app 出现宠物，重启后配置还在 |
| **M1 动效**（已完成） | 五套状态动画、窗口漫游、气泡、日志面板 | 用"模拟事件"按钮能逐个看到 5 种状态 |
| **M2 协议层**（已完成） | `aap.rs` 全帧编解码 + 单测、桥接进程、模拟器 | `cargo test` 全绿；模拟器驱动 UI 全部联动 |
| **M3 真机握手**（待现场验证） | 在连接窗口期打开 L2CAP，跑通握手 → 订阅 → 电量/入耳 | 真机日志出现"设备 / 电量"行 |
| **M4 手势闭环**（待现场验证） | 敲击事件 → 动作派发、降噪切换、多档案切换 | 单击耳机柄能暂停播放 |
| **M5 头姿与打磨**（部分完成） | 头部追踪流、点头/摇头识别、稳定性（断连重连、休眠唤醒） | 点头能触发备忘录 |

**为什么这样排**：M0-M2 完全不依赖硬件，能在一台没有配 AirPods 的机器上开发完 80% 的交互；M3 之后每次都需要真机 + 开合仓盖，迭代速度会掉一个量级，所以协议解析必须先写好并有单测兜底。

---

## 6. 抓包与逆向调试方案

### 6.1 必备工具

| 工具 | 用途 |
|---|---|
| **PacketLogger**（Xcode → Additional Tools） | 抓 macOS 与 AirPods 的完整 L2CAP / HCI 流，AAP 明文可见 |
| `log stream --predicate 'subsystem == "com.apple.bluetooth"'` | 看 bluetoothd 的连接/通道事件 |
| 本项目的**日志面板** | 看我们自己解析出的每一条 AAP 帧（`← 04000400...`） |
| `IOBluetoothDevice.performSDPQuery` | 读 AirPods 的 SDP 记录，确认 AAP Server 声明的 PSM 是 4097 |

### 6.2 抓"连接窗口期"的正确姿势

AAP 的 L2CAP 连接请求在 Apple 自家设备之间走的是 **L2CAP Echo 私有握手**，标准 PSM 连接根本不上空口，所以抓包里看不到 `0x1001` 的 CONNECTION_REQ。要抓通道建立：

1. 打开 PacketLogger（先启动再操作，否则会漏掉握手）；
2. 把 AirPods **放回仓并盖上盖子**（断开链路）；
3. 开盖 → 耳机重连，此时立刻在 DeskPet 里点"启动"；
4. 抓包里能看到 `Fast Connect Discovery Request`，其 payload 里直接带 CID。

### 6.3 逆向新固件的不变式

- 帧头永远是 `04 00 04 00`，紧跟 2 字节小端 opcode；
- 控制命令统一 11 字节：`04 00 04 00 09 00 <id> <v1> <v2> <v3> <v4>`，布尔一律 `01=开 / 02=关`；
- 未知 opcode 不要丢弃，用 `AapEvent::Unknown` 记日志（面板里能看到 `未解析帧 opcode=0x00XX len=N`），这是发现新能力的入口；
- 头姿特性号会随固件变：**结构化拒绝**（返回 status 而不推流）就是搜索信号，扫 feature id 看谁开始出流即可。

---

## 7. 已实现 vs 待现场验证

**已验证（本机实测）**

- `cargo build --release` 通过，`.app` 4.1MB 打包成功
- 应用启动：主进程常驻，`aap-bridge` 子进程拉起，无崩溃
- Info.plist 已合并 `NSBluetoothAlwaysUsageDescription` 与 `LSUIElement`
- 前端 `tsc --noEmit` 零错误，Vite 构建通过
- Swift 桥接进程可独立运行并输出 JSON Lines

**待真机验证（代码就位，需在耳机刚连上时试）**

- 打开 PSM 0x1001 是否成功（失败会走日志提示 + 模拟器兜底）
- 敲击 opcode `0x0019` 是否在你手上这副固件上照常上报
- 头姿流的 feature id（默认 14，Pro3 请改 16）
- 降噪切换的回执延迟（实测经验值 800~1200ms，别同步等）

---

## 8. 已知限制

1. **L2CAP 打开时机**是这个方案最大的不确定性，无法在代码里绕过 macOS 的本地策略，只能引导用户"重连后立刻启动"。
2. 头部姿态的点头/摇头阈值是经验值，需要按实际戴法校准（面板里可看原始 accel 值）。
3. `play_pause` 等媒体键走 AppleScript 优先匹配已知播放器，全都匹配不上时退回发空格键，可能误触。
4. 锁屏动作依赖「系统设置 → 隐私与安全性 → 辅助功能」授权。
5. 电量目前来自 L2CAP 推送；**盖着盒子时读不到仓电量**（耳机和仓都在睡），可选补一条 BLE 广播被动监听路径（架构已留位，`bridge.rs` 里换数据源即可）。

---

## 9. 运行与打包

```bash
# 一次性：编译桥接进程 + 生成图标
cd deskpet
./bridge/build.sh
swift bridge/gen-icon.swift src-tauri/icons/source.png src-tauri/icons/tray.png
./node_modules/.bin/tauri icon src-tauri/icons/source.png -o src-tauri/icons

# 开发模式
./node_modules/.bin/tauri dev

# 出 .app
./node_modules/.bin/tauri build
open src-tauri/target/release/bundle/macos/DeskPet.app
```

> Rust 工具链装在了 `~/.catpaw/toolchains`（沙箱限制），构建时需带上：
> `RUSTUP_HOME=~/.catpaw/toolchains/rustup CARGO_HOME=~/.catpaw/toolchains/cargo PATH=~/.catpaw/toolchains/cargo/bin:$PATH`
> 并已配置清华 crates 镜像（`~/.catpaw/toolchains/cargo/config.toml`），直连 crates.io 会慢到不可用。

配置文件落点：`~/Library/Application Support/com.liangyongqiang.deskpet/config.json`
