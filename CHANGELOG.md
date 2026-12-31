# Changelog

## 1.4.1

* The game is now called just **Scrabble**. The Worker name, storage keys and Android package id are unchanged, so rooms, seats and settings carry over.

## 1.4.0

* Lobby switch **Up to 6 players** (off by default). With 5 or 6 players, two full scoreless rounds end the game instead of 6 turns.

## 1.3.0 — Reliability, new look, 3D board

### Fixed (server)
* Rooms no longer disappear when nobody joins for ~10 s. The Durable Object hibernated and deleted "empty" rooms on waking.
* Turn timers, chess clocks and challenge windows survive hibernation. Before, every wake-up reset them, so turn timers never expired and thinking time was not charged.
* Bots can play on imported dictionaries. Imports are now compiled to the same binary format as built-in ones, and keep their definitions at any size.
* Game results no longer change if a player is kicked after the end; a kick mid-game respects a pending lost turn.
* The opening draw no longer waits forever for an absent player (auto-draw after 20 s).
* A dropped reply can no longer make the host page abandon a live game and create a new room.
* "Allow mirrors: off" disconnects existing mirrors. "Tile tracker: hidden" no longer sends the bag count to phones.
* The opening move needs two tiles in Challenge mode too, as the rules say.
* One failed asset fetch can no longer leave every word "invalid" until a restart.
* Word lists and definitions are not publicly downloadable (`/data/*` returns 404).

### Fixed (screens)
* Phone theme buttons threw an error; header buttons did nothing in the lobby, draw and results screens.
* Your score was cut out of the phone header; landscape and desktop had giant rack tiles and a tiny board; the host board was unusable upright; the zoom control covered squares; results buttons were clipped on phones.
* Ties name everyone who tied.

### New
* Redesigned interface with four themes (Baize, Walnut, Midnight, High contrast).
* 3D board for the host and mirrors (loads only when switched on; falls back to flat without WebGL).
* Action camera: follows each tile as it lands, frames the word, pulls back. Tiles being arranged appear face down.
* Live valid/invalid marks while building a word (Strict mode with live preview).
* Keyboard play, rematch, copy/share invite link, keep-awake and full screen on the host, optional "my turn" chime, leave room.
* Undo returns to the last human turn. A player whose seat was given to a bot can take it back.
* Challenge windows close as soon as everyone, bots included, has accepted.

## 1.2.0 — Multi-dictionary, interactive board, tabletop UI

**CSW status: not integrated.** Collins hosts were blocked by the build sandbox, no licensed copy was available, and CSW is proprietary,
so ENABLE1 remains the default. The importer is tested and ready (see README → Collins Scrabble Words).

### Dictionaries
* `data/dictionaries/` multi-lexicon manager (lazy Set + DAWG per lexicon, `.meta.json` names, `.defs.json` definitions, legacy fallback).
* Lobby Dictionary selector with word counts, host-only import (`POST /api/dictionaries/import` + upload button), CLI `npm run fetch-dictionary -- <path> --name <label>` (plain lists and `WORD<tab>definition`).
* House words (`data/custom-words.txt`) with lobby toggle, hot reload, Strict-Mode "Allow & Add" toast, Host-controls manager.
* `/api/lookup` falls back to lexicon/house definitions when WordNet has none.

### Board and QoL
* New `InteractiveBoardViewport` (pinch, wheel, double-tap, inertia, clamping, zoom pill, edge auto-pan) replacing ZoomMiniBoard; Focus Last Move.
* Drag draft tiles, inline blank picker, seat recovery codes, tile tracker, Pass/Exchange confirmations, turn pulse, free rack reordering.

### UI
* Ivory tiles, draft/last-move/blank styling, three themes, `3W/2W/3L/2L/★` labels, 48px phone header + score pill + single action row + More sheet,
  host player cards (delta badge, rack pips, timer ring) with History | Lookup tabs.

### Tests
* +11 tests (dictionaries, import parsing, ~280k-word DAWG speed, house hot-reload, seat reclaim, tile tracker, HTTP integration).

## 1.1.0 — Offline dictionary & quality-of-life upgrade

### Dictionary and word lookup
* Replaced the 80-entry definitions list with an offline **WordNet 3.0** database (117,791 senses, 77,568 searchable
  words) plus **CMU Pronouncing Dictionary** pronunciations. Stored as one 4.9 MB gzipped file (`data/lookup/lookup.json.gz`),
  loaded by the server and queried via `GET /api/lookup?word=…`; nothing is added to the browser bundle and no internet is used.
* Entries show part of speech, numbered senses, example sentences, synonyms and an approximate IPA pronunciation.
  Plurals and other regular inflections (cats → cat, running → run) resolve to their base word.
* Three clear states: **valid + defined**, **valid, no offline definition**, **invalid**. Validity still comes only from
  `data/dictionary.txt`.
* Click any tile (host, mirror, phone) to highlight its word and open the entry; at intersections switch between the
  horizontal and vertical word. A 🔍 search works for any word without touching the board.
* `data/definitions.json` is kept as optional custom overrides, used only when WordNet has no entry.

### Gameplay
* **Word history** (host sidebar, phone 📜) with turn number, player, word, score; clicking a play highlights it on the board.
* **Last move**: stronger highlight on the newest tiles; "Last move" / "Latest" buttons jump to and select it.
* **Score breakdown**: per-letter values, DL/TL, DW/TW multipliers, bingo bonus, challenge bonus and total (history + live preview on phones).
* **Tiles**: drag a rack tile onto a board square, drag within the rack to reorder, ↶ Undo the last placed tile, Recall all;
  an unsubmitted placement survives a page refresh.
* **Reconnect**: a second device claiming a seat takes it over and the old device is paused (and cannot act); the
  current player's turn timer / chess clock is held for up to 60 s while they reconnect; no duplicate seats.
* **Status**: "Now playing" banner, offline markers, live/reconnecting indicator, turn timer (elapsed time when no timer is set).
* **End of game**: medals/ranking, final scores, winner, awards and a full clickable match history (also on phones).
* **Host controls**: new *Skip turn*; every destructive action (undo, skip, kick, take over, force end, new game, pass,
  forget seat) uses an in-app confirmation dialog instead of `window.confirm` (unreliable on TVs/WebViews).

### Hardening
* Socket `player:join` input is type-checked and length-limited; player actions are refused from superseded sockets.
* New regression tests (24 total, including a real-server socket test) and a headless browser check.
