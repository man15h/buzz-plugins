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
// Motion: a completed turn shows its tick for DONE_MS before the walk back.
// A walk takes WALK_SPEED px a ms, from WALK_MS to WALK_MAX_MS.
const WALK_MS = 1000;
const WALK_MAX_MS = 6000;
const WALK_SPEED = 0.2;
// A visit stays at each desk until that agent writes, or VISIT_MS; a line
// at a busy manager's desk waits up to QUEUE_MS.
const VISIT_MS = 30_000;
const QUEUE_MS = 10 * 60 * 1000;
// Threads read to see who waits on the viewer: each agent's newest
// ASK_THREADS with a turn that ended in the last ASK_MS, at most ASK_VIEWS in
// all. Buzz caps open views at 64 for the whole app.
const ASK_THREADS = 4;
const ASK_MS = 24 * 60 * 60 * 1000;
const ASK_VIEWS = 24;
// Reactions that clear a message waiting on the viewer: thumbs up, check, OK.
const CLEARS = new Set(["👍", "✅", "✔", "☑", "👌", "🆗"]);
// Messages the panel shows from the thread that waits on the viewer.
const LAST_MESSAGES = 4;
// The lobby beside the floor: 24rem, or a 168 px corner when the floor
// needs room.
const LOBBY_PX = 384;
const SLIM_LOBBY_PX = 168;
// The corner lobby at 3x, when the floor keeps its desks a row beside it.
const CORNER3_PX = 224;
// A room this wide may draw at 4x.
const WIDE_PX = 1800;
// The aisles between desk rows, at most and at least.
// A storey: at least this much wall over the desks, and the slab under it.
const WALL_MIN = 56;
const SLAB_PX = 12;
// The open floor: the wall and its baseboard, 32 art px; a desk's tag; the gap over the next row's tag.
const WALL_ART = 32;
const TAG_PX = 18;
// The next row's bar starts here on the desk in front: under every head, over the chair and drawers.
const OVERLAP = 37;
const rowPitch = (scale) => TAG_PX + OVERLAP * scale;
// At most this many bands.
const BANDS = 4;
// The floor over the first row, and under the last.
const FLOOR_PAD = 8;
// The glass over the first row's bar, in art px, and more in a tall window. It runs on down behind
// that row's monitors to the floor, at row 26 of the desk.
const OVER = 26;
const OVER_TALL = 40;
const FOOT = 26;
// One band of lobby furniture, in art px.
const BAND = 44;
const AISLE_MAX = 32;
const AISLE_MIN = 32;
// A desk's seat, in art pixels: the main monitor is six narrower.
const SEAT_MIN = 64;
const DONE_MS = 2000;
// An agent idle this long holds a mug.
const MUG_MS = 10 * 60 * 1000;
// After a turn the screen stays on this long; then the idle poses take turns.
const SCREEN_MS = 5 * 60 * 1000;
const POSE_MS = 2 * 60 * 1000;
const IDLE_POSES = ["hands", "coffee", "pace"];
// Page widths: under SMALL_PX the room is compact; under SHEET_PX the
// activity panel opens as a sheet over the page instead of beside it.
const SMALL_PX = 640;
const SHEET_PX = 720;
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
  // Buzz's shared controls; absent on older hosts, where the plugin draws its
  // own with the host's classes.
  const ui = ctx.reflect?.get?.("ui");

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

  // The first lines of several threads' root messages, by `channel:root`.
  function useRootLines(session, pairs) {
    const ids = pairs.map(([channelId, rootId]) => `${channelId}:${rootId}`).join(",");
    const [lines, setLines] = React.useState(() => new Map());
    React.useEffect(() => {
      if (!session?.thread || !ids) return setLines((current) => (current.size ? new Map() : current));
      const found = new Map();
      const stops = ids.split(",").map((key) => {
        const [channelId, rootId] = key.split(":");
        return readRootLine(session, channelId, rootId, (line) => {
          if (found.get(key) === line) return;
          found.set(key, line);
          setLines(new Map(found));
        });
      });
      return () => stops.forEach((stop) => stop?.());
    }, [session, ids]);
    return lines;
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
    const [info, setInfo] = React.useState(false);
    const [gear, setGear] = React.useState(false);
    const close = React.useCallback(() => setPicked(undefined), []);
    const closeGear = React.useCallback(() => setGear(false), []);
    const listed = React.useMemo(() => cast(roster, book, viewer), [roster, book, book?.version(), viewer]);
    const [settings, setSettings] = useSettings(viewer);
    const profiles = useProfiles(session, listed.map((person) => person.pubkey));
    const people = React.useMemo(() => named(listed, profiles), [listed, profiles]);
    const [asking, crewWait] = useAsking(session, people, viewer);
    const [visits, setVisits] = useVisits(session, people);
    // Waiting on the viewer (asked after a turn, or every live turn waits on
    // an approval) is counted apart from being in a turn.
    const waits = (person) =>
      asking.has(person.pubkey) || (person.live.length > 0 && person.live.every((turn) => book?.trail(turn.agent, turn.id)?.asking));
    const waitingCount = people.filter(waits).length;
    const working = people.filter((person) => person.live.length && !waits(person)).length;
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
        settings,
        profiles,
        asking,
        crewWait,
        visits,
        setVisits,
      });
    else body = h(DayView, { session, book, people, channels, dark, small, waiting: new Set(people.filter(waits).map((person) => person.pubkey)) });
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
              [plural(people.length, "agent"), `${working} in a turn`, waitingCount > 0 && `${waitingCount} ${waitingCount === 1 ? "needs" : "need"} attention`].filter(Boolean).join(" · "),
            ),
        ),
        h(
          "div",
          { className: "po-hright" },
          people.length > 0 &&
            h(
              "span",
              { className: "po-infoWrap", onKeyDown: (event) => event.key === "Escape" && setInfo(false), onBlur: (event) => !event.currentTarget.contains(event.relatedTarget) && setInfo(false) },
              h(IconButton, { label: "About this page", className: "buzz-button po-info", "data-open": info ? "" : undefined, "aria-expanded": info, onClick: () => setInfo(!info) }, icon("info-circle", 18)),
              info && h("p", { className: "po-infoPop text-body-sm po-m0", role: "note" }, "Live from this device while Buzz is open.", h("br"), "Click a desk to see its turns. Click a person for their card."),
            ),
            h(IconButton, { label: "Office settings", className: "buzz-button po-gear", "data-open": gear ? "" : undefined, "aria-expanded": gear, onClick: () => setGear(!gear) }, icon("settings", 18)),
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
      ),
      gear && small && h("div", { className: "po-scrim", onClick: closeGear }),
      gear && h(Settings, { people, settings, onChange: setSettings, dark, small, onClose: closeGear }),
      h("div", { className: "po-scroll", tabIndex: -1 }, body),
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

  // ---- Office settings, profiles, waiting and visits -------------------------

  // Managers and "Leave desk after", kept per viewer in this browser.
  function useSettings(viewer) {
    const key = `${STORE_PREFIX}settings:${viewer ?? ""}`;
    const read = () => {
      try {
        return cleanSettings(JSON.parse(globalThis.localStorage?.getItem(key) ?? "null"));
      } catch {
        return cleanSettings();
      }
    };
    const [settings, setSettings] = React.useState(read);
    React.useEffect(() => setSettings(read()), [key]);
    const update = React.useCallback(
      (patch) =>
        setSettings((current) => {
          const next = cleanSettings({ ...current, ...patch });
          try {
            globalThis.localStorage?.setItem(key, JSON.stringify(next));
          } catch {}
          return next;
        }),
      [key],
    );
    return [settings, update];
  }

  // The role line and pronouns each agent writes to its own profile.
  function useProfiles(session, pubkeys) {
    const profiles = session?.profiles;
    const ids = pubkeys.join(",");
    const [version, setVersion] = React.useState(0);
    React.useEffect(() => {
      if (!profiles || !ids) return;
      const list = ids.split(",");
      let stop;
      try {
        stop = profiles.subscribe?.(() => setVersion((value) => value + 1), list);
        Promise.resolve(profiles.ensure?.(list)).catch(() => {});
      } catch {}
      return () => (typeof stop === "function" ? stop() : undefined);
    }, [profiles, ids]);
    return React.useMemo(() => {
      const out = new Map();
      for (const pubkey of ids ? ids.split(",") : []) out.set(pubkey, profileCard(profiles, pubkey));
      return out;
    }, [profiles, ids, version]);
  }

  // Who waits on the viewer after a turn: in one of the agent's recent
  // threads its last message mentions the viewer, who has neither written
  // there since nor cleared it with a reaction. Read through live thread views
  // while the agent is out of a turn; no text is kept.
  // asking: pubkey -> { at, thread }, the newest such message.
  function useAsking(session, people, viewer) {
    const wanted = askThreads(people, Date.now()).join(",");
    // "pubkey|channelId|root" -> when the message there was sent.
    const [asks, setAsks] = React.useState(() => new Map());
    // The same check with another agent as the one asked, in the thread of the
    // agent's latest turn only.
    const [crewWait, setCrewWait] = React.useState(() => new Map());
    const crewKeys = people.map((person) => person.pubkey).join(",");
    const latestKeys = people.map(latestThread).filter(Boolean).join(",");
    // What the open views' checks read and write between renders.
    // views: entry -> { check, close }.
    const store = React.useRef();
    store.current ??= { views: new Map(), asks, crewWait, latest: new Set(), crew: new Set() };
    React.useEffect(() => {
      const { views } = store.current;
      return () => {
        for (const view of views.values()) view.close();
        views.clear();
      };
    }, [session, viewer]);
    // A thread that stays wanted keeps its view; only added and dropped ones
    // open and close.
    React.useEffect(() => {
      const now = store.current;
      const { views } = now;
      const entries = session?.thread && viewer && wanted ? wanted.split(",") : [];
      now.latest = new Set(latestKeys.split(","));
      now.crew = new Set(crewKeys.split(","));
      const putAsks = (next) => setAsks((now.asks = next));
      const putCrewWait = (next) => setCrewWait((now.crewWait = next));
      for (const [entry, view] of [...views]) {
        if (entries.includes(entry)) continue;
        view.close();
        views.delete(entry);
      }
      // Waits carry over while still wanted: a new view's first snapshot may
      // hold only what the session has cached.
      const asked = new Map([...now.asks].filter(([entry]) => entries.includes(entry)));
      if (asked.size !== now.asks.size) putAsks(asked);
      const still = new Set(entries.filter((entry) => now.latest.has(entry)).map((entry) => entry.split("|")[0]));
      const waits = new Map([...now.crewWait].filter(([pubkey]) => still.has(pubkey)));
      if (waits.size !== now.crewWait.size) putCrewWait(waits);
      for (const entry of entries) {
        // Kept: checked again, as the latest threads or the crew may differ.
        if (views.has(entry)) {
          views.get(entry).check();
          continue;
        }
        const [pubkey, channelId, root] = entry.split("|");
        let view;
        try {
          view = session.thread(channelId, root);
        } catch {
          // Unread, so nothing could clear it.
          if (now.asks.has(entry)) putAsks(new Map([...now.asks].filter(([key]) => key !== entry)));
          continue;
        }
        const check = () => {
          const snapshot = view.snapshot();
          const messages = [snapshot.root, ...(snapshot.replies ?? [])];
          const ready = snapshot.status === "ready";
          const since = askedSince(messages, pubkey, viewer);
          // Shown as soon as it is seen; dropped only by a ready snapshot.
          if ((since || ready) && now.asks.get(entry) !== since) {
            const next = new Map(now.asks);
            if (since) next.set(entry, since);
            else next.delete(entry);
            putAsks(next);
          }
          if (!now.latest.has(entry)) return;
          const onCrew = since ? undefined : crewAskedSince(messages, pubkey, now.crew);
          const before = now.crewWait.get(pubkey);
          if ((onCrew || ready) && (onCrew?.at !== before?.at || onCrew?.who !== before?.who)) {
            const next = new Map(now.crewWait);
            if (onCrew) next.set(pubkey, onCrew);
            else next.delete(pubkey);
            putCrewWait(next);
          }
        };
        const stop = view.subscribe(check);
        const close = () => {
          stop?.();
          view.dispose?.();
        };
        views.set(entry, { check, close });
        view.refresh?.()?.catch?.(() => {});
        check();
      }
    }, [session, viewer, wanted, latestKeys, crewKeys]);
    const asking = React.useMemo(() => {
      const newest = new Map();
      for (const [entry, at] of asks) {
        const [pubkey, channelId, root] = entry.split("|");
        if (!(newest.get(pubkey)?.at >= at)) newest.set(pubkey, { at, thread: threadKey({ channelId, root }) });
      }
      return newest;
    }, [asks]);
    return [asking, crewWait];
  }

  // Visits: a message from one of the viewer's agents that mentions another
  // sends the sender to each mentioned desk in turn. It moves on when that
  // agent writes in the channel, or after VISIT_MS. pubkey -> visit.
  function useVisits(session, people) {
    const mine = React.useRef(new Set());
    mine.current = new Set(people.map((person) => person.pubkey));
    const store = React.useRef(new Map());
    const [, setVersion] = React.useState(0);
    const commit = React.useCallback((next) => {
      store.current = next;
      setVersion((value) => value + 1);
    }, []);
    React.useEffect(() => {
      if (typeof session?.subscribeLive !== "function") return;
      let stop;
      try {
        stop = session.subscribeLive((batch) => {
          const now = Date.now();
          let next;
          for (const event of batch?.events ?? []) {
            if (event?.kind !== 9 || typeof event.pubkey !== "string" || !mine.current.has(event.pubkey)) continue;
            const at = (event.created_at ?? 0) * 1000;
            if (now - at > VISIT_MS) continue;
            const channelId = event.tags?.find((tag) => tag[0] === "h")?.[1];
            next ??= new Map(store.current);
            // The agent being visited answered: the visitor moves on.
            for (const [who, visit] of next)
              if (visit.targets[visit.index] === event.pubkey && visit.channelId === channelId)
                next.set(who, { ...visit, index: visit.index + 1, since: now });
            const targets = [
              ...new Set(
                (event.tags ?? [])
                  .filter((tag) => tag[0] === "p" && tag[1] !== event.pubkey && mine.current.has(tag[1]))
                  .map((tag) => tag[1]),
              ),
            ].slice(0, 4);
            if (targets.length)
              next.set(event.pubkey, { who: event.pubkey, targets, index: 0, since: now, sent: at, channelId, root: threadRootOf(event), line: messageLine(event.content) });
          }
          if (next) commit(next);
        });
      } catch {}
      return () => (typeof stop === "function" ? stop() : undefined);
    }, [session, commit]);
    return [store.current, commit];
  }

  // ---- The office ------------------------------------------------------------

  function OfficeView(props) {
    const { session, book, people, channels, dark, reduced, small, sheet, picked, onPick, onClose, settings, profiles, asking, crewWait, visits, setVisits } = props;
    const now = useClock(true, 1000);
    const today = startOfDay(now);
    const room = React.useRef(null);
    const roomWidth = useWidth(room);
    // The page's height, and how tall the aisles are: they give way down to
    // AISLE_MIN before the page scrolls.
    const [view, setView] = React.useState({ height: 0, aisle: AISLE_MAX });
    const [picks, setPicks] = React.useState(() => new Map());
    const [card, setCard] = React.useState();
    const [panelWidth, setPanelWidth] = usePanelWidth();
    React.useEffect(() => {
      if (!picked) setPicks((current) => (current.size ? new Map() : current));
    }, [picked]);

    const plan = React.useMemo(
      () => floorPlan({ people, book, visits, asking, crewWait, settings, channels, now, today, picks }),
      [people, book, book?.version(), visits, asking, crewWait, settings, channels, now, today, picks],
    );

    // Visits move on after VISIT_MS (a line waits up to QUEUE_MS); a visit
    // past its last desk ends.
    // A visitor that leaves the line for the desk starts its visit then.
    const wasQueued = React.useRef(new Set());
    React.useEffect(() => {
      let changed = false;
      const next = new Map();
      for (const [who, visit] of visits) {
        const limit = plan.queued.has(who) ? QUEUE_MS : VISIT_MS;
        let current = visit;
        if (wasQueued.current.has(who) && !plan.queued.has(who)) {
          current = { ...visit, since: now };
          changed = true;
        } else if (now - visit.since > limit) {
          current = { ...visit, index: visit.index + 1, since: now };
          changed = true;
        }
        if (current.index < current.targets.length && plan.byKey.has(who)) next.set(who, current);
        else changed = true;
      }
      wasQueued.current = new Set(plan.queued);
      if (changed) setVisits(next);
    }, [now]);

    roomLight = lightOf(hourOf(now));
    // The floor's shape: three desks a row (fewer in a narrow room), every
    // desk the same width, its seat and main monitor grown to fill the
    // column. A room too slim for its lobby beside three desks gets the
    // 168 px corner lobby. Other threads show as up to two small monitors and
    // a "+N" chip; when those don't fit three a row at 3x, the chip on the
    // main monitor holds them all, and only then does the floor drop to 2x.
    // A wide room draws at 4x when its rows still fit the page's height.
    const most = Math.max(0, ...[...plan.entries.values()].map((entry) => entry.rest.length - 1));
    // `wide`: the lobby is known to stand below, so the desks may use the whole width.
    const layout = (scale, xmax, wide = false) => {
      const extra = Math.min(xmax, most);
      const chip = false; // +N sits on the second monitor's corner
      // A small room draws DESK_W seats; a wider one grows them from SEAT_MIN.
      let deskPx = (deskWidth(extra, SEAT_MIN) + (chip ? 12 : 0)) * scale;
      const gap = small ? 12 : 24;
      const pad = small ? 24 : 48;
      const lobbyPx = (LOBBY_PX * scale) / 3;
      const fits = (count, width) => count * deskPx + (count - 1) * gap + pad <= width;
      const want = Math.min(3, Math.max(1, people.length));
      const slim = !small && !wide && roomWidth > 0 && !fits(want, roomWidth - lobbyPx);
      const rowsOf = (width) => { let n = small ? 2 : want; while (n > 1 && roomWidth > 0 && !fits(n, width)) n--; return n; };
      // At 4x the corner grows to 3x when the floor keeps its desks a row beside it.
      const corner = slim && scale >= 4 && rowsOf(roomWidth - CORNER3_PX) >= rowsOf(roomWidth - SLIM_LOBBY_PX) ? CORNER3_PX : SLIM_LOBBY_PX;
      const floorWidth = small || wide ? roomWidth : roomWidth - (slim ? corner : lobbyPx);
      const perRow = rowsOf(floorWidth);
      const column = (floorWidth - pad - (perRow - 1) * gap) / perRow / scale - MONITOR_W * extra - (chip ? 12 : 0);
      const seat = !(column > 0) ? DESK_W : Math.max(SEAT_MIN, Math.min(SEAT_MAX, 2 * Math.floor(column / 2)));
      deskPx = (deskWidth(extra, seat) + (chip ? 12 : 0)) * scale;
      const rowCount = Math.ceil(people.length / perRow);
      // Wall, the floor's top padding, and per row its bubble, desk, name
      // tag, caption and the aisle under it at its least.
      const tall = OVER * scale + rowCount * rowPitch(scale) + (DESK_H - OVERLAP) * scale + FLOOR_PAD;
      // What the rows leave: a lobby under them when one band fits, up to three bands.
      const left = view.height - 2 - tall;
      // The view takes some of the height the furniture leaves.
      const free = Math.floor((left - (left >= BAND * scale ? (BAND + 10) : 34) * scale) / scale);
      const over = left >= 3 * BAND * scale ? OVER_TALL : OVER + (small ? 0 : Math.max(0, Math.min(14, free)));
      const glass = over * scale + TAG_PX + FOOT * scale;
      const below = small || left >= BAND * scale;
      const bands = Math.max(1, Math.min(BANDS, Math.floor((left - (over - OVER) * scale) / ((BAND + 6) * scale))));
      // The desks keep their size; the width a lobby below frees goes to the lanes.
      const width = below ? roomWidth - 2 : floorWidth;
      const spare = Math.max(0, width - perRow * deskPx);
      const lane = below && !small ? spare / (perRow + 1) : perRow > 1 ? Math.min(deskPx, (spare - (small ? 12 : 16)) / (perRow - 1)) : 0;
      // Grass runs down every lane, and outside the desks when there is room.
      const side = (width - perRow * deskPx - (perRow - 1) * lane) / 2;
      const lanes = Array.from({ length: perRow + 1 }, (_, index) => (index === 0 ? { x: 0, w: side } : { x: side + index * deskPx + (index - 1) * lane, w: index === perRow ? side : lane })).filter((one) => one.w >= 8 * scale);
      return { scale, over, glass, below, bands, lanes, low: !below && left >= 30 * scale, lane, xmax, floorWidth, deskPx, seat, perRow, slim, corner, want, lobbyPx, rowCount, tall, gap: Math.max(0, lane) };
    };
    const room3 = (shape) => shape.perRow >= shape.want;
    const at3 = layout(small ? 2 : 3, small ? 0 : 1);
    const at4 = !small && view.height > 0 ? layout(4, 1) : undefined;
    // Below WIDE_PX, 4x needs two desks a row and the rows' height.
    const tall4 = at4 && (roomWidth >= WIDE_PX ? room3(at4) : at4.perRow >= 2 && at4.perRow >= Math.min(2, at4.want));
    const chipOnly = !small && !room3(at3) && most > 0 ? layout(3, 0) : undefined;
    // With the lobby below, the whole width is free for second monitors.
    const open3 = !small && most > 0 && !room3(at3) ? layout(3, 1, true) : undefined;
    // The page also holds the line under the room.
    const shape =
      open3 && room3(open3) && open3.below && !(tall4 && at4.tall + 2 <= view.height) ? open3 :
      tall4 && at4.tall + 2 <= view.height ? at4 : small || room3(at3) ? at3 : chipOnly && room3(chipOnly) ? chipOnly : layout(2, 1);
    const { scale, perRow, slim, xmax } = shape;
    // Trees stand where the lanes leave the view open.
    const wide36 = Math.ceil((roomWidth || 900) / scale) * 2;
    const spots = shape.lanes.map(({ x, w }) => Math.round(((x + w / 2) / scale) * 2)).slice(0, 6);
    const view36 = React.useMemo(() => ({ w: wide36, tall: Math.ceil(shape.glass / scale) * 2, over: shape.over * 2, rain: skyOf(dark, now) === "rain", hour: hourOf(now), near: spots }), [wide36, shape.glass, shape.over, scale, skyOf(dark, now), hourOf(now), spots.join()]);
    const scene = useSettled(view36, roomWidth > 0 && view.height > 0);
    const signWidth = Math.ceil(roomWidth / scale) || 300, signHeight = Math.ceil(shape.glass / scale), signs = shape.below ? "" : "lobby";
    const rows = [];
    for (let index = 0; index < people.length; index += perRow) rows.push(people.slice(index, index + perRow));
    const kind = small ? "pair" : slim && !shape.below ? "sofa" : "full";
    // Fit the room to the page: when it scrolls, take the overflow out of the
    // aisles, down to AISLE_MIN. On a taller page they grow to fill it anyway.
    React.useLayoutEffect(() => {
      const scroller = room.current?.closest(".po-scroll");
      if (!scroller) return;
      const height = scroller.clientHeight;
      const slack = scroller.clientHeight - scroller.scrollHeight;
      const count = Math.max(1, rows.length);
      const aisle = Math.round(Math.min(AISLE_MAX, Math.max(AISLE_MIN, view.aisle + slack / count)));
      if (height !== view.height || aisle !== view.aisle) setView({ height, aisle });
    });

    // The side panel lies over the floor's right side and the lobby. When it
    // would cover the picked desk, the floor slides left just enough.
    React.useLayoutEffect(() => {
      const floor = room.current?.querySelector(".po-floor");
      if (!floor || small) return;
      const wrap = room.current.closest(".po-body")?.querySelector(":scope > .po-pwrap");
      const seat = picked && [...floor.querySelectorAll(".po-desk")].find((desk) => desk.dataset.pubkey === picked.pubkey);
      const style = getComputedStyle(floor).transform;
      const moved = new DOMMatrixReadOnly(style === "none" ? undefined : style).m41;
      const shift = wrap && seat ? Math.round(Math.max(0, seat.getBoundingClientRect().right - moved - wrap.getBoundingClientRect().left + 16)) : 0;
      const value = shift ? `translateX(${-shift}px)` : "";
      if (floor.style.transform !== value) floor.style.transform = value;
    });

    // Walks: when someone's place changes (desk, a visit, the line, the
    // lobby), a walker goes from where it stood to the new spot along the
    // aisles, and the figure there shows when it arrives.
    const anchors = React.useRef(new Map());
    const last = React.useRef(new Map());
    const [walks, setWalks] = React.useState(() => new Map());
    React.useLayoutEffect(() => {
      const box = room.current?.getBoundingClientRect();
      if (!box) return;
      const geometry = roomGeometry(room.current, box, small);
      let added;
      for (const [pubkey, entry] of plan.entries) {
        const element = anchors.current.get(pubkey);
        const here = element && measureAnchor(element, box, geometry, scale);
        const key = placeKey(entry.loc);
        const before = last.current.get(pubkey);
        if (here) last.current.set(pubkey, { key, anchor: here });
        if (!before || before.key === key || !here || reduced) continue;
        const path = route(before.anchor, here, geometry);
        const length = path.slice(1).reduce((sum, point, index) => sum + Math.hypot(point.x - path[index].x, point.y - path[index].y), 0);
        const ms = Math.round(Math.min(WALK_MAX_MS, Math.max(WALK_MS, length / WALK_SPEED)));
        (added ??= new Map(walks)).set(pubkey, { path, at: Date.now(), ms, key });
      }
      if (added) setWalks(added);
    });
    React.useEffect(() => {
      if (!walks.size) return;
      const soonest = Math.min(...[...walks.values()].map((walk) => walk.at + walk.ms));
      const timer = setTimeout(() => {
        const at = Date.now();
        setWalks((current) => new Map([...current].filter(([, walk]) => walk.at + walk.ms > at)));
      }, Math.max(0, soonest - Date.now()));
      return () => clearTimeout(timer);
    }, [walks]);
    const walking = (pubkey) => {
      const walk = walks.get(pubkey);
      return !!walk && walk.key === placeKey(plan.entries.get(pubkey)?.loc);
    };
    const anchorRef = (pubkey) => (element) => {
      if (element) anchors.current.set(pubkey, element);
      else if (anchors.current.get(pubkey)?.isConnected === false) anchors.current.delete(pubkey);
    };

    const openCard = (pubkey, element) => {
      const box = room.current?.getBoundingClientRect();
      const rect = element?.getBoundingClientRect();
      setCard((current) =>
        current?.pubkey === pubkey ? undefined : { pubkey, at: box && rect ? { x: rect.left - box.left + rect.width / 2, y: rect.bottom - box.top, top: rect.top - box.top } : undefined },
      );
    };
    const pickTurn = (pubkey, turnId) => {
      setPicks((current) => new Map(current).set(pubkey, turnId));
      if (picked?.pubkey !== pubkey) onPick(pubkey);
    };

    const shared = { plan, dark, reduced, scale, small, now, today, book, session, channels, profiles, settings, asking, people, walking, anchorRef, onCard: openCard };
    const lobby = [...plan.entries.values()].filter((entry) => entry.loc.kind === "lobby").map((entry) => entry.person);
    const cardPerson = card && plan.byKey.get(card.pubkey);
    return h(
      "div",
      { className: "po-body", style: view.height && !small ? { "--po-view": `${view.height}px` } : undefined },
      h(
        "div",
        { className: "po-main" },
        h(
          "section",
          {
            ref: room,
            className: "po-room",
            "data-small": small ? "" : undefined,
            "data-slim": slim ? "" : undefined,
            "data-px3": scale >= 3 ? "" : undefined,
            "data-below": shape.below ? "" : undefined,
            "aria-label": "Office",
            "data-sky": skyOf(dark, now),
            "data-night": roomLight.night > 0.25 ? "" : undefined,
            style: small ? { "--glass": `${shape.glass}px` } : { "--glass": `${shape.glass}px`, "--ls": `${scale}px`, "--night": roomLight.night.toFixed(2), "--po-lobby": `${slim ? shape.corner : shape.lobbyPx}px`, "--po-aisle": `${view.aisle}px` },
          },
          scene && h(Ground, { room, view: scene, live: view36, scale, reduced }),
          h(
            "div",
            { className: "po-wall", "aria-hidden": true, style: { height: `${shape.glass}px` } },
            scene && h(Park, { view: scene, live: view36, scale, reduced }),
            h(Art, { className: "po-signs", svg: parkArt(signWidth, signHeight, now, signs), width: signWidth * scale, height: signHeight * scale }),
            h(Art, { className: "po-signs po-letters", svg: signLetters(signWidth, signHeight, signs), width: signWidth * scale, height: signHeight * scale }),
          ),
          h(
            "div",
            { className: "po-floor", style: { "--glass": `${shape.glass}px`, paddingTop: `${shape.over * scale}px` } },
            rows.map((row, index) =>
              h(
                  "div",
                  { key: index, className: "po-row", style: { "--s": scale, "--po-n": perRow, "--po-dw": `${shape.deskPx}px`, "--po-gap": `${shape.gap}px` } },
                  row.map((person, column) =>
                    h(Desk, {
                      key: person.pubkey,
                      ...shared,
                      entry: plan.entries.get(person.pubkey),
                      xmax,
                      seat: small ? shape.seat : shape.seat + MONITOR_W * (Math.min(xmax, most) - Math.min(xmax, Math.max(0, plan.entries.get(person.pubkey).rest.length - 1))),
                      column,
                      last: row.length - 1,
                      place: index * perRow + column,
                      edge: !small && shape.below && shape.lane >= 20 * scale ? [column === 0 && "left", column === row.length - 1 && "right"].filter(Boolean) : [],
                      picked: picked?.pubkey === person.pubkey,
                      onOpen: () => onPick(person.pubkey),
                      onPickTurn: pickTurn,
                    }),
                  ),
                ),
            ),
            shape.low && h("div", { className: "po-band po-low", "aria-hidden": true, style: { "--s": scale } }, ["couch", "cafe", "cafe", "couch"].map((kind, index) => h(Art, { key: index, svg: loungeArt(dark, kind), width: LOUNGE[kind][0] * scale, height: LOUNGE[kind][1] * scale }))),
          ),
          // The corner lobby draws at 2x so its sofa fits the 168 px, 3x in 224.
          h(Lobby, { ...shared, scale: slim && !shape.below ? (shape.corner > SLIM_LOBBY_PX ? 4 : 3) : shared.scale, people: lobby, kind, slim: slim && !shape.below, below: shape.below, bands: shape.bands, high: shape.tall + (shape.over - OVER) * shape.scale - shape.glass + 23 * shape.scale, wide: Math.floor(roomWidth / scale) }),
          !reduced &&
            [...walks.entries()].map(([pubkey, walk]) => {
              const person = plan.byKey.get(pubkey);
              return person && h(Walker, { key: `${pubkey}:${walk.at}`, person, walk, dark, scale, profile: profiles.get(pubkey) });
            }),
          cardPerson && !sheet && h(AgentCard, { person: cardPerson, profile: profiles.get(card.pubkey), dark, at: card.at, onClose: () => setCard(undefined) }),
        ),
      ),
      cardPerson &&
        sheet &&
        h(
          React.Fragment,
          null,
          h("div", { className: "po-scrim", onClick: () => setCard(undefined) }),
          h(
            "div",
            { className: "po-sheetCard buzz-popover-popup", role: "dialog", "aria-label": cardPerson.name },
            h("i", { className: "po-grab" }),
            h(AgentCard, { person: cardPerson, profile: profiles.get(card.pubkey), dark, sheet: true, onClose: () => setCard(undefined) }),
          ),
        ),
      picked &&
        h(
          React.Fragment,
          null,
          sheet && h("div", { className: "po-scrim", onClick: onClose }),
          sheet
            ? h(Panel, { ...shared, person: picked, entry: plan.entries.get(picked.pubkey), sheet, picks, onTab: pickTurn, onClose, xmax: small ? 1 : 2 })
            : h(
                "div",
                { className: "po-pwrap", style: { width: `${panelWidth}rem` } },
                h(
                  "div",
                  { className: "po-pstick" },
                  h(Grip, { width: panelWidth, onWidth: setPanelWidth }),
                  h(Panel, { ...shared, person: picked, entry: plan.entries.get(picked.pubkey), sheet, picks, onTab: pickTurn, onClose, xmax: small ? 1 : 2 }),
                ),
              ),
        ),
    );
  }

  function Desk(props) {
    const { entry, plan, dark, reduced, scale, small, now, today, book, session, channels, profiles, settings, xmax, column, picked, walking, anchorRef, onOpen, onPickTurn, onCard, seat = DESK_W, place = 0, edge = [] } = props;
    const { person, main } = entry;
    const turn = main?.turn;
    const trail = main?.trail;
    const line = useRootLine(session, turn?.channelId, turn?.root);
    const look = React.useMemo(() => looks(person.pubkey), [person.pubkey]);
    const pronoun = profiles.get(person.pubkey)?.pronoun;
    const here = entry.loc.kind === "desk" && !walking(person.pubkey);
    // A visitor stands at the outer end of the desk it visits; a woken agent
    // turns to it.
    const visitSide = column === 0 || column < (props.last ?? 0) ? "right" : "left";
    const pose = here ? (entry.pose === "wake" ? (visitSide === "left" ? "wakeL" : "wakeR") : entry.pose) : undefined;
    // The second turn splits the main monitor; a side monitor from the third.
    const pane = entry.rest[0];
    const shown = entry.rest.slice(1, 1 + xmax);
    const extra = shown.length;
    const more = entry.rest.length - 1 - extra;
    const art = (sprite) =>
      deskArt({ state: entry.state, dark, look, pronoun, pose: sprite, extra, seat, fill: place, split: pane && (pane.status === "waiting" ? "waiting" : "working"), helpers: here && entry.live ? entry.helpers : 0 });
    const width = deskWidth(extra, seat) * scale;
    const height = DESK_H * scale;
    const typing = pose === "type" && typingStep(trail?.latest);
    const visitors = plan.visitorsAt.get(person.pubkey) ?? [];
    const beside = visitors.find((visit) => !visit.queued);
    const line_ = visitors.filter((visit) => visit.queued);
    const manager = settings.managers.includes(person.pubkey);
    return h(
      "div",
      { className: "po-desk", "data-pubkey": person.pubkey, "data-chip": pane && more > 0 && !extra ? "" : undefined, "data-visit": beside ? visitSide : undefined, "data-picked": picked ? "" : undefined, "data-queue": line_.length ? "" : undefined },
      h(
        "span",
        { className: "po-nameRow", "data-mark": entry.mark, style: { marginLeft: `${3 * scale}px`, width: `${(seat - 4) * scale}px` } },
        entry.live && turn && entry.mark !== "waiting" ? h(Bubble, { key: turn.id, turn, step: trail?.latest, line, now, small, reduced }) : h("span", { className: "po-cap text-caption text-subtle", "data-mark": entry.mark }, entry.caption),
      ),
      h(
        "span",
        { className: "po-stationWrap", "data-lit": entry.state === "working" || entry.state === "on" ? "" : undefined, "data-state": entry.state, style: { "--s": scale, "--sw": seat - 8, "--po-own": look.shirt } },
        h(
          "button",
          { type: "button", className: "po-plate", title: manager ? `${person.name}, manager` : person.name, onClick: (event) => onCard(person.pubkey, event.currentTarget), "aria-haspopup": "dialog", style: { left: `${small ? -4 : 0}px`, maxWidth: `${(seat / 2 - 11) * scale + (small ? 4 : 0)}px` } },
          h("span", { className: "po-own", style: { background: look.shirt }, "aria-hidden": true }),
          h("span", { className: "po-name" }, person.name),
          manager && h("span", { className: "po-mtag", role: "img", "aria-label": "Manager" }, pic("star", small ? 9 : 11)),
        ),
        edge.map((side) => {
          const kind = ["lamp", "files", "cooler", "coats", "files", "lamp"][(Math.floor(place / 3) * 2 + (side === "left" ? 0 : 1)) % 6];
          return h("span", { key: side, className: "po-side", "data-kind": kind, "data-side": side, "aria-hidden": true }, h(Art, { svg: standArt(kind), width: 18 * scale, height: 46 * scale }));
        }),
        h(
          "button",
          {
            type: "button",
            className: "po-station",
            "aria-pressed": picked,
            "aria-label": `${person.name}: ${entry.caption}. Show its turns`,
            onClick: onOpen,
            ref: here ? anchorRef(person.pubkey) : undefined,
            "data-anchor": "seat",
            "data-seat": seat,
          },
          pose === "coffee"
            ? h(
                "span",
                { key: "coffee", className: "po-frames", "data-sip": reduced ? undefined : "", "data-fade": reduced ? "" : undefined },
                h(Art, { svg: art("coffee"), width, height }),
                !reduced && h(Art, { svg: art("sip"), width, height, className: "po-frameB" }),
              )
            : pose === "pace"
            ? h(
                "span",
                { key: "pace", className: "po-frames", "data-fade": reduced ? "" : undefined },
                h(Art, { svg: art(undefined), width, height }),
                h(Pacer, { look, dark, pronoun, scale, from: seat / 2 - 8, span: seat / 2 - 6, reduced }),
              )
            : pose === "type" || pose === "back"
            ? h(
                "span",
                { className: "po-frames", "data-typing": typing && !reduced ? "" : undefined, "data-fade": reduced ? "" : undefined },
                h(Art, { svg: art("back"), width, height }),
                h(Art, { svg: art("type"), width, height, className: "po-frameB" }),
              )
            : h("span", { key: pose ?? "away", className: "po-frames", "data-fade": reduced ? "" : undefined }, h(Art, { svg: art(pose), width, height })),
          look.prop === "mug" && !reduced && [1, 2].map((x) => h("span", { key: `steam${x}`, className: "po-steam", "aria-hidden": true, style: { left: `${(seat - 9 + x) * scale}px`, top: `${(DESK_TOP - 1) * scale}px` } })),
          entry.state === "working" && h(Screen, { calls: trail?.calls ?? [], small, split: !!pane }),
        ),
        pane &&
          h(
            "button",
            {
              type: "button",
              className: "po-pane",
              "data-kind": pane.status === "waiting" ? "wait" : undefined,
              "aria-label": `Show the ${channelName(channels, pane.turn.channelId) || "other"} turn`,
              title: `Show the ${channelName(channels, pane.turn.channelId) || "other"} turn`,
              onClick: () => onPickTurn(person.pubkey, pane.turn.id),
            },
            pane.status === "waiting"
              ? h(Art, { svg: bellArt(), width: 8 * scale, height: Math.round(7.2 * scale) })
              : h(Screen, { calls: pane.trail?.calls ?? [], small, split: true }),
          ),
        shown.map((other, index) =>
          h(
            "button",
            {
              key: other.turn.id,
              type: "button",
              className: "po-xscreen",
              "data-kind": other.status === "waiting" ? "wait" : undefined,
              style: { left: `${(seat + MONITOR_W * index) * scale}px` },
              "aria-label": `Show the ${channelName(channels, other.turn.channelId) || "other"} turn`,
              title: `Show the ${channelName(channels, other.turn.channelId) || "other"} turn`,
              onClick: () => onPickTurn(person.pubkey, other.turn.id),
            },
            other.status === "waiting"
              ? h(Art, { svg: bellArt(), width: 8 * scale, height: Math.round(7.2 * scale) })
              : h(
                  React.Fragment,
                  null,
                  icon(STEP_ICONS[other.trail?.latest?.kind] ?? "dots", small ? 9 : 11),
                  !small && h("span", null, stepParts(other.trail?.latest, other.turn)[1]),
                  h("span", { className: "po-cursor" }),
                ),
          ),
        ),
        more > 0 &&
          h(
            "span",
            { className: "po-xmore text-caption", "data-corner": extra ? undefined : "", style: extra ? { left: `${(seat + MONITOR_W * extra - 9) * scale}px`, top: `${5 * scale}px`, zIndex: 2 } : undefined },
            `+${more}`,
          ),
        beside && h(Visitor, { ...props, visit: beside, side: visitSide }),
        line_.length > 0 && h(Queue, { ...props, visits: line_, host: person, side: beside ? (visitSide === "left" ? "right" : "left") : visitSide }),
      ),
    );
  }

  // On its feet beside the desk: across the front, a stop, and back.
  function Pacer({ look, dark, pronoun, scale, from, span, reduced }) {
    const size = { width: 12 * scale, height: 23 * scale };
    return h(
      "span",
      { className: "po-pacer", "data-still": reduced ? "" : undefined, style: { left: `${from * scale}px`, top: `${23 * scale}px`, "--po-span": `${span * scale}px` } },
      h(Art, { svg: personArt(BIG_FRONT, dark, look, pronoun), ...size, className: "po-stand" }),
      !reduced &&
        h(
          "span",
          { className: "po-stride" },
          h("span", { className: "po-frames", "data-walking": "" }, h(Art, { svg: personArt(BIG_WALK1, dark, look, pronoun), ...size }), h(Art, { svg: personArt(BIG_WALK2, dark, look, pronoun), ...size, className: "po-frameB" })),
        ),
    );
  }

  // Someone at another agent's desk: briefing it, reporting, or checking
  // in on a failed turn ("?").
  function Visitor({ visit, side, dark, reduced, scale, plan, profiles, walking, anchorRef, onCard }) {
    const person = plan.byKey.get(visit.who);
    const look = React.useMemo(() => looks(visit.who), [visit.who]);
    const pronoun = profiles.get(visit.who)?.pronoun;
    const check = visit.kind === "check";
    const rows = check ? LEAN : BIG_FRONT;
    return h(
      "span",
      { className: "po-visitor", style: { "--po-half": `${6 * scale}px` }, "data-side": side, "data-check": check ? "" : undefined, "data-away": walking(visit.who) ? "" : undefined, "data-fade": reduced ? "" : undefined },
      h(
        "button",
        {
          type: "button",
          className: "po-bubble po-say po-blink text-caption",
          "data-check": check ? "" : undefined,
          title: visit.root ? `Open the thread: ${visit.line || person?.name}` : "Open the channel",
          "aria-label": visit.root ? `Open the thread: ${visit.line || person?.name}` : "Open the channel",
          onClick: () => openThread({ channelId: visit.channelId, root: visit.root }),
        },
        check ? h("b", null, "?") : h(React.Fragment, null, h("span", { className: "po-bgo", "aria-hidden": true }, pic("chevron-right", 10)), pic(visit.kind === "report" ? "git-pull-request" : "message-forward", 12), h("span", null, visit.line || "…")),
      ),
      h(
        "button",
        { type: "button", className: "po-person", ref: anchorRef(visit.who), "data-anchor": "figure", onClick: (event) => onCard(visit.who, event.currentTarget) },
        h(Art, { svg: personArt(rows, dark, look, pronoun), width: rows[0].length * scale, height: (rows.length + 1) * scale }),
        h("span", { className: "po-tag text-caption" }, pic(check ? "help" : "message-forward", 11), person?.name),
      ),
    );
  }

  // Reports that find a manager mid-turn line up at its desk, numbered,
  // with a note in the aisle.
  // Up to three stand one behind the other up the lane, the first in front; "+N" counts the rest.
  function Queue({ visits, host, side, plan, ...rest }) {
    const shown = visits.slice(0, 3);
    return h(
      "span",
      { className: "po-visitor po-inline", "data-side": side, title: `In line at ${host.name}'s desk: ${visits.map((one) => plan.byKey.get(one.who)?.name).join(", ")}` },
      shown.map((visit, index) => h(QueueSpot, { ...rest, key: visit.who, visit, index, person: plan.byKey.get(visit.who), more: index === 0 ? Math.max(0, visits.length - 3) : 0 })).reverse(),
    );
  }

  function QueueSpot({ more = 0, visit, index, person, dark, reduced, scale, profiles, walking, anchorRef, onCard }) {
    const look = React.useMemo(() => looks(visit.who), [visit.who]);
    return h(
      "button",
      {
        type: "button",
        className: "po-person po-qspot",
        ref: anchorRef(visit.who),
        "data-anchor": "figure",
        "data-place": index,
        style: { "--at": index },
        "aria-label": `${person?.name}, number ${index + 1} in line`,
        "data-away": walking(visit.who) ? "" : undefined,
        "data-fade": reduced ? "" : undefined,
        onClick: (event) => onCard(visit.who, event.currentTarget),
      },
      h(Art, { svg: personArt(BIG_FRONT, dark, look, profiles.get(visit.who)?.pronoun), width: 12 * scale, height: 23 * scale }),
      index === 0 && h("span", { className: "po-tag text-caption" }, h("span", { className: "po-ell" }, person?.name), more > 0 && h("b", null, `+${more}`)),
    );
  }

  // The lobby: reception, then seats (sofa first, then armchairs), and
  // anyone past the seats standing, spaced apart.
  function Lobby({ below, bands = 1, wide = 300, high, people, kind, slim, small, dark, reduced, scale, now, today, profiles, walking, anchorRef, onCard }) {
    const seats = SEATS[kind];
    const fit = below ? { desk: true, coffee: true, seats: seats.length, stand: people.length } : lobbyFit(people.length, seats.length, high, scale, kind);
    const sitting = people.slice(0, fit.seats);
    const standing = people.slice(fit.seats, fit.seats + fit.stand);
    const hidden = people.slice(fit.seats + fit.stand);
    const figure = (person, seat) =>
      h(LobbyPerson, { key: person.pubkey, person, seat, dark, reduced, scale, now, today, profile: profiles.get(person.pubkey), walking, anchorRef, onCard });
    const sofa = (group, key) =>
      h(
        "div",
        { key, className: "po-seats", style: { paddingTop: `${6 * scale}px` } },
        h(Art, { svg: seatingArt(dark, kind), width: SEATING[kind] * scale, height: 36 * scale }),
        group.map((person, index) => figure(person, seats[index])),
      );
    // The corner's sofa seats one, so two tags never share its width.
    const seating =
      kind === "sofa" ? h("div", { className: "po-sofas" }, (sitting.length ? sitting : [undefined]).map((person, index) => sofa(person ? [person] : [], index))) : sofa(sitting);
    const spots = standing.length > 0 && h("div", { className: "po-spots" }, standing.map((person) => figure(person)));
    const others = hidden.map((person) => person.name).join(", ");
    return h(
      "aside",
      { className: "po-lobby", "data-small": small ? "" : undefined, "data-slim": slim ? "" : undefined, "data-c3": slim && scale >= 3 ? "" : undefined, "aria-label": "Lobby" },
      h("p", { className: "po-llabel text-caption text-subtle po-m0" }, "Lobby"),
      below
        ? Array.from({ length: bands }, (_, band) => h("div", { key: band, className: "po-band", "data-band": band, style: { "--s": scale } },
            ...bandArt(band, wide, small).map((kind, index) => (kind === "seating" ? h(React.Fragment, { key: index }, seating) : h(Art, { key: index, svg: loungeArt(dark, kind), width: LOUNGE[kind][0] * scale, height: LOUNGE[kind][1] * scale }))),
          ))
        : h(
            React.Fragment,
            null,
            fit.desk && h("div", { className: "po-lart" }, h(Art, { svg: deskFrontArt(dark), width: 50 * scale, height: 28 * scale })),
            seating,
            fit.coffee && h("div", { className: "po-lart" }, h(Art, { svg: coffeeArt(dark), width: 50 * scale, height: 34 * scale })),
          ),
      spots,
      hidden.length > 0 && h("span", { className: "po-tag po-lmore text-caption", title: others, "aria-label": `${hidden.length} more: ${others}` }, `+${hidden.length}`),
    );
  }

  function LobbyPerson({ person, seat, dark, reduced, scale, now, today, profile, walking, anchorRef, onCard }) {
    const look = React.useMemo(() => looks(person.pubkey), [person.pubkey]);
    const ended = person.latest?.endedAt;
    const mug = !ended || now - ended >= MUG_MS;
    const rows = seat ? (mug ? BIG_SIT_MUG : BIG_SIT) : mug ? BIG_MUG : BIG_FRONT;
    const blink = seat ? (mug ? BIG_SIT_MUG_BLINK : BIG_SIT_BLINK) : mug ? BIG_MUG_BLINK : BIG_BLINK;
    const width = 12 * scale;
    const height = (rows.length + 1) * scale;
    return h(
      "button",
      {
        type: "button",
        className: seat ? "po-person po-sitter" : "po-person",
        style: seat ? { left: `${seat[0] * scale}px`, top: `${(seat[1] + 6) * scale}px` } : undefined,
        "data-away": walking(person.pubkey) ? "" : undefined,
        "data-fade": reduced ? "" : undefined,
        title: `${person.name}: ${restingLine(person, today)}`,
        "aria-haspopup": "dialog",
        onClick: (event) => onCard(person.pubkey, event.currentTarget),
      },
      h(
        "span",
        {
          ref: anchorRef(person.pubkey),
          "data-anchor": "lobby",
          className: "po-frames",
          "data-blink": reduced ? undefined : "",
          style: { "--po-blink": `${4 + (look.seed % 2000) / 1000}s` },
        },
        h(Art, { svg: personArt(rows, dark, look, profile?.pronoun), width, height }),
        !reduced && h(Art, { svg: personArt(blink, dark, look, profile?.pronoun), width, height, className: "po-frameB" }),
      ),
      h("span", { className: "po-tag text-caption" }, tagMark(person.mark), person.name),
    );
  }

  // A figure walking from one spot to another, two frames at 4 a second.
  function Walker({ person, walk, dark, scale, profile }) {
    const element = React.useRef(null);
    const look = React.useMemo(() => looks(person.pubkey), [person.pubkey]);
    const width = 12 * scale;
    const height = 23 * scale;
    React.useLayoutEffect(() => {
      const target = element.current;
      const points = walk.path;
      if (!target || typeof target.animate !== "function") {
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
      const animation = target.animate(frames, { duration: walk.ms, fill: "forwards", easing: "linear" });
      return () => animation.cancel();
    }, []);
    return h(
      "span",
      { ref: element, className: "po-walker", "aria-hidden": true },
      h(
        "span",
        { className: "po-frames", "data-walking": "" },
        h(Art, { svg: personArt(BIG_WALK1, dark, look, profile?.pronoun), width, height }),
        h(Art, { svg: personArt(BIG_WALK2, dark, look, profile?.pronoun), width, height, className: "po-frameB" }),
      ),
      h("span", { className: "po-tag text-caption" }, pic("walk", 11), person.name),
    );
  }

  // The click card: name, pronouns right under it, the role line below.
  function AgentCard({ person, profile, dark, at, sheet, onClose }) {
    const look = React.useMemo(() => looks(person.pubkey), [person.pubkey]);
    const ref = React.useRef(null);
    React.useEffect(() => {
      const onKey = (event) => {
        if (event.key !== "Escape") return;
        event.stopImmediatePropagation();
        onClose();
      };
      const onDown = (event) => {
        if (!sheet && ref.current && !ref.current.contains(event.target) && !event.target.closest?.(".po-name, .po-person")) onClose();
      };
      globalThis.addEventListener?.("keydown", onKey, true);
      globalThis.addEventListener?.("pointerdown", onDown);
      return () => {
        globalThis.removeEventListener?.("keydown", onKey, true);
        globalThis.removeEventListener?.("pointerdown", onDown);
      };
    }, [onClose, sheet]);
    // Keep the card inside the room, which clips what overflows it.
    React.useLayoutEffect(() => {
      const card = ref.current;
      const room = card?.offsetParent;
      if (sheet || !at || !card || !room) return;
      const half = card.offsetWidth / 2;
      const left = Math.min(Math.max(at.x, half + 8), room.clientWidth - half - 8);
      card.style.left = `${left - half}px`;
      // Under the person, or above it when the room ends first; the arrow follows.
      const below = at.y + 10 + card.offsetHeight <= room.clientHeight - 8;
      card.style.top = `${below ? at.y + 10 : Math.max(8, (at.top ?? at.y) - 10 - card.offsetHeight)}px`;
      card.dataset.side = below ? "below" : "above";
      card.style.setProperty("--po-ax", `${at.x - left + half}px`);
    });
    return h(
      "div",
      {
        ref,
        className: sheet ? "po-acard" : "po-acard buzz-popover-popup",
        role: sheet ? undefined : "dialog",
        "aria-label": sheet ? undefined : person.name,
        "data-sheet": sheet ? "" : undefined,
        style: at ? { left: `${at.x}px`, top: `${at.y + 10}px` } : undefined,
      },
      h("span", { className: "po-cav" }, h(Art, { svg: personArt(BIG_HEAD, dark, look, profile?.pronoun), width: 36, height: 27 })),
      h(
        "span",
        { className: "po-cid" },
        h("b", { className: "text-body" }, person.name),
        profile?.pronouns && h("span", { className: "text-caption text-subtle" }, profile.pronouns),
        profile?.role ? h("span", { className: "text-body-sm" }, profile.role) : h("span", { className: "text-body-sm text-subtle" }, "No role set"),
      ),
    );
  }

  // A desk's speech bubble: the thread's first line, the current step and
  // the turn's running time.
  function Bubble({ turn, step, line, now, small, reduced }) {
    const elapsed = h("span", { className: "po-el" }, clock(now - turn.start));
    const [glyph, verb, rest] = stepParts(step, turn);
    const stepKey = step ? `${step.call ?? ""}:${step.at}` : "none";
    const label = turn.root ? `Open the thread${line ? `: ${line}` : ""}` : "Open the channel";
    const link = { type: "button", className: "po-bubble po-blink text-caption", title: label, "aria-label": label, onClick: () => openThread(turn), "data-pop": reduced ? undefined : "" };
    return h(
      "button",
      link,
      h("span", { className: "po-bdot", "aria-hidden": true }),
      h("span", { className: "po-bline" }, line || (turn.root ? "…" : "A turn outside a thread")),
      STEP_ONLY.has(step?.kind) ? null : h("span", { className: "po-el" }, clock(now - turn.start)),
      !STEP_ONLY.has(step?.kind) ? null :
      h(
        "span",
        { key: stepKey, className: "po-bstep", "data-swap": reduced ? undefined : "" },
        pic(glyph, 12),
        h("b", null, verb),
        rest && h("span", { className: "po-ell" }, rest),
        elapsed,
      ),
    );
  }

  // The monitor: the turn's last few tool calls, newest at the bottom with
  // the cursor.
  // The running step's end: a cursor, then a tick or a cross.
  const ended = (call) =>
    call.status === "completed" || call.status === "failed"
      ? h("span", { className: "po-end", "data-end": call.status, role: "img", "aria-label": call.status === "failed" ? "failed" : "done" }, call.status === "failed" ? "×" : "✓")
      : h("span", { className: "po-cursor" });

  function Screen({ calls, small, split }) {
    const shown = calls.filter((call) => !STEP_ONLY.has(call.kind)).slice(small ? -1 : split ? -2 : -3);
    // A long command takes the older steps' lines: a pane holds two, the whole screen five.
    const last = shown.at(-1);
    const length = last ? monitorText(last, split ? 40 : small ? 52 : 84).length : 0;
    if (split && length > 24) shown.splice(0, shown.length - 1);
    else if (length > 56) shown.splice(0, shown.length - (length > 66 ? 1 : 2));
    return h(
      "span",
      { className: "po-screen", "data-small": small ? "" : undefined, "data-split": split ? "" : undefined },
      shown.map((call, index) => {
        const current = index === shown.length - 1;
        return h(
          "span",
          { key: call.call || `${call.at}:${index}`, className: "po-sline", "data-cur": current ? (call.status || "running") : undefined },
          !small && pic(STEP_ICONS[call.kind] ?? "dots", 10),
          h("span", { className: "po-ell" }, monitorText(call, current ? (split ? 40 : small ? 52 : 84) : 0), current && ended(call)),
          false && h("span", { className: "po-cursor" }),
        );
      }),
    );
  }

  // ---- Office settings -------------------------------------------------------

  function Settings({ people, settings, onChange, dark, small, onClose }) {
    const [open, setOpen] = React.useState();
    const ref = React.useRef(null);
    React.useEffect(() => {
      const onKey = (event) => {
        if (event.key !== "Escape") return;
        // Before the panel's listener: one Escape closes one layer.
        event.stopImmediatePropagation();
        if (open) setOpen(undefined);
        else onClose();
      };
      const onDown = (event) => {
        if (ref.current && !ref.current.contains(event.target) && !event.target.closest?.(".po-gear")) onClose();
      };
      globalThis.addEventListener?.("keydown", onKey, true);
      globalThis.addEventListener?.("pointerdown", onDown);
      return () => {
        globalThis.removeEventListener?.("keydown", onKey, true);
        globalThis.removeEventListener?.("pointerdown", onDown);
      };
    }, [open, onClose]);
    const byKey = new Map(people.map((person) => [person.pubkey, person]));
    const chosen = settings.managers.filter((pubkey) => byKey.has(pubkey));
    const toggle = (pubkey) =>
      onChange({ managers: settings.managers.includes(pubkey) ? settings.managers.filter((one) => one !== pubkey) : [...settings.managers, pubkey] });
    const head = (pubkey) => h("span", { className: "po-av" }, h(Art, { svg: personArt(BIG_HEAD, dark, looks(pubkey)), width: 18, height: 14 }));
    const leave = LEAVE_CHOICES.find((choice) => choice.min === settings.leave) ?? LEAVE_CHOICES[1];
    return h(
      "div",
      { ref, className: "po-settings buzz-popover-popup", role: "dialog", "aria-label": "Office settings", "data-small": small ? "" : undefined },
      h("p", { className: "text-body po-m0" }, h("b", null, "Office settings")),
      h(
        "div",
        { className: "po-setrow" },
        h(
          "div",
          { className: "po-setl" },
          h("b", { className: "text-body-sm", id: "po-mgr-label" }, "Managers"),
          h("span", { className: "text-caption text-subtle" }, "Each gets a Manager tag on its desk. Briefings leave from its desk, and reports walk to it."),
        ),
        h(
          "div",
          { className: "po-select po-multi", "data-open": open === "mgr" ? "" : undefined },
          chosen.map((pubkey) =>
            h(
              "span",
              { key: pubkey, className: "po-chip text-body-sm" },
              head(pubkey),
              byKey.get(pubkey).name,
              h("button", { type: "button", className: "po-chipX", "aria-label": `Remove ${byKey.get(pubkey).name}`, title: `Remove ${byKey.get(pubkey).name}`, onClick: () => toggle(pubkey) }, icon("x", 12)),
            ),
          ),
          h(
            "button",
            {
              type: "button",
              className: "po-selectBtn",
              role: "combobox",
              "aria-expanded": open === "mgr",
              "aria-labelledby": "po-mgr-label",
              onClick: () => setOpen(open === "mgr" ? undefined : "mgr"),
            },
            h("span", { className: "text-body-sm text-subtle" }, chosen.length ? "Add" : "Choose agents"),
            h("span", { className: "po-caret" }, icon("chevron-down", 14)),
          ),
          open === "mgr" &&
            h(
              "ul",
              { className: "po-menu", role: "listbox", "aria-multiselectable": true, "aria-labelledby": "po-mgr-label" },
              people.map((person) =>
                h(
                  "li",
                  {
                    key: person.pubkey,
                    role: "option",
                    tabIndex: 0,
                    className: "text-body-sm",
                    "aria-selected": chosen.includes(person.pubkey),
                    onClick: () => toggle(person.pubkey),
                    onKeyDown: (event) => (event.key === "Enter" || event.key === " ") && (event.preventDefault(), toggle(person.pubkey)),
                  },
                  h("i", { className: "po-check" }, chosen.includes(person.pubkey) && icon("check", 12)),
                  head(person.pubkey),
                  person.name,
                ),
              ),
            ),
        ),
      ),
      h(
        "div",
        { className: "po-setrow" },
        h(
          "div",
          { className: "po-setl" },
          h("b", { className: "text-body-sm", id: "po-leave-label" }, "Leave desk after"),
          h("span", { className: "text-caption text-subtle" }, "An idle agent stays at its desk, then walks to the lobby this long after its last activity. Managers too."),
        ),
        h(
          "div",
          { className: "po-select", "data-open": open === "leave" ? "" : undefined },
          h(
            "button",
            {
              type: "button",
              className: "po-selectBtn",
              role: "combobox",
              "aria-expanded": open === "leave",
              "aria-labelledby": "po-leave-label",
              onClick: () => setOpen(open === "leave" ? undefined : "leave"),
            },
            h("span", { className: "text-body-sm" }, leave.label),
            h("span", { className: "po-caret" }, icon("chevron-down", 14)),
          ),
          open === "leave" &&
            h(
              "ul",
              { className: "po-menu", role: "listbox", "aria-labelledby": "po-leave-label" },
              LEAVE_CHOICES.map((choice) =>
                h(
                  "li",
                  {
                    key: choice.label,
                    role: "option",
                    tabIndex: 0,
                    className: "text-body-sm",
                    "aria-selected": choice === leave,
                    onClick: () => (onChange({ leave: choice.min }), setOpen(undefined)),
                    onKeyDown: (event) =>
                      (event.key === "Enter" || event.key === " ") && (event.preventDefault(), onChange({ leave: choice.min }), setOpen(undefined)),
                  },
                  h("i", { className: "po-check" }, choice === leave && icon("check", 14)),
                  `${choice.label}${choice.min === LEAVE_DEFAULT ? " (default)" : ""}`,
                ),
              ),
            ),
        ),
      ),
    );
  }

  // ---- The activity panel ------------------------------------------------------

  // The side panel's width in rem, kept for this browser.
  function usePanelWidth() {
    const [width, setWidth] = React.useState(() => {
      const saved = Number(globalThis.localStorage?.getItem(PANEL_KEY));
      return Number.isFinite(saved) && saved >= PANEL_MIN && saved <= PANEL_MAX ? saved : PANEL_REM;
    });
    const set = React.useCallback((next, { save = true } = {}) => {
      const rem = Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, next)) * 4) / 4;
      setWidth(rem);
      if (save)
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
      let last = w0;
      const move = (next) => {
        last = w0 + (x0 - next.clientX) / rem;
        onWidth(last, { save: false });
      };
      const up = () => {
        onWidth(last);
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

  // One agent's turns as tabs, each with a drawing of its desk on that turn
  // and its steps. Ended turns keep their tab while they're recent.
  function Panel({ person, entry, plan, session, book, channels, now, today, dark, sheet, picks, profiles, settings, asking, people, small, xmax, onTab, onClose }) {
    const look = React.useMemo(() => looks(person.pubkey), [person.pubkey]);
    const pronoun = profiles.get(person.pubkey)?.pronoun;
    const live = person.live.length;
    // After a turn, the agent waits on the viewer in one of its threads: the
    // last turn that ended there stands for it.
    const ask = live ? undefined : asking.get(person.pubkey);
    const askedAt = ask?.at;
    const asked = ask && lastEnded(person.turns.filter((turn) => threadKey(turn) === ask.thread));
    const tabs = panelTabs(person, book, settings, now, today, asked);
    const waitTab = tabs.find((tab) => tab.status === "waiting");
    // Opens on the turn picked, else the desk's, else the one that waits on
    // the viewer, else the newest.
    const selected =
      tabs.find((tab) => tab.turn.id === picks.get(person.pubkey)) ??
      tabs.find((tab) => tab.turn.id === entry?.main?.turn.id) ??
      waitTab ??
      tabs.at(-1);
    const where = [...new Set(person.live.map((turn) => channelName(channels, turn.channelId)).filter(Boolean))].join(", ");
    let state;
    if (entry?.waiting) {
      const since = askedAt ?? Math.min(...person.live.map((turn) => book?.trail(turn.agent, turn.id)?.asking?.at ?? Infinity));
      const place = channelName(channels, (asked ?? person.live[0])?.channelId);
      state = ["Needs attention", place, Number.isFinite(since) && `since ${time(since)}`].filter(Boolean).join(" · ");
    } else state = live ? [live === 1 ? "In a turn" : `In ${live} turns`, where].filter(Boolean).join(" · ") : restingLine(person, today);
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
        h("span", { className: "po-avatar" }, h(Art, { svg: personArt(BIG_HEAD, dark, look, pronoun), width: 12 * 3, height: 9 * 3 })),
        h(
          "div",
          { className: "po-pwho" },
          h("b", { className: "text-body" }, person.name),
          h("span", { className: "text-caption text-subtle po-ell po-pstate", "data-waiting": entry?.waiting ? "" : undefined }, entry?.waiting && icon("bell", 13), state),
        ),
        h(IconButton, { label: "Close", onClick: onClose }, icon("x", 16)),
      ),
      h(
        "div",
        { className: "po-acts" },
        selected &&
          h(Button, { variant: "subtle", onClick: () => openThread(selected.turn) }, icon("message-circle", 14), selected.turn.root ? "Open thread" : "Open channel"),
        h(Button, { variant: "ghost", onClick: () => openAgent(person.pubkey) }, icon("user", 14), "Open in Agents"),
      ),
      tabs.length > 1 && h(TurnTabs, { tabs, selected, session, channels, sheet, onSelect: (tab) => onTab(person.pubkey, tab.turn.id) }),
      selected
        ? h(
            "div",
            { className: "po-tpanel", role: tabs.length > 1 && !ui?.Tabs ? "tabpanel" : undefined },
            h(PanelDesk, { tab: selected, entry, dark, look, pronoun, small, xmax }),
            h(TurnCard, { tab: selected, session, book, channels, now, person, people, askedAt: selected === waitTab ? askedAt : undefined }),
          )
        : h("p", { className: "text-body-sm text-subtle po-m0" }, "Not in a turn. Its steps show here while it works."),
    );
  }

  // The panel's drawing of the desk on one turn: that turn on the main
  // monitor, its helpers, the desk as long as it is on the floor.
  function PanelDesk({ tab, entry, dark, look, pronoun, small, xmax }) {
    const scale = small ? 2 : 3;
    const extra = Math.min(xmax, entry?.rest.length ?? 0);
    const status = tab.status;
    const state = status === "working" || status === "waiting" || status === "unknown" || status === "failed" || status === "stopped" ? status : status === "done" ? "done" : "empty";
    const pose = status === "working" || status === "unknown" ? "back" : status === "waiting" ? "front" : undefined;
    const helpers = status === "working" ? helperCount(tab.trail) : 0;
    const svg = deskArt({ state, dark, look, pronoun, pose, extra, bare: true, helpers });
    return h(
      "div",
      { className: "po-pdesk" },
      h(
        "span",
        { className: "po-station", style: { "--s": scale }, "aria-hidden": true },
        h(Art, { svg, width: deskWidth(extra) * scale, height: DESK_H * scale }),
        status === "working" && h(Screen, { calls: tab.trail?.calls ?? [], small }),
      ),
      helpers > 0 && h("span", { className: "text-caption text-subtle" }, plural(helpers, "helper")),
    );
  }

  // The turn tabs: Buzz's own Tabs, or on a host without them the strip
  // drawn here. A tab's name is its channel; tabs that share a channel add
  // the thread's first words, and tabs that share a thread add the time the
  // turn started.
  function TurnTabs({ tabs, selected, session, channels, sheet, onSelect }) {
    const count = new Map();
    for (const tab of tabs)
      for (const key of [tab.turn.channelId, threadKey(tab.turn)]) count.set(key, (count.get(key) ?? 0) + 1);
    const wanted = tabs.filter((tab) => count.get(tab.turn.channelId) > 1 && count.get(threadKey(tab.turn)) === 1 && tab.turn.root);
    const lines = useRootLines(session, wanted.map((tab) => [tab.turn.channelId, tab.turn.root]));
    const labels = new Map(
      tabs.map((tab) => {
        const name = channelName(channels, tab.turn.channelId) || (tab.turn.root ? "Thread" : "Turn");
        const line = lines.get(`${tab.turn.channelId}:${tab.turn.root}`);
        const words =
          count.get(threadKey(tab.turn)) > 1 ? time(tab.turn.start) : count.get(tab.turn.channelId) > 1 && line ? line.split(": ").at(-1).split(/\s+/).slice(0, 2).join(" ") : "";
        return [tab.turn.id, words ? `${name} · ${words}` : name];
      }),
    );
    const dot = (tab) => h("i", { className: "po-tdot", "data-status": tab.status, role: "img", "aria-label": TAB_WORDS[tab.status] });
    if (ui?.Tabs)
      return h(
        "div",
        { className: "po-tabwrap", "data-host": "" },
        h(ui.Tabs, {
          label: "Turns",
          variant: "panel",
          value: selected?.turn.id ?? null,
          onValueChange: (id) => {
            const tab = tabs.find((one) => one.turn.id === id);
            if (tab) onSelect(tab);
          },
          items: tabs.map((tab) => ({ value: tab.turn.id, label: labels.get(tab.turn.id), icon: dot(tab) })),
        }),
      );
    return h(TabStrip, { tabs, selected, labels, dot, sheet, onSelect });
  }

  function TabStrip({ tabs, selected, labels, dot, sheet, onSelect }) {
    const strip = React.useRef(null);
    const [ends, setEnds] = React.useState({ left: false, right: false });
    const measure = React.useCallback(() => {
      const element = strip.current;
      if (!element) return;
      const left = element.scrollLeft > 1;
      const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
      setEnds((current) => (current.left === left && current.right === right ? current : { left, right }));
    }, []);
    React.useLayoutEffect(() => {
      measure();
      const element = strip.current;
      if (!element || typeof ResizeObserver !== "function") return;
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }, [measure, tabs.length]);
    React.useEffect(() => {
      // Scroll the strip alone: scrollIntoView would also scroll the page
      // behind the panel, and the floor would jump.
      const box = strip.current;
      const tab = box?.querySelector('[aria-selected="true"]');
      if (!box || !tab) return;
      const left = tab.offsetLeft - box.offsetLeft;
      if (left < box.scrollLeft) box.scrollLeft = left;
      else if (left + tab.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = left + tab.offsetWidth - box.clientWidth;
    }, [selected?.turn.id]);
    const by = (delta) => strip.current?.scrollBy({ left: delta, behavior: "smooth" });
    const keys = (event) => {
      const index = tabs.indexOf(selected);
      const next = event.key === "ArrowRight" ? tabs[index + 1] : event.key === "ArrowLeft" ? tabs[index - 1] : undefined;
      if (!next) return;
      event.preventDefault();
      onSelect(next);
      requestAnimationFrame(() => strip.current?.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true }));
    };
    return h(
      "div",
      { className: "po-tabwrap", "data-left": ends.left ? "" : undefined, "data-right": ends.right ? "" : undefined, "data-sheet": sheet ? "" : undefined },
      ends.left && h("button", { type: "button", className: "po-tmore", "aria-label": "Earlier turns", onClick: () => by(-160) }, icon("chevron-left", 14)),
      h(
        "div",
        { ref: strip, className: "po-tstrip", role: "tablist", "aria-label": "Turns", onScroll: measure, onKeyDown: keys },
        tabs.map((tab) =>
          h(
            "button",
            {
              key: tab.turn.id,
              type: "button",
              role: "tab",
              className: "po-tab text-body-sm",
              "aria-selected": tab === selected,
              tabIndex: tab === selected ? 0 : -1,
              onClick: () => onSelect(tab),
            },
            dot(tab),
            h("span", { className: "po-ell" }, labels.get(tab.turn.id)),
          ),
        ),
      ),
      ends.right && h("button", { type: "button", className: "po-tmore", "aria-label": "More turns", onClick: () => by(160) }, icon("chevron-right", 14)),
    );
  }

  function TurnCard({ tab, session, book, channels, now, person, people, askedAt }) {
    const { turn, status } = tab;
    const line = useRootLine(session, turn.channelId, turn.root);
    const calls = [...(book?.trail(turn.agent, turn.id)?.calls ?? [])].reverse();
    const head = TURN_HEADS[status] ?? TURN_HEADS.working;
    const end = turn.endedAt ?? now;
    return h(
      "article",
      { className: "po-card" },
      h(
        "div",
        { className: "text-body po-cardHead", "data-status": status },
        icon(head[0], 16),
        h("span", { className: "po-cardState" }, head[1]),
        channelName(channels, turn.channelId) && h("span", { className: "po-cardState" }, channelName(channels, turn.channelId)),
        h("span", { className: "po-cardSubject" }, `· ${line || (turn.root ? "Thread" : "Outside a thread")}`),
        h("span", { className: "po-cardMeta" }, clock(end - turn.start)),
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
      askedAt !== undefined && turn.root
        ? h(LastMessages, { turn, session, person, people, askedAt })
        : turn.endedAt && !calls.length && h("p", { className: "text-body-sm text-subtle po-m0" }, "Its steps are kept only while it runs."),
    );
  }

  // The waiting thread's last messages, read live while the panel is open and
  // not kept. The agent's message that asks the viewer is marked, with Open
  // thread beside it.
  function LastMessages({ turn, session, person, people, askedAt }) {
    const viewer = session?.viewer;
    const [messages, setMessages] = React.useState([]);
    React.useEffect(() => {
      if (!session?.thread) return;
      let view;
      try {
        view = session.thread(turn.channelId, turn.root);
      } catch {
        return;
      }
      const read = () => {
        const snapshot = view.snapshot();
        const list = [snapshot.root, ...(snapshot.replies ?? [])].filter((message) => message && str(message.content).trim());
        setMessages(list.sort((a, b) => stamp(a) - stamp(b)).slice(-LAST_MESSAGES));
      };
      const stop = view.subscribe(read);
      view.refresh?.()?.catch?.(() => {});
      read();
      return () => {
        stop?.();
        view.dispose?.();
      };
    }, [session, turn.channelId, turn.root]);
    if (!messages.length) return null;
    const names = new Map(people.map((one) => [one.pubkey, one.name]));
    const who = (pubkey) => (pubkey === viewer ? "You" : names.get(pubkey) || profileCard(session?.profiles, pubkey).name || "Someone");
    return h(
      "div",
      { className: "po-msgs" },
      h("p", { className: "text-caption text-subtle po-m0" }, "Last messages in the thread"),
      messages.map((message, index) => {
        const asks = message.authorId === person.pubkey && stamp(message) === askedAt;
        return h(
          "div",
          { key: message.id ?? index, className: "po-msg", "data-asks": asks ? "" : undefined },
          h(
            "div",
            { className: "po-msgHead" },
            h("span", { className: "text-body-sm po-msgWho po-ell" }, who(message.authorId)),
            h("time", { className: "text-caption text-subtle" }, time(stamp(message))),
            asks && (ui?.Badge ? h("span", { className: "po-msgMark" }, h(ui.Badge, { tone: "warning" }, h("span", { className: "po-bl" }, icon("bell", 12), "Waits on you"))) : h("span", { className: "po-msgMark po-badge text-caption" }, icon("bell", 12), "Waits on you")),
          ),
          h("p", { className: "text-body-sm po-m0 po-msgText" }, messageText(message.content)),
          asks && h("div", { className: "po-msgAct" }, h(Button, { variant: "prominent", onClick: () => openThread(turn) }, icon("message-circle", 14), "Open thread")),
        );
      }),
    );
  }


  // ---- Day -------------------------------------------------------------------

  function DayView({ session, book, people, channels, dark, small, waiting }) {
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
    const ticks = (small ? [0, 2, 4] : [0, 1, 2, 3, 4]).map((index) => ({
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
                h("span", { className: "text-caption text-subtle po-ell" }, rowStatus(person, turns, whole, small, today, waiting.has(person.pubkey))),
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
                  session,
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

  // A turn's bar. Pressing it opens its thread. Pointing at or focusing it
  // shows its card beside the bar: Buzz's PreviewCard, which stays open while
  // the pointer crosses into it, or on an older host a card drawn here.
  function StripTurn({ turn, person, from, length, whole, two, colour, session, channels, onTip }) {
    const start = Math.max(turn.start, from);
    const end = Math.min(turn.end, from + length);
    const mark = turn.outcome === "error" ? "failed" : turn.outcome === "stopped" ? "stopped" : undefined;
    const running = turn.state === "working";
    const right = (end - from) / length > 0.6;
    const hosted = !!ui?.PreviewCard && !!onTip;
    const show = () => onTip?.({ agent: person.pubkey, name: person.name, turn, start: (start - from) / length, end: (end - from) / length, right });
    const bar = h(
      "button",
      {
        type: "button",
        className: "po-turn",
        "data-live": running ? "" : undefined,
        "data-sliver": whole ? "" : undefined,
        "data-partial": turn.partial ? "" : undefined,
        "data-lane": two ? String(turn.lane + 1) : undefined,
        style: { ...place(start, Math.max(end, start), from, length), background: colour },
        "aria-label": `${person.name}, ${channelName(channels, turn.channelId) || "turn"}, ${time(turn.start)}. ${turn.root ? "Open thread" : "Open channel"}`,
        onClick: () => openThread(turn),
        ...(hosted
          ? {}
          : { onMouseEnter: show, onFocus: show, onMouseLeave: () => onTip?.(undefined), onBlur: () => onTip?.(undefined) }),
      },
      mark && h("span", { className: "po-tmark", "data-mark": mark }),
    );
    if (!hosted) return bar;
    return h(
      ui.PreviewCard,
      { trigger: bar, side: right ? "left" : "right", align: "center", "aria-label": person.name },
      h(TipBody, { turn, name: person.name, session, channels }),
    );
  }

  // What a turn's card says: the thread, who, where, when, how it ended, and
  // Open thread.
  function TipBody({ turn, name, session, channels, plain }) {
    const line = useRootLine(session, turn.channelId, turn.root);
    const outcome = turn.endedAt ? (OUTCOMES[turn.outcome] ?? "ended") : turn.state === "working" ? "running" : "status unknown";
    const detail = [
      name,
      channelName(channels, turn.channelId),
      `${turn.partial ? "already running" : time(turn.start)}–${turn.endedAt ? time(turn.endedAt) : "now"}`,
      span(turn.end - turn.start),
      outcome,
    ]
      .filter(Boolean)
      .join(" · ");
    return h(
      "div",
      { className: "po-tipBody" },
      h("b", { className: "text-body-sm" }, line || (turn.root ? "Thread" : "Outside a thread")),
      h("span", { className: "text-caption text-subtle" }, detail),
      !plain &&
        h(
          "div",
          { className: "po-tipAct" },
          h(Button, { variant: "subtle", shape: "control", onClick: () => openThread(turn) }, icon("message-circle", 14), turn.root ? "Open thread" : "Open channel", icon("chevron-right", 14)),
        ),
    );
  }

  // The card on a host without PreviewCard: beside the bar, never over it.
  function Tip({ tip, session, channels }) {
    return h(
      "div",
      {
        "data-buzz-ui": "",
        className: "buzz-popover-popup po-tip text-caption",
        role: "tooltip",
        style: tip.right ? { right: `calc(${pct(1 - tip.start)} + 10px)` } : { left: `calc(${pct(tip.end)} + 10px)` },
      },
      h(TipBody, { turn: tip.turn, name: tip.name, session, channels, plain: true }),
    );
  }

  // A thread in the window. Pressing it opens the thread: Buzz's
  // NavigationItem, or on an older host a row button drawn here.
  function ThreadRow({ thread, session, channels, colour, picked, from, to }) {
    const line = useRootLine(session, thread.channelId, thread.root);
    const mine = picked && picked.turns.filter((turn) => threadKey(turn) === thread.key);
    const who = [...thread.by.entries()].sort((a, b) => b[1] - a[1]).map(([name, ms]) => `${name} ${span(ms)}`).join(", ");
    const title = line || (thread.root ? "Thread" : "Outside a thread");
    const total = clock(mine ? mine.reduce((sum, turn) => sum + clip(turn, from, to), 0) : thread.total);
    const open = () => openThread(thread);
    const swatch = h("span", { className: "po-sw", style: { background: colour }, "aria-hidden": true });
    const trailing = h(
      "span",
      { className: "po-threadEnd" },
      h("span", { className: "text-caption text-subtle po-threadCh" }, channelName(channels, thread.channelId)),
      h("span", { className: "text-body-sm po-tot" }, total),
      icon("chevron-right", 14),
    );
    const label = `${title}, ${channelName(channels, thread.channelId) || "no channel"}, ${total}. ${who}`;
    if (ui?.NavigationItem)
      return h("div", { className: "po-threadNav", title: who }, h(ui.NavigationItem, { label: h("span", { className: "po-ell po-threadTitle" }, title), icon: swatch, trailing, onClick: open, "aria-label": label }));
    return h("button", { type: "button", className: "po-thread text-body-sm", title: who, "aria-label": label, onClick: open }, swatch, h("span", { className: "po-ell po-threadTitle" }, title), trailing);
  }

  function Head({ person, dark }) {
    const look = React.useMemo(() => looks(person.pubkey), [person.pubkey]);
    return h(Art, { svg: personArt(BIG_HEAD, dark, look), width: 12 * 2, height: 9 * 2 });
  }

  // Runs `draw(ms)` when `deps` change, and every `every` ms while the canvas is in view on a visible
  // page. With reduced motion it draws one still frame.
  function useFrames(canvas, draw, deps, reduced, every = 1000 / PARK_FPS) {
    const latest = React.useRef(draw);
    latest.current = draw;
    React.useLayoutEffect(() => { latest.current(reduced ? 0 : performance.now()); }, [...deps, reduced]);
    React.useEffect(() => {
      if (reduced) return undefined;
      let timer, seen = true;
      const update = () => {
        const on = seen && !document.hidden;
        if (on && !timer) timer = setInterval(() => latest.current(performance.now()), every);
        if (!on && timer) { clearInterval(timer); timer = undefined; }
      };
      const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => { seen = entries.at(-1).isIntersecting; update(); }) : undefined;
      observer?.observe(canvas.current);
      document.addEventListener("visibilitychange", update);
      update();
      return () => { clearInterval(timer); observer?.disconnect(); document.removeEventListener("visibilitychange", update); };
    }, [reduced, every]);
  }
  // The first `value` that is `ready`, then each later one once it has stood for SETTLE_MS: while the
  // window is dragged the old picture stretches, and the scene is built once at the end.
  function useSettled(value, ready) {
    const [held, setHeld] = React.useState();
    React.useLayoutEffect(() => {
      if (!ready || value === held) return undefined;
      if (!held) { setHeld(value); return undefined; }
      const timer = setTimeout(() => setHeld(value), SETTLE_MS);
      return () => clearTimeout(timer);
    }, [value, ready, held]);
    return held;
  }
  // `view` is the scene that is drawn, `live` the size it has to fill. The glass never moves, so it
  // has a canvas of its own.
  function Park({ view, live, scale, reduced }) {
    const park = React.useRef(null), glass = React.useRef(null);
    useFrames(park, (ms) => drawPark(park.current.getContext("2d"), sceneFor(view), ms), [view], reduced);
    React.useLayoutEffect(() => { sceneFor(view).glass.paint(glass.current.getContext("2d")); }, [view]);
    const size = { width: view.w, height: view.tall, className: "po-view", style: { width: `${(live.w * scale) / 2}px`, height: `${(live.tall * scale) / 2}px` } };
    return h(React.Fragment, null, h("canvas", { ref: park, ...size }), h("canvas", { ref: glass, ...size }));
  }
  // The floor, the panes' light and the shadows of all that stands on it, measured from the room.
  const LIGHT_HIGH = 84;
  const STANDING = ".po-desk .po-stationWrap, .po-side, .po-band > .po-art, .po-lart, .po-seats > .po-art, .po-person:not([data-away], [data-away] *, .po-walker *)";
  function Ground({ room, view, live, scale, reduced }) {
    const stone = React.useRef(null), light = React.useRef(null), shadows = React.useRef(null), drawn = React.useRef("");
    const [high, setHigh] = React.useState(0);
    const settled = view === live;
    React.useLayoutEffect(() => { const measured = Math.ceil(((room.current?.clientHeight ?? 0) / scale) * 2); if (settled && measured && measured !== high) setHigh(measured); });
    React.useLayoutEffect(() => { if (high) drawStone(stone.current.getContext("2d"), view.w, high, view.tall, sceneFor(view).light); }, [high, view]);
    // Everything that stands is measured on each render, and the shadows are drawn again when any of it moved.
    const measure = () => {
      if (!high || !settled || !room.current) return;
      const box = room.current.getBoundingClientRect(), to = 2 / scale;
      const things = [...room.current.querySelectorAll(STANDING)].map((node) => { const r = node.getBoundingClientRect(), desk = node.matches(".po-stationWrap"); return { x: Math.round((r.left - box.left) * to), y: Math.round((r.bottom - box.top) * to) - (desk ? 6 : 1), wide: Math.round(r.width * to), lamp: desk || node.getAttribute("data-kind") === "lamp" }; });
      const { light: sun } = sceneFor(view), key = JSON.stringify([view.w, high, sun.key, things]);
      if (key === drawn.current) return;
      drawn.current = key;
      drawShadows(shadows.current.getContext("2d"), view.w, high, things, sun);
    };
    const latest = React.useRef(measure);
    latest.current = measure;
    React.useLayoutEffect(measure);
    // The floor slides aside for the panel: its shadows follow when it stops.
    React.useEffect(() => {
      const element = room.current, stopped = (event) => { if (event.target.classList?.contains("po-floor")) latest.current(); };
      element?.addEventListener("transitionend", stopped);
      return () => element?.removeEventListener("transitionend", stopped);
    }, []);
    useFrames(light, (ms) => drawFloorLight(light.current.getContext("2d"), sceneFor(view), ms, LIGHT_HIGH), [view], reduced, 200);
    const size = (tall, top = 0) => ({ top: `${(top * scale) / 2}px`, width: `${(live.w * scale) / 2}px`, height: `${(tall * scale) / 2}px` });
    return h("div", { className: "po-ground", "aria-hidden": true },
      h("canvas", { ref: stone, width: view.w, height: high || 1, style: size(high) }),
      h("canvas", { ref: light, width: view.w, height: LIGHT_HIGH, style: size(LIGHT_HIGH, live.tall) }),
      h("canvas", { ref: shadows, width: view.w, height: high || 1, style: size(high) }));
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

  // Buzz's Button: `subtle`, `ghost` or `prominent`, small, capsule. On a
  // host without the ui service, the same look from the host's classes.
  function Button({ variant = "subtle", size = "sm", shape = "capsule", onClick, title, children }) {
    if (ui?.Button) return h(ui.Button, { variant, size, shape, onClick, title }, h("span", { className: "po-bl" }, children));
    return h(
      "button",
      {
        type: "button",
        "data-buzz-ui": "",
        className: "buzz-button",
        "data-variant": variant === "ghost" ? "plain" : variant,
        "data-size": size,
        "data-button-shape": shape,
        title,
        onClick,
      },
      h("span", { className: "buzz-button-label po-bl" }, children),
    );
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

  // What is drawn on the floor uses pixel icons; the panel keeps Tabler.
  function pic(name, size = 16) {
    const rows = PX_ICONS[name];
    if (!rows) return icon(name, size);
    const cell = Math.max(1, Math.round(size / 7));
    const cells = [];
    rows.forEach((row, y) => [...row].forEach((c, x) => c === "#" && cells.push(h("rect", { key: `${x}.${y}`, x, y, width: 1, height: 1 }))));
    return h(
      "svg",
      { className: "po-icon po-picon", width: rows[0].length * cell, height: rows.length * cell, viewBox: `0 0 ${rows[0].length} ${rows.length}`, fill: "currentColor", shapeRendering: "crispEdges", "aria-hidden": true },
      cells,
    );
  }

  // A failed agent keeps a red ! on its name tag; a stopped one a grey square.
  function tagMark(mark) {
    if (mark === "failed") return h("b", { className: "po-tagMark", "data-mark": "failed", role: "img", "aria-label": "Failed" }, "!");
    if (mark === "stopped") return h("span", { className: "po-tagMark", "data-mark": "stopped", role: "img", "aria-label": "Stopped" }, icon("square", 11));
    return null;
  }

  // A Day row's status: what it is doing now, or for 24 h its turn count; on
  // a narrow page a mark and a time.
  function rowStatus(person, turns, whole, small, today, waiting) {
    if (small && !whole) {
      // The same words as a wide page; the row gives them its whole width.
      const mark = waiting ? "waiting" : person.live.length ? "live" : person.mark ?? "idle";
      return h(React.Fragment, null, h("i", { className: "po-dot", "data-mark": mark }), rowStatus(person, turns, whole, false, today, waiting));
    }
    if (whole) return turns.length ? plural(turns.length, "turn") : "No turns";
    if (waiting) return "Needs attention";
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

// ---- The floor plan --------------------------------------------------------------
// Where everyone is and what each desk shows, from the turns, the visits,
// who waits on the viewer and the office settings. Pure: the view draws it.

const LEAVE_CHOICES = [
  { min: 5, label: "5 min" },
  { min: 15, label: "15 min" },
  { min: 30, label: "30 min" },
  { min: 60, label: "60 min" },
  { min: 0, label: "Never" },
];
const LEAVE_DEFAULT = 15;
const TAB_WORDS = { working: "Working", waiting: "Needs attention", failed: "Failed", stopped: "Stopped", done: "Done", unknown: "Status unknown" };
const TURN_HEADS = {
  working: ["dots", "Working"],
  waiting: ["bell", "Needs attention"],
  failed: ["x", "Failed"],
  stopped: ["square", "Stopped"],
  done: ["check", "Done"],
  unknown: ["help-circle", "Status unknown"],
};

function cleanSettings(raw) {
  const value = object(raw) ?? {};
  const managers = Array.isArray(value.managers) ? [...new Set(value.managers.filter((one) => typeof one === "string" && /^[0-9a-f]{64}$/.test(one)))] : [];
  const leave = LEAVE_CHOICES.some((choice) => choice.min === value.leave) ? value.leave : LEAVE_DEFAULT;
  return { managers, leave };
}

// The card fields an agent writes to its own kind 0 profile: `role` (a
// line) and `pronouns` ("she/her", "he/him", "they/them" or its own words).
function profileCard(profiles, pubkey) {
  let content;
  try {
    content = object(JSON.parse(profiles?.event?.(pubkey)?.content ?? "null"));
  } catch {}
  // Buzz's profile editor writes only name, avatar, about and nip05, so
  // `about` works too: "she/her · Coding and reviews".
  const about = firstLine(str(content?.about));
  const [lead, ...rest] = about.split(/\s*·\s*/);
  const said = /^(she|he|they)(\/[a-z]+)*$/i.test(lead ?? "") ? lead : "";
  const role = (firstLine(str(content?.role)) || (said ? rest.join(" · ") : about)).slice(0, 80);
  const pronouns = (firstLine(str(content?.pronouns)) || said).slice(0, 24);
  const word = pronouns.toLowerCase().split(/[\s/,]+/)[0];
  const pronoun = word === "she" || word === "he" || word === "they" ? word : undefined;
  const name = (firstLine(str(content?.display_name)) || firstLine(str(content?.name))).slice(0, 80);
  return { role, pronouns, pronoun, name };
}

// An agent Agents doesn't name takes the name from its profile, and the list
// is sorted again by the names it shows.
function named(people, profiles) {
  if (!people.some((person) => person.unnamed && profiles.get(person.pubkey)?.name)) return people;
  return people
    .map((person) => (person.unnamed && profiles.get(person.pubkey)?.name ? { ...person, name: profiles.get(person.pubkey).name, unnamed: false } : person))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const stamp = (message) => message.createdAtMs ?? (message.createdAt ?? 0) * 1000;

// The turn that ended last.
const lastEnded = (turns) => turns.reduce((last, turn) => (turn.endedAt && !(last?.endedAt >= turn.endedAt) ? turn : last), undefined);

// The thread of an agent's latest turn, while it is out of a turn.
const latestThread = ({ pubkey, live, latest }) => (!live.length && latest?.root && latest.channelId ? `${pubkey}|${latest.channelId}|${latest.root}` : undefined);

// The threads read for who waits on the viewer, as "pubkey|channelId|root":
// every agent's newest first, then every agent's second, up to ASK_VIEWS.
// Sorted, so a new order alone changes nothing.
function askThreads(people, now) {
  const ranked = [];
  for (const person of people) {
    const newest = latestThread(person);
    if (!newest && person.live.length) continue;
    // The latest turn's thread counts at any age.
    const keys = new Set(newest ? [newest] : []);
    for (const turn of [...person.turns].sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))) {
      if (keys.size >= ASK_THREADS || !turn.endedAt || now - turn.endedAt > ASK_MS) break;
      if (turn.root && turn.channelId) keys.add(`${person.pubkey}|${turn.channelId}|${turn.root}`);
    }
    [...keys].forEach((key, rank) => ranked.push({ key, rank }));
  }
  return ranked
    .sort((a, b) => a.rank - b.rank)
    .slice(0, ASK_VIEWS)
    .map((one) => one.key)
    .sort();
}

// Whether the viewer reacted to a message with one of CLEARS, in any skin tone.
const cleared = (message, viewer) =>
  (message.reactions ?? []).some(
    (group) => CLEARS.has(str(group.content).replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F]/gu, "")) && group.events?.some((event) => event.authorId === viewer),
  );

// When the agent's last message in these mentions the viewer, who hasn't
// written since or cleared it with a reaction, its time; else undefined.
function askedSince(messages, agent, viewer) {
  let asked;
  for (const message of messages.filter(Boolean).sort((a, b) => stamp(a) - stamp(b))) {
    if (message.authorId === agent) asked = message.mentions?.includes(viewer) && !cleared(message, viewer) ? stamp(message) : undefined;
    else if (message.authorId === viewer) asked = undefined;
  }
  return asked;
}

// When the agent's last message in these mentions another agent of the
// crew and that agent hasn't written since: who, and when; else undefined.
function crewAskedSince(messages, agent, crew) {
  let asked;
  for (const message of messages.filter(Boolean).sort((a, b) => stamp(a) - stamp(b))) {
    if (message.authorId === agent) {
      const who = (message.mentions ?? []).find((pubkey) => pubkey !== agent && crew.has(pubkey));
      asked = who ? { who, at: stamp(message) } : undefined;
    } else if (asked && message.authorId === asked.who) asked = undefined;
  }
  return asked;
}

// A message's text for the panel: mentions as "@…", at most a few lines.
const messageText = (content) =>
  str(content)
    .replace(/nostr:(npub|nprofile)1[0-9a-z]+/g, "@…")
    .trim()
    .slice(0, 400);

// The thread a message sits in: its root "e" tag, else its first one.
const threadRootOf = (event) => {
  const tags = (event.tags ?? []).filter((tag) => tag[0] === "e" && typeof tag[1] === "string");
  return (tags.find((tag) => tag[3] === "root") ?? tags[0])?.[1];
};

const messageLine = (content) =>
  firstLine(str(content))
    .replace(/nostr:(npub|nprofile)1[0-9a-z]+/g, "@…")
    .slice(0, 140);

// How one turn stands: live (working, waiting on an approval, gone quiet)
// or how it ended.
function turnStatus(turn, trail) {
  if (turn.endedAt) return turn.outcome === "error" ? "failed" : turn.outcome === "stopped" ? "stopped" : turn.outcome === "unknown" ? "unknown" : "done";
  if (trail?.asking) return "waiting";
  return turn.state === "unknown" ? "unknown" : "working";
}

// The turn a desk follows by default: the one with the newest tool call,
// else the newest.
function leadOf(turns) {
  let lead;
  for (const one of turns) if (!lead || (one.trail?.callAt ?? -Infinity) > (lead.trail?.callAt ?? -Infinity)) lead = one;
  return lead;
}

// Whose turn it is of the idle poses; the pubkey sets where an agent starts,
// so a row of idle desks doesn't move in step.
const idlePose = (pubkey, ms) => IDLE_POSES[(Math.floor(ms / POSE_MS) + (looks(pubkey).seed % IDLE_POSES.length)) % IDLE_POSES.length];

function floorPlan({ people, book, visits, asking, crewWait, settings, channels, now, today, picks }) {
  const managers = new Set(settings.managers);
  const leaveMs = settings.leave ? settings.leave * 60_000 : Infinity;
  const entries = new Map();
  const byKey = new Map(people.map((person) => [person.pubkey, person]));
  for (const person of people) {
    const turns = person.live.map((turn) => {
      const trail = book?.trail(turn.agent, turn.id);
      return { turn, trail, status: turnStatus(turn, trail) };
    });
    const main = turns.find((one) => one.turn.id === picks.get(person.pubkey)) ?? leadOf(turns);
    const rest = turns.filter((one) => one !== main);
    const helpers = turns.reduce((sum, one) => sum + helperCount(one.trail), 0);
    const live = turns.length > 0;
    const waiting = live ? turns.every((one) => one.status === "waiting") : asking.has(person.pubkey);
    const ended = person.latest?.endedAt;
    const fresh = !live && ended && person.latest.outcome === "ended" && now - ended < DONE_MS;
    // Asked a crewmate and has no answer yet: awake at the desk, any time.
    const onCrew = !live && !waiting ? crewWait?.get(person.pubkey) : undefined;
    const state = live ? main.status : waiting ? "waiting" : onCrew ? "crew" : person.mark ?? (fresh ? "done" : !live && ended && now - ended < Math.min(SCREEN_MS, leaveMs) ? "on" : "empty");
    const crewName = onCrew && byKey.get(onCrew.who)?.name;
    const idling = !live && !waiting && !onCrew && !!ended && now - ended < leaveMs;
    const lit = idling && now - ended < SCREEN_MS;
    const pose = waiting ? "front" : live ? (main.status === "unknown" ? "back" : "type") : onCrew ? "back" : lit ? "back" : idling ? idlePose(person.pubkey, now - ended - SCREEN_MS) : undefined;
    let caption;
    if (waiting) caption = "Needs attention";
    else if (onCrew) caption = `Waiting on ${crewName ?? "a crewmate"} · since ${time(onCrew.at)}`;
    else if (live) {
      const where = [...new Set(person.live.map((turn) => channelName(channels, turn.channelId)).filter(Boolean))].join(", ");
      caption = [where || "In a turn", turns.length > 1 && `${turns.length} turns`, helpers > 0 && plural(helpers, "helper")].filter(Boolean).join(" · ");
    } else caption = restingLine(person, today);
    entries.set(person.pubkey, {
      person,
      main,
      rest,
      helpers,
      live,
      waiting,
      state,
      pose,
      caption,
      mark: waiting ? "waiting" : onCrew ? "crew" : !live && person.mark === "failed" ? "failed" : undefined,
      crew: onCrew && { ...onCrew, name: crewName },
      loc: live || waiting || onCrew || idling ? { kind: "desk" } : { kind: "lobby" },
    });
  }
  // Visits, oldest first: one beside each desk, the rest in line. A report
  // to a manager in a turn lines up; a manager visiting a failed agent
  // checks in.
  const visitorsAt = new Map();
  const queued = new Set();
  for (const visit of [...visits.values()].sort((a, b) => a.since - b.since)) {
    const to = visit.targets[visit.index];
    const visitor = entries.get(visit.who);
    const host = entries.get(to);
    if (!visitor || !host || to === visit.who) continue;
    const kind = managers.has(visit.who) && !host.live && host.person.mark === "failed" ? "check" : managers.has(to) && !managers.has(visit.who) ? "report" : "brief";
    const list = visitorsAt.get(to) ?? [];
    // The mention itself wakes the manager, so only a turn begun before the
    // message counts as busy, whichever target the manager is.
    const began = visit.sent ?? visit.since;
    const busy = kind === "report" && host.person.live.some((turn) => turn.start < began);
    const inLine = busy || list.some((one) => !one.queued);
    list.push({ ...visit, to, kind, queued: inLine, busy });
    visitorsAt.set(to, list);
    if (inLine) queued.add(visit.who);
    visitor.loc = { kind: inLine ? "queue" : "visit", to };
    // The first visitor wakes an idle host: one at its desk turns
    // to it, one in the lobby walks back to its desk. A host in a turn keeps
    // working.
    if (!inLine && !host.live && !host.waiting) {
      host.pose = "wake";
      host.loc = { kind: "desk" };
      host.caption = `${visitor.person.name} is at the desk`;
      host.mark = undefined;
    }
    visitor.caption =
      kind === "check" ? `Checking in on ${host.person.name}` : inLine ? `In line at ${host.person.name}'s desk` : `At ${host.person.name}'s desk`;
    visitor.mark = undefined;
  }
  return { entries, byKey, visitorsAt, queued };
}

// The tabs in an agent's panel: its live turns and the ones that ended
// lately (within "Leave desk after", at least 15 min; today for Never),
// oldest first, eight at most. `asked` is the ended turn whose thread waits
// on the viewer: it is always a tab, and reads as waiting.
function panelTabs(person, book, settings, now, today, asked) {
  const since = settings.leave ? now - Math.max(settings.leave, 15) * 60_000 : today;
  const turns = person.turns.filter((turn) => turn === asked || person.live.includes(turn) || (turn.endedAt && turn.endedAt >= since));
  const newest = turns.sort((a, b) => b.start - a.start).slice(0, 8);
  if (asked && !newest.includes(asked)) newest.splice(7, 1, asked);
  return newest
    .sort((a, b) => a.start - b.start)
    .map((turn) => {
      const trail = book?.trail(turn.agent, turn.id);
      return { turn, trail, status: turn === asked ? "waiting" : turnStatus(turn, trail) };
    });
}

// ---- Walking ---------------------------------------------------------------------

const placeKey = (loc) => (loc ? `${loc.kind}${loc.to ? `:${loc.to}` : ""}` : "");

// What a lobby beside the floor holds in `high` px, so it never outgrows the
// desk rows: the coffee corner goes first, then spare sofas, then reception;
// last, people past the final row are only counted.
function lobbyFit(count, seats, high, scale, kind) {
  const slim = kind === "sofa";
  const row = 24 * scale + 28; // a standing agent, its tag and an 8 px gap
  const need = ({ desk, coffee, seats: some }) => {
    const sofas = slim ? Math.max(1, Math.min(some, count)) : 1;
    const left = Math.max(0, count - some);
    return (desk ? 28 * scale : 0) + (coffee ? 34 * scale : 0) + sofas * 36 * scale + (sofas - 1) * 24 + 20 + Math.ceil(left / (slim ? 2 : 3)) * row - (left ? 8 : 0);
  };
  const plans = [{ desk: true, coffee: true, seats }, { desk: true, coffee: false, seats }];
  if (slim) for (let some = seats - 1; some > 0; some--) plans.push({ desk: true, coffee: false, seats: some });
  const least = { desk: false, coffee: false, seats: slim ? 1 : seats };
  const plan = [...plans, least].find((one) => need(one) <= high);
  if (plan) return { ...plan, stand: Math.max(0, count - plan.seats) };
  const rows = Math.max(0, Math.floor((high - 36 * scale - 20 - 20 + 8) / row));
  return { ...least, stand: rows * (slim ? 2 : 3) };
}

// The aisles and walkway of a drawn room, in room pixels.
function roomGeometry(roomElement, box, small) {
  const floor = roomElement.querySelector(".po-floor")?.getBoundingClientRect();
  const aisles = roomElement.querySelectorAll(".po-aisle");
  const lastRect = aisles[aisles.length - 1]?.getBoundingClientRect();
  const lastAisle = lastRect ? lastRect.bottom - box.top - 6 : (floor?.bottom ?? box.bottom) - box.top - 6;
  const left = (floor?.left ?? box.left) - box.left;
  const right = (floor?.right ?? box.right) - box.left;
  const desks = [...(roomElement.querySelector(".po-row")?.children ?? [])].map((desk) => desk.getBoundingClientRect());
  const lanes = [left + 12, ...desks.slice(1).map((desk, index) => (desks[index].right + desk.left) / 2 - box.left), right - 12];
  return { small, lanes, lastAisle, walkway: small ? left + WALKWAY_PX / 2 : right - 16, lobbyDoor: right - 4 };
}

const aisleBelow = (row, box) => {
  const aisle = row?.nextElementSibling;
  // Feet on the floor strip, just over the slab.
  return aisle?.classList.contains("po-aisle") ? aisle.getBoundingClientRect().top - box.top - 4 : undefined;
};

// Where a figure stands: its feet, the aisle it steps into, and for the
// lobby the door it comes in by.
function measureAnchor(element, box, geometry, scale) {
  const rect = element.getBoundingClientRect();
  if (!rect.width) return undefined;
  const kind = element.dataset.anchor;
  if (kind === "seat") {
    const point = { x: rect.left - box.left + ((Number(element.dataset.seat) || DESK_W) / 2) * scale, y: rect.top - box.top + 46 * scale };
    return { point, aisle: aisleBelow(element.closest(".po-row"), box) ?? point.y };
  }
  const point = { x: rect.left - box.left + rect.width / 2, y: rect.bottom - box.top };
  if (kind === "lobby")
    return {
      point,
      aisle: geometry.lastAisle,
      door: geometry.small || element.closest(".po-room")?.hasAttribute("data-below") ? { x: point.x, y: geometry.lastAisle } : { x: geometry.lobbyDoor, y: geometry.lastAisle },
    };
  return { point, aisle: aisleBelow(element.closest(".po-row"), box) ?? point.y };
}

// Down to the aisle, along it, up or down the walkway to the other aisle,
// along that one and in.
function route(from, to, geometry) {
  const a = from.door ?? { x: from.point.x, y: from.aisle };
  const b = to.door ?? { x: to.point.x, y: to.aisle };
  const out = [from.point, a];
  if (Math.abs(a.y - b.y) > 2) {
    const lanes = geometry.lanes?.length ? geometry.lanes : [geometry.walkway];
    const cost = (x) => Math.abs(a.x - x) + Math.abs(b.x - x);
    const lane = lanes.reduce((best, x) => (cost(x) < cost(best) ? x : best));
    out.push({ x: lane, y: a.y }, { x: lane, y: b.y });
  }
  out.push(b, to.point);
  return out;
}

// ---- Who is in the office ------------------------------------------------------

// One entry per agent: the viewer's agents from Agents, plus any agent the
// ledger has turns for that Agents doesn't list (named by its key), sorted by
// name. `live` is its turns with no end that the feed hasn't closed, newest
// first; `mark` is how its latest ended turn went, if badly.
function cast(roster, book, viewer) {
  const people = new Map();
  // Agents lists an agent the viewer doesn't own too; its name still names it.
  const listed = new Map();
  for (const agent of roster?.agents ?? []) {
    if (!agent?.pubkey) continue;
    if (agent.name && !listed.has(agent.pubkey)) listed.set(agent.pubkey, agent.name);
    if (agent.owner && viewer && agent.owner !== viewer) continue;
    if (!people.has(agent.pubkey)) people.set(agent.pubkey, { pubkey: agent.pubkey, name: agent.name || short(agent.pubkey), unnamed: !agent.name });
  }
  const turns = book ? book.turns() : [];
  for (const turn of turns)
    if (!people.has(turn.agent))
      people.set(turn.agent, { pubkey: turn.agent, name: listed.get(turn.agent) ?? short(turn.agent), unnamed: !listed.has(turn.agent) });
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
      const latest = lastEnded(mine);
      const mark = latest?.outcome === "error" ? "failed" : latest?.outcome === "stopped" ? "stopped" : undefined;
      return { ...person, turns: mine, live, latest, mark };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// A failed or stopped mark lasts past midnight, so its line names the day
// too, and the desk and its caption agree.
function restingLine(person, today) {
  const latest = person.latest;
  const when = latest && (latest.endedAt < today ? `${dayLabel(latest.endedAt)}, ${time(latest.endedAt)}` : time(latest.endedAt));
  if (person.mark === "failed") return `Failed at ${when}`;
  if (person.mark === "stopped") return `Stopped at ${when}`;
  if (!latest || latest.endedAt < today) {
    const unknown = person.turns.some((turn) => !turn.endedAt && turn.start >= today);
    return unknown ? "Status unknown" : "No turns today";
  }
  return `Idle since ${when}`;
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
    } else if ((kind === "acp_read" || kind === "acp_write") && !turn.endedAt) {
      const method = str(payload.method);
      const trailFor = () => {
        let trail = trails.get(id);
        if (!trail) {
          trail = { calls: [], latest: undefined, callAt: undefined, asking: undefined };
          trails.set(id, trail);
        }
        return trail;
      };
      // An approval prompt waits on the owner until it is answered.
      if (kind === "acp_read" && method === "session/request_permission") {
        const params = object(payload.params) ?? {};
        trailFor().asking = { at, id: payload.id, call: str(object(params.toolCall)?.toolCallId) };
      } else if (kind === "acp_write" && !method && payload.id !== undefined) {
        const trail = trails.get(id);
        if (trail?.asking && trail.asking.id === payload.id) trail.asking = undefined;
      }
      if (kind !== "acp_read" || method !== "session/update") return saved(turn) !== before;
      const update = object(object(payload.params)?.update) ?? {};
      const type = str(update.sessionUpdate);
      const trail = trailFor();
      if (type === "tool_call" || type === "tool_call_update") {
        const call = str(update.toolCallId);
        let entry = call ? trail.calls.find((one) => one.call === call) : undefined;
        if (!entry) {
          entry = { call, at, kind: "", title: "", status: "", helper: false };
          trail.calls.push(entry);
          if (trail.calls.length > CALL_LIMIT) trail.calls.shift();
          trail.callAt = Math.max(trail.callAt ?? -Infinity, at);
        }
        entry.kind = str(update.kind) || entry.kind;
        entry.title = (str(update.title) || entry.title).slice(0, 160);
        entry.status = str(update.status) || entry.status;
        entry.helper ||= isSubagent(object(update.rawInput));
        if (trail.asking && trail.asking.call === call && entry.status && entry.status !== "pending") trail.asking = undefined;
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

// An Agent (subagent) tool call: its input names the subagent to run.
const isSubagent = (input) =>
  !!input && (typeof input.subagent_type === "string" || (typeof input.description === "string" && typeof input.prompt === "string"));

// Running subagents, from a live turn's trail.
const helperCount = (trail) =>
  trail?.calls.filter((call) => call.helper && call.status !== "completed" && call.status !== "failed").length ?? 0;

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
function monitorText(call, whole) {
  const [, verb, rest] = stepParts(call);
  if (!rest) return verb;
  if (call.kind === "execute" && whole && rest.length > whole) return `${verb} ${rest.slice(0, whole)}…`;
  if (call.kind === "read" || call.kind === "edit") return `${verb} ${rest.split(/[\\/]/).at(-1)}`;
  if (call.kind === "search") return `${verb} ${rest.split(" for ").at(-1)}`;
  if (call.kind === "execute" && !whole) return `${verb} ${rest.split(/\s+/).slice(0, 2).join(" ")}`;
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
// B shoes, M mug. Back view seated 18 x 17; front view standing 12 x 22.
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
// Hands off the desk: leaning back, the arms hanging beside the chair.
const HANDS_OFF = [
  ...BIG_BACK.slice(0, 10),
  "..TTTTTTTTTTTTTT..",
  ".TTTTTTTTTTTTTTTT.",
  "TTtTTTTTTTTTTTTtTT",
  "TTtTTTTTTTTTTTTtTT",
  "TT.TTTTTTTTTTTT.TT",
  "TT.TTTTTTTTTTTT.TT",
  "TT..............TT",
  "SS..............SS",
  "SS..............SS",
];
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
// The walk: a wide stride with the arms swinging, the front hand on the
// chest and the other below the hem. The second frame is the first mirrored.
const BIG_WALK1 = [
  ...TOP.slice(0, 11),
  ".TTTTTTTTTTT",
  ".TSSTTTTTTTT",
  ".TSSTTTTTTTT",
  ".TTTTTTTTTTT",
  ".TTTTTTTTTTT",
  "..PPPPPPPSS.",
  "..PPPPPPPSS.",
  ".PPP....PPP.",
  ".PPP....PPP.",
  "PPP......PPP",
  "BBB......BBB",
];
const BIG_WALK2 = BIG_WALK1.map((row, index) => (index < 11 ? row : [...row].reverse().join("")));
// Seated on a lobby seat, facing front.
const BIG_SIT = [
  ...TOP,
  "STTTTTTTTTTS",
  "STTTTTTTTTTS",
  "SPPPPPPPPPPS",
  ".PPPPPPPPPP.",
  ".PPPPPPPPPP.",
  "..PP....PP..",
  "..PP....PP..",
  "..BB....BB..",
];
const BIG_SIT_BLINK = BIG_SIT.map((row) => row.replaceAll("K", "S"));
// Woken at the desk: seated, turned round, looking left or right.
const WAKE_L = BIG_SIT.map((row, index) => (index === 5 ? ".SKSSSSKSSS." : row));
const WAKE_R = BIG_SIT.map((row, index) => (index === 5 ? ".SSSKSSSSKS." : row));
const BIG_SIT_MUG = [...TOP, "STTTTTTTTTMM", "STTTTTTTTTMM", ...BIG_SIT.slice(14)];
const BIG_SIT_MUG_BLINK = BIG_SIT_MUG.map((row) => row.replaceAll("K", "S"));
// Leaning on a desk with one arm, checking in on its agent.
const LEAN = [
  ...TOP.map((row) => `${row}..`),
  "STTTTTTTTTTTTT",
  "STTTTTTTTTTT.S",
  "STTTTTTTTTTS..",
  ".TTTTTTTTTT...",
  ...LEGS.map((row) => `${row}..`),
];
const BIG_HEAD = TOP.slice(0, 9);
// A helper (subagent): a small copy of its agent, beside the desk.
const MINI = [
  "..HHHH..",
  ".HHHHHH.",
  ".HSSSSH.",
  ".SKSSKS.",
  ".SSSSSS.",
  "..SSSS..",
  ".TTTTTT.",
  "STTTTTTS",
  "STTTTTTS",
  ".TTTTTT.",
  ".PPPPPP.",
  ".PP..PP.",
  ".PP..PP.",
  ".BB..BB.",
];
const BELL = ["....##....", "...####...", "..######..", "..######..", "..######..", ".########.", "##########", "..........", "....##...."];
// The mug at the mouth, the arm up: over a seated front-facing agent.
const SIP = ["....MMMM....", "....MMMMS...", ".....MMSSS..", "......TTTTT.", ".......TTTT."];
const SPRITE_NAMES = new Map([
  [BIG_BACK, "back"],
  [BIG_BACK_TYPE, "type"],
  [HANDS_OFF, "hands"],
  [BIG_FRONT, "front"],
  [BIG_BLINK, "blink"],
  [BIG_MUG, "mug"],
  [BIG_MUG_BLINK, "mugBlink"],
  [BIG_WALK1, "walk1"],
  [BIG_WALK2, "walk2"],
  [BIG_SIT, "sit"],
  [BIG_SIT_BLINK, "sitBlink"],
  [WAKE_L, "wakeL"],
  [WAKE_R, "wakeR"],
  [BIG_SIT_MUG, "sitMug"],
  [BIG_SIT_MUG_BLINK, "sitMugBlink"],
  [LEAN, "lean"],
  [BIG_HEAD, "head"],
  [MINI, "mini"],
]);

// One silhouette per pronoun: she has long hair past the shoulders, he a
// short crop with the ears showing and a lower head, they (or nothing set)
// the sprites above.
const HEADS = {
  he: ["............", "...HHHHHH...", "..HHhhHHHH..", ".HSSSSSSSSH.", "SSSSSSSSSSSS", "SSSKSSSSKSSS", ".SSSSSSSSSS.", "..SSSSSSSS..", "....SSSS...."],
  she: ["...HHHHHH...", "..HHHHHHHH..", ".HHhhHHHHHH.", "HHHSSSSSSHHH", "HHSSSSSSSSHH", "HHSKSSSSKSHH", "HHSSSSSSSSHH", "HHHSSSSSSHHH", "HHH.SSSS.HHH"],
};
const BACKS = {
  he: [
    ".".repeat(18),
    ".".repeat(18),
    "....HHHHHHHHHH....",
    "...HHHhhHHHHHHH...",
    "...HHHHHHHHHHHH...",
    "..SHHHHHHHHHHHHS..",
    "....SSSSSSSSSS....",
    "......SSSSSS......",
    ".......SSSS.......",
  ],
  she: [
    "......HHHHHH......",
    "....HHHHHHHHHH....",
    "...HHHhhHHHHHHH...",
    "...HHhhHHHHHHHH...",
    "...HHHHHHHHHHHH...",
    "...HHHHHHHHHHHH...",
    "...HHHHHHHHHHHH...",
    "...HHHHHHHHHHHH...",
    "...HHHHHHHHHHHH...",
  ],
};
const SHE_BACK_TAIL = ["...HHHHHHHHHHHH...", "....HHHHHHHHHH....", ".....HHHHHHHH....."];
const SHE_FRONT_SIDES = 4;
const over = (row, top) => [...row].map((char, index) => (top[index] !== "." ? top[index] : char)).join("");

// From behind: 11 rows, the first two for a bun over the head; `tail` falls on the shirt.
const HAIR_BACK = {
  short: { head: ["", "", "", "", ...BACKS.he.slice(2)] },
  bob: { head: ["", "", "......HHHHHH......", "....HHHHHHHHHH....", "...HHHhhHHHHHHH...", "...HHhhHHHHHHHH...", "..HHHHHHHHHHHHHH..", "..HHHHHHHHHHHHHH..", "..HHHHHHHHHHHHHH..", "..HHHHHHHHHHHHHH..", "...HHH.SSSS.HHH..."] },
  long: { head: ["", "", ...BACKS.she], tail: [...SHE_BACK_TAIL] },
  bun: { head: [".......HHHH.......", "......HHhHHH......", "......HHHHHH......", ".....MMMMMMMM.....", "...HHHhhHHHHHHH...", "...HHhhHHHHHHHH...", "...HHHHHHHHHHHH...", "...HHHHHHHHHHHH...", "...SHHHHHHHHHHS...", "......HHHHHH......", ".......SSSS......."] },
  ponytail: { head: ["", "", "......HHHHHH......", "....HHHHHHHHHH....", "...HHHhhHHHHHHH...", "...HHHHHHHHHHHH...", "...HHHHHMMHHHHH...", "...HHHHHhHHHHHH...", "...SHHHHhHHHHHS...", ".....SSHhHHSS.....", ".......HhHH......."], tail: [".......HhHH.......", ".......HhHH.......", ".......HHHH.......", "........HH........"] },
  curly: { head: ["", "....HH.HHH.HH.....", "..HHHHHHHHHHHHH...", ".HHhHHHhHHHHhHHHH.", ".HHHHHHHHHHHHHHHH.", "HHHhHHHHhHHHHhHHHH", "HHHHHhHHHHHhHHHHHH", ".HHHHHHHHHHHHHHHH.", ".HHhHHHHhHHHhHHHH.", "..HHHHHHHHHHHHHH..", "....HH.SSSS.HH...."] },
};
const EXTRA_BACK = {
  headset: ["", "", ".....XXXXXXXX.....", "...XX........XX...", "..X............X..", "..X............X..", ".XX............XX.", ".Xx............xX.", ".XX............XX.", "", ""],
  cap: ["", "", ".....CCCCCCCC.....", "...CCCCCCCCCCCC...", "..CCCCCCccCCCCCC..", "..CCCCCCccCCCCCC..", "..cccc......cccc..", "", "", "", ""],
};
const HOOD_BACK = ["......tttttt......", "....tttTTTTttt....", "....ttTTTTTTtt....", ".....tttttttt....."];
// The shirt and arms for each way to sit: still, then the other hand frame. 20 wide.
const SIT_BACK = {
  upright: { dx: 0, dy: 0, body: 9, rows: BIG_BACK.slice(9).map((row) => `.${row}.`), type: [...BIG_BACK.slice(9, 12).map((row) => `.${row}.`), "TTTTTTtTTTTtTTTTTTT.", "SSTTTTtTTTTtTTTTTTT.", ".TTTTTTTTTTTTTTTTTT.", "..TTTTTTTTTTTTTTTTT.", ".................SS."] },
  in: {
    dx: 0, dy: 2, body: 8,
    rows: ["......TTTTTTTT......", "...TTTTTTTTTTTTTT...", "..TTTTTTTTTTTTTTTT..", ".TTTTTTTTTTTTTTTTTT.", "TTTTTTTTTTTTTTTTTTTT", "TTTtTTTTTTTTTTTTtTTT", "TTt.TTTTTTTTTTTT.tTT", "SS..TTTTTTTTTTTT..SS", "....TTTTTTTTTTTT...."],
    type: ["......TTTTTTTT......", "...TTTTTTTTTTTTTT...", ".TTTTTTTTTTTTTTTTTT.", "TTTTTTTTTTTTTTTTTTTT", "TTTTTTTTTTTTTTTTTTTT", "TTTtTTTTTTTTTTTTtTTT", "SSt.TTTTTTTTTTTT.tTT", "....TTTTTTTTTTTT..SS", "....TTTTTTTTTTTT...."],
  },
  back: {
    dx: 0, dy: 3, body: 12, chair: true,
    rows: ["....TTTTTTTTTTTT....", "..TTTTTTTTTTTTTTTT..", ".TTTTTTTTTTTTTTTTTT.", "TTTTTTTTTTTTTTTTTTTT", "TT.TTTTTTTTTTTTTT.TT", "SS.TTTTTTTTTTTTTT.SS"],
    type: ["....TTTTTTTTTTTT....", "..TTTTTTTTTTTTTTTT..", "TTTTTTTTTTTTTTTTTTT.", "SSTTTTTTTTTTTTTTTTTT", "...TTTTTTTTTTTTTT.TT", "...TTTTTTTTTTTTTT.SS"],
  },
  elbow: {
    dx: -2, dy: 1, body: 5,
    rows: ["SS..................", "SSS.................", "TTT.................", "TTT.................", "TTTTTTTTTTTTTT......", "TTTTTTTTTTTTTTTT....", "TTTTTTTTTTTTTTTTTT..", ".TTTTTTTTTTTTTTTTTT.", "..TTTTTTTTTTTTTTtTTT", "...TTTTTTTTTTTTT.tTT", "...TTTTTTTTTTTTT..SS", "...TTTTTTTTTTTTT...."],
    type: ["SS..................", "SSS.................", "TTT.................", "TTT.................", "TTTTTTTTTTTTTT......", "TTTTTTTTTTTTTTTT....", "TTTTTTTTTTTTTTTTTTT.", ".TTTTTTTTTTTTTTTTTTT", "..TTTTTTTTTTTTTTtTSS", "...TTTTTTTTTTTTT....", "...TTTTTTTTTTTTT....", "...TTTTTTTTTTTTT...."],
  },
};
// The head from behind, neck on row 10 of 11, then what falls on the shirt.
function headBack(x, y, look, pronoun, colours) {
  const style = styleOf(look, pronoun);
  const { head, tail = [] } = HAIR_BACK[style];
  const cap = look.extra === "cap";
  let out = grid(cap && style === "bun" ? ["", "", ...HAIR_BACK.bob.head.slice(2)] : cap ? ["", "", ...head.slice(2)] : head, x, y - 2, colours);
  if (look.extra === "hoodie") out += grid(HOOD_BACK, x, y + 8, colours);
  out += grid(tail, x, y + 9, colours);
  return EXTRA_BACK[look.extra] ? out + grid(EXTRA_BACK[look.extra], x, y - 2, colours) : out;
}
// Seated at the desk from behind. The chair's back stands before the shirt when leaning back.
function seatedBack(x, y, look, pronoun, colours, typing, A) {
  const sit = SIT_BACK[look.sit];
  const body = grid(typing ? sit.type : sit.rows, x - 1, y + sit.body, colours);
  const head = headBack(x + sit.dx, y + sit.dy, look, pronoun, colours);
  const chair = sit.chair ? rect(x + 3, y + 14, 12, 5, A.chair) + rect(x + 3, y + 14, 12, 1, A.chairHi) + rect(x + 4, y + 16, 10, 2, A.chair2) + rect(x - 1, y + 18, 3, 1, A.chair) + rect(x + 16, y + 18, 3, 1, A.chair) : "";
  // Leaning in, the shoulders cover the neck; otherwise the head is nearer.
  return look.sit === "in" ? head + body + (look.extra === "hoodie" ? grid(HOOD_BACK, x, y + 8, colours) : "") + grid(HAIR_BACK[styleOf(look, pronoun)].tail ?? [], x, y + 8, colours) : body + chair + head;
}
// The same six from the front, 12 x 9.
const HAIR_FRONT = {
  short: HEADS.he,
  bob: ["...HHHHHH...", "..HHHHHHHH..", ".HHHhhHHHHH.", "HHHSSSSSSHHH", "HHSSSSSSSSHH", "HHSKSSSSKSHH", "HHSSSSSSSSHH", ".HSSSSSSSSH.", "....SSSS...."],
  long: HEADS.she,
  bun: ["....HHHH....", "....MMMM....", "..HHhhHHHH..", ".HHSSSSSSHH.", ".HSSSSSSSSH.", ".SSKSSSSKSS.", ".SSSSSSSSSS.", "..SSSSSSSS..", "....SSSS...."],
  ponytail: ["...HHHHHH...", "..HHHHHHHH..", ".HHhhHHHHHMH", ".HHSSSSSSHHH", ".HSSSSSSSSHH", ".SSKSSSSKSHH", ".SSSSSSSSSHH", "..SSSSSSSS.H", "....SSSS...."],
  curly: [".HHHHHHHHHH.", "HHhHHHhHHHHH", "HHHHHHHHHhHH", "HHHSSSSSSHHH", "HHSSSSSSSSHH", "HHSKSSSSKSHH", "HHSSSSSSSSHH", ".HSSSSSSSSH.", "....SSSS...."],
};
const EXTRA_FRONT = {
  headset: ["...XXXXXX...", "..X......X..", ".X........X.", "X..........X", "XX........XX", "Xx........xX", "XX........XX", "X...........", ".XXX........"],
  cap: ["...CCCCCC...", "..CCCCCCCC..", ".CCCCCCCCCC.", ".cccccccccc."],
  hoodie: ["", "", "", "", "", "", "", "", "..tt....tt..", "..tttSSttt..", "....ttttt...", "....S..S...."],
};

const restyled = new Map();
function restyle(rows, pronoun, look) {
  if (!look || !out0(rows)) return rows;
  const style = styleOf(look, pronoun);
  const key = `${SPRITE_NAMES.get(rows)}:${style}:${look.extra}`;
  if (restyled.has(key)) return restyled.get(key);
  const out = [...rows];
  const pad = out[0].slice(12);
  // The sprite's own eyes: shut in a blink, to a side when woken.
  const eyes = [...rows[5]].map((char, index) => (char === "K" ? index : -1));
  HAIR_FRONT[style].forEach((row, index) => {
    out[index] = (index === 5 ? [...row].map((char, x) => (eyes.includes(x) ? "K" : char === "K" ? "S" : char)).join("") : row) + pad;
  });
  if (style === "long")
    for (let row = 9; row < Math.min(9 + SHE_FRONT_SIDES, out.length); row++) out[row] = `HH${out[row].slice(2, 10)}${out[row].length > 12 ? out[row].slice(10) : "HH"}`;
  (EXTRA_FRONT[look.extra] ?? []).forEach((top, index) => {
    if (top && index < out.length) out[index] = over(out[index], top.padEnd(out[index].length, "."));
  });
  restyled.set(key, out);
  return out;
}
const out0 = (rows) => rows[0].startsWith(TOP[0]);

const ROOM_ART = {
  wall: "#8f959c", wall2: "#7e848c", base: "#3a2a20", sky: "#86b4d8", sky2: "#a0c6e0", frame: "#2a2d36",
  desk: "#a8743f", desk2: "#84572e", deskTop: "#bb8649", deskHi: "#d6a463", deskSide: "#5f3d22", mon: "#262932", monHi: "#4a4f60", monSide: "#16181f",
  chair: "#48506a", chair2: "#343b52", chairHi: "#677193",
  sofa: "#5f7f95", sofa2: "#476478", sofaHi: "#7f9fb3", leaf: "#5b9150", leaf2: "#356438", pot: "#a9623f", counter: "#b4b7bc",
  counter2: "#6b6e77", screenOff: "#1b202b", rug: "#8594a6", rug2: "#6f7f93", face: "#efe8d8", lamp: "#ffd27a",
};
const ART = { light: ROOM_ART, dark: ROOM_ART };
const SCREENS = { on: "#10233a", crew: "#26304a", working: "#10233a", unknown: "#3a3d48", failed: "#5a1820", stopped: "#3a3d48", done: "#12321f", waiting: "#4a3510" };
const RED_X = "#ff8a8a";

// Each person's colours and desk prop come from their pubkey.
const HAIR = ["#3b2a20", "#d9a441", "#1d1d24", "#6b3e26", "#b8b8c4", "#9b3b2a", "#2b1d14", "#a0522d"];
const SKIN = ["#f1c7a0", "#e9b48a", "#8d5a3b", "#c98d63", "#f3d2b4", "#f0c09a"];
const SHIRT = ["#4f7cff", "#2fa36b", "#e0567a", "#f08c2e", "#8b5cf6", "#17a2b8", "#ca8a04", "#64748b"];
const PROPS = ["", "mug", "plant"];
const SITS = ["upright", "in", "back", "elbow"];
const EXTRAS = ["", "headset", "cap", "hoodie", ""];
const CAPS = ["#d9443c", "#2f6fd0", "#f2b134", "#2f9a68"];
// Hairstyles. A pronoun narrows the choice, as it did with two; without one, any of the six.
const STYLES = { she: ["long", "bun", "ponytail", "curly", "bob"], he: ["short", "curly", "bob"], any: ["short", "bob", "long", "bun", "ponytail", "curly"] };
const styleOf = (look, pronoun) => { const list = STYLES[pronoun] ?? STYLES.any; return list[look.style % list.length]; };
function looks(seed) {
  let hash = 2166136261;
  for (const char of String(seed)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  const pick = (list, shift) => list[(hash >>> shift) % list.length];
  return { seed: hash, hair: pick(HAIR, 0), skin: pick(SKIN, 5), shirt: pick(SHIRT, 10), prop: pick(PROPS, 20), style: hash >>> 13, sit: pick(SITS, 17), extra: pick(EXTRAS, 23), cap: pick(CAPS, 8) };
}
function palette(look, dark) {
  const dim = 1;
  const hair = shade(look.hair, dim);
  const shirt = shade(look.shirt, dim);
  return {
    H: hair,
    h: shade(hair, 1.25),
    S: shade(look.skin, dim),
    K: "#2a1d17",
    T: shirt,
    t: shade(shirt, 0.82),
    // A lighter slate on the dark floor, so the stride shows.
    P: "#3f465e",
    B: "#1b1b1f",
    M: "#d9663f",
    X: "#20232e",
    x: "#6fe3ff",
    C: shade(look.cap, dim),
    c: shade(look.cap, dim * 0.75),
  };
}

const rect = (x, y, width, height, fill, extra = "") =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${fill}"${extra}/>`;
const SHADOW = ' opacity=".18"';

// A grid of palette keys at half pixels: doubled with Scale2x, which rounds the steps, then lit from
// above and outlined where the figure ends. One-colour grids (signs, marks) are only doubled.
function grid(rows, x, y, colours) {
  const wide = Math.max(0, ...rows.map((row) => row.length)), high = rows.length;
  const at = (cx, cy) => { const c = rows[cy]?.[cx]; return c && colours[c] ? c : "."; };
  const big = Array.from({ length: high * 2 }, () => Array(wide * 2).fill("."));
  for (let cy = 0; cy < high; cy++) for (let cx = 0; cx < wide; cx++) {
    const c = at(cx, cy), up = at(cx, cy - 1), down = at(cx, cy + 1), left = at(cx - 1, cy), right = at(cx + 1, cy), odd = up !== down && left !== right;
    big[cy * 2][cx * 2] = odd && left === up ? left : c; big[cy * 2][cx * 2 + 1] = odd && right === up ? right : c;
    big[cy * 2 + 1][cx * 2] = odd && left === down ? left : c; big[cy * 2 + 1][cx * 2 + 1] = odd && right === down ? right : c;
  }
  const flat = Boolean(colours["#"]), seen = (cx, cy) => big[cy]?.[cx] ?? ".";
  const tone = (cx, cy) => {
    const c = seen(cx, cy); if (c === ".") return undefined;
    const base = colours[c]; if (flat || c === "K" || c === "x") return base;
    if (seen(cx - 1, cy) === "." || seen(cx + 1, cy) === "." || seen(cx, cy - 1) === "." || (seen(cx, cy + 1) === "." && cy < high * 2 - 1)) return shade(base, c === "S" ? 0.58 : 0.45);
    const same = (o) => o === c || o.toLowerCase() === c.toLowerCase();
    let f = 1;
    if (!same(seen(cx, cy - 1)) || seen(cx, cy - 2) === ".") f = 1.16;
    else if (!same(seen(cx, cy + 1)) || !same(seen(cx + 1, cy)) || seen(cx + 2, cy) === ".") f = 0.8;
    else if ("Hh".includes(c)) f = noise2(cx, cy >> 3) > 0.7 ? 1.16 : noise2(cx + 7, cy >> 2) > 0.74 ? 0.84 : 1;
    else if ("TtPC".includes(c)) f = 1.05 - 0.16 * (ordered(cx, cy) < (cy / (high * 2)) * 0.75 ? 1 : 0) - (noise2(cx >> 1, cy >> 2) > 0.86 ? 0.07 : 0);
    return f === 1 ? base : shade(base, f);
  };
  let out = "";
  for (let cy = 0; cy < high * 2; cy++) for (let start = 0; start < wide * 2; ) {
    const fill = tone(start, cy); let end = start + 1;
    while (end < wide * 2 && tone(end, cy) === fill) end++;
    if (fill) out += rect(x + start / 2, y + cy / 2, (end - start) / 2, 0.5, fill);
    start = end;
  }
  return out;
}
const dots = (rows, x, y, fill) => grid(rows, x, y, { "#": fill });

function shade(hex, factor) {
  const value = hex.replace("#", "");
  const channel = (index) => Math.max(0, Math.min(255, Math.round(parseInt(value.slice(index, index + 2), 16) * factor)));
  return `#${[0, 2, 4].map((index) => channel(index).toString(16).padStart(2, "0")).join("")}`;
}

// The light the room stands in; set once a render, before any art is asked for.
let roomLight = { key: "day", by: [1, 1, 1], night: 0 };
// What shines by itself keeps its colour at any hour.
const SELF = new Set([...Object.values(SCREENS), "#1b202b", "#ff8a8a", "#ffc857", "#5fe08a", "#9ec3ff", "#5f7fa8", "#9aa0ad", "#8fdcff", "#ffd070", "#8ff0b0", "#b8c8ff", "#ffe3a3", "#ffc46e", "#1d5078", "#9fd6f5"]);
const WOOD = new Set([ROOM_ART.desk, ROOM_ART.desk2, ROOM_ART.deskTop, ROOM_ART.deskHi]);
const CLOTH = new Set([ROOM_ART.sofa, ROOM_ART.sofa2, ROOM_ART.sofaHi, ROOM_ART.rug, ROOM_ART.rug2, ROOM_ART.chair, ROOM_ART.chair2]);
// Redraws a piece at half pixels: grain on wood, weave on cloth, a dark outline, then the room's light.
// Out come one path per colour, so a desk stays a few dozen kilobytes.
function halfPixels(markup, width, height, line) {
  const w = Math.round(width * 2), h = Math.round(height * 2), size = w * h;
  // A cell's colour, its alpha (0: empty), how warm lamplight makes it, and whether it glows by itself.
  const cells = new Float64Array(size * 3), alphas = new Float64Array(size), warm = new Float64Array(size), selves = new Uint8Array(size);
  let ox = 0, oy = 0;
  for (const [, group, open, x, y, rw, rh, fill, extra] of markup.matchAll(/<g transform="translate\(([^)]*)\)">|(<\/g>)|<rect x="([^"]*)" y="([^"]*)" width="([^"]*)" height="([^"]*)" fill="([^"]*)"([^>]*?)\/>/g)) {
    if (group !== undefined) { [ox, oy] = group.split(" ").map(Number); continue; }
    if (open) { ox = oy = 0; continue; }
    const alpha = Number(/ opacity="([^"]*)"/.exec(extra)?.[1] ?? 1), c = rgb(fill), self = SELF.has(fill), kind = WOOD.has(fill) ? 1 : CLOTH.has(fill) ? 2 : 0;
    const x0 = Math.max(0, Math.round((+x + ox) * 2)), y0 = Math.max(0, Math.round((+y + oy) * 2)), x1 = Math.min(w, Math.round((+x + +rw + ox) * 2)), y1 = Math.min(h, Math.round((+y + +rh + oy) * 2));
    for (let py = y0; py < y1; py++) for (let px = x0; px < x1; px++) {
      const at = py * w + px, to = at * 3;
      if (alpha >= 1) {
        const f = kind === 1 ? (noise2((px + py * 5) >> 4, py) > 0.72 ? 0.9 : noise2((px + 40) >> 3, py + 60) > 0.86 ? 1.07 : 1) : kind === 2 ? 1 - 0.07 * ((px + py) & 1) * (noise2(px >> 1, py >> 1) > 0.4 ? 1 : 0) : 1;
        for (let k = 0; k < 3; k++) cells[to + k] = Math.min(255, c[k] * f);
        alphas[at] = 1; warm[at] = 0; selves[at] = self ? 1 : 0;
      } else if (!alphas[at]) { for (let k = 0; k < 3; k++) cells[to + k] = c[k]; alphas[at] = alpha; selves[at] = self ? 1 : 0; }
      else { for (let k = 0; k < 3; k++) cells[to + k] += (c[k] - cells[to + k]) * alpha; alphas[at] = Math.max(alphas[at], alpha); if (self && alpha > 0.1) warm[at] = alpha; }
    }
  }
  const solid = (px, py) => px >= 0 && py >= 0 && px < w && py < h && alphas[py * w + px] === 1;
  const by = roomLight.by, edge = [22, 17, 20];
  // Red, green and blue in steps of three, then the alpha (256: opaque), as one number; -1 for an empty cell.
  const colour = (px, py) => {
    const at = py * w + px, alpha = alphas[at]; if (!alpha) return -1;
    const self = selves[at], outline = line && alpha === 1 && !self && (!solid(px - 1, py) || !solid(px + 1, py) || !solid(px, py - 1) || !solid(px, py + 1));
    let out = 0;
    for (let k = 0; k < 3; k++) {
      let v = cells[at * 3 + k];
      if (outline) v += (edge[k] - v) * 0.68;
      if (!self) v *= warm[at] ? by[k] + (1 - by[k]) * Math.min(1, warm[at] * 2.4) : by[k];
      out = out * 256 + Math.min(255, Math.round(v / 3) * 3);
    }
    return out * 512 + (alpha < 1 ? Math.round(alpha * 255) : 256);
  };
  const hex = (value, wide) => value.toString(16).padStart(wide, "0");
  const paths = new Map();
  for (let py = 0; py < h; py++) for (let px = 0, next = colour(0, py); px < w; ) {
    const fill = next; let end = px + 1;
    while (end < w && (next = colour(end, py)) === fill) end++;
    if (fill >= 0) paths.set(fill, `${paths.get(fill) ?? ""}M${px} ${py}h${end - px}v1h${px - end}z`);
    px = end;
  }
  return `<g transform="scale(.5)">${[...paths].map(([fill, d]) => `<path fill="#${hex(Math.floor(fill / 512), 6)}${fill % 512 < 256 ? hex(fill % 512, 2) : ""}" d="${d}"/>`).join("")}</g>`;
}
const IN_ROOM = /^(desk:(?!.*:bare)|person:(?!head)|seating|lounge|front|coffee|stand)/;
// SVG markup as a data URL, cached by key.
const artCache = new Map();
function svgArt(key, width, height, draw, extra = "") {
  const inRoom = IN_ROOM.test(key);
  if (inRoom) key += `@${roomLight.key}`;
  let url = artCache.get(key);
  if (!url) {
    if (artCache.size > 800) artCache.clear();
    url = `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges"${extra}>${inRoom ? halfPixels(draw(), width, height, !key.startsWith("person")) : draw()}</svg>`,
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
    let out = rect(0, 0, width, 18, A.wall) + rect(0, 12, width, 6, A.wall2) + rect(0, 12, width, 1, shade(A.wall2, 1.12)) + rect(0, 17, width, 1, A.base);
    for (let x = 6; x < width; x += 12) out += rect(x, 13, 1, 4, shade(A.wall2, 0.9));
    for (let index = 0; index < count; index++) {
      const x = Math.round(((index + 0.5) * width) / count) - 17;
      out += windowArt(x, -4, A, dark);
      // Curtains.
      out += rect(x - 3, 0, 5, 13, A.rug) + rect(x - 1, 0, 1, 13, shade(A.rug, 0.8)) + rect(x + 32, 0, 5, 13, A.rug) + rect(x + 34, 0, 1, 13, shade(A.rug, 0.8));
    }
    // Between the windows: a shelf of books, and a board with notes.
    if (width > 200) {
      let x = 83;
      out += rect(x, 10, 34, 1, A.frame) + rect(x, 11, 34, 1, A.base);
      for (const [w, tall, fill] of [[3, 7, "#d9534f"], [2, 6, "#f2c14e"], [3, 8, "#3f7fb5"], [2, 7, "#58b04f"], [3, 6, "#8b5cf6"]]) { out += rect(x + 2, 10 - tall, w, tall, shade(fill, dark ? 0.75 : 1)); x += w; }
      out += rect(x + 5, 6, 4, 4, A.pot) + rect(x + 4, 3, 6, 3, A.leaf) + rect(x + 12, 4, 6, 6, A.face) + rect(x + 13, 5, 4, 4, "#f2994a");
      out += rect(181, 1, 36, 10, A.frame) + rect(182, 2, 34, 8, dark ? "#cfc8b8" : "#fffdf5");
      for (const [nx, ny, fill] of [[184, 3, "#ffd95e"], [190, 3, "#ff9bb0"], [190, 7, "#8fd3ff"], [197, 3, "#a7e08a"], [204, 5, "#ffd95e"], [210, 3, "#8fd3ff"]]) out += rect(nx, ny, 4, 3, shade(fill, dark ? 0.85 : 1));
    }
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

// The lobby's reception: a tall plant, the counter with its name plate,
// monitor, bell and mug, and (in a full lobby) the coffee counter.
function receptionArt(dark, coffee) {
  const width = coffee ? 104 : 64;
  return svgArt(`reception:${dark}:${coffee}:${prefersReducedMotion()}`, width, 28, () => {
    const A = ART[dark ? "dark" : "light"];
    const counter = coffee ? 60 : 48;
    let out = plant(2, 6, A);
    out += rect(14, 27, counter + 2, 1, "#000000", ' opacity=".28"') + rect(14, 11, counter, 5, A.deskTop) + rect(14, 11, counter, 1, A.deskHi) + rect(14, 16, counter, 11, A.desk) + rect(14, 16, counter, 1, A.deskSide) + rect(14 + counter - 2, 12, 2, 15, A.deskSide);
    for (let x = 17; x < 14 + counter - 5; x += 4) out += rect(x, 18, 1, 8, A.desk2);
    const plate = 14 + counter / 2 - 8;
    out += rect(plate, 18, 16, 4, shade(A.deskTop, 1.1)) + rect(plate + 2, 19, 12, 2, A.desk);
    out += rect(20, 4, 12, 8, A.mon) + rect(21, 5, 10, 6, A.screenOff) + rect(25, 12, 2, 1, A.mon);
    out += rect(14 + counter - 14, 10, 4, 2, "#d8b24a") + rect(14 + counter - 13, 9, 2, 1, "#d8b24a");
    out += rect(14 + counter - 7, 9, 3, 3, "#d9663f");
    if (coffee) {
      out += rect(80, 8, 22, 18, A.counter) + rect(80, 8, 22, 2, A.counter2);
      out += rect(84, 2, 7, 6, "#2b2b30") + rect(86, 4, 3, 1, "#e05a47") + rect(93, 5, 2, 3, "#f4f4f4") + rect(96, 5, 2, 3, "#f4f4f4");
      if (!prefersReducedMotion())
        for (const [sx, sy, delay] of [[85, 0, 0], [87, 0, 0.7]])
          out += `<rect x="${sx}" y="${sy}" width="1" height="1" fill="#ffffff" opacity="0"><animate attributeName="opacity" values="0;.6;0" dur="2s" begin="${delay}s" repeatCount="indefinite"/></rect>`;
    }
    return out;
  });
}

// Lobby seating, in three sizes: full (sofa, two armchairs, coffee table,
// two plants), pair (sofa, armchair, plant) and sofa (sofa, plant). Pieces
// are dropped, never shrunk, so the art keeps the agents' scale.
const SEATING = { full: 104, pair: 88, sofa: 52 };
// Seat spots (sprite centre x, top y), sofa cushions first, then armchairs.
const SEATS = {
  full: [[40, -5], [64, -5], [18, -5], [86, -5]],
  pair: [[16, -5], [40, -5], [66, -5]],
  sofa: [[16, 3], [16, 3]],
};
function sofa(x, A) {
  return (
    rect(x - 3, 16, 52, 2, "#000000", ' opacity=".28"') +
    rect(x, 0, 44, 12, A.sofa) + rect(x, 0, 44, 1, A.sofaHi) + rect(x + 2, 7, 20, 4, A.sofaHi) + rect(x + 22, 7, 20, 4, A.sofaHi) + rect(x + 21, 1, 1, 10, A.sofa2) +
    rect(x, 11, 44, 5, A.sofa2) + rect(x - 3, 4, 5, 12, A.sofa) + rect(x - 3, 4, 5, 1, A.sofaHi) + rect(x + 42, 4, 5, 12, A.sofa) + rect(x + 42, 4, 5, 1, A.sofaHi) + rect(x + 46, 5, 1, 11, A.sofa2) +
    rect(x + 4, 4, 6, 5, "#c99a4a") + rect(x + 4, 4, 6, 0.5, "#dcb568") + rect(x + 4, 8, 6, 1, "#98702f")
  );
}
const armchair = (x, A) =>
  rect(x, 4, 12, 11, A.sofa2) + rect(x + 2, 6, 8, 6, A.sofa) + rect(x, 15, 2, 2, A.desk2) + rect(x + 10, 15, 2, 2, A.desk2);
function seatingArt(dark, kind) {
  return svgArt(`seating:${dark}:${kind}`, SEATING[kind], 36, () => {
    const A = ART[dark ? "dark" : "light"];
    const rug = A.rug;
    if (kind === "full") {
      let out = rect(10, 10, 84, 24, rug) + rect(12, 12, 80, 20, shade(rug, 0.94)) + sofa(30, A);
      out += rect(40, 23, 24, 6, A.deskTop) + rect(40, 29, 24, 2, A.desk2) + rect(42, 31, 2, 2, A.desk2) + rect(60, 31, 2, 2, A.desk2);
      out += rect(44, 25, 6, 3, "#4f8cff") + rect(46, 24, 6, 3, "#e8c547") + rect(57, 24, 3, 3, "#d9663f");
      return out + armchair(12, A) + armchair(80, A) + plant(0, 22, A) + plant(96, 22, A);
    }
    if (kind === "pair") return rect(2, 10, 74, 24, rug) + rect(4, 12, 70, 20, shade(rug, 0.94)) + sofa(6, A) + armchair(60, A) + plant(80, 22, A);
    return `<g transform="translate(0 17)">${sofa(4, A)}</g>`;
  });
}

// A desk, 60 art px wide plus 20 per extra monitor: the main monitor (the
// HTML screen sits on it), the desk, its prop, the chair, and the agent in
// its pose. `pose`: "back" or "type" seated, "hands", "coffee" or "sip" idle, "front"
// standing beside a pushed-back chair (waiting), or none (an empty chair).
const LINE = "#2b1c14";
const DESK_W = 72;
const DESK_H = 46;
const DESK_TOP = 25;
const MONITOR_W = 20;
const deskWidth = (extra, seat = DESK_W) => seat + MONITOR_W * extra;
const SEAT_MAX = 144;
function deskArt({ state, dark, look, pronoun, pose, extra = 0, helpers = 0, bare = false, seat = DESK_W, fill, split }) {
  const width = deskWidth(extra, seat);
  // The person, chair and mug keep their place at the seat's middle.
  const o = (seat - DESK_W) / 2;
  return svgArt(`desk:${state}:${dark}:${look.seed}:${pronoun}:${pose}:${extra}:${helpers}:${bare ? "bare" : ""}:${seat}:${split}:${fill}`, width, DESK_H, () => {
    const A = ART[dark ? "dark" : "light"];
    const colours = palette(look, dark);
    // The main monitor runs the seat's width at today's height.
    const mx = 3;
    const mw = seat - 6;
    const g = mx + (mw - 42) / 2;
    let out = rect(mx, 0, mw, 23, A.mon) + rect(mx + 0.5, 0.5, mw - 1, 0.5, A.monHi) + rect(mx + 0.5, 22, mw - 1, 0.5, A.monHi) + rect(mx + mw, 1, 2, 22, A.monSide) + rect(mx + mw / 2 - 4, 23, 8, 2, A.monSide);
    // Split: two panes of 10, a 1 px bezel between; the other turn below.
    out += split ? rect(mx + 1, 1, mw - 2, 10, SCREENS[state] ?? A.screenOff) + rect(mx + 1, 12, mw - 2, 10, SCREENS[split]) : rect(mx + 1, 1, mw - 2, 21, SCREENS[state] ?? A.screenOff);
    if (state === "failed")
      for (let step = 0; step < 9; step++) out += rect(g + 16 + step, 6 + step, 2, 2, RED_X) + rect(g + 24 - step, 6 + step, 2, 2, RED_X);
    if (state === "stopped") out += rect(g + 17, 7, 8, 8, "#9aa0ad");
    // On after a turn: what it last wrote, dim and still.
    if (state === "on")
      for (const [x, y, w] of [[0, 4, 14], [0, 8, 23], [4, 12, 17], [0, 16, 3]]) out += rect(mx + 5 + x, y, w, 1, "#5f7fa8");
    if (state === "waiting") out += dots(BELL, g + 16, split ? 2 : 5, "#ffc857");
    if (state === "crew") out += crewArt(g + 21, 11);
    if (state === "unknown" && split) out += rect(g + 18, 2, 6, 2, "#9aa0ad") + rect(g + 22, 4, 2, 2, "#9aa0ad") + rect(g + 20, 6, 2, 1, "#9aa0ad") + rect(g + 20, 8, 2, 2, "#9aa0ad");
    else if (state === "unknown")
      out += rect(g + 18, 5, 6, 2, "#9aa0ad") + rect(g + 23, 6, 2, 4, "#9aa0ad") + rect(g + 20, 10, 4, 2, "#9aa0ad") + rect(g + 20, 15, 2, 2, "#9aa0ad");
    if (state === "done")
      for (const [x, y] of [[16, 11], [17, 12], [18, 13], [19, 12], [20, 11], [21, 10], [22, 9], [23, 8], [24, 7]])
        out += rect(g + x, y, 2, 2, "#5fe08a");
    if (!split && !SCREENS[state])
      // Off: a sheen across the glass.
      for (let step = 0; step < 14; step++) out += rect(mx + mw - 20 - step, 3 + step, 5, 1, "#ffffff", ' opacity=".06"') + rect(mx + mw - 12 - step, 3 + step, 2, 1, "#ffffff", ' opacity=".06"');
    const top = DESK_TOP;
    const desk = seat - 4 + MONITOR_W * extra;
    // Oak: the top with its bright back edge, the front between two pedestals of drawers.
    out = rect(1, top - 2, desk + 2, 1, A.deskHi) + out;
    out += rect(1, top - 1, desk + 2, 5.5, A.deskTop) + rect(1, top - 1, desk + 2, 0.5, A.deskHi) + rect(1, top + 3.5, desk + 2, 0.5, A.deskHi) + rect(1, top + 4, desk + 2, 1, A.desk2) + rect(1, top + 5, desk + 2, 0.5, LINE);
    out += rect(2, top + 5.5, desk, 12.5, A.desk2) + rect(2, top + 5.5, desk, 1, A.deskSide) + rect(desk + 0.5, top + 5.5, 2, 12.5, A.deskSide);
    for (const [dx, dw] of [[3, 18], [desk - 18.5, 18]])
      for (const [dy, dh] of [[6.5, 5], [12, 5.5]]) out += rect(dx, top + dy, dw, dh, LINE) + rect(dx + 0.5, top + dy + 0.5, dw - 1, dh - 1, A.desk) + rect(dx + 0.5, top + dy + 0.5, dw - 1, 0.5, A.deskTop) + rect(dx + 0.5, top + dy + dh - 1, dw - 1, 0.5, A.desk2) + rect(dx + dw / 2 - 2.5, top + dy + 1.5, 5, 1, LINE) + rect(dx + dw / 2 - 2.5, top + dy + 1.5, 5, 0.5, "#c9b28a");
    out += rect(2, top + 17.5, desk + 0.5, 0.5, LINE);
    // The screen's light on the desk top.
    const glow = { working: "#8fdcff", on: "#8fdcff", waiting: "#ffd070", done: "#8ff0b0", failed: "#ff8a8a", crew: "#b8c8ff" }[state];
    if (glow) for (const [inset, alpha] of [[3, ".22"], [8, ".25"], [15, ".3"]]) out += rect(mx + inset, top, mw - 2 * inset, 3, glow, ` opacity="${alpha}"`);
    // Knee room under the middle, in shadow.
    out += rect(21.5 + o, top + 5.5, 29, 12.5, "#1c1412") + rect(22.5 + o, top + 5.5, 27, 12, "#2a1f1b");
    // Extras on the tabletop, right of the agent; the name plate has the left.
    const things = 46 + o;
    const pick = fill === undefined ? look.seed : fill;
    out += onTop(things, pick, A, dark);
    if (look.prop !== "mug" || seat >= 80) out += onTop(things + 10, pick + 3, A, dark);
    for (let index = 0; index < (bare ? 0 : extra); index++) {
      const x = seat - 1 + MONITOR_W * index;
      out += rect(x, 9, 18, 14, A.mon) + rect(x + 0.5, 9.5, 17, 0.5, A.monHi) + rect(x + 1, 10, 16, 12, SCREENS.working) + rect(x + 7, 23, 4, 2, A.mon);
    }
    out += rect(27 + o, top + 1, 18, 2, "#2a2c36") + rect(28 + o, top + 1, 16, 1, "#6d7288");
    // The desk's own lamp, on from dusk to dawn, and the warm patch under it.
    if (seat >= 76 && look.prop !== "mug") {
      const x = seat - 11, on = roomLight.night > 0.25;
      out += rect(x + 2, 28, 5, 1, "#2c2f39") + rect(x + 4, 25, 0.5, 3, "#4d5262") + rect(x + 1.5, 23.5, 6, 2, on ? "#ffe3a3" : "#7d8494") + rect(x + 1.5, 23.5, 6, 0.5, on ? "#ffc46e" : "#a2a9b8");
      if (on) for (const [inset, alpha] of [[0, 0.16], [4, 0.2], [8, 0.24]]) out += rect(x - 8 + inset, top + 0.5, 19 - inset * 1.4, 3, "#ffc46e", ` opacity="${alpha * Math.min(1, roomLight.night * 1.4)}"`);
    }
    if (look.prop === "mug") {
      const x = seat - 9;
      out += rect(x, top, 4, 3, "#e8693c") + rect(x, top, 4, 1, "#7a3517") + rect(x + 4, top + 1, 1, 1, "#e8693c");
    }
    const cx = 27 + o;
    const chair = () =>
      rect(cx + 2, top + 6, 14, 10, A.chair) + rect(cx + 2, top + 6, 14, 1, A.chairHi) + rect(cx + 3, top + 8, 12, 7, A.chair2) + rect(cx + 2, top + 15, 14, 3, A.chair) +
      rect(cx + 8, top + 18, 2, 2, A.chair2) + rect(cx + 4, top + 20, 10, 1, A.chair2);
    if (pose === "front") {
      // Stood up, facing front, the chair pushed aside.
      out += rect(47 + o, top + 6, 12, 10, A.chair) + rect(48 + o, top + 7, 10, 8, A.chair2) + rect(47 + o, top + 15, 12, 3, A.chair);
      out += rect(52 + o, top + 18, 2, 2, A.chair2) + rect(49 + o, top + 20, 8, 1, A.chair2);
      out += rect(31 + o, 45, 10, 1, "#000000", SHADOW) + grid(restyle(BIG_FRONT, pronoun, look), 30 + o, 23, colours);
    } else if (pose === "coffee" || pose === "sip") {
      // Turned round in the chair with a coffee.
      out += rect(cx + 2, top + 1, 14, 12, A.chair) + rect(cx + 3, top + 2, 12, 10, A.chair2);
      out += rect(31 + o, 45, 10, 1, "#000000", SHADOW) + grid(restyle(pose === "sip" ? BIG_SIT : BIG_SIT_MUG, pronoun, look), 30 + o, top + 1, colours);
      if (pose === "sip") out += grid(SIP, 30 + o, top + 7, colours);
      out += rect(cx + 8, top + 19, 2, 1, A.chair2) + rect(cx + 4, top + 20, 10, 1, A.chair2);
    } else if (pose === "hands") {
      // Leaning back: the chair's back in front of the shirt.
      out += rect(cx + 4, top + 18, 10, 1, A.chair2) + grid([...Array(9).fill(""), ...HANDS_OFF.slice(9)], cx, top, colours) + headBack(cx, top, look, pronoun, colours);
      out += rect(cx + 3, top + 12, 12, 5, A.chair) + rect(cx + 4, top + 13, 10, 3, A.chair2);
      out += rect(cx + 2, top + 17, 14, 2, A.chair) + rect(cx + 8, top + 19, 2, 1, A.chair2) + rect(cx + 4, top + 20, 10, 1, A.chair2);
    } else if (pose === "wakeL" || pose === "wakeR") {
      // Turned round in the chair: its back behind, the seat under.
      out += rect(cx + 2, top + 1, 14, 12, A.chair) + rect(cx + 3, top + 2, 12, 10, A.chair2);
      out += rect(31 + o, 45, 10, 1, "#000000", SHADOW) + grid(restyle(pose === "wakeL" ? WAKE_L : WAKE_R, pronoun, look), 30 + o, top + 1, colours);
      out += rect(cx + 8, top + 19, 2, 1, A.chair2) + rect(cx + 4, top + 20, 10, 1, A.chair2);
    } else if (pose) {
      out += seatedBack(cx, top - 1, look, pronoun, colours, pose === "type", A);
      out += rect(cx + 2, top + 15, 14, 3, A.chair) + rect(cx + 2, top + 15, 14, 1, A.chairHi) + rect(cx + 8, top + 18, 2, 2, A.chair2) + rect(cx + 4, top + 20, 10, 1, A.chair2);
    } else out += chair();
    for (let index = 0; index < helpers; index++)
      out += rect(49 + o + 9 * index, 45, 7, 1, "#000000", SHADOW) + grid(MINI, 48 + o + 9 * index, bare ? 31 : 27, colours);
    return out;
  });
}

// A speech bubble with three dots, pale blue: waiting on a crewmate.
const SAY = ["##########", "#........#", "#........#", "#........#", "##########", ".##.......", "##........"];
const crewArt = (cx, cy) =>
  dots(SAY, cx - 5, cy - 4, "#9ec3ff") + rect(cx - 3, cy - 2, 2, 1, "#9ec3ff") + rect(cx, cy - 2, 2, 1, "#9ec3ff") + rect(cx + 3, cy - 2, 1, 1, "#9ec3ff");

// The waiting screen's bell, amber, for a small monitor.
const bellArt = () => svgArt("bell", 10, 9, () => dots(BELL, 0, 0, "#ffc857"));

// A floor lamp or a tall plant, for the gap beside a desk.
// Small things on the tabletop, 9 wide, standing at row 29; none reaches the glass of the screen.
function onTop(x, index, A, dark) {
  const paper = dark ? "#e6e2d6" : "#ece6d6", line = dark ? "#a89f8c" : "#cbbd9c";
  const kinds = [
    () => rect(x, 27, 8, 2, "#4f6fb0") + rect(x + 1, 25, 7, 2, "#c98448") + rect(x, 28, 8, 1, "#34497c"),
    () => rect(x + 2.5, 23.5, 0.5, 3, "#e8c547") + rect(x + 4, 23, 0.5, 3, "#d9663f") + rect(x + 5.5, 24, 0.5, 2, "#8fb3d9") + rect(x + 2, 25.5, 5, 3.5, "#6f7889") + rect(x + 2, 25.5, 5, 0.5, "#9aa4b5"),
    () => rect(x, 27, 8, 2, paper) + rect(x, 28, 8, 1, line) + rect(x + 1, 25, 8, 2, paper) + rect(x + 1, 26, 8, 1, line),
    () => rect(x + 1, 24, 7, 5, "#c79a63") + rect(x + 2, 25, 5, 3, "#8fb3d0") + rect(x + 2, 27, 5, 1, "#6f8296"),
    () => rect(x + 1, 26, 8, 2, "#d9dcdf") + rect(x + 2, 28, 6, 1, "#a9b2c0") + rect(x + 2, 24, 3, 2, "#f39a2d") + rect(x + 5, 24, 3, 2, "#f7b24a"),
    () => rect(x, 26, 4, 3, "#dcbb5a") + rect(x + 5, 25, 4, 3, "#cf8d9b") + rect(x + 1, 27, 2, 1, "#b99720"),
    () => rect(x + 1, 24, 1, 4, "#3a3f55") + rect(x + 7, 24, 1, 4, "#3a3f55") + rect(x + 2, 23, 5, 1, "#3a3f55") + rect(x, 26, 3, 3, "#e0567a") + rect(x + 6, 26, 3, 3, "#e0567a"),
  ];
  return rect(x, 29, 9, 1, "#000000", ' opacity=".14"') + kinds[index % kinds.length]();
}
// What stands at the ends of a row, 18 x 46: a floor lamp, a water cooler, a filing cabinet, a coat stand.
const standArt = (kind) =>
  svgArt(`stand:${kind}:${roomLight.night > 0.25}`, 18, 46, () => {
    const A = ROOM_ART, on = roomLight.night > 0.25;
    if (kind === "lamp") return rect(8.5, 16, 1, 27, "#3a3e4a") + rect(9, 16, 0.5, 27, "#6a7082") + rect(5.5, 43, 7, 1.5, "#2c2f39") + rect(6, 6, 6, 1, on ? "#ffc46e" : "#c9bfa6") + rect(5, 7, 8, 3, on ? "#ffe3a3" : "#ddd3b9") + rect(4, 10, 10, 4, on ? "#ffe3a3" : "#d0c5a9") + rect(4, 14, 10, 1.5, on ? "#ffc46e" : "#a99e84");
    if (kind === "cooler") return rect(5, 14, 8, 11, "#7fa9c4") + rect(6, 13, 6, 1, "#a9c9dc") + rect(6, 16, 1.5, 7, "#b9d6e6") + rect(5, 20, 8, 0.5, "#9cc1d6") + rect(4, 25, 10, 2, "#c5c9cf") + rect(4, 27, 10, 17, "#5b6272") + rect(4, 27, 2, 17, "#6e7687") + rect(6, 29, 6, 5, "#2f3440") + rect(7, 30, 1, 1.5, "#5f8fd0") + rect(10, 30, 1, 1.5, "#c9584a") + rect(7, 33, 4, 0.5, "#8b93a5");
    if (kind === "files") { let out = rect(3, 20, 12, 24.5, "#7a8292") + rect(3, 20, 12, 1.5, "#a3abba") + rect(13.5, 21.5, 1.5, 23, "#5b6272"); for (const y of [23, 30, 37]) out += rect(4, y, 9, 6, "#4b5160") + rect(4.5, y + 0.5, 8, 5, "#8b93a4") + rect(4.5, y + 0.5, 8, 0.5, "#a9b1c0") + rect(7, y + 2.5, 3, 1, "#3a3f4d"); return out + rect(4, 17.5, 8, 2.5, "#9c6a3c") + rect(5, 16, 7, 1.5, "#d2cbb8"); }
    return rect(8.5, 9, 1, 35, A.deskSide) + rect(9, 9, 0.5, 35, A.desk) + rect(5, 43.5, 8, 1, A.deskSide) + rect(5, 10, 8, 1, A.deskSide) + rect(4, 8.5, 1, 2, A.deskSide) + rect(13, 8.5, 1, 2, A.deskSide) + rect(3.5, 11, 5.5, 15, "#55667f") + rect(4, 11, 1, 14, "#6f819b") + rect(10, 11, 4.5, 11, "#8a5a4a") + rect(10.5, 11, 1, 10, "#a5715e") + rect(6, 6, 6, 3, "#5d4a3c") + rect(5, 8, 8, 1, "#4a3a2f");
  });
// The sky for the day, the same in every window until the day changes. Not the real weather.
const skyOf = (_dark, now) => { const day = Math.floor((now - new Date(now).getTimezoneOffset() * 60_000) / 86_400_000); return day % 3 === 1 ? "rain" : "clear"; };
// The lit sign's letters, and the sign and clock they hang on, before the glass.
const signLetters = (w, tall, signs) => svgArt(`letters:${w}:${tall}:${signs}`, w, tall, () => letters("BUZZ", 13, 8, "#6fe3ff") + (signs === "lobby" ? letters("LOBBY", w - 43, 8, "#ffcf5e") : ""));
function parkArt(w, tall, now, signs) {
  const at = new Date(now);
  return svgArt(`park:${w}:${tall}:${signs}:${at.getHours() * 60 + at.getMinutes()}`, w, tall, () => {
    // At the left: the sun passes behind them only early in the morning.
    const middle = 26;
    return sign("BUZZ", middle - 13, 8, "#6fe3ff", true) + rect(middle + 25, 3, 1, 5, "#3a3d48") + wallClock(middle + 20, 7, { ...ROOM_ART, frame: "#20232c" }, now) + (signs === "lobby" ? sign("LOBBY", w - 43, 8, "#ffcf5e", true) : "");
  });
}
// ---- The park behind the glass -----------------------------------------------------
// Drawn on a canvas at the office's art pixel, ten frames a second: sky and sun, hills, a pond, a lawn
// and five kinds of tree. A gust crosses from left to right; trees, grass, leaves and rain follow it.
const PARK_FPS = 10;
const SETTLE_MS = 150;
const GUST_MS = 7000;
const noise2 = (x, y) => { let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0; n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
const softNoise = (x, y) => { const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, a = noise2(ix, iy), b = noise2(ix + 1, iy), c = noise2(ix, iy + 1), d = noise2(ix + 1, iy + 1); return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy; };
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const ordered = (x, y) => (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const blend = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);
const clamp = (v, low = 0, high = 1) => Math.max(low, Math.min(high, v));
class Pixels {
  constructor(w, h) { this.w = w; this.h = h; this.data = new Uint8ClampedArray(w * h * 4); }
  put(x, y, c, alpha = 1) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const at = (y * this.w + x) * 4, d = this.data;
    if (alpha >= 1 || !d[at + 3]) { d[at] = c[0]; d[at + 1] = c[1]; d[at + 2] = c[2]; d[at + 3] = Math.round(255 * Math.min(1, alpha)); return; }
    for (let k = 0; k < 3; k++) d[at + k] += (c[k] - d[at + k]) * alpha;
    d[at + 3] = Math.max(d[at + 3], 255 * alpha);
  }
  // The pixels that are painted: where, and their colour as one number.
  dots() {
    const all = new Uint32Array(this.data.buffer), at = [];
    for (let k = 0; k < all.length; k++) if (all[k]) at.push(k);
    return { x: Int16Array.from(at, (k) => k % this.w), y: Int16Array.from(at, (k) => Math.floor(k / this.w)), c: Uint32Array.from(at, (k) => all[k]) };
  }
  paint(context) { context.putImageData(new ImageData(this.data, this.w, this.h), 0, 0); }
}
// Leaves in five tones, from the shade to the sun.
const LEAVES = {
  oak: ["#1c4638", "#2c653d", "#478a42", "#7bb04c", "#c0d968"],
  pine: ["#12363a", "#1d4f48", "#2f6b52", "#4e8a5f", "#86b47b"],
  birch: ["#46632f", "#65823a", "#88a045", "#adb758", "#d3cd80"],
  blossom: ["#6b4059", "#8f5a74", "#b37a8d", "#d0a0a9", "#e8c9c8"],
  maple: ["#5f3127", "#86482e", "#ab6a38", "#c98f4c", "#e3bd7c"],
};
const LAWN = ["#2f6a48", "#458650", "#64a258", "#8bbd62", "#b9d77a"];
const BARK = { oak: ["#3d2a22", "#5f4330", "#8a6646"], pine: ["#3a2822", "#573c2c", "#7a573c"], birch: ["#8f9496", "#d9dcd8", "#fbfaf2"], blossom: ["#38262a", "#573b3a", "#7f5a50"], maple: ["#37261f", "#59402f", "#836045"] };
// A tree `high` px tall. `sun` runs from -1 (light from the left) to 1; `far` pales it towards the haze.
function growTree(kind, high, seed, sun, tint) {
  const rand = (k) => noise2(seed * 31 + k, seed * 7 + 5);
  const wide = { oak: 0.86, maple: 0.8, blossom: 0.94, birch: 0.5, pine: 0.56 }[kind] * high;
  const w = Math.ceil(wide) + 14 + Math.ceil(high / 4), h = high + 2, cx = Math.floor(w / 2);
  const tones = LEAVES[kind].map((hex) => tint(rgb(hex))), bark = BARK[kind].map((hex) => tint(rgb(hex)));
  const lx = Math.sign(sun || 1) * Math.max(0.4, Math.abs(sun)) * 0.75;
  const phases = [0, 1].map((phase) => {
    const px = new Pixels(w, h);
    const line = (x0, y0, x1, y1, thick) => { const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1); for (let k = 0; k <= n; k++) { const x = Math.round(x0 + ((x1 - x0) * k) / n), y = Math.round(y0 + ((y1 - y0) * k) / n); for (let t = 0; t < thick; t++) px.put(x + t, y, bark[thick === 1 ? 1 : lx < 0 ? (t === 0 ? 2 : t === thick - 1 ? 0 : 1) : t === thick - 1 ? 2 : t === 0 ? 0 : 1]); } };
    const thick = Math.max(1, Math.round(high / (kind === "birch" ? 16 : 11)));
    line(cx - Math.floor(thick / 2), h - 1, cx - Math.floor(thick / 2), Math.round(h - high * (kind === "pine" ? 0.5 : 0.62)), thick);
    if (high > 24 && kind !== "birch" && kind !== "pine") for (let t = 0; t < 2; t++) px.put(cx - Math.floor(thick / 2) - 1 + t * (thick + 1), h - 1, bark[t]);
    if (kind === "birch") for (let y = h - 3; y > h - high * 0.55; y -= 3 + Math.floor(3 * rand(y))) px.put(cx - Math.floor(thick / 2) + (y % 2 ? 0 : thick - 1), y, rgb("#5b5a58"));
    const leaf = (x, y, light, edge) => {
      const speck = noise2((x >> 1) + seed * 13 + phase * 97, y + seed * 3) - 0.5;
      const still = noise2(x + seed * 17, y * 3 + seed) - 0.5;
      const tone = Math.round(1.9 + light * 2.3 + (speck * 0.7 + still * 0.9) - (edge ? 0.8 : 0));
      px.put(x, y, tones[clamp(tone, 0, 4)]);
    };
    if (kind === "pine") {
      const tiers = Math.max(3, Math.round(high / 9));
      for (let k = tiers - 1; k >= 0; k--) {
        const top = h - high + (k * high * 0.84) / tiers - 1, deep = (high * 0.84) / tiers + high * 0.09, reach = (wide / 2) * (0.24 + (0.76 * (k + 1)) / tiers);
        for (let y = Math.max(0, Math.floor(top)); y < top + deep; y++) { const f = (y - top) / deep, half = reach * Math.pow(f, 0.85); for (let x = Math.ceil(cx - half); x <= cx + half; x++) { if (f > 0.75 && noise2(x + seed, k * 7) > 0.55 && f > 0.75 + 0.2 * noise2(x, seed)) continue; const side = (x - cx) / Math.max(1, reach); leaf(x, y, side * lx * 1.1 + 0.42 - f * 0.95, f > 0.85); } }
      }
    } else {
      const crown = { oak: [0.63, 0.35, 0.3], maple: [0.62, 0.32, 0.34], blossom: [0.68, 0.4, 0.23], birch: [0.62, 0.19, 0.36] }[kind];
      const oy = h - high * crown[0], rx = high * crown[1], ry = high * crown[2];
      const count = kind === "birch" ? 20 : high < 28 ? 9 : 30;
      const clumps = Array.from({ length: count }, (_, k) => { const a = k * 2.4 + rand(k) * 0.8, d = Math.sqrt((k + 0.4) / count); return { x: cx + Math.cos(a) * rx * d * 0.86, y: oy + Math.sin(a) * ry * d * 0.86, r: high * (kind === "birch" ? 0.075 : high < 28 ? 0.13 : 0.1) * (0.85 + rand(k + 40) * 0.5) + 0.6 }; });
      if (high > 20) clumps.filter((_, k) => k % 3 === 0).forEach((c) => line(cx, Math.round(h - high * 0.42), Math.round(c.x), Math.round(c.y), 1));
      // Lower clumps first, so each upper one throws its dark foot over the next.
      clumps.sort((a, b) => b.y - a.y);
      for (const c of clumps) for (let y = Math.floor(c.y - c.r - 1); y <= c.y + c.r + 1; y++) for (let x = Math.floor(c.x - c.r - 1); x <= c.x + c.r + 1; x++) {
        const dx = (x - c.x) / c.r, dy = (y - c.y) / (c.r * 0.86), d = Math.hypot(dx, dy);
        if (d > 0.84 + 0.34 * noise2(x + seed * 5, y + seed * 11)) continue;
        const own = dx * lx * 0.75 - dy * 0.72, whole = ((x - cx) / rx) * lx * 0.42 - ((y - oy) / ry) * 0.34;
        leaf(x, y, own * 0.72 + whole, dy > 0.55 && d > 0.7);
      }
    }
    return px;
  });
  // Seven bends, from a little back to hard over: how far each row moves, the top most.
  const bends = Array.from({ length: 7 }, (_, k) => Int16Array.from({ length: h }, (_, y) => Math.round((k - 1) * Math.pow(clamp((h - 1 - y) / high), 1.7) * Math.max(0.6, high / 27))));
  return { h, cx, high, phases: phases.map((px) => px.dots()), bends };
}
// How hard it blows at x, 0 to 1.2: a front that arrives fast, eases off and springs back a little.
function windAt(at, wide, ms, rain) {
  const x = at / 2, w = wide / 2, turn = (ms % GUST_MS) / GUST_MS, front = turn * (w + 190) - 40, d = front - x;
  const gust = d < -16 ? 0 : d < 0 ? 1 + d / 16 : d < 70 ? Math.exp(-d / 60) * (0.86 + 0.24 * Math.cos(d / 6)) : 0.3 * Math.exp(-(d - 70) / 30) * Math.cos((d - 70) / 11);
  return gust + (rain ? 0.26 : 0.1) + 0.1 * Math.sin(2 * Math.PI * 3 * turn - x / 17);
}
// ---- One light for the whole room, set by the hour --------------------------------
const DAWN = 6.5, DUSK = 18.2;
const hourOf = (now) => { const at = new Date(now); return at.getHours() + Math.floor(at.getMinutes() / 10) / 6; };
const between = (stops, hour) => { let k = 0; while (k < stops.length - 2 && hour > stops[k + 1][0]) k++; const [h0, a] = stops[k], [h1, b] = stops[k + 1]; return blend(a, b, clamp((hour - h0) / (h1 - h0))); };
// What the light does to a colour, [red, green, blue]; the last number is how far the night has come.
const LIGHT = [[0, [0.44, 0.45, 0.58, 1]], [5.2, [0.42, 0.45, 0.63, 1]], [6.6, [0.7, 0.65, 0.72, 0.45]], [8, [0.93, 0.87, 0.82, 0.05]], [10.5, [0.99, 0.98, 0.96, 0]], [14, [1, 1, 0.98, 0]], [16.2, [0.98, 0.91, 0.82, 0]], [17.7, [0.86, 0.69, 0.62, 0.3]], [18.7, [0.6, 0.54, 0.66, 0.75]], [20, [0.48, 0.48, 0.57, 1]], [24, [0.46, 0.47, 0.57, 1]]];
function lightOf(hour) {
  const [r, g, b, night] = between(LIGHT, hour), day = clamp((hour - DAWN) / (DUSK - DAWN)), up = hour > DAWN - 0.3 && hour < DUSK + 0.3;
  const high = Math.sin(Math.PI * day);
  // The moon takes the sun's road by night.
  const p = up ? day : (((hour - DUSK + 24) % 24) + 0.0) / (24 - DUSK + DAWN);
  return { key: hour.toFixed(2), by: [r, g, b], night, up, high: up ? high : Math.sin(Math.PI * p), low: up ? Math.pow(1 - high, 1.7) : 0, x: 0.06 + 0.88 * p, slant: clamp((0.5 - p) * 2.6, -1.3, 1.3) };
}
const lit = (c, light) => c.map((v, k) => v * light.by[k]);
const SKIES = [
  [0, ["#0d1230", "#131a3e", "#1b2450", "#27315f", "#333c68"]], [5.4, ["#141a40", "#222a58", "#3e3f70", "#6d5a7e", "#9a7382"]], [6.8, ["#5f7fae", "#8a9cbd", "#c0b1b8", "#e6bf9f", "#f3cd98"]], [8.6, ["#6f9fc9", "#8ab3d3", "#a8c7da", "#c6d6d9", "#dfe0cf"]],
  [12, ["#6ba0cc", "#86b4d8", "#a0c6e0", "#bbd6e5", "#d3e3e8"]], [15.6, ["#7199c0", "#92b0cb", "#b5c5cd", "#d6d2bf", "#e6d5ae"]], [17.6, ["#536a9c", "#8a81a2", "#c48f8d", "#e8a574", "#f3bd7a"]], [18.6, ["#2a3163", "#4a4376", "#7d597e", "#b2707a", "#cf8d74"]], [20, ["#10163a", "#171f48", "#212a59", "#2d3766", "#3b426c"]], [24, ["#0d1230", "#131a3e", "#1b2450", "#27315f", "#333c68"]],
];
const skyAt = (hour) => [0, 1, 2, 3, 4].map((k) => between(SKIES.map(([h, list]) => [h, rgb(list[k])]), hour));
// Everything below is measured in half pixels of the office's art.
function parkScene({ w, tall, over, rain, hour, near }) {
  const light = lightOf(hour), { night, low, up } = light, dark = night > 0.6;
  const ground = over - Math.round(over * 0.3);
  const R = up ? 10 : 7;
  const sx = Math.round(light.x * w), sy = Math.round(ground - 4 - (ground - R - 14) * Math.pow(light.high, 0.42));
  let sky = skyAt(hour);
  if (rain) { const cloud = ["#7d8d9b", "#8f9da9", "#a1adb6", "#b2bcc3", "#c1c9cd"].map((hex) => rgb(hex).map((v, k) => v * Math.min(1, light.by[k] + 0.02) * (dark ? 0.62 : 1))); sky = sky.map((c, k) => blend(c, cloud[k], 0.85)); }
  const haze = blend(sky[3], sky[4], 0.4), calm = (c) => { const g = c[0] * 0.3 + c[1] * 0.55 + c[2] * 0.15; return blend(c, [g, g, g * 1.03], 0.2); };
  // Lit by the hour, a little greyer than the room, and paler the farther it stands.
  const tint = (far) => (c) => { const out = lit(calm(c), light).map((v) => v * (dark ? 0.72 : 0.94)); return blend(blend(out, haze, 0.1 + far * 0.86), rain ? [116, 130, 140].map((v, k) => v * light.by[k]) : haze, rain ? 0.2 : 0); };
  const back = new Pixels(w, tall);
  const glow = up ? blend(rgb("#fff7da"), rgb("#ffcf8a"), low) : rgb("#b9c6f2");
  for (let y = 0; y < ground + 3; y++) for (let x = 0; x < w; x++) {
    const f = clamp((y / ground) * 4.3 - 0.2 + (ordered(x, y) - 0.5) * 0.95, 0, 4);
    const d = Math.hypot(x - sx, y - sy), shine = rain ? 0 : Math.floor(clamp((up ? 0.78 : 0.4) * Math.exp(-Math.max(0, d - R) / (up ? 26 + 22 * low : 11))) * 8 + ordered(x, y) * 0.95) / 8;
    back.put(x, y, blend(sky[Math.round(f)], glow, clamp(shine)));
  }
  if (night > 0.5 && !rain) for (let k = 0; k < w / 7; k++) back.put(Math.floor(noise2(k, 1) * w), 7 + Math.floor(noise2(k, 2) * (ground - 20)), rgb("#fff6dc"), (0.3 + 0.6 * noise2(k, 3)) * night);
  if (!rain) for (let y = -R - 2; y <= R + 2; y++) for (let x = -R - 2; x <= R + 2; x++) {
    const d = Math.hypot(x, y); if (d >= R + 0.3) continue;
    const moon = noise2((x + 40) >> 2, (y + 30) >> 2) > 0.68 ? "#cfcbb6" : "#f4eed2";
    back.put(sx + x, sy + y, up ? blend(rgb(d < R - 3 ? "#fffdf0" : d < R - 1 ? "#fff2b8" : "#ffe08a"), rgb(d < R - 3 ? "#fff0c0" : "#ffb765"), low * 0.8) : rgb(moon));
  }
  // Three lines of hills
  [[27, 0.84, 46, 0.2], [18, 0.68, 30, 1.7], [10, 0.5, 20, 4.1]].forEach(([rise, far, wave, off], n) => {
    const tones = ["#2f5a55", "#41705b", "#5c8763", "#7f9f6c"].map((hex) => tint(far)(rgb(hex)));
    const top = (x) => ground - Math.round((rise * over) / 88 + 5 * Math.sin(x / wave + off) + 2.4 * Math.sin(x / (wave * 0.37) + off * 2) + (n === 2 ? 3.4 * softNoise(x / 2.2, 77) : 0));
    for (let x = 0; x < w; x++) for (let y = Math.max(6, top(x)); y < ground + 4; y++) { const slope = (top(x + 3) - top(x - 3)) * (sx > x ? 1 : -1), deep = (y - top(x)) / 14; back.put(x, y, tones[clamp(Math.round(2.4 - deep - slope * 0.2 + (ordered(x, y) - 0.5) * 1.2 + (noise2(x >> 1, y) - 0.5)), 0, 3)]); }
  });
  const trees = [];
  const add = (kind, x, base, size, far, seed) => trees.push({ x, base, far, tree: growTree(kind, Math.round(size), seed, clamp(((sx - x) / w) * 2.4, -1, 1), tint(far)) });
  const kinds = ["oak", "pine", "maple", "birch", "oak", "pine", "blossom"];
  for (let x = 3, k = 0; x < w; k++, x += 11 + Math.floor(noise2(k, 21) * 15)) add(kinds[(k * 3 + (k % 2)) % 7], x, ground + 2 + (k % 2) * 2, over * (0.2 + 0.15 * noise2(k, 22)), 0.56, 300 + k);
  [0.035, 0.12, 0.2, 0.29, 0.4, 0.61, 0.7, 0.775, 0.925, 0.975].forEach((at, k) => add(["pine", "oak", "birch", "pine", "oak", "pine", "oak", "birch", "maple", "pine"][k], Math.round(at * w), ground + 9 + (k % 3) * 4, over * (0.46 + 0.14 * noise2(k, 31)), 0.27, 60 + k));
  near.forEach((at, k) => add(["oak", "birch", "maple", "pine", "blossom"][k % 5], Math.round(at), Math.min(tall - 14, ground + 34 + (k % 2) * 5), over * 0.98, 0.05, 11 + k));
  const lawnTones = (far) => LAWN.map((hex) => tint(far)(rgb(hex)));
  const deepTones = [0.46, 0.34, 0.22, 0.13, 0.07].map(lawnTones);
  const zone = (y) => clamp(Math.floor(((y - ground) / 44) * 5), 0, 4);
  const pathTones = ["#a08663", "#bda37c", "#d2bf99"].map((hex) => tint(0.12)(rgb(hex)));
  const pond = { x: 0.5 * w, y: ground + 11, rx: Math.min(96, w * 0.15), ry: 6.5 };
  const way = (x) => ground + 25 + 5 * Math.sin(x / 52) + 2.4 * Math.sin(x / 18);
  const wet = (x, y) => Math.pow((x - pond.x) / pond.rx, 2) + Math.pow((y - pond.y) / pond.ry, 2) + 0.3 * (softNoise(x / 8, y / 2) - 0.5);
  for (let y = ground; y < tall; y++) for (let x = 0; x < w; x++) {
    let tone = 2.3 + (softNoise(x / 22, y / 5.5) - 0.5) * 2.5 + (ordered(x, y) - 0.5) * 0.9;
    for (const { x: tx, base, tree, far } of trees) if (far < 0.4) { const reach = tree.high * 0.4, ex = tx - light.slant * tree.high * 0.3; if (Math.abs(x - ex) < reach * 1.4 && Math.pow((x - ex) / reach, 2) + Math.pow((y - base) / (reach * 0.26), 2) < 1 + (noise2(x, y) - 0.5) * 0.6) tone -= 1.4; }
    let c = deepTones[zone(y)][clamp(Math.round(tone), 0, 4)];
    if (y >= way(x) && y < way(x) + 6) c = pathTones[clamp(Math.round(1 + (softNoise(x / 4, y / 1.5) - 0.5) * 2 - (tone < 1.3 ? 1 : 0)), 0, 2)];
    const water = wet(x, y);
    if (water < 1.2 && water >= 1) c = pathTones[0];
    if (water < 1) c = blend(sky[clamp(4 - Math.round(((y - pond.y + pond.ry) / (2 * pond.ry)) * 3), 1, 4)], tint(0)(rgb("#2f6480")), 0.4 + (ordered(x, y) > 0.6 ? 0.1 : 0));
    back.put(x, y, c);
  }
  for (let k = 0; k < w / 7; k++) { const x = Math.floor(noise2(k, 51) * w), y = ground + 16 + Math.floor(noise2(k, 52) * (tall - ground - 26)); if (wet(x, y) > 1.4) { const c = tint(0.05)(rgb(["#e9e6da", "#e5c763", "#d98a9c", "#a593cf"][k % 4])); back.put(x, y, c); if (k % 3 === 0) back.put(x + 1, y, c); } }
  const lamps = night > 0.25 ? Array.from({ length: Math.round(w / 74) }, (_, k) => 30 + k * 74) : [];
  for (const x of lamps) { const y = ground + 13; for (let dy = -20; dy < 24; dy++) for (let dx = -22; dx <= 22; dx++) { const d = Math.hypot(dx, dy * 1.15) / 22; if (d < 1 && (1 - d) * 0.9 > ordered(x + dx, y + dy) * 0.6) back.put(x + dx, y + dy, rgb("#ffbf62"), (0.3 * (1 - d) + 0.05) * night); } }
  const shafts = [0, 1].map((phase) => { const px = new Pixels(w, tall); if (!up || rain) return px.dots(); for (let y = 6; y < tall; y++) for (let x = 0; x < w; x++) { const d = Math.hypot(x - sx, y - sy); if (d > 210) continue; const a = Math.atan2(y - sy, x - sx), ray = Math.sin(a * 11 + phase * 1.7) + Math.sin(a * 23 + 2 + phase * 3), force = clamp((ray - 0.35) * 0.9) * clamp(1 - d / 210) * 0.34 + Math.exp(-d / 26) * 0.3, step = Math.floor(force * 10 + ordered(x, y) * 0.9) / 10; if (step > 0 && d > R) px.put(x, y, blend(rgb("#fff8de"), rgb("#ffcf8c"), low), clamp(step, 0, 0.55)); } return px.dots(); });
  // The glass: a thin veil, two shines a pane, and thick dark frames lit along one edge.
  const glass = new Pixels(w, tall), F = (hex) => lit(rgb(hex), light), post = F("#2a2d36"), edge = F("#444956"), shadow = F("#171920");
  const panes = Math.max(2, Math.round(w / 72));
  for (let y = 0; y < tall; y++) for (let x = 0; x < w; x++) glass.put(x, y, lit([120, 134, 150], light), 0.1);
  for (let k = 0; k < panes; k++) { const x0 = (k * w) / panes, wide = w / panes; for (let y = 6; y < tall - 6; y++) for (let d = 0; d < 13; d++) { const x = Math.round(x0 + wide * 0.86 - d - y * 0.42); if (k % 2 === 0 && x > x0 + 3 && x < x0 + wide - 3 && d !== 8 && d !== 9) glass.put(x, y, [255, 255, 255], dark ? 0.035 : 0.075); } }
  for (let k = 0; k <= panes; k++) { const c = clamp(Math.round((k * w) / panes), 3, w - 3); for (let y = 0; y < tall; y++) for (let d = -3; d < 3; d++) glass.put(c + d, y, d === -3 ? edge : d === 2 ? shadow : post); }
  for (let x = 0; x < w; x++) { for (let y = 0; y < 7; y++) glass.put(x, y, y === 5 ? edge : y === 6 ? shadow : post); for (let y = tall - 9; y < tall; y++) glass.put(x, y, y === tall - 9 ? edge : y === tall - 1 ? shadow : post); }
  if (rain) for (let k = 0; k < w / 4; k++) { const x = Math.floor(noise2(k, 61) * w), y = 8 + Math.floor(noise2(k, 62) * (tall - 22)); glass.put(x, y, rgb("#dfe8f5"), 0.5); if (k % 3 === 0) for (let d = 1; d < 8; d++) glass.put(x, y - d, rgb("#dfe8f5"), 0.16); }
  const puffs = Array.from({ length: Math.ceil(w / 120) + 1 }, (_, k) => {
    const wide = 44 + Math.floor(noise2(k, 71) * 34), px = new Pixels(wide + 8, 24), base = [blend(sky[1], sky[2], 0.5), blend(sky[2], [255, 255, 255], 0.35), blend(sky[4], [255, 255, 255], 0.6)].map((c, n) => (rain ? blend(c, sky[n], 0.8) : dark ? blend(sky[n + 1], [120, 130, 170], 0.12) : c));
    for (let n = 0; n < 8; n++) { const r = 4.6 + noise2(k * 9 + n, 72) * 5, cx = 9 + (n * (wide - 12)) / 7, cy = 17 - (n > 1 && n < 6 ? 5 * noise2(k + n, 76) + 1 : 0); for (let y = 0; y < 20; y++) for (let x = 0; x < wide + 8; x++) { const d = Math.hypot(x - cx, (y - cy) * 1.15); if (d < r) px.put(x, y, base[y > 16 ? 0 : (cy - y) / r > ordered(x, y) * 0.55 - 0.05 ? 2 : 1]); } }
    return { at: k * 120 + noise2(k, 73) * 50, y: 7 + Math.floor(noise2(k, 74) * Math.max(4, ground - 44)), speed: 1.6 + noise2(k, 75), art: px.dots() };
  });
  const tufts = Array.from({ length: Math.round((w * (tall - ground)) / 26) }, (_, k) => { const x = Math.floor(noise2(k, 41) * w), y = ground + 5 + Math.floor(noise2(k, 42) * (tall - ground - 16)); return { x, y, blowAt: x + (y - ground) * 0.6, tones: deepTones[zone(y)].map((c) => packed(c)), tone: noise2(k, 43) > 0.55 ? 3 : 1, high: y > ground + 40 ? 4 : y > ground + 20 ? 3 : 1 }; }).filter(({ x, y }) => wet(x, y) > 1.3 && (y < way(x) - 1 || y > way(x) + 9));
  // Back to front: the grass behind each tree, then the tree.
  trees.sort((a, b) => a.base - b.base);
  const layers = []; let done = 0;
  for (const tree of trees) { layers.push({ tufts: tufts.filter(({ y }) => y >= done && y < tree.base), tree }); done = Math.max(done, tree.base); }
  layers.push({ tufts: tufts.filter(({ y }) => y >= done) });
  const frame = new ImageData(w, tall);
  return { w, tall, ground, dark, rain, low, light, pond, sky, back: new Uint32Array(back.data.buffer), frame, out: new Uint32Array(frame.data.buffer), layers, shafts, glass, puffs, lamps, panes, leaves: ["#d08a45", "#b9a24e", "#c96a3a", "#d79aa4"].map((hex) => packed(tint(0.05)(rgb(hex)))) };
}
// A colour as the one number a pixel of image data holds.
const packed = (c) => { const [r, g, b] = c.map((v) => clamp(Math.round(v), 0, 255)); return ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0; };
// `c` laid over the opaque `under`; `a` runs to 256.
const mixed = (under, c, a) => {
  const b = 256 - a;
  return 0xff000000 | (((Math.imul(c & 0xff00ff, a) + Math.imul(under & 0xff00ff, b)) >>> 8) & 0xff00ff) | (((Math.imul(c & 0xff00, a) + Math.imul(under & 0xff00, b)) >>> 8) & 0xff00);
};
const INK = packed([21, 24, 42]), LAMP = packed([255, 227, 163]), GLINT = packed([255, 200, 120]), DROP = packed([205, 222, 245]);
// One frame of the park. It is mixed in memory and handed to the canvas once: thousands of small
// canvas calls a frame cost several times as much.
function drawPark(context, scene, ms) {
  const { w, tall, ground, dark, rain, pond, light, out } = scene;
  const beat = Math.floor(ms / 100), turn = (ms % GUST_MS) / GUST_MS;
  const winds = Float32Array.from({ length: w + Math.ceil(tall * 0.6) + 1 }, (_, x) => windAt(x, w, ms, rain)), wind = (x) => winds[clamp(Math.round(x), 0, winds.length - 1)];
  const dot = (x, y, c) => { if (x >= 0 && x < w && y >= 0 && y < tall) out[y * w + x] = c; };
  const box = (x, y, wide, high, c, a = 256) => { for (let py = Math.max(0, y); py < Math.min(tall, y + high); py++) for (let px = Math.max(0, x); px < Math.min(w, x + wide); px++) out[py * w + px] = a === 256 ? c : mixed(out[py * w + px], c, a); };
  out.set(scene.back);
  const veil = dark ? 154 : 230;
  for (const { art, at, speed, y } of scene.puffs) {
    const left = Math.round((at + (ms / 1000) * speed) % (w + 100)) - 80;
    for (let k = 0; k < art.c.length; k++) { const px = left + art.x[k], py = y + art.y[k]; if (px >= 0 && px < w && py >= 6 && py < ground - 16) out[py * w + px] = mixed(out[py * w + px], art.c[k], veil); }
  }
  const glint = dark ? GLINT : packed(scene.sky[4]);
  for (let k = 0; k < 26; k++) { const x = pond.x + (noise2(k, 81) - 0.5) * 1.4 * pond.rx, blow = wind(x); if (Math.sin(beat / 4 + k * 2.1 + blow) > 0.25) box(Math.round(x + blow * 4), Math.round(pond.y - 4 + (k % 9)), 3 + (k % 4), 1, glint, dark ? 90 : 205); }
  for (const { tufts, tree: one } of scene.layers) {
    for (const { x, y, blowAt, tones, tone, high } of tufts) {
      const blow = wind(blowAt), lean = blow > 0.75 ? 2 : blow > 0.34 ? 1 : 0, c = tones[blow > 0.62 ? 4 : tone];
      dot(x, y - 1, c); dot(x, y, c);
      for (let k = 1; k <= high; k++) dot(x + Math.round((lean * k) / high), y - 1 - k, c);
      if (high > 2) dot(x - 1 + lean, y - 2, c);
    }
    if (!one) continue;
    const { x, base, tree } = one, blow = wind(x), bend = tree.bends[clamp(Math.round(blow * 4.4) + 1, 0, 6)], art = tree.phases[blow > 0.3 ? beat % 2 : Math.floor(beat / 5 + x) % 2];
    const left = x - tree.cx, top = base - tree.h + 1;
    for (let k = 0; k < art.c.length; k++) dot(left + art.x[k] + bend[art.y[k]], top + art.y[k], art.c[k]);
  }
  for (const x of scene.lamps) { box(x, ground + 12, 1, 17, INK); box(x - 1, ground + 28, 3, 1, INK); box(x - 1, ground + 8, 3, 4, LAMP); box(x - 2, ground + 7, 5, 1, INK); }
  const front = (turn * (w / 2 + 190) - 40) * 2;
  for (let k = 0; k < 22; k++) { const x = front - 8 - noise2(k, 91) * 130 + 12 * Math.sin(turn * 21 + k), y = 16 + noise2(k, 92) * (ground + 22) + 9 * Math.sin(turn * 26 + k * 1.7) + turn * 10, flat = (beat + k) % 3; box(Math.round(x), Math.round(y), flat ? 3 : 2, flat ? 1 : 2, scene.leaves[k % 4]); }
  if (!rain && light.up) {
    const swell = 0.5 + 0.5 * Math.sin(2 * Math.PI * turn);
    scene.shafts.forEach(({ x, y, c }, n) => { const force = n ? 0.9 - 0.35 * swell : 0.55 + 0.35 * swell; for (let k = 0; k < c.length; k++) { const at = y[k] * w + x[k]; out[at] = mixed(out[at], c[k], Math.round((c[k] >>> 24) * force)); } });
  }
  if (rain) for (let k = 0; k < w * 0.5; k++) { const speed = 10 + (k % 4), y = ((noise2(k, 95) * (tall + 30) + beat * speed) % (tall + 30)) - 15, lean = wind((k * 37) % w) > 0.5 ? 2 : 1, x = Math.floor(noise2(k, 96) * (w + 40)) - 20 + Math.floor((y * lean) / 5), a = Math.round((0.14 + 0.07 * (k % 3)) * 256); box(x, Math.round(y), 1, 4, DROP, a); box(x + 1, Math.round(y) + 4, 1, 3, DROP, a); }
  context.putImageData(scene.frame, 0, 0);
}
// ---- The floor ------------------------------------------------------------------
// Warm grey stone, brightest under the glass and darker towards us; every tile a shade of its own.
function drawStone(context, w, h, foot, light) {
  const px = new Pixels(w, h), tones = ["#827e79", "#8d8983", "#98948d", "#a39f97", "#aeaaa1"].map((hex) => lit(rgb(hex), light)), seam = lit(rgb("#6b6762"), light), rim = lit(rgb("#b4b0a7"), light);
  const TW = 48, TH = 36;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const row = Math.floor(y / TH), sx = x + (row % 2) * (TW / 2), tx = sx % TW, ty = y % TH;
    if (!tx || !ty) { px.put(x, y, seam); continue; }
    const own = (noise2(Math.floor(sx / TW), row + 9) - 0.5) * 0.7, fall = 3.1 - 1.9 * clamp((y - foot) / Math.max(120, h - foot));
    const tone = fall + own + (softNoise(sx / 9, y / 6) - 0.5) * 0.7 + (ordered(x, y) - 0.5) * 0.8;
    px.put(x, y, tx === 1 || ty === 1 ? blend(tones[clamp(Math.round(tone), 0, 4)], rim, 0.45) : noise2(x, y) > 0.992 ? seam : tones[clamp(Math.round(tone), 0, 4)]);
  }
  context.putImageData(new ImageData(px.data, w, h), 0, 0);
}
// Soft dotted shadows under whatever stands on the floor, thrown away from the sun; pools of warm light by night.
function drawShadows(context, w, h, things, light) {
  const px = new Pixels(w, h);
  for (const { x, y, wide, tall, lamp } of things) {
    const throwX = light.up ? light.slant * 7 : 0, deep = light.up ? 5 + 5 * light.low : 5, mid = x + wide / 2, half = wide / 2 + 2;
    for (let dy = -4; dy <= deep; dy++) for (let dx = -Math.ceil(half + 12); dx <= half + 12; dx++) { const along = clamp(dy / deep), ex = Math.abs(dx - throwX * along) - half + 5 + along * 3, d = Math.hypot(Math.max(0, ex) / 6, Math.max(0, dy) / deep), a = clamp(1 - d); if (a > ordered(mid + dx & 1023, y + dy) * 0.9) { const px_ = Math.round(mid + dx), at = ((y + dy) * w + px_) * 4; if (px_ >= 0 && px_ < w && y + dy >= 0 && y + dy < h && px.data[at + 3] < 110) px.put(px_, y + dy, [18, 20, 32], a > 0.5 ? 0.42 : 0.26); } }
    if (lamp && light.night > 0.2) for (let dy = -26; dy <= 26; dy++) for (let dx = -58; dx <= 58; dx++) { const d = Math.hypot(dx / 58, dy / 26); if (d < 1 && 1 - d > ordered(mid + dx & 1023, y + dy + 64) * 0.75) px.put(Math.round(mid + dx), y + dy, [255, 196, 110], 0.34 * (1 - d) * light.night + 0.04); }
  }
  context.putImageData(new ImageData(px.data, w, h), 0, 0);
}
// The panes' light on the floor: it leans away from the sun, and the leaves' shadows move in it.
// A pixel is one of two colours, by whether a leaf shades it; that depends only on how far the
// leaves sway (-3 to 12), so each answer is worked out once and kept as a bit.
const SWAYS = 16;
function floorLight(scene, high) {
  const { w, rain, panes, light } = scene, { up, low, night, slant } = light, pane = w / panes;
  const c = packed(up ? blend([255, 246, 222], [255, 190, 120], low) : [150, 172, 225]) & 0xffffff, force = (rain ? 0.16 : up ? 0.56 + 0.06 * low : 0.09) * (up ? 1 - night * 0.7 : 1);
  const image = new ImageData(w, high), out = new Uint32Array(image.data.buffer), at = [], tones = [];
  const tone = (a, x, y) => { const step = Math.floor(a * 9 + ordered(x, y) * 0.95) / 9; return step > 0 ? ((Math.round(255 * Math.min(0.8, step)) << 24) | c) >>> 0 : 0; };
  for (let y = 0; y < high; y++) for (let x = 0; x < w; x++) {
    if (y < 5) { out[y * w + x] = (((105 - y * 18) << 24) | (24 << 16) | (14 << 8) | 12) >>> 0; continue; }
    const from = x - slant * y, inPane = ((from % pane) + pane) % pane;
    // The band under the glass, then the panes themselves.
    const a = force * 0.55 * clamp(1 - y / 26) + (inPane > 4 && inPane < pane - 4 ? force * clamp(1.15 - y / high) : 0);
    if (!a) continue;
    const open = tone(a, x, y), shaded = up && !rain ? tone(a * 0.45, x, y) : open;
    out[y * w + x] = open;
    if (open !== shaded) { at.push(y * w + x); tones.push(open, shaded); }
  }
  return { image, out, at: Uint32Array.from(at), tones: Uint32Array.from(tones), known: new Uint16Array(at.length), shade: new Uint16Array(at.length) };
}
function drawFloorLight(context, scene, ms, high) {
  const { w, rain, light } = scene, { out, at, tones, known, shade, image } = (scene.floor ??= floorLight(scene, high));
  const sways = Int8Array.from({ length: w + 1 }, (_, x) => clamp(Math.round(windAt(x, w, ms, rain) * 7), -3, SWAYS - 4));
  for (let k = 0; k < at.length; k++) {
    const y = Math.floor(at[k] / w), from = (at[k] % w) - light.slant * y, sway = sways[Math.round(clamp(from, 0, w))], bit = 1 << (sway + 3);
    if (!(known[k] & bit)) { known[k] |= bit; if (softNoise((from - sway) / 9, y / 6 + 9) > 0.62) shade[k] |= bit; }
    out[at[k]] = tones[k * 2 + (shade[k] & bit ? 1 : 0)];
  }
  context.putImageData(image, 0, 0);
}
const parkCache = new Map();
function sceneFor(options) {
  const key = JSON.stringify(options);
  if (!parkCache.has(key)) { if (parkCache.size > 3) parkCache.clear(); parkCache.set(key, parkScene(options)); }
  return parkCache.get(key);
}
const sideArt = (dark, kind) =>
  svgArt(`side:${dark}:${kind}`, 11, 46, () => {
    const A = ART[dark ? "dark" : "light"];
    if (kind === "cooler")
      return rect(1, 45, 10, 1, "#000000", ' opacity=".28"') + rect(2, 12, 7, 12, "#8fd3ff") + rect(3, 13, 2, 9, "#d8f1ff") + rect(3, 11, 5, 1, "#bfe7fb") + rect(1, 24, 9, 21, dark ? "#8f97ad" : "#eef1f6") + rect(9, 24, 1, 21, dark ? "#6d7590" : "#c6cede") + rect(3, 28, 2, 2, "#3f7fb5") + rect(6, 28, 2, 2, "#d9534f") + rect(2, 33, 6, 1, "#8c96ad");
    if (kind === "files") {
      let out = rect(0, 45, 11, 1, "#000000", ' opacity=".28"') + rect(0, 18, 11, 27, dark ? "#5a6178" : "#a9b2c6") + rect(0, 18, 11, 1, dark ? "#6d7590" : "#c6cede") + rect(10, 18, 1, 27, dark ? "#474d63" : "#8c96ad");
      for (const y of [19, 26, 33, 40]) out += rect(1, y + 5, 9, 1, dark ? "#474d63" : "#8c96ad") + rect(4, y + 2, 3, 1, "#2a2e3c");
      return out + rect(2, 14, 5, 4, A.pot) + rect(1, 9, 7, 5, A.leaf) + rect(3, 7, 4, 3, A.leaf2);
    }
    if (kind === "plant")
      return rect(2, 38, 7, 7, A.pot) + rect(1, 37, 9, 2, shade(A.pot, 1.15)) + rect(7, 39, 2, 6, shade(A.pot, 0.75)) +
        rect(5, 20, 1, 17, A.leaf2) + rect(2, 22, 3, 7, A.leaf) + rect(6, 18, 3, 8, A.leaf) + rect(1, 28, 4, 6, A.leaf2) + rect(6, 27, 4, 7, A.leaf) + rect(4, 15, 3, 8, shade(A.leaf, 1.15)) + rect(0, 25, 2, 4, A.leaf) + rect(9, 23, 2, 5, A.leaf2);
    return rect(5, 12, 1, 31, A.monHi) + rect(2, 43, 7, 2, A.mon) + rect(3, 4, 5, 2, A.lamp) + rect(2, 6, 7, 3, A.lamp) + rect(1, 9, 9, 3, shade(A.lamp, 0.92)) + rect(3, 12, 5, 1, "#fff3cf");
  });

// Clouds, leaves and signs move a little; still with reduced motion.
const moving = (art, how) => (prefersReducedMotion() ? art : `<g>${art}${how}</g>`);
// Letters for the lit signs, 4 x 5.
const LETTERS = { B: "###.#..####.#..####.", U: "#..##..##..##..#.##.", Z: "####..#..#..#...####", O: ".##.#..##..##..#.##.", F: "#####...###.#...#...", I: "###..#...#...#..###.", C: ".####...#...#....###", E: "#####...###.#...####", S: ".####....##....####.", H: "#..##..######..##..#", P: "###.#..####.#...#...", L: "#...#...#...#...####", Y: "#..##..#.###...####." };
function sign(text, x, y, lit, dark) {
  const w = text.length * 5 + 5;
  let out = rect(x - 3, y - 3, w + 6, 15, lit, ' opacity=".12"') + rect(x - 1, y - 1, w + 2, 11, lit, ' opacity=".22"') + rect(x, y, w, 9, "#1a1d2e");
  out += rect(x + 3, 0, 1, y, "#3a3d48") + rect(x + w - 4, 0, 1, y, "#3a3d48");
  return out;
}
// The letters flicker, so they are an image of their own over the sign.
function letters(text, x, y, lit) {
  let glyphs = "";
  [...text].forEach((letter, index) => { for (let k = 0; k < 20; k++) if (LETTERS[letter][k] === "#") glyphs += rect(x + 3 + index * 5 + (k % 4), y + 2 + Math.floor(k / 4), 1, 1, lit); });
  return glyphs;
}
// A window, 26 x 21: day, dusk hills or a city, by the colour mode.
function roomWindow(x, y, A, dark, view) {
  let out = rect(x - 1, y - 1, 28, 23, A.base) + rect(x, y, 26, 21, A.frame) + rect(x + 2, y + 2, 22, 17, A.sky) + rect(x + 2, y + 2, 22, 6, A.sky2);
  const far = dark ? "#1a2350" : "#9fc6d8", near = dark ? "#111838" : "#6f9fbd", hill = dark ? "#16382f" : "#7cc06a", hill2 = dark ? "#102a25" : "#57a052";
  if (dark) for (const [sx, sy] of [[5, 4], [9, 7], [15, 3], [20, 6], [12, 5]]) out += rect(x + sx, y + sy, 1, 1, "#f3ecff");
  else out += moving(rect(x + 5, y + 5, 7, 2, "#ffffff") + rect(x + 7, y + 4, 3, 1, "#ffffff") + rect(x + 14, y + 7, 6, 1, "#ffffff"), '<animateTransform attributeName="transform" type="translate" values="-3 0;-2 0;-1 0;0 0;1 0;2 0;1 0;0 0;-1 0;-2 0" calcMode="discrete" dur="40s" repeatCount="indefinite"/>');
  if (view === "city") {
    for (const [bx, tall] of [[2, 7], [6, 10], [11, 6], [15, 11], [20, 8]]) out += rect(x + bx, y + 19 - tall, 4, tall, bx % 4 ? far : near);
    for (const [wx, wy] of [[7, 11], [7, 14], [16, 10], [18, 13], [21, 13], [3, 15], [12, 15]]) out += rect(x + wx, y + wy, 1, 1, dark ? "#ffd76a" : near);
  } else out += rect(x + 2, y + 15, 22, 4, hill) + rect(x + 4, y + 13, 8, 2, hill) + rect(x + 14, y + 14, 9, 5, hill2) + "";
  out += dark ? rect(x + 18, y + 4, 3, 3, "#fff3c4") : rect(x + 19, y + 3, 3, 3, "#ffe27a");
  return out + rect(x + 12, y + 2, 2, 17, A.frame) + rect(x + 2, y + 10, 22, 1, A.frame) + rect(x - 2, y + 21, 30, 2, A.deskTop) + rect(x - 2, y + 22, 30, 1, A.desk2);
}
const hanging = (x, A) => {
  const leaves = hangingLeaves(x, A);
  return rect(x + 3, 0, 1, 5, A.base) + moving(leaves, '<animateTransform attributeName="transform" type="translate" values="0 0;1 0;0 0;-1 0" calcMode="discrete" dur="6s" repeatCount="indefinite"/>') + rect(x + 1, 5, 5, 4, A.pot) + rect(x, 5, 7, 1, shade(A.pot, 1.2));
};
const hangingLeaves = (x, A) =>
  rect(x - 1, 8, 2, 7, A.leaf) + rect(x + 2, 9, 2, 10, A.leaf2) + rect(x + 5, 8, 2, 8, A.leaf) + rect(x - 2, 12, 1, 4, A.leaf2) + rect(x + 7, 12, 1, 5, A.leaf2) + rect(x, 3, 3, 3, A.leaf) + rect(x + 4, 3, 3, 3, A.leaf);
const framed = (x, y, w, tall, fill, mark, A) => rect(x, y, w, tall, A.frame) + rect(x + 1, y + 1, w - 2, tall - 2, fill) + rect(x + 2, y + tall - 4, w - 4, 1, mark) + rect(x + 2, y + tall - 6, Math.max(1, w - 6), 1, mark);
function shelf(x, y, w, A, dark) {
  let out = rect(x, y, w, 2, A.deskTop) + rect(x, y + 2, w, 1, A.desk2) + rect(x + 2, y + 3, 1, 2, A.base) + rect(x + w - 3, y + 3, 1, 2, A.base);
  let bx = x + 1;
  for (const [bw, tall, fill] of [[2, 7, "#d9534f"], [2, 6, "#f2c14e"], [3, 8, "#3f7fb5"], [2, 7, "#58b04f"], [2, 5, "#e8e2d0"], [3, 7, "#8b5cf6"]]) if (bx + bw < x + w - 8) { out += rect(bx, y - tall, bw, tall, shade(fill, dark ? 0.75 : 1)) + rect(bx, y - tall + 1, bw, 1, "#ffffff", ' opacity=".25"'); bx += bw; }
  return out + rect(x + w - 6, y - 3, 4, 3, A.pot) + rect(x + w - 7, y - 6, 6, 3, A.leaf);
}
function board(x, y, A, dark) {
  let out = rect(x, y, 34, 17, A.frame) + rect(x + 1, y + 1, 32, 15, dark ? "#cfc8b8" : "#fffdf5") + rect(x + 11, y + 1, 1, 15, "#cfc6b4") + rect(x + 22, y + 1, 1, 15, "#cfc6b4");
  for (const [nx, ny, fill] of [[3, 3, "#ffd95e"], [3, 8, "#ff9bb0"], [14, 3, "#8fd3ff"], [14, 8, "#ffd95e"], [14, 12, "#a7e08a"], [25, 3, "#a7e08a"]]) out += rect(x + nx, y + ny, 6, 3, shade(fill, dark ? 0.85 : 1));
  return out;
}
function wallClock(x, y, A, now) {
  const at = new Date(now);
  let out = rect(x + 1, y, 9, 11, A.frame) + rect(x, y + 1, 11, 9, A.frame) + rect(x + 1, y + 1, 9, 9, A.face);
  const hand = (turns, length, fill) => { for (let step = 1; step <= length; step++) out += rect(x + 5 + Math.round(Math.sin(turns * 2 * Math.PI) * step), y + 5 - Math.round(Math.cos(turns * 2 * Math.PI) * step), 1, 1, fill); };
  hand(((at.getHours() % 12) + at.getMinutes() / 60) / 12, 2, "#333333");
  hand(at.getMinutes() / 60, 4, "#c0392b");
  return out + rect(x + 5, y + 5, 1, 1, "#333333");
}
// One room's wall over the desks, 28 high. Each column gets its own pieces; three mixes take turns.
function storeyArt(dark, index, width, columns, now) {
  const mix = index % 3;
  const at = new Date(now);
  return svgArt(`storey:${dark}:${index}:${width}:${columns}:${mix === 0 ? at.getHours() * 60 + at.getMinutes() : ""}`, width, 28, () => {
    const A = ART[dark ? "dark" : "light"];
    const c = (column) => Math.round(((column + 0.5) * width) / columns);
    const MIX = [
      [(x) => roomWindow(x - 29, 3, A, dark, "city") + framed(x + 5, 6, 10, 12, A.face, "#e0567a", A) + framed(x + 18, 4, 8, 9, "#8fd3ff", "#ffffff", A), (x) => (index < 3 ? sign("BUZZ", x - 13, 7, "#6fe3ff", dark) : sign("COFFEE", x - 18, 7, "#ff9bb0", dark)) + hanging(x - 30, A) + wallClock(x + 21, 6, A, now), (x) => roomWindow(x - 8, 3, A, dark, "hills") + shelf(x - 38, 15, 26, A, dark) + framed(x + 23, 6, 9, 11, "#ffd95e", "#a35a00", A)],
      [(x) => board(x - 31, 4, A, dark) + hanging(x + 12, A) + framed(x + 23, 7, 9, 11, A.face, "#3f7fb5", A), (x) => roomWindow(x - 32, 3, A, dark, "hills") + roomWindow(x + 2, 3, A, dark, "hills"), (x) => sign("SHIP IT".replace(" IT", ""), x - 30, 8, "#ffb45e", dark) + shelf(x + 2, 16, 28, A, dark)],
      [(x) => shelf(x - 32, 15, 28, A, dark) + roomWindow(x + 3, 3, A, dark, "city"), (x) => hanging(x - 30, A) + board(x - 17, 4, A, dark) + hanging(x + 24, A), (x) => roomWindow(x - 30, 3, A, dark, "city") + framed(x + 6, 5, 11, 13, "#a7e08a", "#35823a", A) + framed(x + 20, 8, 8, 9, A.face, "#8b5cf6", A)],
    ];
    let out = "";
    for (let column = 0; column < columns; column++) out += MIX[(mix + Math.floor(column / 3)) % 3][column % 3](c(column));
    return out;
  });
}
const lobbyWallArt = (dark, index) =>
  svgArt(`lwall:${dark}:${index % 3}`, 54, 28, () => {
    const A = ART[dark ? "dark" : "light"];
    return [() => sign("LOBBY", 12, 8, "#ffcf5e", dark), () => roomWindow(3, 3, A, dark, "hills") + framed(35, 5, 11, 13, "#ffb3a0", "#8a3b2a", A), () => shelf(3, 15, 26, A, dark) + hanging(38, A)][index % 3]();
  });
// Lobby furniture: [width, height] in art px, all standing on the same floor.
const LOUNGE = { couch: [52, 18], desk: [50, 28], coffee: [50, 34], tall: [18, 46], files: [18, 46], cooler: [18, 46], cafe: [40, 28], pong: [72, 32], books: [34, 40], arcade: [18, 38], lamp: [18, 46] };
const bandArt = (band, wide, small) =>
  small ? [["desk", "seating"], ["coffee", "cafe", "books"], ["pong", "files", "arcade"], ["books", "couch", "lamp"]][band]
  : wide >= 285 ? [["desk", "lamp", "seating", "coffee", "books"], ["pong", "arcade", "cafe", "books"], ["cooler", "cafe", "files", "cafe", "lamp"], ["books", "couch", "coffee", "couch"]][band]
  : wide >= 235 ? [["desk", "seating", "coffee"], ["books", "pong", "arcade", "lamp"], ["cooler", "cafe", "files", "cafe", "lamp"], ["books", "couch", "files", "couch"]][band]
  : [["desk", "seating"], ["coffee", "cafe", "books"], ["pong", "files", "arcade"], ["books", "couch", "lamp"]][band];
const loungeArt = (dark, kind) =>
  kind === "desk" ? deskFrontArt(dark) : kind === "coffee" ? coffeeArt(dark) : ["lamp", "files", "cooler"].includes(kind) ? standArt(kind) :
  svgArt(`lounge:${dark}:${kind}`, ...LOUNGE[kind], () => {
    const A = ART[dark ? "dark" : "light"];
    const dim = (fill) => shade(fill, 0.86);
    if (kind === "couch") return sofa(4, A);
    if (kind === "cafe") {
      const stool = (x) => rect(x, 17, 8, 3, A.sofa) + rect(x, 17, 8, 1, A.sofaHi) + rect(x + 1, 20, 1, 7, A.desk2) + rect(x + 6, 20, 1, 7, A.desk2);
      return rect(1, 27, 38, 1, "#000000", ' opacity=".28"') + stool(1) + stool(31) + rect(9, 10, 22, 3, A.deskTop) + rect(9, 10, 22, 1, A.deskHi) + rect(9, 13, 22, 1, A.desk2) + rect(19, 14, 2, 11, A.monSide) + rect(14, 25, 12, 2, A.mon) + rect(13, 7, 4, 3, "#fff6e0") + rect(17, 8, 1, 1, "#fff6e0") + rect(22, 7, 6, 2.5, "#8c9ab0") + rect(22.5, 6.5, 5, 0.5, "#e8e2d0");
    }
    if (kind === "pong")
      return rect(2, 31, 68, 1, "#000000", ' opacity=".28"') + rect(6, 21, 3, 10, A.mon) + rect(63, 21, 3, 10, A.mon) + rect(0, 6, 72, 12, dim("#55789a")) + rect(0, 6, 72, 1, "#ffffff", ' opacity=".7"') + rect(0, 17, 72, 1, "#ffffff", ' opacity=".7"') + rect(0, 11, 72, 1, "#ffffff", ' opacity=".45"') + rect(0, 18, 72, 3, dim("#3b566f")) + rect(35, 2, 2, 17, dim("#e8e8ee")) + rect(33, 2, 6, 1, dim("#ffffff")) + rect(12, 8, 6, 3, dim("#d9534f")) + rect(18, 9, 3, 1, A.desk2) + rect(52, 12, 6, 3, dim("#3f7fb5")) + rect(49, 13, 3, 1, A.desk2) + rect(27, 9, 2, 2, "#ffffff");
    if (kind === "books") {
      let out = rect(0, 39, 34, 1, "#000000", ' opacity=".28"') + rect(0, 4, 34, 35, A.desk) + rect(0, 4, 34, 2, A.deskHi) + rect(32, 4, 2, 35, A.deskSide);
      const fills = ["#a94f49", "#c9a050", "#4c7499", "#7b6a58", "#6f6496", "#d2cbb8", "#4b8791"];
      for (const [k, y] of [7, 18, 29].entries()) { out += rect(2, y, 30, 9, A.desk2); let x = 3; for (let n = 0; x < 27; n++) { const w = 2 + ((n * 7 + k) % 2), tall = 6 + ((n * 5 + k * 3) % 3); if ((n + k * 2) % 7 !== 5) out += rect(x, y + 9 - tall, w, tall, dim(fills[(n + k * 3) % 7])); x += w + ((n + k) % 4 === 3 ? 1 : 0); } }
      return out + rect(4, 1, 8, 3, "#6d7f99") + rect(5, 0, 6, 1, "#8fa1ba") + rect(22, 0, 6, 4, dim("#c9a24e"));
    }
    if (kind === "arcade")
      return rect(0, 37, 18, 1, "#000000", ' opacity=".28"') + rect(1, 0, 16, 37, dim("#6a5590")) + rect(1, 0, 16, 5, dim("#c58ba6")) + rect(4, 2, 10, 1, "#ffffff") + rect(3, 7, 12, 11, "#10142a") + rect(5, 9, 2, 1, "#5fe08a") + rect(9, 9, 2, 1, "#5fe08a") + rect(7, 11, 2, 1, "#ff8a8a") + rect(8, 15, 3, 1, "#6fe3ff") + rect(0, 19, 18, 4, "#2a2e3c") + rect(4, 18, 1, 3, "#e8e8ee") + rect(3, 17, 3, 2, "#ff5a5a") + rect(10, 20, 2, 1, "#ffd95e") + rect(13, 20, 2, 1, "#5fe08a") + rect(5, 26, 8, 7, "#40345c");
    return "";
  });
// Reception, seen from the front.
const deskFrontArt = (dark) =>
  svgArt(`front:${dark}`, 50, 28, () => {
    const A = ART[dark ? "dark" : "light"];
    let out = rect(1, 27, 48, 1, "#000000", ' opacity=".3"') + rect(12, 0, 13, 9, A.mon) + rect(12, 0, 13, 1, A.monHi) + rect(13, 1, 11, 7, "#1d5078") + rect(15, 3, 6, 1, "#9fd6f5") + rect(15, 5, 4, 1, "#9fd6f5") + rect(17, 9, 3, 2, A.monSide);
    out += rect(33, 8, 5, 3, "#f2c14e") + rect(35, 7, 1, 1, "#f2c14e") + rect(40, 7, 6, 4, "#d2cbb8") + rect(40, 7, 6, 0.5, "#ece6d6") + rect(41, 8.5, 4, 0.5, "#8b93a5");
    out += rect(0, 11, 50, 4, A.deskTop) + rect(0, 11, 50, 1, A.deskHi) + rect(1, 15, 48, 12, A.desk) + rect(1, 15, 48, 1, A.deskSide) + rect(47, 15, 2, 12, A.deskSide);
    for (let x = 4; x < 46; x += 4) out += rect(x, 17, 1, 9, A.desk2);
    return out + rect(17, 18, 16, 6, A.deskHi) + rect(18, 19, 14, 4, A.deskSide);
  });
const coffeeArt = (dark) =>
  svgArt(`coffee:${dark}`, 50, 34, () => {
    const A = ART[dark ? "dark" : "light"];
    return rect(1, 33, 48, 1, "#000000", ' opacity=".3"') + rect(4, 4, 12, 12, "#8f3a30") + rect(4, 4, 12, 0.5, "#b4574a") + rect(5, 5, 10, 3, "#4f1f1a") + rect(7, 10, 6, 5, "#2b2b30") + rect(9, 12, 2, 3, "#fff6e0") + rect(20, 12, 3, 4, "#fff6e0") + rect(25, 12, 3, 4, "#8fd3ff") + rect(33, 13, 12, 3, "#8b6a4a") + rect(34, 10, 3, 3, "#d6b25a") + rect(37, 10, 3, 3, "#c4683f") + rect(40.5, 10.5, 3, 2.5, "#d6b25a") +
      rect(0, 16, 50, 3, A.deskTop) + rect(0, 16, 50, 1, A.deskHi) + rect(1, 19, 48, 14, A.desk) + rect(3, 21, 21, 10, A.desk2) + rect(26, 21, 21, 10, A.desk2) + rect(21, 25, 2, 2, A.deskHi) + rect(27, 25, 2, 2, A.deskHi);
  });

// A person on their own, with a floor shadow under a full body.
function personArt(rows, dark, look, pronoun) {
  const width = rows[0].length;
  const full = rows.slice(-2).join("").includes("B");
  const height = rows.length + (full ? 1 : 0);
  return svgArt(`person:${rows === BIG_HEAD ? "head" : SPRITE_NAMES.get(rows)}:${dark}:${look.seed}:${pronoun}`, width, height, () => {
    const shadow = full ? rect(1, rows.length, width - 2, 1, "#000000", SHADOW) : "";
    return shadow + grid(restyle(rows, pronoun, look), 0, 0, palette(look, dark));
  });
}

const shortTime = (at) => time(at);

// Pixel icons for the floor, '#' = on.
const PX_ICONS = {"chevron-right": [".#...", ".##..", "..##.", "...##", "..##.", ".##..", ".#..."], "eye": [".......", "..###..", ".#...#.", "#..#..#", ".#...#.", "..###..", "......."], "pencil": [".....##", "....#.#", "...#.#.", "..#.#..", ".#.#...", "##.....", "#......"], "search": [".###...", "#...#..", "#...#..", "#...#..", ".###...", "....##.", ".....##"], "terminal-2": ["#######", "#.....#", "#.#...#", "#..#..#", "#.#.###", "#.....#", "#######"], "message-forward": ["#######", "#.....#", "#.###.#", "#.....#", "#######", ".##....", ".#....."], "message": ["#######", "#.....#", "#.....#", "#.....#", "#######", ".##....", ".#....."], "help": [".###.", "#...#", "...#.", "..#..", "..#..", ".....", "..#.."], "star": ["...#...", "..###..", "#######", ".#####.", "..###..", ".##.##.", "##...##"], "dots": [".......", ".......", ".......", "#.#.#.#", ".......", ".......", "......."], "walk": ["..##...", "..##...", ".####..", "#.##.#.", "..##...", ".#..#..", "#....#."], "git-pull-request": ["#...#..", "#..##..", "#.#.###", "#.....#", "#.....#", "#.....#", "#.....#"], "world": [".#####.", "#..#..#", "#######", "#..#..#", "#######", "#..#..#", ".#####."], "bulb": ["..###..", ".#...#.", ".#...#.", ".#...#.", "..#.#..", "..###..", "..###.."], "trash": ["..###..", "#######", ".#.#.#.", ".#.#.#.", ".#.#.#.", ".#.#.#.", ".#####."]};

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
  bell: ["M10 5a2 2 0 1 1 4 0a7 7 0 0 1 4 6v3a4 4 0 0 0 2 3h-16a4 4 0 0 0 2 -3v-3a7 7 0 0 1 4 -6", "M9 17v1a3 3 0 0 0 6 0v-1"],
  check: ["M5 12l5 5l10 -10"],
  "chevron-down": ["M6 9l6 6l6 -6"],
  "git-pull-request": [
    "M6 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
    "M6 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
    "M18 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0",
    "M6 8l0 8",
    "M11 6h5a2 2 0 0 1 2 2v8",
    "M14 9l-3 -3l3 -3",
  ],
  "hand-stop": [
    "M8 13v-7.5a1.5 1.5 0 0 1 3 0v6.5",
    "M11 5.5v-2a1.5 1.5 0 1 1 3 0v8.5",
    "M14 5.5a1.5 1.5 0 0 1 3 0v6.5",
    "M17 7.5a1.5 1.5 0 0 1 3 0v8.5a6 6 0 0 1 -6 6h-2h.208a6 6 0 0 1 -5.012 -2.7a69.74 69.74 0 0 1 -.196 -.3c-.312 -.479 -1.407 -2.388 -3.286 -5.728a1.5 1.5 0 0 1 .536 -2.022a1.867 1.867 0 0 1 2.28 .28l1.47 1.47",
  ],
  help: ["M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0", "M12 17l0 .01", "M12 13.5a1.5 1.5 0 0 1 1 -1.5a2.6 2.6 0 1 0 -3 -4"],
  "message-forward": [
    "M18 4a3 3 0 0 1 3 3v8a3 3 0 0 1 -3 3h-5l-5 3v-3h-2a3 3 0 0 1 -3 -3v-8a3 3 0 0 1 3 -3h12z",
    "M13 8l3 3l-3 3",
    "M16 11h-8",
  ],
  settings: [
    "M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065z",
    "M9 12a3 3 0 1 0 6 0a3 3 0 0 0 -6 0",
  ],
  star: ["M12 17.75l-6.172 3.245l1.179 -6.873l-5 -4.867l6.9 -1l3.086 -6.253l3.086 6.253l6.9 1l-5 4.867l1.179 6.873z"],
  walk: ["M13 4m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0", "M7 21l3 -4", "M16 21l-2 -4l-3 -3l1 -6", "M6 12l2 -3l4 -1l3 3l3 1"],
  dots: ["M5 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0", "M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0", "M19 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"],
};

// Host tokens for text and chrome, so light and dark both work; only the art
// carries its own colours. Classes are prefixed "po-".
const CSS = `
.po-page { position: relative; display: flex; flex-direction: column; gap: var(--space-4); height: 100%; padding: var(--space-panel-inset, var(--space-4)); box-sizing: border-box; overflow: hidden; }
.po-page[data-small] { padding: var(--space-4); }
.po-scroll { display: flex; flex-direction: column; gap: var(--space-3); flex: 1; min-height: 0; overflow: auto; outline: none; }
.po-m0 { margin: 0; }
.po-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); }
.po-title { display: flex; align-items: center; gap: var(--space-2); }
.po-page .buzz-tabs-list { display: flex; }
.po-tabs .buzz-tabs-tab { flex: none; padding-inline: var(--space-3); }
.po-tabs .buzz-tabs-tab[data-selected] { background: var(--surface-control-selected); box-shadow: var(--shadow-xs); }
.po-ell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.po-icon { flex: none; }
.po-art { display: block; image-rendering: pixelated; user-select: none; }
.po-who:focus-visible, .po-turn:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }

.po-body { display: flex; align-items: flex-start; gap: var(--space-4); min-height: 0; }
.po-main { display: flex; flex-direction: column; gap: var(--space-3); flex: 1; min-width: 0; }
.po-foot { display: flex; align-items: center; gap: var(--space-1); }

/* The room: wall, desk rows with aisles between, and the lobby */
.po-body { flex: 1 0 auto; }
/* The side panel is placed in the body; a sheet is placed in the page. */
.po-body:has(> .po-pwrap) { position: relative; }
.po-main { align-self: stretch; }
.po-room { position: relative; flex: 1 0 auto; display: grid; grid-template-columns: minmax(0, 1fr) var(--po-lobby, 24rem); grid-template-rows: auto 1fr; border: 1px solid var(--border-standard); border-radius: var(--radius-card); overflow: hidden;
  --po-fa: #d8c7a8; --po-fb: #cfbc9a; --po-run: #c4ae88; --po-runEdge: #b29a72; --po-plank: #c9a77a; --po-plankB: #bf9d70; }
:root[data-color-mode="dark"] .po-room { --po-fa: #2f3247; --po-fb: #2a2d40; --po-run: #262839; --po-runEdge: #3b3e57; --po-plank: #3a3346; --po-plankB: #352f40; }
.po-wall { grid-column: 1 / -1; line-height: 0; }
.po-floor { display: flex; flex-direction: column; padding: var(--space-3) var(--space-6, 24px) 0; background: repeating-conic-gradient(var(--po-fa) 0 25%, var(--po-fb) 0 50%) 0 0 / 32px 32px; }
.po-row { display: grid; grid-template-columns: repeat(var(--po-n), minmax(var(--po-dw, 0px), max-content)); justify-content: center; align-items: end; gap: var(--space-4) var(--po-gap, var(--space-6, 24px)); }
.po-room[data-small] .po-row { justify-content: space-between; }
.po-room[data-small] .po-row:has(> .po-desk:only-child) { justify-content: start; }
.po-aisle { flex: 0 0 auto; height: var(--po-aisle, 88px); margin: var(--space-2) calc(-1 * var(--space-6, 24px)) var(--space-3); background: var(--po-run); border-block: 2px dashed var(--po-runEdge); opacity: .7; }
.po-aisle[data-last] { flex: 1 0 auto; height: auto; min-height: var(--po-aisle, 88px); margin-bottom: 0; border-bottom: 0; }
.po-desk { position: relative; display: flex; flex-direction: column; align-items: center; gap: var(--space-1); min-width: 0; }
.po-desk[data-queue] { margin-bottom: 116px; }
.po-desk[data-picked] .po-station { outline: 2px solid var(--border-focus); outline-offset: 4px; border-radius: 6px; }
.po-bslot { display: flex; align-items: flex-end; justify-content: center; width: 100%; min-height: 66px; }
.po-room[data-small] .po-bslot { min-height: 30px; }
.po-bubble { position: relative; display: flex; flex-direction: column; gap: 2px; width: 100%; max-width: 15rem; box-sizing: border-box; padding: var(--space-1) var(--space-2); text-align: left;
  background: var(--surface-elevated); color: var(--text-primary); border: 1px solid var(--border-standard); border-radius: var(--radius-row, 8px); box-shadow: var(--shadow-popover); }
.po-bubble::after { content: ""; position: absolute; left: 50%; bottom: -6px; width: 10px; height: 10px; background: var(--surface-elevated); border-right: 1px solid var(--border-standard); border-bottom: 1px solid var(--border-standard); transform: translateX(-50%) rotate(45deg); }
.po-bline { font-weight: 600; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.po-bstep { display: flex; align-items: center; gap: var(--space-1); min-width: 0; color: var(--text-secondary); }
.po-bstep b { flex: none; color: var(--text-primary); font-weight: 500; }
.po-el { margin-left: auto; flex: none; padding-left: var(--space-1); font-variant-numeric: tabular-nums; color: var(--text-secondary); }
.po-bubble[data-small] { flex-direction: row; align-items: center; gap: 3px; width: auto; padding: 2px 6px; }
.po-stationWrap { position: relative; display: inline-block; line-height: 0; }
.po-station { position: relative; display: block; padding: 0; border: 0; background: none; color: inherit; font: inherit; line-height: 0; cursor: pointer; }
.po-station:focus-visible, .po-xscreen:focus-visible, .po-name:focus-visible, .po-person:focus-visible, .po-tab:focus-visible, .po-selectBtn:focus-visible, .po-menu li:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }
.po-frames { position: relative; display: inline-block; line-height: 0; }
.po-frameB { position: absolute; left: 0; top: 0; opacity: 0; }
.po-frames[data-typing] > .po-frameB { animation: po-flip 1s steps(1) infinite; }
.po-frames[data-typing] > .po-art:first-child { animation: po-flipA 1s steps(1) infinite; }
.po-frames[data-walking] > .po-frameB { animation: po-flip 250ms steps(1) infinite; }
.po-frames[data-walking] > .po-art:first-child { animation: po-flipA 250ms steps(1) infinite; }
.po-frames[data-sip] > .po-frameB { animation: po-sip 8s steps(1) infinite; }
.po-steam { position: absolute; width: calc(1px * var(--s)); height: calc(2px * var(--s)); background: #fff; opacity: 0; pointer-events: none; animation: po-steam 2.4s steps(12) infinite; }
.po-steam + .po-steam { animation-delay: -1.3s; }
.po-letters { animation: po-flicker 9s steps(1) infinite; }
.po-pacer { position: absolute; line-height: 0; animation: po-pace 20s linear infinite; }
.po-pacer[data-still] { animation: none; transform: translateX(calc(var(--po-span) * .85)); }
.po-stride { position: absolute; left: 0; top: 0; animation: po-stride 20s steps(1) infinite; }
.po-pacer:not([data-still]) > .po-stand { animation: po-stand 20s steps(1) infinite; }
.po-frames[data-blink] > .po-frameB { animation: po-blink var(--po-blink, 5s) steps(1) infinite; }
.po-screen { position: absolute; left: calc(4px * var(--s)); top: calc(1px * var(--s)); width: calc(var(--sw, 64) * 1px * var(--s)); height: calc(21px * var(--s)); box-sizing: border-box;
  display: flex; flex-direction: column; justify-content: flex-end; gap: 1px; padding: 3px 5px; overflow: hidden;
  font: 500 9.5px/1.25 var(--font-mono, ui-monospace, monospace); color: #7fb7d9; text-align: left;
  background: linear-gradient(transparent 0 50%, rgba(95, 210, 255, .05) 50%) 0 0 / 100% 3px; }
.po-sline { display: flex; align-items: center; gap: 4px; min-width: 0; opacity: .7; }
.po-sline[data-cur] { opacity: 1; color: #d6f3ff; animation: po-in 120ms ease-out; }
.po-cursor { flex: none; width: 5px; height: 9px; margin-left: 1px; background: #5fd2ff; animation: po-cursor 1s steps(1) infinite; }
.po-screen[data-small] { flex-direction: row; align-items: flex-end; justify-content: center; gap: 3px; padding: 2px 3px; }
.po-xscreen { position: absolute; top: calc(10px * var(--s)); width: calc(16px * var(--s)); height: calc(12px * var(--s)); box-sizing: border-box; display: flex; align-items: flex-end; gap: 2px; padding: 2px 3px; overflow: hidden;
  border: 0; border-radius: 2px; background: #10202e; color: #7fb7d9; font: 500 8.5px/1.2 var(--font-mono, ui-monospace, monospace); line-height: 1.2; cursor: pointer; }
.po-xscreen:hover { box-shadow: 0 0 0 var(--pp, 2px) var(--px-hot, var(--border-focus)); }
.po-xscreen > span:not(.po-cursor) { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.po-xscreen .po-cursor { height: 7px; width: 4px; }
.po-xscreen[data-kind="wait"] { align-items: center; justify-content: center; background: #4a3510; color: #ffc857; }
.po-xmore { position: absolute; top: calc(14px * var(--s)); padding: 0 5px; border-radius: 999px; background: var(--surface-elevated); color: var(--text-secondary); border: 1px solid var(--border-standard); line-height: 1.4; }
.po-nameRow { display: flex; align-items: center; justify-content: center; gap: var(--space-1); max-width: 100%; min-width: 0; }
.po-name { max-width: 100%; padding: 0 var(--space-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; border: 0; font: inherit; background: var(--surface-elevated); color: var(--text-primary); border-radius: var(--radius-chip, 4px); }
button.po-name { cursor: pointer; }
button.po-name:hover { background: var(--interaction-row-hover, var(--surface-inset)); }
.po-mtag { flex: none; display: inline-flex; align-items: center; gap: 3px; padding: 0 var(--space-2); white-space: nowrap; background: var(--surface-elevated); color: var(--text-primary); border-radius: var(--radius-chip, 4px); }
.po-mtag .po-icon { color: #b26b00; }
:root[data-color-mode="dark"] .po-mtag .po-icon { color: #ffc857; }
.po-cap { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.po-cap[data-mark="failed"] { color: var(--text-danger); }
.po-cap[data-mark="waiting"] { color: #9a5c00; }
:root[data-color-mode="dark"] .po-cap[data-mark="waiting"] { color: #ffc857; }
.po-person { position: relative; display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 0; border: 0; background: none; color: inherit; font: inherit; line-height: 0; cursor: pointer; }
.po-person > .po-tag { line-height: 1.4; }
.po-person[data-away], .po-visitor[data-away] .po-person, .po-visitor[data-away] .po-say { visibility: hidden; }
.po-tag { display: inline-flex; align-items: center; gap: 2px; max-width: 6.5rem; padding: 0 var(--space-1); overflow: hidden; white-space: nowrap; background: var(--surface-elevated); color: var(--text-primary); border-radius: var(--radius-chip, 4px); }
.po-tagMark { display: inline-flex; flex: none; }
.po-tagMark[data-mark="failed"] { color: var(--text-danger); font-weight: 700; }
.po-tagMark[data-mark="stopped"] { color: var(--text-subtle); }

/* Visits and the line at a manager's desk */
/* A visitor stands inside the width of the desk it visits, at its outer end,
   and its bubble and tag grow from there toward the desk: nothing reaches a
   neighbour's tag, caption or screen. The tail stays over the figure. */
.po-visitor { position: absolute; z-index: 2; left: 0; bottom: -44px; max-width: 100%; display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-1); line-height: normal; }
.po-visitor[data-side="right"] { left: auto; right: 0; align-items: flex-end; }
.po-visitor > .po-person { align-items: inherit; }
.po-visitor .po-tag { max-width: var(--po-vtag); }
/* The host's name and caption make room on the visitor's side. */
.po-desk { --po-vtag: 4.5rem; }
.po-desk[data-visit] > :is(.po-nameRow, .po-cap) { max-width: calc(100% - var(--po-vtag) - 4px); }
.po-desk[data-visit="left"] > :is(.po-nameRow, .po-cap) { margin-left: calc(var(--po-vtag) + 4px); }
.po-desk[data-visit="right"] > :is(.po-nameRow, .po-cap) { margin-right: calc(var(--po-vtag) + 4px); }
.po-visitor[data-side="left"] .po-say { --po-shift: calc(50% - var(--po-half)); }
.po-visitor[data-side="right"] .po-say { --po-shift: calc(var(--po-half) - 50%); }
.po-say { flex-direction: row; align-items: center; gap: var(--space-1); width: 150px; max-width: 100%; }
.po-say > span { overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.po-say[data-check] { width: auto; justify-content: center; min-width: 22px; }
.po-queue { position: absolute; z-index: 2; left: 0; top: calc(100% + 44px); display: flex; align-items: flex-end; gap: var(--space-2); line-height: normal; }
.po-qspot .po-tag { gap: 3px; }
.po-qn { display: inline-grid; place-items: center; min-width: 14px; height: 14px; padding: 0 3px; box-sizing: border-box; border-radius: 999px; background: #3a63d8; color: #fff; font-size: 10px; font-weight: 700; }
.po-qnote { width: 13rem; flex: none; align-self: center; }
.po-qnote b { display: inline-flex; align-items: center; gap: 4px; }
.po-qnote::after { left: -6px; top: 50%; bottom: auto; transform: translateY(-50%) rotate(135deg); }
.po-queue[data-small] .po-qnote { display: none; }

/* The lobby */
.po-lobby { grid-row: 2; grid-column: 2; position: relative; display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-3) var(--space-4) var(--space-4); border-left: 4px solid var(--po-runEdge);
  background: repeating-linear-gradient(0deg, var(--po-plank) 0 15px, var(--po-plankB) 15px 16px); }
.po-llabel { align-self: flex-start; padding: 0 var(--space-2); background: var(--surface-elevated); border-radius: var(--radius-chip, 4px); }
.po-lart { position: relative; display: flex; justify-content: center; line-height: 0; }
.po-lart[data-end] { margin-top: auto; }
.po-lpair { align-items: flex-end; justify-content: flex-start; gap: var(--space-4); }
.po-seats { position: relative; display: inline-block; line-height: 0; }
.po-sitter { position: absolute; transform: translateX(-50%); }
.po-sitter > .po-tag { position: absolute; top: 100%; margin-top: 2px; }
.po-spots { display: grid; grid-template-columns: repeat(3, 1fr); justify-items: center; align-items: end; gap: var(--space-3) var(--space-2); margin-top: auto; }
.po-lobby[data-slim] .po-spots { grid-template-columns: repeat(2, 1fr); }
.po-lobby[data-slim] .po-tag { max-width: 5rem; }

/* Walking, and the click card */
.po-walker { position: absolute; left: 0; top: 0; z-index: 4; display: flex; flex-direction: column; align-items: center; gap: 2px; pointer-events: none; line-height: 0; }
.po-walker > .po-tag { line-height: 1.4; }
.po-acard { position: absolute; z-index: 7; display: flex; align-items: center; gap: var(--space-3); width: max-content; min-width: 12rem; max-width: 18rem; padding: var(--space-3) var(--space-4); box-sizing: border-box; }
.po-acard[data-sheet] { position: static; transform: none; width: 100%; max-width: none; padding: 0; }
.po-cav { display: grid; place-items: center; flex: none; width: 48px; height: 48px; overflow: hidden; border-radius: 50%; background: var(--surface-inset); line-height: 0; }
.po-cid { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
.po-cid > * { overflow: hidden; text-overflow: ellipsis; }
.po-sheetCard { position: absolute; z-index: 6; left: 0; right: 0; bottom: 0; display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-2) var(--space-4) var(--space-5, 20px); box-sizing: border-box; border-radius: var(--radius-container, 12px) var(--radius-container, 12px) 0 0; }
.po-grab { align-self: center; width: 36px; height: 4px; border-radius: 2px; background: var(--border-standard); }

/* Small: one column, the lobby under the floor */
.po-room[data-small] { grid-template-columns: minmax(0, 1fr); }
.po-room[data-small] .po-floor { padding: var(--space-2) var(--space-2) 0 ${WALKWAY_PX}px; }
.po-room[data-small] .po-row { gap: var(--space-3) var(--space-2); }
.po-room[data-small] .po-aisle { min-height: 58px; margin-inline: calc(-1 * var(--space-2)) calc(-1 * var(--space-2)); margin-left: -${WALKWAY_PX}px; }
.po-room[data-small] .po-lobby { grid-row: 3; grid-column: 1; border-left: 0; border-top: 4px solid var(--po-runEdge); }
.po-room[data-small] .po-spots { margin-top: 0; }
.po-room[data-small] .po-visitor { bottom: -36px; }
.po-room[data-small] .po-say { width: 104px; }
.po-room[data-small] .po-desk[data-queue] { margin-bottom: 84px; }

/* Office settings */
.po-hright { display: flex; align-items: center; gap: var(--space-2); }
.po-gear[data-open] { background: var(--surface-control-selected); }
/* A disabled ghost button stays clear, as an enabled one does (Day's arrows). */
.po-page .buzz-button[data-icon-variant="ghost"][data-disabled] { background: transparent; }
.po-settings { position: absolute; z-index: 6; top: 64px; right: 0; display: flex; flex-direction: column; gap: var(--space-4); width: 30rem; max-width: calc(100% - 16px); padding: var(--space-4); box-sizing: border-box; }
.po-settings[data-small] { left: 12px; right: 12px; width: auto; max-width: none; }
.po-setrow { display: grid; grid-template-columns: minmax(0, 1fr) 13rem; align-items: start; gap: var(--space-3); }
.po-settings[data-small] .po-setrow { grid-template-columns: minmax(0, 1fr); }
.po-setl { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.po-select { position: relative; min-width: 0; }
.po-selectBtn { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; width: 100%; min-height: 36px; padding: 4px 32px 4px 8px; box-sizing: border-box; position: relative; text-align: left;
  border: 1px solid var(--border-standard); border-radius: var(--radius-row, 8px); background: var(--surface-control, var(--surface-elevated)); color: inherit; font: inherit; cursor: pointer; }
.po-select[data-open] .po-selectBtn { border-color: var(--border-focus); }
.po-chip { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 1px 2px; overflow: hidden; white-space: nowrap; border-radius: 999px; background: var(--surface-inset); }
.po-av { display: grid; place-items: center; flex: none; width: 20px; height: 20px; overflow: hidden; border-radius: 50%; background: var(--surface-elevated); line-height: 0; }
.po-caret { position: absolute; right: 8px; top: 50%; display: flex; transform: translateY(-50%); color: var(--text-subtle); }
.po-select[data-open] .po-caret { transform: translateY(-50%) rotate(180deg); }
.po-menu { position: absolute; z-index: 2; left: 0; right: 0; top: calc(100% + 4px); max-height: 15rem; margin: 0; padding: 4px; overflow: auto; list-style: none;
  background: var(--surface-elevated); border: 1px solid var(--border-standard); border-radius: var(--radius-row, 8px); box-shadow: var(--shadow-popover); }
.po-menu li { display: flex; align-items: center; gap: var(--space-2); min-height: 44px; padding: 0 var(--space-2); border-radius: 6px; cursor: pointer; }
.po-menu li:hover { background: var(--interaction-row-hover, var(--surface-inset)); }
.po-check { display: grid; place-items: center; flex: none; width: 16px; height: 16px; box-sizing: border-box; border: 1.5px solid var(--border-standard); border-radius: 4px; color: var(--text-primary); }
.po-menu li[aria-selected="true"] .po-check { border-color: var(--border-focus); }

/* The activity panel: beside the room, or a sheet over the page */
.po-panel { position: sticky; top: 0; flex: none; display: flex; flex-direction: column; gap: var(--space-3); width: 24rem; max-height: 100%; padding: var(--space-4); box-sizing: border-box; overflow: auto;
  background: var(--surface-elevated); border: 1px solid var(--border-standard); border-radius: var(--radius-container, 12px); box-shadow: var(--shadow-popover); }
/* The panel runs the room's height; the card and its grip stick under the
   header while the floor scrolls, at most one page tall. */
.po-pwrap { flex: none; display: flex; align-items: flex-start; }
.po-pstick { position: sticky; top: 0; display: flex; width: 100%; max-height: var(--po-view, 100%); }
.po-pstick > .po-panel { position: relative; width: 100%; max-height: none; }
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
.po-pstate[data-waiting] { color: var(--text-warning); }
.po-pstate .po-icon { margin-inline-end: var(--space-1); vertical-align: -2px; }
.po-acts { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.po-bl { display: inline-flex; align-items: center; gap: 6px; }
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

/* The waiting thread's last messages */
.po-msgs { display: flex; flex-direction: column; gap: var(--space-2); min-width: 0; }
.po-msg { display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-row, 8px); background: var(--surface-inset); }
.po-msg[data-asks] { background: var(--surface-categorical-amber); border-inline-start: 3px solid var(--border-warning); }
.po-msgHead { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
.po-msgWho { font-weight: 500; }
.po-msgMark { flex: none; margin-inline-start: auto; }
.po-badge { display: inline-flex; align-items: center; gap: var(--space-1); padding: 0 var(--space-2); border-radius: 999px; background: var(--affordance-warning); color: var(--text-standard); }
.po-msgText { overflow: hidden; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; white-space: pre-wrap; overflow-wrap: anywhere; }
.po-msgAct { display: flex; }

/* Turn tabs, and the desk drawn for the picked one */
.po-tabwrap { position: relative; display: flex; align-items: center; min-width: 0; margin-inline: calc(-1 * var(--space-4)); padding-inline: var(--space-4); border-bottom: 1px solid var(--border-standard); }
.po-tstrip { display: flex; gap: var(--space-1); min-width: 0; overflow-x: auto; scrollbar-width: none; }
.po-tstrip::-webkit-scrollbar { display: none; }
.po-tabwrap[data-left] .po-tstrip { mask-image: linear-gradient(90deg, transparent 0 24px, #000 48px); }
.po-tabwrap[data-right] .po-tstrip { mask-image: linear-gradient(270deg, transparent 0 24px, #000 48px); }
.po-tabwrap[data-left][data-right] .po-tstrip { mask-image: linear-gradient(90deg, transparent 0 24px, #000 48px calc(100% - 48px), transparent calc(100% - 24px)); }
.po-tab { flex: none; display: inline-flex; align-items: center; gap: 6px; max-width: 14rem; min-height: 36px; padding: 0 var(--space-2); overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px; background: none; color: var(--text-secondary); font: inherit; cursor: pointer; }
.po-tab:hover { color: var(--text-primary); }
.po-tab[aria-selected="true"] { color: var(--text-primary); border-bottom-color: var(--border-focus); font-weight: 600; }
.po-tdot { flex: none; display: inline-block; width: 8px; height: 8px; box-sizing: border-box; border-radius: 50%; background: var(--text-subtle); }
.po-tdot[data-status="working"] { background: var(--icon-success); }
.po-tdot[data-status="done"] { background: none; border: 1.5px solid var(--icon-success); }
.po-tdot[data-status="failed"] { border-radius: 0; background: var(--text-danger); clip-path: polygon(20% 0, 50% 30%, 80% 0, 100% 20%, 70% 50%, 100% 80%, 80% 100%, 50% 70%, 20% 100%, 0 80%, 30% 50%, 0 20%); }
.po-tdot[data-status="stopped"] { border-radius: 1px; }
.po-tdot[data-status="waiting"] { border-radius: 1px; background: var(--text-warning); transform: rotate(45deg) scale(.9); }
.po-tdot[data-status="unknown"] { background: none; border: 1.5px dashed var(--text-subtle); }
.po-tmore { position: absolute; z-index: 1; top: 50%; display: grid; place-items: center; width: 24px; height: 24px; padding: 0; transform: translateY(-50%); border: 1px solid var(--border-standard); border-radius: 50%; background: var(--surface-elevated); color: var(--text-secondary); cursor: pointer; }
.po-tmore[aria-label="Earlier turns"] { left: 4px; }
.po-tmore[aria-label="More turns"] { right: 4px; }
.po-tabwrap[data-host] { display: block; border-bottom: 0; }
.po-tpanel { display: flex; flex-direction: column; gap: var(--space-3); min-width: 0; }
.po-pdesk { display: flex; flex-direction: column; align-items: center; gap: var(--space-1); padding: var(--space-3); border-radius: var(--radius-lg, 10px); background: repeating-conic-gradient(var(--po-fa) 0 25%, var(--po-fb) 0 50%) 0 0 / 32px 32px;
  --po-fa: #d8c7a8; --po-fb: #cfbc9a; }
:root[data-color-mode="dark"] .po-pdesk { --po-fa: #2f3247; --po-fb: #2a2d40; }
.po-pdesk .po-station { cursor: default; }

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
.po-turn { position: absolute; top: 3px; bottom: 3px; min-width: 4px; padding: 0; border: 0; border-radius: 3px; font: inherit; cursor: pointer; }
.po-turn:hover { filter: brightness(1.12); box-shadow: inset 0 0 0 1px rgba(0, 0, 0, .28); }
.po-turn:active { filter: brightness(.92); }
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
.po-tot { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.po-tipBody { display: flex; flex-direction: column; gap: 2px; max-width: 17rem; }
.po-tipAct { display: flex; margin-top: var(--space-2); padding-top: var(--space-2); border-top: 1px solid var(--border-standard); }
.po-tip { position: absolute; z-index: 3; top: 50%; transform: translateY(-50%); width: 17rem; padding: var(--space-2) var(--space-3); box-sizing: border-box; pointer-events: none;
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
.po-dot[data-mark="waiting"] { background: var(--text-warning); border-radius: 1px; transform: rotate(45deg) scale(.85); }
.po-dot[data-mark="idle"] { border: 1.5px solid var(--text-subtle); border-radius: 50%; }
.po-dot[data-mark="live"] { width: 12px; border-radius: 2px; background: #4f8cff repeating-linear-gradient(135deg, rgba(255, 255, 255, .45) 0 2px, transparent 2px 4px); }
.po-threads { display: flex; flex-direction: column; gap: var(--space-1); padding: var(--space-3) var(--space-4); border-radius: var(--radius-container, 12px); background: var(--surface-inset); }
.po-thread { display: grid; grid-template-columns: 10px minmax(0, 1fr) auto; align-items: center; gap: var(--space-2); width: 100%; padding: var(--space-1) var(--space-2); box-sizing: border-box; border: 0; border-radius: var(--radius-row, 8px); background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.po-thread:hover { background: var(--affordance-subtle-hover); }
.po-thread:active { background: var(--affordance-subtle-pressed); }
.po-thread:hover .po-threadTitle, .po-threadNav:hover .po-threadTitle { text-decoration: underline; }
.po-thread:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }
.po-threadEnd { display: inline-flex; align-items: center; gap: var(--space-2); color: var(--text-subtle); }
.po-threadEnd .po-tot { min-width: 4.5rem; color: var(--text-primary); }
.po-sw { width: 10px; height: 10px; border-radius: 3px; }
.po-day[data-small] .po-srow { grid-template-columns: 5.5rem minmax(0, 1fr) 3.6rem; }
.po-day[data-small] .po-ov, .po-day[data-small] .po-hours, .po-day[data-small] .po-note { margin-left: calc(5.5rem + var(--space-2)); margin-right: calc(3.6rem + var(--space-2)); }
.po-day[data-small] .po-ranges { margin-left: 0; }
.po-day[data-small] .po-threadEnd .po-tot { min-width: 3.6rem; }
.po-day[data-small] .po-threadCh { display: none; }

/* Motion */
.po-bubble[data-pop] { animation: po-pop 150ms ease-out; }
.po-bstep[data-swap] { animation: po-in 120ms ease-out; }
.po-page [data-fade] { animation: po-fade 150ms ease-out; }
@keyframes po-flip { 0% { opacity: 0; } 50% { opacity: 1; } }
@keyframes po-flipA { 0% { opacity: 1; } 50% { opacity: 0; } }
@keyframes po-sip { 0% { opacity: 0; } 70% { opacity: 1; } 95% { opacity: 0; } }
@keyframes po-steam { from { opacity: .6; } to { opacity: 0; transform: translateY(calc(-6px * var(--s))); } }
@keyframes po-flicker { 0% { opacity: 1; } 93% { opacity: .45; } 95% { opacity: 1; } 96% { opacity: .7; } 98% { opacity: 1; } }
@keyframes po-pace { 0% { transform: none; } 25%, 50% { transform: translateX(var(--po-span)); } 75%, 100% { transform: none; } }
@keyframes po-stride { 0% { opacity: 1; } 25% { opacity: 0; } 50% { opacity: 1; } 75% { opacity: 0; } }
@keyframes po-stand { 0% { opacity: 0; } 25% { opacity: 1; } 50% { opacity: 0; } 75% { opacity: 1; } }
@keyframes po-blink { 0% { opacity: 0; } 96% { opacity: 1; } }
@keyframes po-cursor { 0% { opacity: 1; } 50% { opacity: 0; } }
@keyframes po-pop { from { opacity: 0; transform: translateY(4px) scale(.96); } }
@keyframes po-in { from { opacity: 0; transform: translateY(3px); } }
@keyframes po-fade { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .po-page *, .po-page *::before, .po-page *::after { animation-duration: 1ms !important; animation-iteration-count: 1 !important; }
  .po-page [data-fade] { animation-duration: 150ms !important; }
}
/* Linked bubbles: the work and speech bubbles open their thread */
.po-blink { font-family: inherit; cursor: pointer; }
/* The chevron sits on the bubble's right edge, outside the text. */
.po-bgo { position: absolute; top: 50%; right: -9px; display: grid; place-items: center; width: 18px; height: 18px; transform: translateY(-50%); border-radius: 999px;
  background: var(--surface-elevated); border: 1px solid var(--border-standard); color: var(--text-secondary); }
.po-blink:hover{ border-color: var(--link); background: var(--surface-hover, var(--surface-elevated)); }
.po-blink:hover::after{ border-color: var(--link); background: var(--surface-hover, var(--surface-elevated)); }
.po-blink:hover .po-bgo{ border-color: var(--link); color: var(--link); }
.po-blink:hover .po-bline, .po-say.po-blink:hover > span { text-decoration: underline; text-underline-offset: 2px; }
.po-cap[data-mark="crew"] { color: var(--text-secondary); }
.po-blink:focus-visible{ outline: 2px solid var(--border-focus); outline-offset: 2px; }

/* The floor's chrome in pixels. One art pixel is --pp: 2 px at 2x,
   3 px at 3x and 4x. A frame is four hard edges with the corner pixel left
   out, and a hard shade one pixel under; no radius, no blur. */
.po-room { --pp: 2px; --px-edge: #3d3654; --px-fill: var(--surface-elevated); --px-shade: rgba(40, 30, 60, .24); --px-hot: var(--link); }
.po-room[data-px3] { --pp: 3px; }
:root[data-color-mode="dark"] .po-room { --px-edge: #9d97c4; --px-shade: rgba(0, 0, 0, .5); }
.po-room :is(.po-bubble, .po-name, .po-mtag, .po-tag, .po-xmore, .po-llabel, .po-bgo, .po-cap) {
  --px-e: var(--px-edge);
  border: 0 !important; border-radius: 0 !important; background: var(--px-fill);
  box-shadow: 0 calc(-1 * var(--pp)) 0 0 var(--px-e), 0 var(--pp) 0 0 var(--px-e), calc(-1 * var(--pp)) 0 0 0 var(--px-e), var(--pp) 0 0 0 var(--px-e), 0 calc(2 * var(--pp)) 0 0 var(--px-shade);
}
/* Captions are quieter: a plate in the floor's own colour, a soft edge. */
.po-room .po-cap { --px-e: color-mix(in srgb, var(--px-edge) 35%, transparent); background: color-mix(in srgb, var(--px-fill) 82%, transparent); padding: 0 4px; box-shadow: 0 calc(-1 * var(--pp)) 0 0 var(--px-e), 0 var(--pp) 0 0 var(--px-e), calc(-1 * var(--pp)) 0 0 0 var(--px-e), var(--pp) 0 0 0 var(--px-e); }
.po-room .po-nameRow { gap: calc(3 * var(--pp)); }
.po-room .po-cap:empty { display: none; }
/* The tail: a stepped triangle, edge and fill as two masks. */
.po-room .po-bubble::after, .po-room .po-bubble::before {
  content: ""; position: absolute; left: calc(50% - var(--po-shift, 0px)) !important; right: auto !important; bottom: calc(-3 * var(--pp)); width: calc(5 * var(--pp)); height: calc(3 * var(--pp));
  border: 0 !important; transform: translateX(-50%) !important; -webkit-mask: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 5 3' shape-rendering='crispEdges'><rect x='0' y='0' width='1' height='1'/><rect x='1' y='0' width='1' height='1'/><rect x='2' y='0' width='1' height='1'/><rect x='3' y='0' width='1' height='1'/><rect x='4' y='0' width='1' height='1'/><rect x='1' y='1' width='1' height='1'/><rect x='2' y='1' width='1' height='1'/><rect x='3' y='1' width='1' height='1'/><rect x='2' y='2' width='1' height='1'/></svg>") 0 0 / 100% 100% no-repeat; mask: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 5 3' shape-rendering='crispEdges'><rect x='0' y='0' width='1' height='1'/><rect x='1' y='0' width='1' height='1'/><rect x='2' y='0' width='1' height='1'/><rect x='3' y='0' width='1' height='1'/><rect x='4' y='0' width='1' height='1'/><rect x='1' y='1' width='1' height='1'/><rect x='2' y='1' width='1' height='1'/><rect x='3' y='1' width='1' height='1'/><rect x='2' y='2' width='1' height='1'/></svg>") 0 0 / 100% 100% no-repeat; background: var(--px-e);
}
.po-room .po-bubble::before { z-index: 1; -webkit-mask-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 5 3' shape-rendering='crispEdges'><rect x='1' y='0' width='1' height='1'/><rect x='2' y='0' width='1' height='1'/><rect x='3' y='0' width='1' height='1'/><rect x='2' y='1' width='1' height='1'/></svg>"); mask-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 5 3' shape-rendering='crispEdges'><rect x='1' y='0' width='1' height='1'/><rect x='2' y='0' width='1' height='1'/><rect x='3' y='0' width='1' height='1'/><rect x='2' y='1' width='1' height='1'/></svg>"); background: var(--px-fill); }
.po-room .po-bubble[data-small]::after, .po-room .po-bubble[data-small]::before { width: calc(3 * var(--pp)); height: calc(2 * var(--pp)); bottom: calc(-2 * var(--pp)); }
.po-room .po-qnote::after, .po-room .po-qnote::before { display: none; }
/* The chevron of a linked bubble: a framed square on the right edge. */
.po-room .po-bgo { width: calc(6 * var(--pp)); height: calc(6 * var(--pp)); right: calc(-3 * var(--pp)); color: var(--text-secondary); }
.po-room .po-picon { flex: none; }
.po-room .po-desk[data-picked] .po-station { border-radius: 0; }
/* Hover: the edge and the chevron go link blue, the fill takes a tint. */
.po-room :is(.po-blink, button.po-name, .po-tag):hover,
.po-room .po-person:hover > .po-tag { --px-e: var(--px-hot); background: color-mix(in srgb, var(--px-hot) 9%, var(--px-fill)); }
.po-room .po-blink:hover .po-bgo { --px-e: var(--px-hot); color: var(--px-hot); }
.po-room .po-blink:hover::before { background: color-mix(in srgb, var(--px-hot) 9%, var(--px-fill)); }
/* Pressed: it sinks one pixel onto its shade. */
.po-room :is(.po-blink, button.po-name):active { transform: translateY(var(--pp)); box-shadow: 0 calc(-1 * var(--pp)) 0 0 var(--px-e), 0 var(--pp) 0 0 var(--px-e), calc(-1 * var(--pp)) 0 0 0 var(--px-e), var(--pp) 0 0 0 var(--px-e); }
/* Keyboard focus: Buzz's focus colour, square, outside the frame. */
.po-room :is(.po-blink, button.po-name):focus-visible { outline: 2px solid var(--border-focus); outline-offset: calc(var(--pp) + 2px); border-radius: 0; }

/* A caption wraps to a second line before it cuts; the
   linked bubble keeps room for its chevron; the speech bubble shows the
   chevron at rest too. */
.po-room .po-cap { white-space: normal; text-wrap: balance; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; text-align: center; }
.po-room .po-blink:has(> .po-bgo) { padding-right: calc(var(--space-2) + 4 * var(--pp)); }
.po-room .po-say > .po-bgo { display: grid; }

/* Day on a narrow page. Name and status on one line, the bar under
   them at full width; durations never wrap. */
.po-day[data-small] .po-srow { grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "who tot" "strip strip"; row-gap: 2px; }
.po-day[data-small] .po-who { grid-area: who; }
.po-day[data-small] .po-tot { grid-area: tot; }
.po-day[data-small] .po-strip { grid-area: strip; }
.po-day[data-small] .po-wt { flex-direction: row; align-items: baseline; gap: var(--space-2); }
.po-day[data-small] .po-wt > :first-child { flex: none; }
.po-day[data-small] .po-ov, .po-day[data-small] .po-hours, .po-day[data-small] .po-note { margin-left: 0; margin-right: 0; }
/* The name column holds the longest status ("Failed at 07:44 PM"). */
.po-day:not([data-small]) .po-srow { grid-template-columns: 10.5rem minmax(0, 1fr) 4.5rem; }
.po-day:not([data-small]) :is(.po-ov, .po-hours) { margin-left: calc(10.5rem + var(--space-2)); }
.po-day:not([data-small]) .po-note { margin-left: calc(10.5rem + var(--space-2)); }
/* Settings: The popover's right edge is the gear's; the chosen
   managers sit in the field; a chip's x is a thin outline. */
.po-multi { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; min-height: 36px; padding: 3px 32px 3px 4px; box-sizing: border-box;
  border: 1px solid var(--border-standard); border-radius: var(--radius-row, 8px); background: var(--surface-control, var(--surface-elevated)); }
.po-multi .po-selectBtn { flex: 1 0 4rem; width: auto; min-height: 28px; padding: 0 4px; border: 0; background: none; position: static; }
.po-multi .po-selectBtn .po-caret { right: 8px; }
.po-multi[data-open] { border-color: var(--border-focus); }
.po-chipX { display: grid; place-items: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: none; color: var(--text-subtle); cursor: pointer; }
.po-chipX .po-icon { stroke-width: 1.75; }
.po-chipX:hover { background: var(--affordance-subtle-hover, var(--interaction-row-hover)); color: var(--text-primary); }
/* The click card is a popover by the person, inside the room. */
.po-acard:not([data-sheet])::before { content: ""; position: absolute; left: var(--po-ax, 50%); top: -6px; width: 10px; height: 10px; background: inherit; border-left: 1px solid var(--border-standard); border-top: 1px solid var(--border-standard); transform: translateX(-50%) rotate(45deg); }
.po-acard[data-side="above"]::before { top: auto; bottom: -6px; transform: translateX(-50%) rotate(225deg); }
/* Desks and lobby people answer the pointer, in pixels. Hover lifts a
   lit floor tile under the seat and the name tag takes its hover; pressed
   sinks one art pixel. */
.po-station::before { content: ""; position: absolute; inset: auto 0 0 0; height: calc(26px * var(--s, 3)); background: transparent; pointer-events: none; }
.po-station:hover::before { background: color-mix(in srgb, var(--px-edge, #3d3654) 10%, transparent); box-shadow: 0 0 0 var(--pp, 2px) color-mix(in srgb, var(--px-edge, #3d3654) 45%, transparent); }
.po-desk:has(.po-station:hover) .po-name { --px-e: var(--px-hot); background: color-mix(in srgb, var(--px-hot) 9%, var(--px-fill)); }
.po-station:active > .po-frames { transform: translateY(var(--pp, 2px)); }
.po-station:active::before { background: color-mix(in srgb, var(--px-edge, #3d3654) 18%, transparent); box-shadow: 0 0 0 var(--pp, 2px) var(--px-edge, #3d3654); }
.po-person:hover > :is(.po-frames, .po-art) { transform: translateY(calc(-1 * var(--pp, 2px))); }
.po-person:active > :is(.po-frames, .po-art) { transform: none; }
.po-room .po-person:active > .po-tag { --px-e: var(--px-edge); background: color-mix(in srgb, var(--px-edge) 16%, var(--px-fill)); }

/* Three a row: the main screen follows the seat; the panel lies over the
   floor's right side and the lobby instead of pushing them. */
.po-floor { transition: transform 200ms ease-out; }
.po-body > .po-pwrap { position: absolute; z-index: 8; top: 0; right: 0; bottom: 0; max-width: 40%; min-width: 20rem; pointer-events: none; }
.po-body > .po-pwrap > * { pointer-events: auto; }

/* A linked bubble's chevron room goes on top of today's width, not out of
   the step. With no small monitors the chip sits on the main monitor. */
.po-room .po-bslot > .po-blink:has(> .po-bgo) { width: calc(100% + 4 * var(--pp)); max-width: calc(15rem + 4 * var(--pp)); margin-inline: calc(-2 * var(--pp)); }
.po-xmore[data-corner] { left: auto; right: calc(5px * var(--s)); top: calc(2px * var(--s)); z-index: 2; }

/* The corner lobby at 168 px: people two a row, short tags. */
.po-lobby[data-slim] .po-tag { max-width: 4.5rem; }
/* The free agents sit at the top of the corner, in view without a scroll. */
.po-lobby[data-slim] :is(.po-spots, .po-lart[data-end]) { margin-top: 0; }

/* r27: the corner's sofas, one under another. */
.po-sofas { display: flex; flex-direction: column; align-items: center; gap: var(--space-6, 24px); }

/* r28: the split main monitor. */
.po-screen[data-split] { height: calc(10px * var(--s)); padding: 2px 5px; }
.po-screen[data-split]:not([data-small]) { font-size: calc(2.5px * var(--s) + 2px); justify-content: center; }
.po-pane { position: absolute; left: calc(4px * var(--s)); top: calc(12px * var(--s)); width: calc(var(--sw, 64) * 1px * var(--s)); height: calc(10px * var(--s)); padding: 0; border: 0; background: none; cursor: pointer; display: flex; align-items: center; justify-content: center; }
.po-pane > .po-screen { left: 0; top: 0; width: 100%; }
.po-desk[data-chip] .po-station > .po-screen { padding-right: calc(5px + 2.25rem); }
.po-pane:hover { box-shadow: 0 0 0 var(--pp, 2px) var(--px-hot, var(--border-focus)); }
.po-pane:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }
.po-desk:has(.po-pane:hover) .po-station:hover::before { background: transparent; }
.po-screen:not([data-small]) { font-size: calc(2.5px * var(--s) + 2px); }
/* The running command, large and wrapped; types out, then ends in a tick or a cross. */
.po-screen:not([data-small]) > .po-sline { flex: none; }
.po-screen:not([data-small]) > .po-sline[data-cur] { align-items: flex-start; }
.po-screen:not([data-small]) > .po-sline[data-cur] > .po-ell { white-space: normal; overflow-wrap: anywhere; animation: po-typeout 600ms steps(24); }
.po-screen > .po-sline[data-cur] { color: #fff; }
.po-screen > .po-sline[data-cur="failed"] { color: #ffb3b3; }
.po-sline[data-cur="failed"] { color: #ffb3b3; }
.po-ell > .po-cursor { display: inline-block; margin-left: 4px; vertical-align: -1px; }
.po-end { margin-left: 6px; font-weight: 700; }
.po-end[data-end="completed"] { color: #5fe08a; }
.po-end[data-end="failed"] { color: #ff6b6b; }
@keyframes po-typeout { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0); } }
@media (prefers-reduced-motion: reduce) { .po-screen > .po-sline[data-cur] > .po-ell { animation: none !important; } }
/* The bubble keeps to its desk's width, clear of the next desk 24 px away. */
.po-room .po-bslot > .po-blink:has(> .po-bgo) { width: 100%; margin-inline: 0; }
/* r28: the 3x corner spreads its sofas down the strip. */
.po-lobby[data-c3] .po-lart[data-end] { flex: 1 1 auto; align-items: stretch; }
.po-lobby[data-c3] .po-sofas { justify-content: space-around; }

/* r30 A: richer pixel. */
.po-room { --po-fa: #d9a066; --po-fb: #cf9459; --po-seam: #b57c45; --po-run: #a86d3d; --po-runEdge: #8d5730; --po-plank: #9db8a0; --po-plankB: #8dab92; --po-glow: 126, 205, 255; --po-warm: 255, 214, 130; --po-ga: .3; --po-wa: .42; --po-ink: #2e1d10; --po-inkHalo: rgba(255, 236, 205, .75); --po-sun: rgba(255, 244, 200, .34); }
:root[data-color-mode="dark"] .po-room { --po-fa: #4a3440; --po-fb: #432e3b; --po-seam: #35232f; --po-run: #33222e; --po-runEdge: #5a3f4a; --po-plank: #2b4350; --po-plankB: #263c49; --po-ga: .34; --po-wa: .4; --po-ink: #fff3df; --po-inkHalo: rgba(20, 10, 18, .8); --po-sun: rgba(150, 180, 255, .13); }
.po-floor { position: relative; isolation: isolate; background:
  linear-gradient(rgba(40, 18, 5, .34), transparent 18px),
  repeating-linear-gradient(90deg, var(--po-seam) 0 3px, transparent 3px 144px) 0 0 / 100% 48px,
  repeating-linear-gradient(0deg, var(--po-seam) 0 3px, transparent 3px 24px),
  repeating-linear-gradient(0deg, var(--po-fa) 0 24px, var(--po-fb) 24px 48px); }
/* Daylight (or the moon) through the windows, across the floor. */
.po-floor::before { content: ""; position: absolute; inset: 0; z-index: -1; pointer-events: none; opacity: .9;
  background: linear-gradient(var(--po-sun), transparent 260px); clip-path: polygon(12% 0, 26% 0, 34% 260px, 17% 260px, 12% 0, 54% 0, 68% 0, 77% 260px, 60% 260px, 54% 0); }
.po-aisle { opacity: 1; border: 0; margin-bottom: var(--space-2); background: repeating-linear-gradient(90deg, transparent 0 9px, rgba(255, 220, 160, .16) 9px 12px) 0 6px / 100% 3px no-repeat, repeating-linear-gradient(90deg, transparent 0 9px, rgba(255, 220, 160, .16) 9px 12px) 0 calc(100% - 6px) / 100% 3px no-repeat, var(--po-run); box-shadow: inset 0 3px 0 rgba(0, 0, 0, .14), inset 0 -3px 0 rgba(255, 255, 255, .06); }
.po-aisle[data-last] { background: none; box-shadow: none; }
/* A rug in the agent's own colour, and the light that falls on it. */
.po-rug { position: absolute; z-index: -2; left: calc(-3px * var(--s)); right: calc(-3px * var(--s)); top: calc(33px * var(--s)); bottom: calc(-10px * var(--s)); background: color-mix(in srgb, var(--po-own) 62%, #6b3a22); box-shadow: inset 0 0 0 calc(1px * var(--s)) color-mix(in srgb, var(--po-own) 60%, #ffe6b8), inset 0 0 0 calc(2px * var(--s)) color-mix(in srgb, var(--po-own) 60%, #5a2f1c), 0 calc(1px * var(--s)) 0 rgba(0, 0, 0, .2); }
:root[data-color-mode="dark"] .po-rug { background: color-mix(in srgb, var(--po-own) 45%, #20182a); box-shadow: inset 0 0 0 calc(1px * var(--s)) color-mix(in srgb, var(--po-own) 60%, #40304a), inset 0 0 0 calc(2px * var(--s)) color-mix(in srgb, var(--po-own) 35%, #181020); }
.po-rug::after { content: ""; position: absolute; left: calc(3px * var(--s)); right: calc(1px * var(--s)); top: 0; height: calc(13px * var(--s)); background: linear-gradient(rgba(20, 8, 0, .5) 80%, rgba(20, 8, 0, .22) 80%); }
.po-stationWrap::before { content: ""; position: absolute; z-index: -1; left: calc(-14px * var(--s)); right: calc(-14px * var(--s)); top: calc(-12px * var(--s)); bottom: calc(-16px * var(--s)); pointer-events: none; }
.po-stationWrap[data-lit]::before { background: radial-gradient(50% 50% at 50% 45%, rgba(var(--po-glow), var(--po-ga)) 0 45%, rgba(var(--po-glow), calc(var(--po-ga) * .5)) 72%, transparent); }
.po-stationWrap[data-state="waiting"]::before { --po-glow: 255, 196, 70; background: radial-gradient(50% 50% at 50% 45%, rgba(var(--po-glow), .5) 0 45%, rgba(var(--po-glow), .22) 72%, transparent); }
.po-screen { background: linear-gradient(transparent 0 50%, rgba(95, 210, 255, .07) 50%) 0 0 / 100% 3px, radial-gradient(120% 140% at 50% 40%, #1d5078, #0e2740 75%); color: #9fd6f5; }
.po-screen[data-split] { background: linear-gradient(transparent 0 50%, rgba(95, 210, 255, .07) 50%) 0 0 / 100% 3px, radial-gradient(120% 200% at 50% 40%, #1d5078, #0e2740 75%); }
.po-side { position: absolute; left: calc(-9.5px * var(--s)); top: 0; pointer-events: none; }
.po-side[data-kind="lamp"]::before { content: ""; position: absolute; z-index: -1; left: 50%; top: calc(8px * var(--s)); width: calc(72px * var(--s)); height: calc(72px * var(--s)); transform: translate(-50%, -50%); background: radial-gradient(closest-side, rgba(var(--po-warm), var(--po-wa)) 0 14%, rgba(var(--po-warm), calc(var(--po-wa) * .5)) 40%, rgba(var(--po-warm), calc(var(--po-wa) * .2)) 68%, transparent); }
.po-desk { position: relative; }
/* Text without boxes. */
.po-room .po-bslot { min-height: 20px; margin-bottom: 2px; }
.po-room .po-bslot > .po-blink.po-bubble { flex-direction: row; align-items: center; gap: 6px; width: 100%; max-width: none; margin: 0; padding: 0 4px; height: 20px; background: none; border: 0 !important; box-shadow: none; color: var(--po-ink); text-shadow: 0 0 3px var(--po-inkHalo), 0 0 3px var(--po-inkHalo); line-height: 20px; }
.po-room .po-bubble::before, .po-room .po-bubble::after { display: none !important; }
.po-room .po-bline { flex: 1 1 auto; min-width: 0; display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-weight: 600; }
.po-room .po-bubble .po-el { color: inherit; opacity: .85; font-weight: 500; }
.po-room .po-bstep { flex: none; color: inherit; }
.po-room .po-bstep b { color: inherit; }
.po-bdot { flex: none; width: 6px; height: 6px; background: #1b9e5a; box-shadow: 0 0 0 2px rgba(60, 220, 130, .35); }
:root[data-color-mode="dark"] .po-bdot { background: #5fe08a; }
.po-room .po-blink.po-bubble:hover .po-bline { text-decoration: underline; }
.po-room :is(.po-name, .po-cap, .po-tag, .po-mtag, .po-llabel) { background: none; box-shadow: none; border: 0; color: var(--po-ink); text-shadow: 0 0 3px var(--po-inkHalo), 0 0 3px var(--po-inkHalo), 0 0 2px var(--po-inkHalo); }
.po-room .po-name { font-weight: 600; padding: 0 2px; line-height: 18px; }
.po-room .po-cap { line-height: 16px; padding: 0; -webkit-line-clamp: 1; font-weight: 500; }
.po-room .po-cap[data-mark="waiting"] { color: #fff; background: #a35a00; padding: 0 6px; text-shadow: none; }
.po-room .po-cap[data-mark="failed"] { color: #fff; background: #b3261e; padding: 0 6px; text-shadow: none; }
.po-room :is(.po-nameRow, .po-cap) { position: relative; z-index: 1; }
/* The rug runs under the name, so it reads on the agent's colour. */
.po-rug { bottom: -45px; }
.po-stationWrap + .po-nameRow > .po-name, .po-stationWrap ~ .po-cap:not([data-mark="waiting"], [data-mark="failed"]), .po-stationWrap + .po-nameRow > .po-mtag { color: #fff; text-shadow: 0 1px 0 rgba(0, 0, 0, .55), 0 0 3px rgba(0, 0, 0, .55); }
.po-lobby { background: linear-gradient(rgba(10, 30, 20, .28), transparent 18px), repeating-conic-gradient(var(--po-plank) 0 25%, var(--po-plankB) 0 50%) 0 0 / 48px 48px; border-left: 6px solid var(--po-runEdge); box-shadow: inset 6px 0 0 rgba(0, 0, 0, .12); }
.po-lglow { position: absolute; left: 0; right: 0; top: 0; height: 190px; background: radial-gradient(60% 60% at 50% 34%, rgba(var(--po-warm), .4), transparent); pointer-events: none; }
.po-lobby > * { z-index: 0; }

/* r31: rooms seen from the side. */
.po-room { --po-slab: #5d3a22; --po-slabHi: #8a5a36; --po-tagBg: #1d2030; --po-tagInk: #f6f1e4; --po-tagDim: #b9bdd0; grid-template-rows: 8px 1fr; }
:root[data-color-mode="dark"] .po-room { --po-slab: #120d18; --po-slabHi: #3b2c40; --po-tagBg: #0d0f18; --po-tagInk: #f6f1e4; --po-tagDim: #a9aec6; }
.po-wall { height: 8px; overflow: hidden; background: linear-gradient(var(--po-slabHi) 3px, var(--po-slab) 3px); }
.po-wall > * { display: none; }
.po-floor { padding: 0; background: var(--po-slab); }
.po-floor::before { display: none; }
.po-storey { --wa: #f6e6c8; --wb: #efdab4; --wp: #d9b98a; --fa: #c98d55; --fb: #b87c46; position: relative; isolation: isolate; flex: 1 1 0; display: flex; flex-direction: column; box-sizing: border-box;
  background: linear-gradient(var(--fa) 3px, var(--fb) 3px) 0 calc(100% - 12px) / 100% 45px no-repeat, linear-gradient(rgba(0, 0, 0, .16), transparent 14px), linear-gradient(var(--wp), var(--wp)) 0 calc(100% - 57px) / 100% 54px no-repeat, repeating-linear-gradient(90deg, var(--wa) 0 24px, var(--wb) 24px 48px); }
.po-storey[data-look="1"] { --wa: #d3e6ee; --wb: #c5dce7; --wp: #94b8c8; --fa: #7d8db0; --fb: #6b7a9c; }
.po-storey[data-look="2"] { --wa: #dfe8cf; --wb: #d3dfbf; --wp: #a5ba8a; --fa: #b5794a; --fb: #a3693c; }
:root[data-color-mode="dark"] .po-storey { --wa: #3b3f66; --wb: #363a5e; --wp: #2a2d4c; --fa: #80553c; --fb: #6d4631; }
:root[data-color-mode="dark"] .po-storey[data-look="1"] { --wa: #2f4a5e; --wb: #2a4356; --wp: #213646; --fa: #454f74; --fb: #3a4364; }
:root[data-color-mode="dark"] .po-storey[data-look="2"] { --wa: #4a3b52; --wb: #43354a; --wp: #34293b; --fa: #75503a; --fb: #63422f; }
.po-back { flex: 1 1 auto; min-height: 56px; display: flex; flex-direction: column; align-items: center; justify-content: space-evenly; overflow: hidden; line-height: 0; }
.po-back > * { flex: none; }
/* A second tier hangs from a beam. */
.po-tier { display: block; position: relative; }
.po-tier + .po-tier::before { content: ""; position: absolute; left: -200px; right: -200px; top: -6px; height: 6px; background: linear-gradient(var(--po-slabHi) 3px, var(--po-slab) 3px); }
.po-storey > .po-row { padding: 0 24px; margin: 0; align-items: end; }
.po-storey > .po-aisle, .po-storey > .po-aisle[data-last] { flex: none; height: 12px; min-height: 0; margin: 0; border: 0; box-shadow: none; opacity: 1; background: linear-gradient(var(--po-slabHi) 3px, var(--po-slab) 3px); }
.po-rug { display: none; }
.po-floor { isolation: auto; }
.po-side { z-index: -1; }
/* Tags: small, dark, square. */
.po-room .po-bslot { min-height: 18px; margin-bottom: 4px; }
.po-room .po-bslot > .po-blink.po-bubble { height: 18px; line-height: 18px; padding: 0 6px; width: auto; max-width: 100%; background: var(--po-tagBg) !important; color: var(--po-tagInk); text-shadow: none; font-size: 11.5px; }
.po-room .po-bubble .po-el { color: var(--po-tagDim); opacity: 1; padding-left: 2px; }
.po-bdot { background: #5fe08a; box-shadow: none; }
.po-room .po-desk > .po-nameRow { position: relative; z-index: 2; height: 18px; margin: 4px 0 5px; gap: 6px; padding: 0 6px 0 0; background: var(--po-tagBg); line-height: 18px; font-size: 11.5px; max-width: 100%; overflow: hidden; }
.po-own { flex: none; align-self: stretch; width: 4px; }
.po-room .po-nameRow > .po-name { flex: 0 0 auto; padding: 0; font-size: 11.5px; line-height: 18px; color: var(--po-tagInk) !important; text-shadow: none !important; }
.po-room .po-nameRow > .po-mtag { flex: none; padding: 0; line-height: 0; color: #ffc857 !important; }
.po-room .po-nameRow > .po-cap, .po-room .po-nameRow > .po-cap[data-mark] { flex: 0 1 auto; display: block; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 11px; line-height: 18px; padding: 0; background: none; color: var(--po-tagDim); text-shadow: none; }
.po-room .po-nameRow[data-mark="waiting"] { background: #8a4b00; }
.po-room .po-nameRow[data-mark="waiting"] > .po-cap { color: #fff; }
.po-room .po-nameRow[data-mark="failed"] { background: #a3211b; }
.po-room .po-nameRow[data-mark="failed"] > .po-cap { color: #fff; }
.po-room .po-tag { background: var(--po-tagBg); color: var(--po-tagInk); text-shadow: none; padding: 0 5px; font-size: 11px; line-height: 16px; }
.po-room .po-xmore { background: var(--po-tagBg); color: var(--po-tagInk); box-shadow: none; border: 0; }
/* The lobby: rooms at the same height, through a doorway from each desk row. */
.po-room .po-lobby { padding: 0; gap: 0; border-left: 0; box-shadow: none; background: var(--po-slab); }
.po-lobby > .po-llabel, .po-lglow { display: none; }
.po-lstorey { --fa: #c98d55; --fb: #b87c46; }
.po-lstorey[data-look="0"] { --wa: #f3d9c4; --wb: #eccdb4; --wp: #cf9d7a; }
:root[data-color-mode="dark"] .po-lstorey[data-look="0"] { --wa: #4b3450; --wb: #442f49; --wp: #35243a; }
.po-lstorey::before { content: ""; position: absolute; z-index: 1; left: 0; top: 0; bottom: 96px; width: 9px; background: linear-gradient(90deg, var(--po-slabHi) 3px, var(--po-slab) 3px); border-bottom: 3px solid var(--po-slabHi); }
.po-lstorey > .po-lart, .po-lstorey > .po-sofas { position: relative; margin: 0 0 8px; align-items: center; justify-content: center; }
.po-lstorey .po-seats { padding-top: 0 !important; }
.po-lstorey .po-sitter > .po-tag { top: auto; bottom: 100%; margin: 0 0 3px; }

/* r32: phone width. */
.po-room[data-small] { grid-template-rows: 8px auto 1fr; }
.po-room[data-small] .po-floor > .po-storey { flex: none; }
.po-room[data-small] .po-lstorey > .po-lback { flex: 1 1 auto; }
.po-room[data-small] .po-floor { padding: 0; }
.po-room[data-small] .po-storey { background-size: 100% 41px, auto, 100% 38px, auto; background-position: 0 calc(100% - 12px), 0 0, 0 calc(100% - 53px), 0 0; }
.po-room[data-small] .po-storey > .po-row, .po-room[data-small] .po-storey > .po-row:has(> .po-desk:only-child) { padding: 0 12px; justify-content: center; gap: 0 12px; }
.po-room[data-small] .po-back { flex: none; min-height: 0; padding: 4px 0; }
.po-room[data-small] .po-storey > .po-aisle { height: 12px; min-height: 0; margin: 0; }
.po-room[data-small] .po-side { display: none; }
.po-room[data-small] .po-bslot { min-height: 18px; margin-bottom: 3px; }
.po-room[data-small] .po-desk { min-width: 0; }
.po-screen[data-small] { flex-direction: column; align-items: stretch; justify-content: flex-end; padding: 2px 4px; font-size: 9.5px; line-height: 1.25; }
.po-screen[data-small] > .po-sline { flex: none; }
.po-screen[data-small]:not([data-split]) .po-ell { white-space: normal; overflow-wrap: anywhere; }
.po-screen[data-small][data-split] { justify-content: center; }
.po-room[data-small] .po-lobby { border-top: 0; padding: 0; }
.po-room[data-small] .po-lstorey::before { display: none; }
.po-room[data-small] .po-lback { flex-direction: row; justify-content: space-evenly; }
.po-lrow { display: flex; align-items: flex-end; justify-content: space-evenly; line-height: 0; margin: 14px 0 8px; }
.po-lrow .po-sofas { margin: 0; }

/* r33: about this page, beside the gear. */
.po-infoWrap { position: relative; display: inline-flex; }
.po-info[data-open] { background: var(--surface-control-selected); }
.po-infoPop { position: absolute; z-index: 20; top: calc(100% + 8px); right: -8px; width: 17rem; box-sizing: border-box; padding: var(--space-3); background: var(--surface-elevated); color: var(--text-primary); border: 1px solid var(--border-standard); border-radius: var(--radius-card, 12px); box-shadow: var(--shadow-popover); text-align: left; }
.po-page[data-small] .po-infoPop { right: -150px; }

/* r34: one open floor. */
.po-room, .po-room[data-small] { grid-template-rows: auto 1fr; --po-wa1: #f6e6c8; --po-wa2: #efdab4; --po-wbase: #8a5a36; background:
  repeating-linear-gradient(90deg, var(--po-seam) 0 3px, transparent 3px 144px) 0 0 / 100% 48px,
  repeating-linear-gradient(0deg, var(--po-seam) 0 3px, transparent 3px 24px),
  repeating-linear-gradient(0deg, var(--po-fa) 0 24px, var(--po-fb) 24px 48px); }
:root[data-color-mode="dark"] .po-room { --po-wa1: #3b3f66; --po-wa2: #363a5e; --po-wbase: #1f1a2c; }
.po-room[data-below], .po-room[data-small] { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto 1fr; }
.po-wall { display: flex; align-items: flex-start; box-sizing: border-box; border-bottom: calc(3px * var(--pp) / 2) solid var(--po-wbase); background: repeating-linear-gradient(90deg, var(--po-wa1) 0 24px, var(--po-wa2) 24px 48px); }
.po-wall > * { display: block; flex: none; }
.po-floor, .po-room[data-small] .po-floor { background: none; padding: 12px 0 8px; display: flex; flex-direction: column; gap: 8px; }
/* Daylight, or the moon, from the wall's windows. */
.po-floor::before { display: block; content: ""; position: absolute; inset: 0; z-index: -1; opacity: .9; background: linear-gradient(rgba(40, 18, 5, .3), transparent 14px), linear-gradient(var(--po-sun), transparent 260px); clip-path: none; pointer-events: none; }
.po-floor { isolation: isolate; }
.po-floor > .po-row, .po-room[data-small] .po-floor > .po-row, .po-room[data-small] .po-floor > .po-row:has(> .po-desk:only-child) { padding: 0; margin: 0; gap: 0 var(--po-gap); justify-content: center; align-items: end; }
.po-floor > .po-row > .po-desk { gap: 0; align-items: flex-start; }
.po-room[data-small] .po-row:has(> .po-desk:only-child) { justify-content: start; }
/* One tag: the bar over the monitor. */
.po-room .po-desk > .po-nameRow { margin: 0; height: 18px; box-sizing: border-box; justify-content: flex-start; max-width: none; }
.po-room .po-nameRow > .po-blink.po-bubble { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: row; align-items: center; gap: 5px; width: auto; max-width: none; height: 18px; margin: 0; padding: 0; border: 0 !important; background: none !important; box-shadow: none; color: var(--po-tagDim); text-shadow: none; font-size: 11px; line-height: 18px; }
.po-room .po-nameRow .po-bline { font-weight: 500; }
.po-room .po-nameRow .po-el { margin-left: auto; color: var(--po-tagInk); }
.po-room .po-nameRow > .po-cap, .po-room .po-nameRow > .po-cap[data-mark] { flex: 1 1 auto; text-align: left; }
.po-room .po-nameRow > .po-name { max-width: 50%; }
.po-room[data-small] .po-nameRow { gap: 4px; padding-right: 4px; }
.po-room .po-nameRow .po-bdot { display: none; }
.po-side, .po-room[data-small] .po-side { display: block; left: calc(-12px * var(--s)); top: 0; z-index: -1; }
.po-side[data-side="right"] { left: auto; right: calc(-12px * var(--s)); }
/* A visitor stands in the lane beside the desk; what it says lies on the desk's front. */
.po-visitor, .po-room[data-small] .po-visitor { left: calc(-13px * var(--s)); bottom: 0; max-width: none; }
.po-visitor[data-side="right"] { left: auto; right: calc(-13px * var(--s)); }
.po-visitor > .po-person { position: relative; }
.po-room .po-visitor > .po-say { position: absolute; bottom: calc(1px * var(--s)); left: calc(14px * var(--s)); width: auto; padding: 3px 5px; background: var(--po-tagBg); color: var(--po-tagInk); box-shadow: none; border: 0; }
.po-room .po-visitor > .po-say > :is(span:not(.po-picon), .po-bgo) { display: none; }
.po-room .po-visitor[data-side="right"] > .po-say { left: auto; right: calc(14px * var(--s)); }
.po-room .po-visitor .po-tag { position: absolute; top: 100%; margin-top: 1px; }
.po-desk[data-visit] > .po-nameRow { max-width: none; margin-right: 0; }
.po-desk[data-queue], .po-room[data-small] .po-desk[data-queue] { margin-bottom: 0; }
/* The lobby, on the same floor. */
.po-room .po-lobby { background: none; padding: 0; gap: 0; justify-content: space-evenly; }
.po-room[data-below] .po-lobby, .po-room[data-small] .po-lobby { grid-column: 1; grid-row: 3; padding: 0 0 10px; }
.po-room:not([data-below]) .po-lobby { background: linear-gradient(90deg, rgba(0, 0, 0, .16) 3px, transparent 3px), rgba(255, 220, 170, .1); }
.po-band { display: flex; align-items: flex-end; justify-content: space-evenly; line-height: 0; }
.po-band { position: relative; isolation: isolate; }
.po-band:not([data-band="0"])::before { content: ""; position: absolute; z-index: -1; left: 14%; right: 14%; bottom: calc(-5px * var(--s)); height: calc(17px * var(--s)); --rug: 224, 160, 70; background: rgba(var(--rug), .55); box-shadow: inset 0 0 0 calc(1px * var(--s)) rgba(255, 240, 210, .35), inset 0 0 0 calc(2px * var(--s)) rgba(var(--rug), .5); }
.po-band[data-band="2"]::before { --rug: 88, 150, 90 !important; }
.po-band[data-band="3"]::before { --rug: 200, 85, 61 !important; }
.po-band .po-sofas { flex-direction: row; }
.po-lobby .po-seats { padding-top: 0 !important; }
.po-lobby > .po-spots { margin-top: 0; padding: 0 8px; }
.po-room .po-lobby .po-sitter > .po-tag { top: auto; bottom: 100%; margin: 0 0 2px; }

/* r35: the park, the plates and the closer rows. */
.po-room, .po-room[data-small] { --st: #eceeed; --st2: #e3e7e5; --seam: #d2d8d5; --po-sun: rgba(255, 255, 255, .55); background:
  repeating-linear-gradient(90deg, var(--seam) 0 2px, transparent 2px 72px),
  repeating-linear-gradient(0deg, var(--seam) 0 2px, transparent 2px 72px),
  repeating-conic-gradient(var(--st) 0 25%, var(--st2) 0 50%) 0 0 / 144px 144px; }
:root[data-color-mode="dark"] .po-room { --st: #3d4557; --st2: #394152; --seam: #2f3645; --po-sun: rgba(255, 200, 130, .1); --po-warm: 255, 205, 120; }
.po-room, .po-room[data-below], .po-room[data-small] { grid-template-rows: auto 1fr !important; }
.po-room:not([data-below]) { grid-template-rows: 1fr !important; }
.po-wall { position: absolute; z-index: 0; top: 0; left: 0; right: 0; border-bottom: 0; background: none; overflow: hidden; }
.po-floor { grid-row: 1; grid-column: 1; }
.po-room[data-below] .po-lobby, .po-room[data-small] .po-lobby { grid-row: 2 !important; }
.po-room:not([data-below]) > .po-lobby { grid-row: 1; padding-top: calc(var(--glass) - 23 * var(--ls)) !important; }
.po-floor::before { display: none; }
/* The panes' light on the floor, and the wall's foot in shade. */
.po-light { position: absolute; z-index: -1; left: 0; right: 0; top: var(--glass); height: 210px; pointer-events: none; background: linear-gradient(rgba(40, 60, 80, .18), transparent 9px), repeating-linear-gradient(112deg, rgba(255, 252, 235, .75) 0 62px, transparent 62px 96px); -webkit-mask-image: linear-gradient(#000, transparent); mask-image: linear-gradient(#000, transparent); }
:root[data-color-mode="dark"] .po-light { background: linear-gradient(rgba(0, 0, 0, .3), transparent 9px), repeating-linear-gradient(112deg, rgba(150, 180, 230, .13) 0 62px, transparent 62px 96px); }
/* Each desk's shadow on the floor. */
.po-rug, .po-rug::after { display: block; background: none; box-shadow: none; }
.po-rug::after { display: none; }
.po-rug, :root[data-color-mode="dark"] .po-rug { z-index: -1; left: calc(1px * var(--s)); right: calc(-3px * var(--s)); top: calc(40px * var(--s)); bottom: calc(-2px * var(--s)); background: rgba(30, 45, 60, .2); }
:root[data-color-mode="dark"] .po-rug { background: rgba(0, 0, 0, .34); }
.po-grass { position: absolute; z-index: -2; top: var(--glass); bottom: 0; background-repeat: repeat-y; image-rendering: pixelated; }
.po-floor, .po-room[data-small] .po-floor { gap: 0; padding-bottom: 8px; }
.po-floor > .po-row:not(:has(~ .po-row)) { margin-bottom: 0 !important; }
.po-floor > .po-row, .po-room[data-small] .po-floor > .po-row, .po-room[data-small] .po-floor > .po-row:has(> .po-desk:only-child) { margin-bottom: calc(-9px * var(--s)); }
/* The bar: thread and time. */
.po-room .po-desk > .po-nameRow { padding: 0 6px; }
.po-room .po-nameRow > .po-blink.po-bubble, .po-room .po-nameRow > .po-cap, .po-room .po-nameRow > .po-cap[data-mark] { font-size: 11.5px; color: var(--po-tagInk); }
.po-room .po-nameRow .po-el { color: var(--po-tagDim); }
.po-room[data-small] .po-nameRow { padding: 0 5px; }
/* The name plate, on the desk's front edge. */
.po-room .po-plate { position: absolute; z-index: 2; top: calc(24px * var(--s)); display: flex; align-items: center; gap: 4px; box-sizing: border-box; height: 17px; padding: 0 4px 0 0; overflow: hidden; border: 0; background: #232a3b; color: #fff; font: inherit; line-height: 17px; cursor: pointer; box-shadow: 0 2px 0 rgba(20, 25, 40, .3); }
.po-room .po-plate > .po-name, .po-desk:has(.po-station:hover) .po-plate > .po-name { flex: 0 1 auto; min-width: 0; max-width: none; padding: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: none; box-shadow: none; font-size: 11px; font-weight: 600; line-height: 17px; color: #fff !important; text-shadow: none !important; }
.po-room .po-plate > .po-mtag { flex: none; display: block; padding: 0; line-height: 0; background: none; box-shadow: none; color: #ffc857 !important; }
.po-room .po-plate:hover { background: #35405a; }
.po-room .po-plate:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px; }
.po-room[data-small] .po-plate { height: 15px; gap: 3px; padding-right: 3px; }
.po-room[data-small] .po-plate > .po-name { font-size: 10px; letter-spacing: -.15px; line-height: 15px; }
.po-room .po-plate > .po-own { width: 3px; }
.po-room .po-plate > .po-mtag > * { color: #ffc857 !important; fill: #ffc857 !important; }
/* Trees in the outer lanes; the lamps warm the path in the evening. */
.po-side, .po-room[data-small] .po-side { left: calc(-19px * var(--s)); }
.po-side[data-side="right"], .po-room[data-small] .po-side[data-side="right"] { left: auto; right: calc(-20px * var(--s)); }
:root:not([data-color-mode="dark"]) .po-side[data-kind="lamp"]::before { opacity: .35; }
/* Visitors: */
.po-room[data-small] .po-visitor[data-side="right"] { left: auto; right: calc(-13px * var(--s)); }
/* The note over the head; a line goes back up the lane. */
.po-room .po-visitor > .po-say, .po-room .po-visitor[data-side="right"] > .po-say { left: calc(6px * var(--s)); right: auto; bottom: calc(24px * var(--s)); transform: translateX(-50%); }
.po-room .po-visitor[data-side="right"] > .po-say { left: auto; right: calc(6px * var(--s)); transform: translateX(50%); }
.po-room .po-visitor .po-tag { left: 50%; transform: translateX(-50%); max-width: calc(15px * var(--s)); gap: 3px; font-size: 10.5px; padding: 0 3px; }
.po-room[data-small] .po-visitor .po-tag { max-width: calc(20px * var(--s)); font-size: 10px; }
.po-room .po-visitor .po-tag > .po-picon { display: none; }
.po-room .po-visitor .po-tag b { flex: none; color: #ffc857; }
.po-inline { width: calc(12px * var(--s)); height: calc(24px * var(--s)); }
.po-room .po-inline > .po-qspot { position: absolute; left: 0; bottom: calc(var(--at) * 9px * var(--s)); }
/* The lobby. */
.po-room:not([data-below]) .po-lobby { background: var(--po-lawnEdge, linear-gradient(90deg, #74b85f 3px, #8fce77 3px 12px, #74b85f 12px 15px, transparent 15px)) 0 var(--glass) no-repeat; padding-left: 12px; }
:root[data-color-mode="dark"] .po-room:not([data-below]) .po-lobby { background: linear-gradient(90deg, #234a36 3px, #2c5a41 3px 12px, #234a36 12px 15px, transparent 15px) 0 var(--glass) no-repeat; }
.po-band[data-band]::before { content: ""; position: absolute; z-index: -1; bottom: calc(-5px * var(--s)); left: 5%; right: 5%; height: calc(14px * var(--s)); background: var(--lawn) 0 0 / calc(40px * var(--s)) calc(14px * var(--s)) repeat-x !important; box-shadow: none; image-rendering: pixelated; }
.po-room:not([data-below]):not([data-small]) .po-lobby > .po-spots { row-gap: 8px; }
.po-room .po-lobby > .po-lmore { align-self: center; position: static; }
.po-low { margin-top: auto; padding-bottom: 6px; }
.po-low::before { display: none; }

/* r36: one light, dark frames, stone. The room looks the same in both colour modes. */
.po-room, .po-room[data-small], :root[data-color-mode="dark"] .po-room { --po-tagBg: #1d2030; --po-tagInk: #f6f1e4; --po-tagDim: #b9bdd0; background: #8a857f; }
.po-ground { position: absolute; z-index: 0; inset: 0; overflow: hidden; pointer-events: none; }
.po-ground > canvas { position: absolute; left: 0; image-rendering: pixelated; max-width: none; }
.po-view { position: absolute; left: 0; top: 0; image-rendering: pixelated; max-width: none; }
.po-wall > .po-signs { position: absolute; left: 0; top: 0; max-width: none; }
.po-rug, :root[data-color-mode="dark"] .po-rug { display: none; }
.po-room .po-lobby, .po-room:not([data-below]) .po-lobby, :root[data-color-mode="dark"] .po-room:not([data-below]) .po-lobby { background: none; }
.po-band[data-band]::before { display: none; }
.po-stationWrap[data-lit]::before { opacity: calc(var(--night, 0) * .7); }
.po-side[data-kind="lamp"]::before, :root:not([data-color-mode="dark"]) .po-side[data-kind="lamp"]::before { opacity: calc(var(--night, 0) * .9); }
.po-room .po-plate { background: #1d2030; box-shadow: 0 2px 0 rgba(12, 10, 14, .45); }

.po-room .po-xscreen { display: flex; flex-direction: row; align-items: center; justify-content: center; gap: 3px; padding: 0 2px; border: 0; background: linear-gradient(transparent 0 50%, rgba(95, 210, 255, .07) 50%) 0 0 / 100% 3px, radial-gradient(120% 140% at 50% 40%, #1d5078, #0e2740 75%); color: #d8f1ff; }
.po-room .po-xscreen[data-kind="wait"] { background: #4a3510; }
.po-room .po-xscreen > .po-cursor { flex: none; }

`;
