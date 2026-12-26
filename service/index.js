/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const Service = require('webos-service');
const pkg = require('./package.json');
const {openRelay} = require('./vod-relay');
const service = new Service(pkg.name);
// Keep the bounded in-memory index available for a short retry on the TV.
if (service.activityManager) service.activityManager.idleTimeout = 90;
const types = {mkv: 'video/x-matroska', mp4: 'video/mp4'};
const MILESTONES = ['indexDemand', 'indexFillStart', 'indexFilled', 'resumeDemand', 'resumeAccepted', 'preparedEnd', 'preparedStall',
  'indexServeStart', 'indexServed', 'refillDemand', 'refillStart', 'refillFirstByte'];
// Delivery summaries: per phase, the only fields forwarded, each a safe
// non-negative integer (a count, bytes, milliseconds or a 0/1 flag).
// Keep in step with DELIVERY in app/js/startup-stats.js.
const DELIVERY = {
  index: ['reads', 'browserReads', 'fullHit', 'durationMs', 'bytes', 'cacheBytes', 'upstreamBytes', 'requests',
    'waitMs', 'maxWaitMs', 'responseWaitMs', 'drainMs', 'gapMs', 'maxGapMs'],
  refill: ['crossed', 'gapMs', 'startMs', 'responseMs', 'firstByteMs', 'windowMs', 'bytes', 'requests',
    'waitMs', 'maxWaitMs', 'responseWaitMs', 'drainMs', 'waiting', 'draining', 'complete', 'failed', 'canceled', 'windowElapsed']
};
let current;

function mp4Diagnostics(relay, response) {
  if (relay.container !== 'mp4') return;
  const count = value => Number.isSafeInteger(value) && value >= 0;
  if (typeof relay.partialCacheHit === 'boolean') response.partialCacheHit = relay.partialCacheHit;
  if (count(relay.indexTotalBytes)) response.indexTotalBytes = relay.indexTotalBytes;
  if (count(relay.indexInitialBytes) && count(relay.indexTotalBytes) && relay.indexInitialBytes <= relay.indexTotalBytes) {
    response.indexInitialBytes = relay.indexInitialBytes;
  }
  if (count(relay.mediaTotalBytes)) response.mediaTotalBytes = relay.mediaTotalBytes;
}

function close(session) {
  session.probe.closed = true;
  if (session.probe.request) session.probe.request.destroy(new Error('Relay closed'));
  if (session.relay) session.relay.close();
}

service.register('open', async message => {
  const {url, container, userAgent} = message.payload;
  if (message.sender !== 'io.github.ftanborn.velvo' || !message.isSubscription ||
      typeof url !== 'string' || (container !== 'mkv' && container !== 'mp4')) {
    message.respond({returnValue: false, errorText: 'Relay request denied'});
    return;
  }
  if (current) close(current);
  const session = current = {token: message.uniqueToken, probe: {fastStart: message.payload.fastStart === true, warmSeconds: message.payload.warmSeconds}};
  let invalidReported = false;
  session.probe.onInvalidResume = resumeAt => {
    if (session !== current || session.probe.closed || invalidReported || !Number.isFinite(resumeAt) ||
        resumeAt <= 30 || resumeAt !== session.probe.warmSeconds) return;
    invalidReported = true;
    try { message.respond({returnValue:true, event:'invalidResume', resumeAt}); } catch (_) { /* subscriber closed */ }
  };
  session.probe.onStartup = milestone => {
    if (session !== current || session.probe.closed || !MILESTONES.includes(milestone)) return;
    try { message.respond({returnValue:true, event:'startup', milestone}); } catch (_) { /* subscriber closed */ }
  };
  session.probe.onDelivery = (phase, values) => {
    if (session !== current || session.probe.closed || !Object.prototype.hasOwnProperty.call(DELIVERY, phase) ||
        !values || typeof values !== 'object') return;
    const response = {returnValue:true, event:'delivery', phase};
    DELIVERY[phase].forEach(name => {
      if (Number.isSafeInteger(values[name]) && values[name] >= 0) response[name] = values[name];
    });
    try { message.respond(response); } catch (_) { /* subscriber closed */ }
  };
  session.probe.onHit = () => {
    if (current === session) message.respond({returnValue:true, event:'buffered'});
  };
  try {
    const relay = await openRelay(url, types[container], () => {
      if (session === current) message.respond({returnValue: true, event: 'resumed'});
    }, typeof userAgent === 'string' && /^[ -~]{1,256}$/.test(userAgent) ? userAgent : 'Velvo', session.probe);
    if (session !== current) { relay.close(); return; }
    session.relay = relay;
    const response = {returnValue: true, url: relay.url, cacheHit: relay.cacheHit, container: relay.container, frontIndexed: relay.frontIndexed};
    mp4Diagnostics(relay, response);
    message.respond(response);
  } catch (error) {
    if (session !== current) return;
    current = null;
    const code = ['ENOTFOUND', 'EAI_AGAIN', 'EACCES', 'EPERM', 'ECONNREFUSED', 'ETIMEDOUT', 'ENETUNREACH'].includes(error.code)
      ? error.code : 'unavailable';
    message.respond({returnValue: false, errorText: 'VOD relay unavailable', reason: error.diagnostic || code});
  }
}, message => {
  if (!current || current.token !== message.uniqueToken) return;
  close(current);
  current = null;
});
