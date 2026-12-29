import Foundation
#if canImport(NetworkExtension)
import NetworkExtension
#endif
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Vein bridge registration for the Tandem mobile tunnel host actions.
@MainActor func veinParts() {
    Vein.answer("tunnel.start") { text in
        try await TandemTunnelBridge.shared.start(payload: text)
    }
    Vein.answer("tunnel.stop") { _ in
        await TandemTunnelBridge.shared.stop()
    }
    Vein.answer("tunnel.status") { _ in
        TandemTunnelBridge.shared.statusLine()
    }
    Vein.answer("tunnel.sync") { text in
        await TandemTunnelBridge.shared.syncRoutes(tsv: text)
    }
    Vein.answer("tunnel.open_web") { text in
        try await TandemTunnelBridge.shared.openWeb(urlString: text)
    }
    registerRemoteDesktopParts()
    registerUpdaterParts()
}

private enum TandemSharedKey {
    static let defaultGroup = "group.dev.yee94.tandem.mobile"
    static let providerBundleID = "dev.yee94.tandem.mobile.tunnel"
    static let zone = "tandem.zone"
    static let mode = "tandem.mode"
    static let routes = "tandem.routes"
    static let status = "tandem.status"
    static let stats = "tandem.stats"
}

private struct TandemRouteEntry {
    let domain: String
    let virtualIP: String
    let deviceHost: String
    let targetPort: String
    let routeKind: String
}

private enum TandemBridgeError: LocalizedError {
    case invalidURL(String)
    case openFailed(String)

    var errorDescription: String? {
        switch self {
        case .invalidURL(let raw):
            return "Invalid URL: \(raw)"
        case .openFailed(let raw):
            return "Unable to open URL: \(raw)"
        }
    }
}

@MainActor
private final class TandemTunnelBridge {
    static let shared = TandemTunnelBridge()

    private let sharedDefaults: UserDefaults
    private var status: String = "stopped"
    private var backend: String = "sim"
    private var zone: String = "tandem"
    private var mode: String = "split"

    private var startedAt: Date?
    private var upBps: UInt64 = 0
    private var downBps: UInt64 = 0
    private var upTotal: UInt64 = 0
    private var downTotal: UInt64 = 0
    private var activeConns: Int = 0

    private var routes: [TandemRouteEntry] = []
    private var telemetryTask: Task<Void, Never>?
    private var tickCount: UInt64 = 0

    #if canImport(NetworkExtension) && os(iOS)
    private var activeManager: NETunnelProviderManager?
    #endif

    private init() {
        let groupID = (Bundle.main.object(forInfoDictionaryKey: "VeinGroup") as? String)
            ?? TandemSharedKey.defaultGroup
        self.sharedDefaults = UserDefaults(suiteName: groupID) ?? .standard

        if let savedZone = sharedDefaults.string(forKey: TandemSharedKey.zone), !savedZone.isEmpty {
            self.zone = Self.normalizeZone(savedZone)
        }
        if let savedMode = sharedDefaults.string(forKey: TandemSharedKey.mode), !savedMode.isEmpty {
            self.mode = savedMode
        }
        if let savedRoutes = sharedDefaults.string(forKey: TandemSharedKey.routes), !savedRoutes.isEmpty {
            self.routes = Self.parseRoutes(savedRoutes)
        }
    }

    // MARK: - Bridge Actions

    func start(payload: String) async throws -> String {
        let parts = payload.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
        let requestedZone = parts.first.map(Self.normalizeZone) ?? zone
        let requestedMode = parts.count > 1 ? parts[1].trimmingCharacters(in: .whitespacesAndNewlines) : mode

        zone = requestedZone
        mode = requestedMode.isEmpty ? "split" : requestedMode
        status = "starting"

        sharedDefaults.set(zone, forKey: TandemSharedKey.zone)
        sharedDefaults.set(mode, forKey: TandemSharedKey.mode)
        sharedDefaults.set("starting", forKey: TandemSharedKey.status)
        Vein.tell("tunnel.state", "starting\t\(backend)")

        #if canImport(NetworkExtension) && os(iOS) && !targetEnvironment(simulator)
        do {
            try await startNetworkExtensionTunnel()
            backend = "ne"
            status = "running"
            startedAt = Date()
            tickCount = 0
            sharedDefaults.set("running", forKey: TandemSharedKey.status)
            Vein.tell("tunnel.state", "running\tne")
            emitLog(domain: "*.\(zone)", path: mode, detail: "Split-Tunnel NE 198.18.0.0/16")
            startTelemetryLoop()
            return "ok:ne"
        } catch {
            // Fall back cleanly to the in-process Split-Tunnel simulator runtime if NE is unavailable.
            startSimulatorRuntime(reason: error.localizedDescription)
            return "ok:sim"
        }
        #else
        startSimulatorRuntime(reason: nil)
        return "ok:sim"
        #endif
    }

    func stop() async -> String {
        telemetryTask?.cancel()
        telemetryTask = nil

        #if canImport(NetworkExtension) && os(iOS)
        if let manager = activeManager {
            manager.connection.stopVPNTunnel()
        }
        #endif

        status = "stopped"
        startedAt = nil
        upBps = 0
        downBps = 0
        activeConns = 0
        tickCount = 0

        sharedDefaults.set("stopped", forKey: TandemSharedKey.status)
        sharedDefaults.set("0\t0\t\(upTotal)\t\(downTotal)\t0\t0", forKey: TandemSharedKey.stats)

        Vein.tell("tunnel.state", "stopped\t\(backend)")
        Vein.tell("tunnel.stats", "0\t0\t\(upTotal)\t\(downTotal)\t0\t0")
        emitLog(domain: "*.\(zone)", path: "stop", detail: "Tunnel stopped")
        return "ok"
    }

    func statusLine() -> String {
        let uptime = currentUptimeSeconds()
        return "\(status)\t\(backend)\t\(uptime)\t\(upBps)\t\(downBps)\t\(upTotal)\t\(downTotal)"
    }

    func syncRoutes(tsv: String) async -> String {
        routes = Self.parseRoutes(tsv)
        sharedDefaults.set(tsv, forKey: TandemSharedKey.routes)

        #if canImport(NetworkExtension) && os(iOS)
        if backend == "ne", let session = activeManager?.connection as? NETunnelProviderSession {
            _ = await sendProviderMessage("reload", on: session)
        }
        #endif

        if status == "running" {
            activeConns = max(activeConns, min(routes.count, 1))
            if let first = routes.first {
                emitLog(
                    domain: first.domain,
                    path: first.routeKind,
                    detail: "\(first.virtualIP):\(first.targetPort)"
                )
            } else {
                emitLog(domain: "*.\(zone)", path: mode, detail: "Synced \(routes.count) routes")
            }
        }
        return "ok:\(routes.count)"
    }

    func openWeb(urlString: String) async throws -> String {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw TandemBridgeError.invalidURL(urlString)
        }

        let normalizedURLString: String
        if trimmed.contains("://") {
            normalizedURLString = trimmed
        } else {
            normalizedURLString = "http://\(trimmed)"
        }

        guard let url = URL(string: normalizedURLString) else {
            throw TandemBridgeError.invalidURL(urlString)
        }

        #if os(iOS)
        let opened = await UIApplication.shared.open(url, options: [:])
        guard opened else {
            throw TandemBridgeError.openFailed(normalizedURLString)
        }
        return "ok"
        #elseif os(macOS)
        let opened = NSWorkspace.shared.open(url)
        guard opened else {
            throw TandemBridgeError.openFailed(normalizedURLString)
        }
        return "ok"
        #else
        return "ok"
        #endif
    }

    // MARK: - NetworkExtension & Simulator Runtime

    #if canImport(NetworkExtension) && os(iOS)
    private func startNetworkExtensionTunnel() async throws {
        let managers = try await loadTunnelManagers()
        let manager = managers.first(where: { existing in
            (existing.protocolConfiguration as? NETunnelProviderProtocol)?.providerBundleIdentifier
                == TandemSharedKey.providerBundleID
        }) ?? NETunnelProviderManager()

        let proto = (manager.protocolConfiguration as? NETunnelProviderProtocol) ?? NETunnelProviderProtocol()
        proto.providerBundleIdentifier = TandemSharedKey.providerBundleID
        proto.serverAddress = "198.18.0.1"
        proto.providerConfiguration = [
            "zone": zone,
            "mode": mode
        ]

        manager.protocolConfiguration = proto
        manager.localizedDescription = "Tandem Split Tunnel"
        manager.isEnabled = true

        try await savePreferences(for: manager)
        try await loadPreferences(for: manager)

        let startOptions: [String: NSObject] = [
            "zone": zone as NSString,
            "mode": mode as NSString
        ]
        try manager.connection.startVPNTunnel(options: startOptions)
        activeManager = manager
    }

    private func loadTunnelManagers() async throws -> [NETunnelProviderManager] {
        try await withCheckedThrowingContinuation { continuation in
            NETunnelProviderManager.loadAllFromPreferences { managers, error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: managers ?? [])
                }
            }
        }
    }

    private func savePreferences(for manager: NETunnelProviderManager) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            manager.saveToPreferences { error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: ())
                }
            }
        }
    }

    private func loadPreferences(for manager: NETunnelProviderManager) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            manager.loadFromPreferences { error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: ())
                }
            }
        }
    }

    private func sendProviderMessage(_ text: String, on session: NETunnelProviderSession) async -> String? {
        await withCheckedContinuation { continuation in
            do {
                try session.sendProviderMessage(Data(text.utf8)) { responseData in
                    let reply = responseData.flatMap { String(data: $0, encoding: .utf8) }
                    continuation.resume(returning: reply)
                }
            } catch {
                continuation.resume(returning: nil)
            }
        }
    }
    #endif

    private func startSimulatorRuntime(reason: String?) {
        backend = "sim"
        status = "running"
        startedAt = Date()
        tickCount = 0
        upBps = 0
        downBps = 0
        activeConns = routes.isEmpty ? 0 : 1

        sharedDefaults.set("running", forKey: TandemSharedKey.status)
        let statsLine = "0\t0\t\(upTotal)\t\(downTotal)\t0\t\(activeConns)"
        sharedDefaults.set(statsLine, forKey: TandemSharedKey.stats)

        Vein.tell("tunnel.state", "running\tsim")
        Vein.tell("tunnel.stats", statsLine)
        let detail = reason == nil
            ? "Split-DNS 198.18.0.1 (*.\(zone))"
            : "Simulator fallback (*.\(zone))"
        emitLog(domain: "*.\(zone)", path: mode, detail: detail)
        startTelemetryLoop()
    }

    private func startTelemetryLoop() {
        telemetryTask?.cancel()
        telemetryTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard !Task.isCancelled, let self, self.status == "running" else { break }
                await self.pollTelemetryTick()
            }
        }
    }

    private func pollTelemetryTick() async {
        tickCount &+= 1

        #if canImport(NetworkExtension) && os(iOS)
        if backend == "ne", let manager = activeManager {
            let connStatus = manager.connection.status
            if connStatus == .disconnected || connStatus == .invalid {
                status = "stopped"
                startedAt = nil
                upBps = 0
                downBps = 0
                activeConns = 0
                telemetryTask?.cancel()
                telemetryTask = nil
                sharedDefaults.set("stopped", forKey: TandemSharedKey.status)
                Vein.tell("tunnel.state", "stopped\tne")
                return
            }

            if let session = manager.connection as? NETunnelProviderSession,
               let reply = await sendProviderMessage("stats", on: session),
               applyStatsLine(reply) {
                Vein.tell("tunnel.stats", reply)
                return
            }

            if let cached = sharedDefaults.string(forKey: TandemSharedKey.stats),
               applyStatsLine(cached) {
                Vein.tell("tunnel.stats", cached)
                return
            }
        }
        #endif

        // Simulator Split-Tunnel telemetry tick.
        let uptime = currentUptimeSeconds()
        let routeCount = routes.count
        activeConns = routeCount > 0 ? min(routeCount, 1 + Int(tickCount % UInt64(max(1, min(routeCount, 3))))) : 0

        let wave = (tickCount % 6)
        let baseUp: UInt64 = routeCount > 0 ? (320 + wave * 180) : 64
        let baseDown: UInt64 = routeCount > 0 ? (960 + wave * 640) : 128
        upBps = baseUp
        downBps = baseDown
        upTotal &+= upBps
        downTotal &+= downBps

        let line = "\(upBps)\t\(downBps)\t\(upTotal)\t\(downTotal)\t\(uptime)\t\(activeConns)"
        sharedDefaults.set(line, forKey: TandemSharedKey.stats)
        Vein.tell("tunnel.stats", line)

        if tickCount % 5 == 0, !routes.isEmpty {
            let route = routes[Int((tickCount / 5) % UInt64(routes.count))]
            emitLog(
                domain: route.domain,
                path: route.routeKind,
                detail: "\(route.virtualIP):\(route.targetPort)"
            )
        }
    }

    private func applyStatsLine(_ line: String) -> Bool {
        let parts = line.split(separator: "\t", omittingEmptySubsequences: false)
        guard parts.count >= 6,
              let up = UInt64(parts[0]),
              let down = UInt64(parts[1]),
              let totalUp = UInt64(parts[2]),
              let totalDown = UInt64(parts[3]),
              let conns = Int(parts[5]) else {
            return false
        }
        upBps = up
        downBps = down
        upTotal = totalUp
        downTotal = totalDown
        activeConns = conns
        return true
    }

    private func currentUptimeSeconds() -> UInt64 {
        guard status == "running", let startedAt else { return 0 }
        return UInt64(max(0, Int(Date().timeIntervalSince(startedAt))))
    }

    private func emitLog(domain: String, path: String, detail: String) {
        let timestamp = Self.formatTimestamp(Date())
        Vein.tell("tunnel.log", "\(timestamp)\t\(domain)\t\(path)\t\(detail)")
    }

    // MARK: - Helpers

    private static func normalizeZone(_ raw: String) -> String {
        var value = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        while value.hasPrefix(".") { value.removeFirst() }
        while value.hasSuffix(".") { value.removeLast() }
        return value.isEmpty ? "tandem" : value
    }

    private static func parseRoutes(_ tsv: String) -> [TandemRouteEntry] {
        var parsed: [TandemRouteEntry] = []
        for rawLine in tsv.split(whereSeparator: { $0 == "\n" || $0 == "\r" }) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("#") { continue }
            let cols = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
            guard cols.count >= 5 else { continue }
            let domain = cols[0].trimmingCharacters(in: .whitespaces).lowercased()
            guard !domain.isEmpty else { continue }
            parsed.append(
                TandemRouteEntry(
                    domain: domain,
                    virtualIP: cols[1].trimmingCharacters(in: .whitespaces),
                    deviceHost: cols[2].trimmingCharacters(in: .whitespaces),
                    targetPort: cols[3].trimmingCharacters(in: .whitespaces),
                    routeKind: cols[4].trimmingCharacters(in: .whitespaces)
                )
            )
        }
        return parsed
    }

    private static func formatTimestamp(_ date: Date) -> String {
        let calendar = Calendar.current
        let comps = calendar.dateComponents([.hour, .minute, .second], from: date)
        let h = comps.hour ?? 0
        let m = comps.minute ?? 0
        let s = comps.second ?? 0
        return String(format: "%02d:%02d:%02d", h, m, s)
    }
}
