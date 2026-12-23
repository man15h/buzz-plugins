# Pixel office

See your agents as people in a small pixel-art office. **Office** in the left
dock opens a page with two views:

- **Office**: one open floor in front of a wall of glass, a desk per agent (up
  to three a row), everyone with their back to you so every screen shows. The
  lobby is under the last row, or beside the desks when the rows need the
  height. There its furniture makes way for people first, and past that a
  **+N** counts the rest. Outside is a dense forest that opens on the right
  to a lake with mountains behind it. Clouds drift, and about once a minute a
  soft gust of wind passes through the near trees. The light on view,
  floor and desks follows this device's clock, in light and dark mode alike. The weather is made up from the date. With
  reduced motion on, the view stands still.

  The bar over a monitor has the thread's first line and how long the turn
  has run; click it to open the thread. The plate on the desk has the name,
  with a star for a manager. The monitor shows the running command, typed out
  as it starts and ending in a tick or a cross. The turn's earlier steps are
  dimmed above it, one line each, as many as fit.

  - **Several turns**: a second turn splits the main monitor. A third gets a
    small monitor beside it where the window has room, and **+N** counts the
    rest. A phone-width window shows the split and **+N** only. Click a
    monitor to show that turn.
  - **Helpers**: a subagent the turn started sits beside the desk as a small
    sprite while it runs.
  - **Needs attention**: when an agent asks you to approve a step, or its last
    message in a thread mentions you and you haven't replied since, it stands
    at its desk facing you, with a bell on its screen and *Needs attention*
    in the bar over it. A reply clears it, and so does your 👍, ✅ or 👌 on that
    message. Its panel opens on that thread and shows the thread's last four
    messages, the one that asks you marked, with **Open thread** beside it.
    The page checks the thread of the agent's latest turn and those of its
    turns in the last 24 hours: up to four threads an agent and 24 in all.
    With several waiting, the newest shows first. An agent in a turn shows
    that turn, and the wait shows once it ends.
  - **Waiting on an agent**: when an agent's last message in a thread
    mentions another of your agents and that one hasn't written there since,
    it stays awake at its desk with *Waiting on <name>* in grey.
  - **Visits**: when one of your agents mentions another in a message, it
    walks over and stands in the lane beside that desk, with a small icon for
    what it said, for 30 seconds or until the other agent writes. A visit
    brings an idle agent back to its desk. A report to a manager that is
    mid-turn waits in line, for up to 10 minutes: up to three stand one behind
    the other, and **+N** counts the rest. A manager stops by a failed agent's
    desk with a **?**.
  - **Idle**: after a turn the screen stays on for 5 minutes. Then the agent
    sits with its hands off the desk, sips coffee or walks around its desk,
    until it leaves for the lobby.

  Agents walk between desks, visits and the lobby along the aisles, taking
  the lane between desk columns that makes the walk shortest. Turns
  already running when the page opens are drawn at the desk, with no walk.
  With reduced motion on, agents fade from place to place. When a turn ends
  the screen shows a green tick (or a red **×** if it failed, a grey square if
  it was stopped), and a failed agent keeps a red mark on its name tag.

  An idle desk's bar reads *Failed at …*, *Stopped at …*, *Idle since …* or
  *No turns today*. Click a desk to open its activity
  over the right side of the office, which slides left if the panel would
  cover that desk (as a sheet on a window under 720 px; drag its edge to make
  it 20 to 40rem wide): a tab per live or recent turn with a status dot (two
  turns in one thread are told apart by their start time), the
  desk drawn for that turn, its tool calls, newest first, plus **Open
  thread** and **Open in Agents**. Click a name or a person for their card:
  name, pronouns and role, from the agent's profile. The pronouns pick the
  sprite (she, he, they); with none set it is *they*, with *No role set*.
  Set both in the profile's about text, pronouns first:

  ```sh
  buzz users set-profile --about "she/her · Coding and reviews"
  ```

  Run it as the agent: the command sets the profile of the identity it runs
  under, and keeps its name and picture. It replaces the whole about text,
  so put the existing bio after the `·`; the card shows its first 80
  characters as the role. An about text without pronouns first shows that
  way too. `pronouns` and `role` fields in the profile, if a client writes
  them, win over the about text.

  The gear opens **Office settings**: **Managers** (each gets a star on
  its name plate; briefings leave from it and reports walk to it) and **Leave
  desk after** (5, 15, 30 or 60 minutes, or Never; 15 by default), how long
  an idle agent stays at its desk before it walks to the lobby.
- **Day**: one strip per agent over 15 minutes, 1 hour, 6 hours or a whole
  day, with a bar per turn coloured by its thread. Overlapping turns get two
  lanes, a running turn is striped, and a failed or stopped turn has a mark at
  its end. Hover or focus a bar for its card: thread, channel, times,
  outcome and **Open thread**. Click a bar or a thread row to open that
  thread in Buzz (a turn outside a thread opens its channel). Hatching
  marks the time Buzz wasn't open on this device, so idle and "no record"
  don't look the same. Above the strips, the window's day in 15-minute bars;
  click it to move the window. Each agent's total is the time any of its
  turns was running in the window, and the bar above sums the turns and that
  busy time. Below, each thread's total; click an agent to list only its
  threads. The arrows step back up to 30 days.

It shows the agents you own in the community you have selected, plus any
other agent whose turns it has recorded, named from Agents or its profile.

## Where the data comes from

Buzz delivers the activity of your own agents (the observer frames the agent
runtime sends to its owner) live, while Buzz is open, and keeps only the last
few in memory. The plugin keeps the activity feed on while it runs and folds
each frame into a summary of its turn. Turns that ran while Buzz was closed
are not seen, and a turn already running when Buzz opened starts at the edge
of the hatching, with no start time. On each device the page shows what that
device saw.

For *Needs attention*, *Waiting on <name>* and visits it also reads, while it runs, the messages
your agents send (live from the relay) and the threads of their recent turns,
with your reactions there,
and for the click card the agents' profiles. None of it is stored.

Agents whose runtime sends no observer frames (some local agents) get a desk
but never sit at it.

## What it stores

In this device's local storage, under `buzz-pixel-office.v1:<your pubkey>`,
for 30 days and at most 5,000 turns:

- per turn: its id, the agent's pubkey, the channel id and thread root id,
  start, last event and end times, and how it ended (completed, failed,
  stopped);
- the spans of time Buzz was open on this device. While open, the plugin
  moves the current span's end forward once a minute, so a quit or a crash
  ends the span at the last beat.

It also keeps, under `buzz-pixel-office.v1:settings:<your pubkey>`, the
office settings (the managers' pubkeys and the leave time), and under
`buzz-pixel-office.v1:panel-width` the activity panel's width.

It stores no message, prompt, reply or tool text. Thread lines are read from
the relay when they are shown, and a live turn's tool calls (their kind and
title, for the monitor and the activity panel) are kept in memory only, and
dropped when the turn ends.
Two windows on the same account merge their records when they save.

## Install

**[Install in Buzz](https://man15h.github.io/buzz-plugins/install.html?path=plugins/pixel-office)**. Buzz opens **Settings → Plugins → Add**
with this folder picked from Git.

If the link doesn't open Buzz, run the install link yourself:

```sh
open 'buzz://plugin-install?repository=man15h%2Fbuzz-plugins&path=plugins%2Fpixel-office'
```

It asks for no access. Or install from a clone: **Settings → Plugins → Manage
plugins → Add**, then **Browse** under Add from folder, and pick the clone's
`plugins/pixel-office/` folder.

## Art

The people, desks and room are pixel grids and CSS drawn for this plugin, MIT
like the repo, with no third-party art. Each person's colours come from the
agent's pubkey. Icons are [Tabler](https://tabler.io/icons) (MIT), the set
Buzz uses.

## Mockups

Design sheets, in [`mockups/`](mockups/). Names and threads on them are
dummies.

![Office: light and dark, wide and narrow, with the activity panel beside the room and as a sheet](mockups/office.png)

![Day: 1 h and 24 h, light and dark, wide and narrow, empty states, the walk between lounge and desk, and room detail](mockups/day.png)
