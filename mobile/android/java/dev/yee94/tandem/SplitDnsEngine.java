package dev.yee94.tandem;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Pure Java Split-DNS and IPv4/UDP packet engine for Tandem Android Split-Tunnel VPN.
 *
 * Depends strictly on standard java.* packages so it compiles and runs both on
 * Android API 28+ and on desktop JDK for unit and packet integration tests.
 *
 * Contract (mobile/CONTRACT.md Section 2):
 * - Virtual CIDR: 198.18.0.0/16
 * - Virtual DNS / Gateway: 198.18.0.1 (0xC6120001)
 * - Virtual Interface: 198.18.0.2 (0xC6120002)
 * - FNV-1a 32-bit hash -> slot = (hash % 65500) + 16 -> IPv4 0xC6120000 | slot
 */
public final class SplitDnsEngine {
    public static final String DEFAULT_ZONE = "tandem";
    public static final String VIRTUAL_CIDR = "198.18.0.0/16";
    public static final String VIRTUAL_NETWORK = "198.18.0.0";
    public static final int VIRTUAL_PREFIX_LENGTH = 16;
    public static final String VIRTUAL_DNS_IP = "198.18.0.1";
    public static final int VIRTUAL_DNS_IP_INT = 0xC6120001;
    public static final String VIRTUAL_INTERFACE_IP = "198.18.0.2";
    public static final int VIRTUAL_INTERFACE_IP_INT = 0xC6120002;
    public static final int VIRTUAL_IP_BASE = 0xC6120000;
    public static final int SLOT_MIN = 16;
    public static final int SLOT_COUNT = 65500;
    public static final int DEFAULT_MTU = 1400;

    public static final int DNS_PORT = 53;
    public static final int DNS_TTL_SECONDS = 2;
    public static final int DNS_TYPE_A = 1;
    public static final int DNS_TYPE_AAAA = 28;
    public static final int DNS_CLASS_IN = 1;

    public static final int RCODE_NOERROR = 0;
    public static final int RCODE_NXDOMAIN = 3;
    public static final int RCODE_REFUSED = 5;

    private static final long FNV_OFFSET_BASIS = 2166136261L;
    private static final long FNV_PRIME = 16777619L;

    /** Immutable split-tunnel VPN configuration exported to Android VpnService.Builder. */
    public static final class SplitTunnelConfig {
        public final String interfaceAddress;
        public final int prefixLength;
        public final String routeNetwork;
        public final int routePrefix;
        public final String dnsServer;
        public final String searchDomain;
        public final int mtu;

        public SplitTunnelConfig(
                String interfaceAddress,
                int prefixLength,
                String routeNetwork,
                int routePrefix,
                String dnsServer,
                String searchDomain,
                int mtu) {
            this.interfaceAddress = interfaceAddress;
            this.prefixLength = prefixLength;
            this.routeNetwork = routeNetwork;
            this.routePrefix = routePrefix;
            this.dnsServer = dnsServer;
            this.searchDomain = searchDomain;
            this.mtu = mtu;
        }
    }

    /** Single virtual domain route entry matching tandem.routes TSV schema. */
    public static final class RouteEntry {
        public final String domain;
        public final int virtualIp;
        public final String virtualIpString;
        public final String deviceHost;
        public final int targetPort;
        public final String routeKind;
        public final String card, kind, targetHost;

        public RouteEntry(
                String domain,
                int virtualIp,
                String deviceHost,
                int targetPort,
                String routeKind) {
            this(domain, virtualIp, deviceHost, targetPort, routeKind, "", "", "");
        }

        RouteEntry(String domain, int virtualIp, String deviceHost, int targetPort,
                   String routeKind, String card, String kind, String targetHost) {
            this.card = card;
            this.kind = kind;
            this.targetHost = targetHost == null ? "" : targetHost.trim();
            this.domain = normalizeDomain(domain);
            this.virtualIp = virtualIp;
            this.virtualIpString = formatIpv4(virtualIp);
            this.deviceHost = deviceHost == null ? "" : deviceHost.trim();
            this.targetPort = targetPort;
            this.routeKind = (routeKind == null || routeKind.trim().isEmpty()) ? "unknown" : routeKind.trim();
        }

        public String toTsvLine() {
            return domain + "\t" + virtualIpString + "\t" + deviceHost + "\t" + targetPort + "\t" + routeKind
                    + (kind.isEmpty() ? "" : "\t" + card + "\t" + kind
                    + (targetHost.isEmpty() ? "" : "\t" + targetHost));
        }
    }

    private static final class RouteTable {
        final String zone;
        final List<RouteEntry> routes;
        final Map<String, RouteEntry> byDomain;
        final Map<Integer, RouteEntry> byIp;

        RouteTable(String zone, List<RouteEntry> routes) {
            this.zone = normalizeZone(zone);
            List<RouteEntry> copy = new ArrayList<>(routes);
            this.routes = Collections.unmodifiableList(copy);
            Map<String, RouteEntry> domainMap = new HashMap<>(copy.size() * 2 + 1);
            Map<Integer, RouteEntry> ipMap = new HashMap<>(copy.size() * 2 + 1);
            for (RouteEntry entry : copy) {
                domainMap.put(entry.domain, entry);
                ipMap.put(entry.virtualIp, entry);
            }
            this.byDomain = Collections.unmodifiableMap(domainMap);
            this.byIp = Collections.unmodifiableMap(ipMap);
        }
    }

    private volatile RouteTable table;

    public SplitDnsEngine() {
        this(DEFAULT_ZONE, "");
    }

    public SplitDnsEngine(String rootZone) {
        this(rootZone, "");
    }

    public SplitDnsEngine(String rootZone, String routesTsv) {
        List<RouteEntry> parsed = parseRoutesTsv(routesTsv);
        this.table = new RouteTable(rootZone, parsed);
    }

    public synchronized void updateConfig(String rootZone, String routesTsv) {
        List<RouteEntry> parsed = parseRoutesTsv(routesTsv);
        this.table = new RouteTable(rootZone, parsed);
    }

    public synchronized void setRootZone(String rootZone) {
        RouteTable current = this.table;
        this.table = new RouteTable(rootZone, current.routes);
    }

    public synchronized void setRoutesTsv(String routesTsv) {
        RouteTable current = this.table;
        this.table = new RouteTable(current.zone, parseRoutesTsv(routesTsv));
    }

    public synchronized void setRoutes(List<RouteEntry> routes) {
        RouteTable current = this.table;
        this.table = new RouteTable(current.zone, routes == null ? Collections.emptyList() : routes);
    }

    public String getRootZone() {
        return table.zone;
    }

    public List<RouteEntry> getRoutes() {
        return table.routes;
    }

    public String serializeRoutes() {
        return serializeRoutesTsv(table.routes);
    }

    public SplitTunnelConfig getSplitTunnelConfig() {
        return new SplitTunnelConfig(
                VIRTUAL_INTERFACE_IP,
                VIRTUAL_PREFIX_LENGTH,
                VIRTUAL_NETWORK,
                VIRTUAL_PREFIX_LENGTH,
                VIRTUAL_DNS_IP,
                table.zone,
                DEFAULT_MTU);
    }

    public RouteEntry lookupRouteByDomain(String domain) {
        String norm = normalizeDomain(domain);
        if (norm.isEmpty()) {
            return null;
        }
        return table.byDomain.get(norm);
    }

    public RouteEntry lookupRouteByIp(int ipv4) {
        return table.byIp.get(ipv4);
    }

    public boolean isInRootZone(String domain) {
        return isInZone(domain, table.zone);
    }

    // ---- Deterministic normalization & FNV-1a virtual IPv4 mapping ----

    public static String normalizeDomain(String raw) {
        if (raw == null) {
            return "";
        }
        String s = raw.trim().toLowerCase(Locale.ROOT);
        while (s.endsWith(".")) {
            s = s.substring(0, s.length() - 1);
        }
        return s;
    }

    public static String normalizeZone(String raw) {
        if (raw == null) {
            return DEFAULT_ZONE;
        }
        String s = raw.trim().toLowerCase(Locale.ROOT);
        while (s.startsWith(".")) {
            s = s.substring(1);
        }
        while (s.endsWith(".")) {
            s = s.substring(0, s.length() - 1);
        }
        return s.isEmpty() ? DEFAULT_ZONE : s;
    }

    public static boolean isInZone(String domain, String zone) {
        String normDomain = normalizeDomain(domain);
        String normZone = normalizeZone(zone);
        if (normDomain.isEmpty()) {
            return false;
        }
        return normDomain.equals(normZone) || normDomain.endsWith("." + normZone);
    }

    /** 32-bit FNV-1a hash returned as unsigned 32-bit value inside a Java long. */
    public static long fnv1a32(String normalizedDomain) {
        long hash = FNV_OFFSET_BASIS;
        byte[] bytes = normalizedDomain.getBytes(StandardCharsets.UTF_8);
        for (byte b : bytes) {
            hash = ((hash ^ (b & 0xFFL)) * FNV_PRIME) & 0xFFFFFFFFL;
        }
        return hash;
    }

    public static int slotForDomain(String domain) {
        String norm = normalizeDomain(domain);
        long hash = fnv1a32(norm);
        return (int) ((hash % SLOT_COUNT) + SLOT_MIN);
    }

    public static int nextSlot(int slot) {
        return ((slot - SLOT_MIN + 1) % SLOT_COUNT) + SLOT_MIN;
    }

    public static int ipv4ForSlot(int slot) {
        return VIRTUAL_IP_BASE | (slot & 0xFFFF);
    }

    public static int virtualIpForDomain(String domain) {
        return ipv4ForSlot(slotForDomain(domain));
    }

    public static String virtualIpStringForDomain(String domain) {
        return formatIpv4(virtualIpForDomain(domain));
    }

    /**
     * Deterministically allocates virtual IPv4 addresses for an ordered domain list
     * with linear probing on slot collisions.
     */
    public static Map<String, Integer> allocateVirtualIps(List<String> domains) {
        return allocateVirtualIps(domains, null);
    }

    /**
     * Allocates virtual IPv4 addresses with optional pre-occupied slots (useful for
     * incremental allocation and deterministic collision testing).
     */
    public static Map<String, Integer> allocateVirtualIps(List<String> domains, Set<Integer> preOccupiedSlots) {
        Map<String, Integer> allocated = new LinkedHashMap<>();
        Set<Integer> usedSlots = new HashSet<>();
        if (preOccupiedSlots != null) {
            usedSlots.addAll(preOccupiedSlots);
        }
        if (domains == null) {
            return allocated;
        }
        for (String raw : domains) {
            String norm = normalizeDomain(raw);
            if (norm.isEmpty() || allocated.containsKey(norm)) {
                continue;
            }
            int slot = allocateNextFreeSlot(slotForDomain(norm), usedSlots);
            allocated.put(norm, ipv4ForSlot(slot));
        }
        return allocated;
    }

    private static int allocateNextFreeSlot(int startSlot, Set<Integer> usedSlots) {
        int slot = startSlot;
        for (int tries = 0; tries < SLOT_COUNT; tries++) {
            if (!usedSlots.contains(slot)) {
                usedSlots.add(slot);
                return slot;
            }
            slot = nextSlot(slot);
        }
        throw new IllegalStateException("Virtual IPv4 pool 198.18.0.0/16 exhausted");
    }

    public static boolean isVirtualIpv4(int ip) {
        return (ip & 0xFFFF0000) == VIRTUAL_IP_BASE;
    }

    public static String formatIpv4(int ip) {
        return ((ip >>> 24) & 0xFF) + "."
                + ((ip >>> 16) & 0xFF) + "."
                + ((ip >>> 8) & 0xFF) + "."
                + (ip & 0xFF);
    }

    public static int parseIpv4(String text) {
        Integer parsed = tryParseIpv4(text);
        if (parsed == null) {
            throw new IllegalArgumentException("Invalid IPv4 address: " + text);
        }
        return parsed;
    }

    public static Integer tryParseIpv4(String text) {
        if (text == null) {
            return null;
        }
        String trimmed = text.trim();
        String[] parts = trimmed.split("\\.", -1);
        if (parts.length != 4) {
            return null;
        }
        int result = 0;
        for (String part : parts) {
            if (part.isEmpty() || part.length() > 3) {
                return null;
            }
            int octet = 0;
            for (int i = 0; i < part.length(); i++) {
                char c = part.charAt(i);
                if (c < '0' || c > '9') {
                    return null;
                }
                octet = octet * 10 + (c - '0');
            }
            if (octet > 255) {
                return null;
            }
            result = (result << 8) | octet;
        }
        return result;
    }

    // ---- TSV Route Serialization & Parsing ----

    /**
     * Parses tandem.routes TSV records:
     * {@code <domain>\t<virtual_ip>\t<device_host>\t<target_port>\t<route_kind>}
     * If virtual_ip is blank or "auto", allocates deterministically with collision probing.
     */
    public static List<RouteEntry> parseRoutesTsv(String tsv) {
        List<RouteEntry> entries = new ArrayList<>();
        if (tsv == null || tsv.isEmpty()) {
            return entries;
        }
        Set<Integer> usedSlots = new HashSet<>();
        Map<String, Integer> seenDomainIndex = new HashMap<>();

        String[] lines = tsv.split("\r?\n");
        for (String rawLine : lines) {
            String line = rawLine.trim();
            if (line.isEmpty() || line.startsWith("#")) {
                continue;
            }
            String[] cols = line.split("\t", -1);
            if (cols.length != 5 && cols.length != 7 && cols.length != 8) {
                continue;
            }
            if (cols.length == 7 && !("machine".equals(cols[6]) || "alias".equals(cols[6]))) continue;
            if (cols.length == 8 && (!"alias".equals(cols[6]) || cols[7].isEmpty())) continue;
            String domain = normalizeDomain(cols[0]);
            if (domain.isEmpty()) {
                continue;
            }
            String ipCol = cols[1].trim();
            String deviceHost = cols[2].trim();
            int targetPort;
            try {
                targetPort = Integer.parseInt(cols[3].trim());
            } catch (NumberFormatException e) {
                continue;
            }
            if (targetPort < 0 || targetPort > 65535) {
                continue;
            }
            String routeKind = cols[4].trim();

            // If domain already exists, free its previous slot before re-allocating.
            Integer existingIdx = seenDomainIndex.get(domain);
            if (existingIdx != null) {
                int oldIp = entries.get(existingIdx).virtualIp;
                usedSlots.remove(oldIp & 0xFFFF);
            }

            int virtualIp;
            Integer explicitIp = (!ipCol.isEmpty() && !ipCol.equalsIgnoreCase("auto")) ? tryParseIpv4(ipCol) : null;
            if (explicitIp != null && isVirtualIpv4(explicitIp)) {
                int explicitSlot = explicitIp & 0xFFFF;
                if (explicitSlot >= SLOT_MIN && explicitSlot < SLOT_MIN + SLOT_COUNT && !usedSlots.contains(explicitSlot)) {
                    usedSlots.add(explicitSlot);
                    virtualIp = explicitIp;
                } else {
                    int probed = allocateNextFreeSlot(slotForDomain(domain), usedSlots);
                    virtualIp = ipv4ForSlot(probed);
                }
            } else {
                int probed = allocateNextFreeSlot(slotForDomain(domain), usedSlots);
                virtualIp = ipv4ForSlot(probed);
            }

            RouteEntry entry = new RouteEntry(domain, virtualIp, deviceHost, targetPort, routeKind,
                    cols.length >= 7 ? cols[5] : "", cols.length >= 7 ? cols[6] : "",
                    cols.length == 8 ? cols[7] : "");
            if (existingIdx != null) {
                entries.set(existingIdx, entry);
            } else {
                seenDomainIndex.put(domain, entries.size());
                entries.add(entry);
            }
        }
        return entries;
    }

    public static String serializeRoutesTsv(List<RouteEntry> routes) {
        if (routes == null || routes.isEmpty()) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < routes.size(); i++) {
            if (i > 0) {
                sb.append('\n');
            }
            sb.append(routes.get(i).toTsvLine());
        }
        return sb.toString();
    }

    // ---- Wire-level DNS Query Handler (RFC 1035) ----

    /**
     * Answers a raw DNS query packet according to the Split-Tunnel DNS contract:
     * - Matched domain + IN A -> NOERROR + 1 A record (TTL = 2s)
     * - Matched domain + non-A (e.g. AAAA) -> NOERROR + 0 answers (NODATA)
     * - Unknown domain inside root zone -> NXDOMAIN (rcode 3)
     * - Domain outside root zone -> REFUSED (rcode 5)
     *
     * Returns null if the query is malformed.
     */
    public byte[] answerDnsQuery(byte[] query) {
        if (query == null || query.length < 17 || query.length > 1024) {
            return null;
        }
        // Must be standard query (QR == 0, Opcode == 0)
        if ((query[2] & 0xF8) != 0) {
            return null;
        }
        int qdCount = readU16BE(query, 4);
        if (qdCount != 1) {
            return null;
        }

        int p = 12;
        StringBuilder nameBuilder = new StringBuilder();
        int totalNameLen = 0;
        while (p < query.length) {
            int labelLen = query[p] & 0xFF;
            p++;
            if (labelLen == 0) {
                break;
            }
            // Reject compression pointers in question or invalid label lengths
            if ((labelLen & 0xC0) != 0 || labelLen > 63 || p + labelLen >= query.length) {
                return null;
            }
            totalNameLen += labelLen + 1;
            if (totalNameLen > 255) {
                return null;
            }
            if (nameBuilder.length() > 0) {
                nameBuilder.append('.');
            }
            for (int i = 0; i < labelLen; i++) {
                int ch = query[p + i] & 0xFF;
                if (ch >= 'A' && ch <= 'Z') {
                    ch = ch + ('a' - 'A');
                }
                nameBuilder.append((char) ch);
            }
            p += labelLen;
        }

        if (nameBuilder.length() == 0 || p + 4 > query.length) {
            return null;
        }

        int qType = readU16BE(query, p);
        int qClass = readU16BE(query, p + 2);
        int questionEnd = p + 4;
        String qName = nameBuilder.toString();

        RouteTable current = this.table;
        int rcode;
        RouteEntry matched = null;
        boolean includeAnswer = false;

        if (qClass != DNS_CLASS_IN) {
            rcode = RCODE_REFUSED;
        } else if (!isInZone(qName, current.zone)) {
            rcode = RCODE_REFUSED;
        } else {
            matched = current.byDomain.get(qName);
            if (matched == null) {
                rcode = RCODE_NXDOMAIN;
            } else if (qType == DNS_TYPE_A) {
                rcode = RCODE_NOERROR;
                includeAnswer = true;
            } else {
                // Matched domain, non-A type (e.g. AAAA): NOERROR with 0 answers (NODATA)
                rcode = RCODE_NOERROR;
            }
        }

        int responseLen = questionEnd + (includeAnswer ? 16 : 0);
        byte[] response = new byte[responseLen];

        // Header: copy transaction ID
        response[0] = query[0];
        response[1] = query[1];
        // Flags: QR=1, Opcode=0, AA=1, TC=0, RD=copied from query
        response[2] = (byte) (0x84 | (query[2] & 0x01));
        // Flags: RA=0, Z=0, RCODE
        response[3] = (byte) (rcode & 0x0F);
        // QDCOUNT = 1
        writeU16BE(response, 4, 1);
        // ANCOUNT = 1 or 0
        writeU16BE(response, 6, includeAnswer ? 1 : 0);
        // NSCOUNT = 0, ARCOUNT = 0
        writeU16BE(response, 8, 0);
        writeU16BE(response, 10, 0);

        // Copy original Question section verbatim
        System.arraycopy(query, 12, response, 12, questionEnd - 12);

        if (includeAnswer && matched != null) {
            int off = questionEnd;
            // Name pointer to offset 12 (0xC00C)
            response[off] = (byte) 0xC0;
            response[off + 1] = (byte) 0x0C;
            // TYPE = A (1)
            writeU16BE(response, off + 2, DNS_TYPE_A);
            // CLASS = IN (1)
            writeU16BE(response, off + 4, DNS_CLASS_IN);
            // TTL = 2 seconds
            writeU32BE(response, off + 6, DNS_TTL_SECONDS);
            // RDLENGTH = 4
            writeU16BE(response, off + 10, 4);
            // RDATA = virtual IPv4
            writeU32BE(response, off + 12, matched.virtualIp);
        }

        return response;
    }

    /** Extracts lowercase QNAME from a raw DNS query payload for diagnostics/logging. */
    public static String extractDnsQueryName(byte[] dnsPayload) {
        if (dnsPayload == null || dnsPayload.length < 17) {
            return null;
        }
        int p = 12;
        StringBuilder sb = new StringBuilder();
        while (p < dnsPayload.length) {
            int len = dnsPayload[p] & 0xFF;
            p++;
            if (len == 0) {
                break;
            }
            if ((len & 0xC0) != 0 || len > 63 || p + len >= dnsPayload.length) {
                return null;
            }
            if (sb.length() > 0) {
                sb.append('.');
            }
            for (int i = 0; i < len; i++) {
                int ch = dnsPayload[p + i] & 0xFF;
                if (ch >= 'A' && ch <= 'Z') {
                    ch += ('a' - 'A');
                }
                sb.append((char) ch);
            }
            p += len;
        }
        return sb.length() == 0 ? null : sb.toString();
    }

    // ---- Complete IPv4 + UDP Packet Handler ----

    /**
     * Handles an IPv4/UDP DNS query packet addressed to 198.18.0.1:53 and builds a valid
     * IPv4/UDP response packet with swapped src/dst IP & ports and valid IPv4 + UDP checksums.
     *
     * Returns null if the packet is not a valid IPv4/UDP DNS query to 198.18.0.1:53.
     */
    public byte[] handleIPv4DnsPacket(byte[] packet) {
        if (packet == null) {
            return null;
        }
        return handleIPv4DnsPacket(packet, packet.length);
    }

    public byte[] handleIPv4DnsPacket(byte[] packet, int length) {
        if (packet == null || length < 28 || length > packet.length) {
            return null;
        }
        int version = (packet[0] >>> 4) & 0x0F;
        if (version != 4) {
            return null;
        }
        int ihl = (packet[0] & 0x0F) * 4;
        if (ihl < 20 || length < ihl + 8) {
            return null;
        }
        int ipTotalLen = readU16BE(packet, 2);
        if (ipTotalLen < ihl + 8 || ipTotalLen > length) {
            return null;
        }
        int protocol = packet[9] & 0xFF;
        if (protocol != 17 || (readU16BE(packet, 6) & 0x3fff) != 0) { // unfragmented UDP
            return null;
        }

        int srcIp = readU32BE(packet, 12);
        int dstIp = readU32BE(packet, 16);
        if (dstIp != VIRTUAL_DNS_IP_INT) {
            return null;
        }

        int srcPort = readU16BE(packet, ihl);
        int dstPort = readU16BE(packet, ihl + 2);
        if (dstPort != DNS_PORT) {
            return null;
        }

        int udpLen = readU16BE(packet, ihl + 4);
        if (udpLen < 8 || ihl + udpLen > ipTotalLen) {
            return null;
        }

        int dnsLen = udpLen - 8;
        byte[] dnsQuery = new byte[dnsLen];
        System.arraycopy(packet, ihl + 8, dnsQuery, 0, dnsLen);

        byte[] dnsReply = answerDnsQuery(dnsQuery);
        if (dnsReply == null) {
            return null;
        }

        return wrapDnsReply(srcIp, srcPort, dnsReply);
    }

    public static byte[] wrapDnsReply(int srcIp, int srcPort, byte[] dnsReply) {
        int dstIp = VIRTUAL_DNS_IP_INT, dstPort = DNS_PORT;
        int replyIpHeaderLen = 20;
        int replyUdpLen = 8 + dnsReply.length;
        int replyTotalLen = replyIpHeaderLen + replyUdpLen;
        byte[] reply = new byte[replyTotalLen];

        // IPv4 Header
        reply[0] = 0x45; // Version 4, IHL 5 (20 bytes)
        reply[1] = 0x00; // DSCP / ECN
        writeU16BE(reply, 2, replyTotalLen);
        // Identification: reuse DNS query ID
        reply[4] = dnsReply[0];
        reply[5] = dnsReply[1];
        // Flags (DF) + Fragment offset 0
        reply[6] = 0x40;
        reply[7] = 0x00;
        // TTL = 64
        reply[8] = 64;
        // Protocol = 17 (UDP)
        reply[9] = 17;
        // Header checksum placeholder = 0
        reply[10] = 0;
        reply[11] = 0;
        // Swapped Source IP (198.18.0.1) and Destination IP (original srcIp)
        writeU32BE(reply, 12, dstIp);
        writeU32BE(reply, 16, srcIp);

        int ipChecksum = computeIPv4Checksum(reply, 0, replyIpHeaderLen);
        writeU16BE(reply, 10, ipChecksum);

        // UDP Header (swapped ports)
        writeU16BE(reply, replyIpHeaderLen, dstPort);
        writeU16BE(reply, replyIpHeaderLen + 2, srcPort);
        writeU16BE(reply, replyIpHeaderLen + 4, replyUdpLen);
        writeU16BE(reply, replyIpHeaderLen + 6, 0);

        // DNS Payload
        System.arraycopy(dnsReply, 0, reply, replyIpHeaderLen + 8, dnsReply.length);

        // RFC 768 UDP Checksum over IPv4 pseudo-header + UDP header + payload
        int udpChecksum = computeUdpChecksum(reply, replyIpHeaderLen, replyUdpLen);
        writeU16BE(reply, replyIpHeaderLen + 6, udpChecksum);

        return reply;
    }

    /** RFC 1071 one's-complement checksum for IPv4 headers. */
    public static int computeIPv4Checksum(byte[] data, int offset, int length) {
        long sum = 0;
        int end = offset + length;
        int i = offset;
        while (i + 1 < end) {
            int word = ((data[i] & 0xFF) << 8) | (data[i + 1] & 0xFF);
            sum += word;
            i += 2;
        }
        if (i < end) {
            sum += (data[i] & 0xFF) << 8;
        }
        while ((sum >>> 16) != 0) {
            sum = (sum & 0xFFFFL) + (sum >>> 16);
        }
        return (int) (~sum & 0xFFFFL);
    }

    /** RFC 768 UDP checksum over IPv4 pseudo-header, UDP header (with checksum zeroed), and payload. */
    public static int computeUdpChecksum(byte[] packet, int ipHeaderLen, int udpLen) {
        long sum = 0;
        // Pseudo-header: srcIp (bytes 12..15) + dstIp (bytes 16..19)
        sum += readU16BE(packet, 12);
        sum += readU16BE(packet, 14);
        sum += readU16BE(packet, 16);
        sum += readU16BE(packet, 18);
        // Pseudo-header: protocol (17) + UDP length
        sum += 17;
        sum += udpLen;

        // UDP header + payload (skipping checksum field at ipHeaderLen + 6)
        int end = ipHeaderLen + udpLen;
        int i = ipHeaderLen;
        while (i + 1 < end) {
            if (i != ipHeaderLen + 6) {
                sum += readU16BE(packet, i);
            }
            i += 2;
        }
        if (i < end) {
            sum += (packet[i] & 0xFF) << 8;
        }

        while ((sum >>> 16) != 0) {
            sum = (sum & 0xFFFFL) + (sum >>> 16);
        }
        int checksum = (int) (~sum & 0xFFFFL);
        return checksum == 0 ? 0xFFFF : checksum;
    }

    public static int readU16BE(byte[] buf, int offset) {
        return ((buf[offset] & 0xFF) << 8) | (buf[offset + 1] & 0xFF);
    }

    public static int readU32BE(byte[] buf, int offset) {
        return ((buf[offset] & 0xFF) << 24)
                | ((buf[offset + 1] & 0xFF) << 16)
                | ((buf[offset + 2] & 0xFF) << 8)
                | (buf[offset + 3] & 0xFF);
    }

    public static void writeU16BE(byte[] buf, int offset, int value) {
        buf[offset] = (byte) ((value >>> 8) & 0xFF);
        buf[offset + 1] = (byte) (value & 0xFF);
    }

    public static void writeU32BE(byte[] buf, int offset, int value) {
        buf[offset] = (byte) ((value >>> 24) & 0xFF);
        buf[offset + 1] = (byte) ((value >>> 16) & 0xFF);
        buf[offset + 2] = (byte) ((value >>> 8) & 0xFF);
        buf[offset + 3] = (byte) (value & 0xFF);
    }
}
