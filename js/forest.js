/** Seeded survival terrain and Canvas rendering. The terrain math mirrors survival.go. */
(function (SD) {
    'use strict';

    var m = SD.math;
    var CHUNK = 480, EDGE = 3840, FLOOR = SD.Range.floor;
    var palettes = {
        forest: {
            name: 'Forest', sky: '#587c81', horizon: '#bac2a1', void: '#485d56',
            ground: ['#426238', '#4c6c40', '#395939', '#6b7750'], cliff: '#8e7452',
            trunks: '#403729', crowns: ['#194b40', '#285e45', '#376449'], light: '#b7e585', edge: '#ffb876'
        },
        'future-forest': {
            name: 'Futuristic Forest', sky: '#211f45', horizon: '#6f719c', void: '#252c47',
            ground: ['#254352', '#2a495c', '#2b3d56', '#3e4166'], cliff: '#476a9d',
            trunks: '#536687', crowns: ['#176377', '#23768d', '#414f90'], light: '#73f6e2', edge: '#fb86e6'
        }
    };

    function hash(seed, x, z) {
        var n = seed ^ Math.imul(x, 0x9e3779b1) ^ Math.imul(z, 0x85ebca77);
        n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
        n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
        return (n ^ (n >>> 16)) >>> 0;
    }

    function Forest(name, seed) {
        this.name = name;
        this.seed = seed;
        this.edge = EDGE;
        this.colors = palettes[name];
        this.campX = (hash(seed, 0, 1) % 3 - 1) * CHUNK;
        this.campZ = (hash(seed, 1, 0) % 3 - 1) * CHUNK;
        this.initialZone = Math.hypot(EDGE + Math.abs(this.campX), EDGE + Math.abs(this.campZ));
        this.chunks = new Map();
        var x = this.campX, z = this.campZ;
        this.landmarks = [
            { name: 'Relay Camp', shape: 'mast', x: x, z: z },
            { name: 'High Lookout', shape: 'tower', x: x + 1920, z: z + 480 },
            { name: 'Twin Bluffs', shape: 'pillars', x: x - 1920, z: z + 480 },
            { name: 'South Gate', shape: 'arch', x: x, z: z - 1920 }
        ];
        var firstDrop = hash(seed, 0, 0) / 4294967296 * m.TAU;
        this.dropSites = Array.from({ length: 5 }, (_, seat) => {
            var angle = firstDrop + seat * m.TAU / 5;
            return { x: x + 630 * Math.sin(angle), z: z + 630 * Math.cos(angle) };
        });
        this.stations = [
            ['ternburst', 0, -110, 0], ['shotgun', 0, 110, 0], ['slipfin', 0, 0, 150],
            ['sniper', 1, 0, 0], ['kilnwheel', 2, 0, 0], ['parallax', 3, 0, 0]
        ].map(([id, landmark, dx, dz]) => {
            var point = this.landmarks[landmark];
            var x = point.x + dx, z = point.z + dz;
            return { id: String(id), area: point.name, x: x, z: z, y: this.ground(x, z) };
        });
    }

    Forest.prototype.vertex = function (i, j) {
        var x = i * CHUNK - this.campX, z = j * CHUNK - this.campZ;
        if (x * x + z * z <= 1500 * 1500) return FLOOR;
        var rough = hash(this.seed, i, j) % 71 - 35;
        if (this.name === 'future-forest') {
            if (Math.abs(x - 1920) <= CHUNK && Math.abs(z - 480) <= CHUNK) return FLOOR + 310;
            if (Math.abs(x + 1920) <= CHUNK && Math.abs(z - 480) <= CHUNK) return FLOOR + 205;
            return FLOOR + rough;
        }
        var bend = (hash(this.seed, 0, j) % 3 - 1) * 240;
        return FLOOR + rough - 370 * Math.max(0, 1 - Math.abs(x + 1920 - bend) / CHUNK);
    };

    Forest.prototype.ground = function (x, z) {
        var i = Math.floor(x / CHUNK), j = Math.floor(z / CHUNK);
        var u = x / CHUNK - i, v = z / CHUNK - j;
        var a = this.vertex(i, j), d = this.vertex(i + 1, j + 1);
        if (v <= u) return a + (this.vertex(i + 1, j) - a) * (u - v) + (d - a) * v;
        return a + (this.vertex(i, j + 1) - a) * (v - u) + (d - a) * u;
    };

    Forest.prototype.move = function (player, keys, dt, airborne) {
        return SD.Range.moveWithin(player, keys, dt, airborne ? 420 : 480, (x, z) =>
            Math.abs(x) <= EDGE - 32 && Math.abs(z) <= EDGE - 32);
    };

    Forest.prototype.visible = function (cam, x, y, z) {
        var distance = Math.hypot(x - cam.x, z - cam.z);
        for (var d = Math.min(40, distance); d < distance; d += 40) {
            var t = d / distance;
            if (m.lerp(cam.y, y, t) <= this.ground(m.lerp(cam.x, x, t), m.lerp(cam.z, z, t))) return false;
        }
        return true;
    };

    Forest.prototype.nearest = function (player, slots) {
        var best = null, distance = 145;
        for (var station of this.stations) {
            if (slots.includes(station.id)) continue;
            var d = Math.hypot(station.x - player.x, station.z - player.z);
            if (d < distance && this.visible(player, station.x, station.y + 112, station.z)) {
                best = station;
                distance = d;
            }
        }
        return best;
    };

    Forest.prototype.chunk = function (i, j) {
        var key = i + ':' + j, chunk = this.chunks.get(key);
        if (chunk) return chunk;
        var x = i * CHUNK, z = j * CHUNK;
        var a = [x, this.vertex(i, j), z], b = [x + CHUNK, this.vertex(i + 1, j), z];
        var c = [x, this.vertex(i, j + 1), z + CHUNK], d = [x + CHUNK, this.vertex(i + 1, j + 1), z + CHUNK];
        var trees = [];
        for (var n = 1; n <= 4; n++) {
            var roll = hash(this.seed + n, i, j);
            var tx = x + 34 + (roll & 255) * 1.6, tz = z + 34 + ((roll >>> 8) & 255) * 1.6;
            if (Math.hypot(tx - this.campX, tz - this.campZ) < 895 ||
                this.landmarks.some(l => Math.hypot(l.x - tx, l.z - tz) < 300)) continue;
            trees.push({ x: tx, z: tz, y: this.ground(tx, tz), size: 295 + ((roll >>> 16) & 255) * 1.4, variant: roll % 3 });
        }
        var height = Math.max(a[1], b[1], c[1], d[1]) - Math.min(a[1], b[1], c[1], d[1]);
        var platform = this.name === 'future-forest' && a[1] === b[1] && b[1] === c[1] && c[1] === d[1] && a[1] > FLOOR;
        var color = height > 150 || platform ? this.colors.cliff : this.colors.ground[hash(this.seed, i, j) % 4];
        chunk = { a: a, b: b, c: c, d: d, flat: height === 0, platform: platform, trees: trees, color: color };
        this.chunks.set(key, chunk);
        return chunk;
    };

    Forest.prototype.draw = function (ctx, view, cam, soldiers, slots, kit, zone, time) {
        var colors = this.colors;
        var horizon = m.clamp((view.py + Math.tan(cam.pitch) * view.f) / view.h, 0.02, 0.98);
        var sky = ctx.createLinearGradient(0, 0, 0, view.h);
        sky.addColorStop(0, colors.sky);
        sky.addColorStop(horizon, colors.horizon);
        sky.addColorStop(Math.min(1, horizon + 0.32), colors.void);
        sky.addColorStop(1, colors.void);
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, view.w, view.h);

        var chunks = [], objects = [];
        var tiles = EDGE / CHUNK;
        for (var j = -tiles; j < tiles; j++) {
            for (var i = -tiles; i < tiles; i++) {
                var x = (i + 0.5) * CHUNK, z = (j + 0.5) * CHUNK;
                var distance = Math.hypot(x - cam.x, z - cam.z);
                var p = SD.toCamera(x, FLOOR, z, cam);
                if (p.z < -CHUNK || Math.abs(p.x) > Math.max(0, p.z) * (view.w / (2 * view.f) + 0.08) + CHUNK) continue;
                var chunk = this.chunk(i, j);
                chunks.push({ chunk: chunk, distance: distance });
                for (var tree of chunk.trees) {
                    if (distance < 3800) objects.push({ depth: SD.toCamera(tree.x, tree.y, tree.z, cam).z, tree: tree });
                }
            }
        }
        chunks.sort((a, b) => b.distance - a.distance);
        for (var item of chunks) {
            var c = item.chunk, face = SD.Range.face;
            var stroke = c.platform ? colors.light : c.color;
            if (c.flat) face(ctx, cam, [c.a, c.b, c.d, c.c], c.color, stroke);
            else {
                face(ctx, cam, [c.a, c.b, c.d], c.color, stroke);
                face(ctx, cam, [c.a, c.d, c.c], c.color, stroke);
            }
        }
        for (var { x, z } of this.dropSites) {
            var y = this.ground(x, z) + 1;
            SD.Range.face(ctx, cam, [[x - 86, y, z], [x, y, z - 86], [x + 86, y, z], [x, y, z + 86]],
                colors.light + '20', colors.light + '90');
        }
        this.drawBoundary(ctx, cam, zone);
        for (var landmark of this.landmarks) {
            var y = this.ground(landmark.x, landmark.z);
            var depth = SD.toCamera(landmark.x, y, landmark.z, cam).z;
            if (this.visible(cam, landmark.x, y + 300, landmark.z)) objects.push({ depth: depth, landmark: landmark });
        }
        for (var station of this.stations) {
            if (!this.visible(cam, station.x, station.y + 112, station.z)) continue;
            SD.Range.drawPad(ctx, cam, station, slots);
            var depth = SD.toCamera(station.x, station.y + 112, station.z, cam).z;
            objects.push({ depth: depth, station: station });
        }
        for (var soldier of soldiers) {
            if (this.visible(cam, soldier.x, soldier.y - 120, soldier.z)) {
                var depth = SD.toCamera(soldier.x, soldier.y, soldier.z, cam).z;
                objects.push({ depth: depth, soldier: soldier });
            }
        }
        objects.sort((a, b) => b.depth - a.depth);
        for (var object of objects) {
            if (object.depth <= view.near) continue;
            if (object.tree) this.drawTree(ctx, cam, object.tree);
            else if (object.landmark) this.drawLandmark(ctx, cam, object.landmark);
            else if (object.soldier) SD.Soldier.draw(ctx, cam, object.soldier, time);
            else SD.Range.drawStation(ctx, cam, object.station, slots, kit);
        }
    };

    Forest.prototype.drawBoundary = function (ctx, cam, radius) {
        var edge = this.colors.edge, face = SD.Range.face;
        var closestLabel = null;
        var corners = [[-EDGE, -EDGE], [EDGE, -EDGE], [EDGE, EDGE], [-EDGE, EDGE]];
        for (var i = 0; i < corners.length; i++) {
            var [x, z] = corners[i], [a, b] = corners[(i + 1) % corners.length];
            for (var j = 0; j < 4; j++) {
                var u = j / 4, v = (j + 1) / 4;
                var sx = m.lerp(x, a, u), sz = m.lerp(z, b, u);
                var ex = m.lerp(x, a, v), ez = m.lerp(z, b, v);
                face(ctx, cam, [[sx, -680, sz], [ex, -680, ez], [ex, 390, ez], [sx, 390, sz]], edge + '24', edge);
                var label = SD.project((sx + ex) / 2, 640, (sz + ez) / 2, cam);
                if (label.visible && label.x > 65 && label.x < SD.view.w - 65 && label.y > 20 && label.y < SD.view.h - 20 &&
                    (!closestLabel || Math.abs(label.x - SD.view.cx) < Math.abs(closestLabel.x - SD.view.cx))) {
                    closestLabel = label;
                }
            }
        }
        if (closestLabel) {
            ctx.font = '600 10px monospace';
            ctx.textAlign = 'center';
            ctx.fillStyle = edge;
            ctx.fillText('WORLD EDGE', closestLabel.x, closestLabel.y);
        }
        if (radius >= this.initialZone - 1) return;
        for (var i = 0; i < 48; i++) {
            var a0 = i / 48 * m.TAU, a1 = (i + 1) / 48 * m.TAU;
            var x0 = this.campX + radius * Math.cos(a0), z0 = this.campZ + radius * Math.sin(a0);
            var x1 = this.campX + radius * Math.cos(a1), z1 = this.campZ + radius * Math.sin(a1);
            if (Math.max(Math.abs(x0), Math.abs(z0), Math.abs(x1), Math.abs(z1)) > EDGE) continue;
            var y0 = this.ground(x0, z0), y1 = this.ground(x1, z1);
            face(ctx, cam, [[x0, y0, z0], [x1, y1, z1], [x1, y1 + 60, z1], [x0, y0 + 60, z0]],
                '#f9d67455', '#f9d674');
        }
    };

    Forest.prototype.drawTree = function (ctx, cam, tree) {
        var p = SD.project(tree.x, tree.y, tree.z, cam);
        var h = tree.size * p.scale;
        if (!p.visible || p.x < -h || p.x > SD.view.w + h || p.y < 0 || p.y - h > SD.view.h) return;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.scale(h, h);
        ctx.fillStyle = this.colors.trunks;
        ctx.fillRect(-0.022, -0.65, 0.044, 0.65);
        ctx.fillStyle = this.colors.crowns[tree.variant];
        for (var i = 0; i < 3; i++) {
            var y = i * 0.19, w = 0.12 + i * 0.04;
            ctx.beginPath();
            ctx.moveTo(0, y - 1);
            ctx.lineTo(w, y - 0.62);
            ctx.lineTo(0.05, y - 0.61);
            ctx.lineTo(-w, y - 0.65);
            ctx.closePath();
            ctx.fill();
        }
        if (this.name === 'future-forest') {
            ctx.strokeStyle = this.colors.light;
            ctx.lineWidth = 0.012;
            ctx.beginPath();
            ctx.moveTo(0, -0.87);
            ctx.lineTo(0, -0.17);
            ctx.moveTo(-0.13, -0.34);
            ctx.lineTo(0, -0.58);
            ctx.lineTo(0.13, -0.34);
            ctx.stroke();
        }
        ctx.restore();
    };

    Forest.prototype.drawLandmark = function (ctx, cam, landmark) {
        var y = this.ground(landmark.x, landmark.z);
        var base = SD.project(landmark.x, y, landmark.z, cam);
        var p = SD.project(landmark.x, y + 490, landmark.z, cam);
        if (!base.visible || !p.visible || p.x < -140 || p.x > SD.view.w + 140) return;
        var width = m.clamp(100 * p.scale, 8, 84);
        var foot = base.y;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.fillStyle = this.colors.trunks;
        ctx.strokeStyle = this.colors.light;
        ctx.lineWidth = Math.max(1, width * 0.05);
        var h = foot - p.y;
        if (landmark.shape === 'mast') {
            ctx.fillRect(-width * 0.1, 0, width * 0.2, h);
            ctx.beginPath();
            ctx.ellipse(0, h * 0.22, width * 0.82, width * 0.28, -0.28, 0, m.TAU);
            ctx.stroke();
        } else if (landmark.shape === 'tower') {
            ctx.fillRect(-width * 0.26, h * 0.1, width * 0.52, h * 0.9);
            ctx.strokeRect(-width * 0.72, h * 0.1, width * 1.44, h * 0.26);
        } else {
            ctx.fillRect(-width * 0.66, h * 0.35, width * 0.3, h * 0.65);
            ctx.fillRect(width * 0.36, h * 0.22, width * 0.3, h * 0.78);
            if (landmark.shape === 'arch') ctx.strokeRect(-width * 0.66, h * 0.26, width * 1.32, h * 0.15);
        }
        ctx.fillStyle = this.colors.light;
        ctx.fillRect(-width * 0.09, -width * 0.18, width * 0.18, width * 0.18);
        ctx.textAlign = 'center';
        ctx.font = '600 12px monospace';
        ctx.shadowColor = '#111820';
        ctx.shadowBlur = 5;
        if (p.x > 65 && p.x < SD.view.w - 65 && base.y > 0 && p.y < SD.view.h) {
            var labelY = m.clamp(p.y - Math.max(9, width * 0.25), 105, SD.view.h - 30);
            ctx.fillText(landmark.name.toUpperCase(), 0, labelY - p.y);
        }
        ctx.restore();
    };

    SD.Forest = Forest;
})(window.SD);
