# Contributing to Ink Build

Follow the [source setup](../README.md#build-from-source). Use an isolated project and a temporary profile for tests. Never include pairing links, printer settings, customer designs or credentials in a report or fixture.

Reproduce the issue, then add a small regression test. Keep hardware-specific behavior in the server and web Ink directories. Check permissions on the server. Distinguish verified results from estimates in the viewer.

From the package you changed, run `pnpm test`. Server tests use OpenSSL. For browser tests, install Chromium from the web package with `pnpm exec playwright install chromium`. From the repository root, run `pnpm run build:desktop`.

Describe what changed, the case you verified and anything you could not check. Include the source and license for new assets or vendored code. Preserve upstream notices. Send Ink Build changes to this repository. For changes intended for T3 Code, follow [upstream’s contribution policy](https://github.com/pingdotgg/t3code/blob/main/CONTRIBUTING.md).
