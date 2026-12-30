import dev.yee94.tandem.SplitDnsEngine;
import dev.yee94.tandem.SplitDnsEngine.RouteEntry;
import dev.yee94.tandem.SplitDnsEngine.SplitTunnelConfig;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Pure Java unit & IPv4/UDP/DNS packet integration tests for Android SplitDnsEngine.
 * Zero external test framework dependencies; exits non-zero on any failure.
 */
public final class AndroidSplitDnsTest {
    private static int passed = 0;
    private static int failed = 0;

    public static void main(String[] args) {
        runTest("testFnv1aDeterministicMappingAndNormalization", AndroidSplitDnsTest::testFnv1aDeterministicMappingAndNormalization);
        runTest("testCollisionLinearProbingAndWrapAround", AndroidSplitDnsTest::testCollisionLinearProbingAndWrapAround);
        runTest("testRouteTsvParsingSerializationAndLookup", AndroidSplitDnsTest::testRouteTsvParsingSerializationAndLookup);
        runTest("testIPv4UdpDnsRoundTrip", AndroidSplitDnsTest::testIPv4UdpDnsRoundTrip);
        runTest("testSplitTunnelConfigInvariantsAndCustomZone", AndroidSplitDnsTest::testSplitTunnelConfigInvariantsAndCustomZone);

        System.out.println("SUMMARY passed=" + passed + " failed=" + failed);
        if (failed > 0) {
            System.exit(1);
        }
    }

    private static void runTest(String name, Runnable body) {
        try {
            body.run();
            passed++;
            System.out.println("[PASS] " + name);
        } catch (Throwable t) {
            failed++;
            System.err.println("[FAIL] " + name + ": " + t.getMessage());
            t.printStackTrace(System.err);
        }
    }

    private static void assertTrue(boolean cond, String msg) {
        if (!cond) {
            throw new AssertionError(msg);
        }
    }

    private static void assertEquals(Object expected, Object actual, String msg) {
        if (expected == null ? actual != null : !expected.equals(actual)) {
            throw new AssertionError(msg + " (expected=" + expected + ", actual=" + actual + ")");
        }
    }

    private static void assertEqualsInt(int expected, int actual, String msg) {
        if (expected != actual) {
            throw new AssertionError(msg + " (expected=" + expected + ", actual=" + actual + ")");
        }
    }

    private static long referenceFnv1a32(String s) {
        long h = 2166136261L;
        for (byte b : s.getBytes(StandardCharsets.UTF_8)) {
            h = ((h ^ (b & 0xFFL)) * 16777619L) & 0xFFFFFFFFL;
        }
        return h;
    }

    private static void testFnv1aDeterministicMappingAndNormalization() {
        String[] vectors = {"macbook.tandem", "ai.tandem", "dev.tandem"};
        for (String domain : vectors) {
            long refHash = referenceFnv1a32(domain);
            int refSlot = (int) ((refHash % 65500L) + 16L);
            int refIp = 0xC6120000 | refSlot;
            String refIpStr = SplitDnsEngine.formatIpv4(refIp);

            assertEquals(refHash, SplitDnsEngine.fnv1a32(domain), "FNV-1a hash mismatch for " + domain);
            assertEqualsInt(refSlot, SplitDnsEngine.slotForDomain(domain), "Slot mismatch for " + domain);
            assertEqualsInt(refIp, SplitDnsEngine.virtualIpForDomain(domain), "IPv4 int mismatch for " + domain);
            assertEquals(refIpStr, SplitDnsEngine.virtualIpStringForDomain(domain), "IPv4 str mismatch for " + domain);

            // Range safety: slot in [16, 65515], never gateway (.0.1) or interface (.0.2)
            assertTrue(refSlot >= 16 && refSlot < 16 + 65500, "Slot out of safe range for " + domain);
            assertTrue(refIp != SplitDnsEngine.VIRTUAL_DNS_IP_INT, "Must never collide with DNS IP");
            assertTrue(refIp != SplitDnsEngine.VIRTUAL_INTERFACE_IP_INT, "Must never collide with interface IP");

            // Case & trailing dot normalization parity
            String upper = domain.toUpperCase();
            String trailingDot = domain + ".";
            String upperMultiDot = "  " + upper + "..  ";
            assertEqualsInt(refIp, SplitDnsEngine.virtualIpForDomain(upper), "Uppercase normalization failed for " + domain);
            assertEqualsInt(refIp, SplitDnsEngine.virtualIpForDomain(trailingDot), "Trailing dot normalization failed for " + domain);
            assertEqualsInt(refIp, SplitDnsEngine.virtualIpForDomain(upperMultiDot), "Trim/multi-dot normalization failed for " + domain);

            // Print exact parity vector for cross-platform verification with Blood & Swift
            System.out.println("PARITY " + domain + "=" + refIpStr);
        }
    }

    private static void testCollisionLinearProbingAndWrapAround() {
        String domain = "macbook.tandem";
        int naturalSlot = SplitDnsEngine.slotForDomain(domain);
        int expectedProbedSlot = SplitDnsEngine.nextSlot(naturalSlot);
        int expectedSecondProbe = SplitDnsEngine.nextSlot(expectedProbedSlot);

        Set<Integer> occupied = new HashSet<>();
        occupied.add(naturalSlot);
        occupied.add(expectedProbedSlot);

        Map<String, Integer> allocated = SplitDnsEngine.allocateVirtualIps(Arrays.asList(domain, "ai.tandem"), occupied);
        assertEqualsInt(
                SplitDnsEngine.ipv4ForSlot(expectedSecondProbe),
                allocated.get(domain),
                "Linear probing must skip occupied slots deterministically");

        // Verify wrap-around at upper boundary: slot 65515 -> 16
        assertEqualsInt(16, SplitDnsEngine.nextSlot(16 + 65500 - 1), "Wrap-around from last slot must return 16");
        assertEqualsInt(17, SplitDnsEngine.nextSlot(16), "Next slot after 16 must be 17");
    }

    private static void testRouteTsvParsingSerializationAndLookup() {
        String macIp = SplitDnsEngine.virtualIpStringForDomain("macbook.tandem");
        String aiIp = SplitDnsEngine.virtualIpStringForDomain("ai.tandem");
        String devIp = SplitDnsEngine.virtualIpStringForDomain("dev.tandem");

        String tsv = "macbook.tandem\t" + macIp + "\tmacbook\t80\tlan\n"
                + "AI.TANDEM.\tauto\tai-server\t8080\tdirect\n"
                + "dev.tandem\t\tdev-node\t3000\trelay\n";

        SplitDnsEngine engine = new SplitDnsEngine("tandem", tsv);
        List<RouteEntry> routes = engine.getRoutes();
        assertEqualsInt(3, routes.size(), "Expected 3 parsed routes");

        RouteEntry mac = engine.lookupRouteByDomain("MACBOOK.TANDEM.");
        assertTrue(mac != null, "macbook.tandem lookup must succeed");
        assertEquals(macIp, mac.virtualIpString, "macbook virtual IP mismatch");
        assertEquals("macbook", mac.deviceHost, "macbook deviceHost mismatch");
        assertEqualsInt(80, mac.targetPort, "macbook targetPort mismatch");
        assertEquals("lan", mac.routeKind, "macbook routeKind mismatch");

        RouteEntry ai = engine.lookupRouteByIp(SplitDnsEngine.parseIpv4(aiIp));
        assertTrue(ai != null, "ai.tandem lookup by IP must succeed");
        assertEquals("ai.tandem", ai.domain, "ai domain normalization mismatch");
        assertEqualsInt(8080, ai.targetPort, "ai targetPort mismatch");
        assertEquals("direct", ai.routeKind, "ai routeKind mismatch");

        RouteEntry dev = engine.lookupRouteByIp(SplitDnsEngine.parseIpv4(devIp));
        assertTrue(dev != null, "dev.tandem lookup by IP must succeed");
        assertEquals("relay", dev.routeKind, "dev routeKind mismatch");

        // Round-trip TSV serialization
        String serialized = engine.serializeRoutes();
        List<RouteEntry> reparsed = SplitDnsEngine.parseRoutesTsv(serialized);
        assertEqualsInt(3, reparsed.size(), "Round-trip reparsed route count mismatch");
        assertEquals(serialized, SplitDnsEngine.serializeRoutesTsv(reparsed), "Round-trip TSV must be canonical");
        String full = "macbook.tandem\t" + macIp + "\tmacbook\t80\tlan\tcard1\tmachine\n"
                + "ai.tandem\t" + aiIp + "\tmacbook\t8080\tdirect\tcard1\talias";
        engine.setRoutesTsv(full);
        assertEquals(full, engine.serializeRoutes(), "native route table must retain all seven fields");
        assertEquals("card1", engine.lookupRouteByDomain("ai.tandem").card, "peer card");
        assertEquals("machine", engine.lookupRouteByDomain("macbook.tandem").kind, "machine route");
    }

    private static void testIPv4UdpDnsRoundTrip() {
        String macIpStr = SplitDnsEngine.virtualIpStringForDomain("macbook.tandem");
        int macIpInt = SplitDnsEngine.virtualIpForDomain("macbook.tandem");
        String routesTsv = "macbook.tandem\t" + macIpStr + "\tmacbook\t80\tlan\n"
                + "ai.tandem\tauto\tai\t8080\tdirect";
        SplitDnsEngine engine = new SplitDnsEngine("tandem", routesTsv);

        int clientIp = SplitDnsEngine.VIRTUAL_INTERFACE_IP_INT;
        int dnsIp = SplitDnsEngine.VIRTUAL_DNS_IP_INT;
        int clientPort = 54321;

        // 1. IN A hit for macbook.tandem (with mixed case in question)
        byte[] hitQuery = buildIPv4UdpPacket(clientIp, dnsIp, clientPort, 53,
                buildDnsQuery(0x1A2B, "MacBook.Tandem", SplitDnsEngine.DNS_TYPE_A, SplitDnsEngine.DNS_CLASS_IN));
        byte[] hitReply = engine.handleIPv4DnsPacket(hitQuery);
        assertTrue(hitReply != null, "Expected IPv4/UDP reply for macbook.tandem A query");

        verifyIPv4UdpHeaders(hitReply, dnsIp, clientIp, 53, clientPort);
        byte[] hitDns = extractDnsPayload(hitReply);
        assertEqualsInt(0x1A2B, SplitDnsEngine.readU16BE(hitDns, 0), "DNS TxID mismatch");
        assertEqualsInt(0x85, hitDns[2] & 0xFF, "DNS flags byte 2 must have QR=1, AA=1, RD=1");
        assertEqualsInt(SplitDnsEngine.RCODE_NOERROR, hitDns[3] & 0x0F, "Expected NOERROR rcode");
        assertEqualsInt(1, SplitDnsEngine.readU16BE(hitDns, 4), "QDCOUNT must be 1");
        assertEqualsInt(1, SplitDnsEngine.readU16BE(hitDns, 6), "ANCOUNT must be 1");

        // Verify A record fields at the end (last 16 bytes)
        int ansOff = hitDns.length - 16;
        assertEqualsInt(0xC00C, SplitDnsEngine.readU16BE(hitDns, ansOff), "Answer name pointer must be 0xC00C");
        assertEqualsInt(SplitDnsEngine.DNS_TYPE_A, SplitDnsEngine.readU16BE(hitDns, ansOff + 2), "Answer type must be A");
        assertEqualsInt(SplitDnsEngine.DNS_CLASS_IN, SplitDnsEngine.readU16BE(hitDns, ansOff + 4), "Answer class must be IN");
        assertEqualsInt(2, SplitDnsEngine.readU32BE(hitDns, ansOff + 6), "Answer TTL must be 2s");
        assertEqualsInt(4, SplitDnsEngine.readU16BE(hitDns, ansOff + 10), "Answer RDLENGTH must be 4");
        assertEqualsInt(macIpInt, SplitDnsEngine.readU32BE(hitDns, ansOff + 12), "Answer IPv4 mismatch");

        // 2. IN AAAA for matched domain -> NOERROR with 0 answers (NODATA)
        byte[] aaaaQuery = buildIPv4UdpPacket(clientIp, dnsIp, clientPort, 53,
                buildDnsQuery(0x2233, "macbook.tandem", SplitDnsEngine.DNS_TYPE_AAAA, SplitDnsEngine.DNS_CLASS_IN));
        byte[] aaaaReply = engine.handleIPv4DnsPacket(aaaaQuery);
        assertTrue(aaaaReply != null, "Expected reply for AAAA query");
        verifyIPv4UdpHeaders(aaaaReply, dnsIp, clientIp, 53, clientPort);
        byte[] aaaaDns = extractDnsPayload(aaaaReply);
        assertEqualsInt(SplitDnsEngine.RCODE_NOERROR, aaaaDns[3] & 0x0F, "AAAA on matched domain must return NOERROR");
        assertEqualsInt(0, SplitDnsEngine.readU16BE(aaaaDns, 6), "AAAA on matched domain must return 0 answers (NODATA)");

        // 3. Unknown domain inside root zone -> NXDOMAIN (rcode 3)
        byte[] nxQuery = buildIPv4UdpPacket(clientIp, dnsIp, clientPort, 53,
                buildDnsQuery(0x3344, "missing.tandem", SplitDnsEngine.DNS_TYPE_A, SplitDnsEngine.DNS_CLASS_IN));
        byte[] nxReply = engine.handleIPv4DnsPacket(nxQuery);
        assertTrue(nxReply != null, "Expected reply for unknown domain inside root zone");
        verifyIPv4UdpHeaders(nxReply, dnsIp, clientIp, 53, clientPort);
        byte[] nxDns = extractDnsPayload(nxReply);
        assertEqualsInt(SplitDnsEngine.RCODE_NXDOMAIN, nxDns[3] & 0x0F, "Unknown in-zone domain must return NXDOMAIN");
        assertEqualsInt(0, SplitDnsEngine.readU16BE(nxDns, 6), "NXDOMAIN must have 0 answers");

        // 4. Domain outside root zone -> REFUSED (rcode 5)
        byte[] refusedQuery = buildIPv4UdpPacket(clientIp, dnsIp, clientPort, 53,
                buildDnsQuery(0x4455, "example.com", SplitDnsEngine.DNS_TYPE_A, SplitDnsEngine.DNS_CLASS_IN));
        byte[] refusedReply = engine.handleIPv4DnsPacket(refusedQuery);
        assertTrue(refusedReply != null, "Expected reply for out-of-zone domain");
        verifyIPv4UdpHeaders(refusedReply, dnsIp, clientIp, 53, clientPort);
        byte[] refusedDns = extractDnsPayload(refusedReply);
        assertEqualsInt(SplitDnsEngine.RCODE_REFUSED, refusedDns[3] & 0x0F, "Out-of-zone domain must return REFUSED");
        assertEqualsInt(0, SplitDnsEngine.readU16BE(refusedDns, 6), "REFUSED must have 0 answers");
        refusedDns[3] = (byte)0x80;
        byte[] forwarded = SplitDnsEngine.wrapDnsReply(clientIp, clientPort, refusedDns);
        verifyIPv4UdpHeaders(forwarded, dnsIp, clientIp, 53, clientPort);
        assertTrue(Arrays.equals(refusedDns, extractDnsPayload(forwarded)), "forwarded DNS bytes");
        refusedQuery[6] = 0x20;
        assertTrue(engine.handleIPv4DnsPacket(refusedQuery) == null, "do not forward fragments");

        // 5. Non-DNS packet (wrong destination IP or wrong port) -> ignored (null)
        byte[] wrongDstIp = buildIPv4UdpPacket(clientIp, SplitDnsEngine.parseIpv4("8.8.8.8"), clientPort, 53,
                buildDnsQuery(0x5566, "macbook.tandem", SplitDnsEngine.DNS_TYPE_A, SplitDnsEngine.DNS_CLASS_IN));
        assertTrue(engine.handleIPv4DnsPacket(wrongDstIp) == null, "Packet to 8.8.8.8 must be ignored");

        byte[] wrongPort = buildIPv4UdpPacket(clientIp, dnsIp, clientPort, 5353,
                buildDnsQuery(0x5566, "macbook.tandem", SplitDnsEngine.DNS_TYPE_A, SplitDnsEngine.DNS_CLASS_IN));
        assertTrue(engine.handleIPv4DnsPacket(wrongPort) == null, "Packet to non-53 port must be ignored");
    }

    private static void testSplitTunnelConfigInvariantsAndCustomZone() {
        SplitDnsEngine engine = new SplitDnsEngine("tandem", "");
        SplitTunnelConfig cfg = engine.getSplitTunnelConfig();

        assertEquals("198.18.0.2", cfg.interfaceAddress, "Interface IP must be 198.18.0.2");
        assertEqualsInt(16, cfg.prefixLength, "Interface prefix must be /16");
        assertEquals("198.18.0.0", cfg.routeNetwork, "Route network must be 198.18.0.0");
        assertEqualsInt(16, cfg.routePrefix, "Route prefix must be /16");
        assertTrue(!"0.0.0.0".equals(cfg.routeNetwork) && cfg.routePrefix != 0, "Split-tunnel MUST NEVER install default route 0.0.0.0/0");
        assertEquals("198.18.0.1", cfg.dnsServer, "DNS server must be 198.18.0.1");
        assertEquals("tandem", cfg.searchDomain, "Search domain must match root zone");
        assertEqualsInt(1400, cfg.mtu, "MTU must be 1400");

        // Custom root zone behavior
        engine.updateConfig(".MyHome.", "nas.myhome\tauto\tnas-box\t443\tlan");
        SplitTunnelConfig customCfg = engine.getSplitTunnelConfig();
        assertEquals("myhome", customCfg.searchDomain, "Custom zone must be normalized");
        assertTrue(engine.isInRootZone("nas.myhome"), "nas.myhome must be in custom zone");
        assertTrue(!engine.isInRootZone("macbook.tandem"), "macbook.tandem must be outside custom zone");

        byte[] customHit = engine.answerDnsQuery(buildDnsQuery(0x7788, "nas.myhome", SplitDnsEngine.DNS_TYPE_A, SplitDnsEngine.DNS_CLASS_IN));
        assertTrue(customHit != null, "Expected answer for custom zone hit");
        assertEqualsInt(SplitDnsEngine.RCODE_NOERROR, customHit[3] & 0x0F, "Expected NOERROR for custom zone hit");
        assertEqualsInt(1, SplitDnsEngine.readU16BE(customHit, 6), "Expected 1 answer for custom zone hit");

        byte[] oldZoneRefused = engine.answerDnsQuery(buildDnsQuery(0x7789, "macbook.tandem", SplitDnsEngine.DNS_TYPE_A, SplitDnsEngine.DNS_CLASS_IN));
        assertTrue(oldZoneRefused != null, "Expected REFUSED for old zone");
        assertEqualsInt(SplitDnsEngine.RCODE_REFUSED, oldZoneRefused[3] & 0x0F, "Old zone must return REFUSED");
    }

    // ---- Test Packet Construction & Verification Helpers ----

    private static byte[] buildDnsQuery(int txId, String domain, int qType, int qClass) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write((txId >>> 8) & 0xFF);
        out.write(txId & 0xFF);
        out.write(0x01); // RD = 1
        out.write(0x00);
        out.write(0x00);
        out.write(0x01); // QDCOUNT = 1
        out.write(0x00);
        out.write(0x00); // ANCOUNT = 0
        out.write(0x00);
        out.write(0x00); // NSCOUNT = 0
        out.write(0x00);
        out.write(0x00); // ARCOUNT = 0

        for (String label : domain.split("\\.")) {
            byte[] bytes = label.getBytes(StandardCharsets.UTF_8);
            out.write(bytes.length);
            out.write(bytes, 0, bytes.length);
        }
        out.write(0x00);
        out.write((qType >>> 8) & 0xFF);
        out.write(qType & 0xFF);
        out.write((qClass >>> 8) & 0xFF);
        out.write(qClass & 0xFF);
        return out.toByteArray();
    }

    private static byte[] buildIPv4UdpPacket(int srcIp, int dstIp, int srcPort, int dstPort, byte[] payload) {
        int ipHeaderLen = 20;
        int udpLen = 8 + payload.length;
        int totalLen = ipHeaderLen + udpLen;
        byte[] packet = new byte[totalLen];

        packet[0] = 0x45;
        packet[1] = 0x00;
        SplitDnsEngine.writeU16BE(packet, 2, totalLen);
        SplitDnsEngine.writeU16BE(packet, 4, 0x1234);
        packet[6] = 0x40;
        packet[7] = 0x00;
        packet[8] = 64;
        packet[9] = 17;
        SplitDnsEngine.writeU32BE(packet, 12, srcIp);
        SplitDnsEngine.writeU32BE(packet, 16, dstIp);
        int ipChecksum = SplitDnsEngine.computeIPv4Checksum(packet, 0, ipHeaderLen);
        SplitDnsEngine.writeU16BE(packet, 10, ipChecksum);

        SplitDnsEngine.writeU16BE(packet, ipHeaderLen, srcPort);
        SplitDnsEngine.writeU16BE(packet, ipHeaderLen + 2, dstPort);
        SplitDnsEngine.writeU16BE(packet, ipHeaderLen + 4, udpLen);
        System.arraycopy(payload, 0, packet, ipHeaderLen + 8, payload.length);
        int udpChecksum = SplitDnsEngine.computeUdpChecksum(packet, ipHeaderLen, udpLen);
        SplitDnsEngine.writeU16BE(packet, ipHeaderLen + 6, udpChecksum);
        return packet;
    }

    private static void verifyIPv4UdpHeaders(byte[] packet, int expectedSrcIp, int expectedDstIp, int expectedSrcPort, int expectedDstPort) {
        assertTrue(packet.length >= 28, "Reply packet too short");
        assertEqualsInt(4, (packet[0] >>> 4) & 0x0F, "Reply IP version must be 4");
        int ihl = (packet[0] & 0x0F) * 4;
        assertEqualsInt(20, ihl, "Reply IHL must be 20");
        assertEqualsInt(packet.length, SplitDnsEngine.readU16BE(packet, 2), "Reply IP total length mismatch");
        assertEqualsInt(17, packet[9] & 0xFF, "Reply protocol must be UDP (17)");
        assertEqualsInt(expectedSrcIp, SplitDnsEngine.readU32BE(packet, 12), "Reply source IP mismatch");
        assertEqualsInt(expectedDstIp, SplitDnsEngine.readU32BE(packet, 16), "Reply destination IP mismatch");

        // RFC 1071 verification: checksum over header including checksum field must equal 0
        assertEqualsInt(0, SplitDnsEngine.computeIPv4Checksum(packet, 0, ihl), "Invalid RFC 1071 IPv4 header checksum");

        assertEqualsInt(expectedSrcPort, SplitDnsEngine.readU16BE(packet, ihl), "Reply UDP src port mismatch");
        assertEqualsInt(expectedDstPort, SplitDnsEngine.readU16BE(packet, ihl + 2), "Reply UDP dst port mismatch");
        int udpLen = SplitDnsEngine.readU16BE(packet, ihl + 4);
        assertEqualsInt(packet.length - ihl, udpLen, "Reply UDP length mismatch");

        int storedUdpChecksum = SplitDnsEngine.readU16BE(packet, ihl + 6);
        int recomputedUdpChecksum = SplitDnsEngine.computeUdpChecksum(packet, ihl, udpLen);
        assertEqualsInt(recomputedUdpChecksum, storedUdpChecksum, "Reply UDP checksum mismatch");
    }

    private static byte[] extractDnsPayload(byte[] packet) {
        int ihl = (packet[0] & 0x0F) * 4;
        int dnsLen = packet.length - ihl - 8;
        byte[] dns = new byte[dnsLen];
        System.arraycopy(packet, ihl + 8, dns, 0, dnsLen);
        return dns;
    }
}
