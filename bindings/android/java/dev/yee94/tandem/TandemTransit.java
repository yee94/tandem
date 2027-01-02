package dev.yee94.tandem;

import java.net.Inet6Address;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** relaySet/1 client. Each authenticated events connection owns one instance.
 * The host supplies its existing ordered JSON codec and SDK runtime executor.
 * A controller does not announce an endpoint or accept forwarding work. */
public final class TandemTransit {
    public static final class Unavailable extends Exception {}
    public interface Dial<T, E extends Exception> {
        T open(Route candidate) throws Unavailable, E;
    }
    private record Candidate(List<?> ids, List<?> generations) {}
    public interface Crypto {
        String sign(String message);
        boolean verify(String key, String message, String signature);
        byte[] seal(String key, String message);
    }
    public interface Json {
        String encode(Object value) throws Exception;
        Map<String,Object> decode(String text) throws Exception;
    }

    private final Map<String,Object> self;
    private final String generation = UUID.randomUUID().toString();
    private final boolean chainCap, ipv6;
    private boolean lan, allowed = true;
    private long epoch;
    private final Crypto crypto;
    private final Json json;
    private final CountDownLatch handshake = new CountDownLatch(1);
    private final Map<String,Long> used = new HashMap<>();
    private final Set<String> revoked = new HashSet<>();
    private boolean active = true, negotiated, chain;

    public TandemTransit(long caps, Map<String,Object> self, boolean lan, boolean ipv6, Crypto crypto, Json json) {
        require((caps & 0x80) != 0);
        this.self = Map.copyOf(self);
        this.lan = lan;
        this.ipv6 = ipv6;
        this.chainCap = (caps & 0x100) != 0;
        this.crypto = crypto;
        this.json = json;
    }
    public synchronized String sessionId() {
        return sessionId(false);
    }
    public synchronized String sessionId(boolean mixedIngress) {
        try {
            return "relaySet/1:" + json.encode(Map.of("generation", generation, "allowed", active && allowed, "chain", chainCap,
                "lan", lan, "ipv6", ipv6, "mixedIngress", mixedIngress));
        } catch (Exception failure) { throw invalid(); }
    }
    public synchronized void onEvent(Map<String,Object> event) {
        if (!active) return;
        if ("auth_ok".equals(event.get("type")) && "events".equals(event.get("role")) && handshake.getCount() != 0) {
            negotiated = one(event.get("relaySet"));
            chain = negotiated && chainCap && one(event.get("relayChain"));
            handshake.countDown();
        } else if ("revoked".equals(event.get("type")) && event.get("revokedDeviceId") instanceof String id) {
            revoked.add(id);
            if (id.equals(self.get("deviceId"))) invalidate();
        }
    }
    public synchronized void invalidate() { active = false; handshake.countDown(); }
    public synchronized void networkChanged(boolean allowRelay, boolean allowLan) {
        epoch++;
        allowed = allowRelay;
        lan = allowLan;
    }
    public void prepareSnapshot(Map<String,Object> request) throws InterruptedException {
        if (!handshake.await(2, TimeUnit.SECONDS)) return;
        synchronized (this) { if (active && allowed && negotiated) request.put("relaySet", 1); }
    }

    /** Directory order is authoritative. A null route means the compatibility link is permitted. */
    public synchronized Route route(Map<String,Object> page, Map<String,Object> key, int version, String revision, String endpoint) {
        if (!negotiated) return null;
        require(active && allowed && page.get("relayCandidates") instanceof List<?>);
        for (String field : List.of("issuerId", "accountId", "networkId", "appId")) require(text(self.get(field)).equals(key.get(field)));
        for (Object raw : (List<?>) page.get("relayCandidates")) {
            Map<?,?> set = object(raw);
            if (!key.equals(set.get("key"))) continue;
            require(endpoint.equals(set.get("endpoint")) && set.get("paths") instanceof List<?>);
            // Three common relays plus three ingress × three exit pairs, in directory order.
            List<?> paths = list(set.get("paths"));
            List<Candidate> candidates = new ArrayList<>();
            for (Object item : paths.subList(0, Math.min(12, paths.size()))) {
                Map<?,?> candidate = object(item);
                List<?> ids = list(candidate.get("ids")), generations = list(candidate.get("generations"));
                if (ids.size() == 2 && !chain) continue;
                require((ids.size() == 1 || ids.size() == 2) && ids.size() == generations.size());
                Candidate pair = new Candidate(List.copyOf(ids), List.copyOf(generations));
                if (!candidates.contains(pair)) candidates.add(pair);
            }
            if (candidates.isEmpty() && Boolean.TRUE.equals(set.get("legacy"))) return null;
            Map<String,Object> expected = Map.copyOf(key);
            Route next = null;
            for (int i = candidates.size() - 1; i >= 0; i--) {
                var pair = candidates.get(i);
                next = new Route(expected, version, revision, pair.ids(), pair.generations(), next);
            }
            return next != null ? next : new Route(expected, version, revision, List.of(), List.of(), null);
        }
        throw invalid();
    }

    public final class Route {
        private final Map<String,Object> key;
        private final int version;
        private final String revision;
        private final List<?> ids, generations;
        private final long selectedEpoch = epoch;
        private final Route next;
        private Route(Map<String,Object> key, int version, String revision, List<?> ids, List<?> generations, Route next) {
            this.key = key; this.version = version; this.revision = revision;
            this.ids = ids; this.generations = generations;
            this.next = next;
        }
        /** Only admit the relay leg here. Never dispatch a service request inside the callback. */
        public <T, E extends Exception> T open(Dial<T, E> dial) throws E, Unavailable {
            Route candidate = this;
            while (true) {
                candidate.check();
                try { return dial.open(candidate); }
                catch (Unavailable failure) {
                    candidate.check();
                    if (candidate.next == null) throw failure;
                    candidate = candidate.next;
                }
            }
        }
        public boolean available() {
            synchronized (TandemTransit.this) {
                return !ids.isEmpty() && active && allowed && epoch == selectedEpoch;
            }
        }
        private void check() {
            synchronized (TandemTransit.this) {
                require(!Thread.currentThread().isInterrupted() && active && negotiated && available() && !revoked.contains(key.get("deviceId")));
                for (Object id : ids) require(!revoked.contains(id));
            }
        }
        public void prepareOpen(Map<String,Object> payload) {
            check();
            require(key.get("deviceId").equals(payload.get("targetDeviceId")) && key.get("instanceId").equals(payload.get("targetInstanceId")));
            for (var entry : self.entrySet()) require(entry.getValue().equals(payload.get(entry.getKey())));
            payload.put("candidate", Map.of("ids", ids, "generations", generations));
            payload.put("key", key); payload.put("generation", version); payload.put("revision", revision);
            payload.put("direction", "duplex"); payload.put("goal", "interactive");
        }
        public Admission admit(Map<String,Object> response) throws Exception {
            check();
            if (Boolean.FALSE.equals(response.get("ok")) && "unavailable".equals(response.get("error"))
                && "no_exit".equals(response.get("reason"))) throw new Unavailable();
            Map<?,?> ticket = object(response.get("ticket")), permit = object(ticket.get("permit"));
            String signature = text(ticket.get("signature"));
            require(Boolean.TRUE.equals(response.get("ok")) && key.equals(permit.get("key"))
                && number(permit.get("generation")) == version && revision.equals(permit.get("revision"))
                && "duplex".equals(permit.get("direction")) && "interactive".equals(permit.get("goal"))
                && number(permit.get("byteLimit")) > 0 && crypto.verify(text(self.get("issuerId")),
                    "Tandem/relaySet/1/grant|" + json.encode(permit), signature));
            List<?> path = list(permit.get("path"));
            require(path.size() == ids.size() + 2);
            Set<String> visited = new HashSet<>();
            for (int i = 0; i < path.size(); i++) {
                Map<?,?> hop = object(path.get(i));
                String id = text(hop.get("deviceId"));
                require(id.matches("[a-f0-9]{64}") && visited.add(id) && Boolean.TRUE.equals(hop.get("allowed"))
                    && (ids.size() == 1 || Boolean.TRUE.equals(hop.get("chain"))));
                if (i == 0) require(id.equals(self.get("deviceId")) && self.get("instanceId").equals(hop.get("instanceId"))
                    && generation.equals(hop.get("generation")));
                else if (i == path.size() - 1) require(id.equals(key.get("deviceId")) && key.get("instanceId").equals(hop.get("instanceId")));
                else require(id.equals(ids.get(i - 1)) && generations.get(i - 1).equals(hop.get("generation")));
            }
            Map<?,?> first = object(path.get(1)), ep = object(first.get("endpoint"));
            String family = text(ep.get("path")), addr = text(ep.get("address"));
            boolean direct;
            Map<String,String> ingress = path.size() == 3 && Boolean.TRUE.equals(permit.get("coordinatorIngress"))
                ? Map.of("targetDeviceId", text(first.get("deviceId")), "targetInstanceId", text(first.get("instanceId"))) : null;
            synchronized (TandemTransit.this) {
                check();
                require("lan".equals(family) || "ipv6".equals(family));
                direct = (lan && "lan".equals(family)) || (ipv6 && "ipv6".equals(family));
                require(direct || ingress != null);
            }
            String ref = text(permit.get("ref"));
            long expiry = number(permit.get("expiry"));
            synchronized (TandemTransit.this) {
                long now = System.currentTimeMillis();
                if (used.size() >= 4096) used.values().removeIf(end -> end <= now);
                require(expiry > now && used.size() < 4096 && used.putIfAbsent(ref, expiry) == null);
            }
            return new Admission(this, family, addr, expiry, permit, signature, direct, ingress);
        }
    }
    public final class Admission {
        private final Route route;
        private final String proof;
        private final long expiry;
        private boolean ready;
        public final String host;
        public final int port;
        public final byte[] attach;
        /** Join service-v1 for this signed peer before sending attach if direct access is disabled or fails. */
        public final Map<String,String> coordinatorIngress;
        public final boolean directAllowed;
        private Admission(Route route, String family, String address, long expiry, Map<?,?> permit, String signature, boolean direct, Map<String,String> ingress) throws Exception {
            directAllowed = direct; coordinatorIngress = ingress;
            this.route = route; this.expiry = expiry;
            int split = address.lastIndexOf(':');
            require(split > 0 && address.substring(split + 1).matches("[0-9]{1,5}"));
            port = Integer.parseInt(address.substring(split + 1));
            require(port > 0 && port <= 65535);
            String literal = address.substring(0, split);
            if ("lan".equals(family)) {
                require(literal.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}"));
                host = literal;
                String[] parts = host.split("\\.");
                for (String part : parts) require(Integer.parseInt(part) <= 255 && part.equals(Integer.toString(Integer.parseInt(part))));
                int a = Integer.parseInt(parts[0]), b = Integer.parseInt(parts[1]);
                require(a > 0 && a < 224 && a != 127 && !(a == 169 && b == 254) && !(a == 100 && b >= 64 && b <= 127)
                    && !(a == 198 && (b == 18 || b == 19)));
            } else {
                require(literal.matches("\\[[0-9a-fA-F:]+\\]") && literal.contains(":"));
                host = literal.substring(1, literal.length() - 1);
                InetAddress ip = InetAddress.getByName(host);
                byte[] bytes = ip.getAddress();
                require(ip instanceof Inet6Address && ((bytes[0] & 0xfe) == 0xfc || (bytes[0] & 0xe0) == 0x20)
                    && !(bytes[0] == 32 && bytes[1] == 1 && bytes[2] == 13 && bytes[3] == (byte)184));
            }
            check();
            proof = crypto.sign("Tandem/attach|" + signature + "|0|1");
            attach = json.encode(Map.of("scope", "relaySet/1", "permit", permit, "signature", signature,
                "cursor", 1, "from", 0, "proof", proof)).getBytes(StandardCharsets.UTF_8);
        }
        public void check() { route.check(); require(System.currentTimeMillis() < expiry); }
        public int timeout(int limit) { check(); return (int)Math.max(1, Math.min(limit, expiry - System.currentTimeMillis())); }
        public void accept(byte[] frame) throws Exception {
            check();
            if (frame == null && !ready) throw new Unavailable();
            require(!ready && frame != null && frame.length <= 4096);
            var reply = json.decode(new String(frame, StandardCharsets.UTF_8));
            if ("over_quota".equals(reply.get("reason")) && crypto.verify(text(route.ids.get(0)),
                "Tandem/reject|" + proof + "|over_quota", text(reply.get("proof")))) throw new Unavailable();
            require(!reply.containsKey("reason") && crypto.verify(text(route.ids.get(0)), "Tandem/ready|" + proof, text(reply.get("proof"))));
            ready = true;
        }
        public byte[] sealHello(String hello) {
            check(); require(ready); ready = false;
            byte[] result = crypto.seal(text(route.key.get("deviceId")), hello);
            require(result != null && result.length > 0);
            check();
            return result;
        }
    }
    private static boolean one(Object v) { return v instanceof Number n && n.doubleValue() == 1; }
    private static long number(Object v) { if (v instanceof Long || v instanceof Integer) return ((Number)v).longValue(); throw invalid(); }
    private static String text(Object v) { if (v instanceof String s && !s.isEmpty()) return s; throw invalid(); }
    private static List<?> list(Object v) { if (v instanceof List<?> l) return l; throw invalid(); }
    private static Map<?,?> object(Object v) { if (v instanceof Map<?,?> m) return m; throw invalid(); }
    private static void require(boolean condition) { if (!condition) throw invalid(); }
    private static SecurityException invalid() { return new SecurityException("Tandem relay admission rejected"); }
}
