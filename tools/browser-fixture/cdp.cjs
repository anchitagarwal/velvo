// SPDX-License-Identifier: GPL-3.0-or-later
// Minimal headless Chrome driver for offline fixtures, with no dependencies.
// Name resolution fails for every host and all proxied traffic goes to a
// closed local port. Any request that is not a local file is counted, never
// recorded, so no address appears in output. loopback lists the ports on
// 127.0.0.1 a fixture may reach: servers it started itself. Chrome connects to
// nothing else, any other port on this machine included, and counts it as
// external. Requests to these ports and the bytes they bring are counted, and
// apart from that how many were given up or failed (loopbackCanceled).
// opaque: local pages say that their origin is null, as on the TV, which is
// what the relay answers to. Otherwise Chrome names them file://.
// gpu: with the decoders of the computer, which HEVC needs.
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CANDIDATES = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function launch({width = 1920, height = 1080, loopback = [], opaque = false, gpu = false} = {}) {
  if (!Array.isArray(loopback) || !loopback.every(port => Number.isInteger(port) && port > 0 && port < 65536)) throw new Error('loopback takes port numbers.');
  const executable = CANDIDATES.find(candidate => fs.existsSync(candidate));
  if (!executable) throw new Error('Chrome was not found. Set CHROME_PATH.');
  if (typeof WebSocket !== 'function') throw new Error('This Node.js version has no WebSocket client.');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'velvo-fixture-'));
  const child = spawn(executable, ['--headless=new', ...(gpu ? [] : ['--disable-gpu']), '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, `--window-size=${width},${height}`, '--force-device-scale-factor=1',
    ...(opaque ? [] : ['--allow-file-access-from-files']), '--host-resolver-rules=' + loopback.map(port => `MAP 127.0.0.1:${port} 127.0.0.1:${port}, `).join('') + 'MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
    '--disable-default-apps', '--no-pings', 'about:blank'], {stdio: 'ignore'});
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
  if (!fs.existsSync(portFile)) { child.kill(); throw new Error('Chrome did not open a debugging port.'); }
  const [port, endpoint] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
  const socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const pending = new Map(), listeners = [];
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const {resolve, reject} = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    } else if (message.method) listeners.forEach(listener => listener(message));
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    pending.set(++id, {resolve, reject});
    socket.send(JSON.stringify({id, method, params, sessionId}));
  });
  const {targetId} = await send('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
  const page = (method, params) => send(method, params, sessionId);
  let external = 0;
  const local = new Map(loopback.map(port => [port, {requests:0, bytes:0}])), canceled = new Map(), owners = new Map();
  listeners.push(message => {
    if (message.sessionId !== sessionId) return;
    if (message.method === 'Network.dataReceived') {
      const owner = owners.get(message.params.requestId);
      if (owner) owner.bytes += message.params.dataLength;
    }
    if (message.method === 'Network.loadingFailed') {
      const owner = owners.get(message.params.requestId);
      if (owner) canceled.set(owner, (canceled.get(owner) || 0) + 1);
    }
    if (message.method !== 'Network.requestWillBeSent') return;
    const {url} = message.params.request, port = /^http:\/\/127\.0\.0\.1:(\d+)\//.exec(url), known = port && local.get(+port[1]);
    if (known) { known.requests++; owners.set(message.params.requestId, known); }
    else if (!/^(?:file|data|about|blob):/i.test(url)) external++;
  });
  await page('Network.enable');
  await page('Page.enable');
  await page('Runtime.enable');
  await page('DOMStorage.enable');
  await page('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});

  async function evaluate(expression) {
    const result = await page('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception ? result.exceptionDetails.exception.description : result.exceptionDetails.text);
    return result.result.value;
  }
  async function waitFor(expression, timeout = 8000) {
    const started = Date.now();
    for (;;) {
      const value = await evaluate(expression);
      if (value) return value;
      if (Date.now() - started > timeout) throw new Error('Timed out waiting for ' + expression);
      await sleep(50);
    }
  }
  // keyCode is what the app reads: 13 OK, 37 to 40 arrows, 461 Back, 27 Escape.
  async function key(code) {
    await page('Input.dispatchKeyEvent', {type: 'rawKeyDown', windowsVirtualKeyCode: code, nativeVirtualKeyCode: code});
    await page('Input.dispatchKeyEvent', {type: 'keyUp', windowsVirtualKeyCode: code, nativeVirtualKeyCode: code});
    await sleep(80);
  }
  // One long press: real key repeats, with or without the repeat flag.
  async function hold(code, ms, {flagged = true, every = 100} = {}) {
    const press = {type: 'rawKeyDown', windowsVirtualKeyCode: code, nativeVirtualKeyCode: code}, started = Date.now();
    await page('Input.dispatchKeyEvent', press);
    while (Date.now() - started < ms) {
      await sleep(every);
      await page('Input.dispatchKeyEvent', {...press, autoRepeat: flagged});
    }
    await page('Input.dispatchKeyEvent', {...press, type: 'keyUp'});
    await sleep(80);
  }
  async function move(x, y) {
    await page('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
    await sleep(60);
  }
  async function click(x, y) {
    await move(x, y);
    await page('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount: 1});
    await page('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', clickCount: 1});
    await sleep(80);
  }
  async function wheel(x, y, deltaY) {
    await page('Input.dispatchMouseEvent', {type: 'mouseWheel', x, y, deltaX: 0, deltaY});
    await sleep(220);
  }
  async function screenshot(file) {
    const {data} = await page('Page.captureScreenshot', {format: 'png'});
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  }
  // Number of entries in the page origin's real localStorage, read through
  // DevTools so the page itself never touches it. Values are not returned.
  async function realStorageCount() {
    const {frameTree} = await page('Page.getFrameTree');
    const {entries} = await page('DOMStorage.getDOMStorageItems',
      {storageId: {securityOrigin: frameTree.frame.securityOrigin, isLocalStorage: true}});
    return entries.length;
  }
  async function open(file) {
    await page('Page.navigate', {url: 'file://' + path.resolve(file)});
  }
  async function close() {
    try { await send('Browser.close'); } catch (e) { /* already closed */ }
    socket.close();
    await sleep(200);
    child.kill();
    fs.rmSync(profile, {recursive: true, force: true});
  }
  return {evaluate, waitFor, key, hold, move, click, wheel, screenshot, open, close, externalCount: () => external, loopbackTraffic: port => Object.assign({}, local.get(port)), loopbackCanceled: port => canceled.get(local.get(port)) || 0, realStorageCount, sleep};
}

module.exports = {launch, sleep};
