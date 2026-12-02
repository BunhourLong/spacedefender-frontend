/**
 * Space Defender — simulation, input, scoring and frame composition.
 *
 * Aiming is first-person: pointer lock drives camera yaw/pitch, the reticle is
 * screen centre, and hits are resolved by projecting world targets into screen
 * space. Spread is a cone expressed in pixels at the projection plane, so
 * shotgun patterns and recoil bloom behave like a real FPS.
 */
window.SD = window.SD || {};
(function (SD) {
    'use strict';

    var m = SD.math;
    var view = SD.view;

    var MISSION_TIME = 60;
    var COMBO_WINDOW = 3.4;
    var MAX_COMBO = 8;
    var SENSITIVITY = 0.0021;
    var MOVEMENT_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
    var STORAGE_KEY = 'spaceDefenderBest';

    var TARGET_DEFS = {
        drone: { radius: 55, hp: 60, score: 100, label: 'DRONE', color: '#7df0ff', speed: 70, particle: 14 },
        heavy: { radius: 78, hp: 120, score: 260, label: 'ARMOUR', color: '#ffa040', speed: 44, particle: 20 },
        bullseye: { radius: 66, hp: 1, score: 180, label: 'BULLSEYE', color: '#ff5d6c', speed: 56, particle: 16 },
        gold: { radius: 46, hp: 1, score: 500, label: 'PRIORITY', color: '#ffd76a', speed: 96, particle: 24 }
    };

    var WAVES = [
        { name: 'CALIBRATION', sub: 'DRONES INBOUND', spawn: 1.2, max: 4 },
        { name: 'PRESSURE', sub: 'ARMOUR DETECTED', spawn: 0.95, max: 5 },
        { name: 'GOLD RUSH', sub: 'HIGH-VALUE TARGETS', spawn: 0.8, max: 7 },
        { name: 'FINAL WAVE', sub: 'EVERYTHING AT ONCE', spawn: 0.62, max: 9 }
    ];

    function safeGetBest() {
        try {
            return parseInt(localStorage.getItem(STORAGE_KEY), 10) || 0;
        } catch (e) {
            return 0;
        }
    }

    function safeSetBest(value) {
        try {
            localStorage.setItem(STORAGE_KEY, String(value));
        } catch (e) { /* storage unavailable: scores stay session-local */ }
    }

    var Game = {
        canvas: null,
        ctx: null,
        ui: null,
        weapons: null,
        locked: false,
        firing: false,
        heldKeys: new Set(),
        kit: ['handgun', 'shotgun', 'sniper'],
        idCounter: 1,
        state: null,
        camera: null,
        aim: { x: 0, y: 0 },
        lastFrame: 0,
        frames: new Array(240).fill(null),
        frameIndex: 0,
        comboUntil: 0,
        netResults: null,

        init: function (canvas, container) {
            this.canvas = canvas;
            this.ctx = canvas.getContext('2d');
            this.container = container;
            this.weapons = new SD.WeaponSystem();
            this.weapons.onReloadStart = function () { SD.Net.reload(); };

            this.state = {
                phase: 'idle',
                time: 0,
                missionTime: 0,
                timeLeft: MISSION_TIME,
                score: 0,
                combo: 0,
                comboMult: 1,
                comboFrac: 0,
                bestCombo: 1,
                shots: 0,
                hits: 0,
                accuracy: 100,
                kills: 0,
                bullseyes: 0,
                wave: 1,
                waveName: WAVES[0].name,
                best: safeGetBest(),
                targets: [],
                tracers: [],
                particles: [],
                rings: [],
                floaters: [],
                casings: [],
                lockedTarget: null,
                reloadProgress: 0,
                scoped: false,
                rank: 'D',
                newBest: false
            };

            this.camera = {
                x: 0,
                y: 0,
                z: 0,
                yaw: 0,
                pitch: 0.02,
                recoilPitch: new m.Spring(0, 130, 15),
                recoilYaw: new m.Spring(0, 130, 15),
                shake: 0,
                shakeX: 0,
                shakeY: 0,
                eff: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }
            };

            SD.resize(canvas, container);
            SD.Env.init(view);
            this.aim.x = view.cx;
            this.aim.y = view.cy;
            this.seedAmbient();
            this.lastFrame = performance.now();
            this.loop = this.loop.bind(this);
            requestAnimationFrame(this.loop);
        },

        seedAmbient: function () {
            this.state.targets.length = 0;
            var types = ['drone', 'bullseye', 'drone', 'gold'];
            for (var i = 0; i < 4; i++) {
                var t = this.createTarget(types[i], true);
                if (t) {
                    t.x = (i - 1.5) * 420 + m.rand(-80, 80);
                    t.z = 1200 + i * 160;
                    t.baseY = 40 + m.rand(-60, 120);
                    t.y = t.baseY;
                    t.spawn = 1;
                    this.state.targets.push(t);
                }
            }
        },

        resize: function () {
            SD.resize(this.canvas, this.container);
            SD.Env.resize(view);
            this.aim.x = view.cx;
            this.aim.y = view.cy;
        },

        // --------------------------------------------------------------
        // Lifecycle
        // --------------------------------------------------------------

        start: function () {
            this.resetRun();
            this.netResults = null;
            this.land = SD.Net.run && SD.Net.run.land;
            this.quest = SD.Net.run && SD.Net.run.quest;
            this.relay = -1;
            this.vault = false;
            this.state.phase = 'playing';
            if (this.ui) {
                this.ui.setPhase('playing');
                if (this.land) this.ui.announce('Glide with WASD · Hold Space near a defender to assist', 'bullseye', 2700);
                else if (this.quest) this.ui.announce('Space jumps · F wakes the relays · Wake the Warden', 'bullseye', 2700);
                else this.ui.banner(1, WAVES[0].name, WAVES[0].sub);
            }
            SD.Audio.unlock();
            SD.Audio.waveStart(1);
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            this.requestLock();
            if (!SD.Net.active()) this.spawnWaveTargets(3);
        },

        restart: function () {
            if (!SD.Net.active()) this.start();
            else if (SD.Net.isHost()) SD.Net.startRun(SD.Net.lobby.map);
        },

        returnToTitle: function () {
            if (SD.Net.active()) {
                this.showLobby();
                return;
            }
            this.resetRun();
            this.land = this.quest = null;
            this.state.phase = 'idle';
            this.seedAmbient();
            if (this.ui) this.ui.setPhase('idle');
        },

        clearInput: function () {
            this.heldKeys.clear();
            this.moving = false;
            this.firing = false;
            this.pickup = null;
            this.pendingPickup = null;
            this.weapons.setADS(false);
            this.weapons.cancelTrigger();
        },

        resetRun: function () {
            var s = this.state;
            s.time = 0;
            s.missionTime = 0;
            s.timeLeft = MISSION_TIME;
            s.score = 0;
            s.combo = 0;
            s.comboMult = 1;
            s.comboFrac = 0;
            s.bestCombo = 1;
            s.shots = 0;
            s.hits = 0;
            s.accuracy = 100;
            s.kills = 0;
            s.bullseyes = 0;
            s.wave = 1;
            s.waveName = WAVES[0].name;
            s.rank = 'D';
            s.newBest = false;
            s.targets.length = 0;
            s.tracers.length = 0;
            s.particles.length = 0;
            s.rings.length = 0;
            s.floaters.length = 0;
            s.casings.length = 0;
            s.lockedTarget = null;
            s.scoped = false;
            s.reloadProgress = 0;
            this.comboTimer = 0;
            this.lastUnlock = 0;

            this.weapons.reset(this.kit);
            this.clearInput();
            this.camera.x = this.camera.y = this.camera.z = 0;
            this.camera.yaw = 0;
            this.camera.pitch = 0.02;
            this.camera.recoilPitch.set(0);
            this.camera.recoilYaw.set(0);
            this.camera.shake = 0;
            this.camera.shakeX = 0;
            this.camera.shakeY = 0;
            this.spawnTimer = 0.7;
            this.aim.x = view.cx;
            this.aim.y = view.cy;
            SD.setFov(68);
        },

        pause: function () {
            if (this.state.phase !== 'playing') return;
            this.state.phase = 'paused';
            this.clearInput();
            if (this.ui) this.ui.setPhase('paused');
            if (document.pointerLockElement === this.canvas) document.exitPointerLock();
        },

        resume: function () {
            if (this.state.phase !== 'paused') return;
            this.state.phase = 'playing';
            if (this.ui) this.ui.setPhase('playing');
            this.requestLock();
            SD.Audio.unlock();
        },

        end: function () {
            if (this.state.phase === 'results') return;
            var s = this.state;
            s.phase = 'results';
            this.clearInput();
            s.newBest = this.netResults?.winner === undefined && !this.netResults?.quest && s.score > s.best;
            if (s.newBest) {
                s.best = s.score;
                safeSetBest(s.score);
            }
            s.rank = this.computeRank(s.score, s.accuracy);
            if (document.pointerLockElement === this.canvas) document.exitPointerLock();
            if (this.ui) {
                this.ui.setPhase('results');
                this.ui.showResults(s);
            }
            SD.Audio.gameOver();
        },

        computeRank: function (score, accuracy) {
            var acc = accuracy / 100;
            if (score >= 9000 && acc >= 0.6) return 'S';
            if (score >= 6500 && acc >= 0.45) return 'A';
            if (score >= 4200) return 'B';
            if (score >= 2200) return 'C';
            return 'D';
        },

        requestLock: function () {
            var c = this.canvas;
            if (!c || !c.requestPointerLock) return;
            if (document.pointerLockElement === c) return;
            try {
                var p = c.requestPointerLock();
                if (p && typeof p.catch === 'function') p.catch(function () {});
            } catch (e) { /* pointer lock unavailable: mouse aim fallback */ }
        },

        // --------------------------------------------------------------
        // Targets
        // --------------------------------------------------------------

        pickType: function (wave) {
            var r = Math.random();
            if (wave === 1) return r < 0.78 ? 'drone' : 'bullseye';
            if (wave === 2) return r < 0.5 ? 'drone' : (r < 0.74 ? 'heavy' : 'bullseye');
            if (wave === 3) return r < 0.32 ? 'drone' : (r < 0.48 ? 'heavy' : (r < 0.78 ? 'bullseye' : 'gold'));
            return r < 0.26 ? 'drone' : (r < 0.54 ? 'heavy' : (r < 0.78 ? 'bullseye' : 'gold'));
        },

        createTarget: function (type, ambient) {
            var def = TARGET_DEFS[type];
            if (!def) return null;
            var cam = this.effectiveCamera();
            for (var attempt = 0; attempt < 10; attempt++) {
                var angle = cam.yaw + m.rand(-0.3, 0.3);
                var depth = m.rand(520, 1900);
                var x = cam.x + Math.sin(angle) * depth;
                var z = cam.z + Math.cos(angle) * depth;
                var sy = m.rand(0.2, 0.72) * view.h;
                var y = (view.py - sy) * depth / view.f + Math.sin(cam.pitch) * depth;
                if (y < -230) y = -230;
                if (y > 380) y = 380;

                var proj = SD.project(x, y, z, cam);
                if (!proj.visible) continue;
                var sr = def.radius * proj.scale;
                if (proj.x < sr * 0.6 || proj.x > view.w - sr * 0.6) continue;
                if (proj.y < sr * 0.6 || proj.y > view.h - sr * 0.6) continue;

                var overlap = false;
                for (var i = 0; i < this.state.targets.length; i++) {
                    var o = this.state.targets[i];
                    var dx = proj.x - o._sx;
                    var dy = proj.y - o._sy;
                    var rr = (sr + o._sr) * 1.25;
                    if (dx * dx + dy * dy < rr * rr) { overlap = true; break; }
                }
                if (overlap) continue;

                return {
                    id: this.idCounter++,
                    type: type,
                    x: x,
                    y: y,
                    baseY: y,
                    z: z,
                    radius: def.radius,
                    hp: def.hp,
                    maxHp: def.hp,
                    phase: m.rand(0, Math.PI * 2),
                    bobAmp: ambient ? 16 : m.rand(8, 22),
                    vx: m.rand(-1, 1) * def.speed * (ambient ? 0.4 : m.rand(0.55, 1.15)),
                    vz: m.rand(-18, 14),
                    tilt: 0,
                    age: 0,
                    life: ambient ? 9999 : m.rand(7.5, 11),
                    spawn: 0,
                    hitFlash: 0,
                    dead: false,
                    _sx: proj.x,
                    _sy: proj.y,
                    _sr: sr,
                    _vis: true,
                    _camZ: proj.z
                };
            }
            return null;
        },

        spawnTarget: function (type) {
            var t = this.createTarget(type || this.pickType(this.state.wave), false);
            if (t) this.state.targets.push(t);
            return t;
        },

        spawnWaveTargets: function (count) {
            for (var i = 0; i < count; i++) this.spawnTarget();
        },

        updateTargets: function (dt) {
            var list = this.state.targets;
            var cam = this.effectiveCamera();
            for (var i = list.length - 1; i >= 0; i--) {
                var t = list[i];
                t.age += dt;
                t.spawn = Math.min(1, t.spawn + dt / 0.38);
                t.hitFlash = m.damp(t.hitFlash, 0, 11, dt);
                if (t.net) {
                    // Server targets follow the same closed-form path the server uses for hits.
                    t.age = (SD.Net.tickNow() - t.net.s) / 30;
                    if (t.age < 0) t.spawn = 0;
                    t.x = t.net.x + t.net.vx * t.age;
                    t.z = t.net.z + t.net.vz * t.age;
                    t.y = t.net.y + Math.sin(t.age * 1.25 + t.phase) * t.bobAmp;
                    t.tilt = Math.sin(t.age * 0.85 + t.phase) * 0.65;
                } else if (this.state.phase === 'playing' || this.state.phase === 'idle') {
                    t.x += t.vx * dt;
                    t.z += t.vz * dt;
                    t.y = t.baseY + Math.sin(t.age * 1.25 + t.phase) * t.bobAmp;
                    t.tilt = Math.sin(t.age * 0.85 + t.phase) * 0.65;
                }

                this.projectTarget(t, cam);

                var gone = t.net ? t.age * 30 > t.net.l : false;
                if (this.state.phase === 'playing' && !t.net) {
                    if (t.age > t.life) gone = true;
                    if (Math.hypot(t.x - cam.x, t.z - cam.z) > 2700) gone = true;
                    if (!t._vis || t._sx < -view.w * 0.5 || t._sx > view.w * 1.5 ||
                        t._sy < -view.h * 0.4 || t._sy > view.h * 1.4) {
                        t.offscreen = (t.offscreen || 0) + dt;
                        if (t.offscreen > 1.5) gone = true;
                    } else {
                        t.offscreen = 0;
                    }
                }
                if (gone) {
                    list.splice(i, 1);
                    this.puff(t._sx, t._sy, TARGET_DEFS[t.type].color, 6, 40);
                }
            }
        },

        projectTarget: function (t, cam) {
            var p = SD.project(t.x, t.y, t.z, cam);
            t._sx = p.x;
            t._sy = p.y;
            t._sr = t.radius * p.scale;
            t._camZ = p.z;
            t._vis = p.visible;
        },

        // --------------------------------------------------------------
        // Shooting
        // --------------------------------------------------------------

        fire: function (power) {
            var s = this.state;
            if (s.phase !== 'playing' || SD.Net.watching() || (this.land && SD.Net.remaining <= 1)) return;
            var w = this.weapons;
            var def = w.fire(power);
            if (!def) return;
            // In a room the server resolves hits; the shot feels immediate and the outcome follows.
            var net = SD.Net.run;
            if (net) SD.Net.fire(power, SD.worldRay(SD.screenRay(this.aim.x, this.aim.y), this.effectiveCamera()), w.current);

            s.shots++;
            var spread = w.effectiveSpread(this.moving, power);
            var pixels = Math.tan(spread) * view.f;
            var aim = this.aim;
            var muzzle = w.muzzleScreen(view, aim);
            var cam = this.effectiveCamera();
            for (var t of s.targets) this.projectTarget(t, cam);
            var bestZone = 0;
            var hitAny = false;
            var killedAny = false;
            var bullseyeAny = false;

            for (var p = 0; p < def.pellets; p++) {
                var ang = Math.random() * Math.PI * 2;
                var rad = Math.sqrt(Math.random()) * pixels;
                var sx = aim.x + Math.cos(ang) * rad;
                var sy = aim.y + Math.sin(ang) * rad;

                var hit = net ? null : this.findTargetAt(sx, sy, cam);
                if (hit) {
                    hitAny = true;
                    t = hit.target;
                    var zone = hit.norm < 0.33 ? 2 : 1;
                    if (zone > bestZone) bestZone = zone;

                    var damage = def.damage;
                    if (power !== undefined) damage *= m.lerp(0.28, 1, power);
                    if (def.falloff) {
                        var falloff = m.smoothstep(def.falloff.start, def.falloff.end, t._camZ);
                        damage *= m.lerp(1, def.falloff.min, falloff);
                    }
                    t.hp -= damage;
                    t.hitFlash = 1;
                    this.addTracer(muzzle.x, muzzle.y, sx, sy, def.tracerColor, def.tracerWidth, 0.075);
                    this.spark(sx, sy, TARGET_DEFS[t.type].color, zone === 2 ? 12 : 7, 260);
                    this.addRing(sx, sy, TARGET_DEFS[t.type].color, 26, 0.22, 2);

                    if (zone === 2 && t.type === 'bullseye') {
                        bullseyeAny = true;
                        s.bullseyes++;
                    }

                    if (t.hp <= 0) {
                        killedAny = true;
                        this.killTarget(t, zone, def, sx, sy);
                    } else {
                        this.addFloater(t._sx, t._sy - t._sr * 0.6, '-' + Math.round(damage), 'rgba(220,245,255,0.9)', 15);
                    }
                } else {
                    var ex = sx + (sx - aim.x) * 6;
                    var ey = sy + (sy - aim.y) * 6;
                    this.addTracer(muzzle.x, muzzle.y, ex, ey, def.tracerColor, def.tracerWidth * 0.8, 0.05);
                }
            }

            if (hitAny) s.hits++;
            s.accuracy = s.shots > 0 ? (s.hits / s.shots) * 100 : 100;

            // Recoil, camera shake and feedback.
            this.camera.recoilPitch.value += def.recoilPitch * (1 - w.ads * 0.35);
            this.camera.recoilPitch.velocity += def.recoilPitch * 2;
            this.camera.recoilYaw.value += m.rand(-def.recoilYaw, def.recoilYaw) * (1 - w.ads * 0.4);
            this.camera.shake = Math.min(16, this.camera.shake + def.shake * (1 - w.ads * 0.3));
            if (power === undefined) this.addCasing(w.ejectScreen(view, aim));
            this.addSmoke(muzzle.x, muzzle.y);

            if (hitAny) {
                SD.Audio.hit(bestZone === 2 ? 'bullseye' : 'body');
                if (this.ui) this.ui.hitmarker(bestZone === 2 ? 'bullseye' : 'body');
            } else if (!net) {
                SD.Audio.impact();
            }
            if (killedAny) {
                SD.Audio.hit('kill');
                if (bullseyeAny && this.ui) this.ui.flash('gold');
            }

            this.comboTimer = COMBO_WINDOW;
        },

        findTargetAt: function (sx, sy, cam) {
            var list = this.state.targets;
            var best = null;
            var ray = SD.screenRay(sx, sy);
            var bestZ = SD.Range.coverDistance(cam, SD.worldRay(ray, cam)) * ray.z;
            for (var i = 0; i < list.length; i++) {
                var t = list[i];
                if (!t._vis || t.dead || t.spawn <= 0.02) continue;
                var r = t._sr * (t.type === 'bullseye' ? 1 : 0.94);
                if (r < 2) continue;
                var dx = sx - t._sx;
                var dy = sy - t._sy;
                var d2 = dx * dx + dy * dy;
                if (d2 > r * r) continue;
                if (t._camZ < bestZ) {
                    bestZ = t._camZ;
                    best = { target: t, norm: Math.sqrt(d2) / r };
                }
            }
            return best;
        },

        killTarget: function (t, zone, def, hx, hy) {
            var s = this.state;
            var tdef = TARGET_DEFS[t.type];
            var index = s.targets.indexOf(t);
            if (index !== -1) s.targets.splice(index, 1);
            t.dead = true;

            var comboMult = s.comboMult;
            var zoneMult = zone === 2 ? (t.type === 'bullseye' ? 2 : 1.5) : 1;
            var points = Math.round(tdef.score * zoneMult * def.scoreMult * comboMult / 5) * 5;

            s.score += points;
            s.kills++;
            s.combo++;
            s.comboMult = Math.min(MAX_COMBO, 1 + Math.floor(s.combo / 3));
            s.bestCombo = Math.max(s.bestCombo, s.comboMult);
            s.comboFrac = 1;
            this.comboTimer = COMBO_WINDOW;

            if (t.type === 'gold') s.timeLeft = Math.min(MISSION_TIME, s.timeLeft + 2);
            this.killEffects(t, zone, points, def.name, true);
        },

        killEffects: function (t, zone, points, weaponName, mine) {
            var tdef = TARGET_DEFS[t.type];
            this.burst(t._sx, t._sy, tdef.color, tdef.particle, 340);
            this.addRing(t._sx, t._sy, tdef.color, t._sr * 2.4, 0.45, 3);
            if (!mine) return;
            if (t.type === 'gold') this.addFloater(t._sx, t._sy - t._sr - 26, 'TIME +2.0', '#ffd76a', 20);
            var label = zone === 2 ? 'BULLSEYE' : tdef.label;
            var color = zone === 2 ? '#ffd76a' : '#c9f6ff';
            this.addFloater(t._sx, t._sy - t._sr * 0.3, '+' + points, color, zone === 2 ? 26 : 21);
            if (zone === 2) {
                this.addFloater(t._sx, t._sy - t._sr * 0.3 - 30, label, '#ffd76a', 14);
            }

            this.addRing(t._sx, t._sy, '#ffffff', t._sr * 1.4, 0.28, 2);
            this.spark(t._sx, t._sy, '#ffffff', 8, 180);

            if (this.ui) {
                this.ui.killFeed(weaponName, tdef.label, points);
                if (zone === 2) {
                    this.ui.announce('BULLSEYE  +' + points, 'bullseye', 900);
                } else if (t.type === 'gold') {
                    this.ui.announce('PRIORITY DOWN  +' + points, 'bullseye', 900);
                }
            }
        },

        // --------------------------------------------------------------
        // Effects
        // --------------------------------------------------------------

        addTracer: function (x1, y1, x2, y2, color, width, life) {
            var list = this.state.tracers;
            list.push({ x1: x1, y1: y1, x2: x2, y2: y2, color: color, width: width, life: life, maxLife: life });
            if (list.length > 48) list.shift();
        },

        spark: function (x, y, color, count, speed) {
            var list = this.state.particles;
            for (var i = 0; i < count; i++) {
                var a = m.rand(0, Math.PI * 2);
                var v = m.rand(0.25, 1) * speed;
                list.push({
                    x: x, y: y,
                    vx: Math.cos(a) * v,
                    vy: Math.sin(a) * v,
                    gravity: 420,
                    drag: 0.9,
                    size: m.rand(1.2, 3.2),
                    color: color,
                    life: m.rand(0.18, 0.5),
                    maxLife: 0.5,
                    kind: 'spark'
                });
            }
            this.trimParticles();
        },

        burst: function (x, y, color, count, speed) {
            var list = this.state.particles;
            for (var i = 0; i < count; i++) {
                var a = m.rand(0, Math.PI * 2);
                var v = m.rand(0.2, 1) * speed;
                list.push({
                    x: x, y: y,
                    vx: Math.cos(a) * v,
                    vy: Math.sin(a) * v,
                    gravity: 180,
                    drag: 0.94,
                    size: m.rand(1.5, 4.5),
                    color: Math.random() < 0.25 ? '#ffffff' : color,
                    life: m.rand(0.3, 0.85),
                    maxLife: 0.85,
                    kind: 'spark'
                });
            }
            this.trimParticles();
        },

        puff: function (x, y, color, count, speed) {
            var list = this.state.particles;
            for (var i = 0; i < count; i++) {
                list.push({
                    x: x + m.rand(-10, 10),
                    y: y + m.rand(-10, 10),
                    vx: m.rand(-speed, speed),
                    vy: m.rand(-speed, speed) - 20,
                    gravity: -20,
                    drag: 0.92,
                    size: m.rand(8, 18),
                    color: color,
                    life: m.rand(0.3, 0.7),
                    maxLife: 0.7,
                    kind: 'smoke'
                });
            }
            this.trimParticles();
        },

        addSmoke: function (x, y) {
            var list = this.state.particles;
            for (var i = 0; i < 3; i++) {
                list.push({
                    x: x + m.rand(-6, 6),
                    y: y + m.rand(-6, 6),
                    vx: m.rand(-20, 40),
                    vy: m.rand(-70, -20),
                    gravity: -30,
                    drag: 0.94,
                    size: m.rand(6, 14),
                    color: 'rgba(190,210,225,0.35)',
                    life: m.rand(0.3, 0.6),
                    maxLife: 0.6,
                    kind: 'smoke'
                });
            }
        },

        addRing: function (x, y, color, maxR, life, width) {
            var list = this.state.rings;
            list.push({ x: x, y: y, r: 4, maxR: maxR, color: color, life: life, maxLife: life, width: width || 2 });
            if (list.length > 36) list.shift();
        },

        addFloater: function (x, y, text, color, size) {
            var list = this.state.floaters;
            list.push({ x: x, y: y, text: text, color: color, size: size || 18, life: 0.85, maxLife: 0.85 });
            if (list.length > 28) list.shift();
        },

        addCasing: function (p) {
            var list = this.state.casings;
            list.push({
                x: p.x,
                y: p.y,
                vx: m.rand(90, 220),
                vy: m.rand(-320, -180),
                rot: m.rand(0, Math.PI * 2),
                vr: m.rand(-16, 16),
                life: 1.1,
                maxLife: 1.1,
                size: m.rand(4, 6)
            });
            if (list.length > 40) list.shift();
        },

        trimParticles: function () {
            var list = this.state.particles;
            if (list.length > 420) list.splice(0, list.length - 420);
        },

        updateEffects: function (dt) {
            var s = this.state;
            var i, p;

            for (i = s.particles.length - 1; i >= 0; i--) {
                p = s.particles[i];
                p.life -= dt;
                if (p.life <= 0) { s.particles.splice(i, 1); continue; }
                p.x += p.vx * dt;
                p.y += p.vy * dt;
                p.vy += p.gravity * dt;
                p.vx *= Math.pow(p.drag, dt * 60);
                p.vy *= Math.pow(p.drag, dt * 60);
            }

            for (i = s.tracers.length - 1; i >= 0; i--) {
                s.tracers[i].life -= dt;
                if (s.tracers[i].life <= 0) s.tracers.splice(i, 1);
            }

            for (i = s.rings.length - 1; i >= 0; i--) {
                var ring = s.rings[i];
                ring.life -= dt;
                if (ring.life <= 0) { s.rings.splice(i, 1); continue; }
                var k = 1 - ring.life / ring.maxLife;
                ring.r = 4 + (ring.maxR - 4) * m.easeOutCubic(k);
            }

            for (i = s.floaters.length - 1; i >= 0; i--) {
                var f = s.floaters[i];
                f.life -= dt;
                if (f.life <= 0) { s.floaters.splice(i, 1); continue; }
                f.y -= 46 * dt;
            }

            for (i = s.casings.length - 1; i >= 0; i--) {
                var c = s.casings[i];
                c.life -= dt;
                if (c.life <= 0) { s.casings.splice(i, 1); continue; }
                c.x += c.vx * dt;
                c.y += c.vy * dt;
                c.vy += 900 * dt;
                c.rot += c.vr * dt;
                if (c.y > view.h + 40) s.casings.splice(i, 1);
            }
        },

        // --------------------------------------------------------------
        // Update
        // --------------------------------------------------------------

        effectiveCamera: function () {
            var c = this.camera;
            var reduced = SD.prefersReducedMotion();
            c.eff.x = c.x;
            c.eff.y = c.y;
            c.eff.z = c.z;
            c.eff.yaw = c.yaw + (reduced ? 0 : c.recoilYaw.value);
            c.eff.pitch = m.clamp(c.pitch + (reduced ? 0 : c.recoilPitch.value), -0.65, 0.65);
            return c.eff;
        },

        update: function (dt) {
            var s = this.state;
            s.time += dt;
            SD.Net.update(dt);
            var net = SD.Net.run;

            // A room run keeps going while one player has the pause menu open.
            if ((s.phase === 'paused' && !net) || s.phase === 'results') {
                this.updateEffects(dt * 0.2);
                return;
            }

            if (s.phase === 'idle' || s.phase === 'lobby') {
                this.camera.yaw = Math.sin(s.time * 0.11) * 0.055;
                this.camera.pitch = 0.02 + Math.sin(s.time * 0.16) * 0.012;
                this.camera.recoilPitch.set(0);
                this.camera.recoilYaw.set(0);
                this.camera.shake = 0;
                this.camera.shakeX = 0;
                this.camera.shakeY = 0;
                this.updateTargets(dt);
                this.weapons.update(dt, this);
                this.updateEffects(dt);
                this.aim.x = view.cx;
                this.aim.y = view.cy;
                return;
            }

            // Playing.
            var tick = SD.Net.tickNow();
            if (net) {
                s.missionTime = Math.max(0, (tick - net.start) / 30);
                s.timeLeft = Math.max(0, (net.end - tick) / 30);
            } else {
                s.missionTime += dt;
                s.timeLeft -= dt;
                if (s.timeLeft <= 0) {
                    s.timeLeft = 0;
                    this.end();
                    return;
                }
            }

            if (SD.Net.watching()) {
                this.updateEffects(dt);
                return;
            }

            var wave = Math.min(4, Math.floor(s.missionTime / 15) + 1);
            if (!this.land && !this.quest && wave !== s.wave) {
                s.wave = wave;
                s.waveName = WAVES[wave - 1].name;
                SD.Audio.waveStart(wave);
                if (this.ui) this.ui.banner(wave, s.waveName, WAVES[wave - 1].sub);
            }

            // Combo decay.
            if (net) {
                s.comboFrac = m.clamp((this.comboUntil - tick) / (COMBO_WINDOW * 30), 0, 1);
                if (s.comboFrac <= 0) s.comboMult = 1;
            } else {
                if (this.comboTimer > 0) {
                    this.comboTimer -= dt;
                    if (this.comboTimer <= 0) {
                        s.combo = 0;
                        s.comboMult = 1;
                    }
                }
                s.comboFrac = m.clamp(this.comboTimer / COMBO_WINDOW, 0, 1);
            }

            var keys = this.heldKeys;
            if (!this.locked) {
                this.camera.yaw += (Number(keys.has('ArrowRight')) - Number(keys.has('ArrowLeft'))) * 1.8 * dt;
                this.camera.pitch = m.clamp(this.camera.pitch +
                    (Number(keys.has('ArrowUp')) - Number(keys.has('ArrowDown'))) * 1.35 * dt, -0.65, 0.65);
            }
            this.moving = net ? SD.Net.moving : SD.Range.move(this.camera, keys, dt);
            this.updatePickup();
            this.weapons.update(dt, this);
            s.reloadProgress = this.weapons.reloadProgress();
            s.scoped = this.weapons.scoped();

            // Camera recoil recovery and shake decay.
            this.camera.recoilPitch.update(dt);
            this.camera.recoilYaw.update(dt);
            this.camera.shake *= Math.exp(-9 * dt);
            if (this.camera.shake < 0.05) this.camera.shake = 0;
            if (SD.prefersReducedMotion()) {
                this.camera.shakeX = 0;
                this.camera.shakeY = 0;
            } else {
                this.camera.shakeX = m.rand(-1, 1) * this.camera.shake;
                this.camera.shakeY = m.rand(-1, 1) * this.camera.shake;
            }

            // Scoped FOV, eased.
            var def = this.weapons.def();
            var targetFov = 68 / m.lerp(1, def.zoom, this.weapons.ads);
            var currentFov = view.fov;
            if (Math.abs(targetFov - currentFov) > 0.01) {
                SD.setFov(m.damp(currentFov, targetFov, 10, dt), this.locked ? undefined : this.aim);
            }

            // Aim is screen centre under pointer lock; mouse position otherwise.
            if (this.locked) {
                this.aim.x = view.cx;
                this.aim.y = view.cy;
            }

            this.updateTargets(dt);

            // Spawn pacing.
            var wdef = WAVES[s.wave - 1];
            this.spawnTimer -= dt;
            if (net) {
                // The server spawns room targets.
            } else if (this.spawnTimer <= 0 && s.targets.length < wdef.max) {
                this.spawnTarget();
                this.spawnTimer = wdef.spawn * m.rand(0.75, 1.25);
            } else if (this.spawnTimer <= 0) {
                this.spawnTimer = 0.25;
            }

            var w = this.weapons;
            if ((w.burst > 0 || (this.firing && (w.def().mode === 'AUTO' || w.def().mode === 'HEAT'))) && w.canFire()) {
                this.fire();
            }

            // Target under the reticle, for reticle feedback.
            var cam = this.effectiveCamera();
            for (var t of s.targets) this.projectTarget(t, cam);
            var locked = this.findTargetAt(this.aim.x, this.aim.y, cam);
            s.lockedTarget = locked ? locked.target : null;

            this.updateEffects(dt);
        },

        // --------------------------------------------------------------
        // Input
        // --------------------------------------------------------------

        updatePickup: function () {
            var quest = this.quest;
            var station = this.land ? (SD.Net.body.fall === 0 && this.land.nearest(this.camera, this.weapons.slots)) :
                quest ? quest.nearest(SD.Net.pred, this.weapons.slots, SD.Net.body) : SD.Range.nearest(this.camera, this.weapons.slots);
            this.relay = quest ? quest.relayNear(SD.Net.pred) : -1;
            this.vault = !!quest && SD.Net.pred.air === 0 && quest.vaultable(SD.Net.pred);
            var w = this.weapons;
            var slot = station ? this.kit.indexOf(station.id) : -1;
            if (station && slot < 0) {
                slot = w.slots.indexOf(w.pending || w.current);
                if (slot <= 0) slot = w.slots[1] || !w.slots[2] ? 1 : 2;
            }
            var armed = this.pendingPickup;
            if (armed && (!station || armed.station !== station || armed.slot !== slot)) this.pendingPickup = null;
            this.pickup = station ? { station: station, slot: slot } : null;
        },

        collectPickup: function () {
            this.updatePickup();
            var pickup = this.pickup;
            if (!pickup) return;
            var id = pickup.station.id;
            var w = this.weapons;
            if (!this.pendingPickup && (this.kit[pickup.slot] !== id || w.slots[pickup.slot])) {
                this.pendingPickup = pickup;
                return;
            }
            var active = w.current;
            w.assign(pickup.slot, id);
            SD.Net.pickup(id, pickup.slot);
            if (active !== w.current) this.firing = false;
            SD.Audio.switchWeapon();
            if (this.ui) this.ui.announce(SD.WEAPON_DEFS[id].name + ' added to slot ' + (pickup.slot + 1), 'bullseye', 1150);
            this.pendingPickup = null;
            this.updatePickup();
        },

        onMouseMove: function (e) {
            var s = this.state;
            if (s.phase !== 'playing' || SD.Net.watching()) return;
            if (this.locked) {
                var ads = this.weapons.ads;
                var sens = SENSITIVITY * (1 - ads * 0.45);
                this.camera.yaw += e.movementX * sens;
                this.camera.pitch = m.clamp(this.camera.pitch - e.movementY * sens, -0.65, 0.65);
                this.weapons.noteLook(e.movementX, e.movementY);
            } else {
                var rect = this.canvas.getBoundingClientRect();
                this.aim.x = m.clamp(e.clientX - rect.left, 0, view.w);
                this.aim.y = m.clamp(e.clientY - rect.top, 0, view.h);
                SD.setProjection(this.aim);
            }
        },

        onMouseDown: function (e) {
            if (this.state.phase !== 'playing' || SD.Net.watching()) return;
            if (e.target !== this.canvas && e.target !== document.body) return;
            // Guests enter a room run without a click, so the first click locks the pointer.
            if (!this.locked && SD.Net.run) this.requestLock();
            if (!this.locked) this.onMouseMove(e);
            if (e.button === 2) {
                this.weapons.setADS(true);
                return;
            }
            if (e.button !== 0 || this.firing) return;
            this.firing = true;
            var w = this.weapons;
            if (w.def().mode === 'CHARGE' && w.canFire()) {
                w.charge = 0;
                SD.Audio.charge();
            } else if (w.def().mode !== 'BURST' || w.burst === 0) {
                if (w.def().mode === 'BURST' && w.canFire()) w.burst = 3;
                this.fire();
            }
        },

        onMouseUp: function (e) {
            if (e.button === 2) this.weapons.setADS(false);
            if (e.button === 0) {
                this.firing = false;
                if (this.weapons.charge !== null) {
                    var power = this.weapons.charge;
                    this.fire(power);
                    this.weapons.charge = null;
                }
            }
        },

        onWheel: function (deltaY) {
            if (this.state.phase !== 'playing') return;
            if (deltaY && this.weapons.next(deltaY > 0 ? 1 : -1)) this.switched();
        },

        selectWeapon: function (id) {
            if (SD.Net.watching()) return;
            if (this.state.phase !== 'playing') return;
            if (this.weapons.requestSwitch(id)) this.switched();
        },

        switched: function () {
            this.firing = false;
        },

        onKeyDown: function (code, e) {
            var s = this.state;
            if (code === 'Escape') {
                if (s.phase === 'playing') {
                    this.pause();
                } else if (s.phase === 'paused') {
                    // Escape also releases pointer lock; ignore that same keypress.
                    if (performance.now() - (this.lastUnlock || 0) > 350) this.resume();
                }
                return;
            }
            if (s.phase === 'playing') {
                if (SD.Net.watching()) return;
                var w = this.weapons;
                if (MOVEMENT_KEYS.includes(code) || (code === 'Space' && (this.land || this.quest))) {
                    e.preventDefault();
                    this.heldKeys.add(code);
                } else if (/^Digit[1-3]$/.test(code)) this.selectWeapon(w.slots[Number(code.slice(-1)) - 1]);
                else if (code === 'KeyQ') this.onWheel(-1);
                else if (code === 'KeyE') this.onWheel(1);
                else if (code === 'KeyX') this.selectWeapon(w.pending ? w.current : w.previous);
                else if (code === 'KeyF' && this.relay >= 0) SD.Net.interact(); // a relay in reach outranks a pickup
                else if (code === 'KeyF') this.collectPickup();
                else if (code === 'KeyR') this.weapons.startReload();
            }
            if ((code === 'Enter' || code === 'Space') && (s.phase === 'idle' || s.phase === 'results')) {
                if (e.target instanceof HTMLElement && e.target.closest('button, select, input')) return;
                if (SD.Net.connecting) return; // joining a room: no solo run while a seat is pending
                if (e) e.preventDefault();
                if (s.phase === 'results') this.restart();
                else this.start();
            }
        },

        onPointerLockChange: function () {
            this.locked = document.pointerLockElement === this.canvas;
            if (this.locked) {
                this.aim.x = view.cx;
                this.aim.y = view.cy;
                SD.setProjection();
            } else {
                this.lastUnlock = performance.now();
                if (this.state.phase === 'playing') this.pause();
            }
        },

        onWeaponChanged: function () {
            this.firing = false;
            // Rooms learn only the settled gun, so fast scrolling through slots sends one message.
            SD.Net.switchTo(this.weapons.slots.indexOf(this.weapons.current));
            SD.Audio.uiClick();
        },

        onReloaded: function () {
            if (this.ui) this.ui.setStatus('RANGE ONLINE', 'normal');
        },

        // --------------------------------------------------------------
        // Rooms (server-confirmed events from SD.Net)
        // --------------------------------------------------------------

        showLobby: function () {
            this.resetRun();
            this.land = this.quest = null;
            this.state.phase = 'lobby';
            this.seedAmbient();
            if (document.pointerLockElement === this.canvas) document.exitPointerLock();
            if (this.ui) {
                this.ui.setPhase('lobby');
                this.ui.renderLobby(SD.Net);
            }
        },

        leaveRoom: function (message) {
            SD.Net.leave();
            if (document.pointerLockElement === this.canvas) document.exitPointerLock();
            this.returnToTitle();
            if (this.ui) this.ui.lobbyStatus(message || '', message ? 'bad' : '');
        },

        startRun: function (msg) {
            this.netResults = null;
            this.start();
            for (var t of msg.targets || []) this.addNetTarget(t);
            this.applyStats(msg.st);
            this.onLoadout(SD.Net.loadouts[SD.Net.seat], true);
            for (var id in msg.you.mags) if (id in this.weapons.mags) this.weapons.mags[id] = msg.you.mags[id];
            this.camera.x = msg.you.x;
            if (this.land || this.quest) {
                this.camera.y = msg.you.y;
                this.camera.pitch = msg.you.pitch;
            }
            this.camera.z = msg.you.z;
            this.camera.yaw = msg.you.yaw;
        },

        addNetTarget: function (t) {
            var type = ['drone', 'heavy', 'bullseye', 'gold'][t.k];
            var def = TARGET_DEFS[type];
            if (!def || this.state.targets.some(function (o) { return o.id === t.id; })) return;
            this.state.targets.push({
                id: t.id, type: type, net: t, x: t.x, y: t.y, baseY: t.y, z: t.z, radius: def.radius,
                hp: t.hp, maxHp: def.hp, phase: t.ph, bobAmp: t.b, vx: t.vx, vz: t.vz, tilt: 0, age: 0,
                life: t.l / 30, spawn: 0, hitFlash: 0, dead: false, _sx: 0, _sy: 0, _sr: 0, _vis: false, _camZ: 0
            });
        },

        applyStats: function (st) {
            var s = this.state;
            s.score = st.score;
            s.comboMult = st.combo;
            s.shots = st.shots;
            s.hits = st.hits;
            s.kills = st.kills;
            s.bullseyes = st.bull;
            s.bestCombo = st.best;
            s.accuracy = st.acc;
            this.comboUntil = st.cu;
        },

        onShot: function (msg, mine) {
            var s = this.state;
            var cam = this.effectiveCamera();
            var find = function (id) { return s.targets.find(function (t) { return t.id === id; }); };
            if (!mine) {
                var o = msg.o, d = msg.d;
                var from = SD.project(o[0], o[1] - 45, o[2], cam);
                var to = SD.project(o[0] + d[0] * 2400, o[1] + d[1] * 2400, o[2] + d[2] * 2400, cam);
                if (from.visible && to.visible) this.addTracer(from.x, from.y, to.x, to.y, SD.WEAPON_DEFS[msg.w].tracerColor, 1.4, 0.06);
            }
            var bestZone = 0;
            for (var h of msg.hits) {
                var t = find(h[0]);
                if (!t) continue;
                this.projectTarget(t, cam);
                t.hp = h[2];
                t.hitFlash = 1;
                bestZone = Math.max(bestZone, h[1]);
                this.spark(t._sx, t._sy, TARGET_DEFS[t.type].color, h[1] === 2 ? 12 : 7, 260);
            }
            for (var k of msg.kills) {
                var dead = find(k[0]);
                if (!dead) continue;
                s.targets.splice(s.targets.indexOf(dead), 1);
                dead.dead = true;
                this.killEffects(dead, k[2], k[1], SD.WEAPON_DEFS[msg.w].name, mine);
            }
            for (var seat of msg.eliminated || []) {
                var name = SD.Soldier.SEATS[seat].callsign;
                if (this.ui) this.ui.announce(seat === SD.Net.seat ? 'Eliminated · Spectating' : name + ' eliminated', 'kill', 1500);
            }
            if (!mine) return;
            this.applyStats(msg.st);
            if (msg.hits.length || msg.hitPlayer || msg.hitBoss) {
                SD.Audio.hit(bestZone === 2 ? 'bullseye' : 'body');
                if (this.ui) this.ui.hitmarker(bestZone === 2 ? 'bullseye' : 'body');
            } else {
                SD.Audio.impact();
            }
            if (msg.kills.length) SD.Audio.hit('kill');
        },

        /** Shared quest progress from the server: relay activations and the clearing checkpoint. */
        /** Announces each relay and the checkpoint once per run, even after a newer snapshot showed them. */
        onQuest: function (msg) {
            var q = this.quest, bit = msg.relay === undefined ? 0 : 1 << msg.relay;
            var fresh = bit & ~q.announced;
            q.announced |= bit;
            if (msg.saved) {
                if (q.saved) return;
                q.saved = true;
                SD.Audio.quest('checkpoint');
                if (this.ui) this.ui.announce('CHECKPOINT REACHED — CLEARING OPEN', 'bullseye', 2600);
            } else if (fresh) {
                SD.Audio.quest('relay');
                if (this.ui) this.ui.announce('RELAY ' + SD.Quest.RELAYS[msg.relay].name + ' ONLINE · ' +
                    this.quest.relays.filter(Boolean).length + '/2', 'bullseye', 1600);
            }
        },

        onRecover: function () {
            SD.Audio.quest('recover');
            if (this.ui) this.ui.announce('RETURNED TO LAST FOOTHOLD', 'warn', 1500);
        },

        onStruck: function (hp) {
            if (this.ui) this.ui.announce(hp > 0 ? 'STRUCK · ' + hp + ' HP' : 'DOWN · SPECTATING', 'warn', 1200);
        },

        /** Server loadout. Slots always follow it; the held gun only on corrections and rejoins. */
        onLoadout: function (l, force) {
            var w = this.weapons;
            if (!l) return;
            for (var i = 0; i < w.slots.length; i++) w.slots[i] = l.slots[i] || (i ? null : 'handgun');
            if ((force || l.fix) && l.cur !== w.current && w.slots.includes(l.cur)) {
                w.pending = null;
                w.switching = false;
                w.equip(l.cur);
            }
        },

        onResults: function (msg) {
            var s = this.state;
            var row = msg.players.find(function (p) { return p.seat === SD.Net.seat; });
            if (row) {
                s.score = row.score;
                s.accuracy = row.accuracy;
                s.kills = row.kills;
                s.bullseyes = row.bullseyes;
                s.bestCombo = row.bestCombo;
            }
            this.netResults = msg;
            if (s.phase === 'results' && this.ui) this.ui.showResults(s);
            else this.end();
        },

        // --------------------------------------------------------------
        // Rendering
        // --------------------------------------------------------------

        render: function () {
            var ctx = this.ctx;
            var s = this.state;
            var cam = this.effectiveCamera();

            ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
            ctx.clearRect(0, 0, view.w, view.h);

            ctx.save();
            if (!SD.prefersReducedMotion()) ctx.translate(this.camera.shakeX, this.camera.shakeY);

            var watching = SD.Net.watching();
            var occluders = [];
            if (this.land) {
                var soldiers = SD.Net.soldiers().filter(s => !SD.Net.spectator || s.seat !== SD.Net.spectator.seat);
                this.land.draw(ctx, view, cam, soldiers, this.weapons.slots, this.kit, SD.Net.zone, s.time);
            } else if (this.quest) {
                var squad = SD.Net.soldiers().filter(s => !SD.Net.spectator || s.seat !== SD.Net.spectator.seat);
                this.quest.draw(ctx, view, cam, squad, this.weapons.slots, this.kit, s.time);
            } else {
                SD.Env.draw(ctx, view, cam, s.time);
                occluders = SD.Range.projectCover(cam);
                this.drawRange(ctx, cam, occluders);
            }
            this.drawOffscreenMarkers(ctx);
            this.drawTracers(ctx);
            this.drawParticles(ctx);
            this.drawRings(ctx);
            this.drawFloaters(ctx);
            this.drawCasings(ctx);
            ctx.restore();

            if (watching) return;
            this.weapons.draw(ctx, view, this.aim);
            if (s.phase === 'playing' || s.phase === 'paused') {
                this.weapons.drawScope(ctx, view, this.aim);
            }

            if (s.phase === 'playing' || s.phase === 'paused') {
                this.weapons.drawCrosshair(ctx, view, this.aim, this.weapons.bloom, !!s.lockedTarget, s.time);
                if (s.lockedTarget && s.lockedTarget._vis) {
                    ctx.save();
                    SD.Range.clipCover(ctx, occluders, s.lockedTarget._camZ);
                    this.drawLockRing(ctx, s.lockedTarget);
                    ctx.restore();
                }
            }
        },

        drawRange: function (ctx, cam, occluders) {
            var objects = [];
            for (var target of this.state.targets) {
                this.projectTarget(target, cam);
                if (!target._vis) continue;
                var margin = target._sr * 2;
                if (target._sx < -margin || target._sx > view.w + margin ||
                    target._sy < -margin || target._sy > view.h + margin) continue;
                SD.Targets.drawShadow(ctx, view, cam, target);
                objects.push({ depth: target._camZ, target: target, station: null });
            }
            for (var station of SD.Range.stations) {
                SD.Range.drawPad(ctx, cam, station, this.weapons.slots);
                var stationDepth = SD.toCamera(station.x, SD.Range.floor + 112, station.z, cam).z;
                if (stationDepth > view.near) objects.push({ depth: stationDepth, target: null, station: station });
            }
            if (SD.Net.active()) {
                for (var soldier of SD.Net.soldiers()) {
                    var soldierDepth = SD.toCamera(soldier.x, SD.Range.floor + 140, soldier.z, cam).z;
                    if (soldierDepth > view.near) objects.push({ depth: soldierDepth, soldier: soldier });
                }
            }
            for (var occluder of occluders) SD.Range.drawCover(ctx, cam, occluder.box);
            objects.sort(function (a, b) { return b.depth - a.depth; });
            for (var object of objects) {
                ctx.save();
                SD.Range.clipCover(ctx, occluders, object.depth);
                if (object.target) SD.Targets.draw(ctx, view, cam, object.target, this.state.time);
                else if (object.soldier) SD.Soldier.draw(ctx, cam, object.soldier, this.state.time);
                else SD.Range.drawStation(ctx, cam, object.station, this.weapons.slots, this.kit);
                ctx.restore();
            }
        },

        drawLockRing: function (ctx, t) {
            var r = Math.max(10, t._sr + 10);
            var pulse = 0.35 + Math.sin(this.state.time * 8) * 0.12;
            ctx.save();
            ctx.translate(t._sx, t._sy);
            ctx.rotate(this.state.time * 0.5);
            ctx.strokeStyle = 'rgba(255,200,87,' + pulse + ')';
            ctx.lineWidth = 1.4;
            ctx.setLineDash([6, 8]);
            ctx.beginPath();
            ctx.arc(0, 0, r, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
        },

        drawOffscreenMarkers: function (ctx) {
            if (this.state.phase !== 'playing') return;
            var list = this.state.targets;
            for (var i = 0; i < list.length; i++) {
                var t = list[i];
                if (t._vis && t._sx > 0 && t._sx < view.w && t._sy > 0 && t._sy < view.h) continue;
                if (!t._vis) continue;
                var sx = t._sx, sy = t._sy;
                var margin = 34;
                var cx = m.clamp(sx, margin, view.w - margin);
                var cy = m.clamp(sy, margin, view.h - margin);
                if (cx === sx && cy === sy) continue;
                var ang = Math.atan2(sy - view.cy, sx - view.cx);
                ctx.save();
                ctx.translate(cx, cy);
                ctx.rotate(ang);
                ctx.globalAlpha = 0.5;
                ctx.fillStyle = TARGET_DEFS[t.type].color;
                ctx.beginPath();
                ctx.moveTo(9, 0);
                ctx.lineTo(-5, -6);
                ctx.lineTo(-5, 6);
                ctx.closePath();
                ctx.fill();
                ctx.restore();
            }
        },

        drawTracers: function (ctx) {
            var list = this.state.tracers;
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            for (var i = 0; i < list.length; i++) {
                var t = list[i];
                var a = m.clamp(t.life / t.maxLife, 0, 1);
                ctx.globalAlpha = a * 0.85;
                ctx.strokeStyle = t.color;
                ctx.lineWidth = t.width * 2.4;
                ctx.lineCap = 'round';
                ctx.beginPath();
                ctx.moveTo(t.x1, t.y1);
                ctx.lineTo(t.x2, t.y2);
                ctx.stroke();
                ctx.globalAlpha = a;
                ctx.strokeStyle = 'rgba(255,255,255,0.9)';
                ctx.lineWidth = Math.max(0.7, t.width * 0.7);
                ctx.beginPath();
                ctx.moveTo(t.x1, t.y1);
                ctx.lineTo(t.x2, t.y2);
                ctx.stroke();
                ctx.fillStyle = t.color;
                ctx.globalAlpha = a * 0.9;
                ctx.beginPath();
                ctx.arc(t.x2, t.y2, t.width * 1.4, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.restore();
        },

        drawParticles: function (ctx) {
            var list = this.state.particles;
            ctx.save();
            for (var i = 0; i < list.length; i++) {
                var p = list[i];
                var a = m.clamp(p.life / p.maxLife, 0, 1);
                if (p.kind === 'smoke') {
                    ctx.globalCompositeOperation = 'source-over';
                    ctx.globalAlpha = a * 0.35;
                    ctx.fillStyle = p.color;
                    ctx.beginPath();
                    ctx.arc(p.x, p.y, p.size * (1.4 - a * 0.4), 0, Math.PI * 2);
                    ctx.fill();
                } else {
                    ctx.globalCompositeOperation = 'lighter';
                    ctx.globalAlpha = a;
                    ctx.fillStyle = p.color;
                    ctx.beginPath();
                    ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
            ctx.restore();
        },

        drawRings: function (ctx) {
            var list = this.state.rings;
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            for (var i = 0; i < list.length; i++) {
                var r = list[i];
                var a = m.clamp(r.life / r.maxLife, 0, 1);
                ctx.globalAlpha = a * 0.75;
                ctx.strokeStyle = r.color;
                ctx.lineWidth = r.width * a + 0.5;
                ctx.beginPath();
                ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.restore();
        },

        drawFloaters: function (ctx) {
            var list = this.state.floaters;
            ctx.save();
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            for (var i = 0; i < list.length; i++) {
                var f = list[i];
                var a = m.clamp(f.life / f.maxLife, 0, 1);
                var scale = 0.8 + m.easeOutCubic(1 - a) * 0.25;
                ctx.globalAlpha = a;
                ctx.font = '700 ' + Math.round(f.size * scale) + 'px ui-monospace, SFMono-Regular, Menlo, monospace';
                ctx.fillStyle = f.color;
                ctx.shadowColor = 'rgba(0,0,0,0.8)';
                ctx.shadowBlur = 4;
                ctx.fillText(f.text, f.x, f.y);
            }
            ctx.restore();
        },

        drawCasings: function (ctx) {
            var list = this.state.casings;
            ctx.save();
            for (var i = 0; i < list.length; i++) {
                var c = list[i];
                var a = m.clamp(c.life / c.maxLife, 0, 1);
                ctx.save();
                ctx.translate(c.x, c.y);
                ctx.rotate(c.rot);
                ctx.globalAlpha = a;
                ctx.fillStyle = '#c9a24a';
                ctx.fillRect(-c.size, -c.size * 0.45, c.size * 2, c.size * 0.9);
                ctx.fillStyle = 'rgba(255,240,190,0.9)';
                ctx.fillRect(-c.size, -c.size * 0.45, c.size * 2, c.size * 0.28);
                ctx.restore();
            }
            ctx.restore();
        },

        /** Recent frame rate and p95 per-frame work (update + render) in ms. */
        frameStats: function () {
            var work = [], interval = 0;
            for (var f of this.frames) {
                if (!f) continue;
                work.push(f[0]);
                interval += f[1];
            }
            var n = work.length;
            work.sort(function (a, b) { return a - b; });
            return { fps: n ? Math.round(1000 * n / interval) : 0, workP95: n ? +work[Math.floor(n * 0.95)].toFixed(2) : 0,
                intervalMs: n ? +(interval / n).toFixed(2) : 0 };
        },

        // --------------------------------------------------------------
        // Frame loop
        // --------------------------------------------------------------

        loop: function (now) {
            var dt = Math.min(0.05, (now - this.lastFrame) / 1000);
            if (dt < 0) dt = 0;
            this.lastFrame = now;
            var began = performance.now();
            SD.Audio.update(dt);
            this.update(dt);
            this.render();
            if (this.ui) this.ui.update(this);
            // Frame work time and interval, for the room results line and the playtest.
            this.frames[this.frameIndex++ % this.frames.length] = [performance.now() - began, dt * 1000];
            requestAnimationFrame(this.loop);
        }
    };

    SD.Game = Game;
})(window.SD);
