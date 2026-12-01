// aap-bridge —— AirPods AAP 协议桥接进程（macOS）
//
// 职责边界（刻意做窄）：
//   打开 L2CAP PSM 0x1001 通道并收发原始字节，Rust 负责解析 AAP。
//   auto 模式也可以从 macOS 读取 AirPods 的连接状态、设备信息和电量。
//
// 与主进程的协议是 JSON Lines：
//   出：{"type":"status","state":"connected","message":"AirPods Pro"}
//       {"type":"frame","dir":"in","hex":"040004000400..."}
//   入：{"cmd":"set_noise_mode","mode":2}
//       {"cmd":"start_head_tracking","feature":16}
//       {"cmd":"stop_head_tracking"}
//       {"cmd":"quit"}
//
// 关键平台事实（实测于 macOS 26 + AirPods Pro 2/3）：
//   IOBluetoothDevice.openL2CAPChannelSync(psm: 0x1001) 在耳机处于
//   「已连接稳态」时会被本地蓝牙栈拒绝（kIOReturnError）；
//   在蓝牙连接刚建立的时间窗内则能成功。所以推荐做法是：
//   让耳机重新连接（开合仓盖）后立刻启动本程序。

import Foundation
import IOBluetooth

let AAP_PSM: BluetoothL2CAPPSM = 0x1001
let outQueue = DispatchQueue(label: "aap.bridge.stdout")

func normalizedAddress(_ value: String) -> String {
    value.lowercased().filter { $0 != "-" && $0 != ":" }
}

private struct SystemAirPods: Equatable {
    let name: String
    let firmware: String
    let left: UInt8?
    let right: UInt8?
    let chargingCase: UInt8?

    init(name: String, properties: [String: String]) {
        func battery(_ key: String) -> UInt8? {
            guard let value = properties[key], value.hasSuffix("%"),
                  let level = UInt8(value.dropLast()), level <= 100 else { return nil }
            return level
        }
        self.name = name
        firmware = properties["device_firmwareVersion"] ?? ""
        left = battery("device_batteryLevelLeft")
        right = battery("device_batteryLevelRight")
        chargingCase = battery("device_batteryLevelCase")
    }
}

final class Bridge: NSObject, IOBluetoothL2CAPChannelDelegate {
    var channel: IOBluetoothL2CAPChannel?
    var device: IOBluetoothDevice?
    var inboundCount = 0

    // MARK: - 输出

    func emit(_ obj: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(obj),
              let data = try? JSONSerialization.data(withJSONObject: obj) else { return }
        outQueue.sync {
            FileHandle.standardOutput.write(data)
            FileHandle.standardOutput.write(Data([0x0A]))
        }
    }

    func status(_ state: String, _ message: String) {
        emit(["type": "status", "state": state, "message": message])
    }

    func emitFrame(_ bytes: [UInt8], dir: String) {
        let hex = bytes.map { String(format: "%02x", $0) }.joined()
        emit(["type": "frame", "dir": dir, "hex": hex])
    }

    // MARK: - 连接

    func pickDevice(_ wanted: String?) -> IOBluetoothDevice? {
        guard let paired = IOBluetoothDevice.pairedDevices() as? [IOBluetoothDevice] else {
            return nil
        }
        if let wanted = wanted, !wanted.isEmpty {
            if let hit = paired.first(where: {
                normalizedAddress($0.addressString ?? "") == normalizedAddress(wanted)
            }) {
                return hit
            }
            status("log", "指定地址未在已配对列表中找到：\(wanted)")
        }
        let airpods = paired.filter {
            ($0.name ?? "").lowercased().contains("airpods")
        }
        if let connected = airpods.first(where: { $0.isConnected() }) {
            return connected
        }
        return airpods.first
    }

    func connect(_ wanted: String?, allowSystem: Bool) {
        guard let device = pickDevice(wanted) else {
            status("error", "没有找到已配对的 AirPods。请先在系统设置里连接耳机，并授予本 App 蓝牙权限。")
            if allowSystem { monitorSystemAirPods(wanted) }
            return
        }
        self.device = device
        let name = device.name ?? "AirPods"
        status("log", "目标设备：\(name) / \(device.addressString ?? "?") / connected=\(device.isConnected())")

        if !device.isConnected() {
            status("log", "设备未连接，尝试发起连接…")
            _ = device.openConnection()
            var waited = 0
            while !device.isConnected() && waited < 40 {
                Thread.sleep(forTimeInterval: 0.25)
                waited += 1
            }
            guard device.isConnected() else {
                status("error", "设备连接超时。请手动在系统蓝牙里连接耳机后重试。")
                if allowSystem { monitorSystemAirPods(wanted) }
                return
            }
        }

        var ch: IOBluetoothL2CAPChannel?
        let ret = device.openL2CAPChannelSync(&ch, withPSM: AAP_PSM, delegate: self)
        guard ret == kIOReturnSuccess, let opened = ch else {
            let code = String(format: "0x%08X", UInt32(bitPattern: ret))
            status("error", "打开 AAP 通道 L2CAP(0x1001) 失败 \(code)")
            if allowSystem { monitorSystemAirPods(wanted) }
            return
        }
        channel = opened
        status("connected", name)
        handshake()
    }

    private func monitorSystemAirPods(_ wanted: String?) {
        let address = wanted.map(normalizedAddress) ?? ""
        DispatchQueue.global(qos: .utility).async {
            var last: SystemAirPods?
            var first = true
            while true {
                let current = Self.readSystemAirPods(address)
                if first || current != last {
                    var message: [String: Any] = ["type": "system_airpods", "connected": current != nil]
                    if let current {
                        message["name"] = current.name
                        message["firmware"] = current.firmware
                        message["battery_left"] = current.left
                        message["battery_right"] = current.right
                        message["battery_case"] = current.chargingCase
                    }
                    self.emit(message)
                    last = current
                    first = false
                }
                Thread.sleep(forTimeInterval: 10)
            }
        }
    }

    private static func readSystemAirPods(_ address: String) -> SystemAirPods? {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/sbin/system_profiler")
        process.arguments = ["SPBluetoothDataType", "-json", "-timeout", "5"]
        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        guard (try? process.run()) != nil else { return nil }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()

        guard process.terminationStatus == 0,
              let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let adapters = root["SPBluetoothDataType"] as? [[String: Any]] else { return nil }
        for adapter in adapters {
            guard let connected = adapter["device_connected"] as? [[String: [String: String]]] else { continue }
            for entry in connected {
                for (name, properties) in entry where name.localizedCaseInsensitiveContains("AirPods") {
                    let actual = normalizedAddress(properties["device_address"] ?? "")
                    if address.isEmpty || address == actual {
                        return SystemAirPods(name: name, properties: properties)
                    }
                }
            }
        }
        return nil
    }

    // MARK: - 会话建立

    func write(_ bytes: [UInt8]) {
        guard let ch = channel else { return }
        var buf = bytes
        let ret: IOReturn = buf.withUnsafeMutableBytes { ptr in
            ch.writeSync(ptr.baseAddress, length: UInt16(ptr.count))
        }
        if ret != kIOReturnSuccess {
            status("log", "写失败 IOReturn=\(String(format: "0x%08X", UInt32(bitPattern: ret)))")
        } else {
            emitFrame(bytes, dir: "out")
        }
    }

    func handshake() {
        // 顺序敏感：耳机在握手完成前会忽略一切；各步之间留 300ms
        let steps: [(Int, [UInt8])] = [
            (0, [0x00, 0x00, 0x04, 0x00, 0x01, 0x00, 0x02, 0x00,
                 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
            (300, [0x04, 0x00, 0x04, 0x00, 0x4d, 0x00, 0xff, 0x00,
                   0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
            (600, [0x04, 0x00, 0x04, 0x00, 0x0f, 0x00, 0xff, 0xff, 0xff, 0xff]),
            (900, [0x04, 0x00, 0x04, 0x00, 0x29, 0x00, 0xff, 0xff, 0xff,
                   0xff, 0xff, 0xff, 0xff, 0xff]),
        ]
        for (delayMs, bytes) in steps {
            DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(delayMs)) {
                self.write(bytes)
            }
        }
    }

    // MARK: - 接收
    //
    // IOBluetoothL2CAPChannel 只有 writeSync，没有 readSync；
    // 入站数据只能通过 delegate 回调拿到，回调由 IOBluetooth 的 RunLoop 驱动，
    // 所以主线程必须跑 RunLoop。

    func l2capChannelData(
        _ l2capChannel: IOBluetoothL2CAPChannel!,
        data dataPointer: UnsafeMutableRawPointer!,
        length dataLength: Int
    ) {
        guard let dataPointer = dataPointer, dataLength > 0 else { return }
        let buf = UnsafeRawBufferPointer(start: dataPointer, count: dataLength)
        inboundCount += 1
        emitFrame([UInt8](buf), dir: "in")
    }

    func l2capChannelClosed(_ l2capChannel: IOBluetoothL2CAPChannel!) {
        status("disconnected", "L2CAP 通道已关闭")
    }

    // MARK: - 命令

    func setNoiseMode(_ mode: UInt8) {
        write([0x04, 0x00, 0x04, 0x00, 0x09, 0x00, 0x0D, mode, 0x00, 0x00, 0x00])
    }

    func startHeadTracking(_ feature: UInt8) {
        let body: [UInt8] = [
            0x08, 0xA1, 0x02,
            0x42, 0x0B,
            0x08, feature,
            0x10, 0x02,
            0x1A, 0x05,
            0x01, 0x40, 0x9C, 0x00, 0x00,
        ]
        var frame: [UInt8] = [0x04, 0x00, 0x04, 0x00, 0x17, 0x00,
                              0x00, 0x00, 0x10, 0x00]
        frame.append(UInt8(body.count & 0xFF))
        frame.append(UInt8((body.count >> 8) & 0xFF))
        frame.append(contentsOf: body)
        write(frame)
    }

    func stopHeadTracking() {
        write([0x04, 0x00, 0x04, 0x00, 0x17, 0x00, 0x00, 0x00, 0x10, 0x00,
               0x11, 0x00, 0x08, 0x7E, 0x10, 0x02, 0x42, 0x0B, 0x08, 0x4E,
               0x10, 0x02, 0x1A, 0x05, 0x01, 0x00, 0x00, 0x00, 0x00])
    }

    func startStdinLoop() {
        DispatchQueue.global(qos: .utility).async {
            while let line = readLine(strippingNewline: true) {
                let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmed.isEmpty { continue }
                guard let data = trimmed.data(using: .utf8),
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let cmd = obj["cmd"] as? String else {
                    continue
                }
                switch cmd {
                case "set_noise_mode":
                    let mode = UInt8((obj["mode"] as? Int) ?? 2)
                    self.setNoiseMode(mode)
                case "start_head_tracking":
                    let feature = UInt8((obj["feature"] as? Int) ?? 14)
                    self.startHeadTracking(feature)
                case "stop_head_tracking":
                    self.stopHeadTracking()
                case "quit":
                    self.status("disconnected", "收到退出指令")
                    exit(0)
                default:
                    self.status("log", "未知命令：\(cmd)")
                }
            }
        }
    }
}

// MARK: - 入口

var address: String? = nil
var allowSystem = false
var args = CommandLine.arguments.dropFirst().makeIterator()
while let arg = args.next() {
    if arg == "--address", let value = args.next() {
        address = value
    } else if arg == "--allow-system" {
        allowSystem = true
    }
}

let bridge = Bridge()
bridge.status("log", "aap-bridge 启动，目标 PSM 0x1001")
bridge.connect(address, allowSystem: allowSystem)
bridge.startStdinLoop()
RunLoop.main.run()
