# Tandem

[中文](README.md) | **English**

Tandem is a lightweight cross-device connectivity tool built natively with **Blood 0.0.26**. Devices registered under the same account on the same server pair once and trust each other by default. The monorepo ships a native macOS Liquid Glass desktop app, an experimental Windows x64 client, a Linux CLI, a self-hosted account & pairing relay (`tandem-relay`), and an on-demand temporary Web admin container (`tandem-web`).

- **Tiny binaries**: macOS package is **2.95 MiB**, Windows package is **2.10 MiB**, Linux ARM64 archive is **838 KiB** — no Chromium, Node.js, or Go runtime bundled.
- **No conflicts with existing VPNs**: Does not create a TUN interface, modify system proxies, override default routes, hijack global DNS, or edit `hosts`.
- **Simple pairing & domain board**: Sign in with a single line (`<URL> <server public key>`), assign `.tandem` service domains, and preview path rewrite rules (Split DNS & HTTP forwarding are planned, not yet wired).
- **AI-native control**: Toggle local Unix Socket RPC from Settings and copy one prompt to let an AI manage devices and domains using the built-in [skills/tandem/SKILL.md](skills/tandem/SKILL.md).
- **Single monorepo**: Desktop UI, CLI, Relay, optional Web admin, and local benchmarks live in one repository.

---

## Screenshots

> Login, devices, domains, and Web admin screenshots use sample data. The traffic screenshot shows real loopback account requests.

| Login (Dark Liquid Glass) | Join Existing Server (SVG Flow) |
| :---: | :---: |
| ![Tandem login screen](assets/screenshots/login-dark.png) | ![Join existing server dialog](assets/screenshots/join-dark.png) |
| **Devices (Settings pinned at bottom)** | **Domain Assignment Board (`.tandem`)** |
| ![Tandem devices list](assets/screenshots/devices-dark.png) | ![Tandem domain assignment board](assets/screenshots/domains-dark.png) |
| **Service URL & Rewrite Preview (Light)** | **Traffic Log (No payloads or secrets)** |
| ![Tandem domain editor and preview](assets/screenshots/domain-edit-light.png) | ![Tandem traffic log](assets/screenshots/traffic-dark.png) |
| **Settings & AI Control Toggle** | **Tandem Web (On-demand Admin)** |
| ![Tandem settings and AI toggle](assets/screenshots/settings-ai-dark.png) | ![Tandem Web admin panel](assets/screenshots/web-admin-dark.png) |

The desktop app uses native shadcn-style components narrowed from [bloodcn](https://github.com/dazacode/bloodcn) (`desktop/shadcn/`) and macOS `NSGlassEffectView`. All icons and illustrations are bundled locally (`assets/app-icon.svg`, `assets/svg/`) from custom SVGs and [Lucide](https://github.com/lucide-icons/lucide/tree/89204a69c8cfa63369fdf300cd89540144ec69be/icons) — no online image CDNs required.

---

## How Tandem Differs

| Aspect | Tandem | Typical Mesh / Remote Tools |
| --- | --- | --- |
| Runtime & Size | Native Blood binaries: **2–3 MiB** desktop, **~1 MiB** CLI | Often ship Chromium / Electron or a heavy runtime |
| Network Footprint | Zero system takeover: no TUN, proxy, default route, or global DNS changes | Frequently install virtual NICs or take over DNS/routing |
| Coexistence with Clash / FlClash | Leaves existing VPNs and proxy rules completely untouched | Prone to TUN / split-routing conflicts |
| Trust Model | Admin registers device public keys per account; pair once, trust by default | Often require complex ACLs or subscription tiers |
| Service Domains (Planned) | Defaults to `.tandem` (avoids `.local` mDNS); HTTP-first, no root CA | Often require raw IPs/ports or custom CA installation |
| AI Integration | Built-in single-switch Unix Socket RPC + copyable prompt + repo Skill | Typically requires custom wrappers or plugins |
| Server Footprint | Stateless, lightweight Relay (≤ 768 B/request); Web admin runs on demand | Usually a persistent heavy control plane and database |
| Security Boundary | Standard cryptography (Ed25519 / XChaCha20-Poly1305) + transparent traffic log | Larger surface area and harder to audit |

---

## Package Sizes

Measured artifacts with zero external runtime dependencies:

| Artifact | Size | Contents | Source |
| --- | ---: | --- | --- |
| `Tandem-macOS-arm64.zip` | **2.95 MiB** (3,096,361 B) | `tandem-ui`, `tandem`, `Updater.app`, SVGs & icon | GitHub Actions CI (`5a009b1`) |
| `Tandem-Windows-x64.zip` | **2.10 MiB** (2,206,775 B) | `tandem-ui.exe`, `tandem.exe`, SVGs | GitHub Actions CI (`5a009b1`) |
| `Tandem-linux-arm64.tar.gz` | **838 KiB** (857,673 B) | `tandem`, `authority.cgi`, `tandem-relay`, `tandem-lab` | Local ARM64 build |
| `Tandem-linux-x86_64.tar.gz` | **1.36 MiB** (1,421,575 B) | Same as above, static `libsodium 1.0.23` | Local x86_64 build |

Individual binary breakdown (macOS ARM64 local build):

| File | Size | Notes |
| --- | ---: | --- |
| `tandem-ui` | 2.53 MiB | Native desktop UI |
| `tandem` | 1.13 MiB | CLI client and server admin tool |
| `Tandem.icns` | 935 KiB | High-resolution macOS app icon |
| `updater` | 493 KiB | macOS auto-updater helper (no `gh` required) |
| `authority.cgi` | 443 KiB | Account verification and pairing invitation CGI |
| `tandem-lab` | 624 KiB | Local synthetic-frame benchmark (excluded from desktop bundle) |

Linux ARM64 binaries: `tandem` 642 KiB, `authority.cgi` 322 KiB, `tandem-relay` 130 KiB, `tandem-lab` 578 KiB.  
Linux x86_64 binaries (static libsodium): `tandem` 1.03 MiB, `authority.cgi` 688 KiB, `tandem-relay` 203 KiB, `tandem-lab` 956 KiB.

> Local unpacked `build/Tandem.app` is roughly **5.1 MB** (excluding `Updater.app`), with lab binaries and benchmark entries stripped.

---

## Network Strategy (ASCII Architecture)

Tandem cleanly separates **ordinary internet traffic**, **control-plane auth**, and **device data-plane traffic**, leaving system networking untouched:

```text
+-------------------------------------------------------------------------+
|                           Your Computer (Host)                          |
|                                                                         |
|  Ordinary Apps / Browser                                                |
|    |                                                                    |
|    +--> System DNS / Proxy / Route ---> Clash / FlClash / Existing VPN  |
|    |    (UNCHANGED by Tandem)           (Normal internet traffic)       |
|    |                                                                    |
|  Tandem (app-layer only, NO TUN, NO global DNS, NO hosts edit)          |
|    |                                                                    |
|    |-- [Control Plane - LIVE] ---------------------------------------+  |
|    |     tandem / tandem-ui                                          |  |
|    |       -- HTTPS POST (<= 768 B, Ed25519 signed) -->              |  |
|    |                                                                 v  |
|    |                                          [Tandem Relay]            |
|    |                                          - Account & pubkey check  |
|    |                                          - Pairing invite relay    |
|    |                                          - NO business payload     |
|    |                                                                    |
|    |-- [AI Local RPC - LIVE, opt-in] --------------------------------+  |
|    |     ~/.tandem/agent.sock (Unix Socket, NO TCP port)                |
|    |                                                                    |
|    |-- [Desktop Handoff - LIVE] -------------------------------------+  |
|    |     macOS: system Screen Sharing / Windows: system mstsc.exe (RDP) |
|    |     (Uses short hostname; system verifies target & credentials)    |
|    |                                                                    |
|    +-- [Service Domain & Data Plane - PLANNED] ----------------------+  |
|          *.tandem (Split DNS, NOT .local)                               |
|            --> Local HTTP Gateway (no root CA needed)                   |
|            --> E2EE Direct Peer Link (optional self-hosted relay)       |
|                                                                         |
+-------------------------------------------------------------------------+
```

System resource policy:

| System Resource | Tandem Policy | Impact on Existing VPN / Proxy |
| --- | --- | --- |
| Virtual NIC (TUN) | Not created | No conflict |
| System HTTP / SOCKS proxy | Not modified | No conflict |
| Default routing table | Not modified | No conflict |
| Global system DNS | Not hijacked | No conflict |
| `hosts` file | Not modified | No conflict |
| Local AI RPC | Unix Socket only, off by default | No TCP port used |
| Account endpoint | `POST /account` (≤ 768 B) | Sits behind any existing HTTPS reverse proxy |

> Tandem uses standard public cryptography (Ed25519, XChaCha20-Poly1305) and standard HTTPS. An independent implementation does not imply invisibility, and Tandem provides no process-hiding or security-evasion mechanisms.

---

## Performance & Resource Usage

> All numbers below come directly from raw measurements in `benchmarks/`. **Boundaries are stated explicitly; unmeasured items are not estimated.**

### 1. Account Admission Latency & Control-Plane Traffic

5 warmup runs + 100 serial measured requests per path (includes config read, signing, spawning system `curl`, TLS handshake, CGI verification, signed reply, and client verification):

| Path | Pass Rate | P50 | P95 | P99 |
| --- | ---: | ---: | ---: | ---: |
| [Mac → Linux x86_64, HTTPS over SSH](benchmarks/macos-to-linux-x86_64-account.txt) | 100/100 | **69.67 ms** | 80.73 ms | 90.39 ms |
| [Linux x86_64 → local, HTTPS](benchmarks/linux-x86_64-account.txt) | 100/100 | **10.20 ms** | 13.82 ms | 25.94 ms |
| [macOS ARM64 → loopback HTTP](benchmarks/macos-account.txt) | 100/100 | **10.05 ms** | 11.38 ms | 11.71 ms |
| [Linux ARM64 → loopback HTTP](benchmarks/linux-account.txt) | 100/100 | **4.89 ms** | 5.18 ms | 5.38 ms |

Control-plane bandwidth is minimal: the gateway caps each request body at **≤ 768 bytes**. Observed traffic logs show roughly **372–458 B uplink / 138–141 B downlink** per auth/check request.

### 2. Synthetic Desktop Frame Encoding, Encryption & Compression (Local Lab)

`build/tandem-lab --bench` runs 64 warmup frames + 1,000 measured frames per mode (320×180 RGBA with cursor and progress-bar updates). Timings cover delta encoding, XChaCha20-Poly1305 authenticated encryption, transfer, decryption, decoding, and byte-for-byte verification (excluding synthetic frame generation):

| Metric | Value | Notes |
| --- | ---: | --- |
| 1,000 raw frames | **230.4 MB** (230,400,000 B) | 230,400 B / frame |
| After delta encoding | **463 KiB** (463,438 B) | **~497:1** compression ratio |
| With header & AEAD tag | **519 KiB** (519,438 B) | **0.23%** of raw pixel volume |

| Platform & Path | P50 | P95 | P99 | Eff. FPS | Wire Throughput |
| --- | ---: | ---: | ---: | ---: | ---: |
| [macOS ARM64 memory](benchmarks/macos-frame.txt) | **16.67 µs** | 19.42 µs | 22.63 µs | 58,672 FPS | 30.5 MB/s |
| macOS ARM64 local pipe | **28.04 µs** | 34.13 µs | 39.04 µs | 35,174 FPS | 18.3 MB/s |
| [Linux ARM64 memory](benchmarks/linux-frame.txt) | **17.29 µs** | 21.04 µs | 29.50 µs | 55,656 FPS | 28.9 MB/s |
| Linux ARM64 local pipe | **48.33 µs** | 59.96 µs | 264.83 µs | 15,909 FPS | 8.3 MB/s |
| [Linux x86_64 memory](benchmarks/linux-x86_64-frame.txt) | **23.72 µs** | 31.50 µs | 41.30 µs | 39,826 FPS | 20.7 MB/s |
| Linux x86_64 local pipe | **50.06 µs** | 74.50 µs | 83.47 µs | 18,641 FPS | 9.7 MB/s |

> These ratios reflect **low-delta synthetic frames**. Video playback or heavy scrolling increases bandwidth and CPU usage substantially.

### 3. CPU & Memory Footprint

| Metric | Measured Value | Scope |
| --- | ---: | --- |
| Total benchmark wall time | **0.13 s** (`0.11s user` / `0.01s sys`) | macOS `/usr/bin/time -l build/tandem-lab --bench` |
| Max resident set size (RSS) | **4.55 MiB** (4,767,744 B) | [Raw sample](benchmarks/macos-memory.txt); not GUI idle memory |
| Peak memory footprint | **3.61 MiB** (3,785,064 B) | Same run |
| Control-plane background load | **No persistent daemon** | CLI / CGI invoked on demand; zero polling |

### 4. Not Yet Measured

The following are not implemented or load-tested yet, so no real-world throughput or desktop CPU figures are claimed:

- Real cross-network data relay and HTTP forwarding throughput (Mbps/Gbps ceiling)
- Long-running macOS / Windows GUI idle CPU and memory curves
- Real desktop time-to-first-frame, interaction latency, and packet-loss recovery
- High-concurrency multi-user Relay stress tests

See [benchmarks/README.md](benchmarks/README.md) for full methodology and reproduction steps.

---

## Current Capabilities & Boundaries

| Feature | Status | Notes |
| --- | --- | --- |
| Account registration & signed auth | Live | Admin registers device public keys per account; clients paste one `<HTTPS URL> <public key>` line |
| Mutual pairing & revocation | Live | Relay forwards invites; both sides verify short codes; one-way invites expire in 10 min |
| Service domain board | Live | Supports HTTP/HTTPS URLs, base paths, prefix rewrite, query toggle, and live preview; no DNS/forwarding yet |
| macOS Screen Sharing | Live | Verifies account & mutual pairing, then hands short hostname to macOS Screen Sharing |
| Windows Remote Desktop | Experimental | Verifies state, then launches `mstsc.exe` with short hostname; RDP & cert checks handled by Windows |
| Traffic log | Live | Stores last 128 account requests (route, bytes, duration, rate); no bodies, URLs, accounts, or keys |
| AI Control RPC | Live (macOS / Linux) | Single toggle in Settings enables `~/.tandem/agent.sock` for device & domain operations; not yet on Windows |
| macOS auto-updater | Live | Anonymous `curl` check against GitHub releases; SHA-256 + signature verification before atomic swap |
| Self-hosted Relay & Web admin | Live | Deploy `tandem-relay` via Docker Compose; run `tandem-web` on demand via Compose profile |
| Data relay / Split DNS / HTTP forwarding | Planned | Target architecture; no cross-device application traffic forwarding yet |

---

## Quick Start

### 1. Sign In or Self-Host

- **Join an existing server**: Click "How to get login info" on the login screen, copy your device pairing card, and send it to your admin. Paste the returned `<https://...> <server public key>` line and confirm the fingerprint.
- **Self-host**: Deploy `ghcr.io/yee94/tandem-relay:latest` (`amd64` / `arm64`) with [Docker Compose](SELF_HOSTING.md#docker-compose-部署), or copy the [For AI deployment prompt](SELF_HOSTING.md#for-ai--复制给你的-ai-助手) into your AI assistant.
- **Web admin panel**: Admins can [temporarily launch `tandem-web`](SELF_HOSTING.md#临时开启-web-管理后台) to register or revoke devices in a browser without keeping an admin panel permanently running.

### 2. Assign a `.tandem` Service Domain

Open **Domains → Assign Domain**, pick a paired device, and enter the service URL (HTTP/HTTPS, port, and optional base path; `127.0.0.1` refers to the selected device). Short names like `magpie` expand to `magpie.tandem`. Expand **Advanced** to configure a prefix rewrite and preview it:

| Request Path | Rewrite Rule | Target Path |
| --- | --- | --- |
| `/` | None | `/magpie` |
| `/api/users?page=1` | `/api` → `/v1` | `/magpie/v1/users?page=1` |
| `/api/users?page=1` | `/api` → `/`, drop query | `/magpie/users` |
| `/apiv2/users` | `/api` → `/v1` | `/magpie/apiv2/users` |

Equivalent CLI commands:

```sh
build/tandem domain add Magpie "$OTHER_CARD" http://127.0.0.1:3456/magpie magpie --rewrite /api /v1
build/tandem domain list
build/tandem domain preview magpie '/api/users?page=1'
```

### 3. Let an AI Configure Tandem

On macOS, open **Settings → AI Control**, flip the switch on, and click **Copy for AI**. Paste the snippet along with your request into an AI that can run local commands (the repo ships [skills/tandem/SKILL.md](skills/tandem/SKILL.md) — no extra install needed).

Example requests:
- "List devices currently recorded in Tandem."
- "Map `http://127.0.0.1:3456/magpie` on `Dev-Linux` to `magpie.tandem`, rewrite `/api` to `/v1`, and preview `/api/users?page=1`."

On macOS and Linux you can also run `tandem rpc serve` manually and query `tandem rpc call rpc.info` or `tandem rpc call device.list`. The switch defaults to off, stops immediately when toggled off or on app exit, listens only on `~/.tandem/agent.sock` (no TCP port), and does not expose login, admin actions, shell execution, or remote desktop launch.

### 4. CLI Account & Pairing Commands

```sh
# Admin (dedicated account sharing TANDEM_SERVER_DIR with CGI)
export TANDEM_SERVER_DIR="$HOME/.tandem-server"
build/tandem server init "https://auth.example.com/account"
build/tandem server add studio "$CARD_A"
build/tandem server add studio "$CARD_B"
build/tandem server list

# Client
build/tandem identity
build/tandem login "$URL" "$SERVER_PUBLIC_KEY"
build/tandem whoami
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

Extract `Tandem-Windows-x64.zip` on Windows 10/11 and run `Tandem\tandem-ui.exe` (keep `tandem.exe` and `svg` alongside it). The build is unsigned; device identity lives in `%LOCALAPPDATA%\.tandem` and should be preserved across upgrades. Uses system `curl.exe` and `mstsc.exe`.

To build from source, install the [Blood 0.0.26 Windows toolchain](https://github.com/anomalyco/blood/blob/v0.0.26/docs/windows-bootstrap.md), PowerShell 7.3+, and vcpkg:

```powershell
pwsh -File scripts/windows.ps1 -VcpkgRoot C:\vcpkg
```

### macOS & Linux

Install [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26), Clang, libsodium, and system `curl` (macOS targets Apple Silicon, macOS 27+, with Homebrew `/opt/homebrew/lib/libsodium.a`; Linux requires Clang 16+ and libsodium dev headers):

```sh
sh scripts/test.sh
sh scripts/build.sh
build/tandem demo
build/tandem-lab --bench
```

macOS auto-update checks [GitHub Releases](https://github.com/yee94/tandem/releases/latest) anonymously via system `curl` and fails silently when offline. Initial installs and upgrades from older builds without the updater helper require manually extracting the ZIP into a writable directory.

---

## Security Boundaries

- Device identity seeds are stored in private local files (`0700` dir, `0600` file), which cannot defend against malware already controlling your user or admin account.
- Requests and replies use libsodium Ed25519 signatures bound to the original request and random nonce. The server checks timestamps (clock skew < 30s), identity, account ownership, and mutual consent; unreachable servers block new operations.
- The server stores only device names, public keys, accounts, and pairing states — never desktop frames or application payloads.
- OS desktop handoff passes only the short hostname and is not bound to the Tandem public key; always verify target identity and credentials in the system prompt.
- Synthetic-frame benchmarks use XChaCha20-Poly1305 with ephemeral keys and do not prove end-to-end encryption for live remote desktop sessions.
- Built on an early Blood toolchain; not independently security-audited.

---

[Self-Hosting & AI Prompt (中文)](SELF_HOSTING.md) · [Architecture & Boundaries (中文)](DEVELOPMENT.md) · [Benchmarks & Raw Data (中文)](benchmarks/README.md) · [AI Skill (中文)](skills/tandem/SKILL.md)
