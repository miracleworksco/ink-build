# Ink Connect troubleshooting

An Ink Connect connection passes through four stages:

1. **This device** reaches Ink Connect over the internet.
2. **Ink Connect** verifies your sign-in and host link.
3. **The host's tunnel** (`cloudflared`) forwards the request to the host.
4. **Ink Build on the host** answers.

When a connection fails, open **Settings → Environments**, select the environment, and choose **Details**. Start with the first failed stage. On the host, check **Settings → Sharing & access**.

## The host's tunnel is offline

Ink Connect could not reach the host's tunnel (host is asleep/offline, Ink Build isn't running, or outbound port 7844 is blocked).

1. Confirm the host is awake and running Ink Build.
2. Check that Ink Connect is enabled in **Settings → Sharing & access** on the host.
3. If the host was offline for 7+ days on an older version, start and update Ink Build on the host to recreate its tunnel.

## Port 7844 is blocked on the host

`cloudflared` connects outbound to Cloudflare on **TCP and UDP port 7844** (normal web traffic still works when 7844 is blocked).

- **Tailscale exit node**: Run `tailscale set --exit-node=` on the host or allow outbound 7844 on the exit node.
- **Work VPN / firewall**: Allow outbound TCP/UDP 7844, or bypass Ink Connect by adding a direct Tailscale route.

## The tunnel works, but Ink Build does not answer

Ink Build didn't respond on `127.0.0.1`. Check that the server has finished starting, the port is correct and the server accepts loopback connections.

Restart Ink Build or its background service, then check **Settings → Sharing & access**.

## Ink Build on the host returned an error

The host answered but couldn't complete the request. A full disk on the host is one cause.

1. Check that the host has free disk space.
2. Restart Ink Build on the host (`t3 service restart` for a background service).
3. If it keeps failing, copy the diagnostics from **Details** and look for the trace ID in Ink Build's log on the host.

## The Ink Connect address does not resolve or answer

The host's Ink Connect address failed DNS, TLS, connection, or timed out.

1. Confirm the host is online and check its Ink Connect status.
2. If only the host fails, check DNS/VPN/proxy (stale DNS caches clear in ~30 minutes).
3. If the address is missing from public DNS, wait: the host asks Ink Connect to publish it again after 5 minutes, and it can take 30 more to appear everywhere.
4. If the address no longer points to this host, re-link it: toggle **Ink Connect** off and on in **Settings → Sharing & access**, or run `t3 connect link` and restart the server.

## This device can't reach Ink Connect

The issue is on the client device's network:

1. Check for captive portals or dead Wi-Fi.
2. Temporarily disable VPNs, firewalls, ad blockers, or DNS filters.
3. Try another network or add a direct Tailscale route.

## Sign-in, account, or link problems

- **Different account**: Sign in to the same Ink Connect account on both sides.
- **Ink Connect disabled on host**: Turn on **Settings → Sharing & access → Ink Connect**.
- **Link not yet applied**: Restart Ink Build on the host.
- **Expired session**: Sign out of Ink Connect and sign back in.
- **Waiting for device approval**: Approve the displayed code from an existing device.
- **Machine limit reached**: Deregister an unused host, then restart the host.

## The clock is off

Ink Connect uses short-lived signed proofs. Enable automatic date and time on both the host and client device, then retry.

## The host runs an older Ink Build

Update Ink Build on the host machine.

## Ink Connect returned an error

| Error                                            | Fix                                                                                                                           |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `environment_link_limit_exceeded` / tunnel limit | Deregister an unused host, then restart the host.                                                                             |
| `auth_invalid` / `invalid_bearer`                | Sign out of Ink Connect and sign back in, then restart the server.                                                            |
| Expired or invalid link proof                    | Sync system clock, update Ink Build, and restart.                                                                             |
| HTTP 403 (unrecognized)                          | If device approval is on, update the client and approve it; otherwise check proxies/firewalls and save any Cloudflare Ray ID. |
| HTTP 408, 429, or 5xx                            | Wait a few minutes for automatic retry.                                                                                       |

After fixing a permanent error, restart Ink Build or its background service on the host.

## Report a problem

[Report a bug](https://github.com/miracleworksco/ink-build/issues/new/choose) with the error and trace ID, if shown. Remove personal details and pairing links before sharing diagnostics.
