import Foundation
import CTandem

/// Embedded Tandem SDK Swift Wrapper (macOS / iOS).
/// Uses ordinary application networking only — zero NetworkExtension, PacketTunnel, or VPN entitlements.
public enum TandemSDKError: Error, Equatable {
    case unsupported(String)
    case status(Int32, String)
    case trap(Int32, String)
}

public final class TandemSDK {
    public static let expectedAbiMajor: UInt32 = UInt32(TANDEM_ABI_MAJOR)
    public static let requiredCapabilities: UInt64 = UInt64(TANDEM_CAP_BASE)
    public static let adaptiveRouting: UInt64 = UInt64(TANDEM_CAP_ADAPTIVE_ROUTING)
    public static let relaySet: UInt64 = UInt64(TANDEM_CAP_RELAY_SET)
    public static let relayChain: UInt64 = UInt64(TANDEM_CAP_RELAY_CHAIN)
    public static var capabilities: UInt64 { tandem_capabilities() }

    public static func initializeThread() throws {
        let rc = tandem_rt_thread_enter()
        try checkTrap("tandem_rt_thread_enter")
        if rc != 0 {
            throw TandemSDKError.status(rc, "tandem_rt_thread_enter failed")
        }
        let major = tandem_abi_major()
        let caps = tandem_capabilities()
        if major != expectedAbiMajor {
            throw TandemSDKError.unsupported("ABI major mismatch: expected \(expectedAbiMajor), got \(major)")
        }
        if (caps & requiredCapabilities) != requiredCapabilities {
            throw TandemSDKError.unsupported("Missing required Tandem SDK capabilities")
        }
    }

    public static func leaveThread() {
        tandem_rt_thread_leave()
    }

    public static func checkTrap(_ context: String) throws {
        let code = tandem_rt_last_trap_code()
        if code != 0 {
            let msg = tandem_rt_last_trap_msg().map { String(cString: $0) } ?? context
            throw TandemSDKError.trap(code, msg)
        }
    }

    private var handle: tandem_handle_t

    public init(configJSON: String) throws {
        let bytes = Array(configJSON.utf8)
        var h: tandem_handle_t = 0
        let rc = bytes.withUnsafeBufferPointer { ptr in
            tandem_network_open(ptr.baseAddress, ptr.count, &h)
        }
        try Self.checkTrap("tandem_network_open")
        guard rc == TANDEM_OK, h != 0 else {
            throw TandemSDKError.status(rc, "tandem_network_open failed")
        }
        self.handle = h
    }

    public func call(requestJSON: String) throws -> String {
        guard handle != 0 else {
            throw TandemSDKError.status(TANDEM_ERR_INVALID_HANDLE, "Network handle closed")
        }
        let req = Array(requestJSON.utf8)
        var needed: UInt64 = 0
        var out = [UInt8](repeating: 0, count: 4096)
        var rc = req.withUnsafeBufferPointer { rp in
            out.withUnsafeMutableBufferPointer { op in
                tandem_network_op(handle, rp.baseAddress, rp.count, op.baseAddress, op.count, &needed)
            }
        }
        try Self.checkTrap("tandem_network_op")
        if rc == TANDEM_ERR_BUFFER_TOO_SMALL {
            out = [UInt8](repeating: 0, count: Int(needed))
            rc = req.withUnsafeBufferPointer { rp in
                out.withUnsafeMutableBufferPointer { op in
                    tandem_network_op(handle, rp.baseAddress, rp.count, op.baseAddress, op.count, &needed)
                }
            }
            try Self.checkTrap("tandem_network_op resize")
        }
        guard rc == TANDEM_OK else {
            throw TandemSDKError.status(rc, "tandem_network_op failed")
        }
        return String(decoding: out.prefix(Int(needed)), as: UTF8.self)
    }

    public func close() {
        guard handle != 0 else { return }
        _ = tandem_network_close(handle)
        handle = 0
    }

    deinit {
        close()
    }
}
