### p2p transport

| Field | Default | Meaning |
| --- | --- | --- |
| `listen.host` | `127.0.0.1` | concrete address only |
| `listen.port` | `7123` | |
| `peers` | required | list or mapping of peer instance to secret reference; a list entry also carries `url`, `host`, `botName` |
| `dedupe.ttlMs` / `dedupe.limit` | | dedupe window and size |
| `inflightTtlMs` | `300000` | stale claim is reclaimed after this |
| `sentAtWindowMs` | `300000` | freshness window for the signature |
| `maxBodyBytes` | | request body limit |
| `waitMs` | | how long a duplicate waits |

`peers[].instance` is the peer's name, not this link's — this is the one place a name is not this adapter's `channel`. Two entries of one peer instance must reference different secrets.

`@dsbot-channel/p2p` supplies this transport: mount it after `@dsbot-channel/core`, then write these fields under `transport` in this plugin's own `config`, beside `channel` and `botName`; `kind` is not written. Each entry is one instance, so the same package mounts twice with two different `channel` values. Without `@dsbot-channel/core` the plugin stays pending on `dsbot-channel.registry`.

