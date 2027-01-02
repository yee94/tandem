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
    Vein.answer("transport.config") { text in
        try await TandemTunnelBridge.shared.configure(text)
    }
    Vein.answer("tunnel.start") { text in
        try await TandemTunnelBridge.shared.start(payload: text)
    }
    Vein.answer("tunnel.stop") { _ in
        try await TandemTunnelBridge.shared.stop()
    }
    Vein.answer("tunnel.status") { _ in
        try await TandemTunnelBridge.shared.statusLine()
    }
    Vein.answer("tunnel.sync") { text in
        try await TandemTunnelBridge.shared.syncRoutes(tsv: text)
    }
    Vein.answer("tunnel.open_web") { text in
        try await TandemTunnelBridge.shared.openWeb(urlString: text)
    }
    registerRemoteDesktopParts()
    registerUpdaterParts()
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

    private var config = ""
    private var renewal = ""
    private var expires: Int64 = 0
    private var routes = ""
    private var zone: String?
    private var expiryTask: Task<Void, Never>?
    private var telemetryTask: Task<Void, Never>?
    private var generation = 0
    private var starting = false
    private var status = "stopped"
    private var stats = [UInt64](repeating: 0, count: 6)
    private enum Failure: Error { case unavailable, invalidConfig, invalidRoutes, disconnected, timeout }

    private var valid: Bool { expires > Int64(Date().timeIntervalSince1970) && !config.isEmpty }

    func configure(_ payload: String) async throws -> String {
        let parts = payload.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false)
        let header = parts.last?.prefix(while: { $0 != "\n" }).split(separator: "\t", omittingEmptySubsequences: false) ?? []
        let meta = parts[0].split(separator: "\t", maxSplits: 1)
        guard parts.count == 2, let first = meta.first, let deadline = Int64(first), deadline > Int64(Date().timeIntervalSince1970),
              !payload.utf8.contains(0), header.count == 8, header.allSatisfy({ !$0.isEmpty }),
              header[6].utf8.count == 64, header[6].allSatisfy(\.isHexDigit) else {
            try await clear()
            if payload.isEmpty { return "ok" }
            throw Failure.invalidConfig
        }
        config = String(parts[1])
        renewal = meta.count == 2 ? String(meta[1]) : ""
        expires = deadline
        configureDesktop(config, expires: deadline)
        expiryTask?.cancel()
        expiryTask = Task { @MainActor in
            while !Task.isCancelled {
                let remaining = Double(deadline) - Date().timeIntervalSince1970
                if remaining <= 0 {
                    self.expiryTask = nil
                    self.config = ""
                    configureDesktop("", expires: 0)
                    return
                }
                try? await Task.sleep(nanoseconds: UInt64(min(remaining, 1) * 1e9))
            }
        }
        #if canImport(NetworkExtension) && os(iOS) && !targetEnvironment(simulator)
        try await refreshIfConnected()
        #endif
        return "ok"
    }

    private func clear() async throws {
        expiryTask?.cancel()
        expiryTask = nil
        config = ""
        routes = ""
        expires = 0
        configureDesktop("", expires: 0)
        _ = try await stop()
    }

    func syncRoutes(tsv: String) async throws -> String {
        let rows = tsv.split(whereSeparator: \.isNewline)
        guard !tsv.utf8.contains(0), rows.allSatisfy({ row in
            let fields = row.split(separator: "\t", omittingEmptySubsequences: false)
            return (fields.count == 7 && (fields[6] == "machine" || fields[6] == "alias")) ||
                   (fields.count == 8 && fields[6] == "alias" && !fields[7].isEmpty)
        }) else { throw Failure.invalidRoutes }
        routes = tsv
        #if canImport(NetworkExtension) && os(iOS) && !targetEnvironment(simulator)
        let group = Bundle.main.object(forInfoDictionaryKey: "VeinGroup") as? String ?? "group.dev.yee94.tandem.mobile"
        if let root = UserDefaults(suiteName: group)?.string(forKey: "tandem.zone") {
            zone = Self.normalizeZone(root)
        }
        if valid { try await refreshIfConnected() }
        #endif
        return "ok:\(rows.count)"
    }

    func start(payload: String) async throws -> String {
        #if canImport(NetworkExtension) && os(iOS) && !targetEnvironment(simulator)
        guard valid, !starting else { throw Failure.invalidConfig }
        zone = Self.normalizeZone(String(payload.prefix(while: { $0 != "\t" })))
        generation += 1
        let token = generation
        starting = true
        telemetryTask?.cancel()
        publish("starting")
        do {
            let manager = try await loadManager() ?? NETunnelProviderManager()
            guard token == generation else { throw Failure.disconnected }
            activeManager = manager
            if manager.connection.status == .invalid || manager.connection.status == .disconnected {
                let proto = NETunnelProviderProtocol()
                proto.providerBundleIdentifier = providerID
                proto.serverAddress = "198.18.0.1"
                manager.protocolConfiguration = proto
                manager.localizedDescription = "Tandem"
                manager.isEnabled = true
                try await savePreferences(for: manager)
                try await loadPreferences(for: manager)
                guard token == generation, valid else { throw Failure.disconnected }
                try manager.connection.startVPNTunnel(options: ["snapshot": try snapshot() as NSData])
            }
            for attempt in 0..<200 {
                guard token == generation, valid else { throw Failure.disconnected }
                if manager.connection.status == .connected {
                    try await update(manager)
                    guard token == generation, await sample(manager), token == generation else { throw Failure.disconnected }
                    starting = false
                    publish("running")
                    monitor(manager)
                    return "ok:ne"
                }
                if attempt > 5 && [.invalid, .disconnected, .disconnecting].contains(manager.connection.status) {
                    throw Failure.disconnected
                }
                try await Task.sleep(nanoseconds: 100_000_000)
            }
            throw Failure.timeout
        } catch {
            if token == generation {
                starting = false
                activeManager?.connection.stopVPNTunnel()
                publish("stopped")
            }
            throw error
        }
        #else
        throw Failure.unavailable
        #endif
    }

    func stop() async throws -> String {
        generation += 1
        starting = false
        telemetryTask?.cancel()
        telemetryTask = nil
        #if canImport(NetworkExtension) && os(iOS) && !targetEnvironment(simulator)
        let token = generation
        let manager = try await loadManager()
        guard token == generation else { throw Failure.disconnected }
        if let connection = manager?.connection, ![.invalid, .disconnected].contains(connection.status) {
            connection.stopVPNTunnel()
            for _ in 0..<100 {
                if [.invalid, .disconnected].contains(connection.status) { break }
                try await Task.sleep(nanoseconds: 100_000_000)
                guard token == generation else { throw Failure.disconnected }
            }
            guard [.invalid, .disconnected].contains(connection.status) else { throw Failure.timeout }
        }
        #endif
        publish("stopped")
        return "ok"
    }

    private func publish(_ value: String) {
        if value == "stopped" {
            stats = [0, 0, stats[2], stats[3], 0, 0]
            Vein.tell("tunnel.stats", stats.map(String.init).joined(separator: "\t"))
        }
        if status != value {
            status = value
            Vein.tell("tunnel.state", "\(value)\tne")
        }
    }

    func statusLine() async throws -> String {
        #if canImport(NetworkExtension) && os(iOS) && !targetEnvironment(simulator)
        let token = generation
        if !starting, let manager = try await loadManager(), token == generation {
            if manager.connection.status == .connected {
                let live = await sample(manager)
                guard token == generation else { throw Failure.disconnected }
                publish(live ? "running" : "starting")
                monitor(manager)
            } else if manager.connection.status == .connecting || manager.connection.status == .reasserting {
                publish("starting")
                monitor(manager)
            } else { publish("stopped") }
        }
        #endif
        return "\(status)\tne\t\(stats[4])\t\(stats[0])\t\(stats[1])\t\(stats[2])\t\(stats[3])"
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
        throw Failure.unavailable
        #endif
    }

    #if canImport(NetworkExtension) && os(iOS) && !targetEnvironment(simulator)
    private let providerID = "dev.yee94.tandem.mobile.tunnel"
    private var activeManager: NETunnelProviderManager?

    private func loadManager() async throws -> NETunnelProviderManager? {
        if let activeManager { return activeManager }
        let managers = try await loadTunnelManagers()
        if activeManager == nil {
            activeManager = managers.first {
                ($0.protocolConfiguration as? NETunnelProviderProtocol)?.providerBundleIdentifier == providerID
            }
        }
        return activeManager
    }

    private func snapshot() throws -> Data {
        guard valid else { throw Failure.invalidConfig }
        var fields = ["config": config, "expires": String(expires), "routes": routes]
        fields["zone"] = zone
        fields["renewal"] = renewal
        return try JSONEncoder().encode(fields)
    }

    private func refreshIfConnected() async throws {
        if let manager = try await loadManager(), manager.connection.status == .connected, valid {
            try await update(manager)
        }
    }

    private func update(_ manager: NETunnelProviderManager) async throws {
        guard let session = manager.connection as? NETunnelProviderSession,
              await sendProviderMessage(try snapshot(), on: session) == "ok" else {
            manager.connection.stopVPNTunnel()
            throw Failure.invalidConfig
        }
    }

    private func sample(_ manager: NETunnelProviderManager) async -> Bool {
        let token = generation
        guard let session = manager.connection as? NETunnelProviderSession,
              let line = await sendProviderMessage(Data("stats".utf8), on: session),
              token == generation, session.status == .connected else { return false }
        let values = line.split(separator: "\t", omittingEmptySubsequences: false).prefix(6).compactMap { UInt64($0) }
        guard values.count == 6 else { return false }
        stats = values
        Vein.tell("tunnel.stats", line)
        return true
    }

    private func monitor(_ manager: NETunnelProviderManager) {
        telemetryTask?.cancel()
        telemetryTask = Task { @MainActor in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard !Task.isCancelled else { return }
                switch manager.connection.status {
                case .connected:
                    let live = await self.sample(manager)
                    guard !Task.isCancelled else { return }
                    self.publish(live ? "running" : "starting")
                case .connecting, .reasserting: self.publish("starting")
                default:
                    self.publish("stopped")
                    return
                }
            }
        }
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

    private func sendProviderMessage(_ data: Data, on session: NETunnelProviderSession) async -> String? {
        await withCheckedContinuation { continuation in
            var pending: CheckedContinuation<String?, Never>? = continuation
            let timeout = Task { @MainActor in
                do { try await Task.sleep(nanoseconds: 5_000_000_000) } catch { return }
                pending?.resume(returning: nil)
                pending = nil
            }
            do {
                try session.sendProviderMessage(data) { responseData in
                    Task { @MainActor in
                        timeout.cancel()
                        pending?.resume(returning: responseData.flatMap { String(data: $0, encoding: .utf8) })
                        pending = nil
                    }
                }
            } catch {
                timeout.cancel()
                pending?.resume(returning: nil)
                pending = nil
            }
        }
    }
    #endif

    private static func normalizeZone(_ raw: String) -> String {
        var value = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        while value.hasPrefix(".") { value.removeFirst() }
        while value.hasSuffix(".") { value.removeLast() }
        return value.isEmpty ? "tandem" : value
    }
}
