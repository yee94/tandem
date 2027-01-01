import Foundation
import CTandem

// Standalone Swift verification test against libtandem_sdk.dylib (no VPN/NetworkExtension!)
@main
enum StandaloneTest {
    static func main() {
        do {
            try TandemSDK.initializeThread()
            defer { TandemSDK.leaveThread() }
            precondition(TandemSDK.capabilities == 0x1ff)

            let net = try TandemSDK(configJSON: "{\"appId\":\"yuri\",\"issuerId\":\"iss1\",\"deviceId\":\"dev1\",\"instanceId\":\"swift-inst-1\"}")
            let info = try net.call(requestJSON: "{\"op\":\"info\"}")
            precondition(info.contains("\"appId\":\"yuri\""), "Expected appId in info: \(info)")

            let offline = try net.call(requestJSON: "{\"op\":\"offline_check\",\"onlineOnly\":false,\"deviceRevoked\":false,\"onlineVerifiedSinceBoot\":true,\"offlineExpiresAt\":9999999999999,\"lastMonotonicWallMs\":1000,\"nowMs\":2000}")
            precondition(offline.contains("\"allowed\":true"), "Expected offlineDirect allowed: \(offline)")

            let rank = try net.call(requestJSON: #"{"op":"rank","goal":"interactive","current":{"rttMs":100},"candidate":{"rttMs":80},"streak":2,"nowMs":30000}"#)
            precondition(rank.contains("\"promote\":true"))
            net.close()
            print("swift_standalone_test: ALL SWIFT BINDING CHECKS PASSED (ZERO VPN)")
        } catch {
            fputs("swift_standalone_test FAILED: \(error)\n", stderr)
            exit(1)
        }
    }
}
