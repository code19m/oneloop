// @ts-check

/**
 * Redrawing a list in place: rows that stay keep their elements, so focus,
 * a pressed button and loaded images survive.
 */

import { UIMotion } from './motion.js';

/**
 * Make `current` look like `next` and return it. Its elements and their
 * listeners stay, so a row keeps focus and images while its text changes.
 * Inline `on…` attributes are never copied.
 * @param {Element} current @param {Element} next
 */
export function patchInPlace(current, next) {
  for (const attribute of [...current.attributes])
    if (!attribute.name.startsWith('on') && !next.hasAttribute(attribute.name)) current.removeAttribute(attribute.name);
  for (const attribute of next.attributes)
    if (!attribute.name.startsWith('on') && current.getAttribute(attribute.name) !== attribute.value) current.setAttribute(attribute.name, attribute.value);
  const children = [...next.childNodes];
  children.forEach((child, index) => {
    const old = current.childNodes[index];
    if (!old) { current.append(child); return; }
    if (old.nodeType !== child.nodeType || old.nodeName !== child.nodeName) { old.replaceWith(child); return; }
    if (child.nodeType === Node.ELEMENT_NODE) patchInPlace(/** @type {Element} */ (old), /** @type {Element} */ (child));
    else if (old.nodeValue !== child.nodeValue) old.nodeValue = child.nodeValue;
  });
  while (current.childNodes.length > children.length) current.lastChild.remove();
  return current;
}

/**
 * Make `rows` the children of `list`, in order, and remove the rest. Only rows
 * whose place changed move: a row that leaves the document, even briefly,
 * loses its focus and what is scrolled in it, and browsers cancel a click on it.
 * @param {Element} list @param {Node[]} rows
 */
export function placeRows(list, rows) {
  const stay = new Set(rows);
  for (const child of [...list.childNodes]) if (!stay.has(child)) child.remove();
  let cursor = list.firstChild;
  for (const row of rows) {
    if (row === cursor) cursor = cursor.nextSibling;
    else list.insertBefore(row, cursor);
  }
}

/**
 * Fade out copies of rows that left `list`, where they were drawn, in an inert
 * layer `height` tall over the list. `gone` pairs each row with its old
 * rectangle, and `listRect` is where the list was; rows outside `viewport`
 * get no copy.
 * @param {Element} list @param {[Element, DOMRect|undefined][]} gone
 * @param {{listRect:DOMRect,viewport?:DOMRect|null,height:number,className?:string}} options
 */
export function fadeOutRows(list, gone, { listRect, viewport, height, className }) {
  if (UIMotion.reduced()) return;
  const layer = document.createElement('div');
  if (className) layer.className = className;
  layer.inert = true; layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, { position: 'absolute', inset: '0 0 auto', height: height + 'px', pointerEvents: 'none' });
  for (const [row, rect] of gone) {
    if (!rect?.height || viewport && (rect.bottom < viewport.top || rect.top > viewport.bottom)) continue;
    const ghost = UIMotion.ghost(row);
    Object.assign(ghost.style, { position: 'absolute', top: rect.top - listRect.top + 'px', left: rect.left - listRect.left + 'px', width: rect.width + 'px', height: rect.height + 'px', margin: '0' });
    layer.append(ghost);
  }
  if (!layer.children.length) return;
  list.append(layer);
  const animation = UIMotion.animate(layer, [{ opacity: 1 }, { opacity: 0 }], 140);
  if (animation) animation.finished.then(() => layer.remove(), () => layer.remove());
  else layer.remove();
}

/** The rows of a list at one time: the place of each by its key, and where the first starts and the last ends. @typedef {{places:Map<string,DOMRect>,start:number,end:number}} Standing */
/** Rows that only one of two times has, between two rows that both have. @typedef {{above:string|null,below:string|null,keys:string[]}} Run */

/** @param {[string,DOMRect][]} entries @returns {Standing} */
const standing = (entries) => ({ places: new Map(entries), start: entries[0]?.[1].top ?? 0, end: entries.at(-1)?.[1].bottom ?? 0 });
/** Where the row over a run ends. @param {Standing} time @param {Run} run */
const over = ({ places, start }, { above }) => places.get(above ?? '')?.bottom ?? start;
/** Where the row under a run starts. @param {Standing} time @param {Run} run */
const under = ({ places, end }, { below }) => places.get(below ?? '')?.top ?? end;

/** The runs of rows that `time` has and `other` doesn't. @param {Standing} time @param {Standing} other */
function runsOf(time, other) {
  const runs = /** @type {Run[]} */ ([]); let above = /** @type {string|null} */ (null), run = /** @type {Run|null} */ (null);
  for (const key of time.places.keys()) {
    if (other.places.has(key)) { if (run) run.below = key; run = null; above = key; continue; }
    if (!run) runs.push(run = { above, below: null, keys: [] });
    run.keys.push(key);
  }
  return runs;
}

/**
 * Cut off what of a row is past the end of its run, which goes from `y0` to
 * `y1`. The row is from `top` to `bottom`, all of them below the start of the run.
 * @param {number} top @param {number} bottom @param {number} y0 @param {number} y1 @returns {Keyframe[]}
 */
function cutOff(top, bottom, y0, y1) {
  if (bottom <= Math.min(y0, y1) + 1) return [];
  const turns = [top, bottom].map((edge) => (edge - y0) / (y1 - y0)).filter((offset) => offset > 0 && offset < 1).sort((a, b) => a - b);
  return [0, ...turns, 1].map((offset) => ({ offset, clipPath: `inset(0 -24px ${Math.max(0, Math.min(bottom - top, bottom - y0 - (y1 - y0) * offset)).toFixed(1)}px)` }));
}

/**
 * Move the rows of `list` from where they showed to where they are now. Rows
 * that came open under the row above them, copies of those that are gone close
 * up there, and the rows below make room or follow. A move that starts during
 * another goes on from what shows. The rows are in place at once: only their
 * look moves, and only of those within `viewport`.
 * @param {HTMLElement} list @param {{row:HTMLElement,rect:DOMRect}[]} before the rows that were there, in order, and where they showed
 * @param {{keyOf:(row:HTMLElement)=>string|undefined,viewport:DOMRect,leaving:string}} options `keyOf` names the same row both times, and `leaving` is the class of the layer with the copies
 */
export function moveRows(list, before, { keyOf, viewport, leaving }) {
  const rows = new Map(/** @type {HTMLElement[]} */ ([...list.children]).flatMap((row) => { const key = keyOf(row); return key ? [[key, row]] : []; }));
  // Cancel every move, then read every place, then start the moves.
  for (const row of rows.values()) UIMotion.cancel(row);
  if (UIMotion.reduced()) return;
  const left = new Map(before.map(({ row }) => [keyOf(row) ?? '', row])), box = list.getBoundingClientRect();
  const was = standing(before.map(({ row, rect }) => [keyOf(row) ?? '', rect])), now = standing([...rows].map(([key, row]) => [key, row.getBoundingClientRect()]));
  const shows = (/** @type {DOMRect} */ { top, bottom }, by = 0) => bottom + Math.max(0, by) > viewport.top && top + Math.min(0, by) < viewport.bottom;
  const moves = /** @type {[Element,Keyframe[]][]} */ ([]), layer = document.createElement('div');
  for (const [key, row] of rows) {
    const from = was.places.get(key), to = now.places.get(key);
    if (from && to && Math.abs(from.top - to.top) > 1 && (shows(from) || shows(to))) moves.push([row, [{ transform: `translateY(${from.top - to.top}px)` }, { transform: 'none' }]]);
  }
  for (const [time, other] of [[now, was], [was, now]]) for (const run of runsOf(time, other)) {
    // The run moves with the row over it, and is as long as the room between that row and the one under it.
    const start = over(time, run), by = over(other, run) - start, [y0, y1] = [was, now].map((side) => Math.max(0, under(side, run) - over(side, run)));
    for (const key of run.keys) {
      const rect = /** @type {DOMRect} */ (time.places.get(key)), cut = cutOff(rect.top - start, rect.bottom - start, y0, y1), away = { opacity: 0, transform: `translateY(${by}px)` };
      if (!rect.height || !shows(rect, by)) continue;
      if (time === now) { moves.push([/** @type {HTMLElement} */ (rows.get(key)), [{ offset: 0, ...away }, ...cut, { offset: 1, opacity: 1, transform: 'none' }]]); continue; }
      const copy = UIMotion.ghost(/** @type {HTMLElement} */ (left.get(key)));
      Object.assign(copy.style, { position: 'absolute', margin: '0', top: `${rect.top - box.top}px`, left: `${rect.left - box.left}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      layer.append(copy); moves.push([copy, [{ offset: 0, opacity: 1, transform: 'none' }, ...cut, { offset: 1, ...away }]]);
    }
  }
  if (layer.children.length) {
    layer.className = leaving; layer.inert = true; layer.setAttribute('aria-hidden', 'true');
    Object.assign(layer.style, { position: 'absolute', inset: '0 0 auto', height: `${box.height}px`, pointerEvents: 'none' });
    list.append(layer);
  }
  const ends = moves.map(([element, frames]) => UIMotion.animate(element, frames, UIMotion.slow)?.finished);
  if (layer.children.length) Promise.allSettled(ends).then(() => layer.remove());
}
