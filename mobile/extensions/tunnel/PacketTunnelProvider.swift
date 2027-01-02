import Foundation
#if canImport(NetworkExtension)
import NetworkExtension

@_silgen_name("td_lease") private func td_lease(_ config: UnsafePointer<CChar>, _ digest: UnsafePointer<CChar>, _ packet: UnsafeMutablePointer<UInt8>, _ reply: UnsafePointer<CChar>?) -> Int32
private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

@_silgen_name("td_refresh") private func td_refresh(_ config: UnsafePointer<CChar>?, _ expires: Int64)
@_silgen_name("td_tun_new") func td_tun_new() -> OpaquePointer?
@_silgen_name("td_tun_config") func td_tun_config(_ tun: OpaquePointer, _ config: UnsafePointer<CChar>, _ routes: UnsafePointer<CChar>, _ expires: Int64)
@_silgen_name("td_tun_input") func td_tun_input(_ tun: OpaquePointer, _ packet: UnsafePointer<UInt8>, _ len: Int32)
@_silgen_name("td_tun_read") func td_tun_read(_ tun: OpaquePointer, _ packet: UnsafeMutablePointer<UInt8>, _ capacity: Int32) -> Int32
@_silgen_name("td_paths") func td_paths(_ out: UnsafeMutablePointer<CChar>, _ capacity: Int32) -> Int32
@_silgen_name("td_tun_count") func td_tun_count(_ tun: OpaquePointer) -> Int32
@_silgen_name("td_tun_free") func td_tun_free(_ tun: OpaquePointer)

/// iOS Split-Tunnel Packet Tunnel Provider for Tandem virtual domains (`198.18.0.0/16`).
open class PacketTunnelProvider: NEPacketTunnelProvider {
    private enum Failure: Error { case invalidConfig, expired, unavailable, packetIO }
    private let stateQueue = DispatchQueue(label: "dev.yee94.tandem.mobile.tunnel.state")
    private var engine = SplitDnsEngine()
    private var tun: OpaquePointer?
    private var timer: DispatchSourceTimer?
    private var generation = 0
    private var expires: Int64 = 0
    private var renewal: DispatchWorkItem?
    private var request: URLSessionDataTask?
    private var revision = 0
    private var now: Int64 { Int64(Date().timeIntervalSince1970) }
    private var started = 0.0
    private var sampled = 0.0
    private var up: UInt64 = 0
    private var down: UInt64 = 0
    private var lastUp: UInt64 = 0
    private var lastDown: UInt64 = 0
    private var upRate: UInt64 = 0
    private var downRate: UInt64 = 0
    private var buffer = [UInt8](repeating: 0, count: 65535)

    public override func startTunnel(options: [String: NSObject]?, completionHandler: @escaping (Error?) -> Void) {
        let data = options?["snapshot"] as? Data
        stateQueue.async { [self] in
            shutdown()
            guard let data, let handle = td_tun_new() else { return completionHandler(Failure.unavailable) }
            tun = handle
            guard apply(data) else {
                shutdown()
                return completionHandler(Failure.invalidConfig)
            }
            let token = generation
            setTunnelNetworkSettings(Self.buildNetworkSettings(zone: engine.rootZone)) { error in
                self.stateQueue.async { [self] in
                    guard token == generation else { return completionHandler(Failure.unavailable) }
                    guard error == nil, now < expires else {
                        shutdown()
                        return completionHandler(error ?? Failure.expired)
                    }
                    up = 0
                    down = 0
                    lastUp = 0
                    lastDown = 0
                    upRate = 0
                    downRate = 0
                    started = ProcessInfo.processInfo.systemUptime
                    sampled = started
                    let pump = DispatchSource.makeTimerSource(queue: stateQueue)
                    pump.schedule(deadline: .now(), repeating: .milliseconds(10))
                    pump.setEventHandler { [weak self] in
                        guard let self, token == self.generation else { return }
                        self.drain()
                    }
                    timer = pump
                    pump.resume()
                    schedulePacketRead()
                    completionHandler(nil)
                }
            }
        }
    }

    public override func stopTunnel(with reason: NEProviderStopReason, completionHandler: @escaping () -> Void) {
        stateQueue.async { [self] in
            shutdown()
            completionHandler()
        }
    }

    private func shutdown() {
        renewal?.cancel()
        request?.cancel()
        request = nil
        generation += 1
        timer?.cancel()
        timer = nil
        if let tun {
            td_refresh(nil, 0)
            td_tun_free(tun)
        }
        tun = nil
        expires = 0
        engine = SplitDnsEngine()
    }

    private func fail(_ error: Failure) {
        shutdown()
        cancelTunnelWithError(error)
    }

    private func liveHandle() -> OpaquePointer? {
        guard let tun, timer != nil else { return nil }
        guard now < expires else {
            fail(.expired)
            return nil
        }
        return tun
    }

    private func apply(_ data: Data) -> Bool {
        guard let tun, let snapshot = try? JSONDecoder().decode(TunnelSnapshot.self, from: data),
              let (deadline, dns, table) = snapshot.validated(now: now, currentZone: timer == nil ? nil : engine.rootZone) else { return false }
        snapshot.config.withCString { config in
            td_refresh(config, deadline)
            table.withCString { routes in td_tun_config(tun, config, routes, deadline) }
        }
        engine = dns
        request?.cancel()
        request = nil
        renew(snapshot, table, deadline)
        return true
    }

    private func renew(_ snapshot: TunnelSnapshot, _ table: String, _ deadline: Int64) {
        renewal?.cancel()
        revision += 1
        let token = revision
        expires = deadline
        guard let fields = snapshot.renewal?.split(separator: "\t"), fields.count == 2,
              let url = URL(string: String(fields[0])), url.scheme == "https" || url.host == "127.0.0.1" else { return }
        let digest = String(fields[1])
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.liveHandle() != nil else { return }
            var bytes = [UInt8](repeating: 0, count: 2048)
            let size = td_lease(snapshot.config, digest, &bytes, nil)
            guard size > 0 else { return }
            var post = URLRequest(url: url, timeoutInterval: 9)
            post.httpMethod = "POST"
            post.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
            post.httpBody = Data(bytes[1024..<1024+Int(size)])
            let packet = bytes
            let session = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
            let task = session.dataTask(with: post) { [weak self] body, response, _ in
                guard let self else { return }
                self.stateQueue.async { [self] in
                    guard self.revision == token, self.expires == deadline, let tun = self.liveHandle() else { return }
                    self.request = nil
                    var signed = packet
                    guard (response as? HTTPURLResponse)?.statusCode == 200, let body, body.count <= 4194304,
                          let reply = String(data: body, encoding: .ascii), td_lease(snapshot.config, digest, &signed, reply) == 1 else {
                        if self.now+10 < deadline { self.renew(snapshot, table, deadline) }
                        return
                    }
                    let next = self.now+45
                    td_refresh(snapshot.config, next)
                    td_tun_config(tun, snapshot.config, table, next)
                    self.renew(snapshot, table, next)
                }
            }
            self.request = task
            task.resume()
            session.finishTasksAndInvalidate()
        }
        renewal = work
        stateQueue.asyncAfter(deadline: .now() + Double(max(3, deadline-now-23)), execute: work)
    }

    public override func handleAppMessage(_ messageData: Data, completionHandler: ((Data?) -> Void)?) {
        stateQueue.async { [self] in
            guard let tun = liveHandle() else { completionHandler?(nil); return }
            if messageData == Data("stats".utf8) || messageData == Data("status".utf8) {
                let clock = ProcessInfo.processInfo.systemUptime
                let elapsed = clock - sampled
                if elapsed >= 0.9 {
                    upRate = UInt64(Double(up - lastUp) / elapsed)
                    downRate = UInt64(Double(down - lastDown) / elapsed)
                    lastUp = up
                    lastDown = down
                    sampled = clock
                }
                let uptime = Int(clock - started)
                var paths = [CChar](repeating: 0, count: 512)
                _ = td_paths(&paths, 512)
                let line = messageData == Data("stats".utf8)
                    ? "\(upRate)\t\(downRate)\t\(up)\t\(down)\t\(uptime)\t\(td_tun_count(tun))\t\(String(cString: paths))"
                    : "running\tne\t\(uptime)\t\(upRate)\t\(downRate)\t\(up)\t\(down)"
                completionHandler?(Data(line.utf8))
                return
            }
            let previous = engine.rootZone
            guard apply(messageData) else {
                completionHandler?(nil)
                fail(.invalidConfig)
                return
            }
            guard previous != engine.rootZone else { completionHandler?(Data("ok".utf8)); return }
            let token = generation
            setTunnelNetworkSettings(Self.buildNetworkSettings(zone: engine.rootZone)) { error in
                self.stateQueue.async { [self] in
                    guard token == generation, liveHandle() != nil else { completionHandler?(nil); return }
                    if error != nil { fail(.unavailable) }
                    completionHandler?(error == nil ? Data("ok".utf8) : nil)
                }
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
        let token = generation
        packetFlow.readPackets { [weak self] packets, protocols in
            guard let self else { return }
            self.stateQueue.async {
                guard token == self.generation, let tun = self.liveHandle() else { return }
                var replies: [Data] = []
                for (packet, family) in zip(packets, protocols) where family.int32Value == AF_INET {
                    guard packet.count >= 20, packet.count <= 65535 else { continue }
                    self.up += UInt64(packet.count)
                    if packet[packet.startIndex + 9] == 6 {
                        packet.withUnsafeBytes { bytes in
                            td_tun_input(tun, bytes.bindMemory(to: UInt8.self).baseAddress!, Int32(bytes.count))
                        }
                    } else if let reply = self.engine.handleIPv4DnsPacket(packet) {
                        replies.append(reply)
                    }
                }
                guard self.write(replies) else { return }
                self.drain()
                if token == self.generation { self.schedulePacketRead() }
            }
        }
    }

    // Bound each turn so a busy connection cannot starve lease checks or control messages.
    private func drain() {
        guard let tun = liveHandle() else { return }
        var packets: [Data] = []
        for _ in 0..<64 {
            let length = buffer.withUnsafeMutableBufferPointer {
                Int(td_tun_read(tun, $0.baseAddress!, Int32($0.count)))
            }
            if length == 0 { break }
            guard length > 0, length <= buffer.count else { return fail(.packetIO) }
            packets.append(Data(buffer.prefix(length)))
        }
        _ = write(packets)
    }

    private func write(_ packets: [Data]) -> Bool {
        guard !packets.isEmpty else { return true }
        guard packetFlow.writePackets(packets, withProtocols: Array(repeating: NSNumber(value: AF_INET), count: packets.count)) else {
            fail(.packetIO)
            return false
        }
        for packet in packets { down += UInt64(packet.count) }
        return true
    }
}
#endif
