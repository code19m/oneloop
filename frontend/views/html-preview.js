/* The first script of every HTML preview, which the server adds to the page.
   The page's sandbox opens no window and has no storage, so this script hands
   the page's links and Escape to the app around it, and keeps storage in
   memory. The page can change or stop this script: nothing here protects
   anyone, and the app checks each message. */
(() => {
  document.currentScript.remove();
  const post = parent.postMessage.bind(parent), app = location.origin;
  const tell = (type, address) => post({ oneloop: type, address }, app);

  const openInApp = (address) => {
    let url;
    try { url = new URL(address, document.baseURI); } catch { return; }
    if (/^https?:$/.test(url.protocol)) tell('open', url.href);
  };
  window.open = (address) => {
    if (address) openInApp(address);
    return null;
  };

  // The browser would load a link in the page's own frame, where the app
  // refuses other sites, and the page would be gone. It keeps the links that
  // stay inside the page, and the page keeps those it handles itself.
  const follow = (event) => {
    if (event.defaultPrevented || event.type === 'auxclick' && event.button !== 1) return;
    const link = event.composedPath().find((node) => node.matches?.('a[*|href], area[href]'));
    const address = link && (link.getAttribute('href') ?? link.getAttribute('xlink:href'));
    if (!link || /^\s*(#|javascript:)/i.test(address)) return;
    event.preventDefault();
    openInApp(address);
  };
  for (const type of ['click', 'auxclick']) {
    addEventListener(type, follow);
    // A page may stop a click on its way here, such as one on a link inside a
    // row that can be pressed itself. The link still opens.
    addEventListener(type, (event) => {
      for (const stop of ['stopPropagation', 'stopImmediatePropagation']) {
        event[stop] = () => { Event.prototype[stop].call(event); queueMicrotask(() => follow(event)); };
      }
    }, true);
  }

  // Escape closes the file, unless it closed or changed something in the page.
  addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || document.querySelector(':popover-open, :modal')) return;
    let used = false;
    const changes = new MutationObserver(() => { used = true; });
    changes.observe(document, { attributes: true, childList: true, subtree: true });
    setTimeout(() => {
      changes.disconnect();
      if (!used && !event.defaultPrevented) tell('escape');
    });
  }, true);

  class MemoryStorage {
    getItem(key) { return Object.hasOwn(this, key) ? String(this[key]) : null; }
    setItem(key, value) { this[key] = String(value); }
    removeItem(key) { delete this[key]; }
    clear() { for (const key of Object.keys(this)) delete this[key]; }
    key(index) { return Object.keys(this)[index] ?? null; }
    get length() { return Object.keys(this).length; }
  }
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, name, { value: new MemoryStorage(), configurable: true });
  }
})();
