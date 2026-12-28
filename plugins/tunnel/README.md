# @notrecode/tunnel

A public https URL for this `notre serve`, so a friend outside your network can open an invitation link. Started only when
a person asks, owned by them, stopped by `tunnel.stop` or when `notre serve` stops. On by default because it does nothing
until asked: no program runs and nothing is published before `tunnel.start`.

## Use

```sh
notre tunnel start --remote     # runs inside the running `notre serve`; prints the https URL
notre tunnel status --remote
notre tunnel stop --remote
```

The web Share menu does the same with one button (Make reachable from the internet), and Copy link then copies the
invitation on the public URL.

## How it publishes

1. **Tailscale Funnel first** when `tailscale status --json` says connected and the tailnet grants the `funnel`
   attribute: `tailscale funnel --yes --https=<port> http://127.0.0.1:<server.port>`, in the foreground.
   No `--bg`: the Funnel lives exactly as long as that child process, so a crash of `notre serve` cannot leave the machine on
   the internet (golden rule 13). Port 8443 leaves a `tailscale serve` on 443 alone (`tunnel.funnelHttpsPort`: 443, 8443
   or 10000, the ports Funnel allows).
2. **Funnel not allowed on the tailnet**: `auto` takes cloudflared when it is installed; otherwise (or asked for
   Funnel) the start runs Funnel, which prints a one-click page of Tailscale's admin console, and fails `funnel-off`
   with that `link`, also in the hint the CLI prints.
3. **cloudflared quick tunnel** otherwise: `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:<port>`, a
   `https://<words>.trycloudflare.com` URL with no account.
4. Neither installed: `not-installed`, naming both installs (`brew install cloudflared`, `pkgs.cloudflared` in Nix).

The tailscale plugin still never runs `funnel`; this plugin is the owner's explicit opt-in, one action at a time.

## Security

A tunnel connects to 127.0.0.1 from this machine, so its socket looks local. The server treats any request carrying a
tunnel's headers (`Tailscale-Funnel-Request`, `Cf-Connecting-Ip`, `Cf-Ray`) or a proxy's (`X-Forwarded-For`, …), or
naming a non-loopback `Host`, as remote: no page credential, sign-in or an invitation required, the guest role applies
(`packages/runtime/src/local-sign-in.ts`, tests in `packages/runtime/test/web-sign-in.test.ts`). `tunnel.start` refuses
when sign-in is off (`sign-in-off`) and outside `notre serve` (`not-serving`). The three operations are `@admin`: no guest,
paired device or `@tools` token can open a tunnel.

## Operations

| Operation       | Kind     | What it does                                                                                    |
| --------------- | -------- | ----------------------------------------------------------------------------------------------- |
| `tunnel.status` | query    | The public URL (or null), the provider, who started it and when, and why each can start or not. |
| `tunnel.start`  | mutation | Starts one tunnel (`provider`: `auto`, `tailscale-funnel`, `cloudflared`); running = same URL.  |
| `tunnel.stop`   | mutation | Kills the tunnel program; not running is not an error.                                          |

## Settings (`plugins.builtin.tunnel.config`)

1. `provider`: `auto` (default: the first usable of Funnel and cloudflared), `tailscale-funnel` or `cloudflared`.
   `tunnel.status` lists both with whether each can start now and why (installed or not, Tailscale connected or not,
   Funnel allowed on the tailnet or not), and Share shows a chooser when both can.
   `notre config set tunnel.provider cloudflared` pins one.
2. `tailscaleBinary`, `cloudflaredBinary`: the programs to run. Default: `PATH`, then the macOS app and Homebrew paths.
3. `funnelHttpsPort`: 443, 8443 or 10000; unset, the first of them no `tailscale serve` entry holds.
4. `readySeconds`: how long a tunnel may take to print its URL. Default 45.

## Tests

`pnpm exec vitest run plugins/tunnel/test/tunnel.test.ts`

## Provenance

Adapted from `@dshfiles/thread-share`'s `tunnel.ts` (MIT, astahmer/dshfiles): foreground Funnel on 8443, the cloudflared
quick tunnel, the printed-URL patterns and the redacted last line. Reimplemented on `effect/process` and operations; the
tunnel carries the whole server (guests need the app), guarded by sign-in instead of a share-only listener.
