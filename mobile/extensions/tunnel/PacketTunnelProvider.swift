import Foundation
#if canImport(NetworkExtension)
import NetworkExtension

/// iOS Split-Tunnel Packet Tunnel Provider for Tandem virtual domains (`198.18.0.0/16`).
open class PacketTunnelProvider: NEPacketTunnelProvider {
    private enum SharedKey {
        static let zone = "tandem.zone"
        static let mode = "tandem.mode"
        static let routes = "tandem.routes"
        static let status = "tandem.status"
        static let stats = "tandem.stats"
    }

    private struct FlowKey: Hashable {
        let srcIP: UInt32
        let srcPort: UInt16
        let dstIP: UInt32
        let dstPort: UInt16
    }

    private let stateQueue = DispatchQueue(label: "dev.yee94.tandem.mobile.tunnel.state")
    private let sharedDefaults = UserDefaults(suiteName: SplitDnsEngine.defaultAppGroup)

    private var engine = SplitDnsEngine()
    private var mode = "split"
    private var isRunning = false
    private var startedAt: Date?

    private var upTotalBytes: UInt64 = 0
    private var downTotalBytes: UInt64 = 0
    private var prevUpTotalBytes: UInt64 = 0
    private var prevDownTotalBytes: UInt64 = 0
    private var upBps: UInt64 = 0
    private var downBps: UInt64 = 0

    private var activeFlows: [FlowKey: Date] = [:]
    private var routeHits: [String: UInt64] = [:]
    private var statsTimer: DispatchSourceTimer?

    public override func startTunnel(
        options: [String: NSObject]?,
        completionHandler: @escaping (Error?) -> Void
    ) {
        stateQueue.async { [weak self] in
            guard let self else {
                completionHandler(nil)
                return
            }

            let defaults = self.sharedDefaults
            let zoneOption = options?["zone"] as? String
            let modeOption = options?["mode"] as? String
            let zone = SplitDnsEngine.normalizeZone(zoneOption ?? defaults?.string(forKey: SharedKey.zone) ?? SplitDnsEngine.defaultRootZone)
            let mode = (modeOption ?? defaults?.string(forKey: SharedKey.mode) ?? "split")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let routesTSV = defaults?.string(forKey: SharedKey.routes) ?? ""

            self.mode = mode.isEmpty ? "split" : mode
            self.engine = SplitDnsEngine(rootZone: zone, routesTSV: routesTSV)
            self.upTotalBytes = 0
            self.downTotalBytes = 0
            self.prevUpTotalBytes = 0
            self.prevDownTotalBytes = 0
            self.upBps = 0
            self.downBps = 0
            self.activeFlows.removeAll()
            self.routeHits.removeAll()

            defaults?.set(self.engine.rootZone, forKey: SharedKey.zone)
            defaults?.set(self.mode, forKey: SharedKey.mode)
            defaults?.set("starting", forKey: SharedKey.status)

            let settings = Self.buildNetworkSettings(zone: self.engine.rootZone)
            self.setTunnelNetworkSettings(settings) { [weak self] error in
                guard let self else {
                    completionHandler(error)
                    return
                }
                self.stateQueue.async {
                    if let error {
                        self.isRunning = false
                        self.sharedDefaults?.set("error:\(error.localizedDescription)", forKey: SharedKey.status)
                        completionHandler(error)
                        return
                    }

                    self.isRunning = true
                    self.startedAt = Date()
                    self.sharedDefaults?.set("running", forKey: SharedKey.status)
                    self.persistStatsLocked()
                    self.startStatsTimerLocked()
                    self.schedulePacketRead()
                    completionHandler(nil)
                }
            }
        }
    }

    public override func stopTunnel(
        with reason: NEProviderStopReason,
        completionHandler: @escaping () -> Void
    ) {
        stateQueue.async { [weak self] in
            guard let self else {
                completionHandler()
                return
            }
            self.isRunning = false
            self.startedAt = nil
            self.statsTimer?.cancel()
            self.statsTimer = nil
            self.activeFlows.removeAll()
            self.upBps = 0
            self.downBps = 0
            self.sharedDefaults?.set("stopped", forKey: SharedKey.status)
            self.sharedDefaults?.set("0\t0\t0\t0\t0\t0", forKey: SharedKey.stats)
            completionHandler()
        }
    }

    public override func handleAppMessage(
        _ messageData: Data,
        completionHandler: ((Data?) -> Void)?
    ) {
        let command = String(data: messageData, encoding: .utf8)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

        stateQueue.async { [weak self] in
            guard let self else {
                completionHandler?(Data("err:gone".utf8))
                return
            }

            switch command {
            case "reload":
                let previousZone = self.engine.rootZone
                let zone = SplitDnsEngine.normalizeZone(
                    self.sharedDefaults?.string(forKey: SharedKey.zone) ?? previousZone
                )
                let updatedMode = self.sharedDefaults?.string(forKey: SharedKey.mode) ?? self.mode
                let routesTSV = self.sharedDefaults?.string(forKey: SharedKey.routes) ?? ""
                self.mode = updatedMode.isEmpty ? "split" : updatedMode
                self.engine = SplitDnsEngine(rootZone: zone, routesTSV: routesTSV)

                let reply = Data("ok:\(self.engine.routes.count)".utf8)
                if self.isRunning && zone != previousZone {
                    let settings = Self.buildNetworkSettings(zone: zone)
                    self.setTunnelNetworkSettings(settings) { _ in
                        completionHandler?(reply)
                    }
                } else {
                    completionHandler?(reply)
                }

            case "stats":
                self.pruneExpiredFlowsLocked(now: Date())
                let line = self.statsLineLocked()
                self.sharedDefaults?.set(line, forKey: SharedKey.stats)
                completionHandler?(Data(line.utf8))

            case "status":
                self.pruneExpiredFlowsLocked(now: Date())
                let status = self.isRunning ? "running" : "stopped"
                let uptime = self.uptimeSecondsLocked()
                let line = "\(status)\tne\t\(uptime)\t\(self.upBps)\t\(self.downBps)\t\(self.upTotalBytes)\t\(self.downTotalBytes)"
                completionHandler?(Data(line.utf8))

            default:
                completionHandler?(Data("err:unknown".utf8))
            }
        }
    }

    // MARK: - Split-Tunnel Network Settings

    /// Builds a strict Split-Tunnel NEPacketTunnelNetworkSettings that routes ONLY 198.18.0.0/16.
    public static func buildNetworkSettings(zone: String) -> NEPacketTunnelNetworkSettings {
        let policy = SplitTunnelPolicy.make(zone: zone)
        let settings = NEPacketTunnelNetworkSettings(tunnelRemoteAddress: policy.tunnelRemoteAddress)

        let ipv4Settings = NEIPv4Settings(
            addresses: [policy.interfaceAddress],
            subnetMasks: [policy.subnetMask]
        )
        ipv4Settings.includedRoutes = policy.includedRoutes.map {
            NEIPv4Route(destinationAddress: $0.destination, subnetMask: $0.subnetMask)
        }
        settings.ipv4Settings = ipv4Settings

        let dnsSettings = NEDNSSettings(servers: policy.dnsServers)
        dnsSettings.matchDomains = policy.matchDomains
        dnsSettings.matchDomainsNoSearch = policy.matchDomainsNoSearch
        settings.dnsSettings = dnsSettings

        settings.mtu = NSNumber(value: policy.mtu)
        return settings
    }

    // MARK: - Packet Loop & Telemetry

    private func schedulePacketRead() {
        packetFlow.readPackets { [weak self] packets, protocols in
            guard let self else { return }
            self.stateQueue.async {
                guard self.isRunning else { return }
                let now = Date()
                var replyPackets: [Data] = []
                var replyProtocols: [NSNumber] = []

                for index in 0..<min(packets.count, protocols.count) {
                    let packet = packets[index]
                    let proto = protocols[index]
                    self.upTotalBytes &+= UInt64(packet.count)

                    guard proto.int32Value == AF_INET else { continue }

                    if let dnsResponse = self.engine.handleIPv4DnsPacket(packet) {
                        replyPackets.append(dnsResponse)
                        replyProtocols.append(NSNumber(value: AF_INET))
                        self.downTotalBytes &+= UInt64(dnsResponse.count)
                        continue
                    }

                    if let tcpInfo = self.engine.inspectIPv4TcpPacket(packet) {
                        let key = FlowKey(
                            srcIP: tcpInfo.srcIP,
                            srcPort: tcpInfo.srcPort,
                            dstIP: tcpInfo.dstIP,
                            dstPort: tcpInfo.dstPort
                        )
                        if tcpInfo.isClosing {
                            self.activeFlows.removeValue(forKey: key)
                        } else {
                            self.activeFlows[key] = now
                        }
                        if tcpInfo.isSynOnly {
                            self.routeHits[tcpInfo.route.domain, default: 0] &+= 1
                        }
                    }
                }

                if !replyPackets.isEmpty {
                    self.packetFlow.writePackets(replyPackets, withProtocols: replyProtocols)
                }

                if self.isRunning {
                    self.schedulePacketRead()
                }
            }
        }
    }

    private func startStatsTimerLocked() {
        statsTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: stateQueue)
        timer.schedule(deadline: .now() + .seconds(1), repeating: .seconds(1))
        timer.setEventHandler { [weak self] in
            guard let self, self.isRunning else { return }
            self.pruneExpiredFlowsLocked(now: Date())
            self.upBps = self.upTotalBytes >= self.prevUpTotalBytes
                ? (self.upTotalBytes - self.prevUpTotalBytes)
                : 0
            self.downBps = self.downTotalBytes >= self.prevDownTotalBytes
                ? (self.downTotalBytes - self.prevDownTotalBytes)
                : 0
            self.prevUpTotalBytes = self.upTotalBytes
            self.prevDownTotalBytes = self.downTotalBytes
            self.persistStatsLocked()
        }
        timer.resume()
        statsTimer = timer
    }

    private func pruneExpiredFlowsLocked(now: Date) {
        let cutoff = now.addingTimeInterval(-60)
        activeFlows = activeFlows.filter { $0.value >= cutoff }
    }

    private func uptimeSecondsLocked() -> UInt64 {
        guard isRunning, let startedAt else { return 0 }
        return UInt64(max(0, Int(Date().timeIntervalSince(startedAt))))
    }

    private func statsLineLocked() -> String {
        let uptime = uptimeSecondsLocked()
        return "\(upBps)\t\(downBps)\t\(upTotalBytes)\t\(downTotalBytes)\t\(uptime)\t\(activeFlows.count)"
    }

    private func persistStatsLocked() {
        sharedDefaults?.set(statsLineLocked(), forKey: SharedKey.stats)
    }
}
#endif
