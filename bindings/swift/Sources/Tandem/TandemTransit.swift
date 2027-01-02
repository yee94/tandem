import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

/// One controller per authenticated events connection. The host owns its sockets
/// and runs the supplied operations on the existing Tandem runtime thread.
public final class TandemTransit: @unchecked Sendable {
    public typealias Object = [String: Any]
    public enum Failure: Error { case denied, unavailable }
    private let generation = UUID().uuidString.lowercased()
    private let principal: [String: String]
    private let chainCap, ipv6: Bool
    private var lan: Bool, allowed = true
    private var epoch: UInt64 = 0
    private let sign: (String) throws -> String
    private let verify: (String, String, String) -> Bool
    private let seal: (String, String) throws -> Data
    private let lock = NSLock()
    private var active = true, negotiated = false, chain = false, settled = false
    private var used: [String: Int64] = [:]
    private var revoked = Set<String>()
    private var waiters: [UUID: CheckedContinuation<Void, Never>] = [:]

    public init?(capabilities: UInt64, principal: Object, lan: Bool, ipv6: Bool,
                 sign: @escaping (String) throws -> String, verify: @escaping (String, String, String) -> Bool,
                 seal: @escaping (String, String) throws -> Data) {
        guard capabilities & 0x80 != 0, let identity = principal as? [String: String] else { return nil }
        self.principal = identity
        self.lan = lan
        self.ipv6 = ipv6
        self.chainCap = capabilities & 0x100 != 0
        self.sign = sign
        self.verify = verify
        self.seal = seal
    }

    public func sessionId(mixedIngress: Bool = false) throws -> String {
        let announcement: Object = lock.withLock {
            ["generation": generation, "allowed": active && allowed, "chain": chainCap, "lan": lan, "ipv6": ipv6, "mixedIngress": mixedIngress]
        }
        return "relaySet/1:" + String(decoding: try JSONSerialization.data(withJSONObject: announcement), as: UTF8.self)
    }

    private func settle() {
        settled = true
        let pending = waiters.values
        waiters.removeAll()
        for waiter in pending { waiter.resume() }
    }

    public func onEvent(_ event: Object) {
        lock.withLock {
            guard active else { return }
            if !settled, event["type"] as? String == "auth_ok", event["role"] as? String == "events" {
                negotiated = event["relaySet"] as? Int == 1
                chain = negotiated && chainCap && event["relayChain"] as? Int == 1
                settle()
            } else if event["type"] as? String == "revoked", let id = event["revokedDeviceId"] as? String {
                revoked.insert(id)
                if principal["deviceId"] == id { active = false; settle() }
            }
        }
    }

    public func invalidate() { lock.withLock { active = false; settle() } }

    public func networkChanged(allowRelay: Bool, allowLan: Bool) {
        lock.withLock {
            epoch &+= 1
            allowed = allowRelay
            lan = allowLan
        }
    }

    public func prepareSnapshot(_ request: inout Object) async {
        if lock.withLock({ !settled }) {
            let id = UUID()
            let deadline = Task { [weak self] in
                try await Task.sleep(nanoseconds: 2_000_000_000)
                self?.lock.withLock { self?.waiters.removeValue(forKey: id)?.resume() }
            }
            defer { deadline.cancel() }
            await withCheckedContinuation { waiter in
                lock.withLock {
                    if settled { waiter.resume() } else { waiters[id] = waiter }
                }
            }
        }
        if lock.withLock({ active && allowed && negotiated }) { request["relaySet"] = 1 }
    }

    /// Preserve directory ordering. nil denotes the compatibility transport.
    public func route(page: Object, key: Object, version: Int, revision: String, endpoint: String) throws -> Route? {
        try lock.withLock {
            guard negotiated else { return nil }
            guard active, allowed, let sets = page["relayCandidates"] as? [Object], let expected = key as? [String: String],
                  ["issuerId", "accountId", "networkId", "appId"].allSatisfy({ expected[$0] != nil && expected[$0] == principal[$0] }),
                  let set = sets.first(where: { $0["key"] as? [String: String] == expected }),
                  set["endpoint"] as? String == endpoint, let paths = set["paths"] as? [Object] else { throw Failure.denied }
            // At most three common relays and three ingress × three exit pairs.
            var candidates: [([String], [String])] = []
            for item in paths.prefix(12) {
                guard let ids = item["ids"] as? [String], let generations = item["generations"] as? [String],
                      (1...2).contains(ids.count), ids.count == generations.count else { throw Failure.denied }
                if ids.count == 2 && !chain { continue }
                if !candidates.contains(where: { $0.0 == ids && $0.1 == generations }) {
                    candidates.append((ids, generations))
                }
            }
            if candidates.isEmpty && set["legacy"] as? Bool == true { return nil }
            var next: Route?
            for (ids, generations) in candidates.reversed() {
                next = Route(self, expected, version, revision, ids, generations, next)
            }
            return next ?? Route(self, expected, version, revision, [], [], nil)
        }
    }

    public final class Route: Sendable {
        fileprivate let owner: TandemTransit
        fileprivate let key: [String: String]
        private let version: Int, revision: String
        fileprivate let ids: [String]
        private let generations: [String]
        private let selectedEpoch: UInt64
        private let next: Route?
        public var available: Bool { owner.lock.withLock { valid } }
        private var valid: Bool { !ids.isEmpty && owner.active && owner.allowed && selectedEpoch == owner.epoch }
        fileprivate init(_ owner: TandemTransit, _ key: [String: String], _ version: Int, _ revision: String,
                          _ ids: [String], _ generations: [String], _ next: Route?) {
            self.owner = owner; self.key = key; self.version = version; self.revision = revision
            self.ids = ids; self.generations = generations
            self.selectedEpoch = owner.epoch
            self.next = next
        }

        /// The callback returns an admitted leg. Service handshake and business writes
        /// belong to the caller, outside this loop. Never share a cursor across opens.
        public func open<T>(_ dial: (Route) async throws -> T) async throws -> T {
            var candidate = self
            while true {
                try Task.checkCancellation()
                try candidate.check()
                do { return try await dial(candidate) }
                catch Failure.unavailable {
                    try Task.checkCancellation()
                    try candidate.check()
                    guard let next = candidate.next else { throw Failure.unavailable }
                    candidate = next
                }
            }
        }

        fileprivate func check() throws {
            try owner.lock.withLock {
                guard valid, owner.negotiated, let target = key["deviceId"],
                      !owner.revoked.contains(target), owner.revoked.isDisjoint(with: ids) else { throw Failure.denied }
            }
        }

        public func prepareOpen(_ payload: inout Object) throws {
            try check()
            guard key["deviceId"] == payload["targetDeviceId"] as? String, key["instanceId"] == payload["targetInstanceId"] as? String,
                  owner.principal.allSatisfy({ payload[$0.key] as? String == $0.value })
                else { throw Failure.denied }
            payload["candidate"] = ["ids": ids, "generations": generations]
            payload["key"] = key
            payload["generation"] = version
            payload["revision"] = revision
            payload["direction"] = "duplex"
            payload["goal"] = "interactive"
        }

        public func admit(_ bytes: Data) throws -> Admission {
            try check()
            guard bytes.count <= 65536, let response = try JSONSerialization.jsonObject(with: bytes) as? Object else { throw Failure.denied }
            if response["ok"] as? Bool == false, response["error"] as? String == "unavailable",
               response["reason"] as? String == "no_exit" { throw Failure.unavailable }
            guard response["ok"] as? Bool == true, let ticket = response["ticket"] as? Object,
                  let signature = ticket["signature"] as? String, let issuer = owner.principal["issuerId"],
                  let signed = TandemTransit.signedPermit(bytes), owner.verify(issuer, "Tandem/relaySet/1/grant|" + signed, signature),
                  let p = try JSONSerialization.jsonObject(with: Data(signed.utf8)) as? Object,
                  let embedded = ticket["permit"] as? NSDictionary, embedded.isEqual(to: p),
                  p["key"] as? [String: String] == key,
                  p["generation"] as? Int == version, p["revision"] as? String == revision,
                  p["direction"] as? String == "duplex", p["goal"] as? String == "interactive",
                  let limit = p["byteLimit"] as? Int64, limit > 0, let ref = p["ref"] as? String, !ref.isEmpty,
                  let expiry = p["expiry"] as? Int64, let path = p["path"] as? [Object], path.count == ids.count + 2
                else { throw Failure.denied }
            var visited = Set<String>()
            for (i, hop) in path.enumerated() {
                guard let id = hop["deviceId"] as? String, id.utf8.count == 64, id.allSatisfy({ $0.isASCII && $0.isHexDigit }),
                      visited.insert(id).inserted, hop["allowed"] as? Bool == true,
                      ids.count == 1 || hop["chain"] as? Bool == true else { throw Failure.denied }
                if i == 0 {
                    guard id == owner.principal["deviceId"], hop["instanceId"] as? String == owner.principal["instanceId"],
                          hop["generation"] as? String == owner.generation else { throw Failure.denied }
                } else if i == path.count - 1 {
                    guard id == key["deviceId"], hop["instanceId"] as? String == key["instanceId"] else { throw Failure.denied }
                } else {
                    guard id == ids[i - 1], hop["generation"] as? String == generations[i - 1] else { throw Failure.denied }
                }
            }
            guard let ep = path[1]["endpoint"] as? Object, let family = ep["path"] as? String, let address = ep["address"] as? String,
                  family == "lan" || family == "ipv6" else { throw Failure.denied }
            let direct = owner.lock.withLock { valid && ((owner.lan && family == "lan") || (owner.ipv6 && family == "ipv6")) }
            var ingress: [String: String]?
            if path.count == 3, p["coordinatorIngress"] as? Bool == true, let instance = path[1]["instanceId"] as? String {
                ingress = ["targetDeviceId": ids[0], "targetInstanceId": instance]
            }
            guard direct || ingress != nil else { throw Failure.denied }
            try owner.lock.withLock {
                let now = Int64(Date().timeIntervalSince1970 * 1000)
                if owner.used.count >= 4096 { owner.used = owner.used.filter { $0.value > now } }
                guard expiry > now, owner.used.count < 4096, owner.used[ref] == nil else { throw Failure.denied }
                owner.used[ref] = expiry
            }
            return try Admission(self, family, address, expiry, signed, signature, direct, ingress)
        }
    }

    // grantMessage signs JSON.stringify(permit). Preserve its original order, including
    // optional fields added by newer peers. Only the authenticated bytes are consumed.
    private static func signedPermit(_ bytes: Data) -> String? {
        guard let marker = bytes.range(of: Data(#""permit":{"#.utf8)) else { return nil }
        let start = marker.upperBound - 1
        var depth = 0, quoted = false, escaped = false
        for i in start..<bytes.endIndex {
            let byte = bytes[i]
            if escaped { escaped = false; continue }
            if quoted && byte == 92 { escaped = true; continue }
            if byte == 34 { quoted.toggle(); continue }
            if quoted { continue }
            if byte == 123 { depth += 1 }
            if byte == 125 {
                depth -= 1
                if depth == 0 { return String(data: bytes[start...i], encoding: .utf8) }
            }
        }
        return nil
    }

    public final class Admission {
        private let route: Route, expiry: Int64, proof: String
        private var ready = false
        public let host: String, port: UInt16, attach: Data
        /// When direct access is disabled or fails, join service-v1 for this signed peer before sending attach.
        public let coordinatorIngress: [String: String]?
        public let directAllowed: Bool

        fileprivate init(_ route: Route, _ family: String, _ address: String, _ expiry: Int64, _ permit: String, _ signature: String, _ direct: Bool, _ ingress: [String: String]?) throws {
            directAllowed = direct; coordinatorIngress = ingress
            self.route = route; self.expiry = expiry
            guard let colon = address.lastIndex(of: ":"), let port = UInt16(address[address.index(after: colon)...]), port > 0,
                  !address.utf8.contains(0) else { throw Failure.denied }
            self.port = port
            let literal = String(address[..<colon])
            if family == "lan" {
                host = literal
                var ip = in_addr()
                guard inet_pton(AF_INET, literal, &ip) == 1 else { throw Failure.denied }
                let v = UInt32(bigEndian: ip.s_addr), a = v >> 24, b = (v >> 16) & 255
                guard a > 0, a < 224, a != 127, !(a == 169 && b == 254), !(a == 100 && (64...127).contains(b)),
                      !(a == 198 && (b == 18 || b == 19)) else { throw Failure.denied }
            } else {
                guard literal.first == "[", literal.last == "]" else { throw Failure.denied }
                host = String(literal.dropFirst().dropLast())
                var ip = in6_addr()
                guard inet_pton(AF_INET6, host, &ip) == 1 else { throw Failure.denied }
                let bytes = withUnsafeBytes(of: ip) { Array($0) }
                guard bytes[0] & 0xfe == 0xfc || bytes[0] & 0xe0 == 0x20,
                      !bytes.starts(with: [0x20, 1, 0x0d, 0xb8]) else { throw Failure.denied }
            }
            try route.check()
            proof = try route.owner.sign("Tandem/attach|\(signature)|0|1")
            guard signature.count == 128, proof.count == 128, (signature + proof).allSatisfy({ $0.isASCII && $0.isHexDigit }) else { throw Failure.denied }
            attach = Data(#"{"scope":"relaySet/1","permit":\#(permit),"signature":"\#(signature)","cursor":1,"from":0,"proof":"\#(proof)"}"#.utf8)
        }
        public func check() throws {
            try route.check()
            guard Date().timeIntervalSince1970 * 1000 < Double(expiry) else { throw Failure.denied }
        }
        public func timeout(_ limit: TimeInterval) -> TimeInterval { max(0, min(limit, Double(expiry) / 1000 - Date().timeIntervalSince1970)) }
        public func accept(_ frame: Data) throws {
            try check()
            guard !ready, frame.count <= 4096, let reply = try JSONSerialization.jsonObject(with: frame) as? Object,
                  let signature = reply["proof"] as? String else { throw Failure.denied }
            if reply["reason"] as? String == "over_quota",
               route.owner.verify(route.ids[0], "Tandem/reject|\(proof)|over_quota", signature) { throw Failure.unavailable }
            guard reply["reason"] == nil, route.owner.verify(route.ids[0], "Tandem/ready|" + proof, signature) else { throw Failure.denied }
            ready = true
        }
        public func sealHello(_ hello: Data) throws -> Data {
            try check()
            guard ready, let target = route.key["deviceId"], let text = String(data: hello, encoding: .utf8) else { throw Failure.denied }
            ready = false
            let bytes = try route.owner.seal(target, text)
            guard !bytes.isEmpty else { throw Failure.denied }
            try check()
            return bytes
        }
    }
}
