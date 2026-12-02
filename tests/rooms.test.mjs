// Room journey against the real Go server: HTTPS create/join, WebTransport
// (HTTP/3 + QUIC datagrams) to the same origin, five Chromium contexts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const frontend = fileURLToPath(new URL('..', import.meta.url));
const backend = resolve(process.env.ROOM_SERVER_DIR || join(frontend, '../space-defender-backend'));
const skip = existsSync(join(backend, 'go.mod')) ? false : `room server checkout not found at ${backend}`;
const RUN_SECONDS = 20;
const MAP_SEED = 104729;

let server, browser, url;

before(async () => {
    if (skip) return;
    const bin = join(mkdtempSync(join(tmpdir(), 'sd-room-')), 'server');
    const build = spawnSync('go', ['build', '-o', bin, '.'], { cwd: backend, encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr);
    server = spawn(bin, ['-addr', '127.0.0.1:0', '-static', frontend, '-run', RUN_SECONDS + 's',
        '-empty-ttl', '1s', '-map-seed', String(MAP_SEED)],
        { stdio: ['ignore', 'pipe', 'inherit'] });
    const port = await new Promise((done, fail) => {
        let out = '';
        server.stdout.on('data', chunk => {
            out += chunk;
            const found = /HTTPS on TCP (\d+)/.exec(out);
            if (found) done(found[1]);
        });
        server.on('exit', code => fail(new Error(`room server exited (${code}): ${out}`)));
    });
    url = `https://127.0.0.1:${port}/`;
    browser = await chromium.launch({ channel: 'chromium' });
});

after(async () => {
    await browser?.close();
    server?.kill();
});

async function player(t, init) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 960, height: 600 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, []));
    t.after(() => context.close());
    await page.addInitScript(() => { Element.prototype.requestPointerLock = undefined; });
    if (init) await page.addInitScript(init);
    await page.goto(url);
    return page;
}

const phase = (page, want) => page.waitForFunction(p => globalThis.SD.Game.state.phase === p, want);
const net = (page, fn, arg) => page.evaluate(fn, arg);

async function joinRoom(page, room) {
    await page.locator('#room-id').fill(room);
    await page.locator('#join-room-btn').click();
}

// Incoming snapshot datagrams: drop every tenth and deliver another one late,
// after a newer one. Outgoing input datagrams: drop every tenth.
function lossyDatagrams() {
    const Real = globalThis.WebTransport;
    const chaos = globalThis.__chaos = { dropped: 0, reordered: 0, lostInputs: 0, violations: [] };
    globalThis.WebTransport = class extends Real {
        get datagrams() {
            if (this.lossy) return this.lossy;
            const real = super.datagrams;
            let n = 0, held = null, sent = 0;
            const out = real.writable.getWriter();
            this.lossy = {
                readable: real.readable.pipeThrough(new TransformStream({
                    transform(chunk, queue) {
                        n++;
                        if (n % 10 === 3) return void chaos.dropped++;
                        if (n % 10 === 6) return void (held = chunk);
                        queue.enqueue(chunk);
                        if (held) {
                            queue.enqueue(held);
                            held = null;
                            chaos.reordered++;
                        }
                    }
                })),
                writable: new WritableStream({
                    write(chunk) { return ++sent % 10 === 0 ? void chaos.lostInputs++ : out.write(chunk); }
                })
            };
            return this.lossy;
        }
    };
    addEventListener('DOMContentLoaded', () => {
        const Net = globalThis.SD.Net;
        const apply = Net.onSnapshot;
        Net.onSnapshot = function (snap) {
            const before = this.lastSnap;
            const newest = Object.entries(this.remotes).map(([seat, r]) => [seat, r.buf.at(-1)]);
            const pred = { ...this.pred };
            apply.call(this, snap);
            if (this.lastSnap < before) chaos.violations.push(`tick went back ${before} -> ${this.lastSnap}`);
            if (snap.k <= before && (newest.some(([seat, last]) => this.remotes[seat]?.buf.at(-1) !== last) ||
                this.pred.x !== pred.x || this.pred.z !== pred.z)) {
                chaos.violations.push(`snapshot ${snap.k} overrode newer state from ${before}`);
            }
        };
    });
}

// Fire at a target the shooter can see (or straight ahead) and wait for the server's verdict.
async function fireOnce(page) {
    await page.waitForFunction(() => globalThis.SD.Game.weapons.canFire() || globalThis.SD.Game.state.phase !== 'playing');
    const aim = await net(page, () => {
        const { Game, Range, view, worldRay, screenRay } = globalThis.SD;
        const cam = Game.effectiveCamera();
        const visible = Game.state.targets.find(t => {
            if (!t._vis || t.spawn < 0.9 || t._sx < 60 || t._sx > view.w - 60 || t._sy < 60 || t._sy > view.h - 60) return false;
            const d = worldRay(screenRay(t._sx, t._sy), cam);
            return Range.coverDistance(cam, d) > Math.hypot(t.x - cam.x, t.y - cam.y, t.z - cam.z);
        });
        return visible ? { x: visible._sx, y: visible._sy } : { x: view.w / 2, y: view.h / 2 };
    });
    const sent = await net(page, () => globalThis.SD.Net.shotId);
    await page.mouse.move(aim.x, aim.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForFunction(n => {
        const { Net, Game } = globalThis.SD;
        return Net.shotId > n && Game.weapons.burst === 0 && Net.acked === Net.shotId || Game.state.phase !== 'playing';
    }, sent);
}

test('five guests share a room run: join race, play, reconnect, results and replay', { skip }, async t => {
    const host = await player(t);
    await host.locator('#create-room-btn').click();
    await phase(host, 'lobby');
    const room = (await host.locator('#lobby-room').textContent()).trim();
    assert.match(room, /^[A-HJ-NP-Z2-9]{6}$/);

    const guests = [await player(t), await player(t, lossyDatagrams), await player(t)];
    for (const guest of guests) {
        await joinRoom(guest, room);
        await phase(guest, 'lobby');
    }
    await host.waitForFunction(() => globalThis.SD.Net.lobby.players.length === 4);

    // Two guests race for the fifth seat.
    const racers = [await player(t), await player(t)];
    await Promise.all(racers.map(page => page.locator('#room-id').fill(room)));
    await Promise.all(racers.map(page => page.locator('#join-room-btn').click()));
    const outcome = await Promise.all(racers.map(page => page.waitForFunction(() =>
        globalThis.SD.Game.state.phase === 'lobby' ? 'in' : /full/.test(document.getElementById('room-status').textContent) && 'full')
        .then(h => h.jsonValue())));
    assert.deepEqual(outcome.slice().sort(), ['full', 'in'], `last-seat race: ${outcome}`);
    const players = [host, ...guests, racers[outcome.indexOf('in')]];

    await host.waitForFunction(() => {
        const { Net } = globalThis.SD;
        return Net.lobby.players.length === 5 && Net.lobby.players.every(p => p.udp) &&
            !document.getElementById('lobby-start-btn').disabled;
    });
    assert.equal(await host.locator('#lobby-seats li:not(.is-open)').count(), 5);
    assert.equal(await guests[0].locator('#lobby-start-btn').isHidden(), true, 'only the host can start');
    const seats = await Promise.all(players.map(page => net(page, () => globalThis.SD.Net.seat)));
    assert.deepEqual(seats.slice().sort(), [0, 1, 2, 3, 4]);

    await host.locator('#lobby-start-btn').click();
    await Promise.all(players.map(page => page.waitForFunction(() => {
        const { Net, Game } = globalThis.SD;
        return Game.state.phase === 'playing' && Net.tickNow() - Net.run.start > 46; // landed
    })));

    // Everyone walks to the Ternburst station together, collects it and switches to it.
    await Promise.all(players.map(async page => {
        await page.keyboard.down('w');
        await page.waitForFunction(() => globalThis.SD.Game.pickup?.station.id === 'ternburst');
        await page.keyboard.up('w');
        await page.keyboard.press('f');
        await page.keyboard.press('f');
        await page.keyboard.press('2');
    }));
    for (const page of players) {
        await page.waitForFunction(() => {
            const { Net } = globalThis.SD;
            return [0, 1, 2, 3, 4].every(seat => Net.loadouts[seat]?.cur === 'ternburst');
        });
    }

    // A long trackpad scroll through the guns must not flood the server or desync the held gun.
    const scroller = guests[2];
    await scroller.evaluate(() => {
        for (let i = 0; i < 120; i++) dispatchEvent(new WheelEvent('wheel', { deltaY: i % 3 ? 40 : -40, cancelable: true }));
    });
    await scroller.waitForFunction(() => {
        const { Net, Game } = globalThis.SD;
        return !Game.weapons.switching && Net.loadouts[Net.seat]?.cur === Game.weapons.current || !Net.active();
    });
    assert.equal(await net(scroller, () => globalThis.SD.Net.active()), true, 'wheel scrolling disconnected the player');
    await scroller.keyboard.press('2');
    await scroller.waitForFunction(() => globalThis.SD.Net.loadouts[globalThis.SD.Net.seat]?.cur === 'ternburst' &&
        globalThis.SD.Game.weapons.current === 'ternburst' && !globalThis.SD.Game.weapons.switching);

    // Peers see each soldier where that soldier's own (server-confirmed) client stands.
    const own = await Promise.all(players.map(page => page.waitForFunction(() => {
        const { Net, Game } = globalThis.SD;
        return !Net.moving && Game.camera.x === Net.pred.x && Game.camera.z === Net.pred.z &&
            { seat: Net.seat, x: Game.camera.x, z: Game.camera.z };
    }).then(h => h.jsonValue())));
    for (const page of players) {
        const me = await net(page, () => globalThis.SD.Net.seat);
        await page.waitForFunction(expected => {
            const seen = globalThis.SD.Net.soldiers();
            return expected.every(e => seen.some(s => s.seat === e.seat && Math.hypot(s.x - e.x, s.z - e.z) < 1));
        }, own.filter(o => o.seat !== me));
    }

    // Simultaneous fire from all five, then sample frame and tick times.
    for (let round = 0; round < 5; round++) await Promise.all(players.map(fireOnce));
    const frames = await Promise.all(players.map(page => net(page, () => globalThis.SD.Game.frameStats())));
    const rejected = await Promise.all(players.map(page => net(page, () => globalThis.SD.Net.rejects)));
    assert.deepEqual(rejected, [0, 0, 0, 0, 0], 'the server refused honest input');

    // Reconnect: a reload keeps the seat, the confirmed score, the held gun and a partly emptied magazine.
    const back = guests[0];
    const kept = () => {
        const { Net, Game } = globalThis.SD;
        const w = Game.weapons;
        return { seat: Net.seat, score: Game.state.score, gun: w.current, mag: w.mags[w.current], full: w.def().mag };
    };
    for (let k = await net(back, kept); k.score === 0 || k.mag === k.full || k.mag === 0; k = await net(back, kept)) {
        await fireOnce(back);
    }
    const before = await net(back, kept);
    await back.reload();
    await back.waitForFunction(() => globalThis.SD.Game.state.phase === 'playing');
    assert.deepEqual(await net(back, kept), before);
    await fireOnce(back);
    assert.equal(await net(back, () => globalThis.SD.Net.rejects), 0, 'shots after rejoining were refused');
    // The new session's movement datagrams count again: it walks, and the host sees it move.
    const start = await back.waitForFunction(() => globalThis.SD.Net.datagrams && { ...globalThis.SD.Net.pred }).then(h => h.jsonValue());
    await back.keyboard.down('s');
    await host.waitForFunction(([seat, z]) => globalThis.SD.Net.soldiers().some(s => s.seat === seat && s.z < z - 60), [before.seat, start.z]);
    await back.keyboard.up('s');

    // Everyone reaches the same results.
    const runEnd = await net(host, () => (globalThis.SD.Net.run.end - globalThis.SD.Net.tickNow()) * 1000 / 30);
    await Promise.all(players.map(page => page.waitForFunction(() => globalThis.SD.Game.state.phase === 'results',
        null, { timeout: runEnd + 10000 })));
    const results = await Promise.all(players.map(page => net(page, () => JSON.stringify(globalThis.SD.Game.netResults.players))));
    assert.equal(new Set(results).size, 1, 'results differ between guests');
    const table = JSON.parse(results[0]);
    assert.equal(table.length, 5);
    assert(table.find(p => p.seat === before.seat).score >= before.score, 'reconnected guest kept their score');
    assert.equal(await host.locator('#result-board tbody tr').count(), 5);

    const chaos = await net(guests[1], () => ({ ...globalThis.__chaos, stale: globalThis.SD.Net.stale }));
    assert(chaos.dropped > 10 && chaos.reordered > 10 && chaos.lostInputs > 10, JSON.stringify(chaos));
    assert(chaos.stale >= chaos.reordered, 'every late snapshot was discarded');
    assert.deepEqual(chaos.violations, []);

    const tick = (await host.evaluate(() => globalThis.SD.Game.netResults.server));
    t.diagnostic(`server: ${tick.hz} Hz, tick avg ${tick.avgMs.toFixed(3)} ms, max ${tick.maxMs.toFixed(3)} ms over ${tick.ticks} ticks`);
    frames.forEach((f, i) => t.diagnostic(`client ${i}: ${f.fps} FPS (interval ${f.intervalMs} ms), frame work p95 ${f.workP95} ms`));
    t.diagnostic(`lossy guest: dropped ${chaos.dropped} snapshots, reordered ${chaos.reordered}, discarded ${chaos.stale} stale, lost ${chaos.lostInputs} inputs`);
    assert(tick.hz > 28 && tick.hz < 31, `server tick rate ${tick.hz} Hz`);

    // Replay: guests wait for the host, the host restarts everyone.
    assert.equal(await guests[2].locator('#restart-btn').isDisabled(), true);
    await host.locator('#restart-btn').click();
    await Promise.all(players.map(page => page.waitForFunction(() =>
        globalThis.SD.Game.state.phase === 'playing' && globalThis.SD.Game.state.score === 0)));
});

test('the lobby explains unknown, malformed and expired rooms and a browser without WebTransport', { skip }, async t => {
    const page = await player(t);
    const status = page.locator('#room-status');
    await joinRoom(page, 'ZZZZZZ');
    await page.waitForFunction(() => /No room has that ID/.test(document.getElementById('room-status').textContent));
    await joinRoom(page, 'abc');
    await page.waitForFunction(() => /six letters/.test(document.getElementById('room-status').textContent));

    const owner = await player(t);
    await owner.locator('#create-room-btn').click();
    await phase(owner, 'lobby');
    const room = (await owner.locator('#lobby-room').textContent()).trim();
    await owner.context().close();
    await page.evaluate(id => {
        (async function poll() {
            globalThis.__status = (await fetch(`/api/rooms/${id}/join`, { method: 'POST', body: '{}' })).status;
            if (globalThis.__status !== 410) setTimeout(poll, 200);
        })();
    }, room);
    await page.waitForFunction(() => globalThis.__status === 410);
    await joinRoom(page, room);
    await page.waitForFunction(() => /expired/.test(document.getElementById('room-status').textContent));
    assert.equal(await net(page, () => globalThis.SD.Game.state.phase), 'idle');

    // While a room connection is pending, solo practice cannot start.
    const slow = await player(t, () => {
        const realFetch = globalThis.fetch;
        const gate = new Promise(open => { globalThis.__openGate = open; });
        globalThis.fetch = async (...args) => { await gate; return realFetch(...args); };
    });
    await slow.locator('#create-room-btn').click();
    await slow.evaluate(() => document.activeElement.blur());
    await slow.keyboard.press('Enter');
    assert.equal(await slow.locator('#start-btn').isDisabled(), true, 'Start Mission stays enabled while joining');
    assert.equal(await net(slow, () => globalThis.SD.Game.state.phase), 'idle', 'Enter started solo play while joining a room');
    await slow.evaluate(() => globalThis.__openGate());
    await phase(slow, 'lobby');

    const old = await player(t, () => { delete globalThis.WebTransport; });
    await old.locator('#create-room-btn').click();
    await old.waitForFunction(() => /no WebTransport/.test(document.getElementById('room-status').textContent));
    assert.match(await status.textContent(), /expired/, 'the earlier page keeps its message');
});

test('two defenders drop, brake, fight and replay on a second seeded forest', { skip, timeout: 45000 }, async t => {
    const recordLandmarks = () => {
        const fillText = CanvasRenderingContext2D.prototype.fillText;
        globalThis.drawnLandmarks = new Set();
        CanvasRenderingContext2D.prototype.fillText = function (label, ...args) {
            if (this.canvas.id === 'gameCanvas') globalThis.drawnLandmarks.add(label);
            return fillText.call(this, label, ...args);
        };
    };
    const host = await player(t, recordLandmarks);
    const guest = await player(t, recordLandmarks);
    const players = [host, guest];
    await host.locator('#create-room-btn').click();
    await phase(host, 'lobby');
    const map = host.locator('#lobby-map');
    await map.selectOption({ label: 'Forest' });
    assert(await host.locator('#lobby-start-btn').isDisabled(), 'a single player cannot start survival');
    await joinRoom(guest, (await host.locator('#lobby-room').textContent()).trim());
    await phase(guest, 'lobby');
    await host.locator('#lobby-start-btn').click();

    const readWorld = () => {
        const { Net, Game } = globalThis.SD;
        const land = Game.land;
        return {
            map: land.name, seed: land.seed, edge: land.edge, landmarks: land.landmarks, dropSites: land.dropSites,
            stations: land.stations, samples: land.landmarks.map(l => land.ground(l.x, l.z)),
            position: { ...Net.pred },
        };
    };
    const confirmWorld = async (mapName) => {
        const worlds = await Promise.all(players.map(async page => {
            await phase(page, 'playing');
            return page.evaluate(readWorld);
        }));
        const [{ position: a, ...first }, { position: b, ...second }] = worlds;
        assert.equal(first.map, mapName);
        assert.equal(first.seed, MAP_SEED);
        assert.equal(first.edge, 3840);
        assert.deepEqual(first, second, 'both guests generate the same world, landmarks and supplies');
        assert(Math.hypot(a.x - b.x, a.z - b.z) > 500, 'drop sites start separated');
        [a, b].forEach((p, i) => assert(Math.hypot(p.x - first.dropSites[i].x, p.z - first.dropSites[i].z) < 1,
            'the marked landing site is directly below the assigned drop'));
        assert.equal(first.stations.filter(s => s.area === 'Relay Camp').length, 3);
        return first;
    };
    const confirmDrawing = () => Promise.all(players.map(page => page.waitForFunction(() =>
        globalThis.drawnLandmarks.has('RELAY CAMP') && globalThis.drawnLandmarks.has('WORLD EDGE'))));

    const forest = await confirmWorld('forest');
    await Promise.all(players.map(page => page.keyboard.down('w')));
    await host.waitForFunction(() => {
        const { Net } = globalThis.SD;
        return Net.body.fall > 200 && Net.soldiers().some(s => Math.hypot(s.x - Net.pred.x, s.z - Net.pred.z) < 185);
    });
    await Promise.all(players.map(page => page.keyboard.up('w')));
    const speeds = await Promise.all(players.map(page => page.evaluate(() => globalThis.SD.Net.body.fall)));
    assert(speeds.every(fall => fall > 200), 'both were freely falling before the assist');
    await host.keyboard.down('Space');
    await Promise.all(players.map((page, i) => page.waitForFunction(before => {
        const { Net } = globalThis.SD;
        return Net.body.braked && Net.body.fall > 0 && Net.body.fall < before / 2
            && document.getElementById('status-line').textContent.includes('BRAKING FIELD ACTIVE');
    }, speeds[i])));
    await host.keyboard.up('Space');

    const faceOpponent = async (page) => {
        const heading = () => {
            const { Net, Game } = globalThis.SD;
            const peer = Net.soldiers()[0], cam = Game.camera;
            const turn = Math.atan2(peer.x - cam.x, peer.z - cam.z) - cam.yaw;
            return Math.atan2(Math.sin(turn), Math.cos(turn));
        };
        const turn = await page.evaluate(heading);
        if (Math.abs(turn) <= 0.09) return;
        const direction = turn > 0 ? 'ArrowRight' : 'ArrowLeft';
        await page.keyboard.down(direction);
        // Read live game coordinates to aim using actual keyboard and mouse events.
        const reached = await page.waitForFunction(() => {
            const { Net, Game } = globalThis.SD;
            const peer = Net.soldiers()[0], cam = Game.camera;
            const turn = Math.atan2(peer.x - cam.x, peer.z - cam.z) - cam.yaw;
            return Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) < 0.09;
        });
        await reached.dispose();
        await page.keyboard.up(direction);
    };

    const fireAtOpponent = async (page) => {
        await page.waitForFunction(() => globalThis.SD.Game.weapons.canFire());
        const { x, y, shot } = await page.evaluate(() => {
            const { Game, Net, project } = globalThis.SD;
            const peer = Net.soldiers()[0];
            const at = project(peer.x, peer.y - 70, peer.z, Game.effectiveCamera());
            return { x: at.x, y: at.y, shot: Net.shotId };
        });
        assert(x > 0 && x < 960 && y > 0 && y < 600, 'opponent is in the viewport');
        await page.mouse.click(x, y);
        await page.waitForFunction(previous => globalThis.SD.Net.acked > previous, shot);
    };

    await faceOpponent(host);
    assert(await host.evaluate(() => globalThis.SD.Net.body.fall > 0));
    await fireAtOpponent(host);
    assert.equal(await host.evaluate(() => globalThis.SD.Net.rejects), 0, 'the server accepted the airborne shot');
    assert.equal(await host.evaluate(() => globalThis.SD.Game.weapons.mag()), 11, 'sidearm fires during descent');
    await Promise.all(players.map(page => page.waitForFunction(() => globalThis.SD.Net.body.fall === 0)));
    await confirmDrawing();

    await host.waitForFunction(() => globalThis.SD.Game.pickup && document.getElementById('pickup-prompt').textContent.includes('F'));
    const pickup = await host.evaluate(() => {
        const next = globalThis.SD.Game.pickup;
        return { id: next.station.id, slot: next.slot };
    });
    await host.keyboard.press('f');
    if (await host.evaluate(() => !!globalThis.SD.Game.pendingPickup)) await host.keyboard.press('f');
    await guest.waitForFunction(({ id, slot }) => globalThis.SD.Net.loadouts[0].slots[slot] === id, pickup);
    await host.keyboard.press(String(pickup.slot + 1));
    await guest.waitForFunction(({ id }) => globalThis.SD.Net.loadouts[0].cur === id, pickup);
    await host.keyboard.press('1');
    await guest.waitForFunction(() => globalThis.SD.Net.loadouts[0].cur === 'handgun');

    await faceOpponent(guest);
    await fireAtOpponent(guest);
    await host.waitForFunction(() => globalThis.SD.Net.body.hp < 100, null, { timeout: 3000 });
    for (let shots = 0; shots < 4 && await guest.evaluate(() => globalThis.SD.Net.body.hp > 0); shots++) {
        const hp = await guest.evaluate(() => globalThis.SD.Net.body.hp);
        await fireAtOpponent(host);
        await guest.waitForFunction(before => globalThis.SD.Net.body.hp < before, hp, { timeout: 3000 });
    }
    await guest.waitForFunction(() => document.getElementById('status-line').textContent.includes('SPECTATING ARROW'));
    const spectatorShotId = await guest.evaluate(() => globalThis.SD.Net.shotId);
    await guest.mouse.click(480, 300);
    assert.equal(await guest.evaluate(() => globalThis.SD.Net.shotId), spectatorShotId, 'eliminated players cannot fire');
    await Promise.all(players.map(page => phase(page, 'results')));
    const results = await Promise.all(players.map(page => page.evaluate(() => globalThis.SD.Game.netResults)));
    assert.deepEqual(results[0], results[1], 'both guests receive the same server result');
    assert.equal(results[0].winner, 0);
    assert.equal(results[0].players[0].kills, 1);
    assert.equal(results[0].players[1].kills, 0);
    assert.deepEqual(await Promise.all(players.map(page => page.locator('#result-title').textContent())), ['ARROW WINS', 'ARROW WINS']);

    const rangeBest = await host.evaluate(() => globalThis.SD.Game.state.best);
    await host.reload();
    await phase(host, 'results');
    assert.equal(await host.evaluate(() => globalThis.SD.Game.state.best), rangeBest,
        'refreshing survival results preserves the range personal best');

    const replayHost = await host.evaluate(() => globalThis.SD.Net.isHost()) ? host : guest;
    const other = replayHost === host ? guest : host;
    const roomId = await replayHost.locator('#lobby-room').textContent();
    await other.locator('#return-title-btn').click();
    await other.locator('#lobby-leave-btn').click();
    await replayHost.waitForFunction(() => globalThis.SD.Net.lobby.players.filter(p => p.online).length === 1);
    assert(await replayHost.locator('#restart-btn').isDisabled(), 'survival replay needs a second player');
    assert.match(await replayHost.locator('#restart-btn').textContent(), /waiting for players/i);
    await joinRoom(other, roomId.trim());
    await replayHost.waitForFunction(() => !document.getElementById('restart-btn').disabled);
    await replayHost.locator('#return-title-btn').click();
    await phase(replayHost, 'lobby');
    await replayHost.locator('#lobby-map').selectOption({ label: 'Futuristic Forest' });
    await Promise.all(players.map(page => page.evaluate(() => globalThis.drawnLandmarks.clear())));
    await replayHost.locator('#lobby-start-btn').click();
    const future = await confirmWorld('future-forest');
    assert.deepEqual(future.landmarks, forest.landmarks, 'landmark silhouettes and placements persist across variants');
    assert.notDeepEqual(future.samples, forest.samples, 'platforms and ravines have different terrain heights');
    await confirmDrawing();
});

// Wake the Warden helpers. Turning sets the camera yaw, which only steers the input the
// client sends; movement, jumps and shots all go through the real keyboard and mouse.
const stopped = () => {
    const { Game, Net } = globalThis.SD;
    return Game.state.phase !== 'playing' || Net.body.hp <= 0;
};
const turnTo = (page, x, z) => page.evaluate(([x, z]) => {
    const { Game, Net } = globalThis.SD;
    Game.camera.yaw = Math.atan2(x - Net.pred.x, z - Net.pred.z);
}, [x, z]);
const near = ([x, z, d]) => {
    const { Game, Net } = globalThis.SD;
    return Game.state.phase !== 'playing' || Net.body.hp <= 0 || Math.hypot(Net.pred.x - x, Net.pred.z - z) < d;
};

async function walkTo(page, x, z) {
    await turnTo(page, x, z);
    await page.keyboard.down('w');
    await page.waitForFunction(near, [x, z, 24]);
    await page.keyboard.up('w');
}

// Run at (x, z), hold Space until the jump starts, stop steering over the target and land.
async function jumpTo(page, x, z) {
    await turnTo(page, x, z);
    await page.keyboard.down('w');
    await page.keyboard.down('Space');
    await page.waitForFunction(() => globalThis.SD.Net.pred.vy > 0);
    await page.keyboard.up('Space');
    await page.waitForFunction(near, [x, z, 30]);
    await page.keyboard.up('w');
    await page.waitForFunction(() => globalThis.SD.Net.pred.air === 0);
}

const where = page => page.evaluate(() => {
    const { Net, Game } = globalThis.SD;
    return { ...Net.pred, hp: Net.body.hp, recovers: Net.recovers, prompt: document.getElementById('pickup-prompt').textContent };
});

// Walk straight off the trailhead into the ravine and come back to the last foothold unharmed.
async function missJump(page) {
    await turnTo(page, await page.evaluate(() => globalThis.SD.Net.pred.x), 1000);
    await page.keyboard.down('w');
    await page.waitForFunction(() => globalThis.SD.Net.pred.z > 445);
    await page.keyboard.up('w');
    await page.waitForFunction(() => globalThis.SD.Net.recovers === 1 && globalThis.SD.Net.pred.air === 0);
    const at = await where(page);
    assert(at.z < 400 && at.y === 0 && at.hp === 100, `recovered to ${JSON.stringify(at)}`);
    assert.match(await page.locator('#announce').textContent(), /RETURNED TO LAST FOOTHOLD/);
    assert.equal(await page.evaluate(() => globalThis.SD.Game.state.phase), 'playing');
}

async function vaultTrunk(page) {
    await turnTo(page, await page.evaluate(() => globalThis.SD.Net.pred.x), 1200);
    await page.keyboard.down('w');
    await page.waitForFunction(() => globalThis.SD.Game.vault &&
        document.getElementById('pickup-prompt').textContent === 'SPACE · VAULT');
    await page.keyboard.down('Space');
    await page.waitForFunction(() => globalThis.SD.Net.pred.vy > 0);
    await page.keyboard.up('Space');
    await page.waitForFunction(() => globalThis.SD.Net.pred.z > 960 && globalThis.SD.Net.pred.air === 0);
    await page.keyboard.up('w');
}

async function activateRelay(page, index) {
    const name = ['ALPHA', 'BETA'][index];
    await page.waitForFunction(([i, name]) => globalThis.SD.Game.relay === i &&
        document.getElementById('pickup-prompt').textContent === 'F · ACTIVATE RELAY ' + name, [index, name]);
    await page.keyboard.press('f');
    await page.waitForFunction(i => globalThis.SD.Game.quest.relays[i], index);
}

async function checkpointSaved(page) {
    await page.waitForFunction(() => {
        const q = globalThis.SD.Game.quest;
        return q.open && q.checkpoint === 'clearing' && q.relays.every(Boolean) &&
            document.getElementById('wave').textContent === 'SAVED' &&
            /CHECKPOINT REACHED — CLEARING OPEN/.test(document.getElementById('announce').textContent);
    });
}

// Each squadmate fights from one cover pillar: shoot from the peek spot, and hide behind the
// pillar from the start of every wind-up until the strike has passed. Returns strikes waited out.
const COVER = { west: { hide: [-529, 1820], peek: [-652, 1923] }, east: { hide: [529, 1820], peek: [652, 1923] } };
const charging = () => [1, 2].includes(globalThis.SD.Game.quest.boss.state);

async function duel(page, spot) {
    const exposure = await page.evaluate(({ hide, peek }) => {
        const q = globalThis.SD.Game.quest;
        return [q.exposed(hide[0], 0, hide[1]), q.exposed(peek[0], 0, peek[1])];
    }, spot);
    assert.deepEqual(exposure, [false, true], 'the hide spot is covered and the peek spot sees the Warden');
    let covered = 0;
    while (!await page.evaluate(stopped)) {
        if (await page.evaluate(charging)) {
            await walkTo(page, ...spot.hide);
            const before = await where(page);
            // Through the wind-up the HUD telegraph stays up and confirms the cover.
            const telegraph = await page.waitForFunction(() => {
                const { Game } = globalThis.SD;
                const alert = !document.getElementById('quest-alert').classList.contains('hidden');
                const status = document.getElementById('status-line').textContent;
                return Game.state.phase !== 'playing' || Game.quest.boss.state !== 1 ? 'past' : alert && /IN COVER/.test(status) && 'shown';
            }).then(h => h.jsonValue());
            await page.waitForFunction(() => globalThis.SD.Game.state.phase !== 'playing' || ![1, 2].includes(globalThis.SD.Game.quest.boss.state));
            if (await page.evaluate(stopped)) break;
            assert.equal(telegraph, 'shown', 'the wind-up telegraph showed while in cover');
            assert.equal((await where(page)).hp, before.hp, 'a strike reached a player in cover');
            covered++;
            continue;
        }
        await walkTo(page, ...spot.peek);
        await turnTo(page, 0, 2450);
        for (;;) {
            const go = await page.waitForFunction(() => {
                const { Game } = globalThis.SD;
                if (Game.state.phase !== 'playing' || [1, 2].includes(Game.quest.boss.state)) return 'stop';
                return Game.weapons.canFire() && 'fire';
            }).then(h => h.jsonValue());
            if (go === 'stop') break;
            const aim = await page.evaluate(() => {
                const { Game, Net, Quest, Range, project } = globalThis.SD;
                const at = project(Quest.WARDEN.x, Range.floor + Quest.WARDEN.core, Quest.WARDEN.z, Game.effectiveCamera());
                return { x: at.x, y: at.y, shot: Net.shotId };
            });
            await page.mouse.click(aim.x, aim.y);
            await page.waitForFunction(n => globalThis.SD.Net.acked > n || globalThis.SD.Game.state.phase !== 'playing', aim.shot);
        }
    }
    return covered;
}

// Every shot and reload the server saw was valid: only a shot racing the end of the run may be refused.
async function shotsAccepted(page) {
    const { accepted, refused } = await page.evaluate(() => ({ accepted: globalThis.SD.Net.accepted, refused: globalThis.SD.Net.refused }));
    assert(accepted > 0, 'the server accepted shots');
    assert.deepEqual(Object.keys(refused).filter(k => /^(fire|reload) /.test(k) && !/ phase$/.test(k)), [], `refused ${JSON.stringify(refused)}`);
}

async function questComplete(pages) {
    await Promise.all(pages.map(page => phase(page, 'results')));
    const results = await Promise.all(pages.map(page => page.evaluate(() => JSON.stringify(globalThis.SD.Game.netResults.quest))));
    assert.equal(new Set(results).size, 1, 'every squadmate gets the same outcome');
    assert.deepEqual(JSON.parse(results[0]), { outcome: 'victory', checkpoint: '' });
    for (const page of pages) {
        assert.equal(await page.locator('#result-title').textContent(), 'QUEST COMPLETE');
        assert.equal(await page.locator('#checkpoint-btn').isHidden(), true);
    }
}

async function startWarden(host) {
    await host.locator('#lobby-map').selectOption({ label: 'Wake the Warden' });
    await host.waitForFunction(() => !document.getElementById('lobby-start-btn').disabled);
    await host.locator('#lobby-start-btn').click();
}

async function spawnedOnTrail(page) {
    await phase(page, 'playing');
    const start = await page.evaluate(() => {
        const { Net, Game } = globalThis.SD;
        return { quest: !!Game.quest, y: Net.pred.y, z: Net.pred.z, yaw: Game.camera.yaw, hp: Net.body.hp };
    });
    assert.deepEqual(start, { quest: true, y: 0, z: 0, yaw: 0, hp: 100 }, 'spawned on the trailhead facing the ravine');
}

test('quest client: late packets never roll back, news is announced once, offline seats are not followed, refused reloads stay empty', { skip }, async t => {
    const page = await player(t);
    const got = await page.evaluate(() => {
        const { Quest, Game, Net, Audio } = globalThis.SD;
        const cues = [], news = [];
        Audio.quest = kind => cues.push(kind);
        const ctx = q => ({ quest: q, ui: { announce: text => news.push(text) } });
        const row = (mask, state, hp = 2400) => [mask, mask === 3 ? 1 : 0, 0, 2450, hp, 2400, state, 10];
        const out = {};

        const q = new Quest({ q: row(0, 0), checkpoint: '', tick: 100 });
        q.apply({ q: row(1, 0), checkpoint: '', tick: 110, relay: 0 });
        q.sync(row(0, 0), 110); // sent before the relay message at the same tick
        q.apply({ q: row(3, 0), checkpoint: 'clearing', tick: 120, relay: 1, saved: true });
        q.sync(row(3, 1), 121); // wind-up cue
        q.sync(row(1, 0), 115); // late: before Beta
        q.apply({ q: row(1, 0), checkpoint: '', tick: 112 }); // late reliable state
        out.kept = q.checkpoint;
        q.sync(row(3, 2), 125); // strike cue
        q.apply({ q: row(3, 2, 0), checkpoint: '', tick: 126 }); // victory
        q.sync(row(3, 1, 900), 126); // a pre-victory snapshot must not revive the Warden
        out.state = { relays: q.relays, open: q.open, checkpoint: q.checkpoint, hp: q.boss.hp, cues: cues.slice() };

        // A newer snapshot showed Alpha first; its reliable message still announces once.
        const late = new Quest({ q: row(0, 0), checkpoint: '', tick: 200 });
        late.sync(row(1, 0), 205);
        const alpha = { q: row(1, 0), checkpoint: '', tick: 203, relay: 0, by: 0 };
        late.apply(alpha);
        Game.onQuest.call(ctx(late), alpha);
        Game.onQuest.call(ctx(late), alpha);
        const saved = { q: row(3, 0), checkpoint: 'clearing', tick: 210, relay: 1, saved: true };
        late.apply(saved);
        Game.onQuest.call(ctx(late), saved);
        Game.onQuest.call(ctx(late), saved);
        out.news = news;

        Net.lobby = { players: [{ seat: 1, online: false }, { seat: 2, online: true }] };
        Net.soldiers = () => [{ seat: 1, hp: 100 }, { seat: 2, hp: 100 }];
        out.spectating = Net.spectate().seat;

        const w = Game.weapons;
        w.mags[w.current] = 0;
        w.startReload();
        Net.onMessage({ t: 'reject', what: 'reload', id: 0, w: w.current, why: 'tick', mag: 0 });
        w.update(w.reloadDur + 0.1, null);
        out.mag = w.mags[w.current];
        out.refused = Net.refused;
        return out;
    });
    assert.equal(got.kept, 'clearing', 'a late message never clears the saved checkpoint');
    assert.deepEqual(got.state, { relays: [true, true], open: true, checkpoint: '', hp: 0, cues: ['windup', 'strike'] });
    assert.deepEqual(got.news, ['RELAY ALPHA ONLINE · 1/2', 'CHECKPOINT REACHED — CLEARING OPEN']);
    assert.equal(got.spectating, 2, 'an offline seat is not spectated');
    assert.equal(got.mag, 0, 'a refused reload never refills the magazine');
    assert.deepEqual(got.refused, { 'reload tick': 1 });
});

test('quest client: clock epochs re-anchor, the checkpoint survives reordering, stale reload rejects and a lagging body are ignored', { skip }, async t => {
    const page = await player(t);
    const got = await page.evaluate(() => {
        const { Quest, Game, Net, UI } = globalThis.SD;
        const TICK = 1000 / 30;
        const row = (mask, state) => [mask, mask === 3 ? 1 : 0, 0, 2450, 2400, 2400, state, 10];
        const out = {};

        // The server dropped four seconds in a stall: its next snapshot carries a new clock epoch.
        Object.assign(Net, { datagrams: true, lastSnap: 1000, offset: performance.now() - 1120 * TICK });
        Net.onSnapshot({ k: 1001, a: 0, p: [], e: 1 });
        out.behind = Net.tickNow() - 1001;

        // Snapshot 121 shows the open gate before the reliable message from tick 120 that saved it.
        const q = new Quest({ q: row(0, 0), checkpoint: '', tick: 100 });
        q.sync(row(3, 0), 121);
        q.apply({ q: row(3, 0), checkpoint: 'clearing', tick: 120, relay: 1, saved: true });
        out.checkpoint = q.checkpoint;
        Net.body = { hp: 100 };
        UI.update(Object.assign(Object.create(Game), { state: Object.assign({}, Game.state, { phase: 'playing' }), quest: q }));
        out.hud = document.getElementById('wave').textContent;

        // Reload 1 is cancelled by a switch away and back, reload 2 starts, then reload 1's reject lands.
        const w = Game.weapons;
        w.mags[w.current] = 0;
        w.startReload();
        const first = Net.reloadId;
        w.reloading = false;
        w.startReload();
        Net.onMessage({ t: 'reject', what: 'reload', id: first, w: w.current, why: 'tick', mag: 0 });
        out.reloading = w.reloading;

        // The prediction stands on the perch while the server still has the body on the 105-high step.
        const p = { x: 630, z: 550, y: 105, vy: 0 };
        out.early = q.nearest(p, [], { x: 600, z: 340, y: 105, vy: 0 });
        out.landed = q.nearest(p, [], { x: 630, z: 550, y: 105, vy: 0 })?.id;
        return out;
    });
    assert(Math.abs(got.behind) < 1, `after a stall the clock is ${got.behind} ticks off the server`);
    assert.equal(got.checkpoint, 'clearing', 'a reordered reliable message still saves the checkpoint');
    assert.equal(got.hud, 'SAVED');
    assert.equal(got.reloading, true, 'a stale reload reject cancelled the newer reload');
    assert.equal(got.early, null, 'the pickup waits for the server to land on the perch');
    assert.equal(got.landed, 'kilnwheel');
});

test('two guests wake the Warden: parkour, relays, checkpoint retry, cover and a shared victory', { skip, timeout: 240000 }, async t => {
    const host = await player(t), guest = await player(t);
    const squad = [host, guest];
    await host.locator('#create-room-btn').click();
    await phase(host, 'lobby');
    await joinRoom(guest, (await host.locator('#lobby-room').textContent()).trim());
    await phase(guest, 'lobby');
    await startWarden(host);
    await Promise.all(squad.map(spawnedOnTrail));
    await Promise.all(squad.map(missJump));

    // The host takes the hard route over the stepping pillars to the bonus Kilnwheel.
    await walkTo(host, 250, 190);
    for (const [x, z, y] of [[440, 190, 55], [600, 340, 105], [630, 530, 105]]) {
        await jumpTo(host, x, z);
        assert.equal((await where(host)).y, y, `landed on the ${y}-high step`);
    }
    await host.waitForFunction(() => globalThis.SD.Game.pickup?.station.id === 'kilnwheel' &&
        /Kilnwheel/.test(document.getElementById('pickup-prompt').textContent));
    await host.keyboard.press('f');
    await host.keyboard.press('f');
    await guest.waitForFunction(() => globalThis.SD.Net.loadouts[0]?.slots.includes('kilnwheel'));
    await jumpTo(host, 300, 760);

    // The guest clears the ravine with a jump.
    await jumpTo(guest, -60, 760);
    assert.equal((await where(guest)).recovers, 1, 'the ravine jump landed');
    await Promise.all(squad.map(vaultTrunk));

    // Alpha sits behind the railing on its raised ledge; Beta is one short jump east.
    await walkTo(host, -360, 1250);
    await jumpTo(host, -620, 1250);
    assert.equal((await where(host)).y, 30, 'vaulted the railing onto the Alpha ledge');
    await activateRelay(host, 0);
    await guest.waitForFunction(() => globalThis.SD.Game.quest.relays[0] && document.getElementById('score').textContent === '1/2');
    await walkTo(guest, 380, 1250);
    await jumpTo(guest, 760, 1250);
    await activateRelay(guest, 1);
    await Promise.all(squad.map(checkpointSaved));

    // Both walk through the open gate and stand in the open until the Warden wipes the squad.
    await jumpTo(host, -300, 1250);
    await walkTo(host, -100, 1700);
    await jumpTo(guest, 700, 1650);
    await walkTo(guest, 100, 1700);
    await Promise.all(squad.map(page => phase(page, 'results')));
    for (const page of squad) {
        assert.deepEqual(await page.evaluate(() => globalThis.SD.Game.netResults.quest), { outcome: 'wipe', checkpoint: 'clearing' });
        assert.equal(await page.locator('#result-title').textContent(), 'SQUAD WIPED');
    }
    assert.equal(await host.locator('#checkpoint-btn').isVisible(), true);
    assert.match(await host.locator('#restart-btn').textContent(), /RESTART QUEST/);
    assert.equal(await guest.locator('#checkpoint-btn').isHidden(), true, 'only the host retries');
    await host.locator('#checkpoint-btn').click();

    await Promise.all(squad.map(async page => {
        await phase(page, 'playing');
        const back = await page.evaluate(() => {
            const { Net, Game } = globalThis.SD;
            const q = Game.quest;
            return { z: Net.pred.z, hp: Net.body.hp, relays: q.relays, open: q.open, full: q.boss.hp === q.boss.max };
        });
        assert.deepEqual(back, { z: 1650, hp: 100, relays: [true, true], open: true, full: true }, 'retried at the clearing');
    }));
    const covered = await Promise.all([duel(host, COVER.west), duel(guest, COVER.east)]);
    assert(covered.every(n => n >= 1), `cover held through the wind-ups: ${covered}`);
    await questComplete(squad);
    await Promise.all(squad.map(shotsAccepted));
});

test('one guest wakes the Warden alone', { skip, timeout: 180000 }, async t => {
    const solo = await player(t);
    await solo.locator('#create-room-btn').click();
    await phase(solo, 'lobby');
    await startWarden(solo);
    await spawnedOnTrail(solo);
    await solo.evaluate(() => {
        const ui = globalThis.SD.Game.ui, banner = ui.banner;
        globalThis.banners = 0;
        ui.banner = function () { globalThis.banners++; return banner.apply(this, arguments); };
    });
    await missJump(solo);
    await jumpTo(solo, -120, 760);
    await vaultTrunk(solo);
    await walkTo(solo, -360, 1250);
    await jumpTo(solo, -620, 1250);
    await activateRelay(solo, 0);
    await walkTo(solo, -560, 1250);
    await jumpTo(solo, -250, 1250);
    await walkTo(solo, 380, 1250);
    await jumpTo(solo, 760, 1250);
    await activateRelay(solo, 1);
    await checkpointSaved(solo);
    await jumpTo(solo, 700, 1650);
    assert((await duel(solo, COVER.east)) >= 1, 'waited out a strike in cover');
    await questComplete([solo]);
    await shotsAccepted(solo);
    const quiet = await solo.evaluate(() => ({ banners: globalThis.banners, time: globalThis.SD.Game.state.missionTime }));
    assert(quiet.time > 15 && quiet.banners === 0, `a quest showed range wave banners: ${JSON.stringify(quiet)}`);
});
