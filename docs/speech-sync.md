# Speech sync for downloaded subtitles

Status: built and tested offline, **switched off**. The app does not load it, the service does not start it, and nothing in the interface mentions it. Three things are unproven on the C3: that the native player's audio track is the file's audio track, that a frame's time is the player's clock, and that speech can be told apart in real film sound.

It answers one question. When a video has no built-in subtitles to compare with, how far are the downloaded captions from the dialogue?

## Parts

| File | Role |
|---|---|
| `service/aac-track.js` | Finds the sole audio track from index bytes the relay already holds, or names the reason it will not |
| `service/speech-capture.js` | Rebuilds whole AAC frames, with their times, from bytes that native playback received |
| `service/vod-relay.js` | `relay.watch(create)` installs one capture at a time and isolates playback from it. For speech only tests and tools call it. The paused picture (`docs/relay-frame.md`), which works only with a permission that is off by default, uses the same single place |
| `service/mp4-startup.js` | Notes where the media data after an index begins and ends, two numbers and no bytes, when its header arrives with the index |
| `app/js/speech-activity.js` | Decodes a window with WebCodecs and reduces it to one byte per frame: speech or not |
| `app/js/speech-sync.js` | `estimate`, `find` and `fallback` |

No route, Luna message or option starts a speech capture. There is no transport from the service to the app. The browser fixture supplies its own.

## What is accepted

Only AAC-LC, 48 kHz, stereo, 1,024 samples per frame, with a plain decoder configuration. This is the one format that decoded on the C3. AC-3 and E-AC-3 claimed support there and failed, so `isConfigSupported` is not consulted.

- **MP4:** the whole index in memory, not fragmented, exactly one audio track, frames of equal length in file order. The one data reference has to be a plain `url ` entry marked as this same file. One plain edit may hide up to 50 ms at the start and has to play the rest of its track, within 0.25 s. Delays, cuts, speed changes and longer edits are refused, also on the video track (250 ms for frame reordering).
- **MP4 media data:** every frame has to lie inside the one `mdat` box that follows the index. Its place comes from the startup index, from a prepared range in memory or from bytes playback reads. Until it is known no frame is used, and frames outside it end the capture.
- **Matroska:** exactly one audio track, unique non-zero track numbers, no compressed or encrypted tracks, no track scale or offset, first cluster at zero (up to 50 ms), known cluster sizes. Laced audio is counted and refused. A frame in a block group waits for the end of its group, since a note to discard part of it may come last.
- **Player:** exactly one native audio track, marked enabled, and exactly one in the file. The player's usual "track 0 if none is enabled" is never used. The track is fixed when the viewer asks and compared every 200 ms and again before an answer is given. Without exactly one at that moment nothing is opened for this request (`audio-selection`), also when a track appears while the built-in comparison still runs. Nobody watched that track from its arrival on. Asking again starts afresh.
- **Player, between two looks:** `change`, `addtrack` and `removetrack` on the native list end the request at once, also when the state is back to what it was. Only the arrival of the track itself, told late, is no change. A list without `addEventListener` and `removeEventListener` when the viewer asks leaves the choice unproven, so nothing is opened (`audio-selection`). Built-in answers still stand there, checked by state alone.

`uncertainty` reports the encoder delay that a player may or may not trim, under 50 ms.

### What playback keeps although this is off

One part runs in every MP4 start, also with speech sync off: `mp4-startup.js` notes where the media data box begins and ends if its header arrived together with the end of the index. It looks at no more than the 64 bytes after the index and accepts only `free`, `skip`, `wide` and `uuid` boxes before it, with sizes that fit the file. A `uuid` box has to hold its 16-byte user type after its header, here and when the boxes are read from traffic. It keeps two numbers with the index, in memory for up to five minutes. No byte from behind the index is copied or referenced, neither padding nor media. With an unknown box, a header that is cut off or one that ends past the 64 bytes nothing is noted, and joining late then depends on a prepared range or on playback reading that place.

### Where a Matroska capture may begin

Bytes are never searched for something that looks like a cluster: video data can hold a whole valid sequence of them. A capture begins only at

- the first cluster, right after the header, or
- a cluster named by the file's Cues, if the relay already holds them. It does when they lie in the first 64 KiB, or when it fetched them itself for a start at a saved place.

From there it goes on element by element. A Cues entry that does not lead to a cluster, falls inside another one or gives a time that cluster cannot contain ends the capture (`layout`). Damaged Cues are not used, nor are Cues that name a cluster more than 64 places out of file order.

The effect: **a film played from its beginning, with its Cues at the end, cannot be joined under way.** The capture passes over 8 MiB and ends with `no-anchor`, up to 0.2 s later. It works when installed before playback starts. After a seek it needs the Cues again. The Cues are not fetched for this, and they are not collected while the player reads them.

This trusts the file's own Cues. A file whose Cues deliberately name clusters hidden in its video data could still mislead it.

## Limits on work and memory

- One call looks at no more than 8,192 frames or elements. It also stops when it finds that 8 ms have passed, which it checks every 64 of them and after each batch. What is left of those bytes is passed over and the window is dropped. MP4 goes on with the next bytes, Matroska only at the next cluster named by its Cues.
- 8 ms is therefore where a call stops, not the longest it can take. One that ran over unnoticed, such as during memory cleanup, is found out at its end. It counts as `limited` as well and drops the window being filled. All of its bytes were read, so Matroska keeps its place too. A window already handed over whole stays. `maxMs` above 8 always comes with `limited` above 0.
- A prepared range of 4 MiB arrives in one call: ordinary films need 200 to 1,800 steps for it, about 0.5 ms on the Mac.
- Cues are never looked for or read while playback waits for a call. Reads that find no way in leave one note, however many there are, and 200 ms later the capture looks in memory. It reads what it finds in slices of 2,048 elements or 2 ms, checked every 64, one slice every 200 ms. A capture that ends cancels the next one. Slices count towards `cpuMs`, `maxMs` and the budgets here. Refused as damaged: over 256 fields in one cue, 400,000 elements or 100,000 clusters. On the Mac 1,500 cues took 1.2 s from the read that asked to the first frame, 20,000 took 12 s.
- At most 40 s of sound in every 75 s, read from traffic playback asked for. No request, prefetch, seek, pause or delay is added.
- At most 1 MiB of compressed frames waiting. Beyond that the window is dropped.
- Before a capture begins it reads the index: MP4 tables in slices of 20,000 entries, a Matroska header of at most 64 KiB at once. This is not part of the budgets or of `stats()`.
- Over 25 ms of work in a second makes the capture rest for 5 s, calls and Cues alike. The third time ends it.
- Decoding is paced to eight times playback speed. Over 8 ms per frame on average ends the request as `busy`.
- `waiting` drops the window being gathered. A seek, jump, speed change, error or new source ends the request.
- Sound is reduced to three numbers per frame as it is decoded, then released. Nothing is stored, logged, played or sent, and no microphone is involved. `stats()` holds counts, bytes and milliseconds only.

## Failures

- The relay calls a capture only after playback has its bytes. The first exception, from the capture or from whoever receives its frames, detaches it. Delivery, origin requests and closing the relay go on as if it had never been there.
- A batch whose receiver throws is released at once.
- However a capture ends (stopped, refused, overloaded, failed), it detaches itself and another can be installed. An old one cannot remove a newer one.
- A watcher that throws while `relay.watch` looks at what it returned, or while it is then stopped, leaves the place free for another.
- `relay.watch` gives null when it installed nothing. A source that gives null, throws or says nothing for 10 s means `unsupported` straight away.

## How an offset is decided

Activity is compared with the captions at every 0.1 s from -150 to +150 s in eight separate windows. All of these have to hold:

1. One shift stands out over all windows together.
2. Odd, even, early and late halves each reach it alone.
3. No window clearly prefers another nearby shift. At most one is unclear.
4. At least 16 starts of speech after a pause match caption starts, over at least 400 s between windows.
5. The slope over time is under 0.0004. The smallest usual conversion, 23.976 to 24 frames, is 0.001.
6. The captions reach at least 75% of the video, and the shift is within 120 s.

It is judged once, not after each window, because repeated looks would invite chance.

## Measured offline

All sound and dialogue is synthetic. These numbers do not say how well speech is heard in films. The first two tables are from before the corrections of 27 December 2026. The estimator and the detector they measure have not changed since.

`node tools/perf/speech-sync.cjs 1000` tests the decision rules on simulated detector output for a 10,263 s film with 1,404 lines.

| Case | Offered | Wrong | Error, largest |
|---|---|---|---|
| Clear dialogue, ten shifts from -119 to +118.2 s | 878 of 1,000 | 0 | 0.1 s |
| 20% of lines missed, 4 false sounds a minute | 218 | 0 | 0.1 s |
| 35% missed, 8 a minute | 0 | 0 | - |
| Half of the lines missed | 238 | 0 | 0.1 s |
| Captions 0.3 s before speech | 831 | 0 | 0.1 s |
| Fifteen cases where no shift is right | 0 of 15,000 | 0 | - |

The fifteen are silence, another film's captions, random effects, a steady beat, song phrases, long music, regular captions with speech, regular captions with regular sound, repeats every 48 s, shifts of 135 to 250 s, 25 and 24 against 23.976 frames, added scenes of 18 and 1.5 s, and captions that end at 6,336 s. Zero in 1,000 puts each case's rate below 0.4% (95% bound). One comparison takes about 18 ms on the Mac.

`node tools/perf/speech-detector.cjs 6` runs the detector on computer voices mixed with generated music and effects, six 20-minute films per mix. The detector was adjusted on the same kind of material, so expect worse from real films.

| Mix | Speech heard | Falsely marked | Offered | Largest error |
|---|---|---|---|---|
| Clear | 85% | 0.2% | 5 of 6 | 0.07 s |
| Quiet chords, song, effects, both, room noise | 78 to 85% | 0.1 to 1.2% | 5 of 6 each | 0.07 s |
| Loud chords | 61% | 0.9% | 5 of 6 | 0.10 s |
| Chords, song, effects or noise alone | - | 0 to 0.7% | 0 of 6 each | - |
| A plucked melody alone | - | **96.4%** | 0 of 6 | - |

The melody shows why activity is never treated as proof of speech. The detector costs about 33 µs a frame on the Mac. The sixth film was refused as `partial` because its -88.8 s shift pushes the first captions before zero.

`node tools/browser-fixture/run-speech-sync.cjs` plays an encoded film at normal speed in Chrome through the real relay, with real WebCodecs decoding. Each film plays to its end with and without speech sync, side by side. The Matroska capture is installed before playback. Frames from before the request are released unread. The run fails unless

- both ask the origin for the same ranges and the player asks as often,
- origin and player bytes are equal, unrounded,
- speech sync added no stall and no dropped frame, and
- Chrome contacted nothing but that film's relay and the fixture's own port. Chrome can connect to no other port on the Mac. This is tried first, with a second server that must stay unasked.

**Checked now**, with the current code: one short run on a 120 s film, 27 December 2026. It passed all of the above. It is too short for an offset, so the answer has to be `little-speech`, and `no-anchor` for the capture installed under way.

| | MP4 | MKV, installed first | MKV, installed under way |
|---|---|---|---|
| Origin requests with / without | 2 / 2 | 1 / 1 | 1 / 1 |
| Origin bytes with / without | 15,743,175 / 15,743,175 | 15,609,354 / 15,609,354 | 15,609,354 / 15,609,354 |
| Player requests with / without | 1 / 1 | 1 / 1 | 1 / 1 |
| Player bytes with / without | 15,608,561 / 15,608,561 | 15,609,354 / 15,609,354 | 15,609,354 / 15,609,354 |
| Stalls, dropped frames with / without | 0 / 0 of 2,890 | 0 / 0 of 2,890 | 0 / 0 of 2,890 |
| Capture work | 12 ms, at most 0.9 ms at once | 20 ms, at most 0.9 ms at once | 2 ms |
| Activity agreeing with the speech | 95% | 94% | - |

**Observed earlier**, with the code before the second review: one full run (`--full`), five Chrome windows at once, on a 780 s film with speech, a quiet song and effects. It has not been repeated. The run itself compared only the ranges and the number of player requests. Bytes, stalls and dropped frames were read from its output, bytes rounded to 0.01 MiB, and Chrome could then have reached other local ports without being noticed:

| | MP4 | MKV, installed first | MKV, installed under way |
|---|---|---|---|
| Known shift | +7.3 s | -12.6 s | -12.6 s |
| Answer | +7.3 s | -12.7 s | none, `no-anchor` after 60 s |
| Playback needed | 618 s | 639 s | - |
| Activity agreeing with the speech | 93% | 92% | - |
| Origin requests with / without | 1 / 1 | 1 / 1 | 1 / 1 |
| Player requests with / without | 1 / 1 | 1 / 1 | 1 / 1 |
| Read from the origin with / without | 96.33 / 96.33 MiB | 96.34 / 96.34 MiB | 96.34 / 96.34 MiB |
| Stalls, dropped frames with / without | 0 / 0 of 18,732 | 0 / 0 of 18,732 | 0 / 0 of 18,732 |
| Capture work for the whole run | 58 ms, at most 1.6 ms at once | 80 ms, at most 1.1 ms at once | 2 ms |
| Most compressed audio held | 264 KiB | 271 KiB | 0 |
| Decoding and analysis per 40 s window | 195 to 348 ms | 109 to 338 ms | - |

Chrome reads such a film in one long request without seeking, so this compares only that pattern. `tests/speech-capture.test.cjs` compares several ranges and repeated reads, also with captures that fail.

An earlier run, before the corrections, offered the same two values. It counted no reads during listening, but had no run without speech sync to compare with, and it joined Matroska films under way by searching for clusters. Its figures are superseded. Decoding took 41 to 59 ms per window then, with two Chrome windows open instead of five.

Chrome on a Mac is not the C3. This shows that the path works, not that the TV can keep up.

## Limits

- **An answer describes the part that was heard.** A cut or missing scene after the last window cannot be seen.
- **It takes about ten minutes of undisturbed playback after the request.** Four windows close together would be quicker and could not rule out a drift. How to wait that long with the timing panel open is an open product question.
- Songs, voice-over, crowds and films with other languages in the dialogue are untested. Captions for the hard of hearing include sounds that are not speech.
- Matroska films started from the beginning cannot be joined under way, unless their Cues come first.
- The time limit of one call also counts pauses that are not its own, such as memory cleanup. On a slow TV this may end evidence that was fine.
- Audio in 5.1, AC-3, E-AC-3, HE-AAC, 44.1 kHz or laced Matroska is refused. How many listings that leaves is unknown.
- Direct playback without the relay cannot be compared.
- A brief change of audio track is noticed only through the events of the native list. A player that has the event methods but never sends the events cannot be told from one where nothing changed, and an event not yet delivered when the answer is given comes too late. Whether the C3 sends them is unknown.

## Joining it to the built-in comparison

The built-in comparison is developed separately and is not in this branch. Joining takes five small edits:

1. `app/index.html`: load `speech-activity.js`, then `speech-sync.js`, before `player.js`. Add both names to the file pattern in `core.js`.
2. `player.js`, where the panel's `sync` calls it: `A.speechSync.fallback(syncTiming, P, owned)(cues, …)` in place of `syncTiming(cues, …)`.
3. `subtitle-timing.js`, for a result without a match: `result.source === 'speech' ? A.speechSync.note(result) : NOTES[…]`.
4. `subtitle-timing.js`, for a match: show the same note when `result.source === 'speech'`, so the preview is not credited to built-in subtitles.
5. A transport from the service, set as `A.speechSync.source` (below). Only after the first C3 check.

The contract:

- Switched off, the built-in comparison is called directly. The player is not inspected and its answer arrives as the same object.
- Switched on, only `no-tracks`, `no-times` and `missing` lead to listening. All other answers pass through, including `unread` and `pending`.
- Where listening would follow but the request began without one certain audio track, the answer is `audio-selection`.
- A match is `{state:'match', tenths, source:'speech'}`. `tenths` is absolute, for the captions as downloaded, whatever offset is applied. Positive shows them earlier.
- Anything else is `{state:'no-match', source:'speech', reason}`. It has no `tenths`, so the preview stays.
- Withdrawing a proof ends listening. The built-in answer then stands.
- Switched on, every answer is checked against the state at the start before it is given, also a built-in one that arrives late.
- A closed panel, another caption file, video, episode, account or profile, or a cancel means no answer at all, a built-in match included. A change of audio track or relay while the panel is open gives one `interrupted` answer in place of any other, so the panel does not wait forever.
- Nothing is previewed, kept or saved by this code.

### The transport (not built)

The smallest route that fits, bound to one relay and to this app:

- **Open.** Only while speech sync is enabled does the app add `listen: n` to its `open` call, a number it has not used before. The service keeps it with that session. Switched off, the call, its answer and the service's behaviour are what they are today.
- **Listen.** One new subscription method takes `{generation: n, window, period}`. It refuses with a single answer unless the sender is `io.github.ftanborn.velvo`, it is a subscription, the current session is open and ready with that same number, and `relay.watch` installed the capture. `A.speechSync.source` then gives null or calls `onEnd`, and the viewer is told at once.
- **Events.** `start`, `batch` (an id, times and frames in base64), `drop` and `end`, matching the four callbacks. Each batch is released by a second method with the same generation and id. Unreleased batches are bounded by the 1 MiB limit.
- **End.** Canceling the subscription stops that capture only. Closing or replacing the relay ends it. Before each event the service checks that the session is still the current one, and the app ignores any other generation.
- **Nothing else.** No address, title or file position in either direction, no storage and no log.

Matroska films without Cues in memory would need their capture installed at `open` instead, with the windows from before the request released unread, as the browser fixture does. That is work during playback nobody asked for yet, so it needs its own decision. The alternative is to leave these films unsupported.

## Checks on the C3

The chief of staff thread (CoS) owns device checks and decides when each one runs. There are three, in this order. Each answers one question, and each is **one explicitly invoked, bounded run on the film that is already playing**. None opens a second film or stream, asks the provider for anything, seeks, pauses, or changes tracks, volume or subtitles. All proofs stay false throughout, so nothing is offered to the viewer.

### 1. Does ordinary traffic give whole frames on the TV, cheaply enough?

Service only. No decoder, no frames sent to the app and none of the transport above. Everything needed is built except the way to start it, and that is small:

- One service method, in a build of its own with its own review, delivered like any other. The service has none today. It answers only the app, only for the relay that is open, and only one run at a time.
- It calls `relay.watch(source => createCapture({...source, onStart, onBatch, onDrop, onEnd}))`. `onBatch` adds up the frames, compares each time with the one before, and releases the batch at once.
- It ends after two whole windows, after 180 s, at the first `limited`, or when the relay closes, whichever is first, and stops the capture.
- It answers once, with numbers and flags only: container, accepted or the refusal reason, windows, frames, frames not 1,024 samples after the one before, `stats()`, seconds it ran, how it ended, and the relay's own counts of origin requests and stalls if it has them. Never addresses, titles, positions, times of frames or their content.

Pass: accepted, two windows, no misplaced frame, `limited` 0, `maxMs` at most 8, `cpuMs` under 1% of the time. `no-anchor` for a Matroska film started from its beginning, and a named refusal for audio that is not accepted, are answers and not failures. One MP4 is enough to begin with. A Matroska film opened at a saved place would be a second run, decided separately. `tests/speech-capture.test.cjs` does the same counting through the real relay.

It cannot show that no request was added, as there is no matching run without it. That rests on the design and the offline comparison. It says nothing about decoding, the player's clock or speech.

### 2. Does the TV decode them?

Later, and only if the first passes. This needs the transport, which is not built. Frames in and out, largest timestamp difference (at most 2 ms) and decoding time per window. Until then the only evidence is the earlier check, in which WebCodecs on the C3 decoded four short AAC-LC pieces.

### 3. Is it what the viewer hears, and when?

Separate again, and needed for `proof.selection` and `proof.clock`. The number of native audio tracks and of enabled ones, against the one in the file, whether the list has event methods, and how far a frame's time is from the player's clock. That the events are really sent needs a track to change, which these checks do not do. Until it is shown another way, `proof.selection` stays false. The clock has no method yet: the player gives no access to its sound. If the film's built-in subtitles are loaded, their distance from the speech says something about both the clock and the detector, but one film proves neither.

`proof.speech` needs real films with known captions, several of them. No check here covers that, or how many listings qualify.

No check sets a proof to true. That is a code change with its own review.
