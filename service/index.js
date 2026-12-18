/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const Service = require('webos-service');
const pkg = require('./package.json');
const {openRelay} = require('./vod-relay');
const service = new Service(pkg.name);
const types = {mkv: 'video/x-matroska', mp4: 'video/mp4'};
let current;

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
  session.probe.onHit = () => {
    if (current === session) message.respond({returnValue:true, event:'buffered'});
  };
  try {
    const relay = await openRelay(url, types[container], () => {
      if (session === current) message.respond({returnValue: true, event: 'resumed'});
    }, typeof userAgent === 'string' && /^[ -~]{1,256}$/.test(userAgent) ? userAgent : 'Velvo', session.probe);
    if (session !== current) { relay.close(); return; }
    session.relay = relay;
    message.respond({returnValue: true, url: relay.url, cacheHit: relay.cacheHit, container: relay.container, frontIndexed: relay.frontIndexed});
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
