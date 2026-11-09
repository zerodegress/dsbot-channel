### webhook transport

| Field | Default | Meaning |
| --- | --- | --- |
| `listen.host` / `listen.port` / `listen.path` | `127.0.0.1` / `8463` / `/github/webhook` | where the calls arrive |
| `secret` | required | credential reference: the HMAC-SHA256 key of the raw body |
| `token` | required | credential reference used to post a comment |
| `dialect` | `auto` | `github`, `forgejo`, or `auto` to read it from the request headers; a request naming the other dialect gets 400 |
| `api` | `https://api.github.com` | base URL of the comment api |
| `login` | required | the bot's own login, used for `@` mentions |
| `bots` | `[]` | logins counted as bot speech; their events are answered without a mention check unless `policy.groupBots` says otherwise |
| `repos` | `[]` | optional `owner/repo` allow list |

An issue comment, a review comment, or a pull request review that carries a body runs a turn and the answer is posted as a comment on the issue. The turn text starts with `[github]` or `[forgejo]`, the repository and number, the author with `(person)` or `(bot)`, `event/action` and a link, then the comment itself; the text a policy matches on is still the comment. Events that are not comments, such as `issues`, `pull_request`, `push`, `release` and CI runs, are `action` events with a one line summary; they start no turn unless `events.turn` names the class (`action.push`, `action.ci`, …). Every `action` text starts with the dialect the request was signed with, `[github]` or `[forgejo]`, ahead of that summary. A `workflow_run` names the workflow, its state, the branch, the pull request and a link; a `check_run`, a `check_suite` and a commit `status` name their own name or context, state, commit or branch, and link. A failed signature is a 401 and never reaches the gateway, and a request that verifies but names no event header is a 400; a repeated delivery runs once.

`@dsbot-channel/webhook` supplies this transport: mount it after `@dsbot-channel/core`, then write these fields under `transport` in this plugin's own `config`, beside `channel` and `botName`; `kind` is not written. Each entry is one instance, so the same package mounts twice with two different `channel` values. Without `@dsbot-channel/core` the plugin stays pending on `dsbot-channel.registry`.

