// The left rail: one icon per screen and tool, each with a short word under it
// (the current screen's name is also in the top bar). Press and hold an icon to rearrange, like a phone's
// home screen: the icons wiggle, drag one to move it, tap outside or Done to finish.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { moveItem } from '../lib/railOrder.ts';

export type RailEntry = {
  id: string;
  label: string;
  /** The word under the icon when the label is too long for the rail (default: label). */
  short?: string;
  icon: ComponentChildren;
  /** A link (views, Settings) when set; otherwise a button calling onTap. */
  href?: string;
  onTap?: () => void;
  /** Highlighted: the screen showing, or the panel that is open. */
  current?: boolean;
  pressed?: boolean;
  cls?: string;
  /** What to show outside edit mode instead of the plain icon (the WOPR talk button). */
  live?: ComponentChildren;
  /** False when holding the icon already means something (WOPR: hold to talk). */
  holdToEdit?: boolean;
  /** Hidden at speed (theme, logs, test panel, settings). */
  parkOnly?: boolean;
};

/** A dock folder: one tile that opens a pop-up of the screens in it (Jeff 2027-01-02: fewer dock icons). */
export type RailFolder = { id: string; label: string; icon: ComponentChildren; ids: string[] };

/**
 * The dock's tiles with folders folded in: each folder takes the place of its first member in the driver's
 * order, members move into it, and a folder with one member is just that member. Pure.
 */
export function foldEntries(all: RailEntry[], folders: RailFolder[]): (RailEntry | { folder: RailFolder; members: RailEntry[] })[] {
  const owner = new Map<string, RailFolder>();
  for (const f of folders) for (const id of f.ids) if (!owner.has(id)) owner.set(id, f);
  const members = new Map<string, RailEntry[]>();
  for (const e of all) { const f = owner.get(e.id); if (f) members.set(f.id, [...(members.get(f.id) ?? []), e]); }
  const out: (RailEntry | { folder: RailFolder; members: RailEntry[] })[] = [];
  const placed = new Set<string>();
  for (const e of all) {
    const f = owner.get(e.id);
    if (!f) { out.push(e); continue; }
    const m = members.get(f.id)!;
    if (m.length === 1) { out.push(e); continue; }
    if (placed.has(f.id)) continue;
    placed.add(f.id);
    out.push({ folder: f, members: m });
  }
  return out;
}

const HOLD_MS = 500;
/** Further than this before the hold fires and it's a scroll or a slide, not a hold. */
const SLOP_PX = 10;
const EDGE_PX = 36;

type Gesture = { id: string; pid: number; x: number; y: number; timer: number; dragging: boolean };

export function Rail({ entries: all, editing, onEdit, onReorder, locked, parkLocked, onParkLocked, horizontal, maxTiles, folders }: {
  entries: RailEntry[];
  /** Dock only, outside rearranging: these screens sit in folder tiles with a pop-up (rearranging shows them all). */
  folders?: RailFolder[];
  /** The GlassDash dock: one row of app tiles along the bottom instead of the left column. */
  horizontal?: boolean;
  /** Dock only: this many tiles, then an "All apps" grid holding the rest (arranging shows them all). */
  maxTiles?: number;
  /** At speed: no rearranging. */
  locked?: boolean;
  /** Driving, passenger mode off: a parked-only tool asks "Are you the passenger?" first (onParkLocked), then opens. */
  parkLocked?: boolean;
  onParkLocked?: (then: () => void) => void;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onReorder: (order: string[]) => void;
}) {
  const [more, setMore] = useState(false);
  const [openFolder, setOpenFolder] = useState<string | null>(null);
  // A tap anywhere outside an open folder closes it.
  useEffect(() => {
    if (!openFolder) return;
    const off = (e: PointerEvent) => { if (!(e.target as Element | null)?.closest?.(`[data-id="${openFolder}"]`)) setOpenFolder(null); };
    document.addEventListener('pointerdown', off, true);
    return () => document.removeEventListener('pointerdown', off, true);
  }, [openFolder]);
  useEffect(() => { if (editing) setOpenFolder(null); }, [editing]);
  const cut = !editing && horizontal && maxTiles && all.length > maxTiles + 1;
  const pinned = all.filter((e) => e.id === '@driver');
  const rest = all.filter((e) => e.id !== '@driver');
  const entries = cut ? [...rest.slice(0, maxTiles), ...pinned] : all;
  const extra = cut ? rest.slice(maxTiles) : [];

  const nav = useRef<HTMLElement>(null);
  const g = useRef<Gesture | null>(null);
  const swallowClick = useRef(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const ids = entries.map((e) => e.id);
  const idsRef = useRef(ids);
  idsRef.current = ids;

  const end = () => {
    const st = g.current;
    if (!st) return;
    clearTimeout(st.timer);
    if (st.dragging) { try { nav.current?.releasePointerCapture(st.pid); } catch { /* already released */ } }
    g.current = null;
    setDragId(null);
  };

  const startDrag = (st: Gesture) => {
    st.dragging = true;
    setDragId(st.id);
    try { nav.current?.setPointerCapture(st.pid); } catch { /* pointer already gone */ }
  };

  const down = (e: PointerEvent, entry: RailEntry) => {
    if (e.button !== 0 || g.current) return;
    const st: Gesture = { id: entry.id, pid: e.pointerId, x: e.clientX, y: e.clientY, timer: 0, dragging: false };
    g.current = st;
    if (editing) { startDrag(st); return; }
    if (entry.holdToEdit === false || locked) { g.current = null; return; }
    st.timer = window.setTimeout(() => {
      if (g.current !== st) return;
      swallowClick.current = true; // the release after a hold is not a tap
      onEdit(true);
      startDrag(st);
      try { navigator.vibrate?.(20); } catch { /* not on this device */ }
    }, HOLD_MS);
  };

  const move = (e: PointerEvent) => {
    const st = g.current;
    if (!st || e.pointerId !== st.pid) return;
    if (!st.dragging) {
      if (Math.hypot(e.clientX - st.x, e.clientY - st.y) > SLOP_PX) { clearTimeout(st.timer); g.current = null; }
      return;
    }
    const el = nav.current;
    if (!el) return;
    const row = getComputedStyle(el).flexDirection === 'row';
    const p = row ? e.clientX : e.clientY;
    // Scroll the rail when dragging to its end (it scrolls when the icons don't all fit).
    const r = el.getBoundingClientRect();
    const lo = row ? r.left : r.top, hi = row ? r.right : r.bottom;
    if (p < lo + EDGE_PX) row ? el.scrollBy(-8, 0) : el.scrollBy(0, -8);
    else if (p > hi - EDGE_PX) row ? el.scrollBy(8, 0) : el.scrollBy(0, 8);
    // Drop target: the slot whose middle is nearest the finger.
    const slots = Array.from(el.querySelectorAll<HTMLElement>(':scope > .slot'));
    let best = -1, bestD = Infinity;
    slots.forEach((s, i) => {
      const b = s.getBoundingClientRect();
      const d = Math.abs(p - (row ? b.left + b.width / 2 : b.top + b.height / 2));
      if (d < bestD) { bestD = d; best = i; }
    });
    const order = idsRef.current;
    const from = order.indexOf(st.id);
    if (best >= 0 && from >= 0 && best !== from) onReorder(moveItem(order, from, best));
  };

  // While dragging, a finger move must not scroll the rail or the page.
  useEffect(() => {
    const el = nav.current;
    if (!el) return;
    const f = (e: TouchEvent) => { if (g.current?.dragging) e.preventDefault(); };
    el.addEventListener('touchmove', f, { passive: false });
    return () => el.removeEventListener('touchmove', f);
  }, []);

  // Edit mode ends with a tap anywhere outside the rail (that tap does nothing else) or Escape.
  useEffect(() => { if (locked && editing) onEdit(false); }, [locked]);

  useEffect(() => {
    if (!editing) return;
    const outside = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || nav.current?.contains(t) || t.closest?.('.rail-edit')) return;
      onEdit(false);
      const eat = (c: Event) => { c.preventDefault(); c.stopPropagation(); };
      document.addEventListener('click', eat, { capture: true, once: true });
      setTimeout(() => document.removeEventListener('click', eat, { capture: true }), 600);
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onEdit(false); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', key); };
  }, [editing]);

  // Keyboard: in edit mode the arrow keys move the focused icon.
  const keyMove = (e: KeyboardEvent, id: string) => {
    if (!editing) return;
    const d = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0;
    if (e.key === 'Enter') { e.preventDefault(); onEdit(false); return; }
    if (!d) return;
    e.preventDefault();
    const i = ids.indexOf(id);
    onReorder(moveItem(ids, i, i + d));
  };

  return (
    <nav ref={nav} class={`rail ${horizontal ? 'dockrail' : ''} ${editing ? 'editing' : ''}`} aria-label={editing ? 'Views: drag to rearrange' : 'Views'}
      onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={() => { if (g.current?.dragging) end(); }}
      onContextMenu={(e) => e.preventDefault()}
      onClickCapture={(e) => { if (editing || swallowClick.current) { e.preventDefault(); e.stopPropagation(); swallowClick.current = false; } }}>
      {(horizontal && folders && !editing ? foldEntries(entries, folders) : entries).map((x) => {
        if ('folder' in x) {
          const { folder: f, members } = x;
          const on = members.some((m) => m.current);
          const open = openFolder === f.id;
          return (
            <div key={f.id} class={`slot folder ${on ? 'on' : ''}`} data-id={f.id}>
              <button type="button" aria-label={`${f.label}: ${members.map((m) => m.short ?? m.label).join(', ')}`} aria-haspopup="menu" aria-expanded={open}
                onClick={() => setOpenFolder(open ? null : f.id)}>{f.icon}<span class="rl" aria-hidden="true">{f.label}</span></button>
              {open && (
                <div class="allapps-pop folder-pop" role="menu" aria-label={f.label} onClick={() => setOpenFolder(null)}>
                  {members.map((m) => {
                    const go = () => { if (m.href && !m.href.startsWith('#')) window.location.href = m.href; else m.onTap?.(); };
                    return (
                      <div class={`slot ${m.current ? 'on' : ''} ${m.parkOnly ? 'park-only' : ''}`} data-id={m.id}>
                        <button type="button" role="menuitem" aria-label={m.label} onClick={() => { if (m.parkOnly && parkLocked && onParkLocked) onParkLocked(go); else go(); }}>{m.icon}</button>
                        <span class="allapps-lbl">{m.short ?? m.label}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        }
        const common = {
          'aria-label': x.label, title: editing ? `${x.label}: drag to move` : x.label,
          class: `${x.cls ?? ''}`, 'aria-current': x.current && x.href ? 'page' as const : undefined,
          onKeyDown: (e: KeyboardEvent) => keyMove(e, x.id),
        };
        return (
          <div key={x.id} class={`slot ${dragId === x.id ? 'lift' : ''} ${x.current ? 'on' : ''} ${x.parkOnly ? 'park-only' : ''}`} data-id={x.id}
            onPointerDown={(e) => down(e, x)}>
            {!editing && x.live ? x.live
              : x.href ? <a href={x.href} draggable={false} {...common} onClick={(e) => {
                  const open = () => { if (x.href!.startsWith('#')) x.onTap?.(); else window.location.href = x.href!; };
                  if (x.parkOnly && parkLocked && onParkLocked) { e.preventDefault(); onParkLocked(open); }
                  else if (x.href!.startsWith('#')) { e.preventDefault(); x.onTap?.(); }
                }}>{x.icon}<span class="rl" aria-hidden="true">{x.short ?? x.label}</span></a>
              : <button type="button" {...common} aria-pressed={x.pressed} onClick={() => { if (x.parkOnly && parkLocked && onParkLocked) onParkLocked(() => x.onTap?.()); else x.onTap?.(); }}>{x.icon}<span class="rl" aria-hidden="true">{x.short ?? x.label}</span></button>}
          </div>
        );
      })}
      {extra.length > 0 && (
        <div class="slot allapps" data-id="@all">
          <button type="button" aria-label="All apps" aria-expanded={more} onClick={() => setMore(!more)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h3v3H5zM10.5 5h3v3h-3zM16 5h3v3h-3zM5 10.5h3v3H5zM10.5 10.5h3v3h-3zM16 10.5h3v3h-3zM5 16h3v3H5zM10.5 16h3v3h-3zM16 16h3v3h-3z" /></svg>
          </button>
          {more && (
            <div class="allapps-pop" role="menu" aria-label="All apps" onClick={() => setMore(false)}>
              {extra.map((x) => {
                const open = () => { if (x.href && !x.href.startsWith('#')) window.location.href = x.href; else x.onTap?.(); };
                return (
                  <div class={`slot ${x.current ? 'on' : ''} ${x.parkOnly ? 'park-only' : ''}`} data-id={x.id}>
                    {x.live ?? <button type="button" role="menuitem" aria-label={x.label} onClick={() => { if (x.parkOnly && parkLocked && onParkLocked) onParkLocked(open); else open(); }}>{x.icon}</button>}
                    <span class="allapps-lbl">{x.short ?? x.label}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </nav>
  );
}
