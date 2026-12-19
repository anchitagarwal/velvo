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

- [x] Avoid waiting for another relay connection and a full track scan when fast startup fails.
- [ ] Get cold starts consistently under five seconds. Measure from pressing Play through the first moving frames at the requested position. Track preparation, the media clock and any immediate buffering separately.
- [x] Compare the same verified MP4 at the same saved position on the C3, muted with progress preserved (Dec 18, 2026, `247f533`). Times are from Play except for relay open duration.
  - Cold miss with 65,536 of 6,892,267 index bytes ready. Open took 4.30 s. Metadata arrived at 45.09 s, the seek ran from 45.12 to 47.07 s and `playing` fired at 54.95 s. The 45 s tracker expired. Independent samples showed the clock advancing from 61.07 to 67.57 s. Onset and stall count are unknown.
  - Warm full hit. Open took 1.60 s. Metadata arrived at 2.47 s, the seek took about 5 ms, the clock advanced at 6.71 s and reached smooth playback at 8.90 s with zero startup clock stalls.
  - Neither run reported a browsing claim, prepared-buffer use or video frames. Index transfer time was not isolated.
- [x] Keep already received, validated MP4 index bytes when a short native read ends mid-chunk. A loopback fixture sent 95,536 bytes before the first read ended at byte 75,535. The relay now continues at 95,536 instead of 75,536. Upstream bytes fell from 400,000 to 380,000 for identical downstream bodies. Savings are bounded by one received chunk per short read. C3 impact is unknown.
- [x] Separate startup phases in `window.__velvoStartup`. Times are milliseconds from Play with a 90 s deadline. Null means unobserved. A claimed browsing relay can have negative timestamps. Service milestones are timed on receipt in the app.
  - Compare `relayRequest` and `relayReady` for the successful subscription, including full hits. Failed subscriptions do not contribute marks.
  - Compare `relayIndexDemand`, `relayIndexFillStart` (first append), `relayIndexFilled` and `activationToMetadata`. Full hits omit the three index marks. Fill includes native read pacing.
  - Compare `activationToSeekStart` and `activationToSeekEnd` with `relayResumeDemand` and `relayResumeAccepted` (indexed MP4 keyframe only). Then compare `activationToPostSeekReady`, `activationToPostSeekPlaying`, `activationToMovingClock`, `activationToAdvancing`, `activationToSmoothClock` and any frame observations.
  - `relayPreparedHit` counts prepared bytes forwarded to native playback, excluding browser reads and rejected or canceled prefixes. `relayPreparedEnd` marks consumption of the final prepared byte unless it ends the file. `relayPreparedStall` marks an early fallback to the origin, even before a hit.
  - Watch `activationToFirstClockStall` and `activationToFirstClockStallEnd` through 15 s after smooth clock, within the 90 s deadline. After motion, a waiting event or a gap with more than 850 ms of lost media time at the current speed starts a stall. Only renewed advancement ends it. Pause, reload or cleanup leave an unresolved end null. Legacy stall totals stop at smooth clock and count callback gaps over 850 ms even when the clock kept pace.
- [x] Verify the performance changes locally on Dec 18, 2026. All 243 tests, ES5 parsing, whitespace checks and joint app/service packaging passed.
- [ ] After an authorized deployment of the updated fork head, repeat the cold and warm MP4 pair. Compare the first stall to prepared end or fallback before changing prefetch. Timing proximity alone cannot establish a cause.
- [ ] Collect cold MKV resume evidence. Prepared range marks are available. MKV has no index fill or indexed resume-demand marks.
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
