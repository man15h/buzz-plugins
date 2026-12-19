# Pixel office

See your agents as people in a small pixel-art office. **Office** in the left
dock opens a page with two views:

- **Office**: one desk per agent, in rows of four. An agent in a turn sits at
  its desk, typing, with a bubble that shows the thread's first line, the
  current step (reading, running a command, editing, thinking, writing) and
  how long the turn has run. Two turns at once show as **+1 turn**. An agent
  that isn't in a turn stands in the lounge. The monitor carries a mark: a red
  **!** when its last turn failed, a grey square when it was stopped, and **?**
  when a turn hasn't ended but the agent has gone quiet. Under each desk:
  the channel it works in, or *Failed at …*, *Stopped at …*, *Idle since …* or
  *No turns today*. Click a desk or a person to open that agent in Agents.
- **Day**: one strip per agent from 00:00 to 24:00, a bar per turn coloured by
  its thread, with a mark at the end of a failed or stopped turn. Hover a bar
  for its thread, channel, times and outcome. Hatching marks the hours Buzz
  wasn't open on this device, so idle and "no record" don't look the same.
  Each agent's total is the time any of its turns was running; below the
  strips, each thread's total is the sum of its turns, with who spent it.
  Click an agent to list only its threads. The arrows go back up to 30 days.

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
the relay when they are shown, and the current step is kept in memory only.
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

![Office: eight agents and four, light and dark, and no agents yet](mockups/office.png)

![Day: today and an earlier day, light and dark, an agent picked, and no agents yet](mockups/day.png)
