# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.7.1] - 2026-11-10

### Fixed

- An adapter that mounts or reloads after the gateway is addressable at once: the push tools send on its channel, `send_text` names it, and a disposed adapter leaves the gateway so the same channel can mount again.

## [0.7.0] - 2026-11-09

### Changed

- The five packages are dsh plugins of their own: `@dsbot-channel/core`, `@dsbot-channel/p2p`, `@dsbot-channel/onebot`, `@dsbot-channel/mail` and `@dsbot-channel/webhook` each install and mount independently, each carries its own bundle patch, and each installs from npm with the versions it was built with.
- `dsbot-channel` is now a compatibility shell: it installs the five packages and keeps the configuration surface and the behavior it had in 0.5.1, so a profile that runs it needs no change.
- Each adapter plugin takes its own config: a `@dsbot-channel/p2p` entry carries `channel`, `botName` and the p2p `transport`, and `kind` is not written because the package is the kind. The gateway keeps the global defaults (`reply`, `turn`, `delivery`, `policy`) and the infrastructure (`pipeline.global`, `identity`, `impressions`, `skill`).
- The gateway no longer carries an `adapters` list: every instance comes from the adapter plugin that mounts it, and core reads the registry. The compatibility shell `dsbot-channel` still reads the older `adapters` list and translates it once.
- One adapter mounts more than once: each entry is an instance with its own `id` and `channel`; two entries with the same `channel` fail the mount and name both sources.
- An adapter mounted after the gateway joins the bot scope and answers its turns, so mounting order no longer decides whether a channel can answer.
- An `identity` account may name an adapter instance that mounts later: the check runs before the first request instead of while the gateway mounts, and a name that is still unmounted then leaves the message without a turn and reports the missing instance.
- An `impressions.import.as.groupKey` may name a channel that mounts later: the import runs once that channel mounts, and a channel that is still unmounted at the first request leaves the message without a turn and reports it.

### Removed

- The transports no longer ship inside `dsbot-channel`; they come from the five packages.

## [0.6.0] - 2026-11-09

### Added

- A `check_run`, a `check_suite` and a commit `status` now name their own facts in the turn: the check name or the status context, the state, the commit or branch, and a link. A field the payload omits does not appear.
- The framework and transports now ship as five packages: `@dsbot-channel/core`, `@dsbot-channel/p2p`, `@dsbot-channel/onebot`, `@dsbot-channel/mail` and `@dsbot-channel/webhook`; `dsbot-channel` keeps the same exports and configuration surface.
- A turn reads the media a message carries: each item prints inline as `[<type> name=… url=… handle=…]`, at most 16 print and the rest collapse into `[+N more]`; a handle prints only when this instance owns it and can send it back. The `[context]` block repeats the same lines for earlier messages.
- `send_voice` sends one voice message from an http(s) url or a handle this instance received, exactly one of the two; a handle goes back only from the turn and to the channel that received it, and OneBot sends it as a record segment.
- The Matcher takes `event` and `action`: the transport class, under the same name `events.turn` takes (e.g. `action.ci`), and its sub-action (e.g. `completed`), each a string or a list; an event that names no sub-action never matches `action`.
- A `workflow_run` call names the workflow, its state, the branch, the pull request and a link to the run; credentials in the link are removed.

### Changed

- A `webhook` adapter answers an event authored by a login in `transport.bots` without a mention check unless `policy.groupBots` says otherwise; `p2p`, `onebot` and `mail` keep `whenMentioned`.
- A webhook `action` event's text starts with `[github]` or `[forgejo]`, the dialect the delivery was signed with, ahead of its one line summary.
- `send_file` takes exactly one of an http(s) url or a handle this instance received; a handle goes back only from the turn and to the channel that received it, and a url still needs `transport.fileFromUrl`.
- Every message a turn reads starts with a bracketed line naming its channel, scope, peer, author and the message it answers; a plain message's `body.text` is the platform's text, a webhook comment's `body.text` starts with a header line naming the repository and number, the author, the event type and a link, then the comment, and a webhook `action`'s `body.text` carries its dialect ahead of the summary. `rawText` is always what the platform sent, and the p2p excerpt stays in adapter meta.
- Every push and media tool now states where `channel` and `target` may be omitted: only inside a turn started by a channel message. Outside such a turn the call fails with `no_source` or `no_target`, and every error names the next step, such as a link in a text message, a handle this instance received, or `transport.fileFromUrl`.
- `no_reply` and `decline` state that they only work inside a turn started by a channel message; `decline` also says that a channel which cannot carry a refusal closes silently and answers `declined: false`.
- `kind`, `share` and `about` on `impression_put`, `scope` and `about` on `impression_get`, and `about` on `impression_forget` are enums, so an invalid value fails schema validation before the tool runs.
- `impression_get` in a peer-to-peer turn now fails with `unsupported`, like `impression_put` and `impression_forget`.
- `impression_forget` takes exactly one of `id` and `all`: giving both or neither is refused.

### Fixed

- A p2p message that answers another reaches the turn as a reply: reply rules see it, and the provenance line names `reply:<id>`. `replyToMe` stays false, since a peer's quote does not prove who wrote the message it names.
- A message whose adapter names no event class no longer reaches a matcher as `message.unknown`: the event carries no class, so a rule that names `event` does not match it.
- `transport.imap.secure` must be a boolean: a profile that writes any other value now fails at mount with the field named, instead of silently treating the connection as secure.
- After a channel turn settles, `no_reply`, `decline` and the `impression_*` tools refuse with a turn-scope error instead of acting on the turn that just ended.

## [0.5.1] - 2026-11-07

### Fixed

- A turn that is still running when the adapter is unloaded is now recorded as `failed` with `code: runtime_replaced` and counted under `interrupted` in the turn snapshot, instead of being dropped without a trace. One warning per adapter runtime names the reply target and the request.
- A send that times out is no longer reported as retryable. The peer may already have run the turn, so inviting a retry produced a second turn for the same message. This covers the p2p paths and the four OneBot exits (message and upload, HTTP and WebSocket).

## [0.5.0] - 2026-11-06

### Added

- A `judge` node with `allowAtLeast` may set `belowThreshold: pass`: a verdict below the threshold then continues the chain as a score, its score is added to the running score, and `reasons` records `judge_below_threshold_pass`. The default stays `deny`; the key is accepted on a judge node only, takes `deny` or `pass`, and fails the mount without `allowAtLeast`.

### Changed

- An adapter names one anchor: `botName` or `session`, never both. With `botName` every turn resolves the bot's current segment (falling back to the last one it resolved), so a rollover is followed and a remount continues the same session. With `session` the pinned id is checked at mount and before every turn; a segment its bot has left fails with `session_stale`, an id outside the roster with `session_unknown`.
- `cwd` and `agentPreset` are no longer configuration keys and fail the mount; an adapter never creates a session. `model` is selected once per resolved session.
- Internal identity is the adapter's `botName`, or its `channel` when a session is pinned; the p2p wire keeps the bot name for `to` and `sender`, falling back to `channel` only when no roster is readable.
- One adapter runs one turn at a time; a turn that arrives while another runs waits for it to end.

### Fixed

- A p2p adapter now sends replies and `send_text` under the bot name it accepts inbound requests for; a pinned session previously sent the adapter's channel name.

## [0.4.1] - 2026-11-06

### Fixed

- The `0.4.0` package failed to load in a host that imports it as an ES module: its build kept `__require` calls to Node builtins, so the import threw on `events`. The build now keeps Node builtins and `imapflow` and `nodemailer` out of the bundle, and an entry that cannot be imported fails the build.

## [0.4.0] - 2026-11-06

### Added

- An adapter may set `cwd`, `agentPreset` and `model` for the sessions it creates, beside the existing `session`. `model` is written `provider/model` and is selected through the host session controller's `selectModel` once per session; a host without that method warns and keeps the session's own model, and a rejected selection warns without failing the turn.
- The adapter status reports the model a profile named under `modelSelection`, as `requested` and a `state` of `applied`, `unsupported` or `rejected`. The field is absent when no model is named and until the host has decided.
- A `delivery` block, at the top level or per adapter, splits a turn reply and paces the parts. `split.byBlankLine` cuts at blank lines, `split.maxParts` merges the excess into the last part, and `split.maxChars` hard-cuts by code point without splitting a surrogate pair or a CRLF. `pacing` waits before each next part from its length, inside `minMs` and `maxMs`, and the last part is not followed by a wait. Only the turn reply is split; a failed part stops the rest and reports the parts already sent.
- A `judge` node binds the host service `dsbot-channel/judge`, whose `judge(event, context)` returns `{ score, reason? }`; a profile that declares one without the service fails the mount. `pipeline.judgeTimeoutMs` (default 8000) bounds one call and `pipeline.judgePoints` (default 1) is what a returned verdict costs, charged under `(eventKey, botId, judge)`. A judge that times out or throws refuses the message with `judge_timeout` or `judge_failed` instead of skipping the node, and both are counted under `judgeFailures` in the status. A judge node may carry `allowAtLeast` (0 to 1): a verdict at or above it allows the message, one below it refuses with `judge_below_threshold` and the score, and without it the node only scores. A bot or session layer may insert or override the threshold, and a verdict score that is not a finite number between 0 and 1 fails the judge as `judge_failed`, with or without a threshold.
- An OneBot notice, request or meta event carries a `kind` and the transport's own event class instead of being dropped. Each class is counted under `counters.events`, a notice or a request is recorded in the turn context, and `events.turn` names the classes that may start a turn; the default is none, and a `meta_event`, a self echo or a name outside the classes OneBot sends fails the mount.
- Two judge providers ship as mountable entries: `dsbot-channel/system-one` reads a `noul`, `score` or `choice` answer over the systemone schema, and `dsbot-channel/llm` reads a bare JSON verdict from an OpenAI-compatible `chat/completions` endpoint. Each takes a credentials reference, endpoint and model, sends the body with its scope, author and mention flag, retries once on `429` or `529`, and refuses a second judge at load.
- `transport.peers` takes a mapping of peer instance to secret reference as well as the list form: `peers: { peer-a: PEER_A_REFERENCE }`. The two forms read as the same peers; mixing them in one block, mapping an instance to anything but a non-empty secret reference, or writing one peer without the list brackets is refused at mount with the correct form named, and an empty mapping is refused like an empty list.
- A `chance` node fires from a bucket of the event key and the node id: a hit ends the chain as its `outcome` (`allow` or `deny`) and a miss passes on. The same message replayed takes the same outcome, two chance nodes on one message draw independently, the node records `chance_allow`, `chance_deny` or `chance_miss` with `p=` under `reasons`, and the adapter that carried the message counts it under `counters.chance[nodeId]` as `{ hit, miss }` once the node has run.
- A `score` node adds what the host service `dsbot-channel/score` returns to the running score that later nodes read as `context.score`, and a call that throws or returns anything but a finite number refuses the message with `score_failed`. `policy.budget.restrictAt` sets a soft ratio above 0 and below `hardLimit`: a `budget` node with `mayRestrict` returns a restrict at or above it and skips what `restrictSkip` names, `scoring` skipping score and judge and `judge` skipping judge only, while the chain continues. A restrict is not an allow: a chain that ends after one still refuses, recorded as `pipeline-restrict`.
- An adapter may declare `capabilities.outbound: false`: the gateway never calls its `send` or `refuse`, the `send_text` tool answers `unsupported` for it, and its sessions inherit no reply address, while its turns still run; a profile that lets such an adapter start turns needs a reply block that always chooses `tool`. A transport may send an `action` event, whose `body.text` is one summary line, and `events.turn` accepts an adapter's own `action.<type>` classes beside OneBot's notice and request classes.
- A `webhook` adapter receives GitHub or Forgejo calls. It verifies the HMAC-SHA256 signature over the raw body before parsing and answers a bad signature with 401. `dialect` is `github`, `forgejo` or `auto`, which reads it from the request; with a fixed dialect, a call whose headers name the other one is answered with 400. An issue comment, a review comment or a review carrying a body starts a turn answered as a comment on the same issue; `issues`, `pull_request`, `push`, `release` and CI calls arrive as `action` events that start no turn unless `events.turn` names the class; a ping or installation call is answered and dropped; a repeated delivery, and the same comment under a new delivery, run once; a `busy` answer can be retried. The adapter only posts comments and never edits or closes anything.
- A `mail` adapter polls an IMAP mailbox and answers over SMTP. A thread is a room named by its root; an answer carries `In-Reply-To` and the whole `References` chain; a list message answers the list and a direct mail its sender. `multipart/alternative` yields its plain text, HTML is read as text with scripts, styles, images and tags dropped, and attachments are not passed to the model: a name, a type and a size are recorded, bounded by `maxAttachmentBytes`. The first poll only sets a baseline, a message already seen by `Message-ID` runs once, an unreadable message is skipped and warned about, and a message is marked seen only after the gateway accepts it.
- A `when` node routes a chain by a Matcher: `scope`, `peer` (a string, `{ in: [...] }` or `{ notIn: [...] }`), `mentioned`, `replyToMe` and `ownRecent`, with at least one key and every key present required to hold. A match returns the node's `outcome` (`allow`, `deny` or `pass`) and no match passes. A `chance` node may carry the same guard as `when`; a guard that does not hold passes without rolling, without a `counters.chance` entry and without a `chance_miss` reason. `ownRecent` is true while this bot has spoken here, the conversation has been quiet for less than ten minutes, and fewer than ten messages have arrived since; it expires after ten minutes without a message in the conversation; `replyToMe` is true when the message quotes something this bot sent on the same channel, and both are false for non-message events.

### Changed

- `reply`, `turn` and `policy` may be written at the top level as defaults, and an adapter replaces the keys it writes whole; an object or an array is taken as written. Each adapter keeps its own coalescing window and context buffer, and the plugin-level status names the level that supplied each key under `config[].layers`; two adapters answering for one bot and session key still share that session, while each keeps its own coalescing window and context buffer.
- One adapter is named once: `channel` is the only adapter name, and it is the name peers see on the wire. A profile that still writes `instance` on an adapter fails the mount and says the two were merged; `peers[].instance` still names the peer. A `reply` rule that matches `when.source.instance` compares it with the name the event carries: the sender's `channel` for p2p, the receiving adapter's `channel` for OneBot. A third-party transport reads `mount.channel`; `AdapterMount.instance` is gone.
- Two `transport.peers` entries of one instance must reference different secrets: repeating one reference is refused at mount, so an overlapping rotation adds a second reference instead.

### Fixed

- A message that arrives without a `kind`, as an ordinary OneBot message does, is read as a message. Before this, such a message never set `replyToMe`, so a `when` guard on it never matched.

## [0.3.0] - 2026-11-03

### Added

- A bot can keep short notes about the person a turn answers, or about its group, through `impression_put`, `impression_get` and `impression_forget`; the tools act only on that counterpart. A note carries the messages that support it (one to sixteen), and writing the same note again adds evidence.
- Confidence in a note halves every 90 days, and a record below 0.2 is no longer read. Only address, language, taboo and manner may be shared across platforms, and forgetting a record takes its evidence with it.
- The library is off unless `impressions.dir` names a directory: each subject gets one JSON file, `0600` under `0700` and replaced by an atomic rename. A damaged file refuses the mount. The directory appears only on the first write.
- A p2p adapter reports `dedupe.epoch` in its status: the moment its replay table started, so a replay accepted under a newer epoch is a replay that crossed a restart. The status also carries `health.lastSkewMs`, the last authenticated message's `sentAt` minus the local clock, and `counters.staleSentAt`, the messages refused as stale by peer instance; such a refusal is logged with both clocks and never its body, once per instance.

### Changed

- OneBot can carry events and actions over a WebSocket as well as over HTTP: `transport.protocol` picks `http` (unchanged), `ws-forward` or `ws-reverse`, and one adapter speaks exactly one of them. A forward link dials and retries with jittered backoff, reporting `reconnecting` while it waits and staying `offline` only when retrying is off; when an `event.url` is named, both sockets must be open before it says `online`. A reverse link hosts one connection per adapter, refusing a wrong token or another account, replacing its own account's connection with a single warning. Both directions ping every 30 seconds and close a socket that leaves a ping unanswered for 10 seconds; `heartbeat` says whether the implementation still sends events. `ws` is a runtime dependency, and the production tree carries no `@deepseek-ai/*` package.
- A p2p media item may carry a file's name as a third element: `['file', url, name]`. An item without one is unchanged; a peer from 0.2.0 refuses an item with one whole. A receiver that knows the shape stamps the name on the event, and only a file carries one. `capabilities.file.out` is on again for p2p, and `send_file` sends there.
- The package declares `@deepseek-ai/dsh-tools` and `@deepseek-ai/schemastery` as optional peers instead of dependencies; the bundle leaves both external. The production tree declares no harness package, publishing runs `pnpm audit --prod` before it packs, and `packageManager` pins the pnpm that wrote the lockfile.

### Fixed

- Unloading the gateway aborts the peer turns still running, instead of leaving them to write into a session nothing reads any more, and detaches their event observers. The session log is flushed after every delivered reply and once more on unload; a flush that fails is warned about and counted in `dsbot-channel.status` as `flushFailures`, and the reply that was already sent stands.

## [0.2.0] - 2026-11-03

### Added

- An `identity` block declares who an account belongs to: `people[]` and `bots[]` name `(kind, instance, accountId)` accounts, and the gateway stamps `author.personId` after the adapters and before admission, overwriting whatever an adapter put there — a rejected message carries it too. A `p2p` or `onebot` binding that names an instance which cannot exist fails the mount; a third-party kind's namespace is unknowable and only warns. The graph is configuration, rebuilt at mount, and `personId` never enters `eventKey`, `contentHash` or `sessionKey`.
- `send_file` sends on OneBot now: `upload_group_file` or `upload_private_file` with the receiver's `name`, a url only when `transport.fileFromUrl: true` says the implementation takes one (most accept a path on their own host), and no download on our side. The receipt is `file_id`, then `message_id`, then a `local:` id when the platform gives neither. The built-in p2p link carries a url only, so `send_file` answers `unsupported_capability` there; a link travels in the text instead.
- `read_history` reads earlier messages where the transport can page them: OneBot answers from `get_group_msg_history` and `get_friend_msg_history` when `transport.history` opens that address kind, one page per call, with `next` carrying the cursor for the page before it, and a message that the list ended answering as an empty success rather than a failure.
- A turn can read the messages it did not answer: `turn.context.messages` keeps that many earlier messages per conversation and puts them in front of the turn as a `[context]` block, while `turn.context.chars` drops the oldest whole message once the text no longer fits. The buffer records every inbound group message after admission, including the ones a policy refused, and leaves out the messages the turn already carries; it is off by default (`messages: 0`) and never holds this bot's own replies.
- A bot's group message follows `policy.groupBots`: `whenMentioned` (the default) answers it only when it names this bot or everyone, `silent` never answers one, and `answer` treats it like a person. The check runs before `requireMention`, and a transport that cannot tell mentions apart falls back to `silent`.
- A turn can answer messages that arrive together: `turn.coalesceMs` opens a window, `maxBatch` and `maxChars` close it early, admission still runs per message, and the batch is charged and recorded once. `TurnRecord` reports `merged` and `mergedKeys`, and the default `coalesceMs: 0` keeps one message per turn.
- `send_image` really sends on OneBot: an http(s) url becomes an image segment in the same message as the caption, one API call per send, and a caption rides the text field instead of a second one. A transport that cannot send images still answers `unsupported_capability`, and a handle is only usable by the instance that issued it.
- A `prepare` node runs now: an adapter may supply a synchronous `prepare` hook that sees the event and the session key, and it runs before every turn that reaches the node, as a side effect only — it cannot answer, is never charged, and never touches the guidance ledger, which stays once per conversation. A profile that declares the node fails to load unless every adapter answering for that bot carries the hook, and a session layer is refused the moment it introduces the node on a bot without one, rather than failing on every turn; a hook that throws is reported and the turn continues.
- `send_image`, `send_file` and `read_history` sit beside `send_text`: each names a channel and an address, checks that transport's static capability set when it is called, and answers `unsupported_capability` naming the bit and the channel when the transport cannot carry it. A transport that carries neither answers that way; a local path is refused as an argument rather than sent.
- A limit state names each level by the dimension it belongs to: `byDimension` reports `global`, `bot` and `conversation` beside the key map, so a reader no longer parses a session key to learn which dimension tripped.
- `turn-stats` separates a quiet end from a refusal: `suppressed` stays the sum, with `ended` and `refused` beside it, and the tools report which one they took.

### Changed

- `capabilities.history` answers `{ group, private }` instead of one boolean, and `SendFailureCode` gains `unsupported` for a request the transport cannot carry at all: neither OneBot history API belongs to OneBot 11, so a link declares each address kind it really serves rather than guessing, and an implementation without the action says so instead of showing an empty page.
- A p2p message may now carry an empty `body` when it also carries media: a media-only message has no words to send, and the receiver used to refuse it with `400 body must be a non-empty string`. A request with neither text nor media is still refused.
- A context owns its adapter registry: `dsbot-channel/registry` provides it, an adapter plugin injects it, and the gateway reads it, so two copies of the package no longer each keep a module-level map that the other cannot see. The profile mounts `dsbot-channel/registry`, then the adapters, then `dsbot-channel`; a missing registry now fails the mount and names the plugin to add, and an adapter mounted after the gateway fails with the kinds the gateway could see.
- `CapabilitySet` answers media in four parts — `{ in, out, fromUrl, fromHandle }` for `image`, `file` and `voice` — instead of one boolean, and a media tool asks both whether the transport can send the type and whether it can do so from the source it was given. OneBot declares images and files in every direction and voice inbound only; p2p declares no media. The owner stays out of the content hash, so the same media seen from two instances is still the same content.
- `LimitState.byScope` is now `byKey`: the field maps ledger keys (`global`, `bot:<id>`, and the adapter's session key) to levels, while `reply.byScope` maps a scope (`c2c`/`group`/`p2p`) to a reply mode. A caller that read the old name no longer compiles.
- `decline` takes a `reason` from the closed set a channel can tell the sender, plus an optional `note`, counts toward the reply ceiling like a reply does, and is charged at the rejected rate instead of being refunded.

### Removed

- `DeclaredMeta.claimedIdentity` is gone. It was a leftover slot that every adapter filled with `null` and nothing ever read; with identity now declared in the profile, a per-event field that looks like a claim would only invite an adapter to think it can name its sender. It never took part in any decision.
- `registerAdapter`, `adapterFactory` and `knownAdapterKinds` are gone from the entry. A third-party transport ships as a plugin built with `defineAdapterPlugin({ kind, create })`, which registers with the context's registry when it mounts; the old module-level call would register into one copy's map and leave the gateway's copy empty.
- `judge` and `push` are gone from `CHARGE_KINDS` and from the point table: nothing charged either kind, the `judge` node cannot be bound in this version, and the push tool never touched the ledger. `points` holds `accepted` and `rejected` only, a turn is always charged as a bot call, and `TurnBilling` no longer takes a `chargeKind`.

### Fixed

- A `policy.budget.hardLimit` outside `(0, 1]` is refused at mount time: `0` made every turn hard the moment it started, while a value above `1` could never trip. A decimal limit also trips on the point it names, not one past it.
- A refusal now reaches the peer it refuses: `decline` posted an empty body, which the receiving parser rejects, so every refusal came back `400` and the sender never learned it was declined. The chosen reason travels as `reason`, and the note (or `declined` when there is none) travels as `body`.
- The reply ceiling counts per conversation on every transport now: `admit` and `recordReply` used two spellings of the peer, so on OneBot the count never matched and `relayLimit` never fired, while a person speaking never cleared it. Both go through one key, and a person's message resets it.

## [0.1.0] - 2026-11-02

### Added

- `meta.adapter` carries the transport's own raw payload, untouched: core never parses it, it takes no part in the event key or the content hash, and a reader may look at it. OneBot stores `raw_message` there, p2p stores the envelope fields the wire carried; a payload over 8 KB is left out with a warning rather than truncated.
- Two read-only surfaces for a host: `dsbot-channel.usage` reports each bot's limits and what every conversation spent, and `dsbot-channel.turns` reports the recent turns with their window, outcome and duration in a bounded ring buffer. Neither is read on a decision path, and no record carries a message body.
- A read-only status route on every listening transport: `/p2p/v1/status` and `/onebot/status` both answer an `AdapterStatus` to a loopback caller, and `AdapterStatus` gains required `counters` (auth failures, unknown paths, underruns, protocol mismatches, send failures by code, last failure).
- An OneBot 11 transport over reverse HTTP: the implementation pushes events to a loopback listener, replies call its HTTP API, an optional access token guards both directions, and mention is reported as `self`/`others`/`all` from the message array. Media is carried in but never sent in this version.
- A `reply` block chooses how a turn answers: `default` and `byScope` (`c2c`/`group`/`p2p`), plus ordered `rules` whose `when` matches source, author, transport and body, combined with AND, `not` and `any`. The first match wins. In `tool` mode a plain text answer is discarded with a warning and counted as `dropped`; a profile that can choose `tool` fails to load when the host has no tools service.
- Adapter kinds: `p2p` and `onebot` are built in, a third-party transport registers as `x-[a-z0-9-]+` within 32 characters and mounts through one adapter contract. A message's `source.kind` must match the adapter that carried it, and an unknown kind or a mismatch is refused before a session or a charge exists.
- An event of four parts — source, author, body and metadata — with three metadata layers, one of them unreadable by consumers, and separate `eventKey` and `contentHash` fields.
- Profile validation at load: unknown fields, wildcard listen addresses, an adapter without its own `instance`, a `channel` another adapter already uses, or one bot answered by adapters with different pipelines are refused with the offending field path.
- The p2p transport: wire protocol v1 at `POST /p2p/v1/message` with signed requests, per-peer secrets bound to an instance, `(instance, to, eventId)` deduplication with in-flight recovery, `413` for oversized bodies and `403` for misaddressed messages, on a listener that binds `127.0.0.1` by default and is checked before any socket opens.
- Adapters listed in the profile, each with its own peers and listener settings. Peer secrets are credential references, not inline values, and an empty list mounts the plugin without opening a listener.
- Per-adapter `policy`: deny by word or regular expression, allow named peers, cap the rounds one peer holds with `relayLimit` and `relayResetMs`, and `policy.budget` with a required `capacity` and an optional `hardLimit`.
- A `pipeline` in the profile, global and per bot, sets the nodes a turn runs — deny, allow, restrict scoring and judging, score, or pass — with `maxTurnMs` and `judgeTimeoutMs` bounding how long a turn may take and how long a judge may take inside it. A host may add one more layer for a session at run time.
- A p2p channel that runs end to end: an accepted message starts a turn with the host session controller, and the reply is sent back to the peer that sent it.
- `mentioned` on an event reports `self`, `others` and `all` separately, so an adapter says whether a message names the bot, someone else, or everyone; `policy.requireMention: true` refuses group messages that name neither the bot nor everyone, and is off by default.
- A media reference is `{ type, url }` with a non-empty `url`, and both fields take part in the content hash. An adapter that can only name a media item by a token of its own drops it and warns: core never sees a platform token.
- `decline` closes the conversation with a refusal the adapter sends (`RefuseInput`), and reports `declined: false` when a transport cannot send one.
- `send_text` addresses a message by `target` alone; a caller that still passes `scope` gets `unsupported_argument` rather than silence.
- Guidance and the tool-mode notice ride as bracketed blocks on their own lines: `[<kind>]` for the adapter's guidance, `[tool-mode]` for the mode notice. Guidance rides a conversation once; the mode block repeats only on a switch into tool mode.
- An adapter declares the capabilities it carries at mount time, beside the sampled ones in its status.

### Fixed

- A hand off that throws before returning a promise is reported like any other failure instead of answering 500: the event stays claimed, so a peer that resends gets a duplicate rather than a second turn, and a deterministic fault can no longer put one message in a resend loop.
- A reply carries its own `reply:<uuid>` id and names the message it answers in `inReplyTo`; the chain root travels as a signed `chainId`, so an event id no longer grows with every hop and a closed chain stays closed.
- A peer on the previous protocol is refused with `401` and the distinct code `protocol_mismatch`, which the transport also counts with the time it last happened.
- A profile whose adapters answer for one bot with different pipelines or rules is refused at load time, instead of silently dropping every message on one adapter.
- A signed request covers the whole envelope, not only the body: `eventId`, `chainId`, `to`, `sender`, `instance`, `body` and `sentAt` always, plus `status`, `reason`, `final`, `inReplyTo` and `inReplyToExcerpt` when present. Signatures are base64-encoded as the wire protocol specifies.
- Stale in-flight reservations are reclaimed after their TTL, so a crashed delivery no longer blocks the same `eventId`.
