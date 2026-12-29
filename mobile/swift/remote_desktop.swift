import Foundation
import SwiftUI
import AVFoundation
import CoreMedia
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Registers Tandem Remote Desktop Swift views and `rd.*` Vein host bridge answers.
@MainActor func registerRemoteDesktopParts() {
    Vein.view("tandem_rd_surface") { text, say in
        TandemRdSurfaceRepresentable(config: text, say: say)
    }
    Vein.answer("rd.open") { text in
        TandemRemoteDesktopHost.shared.open(payload: text)
    }
    Vein.answer("rd.close") { text in
        TandemRemoteDesktopHost.shared.close(owner: text)
    }
    Vein.answer("rd.resize") { text in
        TandemRemoteDesktopHost.shared.resize(payload: text)
    }
    Vein.answer("rd.cursor_mode") { text in
        TandemRemoteDesktopHost.shared.setCursorMode(payload: text)
    }
    Vein.answer("rd.input") { text in
        TandemRemoteDesktopHost.shared.sendInput(payload: text)
    }
    Vein.answer("rd.keyframe") { text in
        TandemRemoteDesktopHost.shared.forceKeyframe(owner: text)
    }
    Vein.answer("rd.wake") { text in
        TandemRemoteDesktopHost.shared.wake(owner: text)
    }
    Vein.answer("rd.clipboard") { text in
        TandemRemoteDesktopHost.shared.clipboard(payload: text)
    }
}

// MARK: - Tandem screen-v1 Adaptive Viewport & Wire Codec (parity with Blood & Android)

struct TandemRdViewport: Equatable {
    let width: UInt32
    let height: UInt32
    let scale: UInt32
    let pixelsW: UInt32
    let pixelsH: UInt32
}

enum TandemRdWire {
    private static func clampEven(_ n: UInt32, _ lo: UInt32, _ hi: UInt32) -> UInt32 {
        if n < lo { return lo }
        if n > hi { return hi }
        return n - (n % 2)
    }

    /// Mirrors `transport.viewport` and `rd_recommended_viewport` across Desktop (0), Tablet (1), Phone (2).
    static func recommendedViewport(device: UInt8, width: UInt32, height: UInt32, scaleX100: UInt32, quality: UInt8) -> TandemRdViewport {
        var w = clampEven(width, 1024, 3840)
        var h = clampEven(height, 640, 2160)
        var bw: UInt32 = (quality == 2) ? 1920 : ((quality == 1 && device == 0) ? 3840 : 2560)
        var bh: UInt32 = (quality == 2) ? 1080 : ((quality == 1 && device == 0) ? 2160 : (device == 1 ? 1600 : 1440))
        if device == 1 {
            w = clampEven(width, 1024, 2048)
            h = clampEven(height, 768, 1536)
        } else if device == 2 {
            let x = clampEven(width, 2, 16384)
            let y = clampEven(height, 2, 16384)
            if x >= y {
                w = clampEven((720 * x + y / 2) / y, 1080, 1280)
                h = 720
            } else {
                w = 800
                h = clampEven((800 * y + x / 2) / x, 1080, 1280)
                bw = (quality == 2) ? 1080 : 1600
                bh = (quality == 2) ? 1920 : 2560
            }
        }
        let factor: UInt32 = (scaleX100 >= 150 && (device != 0 || (w <= 2560 && h <= 1440))) ? 2 : 1
        var pw = w * factor
        var ph = h * factor
        if pw > bw {
            ph = clampEven(ph * bw / pw, 2, bh * 4)
            pw = bw
        }
        if ph > bh {
            pw = clampEven(pw * bh / ph, 2, bw)
            ph = bh
        }
        return TandemRdViewport(width: w, height: h, scale: factor, pixelsW: pw, pixelsH: ph)
    }

    private static func appendU32LE(_ data: inout Data, _ v: UInt32) {
        var le = v.littleEndian
        withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
    }

    static func encodeResize(device: UInt8, scale: UInt8, quality: UInt8, width: UInt32, height: UInt32) -> Data {
        var d = Data(capacity: 12)
        d.append(10)
        d.append(min(device, 2))
        d.append(max(1, min(scale, 4)))
        d.append(min(quality, 2))
        appendU32LE(&d, max(1, width))
        appendU32LE(&d, max(1, height))
        return d
    }

    static func encodePointer(action: UInt8, button: UInt8, mods: UInt8, nx: UInt32, ny: UInt32) -> Data {
        var d = Data(capacity: 12)
        d.append(11)
        d.append(min(action, 2))
        d.append(min(button, 2))
        d.append(mods & 31)
        appendU32LE(&d, min(nx, 65535))
        appendU32LE(&d, min(ny, 65535))
        return d
    }

    static func encodeScroll(mods: UInt8, dx: Int32, dy: Int32, nx: UInt32, ny: UInt32) -> Data {
        var d = Data(capacity: 12)
        d.append(13)
        d.append(mods & 31)
        d.append(UInt8(bitPattern: Int8(max(-127, min(127, dx)))))
        d.append(UInt8(bitPattern: Int8(max(-127, min(127, dy)))))
        appendU32LE(&d, min(nx, 65535))
        appendU32LE(&d, min(ny, 65535))
        return d
    }

    static func encodeCursorMode(localCursor: Bool) -> Data {
        Data([23, localCursor ? 1 : 0])
    }
}

// MARK: - Host Session Coordinator

@MainActor
final class TandemRemoteDesktopHost {
    static let shared = TandemRemoteDesktopHost()

    private var activeOwner: String = ""
    private var activeHost: String = ""
    private var cursorMode: UInt8 = 1 // 1 = local (Trackpad default), 0 = host
    private var lastWirePacket: Data = Data()
    private var sentCount: UInt64 = 0

    func open(payload: String) -> String {
        let cols = payload.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
        activeOwner = cols.first ?? "rd-local"
        activeHost = cols.count > 1 ? cols[1] : "macbook.tandem"
        let dev = UInt8(cols.count > 2 ? (UInt8(cols[2]) ?? 2) : 2)
        let w = UInt32(cols.count > 3 ? (UInt32(cols[3]) ?? 800) : 800)
        let h = UInt32(cols.count > 4 ? (UInt32(cols[4]) ?? 1280) : 1280)
        let scale = UInt8(cols.count > 5 ? (UInt8(cols[5]) ?? 2) : 2)
        let quality = UInt8(cols.count > 6 ? (UInt8(cols[6]) ?? 0) : 0)
        cursorMode = UInt8(cols.count > 7 ? (UInt8(cols[7]) ?? 1) : 1)

        lastWirePacket = TandemRdWire.encodeResize(device: dev, scale: scale, quality: quality, width: w, height: h)
        sentCount += 1
        Vein.tell("rd.event", "state\tlive")
        return "ok:\(activeOwner)"
    }

    func close(owner: String) -> String {
        if owner == activeOwner || owner.isEmpty {
            lastWirePacket = Data([15]) // release all pressed keys/buttons
            activeOwner = ""
            activeHost = ""
        }
        return "ok"
    }

    func resize(payload: String) -> String {
        let cols = payload.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
        guard cols.count >= 6 else { return "ignored" }
        let dev = UInt8(cols[1]) ?? 2
        let w = UInt32(cols[2]) ?? 800
        let h = UInt32(cols[3]) ?? 1280
        let scale = UInt8(cols[4]) ?? 2
        let quality = UInt8(cols[5]) ?? 0
        lastWirePacket = TandemRdWire.encodeResize(device: dev, scale: scale, quality: quality, width: w, height: h)
        sentCount += 1
        return "ok:\(w)x\(h)"
    }

    func setCursorMode(payload: String) -> String {
        let cols = payload.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
        let mode = UInt8(cols.count > 1 ? (UInt8(cols[1]) ?? 0) : 0)
        cursorMode = mode != 0 ? 1 : 0
        lastWirePacket = TandemRdWire.encodeCursorMode(localCursor: cursorMode == 1)
        sentCount += 1
        return "ok:\(cursorMode)"
    }

    func sendInput(payload: String) -> String {
        let cols = payload.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
        guard cols.count >= 2 else { return "ignored" }
        let action = cols[1]
        switch action {
        case "move" where cols.count >= 4:
            lastWirePacket = TandemRdWire.encodePointer(action: 0, button: 0, mods: 0, nx: UInt32(cols[2]) ?? 0, ny: UInt32(cols[3]) ?? 0)
        case "down" where cols.count >= 5:
            lastWirePacket = TandemRdWire.encodePointer(action: 1, button: UInt8(cols[4]) ?? 0, mods: 0, nx: UInt32(cols[2]) ?? 0, ny: UInt32(cols[3]) ?? 0)
        case "up" where cols.count >= 5:
            lastWirePacket = TandemRdWire.encodePointer(action: 2, button: UInt8(cols[4]) ?? 0, mods: 0, nx: UInt32(cols[2]) ?? 0, ny: UInt32(cols[3]) ?? 0)
        case "click" where cols.count >= 4:
            let nx = UInt32(cols[2]) ?? 0
            let ny = UInt32(cols[3]) ?? 0
            lastWirePacket = TandemRdWire.encodePointer(action: 2, button: 0, mods: 0, nx: nx, ny: ny)
        case "right" where cols.count >= 4:
            let nx = UInt32(cols[2]) ?? 0
            let ny = UInt32(cols[3]) ?? 0
            lastWirePacket = TandemRdWire.encodePointer(action: 2, button: 2, mods: 0, nx: nx, ny: ny)
        case "scroll" where cols.count >= 6:
            lastWirePacket = TandemRdWire.encodeScroll(mods: 0, dx: Int32(cols[2]) ?? 0, dy: Int32(cols[3]) ?? 0, nx: UInt32(cols[4]) ?? 0, ny: UInt32(cols[5]) ?? 0)
        case "release":
            lastWirePacket = Data([15])
        case "zoomed" where cols.count >= 3:
            lastWirePacket = Data([18, cols[2] == "1" ? 1 : 0])
        default:
            break
        }
        sentCount += 1
        return "ok"
    }

    func forceKeyframe(owner: String) -> String {
        lastWirePacket = Data([17])
        sentCount += 1
        return "ok"
    }

    func wake(owner: String) -> String {
        lastWirePacket = Data([19])
        sentCount += 1
        return "ok"
    }

    func clipboard(payload: String) -> String {
        let cols = payload.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
        let action = cols.count > 1 ? cols[1] : "copy"
        if action == "paste" {
            #if os(iOS)
            let text = UIPasteboard.general.string ?? ""
            #elseif os(macOS)
            let text = NSPasteboard.general.string(forType: .string) ?? ""
            #else
            let text = ""
            #endif
            return "ok:paste:\(text.utf8.count)"
        }
        return "ok:copy"
    }
}

// MARK: - Native Zero-Copy AVSampleBufferDisplayLayer + Multi-Touch Surface

#if os(iOS)
private final class TandemRdNativeSurfaceView: UIView {
    let displayLayer = AVSampleBufferDisplayLayer()
    var onTwoFingerEvent: (String) -> Void = { _ in }
    private var twoFingerActive = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isMultipleTouchEnabled = true
        displayLayer.videoGravity = .resizeAspect
        layer.addSublayer(displayLayer)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        displayLayer.frame = bounds
    }

    private func twoFingerMetrics(_ event: UIEvent?) -> (CGPoint, CGFloat)? {
        guard let all = event?.touches(for: self) else { return nil }
        let active = all.filter { $0.phase == .began || $0.phase == .moved || $0.phase == .stationary }
        guard active.count >= 2 else { return nil }
        let pts = Array(active.prefix(2)).map { $0.location(in: self) }
        let mid = CGPoint(x: (pts[0].x + pts[1].x) * 0.5, y: (pts[0].y + pts[1].y) * 0.5)
        let dist = max(1.0, hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y))
        return (mid, dist)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let (mid, dist) = twoFingerMetrics(event), !twoFingerActive {
            twoFingerActive = true
            onTwoFingerEvent("two_down\t\(mid.x)\t\(mid.y)\t\(dist)")
        }
        super.touchesBegan(touches, with: event)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        if twoFingerActive, let (mid, dist) = twoFingerMetrics(event) {
            onTwoFingerEvent("two_move\t\(mid.x)\t\(mid.y)\t\(dist)")
        }
        super.touchesMoved(touches, with: event)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        if twoFingerActive, twoFingerMetrics(event) == nil {
            twoFingerActive = false
            onTwoFingerEvent("two_up\t0")
        }
        super.touchesEnded(touches, with: event)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        if twoFingerActive {
            twoFingerActive = false
            onTwoFingerEvent("two_up\t1")
        }
        super.touchesCancelled(touches, with: event)
    }
}

private struct TandemRdSurfaceRepresentable: UIViewRepresentable {
    let config: String
    let say: (String) -> Void

    func makeUIView(context: Context) -> TandemRdNativeSurfaceView {
        let view = TandemRdNativeSurfaceView(frame: .zero)
        view.onTwoFingerEvent = say
        return view
    }

    func updateUIView(_ uiView: TandemRdNativeSurfaceView, context: Context) {
        uiView.onTwoFingerEvent = say
    }
}
#elseif os(macOS)
private final class TandemRdNativeSurfaceView: NSView {
    let displayLayer = AVSampleBufferDisplayLayer()

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        displayLayer.videoGravity = .resizeAspect
        layer?.addSublayer(displayLayer)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layout() {
        super.layout()
        displayLayer.frame = bounds
    }
}

private struct TandemRdSurfaceRepresentable: NSViewRepresentable {
    let config: String
    let say: (String) -> Void

    func makeNSView(context: Context) -> TandemRdNativeSurfaceView {
        TandemRdNativeSurfaceView(frame: .zero)
    }

    func updateNSView(_ nsView: TandemRdNativeSurfaceView, context: Context) {}
}
#endif
