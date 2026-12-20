// Pixel office: a dock page that shows your agents as people in a small
// pixel-art office. Office is right now: who is in a turn, on which thread,
// doing what step; an agent walks from the lounge to its desk when a turn
// starts and back when it ends. Day is where each agent's time went, per
// thread, over 15 minutes to a day.
//
// Everything comes from the owner-only agent activity feed Buzz delivers
// while it is open (the same observer frames the Remote agents Activity tab
// reads). The feed is live only, so this plugin keeps a small summary of each
// turn and the spans of time Buzz was open on this device, in this device's
// local storage, for 30 days. It keeps no message, prompt or tool text: thread
// lines are read from the relay when shown, and a live turn's tool calls live
// in memory only (README.md, "What it stores").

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
// Tool calls kept in memory per live turn, for the monitor and the panel.
const CALL_LIMIT = 50;
// Motion: the walk takes about a second whatever the distance; a completed
// turn shows its tick this long before the walk back. Only a turn that
// started or ended this recently walks, so turns found running when the page
// opens are simply drawn at the desk.
const WALK_MS = 1000;
const FADE_MS = 150;
const DONE_MS = 2000;
const FRESH_MS = 5000;
// An agent idle this long holds a mug.
const MUG_MS = 10 * 60 * 1000;
// Page widths: under SMALL_PX the room is compact; under SHEET_PX the
// activity panel opens as a sheet over the page instead of beside it.
const SMALL_PX = 640;
const SHEET_PX = 960;
// The side panel: 20 to 40rem, 28 by default, kept for this browser.
const PANEL_MIN = 20;
const PANEL_MAX = 40;
const PANEL_REM = 28;
const PANEL_KEY = `${STORE_PREFIX}panel-width`;
// The walkway at the left of a compact floor, as wide as a walking agent.
const WALKWAY_PX = 28;
const RANGES = [
  { id: "15m", label: "15 min", ms: 15 * 60_000, threads: "Threads in these 15 minutes" },
  { id: "1h", label: "1 h", ms: 60 * 60_000, threads: "Threads in this hour" },
  { id: "6h", label: "6 h", ms: 6 * 60 * 60_000, threads: "Threads in these 6 hours" },
  { id: "24h", label: "24 h", ms: DAY_MS, threads: "Threads this day" },
];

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

  // Buzz's colour mode, as the root element carries it.
  const useDark = () => React.useSyncExternalStore(subscribeColourMode, isDark);
  const useReducedMotion = () => React.useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion);

  // The width of an element, kept current.
  function useWidth(ref) {
    const [width, setWidth] = React.useState(0);
    React.useLayoutEffect(() => {
      const element = ref.current;
      if (!element) return;
      setWidth(element.getBoundingClientRect().width);
      if (typeof ResizeObserver !== "function") return;
      const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
      observer.observe(element);
      return () => observer.disconnect();
    }, [ref]);
    return width;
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

  // ---- Navigation ------------------------------------------------------------

  const openAgent = (pubkey) =>
    void ctx.navigation.open({
      version: 1,
      kind: "page",
      pluginId: "buzz.agents",
      pageId: "agents",
      route: { version: 1, params: { agent: pubkey } },
    });

  // The turn's thread (or its channel, for a turn outside a thread), in the
  // community that is open.
  function openThread(turn) {
    const snapshot = relay.snapshot();
    const viewer = snapshot.status === "ready" ? snapshot.session?.viewer : undefined;
    const scope = snapshot.scope;
    if (!viewer || typeof scope !== "string" || !scope.endsWith(`:${viewer}`) || !turn?.channelId) return;
    void ctx.navigation.open({
      version: 1,
      kind: "conversation",
      scope: { viewer, communityOrigin: scope.slice(0, -(viewer.length + 1)) },
      channelId: turn.channelId,
      ...(turn.root ? { messageId: turn.root, threadRootId: turn.root } : {}),
    });
  }

  // ---- The page --------------------------------------------------------------

  function Office() {
    const session = useSession();
    const viewer = session?.viewer;
    const book = useLedger(viewer);
    const roster = useAgents();
    const channels = useChannels(session);
    const dark = useDark();
    const reduced = useReducedMotion();
    const page = React.useRef(null);
    const width = useWidth(page);
    const small = width > 0 && width < SMALL_PX;
    const [view, setView] = React.useState("office");
    const [picked, setPicked] = React.useState();
    const close = React.useCallback(() => setPicked(undefined), []);
    const people = React.useMemo(() => cast(roster, book, viewer), [roster, book, book?.version(), viewer]);
    const working = people.filter((person) => person.live.length).length;
    let body;
    if (!session || !book) body = h(Empty, { icon: "building", title: "Not connected", text: "The office opens once Buzz is connected." });
    else if (!session.agentActivity)
      body = h(Empty, { icon: "building", title: "No activity here", text: "This Buzz doesn't deliver agent activity, so there is nothing to show." });
    else if (!people.length)
      body = h(Empty, {
        icon: "building",
        title: "No agents yet",
        text: "Add one from Agents. Each agent gets a desk here and shows up when it works.",
      });
    else if (view === "office")
      body = h(OfficeView, {
        session,
        book,
        people,
        channels,
        dark,
        reduced,
        small,
        sheet: width > 0 && width < SHEET_PX,
        picked: people.find((person) => person.pubkey === picked),
        onPick: (pubkey) => setPicked(picked === pubkey ? undefined : pubkey),
        onClose: close,
      });
    else body = h(DayView, { session, book, people, channels, dark, small });
    return h(
      "div",
      { ref: page, className: "po-page", "data-small": small ? "" : undefined },
      h("style", null, CSS),
      h(
        "div",
        { "data-buzz-ui": "", className: "buzz-content-header po-head" },
        h(
          "div",
          { className: "buzz-content-header-copy" },
          h("h2", { className: "buzz-content-header-title po-title" }, icon("building", 20), h("span", null, "Office")),
          !small &&
            people.length > 0 &&
            h(
              "p",
              { className: "buzz-content-header-subtitle text-body-sm text-subtle po-m0" },
              `${plural(people.length, "agent")} · ${working} in a turn`,
            ),
        ),
        h(
          "div",
          { "data-buzz-ui": "", className: "buzz-tabs po-tabs", "data-variant": "segmented", "data-size": "sm" },
          h(
            "div",
            { className: "buzz-tabs-list", role: "tablist", "aria-label": "View" },
            ["office", "day"].map((id) =>
              h(
                "button",
                {
                  key: id,
                  type: "button",
                  role: "tab",
                  className: "buzz-tabs-tab",
                  "aria-selected": view === id,
                  "data-selected": view === id ? "" : undefined,
                  onClick: () => setView(id),
                },
                id === "office" ? "Office" : "Day",
              ),
            ),
          ),
        ),
      ),
      h("div", { className: "po-scroll" }, body),
    );
  }

  function Empty({ icon: name, title, text }) {
    return h(
      "div",
      { "data-buzz-ui": "", className: "buzz-empty-state" },
      h(
        "div",
        { className: "buzz-empty-state-content" },
        h("div", { className: "buzz-empty-state-icon" }, icon(name, 24)),
        h(
          "div",
          { className: "buzz-empty-state-copy" },
          h("p", { className: "buzz-empty-state-title po-m0" }, title),
          h("p", { className: "buzz-empty-state-description po-m0" }, text),
        ),
      ),
    );
  }

  // ---- Office ----------------------------------------------------------------

  function OfficeView({ session, book, people, channels, dark, reduced, small, sheet, picked, onPick, onClose }) {
    const now = useClock(true, 1000);
    const today = startOfDay(now);
    const scale = small ? 2 : 3;
    const room = React.useRef(null);
    const stations = React.useRef(new Map());
    const spots = React.useRef(new Map());
    const lastSpot = React.useRef(new Map());
    // pubkey -> { phase: "in" | "done" | "out", at, outcome }
    const [moves, setMoves] = React.useState(() => new Map());
    const before = React.useRef();

    // Start a walk when an agent's turns start or all end, if that just
    // happened (not when the page opens on a turn already running). Before
    // paint, so the agent never shows at the desk ahead of its walk.
    React.useLayoutEffect(() => {
      const prior = before.current;
      before.current = new Map(people.map((person) => [person.pubkey, person.live.length > 0]));
      if (!prior) return;
      const at = Date.now();
      setMoves((current) => {
        let next;
        for (const person of people) {
          const was = prior.get(person.pubkey) ?? false;
          const is = person.live.length > 0;
          const move = current.get(person.pubkey);
          if (!was && is) {
            // Back to work while still at the desk: just sit down.
            const fresh =
              move?.phase !== "done" && person.live.some((turn) => !turn.partial && at - turn.start < FRESH_MS);
            (next ??= new Map(current));
            if (fresh) next.set(person.pubkey, { phase: "in", at });
            else next.delete(person.pubkey);
          } else if (was && !is && person.latest && at - person.latest.endedAt < FRESH_MS) {
            (next ??= new Map(current)).set(person.pubkey, { phase: "done", at, outcome: person.latest.outcome });
          } else if (is && move && move.phase !== "in") (next ??= new Map(current)).delete(person.pubkey);
        }
        return next ?? current;
      });
    }, [people]);

    // Move each walk on: in -> seated, done -> out -> lounge.
    React.useEffect(() => {
      if (!moves.size) return;
      const walk = reduced ? FADE_MS : WALK_MS;
      const due = (move) => move.at + (move.phase === "done" ? DONE_MS : walk);
      const soonest = Math.min(...[...moves.values()].map(due));
      const timer = setTimeout(() => {
        const at = Date.now();
        setMoves((current) => {
          const next = new Map();
          for (const [pubkey, move] of current) {
            if (due(move) > at) next.set(pubkey, move);
            else if (move.phase === "done") next.set(pubkey, { ...move, phase: "out", at });
          }
          return next;
        });
      }, Math.max(0, soonest - Date.now()));
      return () => clearTimeout(timer);
    }, [moves, reduced]);

    // Where each lounge figure stands, kept after it leaves, so a walk to a
    // desk starts from the spot it left.
    React.useLayoutEffect(() => {
      const box = room.current?.getBoundingClientRect();
      if (!box) return;
      for (const [pubkey, element] of spots.current) {
        const rect = element.getBoundingClientRect();
        if (rect.width) lastSpot.current.set(pubkey, { x: rect.left - box.left + rect.width / 2, y: rect.bottom - box.top });
      }
    });

    const ref = (map, key) => (element) => {
      if (element) map.current.set(key, element);
      else map.current.delete(key);
    };

    // The path of a walk, in room pixels: down from the desk to the aisle in
    // front of its row, along the aisle, then to the lounge spot (or back).
    const path = (pubkey, phase) => {
      const box = room.current?.getBoundingClientRect();
      const station = stations.current.get(pubkey);
      if (!box || !station) return;
      const desk = station.getBoundingClientRect();
      const row = station.closest(".po-desk")?.getBoundingClientRect() ?? desk;
      // Seated at the chair; standing beside it after a turn ends.
      const seat = { x: desk.left - box.left + (phase === "out" ? 46 : 30) * scale, y: desk.top - box.top + 46 * scale };
      const aisle = row.bottom - box.top + 2 * scale;
      let spot;
      if (phase === "out") {
        const element = spots.current.get(pubkey);
        const rect = element?.getBoundingClientRect();
        if (rect?.width) spot = { x: rect.left - box.left + rect.width / 2, y: rect.bottom - box.top };
      } else spot = lastSpot.current.get(pubkey);
      if (!spot) return;
      // With the lounge below the floor, keep to the aisles: along this row's
      // aisle to the walkway at the floor's left edge, down it, then along the
      // aisle under the last row (directly, from a desk in the last row).
      const floor = room.current.querySelector(".po-floor")?.getBoundingClientRect();
      let leg = [seat, { x: seat.x, y: aisle }, { x: spot.x, y: aisle }, spot];
      if (floor && spot.y > floor.bottom - box.top) {
        const edge = floor.left - box.left + WALKWAY_PX / 2;
        const bottom = floor.bottom - box.top - 2 * scale;
        // A desk in the last row already faces the bottom aisle: go straight.
        leg =
          aisle >= bottom - 4 * scale
            ? [seat, { x: seat.x, y: bottom }, { x: spot.x, y: bottom }, spot]
            : [seat, { x: seat.x, y: aisle }, { x: edge, y: aisle }, { x: edge, y: bottom }, { x: spot.x, y: bottom }, spot];
      }
      return phase === "out" ? leg : leg.reverse();
    };

    const [panelWidth, setPanelWidth] = usePanelWidth();
    const idle = people.filter((person) => !person.live.length);
    return h(
      "div",
      { className: "po-body" },
      h(
        "div",
        { className: "po-main" },
        h(
          "section",
          { ref: room, className: "po-room", "data-small": small ? "" : undefined, "aria-label": "Office" },
          h("div", { className: "po-wall", "aria-hidden": true }, h(Art, { svg: wallArt(dark, small ? 100 : 240, now), height: 18 * 4, stretch: true })),
          h(
            "div",
            { className: "po-floor" },
            h(
              "div",
              { className: "po-row", style: { "--po-desk": `${60 * scale}px` } },
              people.map((person) =>
                h(Desk, {
                  key: person.pubkey,
                  person,
                  move: moves.get(person.pubkey),
                  session,
                  book,
                  channels,
                  now,
                  today,
                  dark,
                  reduced,
                  scale,
                  small,
                  picked: picked?.pubkey === person.pubkey,
                  stationRef: ref(stations, person.pubkey),
                  onOpen: () => onPick(person.pubkey),
                }),
              ),
            ),
          ),
          h(
            "aside",
            { className: "po-lounge", "aria-label": "Lounge" },
            h("p", { className: "text-caption text-subtle po-m0" }, "Lounge"),
            !small && h(Art, { svg: loungeArt(dark, 50, 30), width: 50 * 4, height: 30 * 4, className: "po-loungeArt" }),
            h(
              "div",
              { className: "po-people" },
              idle.map((person) =>
                h(Standing, {
                  key: person.pubkey,
                  person,
                  move: moves.get(person.pubkey),
                  now,
                  today,
                  dark,
                  reduced,
                  scale,
                  spotRef: ref(spots, person.pubkey),
                  onOpen: () => openAgent(person.pubkey),
                }),
              ),
              !idle.length && h("p", { className: "text-caption text-subtle po-m0" }, "Everyone is at their desk."),
            ),
          ),
          !reduced &&
            [...moves.entries()]
              .filter(([, move]) => move.phase !== "done")
              .map(([pubkey, move]) => {
                const person = people.find((one) => one.pubkey === pubkey);
                return person && h(Walker, { key: `${pubkey}:${move.phase}:${move.at}`, person, phase: move.phase, dark, scale, path });
              }),
        ),
        h(
          "p",
          { className: "po-foot text-caption text-subtle po-m0" },
          icon("info-circle", 13),
          "Live from this device while Buzz is open. Click a desk to see its steps; click a person to open that agent.",
        ),
      ),
      picked &&
        h(
          React.Fragment,
          null,
          sheet && h("div", { className: "po-scrim", onClick: onClose }),
          sheet
            ? h(Panel, { person: picked, session, book, channels, now, today, dark, sheet, onClose })
            : h(
                "div",
                { className: "po-pwrap", style: { width: `${panelWidth}rem` } },
                h(Grip, { width: panelWidth, onWidth: setPanelWidth }),
                h(Panel, { person: picked, session, book, channels, now, today, dark, sheet, onClose }),
              ),
        ),
    );
  }

  // The live turn the bubble and monitor follow: the one with the newest tool
  // call, else the newest.
  function leadTurn(book, person) {
    let lead;
    let leadAt = -Infinity;
    for (const turn of person.live) {
      const at = book?.trail(turn.agent, turn.id)?.callAt ?? -Infinity;
      if (!lead || at > leadAt) {
        lead = turn;
        leadAt = at;
      }
    }
    return lead;
  }

  function Desk({ person, move, session, book, channels, now, today, dark, reduced, scale, small, picked, stationRef, onOpen }) {
    const turn = leadTurn(book, person);
    const trail = turn && book?.trail(turn.agent, turn.id);
    const more = person.live.length - 1;
    const line = useRootLine(session, turn?.channelId, turn?.root);
    const look = React.useMemo(() => looks(person.pubkey), [person.pubkey]);
    const where = [...new Set(person.live.map((live) => channelName(channels, live.channelId)).filter(Boolean))].join(", ");
    const arriving = turn && move?.phase === "in" && !reduced;
    const seated = turn && !arriving;
    let state;
    if (seated) state = turn.state === "unknown" ? "unknown" : "working";
    else if (!turn && move?.phase === "done") state =
        move.outcome === "error" ? "failed" : move.outcome === "stopped" ? "stopped" : move.outcome === "unknown" ? "unknown" : "done";
    else if (!turn && person.mark) state = person.mark;
    else state = "empty";
    const typing = seated && state === "working" && typingStep(trail?.latest);
    const caption = turn ? where || "In a turn" : restingLine(person, today);
    const art = (sprite) => deskArt(state, dark, look, sprite);
    const width = 60 * scale;
    const height = 46 * scale;
    return h(
      "button",
      {
        type: "button",
        className: "po-desk",
        "data-picked": picked ? "" : undefined,
        "aria-pressed": picked,
        onClick: onOpen,
        "aria-label": `${person.name}: ${turn ? `working on ${line || "a turn"}` : caption}`,
      },
      h(
        "span",
        { className: "po-bslot" },
        seated && h(Bubble, { key: turn.id, turn, step: trail?.latest, line, more, now, small, reduced }),
      ),
      h(
        "span",
        { ref: stationRef, className: "po-station", style: { "--s": scale }, "aria-hidden": true },
        seated
          ? h(
              "span",
              {
                className: "po-frames",
                "data-typing": typing && !reduced ? "" : undefined,
                "data-fade": reduced && move?.phase === "in" ? "" : undefined,
              },
              h(Art, { svg: art(BIG_BACK), width, height }),
              h(Art, { svg: art(BIG_BACK_TYPE), width, height, className: "po-frameB" }),
            )
          : h(Art, { svg: art(null), width, height }),
        seated && state === "working" && h(Screen, { calls: trail?.calls ?? [], small }),
        !turn &&
          move?.phase === "done" &&
          h(Art, {
            svg: personArt(BIG_FRONT, dark, look),
            width: 12 * scale,
            height: 23 * scale,
            className: "po-beside",
            style: { left: `${40 * scale}px`, top: `${23 * scale}px` },
          }),
      ),
      h("span", { className: "po-name text-body-sm" }, person.name),
      h("span", { className: "po-cap text-caption text-subtle", "data-mark": turn ? undefined : person.mark }, caption),
    );
  }

  function Bubble({ turn, step, line, more, now, small, reduced }) {
    const elapsed = h("span", { className: "po-el" }, clock(now - turn.start));
    const [glyph, verb, rest] = stepParts(step, turn);
    const stepKey = step ? `${step.call ?? ""}:${step.at}` : "none";
    if (small)
      return h(
        "span",
        { className: "po-bubble text-caption", "data-small": "", "data-pop": reduced ? undefined : "" },
        icon(glyph, 12),
        h("span", { className: "po-ell" }, verb),
        elapsed,
      );
    return h(
      "span",
      { className: "po-bubble text-caption", "data-pop": reduced ? undefined : "" },
      h("span", { className: "po-bline" }, line || (turn.root ? "…" : "A turn outside a thread")),
      h(
        "span",
        { key: stepKey, className: "po-bstep", "data-swap": reduced ? undefined : "" },
        icon(glyph, 12),
        h("b", null, verb),
        rest && h("span", { className: "po-ell" }, rest),
        elapsed,
      ),
      more > 0 && h("span", { className: "po-more" }, `+${more} turn${more === 1 ? "" : "s"}`),
    );
  }

  // The monitor: the turn's last few tool calls, newest at the bottom with
  // the cursor.
  function Screen({ calls, small }) {
    const shown = calls.filter((call) => !STEP_ONLY.has(call.kind)).slice(small ? -3 : -4);
    return h(
      "span",
      { className: "po-screen", "data-small": small ? "" : undefined },
      shown.map((call, index) => {
        const current = index === shown.length - 1;
        return h(
          "span",
          { key: call.call || `${call.at}:${index}`, className: "po-sline", "data-cur": current ? "" : undefined },
          icon(STEP_ICONS[call.kind] ?? "dots", small ? 9 : 10),
          !small && h("span", { className: "po-ell" }, monitorText(call)),
          current && !small && h("span", { className: "po-cursor" }),
        );
      }),
    );
  }

  function Standing({ person, move, now, today, dark, reduced, scale, spotRef, onOpen }) {
    const look = React.useMemo(() => looks(person.pubkey), [person.pubkey]);
    const ended = person.latest?.endedAt;
    const mug = !ended || now - ended >= MUG_MS;
    const away = move && (move.phase === "done" || (move.phase === "out" && !reduced));
    const width = 12 * scale;
    const height = 23 * scale;
    return h(
      "button",
      {
        type: "button",
        className: "po-person",
        "data-away": away ? "" : undefined,
        "data-fade": reduced && move?.phase === "out" ? "" : undefined,
        onClick: onOpen,
        title: `${person.name}: ${restingLine(person, today)}`,
      },
      h(
        "span",
        { ref: spotRef, className: "po-frames", "data-blink": reduced ? undefined : "", style: { "--po-blink": `${4 + (look.seed % 2000) / 1000}s` } },
        h(Art, { svg: personArt(mug ? BIG_MUG : BIG_FRONT, dark, look), width, height }),
        !reduced && h(Art, { svg: personArt(mug ? BIG_MUG_BLINK : BIG_BLINK, dark, look), width, height, className: "po-frameB" }),
      ),
      h("span", { className: "po-tag text-caption" }, tagMark(person.mark), person.name),
    );
  }

  // A figure walking between the lounge and a desk, two frames at 8 a second.
  function Walker({ person, phase, dark, scale, path }) {
    const element = React.useRef(null);
    const look = React.useMemo(() => looks(person.pubkey), [person.pubkey]);
    const width = 12 * scale;
    const height = 23 * scale;
    React.useLayoutEffect(() => {
      const target = element.current;
      const points = path(person.pubkey, phase);
      if (!target || !points || typeof target.animate !== "function") {
        if (target) target.style.display = "none";
        return;
      }
      const lengths = points.slice(1).map((point, index) => Math.hypot(point.x - points[index].x, point.y - points[index].y));
      const total = lengths.reduce((sum, length) => sum + length, 0) || 1;
      let run = 0;
      const frames = points.map((point, index) => {
        if (index) run += lengths[index - 1];
        return { offset: run / total, transform: `translate(${point.x - width / 2}px, ${point.y - height}px)` };
      });
      const animation = target.animate(frames, { duration: WALK_MS, fill: "forwards", easing: "linear" });
      return () => animation.cancel();
    }, []);
    return h(
      "span",
      { ref: element, className: "po-walker po-frames", "data-walking": "", "aria-hidden": true },
      h(Art, { svg: personArt(BIG_WALK1, dark, look), width, height }),
      h(Art, { svg: personArt(BIG_WALK2, dark, look), width, height, className: "po-frameB" }),
    );
  }

  // ---- The activity panel ------------------------------------------------------

  // The side panel's width in rem, kept for this browser.
  function usePanelWidth() {
    const [width, setWidth] = React.useState(() => {
      const saved = Number(globalThis.localStorage?.getItem(PANEL_KEY));
      return Number.isFinite(saved) && saved >= PANEL_MIN && saved <= PANEL_MAX ? saved : PANEL_REM;
    });
    const set = React.useCallback((next) => {
      const rem = Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, next)) * 4) / 4;
      setWidth(rem);
      try {
        globalThis.localStorage?.setItem(PANEL_KEY, String(rem));
      } catch {}
    }, []);
    return [width, set];
  }

  // The drag handle on the panel's left edge: drag, arrow keys, or
  // double-click back to the default width.
  function Grip({ width, onWidth }) {
    const [state, setState] = React.useState("rest");
    const drag = (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const x0 = event.clientX;
      const w0 = width;
      const target = event.currentTarget;
      target.setPointerCapture?.(event.pointerId);
      setState("drag");
      const move = (next) => onWidth(w0 + (x0 - next.clientX) / rem);
      const up = () => {
        target.removeEventListener("pointermove", move);
        target.removeEventListener("pointerup", up);
        target.removeEventListener("pointercancel", up);
        setState("rest");
      };
      target.addEventListener("pointermove", move);
      target.addEventListener("pointerup", up);
      target.addEventListener("pointercancel", up);
    };
    const key = (event) => {
      const step = event.shiftKey ? 4 : 1;
      if (event.key === "ArrowLeft") onWidth(width + step);
      else if (event.key === "ArrowRight") onWidth(width - step);
      else if (event.key === "Home") onWidth(PANEL_MIN);
      else if (event.key === "End") onWidth(PANEL_MAX);
      else return;
      event.preventDefault();
    };
    return h(
      "div",
      {
        className: "po-grip",
        role: "separator",
        tabIndex: 0,
        "aria-orientation": "vertical",
        "aria-label": "Resize panel",
        "aria-valuemin": PANEL_MIN,
        "aria-valuemax": PANEL_MAX,
        "aria-valuenow": width,
        "data-state": state,
        onPointerDown: drag,
        onDoubleClick: () => onWidth(PANEL_REM),
        onKeyDown: key,
      },
      h("span", { className: "po-gripTip buzz-popover-popup text-caption" }, "Drag to resize"),
      h("i", null),
    );
  }

  function Panel({ person, session, book, channels, now, today, dark, sheet, onClose }) {
    const look = React.useMemo(() => looks(person.pubkey), [person.pubkey]);
    const lead = leadTurn(book, person);
    const where = [...new Set(person.live.map((turn) => channelName(channels, turn.channelId)).filter(Boolean))].join(", ");
    const state = person.live.length
      ? [person.live.length === 1 ? "In a turn" : `In ${person.live.length} turns`, where].filter(Boolean).join(" · ")
      : restingLine(person, today);
    React.useEffect(() => {
      const onKey = (event) => event.key === "Escape" && onClose();
      globalThis.addEventListener?.("keydown", onKey);
      return () => globalThis.removeEventListener?.("keydown", onKey);
    }, [onClose]);
    return h(
      "aside",
      { className: "po-panel", "data-sheet": sheet ? "" : undefined, "aria-label": `${person.name}'s activity` },
      h(
        "div",
        { className: "po-phead" },
        h("span", { className: "po-avatar" }, h(Art, { svg: personArt(BIG_HEAD, dark, look), width: 12 * 3, height: 9 * 3 })),
        h(
          "div",
          { className: "po-pwho" },
          h("b", { className: "text-body" }, person.name),
          h("span", { className: "text-caption text-subtle po-ell" }, state),
        ),
        h(IconButton, { label: "Close", onClick: onClose }, icon("x", 16)),
      ),
      h(
        "div",
        { className: "po-acts" },
        lead &&
          h(
            "button",
            {
              type: "button",
              "data-buzz-ui": "",
              className: "buzz-button",
              "data-variant": "subtle",
              "data-size": "sm",
              "data-button-shape": "capsule",
              onClick: () => openThread(lead),
            },
            h("span", { className: "buzz-button-label po-bl" }, icon("message-circle", 14), lead.root ? "Open thread" : "Open channel"),
          ),
        h(
          "button",
          {
            type: "button",
            "data-buzz-ui": "",
            className: "buzz-button",
            "data-variant": "plain",
            "data-size": "sm",
            "data-button-shape": "capsule",
            onClick: () => openAgent(person.pubkey),
          },
          h("span", { className: "buzz-button-label po-bl" }, icon("user", 14), "Open in Agents"),
        ),
      ),
      h(
        "div",
        { className: "po-cards" },
        person.live.length
          ? person.live.map((turn) => h(TurnCard, { key: turn.id, turn, session, book, channels, now }))
          : h("p", { className: "text-body-sm text-subtle po-m0" }, "Not in a turn. Its steps show here while it works."),
      ),
    );
  }

  function TurnCard({ turn, session, book, channels, now }) {
    const line = useRootLine(session, turn.channelId, turn.root);
    const calls = [...(book?.trail(turn.agent, turn.id)?.calls ?? [])].reverse();
    const unknown = turn.state === "unknown";
    return h(
      "article",
      { className: "po-card" },
      h(
        "div",
        { className: "text-body po-cardHead", "data-status": unknown ? "unknown" : "working" },
        icon(unknown ? "help-circle" : "dots", 16),
        h("span", { className: "po-cardState" }, unknown ? "Status unknown" : "Working"),
        channelName(channels, turn.channelId) && h("span", { className: "po-cardState" }, channelName(channels, turn.channelId)),
        h("span", { className: "po-cardSubject" }, `· ${line || (turn.root ? "Thread" : "Outside a thread")}`),
        h("span", { className: "po-cardMeta" }, clock(now - turn.start)),
      ),
      calls.length > 0 && h("p", { className: "text-body po-session" }, "Newest first"),
      calls.map((call, index) => {
        const [glyph, verb, rest] = stepParts(call, turn);
        return h(
          "div",
          { key: call.call || `${call.at}:${index}`, className: "po-callRow", "data-status": call.status === "failed" ? "failed" : undefined },
          icon(glyph, 16),
          h("span", { className: "po-callText" }, h("span", { className: "text-body po-callVerb" }, verb), rest && h("span", { className: "po-callRest" }, ` ${rest}`)),
          h("time", { className: "text-body po-callAt" }, shortTime(call.at)),
        );
      }),
    );
  }

  // ---- Day -------------------------------------------------------------------

  function DayView({ session, book, people, channels, dark, small }) {
    const [rangeId, setRangeId] = React.useState("1h");
    // The window's end (or, for 24 h, a time inside its day); none while it
    // follows now.
    const [anchor, setAnchor] = React.useState();
    const [picked, setPicked] = React.useState();
    const [tip, setTip] = React.useState();
    const now = useClock(true, rangeId === "24h" ? 30_000 : 5000);
    const today = startOfDay(now);
    const range = RANGES.find((one) => one.id === rangeId) ?? RANGES[1];
    const whole = range.id === "24h";
    const from = whole ? startOfDay(anchor ?? now) : (anchor ?? now) - range.ms;
    const to = whole ? from + DAY_MS : (anchor ?? now);
    const length = to - from;
    const oldest = now - KEEP_MS;
    const spans = book.spans(from, to, now);
    const rows = people.map((person) => {
      const turns = person.turns
        .map((turn) => ({ ...turn, end: turnEnd(turn, now) }))
        .filter((turn) => turn.end > from && turn.start < to);
      return { person, turns: lanes(turns), total: unionLength(turns, from, to) };
    });
    const threads = new Map();
    for (const { person, turns } of rows)
      for (const turn of turns) {
        const key = threadKey(turn);
        let thread = threads.get(key);
        if (!thread) {
          thread = { key, channelId: turn.channelId, root: turn.root, first: turn.start, total: 0, by: new Map() };
          threads.set(key, thread);
        }
        thread.first = Math.min(thread.first, turn.start);
        const part = clip(turn, from, to);
        thread.total += part;
        thread.by.set(person.name, (thread.by.get(person.name) ?? 0) + part);
      }
    const colours = threadColours([...threads.values()].sort((a, b) => a.first - b.first).map((thread) => thread.key));
    const pickedRow = picked && rows.find((row) => row.person.pubkey === picked);
    const shown = [...threads.values()]
      .filter((thread) => !pickedRow || pickedRow.turns.some((turn) => threadKey(turn) === thread.key))
      .sort((a, b) => b.total - a.total);
    const turnCount = rows.reduce((sum, row) => sum + row.turns.length, 0);
    const busy = rows.reduce((sum, row) => sum + row.total, 0);
    const dayWord = (at) => (startOfDay(at) === today ? "Today" : dayLabel(at));
    const label = whole ? dayWord(from) : `${dayWord(from)}, ${time(from)} – ${time(to)}`;
    const nowAt = now >= from && now < to ? (now - from) / length : undefined;
    const live = anchor === undefined;
    const pick = (id) => {
      if (id === range.id) return;
      // Keep the moment in view: an earlier day's window ends at its end, and
      // a window ending at midnight belongs to the day before.
      if (id !== "24h" && whole) setAnchor(live || from === today ? undefined : Math.min(from + DAY_MS, now));
      if (id === "24h" && !live) setAnchor(startOfDay(anchor - 1) === today ? undefined : anchor - 1);
      setRangeId(id);
      setTip(undefined);
    };
    const step = (by) => {
      setTip(undefined);
      if (whole) {
        const day = shiftDay(from, by);
        return setAnchor(day >= today ? undefined : day + DAY_MS / 2);
      }
      const end = to + by * range.ms;
      setAnchor(end >= now ? undefined : end);
    };
    const ticks = [0, 1, 2, 3, 4].map((index) => ({
      at: index / 4,
      label: whole ? `${String(index * 6).padStart(2, "0")}:00` : time(from + (index * length) / 4),
    }));
    return h(
      "div",
      { className: "po-day", "data-small": small ? "" : undefined },
      h(
        "div",
        { className: "po-dbar" },
        h(IconButton, { label: "Earlier", disabled: from <= oldest, onClick: () => step(-1) }, icon("chevron-left", 16)),
        h("span", { className: "text-body-sm po-dlabel" }, label),
        !small && h("span", { className: "text-caption text-subtle po-sum" }, `${plural(turnCount, "turn")} · ${clock(busy)} busy`),
        h(IconButton, { label: "Later", disabled: live, onClick: () => step(1) }, icon("chevron-right", 16)),
        h(
          "div",
          { "data-buzz-ui": "", className: "buzz-tabs po-ranges", "data-variant": "pills", "data-size": "sm" },
          h(
            "div",
            { className: "buzz-tabs-list", role: "tablist", "aria-label": "Range" },
            RANGES.map((one) =>
              h(
                "button",
                {
                  key: one.id,
                  type: "button",
                  role: "tab",
                  className: "buzz-tabs-tab",
                  "aria-selected": one.id === range.id,
                  "data-selected": one.id === range.id ? "" : undefined,
                  onClick: () => pick(one.id),
                },
                one.label,
              ),
            ),
          ),
        ),
      ),
      !whole && h(Overview, { book, people, from, to, now, onPick: (end) => setAnchor(end >= now ? undefined : end), range }),
      h(
        "div",
        { className: "po-hours text-caption text-subtle", "aria-hidden": true },
        ticks.map((tick) => h("span", { key: tick.at, style: { left: pct(tick.at) } }, tick.label)),
      ),
      h(
        "div",
        { className: "po-strips" },
        rows.map(({ person, turns, total }) => {
          const two = turns.some((turn) => turn.lane === 1);
          return h(
            "div",
            { key: person.pubkey, className: "po-srow", "data-picked": picked === person.pubkey ? "" : undefined },
            h(
              "button",
              {
                type: "button",
                className: "po-who",
                onClick: () => setPicked(picked === person.pubkey ? undefined : person.pubkey),
                "aria-pressed": picked === person.pubkey,
              },
              h(Head, { person, dark }),
              h(
                "span",
                { className: "po-wt" },
                h("span", { className: "text-body-sm po-ell" }, person.name),
                h("span", { className: "text-caption text-subtle po-ell" }, rowStatus(person, turns, whole, small, today)),
              ),
            ),
            h(
              "div",
              { className: "po-strip", "data-lanes": two ? "" : undefined, "data-whole": whole ? "" : undefined },
              closedSpans(spans, from, to, now).map(([start, end]) =>
                h("span", { key: start, className: "po-closed", style: place(start, end, from, length) }),
              ),
              nowAt !== undefined && h("span", { className: "po-future", style: { left: pct(nowAt) } }),
              turns.map((turn) =>
                h(StripTurn, {
                  key: turnKey(turn.agent, turn.id),
                  turn,
                  person,
                  from,
                  length,
                  whole,
                  two,
                  channels,
                  colour: colours.get(threadKey(turn)),
                  onTip: small ? undefined : setTip,
                }),
              ),
              nowAt !== undefined && h("span", { className: "po-now", style: { left: pct(nowAt) } }),
              tip && tip.agent === person.pubkey && h(Tip, { tip, session, channels }),
            ),
            h("span", { className: "text-body-sm po-tot" }, clock(total)),
          );
        }),
      ),
      whole &&
        h(
          "p",
          { className: "text-caption text-subtle po-m0 po-note" },
          "At 24 h a 40 s turn is under 1 px, so each is drawn at least 1 px wide: the strip reads as when an agent was busy, not how long. Pick 1 h or 15 min for the turns themselves.",
        ),
      h(
        "div",
        { className: "po-legend text-caption text-subtle" },
        h("span", null, h("i", { className: "po-k", style: { background: PALETTE[0] } }), "Turn, coloured by thread"),
        h("span", null, h("i", { className: "po-k po-kl" }), "Running now"),
        h("span", null, h("i", { className: "po-k po-kf" }), "Failed"),
        h("span", null, h("i", { className: "po-k po-ks" }), "Stopped"),
        h("span", null, h("i", { className: "po-k po-ki" }), "Idle"),
        h("span", null, h("i", { className: "po-k po-kc" }), "Buzz closed on this device: no record"),
      ),
      h(
        "section",
        { className: "po-threads" },
        h("p", { className: "text-label po-m0" }, pickedRow ? `${pickedRow.person.name}: ${range.threads.toLowerCase()}` : range.threads),
        !shown.length && h("p", { className: "text-body-sm text-subtle po-m0" }, "No turns in this window. Pick a longer range, or step back with the arrows."),
        shown.map((thread) =>
          h(ThreadRow, { key: thread.key, thread, session, channels, colour: colours.get(thread.key), picked: pickedRow, from, to }),
        ),
      ),
    );
  }

  // The window's day in 15-minute slots, a bar for the turns that started in
  // each, with the window marked. Click to move the window there.
  function Overview({ book, people, from, to, now, onPick, range }) {
    const dayFrom = startOfDay(to - 1);
    const counts = new Array(96).fill(0);
    const mine = new Set(people.map((person) => person.pubkey));
    for (const turn of book.turns())
      if (mine.has(turn.agent) && turn.start >= dayFrom && turn.start < dayFrom + DAY_MS)
        counts[Math.min(95, Math.floor((turn.start - dayFrom) / (15 * 60_000)))] += 1;
    const most = Math.max(1, ...counts);
    const spans = book.spans(dayFrom, dayFrom + DAY_MS, now);
    const onClick = (event) => {
      const box = event.currentTarget.getBoundingClientRect();
      const at = dayFrom + ((event.clientX - box.left) / box.width) * DAY_MS;
      onPick(Math.min(now, dayFrom + DAY_MS, Math.max(dayFrom + range.ms, at + range.ms / 2)));
    };
    return h(
      "div",
      { className: "po-ov" },
      h(
        "div",
        { className: "po-ovbars", onClick, title: "Click to move the window" },
        counts.map((count, slot) =>
          h("i", {
            key: slot,
            style:
              dayFrom + slot * 15 * 60_000 > now
                ? { visibility: "hidden" }
                : { height: `${4 + (18 * count) / most}px`, opacity: count ? undefined : 0.25 },
          }),
        ),
        closedSpans(spans, dayFrom, dayFrom + DAY_MS, now).map(([start, end]) =>
          h("span", { key: start, className: "po-closed", style: place(start, end, dayFrom, DAY_MS) }),
        ),
        h("span", { className: "po-brush", style: place(Math.max(from, dayFrom), to, dayFrom, DAY_MS) }),
      ),
      h(
        "div",
        { className: "po-ovhours text-caption text-subtle", "aria-hidden": true },
        ["00", "06", "12", "18", "24"].map((hour) => h("span", { key: hour }, hour)),
      ),
    );
  }

  function StripTurn({ turn, person, from, length, whole, two, colour, onTip }) {
    const start = Math.max(turn.start, from);
    const end = Math.min(turn.end, from + length);
    const mark = turn.outcome === "error" ? "failed" : turn.outcome === "stopped" ? "stopped" : undefined;
    const running = turn.state === "working";
    const show = () => onTip?.({ agent: person.pubkey, name: person.name, turn, left: (end - from) / length });
    return h(
      "span",
      {
        className: "po-turn",
        "data-live": running ? "" : undefined,
        "data-sliver": whole ? "" : undefined,
        "data-partial": turn.partial ? "" : undefined,
        "data-lane": two ? String(turn.lane + 1) : undefined,
        style: { ...place(start, Math.max(end, start), from, length), background: colour },
        tabIndex: onTip ? 0 : undefined,
        onMouseEnter: show,
        onFocus: show,
        onMouseLeave: () => onTip?.(undefined),
        onBlur: () => onTip?.(undefined),
      },
      mark && h("span", { className: "po-tmark", "data-mark": mark }),
    );
  }

  function Tip({ tip, session, channels }) {
    const { turn } = tip;
    const line = useRootLine(session, turn.channelId, turn.root);
    const outcome = turn.endedAt ? (OUTCOMES[turn.outcome] ?? "ended") : turn.state === "working" ? "running" : "status unknown";
    const detail = [
      tip.name,
      channelName(channels, turn.channelId),
      `${turn.partial ? "already running" : time(turn.start)}–${turn.endedAt ? time(turn.endedAt) : "now"}`,
      span(turn.end - turn.start),
      outcome,
    ]
      .filter(Boolean)
      .join(" · ");
    const right = tip.left > 0.6;
    return h(
      "div",
      {
        "data-buzz-ui": "",
        className: "buzz-popover-popup po-tip text-caption",
        role: "tooltip",
        style: right ? { right: `calc(${pct(1 - tip.left)} + 10px)` } : { left: `calc(${pct(tip.left)} + 10px)` },
      },
      h("b", { className: "text-body-sm" }, line || (turn.root ? "Thread" : "Outside a thread")),
      h("span", { className: "text-subtle" }, detail),
    );
  }

  function ThreadRow({ thread, session, channels, colour, picked, from, to }) {
    const line = useRootLine(session, thread.channelId, thread.root);
    const mine = picked && picked.turns.filter((turn) => threadKey(turn) === thread.key);
    const who = [...thread.by.entries()].sort((a, b) => b[1] - a[1]).map(([name, ms]) => `${name} ${span(ms)}`).join(", ");
    return h(
      "div",
      { className: "po-thread text-body-sm", title: who },
      h("span", { className: "po-sw", style: { background: colour } }),
      h("span", { className: "po-ell" }, line || (thread.root ? "Thread" : "Outside a thread")),
      h("span", { className: "text-caption text-subtle po-threadCh" }, channelName(channels, thread.channelId)),
      h("span", { className: "po-tot" }, clock(mine ? mine.reduce((sum, turn) => sum + clip(turn, from, to), 0) : thread.total)),
    );
  }

  function Head({ person, dark }) {
    const look = React.useMemo(() => looks(person.pubkey), [person.pubkey]);
    return h(Art, { svg: personArt(BIG_HEAD, dark, look), width: 12 * 2, height: 9 * 2 });
  }

  // A pixel-art SVG as an image: cached markup, so a re-render each second
  // costs nothing.
  function Art({ svg, width, height, className, style, stretch }) {
    return h("img", {
      src: svg,
      width: stretch ? undefined : width,
      height,
      alt: "",
      draggable: false,
      className: ["po-art", className].filter(Boolean).join(" "),
      style: stretch ? { width: "100%", height, ...style } : style,
    });
  }

  function IconButton({ label, children, ...props }) {
    return h(
      "button",
      {
        type: "button",
        "data-buzz-ui": "",
        className: "buzz-button",
        "data-variant": "plain",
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

  // A failed agent keeps a red ! on its name tag; a stopped one a grey square.
  function tagMark(mark) {
    if (mark === "failed") return h("b", { className: "po-tagMark", "data-mark": "failed", "aria-label": "Failed" }, "!");
    if (mark === "stopped") return h("span", { className: "po-tagMark", "data-mark": "stopped", "aria-label": "Stopped" }, icon("square", 11));
    return null;
  }

  // A Day row's status: what it is doing now, or for 24 h its turn count; on
  // a narrow page a mark and a time.
  function rowStatus(person, turns, whole, small, today) {
    if (small) {
      const mark = person.live.length ? "live" : person.mark ?? "idle";
      const at = person.live.length ? "Now" : person.latest ? time(person.latest.endedAt) : "—";
      return h(React.Fragment, null, h("i", { className: "po-dot", "data-mark": mark }), at);
    }
    if (whole) return turns.length ? plural(turns.length, "turn") : "No turns";
    if (person.live.length) return person.live.length === 1 ? "In a turn" : `In ${person.live.length} turns`;
    return restingLine(person, today);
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
// open, and (in memory only) each live turn's trail and feed state. A trail
// is { calls, latest, callAt }: its last tool calls ({ call, at, kind, title,
// status }), its latest step (a call, or thinking or writing), and when its
// newest call began.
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
  const trails = new Map();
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
        turn.outcome ??= terminalOutcome("turn_completed", live.outcome);
        trails.delete(id);
        touched = true;
      }
    }
    // Tool calls are only for turns the feed still runs; a turn that went
    // quiet or dropped out of the feed loses its trail.
    for (const id of trails.keys()) if (states.get(id) !== "working") trails.delete(id);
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
      trails.delete(id);
    } else if (kind === "turn_error" || kind === "agent_panic") {
      turn.endedAt ??= at;
      turn.outcome = "error";
      trails.delete(id);
    } else if (kind === "acp_read" && str(payload.method) === "session/update" && !turn.endedAt) {
      const update = object(object(payload.params)?.update) ?? {};
      const type = str(update.sessionUpdate);
      let trail = trails.get(id);
      if (!trail) {
        trail = { calls: [], latest: undefined, callAt: undefined };
        trails.set(id, trail);
      }
      if (type === "tool_call" || type === "tool_call_update") {
        const call = str(update.toolCallId);
        let entry = call ? trail.calls.find((one) => one.call === call) : undefined;
        if (!entry) {
          entry = { call, at, kind: "", title: "", status: "" };
          trail.calls.push(entry);
          if (trail.calls.length > CALL_LIMIT) trail.calls.shift();
          trail.callAt = Math.max(trail.callAt ?? -Infinity, at);
        }
        entry.kind = str(update.kind) || entry.kind;
        entry.title = (str(update.title) || entry.title).slice(0, 160);
        entry.status = str(update.status) || entry.status;
        trail.latest = entry;
      } else if (type === "agent_thought_chunk") {
        if (trail.latest?.kind !== "think") trail.latest = { at, kind: "think", title: "Thinking" };
      } else if (type === "agent_message_chunk" && trail.latest?.kind !== "reply")
        trail.latest = { at, kind: "reply", title: "Writing" };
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
    trail: (agent, turnId) => trails.get(turnKey(agent, turnId)),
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

// Each turn with a lane: 0, or 1 when it overlaps one already in lane 0.
function lanes(turns) {
  const out = [...turns].sort((a, b) => a.start - b.start);
  let edge = -Infinity;
  for (const turn of out) {
    turn.lane = turn.start < edge ? 1 : 0;
    if (!turn.lane) edge = turn.end;
  }
  return out;
}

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
const place = (start, end, from, length) => ({ left: pct((start - from) / length), width: pct((end - start) / length) });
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


// ---- Colour mode and motion ------------------------------------------------------

const isDark = () => globalThis.document?.documentElement?.getAttribute("data-color-mode") === "dark";
function subscribeColourMode(listener) {
  const root = globalThis.document?.documentElement;
  if (!root || typeof MutationObserver !== "function") return () => {};
  const observer = new MutationObserver(listener);
  observer.observe(root, { attributes: true, attributeFilter: ["data-color-mode"] });
  return () => observer.disconnect();
}
const motionQuery = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
const prefersReducedMotion = () => motionQuery()?.matches ?? false;
function subscribeReducedMotion(listener) {
  const query = motionQuery();
  if (!query?.addEventListener) return () => {};
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

// ---- Steps -----------------------------------------------------------------------

const OUTCOMES = { ended: "completed", error: "failed", stopped: "stopped", unknown: "status unknown" };

// ACP tool kinds to an icon and a verb; thinking and writing have their own.
const STEP_ICONS = {
  read: "eye",
  edit: "pencil",
  delete: "trash",
  move: "pencil",
  search: "search",
  execute: "terminal-2",
  fetch: "world",
  think: "bulb",
  reply: "message",
};
const STEP_VERBS = {
  read: "Read",
  edit: "Edit",
  delete: "Delete",
  move: "Move",
  search: "Search",
  execute: "Run",
  fetch: "Fetch",
  think: "Thinking",
  reply: "Writing",
};
// Steps that are not tool calls, kept off the monitor.
const STEP_ONLY = new Set(["think", "reply"]);

// A step as [icon, verb, the rest of its title].
function stepParts(step, turn) {
  if (!step) return ["dots", turn?.partial ? "Already running" : "Working", ""];
  const verb = STEP_VERBS[step.kind];
  const title = step.title ?? "";
  if (STEP_ONLY.has(step.kind)) return [STEP_ICONS[step.kind], verb, ""];
  if (!verb) return ["dots", title || "Working", ""];
  const rest = title.toLowerCase().startsWith(`${verb.toLowerCase()} `) ? title.slice(verb.length + 1) : title;
  return [STEP_ICONS[step.kind], verb, rest];
}

// The monitor's short line for a tool call: the verb and what it acts on.
function monitorText(call) {
  const [, verb, rest] = stepParts(call);
  if (!rest) return verb;
  if (call.kind === "read" || call.kind === "edit") return `${verb} ${rest.split(/[\\/]/).at(-1)}`;
  if (call.kind === "search") return `${verb} ${rest.split(" for ").at(-1)}`;
  if (call.kind === "execute") return `${verb} ${rest.split(/\s+/).slice(0, 2).join(" ")}`;
  return `${verb} ${rest}`;
}

// Hands on the keys while a tool call is open; at rest between calls.
const typingStep = (step) =>
  Boolean(step && !STEP_ONLY.has(step.kind) && step.status !== "completed" && step.status !== "failed");

// Thread colours, given in order of the thread's first turn in the window.
// Hues sit well apart in both modes, and none is red or pink, so nothing
// running reads as an error.
const PALETTE = ["#4f8cff", "#22b07d", "#f2994a", "#c86bfa", "#a3c93a", "#3cc3e0", "#b8895a", "#8a94ad"];
function threadColours(keys) {
  return new Map(keys.map((key, index) => [key, PALETTE[index % PALETTE.length]]));
}

// ---- Pixel art ---------------------------------------------------------------------
// Grids and rectangles drawn for this plugin, MIT like the repo. One art pixel
// is `scale` CSS pixels (3 on a wide page, 2 on a narrow one). Palette keys:
// H hair, h hair light, S skin, K eyes, T shirt, t shirt fold, P trousers,
// B shoes, M mug.

// Back view, seated, 18 x 17; front view standing, 12 x 22.
const BIG_BACK = [
  "......HHHHHH......",
  "....HHHHHHHHHH....",
  "...HHHhhHHHHHHH...",
  "...HHhhHHHHHHHH...",
  "...HHHHHHHHHHHH...",
  "...HHHHHHHHHHHH...",
  "...SHHHHHHHHHHS...",
  "....HHHHHHHHHH....",
  ".......SSSS.......",
  "....TTTTTTTTTT....",
  "..TTTTTTTTTTTTTT..",
  ".TTTTTTTTTTTTTTTT.",
  ".TTTTTtTTTTtTTTTT.",
  "TTTTTTtTTTTtTTTTTT",
  "TTTTTTTTTTTTTTTTTT",
  "STTTTTTTTTTTTTTTTS",
  "SS..............SS",
];
const BIG_BACK_TYPE = [...BIG_BACK.slice(0, 15), "SSTTTTTTTTTTTTTTSS", ".SS............SS."];
const TOP = [
  "...HHHHHH...",
  "..HHHHHHHH..",
  ".HHHhhHHHHH.",
  ".HHSSSSSSHH.",
  ".HSSSSSSSSH.",
  ".SSKSSSSKSS.",
  ".SSSSSSSSSS.",
  "..SSSSSSSS..",
  "....SSSS....",
  "..TTTTTTTT..",
  ".TTTTTTTTTT.",
  "TTTTTTTTTTTT",
];
const LEGS = ["..PPPPPPPP..", "..PPPPPPPP..", "..PPP..PPP..", "..PPP..PPP..", "..PPP..PPP..", "..BBB..BBB.."];
const BIG_FRONT = [...TOP, "STTTTTTTTTTS", "STTTTTTTTTTS", "STTTTTTTTTTS", ".TTTTTTTTTT.", ...LEGS];
const BIG_BLINK = BIG_FRONT.map((row) => row.replaceAll("K", "S"));
const BIG_MUG = [...TOP, "STTTTTTTTTMM", "STTTTTTTTTMM", "STTTTTTTTTTS", ".TTTTTTTTTT.", ...LEGS];
const BIG_MUG_BLINK = BIG_MUG.map((row) => row.replaceAll("K", "S"));
const BIG_WALK1 = [
  ...TOP,
  "STTTTTTTTTT.",
  "STTTTTTTTTTS",
  ".TTTTTTTTTTS",
  ".TTTTTTTTTT.",
  "..PPPPPPPP..",
  "..PPPPPPPP..",
  "..PPP..PPP..",
  "..PPP..PPP..",
  "..PPP..BBB..",
  "..BBB.......",
];
const BIG_WALK2 = [
  ...TOP,
  ".TTTTTTTTTTS",
  "STTTTTTTTTTS",
  "STTTTTTTTTT.",
  ".TTTTTTTTTT.",
  "..PPPPPPPP..",
  "..PPPPPPPP..",
  "..PPP..PPP..",
  "..PPP..PPP..",
  "..BBB..PPP..",
  ".......BBB..",
];
const BIG_HEAD = TOP.slice(0, 9);
const SPRITE_NAMES = new Map([
  [BIG_BACK, "back"],
  [BIG_BACK_TYPE, "type"],
  [BIG_FRONT, "front"],
  [BIG_BLINK, "blink"],
  [BIG_MUG, "mug"],
  [BIG_MUG_BLINK, "mugBlink"],
  [BIG_WALK1, "walk1"],
  [BIG_WALK2, "walk2"],
  [BIG_HEAD, "head"],
]);

const ART = {
  light: {
    wall: "#e9dfcf", wall2: "#ddd0bb", base: "#b79a76", sky: "#9fd3f2", sky2: "#c9e8fb", frame: "#8a6b4a",
    desk: "#a8754a", desk2: "#87593a", deskTop: "#c18a59", mon: "#3a3d48", chair: "#4b5266", chair2: "#3a4052",
    sofa: "#5a7bb0", sofa2: "#4a6898", leaf: "#4f9a4a", leaf2: "#3b7d39", pot: "#b5653d", counter: "#8f8f9a",
    counter2: "#77777f", screenOff: "#2a2d38", rug: "#cfc4b4", face: "#f3efe6",
  },
  dark: {
    wall: "#2b2f45", wall2: "#252940", base: "#3c3550", sky: "#121a3a", sky2: "#1b2552", frame: "#4a3f5e",
    desk: "#5c4434", desk2: "#47342a", deskTop: "#6e5240", mon: "#16171d", chair: "#3a3f57", chair2: "#2e3246",
    sofa: "#3b4f7a", sofa2: "#314266", leaf: "#3a7a3c", leaf2: "#2c602e", pot: "#7b4a30", counter: "#4a4c5c",
    counter2: "#3c3e4c", screenOff: "#0d0e13", rug: "#33364a", face: "#cfcad8",
  },
};
const SCREENS = { working: "#10233a", unknown: "#3a3d48", failed: "#5a1820", stopped: "#3a3d48", done: "#12321f" };

// Each person's colours and desk prop come from their pubkey.
const HAIR = ["#3b2a20", "#d9a441", "#1d1d24", "#6b3e26", "#b8b8c4", "#9b3b2a", "#2b1d14", "#a0522d"];
const SKIN = ["#f1c7a0", "#e9b48a", "#8d5a3b", "#c98d63", "#f3d2b4", "#f0c09a"];
const SHIRT = ["#4f7cff", "#2fa36b", "#e0567a", "#f08c2e", "#8b5cf6", "#17a2b8", "#ca8a04", "#64748b"];
const PROPS = ["", "mug", "plant"];
function looks(seed) {
  let hash = 2166136261;
  for (const char of String(seed)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  const pick = (list, shift) => list[(hash >>> shift) % list.length];
  return { seed: hash, hair: pick(HAIR, 0), skin: pick(SKIN, 5), shirt: pick(SHIRT, 10), prop: pick(PROPS, 20) };
}
function palette(look, dark) {
  const dim = dark ? 0.82 : 1;
  const hair = shade(look.hair, dim);
  const shirt = shade(look.shirt, dim);
  return {
    H: hair,
    h: shade(hair, 1.25),
    S: shade(look.skin, dim),
    K: "#2a1d17",
    T: shirt,
    t: shade(shirt, 0.82),
    P: dark ? "#2c3044" : "#3a3f55",
    B: "#1b1b1f",
    M: "#d9663f",
  };
}

const rect = (x, y, width, height, fill, extra = "") =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${fill}"${extra}/>`;

// A grid of palette keys, a rectangle per run of one colour.
function grid(rows, x, y, colours) {
  let out = "";
  rows.forEach((row, line) => {
    for (let start = 0; start < row.length; ) {
      let end = start + 1;
      while (end < row.length && row[end] === row[start]) end++;
      const fill = colours[row[start]];
      if (fill) out += rect(x + start, y + line, end - start, 1, fill);
      start = end;
    }
  });
  return out;
}

function shade(hex, factor) {
  const value = hex.replace("#", "");
  const channel = (index) => Math.max(0, Math.min(255, Math.round(parseInt(value.slice(index, index + 2), 16) * factor)));
  return `#${[0, 2, 4].map((index) => channel(index).toString(16).padStart(2, "0")).join("")}`;
}

// SVG markup as a data URL, cached by key.
const artCache = new Map();
function svgArt(key, width, height, draw, extra = "") {
  let url = artCache.get(key);
  if (!url) {
    if (artCache.size > 500) artCache.clear();
    url = `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges"${extra}>${draw()}</svg>`,
    )}`;
    artCache.set(key, url);
  }
  return url;
}

function plant(x, y, A) {
  return (
    rect(x + 1, y + 9, 6, 5, A.pot) +
    rect(x, y + 8, 8, 2, shade(A.pot, 0.8)) +
    grid(["..L.L...", ".LLLLL..", "LLlLLLL.", ".LLLlLLL", "LLLLLLL.", ".LlLLL..", "..LLL...", "...L...."], x, y, {
      L: A.leaf,
      l: A.leaf2,
    })
  );
}

function windowArt(x, y, A, dark) {
  let out = rect(x, y, 34, 18, A.frame) + rect(x + 2, y + 2, 30, 14, A.sky) + rect(x + 2, y + 2, 30, 5, A.sky2);
  if (dark) {
    for (const [sx, sy] of [[6, 5], [14, 9], [25, 4], [28, 11], [10, 12]]) out += rect(x + sx, y + sy, 1, 1, "#e9e6ff");
    out += rect(x + 22, y + 6, 3, 3, "#f3ecc2");
  } else out += rect(x + 6, y + 8, 8, 2, "#ffffff") + rect(x + 8, y + 7, 4, 1, "#ffffff") + rect(x + 20, y + 11, 7, 2, "#f4fbff");
  return out + rect(x + 16, y + 2, 2, 14, A.frame) + rect(x - 1, y + 18, 36, 2, A.base);
}

// The back wall: windows (day or night with the colour mode) and a clock
// that reads local time.
function wallArt(dark, width, now) {
  const at = new Date(now);
  const minute = at.getMinutes();
  const hour = (at.getHours() % 12) + minute / 60;
  return svgArt(`wall:${dark}:${width}:${at.getHours()}:${minute}`, width, 18, () => {
    const A = ART[dark ? "dark" : "light"];
    const count = Math.max(1, Math.floor(width / 90));
    let out = rect(0, 0, width, 18, A.wall) + rect(0, 14, width, 4, A.wall2) + rect(0, 17, width, 1, A.base);
    for (let index = 0; index < count; index++) out += windowArt(Math.round(((index + 0.5) * width) / count) - 17, -3, A, dark);
    out += rect(width - 18, 2, 14, 14, A.frame) + rect(width - 17, 3, 12, 12, A.face);
    for (const [tx, ty] of [[width - 11, 4], [width - 6, 9], [width - 11, 13], [width - 16, 9]]) out += rect(tx, ty, 1, 1, "#9a8f80");
    const hand = (turns, length, fill) => {
      const angle = turns * 2 * Math.PI;
      let pixels = "";
      for (let step = 1; step <= length; step++)
        pixels += rect(width - 11 + Math.round(Math.sin(angle) * step), 9 - Math.round(Math.cos(angle) * step), 1, 1, fill);
      return pixels;
    };
    return out + hand(hour / 12, 3, "#333333") + hand(minute / 60, 5, "#c0392b") + rect(width - 11, 9, 1, 1, "#333333");
  }, ' preserveAspectRatio="none"');
}

// The lounge: sofa, coffee counter with steam, a plant, on a neutral rug.
function loungeArt(dark, width, height) {
  return svgArt(`lounge:${dark}:${width}:${height}:${prefersReducedMotion()}`, width, height, () => {
    const A = ART[dark ? "dark" : "light"];
    let out = rect(2, 18, width - 4, height - 20, A.rug) + rect(4, 20, width - 8, height - 24, shade(A.rug, 0.94));
    out += rect(4, 4, 30, 9, A.sofa) + rect(4, 10, 30, 4, A.sofa2) + rect(2, 7, 3, 7, A.sofa2) + rect(33, 7, 3, 7, A.sofa2);
    out += rect(width - 20, 0, 18, 12, A.counter) + rect(width - 20, 0, 18, 2, A.counter2);
    out += rect(width - 16, 0, 7, 6, "#2b2b30") + rect(width - 14, 2, 3, 1, "#e05a47") + rect(width - 7, 3, 2, 3, "#f4f4f4");
    if (!prefersReducedMotion())
      for (const [sx, sy, delay] of [[width - 7, 1, 0], [width - 6, 0, 0.7]])
        out += `<rect x="${sx}" y="${sy}" width="1" height="1" fill="#ffffff" opacity="0"><animate attributeName="opacity" values="0;.7;0" dur="2s" begin="${delay}s" repeatCount="indefinite"/></rect>`;
    return out + plant(width - 10, height - 15, A);
  });
}

// A desk: the monitor (the HTML screen sits on it), the desk, its prop, the
// chair, and the agent seated in front when `sprite` is given.
function deskArt(state, dark, look, sprite) {
  const name = sprite ? SPRITE_NAMES.get(sprite) : "none";
  return svgArt(`desk:${state}:${dark}:${look.seed}:${name}`, 60, 46, () => {
    const A = ART[dark ? "dark" : "light"];
    const mx = 9;
    let out = rect(mx, 0, 42, 23, A.mon) + rect(mx + 19, 23, 4, 2, A.mon);
    out += rect(mx + 1, 1, 40, 21, SCREENS[state] ?? A.screenOff);
    if (state === "failed") out += rect(mx + 20, 5, 2, 8, "#ff6b6b") + rect(mx + 20, 15, 2, 2, "#ff6b6b");
    if (state === "stopped") out += rect(mx + 17, 7, 8, 8, "#9aa0ad");
    if (state === "unknown")
      out += rect(mx + 18, 5, 6, 2, "#9aa0ad") + rect(mx + 23, 6, 2, 4, "#9aa0ad") + rect(mx + 20, 10, 4, 2, "#9aa0ad") + rect(mx + 20, 15, 2, 2, "#9aa0ad");
    if (state === "done")
      for (const [x, y] of [[16, 11], [17, 12], [18, 13], [19, 12], [20, 11], [21, 10], [22, 9], [23, 8], [24, 7]])
        out += rect(mx + x, y, 2, 2, "#5fe08a");
    const top = 25;
    out += rect(2, top, 56, 3, A.deskTop) + rect(2, top + 3, 56, 9, A.desk) + rect(4, top + 5, 16, 5, A.desk2);
    out += rect(22, top, 16, 1, "#2a2a30");
    out += rect(3, top + 12, 2, 6, A.desk2) + rect(55, top + 12, 2, 6, A.desk2);
    if (look.prop === "mug") out += rect(50, top - 3, 3, 3, "#d9663f") + rect(53, top - 2, 1, 1, "#d9663f");
    if (look.prop === "plant") out += plant(49, top - 12, A);
    const cx = 21;
    if (sprite) {
      out += grid(sprite, cx, top - 1, palette(look, dark));
      out += rect(cx + 2, top + 15, 14, 3, A.chair) + rect(cx + 8, top + 18, 2, 2, A.chair2) + rect(cx + 4, top + 20, 10, 1, A.chair2);
    } else {
      out += rect(cx + 2, top + 6, 14, 10, A.chair) + rect(cx + 3, top + 7, 12, 8, A.chair2) + rect(cx + 2, top + 15, 14, 3, A.chair);
      out += rect(cx + 8, top + 18, 2, 2, A.chair2) + rect(cx + 4, top + 20, 10, 1, A.chair2);
    }
    return out;
  });
}

// A person on their own, with a floor shadow under a full body.
function personArt(rows, dark, look) {
  const width = rows[0].length;
  const full = rows.slice(-2).join("").includes("B");
  const height = rows.length + (full ? 1 : 0);
  return svgArt(`person:${SPRITE_NAMES.get(rows)}:${dark}:${look.seed}`, width, height, () => {
    const shadow = full ? rect(1, rows.length, width - 2, 1, "#000000", ' opacity=".18"') : "";
    return shadow + grid(rows, 0, 0, palette(look, dark));
  });
}

const shortTime = (at) => time(at);

// Tabler icons (MIT), outline paths.
const ICONS = {
  building: ["M3 21l18 0", "M9 8l1 0", "M9 12l1 0", "M9 16l1 0", "M14 8l1 0", "M14 12l1 0", "M14 16l1 0", "M5 21v-16a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v16"],
  "info-circle": ["M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0", "M12 9h.01", "M11 12h1v4h1"],
  "help-circle": ["M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0", "M12 16v.01", "M12 13a2 2 0 0 0 .914 -3.782a1.98 1.98 0 0 0 -2.414 .483"],
  "chevron-left": ["M15 6l-6 6l6 6"],
  "chevron-right": ["M9 6l6 6l-6 6"],
  x: ["M18 6l-12 12", "M6 6l12 12"],
  user: ["M8 7a4 4 0 1 0 8 0a4 4 0 0 0 -8 0", "M6 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2"],
  "message-circle": ["M3 20l1.3 -3.9c-2.324 -3.437 -1.426 -7.872 2.1 -10.374c3.526 -2.501 8.59 -2.296 11.845 .48c3.255 2.777 3.695 7.266 1.029 10.501c-2.666 3.235 -7.615 4.215 -11.574 2.293l-4.7 1"],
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

// Host tokens for text and chrome, so light and dark both work; only the art
// carries its own colours. Classes are prefixed "po-".
const CSS = `
.po-page { position: relative; display: flex; flex-direction: column; gap: var(--space-4); height: 100%; padding: var(--space-panel-inset, var(--space-4)); box-sizing: border-box; overflow: hidden; }
.po-page[data-small] { padding: var(--space-4); }
.po-scroll { display: flex; flex-direction: column; gap: var(--space-3); flex: 1; min-height: 0; overflow: auto; }
.po-m0 { margin: 0; }
.po-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); }
.po-title { display: flex; align-items: center; gap: var(--space-2); }
.po-page .buzz-tabs-list { display: flex; }
.po-tabs .buzz-tabs-tab { flex: none; padding-inline: var(--space-3); }
.po-tabs .buzz-tabs-tab[data-selected] { background: var(--surface-control-selected); box-shadow: var(--shadow-xs); }
.po-ell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.po-icon { flex: none; }
.po-art { display: block; image-rendering: pixelated; user-select: none; }
.po-desk:focus-visible, .po-person:focus-visible, .po-who:focus-visible, .po-turn:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }

.po-body { display: flex; align-items: flex-start; gap: var(--space-4); min-height: 0; }
.po-main { display: flex; flex-direction: column; gap: var(--space-3); flex: 1; min-width: 0; }
.po-foot { display: flex; align-items: center; gap: var(--space-1); }

/* The room */
.po-room { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) 13rem; grid-template-rows: auto 1fr; border: 1px solid var(--border-standard); border-radius: var(--radius-card); overflow: hidden;
  --po-fa: #d8c7a8; --po-fb: #cfbc9a; }
:root[data-color-mode="dark"] .po-room { --po-fa: #2f3247; --po-fb: #2a2d40; }
.po-wall { grid-column: 1 / -1; line-height: 0; }
.po-floor { padding: var(--space-3) var(--space-4) var(--space-4); background: repeating-conic-gradient(var(--po-fa) 0 25%, var(--po-fb) 0 50%) 0 0 / 32px 32px; }
.po-row { --po-gap: var(--space-3); display: grid; grid-template-columns: repeat(auto-fill, minmax(max(var(--po-desk), calc((100% - 2 * var(--po-gap)) / 3)), 1fr)); gap: var(--space-4) var(--po-gap); }
.po-desk { display: flex; flex-direction: column; align-items: center; gap: var(--space-1); min-width: 0; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
.po-desk[data-picked] .po-station { outline: 2px solid var(--border-focus); outline-offset: 4px; border-radius: 6px; }
.po-bslot { display: flex; align-items: flex-end; justify-content: center; width: 100%; min-height: 66px; }
.po-room[data-small] .po-bslot { min-height: 30px; }
.po-bubble { position: relative; display: flex; flex-direction: column; gap: 2px; width: 100%; max-width: calc(var(--po-desk) + 2rem); box-sizing: border-box; padding: var(--space-1) var(--space-2); text-align: left;
  background: var(--surface-elevated); color: var(--text-primary); border: 1px solid var(--border-standard); border-radius: var(--radius-row, 8px); box-shadow: var(--shadow-popover); }
.po-bubble::after { content: ""; position: absolute; left: 50%; bottom: -6px; width: 10px; height: 10px; background: var(--surface-elevated); border-right: 1px solid var(--border-standard); border-bottom: 1px solid var(--border-standard); transform: translateX(-50%) rotate(45deg); }
.po-bline { font-weight: 600; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.po-bstep { display: flex; align-items: center; gap: var(--space-1); min-width: 0; color: var(--text-secondary); }
.po-bstep b { flex: none; color: var(--text-primary); font-weight: 500; }
.po-el { margin-left: auto; flex: none; padding-left: var(--space-1); font-variant-numeric: tabular-nums; color: var(--text-secondary); }
.po-more { align-self: flex-start; padding: 0 var(--space-1); border-radius: 4px; background: var(--surface-inset); color: var(--text-secondary); }
.po-bubble[data-small] { flex-direction: row; align-items: center; gap: 3px; width: auto; padding: 2px 6px; }
.po-station { position: relative; line-height: 0; }
.po-frames { position: relative; display: inline-block; line-height: 0; }
.po-frameB { position: absolute; left: 0; top: 0; opacity: 0; }
.po-frames[data-typing] > .po-frameB { animation: po-flip 1s steps(1) infinite; }
.po-frames[data-typing] > .po-art:first-child { animation: po-flipA 1s steps(1) infinite; }
.po-frames[data-walking] > .po-frameB { animation: po-flip 250ms steps(1) infinite; }
.po-frames[data-walking] > .po-art:first-child { animation: po-flipA 250ms steps(1) infinite; }
.po-frames[data-blink] > .po-frameB { animation: po-blink var(--po-blink, 5s) steps(1) infinite; }
.po-beside { position: absolute; }
.po-screen { position: absolute; left: calc(10px * var(--s)); top: calc(1px * var(--s)); width: calc(40px * var(--s)); height: calc(21px * var(--s)); box-sizing: border-box;
  display: flex; flex-direction: column; justify-content: flex-end; gap: 1px; padding: 3px 5px; overflow: hidden;
  font: 500 9.5px/1.25 var(--font-mono, ui-monospace, monospace); color: #7fb7d9; text-align: left;
  background: linear-gradient(transparent 0 50%, rgba(95, 210, 255, .05) 50%) 0 0 / 100% 3px; }
.po-sline { display: flex; align-items: center; gap: 4px; min-width: 0; opacity: .7; }
.po-sline[data-cur] { opacity: 1; color: #d6f3ff; animation: po-in 120ms ease-out; }
.po-cursor { flex: none; width: 5px; height: 9px; margin-left: 1px; background: #5fd2ff; animation: po-cursor 1s steps(1) infinite; }
.po-screen[data-small] { flex-direction: row; align-items: flex-end; justify-content: center; gap: 3px; padding: 2px 3px; }
.po-name { max-width: 100%; padding: 0 var(--space-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: var(--surface-elevated); color: var(--text-primary); border-radius: var(--radius-chip, 4px); }
.po-cap { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.po-cap[data-mark="failed"] { color: var(--text-danger); }
.po-lounge { grid-row: 2; grid-column: 2; display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-3); background: var(--surface-inset); border-left: 1px solid var(--border-standard); }
.po-loungeArt { max-width: 100%; height: auto; }
.po-people { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-3); align-content: flex-start; }
.po-person { display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
.po-person[data-away] { visibility: hidden; }
.po-tag { display: inline-flex; align-items: center; gap: 2px; max-width: 6rem; padding: 0 var(--space-1); overflow: hidden; white-space: nowrap; background: var(--surface-elevated); color: var(--text-primary); border-radius: var(--radius-chip, 4px); }
.po-tagMark { display: inline-flex; flex: none; }
.po-tagMark[data-mark="failed"] { color: var(--text-danger); font-weight: 700; }
.po-tagMark[data-mark="stopped"] { color: var(--text-subtle); }
.po-walker { position: absolute; left: 0; top: 0; z-index: 4; pointer-events: none; }
.po-room[data-small] { grid-template-columns: minmax(0, 1fr); }
.po-room[data-small] .po-floor { padding: var(--space-2) var(--space-2) var(--space-2) ${WALKWAY_PX}px; }
.po-room[data-small] .po-row { --po-gap: var(--space-1); gap: var(--space-3) var(--po-gap); }
.po-room[data-small] .po-lounge { grid-row: 3; grid-column: 1; flex-direction: row; flex-wrap: wrap; align-items: center; border-left: 0; border-top: 1px solid var(--border-standard); }

/* The activity panel: beside the room, or a sheet over the page */
.po-panel { position: sticky; top: 0; flex: none; display: flex; flex-direction: column; gap: var(--space-3); width: 24rem; max-height: 100%; padding: var(--space-4); box-sizing: border-box; overflow: auto;
  background: var(--surface-elevated); border: 1px solid var(--border-standard); border-radius: var(--radius-container, 12px); box-shadow: var(--shadow-popover); }
.po-pwrap { position: sticky; top: 0; flex: none; display: flex; max-height: 100%; }
.po-pwrap > .po-panel { position: relative; width: 100%; }
.po-grip { position: absolute; z-index: 2; left: -10px; top: 0; bottom: 0; width: 12px; display: flex; align-items: center; justify-content: center; cursor: col-resize; touch-action: none; outline: none; }
.po-grip i { display: block; width: 4px; height: 36px; border-radius: 2px; background: var(--border-standard); }
.po-grip::before { content: ""; position: absolute; top: var(--space-2); bottom: var(--space-2); left: 5px; width: 2px; border-radius: 1px; background: var(--border-focus); opacity: 0; }
.po-grip:hover i, .po-grip:focus-visible i, .po-grip[data-state="drag"] i { background: var(--border-focus); }
.po-grip:hover::before, .po-grip:focus-visible::before, .po-grip[data-state="drag"]::before { opacity: .55; }
.po-gripTip { position: absolute; left: 16px; bottom: var(--space-6, 32px); width: max-content; padding: var(--space-1) var(--space-2); pointer-events: none; opacity: 0; transition: opacity 120ms; }
.po-grip:hover .po-gripTip, .po-grip:focus-visible .po-gripTip { opacity: 1; }
.po-grip[data-state="drag"] .po-gripTip { opacity: 0; }
.po-panel[data-sheet] { position: absolute; z-index: 6; left: 0; right: 0; bottom: 0; top: 38%; width: auto; max-height: none; border-radius: var(--radius-container, 12px) var(--radius-container, 12px) 0 0; }
.po-scrim { position: absolute; z-index: 5; inset: 0; background: rgba(0, 0, 0, .28); }
.po-phead { display: flex; align-items: center; gap: var(--space-2); }
.po-avatar { display: grid; place-items: center; flex: none; width: 32px; height: 32px; overflow: hidden; border-radius: 36%; background: var(--surface-inset); }
.po-pwho { display: flex; flex-direction: column; flex: 1; min-width: 0; }
.po-acts { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.po-bl { display: inline-flex; align-items: center; gap: 6px; }
.po-cards { display: flex; flex-direction: column; gap: var(--space-3); }
.po-card { display: flex; flex-direction: column; gap: var(--space-2); min-width: 0; padding: var(--space-3) var(--space-4); border: 1px solid var(--border-standard); border-radius: var(--radius-lg, 10px); }
.po-cardHead { display: flex; align-items: center; gap: var(--space-2); min-width: 0; min-height: var(--space-7, 28px); margin-inline: calc(-1 * var(--space-2)); padding: var(--space-1) var(--space-2); border-radius: var(--radius-row, 8px); background: var(--affordance-subtle); color: var(--text-secondary); }
.po-cardState { flex: none; font-weight: 600; }
.po-cardSubject { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.po-cardMeta { flex: none; margin-inline-start: auto; font-variant-numeric: tabular-nums; }
.po-session { display: flex; align-items: center; gap: var(--space-3); margin: 0; color: var(--text-subtle); }
.po-session::before, .po-session::after { content: ""; flex: 1; border-block-start: 1px solid var(--border-standard); }
.po-callRow { display: flex; align-items: center; gap: var(--space-2); min-width: 0; min-height: var(--space-7, 28px); color: var(--text-secondary); }
.po-callRow[data-status="failed"], .po-callRow[data-status="failed"] .po-callVerb { color: var(--text-danger); }
.po-callText { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.po-callVerb { color: var(--text-primary); }
.po-callRest { color: var(--text-subtle); }
.po-callAt { flex: none; color: var(--text-subtle); font-variant-numeric: tabular-nums; }

/* Day */
.po-day { display: flex; flex-direction: column; gap: var(--space-3); }
.po-dbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); }
.po-dlabel { min-width: 10rem; text-align: center; font-variant-numeric: tabular-nums; }
.po-sum { margin-left: var(--space-2); font-variant-numeric: tabular-nums; }
.po-ranges { margin-left: auto; }
.po-ov { display: flex; flex-direction: column; gap: 2px; margin: 0 calc(4.5rem + var(--space-2)) 0 calc(9rem + var(--space-2)); }
.po-ovbars { position: relative; display: flex; align-items: flex-end; gap: 1px; height: 24px; cursor: pointer; }
.po-ovbars i { flex: 1; background: var(--text-subtle); opacity: .55; border-radius: 1px; }
.po-brush { position: absolute; top: -3px; bottom: -3px; min-width: 4px; box-sizing: border-box; border: 2px solid var(--border-focus); border-radius: 4px; background: color-mix(in srgb, var(--border-focus) 14%, transparent); }
.po-ovhours { display: flex; justify-content: space-between; }
.po-hours { position: relative; height: 1.2em; margin: 0 calc(4.5rem + var(--space-2)) 0 calc(9rem + var(--space-2)); }
.po-hours span { position: absolute; transform: translateX(-50%); white-space: nowrap; }
.po-hours span:first-child { transform: none; }
.po-hours span:last-child { transform: translateX(-100%); }
.po-strips { display: grid; gap: var(--space-1); }
.po-srow { display: grid; grid-template-columns: 9rem minmax(0, 1fr) 4.5rem; align-items: center; gap: var(--space-2); }
.po-who { display: flex; align-items: center; gap: var(--space-2); min-width: 0; padding: var(--space-half, 2px) var(--space-1); border: 0; border-radius: var(--radius-row, 8px); background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.po-who:hover, .po-srow[data-picked] .po-who { background: var(--interaction-row-hover); }
.po-who .po-art { flex: none; }
.po-wt { display: flex; flex-direction: column; min-width: 0; }
.po-strip { position: relative; height: 24px; border-radius: 6px; background: var(--surface-inset);
  background-image: linear-gradient(90deg, var(--border-standard) 1px, transparent 1px); background-size: 25% 100%; }
.po-srow[data-picked] .po-strip { outline: 2px solid var(--border-focus); }
.po-strip[data-lanes] { height: 34px; }
.po-turn { position: absolute; top: 3px; bottom: 3px; min-width: 4px; border-radius: 3px; }
.po-turn[data-partial] { border-top-left-radius: 0; border-bottom-left-radius: 0; }
.po-turn[data-lane="1"] { top: 3px; bottom: auto; height: 13px; }
.po-turn[data-lane="2"] { top: 18px; bottom: auto; height: 13px; }
.po-turn[data-live] { background-image: repeating-linear-gradient(135deg, rgba(255, 255, 255, .35) 0 3px, transparent 3px 6px); }
.po-turn[data-sliver] { min-width: 1px; border-radius: 0; }
.po-tmark { position: absolute; right: -3px; top: 50%; width: 7px; height: 7px; transform: translateY(-50%); border: 1px solid var(--surface-panel); }
.po-tmark[data-mark="failed"] { background: var(--text-danger); border-radius: 50%; }
.po-tmark[data-mark="stopped"] { background: var(--text-subtle); }
.po-closed { position: absolute; top: 0; bottom: 0; background: repeating-linear-gradient(135deg, transparent 0 3px, var(--border-standard) 3px 5px); }
.po-future { position: absolute; top: 0; bottom: 0; right: 0; box-sizing: border-box; background: var(--surface-panel); border: 1px dashed var(--border-standard); border-left: 0; border-radius: 0 6px 6px 0; }
.po-now { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--border-focus); }
.po-tot { text-align: right; font-variant-numeric: tabular-nums; }
.po-tip { position: absolute; z-index: 3; top: 50%; transform: translateY(-50%); display: flex; flex-direction: column; gap: 2px; width: 17rem; padding: var(--space-2) var(--space-3); box-sizing: border-box; pointer-events: none;
  background: var(--surface-elevated); border: 1px solid var(--border-standard); border-radius: var(--radius-row, 8px); box-shadow: var(--shadow-popover); }
.po-note { margin-left: calc(9rem + var(--space-2)); }
.po-legend { display: flex; flex-wrap: wrap; gap: var(--space-3); }
.po-legend span { display: inline-flex; align-items: center; gap: var(--space-1); }
.po-k { display: inline-block; width: 16px; height: 9px; border-radius: 2px; }
.po-kl { background: #4f8cff repeating-linear-gradient(135deg, rgba(255, 255, 255, .4) 0 2px, transparent 2px 4px); }
.po-kf { width: 9px; border-radius: 50%; background: var(--text-danger); }
.po-ks { width: 9px; background: var(--text-subtle); }
.po-ki { width: 9px; box-sizing: border-box; border: 1.5px solid var(--text-subtle); border-radius: 50%; }
.po-kc { box-sizing: border-box; border: 1px solid var(--border-standard); background: repeating-linear-gradient(135deg, transparent 0 3px, var(--border-standard) 3px 5px); }
.po-dot { display: inline-block; width: 7px; height: 7px; margin-right: 4px; vertical-align: 1px; box-sizing: border-box; }
.po-dot[data-mark="failed"] { background: var(--text-danger); border-radius: 50%; }
.po-dot[data-mark="stopped"] { background: var(--text-subtle); }
.po-dot[data-mark="idle"] { border: 1.5px solid var(--text-subtle); border-radius: 50%; }
.po-dot[data-mark="live"] { width: 12px; border-radius: 2px; background: #4f8cff repeating-linear-gradient(135deg, rgba(255, 255, 255, .45) 0 2px, transparent 2px 4px); }
.po-threads { display: flex; flex-direction: column; gap: var(--space-1); padding: var(--space-3) var(--space-4); border-radius: var(--radius-container, 12px); background: var(--surface-inset); }
.po-thread { display: grid; grid-template-columns: 10px minmax(0, 1fr) auto 4.5rem; align-items: center; gap: var(--space-2); }
.po-sw { width: 10px; height: 10px; border-radius: 3px; }
.po-day[data-small] .po-srow { grid-template-columns: 5.5rem minmax(0, 1fr) 3.6rem; }
.po-day[data-small] .po-ov, .po-day[data-small] .po-hours, .po-day[data-small] .po-note { margin-left: calc(5.5rem + var(--space-2)); margin-right: calc(3.6rem + var(--space-2)); }
.po-day[data-small] .po-ranges { margin-left: 0; }
.po-day[data-small] .po-thread { grid-template-columns: 10px minmax(0, 1fr) 3.6rem; }
.po-day[data-small] .po-threadCh { display: none; }

/* Motion */
.po-bubble[data-pop] { animation: po-pop 150ms ease-out; }
.po-bstep[data-swap] { animation: po-in 120ms ease-out; }
.po-page [data-fade] { animation: po-fade 150ms ease-out; }
@keyframes po-flip { 0% { opacity: 0; } 50% { opacity: 1; } }
@keyframes po-flipA { 0% { opacity: 1; } 50% { opacity: 0; } }
@keyframes po-blink { 0% { opacity: 0; } 96% { opacity: 1; } }
@keyframes po-cursor { 0% { opacity: 1; } 50% { opacity: 0; } }
@keyframes po-pop { from { opacity: 0; transform: translateY(4px) scale(.96); } }
@keyframes po-in { from { opacity: 0; transform: translateY(3px); } }
@keyframes po-fade { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .po-page *, .po-page *::before, .po-page *::after { animation-duration: 1ms !important; animation-iteration-count: 1 !important; }
  .po-page [data-fade] { animation-duration: 150ms !important; }
}
`;
