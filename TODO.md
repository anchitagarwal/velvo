# Velvo tasks

## Genre search

- [ ] Let viewers search for movie genres by name and open the matching genre from Search.
- [ ] Map provider categories and title metadata to genres, including films that belong to several genres.
- [ ] Order results by newest release year, then highest rating within each year.

## Movies landing page

- [ ] Open Movies on a discovery page and keep the provider category list accessible.
- [ ] Feature new releases in a Latest carousel with selectable dots.
- [ ] Add a Trending movies row, ordered by newest release year and then highest rating.
- [ ] Add colorful, Spotify-style genre tiles. Each tile opens that genre's movies, newest year first and highest rated first within each year.

## Series landing page

- [ ] Open Series on a discovery page with access to the original provider categories.
- [ ] Feature new series in a Latest carousel with selectable dots.
- [ ] Add a Trending series row, ordered by newest release year and then highest rating.
- [ ] Add genre tiles that open series results in the same order as Trending.

For both landing pages, check whether the provider supplies popularity data. If it doesn't, label the row “Top recent picks” so the name reflects the ranking.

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

## Performance follow-up

- [x] Avoid waiting for another relay connection and a full track scan when fast startup fails.
- [ ] Get cold starts consistently under five seconds. Measure from Play until the media clock advances at the requested position. Log preparation time separately.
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
