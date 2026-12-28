# Scene facts for Velvo

An optional service for your own Mac. When you press **Scene facts** during a movie or an episode, Velvo pauses and asks this service for a few facts with sources: where something was filmed, who made a prop, who shot the film. It is not part of the TV package, and Velvo works the same without it.

Out of the box it uses only notes you wrote yourself and connects to nothing. Web research is a separate step below. With it, a new title needs no notes.

## Set up

You need Node.js 18.2 or later. There is nothing to install. You also need a certificate, because the TV and the Mac talk over TLS only. There is no unencrypted mode and no way to accept a certificate unchecked.

### 1. A certificate

The TV connects to the address you type and looks no name up. The name only has to match the certificate, so you need no DNS entry for it in your network. Choose one way.

**With your own domain.** Get a certificate for a name such as `scene.example.com` from a public authority, with the DNS-01 challenge. It needs a TXT record at your DNS provider and no server that can be reached from the internet. Leave the CA field on the TV empty. Such names appear in public certificate logs. Renew it before it expires and start the service again. The TV stays paired. If the TV's list of authorities is too old for yours, enter that authority's root as in the next way.

**Without a domain.** Make a small CA that can issue for one name only, and a certificate from it. `home.arpa` is reserved for home networks. In a folder of your own, outside this repository:

```bash
umask 077
cat > tls.cnf <<'END'
[req]
distinguished_name = dn
x509_extensions = ca
[dn]
[ca]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign
nameConstraints = critical,permitted;DNS:mac.home.arpa
[mac]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = DNS:mac.home.arpa
END
openssl ecparam -name prime256v1 -genkey -noout -out ca-key.pem
openssl ecparam -name prime256v1 -genkey -noout -out mac-key.pem
openssl req -x509 -new -key ca-key.pem -sha256 -days 365 -subj "/CN=Scene facts CA" -config tls.cnf -out ca.pem
openssl req -new -key mac-key.pem -subj "/CN=mac.home.arpa" -config tls.cnf -out mac.csr
openssl x509 -req -in mac.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -sha256 -days 365 -extfile tls.cnf -extensions mac -out mac.pem
```

Do not add this CA to your Mac or any other device. Velvo uses it for this one connection only. Whoever has `ca-key.pem` could pose as your Mac to the TV. Delete it once `mac.pem` exists. After a year, make both anew and pair again.

### 2. The service

```bash
cd companion/scene-facts
node cli.js init --host 192.168.1.20 --name mac.home.arpa --cert /path/to/mac.pem --key /path/to/mac-key.pem
node cli.js serve --pair                  # runs, and shows an 8-digit code
```

`--host` is the address of this Mac in your home network. Give the Mac a fixed one in your router. For a public certificate, `--cert` is the file with the full chain. The service starts only if the chain is in order and valid today, has the name, and fits a key that only you can read. If macOS asks whether Node.js may accept incoming connections, allow it. Later, `node cli.js serve` is enough. Running `init` with another address, port or name ends all pairings.

### 3. The TV

Open **Settings → Scene facts**, enter the address, the name and the code, and choose **Pair**. The code works once, for five minutes and five tries.

With your own CA, its public certificate must reach the TV on a way that does not depend on the Mac's own answer. `node cli.js ca /path/to/ca.pem` prints it as one line, about 500 characters, and how it ends. It refuses a file with a private key. Then

- type or paste it into the CA field with a remote or phone keyboard you trust, or
- if you already have an authorized developer tools session with the TV that you have verified to listen on this Mac's loopback address only, select `input[data-key="facts-ca"]` under Elements and enter `$0.value = '…'` with that line in the console. Change nothing else there.

Do not start `ares-inspect` for this: by default its local server can listen on all network interfaces. If you have neither way, use a public certificate.

Before you choose **Pair**, compare the number of characters and the last eight under the field with what the Mac printed. Both ways are untested on a TV.

### Web research

1. Get a key for the [Brave Search API](https://brave.com/search/api/).
2. `node cli.js key search`, then type the key. It is not shown.
3. `node cli.js research on`, then start the service again.

The TV then asks each profile for permission, naming Brave Search, before anything is looked up. If your plan includes extra snippets, set `research.extraSnippets` to `true` in `config.json`. They give more text to find facts in.

### Clues from the picture

This step is optional, and many TVs cannot give Velvo a picture (see [Limits](#limits)). `node cli.js key analysis` and `node cli.js analysis on` use the Claude API to name things in a picture, such as a bridge. The TV asks for permission for the picture and for the subtitle lines separately. Where the TV can decode video for an app, it offers a third one below the picture, **Keep video in memory for the picture**. It is off by default, concerns the TV alone and is never sent to the Mac. `node cli.js model <id>` picks another model.

### Other commands

`status` shows what is set up and when the certificate expires, `clients` lists paired players, and `revoke <id>` or `revoke all` ends their access at once. If a player is revoked while its facts are looked up, no further call goes to a provider, nothing that comes back is kept, and it gets no answer. A call already sent cannot be recalled. `research off` turns the web off after a restart. An empty answer to `key search` deletes that key.

Settings are in `~/.config/velvo-scene-facts` (or `SCENE_FACTS_HOME`): `config.json`, `secrets.json` with the keys, and `clients.json` with a hash of each player's token. Only you can read them. The service refuses a secrets file that others can read. In `config.json`, `sources` adds sites to trust and `dailyCalls` (200) limits calls to the cloud per day. The certificate files stay where they are.

## What leaves the Mac

| | Goes to the Mac | Goes from the Mac to the cloud |
| --- | --- | --- |
| Check at every press | only the TV's token | nothing |
| No permission | title, year, IMDb ID, edition, episode, time and length | nothing |
| Web research | the same | the title or an alternative one, year, episode and at most one clue word to Brave Search |
| Subtitle lines | up to two lines already shown | at most one clue word, such as "bridge", to Brave Search. The lines stay on the Mac |
| Picture | one JPEG of at most 320 × 180 pixels | the picture, without the title, to Anthropic |

Velvo never sends your playlist, account, profile, history or media addresses. The service has no log file. It prints times, counts and event names, never titles, keys or addresses of pages. Search answers stay in its memory for a day and pictures are not kept. The providers handle what they receive under their own terms.

Every press of **Scene facts** starts with a check: the TV verifies the certificate and asks the Mac which installation it is and which providers it uses now. Until that fits what was permitted, the TV shows nothing from its memory, reads no subtitle line, makes no picture and sends no title. With the request itself it names the installation and providers again, and the Mac refuses it before any of its content is sent if they or the token no longer fit. The TV never repeats a refused request by itself. Redirects are never followed. Someone in your home network can still see that the TV talks to the Mac, when, how much and under which certificate name.

A permission belongs to one profile, one pairing and the providers it named. It ends when you pair again or change a provider, also if you change it back. Text that looks like an address, a login or a token is not sent, in a title, an edition or a subtitle line. Neither is anything that holds a part of your playlist's login or address, such as the user name, also if that is a plain or very short word or is written in an encoded form. This holds for every part of the address of an M3U playlist, also for common words such as `live` or `movie`, as any of them could be a login. If the address cannot be read for certain, for example because it is broken or encoded many times over, nothing is looked up at all. So if your user name is `harbor`, a movie with that word in its title is not looked up.

## Where a fact comes from

Search text is untrusted, and no sentence from a web page or a model is ever shown. A card is a fixed template with one name or place copied from a page, and a link to that page. For a card,

- the page must be on a list of trusted sites, with an `https` address the search returned
- the page's title must be this title and nothing more, with the same year or IMDb ID. A series does not count for a movie of the same name, nor another season or episode
- the sentence must be one of a few plain forms from its first word to its full stop, such as "The film was shot in Aveiro, Portugal." If it says anything more, such as "near", "partly", a second place or "for the trailer only", it is not used at all. Doubt, denial, plot words or another work also rule it out
- what the sentence says must be tied to the title: it names the title itself, or it follows without a break on a sentence that says what the title is ("Glass Harbor is a 2031 drama film."). Any sentence in between that is not understood, a cut in the text, or another name ends that
- a place must be a real country, or one of the states, provinces or parts of the US, Canada, Australia and the UK, or have one of these after it: "Aveiro, Portugal". "Unreal Engine", "Gotham City" and also a bare "Paris" give nothing
- sources that name different people for one job cancel each other

The analysis gets the picture alone and can only pick from 32 ids, such as `bridge`. No page says which minute it means. So a sentence about one scene or prop is used only if its clue is in the paused scene, and it is still shown as a fact about **the title in general**, with a line saying that it may have nothing to do with this scene. For an episode, everything but where the series was filmed needs a page about that very episode and a text that speaks of it by its season and number. That includes where the episode was filmed. A credit of the series as a whole is not used. Only your own note with a time can say **This scene**. When unsure, the service returns nothing, so expect many titles without facts.

None of this checks whether the source is right. A correction or limit in a separate sentence is not noticed either. A card says what the page says, and a trusted site can be wrong or tampered with. The town in front of a country is not looked up either, so a made-up town in a real country would pass. Follow the link if it matters.

## Notes

Put one JSON file per title into `~/.config/velvo-scene-facts/notes` and start the service again. Every fact needs a source.

```json
{
  "work": {"kind": "movie", "title": "Glass Harbor", "year": 2031, "duration": 7200},
  "facts": [
    {"template": "filmed_at", "values": {"place": "Aveiro, Portugal"},
     "source": {"title": "Location guide", "url": "https://example.org/guide"}},
    {"template": "note", "kind": "prop", "values": {"text": "The lamp is a real ship lantern.", "textTr": "Lamba gerçek bir gemi feneri."},
     "from": 590, "to": 640, "source": {"title": "Location guide", "url": "https://example.org/lamp"}}
  ]
}
```

`work` can also have `altTitles`, `imdbId` and `cut` (the edition). `from` and `to` are seconds. They count only for the same edition and a length within five seconds, and only once that time is reached. For a series use `"kind": "episode"` and give `season` and `episode` with a fact that belongs to one. `clue` is one of the ids and belongs to `scene_filmed_at`, `made_by` or `note`. Write nothing that gives away what comes later.

## The v1 contract

Any app that can verify the certificate as above can use it, a phone app included. All calls are `POST` over TLS 1.2 or later with `Content-Type: application/json`. Connect to the address, and give the name of the certificate as server name (SNI) and `Host`. Requests with an `Origin`, as browsers send, are refused. Send `Expect: 100-continue` and hold the body back until the service agrees, so that nothing leaves with a token it does not know or for providers that have changed.

`/v1/pair` takes `{"v": 1, "code": "12345678"}` and returns `{"v": 1, "instance": "…", "binding": "…", "token": "…", "disclosure": …}`. `instance` names this installation. If a later answer has another one, drop the token and pair again. `disclosure` is `null` without web research, else `{"id", "search", "analysis"}` with the names to show the viewer. Permission belongs to this `id`. Ask again when it changes. `binding` stands for the installation with its present providers, also when there are none. It changes with every change of providers made with the commands above, and does not return to an earlier value. After an edit of `config.json` by hand, raise `revision` there.

`/v1/status` needs `Authorization: Bearer <token>`, takes `{"v": 1}` and nothing else, and returns `{"v": 1, "instance": "…", "binding": "…", "disclosure": …}`. Call it at every press, before anything else, **also when you have the answer in your own cache**, and do not read subtitles or take a picture before it. If the call fails, show no earlier answer. If `instance` is another one or the token is refused (401), drop the token, the permission and all earlier answers, and pair again. The same goes for a 401 to `/v1/facts`, which can also come late, when the token is revoked during the search. If `binding` or `disclosure` is another one, drop the permission and all earlier answers, and ask the viewer again. If it is the same, a cached answer for exactly the same scene can be shown without another call.

`/v1/facts` needs the token and the header `X-Scene-Binding` with the `binding` you checked. If that is not the present one, the service answers 412 and does not ask for the body. Then drop the permission and earlier answers, and do not send the request again without a new press:

```json
{
  "v": 1, "language": "en",
  "work": {"kind": "episode", "title": "Night Quay", "altTitles": [], "year": 2031, "imdbId": null, "cut": null, "season": 1, "episode": 2},
  "scene": {"time": 600, "duration": 3000},
  "consent": {"disclosure": "…", "research": true, "frame": false, "dialogue": true},
  "dialogue": ["We can see the bridge."]
}
```

- `kind` is `movie` or `episode`. A movie has no `season` or `episode`. `year` is the first year of a series. `cut` is `""` if no edition is named and `null` if it is unknown.
- `research` is `null` until the viewer has decided. `dialogue` (two lines, 200 characters each) and `frame` (a JPEG `data:` URL up to 96 KiB) are refused without their permission. Unknown fields and text that looks like an address or a login are refused too.

The answer is `{"v": 1, "instance": "…", "binding": "…", "cards": [], "clues": [], "research": "done", "disclosure": …}` with up to six cards:

```json
{"kind": "location", "template": "scene_filmed_at", "values": {"place": "Barra Point, Portugal"}, "match": "related", "clue": "bridge",
 "from": null, "to": null, "origin": "web", "source": {"title": "…", "url": "https://…"}}
```

- `template`: `filmed_at`, `scene_filmed_at` (`place`), `made_by`, `cinematographer`, `production_designer`, `costume_designer`, `composer` (`name`) and `note` (`text`, from your notes only). The player words them in its own language.
- `match`: `scene` (a note for `from` to `to`, in seconds), `related` (about some scene or prop of the title that shares a clue) or `title`. Never present `related` as this scene.
- `clues`: `{"id", "from"}`, with `from` `analysis` (seen in the picture) or `dialogue` (a word in the lines). These are guesses, not facts, and come with `done` only. The ids are in `contract.js`.
- `research`: `done`, `off`, `consent` (ask first), `declined`, `identity` (no year or IMDb ID), or why it failed: `auth`, `limit`, `timeout`, `network`, `response`.

Errors are `{"v": 1, "error": "…"}` with 400, 401 (pair again), 403, 404, 405, 409 (replaced by a newer request), 412 (another binding), 413, 415, 421 (another `Host`), 429 or 500. One request for facts runs per player. Status and facts are each limited to 20 a minute. Hanging up cancels it. Treat answers as untrusted all the same: show known templates only, as plain text.

To use another search or analysis, add it to `providers.js` and its host to `transport.js`.

## Limits

- **Not tested live.** The adapters follow the documented APIs of Brave and Anthropic and are tested with made-up answers only.
- **TLS on the TV is untested.** Velvo's own service on the TV makes the connection with its Node.js, written for version 12 and tested here on a newer one with throwaway certificates. On the C3 it is open whether it connects to a private address, which authorities its Node.js knows, how much a message to the service may hold, and whether the CA can be entered. If it cannot be done there, scene facts stay unavailable on that TV. An older Velvo without this service has no button for it.
- **Pausing.** The panel belongs to the paused moment. A seek, playback or a clock that moves by more than half a second ends it. If a TV runs on longer after a pause, the panel would close itself down. That needs a check on the C3.
- **Pictures.** On an LG C3 (Velvo at `9e41d4d`, silent synthetic patterns), drawing the video to a canvas left the canvas unchanged in 10 of 10 reads, playing and paused, MP4 and MKV. `createImageBitmap` failed, and `VideoFrame` and `grabFrame` were black. So facts without a picture are the normal case. Velvo tries one draw on a marked canvas and sends no picture if the marks are still there or the result is black, clear, flat, unreadable or from another moment. It says so in the panel.
- **Pictures from kept video.** With the extra permission Velvo makes the picture from compressed video that playback has already received through its own relay, instead of the canvas. This needs H.264 video, in a non-fragmented MP4 or an MKV read continuously from its first cluster, and an origin with a strong `ETag` and a steady address. Many MKV files are still refused, such as most with AAC sound that ffmpeg copied. Seeking clears the stored video. MP4 pictures can return as new video arrives. MKV pictures can return only if the player reads again from the first cluster. If the permission was given after a title began to play, that depends on the file. In an MP4 with its index (its table of pictures) at the front there are pictures again once newer video has arrived. With the index elsewhere there are none until the title is played again, since the player has read its index by then and nothing proves which version that was. For MKV the same first-cluster rule applies. If there is none within three seconds, the facts are looked up without it. This was tested offline and in Chrome only. Whether it works on the C3 with bytes from the relay, and for how many real films, is unknown. See [docs/relay-frame.md](../../docs/relay-frame.md).
- **English sources.** Only English sentences are read, and only English subtitle words become clues. Names and places are shown as the source has them.
- **Identity.** Without a certain title and a year or IMDb ID nothing is looked up. Titles named differently in your playlist often find nothing.
- **Evidence.** The rules above are strict and read few kinds of sentence, so many true facts are missed. They tie a claim to the title, but do not check whether it is true.
- **Settings on the TV.** The text fields get the page's focus only with OK, as that opens the keyboard. A screen reader may not announce them before.
- **Spoilers.** The filters are word lists and sentence forms. They are strict but cannot promise that a place or a name gives nothing away.
- The memory of searches and the daily count start over when the service restarts.

## Timings

`node tools/perf/scene-facts.cjs` on a development Mac, with a made-up search that answers at once (300 requests each, medians, 95% in brackets): 1.0 ms (1.1) for the check of the Mac, 20.1 ms (33.9) for a new title with 20 long results, 2.5 ms (2.7) for the same title from the Mac's memory, 1.8 ms (2.0) without research, and 5.2 ms (5.3) for the TV's picture check in Node.js. All but the last include the TV's client and a new TLS connection for each request, and the three for a title include the check. These are the costs of this code only. A real search adds up to 8 s for each of at most two searches, 16 s in all. The TV waits up to 8 s for the check and 22 s for everything. Nothing here was measured on the C3 or with a real provider.

Opening the panel again at exactly the same moment uses the TV's own memory, for up to 30 minutes. That still needs the check of the Mac, but no title is sent and nothing is searched. This memory holds no subtitle lines.
