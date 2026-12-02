/**
 * Space Defender — target renderer.
 * CONTRACT (owned by js/targets.js):
 *
 *   SD.Targets.draw(ctx, view, camera, target, time)
 *   SD.Targets.drawShadow(ctx, view, camera, target)   optional floor contact glow
 *
 * target is world-space and read-only:
 *   {
 *     type: 'drone' | 'heavy' | 'bullseye' | 'gold',
 *     x, y, z,           // world position, +z into the range, +y up
 *     radius,            // world-space radius
 *     hp, maxHp,
 *     hitFlash,          // 0..1, white flash on hit
 *     spawn,             // 0..1 materialisation progress
 *     phase,             // radians, per-target animation offset
 *     tilt               // -1..1 visual bank
 *   }
 *
 * The renderer projects with SD.project(target.x, target.y, target.z, camera).
 * Screen radius = target.radius * projected.scale. Draw only when
 * projected.visible and the sprite is on screen. Targets are sorted by the
 * caller; this module draws one target and must restore canvas state.
 *
 * Art is authored in normalised units: the body fits a radius of roughly 1.0,
 * the wrapper scales that unit space to the projected pixel radius.
 */
window.SD = window.SD || {};
(function (SD) {
    'use strict';

    var TAU = Math.PI * 2;

    // Pixels per drawing unit for the target currently being rendered.
    // Used to keep hairlines at least ~0.8px wide at long range.
    var _unitPx = 1;

    var _proj = { x: 0, y: 0, z: 0, scale: 0, visible: false };
    var _floor = { x: 0, y: 0, z: 0, scale: 0, visible: false };

    // Reused sparkle scratch, no per-frame array allocation.
    var _spX = [0, 0, 0, 0, 0, 0, 0];
    var _spY = [0, 0, 0, 0, 0, 0, 0];
    var _spA = [0, 0, 0, 0, 0, 0, 0];

    var CY0 = 'rgba(205,255,255,0.92)';
    var CY1 = 'rgba(80,225,255,0.42)';
    var CY2 = 'rgba(25,160,255,0)';
    var OR0 = 'rgba(255,242,208,0.92)';
    var OR1 = 'rgba(255,152,62,0.44)';
    var OR2 = 'rgba(255,90,20,0)';
    var GD0 = 'rgba(255,250,218,0.92)';
    var GD1 = 'rgba(255,206,104,0.44)';
    var GD2 = 'rgba(255,160,40,0)';

    // Flat [x,y,...] outlines keep the hot path allocation-free.
    var DRONE_HULL = [
        0, -0.92, 0.2, -0.62, 0.3, -0.12, 0.26, 0.34,
        0.12, 0.56, -0.12, 0.56, -0.26, 0.34, -0.3, -0.12, -0.2, -0.62
    ];
    var DRONE_WING_L = [-0.14, -0.4, -1.0, -0.08, -0.86, 0.24, -0.2, 0.32];
    var DRONE_WING_R = [0.14, -0.4, 1.0, -0.08, 0.86, 0.24, 0.2, 0.32];
    var DRONE_PLATE_L = [-0.26, -0.27, -0.86, -0.06, -0.75, 0.15, -0.28, 0.21];
    var DRONE_PLATE_R = [0.26, -0.27, 0.86, -0.06, 0.75, 0.15, 0.28, 0.21];
    var DRONE_NOSE_FACET = [0, -0.9, 0.18, -0.63, 0, -0.58, -0.18, -0.63];

    var HEAVY_HULL = [
        0, -0.9, 0.72, -0.5, 0.92, 0.16, 0.6, 0.62,
        0, 0.78, -0.6, 0.62, -0.92, 0.16, -0.72, -0.5
    ];
    var HEAVY_PLATE = [
        0, -0.74, 0.59, -0.41, 0.75, 0.13, 0.49, 0.51,
        0, 0.64, -0.49, 0.51, -0.75, 0.13, -0.59, -0.41
    ];
    var HEAVY_SEAM = [
        0, -0.45, 0.36, -0.25, 0.46, 0.08, 0.3, 0.31,
        0, 0.39, -0.3, 0.31, -0.46, 0.08, -0.36, -0.25
    ];
    var HEAVY_RIVETS = [
        -0.58, -0.32, 0.58, -0.32, -0.74, 0.08, 0.74, 0.08,
        -0.42, 0.42, 0.42, 0.42, 0, -0.68, 0, 0.58, -0.22, 0.13, 0.22, 0.13
    ];

    var GOLD_GEM = [
        0, -1.0, 0.38, -0.62, 0.66, -0.06, 0.34, 0.7,
        0, 0.94, -0.34, 0.7, -0.66, -0.06, -0.38, -0.62
    ];
    var GOLD_FACETS = [
        '#f0cf82', '#d8a63e', '#b5832c', '#8a5c1a',
        '#95651f', '#d0a243', '#f3df9f', '#fff0c0'
    ];

    // ---------------------------------------------------------------------
    // Small drawing helpers
    // ---------------------------------------------------------------------

    function clamp(v, min, max) { return v < min ? min : v > max ? max : v; }

    function isNum(v) { return typeof v === 'number' && isFinite(v); }

    function pathPoly(ctx, pts) {
        ctx.beginPath();
        ctx.moveTo(pts[0], pts[1]);
        for (var i = 2; i < pts.length; i += 2) {
            ctx.lineTo(pts[i], pts[i + 1]);
        }
        ctx.closePath();
    }

    function radialGlow(ctx, x, y, r0, r, c0, c1, c2) {
        if (!(r > 0) || !isNum(r)) return;
        var g = ctx.createRadialGradient(x, y, r0, x, y, r);
        g.addColorStop(0, c0);
        g.addColorStop(0.45, c1);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
    }

    function ellipsePath(ctx, x, y, rx, ry, rot, a0, a1) {
        ctx.beginPath();
        if (ctx.ellipse) {
            ctx.ellipse(x, y, rx, ry, rot, a0, a1);
        } else {
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(rot);
            ctx.scale(rx, ry);
            ctx.arc(0, 0, 1, a0, a1);
            ctx.restore();
        }
    }

    function strokeEllipse(ctx, x, y, rx, ry, rot, a0, a1) {
        ellipsePath(ctx, x, y, rx, ry, rot, a0, a1);
        ctx.stroke();
    }

    function fillEllipse(ctx, x, y, rx, ry, rot) {
        ellipsePath(ctx, x, y, rx, ry, rot, 0, TAU);
        ctx.fill();
    }

    function ring(ctx, r, color, width) {
        ctx.strokeStyle = color;
        ctx.lineWidth = strokeW(width);
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, TAU);
        ctx.stroke();
    }

    function strokeW(w) {
        var floor = _unitPx * 0.8;
        return w > floor ? w : floor;
    }

    function edgeLight(ctx, x1, y1, x2, y2) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(90,230,255,0.18)';
        ctx.lineWidth = strokeW(0.055);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(170,250,255,0.8)';
        ctx.lineWidth = strokeW(0.014);
        ctx.stroke();
        ctx.restore();
    }

    function heavySeamPath(ctx) {
        ctx.beginPath();
        var i, j, n = HEAVY_SEAM.length;
        for (i = 0; i < n; i += 2) {
            j = (i + 2) % n;
            ctx.moveTo(HEAVY_SEAM[i], HEAVY_SEAM[i + 1]);
            ctx.lineTo(HEAVY_SEAM[j], HEAVY_SEAM[j + 1]);
        }
        ctx.moveTo(-0.62, -0.3);
        ctx.lineTo(-0.36, -0.1);
        ctx.moveTo(0.62, -0.3);
        ctx.lineTo(0.36, -0.1);
        ctx.moveTo(-0.44, 0.36);
        ctx.lineTo(-0.26, 0.2);
        ctx.moveTo(0.44, 0.36);
        ctx.lineTo(0.26, 0.2);
    }

    function thruster(ctx, x, y, halfW, len, t, phase, seed, rim, c0, c1, c2) {
        // Nozzle housing.
        ctx.fillStyle = '#11161e';
        ctx.beginPath();
        ctx.moveTo(x - halfW, y - halfW * 0.9);
        ctx.lineTo(x + halfW, y - halfW * 0.9);
        ctx.lineTo(x + halfW * 0.78, y + halfW * 0.18);
        ctx.lineTo(x - halfW * 0.78, y + halfW * 0.18);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(150,178,202,0.38)';
        ctx.lineWidth = strokeW(0.01);
        ctx.stroke();

        // Nozzle mouth glow.
        ctx.strokeStyle = rim;
        ctx.lineWidth = strokeW(0.016);
        ctx.beginPath();
        ctx.moveTo(x - halfW * 0.78, y + halfW * 0.12);
        ctx.lineTo(x + halfW * 0.78, y + halfW * 0.12);
        ctx.stroke();

        var flick = 0.7 + 0.3 * Math.sin(t * 21 + phase + seed * 2.3) *
            (0.85 + 0.15 * Math.sin(t * 37.7 + seed * 1.7));
        if (flick < 0.28) flick = 0.28;
        var jl = len * flick;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        var jg = ctx.createLinearGradient(0, y, 0, y + jl);
        jg.addColorStop(0, c0);
        jg.addColorStop(0.38, c1);
        jg.addColorStop(1, c2);
        ctx.fillStyle = jg;
        ctx.beginPath();
        ctx.moveTo(x - halfW * 0.62, y);
        ctx.lineTo(x + halfW * 0.62, y);
        ctx.lineTo(x + halfW * 0.16, y + jl);
        ctx.lineTo(x - halfW * 0.16, y + jl);
        ctx.closePath();
        ctx.fill();

        var jg2 = ctx.createLinearGradient(0, y, 0, y + jl * 0.65);
        jg2.addColorStop(0, 'rgba(255,255,255,0.85)');
        jg2.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = jg2;
        ctx.beginPath();
        ctx.moveTo(x - halfW * 0.28, y);
        ctx.lineTo(x + halfW * 0.28, y);
        ctx.lineTo(x + halfW * 0.06, y + jl * 0.65);
        ctx.lineTo(x - halfW * 0.06, y + jl * 0.65);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
    }

    // ---------------------------------------------------------------------
    // Shared materialisation / hit effects
    // ---------------------------------------------------------------------

    function drawMaterialise(ctx, spawn) {
        if (spawn >= 0.995) return;
        var e = 1 - Math.pow(1 - spawn, 3);
        var a = 1 - spawn;
        a = a * a;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';

        // Expanding containment ring.
        var rr = 0.45 + 1.05 * e;
        ctx.strokeStyle = 'rgba(150,240,255,' + (0.6 * a) + ')';
        ctx.lineWidth = strokeW(0.03 + 0.05 * a);
        ctx.beginPath();
        ctx.arc(0, 0, rr, 0, TAU);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(220,255,255,' + (0.35 * a) + ')';
        ctx.lineWidth = strokeW(0.012);
        ctx.beginPath();
        ctx.arc(0, 0, rr * 0.72, 0, TAU);
        ctx.stroke();

        // Short vertical scan line sweeping across the body.
        var sx = -1.02 + 2.04 * e;
        var vg = ctx.createLinearGradient(0, -0.42, 0, 0.42);
        vg.addColorStop(0, 'rgba(190,255,255,0)');
        vg.addColorStop(0.5, 'rgba(225,255,255,' + (0.85 * a) + ')');
        vg.addColorStop(1, 'rgba(190,255,255,0)');
        ctx.strokeStyle = vg;
        ctx.lineWidth = strokeW(0.03);
        ctx.beginPath();
        ctx.moveTo(sx, -0.42);
        ctx.lineTo(sx, 0.42);
        ctx.stroke();

        // Faint horizontal build beam.
        ctx.strokeStyle = 'rgba(150,240,255,' + (0.18 * a) + ')';
        ctx.lineWidth = strokeW(0.01);
        ctx.beginPath();
        ctx.moveTo(-0.95, 0);
        ctx.lineTo(0.95, 0);
        ctx.stroke();
        ctx.restore();
    }

    function drawHitRing(ctx, flash) {
        var e = 1 - flash;
        var a = clamp(flash, 0, 1);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        var rr = 0.72 + 1.15 * e;
        ctx.strokeStyle = 'rgba(255,255,255,' + (0.78 * a) + ')';
        ctx.lineWidth = strokeW(0.02 + 0.022 * a);
        ctx.beginPath();
        ctx.arc(0, 0, rr, 0, TAU);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(140,235,255,' + (0.45 * a * a) + ')';
        ctx.lineWidth = strokeW(0.012);
        ctx.beginPath();
        ctx.arc(0, 0, rr * 1.18, 0, TAU);
        ctx.stroke();
        ctx.restore();
    }

    function flashSilhouette(ctx, pts, flash, amount) {
        if (flash <= 0.01) return;
        var prev = ctx.globalAlpha;
        ctx.globalAlpha = prev * clamp(flash * amount, 0, 1);
        ctx.fillStyle = '#ffffff';
        pathPoly(ctx, pts);
        ctx.fill();
        ctx.globalAlpha = prev;
    }

    // ---------------------------------------------------------------------
    // Drone — light attack platform
    // ---------------------------------------------------------------------

    function drawDroneGyros(ctx, t, phase) {
        var rotA = t * 0.85 + phase;
        var rotB = -t * 0.62 - phase * 0.7;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        // Ghost orbital tracks.
        ctx.strokeStyle = 'rgba(90,210,255,0.10)';
        ctx.lineWidth = strokeW(0.012);
        strokeEllipse(ctx, 0, -0.02, 1.08, 0.5, rotA, 0, TAU);
        ctx.strokeStyle = 'rgba(80,180,255,0.07)';
        strokeEllipse(ctx, 0, -0.02, 0.62, 0.94, rotB, 0, TAU);

        // Active dashed bands rotating at different rates.
        if (ctx.setLineDash) ctx.setLineDash([0.42, 0.36]);
        ctx.lineDashOffset = -t * 0.5;
        ctx.strokeStyle = 'rgba(120,240,255,0.5)';
        ctx.lineWidth = strokeW(0.024);
        strokeEllipse(ctx, 0, -0.02, 1.08, 0.5, rotA, 0, TAU);

        if (ctx.setLineDash) ctx.setLineDash([0.3, 0.42]);
        ctx.lineDashOffset = t * 0.38;
        ctx.strokeStyle = 'rgba(90,210,255,0.35)';
        ctx.lineWidth = strokeW(0.016);
        strokeEllipse(ctx, 0, -0.02, 0.62, 0.94, rotB, 0, TAU);
        ctx.restore();
    }

    function drawDrone(ctx, t, phase, tilt, flash) {
        var pulse = 0.5 + 0.5 * Math.sin(t * 3.1 + phase);

        ctx.save();
        ctx.rotate(tilt * 0.13 + Math.sin(t * 1.2 + phase) * 0.012);

        radialGlow(ctx, 0, 0.02, 0.05, 1.55,
            'rgba(70,215,255,0.15)', 'rgba(35,140,235,0.05)', 'rgba(20,100,220,0)');

        drawDroneGyros(ctx, t, phase);

        // Wings.
        var wg = ctx.createLinearGradient(0, -0.32, 0, 0.34);
        wg.addColorStop(0, '#66788f');
        wg.addColorStop(0.5, '#35404e');
        wg.addColorStop(1, '#141b25');
        ctx.fillStyle = wg;
        pathPoly(ctx, DRONE_WING_L);
        ctx.fill();
        pathPoly(ctx, DRONE_WING_R);
        ctx.fill();

        // Inset bevel plates on the wings.
        ctx.fillStyle = 'rgba(140,170,200,0.14)';
        pathPoly(ctx, DRONE_PLATE_L);
        ctx.fill();
        pathPoly(ctx, DRONE_PLATE_R);
        ctx.fill();

        ctx.strokeStyle = 'rgba(6,10,16,0.75)';
        ctx.lineWidth = strokeW(0.014);
        pathPoly(ctx, DRONE_WING_L);
        ctx.stroke();
        pathPoly(ctx, DRONE_WING_R);
        ctx.stroke();

        // Leading-edge bevels and trailing shadow lines.
        ctx.strokeStyle = 'rgba(168,196,220,0.4)';
        ctx.lineWidth = strokeW(0.012);
        ctx.beginPath();
        ctx.moveTo(-0.18, -0.37);
        ctx.lineTo(-0.98, -0.09);
        ctx.moveTo(0.18, -0.37);
        ctx.lineTo(0.98, -0.09);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(3,7,12,0.6)';
        ctx.beginPath();
        ctx.moveTo(-0.24, 0.29);
        ctx.lineTo(-0.84, 0.22);
        ctx.moveTo(0.24, 0.29);
        ctx.lineTo(0.84, 0.22);
        ctx.stroke();

        // Wing panel seams.
        ctx.strokeStyle = 'rgba(16,26,38,0.75)';
        ctx.lineWidth = strokeW(0.009);
        ctx.beginPath();
        ctx.moveTo(-0.38, -0.28);
        ctx.lineTo(-0.38, 0.22);
        ctx.moveTo(0.38, -0.28);
        ctx.lineTo(0.38, 0.22);
        ctx.moveTo(-0.64, -0.16);
        ctx.lineTo(-0.64, 0.24);
        ctx.moveTo(0.64, -0.16);
        ctx.lineTo(0.64, 0.24);
        ctx.stroke();

        // Cyan edge lighting.
        edgeLight(ctx, -0.3, -0.3, -0.94, -0.1);
        edgeLight(ctx, 0.3, -0.3, 0.94, -0.1);
        edgeLight(ctx, -0.24, 0.3, -0.84, 0.25);
        edgeLight(ctx, 0.24, 0.3, 0.84, 0.25);

        // Wingtip lamps.
        ctx.fillStyle = 'rgba(80,230,255,0.16)';
        ctx.beginPath();
        ctx.arc(-0.97, -0.08, 0.068, 0, TAU);
        ctx.arc(0.97, -0.08, 0.068, 0, TAU);
        ctx.fill();
        ctx.fillStyle = 'rgba(190,255,255,0.95)';
        ctx.beginPath();
        ctx.arc(-0.97, -0.08, 0.022, 0, TAU);
        ctx.arc(0.97, -0.08, 0.022, 0, TAU);
        ctx.fill();

        // Fuselage.
        var hg = ctx.createLinearGradient(0, -0.95, 0, 0.6);
        hg.addColorStop(0, '#71849a');
        hg.addColorStop(0.3, '#455267');
        hg.addColorStop(0.62, '#26303d');
        hg.addColorStop(1, '#111821');
        ctx.fillStyle = hg;
        pathPoly(ctx, DRONE_HULL);
        ctx.fill();

        // Navy shadow side.
        ctx.fillStyle = 'rgba(7,18,36,0.44)';
        ctx.beginPath();
        ctx.moveTo(0.02, -0.88);
        ctx.lineTo(0.2, -0.62);
        ctx.lineTo(0.3, -0.12);
        ctx.lineTo(0.26, 0.34);
        ctx.lineTo(0.12, 0.56);
        ctx.lineTo(0.02, 0.56);
        ctx.closePath();
        ctx.fill();
        // Sunken lower deck.
        ctx.fillStyle = 'rgba(3,8,16,0.34)';
        ctx.beginPath();
        ctx.moveTo(-0.24, 0.06);
        ctx.lineTo(0.24, 0.06);
        ctx.lineTo(0.2, 0.34);
        ctx.lineTo(0.08, 0.54);
        ctx.lineTo(-0.08, 0.54);
        ctx.lineTo(-0.2, 0.34);
        ctx.closePath();
        ctx.fill();

        // Fuselage bevel + panel breaks.
        pathPoly(ctx, DRONE_HULL);
        ctx.strokeStyle = 'rgba(170,200,225,0.32)';
        ctx.lineWidth = strokeW(0.012);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(8,14,22,0.7)';
        ctx.lineWidth = strokeW(0.011);
        ctx.beginPath();
        ctx.moveTo(-0.23, -0.34);
        ctx.lineTo(0.23, -0.34);
        ctx.moveTo(-0.26, 0.16);
        ctx.lineTo(0.26, 0.16);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(150,180,205,0.18)';
        ctx.lineWidth = strokeW(0.008);
        ctx.beginPath();
        ctx.moveTo(-0.23, -0.375);
        ctx.lineTo(0.23, -0.375);
        ctx.stroke();

        // Raised nose facet and sunken side plates.
        ctx.fillStyle = 'rgba(198,222,246,0.18)';
        pathPoly(ctx, DRONE_NOSE_FACET);
        ctx.fill();
        ctx.strokeStyle = 'rgba(8,14,22,0.5)';
        ctx.lineWidth = strokeW(0.009);
        pathPoly(ctx, DRONE_NOSE_FACET);
        ctx.stroke();

        ctx.fillStyle = 'rgba(9,20,35,0.32)';
        ctx.beginPath();
        ctx.moveTo(0.05, -0.38);
        ctx.lineTo(0.24, -0.15);
        ctx.lineTo(0.2, 0.24);
        ctx.lineTo(0.06, 0.35);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(-0.05, -0.38);
        ctx.lineTo(-0.24, -0.15);
        ctx.lineTo(-0.2, 0.24);
        ctx.lineTo(-0.06, 0.35);
        ctx.closePath();
        ctx.fill();

        // Tail vents.
        ctx.strokeStyle = 'rgba(4,8,14,0.6)';
        ctx.lineWidth = strokeW(0.008);
        ctx.beginPath();
        ctx.moveTo(-0.05, 0.4);
        ctx.lineTo(-0.05, 0.49);
        ctx.moveTo(0, 0.4);
        ctx.lineTo(0, 0.49);
        ctx.moveTo(0.05, 0.4);
        ctx.lineTo(0.05, 0.49);
        ctx.stroke();

        // Nose edge lights.
        edgeLight(ctx, 0, -0.9, 0.19, -0.63);
        edgeLight(ctx, 0, -0.9, -0.19, -0.63);

        // Thrusters.
        thruster(ctx, -0.3, 0.34, 0.12, 0.5, t, phase, 1,
            'rgba(120,235,255,0.7)', 'rgba(190,255,255,0.85)', 'rgba(70,220,255,0.4)', 'rgba(40,170,255,0)');
        thruster(ctx, 0.3, 0.34, 0.12, 0.5, t, phase, 2,
            'rgba(120,235,255,0.7)', 'rgba(190,255,255,0.85)', 'rgba(70,220,255,0.4)', 'rgba(40,170,255,0)');

        // Sensor core.
        ctx.fillStyle = '#0a131d';
        ctx.beginPath();
        ctx.arc(0, 0.02, 0.27, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = 'rgba(125,148,172,0.4)';
        ctx.lineWidth = strokeW(0.012);
        ctx.stroke();

        var ga = ctx.globalAlpha;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = ga * (0.55 + 0.45 * pulse);
        radialGlow(ctx, 0, 0.02, 0.02, 0.55, CY0, CY1, CY2);
        ctx.restore();

        ctx.strokeStyle = 'rgba(140,246,255,0.9)';
        ctx.lineWidth = strokeW(0.014);
        ctx.beginPath();
        ctx.arc(0, 0.02, 0.2, 0, TAU);
        ctx.stroke();
        ctx.fillStyle = 'rgba(225,255,255,0.96)';
        ctx.beginPath();
        ctx.arc(0, 0.02, 0.075, 0, TAU);
        ctx.fill();

        // Antenna.
        ctx.strokeStyle = 'rgba(150,172,194,0.8)';
        ctx.lineWidth = strokeW(0.011);
        ctx.beginPath();
        ctx.moveTo(0.22, -0.55);
        ctx.lineTo(0.34, -0.96);
        ctx.stroke();
        ctx.fillStyle = 'rgba(90,225,255,0.18)';
        ctx.beginPath();
        ctx.arc(0.34, -0.98, 0.07, 0, TAU);
        ctx.fill();
        ctx.fillStyle = 'rgba(200,255,255,0.95)';
        ctx.beginPath();
        ctx.arc(0.34, -0.98, 0.026, 0, TAU);
        ctx.fill();

        // Foreground gyro pass for depth.
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = 'rgba(170,245,255,0.5)';
        ctx.lineWidth = strokeW(0.02);
        strokeEllipse(ctx, 0, -0.02, 1.08, 0.5, t * 0.85 + phase,
            Math.PI * 0.2, Math.PI * 0.8);
        ctx.restore();

        flashSilhouette(ctx, DRONE_HULL, flash, 0.85);
        flashSilhouette(ctx, DRONE_WING_L, flash, 0.85);
        flashSilhouette(ctx, DRONE_WING_R, flash, 0.85);

        ctx.restore();
    }

    // ---------------------------------------------------------------------
    // Heavy — armoured assault drone
    // ---------------------------------------------------------------------

    function drawShieldRing(ctx, t, phase) {
        var rot = t * 0.28 + phase;
        var r = 1.15;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        ctx.strokeStyle = 'rgba(255,130,50,0.11)';
        ctx.lineWidth = strokeW(0.06);
        ctx.beginPath();
        for (var i = 0; i < 6; i++) {
            var a0 = rot + i * TAU / 6;
            ctx.moveTo(Math.cos(a0) * r, Math.sin(a0) * r);
            ctx.arc(0, 0, r, a0, a0 + TAU / 6 - 0.42);
        }
        ctx.stroke();

        ctx.strokeStyle = 'rgba(255,182,102,0.5)';
        ctx.lineWidth = strokeW(0.024);
        ctx.stroke();

        ctx.fillStyle = 'rgba(255,222,172,0.7)';
        ctx.beginPath();
        for (i = 0; i < 6; i++) {
            a0 = rot + i * TAU / 6;
            ctx.moveTo(Math.cos(a0) * r + 0.028, Math.sin(a0) * r);
            ctx.arc(Math.cos(a0) * r, Math.sin(a0) * r, 0.028, 0, TAU);
        }
        ctx.fill();
        ctx.restore();
    }

    function drawHpArc(ctx, ratio) {
        var r = 1.36;
        ratio = clamp(ratio, 0, 1);

        ctx.save();
        ctx.lineCap = 'round';

        ctx.strokeStyle = 'rgba(10,12,16,0.55)';
        ctx.lineWidth = strokeW(0.024);
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, TAU);
        ctx.stroke();

        if (ratio > 0.001) {
            var a0 = -Math.PI / 2;
            var a1 = a0 + TAU * ratio;
            var col = ratio > 0.5 ? 'rgba(255,176,76,0.95)'
                : ratio > 0.25 ? 'rgba(255,128,48,0.95)'
                    : 'rgba(255,72,62,0.96)';
            var glowCol = ratio > 0.5 ? 'rgba(255,176,76,0.16)'
                : ratio > 0.25 ? 'rgba(255,128,48,0.16)'
                    : 'rgba(255,72,62,0.2)';
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.strokeStyle = glowCol;
            ctx.lineWidth = strokeW(0.06);
            ctx.beginPath();
            ctx.arc(0, 0, r, a0, a1);
            ctx.stroke();
            ctx.restore();

            ctx.strokeStyle = col;
            ctx.lineWidth = strokeW(0.024);
            ctx.beginPath();
            ctx.arc(0, 0, r, a0, a1);
            ctx.stroke();
        }
        ctx.restore();
    }

    function drawHeavy(ctx, t, phase, tilt, flash, hpRatio, damaged) {
        var pulse = 0.5 + 0.5 * Math.sin(t * 2.2 + phase);

        ctx.save();
        ctx.rotate(tilt * 0.06 + Math.sin(t * 0.9 + phase) * 0.008);

        radialGlow(ctx, 0, 0.02, 0.1, 1.45,
            'rgba(255,140,55,0.15)', 'rgba(220,110,40,0.05)', 'rgba(180,80,25,0)');

        drawShieldRing(ctx, t, phase);

        // Hull.
        var hg = ctx.createLinearGradient(0, -0.95, 0, 0.85);
        hg.addColorStop(0, '#5b5142');
        hg.addColorStop(0.32, '#3a332a');
        hg.addColorStop(0.68, '#211d17');
        hg.addColorStop(1, '#101010');
        ctx.fillStyle = hg;
        pathPoly(ctx, HEAVY_HULL);
        ctx.fill();

        // Navy shadow side.
        ctx.fillStyle = 'rgba(0,0,0,0.34)';
        ctx.beginPath();
        ctx.moveTo(0, -0.9);
        ctx.lineTo(0.72, -0.5);
        ctx.lineTo(0.92, 0.16);
        ctx.lineTo(0.6, 0.62);
        ctx.lineTo(0, 0.78);
        ctx.closePath();
        ctx.fill();
        // Sunlit top shoulder band.
        ctx.fillStyle = 'rgba(255,240,210,0.1)';
        ctx.beginPath();
        ctx.moveTo(0, -0.9);
        ctx.lineTo(0.72, -0.5);
        ctx.lineTo(0.51, -0.43);
        ctx.lineTo(0, -0.77);
        ctx.lineTo(-0.51, -0.43);
        ctx.lineTo(-0.72, -0.5);
        ctx.closePath();
        ctx.fill();

        pathPoly(ctx, HEAVY_HULL);
        ctx.strokeStyle = 'rgba(5,4,3,0.75)';
        ctx.lineWidth = strokeW(0.016);
        ctx.stroke();

        // Armour plate.
        var pg = ctx.createLinearGradient(0, -0.78, 0, 0.7);
        pg.addColorStop(0, '#6d604c');
        pg.addColorStop(0.45, '#4a4033');
        pg.addColorStop(1, '#2a241c');
        ctx.fillStyle = pg;
        pathPoly(ctx, HEAVY_PLATE);
        ctx.fill();
        pathPoly(ctx, HEAVY_PLATE);
        ctx.strokeStyle = 'rgba(10,8,6,0.7)';
        ctx.lineWidth = strokeW(0.014);
        ctx.stroke();

        // Plate top bevel.
        ctx.strokeStyle = 'rgba(222,198,152,0.32)';
        ctx.lineWidth = strokeW(0.012);
        ctx.beginPath();
        ctx.moveTo(-0.59, -0.41);
        ctx.lineTo(0, -0.74);
        ctx.lineTo(0.59, -0.41);
        ctx.stroke();

        // Emissive seams, batched into one dark groove and two glow strokes.
        ctx.strokeStyle = 'rgba(20,10,4,0.8)';
        ctx.lineWidth = strokeW(0.04);
        heavySeamPath(ctx);
        ctx.stroke();

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(255,120,40,0.14)';
        ctx.lineWidth = strokeW(0.055);
        heavySeamPath(ctx);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,178,92,0.72)';
        ctx.lineWidth = strokeW(0.015);
        ctx.stroke();
        ctx.restore();

        // Rivets, batched.
        var i;
        ctx.fillStyle = 'rgba(8,6,4,0.8)';
        ctx.beginPath();
        for (i = 0; i < HEAVY_RIVETS.length; i += 2) {
            ctx.moveTo(HEAVY_RIVETS[i] + 0.03, HEAVY_RIVETS[i + 1]);
            ctx.arc(HEAVY_RIVETS[i], HEAVY_RIVETS[i + 1], 0.03, 0, TAU);
        }
        ctx.fill();
        ctx.fillStyle = 'rgba(224,202,160,0.4)';
        ctx.beginPath();
        for (i = 0; i < HEAVY_RIVETS.length; i += 2) {
            ctx.moveTo(HEAVY_RIVETS[i] - 0.008 + 0.012, HEAVY_RIVETS[i + 1] - 0.008);
            ctx.arc(HEAVY_RIVETS[i] - 0.008, HEAVY_RIVETS[i + 1] - 0.008, 0.012, 0, TAU);
        }
        ctx.fill();

        // Heavy thrusters.
        thruster(ctx, -0.4, 0.56, 0.13, 0.6, t, phase, 1.7,
            'rgba(255,180,90,0.8)', 'rgba(255,244,210,0.9)', 'rgba(255,150,55,0.45)', 'rgba(255,90,15,0)');
        thruster(ctx, 0.4, 0.56, 0.13, 0.6, t, phase, 3.1,
            'rgba(255,180,90,0.8)', 'rgba(255,244,210,0.9)', 'rgba(255,150,55,0.45)', 'rgba(255,90,15,0)');

        // Core.
        ctx.fillStyle = '#1a120a';
        ctx.beginPath();
        ctx.arc(0, 0, 0.4, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,170,80,0.45)';
        ctx.lineWidth = strokeW(0.018);
        ctx.stroke();

        var ga = ctx.globalAlpha;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = ga * (0.6 + 0.4 * pulse);
        radialGlow(ctx, 0, 0, 0.02, 0.64, OR0, OR1, OR2);
        ctx.restore();

        ctx.strokeStyle = 'rgba(255,200,130,0.95)';
        ctx.lineWidth = strokeW(0.016);
        ctx.beginPath();
        ctx.arc(0, 0, 0.235, 0, TAU);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,150,70,0.55)';
        ctx.lineWidth = strokeW(0.011);
        ctx.beginPath();
        ctx.moveTo(Math.cos(0.4) * 0.3, Math.sin(0.4) * 0.3);
        ctx.arc(0, 0, 0.3, 0.4, 2.2);
        ctx.moveTo(Math.cos(3.6) * 0.3, Math.sin(3.6) * 0.3);
        ctx.arc(0, 0, 0.3, 3.6, 5.4);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,250,235,0.95)';
        ctx.beginPath();
        ctx.arc(0, 0, 0.085, 0, TAU);
        ctx.fill();

        // Cooling vents under the core.
        ctx.strokeStyle = 'rgba(16,10,5,0.8)';
        ctx.lineWidth = strokeW(0.016);
        ctx.beginPath();
        ctx.moveTo(-0.17, 0.35);
        ctx.lineTo(-0.17, 0.44);
        ctx.moveTo(0, 0.38);
        ctx.lineTo(0, 0.47);
        ctx.moveTo(0.17, 0.35);
        ctx.lineTo(0.17, 0.44);
        ctx.stroke();

        if (damaged) drawHpArc(ctx, hpRatio);

        flashSilhouette(ctx, HEAVY_HULL, flash, 0.8);

        ctx.restore();
    }

    // ---------------------------------------------------------------------
    // Bullseye — holographic scoring disc
    // ---------------------------------------------------------------------

    function drawBullseye(ctx, t, phase, tilt, flash) {
        var flick = 0.87 + 0.08 * Math.sin(t * 8.3 + phase) +
            0.05 * Math.sin(t * 2.1 + phase * 0.7);
        if (flick < 0.72) flick = 0.72;

        ctx.save();
        ctx.rotate(tilt * 0.04);

        var baseAlpha = ctx.globalAlpha;
        ctx.globalAlpha = baseAlpha * flick;

        radialGlow(ctx, 0, 0, 0.55, 1.4,
            'rgba(70,225,255,0.17)', 'rgba(40,160,230,0.05)', 'rgba(20,120,220,0)');

        // Holographic body.
        var dg = ctx.createRadialGradient(0, 0, 0.05, 0, 0, 1);
        dg.addColorStop(0, 'rgba(6,20,36,0.72)');
        dg.addColorStop(0.62, 'rgba(10,38,54,0.68)');
        dg.addColorStop(1, 'rgba(34,120,150,0.5)');
        ctx.fillStyle = dg;
        ctx.beginPath();
        ctx.arc(0, 0, 1, 0, TAU);
        ctx.fill();

        // Scoring bands.
        ctx.fillStyle = 'rgba(255,70,90,0.1)';
        ctx.beginPath();
        ctx.arc(0, 0, 0.8, 0, TAU);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,150,50,0.1)';
        ctx.beginPath();
        ctx.arc(0, 0, 0.52, 0, TAU);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,205,90,0.16)';
        ctx.beginPath();
        ctx.arc(0, 0, 0.26, 0, TAU);
        ctx.fill();

        // Scanlines + vertical flicker band, clipped to the disc.
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, 0.99, 0, TAU);
        ctx.clip();

        ctx.strokeStyle = 'rgba(150,240,255,0.07)';
        ctx.lineWidth = strokeW(0.014);
        ctx.beginPath();
        var step = 0.085;
        var off = (t * 0.05 + phase * 0.02) % step;
        for (var y = -1 + off; y < 1; y += step) {
            var half = Math.sqrt(Math.max(0, 1 - y * y)) * 0.995;
            ctx.moveTo(-half, y);
            ctx.lineTo(half, y);
        }
        ctx.stroke();

        var bx = Math.sin(t * 0.9 + phase) * 0.72;
        var bg = ctx.createLinearGradient(bx - 0.13, 0, bx + 0.13, 0);
        bg.addColorStop(0, 'rgba(180,255,255,0)');
        bg.addColorStop(0.5, 'rgba(190,255,255,0.09)');
        bg.addColorStop(1, 'rgba(180,255,255,0)');
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = bg;
        ctx.fillRect(bx - 0.13, -1, 0.26, 2);
        ctx.restore();

        // Rings.
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        ring(ctx, 0.99, 'rgba(110,230,255,0.14)', 0.09);
        ring(ctx, 0.965, 'rgba(185,250,255,0.9)', 0.028);
        ring(ctx, 0.82, 'rgba(200,250,255,0.65)', 0.016);
        ring(ctx, 0.66, 'rgba(255,92,104,0.88)', 0.024);
        ring(ctx, 0.55, 'rgba(255,80,92,0.5)', 0.013);
        ring(ctx, 0.4, 'rgba(255,192,82,0.9)', 0.02);
        ring(ctx, 0.3, 'rgba(255,216,122,0.8)', 0.013);

        ctx.save();
        ctx.globalAlpha = ctx.globalAlpha * (0.75 + 0.25 * flick);
        radialGlow(ctx, 0, 0, 0.01, 0.22,
            'rgba(255,246,212,0.92)', 'rgba(255,200,90,0.45)', 'rgba(255,160,40,0)');
        ctx.restore();

        ctx.fillStyle = 'rgba(255,250,230,0.96)';
        ctx.beginPath();
        ctx.arc(0, 0, 0.055, 0, TAU);
        ctx.fill();
        ctx.restore();

        // Specular arc.
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = strokeW(0.018);
        ctx.beginPath();
        ctx.arc(0, 0, 0.9, Math.PI * 1.02, Math.PI * 1.55);
        ctx.stroke();

        // Cardinal tick marks.
        ctx.strokeStyle = 'rgba(215,250,255,0.82)';
        ctx.lineWidth = strokeW(0.02);
        ctx.beginPath();
        ctx.moveTo(0, -1.02);
        ctx.lineTo(0, -1.13);
        ctx.moveTo(1.02, 0);
        ctx.lineTo(1.13, 0);
        ctx.moveTo(0, 1.02);
        ctx.lineTo(0, 1.13);
        ctx.moveTo(-1.02, 0);
        ctx.lineTo(-1.13, 0);
        ctx.stroke();

        // Minor diagonal ticks.
        ctx.strokeStyle = 'rgba(150,230,255,0.45)';
        ctx.lineWidth = strokeW(0.012);
        ctx.beginPath();
        for (var k = 0; k < 4; k++) {
            var ang = Math.PI * 0.25 + k * Math.PI * 0.5;
            var ca = Math.cos(ang);
            var sa = Math.sin(ang);
            ctx.moveTo(ca * 1.03, sa * 1.03);
            ctx.lineTo(ca * 1.09, sa * 1.09);
        }
        ctx.stroke();

        // Rotating dashed outer ring.
        ctx.save();
        if (ctx.setLineDash) ctx.setLineDash([0.13, 0.1]);
        ctx.lineDashOffset = -t * 0.42 - phase * 0.1;
        ctx.strokeStyle = 'rgba(120,235,255,0.55)';
        ctx.lineWidth = strokeW(0.026);
        ctx.beginPath();
        ctx.arc(0, 0, 1.1, 0, TAU);
        ctx.stroke();
        ctx.restore();

        // White hit fill on the disc.
        if (flash > 0.01) {
            var prev = ctx.globalAlpha;
            ctx.globalAlpha = prev * clamp(flash * 0.8, 0, 1);
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(0, 0, 0.99, 0, TAU);
            ctx.fill();
            ctx.globalAlpha = prev;
        }

        ctx.restore();
    }

    // ---------------------------------------------------------------------
    // Gold — rare bonus prism
    // ---------------------------------------------------------------------

    function drawGoldHalo(ctx, t, phase) {
        var rot = -0.22 + Math.sin(t * 0.5 + phase) * 0.06;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = 'rgba(255,210,110,0.16)';
        ctx.lineWidth = strokeW(0.06);
        strokeEllipse(ctx, 0, 0.05, 1.14, 0.3, rot, 0, TAU);
        ctx.strokeStyle = 'rgba(255,235,170,0.6)';
        ctx.lineWidth = strokeW(0.018);
        strokeEllipse(ctx, 0, 0.05, 1.14, 0.3, rot, 0, TAU);

        if (ctx.setLineDash) ctx.setLineDash([0.35, 0.22]);
        ctx.lineDashOffset = 0.15 + t * 0.25;
        ctx.strokeStyle = 'rgba(255,250,220,0.5)';
        ctx.lineWidth = strokeW(0.01);
        strokeEllipse(ctx, 0, 0.05, 1.14, 0.3, rot, 0, TAU);
        ctx.restore();
    }

    function sparklePath(ctx, x, y, len, cross) {
        ctx.moveTo(x - len, y);
        ctx.lineTo(x + len, y);
        ctx.moveTo(x, y - len);
        ctx.lineTo(x, y + len);
        if (cross) {
            var d = len * 0.45;
            ctx.moveTo(x - d, y - d);
            ctx.lineTo(x + d, y + d);
            ctx.moveTo(x + d, y - d);
            ctx.lineTo(x - d, y + d);
        }
    }

    function drawSparkles(ctx, t, phase) {
        var base = ctx.globalAlpha;
        var i, a, ang, rad;

        for (i = 0; i < 7; i++) {
            var tw = 0.5 + 0.5 * Math.sin(t * 2.3 + phase + i * 1.7);
            a = tw * tw;
            ang = phase * 0.6 + i * (TAU / 7) + t * 0.35 +
                Math.sin(t * 0.7 + i) * 0.15;
            rad = 1.14 + 0.18 * Math.sin(t * 1.3 + i * 2.1 + phase);
            _spX[i] = Math.cos(ang) * rad;
            _spY[i] = Math.sin(ang) * rad * 0.86;
            _spA[i] = a;
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        ctx.lineWidth = strokeW(0.012);

        // Bright stars.
        ctx.globalAlpha = base * 0.9;
        ctx.strokeStyle = 'rgba(255,246,205,0.95)';
        ctx.beginPath();
        for (i = 0; i < 7; i++) {
            if (_spA[i] > 0.45) {
                sparklePath(ctx, _spX[i], _spY[i], 0.035 + 0.07 * _spA[i], true);
            }
        }
        ctx.stroke();

        // Dim stars.
        ctx.globalAlpha = base * 0.34;
        ctx.strokeStyle = 'rgba(255,235,170,0.9)';
        ctx.beginPath();
        for (i = 0; i < 7; i++) {
            if (_spA[i] <= 0.45) {
                sparklePath(ctx, _spX[i], _spY[i], 0.035 + 0.07 * _spA[i], false);
            }
        }
        ctx.stroke();

        // Hot cores.
        ctx.globalAlpha = base * 0.9;
        ctx.fillStyle = 'rgba(255,255,240,0.95)';
        ctx.beginPath();
        for (i = 0; i < 7; i++) {
            if (_spA[i] > 0.6) {
                ctx.moveTo(_spX[i] + 0.018, _spY[i]);
                ctx.arc(_spX[i], _spY[i], 0.018, 0, TAU);
            }
        }
        ctx.fill();
        ctx.restore();
    }

    function drawGold(ctx, t, phase, tilt, flash) {
        var pulse = 0.5 + 0.5 * Math.sin(t * 2.6 + phase);

        ctx.save();
        ctx.rotate(tilt * 0.16 + Math.sin(t * 0.8 + phase) * 0.03);

        radialGlow(ctx, 0, 0, 0.05, 1.6,
            'rgba(255,225,140,0.2)', 'rgba(255,180,70,0.07)', 'rgba(255,140,40,0)');

        drawGoldHalo(ctx, t, phase);

        // Gem base (the facets cover it; the fill guards the silhouette).
        ctx.fillStyle = '#c89a37';
        pathPoly(ctx, GOLD_GEM);
        ctx.fill();

        // Facets from an off-centre light origin.
        var cx = 0;
        var cy = 0.02;
        var i;
        for (i = 0; i < 8; i++) {
            var j = (i + 1) % 8;
            ctx.fillStyle = GOLD_FACETS[i];
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(GOLD_GEM[i * 2], GOLD_GEM[i * 2 + 1]);
            ctx.lineTo(GOLD_GEM[j * 2], GOLD_GEM[j * 2 + 1]);
            ctx.closePath();
            ctx.fill();
        }

        // Cohesive shading + iridescent sheen, clipped to the gem.
        ctx.save();
        pathPoly(ctx, GOLD_GEM);
        ctx.clip();

        var sg = ctx.createLinearGradient(-0.7, -1, 0.7, 0.9);
        sg.addColorStop(0, 'rgba(255,255,255,0.3)');
        sg.addColorStop(0.45, 'rgba(255,255,255,0)');
        sg.addColorStop(1, 'rgba(60,30,0,0.36)');
        ctx.fillStyle = sg;
        ctx.fillRect(-1, -1.1, 2, 2.2);

        ctx.globalCompositeOperation = 'lighter';
        var ir = ctx.createLinearGradient(-0.8, 0.6, 0.8, -0.6);
        ir.addColorStop(0, 'rgba(90,255,230,0)');
        ir.addColorStop(0.35, 'rgba(90,255,230,0.1)');
        ir.addColorStop(0.55, 'rgba(255,140,255,0.1)');
        ir.addColorStop(1, 'rgba(255,140,255,0)');
        ctx.fillStyle = ir;
        ctx.fillRect(-1, -1.1, 2, 2.2);
        ctx.restore();

        // Facet edges.
        ctx.strokeStyle = 'rgba(90,58,12,0.35)';
        ctx.lineWidth = strokeW(0.012);
        ctx.beginPath();
        for (i = 0; i < 8; i++) {
            ctx.moveTo(cx, cy);
            ctx.lineTo(GOLD_GEM[i * 2], GOLD_GEM[i * 2 + 1]);
        }
        ctx.stroke();

        pathPoly(ctx, GOLD_GEM);
        ctx.strokeStyle = 'rgba(255,246,200,0.55)';
        ctx.lineWidth = strokeW(0.016);
        ctx.stroke();

        // Table facet near the point.
        ctx.fillStyle = 'rgba(255,246,208,0.35)';
        ctx.beginPath();
        ctx.moveTo(-0.19, -0.62);
        ctx.lineTo(0.19, -0.62);
        ctx.lineTo(0.28, -0.3);
        ctx.lineTo(-0.28, -0.3);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,250,220,0.35)';
        ctx.lineWidth = strokeW(0.009);
        ctx.stroke();

        // Specular streaks.
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = 'rgba(255,255,255,0.5)';
        fillEllipse(ctx, -0.3, -0.52, 0.085, 0.24, -0.5);
        ctx.fillStyle = 'rgba(255,255,255,0.26)';
        fillEllipse(ctx, 0.34, 0.22, 0.05, 0.16, -0.4);
        ctx.restore();

        // White-gold core.
        var ga = ctx.globalAlpha;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = ga * (0.7 + 0.3 * pulse);
        radialGlow(ctx, 0, 0.02, 0.01, 0.4, GD0, GD1, GD2);
        ctx.restore();

        ctx.strokeStyle = 'rgba(255,232,156,0.7)';
        ctx.lineWidth = strokeW(0.011);
        ctx.beginPath();
        ctx.arc(0, 0.02, 0.1, 0, TAU);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,246,0.96)';
        ctx.beginPath();
        ctx.arc(0, 0.02, 0.055, 0, TAU);
        ctx.fill();

        // Foreground half of the halo.
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = 'rgba(255,220,130,0.3)';
        ctx.lineWidth = strokeW(0.02);
        strokeEllipse(ctx, 0, 0.05, 1.14, 0.3, -0.22,
            Math.PI * 0.15, Math.PI * 0.85);
        ctx.restore();

        drawSparkles(ctx, t, phase);

        flashSilhouette(ctx, GOLD_GEM, flash, 0.85);

        ctx.restore();
    }

    // ---------------------------------------------------------------------
    // Long-range fallback
    // ---------------------------------------------------------------------

    function drawBlob(ctx, type, flash) {
        var body = '#2a3646';
        var core = 'rgba(120,225,255,0.9)';
        var coreR = 0.34;
        if (type === 'heavy') {
            body = '#4a3a26';
            core = 'rgba(255,160,70,0.95)';
        } else if (type === 'gold') {
            body = '#c89a37';
            core = 'rgba(255,245,205,0.95)';
            coreR = 0.4;
        } else if (type === 'bullseye') {
            body = 'rgba(20,60,80,0.85)';
            core = 'rgba(255,210,110,0.95)';
            coreR = 0.42;
        }

        ctx.fillStyle = body;
        ctx.beginPath();
        ctx.arc(0, 0, 0.9, 0, TAU);
        ctx.fill();
        ctx.fillStyle = core;
        ctx.beginPath();
        ctx.arc(0, 0, coreR, 0, TAU);
        ctx.fill();

        if (flash > 0.01) {
            var prev = ctx.globalAlpha;
            ctx.globalAlpha = prev * clamp(flash * 0.85, 0, 1);
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(0, 0, 0.9, 0, TAU);
            ctx.fill();
            ctx.globalAlpha = prev;
        }
    }

    // ---------------------------------------------------------------------
    // Public API
    // ---------------------------------------------------------------------

    function draw(ctx, view, camera, target, time) {
        if (!ctx || !camera || !target) return;

        var p = SD.project(target.x, target.y, target.z, camera, _proj);
        var v = view || SD.view;
        var near = v && v.near > 0 ? v.near : SD.view.near;

        if (!p.visible || !(p.z > near)) return;
        if (!isNum(p.x) || !isNum(p.y) || !isNum(p.scale)) return;

        var worldR = target.radius;
        if (!isNum(worldR) || worldR <= 0) return;

        var r = worldR * p.scale;
        if (!isNum(r) || r < 0.6) return;

        var vw = v && v.w > 0 ? v.w : SD.view.w;
        var vh = v && v.h > 0 ? v.h : SD.view.h;
        var margin = r * 2 + 16;
        if (vw > 0 && vh > 0 &&
            (p.x < -margin || p.y < -margin || p.x > vw + margin || p.y > vh + margin)) {
            return;
        }

        var spawn = target.spawn === undefined || target.spawn === null
            ? 1 : clamp(target.spawn, 0, 1);
        if (spawn <= 0.001) return;

        var t = isNum(time) ? time : 0;
        var phase = isNum(target.phase) ? target.phase : 0;
        var tilt = isNum(target.tilt) ? clamp(target.tilt, -1, 1) : 0;
        var flash = isNum(target.hitFlash) ? clamp(target.hitFlash, 0, 1) : 0;

        // Atmospheric haze: distant targets lose a little opacity but stay legible.
        var haze = clamp((p.z - 1200) / 5200, 0, 1);
        var alpha = SD.math.easeOutCubic(spawn) * (1 - haze * 0.42);
        if (alpha <= 0.01) return;

        var pop = 0.55 + 0.45 * SD.math.easeOutBack(spawn);
        if (!(pop > 0.05)) pop = 0.05;
        var breathe = 1 + 0.01 * Math.sin(t * 2.2 + phase);
        var R = r * pop * breathe;
        if (!(R > 0.5) || !isNum(R)) return;

        _unitPx = 1 / R;

        ctx.save();
        ctx.globalAlpha = ctx.globalAlpha * alpha;
        ctx.translate(p.x, p.y);
        ctx.scale(R, R);

        if (r < 2.4) {
            drawBlob(ctx, target.type, flash);
        } else {
            var type = target.type;
            if (type === 'heavy') {
                var maxHp = target.maxHp;
                var hp = target.hp;
                var damaged = isNum(maxHp) && maxHp > 0 && isNum(hp) && hp < maxHp - 0.001;
                drawHeavy(ctx, t, phase, tilt, flash,
                    damaged ? hp / maxHp : 0, damaged);
            } else if (type === 'bullseye') {
                drawBullseye(ctx, t, phase, tilt, flash);
            } else if (type === 'gold') {
                drawGold(ctx, t, phase, tilt, flash);
            } else {
                drawDrone(ctx, t, phase, tilt, flash);
            }

            drawMaterialise(ctx, spawn);
            if (flash > 0.01) drawHitRing(ctx, flash);
        }

        ctx.restore();
    }

    function drawShadow(ctx, view, camera, target) {
        if (!ctx || !camera || !target) return;

        var floor = SD.Range.floor;
        var p = SD.project(target.x, floor, target.z, camera, _floor);
        var v = view || SD.view;
        var near = v && v.near > 0 ? v.near : SD.view.near;

        if (!p.visible || !(p.z > near)) return;
        if (!isNum(p.x) || !isNum(p.y) || !isNum(p.scale)) return;

        var worldR = isNum(target.radius) && target.radius > 0 ? target.radius : 40;
        var r = worldR * p.scale;
        if (!isNum(r) || r < 0.8) return;

        var vw = v && v.w > 0 ? v.w : SD.view.w;
        var vh = v && v.h > 0 ? v.h : SD.view.h;
        var margin = r * 3 + 20;
        if (vw > 0 && vh > 0 &&
            (p.x < -margin || p.y < -margin || p.x > vw + margin || p.y > vh + margin)) {
            return;
        }

        var height = target.y - floor;
        if (!isNum(height) || height < 0) height = 0;

        var spawn = target.spawn === undefined || target.spawn === null
            ? 1 : clamp(target.spawn, 0, 1);
        if (spawn <= 0.001) return;

        var nearGround = clamp(1 - height / 1100, 0.05, 1);
        var distance = clamp(1 - (p.z - 200) / 5200, 0.12, 1);
        var a = 0.52 * nearGround * distance * SD.math.easeOutCubic(spawn);
        if (a <= 0.004) return;

        var spread = 1 + height / 900;
        var rx = r * 1.55 * spread;
        var ry = rx * 0.3;

        ctx.save();
        ctx.globalAlpha = ctx.globalAlpha * a;
        ctx.translate(p.x, p.y);
        ctx.scale(1, ry / rx);

        var g = ctx.createRadialGradient(0, 0, rx * 0.08, 0, 0, rx);
        g.addColorStop(0, 'rgba(140,235,255,0.55)');
        g.addColorStop(0.55, 'rgba(70,180,255,0.2)');
        g.addColorStop(1, 'rgba(40,130,255,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, rx, 0, TAU);
        ctx.fill();

        var g2 = ctx.createRadialGradient(0, 0, 0, 0, 0, rx * 0.48);
        g2.addColorStop(0, 'rgba(210,255,255,0.28)');
        g2.addColorStop(1, 'rgba(120,220,255,0)');
        ctx.fillStyle = g2;
        ctx.beginPath();
        ctx.arc(0, 0, rx * 0.48, 0, TAU);
        ctx.fill();

        ctx.restore();
    }

    SD.Targets = {
        draw: draw,
        drawShadow: drawShadow
    };
})(window.SD);
