# Velvo tasks

## Content details

- [ ] Fix the overlap between the Play button and More Like This on the content page. Verify long titles, synopsis text and multiple rows of badges on the TV.
  - Done locally: More Like This and the series episodes now follow the header's real height, never starting higher than before. Actions scroll the header back into view, and late language or rating changes keep the focused item visible. The cast line keeps its two-line limit. Unit tests and an offline browser fixture with synthetic two-line titles, long synopsis and cast, and three rows of badges showed no overlap.
  - TV check pending: the same cases on the C3, including focus movement between the actions and the rows below.

## Continue Watching

- [x] Remember a working alternate movie across app restarts for the current IPTV account and profile. After a full close and relaunch on the C3, Continue Watching opened only the verified MP4, with no lookup or copy picker. The clock advanced near the saved position after about 10 seconds. Watch history was unchanged during the muted test.
- [ ] Add a heart beside Remove to add or remove the movie or series from My List without opening Details. Keep OK on the tile as direct resume.
  - Done locally: the heart saves the original movie or series, not the episode or an alternate copy. My List and a matching carousel heart update at once, without reloading Home. Up from the tile reaches Remove, then the dots. Left and Right move between Remove and the heart, and Down or Back returns to the tile. Unit tests cover the remote, pointer and saved states. An offline browser fixture checked the layout.
  - TV check pending: remote and pointer use on the C3, and My List after a relaunch.

## Genre search

- [ ] Show one poster per movie in Movies → genre results, with a dropdown to choose a version.
  - Group matching copies before pagination. Keep the first card's position in the existing year and rating order. Match by trusted movie ID or, when unambiguous, cleaned title and year. Keep remakes and conflicting matches separate.
  - Show a small “4 versions ▾” on posters with multiple copies. Click or OK opens a dropdown anchored to the poster. Up and Down move through versions, OK opens Details for that copy, and Back returns focus to the poster. Single copies open Details directly.
  - Lead with short labels such as “4K · HDR”, “1080p · Hindi”, “720p” and “CAM Rip”. Strip repeated titles and release tags. Show language, cut or source when it helps distinguish copies. Use “Quality unknown” for missing data and keep same-quality copies individually selectable.
  - Highlight the last working version when known. Otherwise list higher resolutions first and camera recordings last. Verify on the C3 with the remote and pointer, including returning from Details without losing the selected version or scroll position.
  - Done locally: one card per film across all loaded genres, a version dropdown with short labels and “Last worked”/“Verified” marks, and chosen-copy playback and recovery. Remakes, conflicting IDs or years and extras stay separate; ranking and ordinary resume are unchanged.
  - Offline evidence: unit tests and `node tools/browser-fixture/run-genre-versions.cjs`.
  - TV check pending on the C3: remote and pointer, return from Details, and grouping against the real catalog.
- [ ] Show one poster per show in Series → genre results, with the same version dropdown.
  - Done locally: the Movies dropdown for shows, with its own index. Reboots, conflicting IDs or years, and season or episode listings stay separate.
  - Offline evidence: unit tests and `node tools/browser-fixture/run-series-versions.cjs`.
  - TV check pending on the C3: remote and pointer, and grouping against the real series catalog.
- [ ] Press Right on the last genre tile in a Movies or Series row to reach the first tile of the next row. Stay on the final tile if no row follows.
  - Done locally: Right goes to the next row's first tile even when another tile in that row was selected before. It stays on the last tile of a short final row. Up, Down, the sidebar, Back, Trending and the compact genre search are unchanged. Unit tests cover Movies and Series.
  - TV check pending: Movies and Series on the C3.
- [x] Search by genre and open the matching movie or series collection. Preserve the search and selection on Back.
- [x] Map provider categories and available metadata to genres, including films that belong to several genres.
- [x] Order results by newest release year, then highest rating within each year. Refresh IMDb rankings on new visits and preserve the current page on Back.

## Movies landing page

- [x] After opening Movies from Home, press Left to highlight Movies in the sidebar. Press Right to restore the previous item. Check Series and provider categories too.
- [x] Open Movies on a discovery page and keep the provider category list accessible.
- [x] Feature new releases in a Latest carousel with selectable dots.
- [x] Add a Trending movies row, ordered by newest release year and then highest rating.
- [x] Add colorful genre tiles. Each tile opens that genre's movies, newest year first and highest rated first within each year.

## Series landing page

- [x] Open Series on a discovery page with access to the original provider categories.
- [x] Feature new series in a Latest carousel with selectable dots.
- [x] Show Trending series when supplied, otherwise Top recent picks. Order by newest release year and then highest rating.
- [x] Add genre tiles that open series results in the same order as Trending.

TV checks covered both carousels, provider categories, sidebar focus and the first 48 results in each Action collection. The playlist supplied Trending for movies only.

## Home movie sorting

- [x] Sort the full movie category before choosing the first 30 titles.
- [x] Show the newest release year first. Read the year from metadata or a formatted title suffix.
- [x] Within each year, use the cached IMDb score when available, otherwise the playlist rating. Break ties by date added.
- [x] Put missing years and ratings last in their groups. Preserve catalog order for exact ties.
- [x] Keep Continue Watching, My List and series ordering independent. Keep tiles still as new ratings arrive.
- [x] Use valid release dates when year fields contain placeholders. Compare unrounded playlist scores before formatting them for display.
- [x] Compare the displayed movie rows on the TV with their full category lists.

## IMDb and Rotten Tomatoes coverage

- [x] Count missing ratings on Home and check metadata, caching, request limits and display behavior.
- [x] Fix avoidable omissions and verify that available scores appear on the correct movie.
- [x] Show ratings on small movie posters and verify that scores fit in the Movies grid.
- [x] Test missing scores, ambiguous titles, temporary service failures and retries.
- [x] Recover alternate titles with conservative fuzzy matching while keeping remakes and sequels separate.

## Carousel controls

- [x] Keep Play, Details and the heart in the action row. Stop Right on the heart from switching slides.
- [x] Press Down from an action to focus the dots. Use Left and Right to change slides.
- [x] Verify that Up returns to the previous action and Down from the dots enters the first content row.
- [x] Return from Continue Watching through Remove and the dots before reaching the carousel actions.

## Home navigation and release

- [x] Return to the original tile when leaving the sidebar and keep rapid navigation within a row.
- [x] Restore row focus during rapid vertical moves.
- [x] Verify removal from Continue Watching on the TV using a copy of saved progress.
- [x] Repeat the Home checks after packaging the carousel update.
- [x] Publish the tested build's source to the GitHub fork.
- [ ] Verify the first hosted Velvo CI run on a pull request and a push to the fork's `main`. On the next authorized TV deployment, confirm the Mac installs that exact green head and launches Velvo in place.

## Performance follow-up

- [ ] Reduce the delay when selecting Movies in the sidebar. On the C3, time the first visible titles and the first responsive navigation from selection. Compare the first visit after launch with a return visit and separate catalog loading, sorting and rendering time.
  - Offline baseline at `ee93dc9` ranked 36,706 entries across picks and overlapping genres for 12,000 synthetic listings. Version grouping first ran when a genre opened. The C3 share of ranking in the delay is still unmeasured.
  - Done locally: every row of a catalog is now ranked from one score snapshot, so a listing in several genres has its year, IMDb or playlist score and date read once. The order is unchanged, including exact ties, records without an ID and a different record reusing an ID. Version grouping still runs only when a genre opens. The saved ranking revision uses the snapshot's time, so an IMDb score that expires while ranking runs makes the next load rank again (manual-clock test). Expiry of a provider IMDb-ID match alone still does not change the revision.
  - Offline with `node tools/perf/discovery-ranking.cjs` (real app scripts, 12,000 synthetic listings, 36,119 ranked entries, medians of 15 runs on the Mac, `--ref HEAD` for before). Ranking fell from 24.5–25.0 to 15.9–16.1 ms without an OMDb key and from 31.0–31.3 to 18.7–18.8 ms with 400 cached IMDb scores. A re-rank after new scores fell from 29.8 to 18.0 ms. Every row's order digest matched. Converting the provider list (about 45 ms) and building the genre lists (about 32 ms) now cost more than ranking. The first genre's grouping took about 40 ms. These are Mac timings only.
  - `window.__velvoDiscovery` keeps eight numeric records for Movies and Series pages and genre results: sidebar input delay, cold, joined or cached load, category and list fetch, list conversion, build, ranking and re-ranking with entry counts, rows in the page, the paint opportunity after them and the first input after them. `activationToFirstInput` includes the viewer's own wait. `firstInputDelay` is only the time the input waited for busy work, and `firstInputHandlerMs` is handling time until the window's bubbling listener. For a handler that stops propagation, such as a carousel dot, it runs until the first task after the input or the next input, so it can include other queued work. That task ends only its own page's input, never a later page's after two fast stopped clicks (manual-clock test). Only the first input after the rows is sampled, and only numbers are kept between events. Keys pressed while loading are counted with their longest delay. The rows' paint opportunity is still recorded after a quick first input while the page stays open. Genre records stamp the catalog on arrival and add `versionIndexMs`, `groupMs`, entries and cards from the later grouping, which `rowsRenderMs` excludes. A paint opportunity means the page could render, not that a frame was shown.
  - TV check pending on the C3: first visit after launch and a return visit for Movies, then Series and one genre. Read ranking against conversion, build and rendering before changing anything else.
- [x] Avoid waiting for another relay connection and a full track scan when fast startup fails.
- [ ] Get cold starts consistently under five seconds. Measure from pressing Play through the first moving frames at the requested position. Track preparation, the media clock and any immediate buffering separately.
  - Offline at `ee93dc9`, changing read pacing varied a 1 MiB MP4 index fill from 1 to 420 ms. Missing and truncated MKV cues both yielded byte-exact fallback reads. Delaying native demand or the upstream response produced similar delivery gaps. Capture both timings on the C3 before changing prefetch.
  - Done locally: the relay now reports how the MP4 index reached native playback (`relayIndexServeStart`, `relayIndexServed` and a `relayIndexDelivery` summary, full hits included) and the first contiguous native demand after the prepared range (`relayRefillDemand`, `relayRefillStart`, `relayRefillFirstByte` and a `relayRefill` summary). See the startup phases below.
  - Offline loopback with `node tools/perf/relay-index-delivery.cjs` and a 1 MiB index: one native read took 2–4 ms. Eight sequential reads took 16 ms with an immediate origin, and 742 ms when each new origin request waited 100 ms, because each short read opened its own request (7 requests, 722 ms waiting, 15 ms of gaps). Pacing the eight reads 40 ms apart added about 310 ms of gaps, reported separately. Keeping one validated origin response open across short sequential index reads would remove that per-request wait, but it changes the main transfer loop. A rerun after the delivery correction attributed 718 of 719 ms of waiting to `responseWaitMs`. Implement it only if the C3 shows several index reads whose requests and `responseWaitMs` dominate the fill, rather than `gapMs` or chunk waiting (`waitMs` minus `responseWaitMs`), which points at throughput.
- [x] Compare the same verified MP4 at the same saved position on the C3, muted with progress preserved (Dec 18, 2026, `247f533`). Times are from Play except for relay open duration.
  - Cold miss with 65,536 of 6,892,267 index bytes ready. Open took 4.30 s. Metadata arrived at 45.09 s, the seek ran from 45.12 to 47.07 s and `playing` fired at 54.95 s. The 45 s tracker expired. Independent samples showed the clock advancing from 61.07 to 67.57 s. Onset and stall count are unknown.
  - Warm full hit. Open took 1.60 s. Metadata arrived at 2.47 s, the seek took about 5 ms, the clock advanced at 6.71 s and reached smooth playback at 8.90 s with zero startup clock stalls.
  - Neither run reported a browsing claim, prepared-buffer use or video frames. Index transfer time was not isolated.
- [x] Keep already received, validated MP4 index bytes when a short native read ends mid-chunk. A loopback fixture sent 95,536 bytes before the first read ended at byte 75,535. The relay now continues at 95,536 instead of 75,536. Upstream bytes fell from 400,000 to 380,000 for identical downstream bodies. Savings are bounded by one received chunk per short read. C3 impact is unknown.
- [x] Separate startup phases in `window.__velvoStartup`. Times are milliseconds from Play with a 90 s deadline. Null means unobserved. A claimed browsing relay can have negative timestamps. Service milestones are timed on receipt in the app.
  - Compare `relayRequest` and `relayReady` for the successful subscription, including full hits. Failed subscriptions do not contribute these two marks.
  - Every subscription opened or claimed counts in `relayAttempts`. `relayFirstRequest` and `relayRetryRequest` stamp the first and retried request, `relayFirstFailure` the first timeout or failure and `relayTimeouts` the 6 s expiries. `relayClaimed` marks a browsing relay taken over by playback. `activationToSourceAttach` stamps when the player set its source, with `sourceRelay` 1 for the relay and 0 for the direct fallback. A late `relayRequest` with a timed-out first attempt shows the 6 s wait and retry.
  - Bytes count as delivered once the native response accepted them: a write without backpressure, after its drain, or for the final bytes once the response finished without a socket error. Accepted means handed to the loopback socket and the OS, not read or decoded by the player. Where a socket has no `errored` property (before Node 18, as on webOS Node 12), a finished response counts only if its socket is still writable or was ended normally (`Connection: close`); a destroyed socket does not, and before Node 12.9 a normal close is undercounted rather than overcounted. Bytes of a response the TV closed first, browser reads and bytes a guarded resume still holds do not count. Durations are wall-clock time with at least one native read of the phase in that state, so overlapping reads do not end each other's waits or drains. Durations are on the service clock, and an omitted field was not observed.
  - `relayIndexDelivery` (MP4 only), reported once native reads together delivered every index byte, in any order and with repeats. A probe of the last bytes alone no longer counts. Coverage needing more than 64 separate ranges is abandoned unreported. Fields: native `reads` and `browserReads`, `fullHit`, `durationMs` from the first native index read until fully delivered, total `bytes` including repeats split into `cacheBytes` and `upstreamBytes`, origin `requests` counting each logical range attempt (a rejected reused signed redirect and the fresh redirect after it are two; redirect hops and the reused opening response are none), `waitMs` and `maxWaitMs` for origin data or another reader filling the index, `responseWaitMs` (the part of `waitMs` spent on new origin response headers, so the rest is chunk arrival, retry pauses or another reader), `drainMs` while the TV did not accept bytes, and `gapMs`/`maxGapMs` between native reads with none open.
  - `relayRefill` (MP4 and MKV prepared ranges): `crossed` 1 when the same response ran past the prepared end and 0 for a new request at its first byte, `gapMs` since the prepared end, `startMs` to the first new origin request, `responseMs` to the first accepted origin response headers including failed attempts and retry pauses, and `firstByteMs` to the first delivered byte, all from the demand. Then `bytes` and `requests` (counted as for the index) within 20 s, `waitMs`, `maxWaitMs`, `responseWaitMs`, `drainMs`, whether it was still `waiting` or `draining` when reported, and exactly one outcome: `complete`, `failed` (relay gave up or the origin rejected the range), `canceled` (the TV closed it) or `windowElapsed` (still open after 20 s). Browser reads, other offsets, a prepared range that ends the file and later refills are ignored. Only the first refill per relay is reported, and only to the active subscription within 90 s. Reads outside both phases do not read the clock per chunk.
  - Compare `relayIndexDemand`, `relayIndexFillStart` (first append), `relayIndexFilled` and `activationToMetadata`. Full hits omit the three index marks. Fill includes native read pacing.
  - Compare `activationToSeekStart` and `activationToSeekEnd` with `relayResumeDemand` and `relayResumeAccepted` (indexed MP4 keyframe only). Then compare `activationToPostSeekReady`, `activationToPostSeekPlaying`, `activationToMovingClock`, `activationToAdvancing`, `activationToSmoothClock` and any frame observations.
  - `relayPreparedHit` counts prepared bytes forwarded to native playback, excluding browser reads and rejected or canceled prefixes. `relayPreparedEnd` marks native demand reaching past the final prepared byte, unless it ends the file: a response crossing it, or a response ending exactly on it once that response finished. One the TV closes first is no end, so the next read there is not a refill. `relayPreparedStall` marks an early fallback to the origin, even before a hit.
  - Watch `activationToFirstClockStall` and `activationToFirstClockStallEnd` through 15 s after smooth clock, within the 90 s deadline. After motion, a waiting event or a gap with more than 850 ms of lost media time at the current speed starts a stall. Only renewed advancement ends it. Pause, reload or cleanup leave an unresolved end null. Legacy stall totals stop at smooth clock and count callback gaps over 850 ms even when the clock kept pace.
- [x] Verify the performance changes locally on Dec 18, 2026. All 243 tests, ES5 parsing, whitespace checks and joint app/service packaging passed.
- [x] Correct the delivery and page diagnostics locally on Dec 18, 2026, uncommitted on `ee93dc9`: index coverage instead of a last-byte check, delivery counted after the TV accepted bytes, overlap-safe waits and drains, header wait split out, explicit refill outcomes, no per-chunk clock reads outside both phases (0 `Date.now()` calls for a 32 MiB Matroska read, as at `ee93dc9`), the ranking revision time, carousel-dot and quick-input timing, and genre catalog stamping. All 369 tests, ES5 parsing, whitespace checks, joint app/service packaging and both offline selector fixtures (no outside requests) passed. Not yet checked on the C3.
- [x] Fix index interval lifetimes locally on Dec 18, 2026, uncommitted on `ee93dc9`: a native response now leaves its open wait, header-wait and drain intervals once when it settles, so a read canceled in a retry pause no longer counts the following gap as `waitMs`, and its late timer cannot end another reader's wait. A loopback regression test covers it. All 376 tests, whitespace checks and joint app/service packaging passed. Not yet checked on the C3.
- [x] Correct four diagnostic issues locally on Dec 18, 2026, uncommitted on `ee93dc9`: a response ending exactly on the prepared end reports it only once the response finished, so a canceled one no longer turns the next read into a refill; sockets without `errored` no longer count an aborted end as delivered; index and refill `requests` count the fresh redirect after a rejected signed one; a late fallback task from a stopped input no longer ends the next page's first input; and inactive backpressure waits no longer add a promise per write. Playback bytes, request policy, prefetch limits and recovery are unchanged. All 375 tests, ES5 parsing, whitespace checks, joint app/service packaging and both offline selector fixtures (0 outside requests) passed. Loopback and Mac only; not checked on the C3.
- [x] Verify the ranking snapshot and the new page, attempt, index-delivery and refill diagnostics locally on Dec 18, 2026, uncommitted on `ee93dc9`. All 356 tests, ES5 parsing, whitespace checks, joint app/service packaging and both offline selector fixtures passed. In headless Chrome the Movies trace recorded the sidebar input delay, paint opportunity and first-input timings with no outside requests.
- [ ] After an authorized deployment, repeat a matched cold and warm resume of the same verified copy at the same target. Pass only with sustained moving picture under 5 s from Play at the target and no stall in the 15 s follow-up. Read `relayAttempts`, `relayIndexDelivery`, `relayRefill` and the source attach time with the existing phases. Then check full-length playback, audio, subtitles and stability.
- [x] Repeat the muted C3 MP4 pair on Dec 18, 2026 at `5a78591`. Both resumed the verified copy directly from Continue Watching at the saved position and preserved history. Times below are seconds from Play. Neither run reported frames, indexed keyframe demand, prepared-range events or a clock stall through 15 s after smooth clock. There was no stall to compare with range exhaustion.
  - Cold, 65,536 of 6,892,267 index bytes ready. Successful relay request at 6.07, ready at 7.64. Index fill ran from 7.71 to 30.52 including native pacing. Metadata at 30.83, seek 30.86–32.88, post-seek playing 37.57, clock advancing 38.36, smooth 40.23.
  - Full index hit. Relay request at 0.03, ready at 1.63, metadata at 6.49, seek 6.519–6.520, post-seek playing 9.46, clock advancing 10.26, smooth 12.45. One pair cannot establish a speedup.
- [x] Collect cold MKV resume evidence on the C3 at `5a78591` on Dec 18, 2026. The muted run used a temporary four-minute target and preserved history. Relay ready at 1.93 s, metadata 2.31 s, seek 2.33–5.08 s. Prepared bytes were first used at 3.84 s and exhausted at 7.54 s. Clock movement at 11.81 s, stall from 13.12 to 22.99 s, smooth clock at 24.70 s. No frame callbacks or early prepared-range fallback observed. The stall began 5.58 s after exhaustion. Investigate refill during this gap before changing prefetch.
  - Pending on the C3: repeat this MKV resume and read `relayRefillDemand`, `relayRefillStart`, `relayRefillFirstByte` and `relayRefill` against the stall. A late demand points at native pacing, a slow response or first byte at the origin, and `drainMs` at the TV not reading. Loopback tests cover a refill in the same response and in a new request, ignored browser and unrelated ranges, cancellation, and missing or truncated cues with exact fallback reads.
- [ ] If playback speed controls are added, skip inferred stalls across rate changes. A synthetic switch from 1× to 2× just before a delayed callback caused a false first stall. Velvo currently leaves the rate alone.
- [x] Separate timing from Play until clock movement, reported video frames and sustained playback. The TV exposed frame callbacks but delivered none in the first two tests.
- [x] Diagnose the 80 s resume stall after a successful seek. The provider sent empty video data at the saved position. Offer a different copy when this happens on a supported MP4.
- [x] Compare direct native playback at the same saved position. Bypassing the relay and track selection took 35.94 s to load metadata. The TV was still seeking at 78 s with no buffered data at the target. The direct test never reached the condition for a pause and resume attempt.
- [x] Test delayed seeking and recovery with the full MP4 index cached. The clock advanced from the beginning at 4.13 s, then seeking to the saved position stalled through the 40 s limit. In a separate 78 s run, an immediate seek completed at 2.42 s. Neither a pause and resume nor a 0.25 s forward seek restored clock movement.
- [x] Trace the native decoder's requested byte ranges against the MP4 index. The request matched the video keyframe exactly. The provider returned HTTP 206, but the first 256 KiB at that offset were entirely zero in direct and relayed reads. The beginning contained 96 valid HEVC samples. The same TV resumed a different movie successfully.
- [x] Rule out prefetch, the 24 subtitle tracks and the second audio track as the cause of this stall. Removing them from the test did not restore playback. Closed, open-ended and aligned requests all returned zeros near the saved time.
- [x] Detect a zero-filled prefix at the indexed AVC/HEVC resume keyframe, retry it once from the provider and protect the saved position until playback advances.
- [x] Offer another matching movie copy. Cancel returned to Home with progress unchanged on the C3. The first MP4 choice resumed at the saved position, with one English audio and two English subtitle tracks detected. The muted test verified clock movement. Audio quality and subtitle rendering still need a viewing check.
- [ ] Reduce buffering on the working copy. A cold selection took 26 s to advance. With the copy remembered for the session and its index cached, the clock moved after 5.2 s, then buffered from 7.5 to 12.6 s before sustained playback.
- [x] Compare the TV’s network speed with the movie transfer. The TV reached 110–116 Mbps in independent downloads. Both direct and relayed requests for one MP4 ran at about 4 Mbps. Its 12.3 MB front index alone needs roughly 25–27 seconds at that rate.
- [x] Reuse verified partial MP4 indexes on quick retries. After an 8.5 s gap, the TV returned the same 1.25 MiB in 16 ms instead of 2.68 s once the relay opened.
- [x] Start preparing the movie while loading Details. On the TV a single preparation started 0.56 s before the provider returned the movie details.
- [x] Separate metadata loading from startup after a seek. The original 14.66 s result measured the clock. Subsequent tests took 26.4 s for cold metadata, 23.8 s with 1.84 MB retained and 1.0 s with the full index ready. The fully cached seek still stalled with automatic track selection disabled.
- [ ] Check more MKV files, including ones with missing or incomplete cue tables.
- [ ] Verify the latest relay changes during a full-length playback session.

## Completed

- [x] Preserve native audio and video with small, shadowed text subtitles.
- [x] Add subtitle discovery, local subtitle storage, online matching, and English then Hindi audio preferences.
- [x] Add English search keys, voice search and optional movie ratings.
- [x] Add accelerated seeking, frame previews, OK to confirm, and Back to cancel.
- [x] Share stream headers and prepare a bounded buffer near a saved position. Support mislabeled MKV files.
- [x] Resume silently and keep the carousel clear of the first Home row.
- [x] Add removal from Continue Watching while retaining movie and episode progress.
