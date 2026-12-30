# Tandem Mobile Architecture Contract

This document defines the shared architecture, wire formats, deterministic algorithms, and strict file ownership boundaries for the Tandem iOS + Android mobile client inside the `yee94/tandem` monorepo.

## 1. Monorepo Paths & Toolchain
- Workspace root (independent worktree on branch `feature/mobile`): `/Users/yee.wang/.local/share/opencode/worktree/ffc9b9/mobile`
- Mobile app source: `mobile/`
- Pinned Vein checkout (already present in worktree): `build/vein-3fee6eb22f62ae3824d7347c3058fb757c69441c`
- Blood toolchain: `0.0.26` (`$HOME/.blood/bin/blood`)
- App identity:
  - `NAME=Tandem`
  - `ID=dev.yee94.tandem.mobile`
  - `GROUP=group.dev.yee94.tandem.mobile`
  - Vein app folder name when synced: `apps/tandem_mobile` (package name `tandem_mobile`)
- Commit & privacy rule: keep repository strictly public-facing with personal git identity only.

### Vein Swift Bridge Exact Signatures (from `host/shared/native/use/swift.swift`)
```swift
// Must be defined once in mobile/swift/*.swift:
@MainActor func veinParts() {
    Vein.answer("tunnel.start") { text in ... }   // async throws -> String
    Vein.answer("tunnel.stop") { _ in ... }
    Vein.answer("tunnel.status") { _ in ... }
    Vein.answer("tunnel.sync") { text in ... }
    Vein.answer("tunnel.open_web") { text in ... }
}
// Push events back to Blood `system.on_host`:
Vein.tell("tunnel.state", "running\tne")
Vein.tell("tunnel.stats", "1200\t4800\t12000\t48000\t5\t2")
Vein.tell("tunnel.log", "23:11:02\tmacbook.tandem\tlan\t198.18.42.19:80")
```
Note: `mobile/swift/*.swift` is compiled for iOS (and optionally macOS if tested on Mac), so guard UIKit/SafariServices/iOS-only code with `#if os(iOS)` where appropriate, and keep `NetworkExtension` guarded with `#if canImport(NetworkExtension)`.

### Vein Extension Build Note (`bin/vein`)
- `mobile/extensions/tunnel/extension.conf`:
  ```sh
  KIND=com.apple.networkextension.packet-tunnel
  CLASS=PacketTunnelProvider
  ```
- Because `extensions/tunnel/` has `.swift` files, `bin/vein` sets `NSExtensionPrincipalClass` to `tunnel.PacketTunnelProvider` automatically.
- `mobile/extensions/tunnel/ios.entitlements` and `mobile/ios.entitlements` declare App Groups (`group.dev.yee94.tandem.mobile`) and `com.apple.developer.networking.networkextension` (`packet-tunnel-provider`).
- `mobile/vein.conf` must set `GROUP=yes` (which expands to `group.dev.yee94.tandem.mobile`).

## 2. Split-Tunnel Network Contract (iOS + Android + Blood)
All three layers MUST implement the exact same deterministic virtual IP mapping and Split-Tunnel policy so that PC-like domain access (`host.tandem`, `alias.tandem`, or custom root zone) works identically on iOS and Android without capturing public internet traffic:

- **Virtual CIDR**: `198.18.0.0/16` (RFC 2544 benchmark range, never conflicts with LAN `10.x`/`172.16.x`/`192.168.x` or CGNAT `100.64.x`).
- **Virtual DNS & Gateway IP**: `198.18.0.1` (`0xC6120001`).
- **Tunnel Interface IP**: `198.18.0.2` (`0xC6120002`).
- **Deterministic Domain -> IPv4 Mapping** (aligned with `cli/resolver.blood` FNV-1a 32-bit hash):
  - Normalize domain to lowercase and strip trailing dot `.`.
  - Compute 32-bit FNV-1a hash:
    - `hash = 2166136261` (`0x811C9DC5`)
    - For each ASCII byte `b`: `hash = ((hash ^ b) * 16777619) & 0xFFFFFFFF`
  - Slot range: `slot = (hash % 65500) + 16` (reserves `198.18.0.0` .. `198.18.0.15` for gateway/DNS/interface and `198.18.255.236` .. `255` for broadcast).
  - Resulting IPv4: `0xC6120000 + slot`, i.e., `198.18.((slot >> 8) & 0xFF).(slot & 0xFF)`.
  - Collision resolution when building a table from sorted/ordered domain list: increment `slot = ((slot - 16 + 1) % 65500) + 16` until unused.
- **Split-Tunnel Policy**:
  - **iOS (`NEPacketTunnelProvider`)**:
    - `NEPacketTunnelNetworkSettings(tunnelRemoteAddress: "198.18.0.1")`
    - `ipv4Settings`: address `198.18.0.2`, mask `255.255.0.0`, `includedRoutes = [NEIPv4Route(destinationAddress: "198.18.0.0", subnetMask: "255.255.0.0")]` (NO default route `0.0.0.0/0`!).
    - `dnsSettings`: `NEDNSSettings(servers: ["198.18.0.1"])`, `matchDomains = [rootZone]` (e.g. `["tandem"]`), `matchDomainsNoSearch = true`.
  - **Android (`VpnService`)**:
    - `addAddress("198.18.0.2", 16)`
    - `addRoute("198.18.0.0", 16)` (NO `0.0.0.0/0`!)
    - `addDnsServer("198.18.0.1")`
    - `addSearchDomain(rootZone)`
    - `addDisallowedApplication(packageName)` to avoid tunnel loops.
- **DNS Response Behavior**:
  - Only answer `IN A` (type 1, class 1) queries matching the configured root zone and published domain table.
  - Return `NOERROR` with 1 A record (`TTL = 2s`) for matched domains.
  - Return `NOERROR` (0 answers / NODATA) for matched domain with `AAAA` (type 28) or other non-A record types.
  - Return `NXDOMAIN` (rcode 3) for unknown domains within the root zone, or `REFUSED` (rcode 5) for domains outside the root zone.

## 3. Shared Bridge & App Group Protocol
Shared settings keys (via Vein `system.set_shared` / App Group `UserDefaults(suiteName: "group.dev.yee94.tandem.mobile")` / Android SharedPreferences):
- `tandem.zone`: root domain suffix, e.g. `"tandem"`
- `tandem.mode`: routing mode, `"split"` | `"direct"` | `"relay"`
- `tandem.routes`: newline-separated TSV records: `<domain>\t<virtual_ip>\t<device_host>\t<target_port>\t<path>\t<peer_card>\t<kind>`. Machine routes preserve the requested TCP port. Alias routes select a configured loopback port. The native adapter forwards raw IPv4 TCP over authenticated `host-v1` streams.
  - Example: `macbook.tandem\t198.18.42.19\tmacbook\t80\tlan`
- `tandem.account`: current account display / relay endpoint summary (no private keys in plain text)
- `tandem.status`: `"stopped"` | `"starting"` | `"running"` | `"error:<msg>"`
- `tandem.stats`: tab-separated `"<up_bps>\t<down_bps>\t<up_total>\t<down_total>\t<uptime_sec>\t<active_conns>"`

Swift `Vein.answer(name)` actions called by Blood via `system.ask_swift`:
- `"transport.config"`: the first line contains expiry in Unix seconds, authority URL and verified inbox digest separated by tabs. The remaining private configuration follows `native/td_mobile.h` and stays in memory. An empty payload revokes all channels. The VPN can renew a 45-second lease using a fresh signed inbox challenge only while the verified directory remains unchanged.
- `"tunnel.start"`: payload = `"<zone>\t<mode>"`. Return `"ok:ne"` or `"ok:android"` only after the system tunnel starts. Unsupported hosts return an error.
- `"tunnel.stop"`: payload = `""` -> stops tunnel; replies `"ok"`.
- `"tunnel.status"`: payload = `""` -> replies `"<status>\t<backend>\t<uptime_sec>\t<up_bps>\t<down_bps>\t<up_total>\t<down_total>"`.
- `"tunnel.sync"`: payload = routes TSV -> persists to App Group and notifies extension; replies `"ok:<count>"`.
- `"tunnel.open_web"`: payload = URL string -> opens in `SFSafariViewController` / external browser; replies `"ok"`.

Swift -> Blood push events via `Vein.tell(name, text)` (received by `system.on_host`):
- `"tunnel.state"`: `"<status>\t<backend>"`
- `"tunnel.stats"`: `"<up_bps>\t<down_bps>\t<up_total>\t<down_total>\t<uptime_sec>\t<active_conns>"`
- `"tunnel.log"`: `"<timestamp>\t<domain>\t<path>\t<detail>"`

## 4. Visual & Animation Design Spec (Aligned with FlClash Mobile Screenshot + Tandem Ocean Blue)
- **No purple** anywhere. Primary accent is Tandem Ocean Blue `#4C8DFF` (light mode `#2563EB`, dark mode `#4C8DFF`).
- **Dark Mode Palette** (matching the reference screenshot):
  - Page background: `#0E1013` (Pure Black option: `#000000`)
  - Card surface: `#181B20` (subtle 1pt border `#262B33`)
  - Nested block / sub-card surface: `#22262D`
  - Track / subtle pill surface: `#2B303A`
  - Running green chip: fill `#163322`, dot & text `#4ADE80`
  - Stopped gray chip: fill `#252932`, dot & text `#94A3B8`
  - Primary text: `#F8FAFC`, Secondary text: `#94A3B8`, Tertiary text: `#64748B`
- **Light Mode Palette**:
  - Page background: `#F2F5FA`, Card `#FFFFFF`, Nested block `#EEF2F8`, Primary `#2563EB`, Text `#0F172A`.
- **Radii** (continuous superellipse via Vein `Decor { smooth: true }`):
  - Main dashboard card: `34.0`
  - Inner sub-card (Upload/Download): `22.0`
  - Mode connected button selected: `26.0` (capsule), unselected outer: `22.0`, inner: `12.0`
  - Floating NavigationDock: `32.0` capsule with `vein.Backdrop { glass: .Regular, interactive: true, ... }` (native iOS 26 Liquid Glass!)
- **Key Animations** (matching FlClash):
  - **Status Hero Card**:
    - Right-side large ocean-blue button (`88pt` diameter): morphs smoothly (`v.morph(0.42)`) between a circle (stopped, with Play triangle) and a 9-lobed Material 3 Cookie shape (running, with Pause bars), plus slow continuous gentle rotation when running (`vein.Drive { by: .Time, passes: 0 }` / `vein.Transform`) and spring press feedback.
    - Soft radial ocean-blue glow backdrop (`GlowBackdrop`) behind the button expanding when running.
    - Left-side 10-lobed Cookie badge (`48pt`) displaying current root badge (e.g. `TD`), bold domain title (e.g. `*.tandem`), status/path pills (`分流 VPN` + `直连优` / `4 台在线`), and 2 bottom metadata cells (`运行时长 00:00:00` + `根域名 .tandem`).
  - **Network Speed Card**:
    - 2 side-by-side nested cards (`↑ 上传` and `↓ 下载`), bold large number + unit, cumulative total below, and smooth bottom-right sparkline curve + area gradient (`vein.Canvas`) updated live every second.
  - **Routing Mode Card (`接入模式`)**:
    - 3-segment ConnectedButtonGroup (`分流` / `直连` / `中继`) with spring transitions (`v.motion`) and haptics (`system.haptic(.Selection)`).
  - **Floating NavigationDock**:
    - 4 tabs: `仪表盘` / `设备` / `域名` / `工具`.
    - Active tab has pill highlight with `v.shared_element("dock-pill")` spring glide + ocean blue filled icon & label.

## 5. Strict Parallel Ownership Boundaries (No File Overlap)
- **Agent 1 (Blood Core & Vein UI + Probe UI Integration Tests)**:
  - Owns: `mobile/vein.conf`, `mobile/package.blood`, `mobile/mobile.blood`, `mobile/theme.blood`, `mobile/shapes.blood`, `mobile/dashboard.blood`, `mobile/pages.blood`, `mobile/dock.blood`, `mobile/net.blood`, `mobile/mobile_tests.blood`
  - Must NOT touch `mobile/swift/`, `mobile/extensions/`, `mobile/android/`, `mobile/tests/`, `mobile/ios.entitlements`, or `scripts/`.
- **Agent 2 (iOS Split-Tunnel Extension, Swift Bridge & Swift Tests)**:
  - Owns: `mobile/ios.entitlements`, `mobile/swift/tunnel.swift`, `mobile/extensions/tunnel/extension.conf`, `mobile/extensions/tunnel/ios.entitlements`, `mobile/extensions/tunnel/SplitDns.swift`, `mobile/extensions/tunnel/PacketTunnelProvider.swift`, `mobile/tests/ios_tunnel_test.swift`
  - Must NOT touch `*.blood`, `mobile/vein.conf`, `mobile/android/`, or `scripts/`.
- **Agent 3 (Android Split-Tunnel VpnService, Java Tests & Monorepo Build/Integration Test Scripts)**:
  - Owns: `mobile/android/java/dev/yee94/tandem/SplitDnsEngine.java`, `mobile/android/java/dev/yee94/tandem/TandemVpnService.java`, `mobile/android/java/dev/yee94/tandem/TandemAndroidBridge.java`, `mobile/tests/AndroidSplitDnsTest.java`, `scripts/mobile.sh`, `scripts/test-mobile.sh`
  - Must NOT touch `*.blood`, `mobile/vein.conf`, `mobile/swift/`, `mobile/extensions/`, or `mobile/ios.entitlements`.

## 6. Remote Desktop Contract (`screen-v1`, Yuri-Aligned)
- `rd.open` ends with the verified peer card in column nine. Each `rd.event` starts with the session owner and a tab. Only a decoded `video` event for that owner enters the live state. Send cursor mode only after the host advertises support.
- **Adaptive Virtual Display Viewport** (byte-identical across Blood `transport/screen.blood` & `mobile/remote_desktop_core.blood`, Swift `TandemRdWire`, Android `TandemRemoteDesktopBridge`):
  - Device classes: `0 = Desktop`, `1 = Tablet` (`min(w, h) >= 600`), `2 = Phone`.
  - Quality presets: `0 = Auto`, `1 = High`, `2 = Saver`.
  - Reference vectors: Desktop `1441×901@2x Auto` -> `1440×900@2x` (`<=2560×1440px`), Tablet `820×1180@2x Saver` -> `1024×1180` (`<=1920×1080px`), Phone portrait `360×800@3x Auto` -> `800×1280@2x` (`1600×2560px`), Phone landscape `844×390@3x Auto` -> `1280×720@2x` (`2560×1440px`).
- **Three Interaction Modes (`Trackpad` / `Cursor` / `Drag`)**:
  - `Trackpad` (default): relative cursor with Screens-style nonlinear acceleration (`trackpad_gain`), tap left-click with 90ms press pulse, tap-and-half-drag (`380ms` / `200ms`), two-finger tap right-click, two-finger scroll with inertia (`0.88` decay), two-finger pinch zoom (`0.5x..5x`), 32pt edge auto-follow while zoomed, local vector cursor (`L=36 / M=28 / S=22`), sends `type=23` `cursorMode=1 (local)` to hide host cursor.
  - `Cursor` (direct touch): tap-to-click at mapped normalized coordinates, press-drag selection, 550ms long-press right-click, two-finger pinch zoom, sends `type=23` `cursorMode=0 (host)`.
  - `Drag` (pan/zoom): single-finger viewport pan without remote pointer events, double-tap `2.5x <-> 1.0x` anchor zoom toggle, pinch zoom, sends `type=23` `cursorMode=0 (host)`.
- **Wire Protocol Addition**:
  - `type = 23` (viewer -> host, 2 bytes): `[23, cursor_mode]` where `0 = host`, `1 = local`, handled by `transport/screen.blood`, `cli/native/capture.m`, and `cli/native/screen.m`.
