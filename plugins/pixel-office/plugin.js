// Pixel office: a dock page that shows your agents as people in a small
// pixel-art office. Office is right now: who is in a turn, on which thread,
// doing what step. Day is where each agent's time went, per thread.
//
// Everything comes from the owner-only agent activity feed Buzz delivers
// while it is open (the same observer frames the Remote agents Activity tab
// reads). The feed is live only, so this plugin keeps a small summary of each
// turn and the spans of time Buzz was open on this device, in this device's
// local storage, for 30 days. It keeps no message, prompt or tool text: thread
// lines are read from the relay when shown, and the current step lives in
// memory only (README.md, "What it stores").

export const inject = ["agents", "navigation", "pages", "react", "relay"];

const STORE_PREFIX = "buzz-pixel-office.v1:";
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const TURN_LIMIT = 5000;
// The open span's end moves forward on this beat; a quit or crash leaves the
// span ending at the last beat.
const BEAT_MS = 60_000;
// A span that ended this recently is the same opening (a reload, a reconnect).
const JOIN_MS = 2 * BEAT_MS;
const SAVE_DELAY_MS = 3000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DESKS_PER_ROW = 4;

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const relay = ctx.relay;

  // Keep the activity feed on while the plugin runs (leases are counted, so
  // Buzz's own Activity and other plugins hold theirs too), fold every record
  // it delivers into this viewer's ledger, and beat the open span.
  ctx.effect(() => {
    let session;
    let release;
    let unwatch;
    let beat;
    const bind = () => {
      const snapshot = relay.snapshot();
      const next = snapshot.status === "ready" ? snapshot.session : undefined;
      if (next === session) return;
      release?.();
      unwatch?.();
      clearInterval(beat);
      session = next;
      const activity = next?.agentActivity;
      const viewer = next?.viewer;
      if (!activity || typeof viewer !== "string" || !viewer) {
        release = unwatch = beat = undefined;
        return;
      }
      const book = ledger(viewer);
      book.open();
      beat = setInterval(() => book.open(), BEAT_MS);
      release = activity.activate();
      const read = () => book.ingest(activity.snapshot());
      unwatch = activity.subscribe(read);
      read();
    };
    const stop = relay.subscribe(bind);
    bind();
    const leave = () => session?.viewer && ledgers.get(session.viewer)?.flush();
    globalThis.addEventListener?.("pagehide", leave);
    return () => {
      stop();
      release?.();
      unwatch?.();
      clearInterval(beat);
      globalThis.removeEventListener?.("pagehide", leave);
      leave();
    };
  });

  // ---- Hooks -----------------------------------------------------------------

  function useSession() {
    return React.useSyncExternalStore(relay.subscribe, () => {
      const snapshot = relay.snapshot();
      return snapshot.status === "ready" ? snapshot.session : undefined;
    });
  }

  function useLedger(viewer) {
    const book = viewer ? ledger(viewer) : undefined;
    React.useSyncExternalStore(book?.subscribe ?? noSubscribe, book?.version ?? zero);
    return book;
  }

  const agentsEmpty = { agents: [] };
  const subscribeAgents = (listener) =>
    typeof ctx.agents?.subscribe === "function" ? ctx.agents.subscribe(listener) : () => {};
  const agentsSnapshot = () => (typeof ctx.agents?.snapshot === "function" ? ctx.agents.snapshot() : agentsEmpty);
  const useAgents = () => React.useSyncExternalStore(subscribeAgents, agentsSnapshot);

  function useChannels(session) {
    const queries = session?.channels;
    const list = React.useSyncExternalStore(queries?.subscribeList ?? noSubscribe, queries?.list ?? noChannels);
    return React.useMemo(() => new Map((list.channels ?? []).map((channel) => [channel.id, channel])), [list]);
  }

  // A clock that ticks every `every` ms while `on`.
  function useClock(on, every = 1000) {
    const [now, setNow] = React.useState(() => Date.now());
    React.useEffect(() => {
      if (!on) return;
      setNow(Date.now());
      const timer = setInterval(() => setNow(Date.now()), every);
      return () => clearInterval(timer);
    }, [on, every]);
    return on ? now : Date.now();
  }

  // The first line of a thread's root message, read through a short-lived
  // exact view and kept while the plugin runs.
  function useRootLine(session, channelId, rootId) {
    const key = `${channelId}:${rootId}`;
    const [text, setText] = React.useState(() => rootLines.get(key));
    React.useEffect(() => {
      if (!session?.thread || !channelId || !rootId) return setText(undefined);
      if (rootLines.has(key)) return setText(rootLines.get(key));
      setText(undefined);
      return readRootLine(session, channelId, rootId, setText);
    }, [session, channelId, rootId, key]);
    return text;
  }

  // ---- The page --------------------------------------------------------------

  function Office({ navigation }) {
    const session = useSession();
    const viewer = session?.viewer;
    const book = useLedger(viewer);
    const roster = useAgents();
    const channels = useChannels(session);
    const [view, setView] = React.useState("office");
    const people = React.useMemo(() => cast(roster, book, viewer), [roster, book, book?.version(), viewer]);
    const openAgent = (pubkey) =>
      void ctx.navigation.open({
        version: 1,
        kind: "page",
        pluginId: "buzz.agents",
        pageId: "agents",
        route: { version: 1, params: { agent: pubkey } },
      });
    let body;
    if (!session) body = h(Empty, { title: "Not connected", text: "The office opens once Buzz is connected." });
    else if (!session.agentActivity)
      body = h(Empty, { title: "No activity here", text: "This Buzz doesn't deliver agent activity, so there is nothing to show." });
    else if (!people.length)
      body = h(Empty, {
        title: "No agents yet",
        text: "Add one from Agents. Each agent gets a desk here and shows up when it works.",
      });
    else if (view === "office")
      body = h(OfficeView, { session, book, people, channels, openAgent });
    else body = h(DayView, { session, book, people, channels });
    return h(
      "div",
      { className: "po-page" },
      h("style", null, CSS),
      h(
        "div",
        { "data-buzz-ui": "", className: "buzz-content-header" },
        h(
          "div",
          { className: "buzz-content-header-copy" },
          h("h2", { className: "buzz-content-header-title po-title" }, icon("building", 20), "Office"),
        ),
        h(
          "div",
          { className: "buzz-content-header-actions po-switch", role: "tablist", "aria-label": "View" },
          ["office", "day"].map((id) =>
            h(
              "button",
              {
                key: id,
                type: "button",
                role: "tab",
                "aria-selected": view === id,
                className: "po-tab text-body-sm",
                "data-selected": view === id ? "" : undefined,
                onClick: () => setView(id),
              },
              id === "office" ? "Office" : "Day",
            ),
          ),
        ),
      ),
      body,
      h(
        "p",
        { className: "po-foot text-caption text-subtle" },
        icon("info-circle", 14),
        view === "office"
          ? "Live from this device while Buzz is open. Click a desk or a person to open that agent."
          : "Turns are recorded on this device while Buzz is open, and kept for 30 days.",
      ),
    );
  }

  function Empty({ title, text }) {
    return h(
      "div",
      { className: "po-empty" },
      h("p", { className: "text-body" }, title),
      h("p", { className: "text-body-sm text-subtle" }, text),
    );
  }

  // ---- Office ----------------------------------------------------------------

  function OfficeView({ session, people, channels, openAgent }) {
    const anyLive = people.some((person) => person.live.length);
    const now = useClock(anyLive);
    const today = startOfDay(now);
    const idle = people.filter((person) => !person.live.length);
    const rows = [];
    for (let index = 0; index < people.length; index += DESKS_PER_ROW)
      rows.push(people.slice(index, index + DESKS_PER_ROW));
    return h(
      "div",
      { className: "po-office" },
      h(
        "div",
        { className: "po-floor" },
        h("div", { className: "po-wall", "aria-hidden": true }, h("span", { className: "po-window" }), h("span", { className: "po-window" }), h("span", { className: "po-window" })),
        rows.map((row, index) =>
          h(
            "div",
            { key: index, className: "po-row" },
            row.map((person) =>
              h(Desk, { key: person.pubkey, person, session, channels, now, today, onOpen: () => openAgent(person.pubkey) }),
            ),
          ),
        ),
      ),
      h(
        "div",
        { className: "po-lounge", "aria-label": "Lounge" },
        h("p", { className: "po-loungeTitle text-caption" }, "Lounge"),
        h(
          "div",
          { className: "po-loungePeople" },
          idle.map((person) =>
            h(
              "button",
              {
                key: person.pubkey,
                type: "button",
                className: "po-standing",
                onClick: () => openAgent(person.pubkey),
                title: `${person.name}: ${restingLine(person, today)}`,
              },
              h("span", { className: "po-tag text-caption" }, markIcon(person.mark), person.name),
              h(Sprite, { seed: person.pubkey }),
            ),
          ),
          !idle.length && h("p", { className: "text-caption text-subtle" }, "Everyone is at their desk."),
        ),
      ),
    );
  }

  function Desk({ person, session, channels, now, today, onOpen }) {
    const turn = person.live[0];
    const more = person.live.length - 1;
    const step = turn && ledgerOf(session)?.step(turn.agent, turn.id);
    const line = useRootLine(session, turn?.channelId, turn?.root);
    const where = [...new Set(person.live.map((live) => channelName(channels, live.channelId)).filter(Boolean))];
    const mark = turn ? (turn.state === "unknown" ? "unknown" : undefined) : person.mark;
    const status = turn
      ? where.join(", ")
      : restingLine(person, today);
    return h(
      "button",
      {
        type: "button",
        className: "po-desk",
        "data-working": turn ? "" : undefined,
        onClick: onOpen,
        "aria-label": `${person.name}: ${turn ? `working on ${line || "a turn"}` : status}`,
      },
      h(
        "span",
        { className: "po-bubbleSlot" },
        turn &&
          h(
            "span",
            { className: "po-bubble text-caption" },
            h("span", { className: "po-bubbleLine" }, line || (turn.root ? "…" : "A turn outside a thread")),
            h(
              "span",
              { className: "po-bubbleStep" },
              icon(stepIcon(step), 12),
              h("span", { className: "po-ellipsis" }, stepText(step, turn)),
              h("span", { className: "po-elapsed" }, clock(now - turn.start)),
            ),
            more > 0 && h("span", { className: "po-more text-subtle" }, `+${more} turn${more === 1 ? "" : "s"}`),
          ),
      ),
      h(
        "span",
        { className: "po-station", "aria-hidden": true },
        h("span", { className: "po-monitor", "data-mark": mark, "data-on": turn && mark !== "unknown" ? "" : undefined }, mark && MARKS[mark]),
        h("span", { className: "po-table" }),
        turn && h("span", { className: "po-seated" }, h(Sprite, { seed: person.pubkey })),
      ),
      h("span", { className: "po-name text-body-sm" }, person.name),
      h("span", { className: "po-status text-caption text-subtle", "data-mark": turn ? undefined : person.mark }, status),
    );
  }

  // The ledger of a session's viewer, for the step lookup.
  const ledgerOf = (session) => (session?.viewer ? ledger(session.viewer) : undefined);

  // ---- Day -------------------------------------------------------------------

  function DayView({ session, book, people, channels }) {
    const [day, setDay] = React.useState(() => startOfDay(Date.now()));
    const [picked, setPicked] = React.useState();
    const now = useClock(true, 30_000);
    const today = startOfDay(now);
    const from = day;
    const to = day + DAY_MS;
    const oldest = startOfDay(now - KEEP_MS + DAY_MS);
    const spans = book.spans(from, to, now);
    const rows = people.map((person) => {
      const turns = person.turns
        .map((turn) => ({ ...turn, end: turnEnd(turn, now) }))
        .filter((turn) => turn.end > from && turn.start < to);
      return { person, turns, total: unionLength(turns, from, to) };
    });
    const threads = new Map();
    for (const { person, turns } of rows)
      for (const turn of turns) {
        const key = threadKey(turn);
        let thread = threads.get(key);
        if (!thread) {
          thread = { key, channelId: turn.channelId, root: turn.root, total: 0, count: 0, by: new Map() };
          threads.set(key, thread);
        }
        const length = clip(turn, from, to);
        thread.total += length;
        thread.count += 1;
        thread.by.set(person.name, (thread.by.get(person.name) ?? 0) + length);
      }
    const colours = threadColours([...threads.keys()]);
    const shown = [...threads.values()]
      .filter((thread) => !picked || rows.find((row) => row.person.pubkey === picked)?.turns.some((turn) => threadKey(turn) === thread.key))
      .sort((a, b) => b.total - a.total);
    const pickedRow = picked && rows.find((row) => row.person.pubkey === picked);
    const turnCount = rows.reduce((sum, row) => sum + row.turns.length, 0);
    const turnTime = rows.reduce((sum, row) => sum + row.total, 0);
    const label = day === today ? `Today, ${dayLabel(day)}` : dayLabel(day);
    const nowAt = now >= from && now < to ? (now - from) / DAY_MS : undefined;
    return h(
      "div",
      { className: "po-day" },
      h(
        "div",
        { className: "po-dayBar" },
        h(IconButton, { label: "Earlier day", disabled: day <= oldest, onClick: () => setDay(shiftDay(day, -1)) }, icon("chevron-left", 16)),
        h("span", { className: "text-body po-dayLabel" }, label),
        h(IconButton, { label: "Later day", disabled: day >= today, onClick: () => setDay(shiftDay(day, 1)) }, icon("chevron-right", 16)),
        h(
          "span",
          { className: "po-daySum text-body-sm text-subtle" },
          `${plural(people.length, "agent")} · ${plural(turnCount, "turn")} · ${span(turnTime)} in turns`,
        ),
      ),
      h(
        "div",
        { className: "po-strips" },
        rows.map(({ person, turns, total }) =>
          h(
            "div",
            {
              key: person.pubkey,
              className: "po-stripRow",
              "data-picked": picked === person.pubkey ? "" : undefined,
            },
            h(
              "button",
              {
                type: "button",
                className: "po-who",
                onClick: () => setPicked(picked === person.pubkey ? undefined : person.pubkey),
                "aria-pressed": picked === person.pubkey,
              },
              h(Sprite, { seed: person.pubkey, size: 2 }),
              h(
                "span",
                { className: "po-whoText" },
                h("span", { className: "text-body-sm po-ellipsis" }, person.name),
                h("span", { className: "text-caption text-subtle" }, turns.length ? plural(turns.length, "turn") : "No turns this day"),
              ),
            ),
            h(
              "div",
              { className: "po-strip" },
              closedSpans(spans, from, to, now).map(([start, end]) =>
                h("span", {
                  key: start,
                  className: "po-closed",
                  style: place(start, end, from),
                  title: `Buzz closed on this device ${time(start)}–${time(end)}: no record`,
                }),
              ),
              nowAt !== undefined && h("span", { className: "po-future", style: { left: pct(nowAt), right: 0 } }),
              turns.map((turn) =>
                h(StripTurn, {
                  key: turnKey(turn.agent, turn.id),
                  turn,
                  from,
                  to,
                  session,
                  channels,
                  colour: colours.get(threadKey(turn)),
                }),
              ),
              nowAt !== undefined && h("span", { className: "po-now", style: { left: pct(nowAt) } }),
            ),
            h("span", { className: "po-total text-body-sm" }, total ? span(total) : "—"),
          ),
        ),
        h(
          "div",
          { className: "po-hours text-caption text-subtle", "aria-hidden": true },
          [0, 3, 6, 9, 12, 15, 18, 21, 24].map((hour) =>
            h("span", { key: hour, style: { left: pct(hour / 24) } }, `${String(hour).padStart(2, "0")}:00`),
          ),
        ),
      ),
      h(
        "div",
        { className: "po-legend text-caption text-subtle" },
        h("span", null, h("i", { className: "po-key po-keyTurn" }), "A turn, coloured by thread"),
        h("span", null, h("i", { className: "po-key po-keyClosed" }), "Buzz closed on this device: no record"),
        h("span", null, h("i", { className: "po-key po-keyIdle" }), "Idle"),
        h("span", null, h("i", { className: "po-key po-keyMark" }), "Failed or stopped: a mark at the turn's end"),
      ),
      h(
        "section",
        { className: "po-threads" },
        h(
          "h3",
          { className: "text-body-sm po-threadsTitle" },
          pickedRow ? `${pickedRow.person.name}'s threads this day` : "Threads this day",
        ),
        !shown.length && h("p", { className: "text-body-sm text-subtle" }, "No turns this day."),
        shown.map((thread) =>
          h(ThreadRow, {
            key: thread.key,
            thread,
            session,
            channels,
            colour: colours.get(thread.key),
            picked: pickedRow,
            from,
            to,
          }),
        ),
      ),
    );
  }

  function StripTurn({ turn, from, to, session, channels, colour }) {
    const line = useRootLine(session, turn.channelId, turn.root);
    const start = Math.max(turn.start, from);
    const end = Math.min(turn.end, to);
    const mark = turn.outcome === "error" ? "failed" : turn.outcome === "stopped" ? "stopped" : undefined;
    const channel = channelName(channels, turn.channelId);
    const title = [
      line || (turn.root ? "Thread" : "Outside a thread"),
      channel,
      `${turn.partial ? "already running" : time(turn.start)}–${turn.endedAt ? time(turn.endedAt) : "now"} · ${span(turn.end - turn.start)}`,
      OUTCOMES[turn.outcome ?? turn.state] ?? "",
    ]
      .filter(Boolean)
      .join("\n");
    return h(
      "span",
      {
        className: "po-turn",
        "data-partial": turn.partial ? "" : undefined,
        style: { ...place(start, Math.max(end, start + 60_000), from), background: colour },
        title,
      },
      mark && h("span", { className: "po-turnMark", "data-mark": mark }),
    );
  }

  function ThreadRow({ thread, session, channels, colour, picked, from, to }) {
    const line = useRootLine(session, thread.channelId, thread.root);
    const channel = channelName(channels, thread.channelId);
    const mine = picked && picked.turns.filter((turn) => threadKey(turn) === thread.key);
    const who = [...thread.by.entries()].sort((a, b) => b[1] - a[1]).map(([name, ms]) => `${name} ${span(ms)}`).join(", ");
    return h(
      "div",
      { className: "po-thread text-body-sm" },
      h("i", { className: "po-swatch", style: { background: colour } }),
      h(
        "span",
        { className: "po-ellipsis" },
        line || (thread.root ? "Thread" : "Outside a thread"),
        channel && h("span", { className: "text-subtle" }, ` ${channel}`),
      ),
      h("span", { className: "po-threadWho text-caption text-subtle" }, mine ? plural(mine.length, "turn") : who),
      h(
        "span",
        { className: "po-total" },
        span(mine ? mine.reduce((sum, turn) => sum + clip(turn, from, to), 0) : thread.total),
      ),
    );
  }

  function IconButton({ label, children, ...props }) {
    return h(
      "button",
      {
        type: "button",
        "data-buzz-ui": "",
        className: "buzz-button",
        "data-variant": "ghost",
        "data-size": "sm",
        "data-icon-variant": "ghost",
        "data-icon-size": "sm",
        "data-icon-shape": "control",
        "aria-label": label,
        title: label,
        "data-disabled": props.disabled ? "" : undefined,
        ...props,
      },
      children,
    );
  }

  // A person drawn from SPRITE, coloured from their pubkey.
  function Sprite({ seed, size = 3 }) {
    const look = React.useMemo(() => looks(seed), [seed]);
    const cells = [];
    SPRITE.forEach((row, y) =>
      [...row].forEach((cell, x) => {
        const fill = look[cell];
        if (fill) cells.push(h("rect", { key: `${x}:${y}`, x, y, width: 1, height: 1, fill }));
      }),
    );
    return h(
      "svg",
      {
        className: "po-sprite",
        width: SPRITE[0].length * size,
        height: SPRITE.length * size,
        viewBox: `0 0 ${SPRITE[0].length} ${SPRITE.length}`,
        shapeRendering: "crispEdges",
        "aria-hidden": true,
      },
      cells,
    );
  }

  function icon(name, size = 16) {
    return h(
      "svg",
      {
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 2,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": true,
        className: "po-icon",
      },
      ...(ICONS[name] ?? ICONS.dots).map((d) => h("path", { key: d, d })),
    );
  }

  function markIcon(mark) {
    if (mark === "failed") return h("span", { className: "po-tagMark", "data-mark": "failed" }, icon("alert-circle", 12));
    if (mark === "stopped") return h("span", { className: "po-tagMark", "data-mark": "stopped" }, icon("square", 12));
    return null;
  }

  ctx.pages.register({
    id: "office",
    title: "Office",
    layout: "workspace",
    primary: true,
    placement: "dock",
    icon: `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS.building
        .map((d) => `<path d="${d}"/>`)
        .join("")}</svg>`,
    )}`,
    component: Office,
  });
}

// ---- Who is in the office ------------------------------------------------------

// One entry per agent: the viewer's agents from Agents, plus any agent the
// ledger has turns for that Agents doesn't list (named by its key), sorted by
// name. `live` is its turns with no end that the feed hasn't closed, newest
// first; `mark` is how its latest ended turn went, if badly.
function cast(roster, book, viewer) {
  const people = new Map();
  for (const agent of roster?.agents ?? []) {
    if (!agent?.pubkey || (agent.owner && viewer && agent.owner !== viewer)) continue;
    if (!people.has(agent.pubkey)) people.set(agent.pubkey, { pubkey: agent.pubkey, name: agent.name || short(agent.pubkey) });
  }
  const turns = book ? book.turns() : [];
  for (const turn of turns)
    if (!people.has(turn.agent)) people.set(turn.agent, { pubkey: turn.agent, name: short(turn.agent) });
  const byAgent = new Map();
  for (const turn of turns) {
    const list = byAgent.get(turn.agent) ?? [];
    list.push(turn);
    byAgent.set(turn.agent, list);
  }
  return [...people.values()]
    .map((person) => {
      const mine = (byAgent.get(person.pubkey) ?? []).sort((a, b) => a.start - b.start);
      // In a turn: the feed holds it unended, working or gone quiet ("?").
      const live = mine.filter((turn) => turn.state === "working" || turn.state === "unknown").reverse();
      const ended = mine.filter((turn) => turn.endedAt);
      const latest = ended.reduce((last, turn) => (!last || turn.endedAt > last.endedAt ? turn : last), undefined);
      const mark = latest?.outcome === "error" ? "failed" : latest?.outcome === "stopped" ? "stopped" : undefined;
      return { ...person, turns: mine, live, latest, mark };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function restingLine(person, today) {
  const latest = person.latest;
  if (!latest || latest.endedAt < today) {
    const unknown = person.turns.some((turn) => !turn.endedAt && turn.start >= today);
    return unknown ? "Status unknown" : "No turns today";
  }
  if (person.mark === "failed") return `Failed at ${time(latest.endedAt)}`;
  if (person.mark === "stopped") return `Stopped at ${time(latest.endedAt)}`;
  return `Idle since ${time(latest.endedAt)}`;
}

// ---- The ledger ----------------------------------------------------------------
// Per viewer: a summary of every turn seen ({ id, agent, channelId, root,
// start, last, endedAt, outcome, partial }), the spans this device had Buzz
// open, and (in memory only) each live turn's latest step and feed state.
// Saved to localStorage, merged with what another window saved meanwhile.

const ledgers = new Map();

function ledger(viewer) {
  let book = ledgers.get(viewer);
  if (!book) {
    book = createLedger(viewer);
    ledgers.set(viewer, book);
  }
  return book;
}

function createLedger(viewer) {
  const key = STORE_PREFIX + viewer;
  const stored = load(key);
  // Turns, live states and steps are keyed by agent and turn id, as Buzz
  // keys them: turn ids are only unique per agent.
  const turns = new Map(stored.turns.map((turn) => [turnKey(turn.agent, turn.id), turn]));
  let spans = stored.spans;
  // In memory only.
  const steps = new Map();
  const states = new Map();
  // Ids of the feed's records already folded; only those it still holds.
  const seen = new Set();
  const listeners = new Set();
  let version = 0;
  let dirty = false;
  let saveTimer;

  const changed = () => {
    version++;
    for (const listener of listeners) listener();
  };
  const save = () => {
    dirty = true;
    if (saveTimer) return;
    saveTimer = setTimeout(flush, SAVE_DELAY_MS);
  };
  function flush() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!dirty) return;
    dirty = false;
    const since = Date.now() - KEEP_MS;
    const other = load(key);
    for (const turn of other.turns) {
      const id = turnKey(turn.agent, turn.id);
      const mine = turns.get(id);
      turns.set(id, mine ? mergeTurn(mine, turn) : turn);
    }
    spans = mergeSpans([...spans, ...other.spans]).filter((open) => open.end >= since);
    const kept = [...turns.values()]
      .filter((turn) => (turn.endedAt ?? turn.last ?? turn.start) >= since)
      .sort((a, b) => b.start - a.start)
      .slice(0, TURN_LIMIT);
    const keep = new Set(kept.map((turn) => turnKey(turn.agent, turn.id)));
    for (const id of turns.keys()) if (!keep.has(id)) turns.delete(id);
    try {
      localStorage.setItem(
        key,
        JSON.stringify({ version: 1, turns: kept, spans }),
      );
    } catch (error) {
      console.warn("Pixel office could not save its record", error);
    }
  }

  // Opens a span at now, or moves the open one's end to now.
  function open() {
    const now = Date.now();
    const last = spans.at(-1);
    if (last && now - last.end <= JOIN_MS && now >= last.start) last.end = now;
    else spans.push({ start: now, end: now });
    save();
    changed();
  }

  function ingest(snapshot) {
    let touched = false;
    const now = Date.now();
    const held = new Set();
    for (const record of snapshot?.records ?? []) {
      if (!record?.id) continue;
      held.add(record.id);
      if (seen.has(record.id)) continue;
      seen.add(record.id);
      for (const { at, event } of recordEvents(record)) touched = fold(record.agent, at, event) || touched;
    }
    // The feed keeps only its last records; forget the ids it has dropped.
    for (const id of seen) if (!held.has(id)) seen.delete(id);
    // The feed's own turns: its live state, and the thread it found when the
    // frames didn't name one.
    states.clear();
    for (const live of snapshot?.turns ?? []) {
      if (!live?.turnId || typeof live.agent !== "string") continue;
      const id = turnKey(live.agent, live.turnId);
      states.set(id, live.state);
      const turn = turns.get(id);
      if (!turn) continue;
      if (!turn.root && eventId(live.threadRootId)) {
        turn.root = live.threadRootId;
        touched = true;
      }
      if (!turn.channelId && live.channelId) {
        turn.channelId = live.channelId;
        touched = true;
      }
      if (live.state === "ended" && !turn.endedAt) {
        turn.endedAt = Math.max(turn.last ?? turn.start, Math.min(now, live.timestamp || now));
        turn.outcome ??= live.outcome ?? "ended";
        touched = true;
      }
    }
    if (touched) save();
    changed();
  }

  // One observer event into its turn. True when a saved field other than
  // `last` changed; `last` moves on nearly every frame and is saved with the
  // minute beat instead.
  function fold(agent, at, event) {
    const turnId = str(event.turnId);
    if (!turnId || typeof agent !== "string") return false;
    const kind = str(event.kind);
    const id = turnKey(agent, turnId);
    let turn = turns.get(id);
    const before = turn && saved(turn);
    if (!turn) {
      turn = { id: turnId, agent, channelId: str(event.channelId) || null, start: at, last: at, partial: true };
      turns.set(id, turn);
    }
    if (!turn.channelId && str(event.channelId)) turn.channelId = str(event.channelId);
    const payload = object(event.payload) ?? {};
    const root = eventId(payload.threadRootEventId);
    if (root) turn.root = root;
    if (at > (turn.last ?? 0)) turn.last = at;
    if (kind === "turn_started") {
      const started = Date.parse(str(event.startedAt));
      turn.start = Number.isFinite(started) ? started : at;
      delete turn.partial;
    } else if (kind === "turn_completed") {
      if (turn.endedAt === undefined) {
        turn.endedAt = at;
        turn.outcome = terminalOutcome(kind, payload.outcome);
      }
      steps.delete(id);
    } else if (kind === "turn_error" || kind === "agent_panic") {
      turn.endedAt ??= at;
      turn.outcome = "error";
      steps.delete(id);
    } else if (kind === "acp_read" && str(payload.method) === "session/update" && !turn.endedAt) {
      const update = object(object(payload.params)?.update) ?? {};
      const type = str(update.sessionUpdate);
      if (type === "tool_call" || type === "tool_call_update") {
        const prior = steps.get(id);
        const call = str(update.toolCallId);
        const same = prior?.call === call;
        steps.set(id, {
          call,
          at,
          kind: str(update.kind) || (same ? prior.kind : ""),
          title: (str(update.title) || (same ? prior.title : "")).slice(0, 160),
        });
      } else if (type === "agent_thought_chunk") steps.set(id, { at, kind: "think", title: "Thinking" });
      else if (type === "agent_message_chunk") steps.set(id, { at, kind: "reply", title: "Writing" });
    }
    if (turn.start > turn.last) turn.last = turn.start;
    return saved(turn) !== before;
  }

  return {
    open,
    ingest,
    flush,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
    step: (agent, turnId) => steps.get(turnKey(agent, turnId)),
    // Every turn kept, with the feed's state: "gone" for an unended turn the
    // feed no longer holds (from an earlier opening, or trimmed).
    turns: () =>
      [...turns.values()].map((turn) => {
        const live = states.get(turnKey(turn.agent, turn.id));
        return { ...turn, state: turn.endedAt ? "ended" : live === "ended" ? "unknown" : (live ?? "gone") };
      }),
    // The open spans that touch [from, to); the live one runs to now.
    spans(from, to, now) {
      const last = spans.at(-1);
      return spans
        .map((open) => (open === last && now - open.end <= JOIN_MS ? { start: open.start, end: now } : open))
        .filter((open) => open.end > from && open.start < to);
    },
  };
}

function load(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "null");
    const turns = Array.isArray(raw?.turns)
      ? raw.turns.filter(
          (turn) =>
            object(turn) && typeof turn.id === "string" && typeof turn.agent === "string" && Number.isFinite(turn.start),
        )
      : [];
    const spans = Array.isArray(raw?.spans)
      ? raw.spans.filter((open) => Number.isFinite(open?.start) && Number.isFinite(open?.end) && open.end >= open.start)
      : [];
    return { turns, spans: mergeSpans(spans) };
  } catch {
    return { turns: [], spans: [] };
  }
}

// The two windows' copies of one turn: the earliest real start, the latest
// event, and an end if either saw one.
function mergeTurn(a, b) {
  const merged = { ...b, ...a };
  merged.partial = a.partial && b.partial ? true : undefined;
  if (!merged.partial) {
    delete merged.partial;
    merged.start = !a.partial && !b.partial ? Math.min(a.start, b.start) : !a.partial ? a.start : b.start;
  } else merged.start = Math.min(a.start, b.start);
  merged.last = Math.max(a.last ?? a.start, b.last ?? b.start);
  merged.endedAt = a.endedAt ?? b.endedAt;
  merged.outcome = a.endedAt ? a.outcome : b.outcome;
  if (merged.endedAt === undefined) delete merged.endedAt;
  if (merged.outcome === undefined) delete merged.outcome;
  merged.root = a.root ?? b.root;
  merged.channelId = a.channelId ?? b.channelId ?? null;
  return merged;
}

const turnKey = (agent, turnId) => `${agent}:${turnId}`;
// A turn's fields that warrant a save on their own.
const saved = (turn) =>
  JSON.stringify([turn.start, turn.partial, turn.endedAt, turn.outcome, turn.root, turn.channelId]);

function mergeSpans(list) {
  const sorted = list.map((open) => ({ start: open.start, end: open.end })).sort((a, b) => a.start - b.start);
  const out = [];
  for (const open of sorted) {
    const last = out.at(-1);
    if (last && open.start <= last.end + JOIN_MS) last.end = Math.max(last.end, open.end);
    else out.push(open);
  }
  return out;
}

// Each record's events: a single event or a {kind: "batch"} envelope. An
// event's own time is used unless it claims to be from the future.
function recordEvents(record) {
  let raw;
  try {
    raw = JSON.parse(record.plaintext);
  } catch {
    return [];
  }
  const envelope = object(raw);
  const children = envelope?.kind === "batch" ? object(envelope.payload)?.events : [raw];
  if (!Array.isArray(children)) return [];
  const received = Number.isFinite(record.receivedAt) ? record.receivedAt : Date.now();
  return children.flatMap((child) => {
    const event = object(child);
    if (!event) return [];
    const parsed = Date.parse(str(event.timestamp));
    return [{ at: Number.isFinite(parsed) && parsed <= received + 5000 ? parsed : received, event }];
  });
}

function terminalOutcome(kind, outcome) {
  if (kind === "turn_error" || kind === "agent_panic") return "error";
  switch (outcome) {
    case undefined:
    case "completed":
      return "ended";
    case "failed":
    case "terminated":
      return "error";
    case "cancelled":
      return "stopped";
    default:
      return "unknown";
  }
}

// ---- Thread lines ----------------------------------------------------------------

const rootLines = new Map();
const rootReads = new Map();

function readRootLine(session, channelId, rootId, onLine) {
  const key = `${channelId}:${rootId}`;
  let read = rootReads.get(key);
  if (!read) {
    let view;
    try {
      view = session.thread(channelId, rootId, { exact: true });
    } catch {
      return; // No view capacity or no access: the line stays unknown.
    }
    const opened = { key, view, wants: new Set(), stop: () => {}, closed: false };
    rootReads.set(key, opened);
    const stop = view.subscribe(() => checkRootRead(opened));
    if (opened.closed) stop();
    else opened.stop = stop;
    view.refresh?.().catch?.(() => {});
    read = opened;
  }
  const wanted = read;
  wanted.wants.add(onLine);
  if (rootLines.has(key)) onLine(rootLines.get(key));
  else checkRootRead(wanted);
  return () => {
    wanted.wants.delete(onLine);
    if (!wanted.wants.size) closeRootRead(wanted);
  };
}

function checkRootRead(read) {
  if (read.closed) return;
  const snapshot = read.view.snapshot();
  const message = snapshot.target ?? snapshot.root;
  if (message) {
    rootLines.set(read.key, firstLine(str(message.content)));
    for (const want of read.wants) want(rootLines.get(read.key));
    closeRootRead(read);
  } else if (
    snapshot.status === "error" ||
    snapshot.targetStatus === "error" ||
    snapshot.targetStatus === "unavailable" ||
    (snapshot.status === "idle" && snapshot.error !== undefined) ||
    (snapshot.status === "ready" && !snapshot.canLoadMore)
  )
    closeRootRead(read);
}

function closeRootRead(read) {
  if (read.closed) return;
  read.closed = true;
  if (rootReads.get(read.key) === read) rootReads.delete(read.key);
  read.stop();
  read.view.dispose?.();
}

// ---- Time and shape ------------------------------------------------------------

// Where an ended turn stops; one with no end runs to now while the feed
// says it works, else to the last event seen.
const turnEnd = (turn, now) => turn.endedAt ?? (turn.state === "working" ? now : Math.max(turn.last ?? turn.start, turn.start));
const clip = (turn, from, to) => Math.max(0, Math.min(turn.end, to) - Math.max(turn.start, from));

// The time any of `turns` was running inside [from, to).
function unionLength(turns, from, to) {
  const parts = turns
    .map((turn) => [Math.max(turn.start, from), Math.min(turn.end, to)])
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  let total = 0;
  let edge = -Infinity;
  for (const [start, end] of parts) {
    if (end <= edge) continue;
    total += end - Math.max(start, edge);
    edge = end;
  }
  return total;
}

// The parts of [from, min(to, now)) outside every open span.
function closedSpans(spans, from, to, now) {
  const end = Math.min(to, now);
  const out = [];
  let edge = from;
  for (const open of [...spans].sort((a, b) => a.start - b.start)) {
    if (open.start > edge) out.push([edge, Math.min(open.start, end)]);
    edge = Math.max(edge, open.end);
    if (edge >= end) break;
  }
  if (edge < end) out.push([edge, end]);
  return out.filter(([a, b]) => b > a);
}

const pct = (fraction) => `${(Math.min(1, Math.max(0, fraction)) * 100).toFixed(3)}%`;
const place = (start, end, from) => ({ left: pct((start - from) / DAY_MS), width: pct((end - start) / DAY_MS) });
const startOfDay = (at) => {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
};
const shiftDay = (day, by) => {
  const next = new Date(day);
  next.setDate(next.getDate() + by);
  return startOfDay(next.getTime());
};
const dayLabel = (at) => new Date(at).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
const time = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
// "1h 25m", "12m", "40s".
function span(ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return `${Math.max(0, Math.round(ms / 1000))}s`;
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}
// A running clock: "4m 12s", "1h 03m".
function clock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(seconds / 3600)}h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}m`;
}
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const firstLine = (text) => text.split("\n").find((part) => part.trim())?.trim() ?? "";
const short = (pubkey) => `Agent ${pubkey.slice(0, 6)}`;
const threadKey = (turn) => `${turn.channelId ?? ""}:${turn.root ?? ""}`;
const channelName = (channels, id) => {
  const name = id && channels.get(id)?.name;
  return name ? `#${name}` : "";
};
const object = (value) => (value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined);
const str = (value) => (typeof value === "string" ? value : "");
const eventId = (value) => (typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : undefined);
const noSubscribe = () => () => {};
const zero = () => 0;
const emptyChannels = { channels: [] };
const noChannels = () => emptyChannels;

const OUTCOMES = { ended: "Completed", error: "Failed", stopped: "Stopped", unknown: "Status unknown", working: "Working" };
const MARKS = { failed: "!", stopped: "■", unknown: "?" };

// ACP tool kinds to icons; thinking and replying have their own.
const STEP_ICONS = {
  execute: "terminal-2",
  read: "eye",
  edit: "pencil",
  delete: "trash",
  move: "pencil",
  search: "search",
  fetch: "world",
  think: "bulb",
  reply: "message",
};
const stepIcon = (step) => STEP_ICONS[step?.kind] ?? "dots";
const stepText = (step, turn) => step?.title || (turn.partial ? "Already running" : "Working");

// Thread colours, given in order of the thread's first turn so a day's
// colours stay put as it fills in.
const PALETTE = ["#3b82f6", "#10b981", "#f59e0b", "#a855f7", "#ef4444", "#06b6d4", "#84cc16", "#ec4899", "#f97316", "#6366f1"];
function threadColours(keys) {
  return new Map(keys.map((key, index) => [key, PALETTE[index % PALETTE.length]]));
}

// A person, 8 by 12 cells: H hair, S skin, E eyes, B shirt, P trousers.
const SPRITE = [
  "..HHHH..",
  ".HHHHHH.",
  ".HSSSSH.",
  ".SESSES.",
  ".SSSSSS.",
  "..SSSS..",
  ".BBBBBB.",
  "BBBBBBBB",
  "SBBBBBBS",
  "SBBBBBBS",
  ".PPPPPP.",
  ".PP..PP.",
];
const HAIR = ["#2b1d14", "#5a3825", "#a0522d", "#d4a24c", "#1f2937", "#7c2d12", "#e5e7eb"];
const SKIN = ["#f6d3b3", "#e8b48a", "#c68642", "#8d5524", "#f1c27d"];
const SHIRT = ["#2563eb", "#16a34a", "#dc2626", "#9333ea", "#ea580c", "#0891b2", "#ca8a04", "#db2777"];
const TROUSERS = ["#374151", "#1e3a8a", "#3f3f46", "#44403c"];
function looks(seed) {
  let hash = 2166136261;
  for (const char of String(seed)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  const pick = (list, shift) => list[(hash >>> shift) % list.length];
  return { H: pick(HAIR, 0), S: pick(SKIN, 5), E: "#111827", B: pick(SHIRT, 10), P: pick(TROUSERS, 15) };
}

// Tabler icons (MIT), outline paths.
const ICONS = {
  building: ["M3 21l18 0", "M9 8l1 0", "M9 12l1 0", "M9 16l1 0", "M14 8l1 0", "M14 12l1 0", "M14 16l1 0", "M5 21v-16a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v16"],
  "info-circle": ["M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0", "M12 9h.01", "M11 12h1v4h1"],
  "chevron-left": ["M15 6l-6 6l6 6"],
  "chevron-right": ["M9 6l6 6l-6 6"],
  "alert-circle": ["M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0", "M12 8v4", "M12 16h.01"],
  square: ["M3 3m0 2a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z"],
  "terminal-2": ["M8 9l3 3l-3 3", "M13 15l3 0", "M3 4m0 2a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z"],
  eye: ["M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0", "M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6"],
  pencil: ["M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4", "M13.5 6.5l4 4"],
  trash: ["M4 7l16 0", "M10 11l0 6", "M14 11l0 6", "M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12", "M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3"],
  search: ["M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0", "M21 21l-6 -6"],
  world: ["M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0", "M3.6 9h16.8", "M3.6 15h16.8", "M11.5 3a17 17 0 0 0 0 18", "M12.5 3a17 17 0 0 1 0 18"],
  bulb: ["M3 12h1m8 -9v1m8 8h1m-15.4 -6.4l.7 .7m12.1 -.7l-.7 .7", "M9 16a5 5 0 1 1 6 0a3.5 3.5 0 0 0 -1 3a2 2 0 0 1 -4 0a3.5 3.5 0 0 0 -1 -3", "M9.7 17l4.6 0"],
  message: ["M8 9h8", "M8 13h6", "M18 4a3 3 0 0 1 3 3v8a3 3 0 0 1 -3 3h-5l-5 3v-3h-2a3 3 0 0 1 -3 -3v-8a3 3 0 0 1 3 -3h12z"],
  dots: ["M5 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0", "M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0", "M19 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"],
};

// Host tokens for text and chrome, so light and dark both work; the room's own
// colours switch on Buzz's dark mode. Classes are prefixed "po-".
const CSS = `
.po-page { display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-4); min-height: 100%; box-sizing: border-box;
  --po-wall: #efe3cf; --po-floor-a: #e9dcc4; --po-floor-b: #e2d3b8; --po-wood: #a9744a; --po-wood-dark: #7c5233; --po-screen: #1f2937;
  --po-screen-on: #38bdf8; --po-glass: #9fd3f2; --po-rug: #b9513f; --po-rug-edge: #9a3f30; --po-bubble: #ffffff; --po-bubble-text: #1f2937; }
:root[data-color-mode="dark"] .po-page { --po-wall: #2a2f4a; --po-floor-a: #262a40; --po-floor-b: #22263a; --po-wood: #7a5235; --po-wood-dark: #553823;
  --po-screen: #0b1020; --po-screen-on: #22d3ee; --po-glass: #1e2a5a; --po-rug: #6b2f35; --po-rug-edge: #55242a; --po-bubble: #1f2433; --po-bubble-text: #e5e7eb; }
.po-title { display: flex; align-items: center; gap: var(--space-2); }
.po-switch { display: inline-flex; gap: var(--space-half); padding: var(--space-half); border-radius: var(--radius-pill); background: var(--surface-inset); }
.po-tab { border: 0; background: transparent; color: var(--text-secondary); padding: var(--space-1) var(--space-3); border-radius: var(--radius-pill); cursor: pointer; }
.po-tab[data-selected] { background: var(--surface-elevated); color: var(--text-primary); }
.po-tab:focus-visible, .po-desk:focus-visible, .po-standing:focus-visible, .po-who:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }
.po-foot { display: flex; align-items: center; gap: var(--space-1); margin: 0; }
.po-empty { display: grid; place-items: center; gap: var(--space-1); padding: var(--space-8) var(--space-4); text-align: center; border: 1px solid var(--border-standard); border-radius: var(--radius-card); }
.po-empty p { margin: 0; }
.po-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.po-icon { flex: none; }

.po-office { display: grid; grid-template-columns: minmax(0, 1fr) minmax(9rem, 14rem); border: 1px solid var(--border-standard); border-radius: var(--radius-card); overflow: hidden; image-rendering: pixelated; }
.po-floor { position: relative; display: flex; flex-direction: column; gap: var(--space-4); padding: 0 var(--space-4) var(--space-4);
  background: repeating-conic-gradient(var(--po-floor-a) 0 25%, var(--po-floor-b) 0 50%) 0 0 / 32px 32px; }
.po-wall { display: flex; justify-content: space-around; align-items: center; height: 56px; margin: 0 calc(-1 * var(--space-4)); background: var(--po-wall); border-bottom: 4px solid var(--po-wood-dark); }
.po-window { width: 72px; height: 32px; background: var(--po-glass); border: 4px solid var(--po-wood); box-shadow: inset 0 -6px 0 rgba(255,255,255,.25); }
.po-row { display: grid; grid-template-columns: repeat(${DESKS_PER_ROW}, minmax(0, 1fr)); gap: var(--space-3); }
.po-desk { display: flex; flex-direction: column; align-items: center; gap: var(--space-1); min-width: 0; padding: 0; border: 0; background: none; color: inherit; cursor: pointer; font: inherit; }
.po-bubbleSlot { display: flex; align-items: flex-end; width: 100%; min-height: 64px; }
.po-bubble { position: relative; display: flex; flex-direction: column; gap: 2px; width: 100%; box-sizing: border-box; padding: var(--space-1) var(--space-2);
  background: var(--po-bubble); color: var(--po-bubble-text); border: 2px solid var(--po-wood-dark); border-radius: 4px; text-align: left; }
.po-bubble::after { content: ""; position: absolute; left: 50%; bottom: -7px; width: 8px; height: 8px; background: var(--po-bubble); border-right: 2px solid var(--po-wood-dark); border-bottom: 2px solid var(--po-wood-dark); transform: translateX(-50%) rotate(45deg); }
.po-bubbleLine { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.po-bubbleStep { display: flex; align-items: center; gap: var(--space-1); min-width: 0; opacity: .85; }
.po-elapsed { margin-left: auto; flex: none; font-variant-numeric: tabular-nums; }
.po-more { font-size: .9em; }
.po-station { position: relative; display: flex; flex-direction: column; align-items: center; width: 112px; height: 80px; }
.po-monitor { z-index: 1; display: grid; place-items: center; width: 44px; height: 30px; margin-top: 4px; background: var(--po-screen); border: 3px solid #4b5563; color: #fff; font: 700 16px/1 var(--font-mono, monospace); }
.po-monitor[data-on] { background: repeating-linear-gradient(var(--po-screen) 0 4px, var(--po-screen-on) 4px 6px); }
.po-monitor[data-mark="failed"] { background: #b91c1c; }
.po-monitor[data-mark="stopped"] { background: #6b7280; }
.po-monitor[data-mark="unknown"] { background: #4b5563; }
.po-table { z-index: 1; width: 104px; height: 22px; background: var(--po-wood); border-bottom: 6px solid var(--po-wood-dark); }
.po-seated { position: absolute; bottom: 0; z-index: 2; }
.po-desk[data-working] .po-seated .po-sprite { animation: po-type 1s steps(2) infinite; }
@keyframes po-type { 50% { transform: translateY(-2px); } }
@media (prefers-reduced-motion: reduce) { .po-desk[data-working] .po-seated .po-sprite { animation: none; } }
.po-name { padding: 0 var(--space-2); background: var(--surface-elevated); color: var(--text-primary); border-radius: 4px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.po-status { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.po-status[data-mark="failed"] { color: var(--text-danger); }
.po-lounge { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-3); background: var(--po-rug); border-left: 6px solid var(--po-rug-edge); }
.po-loungeTitle { margin: 0; color: #fff; opacity: .8; }
.po-loungePeople { display: flex; flex-wrap: wrap; gap: var(--space-3); align-content: flex-start; }
.po-loungePeople > p { margin: 0; color: #fff; opacity: .8; }
.po-standing { display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 0; border: 0; background: none; cursor: pointer; font: inherit; }
.po-tag { display: inline-flex; align-items: center; gap: 2px; padding: 0 var(--space-1); background: var(--surface-elevated); color: var(--text-primary); border-radius: 4px; max-width: 6rem; overflow: hidden; white-space: nowrap; }
.po-tagMark { display: inline-flex; }
.po-tagMark[data-mark="failed"] { color: var(--text-danger); }
.po-tagMark[data-mark="stopped"] { color: var(--text-subtle); }

.po-day { display: flex; flex-direction: column; gap: var(--space-3); }
.po-dayBar { display: flex; align-items: center; gap: var(--space-2); }
.po-dayLabel { min-width: 9rem; text-align: center; }
.po-daySum { margin-left: auto; }
.po-strips { display: grid; gap: var(--space-1); }
.po-stripRow { display: grid; grid-template-columns: 10rem minmax(0, 1fr) 4.5rem; align-items: center; gap: var(--space-2); }
.po-who { display: flex; align-items: center; gap: var(--space-2); min-width: 0; padding: var(--space-half) var(--space-1); border: 0; border-radius: var(--radius-row); background: none; color: inherit; cursor: pointer; text-align: left; font: inherit; }
.po-who:hover, .po-stripRow[data-picked] .po-who { background: var(--interaction-row-hover); }
.po-whoText { display: flex; flex-direction: column; min-width: 0; }
.po-strip { position: relative; height: 18px; border-radius: 3px; background: var(--surface-inset); overflow: hidden; }
.po-stripRow[data-picked] .po-strip { outline: 2px solid var(--border-focus); }
.po-closed { position: absolute; top: 0; bottom: 0; background: repeating-linear-gradient(135deg, transparent 0 4px, var(--border-standard) 4px 6px); }
.po-future { position: absolute; top: 0; bottom: 0; background: var(--surface-panel, transparent); }
.po-turn { position: absolute; top: 2px; bottom: 2px; min-width: 2px; border-radius: 2px; }
.po-turn[data-partial] { border-top-left-radius: 0; border-bottom-left-radius: 0; }
.po-turnMark { position: absolute; right: 1px; top: 50%; width: 6px; height: 6px; transform: translateY(-50%); border: 1px solid #fff; }
.po-turnMark[data-mark="failed"] { background: #b91c1c; border-radius: 50%; }
.po-turnMark[data-mark="stopped"] { background: #6b7280; }
.po-now { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--text-danger); }
.po-total { text-align: right; font-variant-numeric: tabular-nums; }
.po-hours { position: relative; height: 1.2em; margin: 0 calc(4.5rem + var(--space-2)) 0 calc(10rem + var(--space-2)); }
.po-hours span { position: absolute; transform: translateX(-50%); }
.po-legend { display: flex; flex-wrap: wrap; gap: var(--space-3); }
.po-legend span { display: inline-flex; align-items: center; gap: var(--space-1); }
.po-key { display: inline-block; width: 16px; height: 8px; border-radius: 2px; }
.po-keyTurn { background: linear-gradient(90deg, ${PALETTE[0]} 50%, ${PALETTE[1]} 50%); }
.po-keyClosed { background: repeating-linear-gradient(135deg, transparent 0 3px, var(--border-standard) 3px 5px); }
.po-keyIdle { background: var(--surface-inset); }
.po-keyMark { width: 8px; background: #b91c1c; border-radius: 50%; }
.po-threads { display: flex; flex-direction: column; gap: var(--space-1); padding: var(--space-3); border: 1px solid var(--border-standard); border-radius: var(--radius-card); }
.po-threadsTitle { margin: 0 0 var(--space-1); }
.po-threads > p { margin: 0; }
.po-thread { display: grid; grid-template-columns: 10px minmax(0, 1fr) auto 4.5rem; align-items: center; gap: var(--space-2); }
.po-swatch { width: 10px; height: 10px; border-radius: 2px; }
.po-threadWho { white-space: nowrap; }
`;
