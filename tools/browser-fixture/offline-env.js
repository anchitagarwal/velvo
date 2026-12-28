/* SPDX-License-Identifier: GPL-3.0-or-later */
// Offline environment for browser fixtures. Load it before the app scripts.
// The page declares window.FIXTURE = {seed: {localStorage values}, api(params)},
// optionally with latency (ms) and delay(params, latency) to hold one reply longer.
// Storage lives in memory only, seeded from the fixture, so the page never
// reads or clears the origin's real storage. Provider API calls are answered
// from the synthetic data. Every other request fails immediately and is only
// counted, so nothing can leave the machine through the app and no address
// is recorded.
(function () {
  'use strict';
  var fixture = window.FIXTURE || {};
  var counts = window.__fixtureBlocked = {requests: 0};
  var served = window.__fixtureServed = [];

  function MemoryStorage(seed) {
    var values = Object.create(null);
    Object.keys(seed || {}).forEach(function (key) { values[key] = JSON.stringify(seed[key]); });
    this.getItem = function (key) { key = String(key); return key in values ? values[key] : null; };
    this.setItem = function (key, value) { values[String(key)] = String(value); };
    this.removeItem = function (key) { delete values[String(key)]; };
    this.clear = function () { values = Object.create(null); };
    this.key = function (i) { var keys = Object.keys(values); return i >= 0 && i < keys.length ? keys[i] : null; };
    Object.defineProperty(this, 'length', {get: function () { return Object.keys(values).length; }});
  }
  var memory = new MemoryStorage(fixture.seed);
  try {
    Object.defineProperty(window, 'localStorage', {configurable: true, enumerable: true, get: function () { return memory; }});
  } catch (e) { /* checked below */ }
  if (window.localStorage !== memory) {
    // Stop parsing so no app script can reach the real storage.
    window.__fixtureStorageFailed = true;
    document.write('<plaintext style="display:none">');
    return;
  }

  function OfflineRequest() {
    this.readyState = 0;
    this.status = 0;
    this.responseText = '';
    this.response = null;
    this.timeout = 0;
  }
  OfflineRequest.prototype.open = function (method, url) { this.method = method; this.url = String(url); this.readyState = 1; };
  OfflineRequest.prototype.setRequestHeader = function () {};
  OfflineRequest.prototype.overrideMimeType = function () {};
  OfflineRequest.prototype.getResponseHeader = function () { return null; };
  OfflineRequest.prototype.getAllResponseHeaders = function () { return ''; };
  OfflineRequest.prototype.abort = function () { this.aborted = true; };
  OfflineRequest.prototype.addEventListener = function (name, fn) { this['on' + name] = fn; };
  OfflineRequest.prototype.send = function () {
    var request = this, match = /\/player_api\.php\?(.*)$/.exec(this.url), body = null, wait = fixture.latency || 5;
    if (match && fixture.api) {
      var params = {};
      match[1].split('&').forEach(function (pair) {
        var parts = pair.split('=');
        params[decodeURIComponent(parts[0])] = decodeURIComponent(parts.slice(1).join('=') || '');
      });
      body = fixture.api(params);
      if (fixture.delay) wait = fixture.delay(params, wait);
      if (body != null) served.push(params.action || '');
    }
    setTimeout(function () {
      if (request.aborted) return;
      request.readyState = 4;
      if (body == null) {
        counts.requests++;
        if (request.onerror) request.onerror({});
        return;
      }
      request.status = 200;
      request.responseText = request.response = JSON.stringify(body);
      if (request.onload) request.onload({});
    }, wait);
  };
  window.XMLHttpRequest = OfflineRequest;
  window.fetch = function () {
    counts.requests++;
    return Promise.reject(new Error('Offline fixture'));
  };

  // Media elements never load anything. A source is kept on the element
  // and counted, so the player still runs, but no media request is made. A
  // fixture with media: true keeps them, for the loopback ports its runner
  // confines Chrome to.
  var media = !fixture.media && window.HTMLMediaElement && HTMLMediaElement.prototype;
  if (media) {
    var sources = new WeakMap();
    counts.media = 0;
    Object.defineProperty(media, 'src', {configurable: true,
      get: function () { return sources.get(this) || ''; },
      set: function (value) { sources.set(this, String(value)); if (value) counts.media++; }});
    media.load = function () {};
    media.play = function () { return Promise.resolve(); };
    media.pause = function () {};
    var setAttribute = Element.prototype.setAttribute, removeAttribute = Element.prototype.removeAttribute;
    Element.prototype.setAttribute = function (name, value) {
      if (this instanceof HTMLMediaElement && String(name).toLowerCase() === 'src') { this.src = value; return; }
      return setAttribute.apply(this, arguments);
    };
    Element.prototype.removeAttribute = function (name) {
      if (this instanceof HTMLMediaElement && String(name).toLowerCase() === 'src') { sources.delete(this); return; }
      return removeAttribute.apply(this, arguments);
    };
  }
}());
