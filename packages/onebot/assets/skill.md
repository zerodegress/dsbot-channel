### onebot transport

| Field | Default | Meaning |
| --- | --- | --- |
| `protocol` | `http` | `http`, `ws-forward` or `ws-reverse`; a field of another protocol fails the mount |
| `listen.host` | `127.0.0.1` | concrete address only |
| `listen.port` | `7331` | |
| `listen.path` | `/onebot/event` (`http`), `/onebot/ws` (`ws-reverse`) | |
| `api.url` | required | `http(s)` for `http`, `ws(s)` for `ws-forward` |
| `event.url` | same as `api.url` | `ws-forward` only; both sockets must be up for `online` |
| `reconnect` | `{ initialMs: 500, maxMs: 30000, factor: 2 }` | `ws-forward` only; `false` keeps the link offline |
| `heartbeat` | off | both socket protocols; `intervalMs` 0, `timeoutMs` must exceed it |
| `accessToken` | | reference name |
| `selfId` | from the event | a mismatched event is dropped |
| `bots` | `[]` | ids treated as bots, not as people |
| `sendTimeoutMs` | `10000` | |
| `history.group` / `history.private` | `false` | allow `read_history` per address kind |
| `fileFromUrl` | `false` | allow `send_file` from an http(s) url |
| `events.turn` | `[]` | non-message classes that may start a turn; an adapter names its own `action.<type>` |

One adapter accepts one connection in `ws-reverse`; a new connection for the same account replaces the old one. A named class is `<kind>.<type>`: OneBot's own names, or an adapter's `action.<type>`; it skips the mention requirement, and an unknown name fails the mount.

An adapter whose `capabilities.outbound` is `false` is never written back: core does not call its `send` or `refuse`, and the `send_text` tool answers `unsupported` for it. Its turns still run, so a profile that lets such an adapter start turns needs a reply block that always chooses `tool`, or the mount fails.

`@dsbot-channel/onebot` supplies this transport: mount it after `@dsbot-channel/core`, then write these fields under `transport` in this plugin's own `config`, beside `channel` and `botName`; `kind` is not written. Each entry is one instance, so the same package mounts twice with two different `channel` values. Without `@dsbot-channel/core` the plugin stays pending on `dsbot-channel.registry`.

