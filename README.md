# DeskPet

macOS 桌面宠物 + AirPods 手势联动（本地自用，不上架 App Store）。

- 常驻菜单栏，无 Dock 图标（`LSUIElement`）
- 悬浮宠物：窗口内自由游走 + 每 11 秒有概率在整个屏幕上换个位置
- 五套状态动画：待机 / 活力 / 睡眠 / 慌张 / 庆祝
- AirPods：电量（左/右/仓）、入耳检测、耳机柄单击/双击/三击/长按、降噪切换、头部姿态
- 多套手势档案（通勤 / 摸鱼 / 游戏），可一键切换
- 内置日志面板，逐帧记录 AAP 协议便于调试

完整设计见 [ARCHITECTURE.md](./ARCHITECTURE.md)。

## 直接运行

```bash
open src-tauri/target/release/bundle/macos/DeskPet.app
```

启动后：屏幕右下角出现宠物，菜单栏出现一个小圆脸图标。
点菜单栏图标 → 「打开设置…」；双击宠物也能打开设置。

## 替换宠物图片

在 `public/pet/<角色 ID>/` 内替换同名透明 PNG。菜单栏和设置里可以选择 17 个角色。

- `portrait.png` 用于外观选择页。
- `follow/frames.png` 把透明跑姿帧按从左至右、从上至下排成一张图，第一帧是落地姿势。替换时保持原有网格和每帧的宽高。若修改尺寸、帧数或头顶气泡位置，对应数据在 `src/pet-follow-art.ts`。
- `seat.png` 是工位上的背面坐姿。保留透明背景和近似比例，即可直接替换。

角色素材、工位和键鼠道具由各自的渲染逻辑加载。跑姿左右转向通过水平镜像实现。

## 接真机（关键）

macOS 会在耳机「已连接稳态」时拒绝第三方打开 L2CAP 通道，所以：

1. 把 AirPods 放回仓、盖上盖子（断开链路）
2. 打开 DeskPet 的「连接与协议」页
3. 开盖让耳机重连，**立刻**点「启动」
4. 看「日志」页是否出现 `设备 xxx / 电量 左 xx% 右 xx%`

失败会提示 `打开 L2CAP(0x1001) 失败 0xE00002BC`，重试一次即可。
连不上也没关系 —— 会自动退化到模拟器，动效和配置照样能玩。

AirPods Pro 3 请把「头姿特性号」从 14 改成 16。

## 从源码构建

```bash
./bridge/build.sh                                    # 编译 Swift 桥接进程
swift bridge/gen-icon.swift src-tauri/icons/source.png src-tauri/icons/tray.png
./node_modules/.bin/tauri icon src-tauri/icons/source.png -o src-tauri/icons
./node_modules/.bin/tauri build                      # 出 .app
```

Rust 工具链装在 `~/.catpaw/toolchains`（本机沙箱限制），构建时需带：

```bash
RUSTUP_HOME=~/.catpaw/toolchains/rustup \
CARGO_HOME=~/.catpaw/toolchains/cargo \
PATH=~/.catpaw/toolchains/cargo/bin:$PATH \
./node_modules/.bin/tauri build
```

已配置清华 crates 镜像；直连 crates.io 会慢到不可用。

macOS 打包使用登录钥匙串里的 `DeskPet Local Code Signing`。本机更新沿用同一份证书和 `com.liangyongqiang.deskpet`，让系统继续识别已授权的 DeskPet。迁移到固定签名后，在系统设置中重新确认一次输入监控。其他机器打包时，通过 `APPLE_SIGNING_IDENTITY` 指定该机器可用的签名身份。

## 测试

```bash
cd src-tauri && cargo test --release   # 8 个 AAP 协议编解码测试
```

## 配置位置

`~/Library/Application Support/com.liangyongqiang.deskpet/config.json`

## 需要的系统权限

| 权限 | 位置 | 用来做什么 |
|---|---|---|
| 蓝牙 | 系统设置 → 隐私与安全性 → 蓝牙 | 连接 AirPods 读协议 |
| 辅助功能 | 系统设置 → 隐私与安全性 → 辅助功能 | 锁屏、模拟按键 |
| 输入监控 | 系统设置 → 隐私与安全性 → 输入监控 | 跨应用按键气泡 |

DeskPet 运行时，按 F10 切换惰性跟随。鼠标移远并停稳约半秒后，宠物跑向这次的落点，随后停下并坐回工位。若键盘把 F10 用作静音键，请按 Fn + F10。

媒体控制（播放/暂停/切歌）走 AppleScript，首次触发可能会弹一次自动化授权。
