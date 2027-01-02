# Tandem

[中文](README.md) | **English**

**Tandem** is a lightweight Tailscale built with Blood that connects machines across different networks. **Open remote desktops and reach local ports or services with `hostname.tandem`** while regular traffic continues to use your existing proxy or VPN. Package sizes: macOS **3.53 MiB**, Windows **2.42 MiB**, Linux x86_64 **994 KiB**.

![Multiple devices sharing the same custom domains, routing ai.tandem, lab.tandem, and logs.tandem to services on different machines](assets/tandem-routing.webp)

- **Configure names once, sync everywhere**: Devices under the same account automatically get `hostname.tandem`; aliases and the root suffix sync end-to-end encrypted across every device.
- **Custom TDP2 encrypted transport**: Direct IPv4 TCP → IPv6 TCP → optional UDP direct → encrypted TCP relay fallback; multiplexes 64 concurrent streams per session without dropping connections on route change.
- **Keep existing network settings**: No TUN interface or changes to the default route, global DNS, `hosts`, or proxy server address.
- **Zero runtime dependencies**: Compiled natively with Blood 0.0.26 — no Electron, Node.js, or Go runtime; includes local AI RPC and macOS menu bar rates.

---

## Screenshots

![Tandem domain assignment board](assets/screenshots/domains-light.png)

| Login | Devices (Auto-discovery) |
| :---: | :---: |
| ![Tandem login screen](assets/screenshots/login-light.png) | ![Tandem devices list](assets/screenshots/devices-light.png) |
| **Traffic Log (Local Time / 4-Route Filters)** | **Domain Editor & Rewrite Preview** |
| ![Tandem traffic log](assets/screenshots/traffic-light.png) | ![Tandem domain editor and preview](assets/screenshots/domain-edit-light.png) |

<p align="center"><img src="assets/screenshots/menubar-rates.png" width="520" alt="macOS menu bar live throughput icon (dark and light mode)"></p>

> All captures above were taken on macOS in light mode using sample data. Built with [bloodcn](https://github.com/dazacode/bloodcn) components (`desktop/shadcn/`) and macOS `NSGlassEffectView`. Icons are bundled locally (including icons from [Lucide](https://github.com/lucide-icons/lucide/tree/89204a69c8cfa63369fdf300cd89540144ec69be/icons)).

---

## Network Strategy & TDP2 Protocol

With system resolution enabled on macOS, Tandem adds the exact names of published devices and services to the system bypass list for local proxies such as Clash and FlClash. It removes its own entries when names change or the session ends. Clash configuration stays untouched. If an older helper detects a conflict, use the repair button on the Devices page and approve the system prompt. Automatic repair excludes PAC, remote proxies and browser-specific proxy settings.

```text
Existing network
  Browser / Apps  --->  System DNS & Proxy  --->  Clash / FlClash / VPN  --->  Internet

Tandem
  Login / Sync    --->  HTTPS /account (sealed box)  --->  Relay server
  TCP / Desktop   --->  TDP2 encrypted link          --->  Direct IPv4 TCP > IPv6 TCP > UDP direct > TCP relay
  AI control      --->  ~/.tandem/agent.sock
  dev.tandem      --->  System resolver + loopback   --->  Peer TCP service
                  --->  Local SOCKS5 (127.0.0.1:17890)
```

Custom application-layer transport protocol **TDP2** (open source, full spec in [transport/README.md](transport/README.md)):

| Aspect | Design |
| --- | --- |
| Encryption & Binding | 16 B `TDL1` header (AAD) + `XChaCha20-Poly1305` (random 24 B nonce); ephemeral `X25519` + mutual `Ed25519` signatures bind account, server key, session scope, and both ephemeral keys |
| Path Selection | Direct IPv4 TCP (including routed intranets & VPNs) → IPv6 TCP → optional UDP direct (`TDO2` mapping query, IPv6 supported) → encrypted TCP relay; switches back to direct IPv4 when reachable |
| UDP Toggle | Coordinators always listen on UDP. Desktop apps enable it by default. CLI clients opt in with `--udp`. Both peers must enable UDP to try a direct UDP connection. |
| Multiplexing & Window | Up to **64** concurrent TCP streams per session; **128-record** receive window with cumulative ACKs; UDP ≤ 1,200 B, TCP records ≤ 64 KiB |
| Seamless Fallback | On timeout or drop, unacknowledged ciphertext is resent in order over TCP relay without breaking open local connections |
| Revocation & Isolation | Limits local proxy exceptions to published names, re-verifies account membership every 15 s and drops revoked devices |

---

## Key Differences

| Aspect | Tandem | Typical Tools |
| --- | --- | --- |
| Size & Runtime | Native Blood, **1–3.5 MiB** | Often ship Chromium / heavy runtimes |
| Network Coexistence | Zero system takeover; coexists with Clash / FlClash / VPNs | Often create virtual NICs or override DNS |
| Protocol & Routing | Custom TDP2 with 4-tier automatic path selection & fallback | Often tied to one transport or heavy stack |
| Account & Domains | Create account once, auto-discover, encrypted domain sync | Often require complex ACLs or per-device config |
| Ops & AI | Lightweight Relay + on-demand Web admin; RPC + Skill | Persistent heavy control plane, custom wrappers |

---

## Package Sizes (v0.4.3 Release)

| Artifact | Size | Contents |
| --- | ---: | --- |
| `Tandem-macOS-arm64.zip` | **3.53 MiB** | `tandem-ui`, `tandem`, `Updater.app`, icon & SVGs |
| `Tandem-Windows-x64.zip` | **2.42 MiB** | `tandem-ui.exe`, `tandem.exe`, SVGs |
| `Tandem-linux-x86_64.tar.gz` | **994 KiB** | `tandem`, `authority.cgi`, and server binaries |

Downloads: [GitHub Releases](https://github.com/yee94/tandem/releases/latest) (with SHA-256 checksums).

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

Regular account requests are capped at **1 KiB**, device revocations at **128 KiB**, and encrypted domain sync uploads at **2 MiB**. Raw data, reproduction scripts, and earlier synthetic-frame lab tests live in [benchmarks/README.md](benchmarks/README.md).

> Not yet measured: live cross-network TCP/UDP throughput, GUI idle CPU/memory, real desktop first-frame/latency, multi-client Relay concurrency.

---

## Feature Status

| Feature | Status |
| --- | --- |
| Account enrollment, discovery, device approval and revocation (sealed box) | Supported |
| End-to-end encrypted sync for root suffix, service aliases & rewrite rules | Live |
| System resolution (`hostname.tandem`) & local SOCKS5 / port mapping | Available on macOS / Linux (glibc) / Windows |
| [Device transport (TDP2)](SELF_HOSTING.md#设备间传输): IPv4 / IPv6 / optional UDP / relay / 64 streams | Experimental (macOS / Linux / Windows) |
| Remote desktop (auto privacy curtain between Macs; RDP on Windows) | Experimental (Windows untested on real hardware) |
| Local security events and optional traffic diagnostics | Live |
| macOS menu bar rates, service shortcuts & auto-updater (system `curl`) | Live |
| AI Control RPC (`~/.tandem/agent.sock` + built-in Skill) | Live (macOS / Linux) |
| Docker `tandem-relay` & on-demand `tandem-web` | Live |
| Custom HTTP path-rewrite forwarding | Planned (preview only today) |

---

## Quick Start

### 1. Sign In or Self-Host

- **Public trial**: Click **试用节点** on the login screen or [create an account](https://tandem.useyuri.top/) (supports enrollment, discovery, and encrypted domain sync; cross-device access requires an account on a self-hosted node with TDP2 enabled).
- **Existing server**: Generate the login line on a trusted computer and give only the account public key to the admin. Paste the same line on each device. The first joins immediately. For each new device, compare fingerprints and select Allow on an existing device. Older installations must sign in again.
- **Self-host**: Deploy `ghcr.io/yee94/tandem-relay:latest` (`amd64` / `arm64`) with [Docker Compose](SELF_HOSTING.md#docker-compose-部署). Add `--profile transport up -d relay link` to publish `8082/TCP` and `8082/UDP`. Or copy the [For AI prompt](SELF_HOSTING.md#for-ai--复制给你的-ai-助手).
- **Web admin**: [Launch `tandem-web` on demand](SELF_HOSTING.md#临时开启-web-管理后台) to create accounts, rotate keys, or revoke devices.

### 2. Access Devices & Manage Domains

Devices start the access service automatically on login (on Linux, run `tandem link up`) and receive `hostname.tandem`. When you enter just a port, the destination device connects to the service on `127.0.0.1`. Tandem preserves the original `Host` and adds no proxy headers. Keep each service’s authentication enabled. For browser access, allow the alias in services that check hostnames, for example `MAGPIE_PUBLIC_URL=http://magpie.tandem` for Magpie.

- **System resolution (recommended)**: Click **授权系统解析** in **Devices** on Windows or the signed macOS app (Linux glibc + systemd and Windows also support `tandem network install`; requires admin once). Then open `http://dev.tandem:3000/` or run `ssh dev.tandem`.
- **Without system resolution**: Use local SOCKS5 or port mapping:
  ```sh
  tandem domain machines
  curl --noproxy '' --proxy socks5h://127.0.0.1:17890 http://dev.tandem:3000/
  tandem link access dev.tandem 3000 13000
  ```
- **Service aliases & root suffix**. In **Domains → Assign Domain**, pick a device, short name and port. Open `http://name.tandem` over HTTP on port 80. Device domains also block port 443. Edit old HTTPS entries to point to the service’s actual HTTP endpoint. Settings sync encrypted across your account. Change the root suffix with `tandem domain root team.test`. Path rewrites are preview-only.
  ```sh
  build/tandem domain add API "$OTHER_CARD" http://127.0.0.1:8080/api api --rewrite /api /v1
  build/tandem domain preview api '/api/users?page=1'
  ```

See [device domains and access](SELF_HOSTING.md#设备域名与访问) for details.

### 3. AI Control

On macOS, enable **Settings → AI Control** and click **Copy for AI** ([skills/tandem/SKILL.md](skills/tandem/SKILL.md)). On macOS / Linux you can also run `tandem rpc serve`. Listens on `~/.tandem/agent.sock` only and stops when toggled off or on exit.

### 4. CLI Account & Device Commands

```sh
# Admin
export TANDEM_SERVER_DIR="$HOME/.tandem-server"
build/tandem server init "https://auth.example.com/account"
# Trusted client. Set PIN to the server public key and use a new private file.
umask 077
build/tandem account keygen studio https://auth.example.com/account "$PIN" > "$PRIVATE_LOGIN_FILE"
build/tandem account public < "$PRIVATE_LOGIN_FILE"
# Admin receives only the printed account public key
build/tandem server create studio "$ACCOUNT_PUBLIC_KEY"
build/tandem server list

# Client
build/tandem identity
build/tandem login < "$PRIVATE_LOGIN_FILE"  # Login line contains secret; stdin only
# If pending, verify the request on an existing device and approve or reject it
build/tandem requests
build/tandem approve "$OTHER_CARD"
# On the requesting device, complete sign-in
build/tandem whoami
build/tandem discover
build/tandem list
build/tandem status "$OTHER_CARD"
build/tandem traffic
build/tandem traffic clear
```

By default, the local log retains the time, type and outcome of events such as sign-ins, device approvals, desktop permission checks and failures. `tandem traffic on` adds route type, byte counts and duration for troubleshooting. Run `tandem traffic off` or sign out to disable diagnostics. The log holds up to 128 events in total and excludes addresses, ports, device identifiers and message contents.

---

## Building & Platforms

### Windows x64 (Experimental)

Extract `Tandem-Windows-x64.zip` and run `Tandem\tandem-ui.exe` (keep `tandem.exe` and `svg` alongside it). Unsigned build; identity lives in `%LOCALAPPDATA%\.tandem`; uses system `curl.exe` and `mstsc.exe`. Build requires the [Blood 0.0.26 Windows toolchain](https://github.com/anomalyco/blood/blob/v0.0.26/docs/windows-bootstrap.md), PowerShell 7.3+, and vcpkg:

```powershell
pwsh -File scripts/windows.ps1 -VcpkgRoot C:\vcpkg
```

### macOS & Linux

Requires [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26), Clang (Linux 16+), libsodium, and system `curl` (macOS targets Apple Silicon / macOS 15+):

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
