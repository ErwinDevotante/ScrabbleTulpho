# Scrabble

This is a Scrabble game for one room, in the style of Jackbox. A laptop runs the server and shows the shared board, and you can mirror that board to a TV or an Android tablet. Two to four players (or up to six, with a lobby switch) use their phones as private tile racks, over the same Wi-Fi. After `npm install`, the game runs fully offline.

```
Laptop ── node server (port 3000) ──► /host       shared board + host controls
   │                               ├─► /spectate  board mirror (TV browser / Android app)
   └── same Wi-Fi ─────────────────└─► /join      phone tile racks
```

## Quick start

Deploy it with `DEPLOY-CLOUDFLARE.md`, or run the same Worker on your own machine (Node.js 22.19 or newer):

```bash
npm install
npm start          # builds, then serves http://localhost:3000 and your LAN address
```

1. Open `/host` on the shared screen. A room code and QR codes appear.
2. Players scan **Scan to play** or enter the code at `/join`.
3. Optional: open the mirror link on a TV or tablet.
4. Add bots, choose the rules, and press **Start game**.

When playing over your own Wi-Fi, open the host page by its LAN address (not `localhost`), so the QR codes work on phones.
`server/index.js` is the older Socket.IO server. It is kept for its tests; the current client talks to the Worker.

### Shared screen
* **3D** switches between the flat and 3D board. In 3D: drag to turn, scroll or pinch to zoom, double-click to reset.
* The **camera** button turns the action camera on or off. It also respects the system "reduce motion" setting.

### Keyboard (player screen)
Letters place tiles (Shift uses a blank), arrows move, Space turns the direction, Backspace undoes, Esc recalls, Enter plays.

## Android app (`android/`)

The app is a small QR-scanner shell around the web client, so the laptop must still run the server.

* **Scan "Scan to join"**: the phone becomes a tile rack. It stays in portrait with the screen kept on, and it vibrates on your turn, when a challenge opens and on invalid plays.
* **Scan "Mirror the board"** from the lobby or Host controls ☰: the device shows the board full-screen in landscape, with sound, and the screen stays on.
* **Android TV / no camera:** type the laptop address (`192.168.x.x:3000`) and the room code, then choose **Mirror board** or **Join as player**.
* **Reopen last game:** this button sends you straight back to your saved seat.

**To install:** build the APK (below), copy it to the device, open it, and allow "Install unknown apps" for your file manager when Android asks. An app built before the rename keeps its old name until you rebuild it. For your own release builds, configure signing through the `ANDROID_KEYSTORE`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` environment variables. Do not commit or share your private keystore; this project ZIP intentionally excludes signing keys. Builds without these variables produce an unsigned release APK.

**To rebuild:** use Android Studio (open `android/`), or run this:

```bash
cd android
echo "sdk.dir=/path/to/Android/Sdk" > local.properties
./gradlew assembleRelease      # → app/build/outputs/apk/release/app-release.apk
```

iPhones don't need an app. The camera opens the join link in Safari.

## Dictionary and word lookup

Dictionary data sets are kept **separate on purpose**:

| File | Purpose | Affects validity? |
|---|---|---|
| `data/dictionaries/*.txt` | Playable lexicons (one per file, optional `name.meta.json` `{"name":"…"}` and `name.defs.json` definitions). Ships with **ENABLE1** (168,551 words, public domain; has `COLOUR`, lacks `QI`, `ZA`, `OK`, `EW`, `EMOJI`, `SELFIE`). The legacy `data/dictionary.txt` is still read if `data/dictionaries/` is empty. | **Yes** |
| `data/custom-words.txt` | **House words** (`WORD` or `WORD<tab>definition`), merged on top of the active lexicon when "Include House Words" is on. | Yes (when enabled) |
| `data/lookup/lookup.json.gz` | Offline definitions: **WordNet 3.0** + **CMU Pronouncing Dictionary** (approximate IPA). | **Never** |
| `*.defs.json`, house definitions | Fallback definitions used by `/api/lookup` only when WordNet has no entry. | Never |

### Collins Scrabble Words 2024
`data/dictionaries/csw24.txt` was supplied by the project owner and is the default dictionary. Collins word lists are proprietary:
keep the repository private unless you have the rights to share the list. Delete the two `csw24.*` files to fall back to ENABLE1.

### Multiple dictionaries, house words
* Lobby → **Dictionary** lists every lexicon as `Name (N words)`; switch before the match starts. **Import dictionary** (host-only, token-checked
  `POST /api/dictionaries/import`) accepts the same formats as the CLI.
* In Strict mode a rejected play shows the host a toast with **Allow & Add to House Dictionary** (inline confirm). The word is appended
  to `data/custom-words.txt` and the live Set + DAWG are rebuilt without restart. ☰ Host controls has a House dictionary manager.

* The lookup data ships pre-built, so **no internet is needed**. To rebuild it:
  `npm install --no-save wordnet-db cmu-pronouncing-dictionary && npm run build-lookup`.
* The `wordnet-db` npm package is labelled 3.1.x but contains **WordNet 3.0** data; this project ships WordNet 3.0 and says so.
  Attribution and the full WordNet licence are in `data/lookup/NOTICE.md` and `THIRD_PARTY_NOTICES.md`.
* Wiktionary-derived data was evaluated and **not bundled** (CC BY-SA share-alike terms, much larger); see the notice file.

The word list is loaded into a `Set` for instant validation and a minimized **DAWG** (about 53k nodes for ENABLE1) for bots
and the "Best moves you missed" analysis. Definitions are loaded once at server start (about 0.3 s) and served by
`GET /api/lookup?word=dog` on the LAN server, so phones, the host board and TV mirrors all use the same offline data.

### Using word lookup

* **Click or tap any placed tile** (host board, mirror, or phone board): the word's tiles are highlighted and its entry opens.
  At an **intersection** the panel has a tab per word (→ horizontal, ↓ vertical); the highlight follows the selected tab.
* **Click a play in the word history** (host sidebar, or 📜 on a phone): the move is highlighted on the board and the
  panel lists every word that move formed, with a **score breakdown** button.
* **🔍 Search** (host sidebar / phone header / the Search tab in the panel): look up any word without the board.
  Plurals and regular verb forms resolve to their base word ("Inflected form of CAT").
* Result badges: **✓ Valid word · definition available**, **✓ Valid word · no definition in the offline dictionary**
  (still fully valid), **✗ Not a valid word** (a dictionary entry may still be shown, labelled as such).

## Board, controls and themes
* **Zoom/pan** (phone, host, spectator): pinch, double-tap (1.0x ⇄ 2.2x), Ctrl+wheel / trackpad pinch, drag to pan, −/1.0x/+ pill. Range 1.0–3.2x; resets after you play.
* Drag rack tiles onto squares (works while zoomed, edge auto-pan), drag unsubmitted tiles to another square or back to the rack; tap-to-place still works.
* Blank tiles: inline A–Z popover; tap a draft blank to change its letter.
* **Seat recovery**: ☰ Host controls → Seats shows a 4-digit code per player; on `/join` use "Lost your seat?" with the same name + code.
* **Tile tracker** (Lobby: Hidden / Bag count / Full unseen) via the bag chip on host and More → Tiles on phones.
* **Focus Last Move** toggle (Host controls) zooms to the newest word for 3 s. Themes: Tabletop Wood (default), Midnight Modern, High-Contrast Classic.

## Rules implemented

* **Up to 6 players** (optional, off by default): a house rule using the standard 100 tiles. Set it in the lobby before starting.
* Standard 15×15 premium layout with the centre star at H8 (a double-word square), and the standard 100-tile English bag.
* **Opening draw** (optional): each phone taps the bag. The tile closest to A goes first, a blank beats A, ties redraw, and the tiles go back into the bag.
* **First move** covers H8 with at least 2 tiles. Every move must be one unbroken row or column that connects to the board.
* **Scoring:** letter multipliers apply first, then word multipliers (which stack ×4 or ×9). Premiums count only under newly placed tiles. Blanks score 0 but still trigger word premiums. Playing all 7 tiles adds a +50 bingo bonus after multipliers.
* **Turn actions:** play, exchange (only when the bag holds 7 or more tiles), or pass.
* **Strict mode** checks words instantly. **Classic Challenge mode** accepts any connected play, then gives opponents a 12-second challenge window:
  * A **successful** challenge (some word is invalid) returns the tiles and forfeits the turn.
  * A **failed** challenge applies the lobby penalty: either the challenger loses their next turn, or the player gets +5.
* **Timers:** off, a per-turn countdown (60–180 s, auto-pass on timeout), or a chess clock (10–30 min per player, −10 points per started overtime minute).
* **End of game:** a player goes out with the bag empty, or there are 6 scoreless turns in a row (two full rounds when 5 or 6 play). Each player loses the value of their unplayed tiles, and a player who went out gains the opponents' totals. Ties go to the higher score before adjustments.
* **Unseen tiles** (optional): the board shows them once the bag is empty, and each phone shows what its opponents hold.
* **Zoomed board navigation (phone):** tap a square to zoom to a 7×7 area. Drag or swipe the board to pan around the full 15×15 board; use the arrow controls for precise two-square movement. The mouse wheel / trackpad also pans while zoomed. Use **◎** to recenter on your placement cursor, **↶ Last** to jump to the previous move, and **Full board** to return to the overview.
* **Awards:** highest-scoring word, best cross-word, bingos, sharpest challenger, biggest bluffer, speed demon, and the top 3 "best moves you missed".

## Playing features

* **Word history** with turn number, player, word and score; click a play to see it on the board.
* **Last move** is outlined brightly on the board; the *Last move* / *Latest* buttons jump to it and open its entry.
* **Score breakdown** (letter values, DL/TL, DW/TW, bingo +50, challenge bonus, total) from history, and on phones by tapping the live-score line.
* **Tiles (phone):** tap to place at the cursor, **drag a tile onto a square**, drag within the rack to reorder, **↶ Undo** the last placed tile, **Recall** all. An unsubmitted placement survives a page refresh.
* **Reconnect:** open the same seat on a second device and the first is paused (it shows "Use this device" and cannot play), so there are never two controllers or duplicate seats. If the current player drops, their turn timer / chess clock is held for up to 60 seconds.
* **Status:** a *Now playing* banner, per-player online/offline markers, a live/reconnecting indicator and the turn timer (elapsed time when the timer rule is off).
* **End of game:** ranking, final scores and winner, awards, and the full match history (also on phones).
* **Host controls (☰):** pause, undo, **skip turn**, kick, take over with a bot, force end, new game, mirrors, audio, theme — destructive ones ask for confirmation in-app.

## Privacy and resilience

* The server is authoritative. Each rack goes **only** to its owner's socket, and public broadcasts never include the bag or other players' racks.
* Phones store `{ roomCode, playerId, reconnectToken }` in `localStorage`, so refreshing or locking the screen reconnects instantly. If a phone loses its storage mid-game, the player must restore the saved reconnect token or ask the host to take over the disconnected seat with a bot. Names alone cannot reclaim seats, because names are visible to everyone in the room.
* The game is saved to `data/savegame.json` after every change. Restarting the server or refreshing the laptop resumes the match, because the host page remembers its room.
* **Host controls (☰):**
  * pause or resume
  * undo the last turn
  * kick a player, or hand a disconnected player's seat to a bot ("take over")
  * force the game to end
  * volume and mute
  * Dark Modern or Wood & Felt theme
  * turn board mirrors on or off
* **Keep screen awake (phone menu ⋯):** uses the Wake Lock API on HTTPS. On plain `http://192.168…` it falls back to a silent looping video, which is best-effort on some browsers. The Android app keeps the screen on natively.

## Tests

```bash
npm test          # node --test: regressions, new features, and a real-server socket/HTTP integration test
npm run build     # production client build into dist/
```

## Project layout

```
shared/   boardConfig.js  tileDistribution.js  scoring.js  boardWords.js   (used by server + client)
server/   index.js  gameEngine.js  dictionaryTrie.js  wordLookup.js  botAI.js  networkUtils.js
client/   Vite + React + Tailwind: HostView, PlayerView, Lobby, Board, Board3D, TileRack,
          WordPanel, HistoryList, ScoreBreakdown, ConfirmDialog, AudioEngine, AwardsModal
android/  Java WebView + ZXing QR scanner app
data/     dictionaries/ (enable1.txt …), custom-words.txt, lookup/lookup.json.gz (+ NOTICE.md), definitions.json, savegame.json (auto)
scripts/  fetch-dictionary.mjs  build-lookup.mjs
tests/    regressions + features + server integration (node --test)
```
