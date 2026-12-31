import Foundation

/// Single route entry shared between the Tandem app and the iOS Packet Tunnel extension.
public struct TunnelRoute: Equatable, Sendable {
    public let domain: String
    public let virtualIP: UInt32
    public let deviceHost: String
    public let targetPort: UInt16
    public let path: String
    public let card: String
    public let routeKind: String

    public init(
        domain: String,
        virtualIP: UInt32,
        deviceHost: String,
        targetPort: UInt16,
        path: String,
        card: String,
        routeKind: String
    ) {
        self.domain = SplitDnsEngine.normalizeDomain(domain)
        self.virtualIP = virtualIP
        self.deviceHost = deviceHost
        self.targetPort = targetPort
        self.path = path
        self.card = card
        self.routeKind = routeKind
    }

    public var virtualIPString: String {
        SplitDnsEngine.formatIPv4(virtualIP)
    }
}

/// IPv4 route specification used by the Split-Tunnel policy.
public struct IPv4RouteSpec: Equatable, Sendable {
    public let destination: String
    public let subnetMask: String

    public init(destination: String, subnetMask: String) {
        self.destination = destination
        self.subnetMask = subnetMask
    }
}

/// Platform-neutral Split-Tunnel policy invariants shared by PacketTunnelProvider and tests.
public struct SplitTunnelPolicy: Equatable, Sendable {
    public let tunnelRemoteAddress: String
    public let interfaceAddress: String
    public let subnetMask: String
    public let includedRoutes: [IPv4RouteSpec]
    public let dnsServers: [String]
    public let matchDomains: [String]
    public let matchDomainsNoSearch: Bool
    public let mtu: Int

    public static func make(zone: String) -> SplitTunnelPolicy {
        let normalizedZone = SplitDnsEngine.normalizeZone(zone)
        return SplitTunnelPolicy(
            tunnelRemoteAddress: SplitDnsEngine.virtualDnsIPString,
            interfaceAddress: SplitDnsEngine.virtualInterfaceIPString,
            subnetMask: SplitDnsEngine.virtualSubnetMaskString,
            includedRoutes: [
                IPv4RouteSpec(
                    destination: SplitDnsEngine.virtualNetworkString,
                    subnetMask: SplitDnsEngine.virtualSubnetMaskString
                )
            ],
            dnsServers: [SplitDnsEngine.virtualDnsIPString],
            matchDomains: [normalizedZone],
            matchDomainsNoSearch: true,
            mtu: SplitDnsEngine.defaultMTU
        )
    }
}

/// Decoded virtual TCP packet metadata for TDP2 forwarding and flow tracking.
public struct VirtualTcpPacketInfo: Equatable, Sendable {
    public let srcIP: UInt32
    public let dstIP: UInt32
    public let srcPort: UInt16
    public let dstPort: UInt16
    public let tcpFlags: UInt8
    public let payloadLength: Int
    public let route: TunnelRoute

    /// True when SYN is set and ACK/RST/FIN are clear.
    public var isSynOnly: Bool {
        (tcpFlags & 0x17) == 0x02
    }

    /// True when FIN or RST is set.
    public var isClosing: Bool {
        (tcpFlags & 0x05) != 0
    }
}

/// Deterministic Split-DNS and IPv4/UDP/TCP packet engine for Tandem's 198.18.0.0/16 virtual tunnel.
public struct SplitDnsEngine: Sendable {
    public static let defaultAppGroup = "group.dev.yee94.tandem.mobile"
    public static let defaultRootZone = "tandem"
    public static let defaultMTU = 1400

    public static let virtualCIDR = "198.18.0.0/16"
    public static let virtualNetwork: UInt32 = 0xC612_0000
    public static let virtualSubnetMask: UInt32 = 0xFFFF_0000
    public static let virtualDnsIP: UInt32 = 0xC612_0001
    public static let virtualInterfaceIP: UInt32 = 0xC612_0002

    public static let virtualNetworkString = "198.18.0.0"
    public static let virtualSubnetMaskString = "255.255.0.0"
    public static let virtualDnsIPString = "198.18.0.1"
    public static let virtualInterfaceIPString = "198.18.0.2"

    public static let fnvOffsetBasis: UInt32 = 2166136261 // 0x811C9DC5
    public static let fnvPrime: UInt32 = 16777619         // 0x01000193
    public static let slotBase: UInt32 = 16
    public static let slotCount: UInt32 = 65500
    public static let dnsRecordTTL: UInt32 = 2

    public let rootZone: String
    public let routes: [TunnelRoute]
    private let routesByDomain: [String: TunnelRoute]
    private let routesByIP: [UInt32: TunnelRoute]

    public init(rootZone: String = SplitDnsEngine.defaultRootZone, routes: [TunnelRoute] = []) {
        self.rootZone = Self.normalizeZone(rootZone)
        var deduped: [TunnelRoute] = []
        var byDomain: [String: TunnelRoute] = [:]
        var byIP: [UInt32: TunnelRoute] = [:]
        var usedSlots: Set<UInt32> = []

        for route in routes {
            let domain = Self.normalizeDomain(route.domain)
            guard !domain.isEmpty, byDomain[domain] == nil else { continue }

            let assignedIP: UInt32
            if Self.isAllocatableVirtualIP(route.virtualIP) {
                let candidateSlot = route.virtualIP &- Self.virtualNetwork
                if !usedSlots.contains(candidateSlot) {
                    usedSlots.insert(candidateSlot)
                    assignedIP = route.virtualIP
                } else {
                    let slot = Self.probeSlot(startingAt: Self.baseSlot(for: domain), usedSlots: &usedSlots)
                    assignedIP = Self.virtualNetwork &+ slot
                }
            } else {
                let slot = Self.probeSlot(startingAt: Self.baseSlot(for: domain), usedSlots: &usedSlots)
                assignedIP = Self.virtualNetwork &+ slot
            }

            let resolved = TunnelRoute(
                domain: domain,
                virtualIP: assignedIP,
                deviceHost: route.deviceHost,
                targetPort: route.targetPort,
                path: route.path,
                card: route.card,
                routeKind: route.routeKind
            )
            deduped.append(resolved)
            byDomain[domain] = resolved
            byIP[assignedIP] = resolved
        }

        self.routes = deduped
        self.routesByDomain = byDomain
        self.routesByIP = byIP
    }

    public init(rootZone: String = SplitDnsEngine.defaultRootZone, routesTSV: String) {
        let parsed = Self.parseRoutesTSV(routesTSV)
        self.init(rootZone: rootZone, routes: parsed)
    }

    // MARK: - Domain Normalization & Deterministic Virtual IP Allocation

    public static func normalizeDomain(_ domain: String) -> String {
        var value = domain.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        while value.hasSuffix(".") {
            value.removeLast()
        }
        return value
    }

    public static func normalizeZone(_ zone: String) -> String {
        var value = zone.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        while value.hasPrefix(".") {
            value.removeFirst()
        }
        while value.hasSuffix(".") {
            value.removeLast()
        }
        return value.isEmpty ? defaultRootZone : value
    }

    /// 32-bit FNV-1a hash over UTF-8/ASCII bytes of the given string.
    public static func fnv1a32(_ text: String) -> UInt32 {
        var hash = fnvOffsetBasis
        for byte in text.utf8 {
            hash ^= UInt32(byte)
            hash = hash &* fnvPrime
        }
        return hash
    }

    public static func baseSlot(for domain: String) -> UInt32 {
        let normalized = normalizeDomain(domain)
        let hash = fnv1a32(normalized)
        return (hash % slotCount) + slotBase
    }

    public static func nextSlot(after slot: UInt32) -> UInt32 {
        let offset = slot >= slotBase ? (slot - slotBase) : 0
        return ((offset + 1) % slotCount) + slotBase
    }

    public static func virtualIPv4(for domain: String) -> UInt32 {
        virtualNetwork &+ baseSlot(for: domain)
    }

    public static func virtualIPv4String(for domain: String) -> String {
        formatIPv4(virtualIPv4(for: domain))
    }

    /// Allocates deterministic virtual IPv4 addresses for an ordered domain list with linear probing on collisions.
    public static func allocateVirtualIPv4s(for domains: [String]) -> [String: UInt32] {
        var usedSlots: Set<UInt32> = []
        var result: [String: UInt32] = [:]
        for rawDomain in domains {
            let domain = normalizeDomain(rawDomain)
            guard !domain.isEmpty, result[domain] == nil else { continue }
            let slot = probeSlot(startingAt: baseSlot(for: domain), usedSlots: &usedSlots)
            result[domain] = virtualNetwork &+ slot
        }
        return result
    }

    private static func probeSlot(startingAt initial: UInt32, usedSlots: inout Set<UInt32>) -> UInt32 {
        var slot = initial
        var attempts: UInt32 = 0
        while usedSlots.contains(slot) && attempts < slotCount {
            slot = nextSlot(after: slot)
            attempts += 1
        }
        usedSlots.insert(slot)
        return slot
    }

    public static func isInVirtualCIDR(_ ip: UInt32) -> Bool {
        (ip & virtualSubnetMask) == virtualNetwork
    }

    public static func isAllocatableVirtualIP(_ ip: UInt32) -> Bool {
        guard isInVirtualCIDR(ip) else { return false }
        let slot = ip &- virtualNetwork
        return slot >= slotBase && slot < (slotBase + slotCount)
    }

    public static func formatIPv4(_ ip: UInt32) -> String {
        let a = (ip >> 24) & 0xFF
        let b = (ip >> 16) & 0xFF
        let c = (ip >> 8) & 0xFF
        let d = ip & 0xFF
        return "\(a).\(b).\(c).\(d)"
    }

    public static func parseIPv4(_ text: String) -> UInt32? {
        let parts = text.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var result: UInt32 = 0
        for part in parts {
            guard !part.isEmpty, let octet = UInt32(part), octet <= 255 else { return nil }
            result = (result << 8) | octet
        }
        return result
    }

    // MARK: - Route Table Parsing & Lookup

    /// Parses the seven or eight route columns defined in td_mobile.h.
    public static func parseRoutesTSV(_ tsv: String) -> [TunnelRoute] {
        tsv.split(whereSeparator: \.isNewline).compactMap { line in
            let cols = line.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
            guard (cols.count == 7 || (cols.count == 8 && cols[6] == "alias" && !cols[7].isEmpty)),
                  !cols[0].isEmpty, !cols[2].isEmpty,
                  let ip = parseIPv4(cols[1]), isAllocatableVirtualIP(ip), formatIPv4(ip) == cols[1],
                  let port = UInt16(cols[3]), String(port) == cols[3], !cols[5].isEmpty,
                  port > 0 || cols[6] == "machine",
                  cols[6] == "machine" || cols[6] == "alias" else { return nil }
            return TunnelRoute(domain: cols[0], virtualIP: ip, deviceHost: cols[2], targetPort: port,
                               path: cols[4], card: cols[5], routeKind: cols[6])
        }
    }

    public func isInRootZone(_ domain: String) -> Bool {
        let normalized = Self.normalizeDomain(domain)
        guard !normalized.isEmpty else { return false }
        return normalized == rootZone || normalized.hasSuffix("." + rootZone)
    }

    public func route(forDomain domain: String) -> TunnelRoute? {
        routesByDomain[Self.normalizeDomain(domain)]
    }

    public func route(forVirtualIP ip: UInt32) -> TunnelRoute? {
        routesByIP[ip]
    }

    // MARK: - Wire-Level DNS Handler

    /// Parses a single DNS question and builds a wire-level DNS response per the Tandem Split-DNS contract.
    public func answerDnsQuery(_ query: Data) -> Data? {
        let bytes = [UInt8](query)
        // Minimum DNS packet: 12-byte header + 1-byte root label + 4-byte QTYPE/QCLASS = 17 bytes.
        guard bytes.count >= 17, bytes.count <= 1500 else { return nil }

        // Require standard query: QR == 0 and OPCODE == 0.
        guard (bytes[2] & 0xF8) == 0 else { return nil }
        let qdCount = Self.readUInt16BE(bytes, at: 4)
        let anCount = Self.readUInt16BE(bytes, at: 6)
        let nsCount = Self.readUInt16BE(bytes, at: 8)
        guard qdCount == 1, anCount == 0, nsCount == 0 else { return nil }

        // Parse QNAME labels starting at offset 12.
        var pos = 12
        var labels: [String] = []
        while pos < bytes.count {
            let labelLen = Int(bytes[pos])
            pos += 1
            if labelLen == 0 {
                break
            }
            // Reject compression pointers in query QNAME and oversized labels.
            guard (labelLen & 0xC0) == 0, labelLen <= 63, pos + labelLen <= bytes.count else {
                return nil
            }
            guard let label = String(bytes: bytes[pos..<(pos + labelLen)], encoding: .utf8) else {
                return nil
            }
            labels.append(label.lowercased())
            pos += labelLen
            guard pos <= 267 else { return nil }
        }

        // Need QTYPE (2 bytes) + QCLASS (2 bytes) after terminating zero octet.
        guard !labels.isEmpty, pos + 4 <= bytes.count else { return nil }

        let qtype = Self.readUInt16BE(bytes, at: pos)
        let qclass = Self.readUInt16BE(bytes, at: pos + 2)
        let questionEnd = pos + 4
        let qname = labels.joined(separator: ".")
        let rdBit: UInt8 = bytes[2] & 0x01

        var response = [UInt8]()
        response.reserveCapacity(questionEnd + 16)

        // Transaction ID
        response.append(bytes[0])
        response.append(bytes[1])

        let inZone = isInRootZone(qname)
        let matchedRoute = inZone ? routesByDomain[qname] : nil
        let isIN_A = (qclass == 1 && qtype == 1)

        let flagsHi: UInt8
        let flagsLo: UInt8
        let answerCount: UInt16

        if !inZone {
            // Outside root zone -> REFUSED (rcode 5), AA=0
            flagsHi = 0x80 | rdBit
            flagsLo = 0x05
            answerCount = 0
        } else if let _ = matchedRoute {
            if isIN_A {
                // Matched domain + IN A -> NOERROR (rcode 0), AA=1, 1 answer
                flagsHi = 0x84 | rdBit
                flagsLo = 0x00
                answerCount = 1
            } else {
                // Matched domain + AAAA or other type -> NOERROR (rcode 0), AA=1, 0 answers (NODATA)
                flagsHi = 0x84 | rdBit
                flagsLo = 0x00
                answerCount = 0
            }
        } else {
            // Unknown domain inside root zone -> NXDOMAIN (rcode 3), AA=1
            flagsHi = 0x84 | rdBit
            flagsLo = 0x03
            answerCount = 0
        }

        response.append(flagsHi)
        response.append(flagsLo)
        Self.appendUInt16BE(1, to: &response)            // QDCOUNT
        Self.appendUInt16BE(answerCount, to: &response)  // ANCOUNT
        Self.appendUInt16BE(0, to: &response)            // NSCOUNT
        Self.appendUInt16BE(0, to: &response)            // ARCOUNT

        // Echo original question section verbatim.
        response.append(contentsOf: bytes[12..<questionEnd])

        if answerCount == 1, let route = matchedRoute {
            // Answer RR: pointer to QNAME at offset 12 (0xC00C)
            response.append(0xC0)
            response.append(0x0C)
            Self.appendUInt16BE(1, to: &response)               // TYPE = A
            Self.appendUInt16BE(1, to: &response)               // CLASS = IN
            Self.appendUInt32BE(Self.dnsRecordTTL, to: &response) // TTL = 2s
            Self.appendUInt16BE(4, to: &response)               // RDLENGTH = 4
            Self.appendUInt32BE(route.virtualIP, to: &response) // RDATA
        }

        return Data(response)
    }

    // MARK: - IPv4 + UDP DNS Packet Framing

    /// Validates an IPv4/UDP DNS query addressed to 198.18.0.1:53 and wraps the DNS answer in an IPv4/UDP reply.
    public func handleIPv4DnsPacket(_ packet: Data) -> Data? {
        let bytes = [UInt8](packet)
        guard bytes.count >= 28 else { return nil }

        let version = bytes[0] >> 4
        let ihl = Int(bytes[0] & 0x0F) * 4
        guard version == 4, ihl >= 20, bytes.count >= ihl + 8 else { return nil }

        let totalLen = Int(Self.readUInt16BE(bytes, at: 2))
        guard totalLen >= ihl + 8, totalLen <= bytes.count else { return nil }

        // Ignore non-zero fragment offsets.
        let fragOffset = Self.readUInt16BE(bytes, at: 6) & 0x1FFF
        guard fragOffset == 0 else { return nil }

        // Require UDP (protocol 17).
        guard bytes[9] == 17 else { return nil }

        let srcIP = Self.readUInt32BE(bytes, at: 12)
        let dstIP = Self.readUInt32BE(bytes, at: 16)
        guard dstIP == Self.virtualDnsIP else { return nil }

        let srcPort = Self.readUInt16BE(bytes, at: ihl)
        let dstPort = Self.readUInt16BE(bytes, at: ihl + 2)
        let udpLen = Int(Self.readUInt16BE(bytes, at: ihl + 4))
        guard dstPort == 53, udpLen >= 8, ihl + udpLen <= totalLen else { return nil }

        let dnsQuery = Data(bytes[(ihl + 8)..<(ihl + udpLen)])
        guard let dnsReply = answerDnsQuery(dnsQuery) else { return nil }

        let txID = dnsReply.count >= 2 ? (UInt16(dnsReply[0]) << 8 | UInt16(dnsReply[1])) : 0
        return Self.buildIPv4UdpPacket(
            srcIP: dstIP,
            dstIP: srcIP,
            srcPort: dstPort,
            dstPort: srcPort,
            payload: dnsReply,
            identification: txID
        )
    }

    /// Builds a valid IPv4 + UDP packet with RFC 1071 IPv4 header checksum and RFC 768 UDP checksum.
    public static func buildIPv4UdpPacket(
        srcIP: UInt32,
        dstIP: UInt32,
        srcPort: UInt16,
        dstPort: UInt16,
        payload: Data,
        identification: UInt16 = 0
    ) -> Data {
        let udpLength = 8 + payload.count
        let totalLength = 20 + udpLength

        var ipHeader = [UInt8](repeating: 0, count: 20)
        ipHeader[0] = 0x45 // Version 4, IHL 5 (20 bytes)
        ipHeader[1] = 0x00 // DSCP / ECN
        ipHeader[2] = UInt8((totalLength >> 8) & 0xFF)
        ipHeader[3] = UInt8(totalLength & 0xFF)
        ipHeader[4] = UInt8((identification >> 8) & 0xFF)
        ipHeader[5] = UInt8(identification & 0xFF)
        ipHeader[6] = 0x40 // Don't Fragment
        ipHeader[7] = 0x00
        ipHeader[8] = 64   // TTL
        ipHeader[9] = 17   // UDP
        ipHeader[10] = 0x00
        ipHeader[11] = 0x00
        writeUInt32BE(srcIP, into: &ipHeader, at: 12)
        writeUInt32BE(dstIP, into: &ipHeader, at: 16)

        let ipChecksum = ipv4HeaderChecksum(ipHeader)
        ipHeader[10] = UInt8((ipChecksum >> 8) & 0xFF)
        ipHeader[11] = UInt8(ipChecksum & 0xFF)

        var udpSegment = [UInt8]()
        udpSegment.reserveCapacity(udpLength)
        appendUInt16BE(srcPort, to: &udpSegment)
        appendUInt16BE(dstPort, to: &udpSegment)
        appendUInt16BE(UInt16(udpLength), to: &udpSegment)
        appendUInt16BE(0, to: &udpSegment) // Checksum placeholder
        udpSegment.append(contentsOf: payload)

        let udpChecksum = udpIPv4Checksum(srcIP: srcIP, dstIP: dstIP, udpSegment: udpSegment)
        udpSegment[6] = UInt8((udpChecksum >> 8) & 0xFF)
        udpSegment[7] = UInt8(udpChecksum & 0xFF)

        var packet = Data(capacity: totalLength)
        packet.append(contentsOf: ipHeader)
        packet.append(contentsOf: udpSegment)
        return packet
    }

    /// Computes RFC 1071 one's-complement checksum for an IPv4 header slice.
    public static func ipv4HeaderChecksum(_ header: [UInt8]) -> UInt16 {
        var sum: UInt32 = 0
        var i = 0
        while i + 1 < header.count {
            let word = (UInt32(header[i]) << 8) | UInt32(header[i + 1])
            sum += word
            i += 2
        }
        if i < header.count {
            sum += UInt32(header[i]) << 8
        }
        while (sum >> 16) != 0 {
            sum = (sum & 0xFFFF) + (sum >> 16)
        }
        return ~UInt16(sum & 0xFFFF)
    }

    /// Verifies that an IPv4 packet's header checksum evaluates to 0 under RFC 1071.
    public static func verifyIPv4HeaderChecksum(_ packet: Data) -> Bool {
        let bytes = [UInt8](packet)
        guard bytes.count >= 20 else { return false }
        let version = bytes[0] >> 4
        let ihl = Int(bytes[0] & 0x0F) * 4
        guard version == 4, ihl >= 20, bytes.count >= ihl else { return false }
        return ipv4HeaderChecksum(Array(bytes[0..<ihl])) == 0
    }

    /// Computes RFC 768 UDP checksum over IPv4 pseudo-header and UDP segment.
    public static func udpIPv4Checksum(srcIP: UInt32, dstIP: UInt32, udpSegment: [UInt8]) -> UInt16 {
        var sum: UInt32 = 0
        // IPv4 pseudo-header: srcIP, dstIP, zero + proto(17), udpLength
        sum += (srcIP >> 16) & 0xFFFF
        sum += srcIP & 0xFFFF
        sum += (dstIP >> 16) & 0xFFFF
        sum += dstIP & 0xFFFF
        sum += 17
        sum += UInt32(udpSegment.count)

        var i = 0
        while i + 1 < udpSegment.count {
            let word = (UInt32(udpSegment[i]) << 8) | UInt32(udpSegment[i + 1])
            sum += word
            i += 2
        }
        if i < udpSegment.count {
            sum += UInt32(udpSegment[i]) << 8
        }
        while (sum >> 16) != 0 {
            sum = (sum & 0xFFFF) + (sum >> 16)
        }
        let checksum = ~UInt16(sum & 0xFFFF)
        return checksum == 0 ? 0xFFFF : checksum
    }

    // MARK: - Lightweight Virtual TCP Inspector / Tracker

    /// Inspects an IPv4 TCP packet destined for a mapped 198.18.x.y route.
    public func inspectIPv4TcpPacket(_ packet: Data) -> VirtualTcpPacketInfo? {
        let bytes = [UInt8](packet)
        guard bytes.count >= 40 else { return nil }

        let version = bytes[0] >> 4
        let ihl = Int(bytes[0] & 0x0F) * 4
        guard version == 4, ihl >= 20, bytes.count >= ihl + 20 else { return nil }

        let totalLen = Int(Self.readUInt16BE(bytes, at: 2))
        guard totalLen >= ihl + 20, totalLen <= bytes.count else { return nil }
        guard bytes[9] == 6 else { return nil } // TCP

        let srcIP = Self.readUInt32BE(bytes, at: 12)
        let dstIP = Self.readUInt32BE(bytes, at: 16)
        guard let route = routesByIP[dstIP] else { return nil }

        let tcpHeaderLen = Int(bytes[ihl + 12] >> 4) * 4
        guard tcpHeaderLen >= 20, ihl + tcpHeaderLen <= totalLen else { return nil }

        let srcPort = Self.readUInt16BE(bytes, at: ihl)
        let dstPort = Self.readUInt16BE(bytes, at: ihl + 2)
        let tcpFlags = bytes[ihl + 13]
        let payloadLength = totalLen - (ihl + tcpHeaderLen)

        return VirtualTcpPacketInfo(
            srcIP: srcIP,
            dstIP: dstIP,
            srcPort: srcPort,
            dstPort: dstPort,
            tcpFlags: tcpFlags,
            payloadLength: payloadLength,
            route: route
        )
    }

    /// Extracts an initial IPv4 TCP SYN packet destined for a mapped virtual route for TDP2 forwarding.
    public func extractIPv4TcpSyn(_ packet: Data) -> VirtualTcpPacketInfo? {
        guard let info = inspectIPv4TcpPacket(packet), info.isSynOnly else { return nil }
        return info
    }

    // MARK: - Byte Helpers

    public static func readUInt16BE(_ bytes: [UInt8], at offset: Int) -> UInt16 {
        (UInt16(bytes[offset]) << 8) | UInt16(bytes[offset + 1])
    }

    public static func readUInt32BE(_ bytes: [UInt8], at offset: Int) -> UInt32 {
        (UInt32(bytes[offset]) << 24)
            | (UInt32(bytes[offset + 1]) << 16)
            | (UInt32(bytes[offset + 2]) << 8)
            | UInt32(bytes[offset + 3])
    }

    public static func appendUInt16BE(_ value: UInt16, to out: inout [UInt8]) {
        out.append(UInt8((value >> 8) & 0xFF))
        out.append(UInt8(value & 0xFF))
    }

    public static func appendUInt32BE(_ value: UInt32, to out: inout [UInt8]) {
        out.append(UInt8((value >> 24) & 0xFF))
        out.append(UInt8((value >> 16) & 0xFF))
        out.append(UInt8((value >> 8) & 0xFF))
        out.append(UInt8(value & 0xFF))
    }

    public static func writeUInt32BE(_ value: UInt32, into out: inout [UInt8], at offset: Int) {
        out[offset] = UInt8((value >> 24) & 0xFF)
        out[offset + 1] = UInt8((value >> 16) & 0xFF)
        out[offset + 2] = UInt8((value >> 8) & 0xFF)
        out[offset + 3] = UInt8(value & 0xFF)
    }
}

struct TunnelSnapshot: Decodable {
    let renewal: String?
    let config: String
    let expires: String
    let routes: String
    let zone: String?

    func validated(now: Int64, currentZone: String? = nil) -> (deadline: Int64, dns: SplitDnsEngine, table: String)? {
        let lines = config.split(separator: "\n", omittingEmptySubsequences: false)
        let header = lines.first?.split(separator: "\t", omittingEmptySubsequences: false) ?? []
        guard let zone = zone ?? currentZone, let deadline = Int64(expires), deadline > now,
              !config.utf8.contains(0), !routes.utf8.contains(0),
              header.count == 8, header.allSatisfy({ !$0.isEmpty }),
              header[6].utf8.count == 64, header[6].allSatisfy(\.isHexDigit),
              !zone.isEmpty, zone == SplitDnsEngine.normalizeZone(zone) else { return nil }
        let entries = SplitDnsEngine.parseRoutesTSV(routes)
        let rows = routes.split(whereSeparator: \.isNewline)
        guard entries.count == rows.count,
              Set(entries.map(\.virtualIP)).count == entries.count else { return nil }
        // The verified inbox and the route table may arrive in separate messages.
        let peers = Set(lines.dropFirst().map(String.init))
        let allowed = zip(entries, rows).filter { peers.contains($0.0.card) }
        let dns = SplitDnsEngine(rootZone: zone, routes: allowed.map { $0.0 })
        guard dns.routes.count == allowed.count else { return nil }
        return (deadline, dns, allowed.map { String($0.1) }.joined(separator: "\n"))
    }
}
