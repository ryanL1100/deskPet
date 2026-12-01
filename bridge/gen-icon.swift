// 生成应用图标与菜单栏 template 图标（CoreGraphics，不依赖第三方库）
// 用法: swift gen-icon.swift <app-icon.png 1024x1024> <tray.png 44x44>
import AppKit

func savePNG(_ rep: NSBitmapImageRep, _ path: String) {
    guard let data = rep.representation(using: .png, properties: [:]) else {
        fatalError("PNG 编码失败")
    }
    try! data.write(to: URL(fileURLWithPath: path))
}

func makeAppIcon(size: CGFloat, path: String) {
    let px = Int(size)
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    )!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

    // 圆角底板 + 渐变
    let inset = size * 0.09
    let rect = NSRect(x: inset, y: inset, width: size - inset * 2, height: size - inset * 2)
    let bg = NSBezierPath(roundedRect: rect, xRadius: size * 0.22, yRadius: size * 0.22)
    let grad = NSGradient(colors: [
        NSColor(srgbRed: 0.62, green: 0.88, blue: 1.0, alpha: 1),
        NSColor(srgbRed: 0.14, green: 0.65, blue: 0.94, alpha: 1),
    ])!
    grad.draw(in: bg, angle: -70)

    // 耳朵
    for (dx, rot) in [(-0.20, -0.28), (0.20, 0.28)] {
        let ear = NSBezierPath(ovalIn: NSRect(
            x: size * (0.5 + dx) - size * 0.10,
            y: size * 0.62,
            width: size * 0.20,
            height: size * 0.26
        ))
        NSColor(srgbRed: 0.42, green: 0.78, blue: 0.99, alpha: 1).setFill()
        ear.fill()
        _ = rot
    }

    // 身体
    let bodyRect = NSRect(x: size * 0.17, y: size * 0.16, width: size * 0.66, height: size * 0.60)
    let body = NSBezierPath(roundedRect: bodyRect, xRadius: size * 0.30, yRadius: size * 0.30)
    let bodyGrad = NSGradient(colors: [
        NSColor(srgbRed: 0.75, green: 0.93, blue: 1.0, alpha: 1),
        NSColor(srgbRed: 0.30, green: 0.74, blue: 0.97, alpha: 1),
    ])!
    bodyGrad.draw(in: body, angle: -80)

    // 眼睛
    NSColor(srgbRed: 0.05, green: 0.19, blue: 0.25, alpha: 1).setFill()
    for dx in [-0.115, 0.115] {
        let eye = NSBezierPath(ovalIn: NSRect(
            x: size * (0.5 + dx) - size * 0.045,
            y: size * 0.44,
            width: size * 0.09,
            height: size * 0.105
        ))
        eye.fill()
    }
    // 高光
    NSColor.white.withAlphaComponent(0.95).setFill()
    for dx in [-0.115, 0.115] {
        let hi = NSBezierPath(ovalIn: NSRect(
            x: size * (0.5 + dx) - size * 0.018,
            y: size * 0.495,
            width: size * 0.034,
            height: size * 0.034
        ))
        hi.fill()
    }
    // 腮红
    NSColor(srgbRed: 1.0, green: 0.48, blue: 0.58, alpha: 0.45).setFill()
    for dx in [-0.20, 0.20] {
        let blush = NSBezierPath(ovalIn: NSRect(
            x: size * (0.5 + dx) - size * 0.05,
            y: size * 0.33,
            width: size * 0.10,
            height: size * 0.055
        ))
        blush.fill()
    }
    // 嘴
    let mouth = NSBezierPath()
    mouth.move(to: NSPoint(x: size * 0.455, y: size * 0.395))
    mouth.curve(
        to: NSPoint(x: size * 0.545, y: size * 0.395),
        controlPoint1: NSPoint(x: size * 0.48, y: size * 0.355),
        controlPoint2: NSPoint(x: size * 0.52, y: size * 0.355)
    )
    mouth.lineWidth = size * 0.014
    mouth.lineCapStyle = .round
    NSColor(srgbRed: 0.05, green: 0.19, blue: 0.25, alpha: 0.85).setStroke()
    mouth.stroke()

    NSGraphicsContext.restoreGraphicsState()
    savePNG(rep, path)
}

func makeTrayIcon(size: CGFloat, path: String) {
    let px = Int(size)
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    )!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

    NSColor.black.setStroke()
    NSColor.black.setFill()

    // 圆环轮廓
    let ring = NSBezierPath(ovalIn: NSRect(
        x: size * 0.12, y: size * 0.10, width: size * 0.76, height: size * 0.76
    ))
    ring.lineWidth = size * 0.085
    ring.stroke()

    // 两只眼睛
    for dx in [-0.16, 0.16] {
        let eye = NSBezierPath(ovalIn: NSRect(
            x: size * (0.5 + dx) - size * 0.055,
            y: size * 0.46,
            width: size * 0.11,
            height: size * 0.13
        ))
        eye.fill()
    }

    NSGraphicsContext.restoreGraphicsState()
    savePNG(rep, path)
}

let args = CommandLine.arguments
let appPath = args.count > 1 ? args[1] : "icons/source.png"
let trayPath = args.count > 2 ? args[2] : "icons/tray.png"
makeAppIcon(size: 1024, path: appPath)
makeTrayIcon(size: 44, path: trayPath)
print("generated: \(appPath), \(trayPath)")
