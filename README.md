# Space Defender — Orbital Range

A first-person sci-fi shooting range built with HTML5 Canvas, procedural art and WebAudio. Walk the Orbital Range, collect an armory kit, and shoot targets through a 60-second exercise.

The game has no build step, runtime dependencies or external assets.

## Play

```bash
# any static server works, e.g.
python3 -m http.server 5501
# then open http://localhost:5501
```

Opening `index.html` directly also works in modern browsers. Choose two or three slots under **Quick load**, set your pickup goals, and choose **Start Mission**. Slot 1 stays locked to VECTOR-9. The browser remembers the kit when local storage is available.

## Play together

Rooms need the Go room server from `space-defender-backend`, which also serves this client:

```bash
cd ../space-defender-backend && go run . -static ../space-defender-frontend
```

Open the `https://` address it prints and accept the certificate warning (see the backend README for LAN devices and why). Choose **Create room** and share the six-character Room ID. Up to four guests enter it under **Join by Room ID**. Guests need no account. The host chooses a map and starts the run. **Orbital Range** uses a shared timer, shared targets and individual scores. Solo practice stays on **Start Mission**.

**Forest** and **Futuristic Forest** need two to five players. Steer with **WASD** and fire while falling. Hold **Space** near another descending defender to activate a braking field that slows you both. Land near Relay Camp to find three weapons or follow the landmarks to other supplies. Forest has ravines and clearings. Futuristic Forest has luminous groves and elevated platforms. The marked world edge is solid. Stay within the shrinking zone around Relay Camp to avoid damage. An eliminated player watches a surviving defender, and the last survivor wins. If everyone falls in the same server tick, the round is a draw.

A reload rejoins the same seat while it is reserved. When the host leaves, the next connected player becomes host. After results, the host can choose **Run It Again** or return to **Room Lobby** to choose the other map.

Each seat has a callsign, an accent and a shoulder glyph that reads in grayscale: ARROW (chevron), HALO (ring), CROSS (plus), KITE (diamond) and STRATA (bars). The same helmet appears in the lobby and beside the HUD callsign.

## Controls

| Input | Action |
|-------|--------|
| **W / A / S / D** | Walk and strafe relative to the direction of view |
| **Space** | Share a braking field while free-falling near another defender |
| **Mouse** | Look with pointer lock, or aim with the free cursor |
| **Arrow keys** | Look when using the free cursor |
| **Left click** | Fire. Hold for automatic guns. With Parallax Fork, hold to charge and release to fire. |
| **Right click** | Aim down sights / sniper scope |
| **F** | Collect a pickup goal, or preview and confirm a substitution at a station |
| **1 / 2 / 3** | Select an occupied slot |
| **Q / E** or **wheel** | Cycle occupied slots |
| **X** | Return to the last equipped gun if it is still in the kit |
| **R** | Reload |
| **ESC** | Pause / resume |
| **M** | Mute |

The range starts with the sidearm and empty pickup slots. When you approach a station, the HUD shows what **F** will do. A reserved pickup goes to its assigned slot. Other pickups require a second **F** and the HUD names the item and slot before the swap. The active pickup slot is the first choice for a swap. If the sidearm is active, the HUD offers another kit slot. Each gun keeps its own ammo for the duration of the run.

## Weapons

| Weapon | Area | Magazine | Behaviour |
|--------|------|----------|-----------|
| **VECTOR-9** | Spawn bench | 12 | One shot per tap with a quick draw and tight spread. |
| **BREACHER-12** | Close-range bay | 6 | Eight-pellet spread and a pump beat between volleys. Damage falls off with distance. |
| **LONGSHOT-X** | Overlook | 5 | Long rail, magnified scope and a deliberate bolt cycle. |
| **Ternburst** | Center platform | 18 | Three-shot burst followed by a short pause. Three cells show the burst progress. |
| **Kilnwheel** | Lower bay | 45 | Sustained fire warms the drum. Release early to keep it from overheating. |
| **Slipfin** | Maintenance catwalk | 28 | Short automatic pulses with steady spread while moving. It favors close targets. |
| **Parallax Fork** | Relay balcony | 7 | Hold to bring the prongs together. Release early for a weaker shot or charge to full power. |

Captions and silhouettes identify the stations. The weapon travels with the player and the muzzle, flash and tracer share the same first-person pose. The arms stay anchored in the foreground as the gun aims into the scene.

## Scoring

- Base value per target, multiplied by hit zone, weapon multiplier and combo.
- **Bullseye** hits (inner 33% of any target) score ×2 on bullseye discs, ×1.5 on drones; bullseye discs count toward the bullseye stat.
- Kills build a combo up to **×8**; the combo decays after 3.4 s without a shot.
- **Priority** (gold) targets are worth 500 and add **+2 seconds**.
- Accuracy is the share of shots that land a hit. The browser stores the personal best.

## Mission

- 60-second run, four 15-second waves: **Calibration → Pressure → Gold Rush → Final Wave**.
- Drone, armoured, bullseye and gold target types with distinct silhouettes, health and behaviour.
- Targets spawn at randomised depths and positions, drift, bob and bank; off-screen targets get edge markers.
- Results screen with rank (S/A/B/C/D), accuracy, kills, bullseyes, best combo and personal best.

## Technical notes

```
index.html
css/style.css        HUD, menus, responsive layout, reduced-motion support
js/core.js           namespace, math, spring physics, viewport, projection
js/audio.js          procedural WebAudio engine (layered gunshots, reloads, cues)
js/env.js            cached nebula / starfield / planet / perspective range floor
js/targets.js        procedural target art for all four target types
js/weapons.js        weapon definitions, ammo/reload/switch state, viewmodels, scope
js/range.js          deck stations, movement, solid cover and range art
js/forest.js         seeded terrain chunks, landmarks, forest movement and boundaries
js/soldier.js        orbital rescue infantry: poses, seat glyphs, distant pose, lobby/HUD badge
js/net.js            rooms: HTTPS create/join, WebTransport stream + datagrams, prediction, interpolation
js/game.js           simulation, hitscan resolution, recoil, waves, scoring, render order
js/ui.js             DOM HUD/menus controller
js/main.js           bootstrap, input, pointer lock, resize
```

- **Camera and hits** share the player's world position and viewpoint. Cover masks the portion of a target it blocks for both drawing and hits. Scoped free-cursor aim magnifies around the cursor.
- **Reduced motion** suppresses camera shake, camera recoil and idle weapon sway. Movement and gameplay feedback continue.
- **Rendering** draws the cached environment, depth-sorted range objects, additive effects, animated viewmodel, optical scope and reticle.
- **Audio** is synthesised at runtime through a compressor/limiter with voice limiting — no samples to download.

## Browser support

Modern Chrome, Edge, Firefox and Safari. Pointer lock and WebAudio are used when available and degrade gracefully.

## Browser checks

```bash
npm ci
npx playwright install chromium
npm test
```

Playwright is a development dependency for driving real Chromium input and advancing the mission timer deterministically. The suite starts with the title screen and covers the forward-facing VECTOR-9, movement, kit persistence, all seven guns, pickups, cover, quick switching, reload and results.

`tests/rooms.test.mjs` builds and starts the Go room server from `../space-defender-backend` (or `ROOM_SERVER_DIR`), so it needs Go; it skips when that checkout is missing. Five Chromium contexts create and join a room, two guests race for the last seat, everyone moves, collects and switches guns and fires together, one guest reloads mid-run and keeps seat and score, and all reach identical results and replay. One guest drops and reorders datagrams to prove a late snapshot never overrides a newer one. The test prints client frame rate and work time and the server tick rate and tick time. A second test covers unknown, malformed and expired Room IDs and a browser without WebTransport.

The survival playthrough uses two Chromium contexts and a fixed server seed. Both players glide together, share a braking field, land, collect a weapon, fight and receive the same winner. They replay on the other forest variant and check the rendered camp and world edge.
