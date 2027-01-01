# Ink Build source setup

Start with [Build from source](../README.md#build-from-source).

## Add Ink

[Ink](https://github.com/miracleworksco/ink) includes the CAD kernel, simulation tools, the live engine (`ink engine`), the 3D viewer (`viewport/`) and the built-in engineering tools under the MIT license, with STEP support (`plugins/step/`, powered by SolidCore) under Apache-2.0. The desktop app includes Ink. For a source build, use Rust 1.95 or newer to build the unified CLI with STEP from the Ink checkout.

```sh
git clone https://github.com/miracleworksco/ink.git
cd ink
cargo build --manifest-path runtime/Cargo.toml --locked --release --features step --bin ink
./runtime/target/release/ink doctor
```

Put `runtime/target/release` on your PATH or set `INK_BIN` to the absolute path of the resulting `ink` executable before starting Ink Build. Chat and projects work without the engine.

## Multiple provider accounts

You can add separate work and personal accounts in Settings → Providers. Check your provider's terms before adding more accounts. Ink Build does not automatically switch accounts to bypass usage limits.

## Optional Ink account

Local projects work without an account. To enable sign-in in a source build, set `INK_WORKOS_AUTHKIT_DOMAIN=https://auth.ink.build` and `INK_WORKOS_CLIENT_ID` in the root .env file before building. Use a public PKCE client registered for your callback URL (`<origin>/auth/callback` for web or `inkbuild://app/auth/callback` for desktop and `inkbuild-dev://app/auth/callback` for desktop development). Never include a client secret. Ink Cloud settings can check your balance and available tools. Linking environments also requires a configured relay.
