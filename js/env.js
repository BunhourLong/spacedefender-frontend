/**
 * Space Defender — environment renderer.
 * CONTRACT (owned by js/env.js):
 *
 *   SD.Env.init(view)                       Build caches for the current viewport.
 *   SD.Env.resize(view)                     Rebuild caches after a resize.
 *   SD.Env.draw(ctx, view, camera, time)    Paint the full-screen backdrop.
 *
 * ctx is already scaled to CSS pixels. view: {w,h,cx,cy,f,fov}. camera:
 * {pitch, yaw} in radians. time is seconds since start.
 *
 * Everything is procedural and pre-rendered into DPR-1 offscreen canvases at
 * init/resize; the per-frame path is mostly drawImage plus the live range grid.
 */
window.SD = window.SD || {};
(function (SD) {
    'use strict';

    var M = SD.math || {};
    var TAU = M.TAU || Math.PI * 2;
    var clamp = M.clamp || function (v, min, max) { return v < min ? min : v > max ? max : v; };

    var STAR_SEED = 20263;
    var NEBULA_SEED = 4801;
    var PLANET_SEED = 9137;
    var SHAFT_SEED = 6121;
    var MOTE_COUNT = 34;
    var BRIGHT_COUNT = 8;
    var DEFAULT_CAMERA = { pitch: 0, yaw: 0, x: 0, y: 0, z: 0 };

    var C = {
        ready: false,
        w: 0, h: 0, sc: 1,
        sky: null,
        neb: null, nebW: 0, nebH: 0, nebScale: 1, nebPad: 0,
        stars: [],
        planet: null, planetSize: 0, planetX: 0, planetY: 0,
        shafts: null,
        grade: null,
        band: null, bandH: 0,
        strip: null,
        station: null, stationW: 0, stationH: 0, stationMargin: 0, lights: [],
        bright: [], motes: [],
        glow: null, mote: null
    };

    // ---------------------------------------------------------------------
    // Small helpers
    // ---------------------------------------------------------------------

    function mod(v, n) {
        v %= n;
        return v < 0 ? v + n : v;
    }

    /** Deterministic LCG so the scene never shimmers between frames. */
    function makeRng(seed) {
        var s = seed % 4294967296;
        return function () {
            s = (s * 1664525 + 1013904223) % 4294967296;
            return s / 4294967296;
        };
    }

    function makeCanvas(w, h) {
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.min(4096, Math.round(w)));
        c.height = Math.max(1, Math.min(4096, Math.round(h)));
        return c;
    }

    /** Uniform cache scale so large viewports stay inside canvas limits. */
    function pickScale(w, h, maxPixels) {
        var s = Math.min(1, Math.sqrt(maxPixels / Math.max(1, w * h)));
        s = Math.min(s, 4096 / Math.max(1, w), 4096 / Math.max(1, h));
        if (!(s > 0)) s = 1;
        return Math.max(0.25, s);
    }

    function buildNoise(size, seed) {
        var c = makeCanvas(size, size);
        var g = c.getContext('2d');
        if (!g || !g.createImageData) return null;
        var img;
        try {
            img = g.createImageData(size, size);
        } catch (e) {
            return null;
        }
        var rng = makeRng(seed);
        var data = img.data;
        for (var i = 0; i < data.length; i += 4) {
            data[i] = 255;
            data[i + 1] = 255;
            data[i + 2] = 255;
            data[i + 3] = (rng() * 14) | 0;
        }
        g.putImageData(img, 0, 0);
        return c;
    }

    function makeSprite(size, inner, outer) {
        var c = makeCanvas(size, size);
        var g = c.getContext('2d');
        if (!g) return null;
        var half = size / 2;
        var grad = g.createRadialGradient(half, half, 0, half, half, half);
        grad.addColorStop(0, inner);
        grad.addColorStop(0.35, outer);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, size, size);
        return c;
    }

    /** Builds an ellipse path in the current transform; fill/stroke after restore(). */
    function ellipsePath(g, px, py, rx, ry, rot) {
        if (!(rx > 0) || !(ry > 0)) return;
        g.save();
        g.translate(px, py);
        if (rot) g.rotate(rot);
        g.scale(1, ry / rx);
        g.beginPath();
        g.arc(0, 0, rx, 0, TAU);
        g.restore();
    }

    // ---------------------------------------------------------------------
    // Cached art
    // ---------------------------------------------------------------------

    function buildSprites() {
        C.glow = makeSprite(48, 'rgba(255,255,255,0.9)', 'rgba(200,235,255,0.22)');
        C.mote = makeSprite(32, 'rgba(190,250,250,0.7)', 'rgba(120,220,230,0.16)');
    }

    function buildSky() {
        var s = Math.min(C.sc, 4096 / Math.max(1, C.h * 1.7));
        var sw = Math.max(8, Math.round(C.w * s));
        var sh = Math.max(8, Math.round(C.h * 1.7 * s));
        var c = makeCanvas(sw, sh);
        var g = c.getContext('2d');
        if (!g) return;

        var grad = g.createLinearGradient(0, 0, 0, sh);
        grad.addColorStop(0, '#010208');
        grad.addColorStop(0.34, '#02040a');
        grad.addColorStop(0.58, '#030710');
        grad.addColorStop(0.76, '#051020');
        grad.addColorStop(0.88, '#08202e');
        grad.addColorStop(0.955, '#0c303c');
        grad.addColorStop(1, '#123e47');
        g.fillStyle = grad;
        g.fillRect(0, 0, sw, sh);

        /** @type {Array<[number, number, string, number]>} */
        var bands = [
            [0.36, 0.16, '8,34,48', 0.05],
            [0.52, 0.11, '10,44,58', 0.045],
            [0.68, 0.13, '12,52,64', 0.05],
            [0.82, 0.10, '16,62,72', 0.05]
        ];
        for (var i = 0; i < bands.length; i++) {
            var b = bands[i];
            var y0 = sh * (b[0] - b[1] * 0.5);
            var y1 = sh * (b[0] + b[1] * 0.5);
            var bg = g.createLinearGradient(0, y0, 0, y1);
            bg.addColorStop(0, 'rgba(' + b[2] + ',0)');
            bg.addColorStop(0.5, 'rgba(' + b[2] + ',' + b[3] + ')');
            bg.addColorStop(1, 'rgba(' + b[2] + ',0)');
            g.fillStyle = bg;
            g.fillRect(0, y0, sw, y1 - y0);
        }

        var noise = buildNoise(96, 3319);
        if (noise) {
            var pat = g.createPattern(noise, 'repeat');
            if (pat) {
                g.globalCompositeOperation = 'lighter';
                g.globalAlpha = 0.5;
                g.fillStyle = pat;
                g.fillRect(0, 0, sw, sh);
                g.globalCompositeOperation = 'source-over';
                g.globalAlpha = 1;
            }
        }
        C.sky = c;
    }

    function buildNebula() {
        var ns = Math.max(0.2, C.sc * 0.5);
        var padCss = 72;
        var pad = Math.max(4, Math.round(padCss * ns));
        var cw = Math.max(8, Math.round(C.w * ns) + pad * 2);
        var ch = Math.max(8, Math.round(C.h * ns) + pad * 2);
        var c = makeCanvas(cw, ch);
        var g = c.getContext('2d');
        if (!g) return;

        C.nebW = cw;
        C.nebH = ch;
        C.nebScale = ns;
        C.nebPad = pad / ns;

        var base = Math.min(cw, ch);
        var rng = makeRng(NEBULA_SEED);
        var innerW = cw - pad * 2;
        var innerH = ch - pad * 2;
        var clouds = [
            { x: 0.24, y: 0.24, r: 0.48, el: 0.62, rot: -0.35, c: '34,152,160', a: 0.17 },
            { x: 0.48, y: 0.12, r: 0.38, el: 0.72, rot: 0.5, c: '64,74,172', a: 0.16 },
            { x: 0.38, y: 0.42, r: 0.48, el: 0.48, rot: 0.12, c: '26,112,146', a: 0.12 },
            { x: 0.56, y: 0.30, r: 0.28, el: 0.7, rot: -0.6, c: '138,56,132', a: 0.11 },
            { x: 0.10, y: 0.55, r: 0.34, el: 0.55, rot: 0.9, c: '38,134,152', a: 0.09 }
        ];

        g.globalCompositeOperation = 'lighter';
        for (var i = 0; i < clouds.length; i++) {
            var cl = clouds[i];
            var cxp = pad + cl.x * innerW + (rng() - 0.5) * innerW * 0.08;
            var cyp = pad + cl.y * innerH + (rng() - 0.5) * innerH * 0.08;
            var rr = base * cl.r * (0.85 + rng() * 0.3);
            g.save();
            g.translate(cxp, cyp);
            g.rotate(cl.rot);
            g.scale(1, cl.el);
            var rg = g.createRadialGradient(0, 0, 0, 0, 0, rr);
            rg.addColorStop(0, 'rgba(' + cl.c + ',' + cl.a + ')');
            rg.addColorStop(0.32, 'rgba(' + cl.c + ',' + (cl.a * 0.55).toFixed(3) + ')');
            rg.addColorStop(0.68, 'rgba(' + cl.c + ',' + (cl.a * 0.16).toFixed(3) + ')');
            rg.addColorStop(1, 'rgba(' + cl.c + ',0)');
            g.fillStyle = rg;
            g.beginPath();
            g.arc(0, 0, rr, 0, TAU);
            g.fill();
            g.restore();
        }

        // A couple of thin galactic wisps for structure.
        for (var w = 0; w < 2; w++) {
            var wx = pad + (w ? 0.42 : 0.20) * innerW;
            var wy = pad + (w ? 0.22 : 0.38) * innerH;
            g.save();
            g.translate(wx, wy);
            g.rotate(w ? -0.42 : 0.28);
            g.scale(w ? 2.6 : 3.4, w ? 0.16 : 0.10);
            var wg = g.createRadialGradient(0, 0, 0, 0, 0, base * 0.4);
            wg.addColorStop(0, 'rgba(80,150,190,0.10)');
            wg.addColorStop(0.5, 'rgba(60,110,170,0.04)');
            wg.addColorStop(1, 'rgba(40,80,140,0)');
            g.fillStyle = wg;
            g.beginPath();
            g.arc(0, 0, base * 0.4, 0, TAU);
            g.fill();
            g.restore();
        }

        g.globalCompositeOperation = 'source-over';
        C.neb = c;
    }

    function buildStars() {
        var lw = Math.max(8, Math.round(C.w * C.sc));
        var lh = Math.max(8, Math.round(C.h * C.sc));
        var defs = [
            { count: 180, factor: 0.15, rMin: 0.35, rMax: 0.95, aMin: 0.16, aMax: 0.46, glow: 0 },
            { count: 120, factor: 0.35, rMin: 0.50, rMax: 1.50, aMin: 0.28, aMax: 0.72, glow: 0.5 },
            { count: 60, factor: 0.70, rMin: 0.90, rMax: 2.10, aMin: 0.42, aMax: 1.00, glow: 1 }
        ];
        var cols = ['#dcecff', '#ffffff', '#aacfe6', '#c6dced', '#ffeed6', '#b4f0ec'];
        C.stars = [];

        for (var d = 0; d < defs.length; d++) {
            var def = defs[d];
            var c = makeCanvas(lw, lh);
            var g = c.getContext('2d');
            if (!g) continue;
            var rng = makeRng(STAR_SEED + d * 977);
            for (var i = 0; i < def.count; i++) {
                var sx = rng() * lw;
                var sy = rng() * lh;
                var rr = Math.max(0.45, (def.rMin + Math.pow(rng(), 1.8) * (def.rMax - def.rMin)) * C.sc);
                var alpha = def.aMin + rng() * (def.aMax - def.aMin);
                var tint = cols[(rng() * cols.length) | 0];
                if (def.glow && C.glow) {
                    var gs = rr * (7 + rng() * 4);
                    g.globalAlpha = alpha * 0.16 * def.glow;
                    g.drawImage(C.glow, sx - gs * 0.5, sy - gs * 0.5, gs, gs);
                }
                g.globalAlpha = alpha;
                g.fillStyle = tint;
                g.beginPath();
                g.arc(sx, sy, rr, 0, TAU);
                g.fill();
            }
            g.globalAlpha = 1;
            C.stars.push({ img: c, factor: def.factor });
        }
    }

    function buildPlanet() {
        var r = Math.round(clamp(C.h * 0.29, 70, 620));
        var size = Math.round(r * 4);
        var c = makeCanvas(size, size);
        var g = c.getContext('2d');
        if (!g) return;

        var mx = size / 2;
        var my = size / 2;
        var i, j;

        // Outer atmospheric halo.
        var halo = g.createRadialGradient(mx, my, r * 0.92, mx, my, r * 1.78);
        halo.addColorStop(0, 'rgba(40,150,160,0)');
        halo.addColorStop(0.10, 'rgba(48,164,174,0.17)');
        halo.addColorStop(0.26, 'rgba(40,132,156,0.10)');
        halo.addColorStop(0.55, 'rgba(26,88,118,0.035)');
        halo.addColorStop(1, 'rgba(12,40,60,0)');
        g.fillStyle = halo;
        g.beginPath();
        g.arc(mx, my, r * 1.78, 0, TAU);
        g.fill();

        var tilt = -0.36;
        var squash = 0.30;
        var ringBands = [
            { rr: 1.38, w: 0.24, a: 0.025, c: '150,200,205' },
            { rr: 1.53, w: 0.10, a: 0.035, c: '170,212,218' },
            { rr: 1.13, w: 0.014, a: 0.26, c: '180,222,228' },
            { rr: 1.22, w: 0.055, a: 0.13, c: '138,184,194' },
            { rr: 1.33, w: 0.030, a: 0.24, c: '186,226,230' },
            { rr: 1.41, w: 0.085, a: 0.10, c: '118,164,180' },
            { rr: 1.50, w: 0.024, a: 0.18, c: '170,212,220' },
            { rr: 1.57, w: 0.012, a: 0.32, c: '202,242,244' },
            { rr: 1.62, w: 0.035, a: 0.05, c: '110,160,180' }
        ];

        function strokeRing(front) {
            g.save();
            g.translate(mx, my);
            g.rotate(tilt);
            g.scale(1, squash);
            for (var k = 0; k < ringBands.length; k++) {
                var b = ringBands[k];
                g.beginPath();
                g.arc(0, 0, r * b.rr, front ? 0 : Math.PI, front ? Math.PI : TAU);
                g.lineWidth = r * b.w;
                g.strokeStyle = 'rgba(' + b.c + ',' + b.a.toFixed(3) + ')';
                g.stroke();
            }
            g.restore();
        }

        strokeRing(false);

        // Disk.
        g.save();
        g.beginPath();
        g.arc(mx, my, r, 0, TAU);
        g.clip();

        var base = g.createRadialGradient(mx - r * 0.42, my - r * 0.48, r * 0.05, mx, my, r * 1.25);
        base.addColorStop(0, '#1d5f70');
        base.addColorStop(0.30, '#103a4b');
        base.addColorStop(0.62, '#08222f');
        base.addColorStop(0.85, '#051520');
        base.addColorStop(1, '#030b13');
        g.fillStyle = base;
        g.fillRect(mx - r, my - r, r * 2, r * 2);

        var rng = makeRng(PLANET_SEED);
        var cols = ['28,108,122', '8,34,48', '42,132,144', '4,18,28', '64,158,160', '12,52,66'];
        var samples = 26;

        for (i = 0; i < 18; i++) {
            var yTop = -1 + (i / 18) * 2;
            var yBot = -1 + ((i + 1) / 18) * 2;
            var amp = r * (0.004 + rng() * 0.012);
            var freq = 1.6 + rng() * 3.4;
            var phase = rng() * TAU;
            var curve = r * (0.018 + rng() * 0.02);
            var col = cols[i % cols.length];
            var alpha = 0.10 + rng() * 0.18;
            g.beginPath();
            for (j = 0; j <= samples; j++) {
                var nx = -1 + (j / samples) * 2;
                var bow = (1 - Math.sqrt(Math.max(0, 1 - nx * nx))) * curve;
                var px = mx + nx * r;
                var py = my + yTop * r + bow + Math.sin(nx * freq * Math.PI + phase) * amp;
                if (j === 0) g.moveTo(px, py); else g.lineTo(px, py);
            }
            for (j = samples; j >= 0; j--) {
                var nx2 = -1 + (j / samples) * 2;
                var bow2 = (1 - Math.sqrt(Math.max(0, 1 - nx2 * nx2))) * curve;
                g.lineTo(mx + nx2 * r, my + yBot * r + bow2 + Math.sin(nx2 * freq * Math.PI + phase) * amp);
            }
            g.closePath();
            g.fillStyle = 'rgba(' + col + ',' + alpha.toFixed(3) + ')';
            g.fill();
        }

        for (i = 0; i < 6; i++) {
            var by = -0.85 + i * 0.30 + rng() * 0.06;
            g.beginPath();
            for (j = 0; j <= samples; j++) {
                var nx3 = -1 + (j / samples) * 2;
                var bow3 = (1 - Math.sqrt(Math.max(0, 1 - nx3 * nx3))) * r * 0.03;
                var px3 = mx + nx3 * r;
                var py3 = my + by * r + bow3 + Math.sin(nx3 * (2 + i * 0.7) * Math.PI) * r * 0.004;
                if (j === 0) g.moveTo(px3, py3); else g.lineTo(px3, py3);
            }
            g.lineWidth = r * (0.008 + rng() * 0.012);
            g.strokeStyle = 'rgba(120,215,215,' + (0.10 + rng() * 0.12).toFixed(3) + ')';
            g.stroke();
        }

        for (i = 0; i < 9; i++) {
            var sx = mx + (rng() * 2 - 1) * r * 0.85;
            var sy = my + (rng() * 2 - 1) * r * 0.80;
            var sw = r * (0.10 + rng() * 0.28);
            var sh = r * (0.012 + rng() * 0.03);
            ellipsePath(g, sx, sy, sw, sh, (rng() - 0.5) * 0.12);
            g.fillStyle = 'rgba(110,220,220,' + (0.04 + rng() * 0.06).toFixed(3) + ')';
            g.fill();
        }

        // Storm oval on the lit side.
        ellipsePath(g, mx + r * 0.22, my - r * 0.14, r * 0.16, r * 0.07, -0.08);
        g.fillStyle = 'rgba(150,238,232,0.09)';
        g.fill();
        ellipsePath(g, mx + r * 0.22, my - r * 0.14, r * 0.16, r * 0.07, -0.08);
        g.lineWidth = Math.max(1, r * 0.006);
        g.strokeStyle = 'rgba(190,250,245,0.12)';
        g.stroke();

        // Terminator.
        var term = g.createLinearGradient(mx - r * 0.9, my - r * 0.7, mx + r * 0.95, my + r * 0.95);
        term.addColorStop(0, 'rgba(2,12,20,0)');
        term.addColorStop(0.38, 'rgba(2,10,18,0.08)');
        term.addColorStop(0.62, 'rgba(1,6,12,0.45)');
        term.addColorStop(0.85, 'rgba(0,3,7,0.82)');
        term.addColorStop(1, 'rgba(0,2,5,0.95)');
        g.fillStyle = term;
        g.fillRect(mx - r, my - r, r * 2, r * 2);

        // Limb darkening gives the disk volume.
        var limb = g.createRadialGradient(mx - r * 0.3, my - r * 0.35, r * 0.35, mx, my, r * 1.02);
        limb.addColorStop(0, 'rgba(0,0,0,0)');
        limb.addColorStop(0.72, 'rgba(0,4,8,0.05)');
        limb.addColorStop(0.93, 'rgba(0,3,6,0.30)');
        limb.addColorStop(1, 'rgba(0,2,5,0.58)');
        g.fillStyle = limb;
        g.fillRect(mx - r, my - r, r * 2, r * 2);

        // Cool atmospheric haze near the lit limb.
        var haze = g.createRadialGradient(mx - r * 0.62, my - r * 0.58, r * 0.05, mx - r * 0.45, my - r * 0.45, r * 1.05);
        haze.addColorStop(0, 'rgba(90,220,225,0.10)');
        haze.addColorStop(0.55, 'rgba(60,170,190,0.05)');
        haze.addColorStop(1, 'rgba(30,90,120,0)');
        g.fillStyle = haze;
        g.fillRect(mx - r, my - r, r * 2, r * 2);

        // Rim light along the lit side.
        g.globalCompositeOperation = 'lighter';
        var rimGrad = g.createLinearGradient(mx - r, my - r * 0.6, mx + r * 0.7, my + r * 0.5);
        rimGrad.addColorStop(0, 'rgba(176,255,255,0.55)');
        rimGrad.addColorStop(0.30, 'rgba(92,216,226,0.28)');
        rimGrad.addColorStop(0.55, 'rgba(40,110,140,0.06)');
        rimGrad.addColorStop(1, 'rgba(20,60,90,0)');
        g.strokeStyle = rimGrad;
        g.lineWidth = r * 0.05;
        g.beginPath();
        g.arc(mx, my, r * 0.975, 2.15, 5.75);
        g.stroke();
        g.lineWidth = r * 0.014;
        g.beginPath();
        g.arc(mx, my, r * 0.995, 2.35, 4.9);
        g.stroke();

        // Glint at the upper-left terminator.
        var glint = g.createRadialGradient(mx - r * 0.70, my - r * 0.72, 0, mx - r * 0.70, my - r * 0.72, r * 0.30);
        glint.addColorStop(0, 'rgba(220,255,255,0.18)');
        glint.addColorStop(1, 'rgba(120,220,230,0)');
        g.fillStyle = glint;
        g.fillRect(mx - r, my - r, r * 2, r * 2);
        g.globalCompositeOperation = 'source-over';

        g.restore(); // disk clip

        // Moon, tucked just outside the disc so the ring can pass in front.
        var moonR = Math.max(2.5, r * 0.07);
        var moonX = mx - r * 1.04;
        var moonY = my + r * 0.80;
        var moonGlow = g.createRadialGradient(moonX, moonY, moonR * 0.8, moonX, moonY, moonR * 3.2);
        moonGlow.addColorStop(0, 'rgba(80,170,185,0.10)');
        moonGlow.addColorStop(1, 'rgba(40,90,120,0)');
        g.fillStyle = moonGlow;
        g.beginPath();
        g.arc(moonX, moonY, moonR * 3.2, 0, TAU);
        g.fill();

        var mg = g.createRadialGradient(moonX - moonR * 0.4, moonY - moonR * 0.45, moonR * 0.08, moonX, moonY, moonR * 1.05);
        mg.addColorStop(0, '#8ea3a7');
        mg.addColorStop(0.42, '#465a62');
        mg.addColorStop(0.78, '#1a262d');
        mg.addColorStop(1, '#0a1116');
        g.fillStyle = mg;
        g.beginPath();
        g.arc(moonX, moonY, moonR, 0, TAU);
        g.fill();
        g.lineWidth = Math.max(0.6, moonR * 0.06);
        g.strokeStyle = 'rgba(190,250,250,0.22)';
        g.beginPath();
        g.arc(moonX, moonY, moonR * 0.97, 2.4, 5.5);
        g.stroke();

        strokeRing(true);

        C.planet = c;
        C.planetSize = size;
        C.planetX = C.w * 0.78;
        C.planetY = C.h * 0.235;
    }

    function buildShafts() {
        var s = Math.min(0.5, 4096 / C.w, 4096 / C.h);
        var cw = Math.max(8, Math.round(C.w * s));
        var ch = Math.max(8, Math.round(C.h * s));
        var c = makeCanvas(cw, ch);
        var g = c.getContext('2d');
        if (!g) return;
        g.scale(cw / C.w, ch / C.h);

        var W = C.w;
        var H = C.h;
        var rng = makeRng(SHAFT_SEED);
        var beams = [
            [-0.08, -0.18, 0.42, 1.02, 0.020, 0.10, 0.050],
            [0.04, -0.16, 0.20, 1.00, 0.015, 0.055, 0.038],
            [0.18, -0.20, 0.36, 1.00, 0.020, 0.075, 0.030],
            [0.30, -0.16, 0.16, 1.02, 0.012, 0.040, 0.026],
            [0.02, -0.22, 0.66, 0.92, 0.030, 0.160, 0.020]
        ];

        for (var i = 0; i < beams.length; i++) {
            var b = beams[i];
            var ax = W * b[0] + (rng() - 0.5) * W * 0.02;
            var ay = H * b[1];
            var tx = ax + W * b[2];
            var ty = ay + H * b[3];
            var vx = tx - ax;
            var vy = ty - ay;
            var len = Math.sqrt(vx * vx + vy * vy);
            if (!len) continue;
            var px = -vy / len;
            var py = vx / len;
            var w0 = W * b[4];
            var w1 = W * b[5];

            g.beginPath();
            g.moveTo(ax + px * w0, ay + py * w0);
            g.lineTo(tx + px * w1, ty + py * w1);
            g.lineTo(tx - px * w1, ty - py * w1);
            g.lineTo(ax - px * w0, ay - py * w0);
            g.closePath();

            var grd = g.createLinearGradient(tx + px * w1, ty + py * w1, tx - px * w1, ty - py * w1);
            grd.addColorStop(0, 'rgba(120,215,220,0)');
            grd.addColorStop(0.5, 'rgba(150,235,235,' + b[6] + ')');
            grd.addColorStop(1, 'rgba(120,215,220,0)');
            g.fillStyle = grd;
            g.fill();
        }

        // Fade the beams away from the upper-left corner.
        g.globalCompositeOperation = 'destination-out';
        var fade = g.createRadialGradient(W * 0.12, -H * 0.1, 0, W * 0.12, -H * 0.1, Math.max(W, H) * 1.05);
        fade.addColorStop(0, 'rgba(0,0,0,0)');
        fade.addColorStop(0.4, 'rgba(0,0,0,0.25)');
        fade.addColorStop(1, 'rgba(0,0,0,0.95)');
        g.fillStyle = fade;
        g.fillRect(0, 0, W, H);
        g.globalCompositeOperation = 'source-over';

        var glow = g.createRadialGradient(W * 0.03, -H * 0.12, 0, W * 0.03, -H * 0.12, Math.max(W, H) * 0.75);
        glow.addColorStop(0, 'rgba(70,180,190,0.10)');
        glow.addColorStop(0.55, 'rgba(50,140,160,0.035)');
        glow.addColorStop(1, 'rgba(20,70,100,0)');
        g.fillStyle = glow;
        g.fillRect(0, 0, W, H);

        C.shafts = c;
    }

    function buildBand() {
        var destH = clamp(C.h * 0.055, 26, 96);
        var s = Math.min(1, 4096 / C.w);
        var bw = Math.max(8, Math.round(C.w * s));
        var bh = Math.max(8, Math.round(destH * s));
        var c = makeCanvas(bw, bh);
        var g = c.getContext('2d');
        if (!g) return;
        g.scale(bw / C.w, bh / destH);

        var vg = g.createLinearGradient(0, 0, 0, destH);
        vg.addColorStop(0, 'rgba(30,140,155,0)');
        vg.addColorStop(0.30, 'rgba(36,160,172,0.10)');
        vg.addColorStop(0.47, 'rgba(130,240,240,0.34)');
        vg.addColorStop(0.50, 'rgba(190,255,255,0.45)');
        vg.addColorStop(0.55, 'rgba(90,210,218,0.26)');
        vg.addColorStop(0.75, 'rgba(24,90,110,0.06)');
        vg.addColorStop(1, 'rgba(10,40,60,0)');
        g.fillStyle = vg;
        g.fillRect(0, 0, C.w, destH);

        g.fillStyle = 'rgba(200,255,255,0.42)';
        g.fillRect(0, destH * 0.5 - 0.5, C.w, 1);

        g.globalCompositeOperation = 'destination-in';
        var hg = g.createLinearGradient(0, 0, C.w, 0);
        hg.addColorStop(0, 'rgba(0,0,0,0)');
        hg.addColorStop(0.14, 'rgba(0,0,0,0.5)');
        hg.addColorStop(0.5, 'rgba(0,0,0,1)');
        hg.addColorStop(0.86, 'rgba(0,0,0,0.5)');
        hg.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = hg;
        g.fillRect(0, 0, C.w, destH);
        g.globalCompositeOperation = 'source-over';

        C.band = c;
        C.bandH = destH;
    }

    function buildFloorStrip() {
        var sw = Math.max(8, Math.min(2048, Math.round(C.w * 0.5)));
        var sh = 512;
        var c = makeCanvas(sw, sh);
        var g = c.getContext('2d');
        if (!g) return;
        var grad = g.createLinearGradient(0, 0, 0, sh);
        grad.addColorStop(0, '#0b2e38');
        grad.addColorStop(0.04, '#082631');
        grad.addColorStop(0.10, '#061e28');
        grad.addColorStop(0.18, '#041821');
        grad.addColorStop(0.28, '#03131a');
        grad.addColorStop(0.40, '#020f16');
        grad.addColorStop(0.54, '#020b11');
        grad.addColorStop(0.70, '#01080d');
        grad.addColorStop(0.85, '#01050a');
        grad.addColorStop(1, '#010306');
        g.fillStyle = grad;
        g.fillRect(0, 0, sw, sh);

        // Per-pixel dither kills Mach banding on the long floor gradient.
        var img = null;
        try { img = g.getImageData(0, 0, sw, sh); } catch (e) { img = null; }
        if (img && img.data) {
            var data = img.data;
            var rng = makeRng(9183);
            for (var i = 0; i < data.length; i += 4) {
                var n = ((rng() * 7) | 0) - 3;
                data[i] = clamp(data[i] + n, 0, 255);
                data[i + 1] = clamp(data[i + 1] + n, 0, 255);
                data[i + 2] = clamp(data[i + 2] + n, 0, 255);
            }
            g.putImageData(img, 0, 0);
        }
        C.strip = c;
    }

    function buildStation() {
        var margin = Math.round(Math.min(C.w * 0.22 + 40, 620));
        var sh = Math.round(clamp(C.h * 0.10, 56, 150));
        var sw = C.w + margin * 2;
        var scale = Math.min(1, 4000 / sw, 4096 / sh);
        var cw = Math.max(8, Math.round(sw * scale));
        var chh = Math.max(8, Math.round(sh * scale));
        var c = makeCanvas(cw, chh);
        var g = c.getContext('2d');
        if (!g) return;
        g.scale(cw / sw, chh / sh);

        var H = sh;
        var base = H - 1;
        var ox = margin;
        var dark = '#03070c';
        var rimCol = 'rgba(44,150,160,0.20)';

        g.fillStyle = dark;
        g.strokeStyle = dark;

        function beam(x1, y1, x2, y2, thick) {
            g.lineWidth = Math.max(1, thick);
            g.beginPath();
            g.moveTo(x1, y1);
            g.lineTo(x2, y2);
            g.stroke();
        }

        function rim(x1, y1, x2, y2) {
            g.strokeStyle = rimCol;
            g.lineWidth = 1;
            g.beginPath();
            g.moveTo(x1, y1);
            g.lineTo(x2, y2);
            g.stroke();
            g.strokeStyle = dark;
        }

        // 1. Lattice antenna with dish (left of centre).
        var ax = ox + C.w * 0.17;
        var ah = H * 0.86;
        var aw = Math.max(4, C.w * 0.0085);
        g.fillStyle = dark;
        g.beginPath();
        g.moveTo(ax - aw, base);
        g.lineTo(ax - aw * 0.18, base - ah);
        g.lineTo(ax + aw * 0.18, base - ah);
        g.lineTo(ax + aw, base);
        g.closePath();
        g.fill();
        rim(ax - aw * 0.6, base - ah * 0.55, ax - aw * 0.2, base - ah * 0.55);
        for (var i = 1; i <= 4; i++) {
            var tt = i / 5;
            var yy = base - ah * tt;
            var hw = aw * (1 - tt) + aw * 0.2 * tt;
            beam(ax - hw, yy, ax + hw, yy, 1);
        }
        beam(ax - aw * 0.85, base - ah * 0.08, ax + aw * 0.25, base - ah * 0.24, 1);
        beam(ax + aw * 0.85, base - ah * 0.08, ax - aw * 0.25, base - ah * 0.24, 1);
        ellipsePath(g, ax, base - ah - aw * 0.4, aw * 2.6, aw * 1.05, 0);
        g.fillStyle = dark;
        g.fill();
        beam(ax, base - ah - aw * 0.4, ax, base - ah - aw * 2.2, 1);
        g.fillStyle = dark;
        g.fillRect(ax - aw * 0.3, base - ah - aw * 2.8, aw * 0.6, aw * 0.7);

        // 2. Truss station with modules and panels.
        var sx = ox + C.w * 0.46;
        var th = H * 0.34;
        var half = C.w * 0.052;
        var yBeam = base - th;
        beam(sx - half, yBeam, sx + half, yBeam, Math.max(2, H * 0.03));
        beam(sx - half, yBeam, sx - half, base, 1.4);
        beam(sx + half, yBeam, sx + half, base, 1.4);
        beam(sx - half * 0.33, yBeam, sx - half * 0.33, base - H * 0.05, 1);
        beam(sx + half * 0.33, yBeam, sx + half * 0.33, base - H * 0.05, 1);
        g.fillStyle = dark;
        g.fillRect(sx - half * 0.62, yBeam - H * 0.13, half * 0.5, H * 0.12);
        g.fillRect(sx + half * 0.14, yBeam - H * 0.20, half * 0.42, H * 0.19);
        g.fillRect(sx + half * 0.64, yBeam - H * 0.09, half * 0.26, H * 0.08);
        rim(sx - half, yBeam - 1, sx + half, yBeam - 1);
        g.save();
        g.translate(sx - half * 1.02, yBeam - H * 0.02);
        g.rotate(-0.16);
        g.fillStyle = dark;
        g.fillRect(-half * 0.42, -H * 0.10, half * 0.84, H * 0.09);
        g.restore();
        g.save();
        g.translate(sx + half * 1.02, yBeam - H * 0.02);
        g.rotate(0.16);
        g.fillStyle = dark;
        g.fillRect(-half * 0.42, -H * 0.10, half * 0.84, H * 0.09);
        g.restore();

        // 3. Wheel outpost on a pylon.
        var rx = ox + C.w * 0.735;
        var rr = H * 0.20;
        var rcy = base - H * 0.36;
        beam(rx, rcy + rr * 0.45, rx, base, Math.max(1.2, H * 0.018));
        ellipsePath(g, rx, rcy, rr, rr * 0.45, 0);
        g.lineWidth = Math.max(1.5, H * 0.028);
        g.strokeStyle = dark;
        g.stroke();
        beam(rx - rr, rcy, rx + rr, rcy, 1);
        beam(rx, rcy - rr * 0.45, rx, rcy + rr * 0.45, 1);
        beam(rx - rr * 0.72, rcy - rr * 0.30, rx + rr * 0.72, rcy + rr * 0.30, 1);
        g.fillStyle = dark;
        g.fillRect(rx - rr * 0.16, rcy - rr * 0.18, rr * 0.32, rr * 0.36);
        g.fillRect(rx - rr * 0.62, rcy - rr * 0.05, rr * 0.30, rr * 0.10);
        g.fillRect(rx + rr * 0.32, rcy - rr * 0.05, rr * 0.30, rr * 0.10);
        ellipsePath(g, rx, rcy, rr, rr * 0.45, 0);
        g.strokeStyle = rimCol;
        g.lineWidth = 1;
        g.stroke();
        g.strokeStyle = dark;

        // 4. Small dome and service block.
        var dx = ox + C.w * 0.305;
        g.fillStyle = dark;
        g.beginPath();
        g.arc(dx, base, H * 0.13, Math.PI, TAU);
        g.fill();
        g.fillRect(dx - H * 0.20, base - H * 0.05, H * 0.13, H * 0.05);
        beam(dx, base - H * 0.13, dx, base - H * 0.22, 1);

        // 5. Distant masts to break the line.
        var mastXs = [0.055, 0.635, 0.885];
        for (var m = 0; m < mastXs.length; m++) {
            var mxx = ox + C.w * mastXs[m];
            var mh = H * (0.10 + (m === 1 ? 0.07 : 0.02));
            beam(mxx, base, mxx, base - mh, 1);
            beam(mxx - H * 0.028, base - mh * 0.65, mxx + H * 0.028, base - mh * 0.65, 1);
            beam(mxx - H * 0.018, base - mh * 0.88, mxx + H * 0.018, base - mh * 0.88, 1);
        }

        // Tiny lights (positions in strip space; drawn live so they twinkle).
        C.lights = [
            { x: ax, y: base - ah - aw * 2.9, r: 1.1, phase: 0.0, col: '#ffd9a6' },
            { x: ax + aw * 0.9, y: base - ah * 0.52, r: 0.8, phase: 1.9, col: '#a8f4ff' },
            { x: sx - half, y: yBeam - 3, r: 0.9, phase: 0.7, col: '#bdf6ff' },
            { x: sx + half, y: yBeam - 3, r: 0.9, phase: 2.6, col: '#bdf6ff' },
            { x: sx + half * 0.33, y: yBeam - H * 0.21, r: 0.8, phase: 3.6, col: '#ffcf96' },
            { x: rx + rr * 0.72, y: rcy - rr * 0.34, r: 1.0, phase: 4.4, col: '#aef6ff' },
            { x: rx - rr * 0.95, y: rcy, r: 0.8, phase: 5.3, col: '#aef6ff' },
            { x: dx, y: base - H * 0.23, r: 0.9, phase: 2.1, col: '#ffd9a6' }
        ];

        C.station = c;
        C.stationW = sw;
        C.stationH = H;
        C.stationMargin = margin;
    }

    function buildStatic() {
        var rng = makeRng(7717);
        C.bright = [];
        for (var b = 0; b < BRIGHT_COUNT; b++) {
            C.bright.push({
                x: (0.05 + rng() * 0.9) * C.w,
                y: (0.035 + rng() * 0.40) * C.h,
                size: 0.7 + rng() * 1.4,
                phase: rng() * TAU,
                speed: 0.7 + rng() * 0.9,
                len: 3.5 + rng() * 7
            });
        }

        var mrng = makeRng(5521);
        C.motes = [];
        for (var m = 0; m < MOTE_COUNT; m++) {
            C.motes.push({
                x: mrng(),
                y: 0.34 + mrng() * 0.68,
                z: 0.25 + mrng() * 0.95,
                size: 2.0 + mrng() * 5.5,
                phase: mrng() * TAU,
                speed: 0.10 + mrng() * 0.32,
                amp: 6 + mrng() * 22,
                alpha: 0.07 + mrng() * 0.17,
                tw: 0.4 + mrng() * 1.1
            });
        }
    }

    function buildGrade() {
        var w = Math.max(8, Math.round(C.w * C.sc));
        var h = Math.max(8, Math.round(C.h * C.sc));
        var c = makeCanvas(w, h);
        var g = c.getContext('2d');
        if (!g) return;
        g.scale(w / C.w, h / C.h);
        var W = C.w;
        var H = C.h;

        var teal = g.createRadialGradient(W * 0.5, H * 0.54, 0, W * 0.5, H * 0.54, Math.sqrt(W * W + H * H) * 0.52);
        teal.addColorStop(0, 'rgba(26,105,115,0.10)');
        teal.addColorStop(0.45, 'rgba(20,80,95,0.05)');
        teal.addColorStop(0.80, 'rgba(10,40,60,0.015)');
        teal.addColorStop(1, 'rgba(5,20,35,0)');
        g.fillStyle = teal;
        g.fillRect(0, 0, W, H);

        var top = g.createLinearGradient(0, 0, 0, H * 0.36);
        top.addColorStop(0, 'rgba(0,2,8,0.38)');
        top.addColorStop(0.5, 'rgba(0,3,10,0.12)');
        top.addColorStop(1, 'rgba(0,4,12,0)');
        g.fillStyle = top;
        g.fillRect(0, 0, W, H * 0.36);

        var bottom = g.createLinearGradient(0, H * 0.64, 0, H);
        bottom.addColorStop(0, 'rgba(0,2,5,0)');
        bottom.addColorStop(1, 'rgba(0,2,6,0.34)');
        g.fillStyle = bottom;
        g.fillRect(0, H * 0.64, W, H * 0.36);

        C.grade = c;
    }

    // ---------------------------------------------------------------------
    // Lifecycle
    // ---------------------------------------------------------------------

    function build(view) {
        if (!view || !view.w || !view.h) {
            C.ready = false;
            C.w = 0;
            C.h = 0;
            return;
        }
        C.w = Math.max(1, Math.round(view.w));
        C.h = Math.max(1, Math.round(view.h));
        C.sc = pickScale(C.w, C.h, 3200000);

        C.lights = [];
        buildSprites();
        buildSky();
        buildNebula();
        buildStars();
        buildPlanet();
        buildShafts();
        buildBand();
        buildFloorStrip();
        buildStation();
        buildGrade();
        buildStatic();

        C.ready = !!(C.sky && C.neb && C.stars.length && C.planet && C.strip && C.grade);
    }

    function init(view) {
        build(view || SD.view);
    }

    function resize(view) {
        build(view || SD.view);
    }

    // ---------------------------------------------------------------------
    // Projection + floor
    // ---------------------------------------------------------------------

    function floorLine(ctx, camera, x1, z1, x2, z2) {
        var y = SD.Range.floor;
        var a = SD.toCamera(x1, y, z1, camera);
        var b = SD.toCamera(x2, y, z2, camera);
        var near = SD.view.near;
        if (a.z <= near && b.z <= near) return;
        if (a.z <= near) a = SD.clipNear(a, b);
        if (b.z <= near) b = SD.clipNear(b, a);
        var p = SD.cameraToScreen(a), q = SD.cameraToScreen(b);
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
    }

    function drawFloor(ctx, view, camera, hy) {
        var w = view.w;
        var h = view.h;
        var top = hy > 0 ? hy : 0;
        if (top >= h - 0.5) return;
        var visH = h - top;

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, top, w, visH);
        ctx.clip();

        // Reflective plane: teal haze at the horizon into near-black.
        var strip = C.strip;
        if (strip) {
            var sh = strip.height;
            var frac = h - hy > 0.5 ? (top - hy) / (h - hy) : 0;
            var sy = clamp(frac, 0, 0.975) * sh;
            ctx.drawImage(strip, 0, sy, strip.width, Math.max(1, sh - sy), 0, top, w, visH + 1);
        }

        ctx.strokeStyle = 'rgba(96,206,216,0.21)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (var i = -4000; i <= 4000; i += 200) {
            floorLine(ctx, camera, i, -4000, i, 4000);
            floorLine(ctx, camera, -4000, i, 4000, i);
        }
        ctx.stroke();
        ctx.strokeStyle = 'rgba(100,230,236,0.75)';
        ctx.lineWidth = 2;
        var bounds = SD.Range.bounds;
        ctx.beginPath();
        floorLine(ctx, camera, bounds.left, bounds.back, bounds.left, bounds.front);
        floorLine(ctx, camera, bounds.right, bounds.back, bounds.right, bounds.front);
        floorLine(ctx, camera, bounds.left, bounds.back, bounds.right, bounds.back);
        floorLine(ctx, camera, bounds.left, bounds.front, bounds.right, bounds.front);
        ctx.stroke();

        // Distance haze over the far grid; also hides the z=4000 cutoff.
        var hz = ctx.createLinearGradient(0, hy, 0, hy + Math.max(1, h * 0.22));
        hz.addColorStop(0, 'rgba(18,78,92,0.30)');
        hz.addColorStop(0.12, 'rgba(15,63,77,0.17)');
        hz.addColorStop(0.35, 'rgba(12,52,66,0.12)');
        hz.addColorStop(0.62, 'rgba(8,34,46,0.05)');
        hz.addColorStop(1, 'rgba(6,24,34,0)');
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.fillStyle = hz;
        ctx.fillRect(0, top, w, Math.max(1, h - top));

        ctx.restore();
    }

    // ---------------------------------------------------------------------
    // Frame
    // ---------------------------------------------------------------------

    function drawTiled(ctx, img, ox, oy, w, h) {
        ctx.drawImage(img, ox - w, oy - h, w, h);
        ctx.drawImage(img, ox, oy - h, w, h);
        ctx.drawImage(img, ox - w, oy, w, h);
        ctx.drawImage(img, ox, oy, w, h);
    }

    function draw(ctx, view, camera, time) {
        if (!ctx) return;
        if (!view) view = SD.view;
        if (!view || !view.w || !view.h) return;

        if (!C.ready || C.w !== Math.round(view.w) || C.h !== Math.round(view.h)) {
            build(view);
        }

        var w = view.w;
        var h = view.h;
        if (!C.ready) {
            ctx.save();
            ctx.globalAlpha = 1;
            ctx.globalCompositeOperation = 'source-over';
            ctx.fillStyle = '#02040a';
            ctx.fillRect(0, 0, w, h);
            ctx.restore();
            return;
        }

        var cx = typeof view.px === 'number' ? view.px : w * 0.5;
        var cy = typeof view.py === 'number' ? view.py : h * 0.5;
        var f = view.f > 0 ? view.f : (h * 0.5) / Math.tan(((view.fov || 68) * Math.PI) / 360);
        camera = camera || DEFAULT_CAMERA;
        var pitch = +camera.pitch;
        var yaw = +camera.yaw;
        if (!isFinite(pitch)) pitch = 0;
        if (!isFinite(yaw)) yaw = 0;
        var t = typeof time === 'number' && isFinite(time) ? time : 0;

        var tp = Math.tan(pitch);
        var ty = Math.sin(yaw) * 1.3;
        var rawHy = cy + tp * f;
        var hy = clamp(rawHy, -h * 0.30, h * 1.15);
        var vx = cx - ty * f;

        var shiftX = clamp(vx - cx, -w * 1.2, w * 1.2);
        var shiftY = clamp(tp * f, -h * 1.2, h * 1.2);

        ctx.save();
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.shadowBlur = 0;
        ctx.shadowColor = 'rgba(0,0,0,0)';
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;

        // 1. Space gradient.
        if (C.sky) {
            var skyH = h * 1.7;
            ctx.drawImage(C.sky, 0, hy - skyH, w, skyH);
        }

        // 2. Nebula clouds, additive, tiny parallax + slow drift.
        if (C.neb) {
            var driftX = Math.sin(t * 0.017 + 1.3) * 9 + Math.sin(t * 0.0072) * 6;
            var driftY = Math.cos(t * 0.013) * 7;
            var nebW = C.nebW / C.nebScale;
            var nebH = C.nebH / C.nebScale;
            var nebOffX = clamp(shiftX * 0.06 + driftX, -C.nebPad + 10, C.nebPad - 10);
            var nebOffY = clamp(shiftY * 0.05 + driftY, -C.nebPad + 10, C.nebPad - 10);
            var nx = -C.nebPad + nebOffX;
            var ny = -C.nebPad + nebOffY;
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = 0.95;
            ctx.drawImage(C.neb, nx, ny, nebW, nebH);
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 1;
        }

        // 3. Star layers with wrapped tiling so they never run out.
        var s;
        for (s = 0; s < C.stars.length; s++) {
            var layer = C.stars[s];
            var ox = mod(shiftX * layer.factor, w);
            var oy = mod(shiftY * layer.factor, h);
            drawTiled(ctx, layer.img, ox, oy, w, h);
        }

        // 4. Bright stars with live cross flares and twinkle.
        if (C.bright.length && C.glow) {
            ctx.globalCompositeOperation = 'lighter';
            ctx.strokeStyle = 'rgba(214,244,255,1)';
            ctx.lineWidth = 1;
            for (s = 0; s < C.bright.length; s++) {
                var bs = C.bright[s];
                var bx = mod(bs.x + shiftX * 0.5, w);
                var by = mod(bs.y + shiftY * 0.5, h);
                var tw = 0.68 + 0.32 * Math.sin(t * bs.speed + bs.phase);
                var glowSize = bs.size * 9 * (0.9 + tw * 0.2);
                ctx.globalAlpha = tw * 0.5;
                ctx.drawImage(C.glow, bx - glowSize * 0.5, by - glowSize * 0.5, glowSize, glowSize);

                ctx.globalAlpha = tw * 0.5;
                var arm = bs.len * (0.85 + tw * 0.3);
                ctx.beginPath();
                ctx.moveTo(bx - arm, by);
                ctx.lineTo(bx + arm, by);
                ctx.moveTo(bx, by - arm * 0.72);
                ctx.lineTo(bx, by + arm * 0.72);
                ctx.stroke();

                ctx.globalAlpha = tw * 0.16;
                var darm = arm * 0.45;
                ctx.beginPath();
                ctx.moveTo(bx - darm, by - darm * 0.5);
                ctx.lineTo(bx + darm, by + darm * 0.5);
                ctx.moveTo(bx + darm, by - darm * 0.5);
                ctx.lineTo(bx - darm, by + darm * 0.5);
                ctx.stroke();

                ctx.globalAlpha = tw;
                ctx.fillStyle = 'rgba(240,252,255,1)';
                ctx.fillRect(bx - 0.8, by - 0.8, 1.6, 1.6);
            }
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 1;
        }

        // 5. Distant gas giant.
        if (C.planet) {
            var ppx = C.planetX + shiftX * 0.10;
            var ppy = C.planetY + shiftY * 0.10;
            var half = C.planetSize * 0.5;
            ctx.drawImage(C.planet, ppx - half, ppy - half, C.planetSize, C.planetSize);
        }

        // 6. Volumetric shafts from the upper left.
        if (C.shafts) {
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = 0.85;
            ctx.drawImage(C.shafts, 0, 0, w, h);
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 1;
        }

        // 7. Range floor + grid.
        drawFloor(ctx, view, camera, hy);

        // 8. Glowing horizon band.
        if (C.band) {
            var bh = C.bandH;
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = 0.9;
            ctx.drawImage(C.band, 0, hy - bh * 0.5, w, bh);
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 1;
        }

        // 9. Horizon silhouettes + marker lights.
        if (C.station) {
            var sShift = clamp(shiftX * 0.9, -C.stationMargin * 0.85, C.stationMargin * 0.85);
            var sx0 = -C.stationMargin + sShift;
            var sy0 = hy - C.stationH + 2;
            ctx.drawImage(C.station, sx0, sy0, C.stationW, C.stationH);

            if (C.lights.length && C.glow) {
                ctx.globalCompositeOperation = 'lighter';
                for (s = 0; s < C.lights.length; s++) {
                    var lt = C.lights[s];
                    var lx = sx0 + lt.x;
                    var ly = sy0 + lt.y;
                    var blink = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * 1.35 + lt.phase));
                    var gsz = lt.r * 8 * (0.85 + blink * 0.3);
                    ctx.globalAlpha = blink * 0.55;
                    ctx.drawImage(C.glow, lx - gsz * 0.5, ly - gsz * 0.5, gsz, gsz);
                    ctx.globalAlpha = blink;
                    ctx.fillStyle = lt.col;
                    ctx.fillRect(lx - lt.r * 0.5, ly - lt.r * 0.5, lt.r, lt.r);
                }
                ctx.globalCompositeOperation = 'source-over';
                ctx.globalAlpha = 1;
            }
        }

        // 10. Dust motes (precomputed; positions animated, no allocation).
        if (C.mote) {
            ctx.globalCompositeOperation = 'lighter';
            for (s = 0; s < C.motes.length; s++) {
                var m = C.motes[s];
                var par = 0.25 + m.z * 0.85;
                var mxp = m.x * w + shiftX * par + Math.sin(t * m.speed + m.phase) * m.amp;
                var myp = m.y * h + shiftY * par + Math.cos(t * m.speed * 0.73 + m.phase * 1.7) * m.amp * 0.55;
                mxp = mod(mxp, w);
                myp = mod(myp, h);
                var ms = m.size * (0.85 + 0.15 * Math.sin(t * m.tw + m.phase));
                ctx.globalAlpha = m.alpha * (0.7 + 0.3 * Math.sin(t * m.tw * 1.3 + m.phase));
                ctx.drawImage(C.mote, mxp - ms * 0.5, myp - ms * 0.5, ms, ms);
            }
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 1;
        }

        // 11. Colour grade.
        if (C.grade) {
            ctx.drawImage(C.grade, 0, 0, w, h);
        }

        ctx.restore();
    }

    SD.Env = {
        init: init,
        resize: resize,
        draw: draw
    };
})(window.SD);
