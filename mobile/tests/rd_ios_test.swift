import Foundation
import SwiftUI
import AVFoundation
import Darwin

@MainActor enum Vein {
    static var events: [String] = []
    static func view<V: View>(_ name: String, _ body: (String, @escaping (String) -> Void) -> V) {}
    static func answer(_ name: String, _ body: (String) -> String) {}
    static func tell(_ name: String, _ value: String) {
        precondition(name == "rd.event")
        events.append(value)
    }
}

private var peer: Int32 = -1
private var lease: Int64 = 0

@_cdecl("td_refresh") func refreshStub(_ config: UnsafePointer<CChar>?, _ expires: Int64) {
    lease = config == nil ? 0 : expires
}

@_cdecl("td_connect") func connectStub(_ config: UnsafePointer<CChar>, _ card: UnsafePointer<CChar>, _ port: Int32, _ expires: Int64) -> Int32 {
    precondition(String(cString: config) == "config" && String(cString: card) == "card" && port == 0 && expires == lease)
    var fds = [Int32](repeating: -1, count: 2)
    precondition(socketpair(AF_UNIX, SOCK_STREAM, 0, &fds) == 0)
    peer = fds[1]
    var timeout = timeval(tv_sec: 3, tv_usec: 0)
    precondition(setsockopt(peer, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size)) == 0)
    return fds[0]
}

private func readPacket() -> Data {
    func read(_ count: Int) -> Data {
        var bytes = Data(count: count)
        let n = bytes.withUnsafeMutableBytes { recv(peer, $0.baseAddress!, count, MSG_WAITALL) }
        precondition(n == count)
        return bytes
    }
    return read(read(4).reversed().reduce(0) { $0 << 8 | Int($1) })
}

private func push(_ packet: Data) {
    var data = Data()
    TandemRdWire.appendU32LE(&data, UInt32(packet.count))
    data.append(packet)
    for part in [data.prefix(2), data[2..<5], data.dropFirst(5)] {
        let n = part.withUnsafeBytes { Darwin.send(peer, $0.baseAddress!, $0.count, 0) }
        precondition(n == part.count)
    }
}

@main @MainActor struct DesktopTests {
    static func expect(_ event: String) async {
        for _ in 0..<500 where Vein.events.isEmpty { try! await Task.sleep(nanoseconds: 10_000_000) }
        precondition(Vein.events == [event], "Expected \(event), got \(Vein.events)")
        Vein.events.removeAll()
    }

    static func main() async {
        let host = TandemRemoteDesktopHost.shared
        let layer = AVSampleBufferDisplayLayer()
        layer.frame = CGRect(x: 0, y: 0, width: 64, height: 48)
        host.attach(layer, "rd-1\t0\ttrackpad\t800\t1280")
        let payload = "rd-1\thost\t2\t800\t1280\t2\t0\t1\tcard"
        precondition(host.open(payload: payload) == "error")
        await expect("rd-1\tstate\tclosed\tunavailable")
        configureDesktop("config", expires: Int64(Date().timeIntervalSince1970) + 60)
        func open() {
            precondition(host.open(payload: payload) == "ok:rd-1")
            precondition(readPacket() == Data([10,2,2,0,32,3,0,0,0,5,0,0]))
            precondition(readPacket() == Data([23,1]))
            precondition(Vein.events.isEmpty)
        }
        open()
        // 64x48 solid red IDR with SPS/PPS and both Annex B start code lengths.
        let idr = Data(base64Encoded: "AAAAAWdkAAqssgj2AiAAAAMAIAAABlHiRMkAAAABaOvDyyLAAAABZYiEBL/+6Mn8yysv49Q3s0Yps0mnHMI9HSP+uQdmS8ghwWLB")!
        var frame = Data([2,84,82,1,1,0,0,0,64,0,48,0,0,0,1,0,0]) + idr
        push(frame)
        precondition(readPacket() == Data([17]) && Vein.events.isEmpty)
        frame[5] = 3
        push(frame)
        await expect("rd-1\tvideo\t64\t48\th264")
        for _ in 0..<100 where !layer.isReadyForDisplay {
            CATransaction.flush()
            try! await Task.sleep(nanoseconds: 10_000_000)
        }
        precondition(layer.isReadyForDisplay && layer.sampleBufferRenderer.status == .rendering)
        frame[5] = 0
        frame[14] = 3
        push(frame)
        precondition(readPacket() == Data([17]))
        precondition(host.close(owner: "stale") == "ignored")
        precondition(host.sendInput(payload: "stale\trelease") == "ignored")
        precondition(host.sendInput(payload: "rd-1\tright\t256\t65535") == "ok")
        for action: UInt8 in [1,2] { precondition(readPacket() == Data([11,action,2,0,0,1,0,0,255,255,0,0])) }
        _ = host.sendInput(payload: "rd-1\tkey\t36\t8")
        for down: UInt8 in [1,0] { precondition(readPacket() == Data([12,down,36,8,0])) }
        let text = String(repeating: "a", count: 1023)
        _ = host.sendInput(payload: "rd-1\ttext\t\(text)🙂\t\n")
        precondition(readPacket() == Data([14]) + Data(text.utf8))
        precondition(readPacket() == Data([14]) + Data("🙂\t\n".utf8))
        let jpeg = Data(base64Encoded: "/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAE0AAQEAAAAAAAAAAAAAAAAAAAAHAQEBAQAAAAAAAAAAAAAAAAAABQcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAwAEADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCOAN/SgAAAAAAAAAAAAAAAAAAAAAH/2Q==")!
        push(Data([1]) + jpeg)
        await expect("rd-1\tvideo\t64\t48\tjpeg")
        precondition(readPacket() == Data([16]))
        precondition(layer.sublayers?.last?.contents != nil)
        _ = host.close(owner: "rd-1")
        precondition(readPacket() == Data([15]))
        Darwin.close(peer)
        for lockChoice: UInt8 in [0, 1] {
            open()
            _ = host.close(owner: "rd-1\t\(lockChoice)")
            precondition(readPacket() == Data([27, lockChoice]))
            Darwin.close(peer)
        }
        open()
        push(Data([1,255,216,0,0]))
        await expect("rd-1\tstate\tclosed\tdecode")
        Darwin.close(peer)
        open()
        Darwin.close(peer)
        await expect("rd-1\tstate\tclosed\tdisconnected")
        open()
        var oversized = UInt32(1048578).littleEndian
        precondition(Darwin.send(peer, &oversized, 4, 0) == 4)
        await expect("rd-1\tstate\tclosed\tprotocolError")
        Darwin.close(peer)
        open()
        configureDesktop("", expires: 0)
        precondition(lease == 0)
        await expect("rd-1\tstate\tclosed\tunavailable")
        Darwin.close(peer)
        print("PASS rd_ios: socket framing, H264, JPEG, input, session isolation and teardown")
    }
}
