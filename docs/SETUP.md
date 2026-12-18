# Ink Build source setup

Start with [Build from source](../README.md#build-from-source).

## Add Ink

[Ink 0.3.2](https://github.com/miracleworksco/ink) includes the CAD kernel, simulation tools, the live engine (`ink engine`) and the 3D viewer (`viewport/`) under the MIT license. The desktop app includes Ink. For a source build, use Rust 1.95 or newer to build the full CLI from the Ink checkout.

```sh
git clone https://github.com/miracleworksco/ink.git
cd ink/engine
cargo build --release
./target/release/ink doctor
```

Put the engine workspace's `target/release` directory on your PATH or set `INK_BIN` to the absolute path of the resulting `ink` executable before starting Ink Build. Chat and projects work without the engine.

## Multiple provider accounts

You can add separate work and personal accounts in Settings → Providers. Check your provider's terms before adding more accounts. Ink Build does not automatically switch accounts to bypass usage limits.

## Optional Ink account

Local projects work without an account. To enable sign-in in a source build, set `INK_WORKOS_AUTHKIT_DOMAIN=https://auth.ink.build` and `INK_WORKOS_CLIENT_ID` in the root .env file before building. Use a public PKCE client registered for your callback URL (`<origin>/auth/callback` for web or `inkbuild://app/auth/callback` for desktop and `inkbuild-dev://app/auth/callback` for desktop development). Never include a client secret. Ink Cloud settings can check your balance and available tools. Linking environments also requires a configured relay.
