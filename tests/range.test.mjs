import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

let server, browser, url;

before(async () => {
    server = createServer(async (request, response) => {
        const path = request.url === '/' ? '/index.html' : request.url;
        const types = { html: 'text/html', css: 'text/css', js: 'text/javascript' };
        if (!/^\/[\w./-]+$/.test(path) || path.includes('..')) return response.writeHead(404).end();
        try {
            const body = await readFile(process.env.RANGE_TEST_ROOT
                ? pathToFileURL(resolve(process.env.RANGE_TEST_ROOT, '.' + path))
                : new URL('..' + path, import.meta.url));
            response.writeHead(200, { 'Content-Type': types[path.split('.').pop()] }).end(body);
        } catch {
            response.writeHead(404).end();
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ channel: 'chromium' });
});

after(async () => {
    await browser?.close();
    server?.close();
});

function seedBrowser(seed) {
    Math.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

async function openRange(t, { freeMouse = false, width = 1100, height = 760 } = {}) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    t.after(() => page.close());
    t.after(() => assert.deepEqual(errors, []));
    if (freeMouse) await page.addInitScript(() => { Element.prototype.requestPointerLock = undefined; });
    await page.addInitScript(seedBrowser, 451);
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
    await page.goto(url);
    return page;
}

async function startMission(page, lock = true) {
    await page.locator('#start-btn').click();
    if (lock) {
        await page.evaluate(() => new Promise((resolve, reject) => {
            if (document.pointerLockElement) return resolve();
            const signal = AbortSignal.timeout(4000);
            const denied = () => reject(new Error('Chromium did not lock the pointer'));
            signal.addEventListener('abort', denied, { once: true });
            document.addEventListener('pointerlockerror', denied, { once: true, signal });
            document.addEventListener('pointerlockchange', () => {
                signal.removeEventListener('abort', denied);
                resolve();
            }, { once: true, signal });
        }));
        assert.equal(await page.evaluate(() => document.pointerLockElement.id), 'gameCanvas');
    }
    await page.clock.runFor(32);
}

async function holdKey(page, key, ms) {
    await page.keyboard.down(key);
    await page.clock.runFor(ms);
    await page.keyboard.up(key);
}

test('VECTOR-9 fires once per press even when the trigger is held', async t => {
    const page = await openRange(t, { width: 1280, height: 720 });
    await startMission(page);
    await page.mouse.move(640, 360);
    await page.mouse.down();
    await page.clock.runFor(250);
    await page.mouse.up();
    await page.clock.runFor(20);
    assert.equal((await page.locator('#ammo-current').textContent()).trim(), '11');
});

test('VECTOR-9 aims forward with its muzzle in line with the ADS reticle', async t => {
    const page = await openRange(t);
    await startMission(page);
    await page.mouse.move(550, 380);
    await page.mouse.down({ button: 'right' });
    await page.clock.runFor(400);
    const pose = await page.evaluate(() => {
        const { Game, view } = globalThis.SD;
        const w = Game.weapons;
        return { ads: w.ads, muzzle: w.muzzleScreen(view, Game.aim), breech: w.ejectScreen(view, Game.aim), aim: Game.aim };
    });
    const drop = pose.muzzle.y - pose.aim.y;
    assert(Math.abs(pose.muzzle.x - pose.aim.x) <= 8 && drop >= 0 && drop <= 65,
        `muzzle must sit just below the aim point: ${JSON.stringify(pose)}`);
    assert(pose.ads > 0.9, 'right mouse should settle into ADS');
    assert(pose.muzzle.scale < pose.breech.scale, 'the far muzzle is smaller than the near weapon body');
    await page.mouse.up({ button: 'right' });
    await page.clock.runFor(400);
    await page.mouse.move(650, 380);
    const camera = () => page.evaluate(() => {
        const { x, z, yaw } = globalThis.SD.Game.camera;
        return { x, z, yaw };
    });
    const initial = await camera();
    assert(initial.yaw > 0.1, 'pointer-lock mouse movement must rotate the view');
    await holdKey(page, 'w', 200);
    const moved = await camera();
    const distance = Math.hypot(moved.x, moved.z);
    assert(distance > 85 && distance < 105 && Math.abs(moved.x - distance * Math.sin(initial.yaw)) < 0.1 &&
        Math.abs(moved.z - distance * Math.cos(initial.yaw)) < 0.1,
        `forward movement follows the rotated view: ${JSON.stringify({ initial, moved })}`);
});

test('cover hides the blocked part of a drone and leaves the exposed part visible', async t => {
    const page = await openRange(t, { freeMouse: true });
    await page.locator('#start-btn').hover();
    await page.evaluate(seedBrowser, 45);
    await startMission(page, false);
    await page.clock.runFor(368);

    const sample = await page.evaluate(() => {
        const { Game, view } = globalThis.SD;
        const target = Game.state.targets.find(t => t._sx > 650 && t._sx < 705 && t._sy > 475);
        const { _sx: x, _sy: y, _sr: r } = target;
        const colors = () => [0, 0.3, 0.45, 0.6].map(offset =>
            Array.from(Game.ctx.getImageData(Math.round((x + r * offset) * view.dpr), Math.round(y * view.dpr), 1, 1).data));
        const visible = colors();
        // Sample the same wall and lighting without the drone as a pixel reference.
        const index = Game.state.targets.indexOf(target);
        Game.state.targets.splice(index, 1);
        Game.render();
        const wall = colors();
        Game.state.targets.splice(index, 0, target);
        Game.render();
        return { id: target.id, x, y, visible, wall };
    });

    await page.mouse.click(sample.x - 4, sample.y);
    await page.clock.runFor(200);
    assert.equal(await page.evaluate(() => globalThis.SD.Game.state.hits), 0);
    assert.deepEqual(sample.visible[0], sample.wall[0], 'the drone center behind cover should show only the wall');
    assert(sample.visible.slice(1).some((color, i) => color.some((channel, j) => channel !== sample.wall[i + 1][j])),
        'the side of the drone extending past the wall should still draw');
    await holdKey(page, 'ArrowRight', 165);
    const exposed = await page.evaluate(id => {
        const target = globalThis.SD.Game.state.targets.find(t => t.id === id);
        return { x: target._sx + target._sr * 0.6, y: target._sy };
    }, sample.id);
    await page.mouse.click(exposed.x, exposed.y);
    await page.clock.runFor(32);
    assert.equal(await page.evaluate(() => globalThis.SD.Game.state.hits), 1, 'an exposed side of the same drone is hittable');
});

test('free-mouse scope enlarges the view around the cursor without redirecting aim', async t => {
    const page = await openRange(t, { freeMouse: true });
    await startMission(page, false);
    await holdKey(page, 'd', 875);
    await holdKey(page, 'w', 812);
    await page.keyboard.press('f');
    await page.keyboard.press('3');
    await page.clock.runFor(500);
    await holdKey(page, 's', 812);
    await holdKey(page, 'a', 875);
    assert.equal(await page.locator('#weapon-name').textContent(), 'LONGSHOT-X');

    await page.mouse.move(790, 395);
    const projection = () => page.evaluate(() => {
        const { Game, screenRay, worldRay, view } = globalThis.SD;
        const { x, y } = Game.aim;
        const camera = Game.effectiveCamera();
        const ray = worldRay(screenRay(x, y), camera);
        return { ray, camera: { x: camera.x, y: camera.y, z: camera.z }, fov: view.fov };
    });
    const before = await projection();
    await page.mouse.down({ button: 'right' });
    await page.clock.runFor(600);
    const after = await projection();
    assert(after.fov < 40, 'the scope must magnify the view');
    const drift = Math.hypot(...['x', 'y', 'z'].map(axis => before.ray[axis] - after.ray[axis]));
    assert(drift < 0.001, `scope displaced the stationary cursor's world ray by ${drift}`);
    const point = await page.evaluate(({ ray, camera }) => {
        const { Game, project } = globalThis.SD;
        return project(camera.x + ray.x * 1000, camera.y + ray.y * 1000, camera.z + ray.z * 1000, Game.effectiveCamera());
    }, before);
    assert(Math.hypot(point.x - 790, point.y - 395) < 0.01, 'the magnified picture and shot still reference the same direction');
});

test('a saved kit can be collected, swapped and used through a timed range run', async t => {
    const page = await openRange(t, { freeMouse: true, width: 960, height: 640 });
    const size = page.locator('#kit-size');
    const secondGoal = page.locator('#kit-slot-2');
    const thirdGoal = page.locator('#kit-slot-3');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'kit-size');
    await size.selectOption('2');
    await secondGoal.selectOption('parallax');
    await page.reload();
    assert.equal(await size.inputValue(), '2');
    assert.equal(await secondGoal.inputValue(), 'parallax');
    assert.equal(await thirdGoal.isVisible(), false);

    await size.selectOption('3');
    await secondGoal.selectOption('shotgun');
    await thirdGoal.selectOption('sniper');
    await page.reload();
    assert.deepEqual(await Promise.all([size, secondGoal, thirdGoal].map(el => el.inputValue())),
        ['3', 'shotgun', 'sniper']);
    await startMission(page, false);

    const tick = ms => page.clock.runFor(ms);
    const key = code => page.keyboard.press(code);
    const weapon = () => page.locator('#weapon-name').textContent();
    const ammo = async () => Number(await page.locator('#ammo-current').textContent());
    const prompt = () => page.locator('#pickup-prompt').textContent();
    const shots = () => page.evaluate(() => globalThis.SD.Game.state.shots);
    const position = () => page.evaluate(() => {
        const { x, z } = globalThis.SD.Game.camera;
        return { x, z };
    });
    const walk = async (x, z) => {
        for (const [axis, goal, positive, negative] of [['x', x, 'd', 'a'], ['z', z, 'w', 's']]) {
            const delta = goal - (await position())[axis];
            if (Math.abs(delta) > 8) await holdKey(page, delta > 0 ? positive : negative, Math.round(Math.abs(delta) / 0.48));
        }
        const here = await position();
        assert(Math.hypot(x - here.x, z - here.z) < 25, `could not walk to ${x}, ${z}: ${JSON.stringify(here)}`);
        await tick(32);
    };
    const collect = async expected => {
        assert.match(await prompt(), expected);
        await key('f');
        await tick(32);
    };
    assert.equal(await page.getByRole('button', { name: 'Slot 1, VECTOR-9' }).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.getByRole('button', { name: 'Slot 2, empty' }).isDisabled(), true);
    await key('3');
    await tick(420);
    assert.equal(await weapon(), 'VECTOR-9');

    for (const [x, y] of [[130, 170], [830, 170], [470, 570]]) {
        await page.mouse.move(x, y);
        const pose = await page.evaluate(() => {
            const { Game, view } = globalThis.SD;
            return { aim: Game.aim, mount: Game.weapons.getPose(view, Game.aim)(0, 0, 0) };
        });
        assert.deepEqual(pose.aim, { x, y });
        assert(pose.mount.y > 610 && pose.mount.y <= 640, 'the hip-fire grip stays at the bottom of the viewport');
    }

    const opening = () => page.evaluate(() => globalThis.SD.Game.state.targets.map(t => ({
        x: t._sx, y: t._sy, r: t._sr, depth: t._camZ
    })));
    const behindCover = (await opening()).find(t => t.x > 420 && t.x < 590 && t.y > 390 && t.depth > 800);
    assert(behindCover, 'the opening wave has a target behind the central cover');
    await page.mouse.click(behindCover.x, behindCover.y);
    await tick(200);
    assert.equal(await ammo(), 11);
    assert.equal(await page.evaluate(() => globalThis.SD.Game.state.hits), 0, 'central cover stopped the shot');

    const targets = await opening();
    const target = targets.find(t => t.x > 200 && t.x < 740 && t.y > 155 && t.y < 345);
    assert(target, `the visible opening wave has a target: ${JSON.stringify(targets)}`);
    await page.mouse.click(target.x, target.y);
    await tick(32);
    const hit = await page.evaluate(() => {
        const g = globalThis.SD.Game;
        return { hits: g.state.hits, shots: g.state.shots, aim: g.aim,
            targets: g.state.targets.map(t => [t._sx, t._sy, t._sr, t._camZ, t.spawn]) };
    });
    assert.equal(hit.hits, 1, `the opening shot hit a target: ${JSON.stringify(hit)}`);
    assert.equal(await ammo(), 10);

    await walk(-420, 390);
    await collect(/collect BREACHER-12 for slot 2/i);
    await walk(420, 390);
    await collect(/collect LONGSHOT-X for slot 3/i);

    await page.keyboard.down('a');
    await key('2');
    await tick(224);
    assert.equal(await weapon(), 'BREACHER-12');
    await key('3');
    await tick(460);
    await page.keyboard.up('a');
    assert.equal(await weapon(), 'LONGSHOT-X', 'a second slot selection must work during the raise animation');
    assert((await position()).x < 125, 'kept strafing while quick-switching');

    await page.mouse.move(480, 320);
    await page.mouse.down({ button: 'right' });
    await holdKey(page, 's', 400);
    assert(await page.evaluate(() => globalThis.SD.Game.state.scoped && globalThis.SD.view.fov < 46));
    await page.mouse.click(480, 320);
    await page.mouse.up({ button: 'right' });
    await tick(32);
    assert.equal(await ammo(), 4);
    await key('x');
    await tick(480);
    assert.equal(await weapon(), 'BREACHER-12');
    await page.mouse.click(480, 320);
    await tick(32);
    assert.equal(await ammo(), 5);

    await walk(0, 385);
    await collect(/preview Ternburst in slot 2/i);
    assert.equal(await weapon(), 'BREACHER-12');
    await collect(/replace BREACHER-12 with Ternburst in slot 2/i);
    assert.equal(await weapon(), 'Ternburst');
    await page.mouse.click(480, 320);
    await tick(40);
    assert.equal(await ammo(), 17);
    await tick(200);
    assert.equal(await ammo(), 15, 'one trigger press completes a three-round burst');

    await key('e');
    await tick(480);
    assert.equal(await weapon(), 'LONGSHOT-X');
    assert.equal(await ammo(), 4, 'switching preserves LONGSHOT-X ammo');
    await page.mouse.wheel(0, 50);
    await tick(480);
    assert.equal(await weapon(), 'VECTOR-9');
    assert.equal(await ammo(), 10, 'switching preserves VECTOR-9 ammo');
    await key('q');
    await tick(480);
    assert.equal(await weapon(), 'LONGSHOT-X');
    await key('r');
    await holdKey(page, 'w', 760);
    const cover = await position();
    assert(cover.z > 580 && cover.z < 605, `solid cover did not stop movement at its near face: ${cover.z}`);
    await holdKey(page, 'w', 160);
    assert.equal((await position()).z, cover.z);
    assert.equal(await ammo(), 4);
    await tick(1300);
    assert.equal(await ammo(), 5, 'reload runs while the movement key is held');

    await page.keyboard.down('a');
    await tick(80);
    await key('Escape');
    assert.equal(await page.locator('#pause-screen').isVisible(), true);
    const paused = await position();
    await page.locator('#resume-btn').click();
    await tick(180);
    assert.deepEqual(await position(), paused, 'resume clears the held movement input');
    await page.keyboard.up('a');

    await walk(-810, 665);
    await collect(/preview Kilnwheel in slot 3/i);
    await collect(/replace LONGSHOT-X with Kilnwheel in slot 3/i);
    await page.mouse.down();
    await tick(310);
    await page.mouse.up();
    await tick(920);
    assert.equal(await page.evaluate(() => globalThis.SD.Game.weapons.cooling), false);
    assert((await ammo()) < 45);
    await page.mouse.down();
    await tick(1550);
    assert.match(await page.locator('#status-line').textContent(), /cooling/i);
    const overheated = await ammo();
    await tick(350);
    assert.equal(await ammo(), overheated);
    await page.mouse.up();

    await walk(-810, 390);
    await walk(810, 665);
    await collect(/preview Slipfin in slot 3/i);
    await collect(/replace Kilnwheel with Slipfin in slot 3/i);
    await page.mouse.down();
    await holdKey(page, 's', 245);
    await page.mouse.up();
    await tick(32);
    assert((await ammo()) <= 24, 'Slipfin pulses while strafing and running');

    await walk(380, 390);
    await walk(380, 1040);
    await walk(0, 1040);
    await collect(/preview Parallax Fork in slot 3/i);
    await collect(/replace Slipfin with Parallax Fork in slot 3/i);
    const beforeCharge = await shots();
    await page.mouse.down();
    await tick(975);
    assert.match(await page.locator('#status-line').textContent(), /full charge/i);
    assert.equal(await shots(), beforeCharge);
    await page.mouse.up();
    await tick(660);
    assert.equal(await ammo(), 6);
    await page.mouse.down();
    await tick(190);
    assert.match(await page.locator('#status-line').textContent(), /charge \d+%/i);
    await page.mouse.up();
    await tick(32);
    assert.equal(await ammo(), 5);

    const remaining = await page.evaluate(() => globalThis.SD.Game.state.timeLeft);
    await tick(Math.ceil(remaining * 1000) + 32);
    assert.equal(await page.locator('#results-screen').isVisible(), true);
    await page.locator('#return-title-btn').click();
    assert.equal(await page.locator('#start-screen').isVisible(), true);
    assert.equal(await secondGoal.inputValue(), 'shotgun');
});
