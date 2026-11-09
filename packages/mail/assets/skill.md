### mail transport

| Field | Default | Meaning |
| --- | --- | --- |
| `imap.host` / `imap.port` / `imap.user` / `imap.password` | required | the mailbox the link reads; `password` is a credential reference |
| `imap.secure` | `true` | TLS to the mailbox; `false` reads plaintext |
| `imap.mailbox` | `INBOX` | folder to poll |
| `imap.pollMs` | `30000` | how often the folder is read |
| `smtp.host` / `smtp.port` / `smtp.user` / `smtp.password` | required | where an answer is sent; `password` is a credential reference |
| `smtp.secure` | `true` | `true`, `false` or `starttls` |
| `from` | required | the address answers are sent from |
| `signature` | off | text appended after the answer |
| `listUnsubscribe` | off | `List-Unsubscribe` value on an answer |
| `bots` | `[]` | senders counted as bot speech |
| `lists` | `[]` | addresses that count as lists when the headers do not name one |
| `maxAttachmentBytes` | `10485760` | largest attachment recorded; larger ones are dropped with a warning |

A thread is a room keyed by its root: `mail:<thread-root>`; the root is the first `References` entry, else `In-Reply-To`, else the message's own `Message-ID`. An answer carries `In-Reply-To` and the whole `References` chain; a list message answers the list, a direct message answers its sender. HTML is read as text with scripts, styles and images dropped; an attachment is not passed to the model, only its name, type and size are recorded. The IMAP and SMTP links run through `imapflow` and `nodemailer`; the fields do not depend on them.

`@dsbot-channel/mail` supplies this transport: mount it after `@dsbot-channel/core`, then write these fields under `transport` in this plugin's own `config`, beside `channel` and `botName`; `kind` is not written. Each entry is one instance, so the same package mounts twice with two different `channel` values. Without `@dsbot-channel/core` the plugin stays pending on `dsbot-channel.registry`.

