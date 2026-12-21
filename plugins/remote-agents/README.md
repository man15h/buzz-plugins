# Remote agents plugin

A Buzz plugin, for the desktop app and the web app, that adds a **Remote** agent type: agents that run on
your own server instead of on your computer or a hosted provider. The server
makes and keeps each agent's key. Buzz never sees it.

With the plugin installed you can, from Buzz's Agents page:

- create a Remote agent, or take over one your server already runs;
- rename it and change its picture;
- read its instructions (read-only) and watch its turns on the Activity tab;
- delete it.

You need a server that implements the [Server API](#server-api) below.

## Install

In Buzz: **Settings → Plugins → Manage plugins → Add**, then **Add from Git**
with this repository's URL and `plugins/remote-agents` as the path. On the
review, enter your server's address in **Server address**: scheme and host,
plus the port if it has one, with no path and no trailing slash. The plugin
can reach only that address. Review the access it asks for and install it.

Then open **Agents → New agent → Harness → Remote** and choose **Enter server
token**. Buzz keeps the token: on desktop in the system keychain, on the web
in this browser's storage, where code in the page can read it. Buzz adds it to
every call to your server; the plugin never handles it. Entering a new token there needs no reinstall.

To change the server address, install the plugin again and enter the new one.
That also forgets the saved token.

On the web the plugin calls your server from the page, so the server must
answer CORS preflights for the web app's origin, allowing the
`authorization` and `content-type` headers.

### Updating

Choose **Update** for the plugin in Settings → Plugins. The server address and
token stay.

## Using it

- **New agent:** Agents → New agent → Harness → **Remote**. Leave **Existing
  agent** on "None". If your server needs the agent admitted to the community
  first, do that before Buzz finishes setting it up. Buzz retries until it
  succeeds.
- **An agent your server already runs:** pick it under **Existing agent**.
  Buzz signs a fresh owner attestation for it. The server may restart it once
  to pick that up.
- **Activity:** running turns come first, each as a card headed by its
  state, channel, the thread's first line and elapsed time, newest started on
  top; only the top one starts open, and the others fold to their latest
  step. Ended turns follow as one-line rows under day headings ("Today",
  "Yesterday", "Thu 17 Dec"), each heading counting that day's turns: a tick
  for Completed, Failed and Stopped by name, then the channel, the thread's
  first line and the time. A row opens in place, with the duration beside the
  time. "New session" marks where a session began, under its first turn.
  Twenty rows show at first; "Show older turns" adds twenty more. Inside a
  turn the request and plan come first, then the steps, newest first. Works
  best with the Agent Activity plugin on as well. It shows
  only turns that happened while Buzz was open on this device: the plugin
  saves each one in this browser's storage (IndexedDB) for 30 days, at most
  5,000 records, so they survive a reload. Saved turns are encrypted with a
  random key that is itself stored only encrypted (NIP-44) to your own Nostr
  key; your Nostr extension unlocks it once per page load, so it may ask
  then. A copy of the files, or the browser without your extension, reads
  nothing. Code running on the site while it is open can still read them, as
  it can the live feed. Only each record's id, agent and time, and your public
  key, are stored in clear. Each account signed in on the device has its own
  key. A browser without an extension that does NIP-44 saves nothing. On
  desktop, which has no extension, the key is one that no script can export,
  kept in the app's own storage. That is weaker than the browser's: anyone or
  any app that can read your user account's app data may be able to use the
  key. Removing an agent clears its saved turns.
- **Instructions:** the agent's instructions as formatted text (headings,
  lists with nested items, code, quotes and http(s) links, tables as plain
  preformatted text; nothing is read as HTML), with a
  Copy button. They are read-only: change them on the server.
- **Not available:** stopping a single turn, and editing instructions from
  Buzz.

Design sheets, in [`mockups/`](mockups/), each with today above the proposal:

![Activity: running cards, then ended turns as one-line rows under day headings, light and dark](mockups/activity.png)

![Instructions: the raw text today, and the formatted view with Copy, light and dark](mockups/instructions.png)

### Moving agents from another app

If the agents you take over were also managed by another app, such as an
older Buzz with a server backend, **stop editing them there once they're
moved.** A save from the other app can overwrite the agent's state on the
server.

Buzz refuses to take over an agent if your account already has an agent
record for it (kind 30177) from an older app: "The provider returned a key
that is already in use". Delete that old record first.

## Server API

JSON over HTTPS, with `Authorization: Bearer <token>` on every call. An error
is any non-2xx status with `{"error": "<message>"}`, which Buzz shows. Every
call may be retried, so each one must be safe to repeat. **No response may
contain a private key.**

| Call | Request | Response | Must |
|---|---|---|---|
| `GET /v1/agents` | | `[{pubkey, name}]` | List the agents that can be taken over |
| `POST /v1/agents` | `{name, community, picture?}` | `{pubkey}` | Make a new key on the server and keep the agent stopped. `community` is a `wss://` URL |
| `POST /v1/agents` | `{adopt: pubkey}` | `{pubkey}` | Return that existing agent's pubkey, or 404 if unknown |
| `POST /v1/agents/{pubkey}/activate` | `{auth, name, community}` | `{}` | `auth` is a NIP-OA tag, `["auth", ownerPubkey, "", signature]`. Accept it only for your configured owner, attach it to what the agent signs, publish its profile, and start it |
| `PUT /v1/agents/{pubkey}/profile` | `{name, picture?}` | `{}` | Publish the agent's kind 0, signed with its key |
| `GET /v1/agents/{pubkey}/instructions` | | `{instructions}` | Return its system prompt |
| `DELETE /v1/agents/{pubkey}` | | `{}` | Stop it. An unknown agent counts as removed. Keeping the key archived rather than deleting it is recommended |

`pubkey` is 64 lowercase hex characters. `picture` is an HTTPS image URL.

### Token scope

The token is saved on every device the owner installs the plugin on, so give it the least
reach: no route that returns a key, edits a prompt, or starts an agent for
anyone other than the configured owner.

## Files

- `plugin.js`: the plugin. Plain JavaScript, no build step.
- `manifest.json`: the plugin manifest. It asks for the server address at
  install and declares the token's slot.
- `LICENSE-Apache-2.0`: the licence of the Activity transcript code, which is
  ported from buzz-app (the note at the top of `plugin.js` names the source).
