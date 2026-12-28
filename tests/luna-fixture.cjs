// SPDX-License-Identifier: GPL-3.0-or-later
// The real service/index.js on a stand-in for the TV's message bus. Only the
// webos-service package is replaced. The bus, not the caller, states who
// sent a message, and everything on it goes through JSON as it does on a TV.
const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');

const FILE = path.join(__dirname, '../service/index.js');
const APP = 'io.github.ftanborn.velvo';

function loadService() {
  const methods = {}, own = createRequire(FILE), log = [], loaded = [];
  class Service {
    register(name, handler, cancel) { methods[name] = {handler, cancel}; }
  }
  new Function('require', fs.readFileSync(FILE, 'utf8'))(name => {
    if (name === 'webos-service') return Service;
    loaded.push(name);
    return own(name);
  });
  let tokens = 0;
  return {
    methods:Object.keys(methods), loaded,
    log,                                // {method, bytes, reason} of every response
    // Returns {cancel, replies}. onReply(response) is called for each one.
    call(method, payload, onReply = () => {}, sender = APP) {
      const replies = [], text = JSON.stringify(payload);
      let canceled = false;
      const message = {sender, uniqueToken:String(++tokens), payload:JSON.parse(text), isSubscription:payload.subscribe === true, respond(response) {
        const body = JSON.stringify(response), reply = JSON.parse(body);
        log.push({method, bytes:body.length, reason:reply.reason || null});
        replies.push(reply);
        if (!canceled) onReply(reply);
      }};
      if (!methods[method]) { message.respond({returnValue:false, errorCode:-1, errorText:'Unknown method'}); return {replies, cancel() {}}; }
      const result = methods[method].handler(message);
      return {replies, done:Promise.resolve(result), cancel() {
        if (canceled) return;
        canceled = true;
        if (message.isSubscription && methods[method].cancel) methods[method].cancel(message);
      }};
    }
  };
}

module.exports = {loadService, APP};
