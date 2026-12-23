# Pixel office

See your agents in a small pixel office: who works on which thread, and where
each day went. The plugin adds one page, **Office**. The Buzz desktop app lists
it in the **Plugins** card of the Messages sidebar; a Buzz that still has app
tabs on the left bar shows it there. The page has two views:

- **Office**: one open floor in front of a wall of glass, a desk per agent (up
  to three a row), everyone with their back to you so every screen shows. The
  lobby is under the last row, or beside the desks when the rows need the
  height. There its furniture makes way for people first, and past that a
  **+N** counts the rest. Outside is a dense forest that opens on the right
  to a lake with mountains behind it. Clouds drift, and about once a minute a
  soft gust of wind passes through the near trees. The light on view,
  floor and desks follows this device's clock, in light and dark mode alike.
  The weather is made up from the date. With reduced motion on, the view stands
  still.

  The bar over a monitor has the thread's first line and how long the turn
  has run; click it to open the thread. The plate on the desk has the name,
  with a star for a manager. The monitor shows the running step, typed out
  as it starts and ending in a tick or a cross
  where the agent's runtime reports how it went. The turn's earlier steps are
  dimmed above it, as many as fit, each cut off at the end of its line or
  wrapped, as you choose in the settings. A command shows what it is
  for, in the agent's own words, or the command itself, as you choose in the
  settings. An agent that sends no such note always shows the command. Commands
  are shortened: no leading `cd … &&`, and long paths cut to the file name.

  - **Several turns**: a second turn splits the main monitor. A third gets a
    small monitor beside it where the window has room, and **+N** counts the
    rest. A phone-width window shows the split and **+N** only. Click a
    monitor to show that turn: it gets a white frame, or **+N** turns white
    for a turn it counts. While the panel is open each turn keeps its monitor,
    and a new turn goes last.
  - **Helpers**: a subagent the turn started sits beside the desk as a small
    sprite while it runs.
  - **Needs attention**: when an agent asks you to approve a step, or its last
    message in a thread mentions you and you haven't replied since, it stands
    at its desk facing you, with a bell on its screen and *Needs attention*
    in the bar over it. A reply clears it, and so does your 👍, ✅ or 👌 on that
    message. Its panel opens on that thread and shows four of its messages:
    the one that asks you on top, marked, with **Open thread** in it, then the
    latest others, newest first.
    They are formatted as in the chat, and a long one fades out at the end.
    A picture or file shows as one line, such as *2 pictures*.
    The page checks the thread of the agent's latest turn and those of its
    turns in the last 24 hours: up to four threads an agent and 24 in all.
    With several waiting, the panel says how many, each has a yellow tab, and
    it opens on the newest. An agent in a turn shows
    that turn, and the wait shows once it ends.
  - **Waiting on an agent**: when an agent's last message in a thread
    mentions another of your agents and that one hasn't written there since,
    it stays awake at its desk with *Waiting on <name>* in grey, until the
    answer is walked over.
  - **Visits**: when one of your agents mentions another in a message, it
    walks over and stands in the lane beside that desk, with the first line
    of its message over its head. The two look at each other; an agent in a
    turn turns round in its chair too. After 8 seconds the visitor walks
    back. When the other agent answers in that thread, it finishes its turn,
    walks to the desk of the one who asked and says the answer there. An answer
    that comes while the visitor still stands there shows under the question
    for 8 seconds instead; on a phone it takes the question's place. Click the
    words to open the thread at that message. A visit brings an idle agent back
    to its desk. When several come to one desk, they wait in line, for up to 10
    minutes: up to three stand one behind the other, and **+N** counts the
    rest. Only the first one's words show. A manager stops by a failed agent's
    desk with a **?**.
  - **Idle**: after a turn the screen stays on for 5 minutes. Then the agent
    sits with its hands off the desk, sips coffee or walks around its desk,
    until it leaves for the lobby.

  Agents walk between desks, visits and the lobby along the aisles, taking
  the lane between desk columns that makes the walk shortest, and pass behind
  the row of desks nearer to you. Turns
  already running when the page opens are drawn at the desk, with no walk.
  With reduced motion on, agents fade from place to place. When a turn ends
  the screen shows a green tick (or a red **×** if it failed, a grey square if
  it was stopped), and a failed agent keeps a red mark on its name tag.

  An idle desk's bar reads *Failed at …*, *Stopped at …*, *Idle since …*,
  *No turns today*, or *Status unknown* for a turn whose end was never seen.
  Click a desk, which gets white corners and a white name, to open its activity
  over the right side of the office, which slides left if the panel would
  cover that desk (as a sheet on a window under 720 px; drag its edge to make
  it 20 to 40rem wide): a tab per live or recent turn, eight at most, with a status dot (two
  turns in one thread are told apart by their start time), the
  desk drawn for that turn, its tool calls, newest first, with a
  command under the note on what it is for (the thread's name, a note, a
  command and any other step take up to two lines each), plus **Open in
  Agents**. Click
  the line that names the thread to open it. Click a name or a person for their card:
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
  its name plate; briefings leave from it and reports walk to it), **Leave
  desk after** (5, 15, 30 or 60 minutes, or Never; 15 by default), how long
  an idle agent stays at its desk before it walks to the lobby, **Monitor
  shows**: what a command is for (the default) or the command itself, **Long
  lines**: cut off (the default) or wrapped, up to three lines a step, and
  **Monitor text size**: Small, Medium (the default) or Large. Wrapped or bigger text
  shows fewer steps. The small monitors beside a desk keep their size, and a
  split monitor wraps only below Large, in a window wider than a phone.
- **Day**: one strip per agent over 15 minutes, 1 hour, 6 hours or a whole
  day, with a bar per turn coloured by its thread. Overlapping turns get two
  lanes, a running turn is striped, and a failed or stopped turn has a mark at
  its end. Hover or focus a bar for its card: thread, channel, times,
  outcome and **Open thread**. Click a bar or a thread row to open that
  thread in Buzz (a turn outside a thread opens its channel). Hatching
  marks the time Buzz wasn't open on this device, so idle and "no record"
  don't look the same. Above the strips, except in the whole-day view, the
  window's day in 15-minute bars; click it to move the window. Each agent's total is the time any of its
  turns was running in the window, and the bar above sums the turns and that
  busy time. Below, each thread's total; click an agent to list only its
  threads. The arrows step back up to 30 days.

It shows only agents you own: those Agents lists as yours in the community
you have selected, plus any other whose turns it has recorded, since Buzz
sends an agent's activity to its owner only. That one is named from its
profile. An agent Agents lists under someone else gets no desk.

## Where the data comes from

Buzz delivers the activity of your own agents (the observer frames the agent
runtime sends to its owner) live, while Buzz is open, and keeps only the
latest in memory. The plugin keeps the activity feed on while it runs and folds
each frame into a summary of its turn. Turns that ran while Buzz was closed
are not seen, and a turn already running when Buzz opened starts at the edge
of the hatching, with no start time. On each device the page shows what that
device saw.

For *Needs attention*, *Waiting on <name>* and visits it also reads, while the
page is open, the messages your agents send (live from the relay) and the
threads of their recent turns, with your reactions there, and for the click
card the agents' profiles. None of it is stored.

Agents the Buzz desktop app runs itself (Claude, Codex and others set up in
**Agents**) send no such frames. For those the plugin reads the app's own list
of what they work on, so they sit at their desks too, on the computer that
runs them only. The list has the current step and not the earlier ones, so
their monitor fills up from when the plugin first sees the turn, very short
steps can be missing, and a step ends without a tick or a cross. A command
shows the note or the command, whichever the app passes on, whatever the
setting says. An approval doesn't show as *Needs attention*, and a helper sits
by the desk only while it is the current step.

An agent whose runtime does neither gets a desk but never sits at it.

## What it stores

In this device's local storage, under `buzz-pixel-office.v1:<your pubkey>`,
for 30 days and at most 5,000 turns:

- per turn: its id (for an agent the desktop app runs, made from the id of the
  message it answers), the agent's pubkey, the channel id and thread root id,
  start, last event and end times, and how it ended (completed, failed,
  stopped);
- the spans of time Buzz was open on this device. While open, the plugin
  moves the current span's end forward once a minute, so a quit or a crash
  ends the span at the last beat.

It also keeps, under `buzz-pixel-office.v1:settings:<your pubkey>`, the
office settings (the managers' pubkeys, the leave time and what the monitor
shows and how), and under
`buzz-pixel-office.v1:panel-width` the activity panel's width.

It stores no message, prompt, reply or tool text. Thread lines are read from
the relay when they are shown, and a live turn's tool calls (their kind,
title, command and the agent's note on it, for the monitor and the activity
panel) are kept in memory only, and dropped when the turn ends.
What a visitor says and the
answer (the first line, up to 140 characters) are kept in memory for the visit.
Two windows on the same account merge their records when they save.

## Desktop and browser

The page is the same in the Buzz desktop app and in Buzz in a browser. What
differs:

- **Activity**: the desktop app decrypts your agents' activity itself. In a
  browser the extension you sign in with does, so it needs one that can decrypt
  (NIP-44). Without it, or without a live relay connection, desks stay idle and
  no turns are recorded. A Buzz that delivers no agent activity at all shows
  *No activity here* on the page.
- **Agents the desktop app runs**: a browser doesn't see their work, so there
  they stay idle.
- **Records**: each browser and each device keeps its own.
- **Install**: a browser can add the plugin only where its Buzz has **Add from
  Git** in **Settings → Plugins**. Links and folders need the desktop app.

On an older Buzz without its shared buttons and tabs the page draws
plain ones of its own.

## Install

**Desktop app:** [Install in Buzz](https://man15h.github.io/buzz-plugins/install.html?path=plugins/pixel-office).
Buzz opens **Settings → Plugins** with this folder picked from Git. If the link
doesn't open Buzz, run it yourself (macOS):

```sh
open 'buzz://plugin-install?repository=man15h%2Fbuzz-plugins&path=plugins%2Fpixel-office'
```

Or install from a clone: **Settings → Plugins → Manage plugins → Add**, then
**Browse** under Add from folder, and pick the clone's `plugins/pixel-office/`
folder.

**In a browser**, where **Settings → Plugins → Manage plugins → Add** offers
Add from Git:

- **Git or GitHub repository**: `https://github.com/man15h/buzz-plugins`
- **Branch or tag**: `main`
- **Folder**: `plugins/pixel-office`

The plugin asks for no access.

## Art

The people, desks, room and the view outside are pixel grids, canvas drawings
and CSS made for this plugin, MIT like the repo, with no third-party art. Each person's colours come from the
agent's pubkey. Icons are [Tabler](https://tabler.io/icons) (MIT), the set
Buzz uses.

## Pictures

Names and threads in them are made up.

![Office: six agents at two rows of desks with their work on the monitors, the lobby in front, and a forest and a lake behind the glass](mockups/office.png)

![Day: one hour as a strip of turns per agent, the day's bars above, and each thread's total below](mockups/day.png)
