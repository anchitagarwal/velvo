/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Who may keep video and who gets a picture's data, for one open relay. The
// methods in index.js have checked the sender and the relay before they come
// here. See docs/relay-frame.md.
//
// An arm is one subscription. It owns one capture (frame-capture.js) and has
// an id of its own, which every later request has to name. The newest arm
// replaces the one before it, and ending an old one never touches the newer.
// It also ends by itself, with its answer, once the origin broke off under
// native playback. The app is told, and has to arm again to go on. That
// message may be late, so the app asks once more when its picture is ready:
// whether the picture still counts is decided here, by {confirm}.
//
// A file that was opened without its index has one put together by the relay
// (mp4-late-index.js), and the player reads it only once. So that is handed on
// from one arm to the next, never any video. It stays only while the viewer's
// permission goes on without a gap, and that is what an arm stands for: the app
// cancels the one before only after the next one was answered. When one is
// canceled with no other after it, or ends for good, the index goes as well.
// After a break the app may take a moment to arm again (lapse).
//
// HEVC, which the app cannot decode, is kept only if the app says that the
// viewer permits to send it to the Mac for that. Then the app never gets it:
// still() hands it to scene-facts.js, and the picture that comes back needs the
// same {confirm}. gone() tells at once if it counts no more.
//
// The relay ends the capture with 'conflict' as soon as a read contradicts what
// was read of the file's structure before. Like every end, that takes the arm
// and its answer along at once, so {confirm} fails from then on, and the relay
// refuses every later arm. Of a Matroska file, pictures that arrived may wait
// to be looked at (frame-capture.js), and any of them could tell that an answer
// is wrong. So before each next part, {confirm}, the video leaving for the Mac
// and ready(), all that arrived has to be looked at, and the same question has
// to give the very same pictures still. Else the answer is let go.

const {randomBytes} = require('crypto');
const {createFrameCapture, createBudget} = require('./frame-capture');

const PART = 256 * 1024;              // bytes of video in one message, before base64
const ANSWER_MS = 10000;              // how long an answer waits to be collected and confirmed
const CLAIM_MS = 15000;               // how long a capture from opening, or an index after a break, waits for its arm

function tell(message, response) {
  try { message.respond(Object.assign({returnValue:true}, response)); } catch (_) { /* the app is gone */ }
}

// Why this relay can give pictures or not, in fixed words (proofOf in
// vod-relay.js). With what the app is told when it arms, for diagnosis.
function proof({relay}) { return relay.proof ? {proof:relay.proof()} : {}; }

// Whether the pictures of a capture are for the Mac to decode.
function remote({capture}) { return !!capture.remote && capture.remote(); }

// What became of the work of a Matroska capture (summary() in
// frame-capture.js), as of now or of its end: fixed words and whole numbers.
function work(holder) {
  const value = holder.work || (holder.capture && holder.capture.summary ? holder.capture.summary() : null);
  return value ? {work:value} : {};
}

// Null while what the capture gave out last still counts, else the reason for
// a miss (lapsed() in frame-capture.js). Asking may end it, which tells the app
// of that first.
function lapsed({holder}) {
  try { return holder.capture.lapsed ? holder.capture.lapsed() : null; } catch (_) { return 'error'; }
}

// The rolling second of the work on a Matroska film, with the extra allowed
// as playback starts (createBudget() in frame-capture.js), is one for each
// relay: every capture of it, early or armed, after a break, a seek or a new
// permission, counts in it, and the first one that follows the film sets when
// the extra ends. It is never made again for a relay that has it, and it goes
// with that relay. Numbers only.
const budgets = new WeakMap();
function budgetOf({relay}) {
  if (!budgets.has(relay)) budgets.set(relay, createBudget());
  return budgets.get(relay);
}

function install(session, hevc) {
  const holder = {capture:null, reason:null, onEnd:null, hevc, work:null};
  holder.capture = session.relay.watch(source => createFrameCapture(Object.assign({}, source, {
    hevc,
    budget:budgetOf(session),
    onEnd(reason, summary) { holder.reason = reason; holder.work = summary || null; if (holder.onEnd) holder.onEnd(reason); }
  })));
  if (!holder.capture && !holder.reason) holder.reason = 'busy';
  return holder;
}

function forgetIndex(session) {
  endLapse(session);
  if (session.relay.forgetIndex) session.relay.forgetIndex();
}
function endLapse(session) {
  if (session.lapse) clearTimeout(session.lapse.timer);
  session.lapse = null;
}
// The origin broke off. token: the arm that ended, or null for a capture that
// had none yet.
function lapse(session, token) {
  endLapse(session);
  session.lapse = {token, timer:setTimeout(() => forgetIndex(session), CLAIM_MS)};
  if (session.lapse.timer.unref) session.lapse.timer.unref();
}

// Starts keeping video before the app, and so the player, knows the relay's
// address. Only for a session opened with that wish. Unclaimed, it ends.
function attach(session, hevc = false) {
  if (session.early || session.frames) return;
  const holder = session.early = install(session, hevc);
  if (holder.reason) { forgetIndex(session); return; }
  const timer = setTimeout(() => holder.capture.stop(), CLAIM_MS);
  if (timer.unref) timer.unref();
  holder.onEnd = reason => {
    clearTimeout(timer);
    if (reason === 'reset') lapse(session, null); else forgetIndex(session);
  };
  holder.claim = () => { clearTimeout(timer); holder.onEnd = null; };
}

// A clock that no one sets, in milliseconds.
function now() { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; }

// Asked for every part and the confirmation, since a timer may be late itself.
// More time left than there ever was means that the clock went back.
function expired({until}) { const left = until - now(); return !(left > 0 && left <= ANSWER_MS); }

function release(frames) {
  if (!frames.answer) return;
  const {timer, gone} = frames.answer;
  clearTimeout(timer);
  frames.answer = null;
  if (gone) gone();
}

function arm(session, message) {
  if (session.frames) {
    session.frames.replaced = true;
    session.frames.holder.capture.stop(); // it is told that it ended
  }
  endLapse(session);
  let holder = session.early;
  const hevc = !!message.payload && message.payload.hevc === true;
  session.early = null;
  // Begun under another permission: it starts over with nothing.
  if (holder && holder.hevc !== hevc) { if (!holder.reason) { holder.claim(); holder.capture.stop(); } holder = null; }
  if (holder && !holder.reason) holder.claim();
  else if (!holder || holder.reason === 'stopped' || holder.reason === 'reset') holder = install(session, hevc);
  if (holder.reason) {
    forgetIndex(session);
    tell(message, Object.assign({returnValue:false, errorText:'Frames unavailable', reason:holder.reason}, work(holder), proof(session)));
    return;
  }
  const frames = session.frames = {token:message.uniqueToken, id:randomBytes(16).toString('hex'), holder, answer:null, canceled:false, replaced:false, armed:false};
  holder.onEnd = reason => {
    release(frames);
    if (session.frames === frames) session.frames = null;
    if (reason === 'reset') lapse(session, frames.token); else if (!frames.replaced) forgetIndex(session);
    if (frames.canceled) return;
    // Its own end before it was armed, such as a header that took too long on
    // its last try, is a refusal like one at once.
    if (!frames.armed && !frames.replaced && reason !== 'reset') tell(message, Object.assign({returnValue:false, errorText:'Frames unavailable', reason}, work(holder), proof(session)));
    else tell(message, Object.assign({event:'end', reason}, work(holder)));
  };
  // Of a Matroska file only once its header was read: whether the pictures are
  // for the Mac is known then. If it ends first, that is a refusal (above).
  holder.capture.set(() => {
    if (session.frames !== frames || frames.canceled) return;
    frames.armed = true;
    tell(message, Object.assign({event:'armed', arm:frames.id}, remote(holder) ? {remote:true} : {}, work(holder), proof(session)));
  });
}

// The subscription with this token is over.
function disarm(session, token) {
  const frames = session.frames;
  if (session.lapse && session.lapse.token === token) forgetIndex(session);
  if (!frames || frames.token !== token) return;
  frames.canceled = true;
  frames.holder.capture.stop();
}

function sendPart(message, frames, fields) {
  const answer = frames.answer, part = answer.next++, from = part * PART;
  const data = answer.data.toString('base64', from, Math.min(answer.data.length, from + PART));
  if (answer.next === answer.parts) answer.data = null;
  tell(message, Object.assign({status:'hit', id:answer.id, part, data}, fields));
}

// A new question. The answer before it is over, whatever comes of this one.
function find(frames, seconds, wanted) {
  release(frames);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 1e6) return {reason:'range'};
  if (remote(frames.holder) !== wanted) return {reason:'codec'};
  try { return frames.holder.capture.take(seconds); } catch (_) { return {reason:'error'}; }
}
function hold(frames, fields) {
  const answer = frames.answer = Object.assign({next:0, timer:null, until:now() + ANSWER_MS, gone:null}, fields);
  // The timer is there to let go of the video if nobody asks again.
  answer.timer = setTimeout(() => { if (frames.answer === answer) release(frames); }, ANSWER_MS);
  if (answer.timer.unref) answer.timer.unref();
  return answer;
}

// The same question for HEVC, from scene-facts.js on behalf of the app: {arm, id,
// seconds}. Gives {reason} or what the capture found, with lapsed(), which says
// why the arm, the question or what was found counts no more, or null: asked
// before the video leaves. And ready(), which says whether all of them still
// count once the picture is back, and lets {confirm} follow. gone() is called
// at once if they end before that, but not for what these two find: the
// answer is let go then.
function still(session, {arm:id, id:request, seconds}, gone) {
  const frames = session && session.frames;
  if (!frames || id !== frames.id) return {reason:'stale'};
  const found = find(frames, seconds, true);
  if (found.reason) return found;
  const answer = hold(frames, {id:request, data:null, parts:1, gone});
  const late = () => {
    const told = answer.gone;
    answer.gone = null;
    const reason = frames.answer !== answer || expired(answer) ? 'stale' : lapsed(frames);
    if (!reason) answer.gone = told; else if (frames.answer === answer) release(frames);
    return reason;
  };
  return Object.assign(found, {lapsed:late, ready() {
    answer.gone = null;
    if (late()) return false;
    answer.next = 1;
    return true;
  }});
}

// Always answers, once. {seconds} asks for the picture at that time and gets
// the first part of its video, {part} each next one in turn, and {drop} says
// that the rest is not wanted. A new question replaces the answer before it.
//
// {confirm} asks whether the picture made from the whole answer may be used.
// Yes, once, if the arm is still the current one, no question came after this
// one, every part was collected, and the answer has not run out. The video
// itself is let go with the last part. Only the number is remembered.
function frame(session, message) {
  const frames = session && session.frames, {arm:id, id:request, seconds, part, drop, confirm} = message.payload;
  const miss = reason => tell(message, {status:'miss', id:request, reason});
  if (!frames || typeof id !== 'string' || id !== frames.id || !Number.isSafeInteger(request) || request < 1) { miss('stale'); return; }
  if (frames.answer && expired(frames.answer)) release(frames);
  if (seconds === undefined) {
    const answer = frames.answer;
    if (!answer || answer.id !== request) { miss('stale'); return; }
    if (drop === true) { release(frames); miss('dropped'); return; }
    if (confirm === true) {
      const collected = answer.next === answer.parts;
      release(frames);
      const late = collected ? lapsed(frames) : 'stale';
      if (late) miss(late); else tell(message, {status:'confirmed', id:request});
      return;
    }
    if (!answer.data || part !== answer.next || part === answer.parts) { release(frames); miss('stale'); return; }
    const late = lapsed(frames);
    if (late) { if (frames.answer === answer) release(frames); miss(late); return; }
    sendPart(message, frames);
    return;
  }
  const found = find(frames, seconds, false);
  if (found.reason) { miss(found.reason); return; }
  const answer = hold(frames, {id:request, data:found.data, parts:Math.ceil(found.data.length / PART)});
  sendPart(message, frames, {codec:found.codec, description:found.description.toString('base64'), width:found.width, height:found.height,
    sizes:found.units.map(unit => unit.size), stamps:found.units.map(unit => unit.stamp), target:found.target, seconds:found.seconds,
    bytes:found.data.length, parts:answer.parts, partBytes:PART});
}

module.exports = {attach, arm, disarm, frame, still};
