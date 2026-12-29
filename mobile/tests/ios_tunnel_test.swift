import Foundation

// Standalone test harness for Tandem's iOS Split-DNS engine, packet framing, and Split-Tunnel invariants.

private var passedTests = 0
private var failedTests = 0

private func check(_ condition: Bool, _ message: String, file: String = #file, line: Int = #line) {
    if condition {
        passedTests += 1
    } else {
        failedTests += 1
        fputs("FAIL [\(file):\(line)]: \(message)\n", stderr)
    }
}

private func referenceVirtualIPv4(_ domain: String) -> (hash: UInt32, slot: UInt32, ip: UInt32) {
    var normalized = domain.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    while normalized.hasSuffix(".") { normalized.removeLast() }
    var hash: UInt64 = 2166136261
    for byte in normalized.utf8 {
        hash = ((hash ^ UInt64(byte)) * 16777619) & 0xFFFF_FFFF
    }
    let hash32 = UInt32(hash)
    let slot = (hash32 % 65500) + 16
    let ip: UInt32 = 0xC612_0000 + slot
    return (hash32, slot, ip)
}

private func buildDnsQuery(
    txID: UInt16,
    domain: String,
    qtype: UInt16,
    qclass: UInt16 = 1,
    includeEdns0Opt: Bool = false
) -> Data {
    var out: [UInt8] = []
    SplitDnsEngine.appendUInt16BE(txID, to: &out)
    out.append(0x01) // RD = 1
    out.append(0x00)
    SplitDnsEngine.appendUInt16BE(1, to: &out) // QDCOUNT
    SplitDnsEngine.appendUInt16BE(0, to: &out) // ANCOUNT
    SplitDnsEngine.appendUInt16BE(0, to: &out) // NSCOUNT
    SplitDnsEngine.appendUInt16BE(includeEdns0Opt ? 1 : 0, to: &out) // ARCOUNT

    for label in domain.split(separator: ".") {
        let bytes = Array(label.utf8)
        out.append(UInt8(bytes.count))
        out.append(contentsOf: bytes)
    }
    out.append(0x00)
    SplitDnsEngine.appendUInt16BE(qtype, to: &out)
    SplitDnsEngine.appendUInt16BE(qclass, to: &out)

    if includeEdns0Opt {
        // Minimal EDNS0 OPT RR (root name 0x00, type 41, UDP payload 4096, ext rcode/ver 0, flags 0, rdlen 0)
        out.append(0x00)
        SplitDnsEngine.appendUInt16BE(41, to: &out)
        SplitDnsEngine.appendUInt16BE(4096, to: &out)
        SplitDnsEngine.appendUInt32BE(0, to: &out)
        SplitDnsEngine.appendUInt16BE(0, to: &out)
    }

    return Data(out)
}

private func buildIPv4TcpPacket(
    srcIP: UInt32,
    dstIP: UInt32,
    srcPort: UInt16,
    dstPort: UInt16,
    flags: UInt8,
    payload: Data = Data()
) -> Data {
    let totalLen = 20 + 20 + payload.count
    var ipHeader = [UInt8](repeating: 0, count: 20)
    ipHeader[0] = 0x45
    ipHeader[2] = UInt8((totalLen >> 8) & 0xFF)
    ipHeader[3] = UInt8(totalLen & 0xFF)
    ipHeader[8] = 64
    ipHeader[9] = 6 // TCP
    SplitDnsEngine.writeUInt32BE(srcIP, into: &ipHeader, at: 12)
    SplitDnsEngine.writeUInt32BE(dstIP, into: &ipHeader, at: 16)
    let checksum = SplitDnsEngine.ipv4HeaderChecksum(ipHeader)
    ipHeader[10] = UInt8((checksum >> 8) & 0xFF)
    ipHeader[11] = UInt8(checksum & 0xFF)

    var tcpHeader = [UInt8](repeating: 0, count: 20)
    tcpHeader[0] = UInt8((srcPort >> 8) & 0xFF)
    tcpHeader[1] = UInt8(srcPort & 0xFF)
    tcpHeader[2] = UInt8((dstPort >> 8) & 0xFF)
    tcpHeader[3] = UInt8(dstPort & 0xFF)
    tcpHeader[12] = 0x50 // Data offset = 5 (20 bytes)
    tcpHeader[13] = flags

    var packet = Data(capacity: totalLen)
    packet.append(contentsOf: ipHeader)
    packet.append(contentsOf: tcpHeader)
    packet.append(payload)
    return packet
}

private func testDeterministicVectors() {
    let domains = ["macbook.tandem", "ai.tandem", "dev.tandem", "nas.tandem", "api.dev.tandem"]
    print("=== Deterministic FNV-1a Virtual IP Vectors ===")
    for domain in domains {
        let ref = referenceVirtualIPv4(domain)
        let actualIP = SplitDnsEngine.virtualIPv4(for: domain)
        let actualSlot = SplitDnsEngine.baseSlot(for: domain)
        let ipStr = SplitDnsEngine.formatIPv4(actualIP)
        print(String(format: "  %-16s -> hash=0x%08X slot=%5u ip=%@", (domain as NSString).utf8String!, ref.hash, ref.slot, ipStr))

        check(actualIP == ref.ip, "IPv4 mismatch for \(domain)")
        check(actualSlot == ref.slot, "Slot mismatch for \(domain)")
        check(SplitDnsEngine.isAllocatableVirtualIP(actualIP), "IPv4 \(ipStr) out of allocatable range")
        check(actualIP != SplitDnsEngine.virtualDnsIP && actualIP != SplitDnsEngine.virtualInterfaceIP, "IPv4 collides with reserved gateway/interface")
    }

    // Case & trailing-dot normalization
    let base = SplitDnsEngine.virtualIPv4(for: "macbook.tandem")
    check(SplitDnsEngine.virtualIPv4(for: "MACBOOK.TANDEM") == base, "Uppercase normalization failed")
    check(SplitDnsEngine.virtualIPv4(for: "macbook.tandem.") == base, "Trailing dot normalization failed")
    check(SplitDnsEngine.virtualIPv4(for: "  MacBook.Tandem.. ") == base, "Whitespace + multi-dot normalization failed")

    // Collision linear probing test: find two distinct domains that hash to the same base slot.
    let targetSlot = SplitDnsEngine.baseSlot(for: "macbook.tandem")
    var collidingDomain: String?
    for i in 0..<250_000 {
        let candidate = "probe-\(i).tandem"
        if SplitDnsEngine.baseSlot(for: candidate) == targetSlot {
            collidingDomain = candidate
            break
        }
    }
    check(collidingDomain != nil, "Failed to find synthetic hash collision partner")
    if let second = collidingDomain {
        let allocated = SplitDnsEngine.allocateVirtualIPv4s(for: ["macbook.tandem", second])
        let firstIP = allocated["macbook.tandem"]
        let secondIP = allocated[second]
        let expectedSecondSlot = ((targetSlot - 16 + 1) % 65500) + 16
        let expectedSecondIP = SplitDnsEngine.virtualNetwork &+ expectedSecondSlot
        print("  collision pair: macbook.tandem (\(SplitDnsEngine.formatIPv4(firstIP ?? 0))) & \(second) -> \(SplitDnsEngine.formatIPv4(secondIP ?? 0))")
        check(firstIP == base, "First colliding domain should keep base IP")
        check(secondIP == expectedSecondIP, "Second colliding domain should linearly probe to next slot")
    }

    // Verify slot wrap-around at upper boundary (65515 -> 16)
    check(SplitDnsEngine.nextSlot(after: 65515) == 16, "Slot wrap-around failed")
    check(SplitDnsEngine.nextSlot(after: 16) == 17, "Slot increment failed")
}

private func testRouteTableAndDnsRoundTrip() {
    let macIP = SplitDnsEngine.virtualIPv4String(for: "macbook.tandem")
    let aiIP = SplitDnsEngine.virtualIPv4String(for: "ai.tandem")
    let devIP = SplitDnsEngine.virtualIPv4String(for: "dev.tandem")

    let tsv = """
    # Tandem Mobile Routes
    macbook.tandem\t\(macIP)\tmacbook\t80\tlan
    ai.tandem\t\(aiIP)\tstudio\t8080\tipv6
    dev.tandem\tauto\tdevbox\t3000\trelay
    """

    let engine = SplitDnsEngine(rootZone: "tandem", routesTSV: tsv)
    check(engine.routes.count == 3, "Expected 3 parsed routes, got \(engine.routes.count)")
    check(engine.route(forDomain: "MACBOOK.TANDEM.")?.virtualIPString == macIP, "Route lookup by domain failed")
    check(engine.route(forDomain: "dev.tandem")?.virtualIPString == devIP, "Auto virtual IP fallback failed")
    if let parsedMac = SplitDnsEngine.parseIPv4(macIP) {
        check(engine.route(forVirtualIP: parsedMac)?.deviceHost == "macbook", "Reverse lookup by virtual IP failed")
    }

    // 1. IN A matched domain (macbook.tandem) with EDNS0 OPT record (as iOS mDNSResponder sends)
    let clientPort: UInt16 = 54321
    let aQuery = buildDnsQuery(txID: 0x1234, domain: "macbook.tandem", qtype: 1, includeEdns0Opt: true)
    let aPacket = SplitDnsEngine.buildIPv4UdpPacket(
        srcIP: SplitDnsEngine.virtualInterfaceIP,
        dstIP: SplitDnsEngine.virtualDnsIP,
        srcPort: clientPort,
        dstPort: 53,
        payload: aQuery,
        identification: 0x1234
    )
    check(SplitDnsEngine.verifyIPv4HeaderChecksum(aPacket), "Query IPv4 checksum should be valid")

    guard let aReply = engine.handleIPv4DnsPacket(aPacket) else {
        check(false, "Expected IPv4/UDP DNS reply for macbook.tandem IN A")
        return
    }
    let aBytes = [UInt8](aReply)
    check(SplitDnsEngine.verifyIPv4HeaderChecksum(aReply), "Reply IPv4 header checksum invalid")
    check(aBytes[0] == 0x45, "Reply IPv4 version/IHL should be 0x45")
    check(aBytes[9] == 17, "Reply protocol should be UDP (17)")
    check(SplitDnsEngine.readUInt32BE(aBytes, at: 12) == SplitDnsEngine.virtualDnsIP, "Reply srcIP must be 198.18.0.1")
    check(SplitDnsEngine.readUInt32BE(aBytes, at: 16) == SplitDnsEngine.virtualInterfaceIP, "Reply dstIP must be 198.18.0.2")
    check(SplitDnsEngine.readUInt16BE(aBytes, at: 20) == 53, "Reply srcPort must be 53")
    check(SplitDnsEngine.readUInt16BE(aBytes, at: 22) == clientPort, "Reply dstPort must match clientPort")

    // Verify UDP checksum on reply
    let udpSlice = Array(aBytes[20..<aBytes.count])
    var udpZeroed = udpSlice
    udpZeroed[6] = 0
    udpZeroed[7] = 0
    let expectedUdpCsum = SplitDnsEngine.udpIPv4Checksum(
        srcIP: SplitDnsEngine.virtualDnsIP,
        dstIP: SplitDnsEngine.virtualInterfaceIP,
        udpSegment: udpZeroed
    )
    let actualUdpCsum = SplitDnsEngine.readUInt16BE(udpSlice, at: 6)
    check(actualUdpCsum == expectedUdpCsum, "Reply UDP checksum mismatch")

    let dns = Array(aBytes[28..<aBytes.count])
    check(SplitDnsEngine.readUInt16BE(dns, at: 0) == 0x1234, "DNS transaction ID not echoed")
    check((dns[2] & 0x84) == 0x84, "DNS QR and AA flags must be set")
    check((dns[3] & 0x0F) == 0, "Expected NOERROR (0) for matched IN A")
    check(SplitDnsEngine.readUInt16BE(dns, at: 4) == 1, "Expected QDCOUNT=1")
    check(SplitDnsEngine.readUInt16BE(dns, at: 6) == 1, "Expected ANCOUNT=1")
    check(SplitDnsEngine.readUInt16BE(dns, at: 10) == 0, "Expected ARCOUNT=0")

    // Last 16 bytes are the compressed A record RR: C0 0C 00 01 00 01 00 00 00 02 00 04 <4-byte IP>
    let rrStart = dns.count - 16
    check(dns[rrStart] == 0xC0 && dns[rrStart + 1] == 0x0C, "Answer name pointer mismatch")
    check(SplitDnsEngine.readUInt16BE(dns, at: rrStart + 2) == 1, "Answer TYPE must be A (1)")
    check(SplitDnsEngine.readUInt16BE(dns, at: rrStart + 4) == 1, "Answer CLASS must be IN (1)")
    check(SplitDnsEngine.readUInt32BE(dns, at: rrStart + 6) == 2, "Answer TTL must be 2s")
    check(SplitDnsEngine.readUInt16BE(dns, at: rrStart + 10) == 4, "Answer RDLENGTH must be 4")
    let answerIP = SplitDnsEngine.readUInt32BE(dns, at: rrStart + 12)
    check(SplitDnsEngine.formatIPv4(answerIP) == macIP, "Answer IP \(SplitDnsEngine.formatIPv4(answerIP)) != \(macIP)")

    // 2. IN AAAA matched domain -> NOERROR with 0 answers (NODATA)
    let aaaaQuery = buildDnsQuery(txID: 0x2222, domain: "AI.TANDEM", qtype: 28)
    let aaaaPacket = SplitDnsEngine.buildIPv4UdpPacket(
        srcIP: SplitDnsEngine.virtualInterfaceIP,
        dstIP: SplitDnsEngine.virtualDnsIP,
        srcPort: 55000,
        dstPort: 53,
        payload: aaaaQuery
    )
    let aaaaReply = engine.handleIPv4DnsPacket(aaaaPacket)
    check(aaaaReply != nil, "Expected reply for AAAA query")
    if let aaaaReply {
        let d = Array([UInt8](aaaaReply)[28...])
        check((d[3] & 0x0F) == 0, "Expected NOERROR for matched AAAA")
        check(SplitDnsEngine.readUInt16BE(d, at: 6) == 0, "Expected ANCOUNT=0 (NODATA) for AAAA")
    }

    // 3. Unknown domain inside root zone -> NXDOMAIN (rcode 3)
    let nxQuery = buildDnsQuery(txID: 0x3333, domain: "missing.tandem", qtype: 1)
    let nxPacket = SplitDnsEngine.buildIPv4UdpPacket(
        srcIP: SplitDnsEngine.virtualInterfaceIP,
        dstIP: SplitDnsEngine.virtualDnsIP,
        srcPort: 55001,
        dstPort: 53,
        payload: nxQuery
    )
    let nxReply = engine.handleIPv4DnsPacket(nxPacket)
    check(nxReply != nil, "Expected reply for unknown in-zone domain")
    if let nxReply {
        let d = Array([UInt8](nxReply)[28...])
        check((d[3] & 0x0F) == 3, "Expected NXDOMAIN (3) for unknown in-zone domain")
        check(SplitDnsEngine.readUInt16BE(d, at: 6) == 0, "Expected ANCOUNT=0 for NXDOMAIN")
    }

    // 4. Out-of-zone domain (example.com) -> REFUSED (rcode 5)
    let refQuery = buildDnsQuery(txID: 0x4444, domain: "example.com", qtype: 1)
    let refPacket = SplitDnsEngine.buildIPv4UdpPacket(
        srcIP: SplitDnsEngine.virtualInterfaceIP,
        dstIP: SplitDnsEngine.virtualDnsIP,
        srcPort: 55002,
        dstPort: 53,
        payload: refQuery
    )
    let refReply = engine.handleIPv4DnsPacket(refPacket)
    check(refReply != nil, "Expected reply for out-of-zone domain")
    if let refReply {
        let d = Array([UInt8](refReply)[28...])
        check((d[3] & 0x0F) == 5, "Expected REFUSED (5) for example.com")
        check(SplitDnsEngine.readUInt16BE(d, at: 6) == 0, "Expected ANCOUNT=0 for REFUSED")
    }

    // 5. Non-198.18.0.1 DNS traffic must be ignored (returns nil)
    let externalDnsPacket = SplitDnsEngine.buildIPv4UdpPacket(
        srcIP: SplitDnsEngine.virtualInterfaceIP,
        dstIP: 0x0808_0808,
        srcPort: 55003,
        dstPort: 53,
        payload: aQuery
    )
    check(engine.handleIPv4DnsPacket(externalDnsPacket) == nil, "External DNS traffic must not be intercepted")
}

private func testVirtualTcpExtraction() {
    let macIP = SplitDnsEngine.virtualIPv4(for: "macbook.tandem")
    let route = TunnelRoute(
        domain: "macbook.tandem",
        virtualIP: macIP,
        deviceHost: "macbook",
        targetPort: 80,
        routeKind: "lan"
    )
    let engine = SplitDnsEngine(rootZone: "tandem", routes: [route])

    let synPacket = buildIPv4TcpPacket(
        srcIP: SplitDnsEngine.virtualInterfaceIP,
        dstIP: macIP,
        srcPort: 49152,
        dstPort: 80,
        flags: 0x02 // SYN
    )
    let synInfo = engine.extractIPv4TcpSyn(synPacket)
    check(synInfo != nil, "Expected TCP SYN extraction to succeed")
    check(synInfo?.route.domain == "macbook.tandem", "TCP SYN domain mismatch")
    check(synInfo?.route.deviceHost == "macbook", "TCP SYN deviceHost mismatch")
    check(synInfo?.route.targetPort == 80, "TCP SYN targetPort mismatch")
    check(synInfo?.route.routeKind == "lan", "TCP SYN routeKind mismatch")
    check(synInfo?.isSynOnly == true, "Expected isSynOnly == true")

    let ackPacket = buildIPv4TcpPacket(
        srcIP: SplitDnsEngine.virtualInterfaceIP,
        dstIP: macIP,
        srcPort: 49152,
        dstPort: 80,
        flags: 0x10 // ACK
    )
    check(engine.extractIPv4TcpSyn(ackPacket) == nil, "ACK-only packet must not match extractIPv4TcpSyn")
    check(engine.inspectIPv4TcpPacket(ackPacket)?.route.domain == "macbook.tandem", "ACK packet should still resolve route")

    let publicPacket = buildIPv4TcpPacket(
        srcIP: SplitDnsEngine.virtualInterfaceIP,
        dstIP: 0x0101_0101,
        srcPort: 49153,
        dstPort: 443,
        flags: 0x02
    )
    check(engine.extractIPv4TcpSyn(publicPacket) == nil, "Public IP TCP packet must not resolve a virtual route")
}

private func testSplitTunnelPolicyInvariants() {
    let policy = SplitTunnelPolicy.make(zone: "tandem")
    check(policy.tunnelRemoteAddress == "198.18.0.1", "tunnelRemoteAddress must be 198.18.0.1")
    check(policy.interfaceAddress == "198.18.0.2", "interfaceAddress must be 198.18.0.2")
    check(policy.subnetMask == "255.255.0.0", "subnetMask must be 255.255.0.0")
    check(policy.includedRoutes == [IPv4RouteSpec(destination: "198.18.0.0", subnetMask: "255.255.0.0")], "includedRoutes must contain ONLY 198.18.0.0/16")
    check(!policy.includedRoutes.contains(where: { $0.destination == "0.0.0.0" }), "Split-Tunnel must NEVER include default route 0.0.0.0/0")
    check(policy.dnsServers == ["198.18.0.1"], "dnsServers must be [198.18.0.1]")
    check(policy.matchDomains == ["tandem"], "matchDomains must equal [zone]")
    check(policy.matchDomainsNoSearch == true, "matchDomainsNoSearch must be true")
    check(policy.mtu == 1400, "mtu must be 1400")

    let customPolicy = SplitTunnelPolicy.make(zone: "  .My.Lab. ")
    check(customPolicy.matchDomains == ["my.lab"], "Custom root zone normalization failed")
}

@main
struct IosTunnelTestRunner {
    static func main() {
        testDeterministicVectors()
        testRouteTableAndDnsRoundTrip()
        testVirtualTcpExtraction()
        testSplitTunnelPolicyInvariants()

        print("iOS Tunnel Test Summary: \(passedTests) passed, \(failedTests) failed")
        if failedTests > 0 {
            exit(1)
        }
    }
}
