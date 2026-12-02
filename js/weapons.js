/**
 * Space Defender — weapons, ammunition state and first-person viewmodels.
 *
 * The simulation is hitscan and camera-relative: the aim point is the screen
 * point supplied by the game (screen centre under pointer lock), spread is a
 * cone converted to pixels at the projection plane, and the game resolves
 * collisions against projected targets.
 */
window.SD = window.SD || {};
(function (SD) {
    'use strict';

    var m = SD.math;

    var DEFS = {
        handgun: {
            id: 'handgun',
            name: 'VECTOR-9',
            mode: 'SEMI',
            role: 'Quick-tap sidearm',
            silhouette: 'M8 12h30l6 5h12v7H32l-3 10h-9l3-10H8z',
            mag: 12,
            rpm: 340,
            damage: 34,
            pellets: 1,
            spread: 0.006,
            adsSpread: 0.0022,
            recoilPitch: 0.0105,
            recoilYaw: 0.0032,
            shake: 2.2,
            kick: 0.55,
            reload: 1.05,
            switchTime: 0.26,
            scoreMult: 1,
            zoom: 1.07,
            bloom: 0.32,
            tracerColor: '#ffd98a',
            tracerWidth: 2,
            falloff: null
        },
        shotgun: {
            id: 'shotgun',
            name: 'BREACHER-12',
            mode: 'PUMP',
            role: 'Close-range spread',
            silhouette: 'M4 15h54v9H35l-4 10h-8l2-10H4zM13 24h23v4H13z',
            mag: 6,
            rpm: 72,
            damage: 19,
            pellets: 8,
            spread: 0.052,
            adsSpread: 0.034,
            recoilPitch: 0.040,
            recoilYaw: 0.012,
            shake: 6.5,
            kick: 1.05,
            reload: 2.35,
            switchTime: 0.38,
            scoreMult: 1.15,
            zoom: 1.0,
            bloom: 1.5,
            tracerColor: '#ffb35c',
            tracerWidth: 2,
            falloff: { start: 350, end: 1700, min: 0.35 }
        },
        sniper: {
            id: 'sniper',
            name: 'LONGSHOT-X',
            mode: 'BOLT',
            role: 'Scoped precision',
            silhouette: 'M1 18h62v5H34l-4 11h-8l3-11H1zM25 10h22v7H25z',
            mag: 5,
            rpm: 46,
            damage: 260,
            pellets: 1,
            spread: 0.0012,
            adsSpread: 0.00035,
            recoilPitch: 0.048,
            recoilYaw: 0.009,
            shake: 5.5,
            kick: 1.25,
            reload: 2.1,
            switchTime: 0.42,
            scoreMult: 1.4,
            zoom: 1.95,
            bloom: 0.85,
            tracerColor: '#9fe8ff',
            tracerWidth: 3.5,
            falloff: null
        },
        ternburst: {
            id: 'ternburst', name: 'Ternburst', mode: 'BURST', role: 'Three-shot burst',
            silhouette: 'M4 16h16v-6h32v5h8v9H40v5h-7v6h-9l2-11H4z',
            mag: 18, rpm: 920, damage: 28, pellets: 1, spread: 0.013, adsSpread: 0.005,
            recoilPitch: 0.012, recoilYaw: 0.004, shake: 2, kick: 0.63, reload: 1.45,
            switchTime: 0.31, scoreMult: 1.08, zoom: 1.21, bloom: 0.27,
            tracerColor: '#a6f78b', tracerWidth: 2,
            falloff: { start: 750, end: 1900, min: 0.66 }
        },
        kilnwheel: {
            id: 'kilnwheel', name: 'Kilnwheel', mode: 'HEAT', role: 'Sustained repeater',
            silhouette: 'M2 11h31l8 6h18v9H40l-5 9H21l-7-9H2z',
            mag: 45, rpm: 580, damage: 23, pellets: 1, spread: 0.021, adsSpread: 0.013,
            recoilPitch: 0.009, recoilYaw: 0.006, shake: 2.6, kick: 0.72, reload: 2.45,
            switchTime: 0.42, scoreMult: 1.04, zoom: 1.08, bloom: 0.2,
            tracerColor: '#ff9860', tracerWidth: 2.6,
            falloff: { start: 780, end: 2200, min: 0.65 }
        },
        slipfin: {
            id: 'slipfin', name: 'Slipfin', mode: 'AUTO', role: 'Mobile close-range SMG',
            silhouette: 'M9 12l18 3 13-7-4 8h17l5 7H34l-5 11h-7l2-11H9l-5-8z',
            mag: 28, rpm: 1040, damage: 18, pellets: 1, spread: 0.032, adsSpread: 0.021,
            recoilPitch: 0.005, recoilYaw: 0.006, shake: 1.35, kick: 0.39, reload: 1.2,
            switchTime: 0.23, scoreMult: 1, zoom: 1.1, bloom: 0.3,
            tracerColor: '#74eaff', tracerWidth: 1.6,
            falloff: { start: 360, end: 1300, min: 0.32 }
        },
        parallax: {
            id: 'parallax', name: 'Parallax Fork', mode: 'CHARGE', role: 'Release-to-fire marksman',
            silhouette: 'M2 9h25l11 8h23v7H38l-8 10h-8l3-10h-9L2 18h20L2 13z',
            mag: 7, rpm: 105, damage: 180, pellets: 1, spread: 0.012, adsSpread: 0.006,
            recoilPitch: 0.026, recoilYaw: 0.004, shake: 4, kick: 1.01, reload: 1.8,
            switchTime: 0.36, scoreMult: 1.24, zoom: 1.34, bloom: 0.42,
            tracerColor: '#e9b0ff', tracerWidth: 3
        }
    };

    var ORDER = Object.keys(DEFS);

    function WeaponSystem() {
        this.time = 0;
        this.current = 'handgun';
        this.pending = null;
        this.switching = false;
        this.switchT = 0;
        this.switchDur = 0.3;
        this.switched = false;
        this.slots = ['handgun', null, null];
        this.mags = {};
        this.cooldowns = {};
        this.reloading = false;
        this.reloadT = 0;
        this.reloadDur = 1;
        this.reloadStepA = false;
        this.reloadStepB = false;
        this.autoReload = 0;
        this.ads = 0;
        this.adsHeld = false;
        this.bloom = 0;
        this.slide = 0;
        this.pump = 0;
        this.pumpDur = 0.42;
        this.bolt = 0;
        this.boltDur = 0.5;
        this.muzzle = 0;
        this.shotCount = 0;
        this.kick = new m.Spring(0, 240, 22);
        this.swayX = new m.Spring(0, 110, 15);
        this.swayY = new m.Spring(0, 110, 15);
        this.breath = Math.random() * 10;
        this.lower = 0;
        this.onReloadStart = null;
        this.reset(this.slots);
    }

    WeaponSystem.prototype.def = function () { return DEFS[this.current]; };
    WeaponSystem.prototype.mag = function () { return this.mags[this.current]; };
    WeaponSystem.prototype.reloadProgress = function () {
        return this.reloading ? m.clamp(this.reloadT / this.reloadDur, 0, 1) : 0;
    };
    WeaponSystem.prototype.ammoRatio = function () {
        return this.mag() / this.def().mag;
    };

    WeaponSystem.prototype.reset = function (kit) {
        this.current = 'handgun';
        this.previous = null;
        this.slots = kit.map(function (id, i) { return i ? null : id; });
        this.pending = null;
        this.switching = false;
        this.switchT = 0;
        for (var id of ORDER) {
            this.mags[id] = DEFS[id].mag;
            this.cooldowns[id] = 0;
        }
        this.burst = 0;
        this.charge = null;
        this.heat = 0;
        this.cooling = false;
        this.reloading = false;
        this.reloadT = 0;
        this.reloadStepA = false;
        this.reloadStepB = false;
        this.autoReload = 0;
        this.ads = 0;
        this.adsHeld = false;
        this.bloom = 0;
        this.slide = 0;
        this.pump = 0;
        this.bolt = 0;
        this.muzzle = 0;
        this.kick.set(0);
        this.swayX.set(0);
        this.swayY.set(0);
        this.lower = 0;
    };

    WeaponSystem.prototype.update = function (dt, game) {
        var def = this.def();
        this.time += dt;

        for (var id of ORDER) this.cooldowns[id] = Math.max(0, this.cooldowns[id] - dt);
        if (this.charge !== null) this.charge = Math.min(1, this.charge + dt / 0.95);
        this.heat = Math.max(0, this.heat - dt * (this.cooling ? 0.47 : 0.66));
        if (this.cooling && this.heat <= 0.12) this.cooling = false;
        this.muzzle = Math.max(0, this.muzzle - dt);
        this.slide = m.damp(this.slide, 0, 22, dt);
        this.pump = Math.max(0, this.pump - dt);
        this.bolt = Math.max(0, this.bolt - dt);
        this.bloom = m.damp(this.bloom, 0, 5.5, dt);
        if (this.bloom < 0.002) this.bloom = 0;

        this.kick.target = 0;
        this.kick.update(dt);
        this.swayX.target = 0;
        this.swayY.target = 0;
        this.swayX.update(dt);
        this.swayY.update(dt);

        // Aim-down-sights easing. Scoped weapons settle more slowly.
        var adsSpeed = this.current === 'sniper' ? 9 : 15;
        var adsTarget = (this.adsHeld && !this.switching && !this.reloading) ? 1 : 0;
        this.ads = m.damp(this.ads, adsTarget, adsSpeed, dt);
        if (this.ads < 0.001) this.ads = 0;
        if (this.ads > 0.999) this.ads = 1;

        // Weapon swap: lower, exchange at the midpoint, raise.
        if (this.switching) {
            this.switchT += dt / this.switchDur;
            if (!this.switched && this.switchT >= 0.5) {
                this.equip(this.pending);
                this.pending = null;
                this.switched = true;
                this.reloading = false;
                this.reloadT = 0;
                this.bloom = 0;
                this.ads = 0;
            }
            if (this.switchT >= 1) {
                this.switching = false;
                this.switchT = 0;
                if (game) game.onWeaponChanged();
            }
        }
        this.lower = this.switching ? Math.sin(Math.PI * m.clamp(this.switchT, 0, 1)) : 0;

        // Reload state machine with two mechanical beats.
        if (this.reloading) {
            this.reloadT += dt;
            var p = this.reloadT / this.reloadDur;
            if (!this.reloadStepA && p > 0.3) {
                this.reloadStepA = true;
                SD.Audio.reloadStep(this.current);
            }
            if (!this.reloadStepB && p > 0.66) {
                this.reloadStepB = true;
                SD.Audio.reloadStep(this.current);
            }
            if (this.reloadT >= this.reloadDur) {
                this.reloading = false;
                this.reloadT = 0;
                this.mags[this.current] = def.mag;
                this.autoReload = 0;
                SD.Audio.reloadEnd(this.current);
                if (game) game.onReloaded(this.current);
            }
        }

        // Idle auto-reload after running dry.
        if (!this.reloading && !this.switching && this.mags[this.current] <= 0) {
            this.autoReload += dt;
            if (this.autoReload > 0.4) this.startReload();
        } else if (this.mags[this.current] > 0) {
            this.autoReload = 0;
        }
    };

    WeaponSystem.prototype.ready = function () {
        return this.cooldowns[this.current] <= 0 && !this.reloading && !this.switching &&
            !(this.current === 'kilnwheel' && this.cooling);
    };

    WeaponSystem.prototype.canFire = function () {
        return this.ready() && this.mag() > 0;
    };

    WeaponSystem.prototype.fire = function (power) {
        var def = this.def();
        if (!this.ready()) return null;
        if (this.mags[this.current] <= 0) {
            SD.Audio.dryFire();
            this.startReload();
            return null;
        }

        this.mags[this.current]--;
        this.cooldowns[this.current] = 60 / def.rpm;
        this.bloom = Math.min(3.2, this.bloom + def.bloom);
        this.shotCount++;

        if (this.current === 'ternburst') {
            this.burst--;
            if (this.burst === 0 || this.mag() === 0) {
                this.burst = 0;
                this.cooldowns[this.current] = 0.42;
            }
        }
        if (this.current === 'kilnwheel') {
            this.heat = Math.min(1, this.heat + 0.15);
            if (this.heat === 1) this.cooling = true;
        }

        // Viewmodel animation per action type.
        this.slide = 1;
        if (this.current === 'shotgun') this.pump = this.pumpDur;
        if (this.current === 'sniper') this.bolt = this.boltDur;

        this.muzzle = 0.055;
        this.kick.kick(-def.kick * 34);

        SD.Audio.shot(this.current, { ads: this.ads > 0.5, power: power });
        if (this.mags[this.current] === 0) this.autoReload = 0;
        return def;
    };

    WeaponSystem.prototype.startReload = function () {
        var def = this.def();
        if (this.reloading || this.switching) return false;
        if (this.mags[this.current] >= def.mag) return false;
        this.reloading = true;
        this.cancelTrigger();
        this.reloadT = 0;
        this.reloadDur = def.reload;
        this.reloadStepA = false;
        this.reloadStepB = false;
        this.autoReload = 0;
        SD.Audio.reloadStart(this.current);
        if (this.onReloadStart) this.onReloadStart();
        return true;
    };

    WeaponSystem.prototype.requestSwitch = function (id) {
        if (!id || !this.slots.includes(id) || this.pending === id) return false;
        if (id === this.current) {
            if (!this.pending) return false;
            this.pending = null;
            this.switching = false;
            this.lower = 0;
            return true;
        }
        this.cancelTrigger();
        this.reloading = false;
        this.reloadT = 0;
        this.autoReload = 0;
        if (!this.switching || this.switched) this.switchT = 0;
        this.pending = id;
        this.switching = true;
        this.switched = false;
        this.switchDur = DEFS[id].switchTime;
        SD.Audio.switchWeapon();
        return true;
    };

    WeaponSystem.prototype.equip = function (id) {
        this.previous = this.slots.includes(this.current) ? this.current : this.previous;
        this.current = id;
    };

    WeaponSystem.prototype.assign = function (slot, id) {
        var replaced = this.slots[slot];
        this.slots[slot] = id;
        if (this.current === replaced) {
            this.cancelTrigger();
            this.reloading = this.switching = false;
            this.pending = null;
            this.autoReload = this.ads = this.bloom = this.lower = 0;
            this.equip(id);
        } else if (this.pending === replaced && replaced) {
            this.requestSwitch(id);
        }
    };

    WeaponSystem.prototype.cancelTrigger = function () {
        this.burst = 0;
        this.charge = null;
    };

    WeaponSystem.prototype.next = function (dir) {
        var occupied = this.slots.filter(Boolean);
        var idx = occupied.indexOf(this.pending || this.current);
        var next = occupied[(idx + (dir > 0 ? 1 : occupied.length - 1)) % occupied.length];
        return this.requestSwitch(next);
    };

    WeaponSystem.prototype.setADS = function (held) {
        this.adsHeld = !!held;
    };

    WeaponSystem.prototype.noteLook = function (dx, dy) {
        this.swayX.kick(m.clamp(-dx * 0.55, -22, 22));
        this.swayY.kick(m.clamp(-dy * 0.4, -16, 16));
    };

    WeaponSystem.prototype.effectiveSpread = function (moving, power) {
        var def = this.def();
        var base = m.lerp(def.spread, def.adsSpread, this.ads);
        if (moving && this.current !== 'slipfin') base += 0.004;
        if (power !== undefined) base *= m.lerp(1.35, 0.17, power);
        return base + this.bloom * 0.0035 * (1 - this.ads * 0.55);
    };

    WeaponSystem.prototype.scoped = function () {
        return this.current === 'sniper' && this.ads > 0.62;
    };

    // The near end of each solid is the end nearest the player's hands. The
    // viewmodel projection shares the aim point as the barrel's vanishing point.
    var FORMS = {
        handgun: { length: 2.55, width: 0.74, upper: -0.46, lower: 0.15 },
        shotgun: { length: 5.1, width: 1.18, upper: -0.38, lower: 0.16 },
        sniper: { length: 6.05, width: 0.57, upper: -0.3, lower: 0.02 },
        ternburst: { length: 4.2, width: 1.05, upper: -0.42, lower: 0.15 },
        kilnwheel: { length: 4.35, width: 1.4, upper: -0.37, lower: 0.26 },
        slipfin: { length: 2.85, width: 0.9, upper: -0.36, lower: 0.20 },
        parallax: { length: 5.0, width: 0.68, upper: -0.34, lower: 0.06 }
    };

    WeaponSystem.prototype.getPose = function (view, aim) {
        aim = aim || { x: view.cx, y: view.cy };
        var reduced = SD.prefersReducedMotion();
        var unit = Math.min(view.h / 7.8, view.w / 9.5);
        var lift = this.lower * 3.4 + Math.sin(Math.PI * this.reloadProgress()) * 1.25;
        var fore = m.lerp(view.w * 0.71 - aim.x, 0, this.ads) + (reduced ? 0 : this.swayX.value * 0.75);
        var drop = m.lerp(view.h * 0.97 - aim.y, unit * 0.91, this.ads) + unit * lift +
            (reduced ? 0 : this.swayY.value * 0.65 + Math.sin(this.time * 1.5 + this.breath) * 1.2);
        var kick = Math.min(0.23, Math.max(0, -this.kick.value * 0.009));
        return function (x, y, z) {
            var depth = 1 + z * 0.54 - kick;
            return {
                x: aim.x + (fore + x * unit) / depth,
                y: aim.y + (drop + (y - z * kick * 0.20) * unit) / depth,
                scale: unit / depth
            };
        };
    };

    WeaponSystem.prototype.muzzleScreen = function (view, aim) {
        var form = FORMS[this.current];
        return this.getPose(view, aim)(0, (form.upper + form.lower) * 0.5, form.length);
    };

    WeaponSystem.prototype.ejectScreen = function (view, aim) {
        return this.getPose(view, aim)(0.44, -0.24, 1.15);
    };

    function face(ctx, points, fill, stroke) {
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (var point of points.slice(1)) ctx.lineTo(point.x, point.y);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        if (stroke) {
            ctx.strokeStyle = stroke;
            ctx.lineWidth = 1.1;
            ctx.stroke();
        }
    }

    function solid(ctx, at, left, right, top, bottom, near, far, topColor, sideColor) {
        var nl = at(left, top, near), nr = at(right, top, near);
        var fl = at(left, top, far), fr = at(right, top, far);
        var nlb = at(left, bottom, near), nrb = at(right, bottom, near);
        var edge = '#6a899d';
        if (fl.x < nl.x) face(ctx, [nl, fl, at(left, bottom, far), nlb], sideColor, edge);
        if (fr.x > nr.x) face(ctx, [nr, fr, at(right, bottom, far), nrb], sideColor, edge);
        var topLight = ctx.createLinearGradient(fl.x, fl.y, nr.x, nr.y);
        topLight.addColorStop(0, '#273949');
        topLight.addColorStop(0.55, topColor);
        topLight.addColorStop(1, '#607d90');
        face(ctx, [nl, nr, fr, fl], topLight, edge);
        var rearLight = ctx.createLinearGradient(nl.x, nl.y, nlb.x, nlb.y);
        rearLight.addColorStop(0, '#344e61');
        rearLight.addColorStop(0.25, '#1c2b3a');
        rearLight.addColorStop(1, '#121d29');
        face(ctx, [nl, nr, nrb, nlb], rearLight, edge);
    }

    function drawArm(ctx, at, view, sign) {
        var cuffIn = at(sign * 0.26, 0.54, 0.47);
        var cuffOut = at(sign * 0.86, 0.61, 0.35);
        var shoulder = m.lerp((cuffIn.x + cuffOut.x) / 2, view.w * (sign < 0 ? 0.44 : 0.81), 0.32);
        var sleeveWidth = Math.max(cuffIn.scale * 0.5, view.h * 0.065);
        var sleeve = ctx.createLinearGradient(cuffIn.x, cuffIn.y, shoulder, view.h + 4);
        sleeve.addColorStop(0, sign < 0 ? '#355163' : '#476377');
        sleeve.addColorStop(0.45, '#26394b');
        sleeve.addColorStop(1, '#111d2c');
        face(ctx, [cuffIn, cuffOut, { x: shoulder + sign * sleeveWidth, y: view.h + 6 },
            { x: shoulder - sign * sleeveWidth, y: view.h + 6 }], sleeve, '#546f83');
        var plateIn = at(sign * 0.30, 0.64, 0.43);
        var plateOut = at(sign * 0.78, 0.69, 0.40);
        face(ctx, [plateIn, plateOut, { x: m.lerp(plateOut.x, shoulder + sign * sleeveWidth, 0.48),
            y: m.lerp(plateOut.y, view.h, 0.48) }, { x: m.lerp(plateIn.x, shoulder, 0.44),
            y: m.lerp(plateIn.y, view.h, 0.36) }], '#26394b', '#4b697e');

        var knuckle = sign < 0 ? 1.28 : 0.61;
        face(ctx, [cuffIn, at(sign * 0.08, 0.13, knuckle), at(sign * 0.31, 0.01, knuckle + 0.26),
            at(sign * 0.55, 0.08, knuckle + 0.13), at(sign * 0.78, 0.24, knuckle - 0.21),
            cuffOut], '#233648', '#526d82');
        for (var i = 0; i < 3; i++) {
            var x = 0.19 + i * 0.13;
            face(ctx, [at(sign * x, 0.11, knuckle + 0.20), at(sign * (x + 0.085), 0.13, knuckle + 0.13),
                at(sign * (x + 0.1), 0.26, knuckle - 0.04), at(sign * (x + 0.025), 0.27, knuckle - 0.04)],
                i === 0 ? '#4c6778' : '#3d586b', '#172b3a');
        }
    }

    function disk(ctx, point, radius, color, edge) {
        ctx.beginPath();
        ctx.ellipse(point.x, point.y, radius * point.scale, radius * point.scale * 0.84, 0, 0, m.TAU);
        ctx.fillStyle = color;
        ctx.fill();
        if (edge) {
            ctx.lineWidth = Math.max(1.3, point.scale * 0.043);
            ctx.strokeStyle = edge;
            ctx.stroke();
        }
    }

    function drawFlash(ctx, muzzle, ratio, accent) {
        var radius = (0.23 + ratio * 0.9) * muzzle.scale;
        var glow = ctx.createRadialGradient(muzzle.x, muzzle.y, 0, muzzle.x, muzzle.y, radius);
        glow.addColorStop(0, '#fff8dc');
        glow.addColorStop(0.22, accent);
        glow.addColorStop(1, 'transparent');
        ctx.save();
        ctx.globalAlpha = ratio;
        ctx.fillStyle = glow;
        ctx.fillRect(muzzle.x - radius, muzzle.y - radius, radius * 2, radius * 2);
        ctx.restore();
    }

    WeaponSystem.prototype.draw = function (ctx, view, aim) {
        if (this.scoped()) return;
        var at = this.getPose(view, aim);
        var id = this.current;
        var form = FORMS[id];
        var accent = this.def().tracerColor;
        var width = form.width * 0.5;
        var length = form.length;
        var top = form.upper;
        var bottom = form.lower;
        var receiver = '#40596d';
        var barrel = '#314657';
        var side = '#22313e';
        var action = id === 'shotgun' ? Math.sin(Math.PI * this.pump / this.pumpDur) * 0.65 :
            id === 'sniper' ? Math.sin(Math.PI * this.bolt / this.boltDur) * 0.64 : this.slide * 0.17;

        drawArm(ctx, at, view, -1);
        drawArm(ctx, at, view, 1);

        if (id === 'parallax') {
            var gap = m.lerp(0.65, 0.16, this.charge || 0);
            for (var sign of [-1, 1]) {
                face(ctx, [at(sign * 0.68, top - 0.09, 1.22), at(sign * (gap + 0.10), top, length),
                    at(sign * gap, bottom, length), at(sign * 0.45, bottom, 1.48)], '#432f59', accent);
            }
        } else {
            solid(ctx, at, -width, width, top, bottom, 1.58, length, barrel, side);
        }

        if (id === 'shotgun') {
            solid(ctx, at, -0.67, 0.67, -0.22, 0.42, 1.68 - action, 3.1 - action, '#5a626b', '#2e3943');
            for (var rib = 0; rib < 4; rib++) {
                var z = 1.78 + rib * 0.27 - action;
                face(ctx, [at(-0.65, -0.23, z), at(0.65, -0.23, z),
                    at(0.65, -0.23, z + 0.1), at(-0.65, -0.23, z + 0.1)], '#293742');
            }
        }

        if (id === 'slipfin') {
            for (var fin of [-1, 1]) {
                face(ctx, [at(fin * 0.36, top, 2.52), at(fin * 0.83, top - 0.15, 1.14),
                    at(fin * 0.57, top + 0.13, 0.82), at(fin * 0.34, top + 0.13, 1.54)], '#275064', accent);
            }
        }

        var rear = 0.40 - (id === 'handgun' || id === 'sniper' ? action : 0);
        solid(ctx, at, -width * 0.97, width * 0.97, top - 0.085, 0.32,
            rear, id === 'handgun' ? 2.20 - action : 1.68, receiver, side);
        solid(ctx, at, -0.12, 0.12, top - 0.22, top - 0.07, length - 0.32, length - 0.20, '#78a7bc', '#2b4451');
        solid(ctx, at, -0.25, -0.15, top - 0.20, top - 0.07, rear, rear + 0.12, '#617986', side);
        solid(ctx, at, 0.15, 0.25, top - 0.20, top - 0.07, rear, rear + 0.12, '#617986', side);

        if (id === 'handgun') {
            face(ctx, [at(-0.32, top - 0.088, 0.92 - action), at(0.32, top - 0.088, 0.92 - action),
                at(0.32, top - 0.088, 1.16 - action), at(-0.32, top - 0.088, 1.16 - action)], '#192631');
            for (var rail of [-1, 1]) {
                for (var groove = 0; groove < 4; groove++) {
                    var cut = rear + 0.24 + groove * 0.105;
                    face(ctx, [at(rail * 0.25, top - 0.088, cut), at(rail * 0.36, top - 0.088, cut),
                        at(rail * 0.36, top - 0.088, cut + 0.048), at(rail * 0.25, top - 0.088, cut + 0.048)], '#26394b');
                }
            }
            face(ctx, [at(-0.17, top + 0.09, rear), at(0.17, top + 0.09, rear),
                at(0.17, top + 0.28, rear), at(-0.17, top + 0.28, rear)], '#223744', '#497185');
        } else if (id === 'sniper') {
            solid(ctx, at, -0.28, 0.28, top - 0.17, top, 1.58, 4.9, '#728c9e', side);
            disk(ctx, at(0, -0.83, 1.15), 0.42, '#071620', '#7d9dad');
            disk(ctx, at(0, -0.83, 1.14), 0.27, '#438087', '#102e3a');
        } else if (id === 'ternburst') {
            var cells = this.burst || (this.cooldowns.ternburst > 0 ? 0 : 3);
            for (var i = 0; i < 3; i++) {
                var x = (i - 1) * 0.25;
                face(ctx, [at(x - 0.085, top - 0.09, 0.93), at(x + 0.085, top - 0.09, 0.93),
                    at(x + 0.085, top - 0.09, 1.37), at(x - 0.085, top - 0.09, 1.37)],
                    i < cells ? accent : '#244740', '#162432');
            }
        } else if (id === 'kilnwheel') {
            var hub = at(-0.70, 0.08, 0.89);
            disk(ctx, hub, 0.52, '#1b2834', '#708d9d');
            disk(ctx, hub, 0.39, '#582f25', this.cooling ? '#fff0a3' :
                'rgb(' + Math.round(115 + this.heat * 140) + ', 88, 48)');
            var mark = (this.shotCount % 8) * Math.PI / 4;
            disk(ctx, { x: hub.x + Math.cos(mark) * hub.scale * 0.24,
                y: hub.y + Math.sin(mark) * hub.scale * 0.20, scale: hub.scale }, 0.064, accent);
        }

        if (this.muzzle > 0) drawFlash(ctx, this.muzzleScreen(view, aim), this.muzzle / 0.055, accent);
    };

    // ------------------------------------------------------------------
    // Scope + reticle
    // ------------------------------------------------------------------

    WeaponSystem.prototype.drawScope = function (ctx, view, aim) {
        var ads = this.ads;
        if (ads <= 0.01 || this.current !== 'sniper') return;
        var alpha = m.smoothstep(0.35, 0.95, ads);
        if (alpha <= 0) return;

        var cx = aim.x, cy = aim.y;
        var r = Math.min(view.w, view.h) * 0.435;

        ctx.save();
        ctx.globalAlpha = alpha;

        // Darken everything outside the optic.
        ctx.beginPath();
        ctx.rect(0, 0, view.w, view.h);
        ctx.arc(cx, cy, r, 0, Math.PI * 2, true);
        ctx.fillStyle = 'rgba(1,3,6,0.985)';
        ctx.fill();

        // Lens tint.
        var lens = ctx.createRadialGradient(cx, cy, r * 0.1, cx, cy, r);
        lens.addColorStop(0, 'rgba(70,170,210,0.05)');
        lens.addColorStop(0.72, 'rgba(20,80,120,0.05)');
        lens.addColorStop(1, 'rgba(0,0,0,0.35)');
        ctx.fillStyle = lens;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();

        // Housing ring.
        var ring = ctx.createRadialGradient(cx, cy, r * 0.86, cx, cy, r * 1.09);
        ring.addColorStop(0, 'rgba(20,32,44,0.9)');
        ring.addColorStop(0.55, 'rgba(6,10,15,0.98)');
        ring.addColorStop(1, 'rgba(0,0,0,1)');
        ctx.fillStyle = ring;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.1, 0, Math.PI * 2);
        ctx.arc(cx, cy, r * 0.995, 0, Math.PI * 2, true);
        ctx.fill();

        // Rim highlight.
        ctx.strokeStyle = 'rgba(130,220,255,0.35)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.99, 0, Math.PI * 2);
        ctx.stroke();

        // Reticle.
        ctx.translate(cx, cy);
        ctx.strokeStyle = 'rgba(180,245,255,0.9)';
        ctx.fillStyle = 'rgba(180,245,255,0.9)';
        ctx.lineWidth = 1.1;
        var gap = 16;
        var len = r * 0.62;
        ctx.beginPath();
        ctx.moveTo(-len, 0); ctx.lineTo(-gap, 0);
        ctx.moveTo(gap, 0); ctx.lineTo(len, 0);
        ctx.moveTo(0, -len); ctx.lineTo(0, -gap);
        ctx.moveTo(0, gap); ctx.lineTo(0, len);
        ctx.stroke();

        // Fine ring.
        ctx.strokeStyle = 'rgba(180,245,255,0.28)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.28, 0, Math.PI * 2);
        ctx.stroke();

        // Mil dots + ranging ticks.
        ctx.fillStyle = 'rgba(180,245,255,0.55)';
        for (var i = 1; i <= 4; i++) {
            var d = i * 13;
            ctx.beginPath();
            ctx.arc(0, d, 1.7, 0, Math.PI * 2);
            ctx.arc(0, -d, 1.7, 0, Math.PI * 2);
            ctx.arc(d, 0, 1.7, 0, Math.PI * 2);
            ctx.arc(-d, 0, 1.7, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.strokeStyle = 'rgba(180,245,255,0.3)';
        ctx.lineWidth = 1;
        for (var s = 0; s < 24; s++) {
            var a = (s / 24) * Math.PI * 2;
            var inner = r * 0.84;
            var outer = inner + (s % 6 === 0 ? 10 : 5);
            ctx.beginPath();
            ctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
            ctx.lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
            ctx.stroke();
        }

        // Centre dot.
        ctx.fillStyle = 'rgba(255,90,90,0.95)';
        ctx.beginPath();
        ctx.arc(0, 0, 2.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    };

    WeaponSystem.prototype.drawCrosshair = function (ctx, view, aim, bloom, locked, time) {
        if (this.scoped()) return;
        var ads = this.ads;
        var color = locked ? '255,200,87' : '120,240,255';
        var gap = 10 + bloom * 9 - ads * 3;
        var tick = 11 + ads * 2;
        var cx = aim.x, cy = aim.y;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.lineCap = 'round';
        ctx.shadowColor = 'rgba(' + color + ',0.9)';
        ctx.shadowBlur = 7;
        ctx.strokeStyle = 'rgba(' + color + ',0.98)';
        ctx.lineWidth = 2.1;

        if (this.current === 'shotgun') {
            ctx.globalAlpha = 0.5;
            ctx.beginPath();
            ctx.arc(0, 0, gap + 13, 0, Math.PI * 2);
            ctx.stroke();
            ctx.globalAlpha = 1;
        }

        ctx.beginPath();
        ctx.moveTo(-gap - tick, 0); ctx.lineTo(-gap, 0);
        ctx.moveTo(gap, 0); ctx.lineTo(gap + tick, 0);
        ctx.moveTo(0, -gap - tick); ctx.lineTo(0, -gap);
        ctx.moveTo(0, gap); ctx.lineTo(0, gap + tick);
        ctx.stroke();

        // Corner brackets add a more premium reticle.
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1.2;
        var b = gap + tick + 7;
        ctx.beginPath();
        ctx.moveTo(-b, -b + 6); ctx.lineTo(-b, -b); ctx.lineTo(-b + 6, -b);
        ctx.moveTo(b - 6, -b); ctx.lineTo(b, -b); ctx.lineTo(b, -b + 6);
        ctx.moveTo(b, b - 6); ctx.lineTo(b, b); ctx.lineTo(b - 6, b);
        ctx.moveTo(-b + 6, b); ctx.lineTo(-b, b); ctx.lineTo(-b, b - 6);
        ctx.stroke();

        ctx.globalAlpha = 1;
        ctx.fillStyle = 'rgba(' + color + ',0.95)';
        ctx.beginPath();
        ctx.arc(0, 0, 1.8, 0, Math.PI * 2);
        ctx.fill();

        if (locked) {
            var pulse = 0.5 + Math.sin(time * 10) * 0.3;
            ctx.globalAlpha = pulse;
            ctx.beginPath();
            ctx.arc(0, 0, gap + tick + 3, 0, Math.PI * 2);
            ctx.stroke();
        }
        ctx.restore();
    };

    SD.WEAPON_DEFS = DEFS;
    SD.WEAPON_ORDER = ORDER;
    SD.WeaponSystem = WeaponSystem;
})(window.SD);
