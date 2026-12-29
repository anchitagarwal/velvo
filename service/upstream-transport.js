/* SPDX-License-Identifier: GPL-3.0-or-later */
// Per-relay upstream HTTP/HTTPS transport with bounded single-socket keep-alive
// reuse and cross-origin serialization. Kept compatible with webOS Node 12.
'use strict';

const http = require('http');
const https = require('https');

const ACTIVE_TIMEOUT_MS = 30000;
const IDLE_TIMEOUT_MS = 15000;

function isStaleSocketError(error) {
  if (!error) return false;
  const code = error.code || '';
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ERR_SOCKET_CLOSED') return true;
  return /socket hang up/i.test(error.message || '');
}

function listAgentSockets(agent) {
  const out = [];
  if (!agent) return out;
  for (const map of [agent.sockets, agent.freeSockets]) {
    if (!map) continue;
    const keys = Object.keys(map);
    for (let i = 0; i < keys.length; i++) {
      const list = map[keys[i]];
      if (!list) continue;
      for (let j = 0; j < list.length; j++) out.push(list[j]);
    }
  }
  return out;
}

function freeSocketList(agent) {
  const out = [];
  if (!agent || !agent.freeSockets) return out;
  const keys = Object.keys(agent.freeSockets);
  for (let i = 0; i < keys.length; i++) {
    const list = agent.freeSockets[keys[i]];
    if (!list) continue;
    for (let j = 0; j < list.length; j++) out.push(list[j]);
  }
  return out;
}

function hasFreeSocket(agent) {
  return freeSocketList(agent).length > 0;
}

function createTransport(options) {
  const opts = options || {};
  const keepAlive = opts.keepAlive !== false;
  const activeTimeoutMs = opts.activeTimeoutMs > 0 ? opts.activeTimeoutMs : ACTIVE_TIMEOUT_MS;
  const idleTimeoutMs = opts.idleTimeoutMs > 0 ? opts.idleTimeoutMs : IDLE_TIMEOUT_MS;
  const ca = opts.ca || null;

  let closed = false;
  let active = null;
  const queue = [];
  let agent = null;
  let agentOrigin = null;
  let idleTimer = null;

  const openSockets = new Set();
  const trackedSockets = new WeakSet();
  const closedSockets = new WeakSet();
  const usedBeforeSockets = new WeakSet();
  let socketWaiters = [];

  function flushSocketWaiters() {
    if (openSockets.size !== 0 || !socketWaiters.length) return;
    const list = socketWaiters;
    socketWaiters = [];
    for (let i = 0; i < list.length; i++) list[i]();
  }

  function clearIdleTimer() {
    if (!idleTimer) return;
    clearTimeout(idleTimer);
    idleTimer = null;
  }

  function trackSocket(socket) {
    if (!socket || trackedSockets.has(socket)) return;
    trackedSockets.add(socket);
    if (closedSockets.has(socket)) return;
    openSockets.add(socket);
    socket.once('close', () => {
      closedSockets.add(socket);
      openSockets.delete(socket);
      if (openSockets.size === 0) {
        clearIdleTimer();
        flushSocketWaiters();
      }
    });
  }

  function waitForSocketsClosed() {
    if (openSockets.size === 0) return Promise.resolve();
    return new Promise(resolve => {
      socketWaiters.push(resolve);
    });
  }

  function waitForSocketClosed(socket) {
    if (!openSockets.has(socket)) return Promise.resolve();
    return new Promise(resolve => { socket.once('close', resolve); });
  }

  // A client socket that has to be gone before a request to originKey goes
  // out: any open one but a live, writable idle socket of that origin's
  // agent. One destroyed (by the peer, a timeout or anything else) that has
  // not emitted 'close' yet still counts, so its replacement never overlaps it.
  function straySocket(originKey) {
    const free = keepAlive && agent && agentOrigin === originKey ? freeSocketList(agent) : [];
    let stray = null;
    openSockets.forEach(socket => {
      if (!stray && (socket.destroyed || !socket.writable || free.indexOf(socket) < 0)) stray = socket;
    });
    return stray;
  }

  // Whether lease still holds the slot. Checked after every wait, so a lease
  // that was canceled meanwhile never touches the agent or sockets of the one
  // that took its place.
  function owns(lease) {
    return active === lease && !closed && !lease.aborted && !lease.released &&
      !(lease.state && lease.state.closed);
  }

  function destroyAgentNow() {
    clearIdleTimer();
    const oldAgent = agent;
    agent = null;
    agentOrigin = null;
    if (oldAgent) {
      const sockets = listAgentSockets(oldAgent);
      for (let i = 0; i < sockets.length; i++) trackSocket(sockets[i]);
      oldAgent.destroy();
    }
    openSockets.forEach(socket => {
      if (!socket.destroyed) socket.destroy();
    });
  }

  function armIdleTimer() {
    clearIdleTimer();
    if (closed || !keepAlive || active || queue.length > 0 || !agent || openSockets.size === 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!active && queue.length === 0) destroyAgentNow();
    }, idleTimeoutMs);
    if (idleTimer.unref) idleTimer.unref();
  }

  function armActiveAbort(lease) {
    lease.onAbort = err => {
      releaseDirty(lease, true, err);
    };
  }

  function pump() {
    if (closed || active) return;
    while (queue.length > 0) {
      const waiter = queue.shift();
      if (waiter.settled) continue;
      waiter.settled = true;
      if (closed || waiter.state.closed || waiter.lease.aborted) {
        if (waiter.state.request === waiter.handle) waiter.state.request = null;
        waiter.lease.released = true;
        waiter.reject(waiter.lease.abortError || new Error('Transfer closed'));
        continue;
      }
      active = waiter.lease;
      waiter.lease.acquired = true;
      armActiveAbort(waiter.lease);
      clearIdleTimer();
      waiter.resolve(waiter.lease);
      return;
    }
    armIdleTimer();
  }

  function finishSlot(lease) {
    if (lease.slotFinished) return;
    lease.slotFinished = true;
    if (active === lease) active = null;
    pump();
  }

  function acquire(state) {
    if (closed || state.closed) {
      return Promise.reject(new Error('Transfer closed'));
    }
    const errorListeners = [];
    const lease = {
      state,
      acquired: false,
      aborted: false,
      abortError: null,
      timedOut: false,
      completed: false,
      released: false,
      dirtyReleasing: false,
      slotFinished: false,
      rawReq: null,
      response: null,
      socket: null,
      socketFreed: false,
      onSocketFree: null,
      onAbort: null,
      emitError(err) {
        if (!errorListeners.length) return;
        const copy = errorListeners.slice();
        errorListeners.length = 0;
        for (let i = 0; i < copy.length; i++) {
          try { copy[i](err); } catch (_) { /* listener failed */ }
        }
      },
      clearStateRequest() {
        if (lease.state && lease.state.request === handle) lease.state.request = null;
      },
      detachFreeListener() {
        if (lease.socket && lease.onSocketFree) {
          lease.socket.removeListener('free', lease.onSocketFree);
          lease.onSocketFree = null;
        }
      },
      abort(err) {
        if (lease.released || lease.completed) return;
        lease.aborted = true;
        lease.released = true;
        if (err && !lease.abortError) lease.abortError = err;
        lease.clearStateRequest();
        lease.detachFreeListener();
        if (lease.onAbort) {
          const fn = lease.onAbort;
          lease.onAbort = null;
          fn(err);
        }
      }
    };
    const handle = {
      on(event, fn) {
        if (event === 'error' && typeof fn === 'function' && !lease.released) errorListeners.push(fn);
        return handle;
      },
      // A held response that is handed on or given up stops listening.
      removeListener(event, fn) {
        const at = event === 'error' ? errorListeners.indexOf(fn) : -1;
        if (at >= 0) errorListeners.splice(at, 1);
        return handle;
      },
      transfer(nextState) {
        if (lease.released) return;
        lease.clearStateRequest();
        lease.state = nextState || null;
        if (lease.state) lease.state.request = handle;
      },
      destroy(err) {
        lease.abort(err);
      }
    };
    lease.handle = handle;
    state.request = handle;

    if (!active && queue.length === 0) {
      active = lease;
      lease.acquired = true;
      armActiveAbort(lease);
      clearIdleTimer();
      return Promise.resolve(lease);
    }

    return new Promise((resolve, reject) => {
      const waiter = {state, lease, handle, resolve, reject, settled: false};
      queue.push(waiter);
      lease.onAbort = err => {
        if (waiter.settled) return;
        waiter.settled = true;
        const idx = queue.indexOf(waiter);
        if (idx >= 0) queue.splice(idx, 1);
        errorListeners.length = 0;
        reject(err || new Error('Transfer closed'));
      };
    });
  }

  function releaseDirty(lease, destroyWholeAgent, err) {
    if (lease.dirtyReleasing || lease.completed) return;
    lease.dirtyReleasing = true;
    lease.released = true;
    lease.aborted = true;
    lease.clearStateRequest();
    lease.detachFreeListener();
    const res = lease.response;
    const rawReq = lease.rawReq;
    const sock = lease.socket;
    lease.response = null;
    lease.rawReq = null;
    lease.socket = null;
    if (res && !res.destroyed) res.destroy();
    if (rawReq && !rawReq.destroyed) rawReq.destroy(err);
    if (destroyWholeAgent) {
      destroyAgentNow();
    } else if (sock) {
      trackSocket(sock);
      if (!sock.destroyed) sock.destroy();
    }
    waitForSocketsClosed().then(() => {
      finishSlot(lease);
    });
  }

  function releaseClean(lease) {
    if (lease.released || lease.aborted || lease.timedOut) return;
    lease.completed = true;
    lease.released = true;
    lease.clearStateRequest();
    const rawReq = lease.rawReq;
    const sock = lease.socket;
    const reusable = !!(keepAlive && sock && !sock.destroyed && !closedSockets.has(sock) && !closed && rawReq && rawReq.shouldKeepAlive !== false);
    if (!reusable) {
      lease.detachFreeListener();
      lease.response = null;
      lease.rawReq = null;
      lease.socket = null;
      if (sock) {
        // The response ended complete, so nothing of it is lost; a socket
        // that will not be reused is closed here rather than left to linger.
        trackSocket(sock);
        if (!sock.destroyed) sock.destroy();
      }
      waitForSocketsClosed().then(() => {
        finishSlot(lease);
      });
      return;
    }

    function onReusableReady() {
      lease.detachFreeListener();
      lease.response = null;
      lease.rawReq = null;
      lease.socket = null;
      if (!sock.destroyed && !closed) {
        usedBeforeSockets.add(sock);
        sock.setTimeout(0);
        if (sock.unref) sock.unref();
      }
      finishSlot(lease);
    }

    if (lease.socketFreed || hasFreeSocket(agent)) {
      onReusableReady();
      return;
    }

    let done = false;
    function settle() {
      if (done) return;
      done = true;
      sock.removeListener('free', settle);
      sock.removeListener('close', settle);
      onReusableReady();
    }
    lease.detachFreeListener();
    sock.once('free', settle);
    sock.once('close', settle);
  }

  function createAgent(url, originKey) {
    const AgentCtor = url.protocol === 'https:' ? https.Agent : http.Agent;
    const agentOpts = {keepAlive: true, maxSockets: 1, maxFreeSockets: 1};
    if (url.protocol === 'https:' && ca) agentOpts.ca = ca;
    agent = new AgentCtor(agentOpts);
    agentOrigin = originKey;
    // Every socket counts from its creation, also one whose request was
    // destroyed before the 'socket' event, so none is left unawaited. None
    // opens before every other has closed, also where Node gives up the idle
    // socket itself as it hands it to the request: Node 24 destroys one that
    // has bytes waiting (the origin's close, say) and opens the next at once,
    // after the last check here (sendWhenClear) found it live.
    agent.createConnection = function (options, oncreate) {
      const self = this, args = arguments;
      function open() {
        const socket = AgentCtor.prototype.createConnection.apply(self, args);
        if (socket) trackSocket(socket);
        return socket;
      }
      if (openSockets.size === 0 || typeof oncreate !== 'function') return open();
      // Node creates one only when it uses none of those left.
      openSockets.forEach(socket => { if (!socket.destroyed) socket.destroy(); });
      waitForSocketsClosed().then(() => {
        if (closed || agent !== self) { oncreate(new Error('Transfer closed')); return; }
        let socket;
        try { socket = open(); } catch (err) { oncreate(err); return; }
        if (socket) oncreate(null, socket);
      });
      return undefined;
    };
  }

  // Waits until only a live idle socket of this origin, or none, is open,
  // then sends. The last check and the request are one synchronous step:
  // nothing can destroy, close or replace a socket in between, and every
  // wait is followed by the whole check again.
  async function sendWhenClear(url, range, lease) {
    const originKey = url.protocol + '//' + url.host;
    for (;;) {
      if (!owns(lease)) throw lease.abortError || new Error('Transfer closed');
      if (keepAlive && agent && agentOrigin !== originKey) destroyAgentNow();
      const stray = straySocket(originKey);
      if (!stray) break;
      if (!stray.destroyed) stray.destroy();
      await waitForSocketClosed(stray);
    }
    if (keepAlive && !agent) createAgent(url, originKey);
    return sendOnce(url, range, lease);
  }

  function sendOnce(url, range, lease) {
    return new Promise((resolve, reject) => {
      if (closed || lease.aborted || (lease.state && lease.state.closed)) {
        reject(lease.abortError || new Error('Transfer closed'));
        return;
      }
      const mod = url.protocol === 'https:' ? https : http;
      const reqOpts = {
        agent: keepAlive ? agent : false,
        headers: {
          Range: range,
          'Accept-Encoding': 'identity',
          'User-Agent': lease.state ? lease.state.userAgent : 'Velvo'
        }
      };
      if (!keepAlive && url.protocol === 'https:' && ca) reqOpts.ca = ca;

      let settled = false;
      let gotResponse = false;
      // Only the socket this attempt actually got says whether it was reused:
      // an idle one seen before the request may be gone by then.
      let attemptReused = false;
      const rawReq = mod.get(url, reqOpts);
      lease.rawReq = rawReq;
      lease.socket = null;
      lease.socketFreed = false;

      // The socket timeout below starts only once a socket has connected.
      // This bounds lookup, connect, TLS and the wait for headers as well.
      let setupTimer = setTimeout(() => {
        setupTimer = null;
        if (settled || lease.released || lease.completed || lease.rawReq !== rawReq) return;
        lease.timedOut = true;
        const err = new Error('Upstream timeout');
        settled = true;
        reject({error: err, reused: false});
        rawReq.destroy(err);
      }, activeTimeoutMs);
      if (setupTimer.unref) setupTimer.unref();
      function clearSetup() {
        if (!setupTimer) return;
        clearTimeout(setupTimer);
        setupTimer = null;
      }

      lease.onAbort = err => {
        clearSetup();
        if (!gotResponse) {
          if (!settled) {
            settled = true;
            reject(err || new Error('Transfer closed'));
          }
          releaseDirty(lease, true, err);
        } else {
          releaseDirty(lease, false, err);
        }
      };

      rawReq.on('socket', socket => {
        if (lease.rawReq !== rawReq) return;
        lease.socket = socket;
        trackSocket(socket);
        if (rawReq.reusedSocket || usedBeforeSockets.has(socket)) attemptReused = true;
        lease.detachFreeListener();
        lease.onSocketFree = () => { lease.socketFreed = true; };
        socket.once('free', lease.onSocketFree);
      });

      rawReq.setTimeout(activeTimeoutMs, () => {
        if (lease.released || lease.completed || lease.rawReq !== rawReq) return;
        lease.timedOut = true;
        rawReq.destroy(new Error('Upstream timeout'));
      });

      // Closed with neither a response nor an error: an origin that switched
      // protocols (101), which Node answers by destroying the socket, or a
      // request destroyed without an error. Never retried here.
      rawReq.on('close', () => {
        clearSetup();
        if (gotResponse || settled) return;
        settled = true;
        reject({error: new Error('Upstream closed before response'), reused: false});
      });

      rawReq.on('error', err => {
        clearSetup();
        if (!gotResponse) {
          if (settled) return;
          settled = true;
          // Node 24 fails a request given an idle socket that has bytes
          // waiting before it says which socket it got: Node marked it reused
          // as it handed it on, and never sent the request.
          reject({error: err, reused: attemptReused || rawReq.reusedSocket === true});
          return;
        }
        // Post-headers error on this active request.
        if (!lease.completed && !lease.released) {
          lease.emitError(err);
          releaseDirty(lease, false);
        }
      });

      rawReq.on('response', res => {
        clearSetup();
        if (settled) {
          res.destroy();
          return;
        }
        if (closed || lease.aborted || (lease.state && lease.state.closed)) {
          settled = true;
          res.destroy();
          reject(lease.abortError || new Error('Transfer closed'));
          return;
        }
        settled = true;
        gotResponse = true;
        lease.response = res;

        // A response given up frees the slot. Node 12 destroys only its
        // socket: one that came whole but was not read to its end (an empty
        // redirect, a refusal, a range left unread) then never ends, closes or
        // aborts, so nothing below would ever free the slot. Node 26 closes it.
        const destroy = res.destroy;
        res.destroy = function () {
          const result = destroy.apply(this, arguments);
          if (!lease.completed && !lease.released) releaseDirty(lease, false);
          return result;
        };

        res.once('end', () => {
          if (lease.aborted || lease.timedOut || closed || (lease.state && lease.state.closed) || !res.complete) {
            releaseDirty(lease, false);
            return;
          }
          releaseClean(lease);
        });

        res.once('aborted', () => {
          if (!lease.completed && !lease.released) {
            releaseDirty(lease, false);
          }
        });

        res.once('error', () => {
          if (!lease.completed && !lease.released) {
            releaseDirty(lease, false);
          }
        });

        res.once('close', () => {
          if (!lease.completed && !lease.released) {
            releaseDirty(lease, false);
          }
        });

        resolve(res);
      });
    });
  }

  async function request(url, range, state) {
    const lease = await acquire(state);
    let retriedStale = false;
    try {
      while (true) {
        try {
          return await sendWhenClear(url, range, lease);
        } catch (failure) {
          const err = failure && failure.error ? failure.error : failure;
          const reused = !!(failure && failure.reused);
          const canRetryStale = !retriedStale && reused && keepAlive &&
            !closed && !lease.aborted && !lease.timedOut && !(lease.state && lease.state.closed) &&
            isStaleSocketError(err);
          if (canRetryStale) {
            retriedStale = true;
            const staleReq = lease.rawReq;
            lease.detachFreeListener();
            lease.rawReq = null;
            lease.socket = null;
            armActiveAbort(lease);
            if (staleReq && !staleReq.destroyed) staleReq.destroy();
            // A fresh agent; sendWhenClear waits for the stale socket's close.
            destroyAgentNow();
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      if (!lease.released) {
        lease.emitError(err);
        releaseDirty(lease, true, err);
      } else if (!lease.slotFinished && !lease.completed) {
        releaseDirty(lease, true, err);
      }
      throw err;
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    clearIdleTimer();
    while (queue.length > 0) {
      const waiter = queue.shift();
      if (waiter.settled) continue;
      waiter.settled = true;
      waiter.lease.aborted = true;
      waiter.lease.released = true;
      if (waiter.state.request === waiter.handle) waiter.state.request = null;
      waiter.reject(new Error('Transfer closed'));
    }
    if (active) {
      active.abort(new Error('Transfer closed'));
    }
    destroyAgentNow();
  }

  return {request, close};
}

module.exports = {createTransport, ACTIVE_TIMEOUT_MS, IDLE_TIMEOUT_MS};
