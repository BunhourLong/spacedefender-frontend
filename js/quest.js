/**
 * Wake the Warden: the co-op parkour trail, its movement step and Canvas drawing.
 * The block table, movement and Warden timings mirror quest.go in the room server,
 * so the local prediction replays inputs exactly as the server applies them.
 */
(function (SD) {
    'use strict';

    var m = SD.math;
    var FLOOR = SD.Range.floor;
    var R = 32, DT = 1 / 30, GRAVITY_STEP = 1100 / 30;
    var JUMP_V = 500, VAULT_V = 620, COYOTE = 4, VAULT_REACH = 90, FAIL_Y = -140, INSET = 24, REACH = 170;
    var WARDEN = { x: 0, z: 2450, r: 110, top: 560, core: 330 };
    var WINDUP_TICKS = 54;
    // kind, x0, x1, z0, z1, top (eye lift of a player standing on it). Mirrors course in quest.go.
    var BLOCKS = [
        ['ground', -300, 300, -200, 400, 0], // trailhead; the ravine is z 400..640
        ['ground', -450, 450, 640, 1500, 0], // mid-trail plateau
        ['trunk', -450, 450, 860, 920, 75],
        ['ground', -800, -450, 1100, 1400, 30], // raised relay Alpha ledge
        ['railing', -480, -450, 1100, 1400, 100],
        ['ground', 610, 900, 1100, 1400, 0], // relay Beta ledge
        ['step', 400, 480, 150, 230, 55], // hard route
        ['step', 560, 640, 300, 380, 105],
        ['ground', 560, 700, 480, 620, 105], // bonus perch
        ['ground', -900, 900, 1540, 2800, 0], // the clearing
        ['pillar', -480, -360, 1890, 2010, 400],
        ['pillar', 360, 480, 1890, 2010, 400],
        ['pillar', -260, -140, 2090, 2210, 400],
        ['pillar', 140, 260, 2090, 2210, 400],
        ['warden', -110, 110, 2340, 2560, 560]
    ].map(function (b) { return { kind: b[0], x0: b[1], x1: b[2], z0: b[3], z1: b[4], top: b[5] }; });
    var GATE = { kind: 'gate', x0: -1600, x1: 1600, z0: 1500, z1: 1540, top: 400 }; // past both relay ledges
    var PERCH = BLOCKS.find(function (b) { return b.kind === 'ground' && b.top === 105; });
    var SHUT = BLOCKS.concat([GATE]);
    var RELAYS = [{ name: 'ALPHA', x: -650, z: 1250, top: 30 }, { name: 'BETA', x: 760, z: 1250, top: 0 }];
    var GEAR = { id: 'kilnwheel', area: 'Canopy perch', x: 630, z: 550, top: 105, y: FLOOR + 105 };
    var COVER = BLOCKS.filter(function (b) { return b.kind === 'pillar'; }).map(function (b) {
        return { min: { x: b.x0, y: FLOOR - 600, z: b.z0 }, max: { x: b.x1, y: FLOOR + b.top, z: b.z1 } };
    });
    var GROUNDS = BLOCKS.filter(function (b) { return b.kind === 'ground' || b.kind === 'step'; });
    var STYLES = {
        ground: { wall: '#1f2c24', top: '#46653d', edge: '#ffc857' },
        step: { wall: '#2a3a2c', top: '#5f8150', edge: '#ffc857' },
        trunk: { wall: '#6b4a2f', top: '#8f6a44', edge: '#f2d3a6' },
        railing: { wall: 'rgba(200,214,220,0.22)', top: '#dfe8ec', edge: '#eef6f8' },
        pillar: { wall: '#4f5b54', top: '#a3b2a5', edge: '#e6f1e2' },
        gate: { wall: 'rgba(127,224,255,0.16)', top: 'rgba(127,224,255,0.3)', edge: '#7fe0ff' }
    };

    function holds(b, x, z) { return x > b.x0 - R && x < b.x1 + R && z > b.z0 - R && z < b.z1 + R; }

    function vaultable(p) {
        var r = R + VAULT_REACH;
        return BLOCKS.some(function (b) {
            return (b.kind === 'trunk' || b.kind === 'railing') && p.y < b.top &&
                p.x > b.x0 - r && p.x < b.x1 + r && p.z > b.z0 - r && p.z < b.z1 + r;
        });
    }

    function safeAt(x, z, y) {
        return GROUNDS.some(function (b) {
            return b.top === y && x > b.x0 + INSET && x < b.x1 - INSET && z > b.z0 + INSET && z < b.z1 - INSET;
        });
    }

    function boxDistance(origin, ray) {
        var closest = Infinity;
        for (var box of COVER) {
            var enter = 0, leave = closest;
            for (var axis of ['x', 'y', 'z']) {
                if (Math.abs(ray[axis]) < 1e-9) {
                    if (origin[axis] < box.min[axis] || origin[axis] > box.max[axis]) leave = -1;
                    continue;
                }
                var a = (box.min[axis] - origin[axis]) / ray[axis];
                var b = (box.max[axis] - origin[axis]) / ray[axis];
                enter = Math.max(enter, Math.min(a, b));
                leave = Math.min(leave, Math.max(a, b));
            }
            if (enter <= leave) closest = enter;
        }
        return closest;
    }

    function Quest(msg) {
        this.relays = [false, false];
        this.open = false;
        this.checkpoint = '';
        this.boss = null;
        this.at = -Infinity; // server tick of the newest state applied
        this.announced = msg.q[0]; // relay bits already announced this run
        this.saved = !!msg.checkpoint;
        this.cpAt = -Infinity; // tick of the newest checkpoint report, ordered apart from snapshots
        this.apply(msg);
    }

    /** Reliable quest state: {q, checkpoint, tick}. Sent at tick T, it follows snapshot T and precedes T + 1. */
    Quest.prototype.apply = function (msg) {
        this.sync(msg.q, msg.tick + 0.5);
        // Snapshots carry no checkpoint, so a newer one must not hide the message that saved it.
        if (msg.tick >= this.cpAt) {
            this.cpAt = msg.tick;
            this.checkpoint = msg.checkpoint || '';
        }
    };

    /**
     * Snapshot row: [relaysMask, gateOpen, bossX, bossZ, bossHp, bossMaxHp, bossState, bossTimer].
     * State older than what is shown is ignored, so a late packet never rolls the quest back.
     */
    Quest.prototype.sync = function (q, at) {
        if (at < this.at) return false;
        this.at = at;
        var was = this.boss && this.open ? this.boss.state : 0;
        this.relays = [(q[0] & 1) !== 0, (q[0] & 2) !== 0];
        this.open = q[1] === 1;
        this.boss = { x: q[2], z: q[3], hp: q[4], max: q[5], state: q[6], timer: q[7] };
        if (this.open && q[6] !== was && (q[6] === 1 || q[6] === 2)) SD.Audio.quest(q[6] === 1 ? 'windup' : 'strike');
        return true;
    };

    Quest.prototype.objective = function () {
        var on = this.relays.filter(Boolean).length;
        return on < 2 ? 'ACTIVATE RELAYS ' + on + '/2' : 'DEFEAT THE CANOPY WARDEN';
    };

    Quest.prototype.clear = function (x, z, y) {
        return !(this.open ? BLOCKS : SHUT).some(function (b) { return holds(b, x, z) && y < b.top; });
    };

    /** Highest surface under (x, z) at or below eye lift y. */
    Quest.prototype.ground = function (x, z, y) {
        var g = -Infinity;
        for (var b of this.open ? BLOCKS : SHUT) if (holds(b, x, z) && b.top <= y && b.top > g) g = b.top;
        return g;
    };

    Quest.prototype.vaultable = vaultable;

    /** One input tick of p {x, y, z, vy, air, safe, yaw}; ports quest.step in quest.go. */
    Quest.prototype.step = function (p, keys) {
        var self = this;
        var moved = SD.Range.moveWithin(p, keys, DT, 480, function (x, z) { return self.clear(x, z, p.y); });
        var g = this.ground(p.x, p.z, p.y);
        p.air = p.vy <= 0 && p.y <= g ? 0 : Math.min(p.air + 1, 15);
        if (keys.has('Space') && p.air <= COYOTE) {
            p.vy = vaultable(p) ? VAULT_V : JUMP_V;
            p.air = COYOTE + 1;
        }
        p.vy -= GRAVITY_STEP;
        p.y += p.vy * DT;
        if (p.y <= g) {
            p.y = g;
            p.vy = 0;
        }
        if (p.air === 0 && safeAt(p.x, p.z, p.y)) p.safe = [p.x, p.y, p.z];
        if (p.y < FAIL_Y) {
            p.x = p.safe[0];
            p.y = p.safe[1];
            p.z = p.safe[2];
            p.vy = 0;
            p.air = 0;
        }
        return moved;
    };

    /** Index of the inactive relay within reach of p, or -1. */
    Quest.prototype.relayNear = function (p) {
        var self = this;
        return RELAYS.findIndex(function (r, i) {
            return !self.relays[i] && Math.hypot(r.x - p.x, r.z - p.z) <= REACH && Math.abs(p.y - r.top) <= 20;
        });
    };

    /** The bonus gear, once both the prediction p and the server's body have landed on the perch. */
    Quest.prototype.nearest = function (p, slots, body) {
        if (slots.includes(GEAR.id) || [p, body].some(function (s) {
            return s.vy !== 0 || s.y !== GEAR.top || !holds(PERCH, s.x, s.z);
        })) return null;
        return Math.hypot(GEAR.x - p.x, GEAR.z - p.z) < 145 ? GEAR : null;
    };

    /** True when the Warden's core sees the eye at (x, y, z) past the cover pillars. */
    Quest.prototype.exposed = function (x, y, z) {
        var core = { x: WARDEN.x, y: FLOOR + WARDEN.core, z: WARDEN.z };
        var dx = x - core.x, dy = y - core.y, dz = z - core.z;
        var dist = Math.hypot(dx, dy, dz);
        return !dist || boxDistance(core, { x: dx / dist, y: dy / dist, z: dz / dist }) >= dist;
    };

    // -----------------------------------------------------------------
    // Drawing
    // -----------------------------------------------------------------

    function drawBlock(ctx, cam, b) {
        var face = SD.Range.face, style = STYLES[b.kind];
        var low = FLOOR - (b.kind === 'ground' || b.kind === 'step' ? 700 : 40), high = FLOOR + b.top;
        if (cam.z < b.z0 || cam.z > b.z1) {
            var z = cam.z < b.z0 ? b.z0 : b.z1;
            face(ctx, cam, [[b.x0, low, z], [b.x1, low, z], [b.x1, high, z], [b.x0, high, z]], style.wall, style.edge);
        }
        if (cam.x < b.x0 || cam.x > b.x1) {
            var x = cam.x < b.x0 ? b.x0 : b.x1;
            face(ctx, cam, [[x, low, b.z0], [x, low, b.z1], [x, high, b.z1], [x, high, b.z0]], style.wall, style.edge);
        }
        if (cam.y <= high) return;
        face(ctx, cam, [[b.x0, high, b.z0], [b.x1, high, b.z0], [b.x1, high, b.z1], [b.x0, high, b.z1]], style.top, style.edge);
        if (style.edge === '#ffc857') {
            // A second inset line makes every drop edge read as a curb, not only a colour change.
            var k = 18;
            face(ctx, cam, [[b.x0 + k, high, b.z0 + k], [b.x1 - k, high, b.z0 + k], [b.x1 - k, high, b.z1 - k],
                [b.x0 + k, high, b.z1 - k]], 'rgba(0,0,0,0)', style.edge);
        }
    }

    // Chevrons on both lips of the ravine point across the gap.
    function drawChevrons(ctx, cam) {
        if (cam.y <= FLOOR) return;
        for (var x = -240; x <= 240; x += 120) {
            SD.Range.face(ctx, cam, [[x - 40, FLOOR, 340], [x + 40, FLOOR, 340], [x, FLOOR, 390]], '#ffc857', '#1b1405');
            SD.Range.face(ctx, cam, [[x - 40, FLOOR, 700], [x + 40, FLOOR, 700], [x, FLOOR, 650]], '#ffc857', '#1b1405');
        }
    }

    function drawGate(ctx, cam, relays) {
        drawBlock(ctx, cam, GATE);
        if (cam.z > GATE.z0) return;
        for (var x = GATE.x0 + 60; x < GATE.x1; x += 150) {
            SD.Range.face(ctx, cam, [[x, FLOOR, GATE.z0], [x + 22, FLOOR, GATE.z0], [x + 22, FLOOR + GATE.top, GATE.z0],
                [x, FLOOR + GATE.top, GATE.z0]], 'rgba(127,224,255,0.55)', '#d9f7ff');
        }
        label(ctx, SD.project(0, FLOOR + GATE.top + 40, GATE.z0, cam), 'CLEARING SEALED',
            'ACTIVATE RELAYS ' + relays.filter(Boolean).length + '/2', '#7fe0ff');
    }

    function label(ctx, p, title, sub, color) {
        if (!p.visible || p.x < -200 || p.x > SD.view.w + 200) return;
        ctx.save();
        ctx.textAlign = 'center';
        ctx.shadowColor = '#05080a';
        ctx.shadowBlur = 5;
        ctx.font = '700 13px monospace';
        ctx.fillStyle = color;
        ctx.fillText(title, p.x, p.y);
        if (sub) {
            ctx.font = '600 11px monospace';
            ctx.fillStyle = '#eef6f2';
            ctx.fillText(sub, p.x, p.y + 15);
        }
        ctx.restore();
    }

    function drawRelay(ctx, cam, relay, on) {
        var base = SD.project(relay.x, FLOOR + relay.top, relay.z, cam);
        var head = SD.project(relay.x, FLOOR + relay.top + 320, relay.z, cam);
        if (!base.visible || !head.visible) return;
        var w = Math.max(3, 18 * base.scale), r = Math.max(6, 44 * base.scale);
        ctx.save();
        ctx.fillStyle = '#26332d';
        ctx.strokeStyle = '#d6efe2';
        ctx.lineWidth = 1.5;
        ctx.fillRect(base.x - w / 2, head.y, w, base.y - head.y);
        ctx.strokeRect(base.x - w / 2, head.y, w, base.y - head.y);
        ctx.beginPath();
        ctx.arc(head.x, head.y, r, 0, m.TAU);
        ctx.lineWidth = Math.max(2, r * 0.22);
        if (on) {
            // Online: a filled beacon with a beam; offline: a hollow, broken ring.
            ctx.fillStyle = '#7dfcb2';
            ctx.fill();
            ctx.strokeStyle = '#eafff3';
            ctx.stroke();
            ctx.fillRect(head.x - 2, 0, 4, Math.max(0, head.y - r));
        } else {
            ctx.setLineDash([r * 0.5, r * 0.35]);
            ctx.strokeStyle = '#b8c7cf';
            ctx.stroke();
        }
        ctx.restore();
        label(ctx, { visible: true, x: head.x, y: head.y - r - 22 }, 'RELAY ' + relay.name,
            on ? '✓ ONLINE' : 'OFFLINE · PRESS F', on ? '#7dfcb2' : '#ffc857');
    }

    function drawWarden(ctx, cam, quest, soldiers) {
        var boss = quest.boss, open = quest.open;
        var feet = SD.project(WARDEN.x, FLOOR, WARDEN.z, cam);
        if (!feet.visible) return;
        var state = open ? boss.state : 0;
        var k = state === 1 ? 1 - boss.timer / WINDUP_TICKS : state === 2 ? 1 : 0;
        var core = SD.project(WARDEN.x, FLOOR + WARDEN.core, WARDEN.z, cam);
        if (state === 2) {
            // The strike lands on every squadmate the core can see.
            ctx.save();
            ctx.strokeStyle = '#fff2a8';
            ctx.lineWidth = 4;
            for (var s of soldiers) {
                if (!quest.exposed(s.x, s.y, s.z)) continue;
                var eye = SD.project(s.x, s.y, s.z, cam);
                if (!eye.visible) continue;
                ctx.beginPath();
                ctx.moveTo(core.x, core.y);
                ctx.lineTo(eye.x, eye.y);
                ctx.stroke();
            }
            ctx.restore();
        }
        ctx.save();
        ctx.translate(feet.x, feet.y);
        ctx.scale(feet.scale, feet.scale);
        var rim = Math.max(2, 2.5 / feet.scale);
        ctx.lineJoin = ctx.lineCap = 'round';
        // Arms rise through the wind-up and thrust down on the strike.
        for (var side of [-1, 1]) {
            var hx = side * (state === 2 ? 70 : 150 - 40 * k), hy = state === 2 ? -260 : -200 - 380 * k;
            ctx.strokeStyle = '#e4ffd9';
            ctx.lineWidth = 34;
            ctx.beginPath();
            ctx.moveTo(side * 60, -370);
            ctx.lineTo(hx, hy);
            ctx.stroke();
            ctx.strokeStyle = '#17221a';
            ctx.lineWidth = 34 - rim * 2;
            ctx.stroke();
        }
        ctx.fillStyle = '#17221a';
        ctx.strokeStyle = '#e4ffd9';
        ctx.lineWidth = rim;
        ctx.beginPath();
        ctx.moveTo(-110, 0);
        ctx.lineTo(-62, -40);
        ctx.lineTo(-72, -400);
        ctx.lineTo(-44, -450);
        ctx.lineTo(44, -450);
        ctx.lineTo(72, -400);
        ctx.lineTo(62, -40);
        ctx.lineTo(110, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(0, -495, 44, 56, 0, 0, m.TAU);
        ctx.fill();
        ctx.stroke();
        // Antler crown: the silhouette that names the Warden at any distance.
        ctx.strokeStyle = '#e4ffd9';
        ctx.lineWidth = Math.max(10, rim * 3);
        ctx.beginPath();
        for (side of [-1, 1]) {
            ctx.moveTo(side * 24, -540);
            ctx.lineTo(side * 92, -630);
            ctx.lineTo(side * 160, -660);
            ctx.moveTo(side * 92, -630);
            ctx.lineTo(side * 84, -720);
            ctx.moveTo(side * 58, -585);
            ctx.lineTo(side * 18, -660);
        }
        ctx.stroke();
        var glow = !open ? '#4c5751' : state === 1 ? 'rgba(255,226,122,' + (0.55 + 0.45 * k) + ')' : state === 2 ? '#ffffff' : '#9dff7a';
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(0, -WARDEN.core, 34, 0, m.TAU);
        ctx.fill();
        if (state === 1) {
            // Converging rings count the wind-up down to the strike.
            ctx.strokeStyle = '#ffe27a';
            for (var i = 0; i < 3; i++) {
                ctx.lineWidth = 8;
                ctx.beginPath();
                ctx.arc(0, -WARDEN.core, 40 + (1 - k) * (200 + i * 70), 0, m.TAU);
                ctx.stroke();
            }
        }
        ctx.restore();
        var head = SD.project(WARDEN.x, FLOOR + 760, WARDEN.z, cam);
        if (!head.visible) return;
        label(ctx, { visible: true, x: head.x, y: head.y - 18 }, 'CANOPY WARDEN', open ?
            ['STIRRING', 'CHARGING — TAKE COVER', 'STRIKE', 'RECOVERING'][state] : 'DORMANT', open ? '#9dff7a' : '#9aa6a0');
        if (!open) return;
        var w = 160, frac = m.clamp(boss.hp / boss.max, 0, 1);
        ctx.fillStyle = 'rgba(5,10,8,0.85)';
        ctx.fillRect(head.x - w / 2, head.y + 4, w, 10);
        ctx.fillStyle = '#9dff7a';
        ctx.fillRect(head.x - w / 2 + 1, head.y + 5, (w - 2) * frac, 8);
        ctx.strokeStyle = '#e4ffd9';
        ctx.strokeRect(head.x - w / 2, head.y + 4, w, 10);
    }

    Quest.prototype.draw = function (ctx, view, cam, soldiers, slots, kit, time) {
        var horizon = m.clamp((view.py + Math.tan(cam.pitch) * view.f) / view.h, 0.02, 0.98);
        var sky = ctx.createLinearGradient(0, 0, 0, view.h);
        sky.addColorStop(0, '#1d3a3f');
        sky.addColorStop(horizon, '#8fb08a');
        sky.addColorStop(Math.min(1, horizon + 0.05), '#16211c');
        sky.addColorStop(1, '#070b09');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, view.w, view.h);

        var far = function (b) { return -Math.hypot((b.x0 + b.x1) / 2 - cam.x, (b.z0 + b.z1) / 2 - cam.z); };
        GROUNDS.slice().sort(function (a, b) { return far(a) - far(b); }).forEach(function (b) { drawBlock(ctx, cam, b); });
        drawChevrons(ctx, cam);
        SD.Range.drawPad(ctx, cam, GEAR, slots);

        var objects = [], self = this;
        var depth = function (x, y, z) { return SD.toCamera(x, y, z, cam).z; };
        for (var b of this.open ? BLOCKS : SHUT) {
            if (b.kind === 'ground' || b.kind === 'step' || b.kind === 'warden') continue;
            objects.push({ depth: depth((b.x0 + b.x1) / 2, FLOOR + b.top / 2, (b.z0 + b.z1) / 2), draw: b.kind === 'gate' ?
                function () { drawGate(ctx, cam, self.relays); } : drawBlock.bind(null, ctx, cam, b) });
        }
        RELAYS.forEach(function (r, i) {
            objects.push({ depth: depth(r.x, FLOOR + r.top + 160, r.z), draw: function () { drawRelay(ctx, cam, r, self.relays[i]); } });
        });
        objects.push({ depth: depth(WARDEN.x, FLOOR + 280, WARDEN.z), draw: function () { drawWarden(ctx, cam, self, soldiers); } });
        objects.push({ depth: depth(GEAR.x, GEAR.y + 112, GEAR.z), draw: function () { SD.Range.drawStation(ctx, cam, GEAR, slots, kit); } });
        soldiers.forEach(function (s) {
            objects.push({ depth: depth(s.x, FLOOR + s.y + 140, s.z), draw: function () { SD.Soldier.draw(ctx, cam, s, time); } });
        });
        objects.sort(function (a, b) { return b.depth - a.depth; });
        for (var object of objects) if (object.depth > -2000) object.draw();
    };

    Quest.WARDEN = WARDEN;
    Quest.RELAYS = RELAYS;
    Quest.GEAR = GEAR;
    SD.Quest = Quest;
})(window.SD);
