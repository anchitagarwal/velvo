// SPDX-License-Identifier: GPL-3.0-or-later
// What run-scene-vlm.cjs needs to read its command line and to wait for programs
// that may never start. Loading it does nothing. Tested in
// tests/scene-vlm.test.cjs, which needs neither the model nor Chrome.
'use strict';
const path = require('node:path');

const USAGE = 'Usage: node tools/browser-fixture/run-scene-vlm.cjs <interpreter> <lab> [--screenshots <directory>]';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// {orphan, interpreter, lab, home, shots}, or null if it is anything else. shots
// is null, and no picture is kept, unless a folder is named for it. home: only
// for the service in a process of its own, which never takes any.
function options(given) {
  const orphan = given[0] === '--orphan', [interpreter, lab, ...rest] = given.slice(orphan ? 1 : 0), named = value => typeof value === 'string' && value !== '' && !value.startsWith('-');
  if (!named(interpreter) || !named(lab)) return null;
  if (orphan) return rest.length === 1 && named(rest[0]) ? {orphan, interpreter, lab, home: rest[0], shots: null} : null;
  if (!rest.length) return {orphan, interpreter, lab, home: null, shots: null};
  return rest.length === 2 && rest[0] === '--screenshots' && named(rest[1]) ? {orphan, interpreter, lab, home: null, shots: path.resolve(rest[1])} : null;
}

// The next program in the list after the first had, once it is there. Fails if
// the look that should start it is over before, or after ms.
async function begun(spawned, had, looking, ms = 15000) {
  const from = performance.now();
  let over = false;
  const stop = () => { over = true; };
  looking.then(stop, stop);
  while (spawned.length <= had) {
    if (over) throw new Error('The look was over before the model was started.');
    if (performance.now() - from > ms) throw new Error('The model was not started in time.');
    await pause(5);
  }
  if (!Number.isInteger(spawned[had].pid)) throw new Error('The model could not be started.');
  return spawned[had];
}

// The one number that a child says on its stdout. If it ends, fails or says
// anything else before, or nothing for ms, it is killed and this fails.
function pidFrom(child, ms = 60000) {
  return new Promise((resolve, reject) => {
    let text = '', timer = null;
    const settle = (why, pid) => {
      clearTimeout(timer);
      child.stdout.removeListener('data', heard);
      child.removeListener('close', ended);
      if (!why) { resolve(pid); return; }
      child.kill('SIGKILL');
      reject(new Error('The service of its own ' + why + '.'));
    };
    const heard = part => {
      text += part;
      const match = /^([1-9]\d{0,9})\n$/.exec(text);
      if (match) settle(null, +match[1]); else if (text.length > 11 || text.includes('\n')) settle('said something else');
    };
    const ended = () => settle('ended before the model was started');
    child.stdout.on('data', heard);
    child.once('close', ended);
    child.once('error', () => settle('could not be started'));
    timer = setTimeout(() => settle('did not start the model in time'), ms);
  });
}

module.exports = {USAGE, options, begun, pidFrom};
