'use strict';
// The real program for local picture clues, built from its source. Runs only
// on a Mac with Apple's command line tools and is skipped elsewhere.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { build, programIn, readStill, readAnswer } = require('../companion/scene-facts/vision.js');

const skip = process.platform !== 'darwin' || spawnSync('/usr/bin/xcode-select', ['-p']).status !== 0 ? 'needs a Mac with the command line tools' : false;
// A drawing of 80 x 64 as Chrome writes it from a canvas.
const DRAWN = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCABAAFADASIAAhEBAxEB/8QAGQABAAMBAQAAAAAAAAAAAAAABQACBAYH/8QAKBAAAAUDBAEDBQAAAAAAAAAAAAECAwQFEYExNEKxURIhwQYikdHh/8QAGAEBAQEBAQAAAAAAAAAAAAAABQEEAwL/xAAkEQACAQMDBAMBAAAAAAAAAAAAAQIDBDIRMUISIXHBE0Fh8P/aAAwDAQACEQMRAD8A40PUzYNZ7MAh6mbBrPZg+4xFKuInF54GlOozReeBpTqMHMAvt5+PRYKDOzS576fU3GXY9DV9t/yEHIEporrYVbyXv0HLDt1a/gF8VTTXpengEl7leOhaJzwKy9yvHQtE54DvBDllw8ejdF3CM9BEHRdwjPQRGOtkNQ2PIQ9TNg1nswCHqZsGs9mAbjE7VcROLzwO1odGbjtIkyUEp9RXIj0R/Ry308yT9UZbUVyNZGZebXP4HoYlpSUm5v6CpxTqtv8AuxBBBAiUErtGRJbXJjJs+krmRaLL9jmYnPA9BHFTGSYqsttJWIl3IvF/f5G+2qtpwZ5jFKomi0XcIz0EQdF3CM9BEStkIQ2PIQ9TNg1nswCHqZsGs9mAbjE7VcR/6deSxVWXFHZPqIjPxe5fI9DHmEXngdpQ6yiQ2mNJWSX0lYjPRf8ARLSqotwf2FTklVaf92GxBBAiUg4ua8l+qy3EndJrsR+be3wGa7WURm1RoyvU+orGZcC/Y5mJzwN9tSaTmzzGSdRJG6LuEZ6CIOi7hGegiJWyEIbHkIepmwaz2YBD1M2DWezANxidquInF54GlOozReeBpTqMHMAvt5+PRuZqk9hPpbkrsWhK+635CDk+U6Vlvqt4L26AYUDlh36tfwC+Wppp1PTyGS9yvHQtE54FZe5XjoWic8B3ghyy4ePRui7hGegiDou4RnoIjHWyGobH/9k=', 'base64');
const END = Buffer.from([0xff, 0xd9]);

test('the real program takes a whole ordinary JPEG and refuses every other, for both tasks', { skip }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-vision-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  await build(home);
  const run = (task, input) => spawnSync(programIn(home), [task], { input, env: {}, cwd: '/', maxBuffer: 4e6 }), good = DRAWN, scan = good.indexOf(Buffer.from([0xff, 0xda])), sof = good.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(readAnswer(run('classify', good).stdout));
  const still = readStill(run('still', good).stdout);
  assert.deepEqual([still.width, still.height], [80, 64]);
  assert.ok(readStill(run('still', still.jpeg).stdout), 'what it writes is whole as well');

  const change = (at, value) => { const copy = Buffer.from(good); copy[at] = value; return copy; }, bad = { 'two pictures': Buffer.concat([good, good]), 'more behind it': Buffer.concat([good, Buffer.alloc(9)]), 'more behind it with an end': Buffer.concat([good, Buffer.alloc(9), END]),
    'more data before the end': Buffer.concat([good.subarray(0, -2), Buffer.from([1, 2, 3]), END]), 'one end too many': Buffer.concat([good, END]), 'a picture with another one inside the data': Buffer.concat([good.subarray(0, -40), good, good.subarray(-40)]),
    'progressive': change(sof + 1, 0xc2), 'extended': change(sof + 1, 0xc1), 'arithmetic': change(sof + 1, 0xc9), 'taller than its data': change(sof + 6, 96), 'less high than its data': change(sof + 6, 48), 'other shapes of the parts': change(sof + 11, 0x44),
    'tables that are not there': change(scan + 6, 0x33), 'a part of a scan': change(scan + 12, 5) };
  const length = good.length - 2 - scan;
  for (let i = 0; i < 24; i++) { const at = scan + 14 + Math.floor((length - 14) * i / 24); bad['cut at ' + at] = good.subarray(0, at); bad['cut at ' + at + ' with an end'] = Buffer.concat([good.subarray(0, at), END]); }
  for (const at of [3, 4, 5]) bad[`the last ${at - 2} bytes missing`] = Buffer.concat([good.subarray(0, -at), END]);
  for (const [name, input] of Object.entries(bad)) for (const task of ['classify', 'still']) {
    const { status, stdout, stderr } = run(task, input);
    assert.deepEqual([status, stdout.length, stderr.length], [1, 0, 0], task + ': ' + name);
  }
});
