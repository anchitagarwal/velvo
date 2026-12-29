# One paused picture from video already delivered

Status: experimental, tested offline and in Chrome, **not on the C3**. Scene facts uses it, and only with a permission of its own that is **off by default**: **Keep video in memory for the picture**. Without it the app asks for nothing here, and the service does not even load the code.

It answers one question: which picture does the file show at the time the player is paused at? The answer is one small JPEG or nothing. It comes only from video that Velvo's own relay already handed to native playback. The screen and the video element are never read, and the provider is never asked.

## Parts

| File | Role |
|---|---|
| `service/avc-track.js` | Reads the one video track from index bytes the relay holds, or names the reason it will not. Finds the sample shown at a time |
| `service/avc-mkv.js` | The same for a Matroska file, from the header the relay holds, and follows its blocks from the first cluster on |
| `service/hevc-track.js`, `service/hevc-params.js` | The same for HEVC in a Matroska file: strict VPS/SPS/PPS parsing through RBSP trailing bits (mirrored in `companion/scene-facts/hevc-params.js`), what one picture is, the order shown, and the bytes that go to the Mac ([HEVC](#hevc)) |
| `service/mp4-late-index.js` | Puts the index of an MP4 together that the relay did not have at the opening, mostly since it is at the end of the file. From ranges that are read anyway |
| `service/mp4-startup.js` | For that, `boxWalk` and `walkOn`: follow the boxes of a file by their sizes, from its first byte |
| `service/frame-capture.js` | Keeps whole compressed video samples in a ring of 24 MiB and gathers what one picture needs |
| `service/frame-session.js` | Who may keep video and collect an answer: arms, parts, expiry |
| `service/index.js` | Private Luna methods: `frames` (a subscription), `frame` and, for HEVC, `sceneStill` (a subscription). The wishes `frames: true` and `hevc: true` on `open` |
| `service/scene-facts.js`, `companion/scene-facts/video.js` | For HEVC only: the way over verified TLS to the paired Mac, and the decoder there |
| `service/vod-relay.js` | `relay.watch(create)`: hands over bytes once playback's socket accepted them, and now says when the origin broke off (`reset`), how much of the index is there (`index`, `late`) whether all its bytes are one named copy from one address (`single`), and if not, whether all that playback got is of one answer (`sole`). `relay.proof()` says why, in fixed words |
| `app/js/relay-frame.js` | `A.relayFrame.arm`: transport, WebCodecs, JPEG, guards. ES5 |
| `app/js/vod-relay.js` | Optional last argument `keepFrames` of `A.openVodRelay` |
| `app/js/player.js` | The only caller. Decides when video is kept, for what, and until when, and asks for the one picture |
| `app/js/scene-facts.js` | The permission (`A.sceneFacts.keeps`), its place in the panel, and when a picture is asked for and sent |

The relay has a single place for a watcher. Speech sync uses the same one, so the two cannot run together: the second is refused (`busy`).

## In the app

**Permission.** It is stored for the profile next to those of Scene facts, as `keep`. It requires a paired Mac, unchanged settings and permission to send the picture. In local mode Apple Vision processes the picture on the Mac with web research disabled. With Wikidata it does the same, only the title is looked up on the web, and this requires permission for that as well. Cloud mode also requires web research permission and a configured image provider. Dropping any of these drops it, and it has to be allowed again. It is offered in the panel and in the settings below a permitted picture, and only where WebCodecs exists. It never goes to the Mac.

**What is kept.** Only for a movie or episode that Scene facts can identify, that plays through the relay as an MP4, wherever its index is, or as an MKV. MKV capture requires continuous data from the first cluster. After a seek it can recover if the player reads again from that cluster ([why](#matroska)). Browsing, previews of details, live TV and direct playback keep nothing. With the permission the wish goes along when the player opens its relay, and the player arms just before it sets the address. It waits for neither.

**When it ends.** The session is bound to the video element, load, address, relay, title and copy, sound track, media number, account, profile and the very permission.

| What happens | What follows |
|---|---|
| Any seek, another sound track or media number | A new session on the same relay, without any video. Before the seek to a saved place it starts first. Only a late index goes over to it, see below |
| Another title or episode, reconnecting, any playback error, leaving, another account or profile, permission or pairing withdrawn | The end. After reconnecting playback is direct, without a relay |
| The origin broke off (`reset`) | A new, empty session, at most 20 times for one relay. Not without a strong `ETag`, where it is the end ([why](#one-answer)) |
| Any other refusal | The end for this relay |
| Permission withdrawn while the relay opens | What was kept from the opening on is taken over and dropped at once |

Withdrawing a permission acts at once. An account or profile that changes without a word is noticed at the next time update, or within 10 s while paused, and before any picture is used.

**The question.** Only a press of Scene facts asks, after the Mac has confirmed itself and its providers, and only if the answer is not remembered. The clock is read once, right after the player was told to pause. That one moment is in the request, is what the answer is remembered for, and is what the picture has to show. If the clock is anywhere else later, by however little, there is no picture. Up to half a second the panel still stands for the scene and the facts are looked up without one. Beyond that it is out of date. The same goes for the sound tracks: how many the TV lists, their ids and which are enabled is compared from the press, and from the start of the session, until the picture is handed over. None enabled is not taken for the first one. A film without sound and a TV that lists no tracks are fine, as long as that stays so.

The three-second picture budget includes encoding. The app checks elapsed time with `performance.now()` at delivery so changing the TV clock cannot extend the deadline. Without that clock it skips buffering and looks up facts without a picture. A miss, an error, silence or a session that ended means that the facts are looked up without one, at once and without a try with the canvas. Closing the panel, seeking, playing on or another account cancels it and nothing is sent. Once it is there, the panel, the pairing and the permissions are checked again, and the request goes out once. The JPEG's bytes are overwritten as soon as it is text for the request. The text cannot be overwritten in JavaScript. Nothing holds on to it once the request has been answered.

Without a session, so also without the permission, there is the one try with the canvas as before, for the same one moment.

**Known gaps.** With an index that is not at the front, a permission given while a film plays counts from the next time it is played: the player has read the index by then, and nobody saw which one (`unseen`). The same goes for one that is withdrawn before the index was read and proven, and given again. A TV whose clock still moves after the pause gives no picture for that press. Whether the C3 does is unknown and would decide a lot. A permission given while paused gives no picture for that press, since nothing was kept before. The app does not end a session when it goes into the background. The service then holds it as long as the relay itself.

## Using it

```js
// Only after the viewer agreed to video being kept in memory on the TV.
closeRelay = A.openVodRelay(url, 'mp4', function (source) {
  if (!source) return;                                   // direct playback: no pictures
  session = A.relayFrame.arm(source, isCurrent, onEnd);  // returns at once, may be null. A fourth argument: see Session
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

**Session.** From `arm` until `stop`, until the relay closes, or until the origin breaks off under playback. Call `stop` on a seek, reconnect, change of owner, withdrawn consent and exit. It cancels the subscription, and the service then drops everything it kept. After a seek, arm again on the same relay, before the seek is sent. The new session starts without video. While the very same permission goes on for the same playback, pass the session before as the fourth argument, `before`, instead of stopping it first: it takes no more questions, and its subscription is canceled once the new one is answered. That is what lets a late index go over. In every other case stop it and pass nothing.

**Capture.** One question. `done` comes once, never before `capture` returned, with a picture or null. It does not come after `cancel` or `stop`, or if a guard no longer holds. A newer question makes the one before it null, even when its picture was finished and only waiting to be handed over. Nothing hangs: an arm not answered in 4 s, a reply not in 3 s, a confirmation not in 1 s and a whole question not done in 8 s are null.

**The service has the last word.** When the JPEG is ready, the app asks once more: does this arm still count, and is this still its newest question? Only a yes hands the picture over, at once. Anything else is null: the relay has closed, a newer arm or question came, the origin broke off, not all parts were collected, 10 s have passed, it was asked before, or no reply came. Without this, a relay that had closed while the JPEG was made could still give a picture, because the notice of the ended subscription was on its way.

The service decides in one step. Once an arm has ended there, for a second answer or anything else, no confirmation is given for it any more. Here a yes is refused if the end, a newer question or the caller's own change of mind is known already.

What remains is a race that two processes cannot avoid. The answer is true at the moment the service gives it, and it cannot be called back. If the arm ends right after that, the yes may arrive before the notice, and the picture is given. It rests only on what had been proven by then. The app takes a yes only within 1 s of asking, by `performance.now()` when the reply is there, and not only by a timer, which may be late itself after the page stood still. Without that clock there is no picture. This limits how old a yes can be. It does not close the gap. A caller that must not use a picture after its relay closed has to say so itself through `isCurrent`, which is asked after the reply.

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

All of this is about a file with a strong `ETag`. Without one the reason is `interrupted`, `onEnd(null)` comes, and a new arm is refused ([One answer](#one-answer)).

For a file with a strong tag the relay acts on a break only when it wants to read on. While the player is full, as in most pauses, that is after playback resumes. The kept video stays usable until then, which is safe since all of it is one copy (below). It also means that **a pause of more than 30 s usually ends the arm when playback resumes**, because the relay's own timeout closes the idle origin connection.

### When to begin

- **At opening, with `keepFrames`.** The service begins before it tells the app the relay's address, and nobody waits. The first arm for that relay takes this over. If none comes within 15 s it is dropped.
- **With `arm` alone.** The message races the player's first read. What it costs to lose depends on the file. An MP4 with its index at the front lacks the start of its first group of pictures, which gives nothing. The next group is complete. With an index that is not at the front, there are no pictures at all if the player read any of it before the arm (`unseen`, below). An MKV gives nothing at all either, since it needs every byte from its first cluster on, unless the player reads that again. A relay prepared while browsing can only be joined like this.
- **When the viewer asks and is already paused.** Too late. Nothing was kept, so the answer is null unless playback goes on.

**No sound is kept, and nothing at all before it is certain what is video.** For an MKV the header the relay holds tells, and the blocks do from the first cluster on ([Matroska](#matroska)). The rest of this section is about MP4. There it takes the whole index, read and checked, and the place of the media data. Until then bytes go by uncopied. While waiting, only the header of the one box being passed is held, 16 bytes at most, and of the media data two numbers. Afterwards only samples of the video track are copied.

| Index of an MP4 | First group with `keepFrames` |
|---|---|
| Within the first 64 KiB, also when remembered from an earlier opening | Kept |
| Longer, fetched by playback itself | Missing, since its start arrives with the last piece of the index. The next group is kept, or a later one if the index takes long to read |
| Longer, remembered whole or in part from an earlier opening | No pictures for that relay (`no-validator`), see below |
| At the end of the file (late) | Whatever the player reads before the index is missing. In Chrome that is the first two to four seconds of a 4 Mbit/s clip, which it does not read again |

## An index that is not at the front

The relay finds the index of an MP4 at its opening only in front of the media and within limits. For any other it says `frontIndexed: false`, holds nothing, and hands every range through. Until December 2026 such a file gave no pictures.

**Where it comes from.** A player has to read the index to play the file at all, and the app reads it once more through the relay for the names of the sound and subtitle tracks (`A.probeMP4`). `mp4-late-index.js` looks at both. It asks for nothing, waits for nothing and holds nothing back. That does not make the traffic the same to the last byte, see the measurements below.

**How it is found.** Never by looking for its name, which may occur anywhere in the media. The first box starts at the first byte of the file, and each says how long it is. The opening's first 64 KiB usually hold the header of the media data box, and so tell where the next one starts. Of those 64 KiB the relay keeps the headers of the boxes, 8 or 16 bytes each, and a SHA-256 of the beginning of the index if that starts there, as it does in a very short file. No media, and nothing else of the index. This is done for every such MP4, with or without the permission, and stays until the relay closes. All else is loaded and runs only with it.

**When it counts.** All of this, or there is no picture:

- `ftyp` first, one `mdat` and one `moov`, in either order. Besides them only `free`, `skip`, `wide` and `uuid`. Any second one, a fragment (`fragmented`) or a box of another kind is refused, and so are more than 64.
- The boxes add up to the exact end of the file. If a box follows the index, its header has to have been read as well. If nobody reads it, there is no picture.
- The index is there from its first to its last byte, 16 MiB at most (`oversize`). Its parts may come in any order, up to 64 apart from each other at a time (`pieces`). What is read twice has to be the same (`conflict`), see below.
- Every byte comes from one copy at one address, as below. The app's own reads count for this too.
- Then `avc-track.js` reads it by the very rules below. The media of every track has to lie within the one media data box. How long the index is has no say in that.

**Read again, it has to be the same.** One address, length and strong `ETag` do not prove that an origin always sends the same bytes. If two versions differ only in when pictures are shown, each is sound by itself, and the wrong one gives a wrong picture. So everything that is read again, by the player or the app, whole or in part, is compared with what is held: the headers of the boxes and the index, which itself has to match what the opening saw of it. That goes on while the index comes in, while it is read, after it was handed out, from one session to the next and between them after a break. One byte that differs is a `conflict`:

- The session and its answer end in the same call, before the watcher sees those bytes. A picture that is being made fails when the app asks whether it still counts.
- It holds for the relay. No later session gets a picture, whichever version comes then. The same goes for any other reason to refuse the file.
- Playback gets every byte as before. Nothing is asked for to find out.

**Only what the player read counts, so none of it may go by unseen.** Which index is right is not a question of which one is sound or came last, but of which one the player has. So the file is refused for good (`unseen`), whatever is read later and even if it is the same, once one of these happens:

- The player reads any byte of the index, or beyond the next header that is not known yet, while no index is put together: before the permission or the arm, after it was withdrawn, or after the 15 s. What is known to be media, and headers that are known and the same, do no harm. Only this check runs without the permission, for an MP4 without its index at hand. It keeps headers, a reason and no other byte.
- While the index is put together, the player or the app reads beyond the next missing header. Such bytes cannot be told from the index, and holding them could mean holding media. A player that goes from one box to the next never does that. One that starts with the end of the file, or skips a filler in front of the index, gets no pictures.
- What was put together is dropped before its SHA-256 is made, complete or not. The bytes have to go with the permission, and without them nothing could be compared. That the same index might come again is not worth a guess.

When the permission is withdrawn after that, the index goes, and the headers, the reason and the SHA-256 stay with the relay. An index put together after a new permission has to match it. What the app alone reads while nothing is put together, as when browsing, does not count: the player never saw it.

**What this does not notice:** the content of `ftyp` and the fillers, which is not used. The media itself, which is compared nowhere. And a picture that was confirmed before the contradiction came is not called back.

**The app's reads give the index only.** Media in them is not kept: only what the player received is.

**How long it is kept.** Longer than the video, since the player reads the index once and a seek would be the end of it otherwise. After a seek the next session has it at once, read and checked, so that even the first group is caught. It goes over only while one permission goes on without a gap:

| What happens | The late index |
|---|---|
| A seek or another sound track | The app starts the next session first, and cancels the one before when that is answered. The service hands the index over |
| The origin broke off | Waits up to 15 s for the next session. What was missing is added from the new connection |
| Permission or pairing withdrawn, another account or profile, reconnecting, leaving | The subscription is canceled with no other after it: dropped at once, but for the headers and the SHA-256 above. If there is none yet, no index counts again |
| Another address (`resource`), a contradiction (`conflict`), any refusal, too much work, the relay closes | Dropped |
| Nobody claimed what was kept from the opening on, or came back after a break | Dropped after 15 s, in the same way |

It is never written anywhere, never leaves the service and is not used by another relay. The cache for indexes at the front (`mp4-startup.js`) does not take it.

## When there is a picture

All of this has to hold, or the answer is null. A nearby picture is never given instead. What is said of the file, its index, tables, timeline and lengths is about MP4. For those of an MKV see [Matroska](#matroska). One copy, one address, video, slices, decoder and JPEG are the same for both.

- **One copy:** the origin's first answer names the file with a strong `ETag`: quoted, not empty, not weak. The relay already refuses any later answer whose tag differs. Without such a tag the length and date prove nothing, and only [one answer](#one-answer) for everything will do. Otherwise nothing is kept (`no-validator`).
- **One address:** a tag says something only about the address that gave it. Every answer the relay uses has to come from the very address its first one came from after all redirects, down to the query. That covers playback's ranges, retries, prepared ranges and reads by the app. If one differs, the arm ends (`resource`) before a byte of it is used, and this relay takes no other. Playback uses the answer as before. The addresses are only compared in the relay's memory, never kept longer, sent or logged.
- **One index:** each opening reads the first 64 KiB again and compares them, so an index within them is proven, and with it the place of the media data. Of a longer one remembered from an earlier opening, the rest may have come from another address. It is good enough for playback, as before, and not for pictures.
- **File:** MP4 with one whole index of up to 16 MiB, not fragmented. At the front, or anywhere under the rules above. Exactly one video track, enabled, not rotated.
- **Whose bytes:** before anything is copied, every track, not only the video, has to say in full where its media lies: one data reference within the file, sizes, runs and places of its chunks, all inside the one `mdat`. No chunk may share a byte with one of the video (`overlap`). A track whose tables are missing or incomplete, or whose media is in another file, means no pictures. Only the tables are read for this. No sound is.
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

## One answer

Added on 27 and 28 December 2026. Until then a file without a strong `ETag` gave no pictures at all.

Without such a tag, two answers of the origin may be of two different files, even with the same address, length and date. One answer cannot. So if the header or index and all video that playback ever got through this relay came with **the one HTTP answer to the opening**, they belong together, and there can be pictures. Nothing is ever joined by address, length, date, or because the player asked for it in one request.

**How it is known.** Each answer of the origin gets a name of its own in the relay's memory. Whatever is kept of one carries it: the header or index, a prepared range, the cues. It is compared before any byte is written to native playback, from the relay's first write on, whether or not anything is kept, and also when a write had to wait for the player. A file with a strong tag never goes this way. For it all is as before.

**The player has to have it.** That the relay read the header or index does not mean that the player did. So here bytes count only once the connection to the player took them: when the write reports back, and for the last bytes of a response when that has finished. Until then the kept video does not get them. If the response is given up, or the permission or the arm ends in between, they are dropped. Nothing waits longer or is copied for this.

The relay also notes how far the player has the file without a gap from its first byte on. It is one number, kept with or without the permission. There is no picture (`undelivered`) until that covers all it rests on besides its own video: for an MP4 everything up to the media data, with the header of that box, and for an MKV everything up to the first cluster. A read that begins further on does not count, not even if the gap is filled later, unless it is read again. The app's reads never count. A player that skips the header or index, since it knows them from elsewhere, gives no pictures.

"The connection took them" means the TV's own network layer. What the player does with them after that cannot be seen here.

**When it is over.** The first byte of another answer ends it, before it is written. So does everything that leaves open what the player got. It is over for the relay then: the kept video, an open question, parts not fetched yet and a picture not confirmed yet are gone, and a new arm is refused (`no-validator`). Playback gets every byte as before.

| Word | Cause |
|---|---|
| `short-index` | An MP4 whose index ends before the first 64 KiB do. The relay then drops the first answer, as ever, and the media comes with the next. With an index of exactly 64 KiB it goes on with the first answer, so that one counts |
| `no-index` | An MP4 whose index is not at the front. The player has to go and get it, and then goes back |
| `short-opening` | The first answer ended early, or nothing else fits |
| `remembered-index` | The service still had the index of this MP4 from an earlier opening, whole or in part, and the relay used it. It holds one index, for 5 minutes at most. A film opened again whose index it does not have is not refused for this, and neither is an MKV, whose header is always read anew |
| `released` | The first answer was let go before playback had it: not asked for within 8 s, given to a read by the app, the player began elsewhere, or the relay began to fetch ahead for a warm start or a saved place, as an MKV's cues, which needs its one connection to the origin |
| `prepared` | The player got bytes that were fetched ahead for a warm start or a saved place |
| `index-filled` | Another answer added to the index |
| `second-answer` | The player got media of another answer: a seek beyond what it holds, reading the cues, reading something again |
| `interrupted` | The first answer broke off, also if the relay reconnects. It counts as soon as the relay's network layer reports it: before the player came, while the player is full, and also for the relay's own timeout. A later answer that breaks under the player before any of it was written counts too, a widened one for the index included |
| `aborted` | The player gave up a response that it had some of, or a write to it failed. The latter counts as soon as it is known, before the response closes |

**What does no harm.** The app's own reads, as for the names of the tracks. They get answers of their own, are never taken for video or as proof, and are not playback. Only one that takes the first answer away or adds to the index ends it. A second read by the player that is met from the index or header in memory is fine as well, since that came with the first answer. The relay has one connection to the origin at a time. A read that needs another answer, the app's or the player's, waits while another read uses it, until that answer has finished or was let go, and native playback never gives way to the app. A response kept paused for the next piece of an MP4 index (see below) holds that connection too, for 2 s at most, and is let go at once for any other read that needs the origin. Reads the player sends one after another on one connection ask the origin in that order. What the relay fetches ahead on its own, for a warm start or a saved place or as an MKV's cues, is speculative until the player reads from it. Until then it gives way to any read that needs the origin, the app's as well: at once, or after a quarter of a second for an MKV's cues. Once the player reads from it, it is playback. A read by the app then never cancels it, not even when its own wait for the bytes runs out. If the app's read needs the origin, it waits outside the queue for the one connection until that response of the player's is done, past the prepared bytes as well: what follows them, a fallback after a stall, retries, a refused signed link asked for again through its redirects, answers the origin cut short, and the check of a saved place all go first. It goes on as soon as that response has ended or closed. What the relay holds in memory is never held up, and reads by the app never wait for each other this way. A read by the player that does not fit the prepared bytes still makes them give way.

**What it can work for.** A film played from its beginning in one go, either an MKV, or an MP4 with its index at the front, of 64 KiB or more, as that of most films is, and not in the service's memory from an earlier opening. An MP4 whose index the player reads in short ranges, one after the other, can count as well (see below). After a seek within what the player holds, a new session starts empty and still counts.

**What it cannot, and why it is not tried.**

- **A resumed film, a seek to a place not read yet, an index at the end or a short one.** These need two answers by nature. An index after a large filler could come with one, but is refused as well.
- **A film paused for more than about 30 s.** While the player is full nothing is read from the origin, and after about 30 s the relay's own timeout closes the idle connection. Then it is over for that film (`interrupted`), during the pause already: a question asked later in it gets no picture. With a strong tag it does. If all of the film has arrived by then, the timeout does not matter.
- **A player that opens more than one range, except for the next piece of an MP4 index.** Chrome reads these clips in one go. Whether the C3 does is not known. Native reads of an index at the front all get the one answer to the opening if each begins at the byte after the one before, comes once that one has finished and within 2 s of it, and no other read comes in between: the relay keeps that response paused between them and hands it on (the index bridge in `service/vod-relay.js`). Without a strong tag it never asks for more than the range a read names, and what an answer sent past that range goes only to the read that takes that answer on. The read that goes on past the end of the index then gets the media from it as well, and keeps it when the app reads what is in memory meanwhile. One that ends exactly at the end of the index leaves nothing to hand on, so the media comes with a second answer (`second-answer`). Any other range does too: a read elsewhere or by the app in between, two reads open at once, a longer pause, a response closed early, a refused or broken request, the cues of an MKV. Then there are no pictures, and the words above will say so.
- **Fetching a short index once more does not help by itself.** A new answer with the index says nothing about media that comes with another one. It would have to begin at the first byte and go on to bring all the media as well, in place of the answer that was let go. That reads up to 64 KiB again and changes what is asked of the origin. It is not done.

**What it takes on trust:** that the origin puts one file into one answer. A server or proxy that pieces a single response together from two copies cannot be noticed here. The player got the same bytes.

### Looking at it on a TV

`window.__velvoFrames` in the app holds the last eight sessions. A record is made only when the app arms, so never without the permission to keep video. An arm that only takes over and ends what was kept, since the permission was withdrawn while the relay opened, makes none. It stays in the app's memory after the session has stopped, and after the permission was withdrawn, until eight newer ones replace it or the app closes:

```js
{state: 'ended', reason: 'load', pictures: 2, misses: {missing: 1, behind: 1}, offered: 0,
 proof: {basis: 'answer', tag: 'absent', index: 'fresh', resource: 'same', answer: 'one'},
 work: {stage: 'follow', limit: 'budget', ageMs: 9120, calls: 412, limited: 1, slow: 1, stepped: 0, waited: 6, deferred: 5,
        setups: 1, maxPending: 96, kept: 380, cpuMs: 171, maxMs: 11, setupMs: 1, maxLagMs: 1040, lastMs: 2, lastSteps: 0, windowMs: 41, extraMs: 40}}
```

| | |
|---|---|
| `state` | `asked`, `armed`, `refused`, `silent`, `ended`, `stopped` |
| `reason` | Why the service refused or ended it |
| `pictures` | Pictures the service confirmed and the app handed on. Not whether one is what the panel showed (see [the clock is not the screen](#in-chrome)), nor what was made of it |
| `misses` | How often there was no picture, by reason: those of the service, such as `undelivered` or `behind`, and `silent` (also a confirmation that came too late), `unconfirmed`, `decoder`, `jpeg`, `unknown` |
| `proof.basis` | What pictures rest on: `tag`, `answer` or `none` |
| `proof.tag` | `strong`, `weak`, `malformed`, `absent` |
| `proof.index` | `fresh`, `remembered`, or `late` if it is not at the front |
| `proof.resource` | `same`, or what differed: `address`, `tag` |
| `proof.answer` | `one`, or a word of the table above |
| `work` | Of an MKV only, else `null`: the work of keeping its video, as of the arm, the refusal or the end. Fixed words and whole numbers, milliseconds rounded up |
| `work.stage` | Where it ended: `setup` (reading the header), `follow` (passing bytes), `look` (looking at pictures that arrived), or `null` if not in its own work, such as after a reset or a stop, or while it goes on |
| `work.limit` | Only with `reason` `load`, the [limit](#limits-on-work-and-memory) it reached: `steps` (8,192 in one call), `time` (8 ms in the middle of following a piece, or of the header at its last try), `budget` (the 40 ms of the relay's rolling second spent, 80 during [the start of a film](#the-start-of-a-film), when bytes came that cannot wait), `lag`, `pending` or `behind` (pictures that waited too long, too many of them, or that the ring pushed out first). Any other `reason`, such as `timing`, `layout`, `edits` or `codec`, is a refusal of the file itself, with `limit` `null` |
| `work.calls`, `kept` | Pieces of the file it saw, pictures it kept |
| `work.limited`, `slow`, `stepped` | Calls cut short or over 8 ms, of which so many used up their steps |
| `work.waited`, `deferred` | Times work waited for room in the rolling second (looking at pictures, or a try at the header), and calls made later for that or to go on |
| `work.setups`, `setupMs` | Tries to read the header, and the longest call that did |
| `work.maxPending`, `maxLagMs` | The most pictures that waited at once, and the longest wait of one |
| `work.ageMs`, `cpuMs`, `maxMs` | Since it began, its own work in all and in its longest call. Time on the clock, so other work of the TV counts too |
| `work.lastMs`, `lastSteps`, `windowMs` | Of the last call, the one that ended it included: what it took, its steps, and the relay's rolling second with it, so with what other captures of the relay spent in that second. After the start of a film the rolling second leaves out what was counted as its extra |
| `work.extraMs` | How much of its work counted as the extra of [the start of a film](#the-start-of-a-film), in all. The captures of a relay share those 40 ms, so a later arm in its first seconds has only what is left of them in the rolling second, and none after the 10 s or once the clock went back |
| `offered` | HEVC only ([below](#hevc)), else 0: how often the video of a picture began to leave for the Mac, since the Mac had accepted the request, the answer still counted then, and the service said so. Not whether it arrived, was decoded, or is what the panel showed. A question canceled first is not counted |

`proof` is as it was when the session was armed or refused. What came later is in `reason`. A `refused` session ended before the arm: the capture that began at the opening was over by then, or a new one ended at once, or its header ran out of time at its last try. An `ended` one did so after it was armed. These are fixed words and counts. No address, title, tag, time or picture is in it, and nothing stores, reads or sends it.

What the viewer sees is the same for all of these: without a picture the facts are looked up without one. Only this record tells a capture that ended for its work (`load`, with `work.limit`) from a file it refused (`timing`, `layout` and the like) or a picture that missed. A count of `pictures` or `offered`, or a clue of the facts that fits the scene, proves nothing about the timing: only a numbered clip compared with the clock and the screen does.

## Trust boundary

- Only `io.github.ftanborn.velvo` is answered, compared exactly as for `open`. The bus states the sender.
- `frames` has to name the full address of the relay that is open, with its random path. Each arm gets a random id. `frame` needs that id. A newer arm ends the one before, and canceling an old one cannot touch the newer.
- `frame` takes a time, the number of the next part, or a request to drop the answer. There is no way to ask for a place or range in the file, and the reply holds no address, position, title or token. There is no HTTP route.
- One message holds at most 256 KiB of video (about 350 KB as text). The app fetches one part after the other, so one is in flight. An answer not collected and confirmed within 10 s is dropped. A timer does that, and since a timer may be late itself, each part and the confirmation also check a clock that no one sets (`process.hrtime`). If that went back, the answer is dropped as well.
- The index and media are treated as hostile. Tables are checked in slices of 8,192 entries and can be given up at each one.
- Nothing is stored or logged. Video is sent only for [HEVC](#hevc), with a permission of its own. `stats()` holds counts, bytes and milliseconds.

## Limits on work and memory

| | Limit |
|---|---|
| Compressed video kept (the ring) | 24 MiB, in blocks of 1 MiB, oldest out first. An experimental limit |
| Before the index is read | No media |
| Index tables | 12 bytes a sample, 6 MB at most, and up to 2 MB for chunk runs |
| A late index | 16 MiB, one for a relay, in at most 64 separate parts. 64 boxes at the top of the file |
| Comparing what is read again | Each byte of the index once each time it passes, and up to 65 headers for each piece. Nothing is copied |
| One answer, a copy of its own | 8 MiB in the service, the same in the app |
| One call during playback | 8,192 samples, stops when it finds 8 ms have passed. For an MKV, see below |
| Work in a second | 40 ms, then it rests for 2 s. The third time ends it. For an MKV, see below |
| Matroska: following a piece | At once, as it comes, since bytes of sound or subtitles are never held to do it later. 8,192 elements, 8 ms and the 40 ms of the rolling second (80 at the start): the clock is read after each 64 elements and each 256 KiB of a picture copied, and at either limit it ends there (`load`, with `steps`, `time` or `budget`). So does a piece that comes while the rolling second is spent. Only the video of each picture is copied into the ring. A call that did all of its work and only then is found over 8 ms is counted (`slow`) and ends nothing |
| Matroska: looking at a picture | Later, in turn: its units, its kind and its times. In the call that brought it, as far as that call's 8,192 steps (one for each picture, and its units) and 8 ms allow, while no more than 20 ms of the rolling second are spent (60 at the start). Otherwise in a call of its own. That is decided once what this call took is counted: at once if steps or time ran out and the rolling second, with this call, is below 20 ms, else once no more than 10 ms are spent (50 at the start), at the moment that is due, with nothing in between. One that was to come sooner gives way to that. So a TV on which every call is slow gets one or two of them a second, never one after the other. Only its number waits, at most 4,096 of them and 6 s, checked at each call, and its picture has to be in the ring still (`lag`, `pending`, `behind`). The time of a picture still on its way is looked at once all before it were |
| Matroska: answers | Only once every picture that arrived was looked at. A question, a next part of an answer, a confirmation, the video leaving for the Mac and a picture back from it each look at what waits first, within the limits of one call. If any is left: `behind`, no part, no confirmation, no video leaves, and the picture from the Mac is not used. If one of them is wrong, that ends the capture, and the app hears of the end first. Then the same question is asked again, without its bytes: a picture that came since may change it, as one of HEVC at the same time as another, or between the answer and the next, does. Unless it gives the very same pictures of the same group, the answer counts no more: by the reason of the new one (`timing`, or `missing` once its pictures were pushed out of the ring), and the same as above. A picture on its way counts as soon as its block says that it is of the video, before the rest of it, even before its flags: of HEVC, until it is whole and looked at, one whose time is not known yet, not after the end of the picture that would be the answer, or that of another in its group is `behind`. One of AVC cannot be in a group that answers: its time is looked at as soon as it is known. A picture that was confirmed before is not called back |
| Matroska: work in a second | 40 ms of all of its work, the header included, in the last second: each call counts in the part of 50 ms in which it ended, and a part is let go only once its end is a whole second ago. Looking stops at 20 ms. What cannot wait ends it once all 40 are spent (`budget`). There are no rests. That second is the relay's: every Matroska capture of it counts in the same one, through a reset, a break, a seek, a change of permission or another arm, so one that starts has only what the ones before it left (`frame-session.js` keeps one for each relay, numbers only). A look that finds it spent waits without reading the clock again. **At the start of a film**, for 10 s from the first of its bytes that a capture of the relay follows, 40 ms more, and looking stops at 60 and comes again at 50. The relay has those 40 ms once, for all of its captures together. What a call takes counts as that extra first, while less than 40 ms of it are in the rolling second, and is let go like the rest, but only what it did before the 10 s were over: the checks in a call that runs past them hold it to the 40 ms from then on. After the 10 s nothing more counts as extra, and what did no longer counts at all. Once the extra is over, by its time or because a call began with the clock behind an earlier one, it is over for good, for every later arm too, whatever the clock says then. See [the start of a film](#the-start-of-a-film) |
| Matroska header | The first 64 KiB, as held by the relay, read at each arm. 8,192 elements at any depth (`load`, `steps`), 8 ms, and room in the rolling second. One that runs out of time or room is tried again in a call of its own, at most three times in all: at once, or once the rolling second has room. When the first piece comes first, the try is made at once, and is the last (`load`, `time` or `budget`). Nothing is kept before it was read. The app is told that it is armed, and whether for the Mac, only then, with what reading it took, and an end before that is a refusal. Of each element after it at most 32 bytes are held |
| Matroska group | 1,024 pictures. Each one is stored when it arrives and looked at in turn. Of HEVC, a group that could hide one of its times gives no answer from then on (`missing`): the open group with the picture after 1,024 of them, with one in a block group that is neither an entry nor leading, or with an element no one knows. The group before the last entry, while leading pictures of that entry may still come, with a leading picture in a block group, or with an element no one knows. An entry in a block group begins no group: the group before ends there as usual, its time is after the end of that one (`leading`), and the pictures up to the next entry in a simple block marked as a key are in none. Groups that were whole before stay as they were, and the next such entry begins one that answers. While a picture in a block group is on its way, its kind is not known: the open group and the one before give no answer (`behind`), whatever its time, until it is whole and looked at. One of AVC never closes in such a case, as before |
| Matroska bytes from elsewhere | 8 MiB in a row without the one byte that is next, then it ends (`no-anchor`) |
| Reading an index | 10 s |
| Chunks inside the decoder | 8 |
| Units walked | 128 in a sample, 4,096 for an answer, in both containers. Those of a Matroska picture also count among the 8,192 steps of the call that looks at it. A picture is looked at only while 129 of them are left, else in the next call. Of a slice only its header is read, and its length |
| Tables of the other tracks | Read once, in the same slices of 8,192 steps, with 8 bytes for each video chunk while it lasts, 4 MB at most |
| Configuration box | 4 KiB, checked before it is copied |

Bytes are copied once from a network buffer, which is then free. Playback has its bytes before the capture sees them. Whatever is skipped is missing later, never guessed. Nothing is decoded until a question is asked. Of an MKV, what waits to be looked at is the numbers of pictures whose video is in the ring already. No byte of sound, subtitles or anything else is held for it, and nothing waits for a piece that went by.

**24 MiB is the ring, not the total.** On top of it come:

- In the service: the index itself (up to 16 MiB. The relay holds one at the front for playback anyway. A late one is there only for the pictures), its tables (up to 8 MB, 4 more while they are read), one answer (8 MiB), and one message as text (350 KB) with the bus's own copies.
- In the app: the answer again (8 MiB), each part as text and as bytes, the chunks given to the decoder, one canvas and one JPEG.
- In the decoder: decoded pictures and whatever the TV keeps for it. Unknown.

`stats().memory` counts the ring, the tables and a late index. `stats().cpuMs` and `maxMs` count only the capture's own work on passing bytes. Putting a late index together, comparing it and reading it are not in them, and neither is reading an index at the front. They are measured separately below.

## Measured offline

27 December 2026, on a Mac. The support for an index at the end and the one for MKV were made and measured apart, each without the other. **The figures below have not been taken again since the two were joined.** The first ones are from before the client got `onEnd` and the app its use of it. `run-relay-frame.cjs` passed again after that, with 28 of 28 pictures right. Synthetic, silent clips. None of this says what the C3 does.

Four numbers that are easily mixed up:

| Number | Means |
|---|---|
| Origin file reads | What the test origin read from the clip's file. The relay may not have it yet |
| Socket accepted | What the relay's socket to the player took. The capture sees exactly this, and so `stats().bytes` counts it. The player may not have read it |
| Chrome network bytes | What Chrome's network stack reported. Less than the socket took while Chrome holds back |
| Presented | The last picture Chrome says it put on screen. Not the same as the clock, and nothing the C3 is known to report |

### With the index at the end

27 December 2026, after the support for it was added. Chrome on a Mac, synthetic numbered clips with B pictures. `node tools/browser-fixture/run-relay-frame.cjs regular` (about 3 minutes) runs this part alone. The complete run of that time, about 5 minutes and without MKV, passed as well: 43 pictures, all with the right number.

| Case | Pictures |
|---|---|
| 720p, 4 Mbit/s, 2 s groups, eight pauses in 40 s | 7 of 8. The miss at 0.4 s was read before the index |
| 1920 × 800, 23.976, 10 s groups, started at 16 s, paused at 16.5 and 22 s | 2 of 2, up to 0.3 s |
| Started at 14 s; seeks to 31.3 and 6.1 s, never read before | 3 of 3 |
| Seek to 33.2 s, which Chrome held | 0 of 1, with 0 bytes of the group given to the session |
| Seek to 38 s, which Chrome may hold or not | 0 of 1, with 0 and 201,452 of 371,125 bytes given in two runs. A picture in earlier ones |
| Origin broke off, armed again | 1 of 1 |
| The index sent once more with one bit changed | 1 of 1 before, 0 of 2 after (`conflict`), and it plays on |
| Weak `ETag`; fragmented | 0 of 2 (`no-validator`, `fragmented`), both play |

- **Each pause is judged by itself.** `ffprobe` says where the group of the picture lies in the file, and the fixture notes which bytes each session was given. There has to be a picture exactly if all of the group was given, unless the pause is within 0.6 ms of a change of picture.
- **The same with and without:** 4 origin and 3 player requests, no stall, no dropped picture of 960, no request because of a question. Not the same: how much is read twice, see next.
- **Bytes are not quite the same, and arming has a small part in it.** Chrome drops its first response once it knows where the index is, and later goes on after the last of it that came. Where that is varies from opening to opening between 32 and 256 KiB. A variant of the fixture, not kept, took 120 openings each way in random order, before reads were compared. The means differ from those without the wish:

  | What was done | Goes on earlier by |
  |---|---|
  | The arming message alone, refused by the service, nothing kept | 35 KiB (p < 0.001) |
  | Armed, without the late index | 17 KiB (p 0.003) |
  | Armed, with it | 21 KiB (p < 0.001) |
  | The last against the one before | 4 KiB, not distinguishable from chance (p 0.5) |

  So it is the message sent just before the address is set, not the search for the index. Here that message is itself a request of Chrome's. On the TV it goes over the bus, and whether it shifts anything there is unknown. The number of requests was the same throughout. The complete run compares one viewing each way and allows 256 KiB, as two openings may be 224 KiB apart by the range above. In the last one the last range started 32 KiB earlier with the permission, the player got 32,595 bytes more, and the origin read 196,608 bytes more for the answer that Chrome dropped. In the run before, the start was 32 KiB later.
- **Every millisecond of the last two seconds before each pause:** 12,791 of 14,404 had a picture, 345 were too close to a change of picture, and 1,268 lay before the first group that was kept.
- **Answer by answer:** the origin's files are read for each answer up to its last byte, except those that were cut short: the first one, dropped by the relay after the start of the file, and with the index at the end the second one, dropped by Chrome. With and without, the answer with the index was the same to the byte. With the index at the front that goes for every answer after the first. How far the origin had read for the first one differs in steps of 64 KiB, by one step here, and did so in the same way with the relay from before this change.
- **Work:** the capture took 2.9 to 5.2 ms in 40 s, at most 0.4 ms at once. The late index took another 1.0 to 1.1 ms for 302 to 306 pieces, at most 0.3 ms, comparing included. In a later run, with the check for unseen bytes, 2.4 and 0.7 ms. Reading it comes on top of both. Ring, tables and index: 18.9 MB.
- **In the whole app** (`run-scene-frames.cjs`), resumed at 12 s with the app's own read of the tracks and a seek: the right picture at 4 of 4 pauses (one that fell on a change of picture was asked again 0.4 s later), none after the permission was withdrawn. 10 origin and 9 player requests with and without. No stall. Chrome now and then drops a picture or two around the start, without as well as with.
- **An index as for 145 minutes** (208,800 pictures and the sound between, 2.3 MiB): read in 14 to 19 ms with its SHA-256, at most 0.9 ms at once. While the Mac was busy it had taken 48 to 65 ms and 4.4 ms at once, still without the SHA-256. Comparing all of it with a second copy took 0.1 ms. The TV will be slower by a factor nobody has measured. While it is read, video goes by unkept, as with an index at the front.
- **The service alone:** 57 MiB at 4 Mbit/s peaked at 140 MiB with and 116 and 136 without. 286 MiB at 40 Mbit/s: 185 and 194 with, 158 and 159 without. The same films with the index at the front are alike (`node tools/perf/relay-frame.cjs`).

What this does not tell: **on the C3 one 145-minute film of 1920 × 800 had no picture, with `frontIndexed` 0, no index held, and WebCodecs there.** That fits this gap, and was the reason to close it. But neither where the index of that file lies was seen, nor its codec, whether its origin names it with a strong `ETag`, or whether its address stays the same. Any of these can still be the reason, for that film and for others.

### In Chrome

These are older figures, from before an index at the end was supported. The fixture has had more cases since. `node tools/browser-fixture/run-relay-frame.cjs`. ffmpeg draws each picture's number into it. A loopback origin with a redirect to one address for each clip and a strong `ETag` serves them, and the real service, relay, webOS library, client and WebCodecs do the rest. Only the message bus is a stand-in. Each JPEG is decoded by ffmpeg at its final 320 × 180 and its number compared with the clip's timeline. The figures are from the last of two complete runs, both with the fixes after the third review.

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
| At that time also MKV and an MP4 with its index at the end, both supported by now | refused | 0 ms |
| Decoder, reply, arm silent | null | 8.0, 3.0, 4.0 s |

- All 55 pictures of the two runs (28 and 27) had the right number and time. In each run three were compared with the clip's own picture at the same size: 1.2 to 1.5 of 255 apart on average. The JPEGs were about 2.6 KB. These clips are mostly flat, so real ones are larger.
- **Same viewing without it:** the same origin ranges (2), origin bytes (18,749,087), player requests (1) and player bytes (18,581,594). No stall and no dropped frame of 960 in either. Without the wish the service did not load the code.
- **No question caused an origin request,** hit or miss.
- **Coverage:** in the last two seconds before each pause, 14,064 of 14,409 milliseconds had a picture. The other 345 (2.4%) were too close to a change of picture.
- **The three byte counts differ.** At the first four pauses 12.75 MiB had been read from the file, the socket had accepted 11.15 and Chrome reported 7.72. The capture works from the second.
- **Work:** 4.6 ms in 40 s, at most 0.11 ms at once. Ring and tables: 18.9 MB at most, 25.2 MB on the 48 Mbit/s clip.

**The clock is not the screen.** At two of the eight pauses in the last run, and six in the one before, the last picture Chrome said it had presented was one *later* than the one its paused clock stands for. The JPEG follows the clock. It can therefore be one picture off what the viewer sees. Whether the C3 does this is unknown.

#### MKV

Added later the same day, from one complete run of the same command, without the support for an index at the end (44 pictures right in all, 16 of them from MKV. `run-relay-frame.cjs mkv` runs this part alone). Its clips are ffmpeg remuxes of those above.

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

#### Without a strong tag

28 December 2026, `node tools/browser-fixture/run-relay-frame.cjs answer` (about 5 minutes) for this part alone. The figures are from a complete run, which passed with 93 pictures, all with the right number. **It was made before bytes had to be reported as taken and the header or index as delivered** ("The player has to have it" above), and has not been repeated here since. The clips are the 720p one of 40 s at 4 Mbit/s, as an MKV and as an MP4 whose index is 96,000 bytes longer. Each was served without an `ETag` and with a weak one, and played with and without video being kept.

| Case | Pictures |
|---|---|
| MKV, eight pauses, no tag and weak tag | 8 of 8, 8 of 8 |
| MP4 with the long index, the same | 7 of 8, 7 of 8. The miss at 0.4 s is the group that arrives with the last piece of the index |
| MP4 and MKV after the app itself read elsewhere | 2 of 2 |
| Then the player read ten bytes elsewhere; armed again | 0 of 2 (`second-answer`); refused |
| Short index; index at the end | refused (`short-index`, `no-index`) |
| Started at 16 s, MP4 and MKV | 0 of 2 (`aborted`: Chrome gave up its first response) |
| The origin broke off a quarter into the file, MP4 and MKV | 0 of 2 (`interrupted`), both play on |

- **Packet by packet:** of the 30 pictures at the pauses, all 712 packets the service handed out were compared with those `ffprobe` reads from the clip: number, size, MD5, key and time. All were the same.
- **The same with and without,** in all four pairs: one origin and one player request for the whole file (18,566,022 bytes for the MKV, 18,694,126 for the MP4), none canceled, no stall, no dropped picture of 960, no request because of a question.
- **Every millisecond of the last two seconds before each pause:** 92.8% had a picture in the MKV, the rest were too close to a change of picture. In the MP4 88.8%, with 2.4% too close to a change and 8.8% in the first group.
- **Work:** 3.3 to 9 ms in 40 s, at most 0.52 ms at once, no limit reached. In two earlier runs up to 13.2 and 2.61 ms. Ring and tables: 18.9 MB at most.

What the player got after the opening was in one response here because Chrome reads these clips in one go. That says nothing about the C3.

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

That is about twice the work of an MP4, since each picture is looked at when it arrives. The answer of 239 pictures took 0.2 ms, at most 1.0. A run just before these, with other work slowing the Mac to a third, reached the 40 ms in one of four MKV films, all 287 MiB of which went by in half a second. The capture ended with `load`, as the rules of then intended, and playback went on. The limit counts time on the clock, so a busy TV reaches it sooner. See [below](#a-busy-tv-and-an-mkv) for what changed.

Again on 28 December 2026 with an origin that sends no `ETag`, where one answer is the proof, before the same change. Two runs each way, on a Mac that was somewhat slower that day:

| | Without | With |
|---|---|---|
| MP4, 57 MiB at 4 Mbit/s: peak memory of the process | 136, 136 MiB | 148, 139 MiB |
| MP4, 286 MiB at 40 Mbit/s | 164, 166 MiB | 182, 185 MiB |
| MKV, 58 MiB at 4 Mbit/s | 131, 118 MiB | 124, 124 MiB |
| MKV, 287 MiB at 40 Mbit/s | 161, 158 MiB | 185, 188 MiB |
| Longest pause of the event loop | 0.4 to 1.4 ms | 0.5 to 1.0 ms |
| Speed at 40 Mbit/s | 2,461 to 2,580 MiB/s | 2,161 to 2,237 MiB/s |
| Work of the capture, whole film at 4 and at 40 Mbit/s: MP4 | | 6 to 7 ms, 11 ms |
| The same: MKV | | 10 to 11 ms, 16 to 17 ms |

No limit was reached. With a strong tag the same run gave 120 to 147 MiB at 4 and 161 to 187 MiB at 40 Mbit/s with the capture.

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

### A busy TV and an MKV

28 December 2026, `node tools/perf/scene-load.cjs --ref <before>` and the same with `--no-relay --real`, on a Mac, before and after the change to [the limits of an MKV](#limits-on-work-and-memory). All of it was measured before the refinements of groups of HEVC (a picture on its way, and groups that may have lost a picture, see [the limits](#limits-on-work-and-memory)), and not again since. Those films have no block groups, no elements no one knows and no group of more than 1,024 pictures. The simulated rows and those with `--real` are of the code just before those refinements. Those through the real relay are of the code before its last corrections besides (when a call for pictures that wait comes again, and an answer checked against what arrived after it). Synthetic films shaped as the one that ended with `load` on the C3: 1920 × 800, 23.976 pictures a second, open groups and the sound 5.333 ms late, in Main and Main 10, and the same as H.264. Each has 11 AC-3 tracks of 384 kbit/s besides, as a heavy case: what the other tracks of that film are is not known. Six paused moments each, at 8.100, 14.141, 14.311, 8.115, 14.158 and 14.328 s: #194, `boundary`, `boundary`, #194, #339, #343 for HEVC, #194, #339, #343, #194, #339, #343 for H.264. All moments right is 6 of 6.

Simulated, with a clock only the tool moves (`tests/scene-load-fixture.cjs`), the same for each of the three films unless said:

| | Before | Now |
|---|---|---|
| The clock stands still | 6 of 6 | 6 of 6 |
| A step of 11 ms at the 2nd read of the clock, in the header | `load` | 6 of 6, the header read twice |
| The same in the first piece of 64 KiB, where that read is the first after following it | `load` | 6 of 6, the pictures looked at in a call of their own |
| The same with AC-3 of 128 kbit/s, where that read is in the middle of following the first 64 KiB | `load` | `load` (`follow`, `time`) |
| A piece of 4 MiB, slow only before its last read of the clock (30 ms) | `load` | 6 of 6, pictures waited 1 s for the budget |
| The same piece, 15 ms on each read, over 8 ms half way | `load` | `load` (`follow`, `time`) |
| 0.32 ms on each read in a piece, all pieces at once | `load` | `load` (`follow`, `budget`), at 41 ms in the rolling second |
| 3 ms on each read in pieces of 16 KiB, without end | `load` | `load` (`follow`, `budget`), within 0.1 s |
| A busy clock (1% of reads 4 to 34 ms, the others up to 0.3 ms) as a player starts, 3 seeds a film | 6 of 6 in 1 of 9 | 6 of 6 in 6 of 9, `load` in 3 (`budget` 2, `time` 1) |
| The same with uneven pieces | 6 of 6 in 0 of 9 | 6 of 6 in 3 of 9, `load` in 6 (`time` 4, `budget` 2) |

No answer was wrong in any run, before or now: what was not 6 of 6 gave no picture at all. `tests/scene-load.test.cjs` asks after every piece, while no picture waits, and checks the same.

Measured through the real relay, films of 20 s (21 MiB of HEVC, 20.3 of H.264), read by a player that takes the first 10 s at 100 Mbit/s and the rest as fast as it plays. A process of its own for each run, cold and then warm in it, with the capture's clock as it is and running 15 times slow inside its own calls, as on a TV that much slower. The three films, cold and warm:

| | Before | Now |
|---|---|---|
| Origin requests and bytes, capture off and on | 1 and the whole file | the same |
| The clock as it is | 6 of 6 in all 6 runs | 6 of 6 in all 6 runs |
| Work of the capture, whole film, the clock as it is | 13 to 21.9 ms | 17.3 to 22.2 ms |
| Longest call, first call, the clock as it is | 0.26 to 0.89 ms, 0.29 to 0.99 ms | 0.31 to 0.94 ms, 0.36 to 1.13 ms. The rolling second at the end of a run 1.3 ms at most. Its highest during a run was not recorded |
| 15 times slow | `load` in all 6: before anything was kept in 4, after one piece in 2 | `load` in all 6 (`follow`, `budget`), after 38 to 62 pieces and 42 to 48 ms of work: the start of 10 s at 100 Mbit/s is more than 40 ms a second on that clock |
| Peak memory of the process, off and on | 213 to 220, 220 to 232 MiB | 213 to 220, 209 to 228 MiB |
| Longest pause of the event loop, off and on | 1.8 to 11.9, 1.7 to 13.2 ms | 1.8 to 11.9, 1.9 to 13.6 ms |

The pauses of the event loop are as large without the capture, so they say little at this size. An MP4 of 23.2 MiB, whose rules did not change, was as before: 2 requests and the same bytes off and on, 1.4 to 4.9 ms of work, 14 to 50 ms 15 times slow, never ended. So the change keeps a film through a short slow moment at its start. A TV that is slow all through a fast start, or busy for long, still ends it, as before, only later.

With `--real`: numbered x265 clips of 24 s from ffmpeg, 3 Mbit/s of video in Main and Main 10 with open groups and 11 AC-3 tracks of 384 kbit/s, kept under five of the clocks above (standing still, 11 ms once in the header, 11 ms once in the first piece, there too at the first read after following it, 0.32 ms on each read all at once, and the busy clock as a player starts), and each picture decoded by the real program of the Mac, built into a folder of its own. Of the six moments four are of a number, and two are right at a change of picture. Now the numbers read from the pictures were 194, 194, 339 and 343 for the four (at 8.100, 8.115, 14.158 and 14.328 s), with `boundary` for the two, under the first three clocks in both, 6 of 10 runs. The other 4 ended with `load` (`follow`, `budget`). Before, only the 2 runs with the clock standing still gave pictures, and the other 8 ended with `load`. None was wrong.

### The start of a film

28 December 2026. **What the C3 showed**, with the code before this change: three muted runs of The Lord of the Rings: The Fellowship of the Ring, an MKV of 1920 × 1080 and 10,263 s, H.264 as its codec record said, several embedded tracks, no validator and one origin response, each played from its start with all three permissions. All three ended with `load` (`follow`, `budget`) 530, 553 and 640 ms after the capture began, after 105, 128 and 138 pieces, with the rolling second at 41, 42 and 41 ms. No call was the cause: the longest took 10, 9 and 5 ms, the header was read once in 2 to 6 ms, the last call took 1 ms with no steps, and 1, 1 and 0 calls were slow. Looking at pictures had waited 75, 81 and 37 times, for up to 65, 56 and 76 pictures at once and 268, 267 and 179 ms at most. 78, 66 and 101 pictures were kept. Nothing was asked. Playback started as with the capture off (5.33, 5.48 and 5.43 s on a smooth clock, against 5.33 s), with no stall and one origin request each. So the work of following the first seconds as the player took them was more than 40 ms in a second. Nothing of this says anything about HEVC.

**A model of it.** A film with the rates of a 1080p one (H.264 of about 8 Mbit/s in groups of 2 s, three AC-3 tracks of 448 kbit/s), taken by a player 30 s ahead at 7 MB/s in pieces of 32 KiB, then refilled from 20 to 30 s ahead. A process of its own for each run, the capture's clock running 35 times slow inside its calls and standing still outside them. The code before then ended as on the C3: after 358 to 522 ms, 78 to 113 pieces and 47 to 69 pictures kept, with the rolling second at 42 to 43 ms and the longest call at 10 to 11 ms. On that clock the first 60 ms of work cost 26 to 31 ms more than later work, as the code is not yet compiled. With the code as it is now, the rest of the first fill (30 s of film in 5 s) costs 33 to 38 ms a second (following 21 to 24, looking 12 to 14), and playback after it 2 to 4. The same shape with a clock only the test moves (`fellowship()` and `filling()` in `tests/scene-load-fixture.cjs`, 0.15 ms each time the clock is read) ended after 705 ms, 152 pieces and 102 pictures. That a factor of 35 fits the start says nothing yet about the C3's work once it is warm.

**What changed**

- **Less work for each byte.** Following an element makes no objects or slices any more. Only a header cut in two by the end of a piece is copied, 32 bytes at most. A piece is followed where it lies, without a slice of it. The ring's memory is measured only when it takes a new block, and a call makes no new functions. On this Mac that is about 15% less work a MB in pieces of 32 KiB without the compiler, and 5% with it. Against the code before, 16,000 runs of random films and damage gave the same elements, events and ends.
- **The extra of the start.** See [the limits](#limits-on-work-and-memory): 40 ms more in a second for 10 s from the first bytes of the film that a capture of the relay follows, and looking at pictures stops at 60 ms and comes again at 50, so it keeps up with what is followed. What is counted, the 40 ms and the extra alike, is the relay's and not a capture's: `frame-session.js` keeps one rolling second for each relay, numbers only, and gives it to every capture it makes for that relay (`options.budget`). So a reset, a break, a seek, a change of permission or another arm, also within the first second, starts with what the ones before it spent and with no 40 ms of either kind of its own. The deadline is set once, at the first bytes followed. Once the clock reaches it, or a call of the relay begins behind the end of an earlier one, as a clock that went back, the extra is over for good, and a later arm gets none even if its clock reads earlier. Within a call the clock reads later than as the call began, and that is no reason. What a call takes is counted as the extra first, so that the 40 ms are left for what comes later, but only what it did before the deadline. What it does after counts as the 40 ms, and the checks during that call apply the 40 ms as soon as the deadline is past. After the 10 s what was extra no longer counts, so that the work of the start carries over to the 40 ms only as far as it was not extra and the capture does not end at the deadline for it. A start that is still busy then ends as before (`budget`). A capture given no such second, as in a test, has no extra.
- **A wait costs no read of the clock.** A look at pictures that finds the rolling second spent waits for its turn without reading the clock again. On a real clock that saves a read and the start of a loop, little, and so it does on the clock 35 times slow below. The models below that charge 0.15 ms for each read of the clock count it at that much, and there it is what keeps the longer fills alive: that part of what they show is not to be expected of the TV.
- **Unchanged:** 8 ms and 8,192 steps a call, 40 ms after the start, 4,096 pictures for 6 s, 24 MiB, that no byte of sound or subtitles is held, and all of an MP4.

**Measured** with `node tools/perf/scene-load.cjs --start --ref <before> --budgets 60,80`: the clock 35 times slow, the code as it is now. 8 ways to deliver the film, 5 films each (40 runs): the shape above, the same in pieces of 16 and 64 KiB, a player that buffers 10 s and refills every 5 s, one that takes 12 MB/s, one at 4 MB/s, one that plays on evenly after the first 30 s, and one that refills 15 s at a time. Questions 3 s after the first byte about 2.1 s, at 25 s about 24.1 s and at 70 s about 69.1 s, asked again every 100 ms while the answer is `behind`. 60 and 80 ms are the budget raised for good, without the extra of the start and with looking at 20 ms as before; with the code as it is now they wait without a read too. Two runs of the tool, one after the other, with nothing else running:

| | Alive after 120 s | Right at 3 s | at 25 s | at 70 s | Ended with `behind` |
|---|---|---|---|---|---|
| Before, 40 ms | 0, 0 of 40 | 0, 0 | 0, 0 | 0, 0 | 0, 0 |
| Before, 60 ms | 21, 22 | 13, 15 | 19, 19 | 18, 19 | 1, 1 |
| Before, 80 ms | 28, 26 | 14, 15 | 23, 24 | 23, 24 | 5, 8 |
| Now's code, 60 ms for good | 22, 20 | 12, 13 | 20, 18 | 20, 18 | 3, 3 |
| Now's code, 80 ms for good | 32, 29 | 15, 13 | 28, 25 | 28, 25 | 5, 5 |
| **Now: less work, 40 ms more at the start, the second shared by the relay** | **26, 27** | **35, 34** | **23, 26** | **23, 26** | **0** |

The first version, with a rolling second for each capture, gave 35, 31, 26 and 28 alive in four earlier runs, right at 3 s in 34 or 35. Run in turn with it, film by film, in the same session, now gave 23 and 28 alive against its 27 and 27, both right at 3 s in 35 and 34: as close as these runs can tell. With one capture a run, the shared second changes nothing here. No answer was wrong in any run. In the shape of the C3, now kept 4 of 5 alive in each run. A budget raised for good stays alive about as often as the extra of the start, but it allows twice the work for the whole film, and with looking still stopped at 20 ms the pictures of the first seconds wait until the ring has pushed them out: right at 3 s in 12 to 15 of 40, the others `missing` or ended.

Nearly every end of now had one call of 25 ms or more: a pause of 0.7 ms on this Mac, made 35 times as long. In a traced run the Mac's memory cleanup took up to 0.8 ms at a time. That is why the runs differ by several, and why three runs at once, with more such pauses, gave fewer alive. Many of those ends came after the start, between 8 and 100 s, as one such pause fell in a second of refill work. The few without one ended at about 1 s in the way at 12 MB/s, where the first second costs more than 80 ms with the code still cold (35 ms of it in the first 50 ms of one traced run). The first version ended there as well. Whether the C3 pauses like that is not known.

Work and delivery, now: the first fill cost 16 to 70 ms a second, by the shape, and 2 to 3.3 a second after it. The pieces reached the capture at most 22 to 93 ms after they came, against 20 to 28 before, which ended within a second, and 20 to 103 with 80 ms for good. `extraMs` was 75 to 150 in the runs that lived.

With the clock the test moves, 0.15 ms a read as above, the first fill at 1.75 MB/s in pieces of 8 KiB. The first version with the extra had a rolling second for each capture and read the clock for each wait:

| First fill until | Before, 40 ms | Before, 60 ms | Before, 80 ms | First version | Now | Now, 60 or 80 ms for good |
|---|---|---|---|---|---|---|
| 3.4 s (20 s of film) | `load` at 0.7 s | `load` at 1 s | alive, pictures waited up to 3.9 s | alive, 1 ms | alive, 1 ms | alive, up to 3.5 s |
| 6.8 s (40 s) | `load` at 0.7 s | `load` at 1 s | `load` (`look`, `lag`) at 6.4 s | alive, 1 ms | alive, 1 ms | `load` (`look`, `lag`) at 6.4 s |
| 10.2 s (60 s) | `load` at 0.7 s | `load` at 1 s | `load` (`look`, `lag`) at 6.4 s | alive, 185 ms | alive, 185 ms | `load` (`look`, `lag`) at 6.4 s |
| 13.5 s (80 s) | `load` at 0.7 s | `load` at 1 s | `load` (`look`, `lag`) at 6.4 s | `load` (`follow`, `budget`) at 10.6 s | alive, up to 3.6 s | `load` (`look`, `lag`) at 6.4 s |
| 16.9 s (100 s) and later | the same | the same | the same | the same | `load` (`look`, `lag`) at 16.5 s | the same |

In the first row the first version lived up to 0.17 ms a read and ended after 1.4 s at 0.2. Now it lives up to 0.25 ms and ends after 1 s at 0.27 and 0.9 s at 0.3. Those gains, and the longer fills that now live, come from the wait without a read, which the model counts at 0.15 ms or more: they are not to be expected of the TV. Less work changes nothing in this model, which counts reads of the clock, not work.

**A model written apart from this code**, with the same clock: an x264 film of 76 s whose pictures carry their number, decoded by ffmpeg to check every answer, delivered in four ways (a short first fill, a normal one, a dense one, and one that refills 5 s of film every 5 s), at 0.13, 0.15 and 0.18 ms a read, ten questions each. The first version ended in the way that refills at 10.82, 10.75 and 10.68 s, as soon as the extra was over, and lived in the other three. Now it lives in all four at 0.13 and 0.15 ms, and ends at 10.84 s at 0.18. Without the wait without a read it ends as the first version did, so this too is the model's count of reads. No answer was wrong. In the way that refills 2 of the 10 were `behind`. With the code as it is now and 60 or 80 ms for good it lived in all four ways, 2 or 3 `behind` there and pictures waiting up to 2.2 s; with 40 ms throughout it ended in three of them within 1.1 s.

`tests/scene-load.test.cjs` has these cases: alone the film ends as on the C3, with the extra it lives and is right about 2.1 s, asked before 2.6 s and later, and about 30.1 s; a fill that goes on to 100 s of film ends with `lag` after the extra is over; four arms of one relay within its first second, each after a break, share one rolling second and 40 ms of extra, and the last stops for it; later arms, and a clock that went back, before the end of the 10 s too, get no extra and keep what was spent; and a call across the end of the extra counts only what it did before as extra, is held to 40 ms after it, and leaves the next call the rest of the 40 ms.

**Not known**, and what the C3 has to show:

- **Refills later.** After the 10 s the capture has 40 ms again. A player that refills many seconds at a time at the rate of the start costs about as much as the start without its first 60 ms, near 40 ms a second on the clock above. That the model written apart now lives through a refill of 5 s every 5 s is owed to waits that read no clock, which it overcounts. Whether the C3 refills like that, and how fast its work is once warm, is not known.
- **Pauses of the TV.** One call of 40 ms (80 at the start), whatever made it slow, ends it, as before. On the clock 35 times slow, one pause of the Mac in a second of refill work did, at any time in the film.
- **Arms early in a film.** A seek, a break or a change of permission in the first seconds now arms with what the start already spent in the second, and none of its 40 ms of extra again, so it may end with `budget` where an arm with a second of its own would have lived. That is what keeps the work of a relay within 80 ms in any second. How often a viewer does that is not known.
- **How far ahead the C3 reads.** 24 MiB hold about 25 s of 8 Mbit/s video. A player 30 s ahead has pushed the paused moment out of the ring before it is asked (`missing`), even while the capture lives. In the shape that plays on evenly 30 s ahead, all questions after the start missed for that reason.
- The codec, tracks and layout of the film itself, beyond its codec record. And the original HEVC film: nothing new.

### Known from the C3

Not measured with this code. In a separate check on the C3, WebCodecs decoded 120 of 120 supplied H.264 samples. The Mac supplied packets, configuration and times itself, and the TV returned the expected pictures at two paused times in 106 and 91 ms, JPEG included, on simple 720p patterns. That shows the decoder can do it. It shows nothing about relay traffic, memory, longer groups, 1080p or real films.

## Limits

- **After a seek within what the player has already read, there is no picture** until playback reaches video fetched after the new arm. In Chrome that was up to 17 s. Keeping video across seeks would avoid it, since samples are kept by their place in the file, but it changes what `stop` promises. That needs a decision.
- A film with a high bit rate or a player that reads far ahead gives nothing. So do groups over 8 MiB, such as 10 s at 8 Mbit/s.
- **An origin without a strong `ETag` gives pictures only while [one answer](#one-answer) feeds playback,** so none for a film that was resumed, sought beyond what the player holds, or opened with an index still in the service's memory. How many providers send such a tag is unknown, and may be few. It decides how useful this is as much as the read-ahead does. An origin that gives one tag to two different files under one address is caught only by an index that was not at the front, when a part of it that differs is read twice. Different media under the same index is never caught. A file with its index at the front is not compared in this way.
- **An origin that signs every redirect anew loses the pictures at the first request after the opening that is redirected again.** The relay uses the first address again for 12 s. Later, a seek, a retry or a player that opens a new range (other than the next piece of an MP4 index handed on, see [one answer](#one-answer)) asks the origin, gets another address, and it is over for this relay. Until then, as for a film read in one go, it works. Many providers sign their addresses, so this may cost as much as a missing tag. How often is unknown. Accepting an address that differs only in its signature would need to know which part that is, and is not attempted.
- **A film opened again within 5 minutes gives no pictures if its index is longer than 64 KiB,** as for most films, since the remembered index cannot be proven. The service would have to read it again, which costs requests and time that playback does not need.
- Bytes that no track claims cannot be told from video if the video's own table points at them and nothing contradicts it.
- **Damage inside a slice is not noticed here.** Only headers and lengths are read. The least length catches a picture that is as good as empty, and nothing else: at 720p some 14 bytes of nonsense pass for a repeated picture. If the data is wrong or cut short, and its length still adds up, the decoder may report it or may hide it by filling in from nearby pictures. Then a picture with the right time shows wrong content. The player got the same bytes. What the C3's decoder does with such data is unknown.
- **Some undamaged files are refused for the length they declare** (`timing`). ffmpeg 8.1.2 gave a file made with x264's usual settings (B pictures that others refer to) one picture more of media than its samples add up to. That was so for each of its `testsrc2` clips tried with those settings at 360p and 720p, for none of a fractal or of noise, and for none of the clips above. How many real films it concerns is unknown. The answer is null, never a wrong picture. The rule is older than the last fixes and was left as it is.
- Files that break the rules for tables or samples above without harm are refused as well: spare rows, a repeated table, a message or parameter set after a slice. The samples are not decoded to find out.
- After a long pause or a break the player arms again, and pictures return only with video that arrives after that.
- Not covered in either container: HEVC, AV1, 10 bits, interlaced, `avc3`, non-square pixels, rotated, encrypted, delayed or cut tracks, lengths that are missing or contradict the samples, chunks of the video out of order, another track with incomplete tables, sizes in `stz2` in any track, two video tracks, an index over 16 MiB, direct playback without the relay. How many listings that leaves is unknown.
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
- Exactly one video track, enabled, `V_MPEG4/ISO/AVC` to the byte (or `V_MPEGH/ISO/HEVC`, [if that is wished for](#hevc)), not encoded or compressed by the container, square pixels, progressive or unstated (`FlagInterlaced` 0 or 2, anything else is refused), no cropping, projection, stereo or alpha. Its codec record passes the same check as an MP4's.
- No codec delay or track offset on any track, no track scale but 1. With [HEVC](#hevc) alone a small delay of the sound is allowed for.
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
| `oversized`, `load`, `no-anchor` | A picture over 4 MiB, too much work (see [the limits](#limits-on-work-and-memory) and `work.limit` [on a TV](#looking-at-it-on-a-tv)), too many bytes from elsewhere |

**A busy TV may still lose the pictures of an MKV.** The limits are time on the clock, so a pause that has nothing to do with this code counts as well. Until 28 December 2026 one was enough anywhere: a call over 8 ms, a header that took longer, or 40 ms in one second ended it at once, and a step of 11 ms in the clock while the header or the first piece was read did. That was a likely cause of three ends with `load` on the C3 some 2 s after the player started, one before the arm and two 0.1 and 0.6 s after it. Now the header gets three tries, a call found slow only after all of its work ends nothing, and looking at pictures waits for room. Following a piece cannot wait, so a pause in the middle of it, over 8 ms, still ends it, and so does more of that work than 40 ms in a second, as in a burst of pieces on a slow TV. Whether a step of the clock in the first piece is in the middle depends on the film: with 11 AC-3 tracks of 384 kbit/s the first 64 KiB hold fewer than 64 elements, and the step comes after following them, with 128 kbit/s more, and it ends it. That is on purpose: the limit on work during playback comes before the number of pictures. While pictures wait, a pause gives `behind`, never a wrong picture. A burst that fills the ring before they were looked at ends it (`behind`). How often the C3 does any of this is unknown.

It does not go on at the next IDR picture after any of these, since that one could no longer be trusted to match the codec record. Only harmless surprises cost no more than their group, and the one before it if they are where that one should end: a plain picture in a block group, an unknown element in a cluster, an IDR picture without its mark.

**What that leaves out**

- **Resumed and sought films.** After a seek, a resume at a saved place, or an origin that broke off, there is no picture for the rest of that relay, unless the player reads on from the first cluster.
- A film with a sound track that has no such block, or none yet, however long it plays. Pictures begin once every sound track has had one.
- **Films with a sound track that is only ever laced,** several frames to a block, give no picture. What is in such a block would have to be read to know that it holds sound. The same goes for a sound track whose blocks all come in groups with a duration or anything else beside them.
- The last group of a film, as nothing after it says when it ends.
- Ordered chapters at the end of a file that its header does not mention are noticed only when playback gets there.
- Groups that do not fit into 24 MiB together with the start of the next. An MKV therefore reaches less far than an MP4 at a high bit rate.
- **Many ffmpeg remuxes.** By default ffmpeg 8.1.2 moves the video of a film with AAC to 21 ms, and without that shift the sound begins at -21 ms (`start`). AAC it encoded itself has a codec delay (`edits`), as Opus does. Films of uneven picture durations get block groups (`blocks`). How players place such a start on their clock is not known here, so none is guessed.
- WebM and all that is not covered in an MP4. HEVC, unless [the Mac may decode it](#hevc).

As with an MP4, a miss while the session is alive is not followed by a try with the canvas. Once a file was refused there is no session, and the ordinary permitted try with the canvas is made as without this feature.

### HEVC

Status: experimental, tested offline and in Chrome on a Mac, **not on the C3**. Matroska only.

On the C3, WebCodecs said it could decode HEVC and gave no picture, with either form of the samples. So the paired Mac does it, and only with a further permission that is **off by default** on both sides: `video on` on the Mac, then **Send HEVC video to my Mac to decode** on the TV, below the permission to keep video. Without it HEVC is refused as before (`codec`), and nothing is kept of it. H.264 never leaves the TV.

**The way.** The video never goes to the app.

1. The app opens the relay and arms with `hevc: true`. For HEVC the service answers `remote: true`.
2. At a press, after the Mac has confirmed itself and only if the answer is not remembered, the app calls `sceneStill` with the arm, its question, the time and the pairing.
3. The service gathers what that picture needs into one body and opens a TLS connection to the Mac, verified as for the facts. The body leaves only after the Mac accepted the token, the binding and the length (`100-continue`), and only if the arm, the question and the answer still count then ([answers](#limits-on-work-and-memory)): what arrived during the handshake may have shown it wrong. Else not a byte of it leaves, and the reason is the answer's, without `offered`.
4. The Mac decodes it and returns one JPEG of at most 320 × 180 and 70 KiB with its size and the time of the picture. The service compares these with what it asked for, and whether the arm, the question and the answer still count. If not, the picture is not used, and the reason comes with `offered`. Then the app confirms it exactly like a picture of its own, which is checked the same way once more, and uses it in the ordinary request for facts.

**What is sent.** The three kinds of parameter sets the header declares (VPS, SPS, PPS), and the slices of the pictures from the last place to start up to the wanted one, in decoding order. Pictures that nothing refers to are left out, except the wanted one. For each there is its size and its time after the first one. Notes in the video (SEI), delimiters, filler, sound, subtitles, names, addresses, the place in the film and everything else of the container are omitted. Parameter sets are parsed strictly through their RBSP trailing bits on both the TV and the Mac, rejecting trailing bytes, bad escapes and unsupported extensions. Slice payloads beyond their slice headers are not verified; damage or unexpected bytes inside a slice payload are left to the decoder, as with H.264 above. At most 8 MiB, 360 pictures and 10 seconds (from the first sent picture to any sent picture, reordered references included, and to the paused moment), else there is no picture (`limit`). Nothing more is read from the origin.

**What the file has to be.** As for H.264 above, and:

- Main or Main 10, 4:2:0, progressive, square pixels, up to 4096 × 2304, one VPS, one SPS and up to 8 PPS, each parsed strictly through its RBSP trailing bits with no extensions or trailing bytes, and identical wherever repeated.
- One layer. Each sample is one whole picture whose slices belong together. Anything else ends the capture (`malformed`).

**Groups may be open.** A group begins at any IRAP picture (IDR, CRA, BLA). Pictures that follow such a start but are shown before it (RASL, RADL) are never sent and never the answer (`leading`). Inside a group the order the slices state has to be the order of the times, or there is none (`timing`). The end of a picture is certain if the next one in the count is there, or the whole group. All of the group's pictures have to be known for that: see the Matroska group in [the limits](#limits-on-work-and-memory).

**A sound track that says it is late.** AC-3 and Opus from ffmpeg declare a codec delay, of 5.3 and 6.5 ms. Whether a player moves its clock by it is not known, nor in which direction. So up to 20 ms on a sound track is allowed for: the picture has to be the same with the clock moved forward, back and not at all. The margin at each change of picture grows from 1.5 ms by the longest delay, and within it there is no answer (`boundary`). At 24 pictures a second and 5.3 ms that is about a third of all moments, with 20 ms all of them. A delay of the video, of subtitles or beyond 20 ms, a track offset, ordered chapters and linked files are refused (`edits`).

**What ends it.** Back, a seek, a newer press, the end of the relay, a withdrawn permission, a revoked player or changed settings on the Mac, or 9 s in the service. The connection is closed and the Mac kills the program. The app waits up to 12 s for the picture in place of 3 s, and the whole press may take that much longer. The time a Qwen model has for the picture stays the same.

**What a picture does not say.** It is the one the file shows at the player's clock. What the screen shows at that moment is not known, and a paused Chrome often shows the next one. HDR is not tone mapped, so its pictures look brighter or flatter.

**Measured offline.** `node tools/browser-fixture/run-scene-video.cjs` plays numbered clips of 1920 × 800 at 23.976 pictures a second, made by x265 with open groups and B pictures, in Chrome through the real app, service, TLS connection and decoder. The analysis is a stand-in. Of 33 questions in three clips (Main 10 with AC-3, Main with Opus, Main 10 without sound) 21 got a picture, all with the number of the clock. The others were too close to a change, or after a seek, where nothing is expected. The picture on the screen was the same in 9 and the next one in 12. 205 to 641 KiB went to the Mac, decoding took 133 ms at most, starting the program included, and there was one origin request with and without. In that Chrome the player itself breaks off after some 14 s and asks again, which without an `ETag` ends what is kept.

**Not known.** Whether the C3 keeps to the limits on work with HEVC of a high bit rate (`load`, with `work.limit`), how it reads such a file, how long 8 MiB take over its Wi-Fi, and what its clock does with a delay of the sound. A clip of 114 Mbit/s gave no picture at all, as its groups do not fit into the ring.

## Check on the C3

Later, and only with separate permission for that run. One synthetic, silent, numbered clip, served from the Mac, muted, history untouched. No provider, no real film. It needs a way to start the check, reviewed on its own. Results are numbers and flags only, except the synthetic JPEGs.

Before it: this draft reviewed again, the run authorized, playback on the TV cleared, and speech capture off, since both use the same place.

1. **Which origins qualify.** For a film without a picture, first look at `window.__velvoFrames` ([what it says](#looking-at-it-on-a-tv)): the reason the service gave, `no-validator`, `resource`, `conflict`, `unseen`, `fragmented`, `codec` and the like, and with `no-validator` the word in `proof.answer`. It holds no address or title. Two misses on the C3 with `no-validator` before anything was kept, a resumed MP4 and an MKV after a cold start, are not explained yet: how the C3 splits its reads was not recorded. The MKV may work now. The resumed MP4 will not without a strong tag. Without playing anything new, count at the relay's openings how many first answers carry a strong `ETag`, and in how many relays every later answer came from the same address, as a yes or no each. Without the tag, count in how many one answer lasted until the first pause. No address, title or tag is recorded. If hardly any do either, stop here.
2. **Traffic, nothing decoded.** Play 60 s at 4 Mbit/s with `keepFrames`. Record `stats()`, how many bytes and seconds the socket has accepted beyond the clock at each pause, the number of ranges it asks for, the memory of the service and of the app, and stalls, against the same run without. Repeat at 10 and 16 Mbit/s. Pass: the same requests and bytes, no added stall, no end with `load`. Record `work` of an MKV: `slow`, `waited`, `deferred`, `maxMs`, `windowMs`, `maxLagMs` and `extraMs`. Stop here if the player reads further ahead than 24 MiB hold.
3. **Pictures.** First whether the clock read right after `pause()` is still the same a second later, since otherwise there is never a picture. Then ten pauses: early, late, just after a seek, at a whole second, and after a pause of over 30 s. Compare the numbers in the JPEGs with the clock, and with a photo of the screen for the one-picture question above. Record time to answer, messages, their size and that of the JPEGs, which have to stay within 320 × 180 and 70 KiB. Then 1080p with 10 s groups.
   The same with an MKV played from its beginning: silent or with PCM, never sought. Compare the clock with the numbers near a change of picture as well, since a player may place the start of an MKV differently.
4. **Letting go.** Stop, seek, exit, a second film, the app in the background, a decoder that is busy, and an origin that breaks off in the middle of an answer. Memory has to come back, playback has to resume each time.

The permission stays off by default after the check, whatever the result, until that is decided. A wrong number at any point ends the check. Real films and other codecs come after that, each decided separately.
