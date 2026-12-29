<p align="center"><img src="logo/png/icon-512.png" width="128" alt="Velvo logo"></p>

<h1 align="center">Velvo</h1>

<p align="center"><b>A free, open-source IPTV player for LG webOS TVs that lets you choose the subtitle and audio language.</b></p>

<p align="center">English · <a href="README.tr.md">Türkçe</a></p>

---

## Why Velvo?

Many IPTV players on LG TVs can't switch **embedded subtitle and audio tracks**. If your movie has ten subtitle languages, you're stuck with whatever plays first. Velvo was built to fix that. It reads the tracks inside the file, shows which languages are available before you press play, and lets you switch them from the player.

Velvo is free. It has no ads, no accounts and no tracking.

## Features

- **Your own playlist**: Xtream Codes API (server, username, password) or an M3U/M3U8 playlist URL
- **Subtitles and audio**:
  - Switch embedded subtitle and audio tracks while playing
  - Language badges on the detail page (for MKV and MP4 files they're detected before playback)
  - Subtitle style: size, color and position. For supported MKV and MP4 text tracks, Velvo draws the subtitles with a dark shadow.
  - The app remembers your audio and subtitle choice for each series, so the next episode starts the same way
- **Playback controls**
  - Hold Left or Right on the play bar for increasingly large skips and a frame preview. Press OK to play from the new time or Back to cancel.
  - **Scene facts** pauses a movie or episode and shows a few facts with sources, such as a filming location. It needs an [optional service on your own Mac](companion/scene-facts/README.md). See [Scene facts](#scene-facts).
- **Home**
  - Press Down from Play, Details or the heart to focus the carousel dots. Left and Right change slides. Up returns to the last action and Down enters the first row.
  - Movie categories show the newest release years first. Each year is sorted by cached IMDb score when available, otherwise by playlist rating. Continue Watching and My List keep their own order.
  - Press Right from the sidebar to return to the tile you left.
  - In Continue Watching, press Up on a tile to focus Remove, then OK. The same action is available from the title details. Removing a title keeps its resume position.
  - Enter an optional OMDb API key under Movie Ratings to show available IMDb and Rotten Tomatoes scores on Home, Movies, Search, My List and movie details.
  - If an exact lookup fails, Velvo checks for alternate titles with the same release year. It skips ambiguous results and conflicting sequel numbers.
  - A dash means one score is missing. “Ratings unavailable” means Velvo could not verify a match with scores. A separate star rating comes from your playlist.
- **Movies and Series**
  - Browse the Latest carousel or open Categories for the original provider lists. Press Down to select the carousel dots, then Left or Right to change titles.
  - Trending uses the provider’s Trending categories. When those are unavailable, Top recent picks highlights new releases with high ratings.
  - Browse by genre to see recent releases first, with higher-rated titles first within the same year. A title can belong to more than one genre.
  - Search for a genre such as “comedy” with the on-screen keyboard or voice input. Choose the movie or series result to open the matching collection.
  - Genre coverage depends on playlist categories and available metadata. Titles without a known genre remain available in Categories and title search.
- **Built for the TV**:
  - Cinematic home screen with dynamic rows
  - Movies, series with seasons and episodes, live TV, search, My List and "continue watching"
  - Works with both the Magic Remote and the standard remote
- **Profiles**: each person has their own language preferences, watch progress and list
- **Interface languages**: English and Turkish. The app picks one from your TV's language automatically. [Add yours!](#translations)

## Disclaimer

**Velvo is only a media player. It does not include, provide, sell or link to any channels, movies, series or playlists.**

You need your own playlist from a provider you are legally entitled to use. The Velvo project does not endorse piracy. Watching content without the rights holder's permission may be illegal where you live, and you are responsible for what you play. The bundled [demo playlist](docs/demo.m3u) contains only openly licensed films and public test streams.

## Try it with the demo playlist

On the login screen, choose **M3U** and enter:

```
https://ftanborn.github.io/velvo/demo.m3u
```

*Sintel* in the demo list has one audio track and ten embedded subtitle languages, so you can test subtitle switching right away.

Velvo also reads two optional M3U attributes, `tvg-backdrop` (a landscape image for the home screen and detail page) and `tvg-plot` (a short summary). The demo playlist shows how to use them.

## TV setup and releases

Velvo uses LG's free developer tools for TV releases.

1. Create a free account at [webostv.developer.lge.com](https://webostv.developer.lge.com).
2. On the TV, install **Developer Mode** from the LG Content Store. Sign in with that account, turn on *Dev Mode Status* and restart the TV.
3. Open Developer Mode again and turn on *Key Server*.
4. On the release Mac, install Node.js 24 LTS, GitHub CLI (`gh`), and the webOS CLI.

```bash
npm install -g @webos-tools/cli@3.2.6
```

```bash
ares-setup-device
```

Add the TV as `lg-tv` with its IP address, port `9922` and user `prisoner`.

```bash
ares-novacom --device lg-tv --getkey
```

Enter the passphrase shown in the Developer Mode app.

Run the release script from the repository root on the Mac. The Git remote `fork` must point to the GitHub fork that releases Velvo, and `gh` must have read access to its Actions runs.

- `node scripts/tv-release.cjs` checks a fresh export of `fork/main`, builds the app and service, and reports CI status. Local checks can pass while CI is pending or unavailable. The command removes its temporary package and does not contact the TV.
- `node scripts/tv-release.cjs --deploy --playback-cleared` installs on `lg-tv`. Run only with explicit authorization to deploy from this Mac and after confirming the TV is idle or getting current permission to interrupt. The script requires a successful **Velvo CI** push run for the current `fork/main` revision, builds from a fresh export, and rechecks CI and the branch head before updating the app in place. It launches Velvo and verifies it is running.

To package a feature build locally for development, run the following command. Use the Mac release script for every TV install, including tests.

```bash
ares-package app service -o dist
```

The Developer Mode session expires after about 50 hours. Use *Extend* in the Developer Mode app to keep the app installed.

## Compatibility

- The local VOD relay requires a TV with Node.js 12 or later for webOS services. Velvo uses direct playback if the service is unavailable.
- Tested on an LG 55SK7900 (2018 model) with a Chrome 38 web engine. Newer webOS TVs should also work.
- **Audio switching** uses the standard HTML5 `audioTracks` API.
- **Embedded subtitles** use the webOS media service (`luna://com.webos.media`), the same approach other open-source webOS players take.
  - MP4 tracks are read from bounded byte ranges, including files with metadata at the end. The server must honor Range requests. The local relay shares startup bytes with the native decoder. The MP4 index limit is 16 MiB. Fragmented MP4 track discovery is unsupported.
  - A quick retry can reuse the part of a front-loaded MP4 index already downloaded. The relay checks the source, file length, available validators and first 64 KiB before continuing. It keeps one index in TV memory for up to five minutes. Closing the player releases the stream immediately. The service can exit after 90 seconds of inactivity, clearing the cache sooner.
  - This service isn't officially documented.
  - For non-fragmented MP4 with compatible timed text (tx3g) sample tables, Velvo reads subtitle samples as needed and draws them over the native video. Small uses 28 pixels at the app’s 1080p resolution. If subtitle reads fail, Velvo falls back to the TV renderer. Indexed Matroska text tracks can also use the overlay. Other formats use native styling.

## Development

- The interface runs from `app/` using plain HTML, CSS and JavaScript. Package it together with the local Node.js service in `service/`.
- Run the local regression suite with `node --test tests/*.test.cjs` on a recent desktop version of Node.js.
- **Keep the browser code in ES5.** Older webOS TVs run Chrome 38, so these won't work there:
  - JavaScript: `let`/`const`, arrow functions, template strings, `Object.assign`, `Array.prototype.find`, `includes`, `startsWith`, `closest`
  - CSS: variables, grid, flex `gap`
- For a quick check, open `app/index.html` in a desktop browser. It falls back gracefully when webOS services aren't there.
- For on-TV debugging, run:

```bash
ares-inspect --device lg-tv --app io.github.ftanborn.velvo --open
```

```
app/
  index.html        entry point
  appinfo.json      webOS app manifest
  css/app.css       all styles
  js/core.js        helpers, Xtream + M3U adapter, storage, profiles, focus engine, router
  js/i18n.js        interface translations
  js/mp4.js         bounded MP4 track metadata reader
  js/subtitle-*.js  subtitle drawing, timing panel, automatic sync and picking
  js/scene-facts.js scene facts panel, pairing and permissions
  js/relay-frame.js picture of the paused moment from video kept in memory, only if allowed
  js/player.js      container detection, MKV track detection, language preferences, player screen
  js/screens.js     home, detail, browse, live TV, search, settings, login
  lib/webOSTV.js    LG webOSTV.js library (Apache-2.0)
service/            local playback relay and MP4 and MKV resume support, and the connection for scene facts
companion/          optional scene facts service for a Mac, not part of the package
tests/              local regression tests
logo/               logo sources (SVG) and exported PNGs
docs/               GitHub Pages: privacy policy, demo playlist (demo.m3u) and its images
store/              LG Content Store materials: listing text, screenshots, UX scenario, self-checklist
```

## Translations

The interface is written in Turkish and translated at runtime. To add a language (for example German):

1. In `app/js/i18n.js`, add a `DICT.de` dictionary. Copy `DICT.en` and translate the values.
2. Add `RULES.de` for sentences that contain numbers, such as episode numbers or durations.
3. Add `['de', 'Deutsch']` to `A.UI_LANGS`.

Pull requests are welcome.

## Roadmap

- [Current playback and Home tasks](TODO.md)
- EPG / TV guide for live channels
- More interface languages
- Samsung Tizen version

## License

Velvo is licensed under the [GNU General Public License v3.0](LICENSE). You're free to use, study, share and change it. If you distribute a modified version, it must stay open source under the same license.

Third-party components and demo content credits are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Privacy

Your playlist details and preferences stay on your TV. See [the privacy policy for this build](PRIVACY.md) for information about provider requests and optional services.

### Scene facts

Choose **Scene facts** in the player controls during a movie or an episode. Velvo pauses and opens a panel. It shows and counts only facts about the moment you paused at, each with its source, or says **No scene facts for this moment**. Anything else that was found waits behind a row with its own name, such as **Movie facts**. OK opens it and Back returns to the scene. There are up to six cards in all. The picture stays paused while the panel is open, also if the TV starts playback. Back from the scene closes the panel and playback goes on if it was playing before. Live TV has no such button, and nothing is looked up until you press it.

The facts come from a service you run on your Mac: from your own notes, and if you turn it on there, from a web search. In local mode, Apple Vision on your Mac (or a Qwen3-VL model, if you installed and chose it there) can recognize objects in a paused picture and use those guesses to rank your existing notes. Local mode uses no cloud services or API keys. Without notes or a key, the Mac can also look up filming locations on Wikidata if you turn that on there and allow it on the TV. Only the title goes there, then the public numbers of the records found. Those can tell Wikimedia which title of that name was picked. What the Mac recognizes in the paused picture stays on the Mac and picks which place to show first, as a possible connection and never as this scene. [Set it up](companion/scene-facts/README.md), then pair the TV under **Settings → Scene facts**. The TV talks to the Mac only over TLS and needs a certificate it can verify, which the setup explains. This has not been tried on a TV yet. At every press Velvo first checks that the Mac and the services it uses are still the ones you agreed to. It asks before anything goes to the cloud, and separately for subtitle lines and for a picture of the scene. Many TVs, the LG C3 among them, do not let an app read the picture from the screen, so expect results without one.

A further permission, **Keep video in memory for the picture**, is off by default. With it Velvo keeps up to 24 MiB of the compressed video that is playing in the TV's memory and makes the picture from that. It works with some MP4 files. It also works with some MKV files. After a seek, MKV pictures can return only if the player reads the video again from the start. It also needs a provider that identifies its files clearly. It has been tested offline in a browser, not on a TV. Nothing is written to storage, and no extra data is requested. [What is kept, and when it is dropped](docs/relay-frame.md).

The TV cannot make a picture from films in HEVC. If you [turn that on on your Mac](companion/scene-facts/README.md#films-in-hevc-decoded-on-this-mac), a third permission, **Send HEVC video to my Mac to decode**, lets each press send the compressed video of the paused moment there, up to 8 MiB, 360 pictures and 10 seconds without sound. The Mac returns one small picture and does not store the video. It is off by default, works with some MKV files and was tested offline only.

- **Scene facts** are only notes you wrote for this time. Their cards say **This scene**.
- **Possible matches** go with what your Mac guessed from the picture. They are not confirmed for this moment, and a guess never makes a fact one of the scene.
- **Movie facts**, or **Series and episode facts**, are about the title as a whole. Some of these cards are about one scene or prop that shares a clue with the paused one, such as a bridge. The source does not say which scene it means, and the card says so.

Velvo looks up nothing when the title and year are uncertain and shows nothing without a source, so many titles have no facts.

### Subtitle availability and online subtitles

Pause briefly on a movie or episode card to check for embedded subtitles. A series poster checks its first listed episode and labels the result with the season and episode number. Details show the languages for the movie or the episode that will play. Velvo can prepare one selected title at a time and reuse the same connection when playback starts. Startup speed depends on the provider and file layout.

If a movie or episode needs subtitles, open **Subtitles → Find subtitles online** during playback. Enter an [OpenSubtitles application API key](https://www.opensubtitles.com/consumers) once, then Velvo loads the highest-ranked result. A file fingerprint can identify an exact match for MP4 sources that support byte ranges. Otherwise Velvo prefers a matching edition when the title names one. If the captions run early or late, open **Subtitles → Subtitle timing**. Use **Choose another result** if they belong to a different cut.

**Subtitle timing** moves captions by up to 120 seconds in 0.1-second steps while the video plays. Left shows them later and right shows them earlier. Hold the button to move faster, or select the number to type the seconds. OK keeps the change and Back cancels it. The change applies to the current track until you leave the player, change source or start another episode. It works for downloaded subtitles and the embedded tracks Velvo draws itself, not for tracks the TV draws. A preview of an embedded track shows only text that has already loaded. The rest loads after you press OK.

**Sync automatically**, in the same panel, looks for the shift of a downloaded subtitle. It compares when its captions start with the subtitle tracks inside the same video, in any language, and previews the result. If no fixed shift fits, it tries the six conversions between 23.976, 24 and 25 frames per second, for a subtitle that drifts further and further from the dialogue. The panel then shows the speed and the remaining shift together, such as “Speed 23.976 → 25 fps · 0.2 s earlier”. Check it against the dialogue, then press OK to keep it or Back to cancel. After you keep the suggested value, **Undo sync** in the panel returns the earlier one until you change the timing or the track. If you adjust the suggestion by hand first, it counts as your own setting and there is no undo. The comparison runs on the TV only when you ask, reads no subtitle text or sound, and opens no connection to your provider. Velvo keeps your current timing if it can’t find a reliable match or detects missing sections or a change in timing. It can miss a short scene that’s out of sync. Check the preview at several points in the video. If the delay jumps or lines are missing, try another subtitle.

A speed correction moves both the start and the end of every caption. The saved subtitle file and the speed of the video stay as they are. The slider, the typed seconds and Later/Earlier change only the shift. **Reset** always clears both the shift and the speed. **Undo sync** returns both to what they were before the sync, which can be an earlier speed correction. Velvo names the frame rates that explain the timing. It doesn’t read them from the video or the subtitle, and never offers a speed other than these six. It offers one only if a single speed fits throughout, no other comes close and no usable subtitle track in the video contradicts it. Subtitles under about 17 minutes are too short to tell 23.976 from 24, so they get no speed correction.

- MP4: works when the file has timed text tracks Velvo can index.
- MKV: needs a subtitle index that is already on the TV and lists when each caption ends. An index near the start of the file works however playback began, as long as the video plays through the local relay. An index near the end is there only if the video resumed from a saved place beyond 30 seconds and the relay could load it, so resuming does not guarantee it. The index of a built-in subtitle you turned on earlier in the same playback works too.
- If the panel says the timing is not loaded, you can turn on a built-in subtitle once, then choose the downloaded one again. That resets the timing to zero and may read from your provider, as any switch to a built-in subtitle can.

**Automatically find English subtitles** is on by default in **Settings → Language and subtitles**. With English preferred, Velvo uses an embedded or saved English track even with English audio. If neither is available and an API key is configured, Velvo looks for a matching English subtitle in the background after playback starts. Automatic episode results must match the series' IMDb ID. A movie copy needs reliable identity and edition information for automatic lookup and reuse. Your subtitle selection and a series' saved subtitle preference, including Off, take precedence.

To choose among the results, Velvo downloads up to three, one at a time, and compares when their captions start with the subtitle tracks inside the video, in any language. The best fit is shown, and only that file is kept. Results listed as one part of several or as foreign lines only are left out. A result is passed over when the comparison detects moved scenes, a changing delay or missing parts; a short one can go unnoticed. If the best one still needs a shift, or was timed for another speed Velvo can correct, Velvo leaves it as it is and offers **Try suggested timing** in the Subtitles list, with the same preview, Keep and Undo as **Sync automatically**. Built-in timing is available under the conditions listed above for that button. Without it, Velvo takes the highest-ranked result and says that its timing was not checked.

- **Check more subtitles** in the list compares further results, up to ten downloads for that copy in total. Files you already have for it are not downloaded again. Subtitles saved by an earlier version have no file number. Velvo then skips results with exactly the same release name, or warns you before downloading anything if it can't find one. A subtitle you chose or saved yourself, one whose timing you set, and Off stay until you choose **Use the better match**.
- Velvo remembers which files it downloaded for a movie copy or episode, so playing it again does not download them again, also after a new password or a switch to another account and back. A server address with a path, or a list address other than the usual `get.php` one, may contain a secret and is not recognized, so signing in to it again starts a new count. A saved automatic subtitle is compared again on the TV, without a download.
- It stops when OpenSubtitles says your downloads are used up or asks it to slow down, and after about 90 seconds of work in any case. Pausing, seeking or buffering holds it until the video plays on.
- A match means the captions line up with the built-in ones. It does not prove that every line or the translation is right.

Velvo sends title and language information to OpenSubtitles for these searches, along with episode numbers when available. Manual searches can include a file fingerprint. The API key is kept on the TV. Downloaded subtitles can be saved locally for the selected copy and appear under **Downloaded subtitles**. OpenSubtitles applies its own download allowances.
