/** Space Defender — walkable range, cover and armory stations. */
(function (SD) {
    'use strict';

    var floor = -260;
    var bounds = { left: -1102, right: 1102, back: -362, front: 1442 };
    var playerRadius = 32;
    // shortcut: all stations share one deck. Add slopes when the range gains elevated routes.
    var stations = [
        { id: 'handgun', area: 'Spawn bench', x: -145, z: 100 },
        { id: 'shotgun', area: 'Close-range bay', x: -420, z: 390 },
        { id: 'sniper', area: 'Overlook', x: 420, z: 390 },
        { id: 'ternburst', area: 'Center platform', x: 0, z: 385 },
        { id: 'kilnwheel', area: 'Lower bay', x: -810, z: 665 },
        { id: 'slipfin', area: 'Maintenance catwalk', x: 810, z: 665 },
        { id: 'parallax', area: 'Relay balcony', x: 0, z: 1040 }
    ];
    var cover = [
        { min: { x: -154, y: floor, z: 635 }, max: { x: 154, y: -43, z: 735 } },
        { min: { x: -650, y: floor, z: 870 }, max: { x: -514, y: 90, z: 1010 } },
        { min: { x: 514, y: floor, z: 870 }, max: { x: 650, y: 90, z: 1010 } }
    ];
    var icons = Object.fromEntries(SD.WEAPON_ORDER.map(function (id) {
        return [id, new Path2D(SD.WEAPON_DEFS[id].silhouette)];
    }));

    function clear(x, z) {
        var r = playerRadius;
        if (x < bounds.left + r || x > bounds.right - r || z < bounds.back + r || z > bounds.front - r) return false;
        return !cover.some(function (box) {
            return x > box.min.x - r && x < box.max.x + r && z > box.min.z - r && z < box.max.z + r;
        });
    }

    function move(player, keys, dt) {
        return moveWithin(player, keys, dt, 480, clear);
    }

    function moveWithin(player, keys, dt, speed, canMove) {
        var stride = Number(keys.has('KeyW')) - Number(keys.has('KeyS'));
        var strafe = Number(keys.has('KeyD')) - Number(keys.has('KeyA'));
        if (!stride && !strafe) return false;
        var step = dt * speed / Math.hypot(strafe, stride);
        var c = Math.cos(player.yaw), s = Math.sin(player.yaw);
        var x = player.x + (c * strafe + s * stride) * step;
        var z = player.z + (c * stride - s * strafe) * step;
        var moved = false;
        if (x !== player.x && canMove(x, player.z)) { player.x = x; moved = true; }
        if (z !== player.z && canMove(player.x, z)) { player.z = z; moved = true; }
        return moved;
    }

    function coverDistance(origin, ray) {
        var closest = Infinity;
        for (var box of cover) {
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

    function nearest(player, slots) {
        var best = null, distance = 145;
        for (var station of stations) {
            if (slots.includes(station.id)) continue;
            var d = Math.hypot(station.x - player.x, station.z - player.z);
            if (d >= distance) continue;
            if (d > 0) {
                var ray = { x: (station.x - player.x) / d, y: (floor + 112 - player.y) / d, z: (station.z - player.z) / d };
                if (coverDistance(player, ray) < d) continue;
            }
            best = station;
            distance = d;
        }
        return best;
    }

    function face(ctx, cam, points, fill, stroke) {
        var vertices = points.map(function (p) { return SD.toCamera(p[0], p[1], p[2], cam); });
        var previous = vertices[vertices.length - 1];
        var started = false;
        ctx.beginPath();
        function add(vertex) {
            var p = SD.cameraToScreen(vertex);
            if (started) ctx.lineTo(p.x, p.y);
            else ctx.moveTo(p.x, p.y);
            started = true;
        }
        for (var vertex of vertices) {
            if ((vertex.z > SD.view.near) !== (previous.z > SD.view.near)) add(SD.clipNear(previous, vertex));
            if (vertex.z > SD.view.near) add(vertex);
            previous = vertex;
        }
        if (!started) return;
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.5;
        ctx.stroke();
    }

    function drawCover(ctx, cam, box) {
        var x = box.min.x, y = box.min.y, z = box.min.z;
        var r = box.max.x, h = box.max.y, f = box.max.z;
        var edge = '#5799a0';
        if (cam.z < z || cam.z > f) {
            var near = cam.z < z ? z : f;
            face(ctx, cam, [[x, y, near], [r, y, near], [r, h, near], [x, h, near]], '#233948', edge);
            face(ctx, cam, [[x, h - 25, near], [r, h - 25, near], [r, h - 37, near], [x, h - 37, near]], '#a17a47', '#a17a47');
        }
        if (cam.x < x || cam.x > r) {
            var side = cam.x < x ? x : r;
            face(ctx, cam, [[side, y, z], [side, h, z], [side, h, f], [side, y, f]], '#142735', edge);
        }
        if (cam.y > h) face(ctx, cam, [[x, h, z], [r, h, z], [r, h, f], [x, h, f]], '#3b5562', edge);
    }

    function hullEdge(points) {
        var edge = [];
        for (var point of points) {
            while (edge.length > 1) {
                var a = edge[edge.length - 2], b = edge[edge.length - 1];
                if ((b.x - a.x) * (point.y - a.y) > (b.y - a.y) * (point.x - a.x)) break;
                edge.pop();
            }
            edge.push(point);
        }
        edge.pop();
        return edge;
    }

    function coverMask(corners, depth) {
        var near = SD.view.near + 0.01;
        if (depth <= near) return null;
        var points = [];
        for (var i = 0; i < corners.length; i++) {
            var a = corners[i];
            if (a.z >= near && a.z <= depth) points.push(SD.cameraToScreen(a));
            // Neighbors differ in exactly one coordinate bit. Project the box
            // only up to the billboard depth, including any cut edges.
            for (var bit of [1, 2, 4]) {
                if (i & bit) continue;
                var b = corners[i | bit];
                for (var plane of [near, depth]) {
                    if (plane <= Math.min(a.z, b.z) || plane >= Math.max(a.z, b.z)) continue;
                    var t = (plane - a.z) / (b.z - a.z);
                    points.push(SD.cameraToScreen({ x: SD.math.lerp(a.x, b.x, t),
                        y: SD.math.lerp(a.y, b.y, t), z: plane }));
                }
            }
        }
        if (points.length < 3) return null;
        points.sort(function (a, b) { return a.x - b.x || a.y - b.y; });
        var outline = hullEdge(points).concat(hullEdge(points.reverse()));
        if (outline.length < 3) return null;
        var path = new Path2D();
        path.rect(0, 0, SD.view.w, SD.view.h);
        path.moveTo(outline[0].x, outline[0].y);
        for (var p = 1; p < outline.length; p++) path.lineTo(outline[p].x, outline[p].y);
        path.closePath();
        return path;
    }

    function projectCover(cam) {
        return cover.map(function (box) {
            var corners = [], min = Infinity, max = -Infinity;
            for (var i = 0; i < 8; i++) {
                var corner = SD.toCamera(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y,
                    i & 4 ? box.max.z : box.min.z, cam);
                corners.push(corner);
                min = Math.min(min, corner.z);
                max = Math.max(max, corner.z);
            }
            return { box: box, corners: corners, min: min, max: max, mask: coverMask(corners, Infinity) };
        }).sort(function (a, b) { return b.max + b.min - a.max - a.min; });
    }

    function clipCover(ctx, occluders, depth) {
        for (var cover of occluders) {
            if (!cover.mask || depth <= cover.min) continue;
            var mask = depth >= cover.max ? cover.mask : coverMask(cover.corners, depth);
            if (mask) ctx.clip(mask, 'evenodd');
        }
    }

    function drawPad(ctx, cam, station, slots) {
        var x = station.x, z = station.z, y = station.y ?? floor;
        var color = slots.includes(station.id) ? '#6993a0' : SD.WEAPON_DEFS[station.id].tracerColor;
        face(ctx, cam, [[x - 76, y, z - 76], [x + 76, y, z - 76],
            [x + 76, y, z + 76], [x - 76, y, z + 76]], '#132c3a', color);
    }

    function drawStation(ctx, cam, station, slots, kit) {
        var x = station.x, z = station.z;
        var def = SD.WEAPON_DEFS[station.id];
        var carried = slots.includes(station.id);
        var goal = kit.indexOf(station.id);
        var color = carried ? '#6993a0' : def.tracerColor;
        var p = SD.project(x, (station.y ?? floor) + 112, z, cam);
        if (!p.visible || p.x < -180 || p.x > SD.view.w + 180 || p.y < -100 || p.y > SD.view.h + 100) return;
        var width = SD.math.clamp(145 * p.scale, 94, 163);
        var text = Math.round(width * 0.086);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.fillStyle = 'rgba(8,22,33,0.92)';
        ctx.fillRect(-width / 2, -width * 0.33, width, width * 0.7);
        ctx.strokeStyle = color;
        ctx.lineWidth = goal >= 0 && !carried ? 2 : 1;
        ctx.strokeRect(-width / 2, -width * 0.33, width, width * 0.7);
        ctx.fillStyle = color;
        ctx.textAlign = 'center';
        ctx.font = '600 ' + text + 'px monospace';
        ctx.fillText(def.name, 0, -width * 0.10, width * 0.92);
        ctx.fillStyle = '#bdd1de';
        ctx.font = '500 ' + Math.max(8, text - 2) + 'px monospace';
        var label = carried ? (station.id === 'handgun' ? 'SPAWN BENCH' : 'IN KIT') :
            (goal >= 0 ? 'SLOT ' + (goal + 1) + ' · ' : '') + station.area.toUpperCase();
        ctx.fillText(label, 0, width * 0.27, width * 0.94);
        ctx.translate(-width * 0.29, -width * 0.13);
        ctx.scale(width * 0.0088, width * 0.0088);
        ctx.fillStyle = color;
        ctx.fill(icons[station.id]);
        ctx.restore();
    }

    SD.Range = { floor: floor, bounds: bounds, stations: stations, coverDistance: coverDistance,
        projectCover: projectCover, clipCover: clipCover, drawCover: drawCover, drawPad: drawPad,
        drawStation: drawStation, face: face, move: move, moveWithin: moveWithin, nearest: nearest };
})(window.SD);
