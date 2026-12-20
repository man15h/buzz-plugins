# Pixel office

See your agents as people in a small pixel-art office. **Office** in the left
dock opens a page with two views:

- **Office**: one desk per agent, up to three a row. An agent in a turn sits at its desk,
  typing while a tool call is open, with a bubble that shows the thread's
  first line, the current step (Read, Edit, Run, Search, Fetch, Thinking,
  Writing) and how long the turn has run. Its monitor lists the turn's last
  few tool calls, newest at the bottom. Two turns at once show as
  **+1 turn**, and the bubble and monitor follow the turn with the newest
  tool call. An agent that isn't in a turn stands in the lounge, with a mug
  once it has been idle for 10 minutes.

  When a turn starts, the agent walks from the lounge to its desk along the
  aisle, and the monitor wakes. When its turns end, the screen shows a green
  tick (or a red **!** if it failed, a grey square if it was stopped) and the
  agent walks back; a failed agent keeps a red **!** on its name tag. Turns
  already running when the page opens are drawn at the desk, with no walk.
  With reduced motion on, agents fade between the lounge and the desk.

  Under each desk: the channel it works in, or *Failed at …*,
  *Stopped at …*, *Idle since …* or *No turns today*. Click a desk to open its
  activity beside the office (as a sheet on a narrow window): each live turn
  with its tool calls, newest first, plus **Open thread** and
  **Open in Agents**. Click a person in the lounge to open that agent.
- **Day**: one strip per agent over 15 minutes, 1 hour, 6 hours or a whole
  day, with a bar per turn coloured by its thread. Overlapping turns get two
  lanes, a running turn is striped, and a failed or stopped turn has a mark at
  its end. Hover a bar for its thread, channel, times and outcome. Hatching
  marks the time Buzz wasn't open on this device, so idle and "no record"
  don't look the same. Above the strips, the window's day in 15-minute bars;
  click it to move the window. Each agent's total is the time any of its
  turns was running in the window, and the bar above sums the turns and that
  busy time. Below, each thread's total; click an agent to list only its
  threads. The arrows step back up to 30 days.

It shows the agents you own in the community you have selected, plus any
other agent whose turns it has recorded.

## Where the data comes from

Buzz delivers the activity of your own agents (the observer frames the agent
runtime sends to its owner) live, while Buzz is open, and keeps only the last
few in memory. The plugin keeps the activity feed on while it runs and folds
each frame into a summary of its turn. Turns that ran while Buzz was closed
are not seen, and a turn already running when Buzz opened starts at the edge
of the hatching, with no start time. On each device the page shows what that
device saw.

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
