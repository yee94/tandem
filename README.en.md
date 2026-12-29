# Tandem

[中文](README.md) | **English**

Tandem is a lightweight cross-device tool built natively with **Blood 0.0.26**. Devices under the same account on the same server pair once and trust each other by default. This monorepo ships a macOS client, an experimental Windows x64 client, a Linux CLI, a self-hosted `tandem-relay`, and an on-demand `tandem-web` admin container.

- **Small binaries**: macOS **2.95 MiB**, Windows **2.10 MiB**, Linux ARM64 **838 KiB** — no Electron, Node.js, or Go runtime.
- **Zero network takeover**: No TUN interface, proxy edits, default route changes, global DNS hijack, or `hosts` edits.
- **AI-native**: One toggle enables `~/.tandem/agent.sock` RPC with the built-in [skills/tandem/SKILL.md](skills/tandem/SKILL.md).
- **Single monorepo**: Desktop, CLI, Relay, Web admin, and benchmarks in one repo.

---

## Screenshots

> Login, devices, domains, and Web admin use sample data. Traffic shows real loopback account requests.

| Login (Dark Liquid Glass) | Join Existing Server |
| :---: | :---: |
| ![Tandem login screen](assets/screenshots/login-dark.png) | ![Join existing server dialog](assets/screenshots/join-dark.png) |
| **Devices** | **Domain Board (`.tandem`)** |
| ![Tandem devices list](assets/screenshots/devices-dark.png) | ![Tandem domain assignment board](assets/screenshots/domains-dark.png) |
| **Domain Editor & Preview (Light)** | **Traffic Log (No payloads or secrets)** |
| ![Tandem domain editor and preview](assets/screenshots/domain-edit-light.png) | ![Tandem traffic log](assets/screenshots/traffic-dark.png) |
| **Settings & AI Control** | **Tandem Web (On-demand Admin)** |
| ![Tandem settings and AI toggle](assets/screenshots/settings-ai-dark.png) | ![Tandem Web admin panel](assets/screenshots/web-admin-dark.png) |

Built with [bloodcn](https://github.com/dazacode/bloodcn) components (`desktop/shadcn/`) and macOS `NSGlassEffectView`. Icons and artwork are bundled locally (`assets/app-icon.svg`, `assets/svg/`, including icons from [Lucide](https://github.com/lucide-icons/lucide/tree/89204a69c8cfa63369fdf300cd89540144ec69be/icons)).

---

## Key Differences

| Aspect | Tandem | Typical Tools |
| --- | --- | --- |
| Size & Runtime | Native Blood, **2–3 MiB** desktop | Often ship Chromium / heavy runtimes |
| System Network | No TUN, proxy, route, or global DNS changes | Often create virtual NICs or override DNS |
| Clash / FlClash Coexistence | Touches no system resources; normal traffic unchanged | Prone to TUN / rule conflicts |
| Trust Model | Per-account pubkeys; pair once, trust by default | Often require complex ACLs or tiers |
| Service Domains (Planned) | `.tandem` (avoids `.local`), HTTP-first, no root CA | Often use raw IP:port or custom CA |
| AI Control | Single-switch Unix Socket RPC + built-in Skill | Requires custom wrappers |
| Server | Lightweight Relay (≤ 768 B/req) + on-demand Web admin | Persistent heavy control plane & DB |

---

## Package Sizes

| Artifact | Size | Contents | Source |
| --- | ---: | --- | --- |
| `Tandem-macOS-arm64.zip` | **2.95 MiB** | `tandem-ui`, `tandem`, `Updater.app`, icon & SVGs | CI (`5a009b1`) |
| `Tandem-Windows-x64.zip` | **2.10 MiB** | `tandem-ui.exe`, `tandem.exe`, SVGs | CI (`5a009b1`) |
| `Tandem-linux-arm64.tar.gz` | **838 KiB** | `tandem`, `authority.cgi`, `tandem-relay`, `tandem-lab` | Local build |
| `Tandem-linux-x86_64.tar.gz` | **1.36 MiB** | Same as above, static `libsodium 1.0.23` | Local build |

Per-binary breakdown:
- **macOS ARM64**: `tandem-ui` 2.53 MiB, `tandem` 1.13 MiB, `Tandem.icns` 935 KiB, `updater` 493 KiB, `authority.cgi` 443 KiB, `tandem-lab` 624 KiB (not in app bundle).
- **Linux ARM64**: `tandem` 642 KiB, `authority.cgi` 322 KiB, `tandem-relay` 130 KiB, `tandem-lab` 578 KiB.
- **Linux x86_64 (static libsodium)**: `tandem` 1.03 MiB, `authority.cgi` 688 KiB, `tandem-relay` 203 KiB, `tandem-lab` 956 KiB.

---

## Network Strategy

Regular traffic keeps using your existing proxy or VPN. Tandem handles only its own requests, so the two paths stay separate.

```text
Existing network
  Browser / Apps  --->  System DNS & Proxy  --->  Clash / FlClash / VPN  --->  Internet

Tandem
  Login / Pair    --->  HTTPS /account      --->  Relay server
  TCP / Desktop   --->  TDP2 encrypted link --->  LAN TCP > optional UDP > TCP relay
  AI control      --->  ~/.tandem/agent.sock
  *.tandem        --->  Local HTTP gateway  --->  Peer device (planned)
```

| Item | Behavior |
| --- | --- |
| TUN, system proxy, routes, global DNS, `hosts` | Untouched |
| Login & pairing | Sends HTTPS `POST /account` to Relay, max 768 B, no app payloads |
| Remote desktop | The Devices panel launches macOS Screen Sharing or Windows RDP on a loopback port backed by an encrypted tunnel |
| AI control | Uses local `~/.tandem/agent.sock` only, off by default, no TCP port |
| Custom domains | Planned `*.tandem` split DNS and local HTTP gateway, leaving `.local` alone |

---

## Benchmark

### Account Admission Latency (5 warmup, 100 serial requests)

| Path | Pass | P50 | P95 | P99 |
| --- | ---: | ---: | ---: | ---: |
| Mac → Linux x86_64 (HTTPS over SSH) | 100/100 | **69.67 ms** | 80.73 ms | 90.39 ms |
| Linux x86_64 → local (HTTPS) | 100/100 | **10.20 ms** | 13.82 ms | 25.94 ms |
| macOS ARM64 → local (HTTP) | 100/100 | **10.05 ms** | 11.38 ms | 11.71 ms |
| Linux ARM64 → local (HTTP) | 100/100 | **4.89 ms** | 5.18 ms | 5.38 ms |

Control-plane request cap: **768 B**. Observed traffic logs: **372–458 B up / 138–141 B down** per call.

### Frame Codec & Crypto (1,000 synthetic frames)

`tandem-lab --bench`, 320×180 RGBA low-delta frames (excluding frame generation), including delta encode, XChaCha20-Poly1305 AEAD, transfer, and byte-exact verify. Raw **230.4 MB** → Delta **463 KiB** (~**497:1**) → With header & AEAD tag **519 KiB** (**0.23%**).

| Platform & Path | P50 | P95 | P99 | FPS | Pixel Rate | Wire Rate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| macOS ARM64 memory | **16.67 µs** | 19.42 µs | 22.63 µs | 58,672 | 13.5 GB/s | 30.5 MB/s |
| macOS ARM64 pipe | **28.04 µs** | 34.13 µs | 39.04 µs | 35,174 | 8.1 GB/s | 18.3 MB/s |
| Linux ARM64 memory | **17.29 µs** | 21.04 µs | 29.50 µs | 55,656 | 12.8 GB/s | 28.9 MB/s |
| Linux ARM64 pipe | **48.33 µs** | 59.96 µs | 264.83 µs | 15,909 | 3.7 GB/s | 8.3 MB/s |
| Linux x86_64 memory | **23.72 µs** | 31.50 µs | 41.30 µs | 39,826 | 9.2 GB/s | 20.7 MB/s |
| Linux x86_64 pipe | **50.06 µs** | 74.50 µs | 83.47 µs | 18,641 | 4.3 GB/s | 9.7 MB/s |

> "Wire Rate" is compressed output size divided by full-pipeline time, not the encryption bandwidth ceiling.

### Sustained Transfer & Peak (with `tandem-relay`, macOS ARM64)

Local pipe round-trip through the real `build/tandem-relay` binary; the client process performs both XChaCha20-Poly1305 encryption and decryption. CPU is single-core share:

| Scenario | Record size | Rate | Client CPU | Relay CPU | Total CPU | Client RSS | Relay RSS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Serial, paced (5 s) | 64 KiB | **20.00 MiB/s** | 6.52% | 0.33% | **6.85%** | 1.91 MiB | 1.73 MiB |
| Pipelined, paced (5 s) | 64 KiB | **20.00 MiB/s** | 6.55% | 0.35% | **6.90%** | 1.94 MiB | 1.72 MiB |
| Serial, unpaced (median) | 64 KiB | **311.98 MiB/s** | 96.24% | 3.47% | 99.70% | 1.89 MiB | 1.73 MiB |
| Pipelined, unpaced (median) | 64 KiB | **649.72 MiB/s** | 197.95% | 9.71% | 207.67% | 1.92 MiB | 1.73 MiB |

### CPU & Memory (Control Plane & Lab Process)

| Metric | Measured | Scope |
| --- | ---: | --- |
| Wall time | **0.13 s** (`0.11s user` / `0.01s sys`) | `tandem-lab --bench` (macOS) |
| Max RSS | **4.55 MiB** | Same run (not GUI idle) |
| Peak Footprint | **3.61 MiB** | Same run |
| Control-plane background | **No persistent daemon** | CLI / CGI invoked on demand |

Not yet measured: live cross-network TCP/UDP/TLS throughput, GUI idle CPU/memory, real desktop latency/packet loss, multi-client Relay concurrency. Raw data and reproduction: [benchmarks/README.md](benchmarks/README.md).

---

## Feature Status

| Feature | Status |
| --- | --- |
| Account registration & signed auth | Live |
| Mutual pairing & revocation (10 min invite TTL) | Live |
| `.tandem` domain board, prefix rewrite & preview | Live (DNS & forwarding planned) |
| macOS Screen Sharing handoff | Live |
| Windows Remote Desktop handoff (`mstsc.exe`) | Experimental |
| Traffic log (last 128 account calls and successful transfers, no payloads) | Live |
| AI Control RPC (macOS / Linux) | Live (Windows planned) |
| macOS auto-updater (system `curl`, no `gh`) | Live |
| Docker `tandem-relay` & on-demand `tandem-web` | Live |
| [Device transport](SELF_HOSTING.md#设备间传输) | Experimental desktop and CLI support for address exchange, UDP hole punching, TCP relay and multiplexing |
| Split DNS / domain-based HTTP forwarding | Planned |

---

## Quick Start

### 1. Sign In or Self-Host

- **Public trial** — Choose 试用节点 on the login or settings screen or [create an account](https://tandem.useyuri.top/). Your browser generates the key and submits only the public key and signature. Save the complete login line in a password manager before leaving. Reuse it on every device. A new application creates a separate account.
- **Join an existing server**: The admin creates your account once. Store the complete login line in a password manager and paste it on each device. Select a discovered device, compare fingerprints and accept the invitation on the other device. You can decline, cancel, unpair or verify your account key to remove a device.
- **Self-host**: Deploy `ghcr.io/yee94/tandem-relay:latest` (`amd64` / `arm64`) via [Docker Compose](SELF_HOSTING.md#docker-compose-部署) or copy the [For AI prompt](SELF_HOSTING.md#for-ai--复制给你的-ai-助手).
- **Web admin**: [Launch `tandem-web` on demand](SELF_HOSTING.md#临时开启-web-管理后台) to create accounts, rotate login keys and revoke devices.

### 2. Assign a `.tandem` Domain

Open **Domains → Assign Domain**, pick a paired device, and enter a service URL (`127.0.0.1` means the selected device). Short names like `magpie` expand to `magpie.tandem`. Advanced options support prefix rewrites and preview:

| Request Path | Rewrite Rule | Target Path |
| --- | --- | --- |
| `/` | None | `/magpie` |
| `/api/users?page=1` | `/api` → `/v1` | `/magpie/v1/users?page=1` |
| `/api/users?page=1` | `/api` → `/`, drop query | `/magpie/users` |
| `/apiv2/users` | `/api` → `/v1` | `/magpie/apiv2/users` |

```sh
build/tandem domain add Magpie "$OTHER_CARD" http://127.0.0.1:3456/magpie magpie --rewrite /api /v1
build/tandem domain list
build/tandem domain preview magpie '/api/users?page=1'
```

### 3. AI Control

On macOS, enable **Settings → AI Control** and click **Copy for AI** (uses bundled [skills/tandem/SKILL.md](skills/tandem/SKILL.md)). On macOS / Linux you can also run `tandem rpc serve` and call `tandem rpc call rpc.info` or `device.list`. Listens on `~/.tandem/agent.sock` only; stops when toggled off or on exit.

### 4. CLI Account & Pairing Commands

```sh
# Admin
export TANDEM_SERVER_DIR="$HOME/.tandem-server"
build/tandem server init "https://auth.example.com/account"
build/tandem server create studio https://auth.example.com/account
build/tandem server list

# Client
build/tandem identity
build/tandem login < "$PRIVATE_LOGIN_FILE"  # Supply the login line via stdin only
build/tandem whoami
build/tandem discover
build/tandem check "$OTHER_CARD"
build/tandem pair "$OTHER_CARD"
build/tandem inbox
build/tandem list
build/tandem status "$OTHER_CARD"
build/tandem desktop "$OTHER_CARD"
build/tandem settings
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
build/tandem demo
build/tandem-lab --bench
```

macOS auto-update checks [GitHub Releases](https://github.com/yee94/tandem/releases/latest) via system `curl`; initial installs and upgrades from older builds require manually extracting the ZIP.

---

## Security Boundaries

- Local identity seeds use `0700` directory and `0600` file permissions.
- Clients use HTTPS and encrypt requests and replies to the Relay with libsodium sealed boxes. Ed25519 signatures bind replies to fresh challenges. Upgrade both sides together as plaintext requests are rejected. Use an SSH tunnel for remote Web administration.
- The server stores only device names, public keys, accounts, and pairing states — never business payloads.
- OS desktop handoff passes only the short hostname and is not bound to the Tandem public key; verify target identity in the system prompt.
- Not independently security-audited.

---

[Self-Hosting (中文)](SELF_HOSTING.md) · [Architecture (中文)](DEVELOPMENT.md) · [Benchmark (中文)](benchmarks/README.md) · [AI Skill (中文)](skills/tandem/SKILL.md)
