// Pinned threads: keep threads and channels one click away.
// "Pin thread" leads a thread tab's right-click menu, "Pin channel" is in a
// message's menu, and pins show as chips in the title bar, with the sidebar's
// unread and agent-working marks: channels between Forward and Search,
// threads between Search and the account buttons. A chip's own menu renames,
// colours or unpins it.
//
// That needs a Buzz with `panels.titleBarStartControls` and
// `conversation.registerThreadTabAction`. Without the first, every chip sits
// right of Search; without the second, Pin thread is in a message's menu
// (README.md, "Requirements"). Pins are kept in this Mac's localStorage, per
// community and account.

export const inject = ["conversation", "navigation", "panels", "react", "relay"];

const PINS_KEY = "buzz-pinned-threads.pins";
// A chip's widest, before its name ends in "…" (rem).
const MAX_TAB_REM = 7.75;
// Each side's chips leave Search this much of its half of the bar (rem).
const SEARCH_ROOM_REM = 10;
// The lead pin icon's and the +N button's share of a tray (rem).
const LEAD_REM = 2;
const MORE_REM = 3;
const remPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
const COLORS = [
  ["red", "Red", "var(--red-9)"],
  ["orange", "Orange", "var(--orange-9)"],
  ["yellow", "Yellow", "var(--amber-9)"],
  ["green", "Green", "var(--green-9)"],
  ["teal", "Teal", "var(--cyan-9)"],
  ["blue", "Blue", "var(--blue-9)"],
  ["purple", "Purple", "var(--purple-9)"],
  // The host has no pink scale; this is the Radix pink 9 its others follow.
  ["pink", "Pink", "#d6409f"],
];
const colorValue = (id) => COLORS.find(([key]) => key === id)?.[2];

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;
  const { useState, useEffect, useLayoutEffect, useRef, useSyncExternalStore } = React;

  // ---- Pins: { scope, channelId, rootId, title, name?, color? } -----------
  // A channel pin has `channel: true` and `private?` in place of `rootId`.

  let pins = load();
  const listeners = new Set();
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  function load() {
    try {
      const value = JSON.parse(localStorage.getItem(PINS_KEY) || "[]");
      return Array.isArray(value)
        ? value.filter((pin) => pin && pin.scope && pin.channelId && (pin.rootId || pin.channel))
        : [];
    } catch {
      return [];
    }
  }
  function save(next) {
    pins = next;
    try {
      localStorage.setItem(PINS_KEY, JSON.stringify(next));
    } catch {
      // Without storage the pins last until Buzz quits.
    }
    for (const listener of listeners) listener();
  }
  const same = (pin, scope, rootId) => pin.scope === scope && !pin.channel && pin.rootId === rootId;
  const find = (scope, rootId) => pins.find((pin) => same(pin, scope, rootId));
  const findChannel = (scope, channelId) =>
    pins.find((pin) => pin.scope === scope && pin.channel && pin.channelId === channelId);
  const pinKey = (pin) => (pin.channel ? `channel:${pin.channelId}` : pin.rootId);
  const update = (pin, patch) => save(pins.map((item) => (item === pin ? { ...item, ...patch } : item)));
  const unpin = (pin) => save(pins.filter((item) => item !== pin));
  const pin = (scope, channelId, rootId, title) =>
    find(scope, rootId) || save([...pins, { scope, channelId, rootId, title }]);
  const pinChannel = (scope, channel) =>
    findChannel(scope, channel.id) ||
    save([...pins, { scope, channelId: channel.id, channel: true, private: isPrivate(channel) || undefined, title: channel.name }]);

  const relaySnapshot = () => ctx.relay.snapshot();
  const currentScope = () => relaySnapshot()?.scope;

  // ---- Pin / Unpin in a thread tab's menu ---------------------------------

  const threadTabs = typeof ctx.conversation.registerThreadTabAction === "function";
  if (threadTabs) {
    ctx.conversation.registerThreadTabAction({
      id: "pin",
      label: (thread) => (find(currentScope(), thread.rootId) ? "Unpin thread" : "Pin thread"),
      run(thread) {
        const scope = currentScope();
        if (!scope) return;
        const pinned = find(scope, thread.rootId);
        if (pinned) unpin(pinned);
        else pin(scope, thread.channelId, thread.rootId, thread.label);
      },
    });
  } else {
    // Older Buzz: Pin / Unpin in a message's menu, for the thread it's in. The
    // host reads `matches` when the row renders, so each item only does what
    // its name says, even if a pin changed since.
    const rootOf = (message) => message.threadRootId || message.id;
    const messageAction = (id, title, pinned, run) =>
      ctx.conversation.registerMessageAction({
        id,
        title,
        icon: () => icon(PIN, 16),
        matches: (message) => !!find(currentScope(), rootOf(message)) === pinned,
        component: function PinAction({ message, session, close }) {
          useEffect(() => {
            const scope = currentScope();
            if (scope) run(scope, message, session);
            close();
          }, []);
          return null;
        },
      });
    messageAction("pin", "Pin thread", false, (scope, message, session) =>
      pin(scope, message.channelId, rootOf(message), threadTitle(session, message.channelId, rootOf(message))),
    );
    messageAction("unpin", "Unpin thread", true, (scope, message) => {
      const pinned = find(scope, rootOf(message));
      if (pinned) unpin(pinned);
    });
  }

  // ---- Pin / Unpin channel in a message's menu ------------------------------

  // Buzz has no plugin item in a channel's sidebar menu, so this is the one
  // place to pin a channel. A channel with no messages can't be pinned yet.
  const channelOf = (session, channelId) => {
    try {
      return session.channels.list().channels.find((channel) => channel.id === channelId);
    } catch {
      return undefined;
    }
  };
  const isPrivate = (channel) => !!channel.private || channel.visibility === "private";
  // DMs, Solo chats and system channels aren't channels to pin.
  const pinnable = (channel) => !!channel && !["dm", "solo", "system"].includes(channel.channelType);
  const channelAction = (id, title, pinned, run) =>
    ctx.conversation.registerMessageAction({
      id,
      title,
      icon: () => icon(PIN, 16),
      matches: (message, session) =>
        pinnable(channelOf(session, message.channelId)) && !!findChannel(currentScope(), message.channelId) === pinned,
      component: function PinChannelAction({ message, session, close }) {
        useEffect(() => {
          const scope = currentScope();
          const channel = channelOf(session, message.channelId);
          if (scope && channel) run(scope, channel);
          close();
        }, []);
        return null;
      },
    });
  channelAction("pin-channel", "Pin channel", false, pinChannel);
  channelAction("unpin-channel", "Unpin channel", true, (scope, channel) => {
    const pinned = findChannel(scope, channel.id);
    if (pinned) unpin(pinned);
  });

  // The thread tab's own title: the root's text, else "Thread · channel".
  function threadTitle(session, channelId, rootId) {
    try {
      const root = session.channels.window(channelId).rows.find((row) => row.id === rootId);
      const text = root?.content
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[*_`~>#]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80);
      if (text) return text;
      const name = session.channels.list().channels.find((channel) => channel.id === channelId)?.name;
      return name ? `Thread · ${name}` : "Thread";
    } catch {
      return "Thread";
    }
  }

  // ---- Opening a pinned thread --------------------------------------------

  function open(pin) {
    const { viewer } = relaySnapshot() ?? {};
    if (!viewer || !pin.scope.endsWith(`:${viewer}`)) return;
    void ctx.navigation.open({
      version: 1,
      kind: "conversation",
      scope: { viewer, communityOrigin: pin.scope.slice(0, -(viewer.length + 1)) },
      channelId: pin.channelId,
      ...(pin.channel ? {} : { messageId: pin.rootId, threadRootId: pin.rootId }),
    });
  }

  // ---- Marks: unread and agent working, as the sidebar shows them ---------

  function useSession() {
    return useSyncExternalStore(ctx.relay.subscribe, () => {
      const snapshot = relaySnapshot();
      return snapshot?.status === "ready" ? snapshot.session : undefined;
    });
  }

  // "unread" | "attention" | "", from the thread's or channel's read state.
  const unreadTarget = (pin) =>
    pin.channel
      ? { kind: "channel", channelId: pin.channelId }
      : { kind: "thread", channelId: pin.channelId, rootId: pin.rootId };
  function readUnread(session, pin) {
    try {
      const snapshot = session?.unread?.snapshot(unreadTarget(pin));
      if (snapshot?.attentionCount) return "attention";
      return snapshot?.observedCount ? "unread" : "";
    } catch {
      return "";
    }
  }
  function useUnread(session, pin) {
    return useSyncExternalStore(
      (listener) => session?.unread?.subscribe(unreadTarget(pin), listener) ?? (() => {}),
      () => readUnread(session, pin),
    );
  }
  // True while any of `list` is unread.
  function useAnyUnread(session, list) {
    return useSyncExternalStore(
      (listener) => {
        const stops = list.map((pin) => session?.unread?.subscribe(unreadTarget(pin), listener));
        return () => stops.forEach((stop) => stop?.());
      },
      () => list.some((pin) => readUnread(session, pin)),
    );
  }

  function useWorking(session, pin) {
    const read = () => {
      const snapshot = session?.agentActivity?.snapshot();
      if (!snapshot) return false;
      // A channel pin counts an agent working anywhere in the channel.
      const here = (row) => row.channelId === pin.channelId && (pin.channel || row.threadRootId === pin.rootId);
      return (
        (snapshot.local ?? []).some(
          (row) => (pin.channel || row.thread) && here(row) && (row.state === "working" || row.state === "waiting"),
        ) ||
        (snapshot.status === "listening" &&
          (snapshot.turns.some((turn) => here(turn) && turn.state === "working") || snapshot.typing.some(here)))
      );
    };
    return useSyncExternalStore((listener) => session?.agentActivity?.subscribe(listener) ?? (() => {}), read);
  }

  // ---- The trays ------------------------------------------------------------

  // A side's chips, led by a pin icon: "channels" sits between Forward and
  // Search, "threads" between Search and the account buttons, and "all" holds
  // both on a Buzz with only the right-hand slot.
  const SIDES = {
    channels: { filter: (pin) => !!pin.channel, label: "Pinned channels", start: true },
    threads: { filter: (pin) => !pin.channel, label: "Pinned threads" },
    all: { filter: () => true, label: "Pinned" },
  };

  function PinTray({ side }) {
    const { filter, label, start } = SIDES[side];
    const all = useSyncExternalStore(subscribe, () => pins);
    const session = useSession();
    const focus = useFocus();
    const scope = relaySnapshot()?.scope;
    const shown = all.filter((pin) => pin.scope === scope && filter(pin));
    const tray = useRef(null);
    // Each chip's last drawn width, so a hidden one still counts its own size.
    const widths = useRef(new Map());
    const [, remeasured] = useState(0);
    const [room, setRoom] = useState(0);
    const [menu, setMenu] = useState(); // { pin, x, y } | { more: true, x, y }
    const [renaming, setRenaming] = useState();

    // Agent activity only streams while something asks for it.
    useEffect(() => (shown.length ? session?.agentActivity?.activate?.() : undefined), [session, shown.length > 0]);
    // The bar sizes the tray to its chips, so its room is what this side of
    // the bar has left: half the window, less Search's share and the controls
    // between the tray and the window's edge.
    useLayoutEffect(() => {
      const element = tray.current;
      if (!element) return;
      const measure = () => {
        const box = element.getBoundingClientRect();
        const edge = start ? box.left : window.innerWidth - box.right;
        setRoom(Math.max(0, window.innerWidth / 2 - SEARCH_ROOM_REM * remPx() - edge));
      };
      const observer = new ResizeObserver(measure);
      if (element.parentElement) observer.observe(element.parentElement);
      window.addEventListener("resize", measure);
      measure();
      return () => {
        observer.disconnect();
        window.removeEventListener("resize", measure);
      };
    }, [start, shown.length > 0]);
    // A rename, an unread title or a new pin changes a chip's width.
    useLayoutEffect(() => {
      let changed = false;
      for (const chip of tray.current?.querySelectorAll("[data-pt-key]") ?? []) {
        const width = chip.getBoundingClientRect().width;
        if (Math.abs((widths.current.get(chip.dataset.ptKey) ?? -1) - width) > 0.5) {
          widths.current.set(chip.dataset.ptKey, width);
          changed = true;
        }
      }
      if (changed) remeasured((count) => count + 1);
    });

    if (!shown.length) return null;
    const rem = remPx();
    const gap = parseFloat(getComputedStyle(tray.current ?? document.documentElement).columnGap) || 0;
    const width = (pin) => widths.current.get(pinKey(pin)) ?? MAX_TAB_REM * rem;
    // Chips in order while they fit, after the lead icon; room for +N comes
    // out of the last chip's space.
    const fit = (space) => {
      let used = 0;
      let count = 0;
      for (const pin of shown) {
        used += width(pin) + gap;
        if (used > space) break;
        count += 1;
      }
      return count;
    };
    const chips = room - LEAD_REM * rem;
    const visible = fit(chips) === shown.length ? shown : shown.slice(0, fit(chips - MORE_REM * rem - gap));
    const hidden = shown.slice(visible.length);
    const at = (event) => {
      const box = event.currentTarget.getBoundingClientRect();
      return event.type === "contextmenu" && event.clientX
        ? { x: event.clientX, y: event.clientY }
        : { x: box.left, y: box.bottom + 4 };
    };

    return h(
      "nav",
      { ref: tray, className: "pt-tray", "aria-label": label },
      h("style", null, CSS),
      h("span", { className: "pt-lead" }, icon(PIN, 12)),
      visible.map((pin) =>
        renaming === pin
          ? h(Rename, { key: pinKey(pin), pin, done: () => setRenaming(undefined) })
          : h(PinnedTab, {
              key: pinKey(pin),
              pin,
              session,
              current: isCurrent(focus, pin),
              onOpen: () => open(pin),
              onMenu: (event) => {
                event.preventDefault();
                setMenu({ pin, ...at(event) });
              },
            }),
      ),
      hidden.length > 0 &&
        h(MoreButton, {
          hidden,
          session,
          label,
          expanded: !!menu?.more,
          onClick: (event) => setMenu({ more: true, ...at(event) }),
        }),
      menu?.pin &&
        h(TabMenu, {
          ...menu,
          close: () => setMenu(undefined),
          rename: () => setRenaming(menu.pin),
        }),
      menu?.more &&
        h(
          Menu,
          { x: menu.x, y: menu.y, label: `More ${label.toLowerCase()}`, close: () => setMenu(undefined) },
          hidden.map((pin) =>
            h(
              MenuItem,
              {
                key: pinKey(pin),
                onClick: () => {
                  setMenu(undefined);
                  open(pin);
                },
              },
              h(PinLabel, { pin, session }),
            ),
          ),
        ),
    );
  }

  // +N, with a dot while any pin behind it is unread.
  function MoreButton({ hidden, session, label, expanded, onClick }) {
    const unread = useAnyUnread(session, hidden);
    return h(
      "button",
      {
        type: "button",
        className: "pt-more",
        "data-pt-key": "more",
        "aria-haspopup": "menu",
        "aria-expanded": expanded,
        "aria-label": `${hidden.length} more ${label.toLowerCase()}${unread ? ", some unread" : ""}`,
        onClick,
      },
      `+${hidden.length}`,
      unread && h("span", { className: "pt-dot" }),
      icon(CHEVRON, 12),
    );
  }

  // The conversation on screen, for the chip that is "you're here". Hosts
  // without the optional service mark no chip.
  function useFocus() {
    const focus = ctx.reflect?.get?.("conversationFocus");
    return useSyncExternalStore(
      (listener) => focus?.subscribe?.(listener) ?? (() => {}),
      () => focus?.snapshot?.(),
    );
  }
  const isCurrent = (focus, pin) =>
    !!focus?.scope &&
    `${focus.scope.communityOrigin}:${focus.scope.viewer}` === pin.scope &&
    focus.channelId === pin.channelId &&
    (pin.channel ? !focus.threadId : focus.threadId === pin.rootId);

  function PinnedTab({ pin, session, current, onOpen, onMenu }) {
    return h(
      "button",
      {
        type: "button",
        className: "pt-tab",
        "data-pt-key": pinKey(pin),
        "aria-current": current ? "page" : undefined,
        title: pin.name || pin.title,
        onClick: onOpen,
        onContextMenu: onMenu,
        onKeyDown: (event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) onMenu(event);
        },
      },
      h(PinLabel, { pin, session }),
    );
  }

  // Icon in the pin's colour (# or a lock for a channel), title (bold while
  // unread), then the marks.
  function PinLabel({ pin, session }) {
    const unread = useUnread(session, pin);
    const working = useWorking(session, pin);
    const color = colorValue(pin.color);
    return h(
      React.Fragment,
      null,
      icon(pin.channel ? (pin.private ? LOCK : HASH) : THREAD, 14, { style: color ? { color } : undefined }),
      h("span", { className: "pt-label", "data-unread": unread ? "" : undefined }, pin.name || pin.title),
      unread &&
        h("span", {
          className: "pt-dot",
          role: "img",
          "aria-label": unread === "attention" ? "Mentions or replies" : "Unread",
        }),
      working &&
        h(
          "span",
          { className: "pt-working", role: "img", "aria-label": "Agent working" },
          h("span", null),
          h("span", null),
          h("span", null),
        ),
    );
  }

  function Rename({ pin, done }) {
    const input = useRef(null);
    const finished = useRef(false);
    useEffect(() => {
      input.current?.focus();
      input.current?.select();
    }, []);
    const finish = (value) => {
      if (finished.current) return;
      finished.current = true;
      // A blank name restores the thread's or channel's own title.
      if (value !== undefined) update(pin, { name: value.trim() || undefined });
      done();
    };
    return h("input", {
      ref: input,
      className: "pt-rename",
      "aria-label": "Pinned tab name",
      defaultValue: pin.name || pin.title,
      onKeyDown: (event) => {
        if (event.key === "Enter") finish(event.currentTarget.value);
        if (event.key === "Escape") finish();
      },
      onBlur: (event) => finish(event.currentTarget.value),
    });
  }

  function TabMenu({ pin, x, y, close, rename }) {
    const [colors, setColors] = useState(false);
    return h(
      Menu,
      { x, y, label: `Actions for ${pin.name || pin.title}`, close },
      h(MenuItem, { onClick: () => (close(), rename()) }, "Rename"),
      h(
        MenuItem,
        { "aria-haspopup": "menu", "aria-expanded": colors, onClick: () => setColors(!colors) },
        h("span", { className: "pt-grow" }, "Color"),
        icon(CHEVRON_RIGHT, 14),
      ),
      colors &&
        h(
          "div",
          { className: "pt-swatches", role: "group", "aria-label": "Color" },
          [["", "None"], ...COLORS].map(([id, label, value]) =>
            h(
              MenuItem,
              {
                key: id || "none",
                role: "menuitemradio",
                "aria-checked": (pin.color || "") === id,
                onClick: () => (close(), update(pin, { color: id || undefined })),
              },
              h("span", { className: "pt-swatch", "data-none": id ? undefined : "", style: value ? { background: value } : undefined }),
              h("span", { className: "pt-grow" }, label),
              (pin.color || "") === id && icon(CHECK, 14),
            ),
          ),
        ),
      h(MenuItem, { onClick: () => (close(), unpin(pin)) }, pin.channel ? "Unpin channel" : "Unpin thread"),
    );
  }

  // A small popup menu: Escape or a click outside closes it, arrows move, and
  // focus goes back to what opened it.
  function Menu({ x, y, label, close, children }) {
    const ref = useRef(null);
    useEffect(() => {
      const trigger = document.activeElement;
      const first = ref.current?.querySelector('[role^="menuitem"]');
      first?.focus();
      const outside = (event) => ref.current && !ref.current.contains(event.target) && close();
      document.addEventListener("pointerdown", outside, true);
      return () => {
        document.removeEventListener("pointerdown", outside, true);
        if (trigger?.isConnected && (!document.activeElement || document.activeElement === document.body || ref.current?.contains(document.activeElement))) trigger.focus();
      };
    }, []);
    return h(
      "div",
      {
        ref,
        role: "menu",
        "aria-label": label,
        className: "pt-menu",
        style: { left: Math.min(x, window.innerWidth - 240), top: y },
        onKeyDown: (event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            close();
            return;
          }
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const items = [...ref.current.querySelectorAll('[role^="menuitem"]')];
          const next = items.indexOf(document.activeElement) + (event.key === "ArrowDown" ? 1 : -1);
          items[(next + items.length) % items.length]?.focus();
        },
      },
      children,
    );
  }

  function MenuItem({ children, ...props }) {
    return h("button", { type: "button", role: "menuitem", tabIndex: -1, className: "pt-item", ...props }, children);
  }

  // Tabler outline paths, the icon set Buzz itself uses.
  function icon(paths, size, props) {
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
        className: "pt-icon",
        ...props,
      },
      ...paths.map((d) => h("path", { key: d, d })),
    );
  }

  // Channels go left of Search where Buzz has that slot; otherwise every
  // chip goes right of it.
  const split = ctx.panels.titleBarStartControls === true;
  ctx.panels.register({
    id: "pinned-threads",
    title: "Pinned threads",
    matches: () => false,
    ...(split
      ? { titleBarStart: () => h(PinTray, { side: "channels" }), toolbar: () => h(PinTray, { side: "threads" }) }
      : { toolbar: () => h(PinTray, { side: "all" }) }),
    component: () => null,
  });
}

// message-reply, hash, lock, chevron-down, chevron-right, check, pin
const THREAD = [
  "M18 4a3 3 0 0 1 3 3v8a3 3 0 0 1 -3 3h-5l-5 3v-3h-2a3 3 0 0 1 -3 -3v-8a3 3 0 0 1 3 -3h12z",
  "M11 8l-3 3l3 3",
  "M16 11h-8",
];
const HASH = ["M5 9l14 0", "M5 15l14 0", "M11 4l-4 16", "M17 4l-4 16"];
const LOCK = [
  "M5 13a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-6z",
  "M11 16a1 1 0 1 0 2 0a1 1 0 0 0 -2 0",
  "M8 11v-4a4 4 0 1 1 8 0v4",
];
const CHEVRON = ["M6 9l6 6l6 -6"];
const CHEVRON_RIGHT = ["M9 6l6 6l-6 6"];
const CHECK = ["M5 12l5 5l10 -10"];
const PIN = ["M15 4.5l-4 4l-4 1.5l-1.5 1.5l7 7l1.5 -1.5l1.5 -4l4 -4", "M9 15l-4.5 4.5", "M14.5 4l5.5 5.5"];

const CSS = `
/* One tray per side, as wide as its chips: a pin leads it, and a chip stays
   bare until pointed at. The tray counts how many chips fit its side. */
.pt-tray { display: inline-flex; flex: none; align-items: center; gap: 0.125rem; height: 1.75rem; padding: 0.125rem; padding-inline-start: 0; border-radius: var(--radius-pill); background: var(--surface-panel); white-space: nowrap; }
.pt-lead { display: inline-flex; flex: none; margin-inline: 0.5rem 0.375rem; color: var(--text-subtle); }
.pt-tab, .pt-more { display: inline-flex; flex: none; align-items: center; gap: 0.375rem; height: 1.5rem; padding: 0 var(--space-2); border: 0; border-radius: var(--radius-pill); background: transparent; color: var(--text-subtle); font: inherit; font-size: var(--text-body-sm); cursor: pointer; }
.pt-tab { max-width: ${MAX_TAB_REM}rem; }
.pt-more { gap: var(--space-1); }
.pt-tab:hover, .pt-more:hover { background: var(--affordance-subtle-hover); color: var(--text-standard); }
.pt-tab[aria-current], .pt-more[aria-expanded="true"] { background: var(--affordance-subtle-pressed); color: var(--text-standard); }
.pt-tab[aria-current] .pt-label { font-weight: var(--type-weight-semibold); }
.pt-tab:focus-visible, .pt-more:focus-visible, .pt-item:focus-visible, .pt-rename:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 1px; }
.pt-icon { flex: none; }
.pt-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pt-label[data-unread] { color: var(--text-navigation-unread); font-weight: var(--type-weight-semibold); }
.pt-dot { flex: none; width: 5px; height: 5px; border-radius: 50%; background: var(--text-navigation-unread); }
.pt-working { flex: none; display: inline-flex; align-items: center; gap: 2px; color: var(--text-subtle); }
.pt-working > span { width: 3px; height: 3px; border-radius: 50%; background: currentColor; animation: pt-pulse 1.2s ease-in-out infinite; }
.pt-working > span:nth-child(2) { animation-delay: 0.2s; }
.pt-working > span:nth-child(3) { animation-delay: 0.4s; }
@keyframes pt-pulse { 0%, 80%, 100% { opacity: 0.3; } 40% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .pt-working > span { animation: none; opacity: 0.7; } }
.pt-rename { flex: none; width: ${MAX_TAB_REM}rem; height: 1.5rem; padding: 0 var(--space-2); border: 1px solid var(--border-focus); border-radius: var(--radius-pill); background: var(--surface-popover); color: var(--text-standard); font: inherit; font-size: var(--text-body-sm); }
.pt-menu { position: fixed; z-index: 50; display: flex; flex-direction: column; min-width: 11.5rem; padding: 0.375rem; border: 1px solid var(--border-standard); border-radius: var(--space-3); background: var(--surface-popover); box-shadow: var(--shadow-sm); }
.pt-item { display: flex; align-items: center; gap: var(--space-2); width: 100%; min-height: 2.25rem; padding: 0 var(--space-2); border: 0; border-radius: var(--space-2); background: transparent; color: var(--text-standard); font: inherit; font-size: var(--text-body-sm); text-align: start; cursor: pointer; }
.pt-item:hover, .pt-item:focus-visible { background: var(--affordance-subtle-hover); }
.pt-grow, .pt-item .pt-label { flex: 1; }
.pt-swatches { display: flex; flex-direction: column; margin-inline-start: var(--space-3); }
.pt-swatch { flex: none; width: 10px; height: 10px; border-radius: 50%; }
.pt-swatch[data-none] { border: 1px solid var(--text-subtle); }
`;
