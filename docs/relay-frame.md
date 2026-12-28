# One paused picture from video already delivered

Status: experimental, tested offline and in Chrome, **not on the C3**. Scene facts uses it, and only with a permission of its own that is **off by default**: **Keep video in memory for the picture**. Without it the app asks for nothing here, and the service does not even load the code.

It answers one question: which picture does the file show at the time the player is paused at? The answer is one small JPEG or nothing. It comes only from bytes that Velvo's own relay already handed to native playback. The screen and the video element are never read, and the provider is never asked.

## Parts

| File | Role |
|---|---|
| `service/avc-track.js` | Reads the one video track from index bytes the relay holds, or names the reason it will not. Finds the sample shown at a time |
| `service/avc-mkv.js` | The same for a Matroska file, from the header the relay holds, and follows its blocks from the first cluster on |
| `service/frame-capture.js` | Keeps whole compressed video samples in a ring of 24 MiB and gathers what one picture needs |
| `service/frame-session.js` | Who may keep video and collect an answer: arms, parts, expiry |
| `service/index.js` | Two private Luna methods, `frames` (a subscription) and `frame`, and the wish `frames: true` on `open` |
| `service/vod-relay.js` | `relay.watch(create)`: hands over bytes once playback's socket accepted them, and now says when the origin broke off (`reset`), how much of the index is there (`index`) and whether all its bytes are one named copy from one address (`single`) |
| `app/js/relay-frame.js` | `A.relayFrame.arm`: transport, WebCodecs, JPEG, guards. ES5 |
| `app/js/vod-relay.js` | Optional last argument `keepFrames` of `A.openVodRelay` |
| `app/js/player.js` | The only caller. Decides when video is kept, for what, and until when, and asks for the one picture |
| `app/js/scene-facts.js` | The permission (`A.sceneFacts.keeps`), its place in the panel, and when a picture is asked for and sent |

The relay has a single place for a watcher. Speech sync uses the same one, so the two cannot run together: the second is refused (`busy`).

## In the app

**Permission.** It is stored for the profile next to those of Scene facts, as `keep`. It counts only while the Mac is paired, its providers are the ones agreed to, one of them analyzes pictures, and web research and the picture are permitted. Dropping any of these drops it, and it has to be allowed again. It is offered in the panel and in the settings below a permitted picture, and only where WebCodecs exists. It never goes to the Mac.

**What is kept.** Only for a movie or episode that Scene facts can identify, that plays through the relay as an MP4 with its index in front, or as an MKV. An MKV gives pictures only while it is watched from its beginning without a seek ([why](#matroska)). Browsing, previews of details, live TV and direct playback keep nothing. With the permission the wish goes along when the player opens its relay, and the player arms just before it sets the address. It waits for neither.

**When it ends.** The session is bound to the video element, load, address, relay, title and copy, sound track, media number, account, profile and the very permission.

| What happens | What follows |
|---|---|
| Any seek, another sound track or media number | A new, empty session on the same relay. Before the seek to a saved place it starts first |
| Another title or episode, reconnecting, any playback error, leaving, another account or profile, permission or pairing withdrawn | The end. After reconnecting playback is direct, without a relay |
| The origin broke off (`reset`) | A new, empty session, at most 20 times for one relay |
| Any other refusal | The end for this relay |
| Permission withdrawn while the relay opens | What was kept from the opening on is taken over and dropped at once |

Withdrawing a permission acts at once. An account or profile that changes without a word is noticed at the next time update, or within 10 s while paused, and before any picture is used.

**The question.** Only a press of Scene facts asks, after the Mac has confirmed itself and its providers, and only if the answer is not remembered. The clock is read once, right after the player was told to pause. That one moment is in the request, is what the answer is remembered for, and is what the picture has to show. If the clock is anywhere else later, by however little, there is no picture. Up to half a second the panel still stands for the scene and the facts are looked up without one. Beyond that it is out of date. The same goes for the sound tracks: how many the TV lists, their ids and which are enabled is compared from the press, and from the start of the session, until the picture is handed over. None enabled is not taken for the first one. A film without sound and a TV that lists no tracks are fine, as long as that stays so.

The three-second picture budget includes encoding. The app checks elapsed time with `performance.now()` at delivery so changing the TV clock cannot extend the deadline. Without that clock it skips buffering and looks up facts without a picture. A miss, an error, silence or a session that ended means that the facts are looked up without one, at once and without a try with the canvas. Closing the panel, seeking, playing on or another account cancels it and nothing is sent. Once it is there, the panel, the pairing and the permissions are checked again, and the request goes out once. The JPEG's bytes are overwritten as soon as it is text for the request. The text cannot be overwritten in JavaScript. Nothing holds on to it once the request has been answered.

Without a session, so also without the permission, there is the one try with the canvas as before, for the same one moment.

**Known gaps.** A TV whose clock still moves after the pause gives no picture for that press. Whether the C3 does is unknown and would decide a lot. A permission given while paused gives no picture for that press, since nothing was kept before. The app does not end a session when it goes into the background. The service then holds it as long as the relay itself.

## Using it

```js
// Only after the viewer agreed to video being kept in memory on the TV.
closeRelay = A.openVodRelay(url, 'mp4', function (source) {
  if (!source) return;                                   // direct playback: no pictures
  session = A.relayFrame.arm(source, isCurrent, onEnd);  // returns at once, may be null
  video.src = source;                                    // never waits for the arm
}, true, resumeAt, onInvalidResume, true);               // keep from the first byte

// The player is paused and the viewer asks.
cancel = session.capture(video.currentTime, stillPausedAtTarget, function (picture) {
  if (!picture) return;                                  // go on without one
  // picture: {jpeg: Uint8Array, width, height, ptsSeconds, dispose()}
});
```

**The caller owns consent.** Keeping video in memory and sending a picture off the TV are two separate permissions. This code takes the first as given when it is called and knows nothing of the second.

**`isCurrent`** has to cover the relay, account and profile, title, copy, tracks and the load, and must never become true again after it was false. Account and profile are compared here as well. Once it is false, or throws, the session is over for good.

**`stillPausedAtTarget`** has to be true only while the player is paused, not seeking, and at the very time that was passed. It is asked before the question, at each reply, before the picture is made and right before `done`.

**Session.** From `arm` until `stop`, until the relay closes, or until the origin breaks off under playback. Call `stop` on a seek, reconnect, change of owner, withdrawn consent and exit. It cancels the subscription, and the service then drops everything it kept. After a seek, arm again on the same relay, before the seek is sent. The new session starts with nothing.

**Capture.** One question. `done` comes once, never before `capture` returned, with a picture or null. It does not come after `cancel` or `stop`, or if a guard no longer holds. A newer question makes the one before it null, even when its picture was finished and only waiting to be handed over. Nothing hangs: an arm not answered in 4 s, a reply not in 3 s and a whole question not done in 8 s are null.

**The service has the last word.** When the JPEG is ready, the app asks once more: does this arm still count, and is this still its newest question? Only a yes hands the picture over, at once. Anything else is null: the relay has closed, a newer arm or question came, the origin broke off, not all parts were collected, 10 s have passed, it was asked before, or no reply came. Without this, a relay that had closed while the JPEG was made could still give a picture, because the notice of the ended subscription was on its way.

What remains is a race that two processes cannot avoid. The answer is true at the moment the service gives it. If the arm ends right after that, the yes may arrive before the notice, and the picture is given. That lasts as long as the reply takes, 3 s at the very most. A caller that must not use a picture after its relay closed has to say so itself through `isCurrent`, which is asked after the reply.

**Bytes.** The JPEG belongs to whoever got it. `stop` does not touch it, so a caller that loses consent has to call `dispose`, which overwrites it. A picture that was made and can no longer be given out is overwritten here.

### Who watches what

| Change | Noticed by |
|---|---|
| Seek, new load, other title, copy or track, withdrawn consent, exit | The caller, through `isCurrent` and `stop`. Nothing here can see them |
| Playback resumed, or the clock moved off the paused time | The caller, through `stillPausedAtTarget` |
| Account or profile | The caller, and compared here |
| Origin broke off or answered from another address, too much work, a newer arm, relay closed | The service. It ends the arm, says so on the subscription, and refuses to confirm a finished picture |
| Newer question, canceled question, late replies, pictures and JPEGs | The client. Arm and question are checked again at the moment of handing over |

### When the origin breaks off

As soon as the relay sees the break, and before it pauses or connects again, the arm ends: its answer is released, the kept video is dropped and the app gets `{event: 'end', reason: 'reset'}`. An open question becomes one null. Every later message with the old id is refused as stale, also when that notice got lost. Playback goes on as before.

A new arm may start at once, even during the pause. It sees nothing that was written for the old one, not even a write that was still waiting for the player, and a further failed attempt does not end it. **The client does not arm again by itself.** It tells the caller through `onEnd('reset')`, once, and the player then arms again. After any other end or a refusal `onEnd(null)` comes instead. Both may be late or get lost, so silence proves nothing.

The relay notices a break only when it wants to read on. While the player is full, as in most pauses, that is after playback resumes. The kept video stays usable until then, which is safe since all of it is one copy (below). It also means that **a pause of more than 30 s usually ends the arm when playback resumes**, because the relay's own timeout closes the idle origin connection.

### When to begin

- **At opening, with `keepFrames`.** The service begins before it tells the app the relay's address, and nobody waits. The first arm for that relay takes this over. If none comes within 15 s it is dropped.
- **With `arm` alone.** The message races the player's first read. If it loses, the first group of pictures of an MP4 lacks its start and gives nothing. The next group is complete. An MKV then gives nothing at all, since it needs every byte from its first cluster on, unless the player reads that again. A relay prepared while browsing can only be joined like this.
- **When the viewer asks and is already paused.** Too late. Nothing was kept, so the answer is null unless playback goes on.

**No sound is kept, and nothing at all before it is certain what is video.** For an MKV the header the relay holds tells, and the blocks do from the first cluster on ([Matroska](#matroska)). The rest of this section is about MP4. There it takes the whole index, read and checked, and the place of the media data. Until then bytes go by uncopied. While waiting, only the header of the one box being passed is held, 16 bytes at most, and of the media data two numbers. Afterwards only samples of the video track are copied.

| Index of an MP4 | First group with `keepFrames` |
|---|---|
| Within the first 64 KiB, also when remembered from an earlier opening | Kept |
| Longer, fetched by playback itself | Missing, since its start arrives with the last piece of the index. The next group is kept, or a later one if the index takes long to read |
| Longer, remembered whole or in part from an earlier opening | No pictures for that relay (`no-validator`), see below |

## When there is a picture

All of this has to hold, or the answer is null. A nearby picture is never given instead. What is said of the file, its index, tables, timeline and lengths is about MP4. For those of an MKV see [Matroska](#matroska). One copy, one address, video, slices, decoder and JPEG are the same for both.

- **One copy:** the origin's first answer names the file with a strong `ETag`: quoted, not empty, not weak. The relay already refuses any later answer whose tag differs. Without such a tag nothing is kept (`no-validator`), even if length and date match.
- **One address:** a tag says something only about the address that gave it. Every answer the relay uses has to come from the very address its first one came from after all redirects, down to the query. That covers playback's ranges, retries, prepared ranges and reads by the app. If one differs, the arm ends (`resource`) before a byte of it is used, and this relay takes no other. Playback uses the answer as before. The addresses are only compared in the relay's memory, never kept longer, sent or logged.
- **One index:** each opening reads the first 64 KiB again and compares them, so an index within them is proven, and with it the place of the media data. Of a longer one remembered from an earlier opening, the rest may have come from another address. It is good enough for playback, as before, and not for pictures.
- **File:** MP4 with the whole index at its front, up to 16 MiB, not fragmented. Exactly one video track, enabled, not rotated.
- **Whose bytes:** before anything is copied, every track, not only the video, has to say in full where its media lies: one data reference within the file, sizes, runs and places of its chunks, all inside the one `mdat` after the index. No chunk may share a byte with one of the video (`overlap`). A track whose tables are missing or incomplete, or whose media is in another file, means no pictures. Only the tables are read for this. No sound is.
- **Said once:** what the tables say has to be said in one way, in every track, also in one without media. No table may be there twice, even if both agree. Sizes have to be in `stsz`: any `stz2` is refused, next to it or alone. Places are in `stco` or `co64`, not both. A table has exactly the rows it counts, and one size for all samples comes without a list. No such table may lie next to `stbl` or directly in the media, the track, the movie or the file. Readers differ in which of two they believe, so the player could take for sound what is taken for video here.
- **Video:** clear H.264 (`avc1`), Constrained Baseline, Main or High, 4:2:0, 8 bits, progressive, square pixels, at most 4096 × 2304. One sequence and up to eight picture parameter sets that belong together. Those inside the media must equal the declared ones.
- **Timeline:** the first picture at zero (within 1 ms), at most one plain edit that hides up to 0.25 s of reordering and ends within 0.25 s of the track. Uneven durations and any timescale of the media are fine. At most 500,000 samples.
- **Declared lengths:** the file states three, and all have to fit its samples. The media has to last beyond the start of its last picture, and no longer than its samples add up to, in the order decoded or as shown (ffmpeg states one, others the other). The track has to be as long as its edit, or without one as its media. The movie has to be at least as long as that, and longer only as far as another track's own samples and delay reach. The last two may be off by one unit of the movie, for rounding, and that unit has to be 10 ms or less. Zero and "unknown" are refused.
- **Time:** the picture whose interval, up to the next one *as shown*, holds the paused time. Never one that starts later, however close. Within 0.5 ms of a change of picture, on either side, there is no answer. Only the very number a picture starts at belongs to it, as after a seek to a whole second.
- **End:** nothing at or after the end of the edit, or any of the declared lengths if that comes earlier. The last picture shown lasts for its own duration and not beyond the media, whichever is earlier. With uneven durations and reordering that can cost its last moments.
- **Group:** the picture and all before it in decoding order, back to an IDR picture, complete, each a sound chain of units with one whole picture. A sample listed for seeking that is not an IDR picture does not count as a start. At most 360 pictures and 8 MiB.
- **Slices:** the header of each slice is read to its end with the parameter set it names, and has to make sense. An IDR picture has to be one that others refer to, with intra slices only. A slice of any kind with fewer bytes than the blocks it covers can possibly take is refused: with arithmetic coding 0.1 bits a block in intra slices and 0.031 in others, where each block at least has to say that it is skipped. At 720p that is about 14 bytes for a picture that only repeats the one before. The shortest ones x264 makes of a black film, at five sizes up to 4K, pass.
- **One picture in a sample:** its slices follow each other and have the same parameter set by number, frame number, IDR number, place in the order shown (the number or the steps, for both halves of the picture where they are given) and the same changes to the pictures kept. All of them are referred to by others, or none is. If one says that all slices are of its type, they have to be. After the first slice only more slices and filler may follow. A delimiter, parameter set or message there begins another picture, even if it repeats an earlier one. Before the first slice there may be one delimiter, not necessarily first, since ffmpeg puts x264's note about itself before it.
- **Decoder:** every picture sent has to come out, once, in the order shown, with its own time and the declared size. All others are closed at once. The whole group is flushed before the picture is used.
- **JPEG:** its shape kept, within 320 × 180, never enlarged. At most 70 KiB (71,680 bytes), and at most 96 KiB as a data URL with its prefix. Both the stated and the real size are checked, and its first and last bytes. Larger is null, not a second try with less quality.

A read elsewhere in the file changes nothing: samples are kept by their place in the file, and players read elsewhere without seeking.

## Trust boundary

- Only `io.github.ftanborn.velvo` is answered, compared exactly as for `open`. The bus states the sender.
- `frames` has to name the full address of the relay that is open, with its random path. Each arm gets a random id. `frame` needs that id. A newer arm ends the one before, and canceling an old one cannot touch the newer.
- `frame` takes a time, the number of the next part, or a request to drop the answer. There is no way to ask for a place or range in the file, and the reply holds no address, position, title or token. There is no HTTP route.
- One message holds at most 256 KiB of video (about 350 KB as text). The app fetches one part after the other, so one is in flight. An answer not collected within 10 s is dropped.
- The index and media are treated as hostile. Tables are checked in slices of 8,192 entries and can be given up at each one.
- Nothing is stored, logged or sent. `stats()` holds counts, bytes and milliseconds.

## Limits on work and memory

| | Limit |
|---|---|
| Compressed video kept (the ring) | 24 MiB, in blocks of 1 MiB, oldest out first. An experimental limit |
| Before the index is read | No media |
| Index tables | 12 bytes a sample, 6 MB at most, and up to 2 MB for chunk runs |
| One answer, a copy of its own | 8 MiB in the service, the same in the app |
| One call during playback | 8,192 samples, stops when it finds 8 ms have passed. For an MKV a call that took longer ends the capture, also when all its work was done |
| Work in a second | 40 ms, then it rests for 2 s. The third time ends it. For an MKV the first time does, and so does a call that is stopped |
| Matroska header | The first 64 KiB, as held by the relay, read at once at each arm. That is work like a call during playback: 8,192 elements at any depth, 8 ms and its part of the 40 ms. A header that takes more ends the arm (`load`) before anything is kept. Of each element after it at most 32 bytes are held |
| Matroska group | 1,024 pictures. Each one is stored and looked at when it arrives |
| Matroska bytes from elsewhere | 8 MiB in a row without the one byte that is next, then it ends (`no-anchor`) |
| Reading an index | 10 s |
| Chunks inside the decoder | 8 |
| Units walked | 128 in a sample, 4,096 for an answer, in both containers. Those of a Matroska picture also count among the 8,192 steps of a call, which ends the capture also when the last picture of the call goes too far. Of a slice only its header is read, and its length |
| Tables of the other tracks | Read once, in the same slices of 8,192 steps, with 8 bytes for each video chunk while it lasts, 4 MB at most |
| Configuration box | 4 KiB, checked before it is copied |

Bytes are copied once from a network buffer, which is then free. Playback has its bytes before the capture sees them. Whatever is skipped is missing later, never guessed. Nothing is decoded until a question is asked.

**24 MiB is the ring, not the total.** On top of it come:

- In the service: the index itself (up to 16 MiB, which the relay holds for playback anyway), its tables (up to 8 MB, 4 more while they are read), one answer (8 MiB), and one message as text (350 KB) with the bus's own copies.
- In the app: the answer again (8 MiB), each part as text and as bytes, the chunks given to the decoder, one canvas and one JPEG.
- In the decoder: decoded pictures and whatever the TV keeps for it. Unknown.

`stats().memory` counts the ring and the tables only.

## Measured offline

27 December 2026, on a Mac, with the service as it is now. The figures are from before the client got `onEnd` and the app its use of it. `run-relay-frame.cjs` passed again after that, with 28 of 28 pictures right. Synthetic, silent clips. None of this says what the C3 does.

Four numbers that are easily mixed up:

| Number | Means |
|---|---|
| Origin file reads | What the test origin read from the clip's file. The relay may not have it yet |
| Socket accepted | What the relay's socket to the player took. The capture sees exactly this, and so `stats().bytes` counts it. The player may not have read it |
| Chrome network bytes | What Chrome's network stack reported. Less than the socket took while Chrome holds back |
| Presented | The last picture Chrome says it put on screen. Not the same as the clock, and nothing the C3 is known to report |

### In Chrome

`node tools/browser-fixture/run-relay-frame.cjs` (about 3 minutes). ffmpeg draws each picture's number into it. A loopback origin with a redirect to one address for each clip and a strong `ETag` serves them, and the real service, relay, webOS library, client and WebCodecs do the rest. Only the message bus is a stand-in. Each JPEG is decoded by ffmpeg at its final 320 × 180 and its number compared with the clip's timeline. The figures are from the last of two complete runs, both with the fixes after the third review.

| Case | Pictures | Median, longest |
|---|---|---|
| 720p, 4 Mbit/s, 2 s groups, eight pauses in 40 s | 8 of 8 | 65, 92 ms |
| Uneven durations, all delivered before the pause | 5 of 5 | 98, 111 ms |
| Warm start, index within 64 KiB | 1 of 1 | 40 ms |
| 1080p, 23.976, 10 s groups | 3 of 4, the other too close to a change of picture (4 of 4 in the run before) | 135, 231 ms |
| Started at 16 s | 1 of 1 | 174 ms |
| Armed again, then a seek to a place not read yet | 1 of 1 | 97 ms |
| Seek back into what Chrome still had, armed again | 0 of 1 | 3 ms |
| 48 Mbit/s, seven pauses | 4 of 7 | 110, 126 ms, null in 2 ms |
| Armed only after everything was delivered | 0 of 1 | no traffic, null |
| Origin broke off; armed again after it | 0 of 1; 1 of 1 | 0.2 ms; 27 ms |
| Arm ended, newer arm or relay closed once the JPEG was made, notice 400 ms late | 0 of 3 | null in 92 to 94 ms |
| Every redirect signed anew: first address; next one; armed again | 1 of 1; 0 of 2 | 55 ms; under 1 ms |
| MP4 with its index at the end | refused | 0 ms |
| Decoder, reply, arm silent | null | 8.0, 3.0, 4.0 s |

- All 55 pictures of the two runs (28 and 27) had the right number and time. In each run three were compared with the clip's own picture at the same size: 1.2 to 1.5 of 255 apart on average. The JPEGs were about 2.6 KB. These clips are mostly flat, so real ones are larger.
- **Same viewing without it:** the same origin ranges (2), origin bytes (18,749,087), player requests (1) and player bytes (18,581,594). No stall and no dropped frame of 960 in either. Without the wish the service did not load the code.
- **No question caused an origin request,** hit or miss.
- **Coverage:** in the last two seconds before each pause, 14,064 of 14,409 milliseconds had a picture. The other 345 (2.4%) were too close to a change of picture.
- **The three byte counts differ.** At the first four pauses 12.75 MiB had been read from the file, the socket had accepted 11.15 and Chrome reported 7.72. The capture works from the second.
- **Work:** 4.6 ms in 40 s, at most 0.11 ms at once. Ring and tables: 18.9 MB at most, 25.2 MB on the 48 Mbit/s clip.

**The clock is not the screen.** At two of the eight pauses in the last run, and six in the one before, the last picture Chrome said it had presented was one *later* than the one its paused clock stands for. The JPEG follows the clock. It can therefore be one picture off what the viewer sees. Whether the C3 does this is unknown.

#### MKV

Added later the same day, from one complete run of the same command with everything as it is now (44 pictures right in all, 16 of them from MKV. `run-relay-frame.cjs mkv` runs this part alone). Its clips are ffmpeg remuxes of those above.

| Case | Pictures | Median, longest |
|---|---|---|
| 720p, 4 Mbit/s, 2 s groups, no sound, eight pauses in 40 s | 8 of 8 | 69, 76 ms |
| 1080p, 23.976, 10 s groups, PCM sound (repeated later, see below) | 4 of 4 | 212, 217 ms |
| All delivered before the pause | 4 of 4 | 73, 95 ms |
| After a seek, armed again; started at 20 s | 0 of 2 | null in 1 ms |
| 48 Mbit/s, four pauses | 1 of 4, the others pushed out or not closed yet | 140 ms, null in 1 ms |
| Copied with AAC, video at 21 ms; sound before zero | refused (`start`) | 0 ms |
| Uneven durations, in block groups | refused (`blocks`) | 0 ms |

- **Same viewing without it:** one origin request and one player request of 18,469,468 bytes each way. No stall, no dropped frame of 960. No question caused a request.
- **Coverage:** 13,323 of 14,408 milliseconds had a picture. The other 1,085 (7.5%) were too close to a change, three times as many as in the MP4, as the margin is three times as wide.
- **Work:** 9.5 ms in 40 s, at most 0.6 ms at once. Ring: 18.9 MB at most, 25.2 MB at 48 Mbit/s.
- At six of the eight pauses Chrome had presented the next picture already, as above.
- **A long group closes late.** At 11.3 s in the 1080p clip there was a picture in one run and none in another (`missing`): its group ends at 20.9 s, and Chrome had once read that far and once not. The fixture now pauses at 5.5, 9.9, 17.5 and 19.9 s and waits up to 15 s for the group to close. That row is from the MKV part alone, repeated after the fixes for overlapping groups, further seek heads and counted units. The other figures here are from before them.

### In the whole app

`node tools/browser-fixture/run-scene-frames.cjs` (about 45 s). The real app plays the 720p clip in Chrome, and Scene facts is opened with the remote's keys at 2, 5 and 9 s, again after a seek to 30 s, and once more after the permission was withdrawn. The Mac is invented. ffmpeg reads the number in the picture of each request.

| | Kept | Not permitted |
|---|---|---|
| Pictures with the number of the paused clock | 4 of 4 | none asked for |
| After the permission was withdrawn | none, nothing asked | |
| From the Mac's reply to the request, with the picture | 58 to 79 ms | 6 to 18 ms, without one |
| Origin requests, player requests | 3, 2 | 3, 2 |
| Stalls, dropped pictures | 0, 0 | 0, 0 |

The last of three runs, all passing, with one easy clip on a Mac.

### In the service alone

`node tools/perf/relay-frame.cjs`. Films as fast as loopback goes, in a process of their own, twice each without and with the capture:

| | Without | With |
|---|---|---|
| 57 MiB at 4 Mbit/s: peak memory of the process | 127, 141 MiB | 148, 145 MiB |
| 286 MiB at 40 Mbit/s: peak memory of the process | 157, 160 MiB | 183, 185 MiB |
| Longest pause of the event loop | 0.2 to 1.0 ms | 1.1 to 2.0 ms |
| Speed at 40 Mbit/s | 2,444, 2,541 MiB/s | 2,337, 2,355 MiB/s |

Gathering an answer of 239 pictures and 7.4 MiB took 0.9 ms, at most 7.6. That happens while the player is paused.

The same later that day for MKV, four times each, from two runs:

| | Without | With |
|---|---|---|
| 58 MiB at 4 Mbit/s: peak memory of the process | 127 to 131 MiB | 121 to 123 MiB |
| 287 MiB at 40 Mbit/s: peak memory of the process | 157 to 167 MiB | 170 to 195 MiB |
| Longest pause of the event loop | 0.4 to 1.9 ms | 0.6 to 2.5 ms |
| Speed at 40 Mbit/s | 2,156 to 2,462 MiB/s | 1,904 to 2,183 MiB/s |
| Work of the capture, whole film at 4 and at 40 Mbit/s | | 9 to 13 ms, 15 to 18 ms |

That is about twice the work of an MP4, since each picture is looked at when it arrives. The answer of 239 pictures took 0.2 ms, at most 1.0. A run just before these, with other work slowing the Mac to a third, reached the 40 ms in one of four MKV films, all 287 MiB of which went by in half a second. The capture ended with `load`, as intended, and playback went on. The limit counts time on the clock, so a busy TV reaches it sooner.

### Simulated: how far ahead may the player read?

The same command feeds the capture and asks for the time so many seconds behind what was fed. No player is involved.

| Film | 3 s | 10 s | 20 s | 30 s | 45 s |
|---|---|---|---|---|---|
| 4 Mbit/s, 2 s groups | 98% | 98% | 98% | 98% | 98% |
| 4 Mbit/s, 10 s groups | 98% | 98% | 98% | 98% | 52% |
| 8 Mbit/s, 2 s groups | 98% | 98% | 98% | 0% | 0% |
| 16 Mbit/s, 2 s groups | 98% | 98% | 0% | 0% | 0% |
| 40 Mbit/s, 2 s groups | 76% | 0% | 0% | 0% | - |

24 MiB are 50 s at 4 Mbit/s and 12.5 s at 16. The group of the picture has to fit as well. How far ahead the C3 reads decides whether this works for a film.

### Is 8 MiB enough? A comparison of ring sizes

Run by the lead on 27 December 2026, offline, on the draft with the digest `8508ce4e`. That is the start of the SHA-256 of the list `shasum -a 256` prints for its 18 changed and new files, sorted by path. It replaces an earlier trial with smaller rings, made before the fixes to the first drafts. **It is from before the fixes that followed the third review** and has not been repeated on them here. It says nothing about the C3.

Two synthetic clips of 32 s, 720p at 24 fps with 2 s groups, for which 4 and 18 Mbit/s were requested. The origin gave a strong `ETag` and one final address. 14 real pauses each, from 1.38 to 31.71 s. All rows of a clip stand for the same viewing: its recorded byte events were replayed for whatever Chrome did not run itself.

| Pauses, of 14 | 4 Mbit/s | 18 Mbit/s |
|---|---|---|
| **Pictures** | | |
| 8 MiB, replayed, extraction by the service | 11 | 1 |
| 24 MiB, that draft in Chrome, exact numbers in JPEGs of 320 × 180 | 13 | 11 |
| **Modeled, covered bytes only** | | |
| Newest video kept, whole group covered: 8 MiB | 12 | 1 |
| The same: 24 MiB | 14 | 12 |
| Earliest whole groups not yet played kept: 8 MiB | 12 | 4 |
| The same: 24 MiB | 14 | 11 |

- Of the four misses with 24 MiB, one in each clip was too close to a change of picture. The other two, at 18 Mbit/s, had been pushed out of the ring. Each was null in about 1 ms.
- No new origin request, dropped frame or stall. The largest JPEG had 9,224 bytes.
- At 14 of the 24 pictures, the last one Chrome said it had presented was one later.
- Ring and timing tables peaked at 15,737,872 and 25,175,056 bytes.
- In the first six pauses of the 4 Mbit/s clip the socket had constantly accepted 10,771,479 bytes, and the player had 8,084,503. In the first five of the other, 34,233,367 and 31,457,280.
- The modeled rows give no pictures and do not count times too close to a change. The last two assume the service learns the player's clock only from hints that are on their way already, about every 240 ms, and never looks ahead. There are no such hints in this code, and none are planned: at 24 MiB they gain nothing.
- So 24 MiB stay the experimental limit.

### Known from the C3

Not measured with this code. In a separate check on the C3, WebCodecs decoded 120 of 120 supplied H.264 samples. The Mac supplied packets, configuration and times itself, and the TV returned the expected pictures at two paused times in 106 and 91 ms, JPEG included, on simple 720p patterns. That shows the decoder can do it. It shows nothing about relay traffic, memory, longer groups, 1080p or real films.

## Limits

- **After a seek within what the player has already read, there is no picture** until playback reaches video fetched after the new arm. In Chrome that was up to 17 s. Keeping video across seeks would avoid it, since samples are kept by their place in the file, but it changes what `stop` promises. That needs a decision.
- A film with a high bit rate or a player that reads far ahead gives nothing. So do groups over 8 MiB, such as 10 s at 8 Mbit/s.
- **An origin without a strong `ETag` gives no pictures at all.** How many providers send one is unknown, and may be few. It decides how useful this is as much as the read-ahead does. An origin that gives one tag to two different files under one address cannot be caught.
- **An origin that signs every redirect anew loses the pictures at the first request after the opening that is redirected again.** The relay uses the first address again for 12 s. Later, a seek, a retry or a player that opens a new range asks the origin, gets another address, and it is over for this relay. Until then, as for a film read in one go, it works. Many providers sign their addresses, so this may cost as much as a missing tag. How often is unknown. Accepting an address that differs only in its signature would need to know which part that is, and is not attempted.
- **A film opened again within 5 minutes gives no pictures if its index is longer than 64 KiB,** as for most films, since the remembered index cannot be proven. The service would have to read it again, which costs requests and time that playback does not need.
- Bytes that no track claims cannot be told from video if the video's own table points at them and nothing contradicts it.
- **Damage inside a slice is not noticed here.** Only headers and lengths are read. The least length catches a picture that is as good as empty, and nothing else: at 720p some 14 bytes of nonsense pass for a repeated picture. If the data is wrong or cut short, and its length still adds up, the decoder may report it or may hide it by filling in from nearby pictures. Then a picture with the right time shows wrong content. The player got the same bytes. What the C3's decoder does with such data is unknown.
- **Some undamaged files are refused for the length they declare** (`timing`). ffmpeg 8.1.2 gave a file made with x264's usual settings (B pictures that others refer to) one picture more of media than its samples add up to. That was so for each of its `testsrc2` clips tried with those settings at 360p and 720p, for none of a fractal or of noise, and for none of the clips above. How many real films it concerns is unknown. The answer is null, never a wrong picture. The rule is older than the last fixes and was left as it is.
- Files that break the rules for tables or samples above without harm are refused as well: spare rows, a repeated table, a message or parameter set after a slice. The samples are not decoded to find out.
- After a long pause or a break the player arms again, and pictures return only with video that arrives after that.
- Not covered in either container: HEVC, AV1, 10 bits, interlaced, `avc3`, non-square pixels, rotated, encrypted, delayed or cut tracks, lengths that are missing or contradict the samples, chunks of the video out of order, another track with incomplete tables, sizes in `stz2` in any track, two video tracks, an index at the end or over 16 MiB, direct playback without the relay. How many listings that leaves is unknown.
- What is kept from the opening on and never armed stays for up to 15 s. If the permission is withdrawn in between, the player arms and stops at once. If even that message is lost, the 15 s apply.

### Matroska

An MKV has no list of samples. What a picture is and when it is shown is known only from the elements in between, so they are followed one by one.

**How it is followed**

- From the header the relay holds, under the same rules of one copy and one address. The first cluster has to begin within its 64 KiB (`no-index`).
- From that first cluster only, by the sizes the elements declare, over the bytes the player's socket accepted. Bytes are never searched for something that looks like a start. Cues are not used to get in elsewhere.
- A byte that did not come by stops it there until that very byte does. Reads elsewhere, such as of the cues, change nothing. No time is guessed across a gap.
- Only video pictures are copied. Sound, subtitles, unknown elements and the header itself are passed over.

**What the file has to be**

- `matroska`, with one info, one track list and clusters of known size. The seek head has to agree with what is found, and may name only the usual parts of a file. One that names another seek head is refused before anything is kept, since that one could tell of ordered chapters where playback has not been yet. A further seek head after the first cluster ends the capture when playback comes to it. No linked files and no ordered chapters.
- Exactly one video track, enabled, `V_MPEG4/ISO/AVC` to the byte, not encoded or compressed by the container, square pixels, progressive or unstated (`FlagInterlaced` 0 or 2, anything else is refused), no cropping, projection, stereo or alpha. Its codec record passes the same check as an MP4's.
- No codec delay or track offset on any track, no track scale but 1.
- The first cluster and the first picture at time zero, and no block of any track before zero. No answer is given until a plain block of every sound track has come by to its last byte. One that is empty, laced, not shown or has reserved bits does not count, and one in a block group counts only if it is alone in it, once all of the group has come by. What else a group may say, even a plain duration, is not checked for sound, so it is no proof. The times of clusters need not rise, so nothing else rules out that one begins before zero.
- If a duration is declared, it is one finite positive number. A picture that begins after it ends the capture (`timing`), and nothing is shown beyond it.

**What a picture needs**

- Its group is closed: from an IDR picture, marked as a key, to the next one, which has arrived whole and lies after every picture of the group. So the end of each interval is known.
- Nothing after an IDR picture may be shown at or before it. That holds for the whole film, also when the group of that picture was lost, is unclear or left the ring. Otherwise a later picture could belong into a group that is already closed.
- Every picture of the group is one plain, unlaced simple block with one whole picture. No two have the same time.
- The paused time is more than one tick and 0.5 ms from any change of picture. At the usual tick of 1 ms that is 1.5 ms on both sides, ends included. The very start of a picture is refused too, unlike in an MP4, since its time is rounded.

**What ends it for that relay**

| Reason | Cause |
|---|---|
| `blocks` | A video block that is laced, not shown or empty, has reserved bits, or whose group says more than duration, references and priority: a new codec state, additions, discarded padding, anything unknown. Also a first picture in a block group |
| `malformed` | A video block that is not one whole picture by the rules above: damaged, two pictures, more than 128 units, parameter sets other than the declared ones |
| `timing`, `start` | Times that contradict the order of IDR pictures or the declared duration, or lie before zero |
| `layout`, `unknown-size` | A structure that contradicts itself |
| `oversized`, `load`, `no-anchor` | A picture over 4 MiB, too much work, in the header as well, too many bytes from elsewhere |

**A busy TV may lose the pictures of an MKV.** The 8 ms of a call are time on the clock, so a pause that has nothing to do with this code counts as well, and one is enough for the rest of that relay. That is on purpose: the limit on work during playback comes before the number of pictures. How often it happens on the C3 is unknown.

It does not go on at the next IDR picture after any of these, since that one could no longer be trusted to match the codec record. Only harmless surprises cost no more than their group, and the one before it if they are where that one should end: a plain picture in a block group, an unknown element in a cluster, an IDR picture without its mark.

**What that leaves out**

- **Resumed and sought films.** After a seek, a resume at a saved place, or an origin that broke off, there is no picture for the rest of that relay, unless the player reads on from the first cluster.
- A film with a sound track that has no such block, or none yet, however long it plays. Pictures begin once every sound track has had one.
- **Films with a sound track that is only ever laced,** several frames to a block, give no picture. What is in such a block would have to be read to know that it holds sound. The same goes for a sound track whose blocks all come in groups with a duration or anything else beside them.
- The last group of a film, as nothing after it says when it ends.
- Ordered chapters at the end of a file that its header does not mention are noticed only when playback gets there.
- Groups that do not fit into 24 MiB together with the start of the next. An MKV therefore reaches less far than an MP4 at a high bit rate.
- **Many ffmpeg remuxes.** By default ffmpeg 8.1.2 moves the video of a film with AAC to 21 ms, and without that shift the sound begins at -21 ms (`start`). AAC it encoded itself has a codec delay (`edits`), as Opus does. Films of uneven picture durations get block groups (`blocks`). How players place such a start on their clock is not known here, so none is guessed.
- WebM, HEVC and all that is not covered in an MP4.

As with an MP4, a miss while the session is alive is not followed by a try with the canvas. Once a file was refused there is no session, and the ordinary permitted try with the canvas is made as without this feature.

### HEVC

Looked at and declined, in both containers. The check of parameter sets, slices and order that makes an H.264 answer certain would have to be written anew for VPS, SPS, PPS and slice headers. Pictures that lead an open random access point (CRA with RASL) are dropped after a start there, so a group is not closed as it is here. Most such films are 10 bit and HDR, which a small JPEG would not show rightly without tone mapping. It could not be proven offline either: in a separate check by the lead, headless Chrome said `isConfigSupported: false` to a synthetic `hvc1.1.6.L63.90` with its record. Such files are refused (`codec`): the relay keeps no video of them. With no session left, the ordinary permitted try with the canvas remains, as it does without this feature. On the C3 that has given no picture so far.

## Check on the C3

Later, and only with separate permission for that run. One synthetic, silent, numbered clip, served from the Mac, muted, history untouched. No provider, no real film. It needs a way to start the check, reviewed on its own. Results are numbers and flags only, except the synthetic JPEGs.

Before it: this draft reviewed again, the run authorized, playback on the TV cleared, and speech capture off, since both use the same place.

1. **Which origins qualify.** Without playing anything new, count at the relay's openings how many first answers carry a strong `ETag`, and in how many relays every later answer came from the same address, as a yes or no each. No address, title or tag is recorded. If hardly any do both, stop here.
2. **Traffic, nothing decoded.** Play 60 s at 4 Mbit/s with `keepFrames`. Record `stats()`, how many bytes and seconds the socket has accepted beyond the clock at each pause, the number of ranges it asks for, the memory of the service and of the app, and stalls, against the same run without. Repeat at 10 and 16 Mbit/s. Pass: the same requests and bytes, no added stall, `limited` and `rests` 0, `maxMs` under 8. Stop here if the player reads further ahead than 24 MiB hold.
3. **Pictures.** First whether the clock read right after `pause()` is still the same a second later, since otherwise there is never a picture. Then ten pauses: early, late, just after a seek, at a whole second, and after a pause of over 30 s. Compare the numbers in the JPEGs with the clock, and with a photo of the screen for the one-picture question above. Record time to answer, messages, their size and that of the JPEGs, which have to stay within 320 × 180 and 70 KiB. Then 1080p with 10 s groups.
   The same with an MKV played from its beginning: silent or with PCM, never sought. Compare the clock with the numbers near a change of picture as well, since a player may place the start of an MKV differently.
4. **Letting go.** Stop, seek, exit, a second film, the app in the background, a decoder that is busy, and an origin that breaks off in the middle of an answer. Memory has to come back, playback has to resume each time.

The permission stays off by default after the check, whatever the result, until that is decided. A wrong number at any point ends the check. Real films and other codecs come after that, each decided separately.
