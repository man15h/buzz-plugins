# buzz-plugins

Buzz desktop plugins, one folder each under `plugins/`.

| Plugin | What it does |
|---|---|
| [`plugins/remote-agents/`](plugins/remote-agents/README.md) | A **Remote** agent type: create, rename and remove agents that run on your own server, which keeps their keys |
| [`plugins/plane/`](plugins/plane/README.md) | A self-hosted Plane workspace: a board page in the left dock, and card link previews whose state you can move |
| [`plugins/github-ci/`](plugins/github-ci/README.md) | A **CI** tab for a channel's linked GitHub repo: open pull requests with their checks, and the runs each merge starts |
| [`plugins/voice-input/`](plugins/voice-input/README.md) | A **Dictate** button in the composer: whisper.cpp turns your speech into text on your Mac, in a sandbox with no network |
| [`plugins/pinned-threads/`](plugins/pinned-threads/README.md) | Pin threads and channels as chips in the title bar, beside Search, with their unread and agent-working marks |
| [`plugins/pixel-office/`](plugins/pixel-office/README.md) | Your agents in a pixel-art office in the left dock: who is working on which thread right now, and a day strip of where their time went |
| [`plugins/pii-redact/`](plugins/pii-redact/README.md) | Finds emails, phones, keys, IPs, names and places in a draft, on your Mac with no network. Engine only for now |

Where a plugin's `manifest.json` names placeholder origins (`*.example.com`), put in
your own before installing from a folder, or install from a server that
serves the plugin with its origin stamped in.

`plugins/github-ci/`, `plugins/voice-input/`, `plugins/pinned-threads/` and
`plugins/pixel-office/` have no placeholder origins, so they also install in
one click:

- [Install github-ci in Buzz](https://man15h.github.io/buzz-plugins/install.html?path=plugins/github-ci)
- [Install voice-input in Buzz](https://man15h.github.io/buzz-plugins/install.html?path=plugins/voice-input)
- [Install pinned-threads in Buzz](https://man15h.github.io/buzz-plugins/install.html?path=plugins/pinned-threads)
- [Install pixel-office in Buzz](https://man15h.github.io/buzz-plugins/install.html?path=plugins/pixel-office)

Each plugin's Install section has the paste command too, for when the link
doesn't open Buzz.
