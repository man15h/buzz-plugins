# Pinned Threads

Keep threads and channels one click away. Right-click a thread tab and
choose **Pin thread**. The thread then shows as a chip in the title bar,
between Search and your community and account pictures, on every page.
Click a chip to open its thread, even when it's in another channel or the
sidebar is collapsed.

To pin a whole channel, open the **…** or right-click menu on any message in
it and choose **Pin channel**. The channel shows as a chip on the other side
of Search, between Forward and Search, with `#` (or a lock for a private
channel) in place of the thread icon, and a click opens the channel. A
channel with no messages yet can't be pinned, because Buzz has no plugin item
in a channel's sidebar menu. DMs and Solo chats don't offer Pin channel.

- Each side's chips sit in a tray led by a pin icon. A chip stays bare until
  you point at it.
- An unread chip has a bold title and a dot. Three dots mean an agent is
  working in the thread, or anywhere in a pinned channel.
- Right-click a chip (or press Shift+F10) to **Rename** it in place (Enter
  saves, Esc cancels, an empty name goes back to the thread's title), pick a
  **Color** for its icon (None plus 8 colours), or **Unpin** it.
- A chip is at most 7.75rem wide; a longer name ends in "…". Each side
  leaves Search at least 10rem of its half of the bar, and pins that don't
  fit go behind a **+N** button that lists the rest of that side.
- With nothing pinned on a side, its tray is hidden. A thread that's already
  pinned shows **Unpin thread** in its tab menu instead, and a pinned
  channel's messages show **Unpin channel**.
- New pins go at the end of their side. Renaming a channel chip changes the
  chip only, not the channel.

Pins are kept in this Mac's local storage for each community and account.
Only the current community's pins are shown.

## Requirements

The layout above needs a Buzz with two plugin extension points:
`titleBarStart` on panels (`panels.titleBarStartControls`), for the channel
tray, and `conversation.registerThreadTabAction`, for Pin thread.

On a Buzz without them, the plugin uses places every Buzz has:

- Without `titleBarStart`, channel and thread chips share one tray right of
  Search. Marks, the right-click menu and +N work the same.
- Without the thread tab menu item, **Pin thread** is in a message's **…**
  and right-click menus. It pins the thread the message is in, or the thread
  it starts. A pinned thread's messages show **Unpin thread** there instead.

Pins are the same either way, so they stay put when Buzz gains the slot.

## Install

**[Install in Buzz](https://man15h.github.io/buzz-plugins/install.html?path=plugins/pinned-threads)**. Buzz opens **Settings → Plugins → Add**
with this folder picked from Git.

If the link doesn't open Buzz, run the install link yourself:

```sh
open 'buzz://plugin-install?repository=man15h%2Fbuzz-plugins&path=plugins%2Fpinned-threads'
```

It asks for no access. Or install from a clone: **Settings → Plugins → Manage
plugins → Add**, then **Browse** under Add from folder, and pick the clone's
`plugins/pinned-threads/` folder.

## Mockups

Design sheets, in [`mockups/`](mockups/).

![Pins in the title bar: channel and thread trays beside Search, +N at 1024 px, chip states in dark and light, and the bar with no pins](mockups/title-bar-pins.png)

The four sheets below are the earlier layout, with pins on a row below the
title bar.

![Unread marks, the pinned-tab row, overflow and the right-click menu, light and dark](mockups/pinned-threads-1.png)

![Rename, Pin thread and Unpin thread in the thread tab menu, and the hidden row with no pins](mockups/pinned-threads-2.png)

![Channel tabs beside thread tabs in the title bar, and Pin channel in a message's menu, light and dark](mockups/pinned-channels-1.png)

![A newly pinned channel, Unpin channel in a message's menu, and a channel tab's right-click menu](mockups/pinned-channels-2.png)
