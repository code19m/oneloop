/* The first script of every HTML preview, which the server adds to the page.
   The page's sandbox opens no window and has no storage, so this script hands
   the page's links and Escape to the app around it, and keeps storage in
   memory. The page can change or stop this script: nothing here protects
   anyone, and the app checks each message. */
(() => {
  document.currentScript.remove();
  // A message from a page that leaves its frame has no sender, but its port
  // still says which page it was. Chrome and Edge add to each message whether
  // someone pressed in this page.
  const { port1, port2 } = new MessageChannel();
  const say = (message) => port1.postMessage(message, { includeUserActivation: true });

  /** Ask the app to open `address`, as it is written. */
  const open = (address) => {
    // The app may show a question first. After it, the keys come back to this place.
    const place = document.activeElement;
    addEventListener('focus', () => place?.focus({ preventScroll: true }), { once: true });
    say({ oneloop: 'open', address: String(address), pressed: navigator.userActivation?.isActive });
  };
  window.open = (address) => {
    if (address) open(address);
    return null;
  };

  // The browser would load a link in the page's own frame, where the app
  // refuses other sites, and the page would be gone. It keeps the links that
  // stay inside the page, and the page keeps those it handles itself.
  const linkOf = (event) => event.composedPath().find((node) => node.matches?.('a[*|href], area[href]'));
  const follow = (event, link) => {
    if (!link || event.defaultPrevented || event.button > 1) return;
    const address = link.getAttribute('href') ?? link.getAttribute('xlink:href');
    // `<base target="_blank">` would ask for a new window for these too.
    if (/^\s*(#|$|javascript:)/i.test(address)) { link.setAttribute('target', '_self'); return; }
    event.preventDefault();
    open(address);
  };
  const click = (event) => follow(event, linkOf(event));
  const beforeClick = (event) => {
    // Added again at each click, it runs after the page's own listeners.
    removeEventListener(event.type, click);
    addEventListener(event.type, click);
    // A page may stop a click on its way there, such as one on a link inside a
    // row that can be pressed itself. The link still opens.
    const link = linkOf(event);
    for (const stop of ['stopPropagation', 'stopImmediatePropagation']) {
      event[stop] = () => { Event.prototype[stop].call(event); queueMicrotask(() => follow(event, link)); };
    }
  };
  // A script can press a link that it never put in the page, as to save a file.
  const press = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.isConnected) this.addEventListener('click', (event) => follow(event, this), { once: true });
    press.call(this);
  };

  const keydown = (event) => {
    // As in the app, Ctrl+S doesn't download it. A key beyond `z` is on a
    // layout without Latin letters, where the place of the key counts.
    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (key === 's' || key > 'z' && event.code === 'KeyS')) event.preventDefault();
    // Escape closes the file, unless it ends a composition, or closed or
    // changed something in the page.
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || document.querySelector(':is(:popover-open, :modal)')) return;
    // A page with nothing to close may still write the values that are there
    // already, and an animation changes it only in a later frame.
    const frame = document.timeline?.currentTime;
    const differs = ({ type, target, attributeNamespace, attributeName, oldValue }) => type !== 'attributes' || target.getAttributeNS(attributeNamespace, attributeName) !== oldValue;
    let used = false;
    const changes = new MutationObserver((records) => { used ||= document.timeline?.currentTime === frame && records.some(differs); });
    changes.observe(document, { attributes: true, attributeOldValue: true, childList: true, subtree: true });
    setTimeout(() => {
      changes.disconnect();
      if (!used && !event.defaultPrevented) say({ oneloop: 'escape' });
    });
  };

  // A page that reloads itself or goes to another address loses its frame.
  const pagehide = (event) => { if (!event.persisted) say({ oneloop: 'left' }); };

  const listen = () => {
    for (const type of ['click', 'auxclick']) addEventListener(type, beforeClick, true);
    addEventListener('keydown', keydown, true);
    addEventListener('pagehide', pagehide);
  };
  listen();
  // `document.open` takes the listeners away.
  new MutationObserver(listen).observe(document, { childList: true });

  class MemoryStorage {
    getItem(key) { return Object.hasOwn(this, key) ? this[key] : null; }
    setItem(key, value) { this[key] = value; }
    removeItem(key) { delete this[key]; }
    clear() { for (const key of Object.keys(this)) delete this[key]; }
    key(index) { return Object.keys(this)[index] ?? null; }
    get length() { return Object.keys(this).length; }
  }
  const asText = { set: (storage, key, value) => Reflect.set(storage, key, String(value)) };
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, name, { value: new Proxy(new MemoryStorage(), asText), configurable: true });
  }
  Object.defineProperty(document, 'cookie', { get: () => '', set() {}, configurable: true });

  parent.postMessage({ oneloop: 'start' }, location.origin, [port2]);
})();
