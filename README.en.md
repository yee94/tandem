# Tandem

[中文](README.md) | **English**

**Tandem** connects devices across networks for remote desktop and TCP service access. It is written in Blood and preserves the system proxy and default route.

![A Mac mini and a MacBook share three domain mappings. ai.tandem and lab.tandem reach separate Magpie instances, and logs.tandem reaches Runmark.](assets/tandem-routing.webp)

**Assign a name once.** Set up `logs.tandem` on your Mac mini, then open the same address on a MacBook signed in to the same account to reach the same Runmark service.

- **Custom TDP2 protocol**: Direct IPv4 TCP first, then IPv6 TCP, optional UDP direct, and encrypted TCP relay fallback; multiplexes 64 concurrent streams per session without dropping connections on route change.
- **Zero network takeover**: No TUN interface, system proxy edits, default route changes, global DNS hijack, or `hosts` edits — coexists cleanly with Clash / FlClash / existing VPNs.
- **Zero runtime dependencies**: Compiled natively with Blood 0.0.26 — no Electron, Node.js, or Go runtime.
- **AI-native + live rates**: One Settings toggle enables local Unix Socket RPC (built-in Skill); macOS menu bar shows live up/down throughput.

---

## Screenshots

| Login | Devices (Auto-discovery) |
| :---: | :---: |
| ![Tandem login screen](assets/screenshots/login-light.png) | ![Tandem devices list](assets/screenshots/devices-light.png) |
| **Device Links & Desktop / Port Forwarding** | **Domain Editor & Rewrite Preview** |
| ![Tandem device links modal](assets/screenshots/links-light.png) | ![Tandem domain editor and preview](assets/screenshots/domain-edit-light.png) |
| **Traffic Log (Local Time / 4-Route Filters)** | **Settings (Rates / AI / UDP Toggle)** |
| ![Tandem traffic log](assets/screenshots/traffic-light.png) | ![Tandem settings page](assets/screenshots/settings-light.png) |

<p align="center"><img src="assets/screenshots/menubar-rates.png" width="520" alt="macOS menu bar live throughput icon (dark and light mode)"></p>

> All captures above were taken on macOS in light mode using sample data. Built with [bloodcn](https://github.com/dazacode/bloodcn) components (`desktop/shadcn/`) and macOS `NSGlassEffectView`. Icons are bundled locally (including icons from [Lucide](https://github.com/lucide-icons/lucide/tree/89204a69c8cfa63369fdf300cd89540144ec69be/icons)).

---

## Network Strategy & TDP2 Protocol

Regular traffic keeps using your existing proxy or VPN. Tandem handles only its own requests, so both paths stay separate.

```text
Existing network
  Browser / Apps  --->  System DNS & Proxy  --->  Clash / FlClash / VPN  --->  Internet

Tandem
  Login / Discover --->  HTTPS /account (sealed box)  --->  Relay server
  TCP / Desktop   --->  TDP2 encrypted link          --->  Direct IPv4 TCP > IPv6 TCP > UDP direct > TCP relay
  AI control      --->  ~/.tandem/agent.sock
  dev.tandem      --->  System resolver + loopback  --->  Peer TCP service
                  --->  Local SOCKS5 gateway         --->  Peer TCP service
```

Custom application-layer transport protocol **TDP2** (open source, full spec in [transport/README.md](transport/README.md)):

| Aspect | Design |
| --- | --- |
| Encryption & Binding | 16 B `TDL1` header (AAD) + `XChaCha20-Poly1305` (random 24 B nonce); handshake uses ephemeral `X25519` + mutual `Ed25519` signatures binding account, server key, session scope, and both ephemeral keys |
| Path Selection | Direct IPv4 TCP first (including routed intranets and VPNs) → IPv6 TCP → optional UDP direct (44 B `TDO2` mapping query, IPv6 supported) → encrypted TCP relay fallback; switches back to direct IPv4 automatically when reachable |
| UDP direct | Linux clients and coordinators require `--udp` to enable UDP. macOS and Windows enable it by default. Use `--no-udp` on any participant to keep only Direct IPv4 TCP, IPv6 TCP and relay |
| Multiplexing & Window | Up to **64** concurrent TCP streams per session; **128-record** receive window with cumulative ACKs; UDP datagrams ≤ 1,200 B (1,135 B payload), TCP records ≤ 64 KiB (65,471 B payload) |
| Seamless Fallback | On timeout or drop, unacknowledged ciphertext is resent in order over TCP relay without breaking open local connections |
| Zero Takeover & Revocation | Leaves TUN / proxy / routes / global DNS / `hosts` untouched; re-verifies membership every 15 s and disconnects revoked devices at revalidation |

---

## Key Differences

| Aspect | Tandem | Typical Tools |
| --- | --- | --- |
| Size & Runtime | Native Blood, **2–3 MiB** desktop | Often ship Chromium / heavy runtimes |
| Network Coexistence | Zero system takeover; coexists with Clash / FlClash / VPNs | Often create virtual NICs or override DNS |
| Protocol & Routing | Custom TDP2: Direct IPv4 TCP → IPv6 TCP → optional UDP → TCP relay auto-switch | Often tied to one fixed transport or heavy stack |
| Account & Trust | Create account once, auto-discover devices, automatic access | Often require complex ACLs or paid tiers |
| Device domains | `hostname.tandem` for TCP services | Often use raw IP:port or custom CA |
| Ops & AI | Lightweight Relay + on-demand Web admin; Unix Socket RPC + Skill | Persistent heavy control plane, custom wrappers |

---

## Package Sizes

| Artifact | Size | Contents | Source |
| --- | ---: | --- | --- |
| `Tandem-macOS-arm64.zip` | **3.09 MiB** | `tandem-ui`, `tandem`, `Updater.app`, icon & SVGs | 0.2.0 local build |
| `Tandem-Windows-x64.zip` | **2.15 MiB** | `tandem-ui.exe`, `tandem.exe`, SVGs | CI (`0dc76eb`) |
| `Tandem-linux-arm64.tar.gz` | **838 KiB** | `tandem`, `authority.cgi`, `tandem-relay`, `tandem-lab` | 0.1 local build |
| `Tandem-linux-x86_64.tar.gz` | **1.36 MiB** | Same as above, static `libsodium 1.0.23` | 0.1 local build |

Single binaries: macOS ARM64 (0.2.0) `tandem-ui` **2.63 MiB**, `tandem` **1.34 MiB**, `updater` **493 KiB**, `authority.cgi` **478 KiB**, `Tandem.icns` **935 KiB**; Linux ARM64 (0.1) `tandem` **642 KiB**, `authority.cgi` **322 KiB**, `tandem-relay` **130 KiB**.

---

## Benchmark

### Encrypted Record Forwarding & Relay (macOS ARM64, 64 KiB records)

Local anonymous-pipe round-trip through the real `build/tandem-relay` binary; the client encrypts, decrypts, and verifies every record. CPU is single-core share:

| Scenario | Rate | Client CPU | Relay CPU | Total CPU | Client / Relay RSS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Serial, paced (5 s) | **20.00 MiB/s** | 6.52% | **0.33%** | **6.85%** | 1.91 / 1.73 MiB |
| Pipelined, paced (5 s) | **20.00 MiB/s** | 6.55% | **0.35%** | **6.90%** | 1.94 / 1.72 MiB |
| Serial, unpaced (median) | **311.98 MiB/s** | 96.24% | 3.47% | 99.70% | 1.89 / 1.73 MiB |
| Pipelined, unpaced (median) | **649.72 MiB/s** | 197.95% | 9.71% | 207.67% | 1.92 / 1.73 MiB |

### Account Admission Latency (5 warmup, 100 serial requests)

| Path | Pass | P50 | P95 | P99 |
| --- | ---: | ---: | ---: | ---: |
| Mac → Linux x86_64 (HTTPS over SSH) | 100/100 | **69.67 ms** | 80.73 ms | 90.39 ms |
| Linux x86_64 → local (HTTPS) | 100/100 | **10.20 ms** | 13.82 ms | 25.94 ms |
| macOS ARM64 → local (HTTP) | 100/100 | **10.05 ms** | 11.38 ms | 11.71 ms |
| Linux ARM64 → local (HTTP) | 100/100 | **4.89 ms** | 5.18 ms | 5.38 ms |

Regular account requests are capped at **768 B** (observed 372–458 B up / 138–141 B down). Encrypted domain uploads are capped at **2 MiB**. The desktop runs a device access process while signed in. Earlier synthetic-frame codec lab results (320×180 RGBA, 4.55 MiB RSS, unrelated to real remote desktop throughput), raw logs, and reproduction scripts live in [benchmarks/README.md](benchmarks/README.md).

> Not yet measured: live cross-network TCP/UDP throughput, GUI idle CPU/memory, real desktop first-frame/latency, multi-client Relay concurrency.

---

## Feature Status

| Feature | Status |
| --- | --- |
| Single-creation accounts, auto-discovery, automatic access & revocation (sealed box) | Live |
| [Device transport (TDP2)](SELF_HOSTING.md#设备间传输): Direct IPv4 TCP / IPv6 TCP / optional UDP hole punching / TCP relay / 64 streams | Experimental (macOS / Linux / Windows) |
| Remote desktop directly from the device list, with an automatic privacy curtain between Macs and RDP on Windows | Experimental (Windows untested on real hardware) |
| Traffic log (local timezone, LAN / IPv6 direct / UDP direct / relay / failed filters, no payloads) | Live |
| macOS menu bar live throughput & account service shortcuts | Live |
| AI Control RPC (single toggle `~/.tandem/agent.sock` + built-in Skill) | Live (macOS / Linux) |
| macOS auto-updater (system `curl`, no `gh`) | Live |
| Docker `tandem-relay` & on-demand `tandem-web` | Live |
| `.tandem` domain board, prefix rewrite & preview | Device domains work, custom paths are preview only |
| System resolution / custom HTTP path forwarding | Optional on macOS, Linux (glibc) and Windows. Path rewrites are preview only. |

---

## Quick Start

### 1. Sign In or Self-Host

- **Public trial**: Choose **试用节点** on the login screen, or [create an account](https://tandem.useyuri.top/) (the browser generates the key and submits only the public key and signature). Updated trial nodes support registration, discovery and encrypted domain sync. For device access, use an account on a self-hosted node with TDP2 enabled.
- **Existing server**: Your admin creates the account once and delivers the full login line over an encrypted channel. Devices auto-discover peers under the same account.
- **Self-host** with [Docker Compose](SELF_HOSTING.md#docker-compose-部署) using `ghcr.io/yee94/tandem-relay:latest` (`amd64` / `arm64`). Add `--profile transport up -d relay link` to publish `8082/TCP`. Overlay [compose.udp.yaml](relay/compose.udp.yaml) to enable UDP and publish `8082/UDP`. You can also copy the [For AI prompt](SELF_HOSTING.md#for-ai--复制给你的-ai-助手).
- **Web admin**: [Launch `tandem-web` on demand](SELF_HOSTING.md#临时开启-web-管理后台) to create accounts, rotate keys, or revoke devices.

### 2. Device Links & Port Forwarding

Each device gets `hostname.tandem`. The desktop app starts device access on login. On Linux run `tandem link up`. This grants other devices in your account access to **all TCP services on 127.0.0.1**. Keep service authentication enabled. Upgrade both clients, the directory and the TDP2 coordinator together.

Choose **Devices → Access** to copy the full HTTP URL or, on Mac, open it in your default browser. A green dot means online, a gray dot means offline, and a hollow dot means unconfirmed. Use **Settings → TCP Port Forwarding** for custom ports, HTTPS, and local TCP mappings. Leave the local port empty for automatic assignment.

Enable system resolution in Devices on Windows or in the signed macOS app. On Linux (glibc and systemd) or Windows, you can also run `tandem network install`. Approve installation once, then sign in on the desktop or run `tandem link up` as your regular user. Run `tandem network remove` on Linux or Windows to uninstall the integration.

Open `http://dev.tandem:3000/` in a browser or run `ssh dev.tandem` if the peer runs those services. Tandem resolves assigned names and leaves the default route and global proxy alone. Run `tandem domain root team.test` to change the suffix for all device names and aliases on the account.

Devices on the same account sync the suffix, aliases, targets, URLs and rewrite rules with end-to-end encryption. This release reads account settings only. Recreate local aliases after upgrading. See the [upgrade and key rotation instructions](SELF_HOSTING.md#设备域名与访问).

Without system resolution, use SOCKS5 with proxy-side hostname resolution or create a local mapping.

```sh
tandem domain machines
curl --noproxy '' --proxy socks5h://127.0.0.1:17890 http://dev.tandem:3000/
# Alternative for clients without SOCKS5 support. Keep this command running.
tandem link access dev.tandem 3000 13000
```

The mapping is available at `127.0.0.1:13000`. `ready` confirms account membership. Verify connectivity with a request to the service. See the [deployment guide](SELF_HOSTING.md#设备域名与访问) for prerequisites and troubleshooting.

### 3. Domain Board & AI Control

![Tandem domain assignment board](assets/screenshots/domains-light.png)

- **Optional service aliases**. In **Domains → Assign Domain**, choose a device and enter a short name and a target port to use port 80 on the alias. HTTPS loopback targets use port 443 and the target service provides the certificate. Paths, rewrite rules and non-loopback targets support URL previews only.
  ```sh
  build/tandem domain add Magpie "$OTHER_CARD" http://127.0.0.1:3456/magpie magpie --rewrite /api /v1
  build/tandem domain preview magpie '/api/users?page=1'
  ```
- **AI Control**: On macOS, toggle **Settings → AI Control** and click **Copy for AI** (see [skills/tandem/SKILL.md](skills/tandem/SKILL.md)). On macOS / Linux you can also run `tandem rpc serve`. Listens on `~/.tandem/agent.sock` only and stops when toggled off or on exit.

### 4. CLI Account & Device Commands

```sh
# Admin
export TANDEM_SERVER_DIR="$HOME/.tandem-server"
build/tandem server init "https://auth.example.com/account"
build/tandem server create studio https://auth.example.com/account
build/tandem server list

# Client
build/tandem identity
build/tandem login < "$PRIVATE_LOGIN_FILE"  # Login line contains secret; stdin only
build/tandem whoami
build/tandem discover
build/tandem list
# Set OTHER_CARD to the full device identifier from the list.
build/tandem status "$OTHER_CARD"
build/tandem traffic
build/tandem traffic clear
```

---

## Building & Platforms

### Windows x64 (Experimental)

Extract `Tandem-Windows-x64.zip` and run `Tandem\tandem-ui.exe` (keep `tandem.exe` and `svg` alongside it). Unsigned build; identity lives in `%LOCALAPPDATA%\.tandem`; uses system `curl.exe` and `mstsc.exe`. Build requires the [Blood 0.0.26 Windows toolchain](https://github.com/anomalyco/blood/blob/v0.0.26/docs/windows-bootstrap.md), PowerShell 7.3+, and vcpkg:

```powershell
pwsh -File scripts/windows.ps1 -VcpkgRoot C:\vcpkg
```

### macOS & Linux

Requires [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26), Clang (Linux 16+), libsodium, and system `curl` (macOS targets Apple Silicon / macOS 27+):

```sh
sh scripts/test.sh
sh scripts/build.sh
```

macOS auto-update checks [GitHub Releases](https://github.com/yee94/tandem/releases/latest) via system `curl`; initial installs and upgrades from older builds require manually extracting the ZIP.

---

## Security Boundaries

- Local identity seeds use `0700` directory and `0600` file permissions.
- Beyond HTTPS, all client↔Relay requests and replies use libsodium sealed boxes, Ed25519 signatures, and fresh nonces. Plaintext requests are rejected; upgrade both sides together. Use an SSH tunnel for remote Web administration.
- TDP2 uses ephemeral X25519 key agreement and XChaCha20-Poly1305 encryption, binding account, server public key, session scope, and both ephemeral keys via mutual signatures. Relays forward ciphertext only and cannot read payloads (they can observe peers, session scopes, and timing).
- Local loopback listener ports can be accessed by other processes on the same machine; keep your services' own authentication enabled.
- Not independently security-audited.

---

[Self-Hosting (中文)](SELF_HOSTING.md) · [TDP2 Protocol (中文)](transport/README.md) · [Architecture (中文)](DEVELOPMENT.md) · [Benchmark (中文)](benchmarks/README.md) · [AI Skill (中文)](skills/tandem/SKILL.md)
