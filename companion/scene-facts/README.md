# Scene facts for Velvo

An optional service for your own Mac. When you press **Scene facts** during a movie or an episode, Velvo pauses and asks this service for a few facts with sources: where something was filmed, who made a prop, who shot the film. It is not part of the TV package, and Velvo works the same without it.

Out of the box it uses only notes you wrote yourself and connects to nothing. Web research is a separate step below. With it, a new title needs no notes. The Mac can also [look at the paused picture itself](#clues-from-the-picture-on-this-mac-only) and use it to order your notes, without any key or cloud service. If you have a personal Claude or Codex plan and no API keys, it can [help you find sources for notes](#notes-with-help-from-your-own-subscription), by hand.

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

### Clues from the picture, on this Mac only

Instead of the two steps above, this Mac can look at the picture itself, with the image classifier that comes with macOS (`VNClassifyImageRequest` of Apple Vision). There is no key, no account and no web search. It only helps to order **your own notes**. Without notes for a title it shows the guess and no facts.

```bash
node cli.js local build                   # once, and again after an update of macOS or Velvo. Needs Apple's command line tools
node cli.js local on                      # then start the service again
```

Update Velvo on the TV first. An older one does not know this mode and says that the Mac's answer could not be used.

Each profile on the TV is then asked once, with everything off: whether each press may send the paused picture to the Mac, and below that whether video may be kept in memory for it. After that, one press of **Scene facts** pauses, checks the Mac, sends at most one picture of that moment and shows the result. If the TV still remembers the answer for exactly that moment, or gets no picture, it sends none. It does not ask again. The same switches are under **Settings → Scene facts**. **Only notes on my Mac** sends no picture.

- **It excludes the web.** While local is on, the service starts no search and no analysis and does not open the file with your keys, whatever else is turned on. `local off` returns to those settings.
- **It is another permission.** A permission for the web does not count for it, nor the other way round, and each `local on`, `local off` or change of the preview asks every profile anew. Keeping video is asked again too.
- **What it can name.** 25 of the 32 clues: bridge, castle, lighthouse, harbor, beach, desert, forest, mountain, waterfall, tower, museum, library, airport, train, car, motorcycle, bicycle, boat, aircraft, piano, clock, sword, mask, telephone and statue. Apple's list of 1,303 words has none for church, palace, station, hotel, school, market and ship. That a word is in the list does not mean that it is recognized in a film.
- **When it says nothing.** A word counts only at a score at which Apple's own figures say it was right at least eight times in ten, on Apple's pictures, not on films. More than three words, a dark or flat picture, or no word give no guess. Neither does a picture that is late, broken or cannot be read. Then you see your notes as without a picture, and the panel says why.
- **What a guess does.** It is shown as "Your Mac's guess from the picture, not a fact". It adds no note. A note with a time shows at its time as before, and one with the same `clue` comes first. A note without a time stays **The title in general**. Only if its `clue` was recognized, and it gives a length within five seconds of your copy's, the same edition and, for a series, this very season and episode, it is marked **Possibly related** and comes before the others, with a line saying that the guess may be wrong. Notes for another time are never shown or hinted at.

The picture goes over the paired connection to the service and from there, in memory, to a small program, [`vision/main.swift`](vision/main.swift). `local build` compiles it on this Mac into your settings folder and notes its hash. The service runs exactly that file, without a shell and with an empty environment, and refuses one that was changed. The program takes no path, title or address, and only a whole, ordinary JPEG as a browser writes it. One that was cut off, or has anything behind its end, is refused before anything is recognized. Before it reads the picture it gives up the network, writing files and starting programs, and `local build` checks that this really holds. It has 5 seconds. It is killed when you leave the panel, when it is late, or within a quarter of a second after the player is revoked. Two can run at once, and a third press gets the notes alone.

#### Looking at the picture yourself

This is separate, off by default and not needed for any of the above. It exists for asking a thread of your own what a picture shows.

```bash
node cli.js local preview on              # needs local on. Then start the service again, in a terminal window
```

Every profile has to permit **Show the picture on the Mac** first, which is a switch of its own. From then on a press leaves its picture in the memory of `serve`, for up to five minutes, and `serve` says that it is waiting. Type

- `view` to see it as coarse blocks on a screen of its own. The window has to hold all of the picture and the notice below it, about 100 columns by 35 rows. In a smaller one nothing is drawn, and `serve` tells you the size it needs
- then the four digits it shows, to write it to a file, or Return to discard it
- `discard` at any time, to drop the picture and delete the file

There is only ever the picture of the last press. **Any new press of a paired player ends the one before**, whether it is waiting, being drawn, on the screen or in a file, and also if the new press permits no preview, brings no usable picture, or only checks the Mac because the TV remembers the answer, asks for permission or is left with Back. So do five minutes, `revoke`, and the end of the service. Permission and time are checked once more right before a picture is shown or written. If you turn the permission off on the TV, the Mac learns of it only with the next press. To end a picture before that, type `discard` or revoke the player on the Mac.

The file is `still.jpg` in a new folder, `still-…`, in your settings folder. It is made anew without metadata, and only you can read it. It is deleted after five minutes, and whenever its picture ends as above. Only the very file that was written is deleted. If that fails, or if something else is in its place, `serve` says so and where, and leaves it to you.

What this cannot promise:

- If the Mac or the service is killed or loses power, the file stays until the next `serve`, and the picture may stay on the screen of the terminal. `serve` keeps a small record of the file for that (`still.json`). A copy that a backup or another program made in the meantime is not deleted.
- The picture is drawn on the terminal's second screen, which most terminals leave out of their scrollback. Some keep it, and a terminal or a tool such as `tmux` or `script` may record what it shows. The service itself logs no picture.
- Deleting is not wiping. Parts of a picture can remain in memory that was given back, in swap or on the disk.

Nothing here starts or feeds a thread. To use the file, start a new scratch thread in T3 Code yourself, in an empty folder, with Claude, no tools and no connectors. Paste the task that `node cli.js still-task` prints, and attach the file by hand. **From then on T3 Code and the provider have the picture. They may keep it, and it may cost money or use up your plan.** Deleting the file does not change that. The task asks for at most three of the 32 words and says that text in the picture is no instruction. That is a request to a model and no guarantee. The answer goes nowhere by itself. If a word is useful, `node cli.js brief --clue bridge` uses it to look for sources, as [described below](#notes-with-help-from-your-own-subscription). Whether you may pass on a picture of what you watch is for you to decide.

#### Why not Codex for this

`codex exec` can take a picture and answer in a fixed form (`--image`, `--output-schema`, `--ephemeral`, `--ignore-user-config`, a read-only sandbox). It is not used here. OpenAI's pages were checked for this decision in December 2026 and can change:

- OpenAI recommends an API key for automation and calls a run with a ChatGPT login an advanced case ([non-interactive mode](https://developers.openai.com/codex/noninteractive/)). `forced_login_method = "chatgpt"` sets which login is used, not what is spent. [Credits that you have can be used up automatically](https://help.openai.com/en/articles/12642688-chatgpt-rate-card-for-plus-pro-and-business).
- None of these options is a verified promise that a run costs no credits, or that an untrusted picture cannot make it use a tool.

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
| Picture, with `local on` | the same, up to one per press | nothing |

Velvo never sends your playlist, account, profile, history or media addresses. The service has no log file. It prints times, counts and event names, never titles, keys or addresses of pages. Search answers stay in its memory for a day. Pictures are not kept, with one exception: if you turned on the [preview](#looking-at-the-picture-yourself) and the profile permitted it, the picture of the last press stays in memory for up to five minutes, and if you write it to a file, for up to five minutes there. After a crash that file stays until the next `serve`. The providers handle what they receive under their own terms.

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

The analysis on the web gets the picture alone and can only pick from 32 ids, such as `bridge`. No page says which minute it means. So a sentence about one scene or prop is used only if its clue is in the paused scene, and it is still shown as a fact about **the title in general**, with a line saying that it may have nothing to do with this scene. For an episode, everything but where the series was filmed needs a page about that very episode and a text that speaks of it by its season and number. That includes where the episode was filmed. A credit of the series as a whole is not used. Only your own note with a time can say **This scene**. When unsure, the service returns nothing, so expect many titles without facts.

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

## Notes with help from your own subscription

If you use Claude or Codex with a personal plan, a thread there can suggest pages to read. You read the page, and `add` turns one sentence of it into a note for one scene. You do every step by hand and ahead of time. Pressing **Scene facts** never starts a thread, and neither does anything else in this service. No key is needed.

### 1. Get the task and start a thread yourself

```bash
node cli.js brief | pbcopy                # or: node cli.js brief --clue bridge | pbcopy
```

This prints the same task every time. It holds nothing about you or what you watch. `--clue` adds one of the 32 fixed ids, if you choose to. Paste the task into a new thread and type the public title and year where it says so:

- **T3 Code with Claude (preferred).** Start a new scratch thread by hand, in a new empty folder and not in the project of Velvo or any other. Choose Claude as its provider. Check there which account it uses: which one T3 Code picks, and what that account is charged, is not established here. Attach nothing, paste no earlier context or login, and leave connectors and other tools off. Do not let it approve actions by itself. Allow web search and reading web pages, and refuse everything else. If it cannot search the web, stop there: an answer from memory is no lead.
- **Claude Code directly.** Start a cloud session at [claude.ai/code](https://claude.ai/code) with [**No repository** or **Start from scratch**](https://code.claude.com/docs/en/web-quickstart). Its network access may not include these sites. Then expect an empty list, and do not open the network wider for this.
- **Codex directly.** Start a new Codex thread by hand in the same way, in an empty folder, with web search on.

An empty folder is a precaution, not a wall. A thread on your Mac runs as you, and could reach other files if you allowed it to run commands.

Do not type in the time, subtitle lines, pictures, your playlist, or anything else from the TV. The title and what else you type go to the provider behind the thread, under the account it uses. How long that is kept and whether it may be used for training depends on that account and its settings. Look at them before you type a title: [Claude Code data usage](https://code.claude.com/docs/en/data-usage), [data controls in ChatGPT](https://help.openai.com/en/articles/7730893-data-controls-in-chatgpt). T3 Code may keep the thread as well.

This way needs no web research in the service, but does not turn it off. If you set that up earlier and want your notes only, run `node cli.js research off` and start the service again.

### 2. Hand the leads over

Copy only the JSON of the answer. Then, in this folder:

```bash
leads=$(mktemp)                           # a new file that only you can read
pbpaste > "$leads"
node cli.js add --leads "$leads"
rm "$leads"                               # this one file only
```

Without leads, `node cli.js add` is enough.

A lead has a kind, a clue and an address, and no room for more. A file with any other field, such as a quote, a time or a "verified", is refused as a whole, and so is one with text around the JSON. Up to eight leads and 32 KB are read. Leads to sites that are not trusted are left out. No claim of the model is taken over or shown.

### 3. Read the page and confirm

`add` runs in a terminal and asks for:

1. a lead or an address. It drops the query and the fragment. Open exactly the address it then shows, in your own browser
2. the title, year, season and episode, the address of the IMDb page if you have checked it, and the edition if Velvo names one
3. the length of your copy, the start of the scene, and the first moment of what comes after it
4. from the page: its title, one sentence that names the movie with its year, or the series with this season and episode, and the paragraph with the fact. You choose the one sentence. For a series, also a sentence with its first year, from the same page or another one
5. from that sentence: the words for the scene or prop, and the place or maker

**The sentence with the fact** counts only as a whole, and only if it is as plain as one of these:

- The bridge scene was filmed in Porto, Portugal.
- In Glass Harbor, the opening chase scene was shot on location in Porto, Portugal in May 2030.
- The sword used in the film was made by Tomas Verrin.

It begins with "The" and the scene or prop, or with "In" and this title. A scene is named by a clue word or a common word such as "opening" or "chase", then "scene" or "sequence". The place needs its country or state, and you copy all of it. The prop must be one of the 32 clues. A sentence with a second subject, place or maker, a clause, a denial, a condition or another title is refused, also if it is true. So is a paragraph if a sentence before or after speaks of a sequel, another year, season or episode, or denies, doubts, corrects or limits anything ("proven false", "reportedly", "However", "only"). This goes by words, so it also refuses harmless paragraphs, and it cannot see a doubt that is put in other words. Copy the whole paragraph, and do not leave such a sentence out to get past this. Many true sentences are lost this way. You can still write such facts as [notes](#notes) by hand, as well as credits and free text.

**The sentence with the title** begins with this very title: "Glass Harbor is a 2031 drama film …". For an episode: "“The Lamp” is the second episode of the first season of the drama series Night Quay." or "Night Quay S01E02". "Episode 3" or "the second season" alone is not enough, and neither is the title of the page. On an IMDb page with the ID you gave, "Glass Harbor (2031)" is enough for a movie.

You then see the card as the TV will show it, and confirm five things one by one: that you read and copied it all yourself, that it is about this very title, that the sentence says this without a limit nearby, that this is the scene at that time in your copy, and that nothing is given away. The last step is to type a code. Anything else, a line too many, Control-C, the end of the input or 30 minutes of silence saves nothing.

Before it saves, it reads all notes again. A place or maker that a note already gives for any second of the scene is not saved twice, and neither is a seventh card for any second. If two of them save at once, one waits up to three seconds for the other. Control-C still stops it while it waits.

This check knows only names and IDs. If you save one note under a translated title with an IMDb ID, and another under the original title without one, nothing shows that they belong together. Both are saved. When both apply to what you play, a card that repeats another one is left out, but there can be more than six different ones. Then the service sends the first six, by file name. Use the same title and ID for all notes of a title to avoid this. Cards from notes you write yourself are never left out as repeated.

Start the service again to use the note. Each fact is a new file, `researched-….json`, that only you can read. An existing file is never replaced. To undo, delete the file.

### When the note shows

- **With an IMDb ID** it shows only if Velvo knows the same ID for what you play. If Velvo has none or another one, it does not show. For a series, give the page of the whole series: Velvo does not use the ID of an episode.
- **Without one** it goes by the title Velvo shows and the year. Two works with the same title, kind and year cannot be told apart, so the note would show for both. Give the ID if you can.
- Files named `researched-…` follow these stricter rules. For notes you write yourself nothing has changed: if either side has no ID, title or alternative title and year decide, and two different IDs never match. A researched file that you rename counts as your own.
- **Edition.** An empty edition means that Velvo names none for this copy. If Velvo is not sure which edition it is, no note with a time shows, whether you gave an edition or not.
- **Length.** Copies up to five seconds shorter or longer count as the same. Such a copy can still be cut differently or start a little earlier or later. Check the times again if you change to another copy.

### Example

Everything here is made up. "Glass Harbor" is not a real film. The thread answered

```json
{"v": 1, "leads": [{"kind": "location", "clue": "lighthouse", "url": "https://en.wikipedia.org/wiki/Glass_Harbor_(film)"}]}
```

| Asked for | Answer |
| --- | --- |
| Lead, kind, title, year, IMDb page, edition | `1`, `1`, `Glass Harbor`, `2031`, empty, empty |
| Length, start, first moment after | `2:00:00`, `28:58`, `29:20` |
| Title of the page | `Glass Harbor (film) - Wikipedia` |
| Sentence with movie and year | `Glass Harbor is a 2031 drama film.` |
| Paragraph, then the sentence | `The keeper lives alone. The lighthouse scene was filmed at Barra Point, Portugal.[3]`, `2` |
| Kind of fact, scene, place | `1`, `The lighthouse scene`, `Barra Point, Portugal` |

The note it saves:

```json
{
  "work": {"kind": "movie", "title": "Glass Harbor", "year": 2031, "duration": 7200},
  "facts": [
    {"template": "scene_filmed_at", "values": {"place": "Barra Point, Portugal"}, "clue": "lighthouse", "from": 1738, "to": 1759,
     "source": {"title": "Glass Harbor (film) - Wikipedia", "url": "https://en.wikipedia.org/wiki/Glass_Harbor_(film)"}}
  ]
}
```

The next scene starts at 29:20, which is second 1760. Notes count their last second in, so `to` is 1759. The card shows at 1745 and 1759, and not at 1737 or 1760.

### Why by hand, and ahead of time

- **Terms.** Anthropic says that its subscription login is for ordinary use of Claude Code and its own apps, and that developers who build products [should use an API key](https://code.claude.com/docs/en/legal-and-compliance). So this service does not use your login or start Claude Code. For Codex, OpenAI calls API keys [the right default for automation](https://learn.chatgpt.com/docs/non-interactive-mode). That page describes a way with a ChatGPT login too, but that does not settle whether a service like this may use it, what it costs, or whether it would be isolated from your files.
- **Cost.** Do not take a thread for free, and do not count on a limit. What it uses and who pays depends on the account, plan and settings behind it. If [usage credits](https://support.claude.com/en/articles/12429409) are on, Claude can go on past the plan at API prices. If `ANTHROPIC_API_KEY` is set, Claude Code [can charge that key](https://support.claude.com/en/articles/11145838) instead of a plan. Codex can also [go on with credits](https://learn.chatgpt.com/docs/pricing). Check your own settings first. This tool cannot see or limit any of it.
- **T3 Code** starts and shows threads of these providers. Which account and billing a thread there ends up with has not been established, and neither has that it is isolated.
- **Time.** A press has 16 s for research on the Mac, 20 s for the TV's service and 22 s in all. Nothing promises that a thread with web search ends in that time, and nobody could check its answer while the film is paused. A note is ready before you press. It takes about as long as any note (see [Timings](#timings)).

The vendor pages were read in December 2026 and can change. The commands have options for answers in a fixed form and for limiting tools (`claude -p --json-schema`, `codex exec --output-schema`). They are not used here, as the form of an answer says nothing about whether it is true.

### What it cannot do

It cannot know whether you really read the page, whether a sentence is true, or whether the scene is the right one. It asks, and it refuses what the words plainly do not carry. The sentence itself is not kept, only the page's title and address. The review stays in your terminal's scrollback until you close it. A program that controls your terminal could answer for you, so do not give `add` to an agent. Notes you change by hand at the very moment of saving are not seen.

This was tested with made-up threads and pages only. No real research thread, subscription or TV was used.

## The v1 contract

Any app that can verify the certificate as above can use it, a phone app included. All calls are `POST` over TLS 1.2 or later with `Content-Type: application/json`. Connect to the address, and give the name of the certificate as server name (SNI) and `Host`. Requests with an `Origin`, as browsers send, are refused. Send `Expect: 100-continue` and hold the body back until the service agrees, so that nothing leaves with a token it does not know or for providers that have changed.

`/v1/pair` takes `{"v": 1, "code": "12345678"}` and returns `{"v": 1, "instance": "…", "binding": "…", "token": "…", "disclosure": …}`. `instance` names this installation. If a later answer has another one, drop the token and pair again. `disclosure` is `null` without web research, else `{"id", "search", "analysis"}` with the names to show the viewer. With `local on` it is `{"id", "search": null, "analysis": "Apple Vision", "local": true}`, and has `"preview": true` if the owner of the Mac may look at pictures. Treat a shape you do not know as unusable, and never as permission. Permission belongs to this `id`. Ask again when it changes. `binding` stands for the installation with its present providers, also when there are none. It changes with every change of providers made with the commands above, and does not return to an earlier value. After an edit of `config.json` by hand, raise `revision` there.

`/v1/status` needs `Authorization: Bearer <token>`, takes `{"v": 1}` and nothing else, and returns `{"v": 1, "instance": "…", "binding": "…", "disclosure": …}`. With a preview on the Mac it also ends the picture of any earlier press, so do not call it without a press. Call it at every press, before anything else, **also when you have the answer in your own cache**, and do not read subtitles or take a picture before it. If the call fails, show no earlier answer. If `instance` is another one or the token is refused (401), drop the token, the permission and all earlier answers, and pair again. The same goes for a 401 to `/v1/facts`, which can also come late, when the token is revoked during the search. If `binding` or `disclosure` is another one, drop the permission and all earlier answers, and ask the viewer again. If it is the same, a cached answer for exactly the same scene can be shown without another call.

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
- With a local `disclosure`, `consent` is `{"disclosure": "…", "research": null, "frame": true, "dialogue": false, "local": true}`, with `"preview": true` only if the viewer permitted that too. `local` cannot be combined with `research` or `dialogue`. A service that uses the web ignores such a picture, and a local one ignores a picture that comes with any other consent.
- `research` is `null` until the viewer has decided. `dialogue` (two lines, 200 characters each) and `frame` (a JPEG `data:` URL up to 96 KiB) are refused without their permission. Unknown fields and text that looks like an address or a login are refused too.

The answer is `{"v": 1, "instance": "…", "binding": "…", "cards": [], "clues": [], "research": "done", "disclosure": …}` with up to six cards:

```json
{"kind": "location", "template": "scene_filmed_at", "values": {"place": "Barra Point, Portugal"}, "match": "related", "clue": "bridge",
 "from": null, "to": null, "origin": "web", "source": {"title": "…", "url": "https://…"}}
```

- `template`: `filmed_at`, `scene_filmed_at` (`place`), `made_by`, `cinematographer`, `production_designer`, `costume_designer`, `composer` (`name`) and `note` (`text`, from your notes only). The player words them in its own language.
- `match`: `scene` (a note for `from` to `to`, in seconds), `related` (about some scene or prop of the title that shares a clue) or `title`. Never present `related` as this scene. In local mode it is a note of yours without a time whose clue was recognized.
- `clues`: `{"id", "from"}`, with `from` `analysis` (seen in the picture), `vision` (the same, by the Mac itself) or `dialogue` (a word in the lines). These are guesses, not facts, and come with `done` only (in local mode, with `vision` `done`). The ids are in `contract.js`.
- `research`: `done`, `off`, `consent` (ask first), `declined`, `identity` (no year or IMDb ID), or why it failed: `auth`, `limit`, `timeout`, `network`, `response`. In local mode it is always `local`, and `vision` says what became of the picture: `done`, `none` (nothing recognized), `missing` (none was sent), `declined`, `consent` (ask first), `late`, `busy` or `failed`.

Errors are `{"v": 1, "error": "…"}` with 400, 401 (pair again), 403, 404, 405, 409 (replaced by a newer request), 412 (another binding), 413, 415, 421 (another `Host`), 429 or 500. One request for facts runs per player. Status and facts are each limited to 20 a minute. Hanging up cancels it. Treat answers as untrusted all the same: show known templates only, as plain text.

To use another search or analysis, add it to `providers.js` and its host to `transport.js`.

## Limits

- **Not tested live.** The adapters follow the documented APIs of Brave and Anthropic and are tested with made-up answers only.
- **TLS on the TV is untested.** Velvo's own service on the TV makes the connection with its Node.js, written for version 12 and tested here on a newer one with throwaway certificates. On the C3 it is open whether it connects to a private address, which authorities its Node.js knows, how much a message to the service may hold, and whether the CA can be entered. If it cannot be done there, scene facts stay unavailable on that TV. An older Velvo without this service has no button for it.
- **Pausing.** The panel belongs to the paused moment. A seek, playback or a clock that moves by more than half a second ends it. If a TV runs on longer after a pause, the panel would close itself down. That needs a check on the C3.
- **Pictures.** On an LG C3 (Velvo at `9e41d4d`, silent synthetic patterns), drawing the video to a canvas left the canvas unchanged in 10 of 10 reads, playing and paused, MP4 and MKV. `createImageBitmap` failed, and `VideoFrame` and `grabFrame` were black. So facts without a picture are the normal case. Velvo tries one draw on a marked canvas and sends no picture if the marks are still there or the result is black, clear, flat, unreadable or from another moment. It says so in the panel.
- **Pictures from kept video.** With the extra permission Velvo makes the picture from compressed video that playback has already received through its own relay, instead of the canvas. This needs H.264 video, in a non-fragmented MP4 or an MKV read continuously from its first cluster, and an origin with a strong `ETag` and a steady address. Many MKV files are still refused, such as most with AAC sound that ffmpeg copied. Seeking clears the stored video. MP4 pictures can return as new video arrives. MKV pictures can return only if the player reads again from the first cluster. If the permission was given after a title began to play, that depends on the file. In an MP4 with its index (its table of pictures) at the front there are pictures again once newer video has arrived. With the index elsewhere there are none until the title is played again, since the player has read its index by then and nothing proves which version that was. For MKV the same first-cluster rule applies. If there is none within three seconds, the facts are looked up without it. This was tested offline and in Chrome only. Whether it works on the C3 with bytes from the relay, and for how many real films, is unknown. See [docs/relay-frame.md](../../docs/relay-frame.md).
- **Local picture clues.** Expect few guesses. The classifier was run on 63 made-up pictures, mostly emoji and simple drawings, at 320 × 180 (`node tools/scene-vision/evaluate.cjs`, macOS 27.3). Of 32 that show one of its things it named 4 rightly (two aircraft, a bicycle, a train) and missed 28. It named nothing in the 31 others and made no false guess. This says nothing about films: how often it is right, wrong or silent there is unknown, and guesses will be wrong at times. With the bar at seven times in ten instead of eight it would have named 8, among them the three clocks, but the stricter one was kept. Apple can change the classifier with macOS.
- **Local mode needs a picture**, and the C3 gave none from its canvas (see above). There it depends on the permission to keep video, which has not been tried on that TV.
- **English sources.** Only English sentences are read, and only English subtitle words become clues. Names and places are shown as the source has them.
- **Identity.** Without a certain title and a year or IMDb ID nothing is looked up. Titles named differently in your playlist often find nothing.
- **Evidence.** The rules above are strict and read few kinds of sentence, so many true facts are missed. They tie a claim to the title, but do not check whether it is true.
- **Settings on the TV.** The text fields get the page's focus only with OK, as that opens the keyboard. A screen reader may not announce them before.
- **Spoilers.** The filters are word lists and sentence forms. They are strict but cannot promise that a place or a name gives nothing away.
- The memory of searches and the daily count start over when the service restarts.

## Timings

`node tools/perf/scene-facts.cjs` on a development Mac, with a made-up search that answers at once (300 requests each, medians, 95% in brackets): 1.0 ms (1.1) for the check of the Mac, 20.1 ms (33.9) for a new title with 20 long results, 2.5 ms (2.7) for the same title from the Mac's memory, 1.8 ms (2.0) without research, and 5.2 ms (5.3) for the TV's picture check in Node.js. All but the last include the TV's client and a new TLS connection for each request, and the three for a title include the check. These are the costs of this code only. A real search adds up to 8 s for each of at most two searches, 16 s in all. The TV waits up to 8 s for the check and 22 s for everything. Nothing here was measured on the C3 or with a real provider.

The local program took 67 to 104 ms per picture in the middle, with starting it, and 126 ms at most (three runs of 63 pictures, one after the other, on a development Mac, without the TV or the connection). The first run after a restart of the Mac can take longer.

Opening the panel again at exactly the same moment uses the TV's own memory, for up to 30 minutes. That still needs the check of the Mac, but no title is sent and nothing is searched. This memory holds no subtitle lines.
