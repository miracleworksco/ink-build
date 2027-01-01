# Ink Build

**Design hardware with your coding agent and see each change in a live 3D viewer.**

<img src="assets/readme/agent-chat.webp" alt="An agent widens the tilt range of a camera gimbal and reports which checks passed" width="49%"> <img src="assets/readme/live-viewer.webp" alt="The updated gimbal in the viewer with its parts list and nine verified requirements" width="49%">

Ask for a wider tilt range on a camera gimbal. Your agent edits the model, runs [Ink](https://github.com/miracleworksco/ink) checks and explains what it verified, estimated or left unchecked.

## Install

### macOS (Apple Silicon) and Linux (x64)

```sh
curl -fsSL https://inkbuild.com/install.sh | sh
```

See [downloads](https://inkbuild.com/download) for other platforms and checksums. The desktop app includes Ink and starter projects. Open a starter and sign in to an agent such as Claude Code or Codex.

Use your own provider account. The provider bills you directly. For Claude Code, run `claude auth login` in a terminal on the server machine and finish sign-in there. Keep login codes and session tokens out of Ink Build. Always check agent output before using it to make hardware.

Grok Build is optional. To use it with a desktop download, review the [Cursor terms](https://cursor.com/terms-of-service), install the SDK on the server machine and restart Ink Build.

```sh
npm install --prefix "$HOME/.ink-build/cursor" --ignore-scripts --no-audit --no-fund @cursor/sdk@1.7.0
```

Existing conversations stay available. If an older interrupted turn cannot resume, send a new message in the same conversation. Finish shell commands within the turn. The stock SDK stops them at the end of a turn.

## Multiple provider accounts

Keep work and personal accounts separate in **Settings → Providers**. Use **Add provider** to create a separate instance for each login. Give each Codex instance its own **Account folder** and each Claude Code instance its own **Config folder**. Select the account you want to use for a conversation. Ink Build won't switch accounts automatically when you hit a limit.

## Build from source

Install Git, Node.js 26.15.1, pnpm 12.26.0 and [Vite+](https://viteplus.dev). Linux desktop builds also need a C compiler, pkg-config and libsecret headers (`libsecret-1-dev` on Ubuntu).

```sh
git clone https://github.com/miracleworksco/ink-build
cd ink-build
pnpm install --frozen-lockfile
pnpm dev
```

Open the pairing link in Chrome or Edge with WebGPU enabled. Keep the link private and open only trusted projects. For desktop development, run `pnpm dev:desktop`. To build the app, run `pnpm build:desktop`.

[Add the Ink engine and configure accounts](docs/SETUP.md) · [Contributing](.github/CONTRIBUTING.md) · [Security](.github/SECURITY.md)

## License

Miracle Works maintains Ink Build as an independent fork of [T3 Code](docs/UPSTREAM.md). The source code in this repository is available under the [MIT License](LICENSE).

The prebuilt desktop installers are a separate distribution. They bundle this MIT-licensed source with the open-source unified [Ink](https://github.com/miracleworksco/ink) runtime (MIT, plus Apache-2.0 for STEP support — see `ink/LICENSE` and `ink/plugins/step/` in the app's resources) and the Ink Parts catalog, which is not in this repository and is not MIT licensed. The [Ink terms](https://inkbuild.com/terms) and the catalog's own license notices (installed at `ink/catalog/` in the app's resources) cover the catalog; third-party models in the catalog keep their own licenses. An app you build from this source contains neither bundle.

See [NOTICE](NOTICE) for credits and [Trademarks](docs/TRADEMARKS.md) for brand usage.
