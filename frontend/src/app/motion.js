// @ts-check

/** Shared, interruptible presentation effects. Data changes never wait for motion. */

const quick = 140, normal = 180, ease = 'cubic-bezier(.2,.8,.2,1)';
/** @type {WeakMap<Element,Animation>} */
const running = new WeakMap();
/** @type {WeakMap<Element,{open:boolean}>} */
const disclosures = new WeakMap();
/** @type {Set<HTMLElement>} */
const exits = new Set();
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const can = (/** @type {any} */ el) => !!el?.animate && !reduced();
const cancel = (/** @type {Element} */ el) => running.get(el)?.cancel();
/** @param {any} el @param {Keyframe[]} frames */
function animate(el, frames, duration = normal) {
  cancel(el);
  if (!el?.isConnected || el.ownerDocument !== document || !can(el)) return null;
  const animation = el.animate(frames, { duration, easing: ease }); running.set(el, animation);
  const clear = () => { if (running.get(el) === animation) running.delete(el); }; animation.finished.then(clear, clear); return animation;
}
/** @param {any} el */
function enter(el) { return animate(el, [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }]); }
/** @param {any} el */
function fade(el) { return animate(el, [{ opacity: .5 }, { opacity: 1 }]); }
/** @param {any} el @param {number} before */
function height(el, before) { if (!el) return; cancel(el); const after = el.getBoundingClientRect().height; if (Math.abs(after - before) > 1) return animate(el, [{ height: before + 'px', overflow: 'hidden' }, { height: after + 'px', overflow: 'hidden' }]); }
/** @param {HTMLElement} el @param {boolean} show */
function visibility(el, show) {
  const current = el.hidden ? 0 : Number(getComputedStyle(el).opacity); cancel(el);
  el.style.pointerEvents = show ? '' : 'none';
  if (show) { el.hidden = false; el.inert = false; el.removeAttribute('aria-hidden'); }
  else { el.inert = true; el.setAttribute('aria-hidden', 'true'); }
  const animation = animate(el, [{ opacity: current, transform: show ? 'translateX(8px)' : 'none' }, { opacity: show ? 1 : 0, transform: show ? 'none' : 'translateX(8px)' }]);
  if (!animation) { el.hidden = !show; return; }
  animation.finished.then(() => { if (!show && el.inert) el.hidden = true; }, () => {});
}
/** @param {HTMLElement|null} el */
function remove(el) {
  if (!el) return;
  // Never clone live HTML frames or keep their scripts running during an exit.
  el.querySelectorAll('iframe').forEach(frame => frame.remove()); el.inert = true; el.setAttribute('aria-hidden', 'true'); el.style.pointerEvents = 'none'; el.dataset.motionExiting = 'true';
  const animation = animate(el, [{ opacity: getComputedStyle(el).opacity }, { opacity: 0 }], quick);
  if (animation) animation.finished.then(() => el.remove(), () => el.remove()); else el.remove();
}
/**
 * A copy of `el` that only shows: it takes no input, and has no IDs, names, data or handlers that the app could find or run.
 * @param {Element} el
 */
function ghost(el) {
  const copy = /** @type {HTMLElement} */ (el.cloneNode(true));
  for (const node of [copy, ...copy.querySelectorAll('*')]) for (const name of node.getAttributeNames()) if (name === 'id' || name === 'name' || name === 'draggable' || name.startsWith('on') || name.startsWith('data-')) node.removeAttribute(name);
  copy.inert = true; copy.setAttribute('aria-hidden', 'true'); return copy;
}
/**
 * Fade out a copy of `source` where it shows, so that the element itself can
 * leave at once. The copy keeps the look of the original but no class that app
 * styles or selectors could match. With `keepClasses` it does keep them, which
 * takes much less time for a large element that nothing looks for by its classes.
 * @param {Element|null} source @param {{keepClasses?:boolean}} [options]
 */
function exit(source, { keepClasses = false } = {}) {
  if (!can(source)) return;
  const rect = source.getBoundingClientRect();
  if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight) return;
  const copy = ghost(source), originals = [source, ...source.querySelectorAll('*')], copies = /** @type {HTMLElement[]} */ ([copy, ...copy.querySelectorAll('*')]);
  const properties = ['display', 'position', 'box-sizing', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'padding', 'margin', 'border', 'border-radius', 'background', 'box-shadow', 'backdrop-filter', 'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant-numeric', 'line-height', 'letter-spacing', 'text-align', 'white-space', 'overflow', 'text-overflow', 'flex', 'flex-direction', 'align-items', 'justify-content', 'gap', 'grid-template-columns', 'opacity'];
  copies.forEach((node, i) => {
    const original = /** @type {any} */ (originals[i]);
    if ('value' in original) /** @type {any} */ (node).value = original.value;
    if (keepClasses) return;
    const style = getComputedStyle(original);
    node.removeAttribute('class');
    properties.forEach(property => node.style.setProperty(property, style.getPropertyValue(property)));
  });
  copy.classList.add('motion-exit');
  Object.assign(copy.style, { position: 'fixed', left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px', margin: '0', minWidth: '0', maxWidth: 'none', minHeight: '0', maxHeight: 'none', pointerEvents: 'none', zIndex: '96', animation: 'none' });
  if (exits.size >= 4) { const oldest = exits.values().next().value; cancel(oldest); oldest.remove(); exits.delete(oldest); }
  document.body.append(copy); exits.add(copy);
  // Only an element in the page scrolls.
  copies.forEach((node, i) => { if (originals[i].scrollTop) node.scrollTop = originals[i].scrollTop; });
  const animation = animate(copy, [{ opacity: getComputedStyle(source).opacity }, { opacity: 0 }], quick);
  const cleanup = () => { copy.remove(); exits.delete(copy); };
  if (animation) animation.finished.then(cleanup, cleanup); else cleanup();
}
/** Drop the copies that exits still show, as when a dialog, drawer or menu opens. */
function clearExits() { exits.forEach(el => { cancel(el); el.remove(); }); exits.clear(); }
/** @param {Element|null} host @param {string} selector */
function measurements(host, selector) {
  const elements = [...host?.querySelectorAll(selector) || []];
  // Large histories remain readable without hundreds of animations/layout reads.
  if (elements.length > 100 || reduced()) return [];
  const viewport = host?.closest('.content,.task-page')?.getBoundingClientRect();
  return elements.map(el => ({ el, rect: el.getBoundingClientRect() })).filter(({ rect }) => !viewport || rect.bottom >= viewport.top && rect.top <= viewport.bottom);
}
/** @param {Element|null} host @param {string} selector @param {string} key */
function rows(host, selector, key) { return new Map(measurements(host, selector).map(({ el, rect }) => [el.getAttribute(key), rect])); }
/** @param {Element|null} host @param {string} selector @param {string} key @param {Map<string|null,DOMRect>} before */
function reflow(host, selector, key, before) {
  // Cancel effects first, then read all geometry, then start animations.
  for (const el of host?.querySelectorAll(selector) || []) cancel(el);
  const measured = measurements(host, selector);
  for (const { el, rect } of measured) { const old = before.get(el.getAttribute(key)); if (!old) { enter(el); continue; } const dy = old.top - rect.top; if (Math.abs(dy) > 1) animate(el, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }]); }
}
// Board cards and Roadmap lanes move by the task or track they show. The
// move starts where they are painted now, so a new drag can interrupt it.
const layoutKey = (/** @type {HTMLElement} */ el) => el.dataset.task || el.dataset.track;
/**
 * Where each element of `selector` is now, for `layout` to move it from.
 * @param {string} selector
 */
function positions(selector) { return new Map([...document.querySelectorAll(selector)].map(el => [layoutKey(/** @type {HTMLElement} */ (el)), el.getBoundingClientRect()])); }
/**
 * Move each element of `selector` from where it was before, except the one `skip` names.
 * @param {Map<string|undefined,DOMRect>} before @param {string} selector @param {string} [skip]
 */
function layout(before, selector, skip) {
  // As in reflow: cancel every move, then read every place, then start the moves.
  const elements = /** @type {HTMLElement[]} */ ([...document.querySelectorAll(selector)]);
  elements.forEach(cancel);
  if (reduced()) return;
  const moves = elements.flatMap(el => {
    const key = layoutKey(el), from = before.get(key);
    if (!from || key === skip) return [];
    const to = el.getBoundingClientRect();
    return [{ el, x: from.left - to.left, y: from.top - to.top }];
  });
  for (const { el, x, y } of moves) if (Math.abs(x) + Math.abs(y) >= 1) animate(el, [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'translate(0, 0)' }], 220);
}

/** Lay a fill over `el` for a moment, so that the eye finds it. @param {Element} el */
function flash(el) {
  // Taken off and put back, so it shows again when the same element is chosen twice.
  el.classList.remove('is-found'); void /** @type {HTMLElement} */ (el).offsetWidth; el.classList.add('is-found');
}
/**
 * Scroll the task's page until `el` shows, with what follows it down to `end`
 * as far as that fits, or with `center` until it is in the middle.
 * @param {Element|null|undefined} el @param {{center?:boolean,end?:Element|null}} [options]
 */
function scrollInTask(el, { center = false, end = null } = {}) {
  const panel = el?.closest('.task-page'); if (!el || !panel) return;
  // The page scrolls to where things end up, not to where their motion has them now.
  for (const moving of [panel.querySelector('.activity-feed'), el.closest('[data-feed-key]')]) if (moving) cancel(moving);
  const { top, height } = el.getBoundingClientRect(), { bottom } = (end ?? el).getBoundingClientRect(), viewport = panel.getBoundingClientRect();
  const offset = center ? (panel.clientHeight - height) / 2 : top < viewport.top ? 0 : bottom > viewport.bottom ? Math.max(0, panel.clientHeight - (bottom - top)) : null;
  if (offset === null) return;
  const target = Math.max(0, Math.min(panel.scrollHeight - panel.clientHeight, panel.scrollTop + top - viewport.top - offset));
  panel.scrollTo?.({ top: target, behavior: reduced() ? 'auto' : 'smooth' });
}

/** The motion engine the views and previews share. */
export const UIMotion = { quick, normal, animate, cancel, enter, fade, height, visibility, remove, ghost, exit, clearExits, rows, reflow, positions, layout, flash, scrollInTask, reduced };

/**
 * Open and close the `<details>` of rendered Markdown with motion: the
 * height follows, and a click during the motion reverses it.
 * @param {Document} doc
 */
export function installDisclosures(doc) {
  doc.addEventListener('click', event => {
    const target = /** @type {Element} */ (event.target), summary = target.closest('summary'), details = /** @type {HTMLDetailsElement|null} */ (summary?.parentElement);
    if (!details?.matches('.markdown-body details') || target.closest('a,button,input')) return;
    event.preventDefault();
    const prior = disclosures.get(details), open = prior ? !prior.open : !details.open, before = details.getBoundingClientRect().height;
    cancel(details); details.open = true;
    const style = getComputedStyle(details), closed = summary.getBoundingClientRect().height + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    const after = open ? details.getBoundingClientRect().height : closed;
    summary.setAttribute('aria-expanded', String(open)); /** @type {HTMLElement[]} */ ([...details.children]).filter(el => el !== summary).forEach(el => el.inert = !open);
    const record = { open }; disclosures.set(details, record);
    const finish = () => { if (disclosures.get(details) !== record) return; details.open = open; disclosures.delete(details); summary.removeAttribute('aria-expanded'); };
    const animation = animate(details, [{ height: before + 'px', overflow: 'hidden' }, { height: after + 'px', overflow: 'hidden' }]);
    if (animation) animation.finished.then(finish, () => {}); else finish();
  });
}
