import Foundation
import SwiftUI
import AVFoundation
import CoreMedia
import VideoToolbox
import ImageIO
import Darwin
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

    static func appendU32LE(_ data: inout Data, _ v: UInt32) {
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

@_silgen_name("td_connect")
private func rdConnect(_ config: UnsafePointer<CChar>, _ card: UnsafePointer<CChar>, _ port: Int32, _ expires: Int64) -> Int32
@_silgen_name("td_refresh")
private func rdRefresh(_ config: UnsafePointer<CChar>?, _ expires: Int64)

@MainActor func configureDesktop(_ config: String, expires: Int64) {
    TandemRemoteDesktopHost.shared.configure(config, expires: expires)
}

private enum RdFailure: String, Error {
    case disconnected, protocolError, decode, timeout, unavailable
}

private enum RdFrame: @unchecked Sendable {
    case jpeg(CGImage)
    case h264(CMSampleBuffer)

    var description: String {
        switch self {
        case .jpeg(let image): return "video\t\(image.width)\t\(image.height)\tjpeg"
        case .h264(let sample):
            let size = CMVideoFormatDescriptionGetDimensions(CMSampleBufferGetFormatDescription(sample)!)
            return "video\t\(size.width)\t\(size.height)\th264"
        }
    }
}

// Confined to the socket reader. Decode synchronously so a slow display cannot
// queue an unbounded number of pixel buffers or lose reference frames.
private final class RdDecoder {
    private var session: VTDecompressionSession?
    private var format: CMVideoFormatDescription?
    private var sequence: UInt32 = 0
    private var waiting = false

    deinit { if let session { VTDecompressionSessionInvalidate(session) } }

    func decode(_ b: Data, requestKey: () -> Void) throws -> RdFrame? {
        if b.first == 1 {
            guard (5...524289).contains(b.count), b[1] == 255, b[2] == 216,
                  let source = CGImageSourceCreateWithData(b.dropFirst() as CFData, nil),
                  CGImageSourceGetStatus(source) == .statusComplete,
                  let meta = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                  let w = meta[kCGImagePropertyPixelWidth] as? Int, (1...4096).contains(w),
                  let h = meta[kCGImagePropertyPixelHeight] as? Int, (1...4096).contains(h),
                  let image = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
            else { throw RdFailure.decode }
            return .jpeg(image)
        }
        guard b.count >= 22, b.starts(with: [2,84,82,1,1]), b[5] < 8,
              b[17...].starts(with: [0,0,0,1]) else { throw RdFailure.protocolError }
        let w = Int32(b[7]) * 256 + Int32(b[8]), h = Int32(b[9]) * 256 + Int32(b[10])
        guard (1...4096).contains(w), (1...4096).contains(h) else { throw RdFailure.protocolError }
        let seq = b[11...14].reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
        guard seq > sequence else { return nil }
        if b[5] & 1 == 0 && (waiting || sequence == 0 || seq != sequence + 1) {
            if !waiting { waiting = true; requestKey() }
            return nil
        }
        sequence = seq
        waiting = false

        var sps: Data?, pps: Data?, avcc = Data()
        try b.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            var start = 21
            while start < raw.count {
                var end = start
                while end + 2 < raw.count && !(raw[end] == 0 && raw[end+1] == 0 && raw[end+2] == 1) { end += 1 }
                let next = end + 3
                if end + 2 >= raw.count { end = raw.count }
                else if end > start && raw[end-1] == 0 { end -= 1 }
                guard end > start else { throw RdFailure.protocolError }
                switch raw[start] & 31 {
                case 7: sps = b.subdata(in: start..<end)
                case 8: pps = b.subdata(in: start..<end)
                default:
                    withUnsafeBytes(of: UInt32(end-start).bigEndian) { avcc.append(contentsOf: $0) }
                    avcc.append(contentsOf: raw[start..<end])
                }
                start = next
            }
        }
        if let sps, let pps { try configure(sps, pps, w, h) }
        guard let session, let format, !avcc.isEmpty else { throw RdFailure.decode }
        var block: CMBlockBuffer?, sample: CMSampleBuffer?, size = avcc.count
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()), decodeTimeStamp: .invalid)
        guard CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: size, blockAllocator: nil, customBlockSource: nil, offsetToData: 0, dataLength: size, flags: 0, blockBufferOut: &block) == noErr,
              let block, avcc.withUnsafeBytes({ CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: size) }) == noErr,
              CMSampleBufferCreateReady(allocator: nil, dataBuffer: block, formatDescription: format, sampleCount: 1, sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &sample) == noErr,
              let sample else { throw RdFailure.decode }
        final class Output: @unchecked Sendable { var image: CVImageBuffer? }
        let output = Output()
        let result = VTDecompressionSessionDecodeFrame(session, sampleBuffer: sample, flags: [], infoFlagsOut: nil) { status, _, image, _, _ in
            if status == noErr { output.image = image }
        }
        var desc: CMVideoFormatDescription?, decoded: CMSampleBuffer?
        guard result == noErr, let image = output.image,
              CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: image, formatDescriptionOut: &desc) == noErr, let desc,
              CMSampleBufferCreateReadyWithImageBuffer(allocator: nil, imageBuffer: image, formatDescription: desc, sampleTiming: &timing, sampleBufferOut: &decoded) == noErr,
              let decoded else { throw RdFailure.decode }
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(decoded, createIfNecessary: true) {
            let dict = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
            CFDictionarySetValue(dict, Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
                                 Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
        }
        return .h264(decoded)
    }

    private func configure(_ sps: Data, _ pps: Data, _ w: Int32, _ h: Int32) throws {
        var desc: CMVideoFormatDescription?
        let status = sps.withUnsafeBytes { a in pps.withUnsafeBytes { b in
            CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator: nil, parameterSetCount: 2,
                parameterSetPointers: [a.bindMemory(to: UInt8.self).baseAddress!, b.bindMemory(to: UInt8.self).baseAddress!],
                parameterSetSizes: [a.count,b.count], nalUnitHeaderLength: 4, formatDescriptionOut: &desc)
        }}
        guard status == noErr, let desc else { throw RdFailure.decode }
        let dimensions = CMVideoFormatDescriptionGetDimensions(desc)
        guard dimensions.width == w, dimensions.height == h else { throw RdFailure.decode }
        if let format, CMFormatDescriptionEqual(format, otherFormatDescription: desc) { return }
        if let session { VTDecompressionSessionInvalidate(session) }
        format = desc
        guard VTDecompressionSessionCreate(allocator: nil, formatDescription: desc, decoderSpecification: nil,
            imageBufferAttributes: [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary,
            outputCallback: nil, decompressionSessionOut: &session) == noErr else { throw RdFailure.decode }
    }
}

private final class RdConnection: @unchecked Sendable {
    let owner: String
    private let fd: Int32
    private let writer = DispatchQueue(label: "tandem.rd.write")

    init(owner: String, fd: Int32) throws {
        self.owner = owner
        self.fd = fd
        var yes: Int32 = 1, timeout = timeval(tv_sec: 2, tv_usec: 0)
        guard setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout.size(ofValue: yes))) == 0,
              setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout.size(ofValue: timeout))) == 0
        else { throw RdFailure.unavailable }
    }

    // The reader and queued writes retain this object until shutdown wakes recv.
    deinit { Darwin.close(fd) }

    func send(_ packet: Data, closing: Bool = false) {
        writer.async { [self] in
            var bytes = Data()
            TandemRdWire.appendU32LE(&bytes, UInt32(packet.count))
            bytes.append(packet)
            bytes.withUnsafeBytes { raw in
                var offset = 0
                while offset < raw.count {
                    let n = Darwin.send(fd, raw.baseAddress! + offset, raw.count - offset, 0)
                    if n < 0 && errno == EINTR { continue }
                    guard n > 0 else { shutdown(fd, SHUT_RDWR); return }
                    offset += n
                }
            }
            if closing { shutdown(fd, SHUT_RDWR) }
        }
    }

    private func read(_ size: Int) throws -> Data {
        var bytes = Data(count: size)
        try bytes.withUnsafeMutableBytes { raw in
            var offset = 0
            while offset < size {
                let n = recv(fd, raw.baseAddress! + offset, size - offset, 0)
                if n < 0 && errno == EINTR { continue }
                guard n > 0 else { throw RdFailure.disconnected }
                offset += n
            }
        }
        return bytes
    }

    func start() {
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            let decoder = RdDecoder()
            do {
                while true {
                    try autoreleasepool {
                        let length = try read(4).reversed().reduce(0) { ($0 << 8) | Int($1) }
                        guard (1...1048577).contains(length) else { throw RdFailure.protocolError }
                        let packet = try read(length)
                        if packet[0] == 21 {
                            DispatchQueue.main.sync { TandemRemoteDesktopHost.shared.receiveBoard(self, packet) }
                        } else if let frame = try decoder.decode(packet, requestKey: { send(Data([17])) }) {
                            DispatchQueue.main.sync { TandemRemoteDesktopHost.shared.present(self, frame) }
                            if case .jpeg = frame { send(Data([16])) }
                        }
                    }
                }
            } catch {
                let reason = error as? RdFailure ?? .disconnected
                DispatchQueue.main.async { TandemRemoteDesktopHost.shared.fail(self, reason) }
            }
        }
    }
}

@MainActor final class TandemRemoteDesktopHost {
    static let shared = TandemRemoteDesktopHost()
    private var config = ""
    private var expires: Int64 = 0
    private var current: RdConnection?
    private weak var layer: AVSampleBufferDisplayLayer?
    private var surfaceOwner = ""
    private var latest: RdFrame?
    private var serial: UInt32 = 0
    private var boardDeadline: TimeInterval = 0
    private var revision = 0
    private var incoming = Data()
    private var boardHeader = Data()

    func configure(_ value: String, expires: Int64) {
        self.expires = expires
        if value.isEmpty || value.utf8.contains(0) || expires <= Int64(Date().timeIntervalSince1970) {
            config = ""
            rdRefresh(nil, 0)
            if let current { fail(current, .unavailable) }
        } else {
            config = value
            value.withCString { rdRefresh($0, expires) }
        }
    }

    private func event(_ owner: String, _ body: String) {
        Vein.tell("rd.event", "\(owner)\t\(body)")
    }

    private func resizePacket(_ args: ArraySlice<String>) -> Data? {
        let c = Array(args)
        guard c.count == 5, let dev = UInt8(c[0]), let w = UInt32(c[1]), let h = UInt32(c[2]),
              let scale = UInt8(c[3]), let quality = UInt8(c[4]) else { return nil }
        return TandemRdWire.encodeResize(device: dev, scale: scale, quality: quality, width: w, height: h)
    }

    func open(payload: String) -> String {
        let c = payload.components(separatedBy: "\t")
        let owner = c[0]
        guard !owner.isEmpty else { return "ignored" }
        if let current { _ = close(owner: current.owner) }
        guard c.count == 9, let resize = resizePacket(c[2...6]), !c[8].isEmpty, !c[8].utf8.contains(0),
              !config.isEmpty, expires > Int64(Date().timeIntervalSince1970) else {
            event(owner, "state\tclosed\tunavailable")
            return "error"
        }
        let fd = config.withCString { cfg in c[8].withCString { rdConnect(cfg, $0, 0, expires) } }
        guard fd >= 0, let connection = try? RdConnection(owner: owner, fd: fd) else {
            event(owner, "state\tclosed\tunavailable")
            return "error"
        }
        current = connection
        connection.send(resize)
        connection.send(TandemRdWire.encodeCursorMode(localCursor: c[7] == "1"))
        connection.start()
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak connection] in
            if let connection, self.latest == nil { self.fail(connection, .timeout) }
        }
        return "ok:\(owner)"
    }

    fileprivate func fail(_ connection: RdConnection, _ reason: RdFailure) {
        guard current === connection else { return }
        _ = close(owner: connection.owner)
        event(connection.owner, "state\tclosed\t\(reason.rawValue)")
    }

    func close(owner: String) -> String {
        let parts = owner.split(separator: "\t", maxSplits: 1, omittingEmptySubsequences: false)
        let id = parts.isEmpty ? owner : String(parts[0])
        guard let current, current.owner == id else { return "ignored" }
        self.current = nil
        let packet: Data
        if parts.count == 2 && (parts[1] == "0" || parts[1] == "1") {
            packet = Data([27, parts[1] == "1" ? 1 : 0])
        } else {
            packet = Data([15])
        }
        current.send(packet, closing: true)
        latest = nil
        clearLayer()
        incoming = Data()
        boardDeadline = 0
        return "ok"
    }

    private func clearLayer() {
        layer?.sampleBufferRenderer.flush(removingDisplayedImage: true)
        jpegLayer.removeFromSuperlayer()
        jpegLayer.contents = nil
    }

    func attach(_ display: AVSampleBufferDisplayLayer, _ config: String) {
        let owner = String(config.prefix { $0 != "\t" })
        guard display !== layer || surfaceOwner != owner else { return }
        clearLayer()
        layer = display
        surfaceOwner = owner
        if let latest, current?.owner == owner { show(latest) }
    }

    fileprivate func present(_ connection: RdConnection, _ frame: RdFrame) {
        guard current === connection else { return }
        let changed = latest?.description != frame.description
        latest = frame
        if surfaceOwner == connection.owner {
            if changed { clearLayer() }
            show(frame)
        }
        if changed { event(connection.owner, frame.description) }
    }

    private let jpegLayer = CALayer()

    private func show(_ frame: RdFrame) {
        guard let layer else { return }
        switch frame {
        case .jpeg(let image):
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            if jpegLayer.superlayer !== layer {
                jpegLayer.contentsGravity = .resizeAspect
                jpegLayer.frame = layer.bounds
                layer.addSublayer(jpegLayer)
            }
            jpegLayer.contents = image
            CATransaction.commit()
        case .h264(let sample):
            let renderer = layer.sampleBufferRenderer
            if renderer.status == .failed { renderer.flush() }
            if renderer.isReadyForMoreMediaData { renderer.enqueue(sample) }
        }
    }

    func layout(_ display: AVSampleBufferDisplayLayer) {
        if jpegLayer.superlayer === display { jpegLayer.frame = display.bounds }
    }

    private func send(_ owner: String, _ packet: Data) -> String {
        guard let current, current.owner == owner else { return "ignored" }
        current.send(packet)
        return "ok"
    }

    func resize(payload: String) -> String {
        let c = payload.components(separatedBy: "\t")
        guard let packet = resizePacket(c.dropFirst()) else { return "ignored" }
        return send(c[0], packet)
    }

    func setCursorMode(payload: String) -> String {
        let c = payload.components(separatedBy: "\t")
        guard c.count == 2 else { return "ignored" }
        return send(c[0], TandemRdWire.encodeCursorMode(localCursor: c[1] == "1"))
    }

    func forceKeyframe(owner: String) -> String { send(owner, Data([17])) }
    func wake(owner: String) -> String { send(owner, Data([19])) }

    func sendInput(payload: String) -> String {
        let parts = payload.split(separator: "\t", maxSplits: 2, omittingEmptySubsequences: false)
        guard parts.count >= 2, let current, parts[0] == current.owner else { return "ignored" }
        let value = parts.count == 3 ? String(parts[2]) : ""
        let args = value.components(separatedBy: "\t")
        switch parts[1] {
        case "move", "down", "up", "click", "right":
            guard args.count >= 2, let x = UInt32(args[0]), let y = UInt32(args[1]) else { return "ignored" }
            let button: UInt8 = parts[1] == "right" ? 2 : (args.count > 2 ? UInt8(args[2]) ?? 0 : 0)
            func pointer(_ action: UInt8) {
                current.send(TandemRdWire.encodePointer(action: action, button: button, mods: 0, nx: x, ny: y))
            }
            switch parts[1] {
            case "move": pointer(0)
            case "down": pointer(1)
            case "up": pointer(2)
            default: pointer(1); pointer(2)
            }
        case "scroll":
            guard args.count == 4, let dx = Int32(args[0]), let dy = Int32(args[1]),
                  let x = UInt32(args[2]), let y = UInt32(args[3]) else { return "ignored" }
            current.send(TandemRdWire.encodeScroll(mods: 0, dx: dx, dy: dy, nx: x, ny: y))
        case "key":
            guard args.count == 2, let code = UInt8(args[0]), code < 128, let mods = UInt8(args[1]), mods < 32 else { return "ignored" }
            current.send(Data([12,1,code,mods,0]))
            current.send(Data([12,0,code,mods,0]))
        case "text":
            guard !value.isEmpty, value.utf8.count <= 65536 else { return "ignored" }
            var packet = Data([14]), units = 0
            for scalar in value.unicodeScalars {
                if units + scalar.utf16.count > 1024 {
                    current.send(packet)
                    packet = Data([14])
                    units = 0
                }
                packet.append(contentsOf: scalar.utf8)
                units += scalar.utf16.count
            }
            current.send(packet)
        case "release": current.send(Data([15]))
        case "zoomed": current.send(Data([18, value == "1" ? 1 : 0]))
        default: return "ignored"
        }
        return "ok"
    }

    func clipboard(payload: String) -> String {
        let c = payload.components(separatedBy: "\t")
        guard c.count == 3, let current, c[0] == current.owner else { return "ignored" }
        serial &+= 1
        incoming = Data()
        boardDeadline = 0
        #if os(iOS)
        let board = UIPasteboard.general
        #else
        let board = NSPasteboard.general
        #endif
        if c[1] == "copy" {
            revision = board.changeCount
            boardDeadline = ProcessInfo.processInfo.systemUptime + 10
            var request = Data([20,8,8])
            TandemRdWire.appendU32LE(&request, serial)
            current.send(request)
            current.send(Data([12,0,8,8,0]))
        } else if c[1] == "paste" {
            #if os(iOS)
            let png = board.data(forPasteboardType: "public.png"), text = board.string
            #else
            let png = board.data(forType: .png), text = board.string(forType: .string)
            #endif
            guard let bytes = png ?? text?.data(using: .utf8), !bytes.isEmpty,
                  bytes.count <= (png == nil ? 65536 : 8388608) else { return "ignored" }
            for offset in stride(from: 0, to: bytes.count, by: 49152) {
                var packet = Data([21, png == nil ? 0 : 1, 8])
                for n in [serial, UInt32(bytes.count), UInt32(offset)] { TandemRdWire.appendU32LE(&packet, n) }
                packet.append(bytes[offset..<min(offset + 49152, bytes.count)])
                current.send(packet)
            }
        } else { return "ignored" }
        return "ok"
    }

    fileprivate func receiveBoard(_ connection: RdConnection, _ b: Data) {
        guard current === connection, (16...49167).contains(b.count), b[1] <= 1, b[2] == 0,
              ProcessInfo.processInfo.systemUptime < boardDeadline else { return }
        func number(_ index: Int) -> Int { b[index..<index+4].reversed().reduce(0) { $0 << 8 | Int($1) } }
        let total = number(7), offset = number(11)
        guard number(3) == Int(serial), total <= (b[1] == 0 ? 65536 : 8388608), offset + b.count - 15 <= total else { return }
        if offset == 0 { incoming = Data(); boardHeader = b.prefix(11) }
        guard incoming.count == offset, boardHeader == b.prefix(11) else { return }
        incoming.append(b.dropFirst(15))
        guard incoming.count == total else { return }
        boardDeadline = 0
        defer { incoming = Data() }
        if b[1] == 1 {
            guard incoming.count >= 33, incoming.starts(with: [137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]) else { return }
            let w = incoming[16...19].reduce(0) { $0 << 8 | Int($1) }
            let h = incoming[20...23].reduce(0) { $0 << 8 | Int($1) }
            guard (1...16384).contains(w), (1...16384).contains(h), w*h <= 32000000 else { return }
        } else if String(data: incoming, encoding: .utf8) == nil { return }
        #if os(iOS)
        let board = UIPasteboard.general
        guard board.changeCount == revision else { return }
        board.setData(incoming, forPasteboardType: b[1] == 1 ? "public.png" : "public.utf8-plain-text")
        #else
        let board = NSPasteboard.general
        guard board.changeCount == revision else { return }
        board.clearContents()
        board.setData(incoming, forType: b[1] == 1 ? .png : .string)
        #endif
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
        TandemRemoteDesktopHost.shared.layout(displayLayer)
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
        TandemRemoteDesktopHost.shared.attach(view.displayLayer, config)
        return view
    }

    func updateUIView(_ uiView: TandemRdNativeSurfaceView, context: Context) {
        uiView.onTwoFingerEvent = say
        TandemRemoteDesktopHost.shared.attach(uiView.displayLayer, config)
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
        TandemRemoteDesktopHost.shared.layout(displayLayer)
    }
}

private struct TandemRdSurfaceRepresentable: NSViewRepresentable {
    let config: String
    let say: (String) -> Void

    func makeNSView(context: Context) -> TandemRdNativeSurfaceView {
        let view = TandemRdNativeSurfaceView(frame: .zero)
        TandemRemoteDesktopHost.shared.attach(view.displayLayer, config)
        return view
    }

    func updateNSView(_ nsView: TandemRdNativeSurfaceView, context: Context) {
        TandemRemoteDesktopHost.shared.attach(nsView.displayLayer, config)
    }
}
#endif
