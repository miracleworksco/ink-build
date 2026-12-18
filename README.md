# Ink Build

**Design real hardware with your coding agent and watch every change in a live 3D viewer.**

<img src="assets/readme/agent-chat.webp" alt="An agent widens a camera gimbal's tilt, runs Ink's checks and reports what was proven, what was estimated and what was not checked" width="49%"> <img src="assets/readme/live-viewer.webp" alt="The same pan-tilt gimbal in the live 3D viewer, tilted mid-motion, with its parts list and 9 of 9 requirements met" width="49%">

Ask for a change in plain words. The agent edits the model, runs Ink's checks and tells you what it proved, what it estimated and what it left unchecked. The viewer updates as the file changes.

## Download

Get the desktop app for macOS, Windows and Linux at [ink.build/download](https://ink.build/download) or from [GitHub Releases](https://github.com/miracleworksco/ink-build/releases). It includes Ink, the 3D viewer and the starter projects. Sign in to a coding agent such as Claude Code or Codex, then open a starter project.

## Build from source

Install Git, Node.js 26.14.0, pnpm 12.26.0 and [Vite+](https://viteplus.dev). Use a WebGPU browser such as Chrome or Edge.

```sh
git clone https://github.com/miracleworksco/ink-build
cd ink-build
pnpm install --frozen-lockfile
pnpm dev
```

Without Git, download the source with `curl -fL https://github.com/miracleworksco/ink-build/archive/refs/heads/main.tar.gz -o ink-build.tar.gz`, extract it and run the two `pnpm` commands in `ink-build-main`. The upstream T3 CLI installers install a different application.

Open the pairing link it prints. Run `pnpm dev:desktop` for the desktop app instead. On Linux, desktop builds also need a C compiler, pkg-config and libsecret headers (`libsecret-1-dev` on Ubuntu). `pnpm build:desktop` builds the web client, server and desktop app, and `pnpm start` serves the build.

Agents can run commands on your machine, so open only projects you trust and keep pairing links private.

### Add Ink

[Ink 0.3.2](https://github.com/miracleworksco/ink) includes the CAD kernel, simulation tools, the live engine (`ink engine`) and the 3D viewer (`viewport/`) under the MIT license. The desktop app includes Ink. For a source build, use Rust 1.95 or newer to build the full CLI from the Ink checkout.

```sh
git clone https://github.com/miracleworksco/ink.git
cd ink/engine
cargo build --release
./target/release/ink doctor
```

Put the engine workspace's `target/release` directory on your PATH or set `INK_BIN` to the absolute path of the resulting `ink` executable before starting Ink Build. Chat and projects work without the engine.

### Multiple provider accounts

You can add separate work and personal accounts in Settings → Providers. Check your provider's terms before adding more accounts. Ink Build does not automatically switch accounts to bypass usage limits.

### Optional Ink account

Local projects work without an account. To enable sign-in in a source build, set `INK_WORKOS_AUTHKIT_DOMAIN=https://auth.ink.build` and `INK_WORKOS_CLIENT_ID` in the root .env file before building. Use a public PKCE client registered for your callback URL (`<origin>/auth/callback` for web or `t3code://app/auth/callback` for desktop). Never include a client secret. Ink Cloud settings can check your balance and available tools. Linking environments also requires a configured relay.

## Contribute

See [Contributing](CONTRIBUTING.md) for tests and [Security](SECURITY.md) to report a vulnerability. The [server](apps/server/src/ink) connects agents to Ink. The [web client](apps/web/src/ink) holds the viewer and project controls.

## Attribution and license

Ink Build is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

Ink Build's own code is Copyright (c) 2026 Miracle Works, PBC and released under the same MIT terms as the upstream code. The [MIT License](LICENSE) applies only to the source code. It grants no rights to the Ink, Ink Build or Miracle Works names, logos, icons or brand artwork. See [Ink trademarks](TRADEMARKS.md) and [upstream trademarks](TRADEMARK.md).

Keep the upstream copyright and permission notice with copies. See [NOTICE](NOTICE) for attribution and [the upstream sync guide](UPSTREAM.md) for the fork boundary.
