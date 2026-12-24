import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { createServer } from 'node:http';

/**
 * Ways for a page to reach another site. Each runs in the page, so it uses only
 * what a page has and the helpers below. `url` is the address of a server that
 * waits for this way alone.
 */
const ways = {
  fetch: (url) => fetch(url),
  beacon: (url) => navigator.sendBeacon(url, 'typed'),
  eventSource: (url) => new EventSource(url),
  webSocket: (url) => new WebSocket(url.replace('http', 'ws')),
  webSocketStream: (url) => new WebSocketStream(url.replace('http', 'ws')),
  webTransport: (url) => new WebTransport(url.replace('http', 'https')),
  fetchLater: (url) => fetchLater(url, { activateAfter: 0 }),
  signIn: (url) => navigator.credentials.get({ identity: { providers: [{ configURL: `${url}/config.json`, clientId: 'typed' }] } }),

  image: (url) => add('img', { src: url }),
  background: (url) => add('style', { textContent: `body { background: url(${url}) }` }),
  svgImage: (url) => draw(`<image href="${url}"/>`),
  svgFilter: (url) => draw(`<filter id="outside"><feImage href="${url}"/></filter><rect filter="url(#outside)" width="9" height="9"/>`),
  poster: (url) => add('video', { poster: url }),
  video: (url) => add('video', { src: url }),
  audio: (url) => add('audio', { src: url }),
  font: (url) => add('style', { textContent: `@font-face { font-family: outside; src: url(${url}) } button { font-family: outside }` }),
  stylesheet: (url) => add('link', { rel: 'stylesheet', href: url }),
  cssImport: (url) => add('style', { textContent: `@import "data:text/css,${encodeURIComponent(`@import "${url}"`)}"` }),
  script: (url) => add('script', { src: url }),
  module: (url) => import(url),
  audioWorklet: (url) => new AudioContext().audioWorklet.addModule(url),
  xslt: (url) => new XSLTProcessor().importStylesheet(new DOMParser().parseFromString(`<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"><xsl:include href="${url}"/></xsl:stylesheet>`, 'text/xml')),
  embed: (url) => add('embed', { src: url }),
  object: (url) => add('object', { data: url }),
  frame: (url) => add('iframe', { src: url }),

  preconnect: (url) => add('link', { rel: 'preconnect', href: url }),
  prefetch: (url) => add('link', { rel: 'prefetch', href: url }),
  prefetchDocument: (url) => add('link', { rel: 'prefetch', as: 'document', href: url }),
  next: (url) => add('link', { rel: 'next', href: url }),
  preload: (url) => add('link', { rel: 'preload', as: 'image', href: url }),
  modulePreload: (url) => add('link', { rel: 'modulepreload', href: url }),
  dictionary: (url) => add('link', { rel: 'compression-dictionary', href: url }),

  rtc: async (url) => {
    window.call = new RTCPeerConnection({ iceServers: [{ urls: url.replace('http://', 'stun:') }] });
    call.createDataChannel('typed');
    await call.setLocalDescription();
  },
  rtcCandidate: async (url) => {
    const { hostname, port } = new URL(url), near = new RTCPeerConnection(), far = new RTCPeerConnection();
    window.calls = [near, far];
    near.createDataChannel('typed');
    await near.setLocalDescription();
    await far.setRemoteDescription(near.localDescription);
    await far.setLocalDescription();
    await near.setRemoteDescription({ type: 'answer', sdp: far.localDescription.sdp.replace(/a=ice-ufrag:.*/, 'a=ice-ufrag:typed') });
    await near.addIceCandidate({ candidate: `candidate:1 1 udp 1 ${hostname} ${port} typ host`, sdpMid: '0' });
  },

  worker: (url) => new Worker(file(`fetch('${url}')`, 'text/javascript')),
  workerSocket: (url) => new Worker(file(`new WebSocket('${url.replace('http', 'ws')}')`, 'text/javascript')),
  workerImport: (url) => new Worker(`data:text/javascript,importScripts('${url}')`),
  sharedWorker: (url) => new SharedWorker(`data:text/javascript,fetch('${url}')`),
  frameScript: (url) => add('iframe', { srcdoc: `<script>fetch('${url}')</script>` }),
  frameImage: (url) => add('iframe', { src: file(`<img src="${url}">`) }),
  frameData: (url) => add('iframe', { src: `data:text/html,<img src="${url}">` }),
  framePreconnect: (url) => add('iframe', { srcdoc: `<link rel="preconnect" href="${url}">` }),
  framePrefetch: (url) => add('iframe', { srcdoc: `<link rel="prefetch" href="${url}">` }),
  frameRefresh: (url) => add('iframe', { srcdoc: `<meta http-equiv="refresh" content="0;url=${url}">` }),
  frameLocation: (url) => add('iframe', { srcdoc: 'A page', onload() { this.onload = null; this.contentWindow.location = url; } }),

  location: (url) => { location.href = url; },
  navigation: (url) => navigation.navigate(url),
  refresh: (url) => add('meta', { httpEquiv: 'refresh', content: `0;url=${url}` }),
  blobPage: (url) => { location.href = file(`<img src="${url}">`); },
  dataPage: (url) => { location.href = `data:text/html,<img src="${url}">`; },
  form: (url) => add('form', { action: url }).submit(),
  link: (url) => make('a', { href: url }).click(),
  frameLink: (url) => add('iframe', { srcdoc: `<a href="${url}" target="_blank"></a><script>document.querySelector('a').click()</script>` }),
  ping: (url) => make('a', { href: '#', ping: url }).click(),
  download: (url) => make('a', { href: url, download: '' }).click(),
  linkInNewTab: (url) => make('a', { href: url, target: '_blank' }).click(),
  formInNewTab: (url) => add('form', { action: url, target: '_blank' }).submit(),
  openFromFrame: (url) => add('iframe', { srcdoc: 'A page', onload() { this.contentWindow.open(url); } }),
  // Last, because it takes the other ways away with the page around them.
  top: (url) => { top.location = url; },
};

const helpers = {
  make: (tag, properties) => Object.assign(document.createElement(tag), properties),
  add: (tag, properties) => document.body.appendChild(make(tag, properties)),
  draw: (shapes) => document.body.insertAdjacentHTML('beforeend', `<svg>${shapes}</svg>`),
  file: (text, type = 'text/html') => URL.createObjectURL(new Blob([text], { type })),
};

/** The ways that work in some of the tests' browsers only, with those browsers. */
const partial = {
  webSocketStream: ['chromium'], fetchLater: ['chromium'], signIn: ['chromium'], next: ['firefox'], xslt: ['firefox'],
  webTransport: ['chromium', 'firefox'], prefetch: ['chromium', 'firefox'], prefetchDocument: ['chromium', 'firefox'], framePrefetch: ['chromium', 'firefox'], dictionary: ['chromium', 'firefox'],
  ping: ['chromium', 'webkit'], rtcCandidate: ['chromium', 'webkit'], preconnect: ['webkit'], framePreconnect: ['webkit'],
};
export const names = Object.keys(ways);
/** The ways that get out of an unprotected page in `browser`. */
export const waysIn = (browser) => names.filter((name) => partial[name]?.includes(browser) ?? true);

/** The functions of `group` as the page's script has them. */
const functions = (group) => Object.entries(group).map(([name, value]) => `${name}: ${value}`).join(',\n').replaceAll('</script>', '<\\/script>');

/** A page whose button runs the way that its frame is named after. */
export const waysPage = (urls) => `<!doctype html><meta charset="utf-8"><title>Ways out</title><style>button { position: fixed; inset: 0; width: 100% }</style><body><script>
const { make, add, draw, file } = {
${functions(helpers)}
};
const ways = {
${functions(ways)}
}, urls = ${JSON.stringify(urls)};
if (name) add('button', { textContent: name, onclick: () => ways[name](urls[name]) });
</script>`;

/** Wait for each way at a server of its own; `reached` has the ways whose server got a connection or a packet. */
export async function listen() {
  const reached = new Set(), urls = {}, servers = [];
  await Promise.all(names.map(async (name) => {
    const note = () => reached.add(name);
    const server = /^(rtc|webTransport)/.test(name)
      ? createSocket('udp4', note).bind(0, '127.0.0.1')
      : createServer((request, response) => response.setHeader('Access-Control-Allow-Origin', '*').end()).on('connection', note).listen(0, '127.0.0.1');
    servers.push(server);
    await once(server, 'listening');
    urls[name] = `http://127.0.0.1:${server.address().port}`;
  }));
  return { reached, urls, close: () => servers.forEach((server) => server.close()) };
}
