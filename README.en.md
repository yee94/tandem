# Tandem

[中文](README.md) | **English**

Tandem is a lightweight cross-device connectivity tool built natively with **Blood 0.0.26**. Create an account once, let your devices discover each other automatically, and pair once to trust by default. Its custom **TDP2** encrypted transport prefers LAN TCP, then IPv6 TCP, tries optional UDP hole punching, and falls back to an encrypted TCP relay — without touching your system network.

- **Custom TDP2 protocol**: LAN TCP first, then IPv6 TCP, optional UDP direct, and encrypted TCP relay fallback; multiplexes 64 concurrent streams per session without dropping connections on route change.
- **Zero network takeover**: No TUN interface, system proxy edits, default route changes, global DNS hijack, or `hosts` edits — coexists cleanly with Clash / FlClash / existing VPNs.
- **Tiny native binaries**: macOS **3.09 MiB**, Windows **2.15 MiB** — no Electron, Node.js, or Go runtime.
- **AI-native + live rates**: One Settings toggle enables local Unix Socket RPC (built-in Skill); macOS menu bar shows live up/down throughput.

---

## Screenshots

| Login (Dark Liquid Glass) | Devices |
| :---: | :---: |
| ![Tandem login screen](assets/screenshots/login-dark.png) | ![Tandem devices list](assets/screenshots/devices-dark.png) |
| **Domain Board (`.tandem`)** | **Domain Editor & Preview (Light)** |
| ![Tandem domain assignment board](assets/screenshots/domains-dark.png) | ![Tandem domain editor and preview](assets/screenshots/domain-edit-light.png) |
| **Traffic Log** | **Tandem Web (On-demand Admin)** |
| ![Tandem traffic log](assets/screenshots/traffic-dark.png) | ![Tandem Web admin panel](assets/screenshots/web-admin-dark.png) |

<p align="center"><img src="assets/screenshots/menubar-rates.png" width="520" alt="macOS menu bar live throughput icon (dark and light mode)"></p>

> Desktop and admin screenshots use sample data; some views were captured on 0.1. Tandem 0.2.0 adds auto-discovery, link controls, local timestamps, and a separate UDP direct filter.  
> Built with [bloodcn](https://github.com/dazacode/bloodcn) components (`desktop/shadcn/`) and macOS `NSGlassEffectView`. Icons are bundled locally (including icons from [Lucide](https://github.com/lucide-icons/lucide/tree/89204a69c8cfa63369fdf300cd89540144ec69be/icons)).

---

## Network Strategy & TDP2 Protocol

Regular traffic keeps using your existing proxy or VPN. Tandem handles only its own requests, so both paths stay separate.

```text
Existing network
  Browser / Apps  --->  System DNS & Proxy  --->  Clash / FlClash / VPN  --->  Internet

Tandem
  Login / Pair    --->  HTTPS /account (sealed box)  --->  Relay server
  TCP / Desktop   --->  TDP2 encrypted link          --->  LAN TCP > IPv6 TCP > UDP direct > TCP relay
  AI control      --->  ~/.tandem/agent.sock
  *.tandem        --->  Local HTTP gateway           --->  Peer device (planned)
```

Custom application-layer transport protocol **TDP2** (open source, full spec in [transport/README.md](transport/README.md)):

| Aspect | Design |
| --- | --- |
| Encryption & Binding | 16 B `TDL1` header (AAD) + `XChaCha20-Poly1305` (random 24 B nonce); handshake uses ephemeral `X25519` + mutual `Ed25519` signatures binding account, server key, port, and both ephemeral keys |
| Path Selection | LAN TCP first (RFC 1918 + 3-step encrypted challenge) → IPv6 TCP → optional UDP direct (44 B `TDO2` mapping query, IPv6 supported) → encrypted TCP relay fallback; switches back to LAN automatically when reachable |
| Optional TCP-only | Settings toggle **Allow UDP Direct** defaults to on; passing `--no-udp` on any peer or applying [compose.tcp.yaml](relay/compose.tcp.yaml) skips UDP while keeping LAN TCP, IPv6 TCP and relay |
| Multiplexing & Window | Up to **64** concurrent TCP streams per session; **128-record** receive window with cumulative ACKs; UDP datagrams ≤ 1,200 B (1,135 B payload), TCP records ≤ 64 KiB (65,471 B payload) |
| Seamless Fallback | On timeout or drop, unacknowledged ciphertext is resent in order over TCP relay without breaking open local connections |
| Zero Takeover & Revocation | Leaves TUN / proxy / routes / global DNS / `hosts` untouched; re-verifies pairing every 15 s and drops immediately on revocation |

---

## Key Differences

| Aspect | Tandem | Typical Tools |
| --- | --- | --- |
| Size & Runtime | Native Blood, **2–3 MiB** desktop | Often ship Chromium / heavy runtimes |
| Network Coexistence | Zero system takeover; coexists with Clash / FlClash / VPNs | Often create virtual NICs or override DNS |
| Protocol & Routing | Custom TDP2: LAN TCP → IPv6 TCP → optional UDP → TCP relay auto-switch | Often tied to one fixed transport or heavy stack |
| Account & Trust | Create account once, auto-discover devices, pair once to trust | Often require complex ACLs or paid tiers |
| Service Domains (Planned) | `.tandem` (avoids `.local`), HTTP-first, no root CA | Often use raw IP:port or custom CA |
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

Control-plane request cap: **768 B** (observed 372–458 B up / 138–141 B down), with no persistent daemon when idle. Earlier synthetic-frame codec lab results (320×180 RGBA, 4.55 MiB RSS, unrelated to real remote desktop throughput), raw logs, and reproduction scripts live in [benchmarks/README.md](benchmarks/README.md).

> Not yet measured: live cross-network TCP/UDP throughput, GUI idle CPU/memory, real desktop first-frame/latency, multi-client Relay concurrency.

---

## Feature Status

| Feature | Status |
| --- | --- |
| Single-creation accounts, auto-discovery, mutual pairing & revocation (sealed box) | Live |
| [Device transport (TDP2)](SELF_HOSTING.md#设备间传输): LAN TCP / IPv6 TCP / optional UDP hole punching / TCP relay / 64 streams | Experimental (macOS / Linux / Windows) |
| Remote desktop over encrypted loopback tunnel (system Screen Sharing / RDP) | Experimental (Windows untested on real hardware) |
| Traffic log (local timezone, LAN / IPv6 direct / UDP direct / relay / failed filters, no payloads) | Live |
| macOS menu bar live throughput & paired service shortcuts | Live |
| AI Control RPC (single toggle `~/.tandem/agent.sock` + built-in Skill) | Live (macOS / Linux) |
| macOS auto-updater (system `curl`, no `gh`) | Live |
| Docker `tandem-relay` & on-demand `tandem-web` | Live |
| `.tandem` domain board, prefix rewrite & preview | Live (DNS & forwarding planned) |
| Split DNS / domain-based HTTP forwarding | Planned |

---

## Quick Start

### 1. Sign In or Self-Host

- **Public trial**: Choose **试用节点** on the login or settings screen, or [create an account](https://tandem.useyuri.top/) (the browser generates the key and submits only the public key and signature). Save the full login line and reuse it on every device.
- **Existing server**: Your admin creates the account once and delivers the full login line over an encrypted channel. Devices auto-discover peers under the same account and pair after comparing fingerprints.
- **Self-host**: Deploy `ghcr.io/yee94/tandem-relay:latest` (`amd64` / `arm64`) with [Docker Compose](SELF_HOSTING.md#docker-compose-部署). Add `--profile transport up -d relay link` to enable device transport (exposes `8082/TCP` and `8082/UDP`; overlay `compose.tcp.yaml` for TCP-only), or copy the [For AI prompt](SELF_HOSTING.md#for-ai--复制给你的-ai-助手).
- **Web admin**: [Launch `tandem-web` on demand](SELF_HOSTING.md#临时开启-web-管理后台) to create accounts, rotate keys, or revoke devices.

### 2. Device Links & Port Forwarding

In the desktop app, open **Devices → Connect** on a paired peer to share/open a desktop (macOS 5900 / Windows 3389) or forward any local TCP port. CLI equivalents:

```sh
# Coordinator & relay (add --no-udp for TCP-only)
tandem link serve 0.0.0.0:8082

# B shares local port 3000 with A
tandem link share "$CARD_A" 3000

# A accesses B at http://127.0.0.1:13000 (add --no-udp on any side to skip UDP)
tandem link connect "$CARD_B" 3000 13000
```

### 3. Domain Board & AI Control

- **`.tandem` domains**: Open **Domains → Assign Domain**, pick a device, and enter a service URL (e.g. `http://127.0.0.1:3456/magpie`). Short names like `magpie` expand to `magpie.tandem` with prefix rewrite and preview:
  ```sh
  build/tandem domain add Magpie "$OTHER_CARD" http://127.0.0.1:3456/magpie magpie --rewrite /api /v1
  build/tandem domain preview magpie '/api/users?page=1'
  ```
- **AI Control**: On macOS, toggle **Settings → AI Control** and click **Copy for AI** (uses bundled [skills/tandem/SKILL.md](skills/tandem/SKILL.md)). On macOS / Linux you can also run `tandem rpc serve`. Listens on `~/.tandem/agent.sock` only and stops when toggled off or on exit.

### 4. CLI Account & Pairing Commands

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
build/tandem check "$OTHER_CARD"
build/tandem pair "$OTHER_CARD"
build/tandem inbox
build/tandem list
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
- TDP2 uses ephemeral X25519 key agreement and XChaCha20-Poly1305 encryption, binding account, server public key, port, and both ephemeral keys via mutual signatures. Relays forward ciphertext only and cannot read payloads (they can observe peers, ports, and timing).
- Local loopback listener ports can be accessed by other processes on the same machine; keep your services' own authentication enabled.
- Not independently security-audited.

---

[Self-Hosting (中文)](SELF_HOSTING.md) · [TDP2 Protocol (中文)](transport/README.md) · [Architecture (中文)](DEVELOPMENT.md) · [Benchmark (中文)](benchmarks/README.md) · [AI Skill (中文)](skills/tandem/SKILL.md)
