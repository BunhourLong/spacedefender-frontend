/**
 * Space Defender — orbital rescue infantry.
 * A sealed graphite pressure suit with pale shoulder armor, one amber visor
 * slit and a twin-fin descent pack. Each seat has its own shoulder glyph and
 * accent; the glyph shape alone separates seats in grayscale.
 * Shapes are cached Path2D objects in body units (1 unit = 1 world unit).
 */
(function (SD) {
    'use strict';

    var m = SD.math;
    // World hit volume: a vertical cylinder from the deck to the helmet crown.
    // Mirrors soldierRadius/soldierTop in space-defender-backend/sim.go.
    var HIT = { radius: 30, top: 30, eye: 260 };
    var HEIGHT = HIT.eye + HIT.top;
    var SUIT = '#363d47', SUIT_DARK = '#1d2229', ARMOR = '#dfe4ea', VISOR = '#ffb547';
    var RIM = 'rgba(170, 212, 238, 0.55)'; // thin edge light so graphite reads against deep space

    function glyph(build) { var p = new Path2D(); build(p); return p; }
    // Glyphs fill a 2x2 box centred on the origin.
    var GLYPHS = [
        glyph(function (p) { p.moveTo(0, -0.95); p.lineTo(0.95, 0.75); p.lineTo(0, 0.2); p.lineTo(-0.95, 0.75); p.closePath(); }),
        glyph(function (p) { p.arc(0, 0, 0.92, 0, m.TAU); p.moveTo(0.48, 0); p.arc(0, 0, 0.48, 0, m.TAU, true); }),
        glyph(function (p) { p.rect(-0.3, -0.95, 0.6, 1.9); p.rect(-0.95, -0.3, 1.9, 0.6); }),
        glyph(function (p) { p.moveTo(0, -1); p.lineTo(0.8, 0); p.lineTo(0, 1); p.lineTo(-0.8, 0); p.closePath(); }),
        glyph(function (p) { p.rect(-0.9, -0.9, 1.8, 0.44); p.rect(-0.9, -0.22, 1.8, 0.44); p.rect(-0.9, 0.46, 1.8, 0.44); })
    ];
    var SEATS = [
        { callsign: 'ARROW', glyph: 'chevron', accent: '#5fe6ff' },
        { callsign: 'HALO', glyph: 'ring', accent: '#ff7a59' },
        { callsign: 'CROSS', glyph: 'cross', accent: '#a6f78b' },
        { callsign: 'KITE', glyph: 'diamond', accent: '#c29bff' },
        { callsign: 'STRATA', glyph: 'bars', accent: '#ffd76a' }
    ];

    function rounded(x, y, w, h, r) { var p = new Path2D(); p.roundRect(x, y, w, h, r); return p; }
    // Body units: feet at y=0, up is negative, eye line at -260, crown at -290.
    var SHAPES = {
        torso: rounded(-22, -228, 44, 108, 12),
        belt: rounded(-21, -132, 42, 12, 4),
        helmet: glyph(function (p) {
            p.moveTo(-19, -232); p.lineTo(-20, -262);
            p.quadraticCurveTo(-20, -290, 0, -290); p.quadraticCurveTo(20, -290, 20, -262);
            p.lineTo(19, -232); p.closePath();
        }),
        visor: rounded(-14, -263, 28, 5, 2.5),
        fin: glyph(function (p) { p.moveTo(-5, -150); p.lineTo(-4, -262); p.lineTo(5, -280); p.lineTo(6, -150); p.closePath(); }),
        pack: rounded(-17, -222, 34, 76, 6),
        pauldron: glyph(function (p) { p.ellipse(0, 0, 13, 12, 0, 0, m.TAU); }),
        silhouette: glyph(function (p) {
            p.roundRect(-20, -125, 40, 125, 6); p.roundRect(-24, -230, 48, 112, 12);
            p.roundRect(-19, -290, 38, 62, 16); p.rect(-20, -272, 7, 120); p.rect(13, -272, 7, 120);
        })
    };

    function eyeLift(dropK) { return 420 * (1 - dropK) * (1 - dropK); }

    function drawGlyph(ctx, seat, x, y, size, color) {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(size, size);
        ctx.fillStyle = color;
        ctx.fill(GLYPHS[seat], 'evenodd');
        ctx.restore();
    }

    function drawPauldron(ctx, seat, x, y, side) {
        ctx.save();
        ctx.translate(x, y);
        if (side) ctx.scale(0.75, 1);
        ctx.fillStyle = ARMOR;
        ctx.fill(SHAPES.pauldron);
        ctx.strokeStyle = SEATS[seat].accent;
        ctx.lineWidth = 2.4;
        ctx.stroke(SHAPES.pauldron);
        drawGlyph(ctx, seat, 0, 0, 7.6, SUIT_DARK);
        ctx.restore();
    }

    function drawLeg(ctx, x, swing, tuck) {
        ctx.save();
        ctx.translate(x, -124);
        ctx.rotate(swing);
        ctx.fillStyle = SUIT;
        ctx.fillRect(-8, 0, 16, tuck ? 72 : 112);
        ctx.fillStyle = SUIT_DARK;
        ctx.fillRect(-9, tuck ? 62 : 104, 18 + (tuck ? 0 : 6), 12);
        ctx.restore();
    }

    function drawGun(ctx, view, pitch, aiming, firing, accent) {
        // view: 0 front, 1 back, +/-2 profile facing right/left.
        var dir = view === 2 ? 1 : view === -2 ? -1 : 0;
        var raise = aiming ? 0 : 0.42;
        ctx.save();
        ctx.translate(dir * 6, aiming ? -218 : -190);
        if (dir) {
            ctx.scale(dir, 1);
            ctx.rotate(-pitch + raise);
            ctx.fillStyle = SUIT;
            ctx.fillRect(-14, -6, 30, 12);
            ctx.fillStyle = SUIT_DARK;
            ctx.fillRect(4, -7, 70, 11);
            ctx.fillRect(18, 3, 9, 16);
            ctx.fillStyle = accent;
            ctx.fillRect(30, -7, 10, 3);
            if (firing) drawFlash(ctx, 80, -1.5, 16);
        } else if (view === 0) {
            ctx.translate(0, raise * 26 - pitch * 30);
            ctx.fillStyle = SUIT;
            ctx.fillRect(-20, -6, 40, 13);
            ctx.fillStyle = SUIT_DARK;
            ctx.fillRect(-9, -9, 18, 18);
            if (firing) drawFlash(ctx, 0, 0, 20);
        }
        ctx.restore();
    }

    function drawFlash(ctx, x, y, r) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = '#ffe2a0';
        ctx.beginPath();
        for (var i = 0; i < 8; i++) {
            var a = i * Math.PI / 4, rr = i % 2 ? r * 0.4 : r;
            ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
    }

    /** Co-op squadmate marker above the helmet: seat glyph, callsign and a mini HP bar. */
    function drawMarker(ctx, x, y, seat, hp) {
        var meta = SEATS[seat], w = 46, frac = m.clamp((hp ?? 100) / 100, 0, 1);
        ctx.save();
        ctx.font = '700 11px monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        var text = ctx.measureText(meta.callsign).width, left = x - (text + 16) / 2;
        ctx.fillStyle = 'rgba(5,10,14,0.78)';
        ctx.fillRect(left - 4, y - 21, text + 24, 26);
        drawGlyph(ctx, seat, left + 5, y - 12, 5, meta.accent);
        ctx.fillStyle = '#f2f8fb';
        ctx.fillText(meta.callsign, left + 14, y - 12);
        ctx.fillStyle = '#0b1217';
        ctx.fillRect(x - w / 2, y - 3, w, 5);
        ctx.fillStyle = frac > 0.5 ? meta.accent : '#ff5d6c';
        ctx.fillRect(x - w / 2, y - 3, w * frac, 5);
        ctx.restore();
    }

    /**
     * Draw one soldier. s: {seat, x, z, yaw, pitch, running, aiming, firing, dropK, phase}.
     * Co-op quests add coop: true and hp, which draw the squadmate marker.
     * Returns the projected depth, or 0 when off screen.
     */
    function draw(ctx, cam, s, time) {
        var lift = s.y ?? eyeLift(s.dropK);
        var feet = SD.project(s.x, SD.Range.floor + lift, s.z, cam);
        if (!feet.visible) return 0;
        var px = feet.scale;
        var h = HEIGHT * px;
        if (feet.x < -h || feet.x > SD.view.w + h || feet.y < -h * 0.2 || feet.y - h > SD.view.h) return 0;
        var seat = SEATS[s.seat] ? s.seat : 0;
        if (s.coop) {
            // Screen-space size, so the marker stays legible at any distance.
            drawMarker(ctx, feet.x, feet.y - h - 8, seat, s.hp);
        }

        // Which side of the suit faces the camera.
        var fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
        var vx = cam.x - s.x, vz = cam.z - s.z;
        var rel = Math.atan2(fx * vz - fz * vx, fx * vx + fz * vz);
        var view = Math.abs(rel) < 0.85 ? 0 : Math.abs(rel) > 2.3 ? 1 : (rel > 0 ? -2 : 2);
        var accent = SEATS[seat].accent;
        var descending = s.fall === undefined ? s.dropK < 1 : s.fall > 0;

        ctx.save();
        ctx.translate(feet.x, feet.y);
        ctx.scale(px, px);
        if (s.braked) {
            ctx.strokeStyle = '#a1ffe9';
            ctx.lineWidth = 2 / px;
            ctx.beginPath();
            ctx.ellipse(0, -120, 56, 133, -0.13, 0, m.TAU);
            ctx.stroke();
        }

        if (h < 46) {
            // Distant pose: one cached silhouette, pale shoulders and the visor point.
            ctx.fillStyle = SUIT;
            ctx.fill(SHAPES.silhouette);
            ctx.strokeStyle = RIM;
            ctx.lineWidth = 1.2 / px;
            ctx.stroke(SHAPES.silhouette);
            ctx.fillStyle = ARMOR;
            ctx.fillRect(-27, -228, 54, 16);
            if (view !== 1) { ctx.fillStyle = VISOR; ctx.fillRect(-12, -265, 24, 8); }
            if (s.firing) drawFlash(ctx, view === 2 ? 70 : view === -2 ? -70 : 0, -205, 22);
            ctx.restore();
            return feet.z;
        }

        var stride = 0;
        if (s.running && !descending) stride = SD.prefersReducedMotion() ? 0.35 : Math.sin(s.phase) * 0.5;
        var profile = view === 2 || view === -2;

        // Pack fins sit behind the body except in the back view.
        if (view !== 1) drawFins(ctx, view, descending, accent, time);
        if (descending) {
            drawLeg(ctx, -11, 0.5, true);
            drawLeg(ctx, 11, -0.3, true);
        } else if (profile) {
            drawLeg(ctx, 0, stride * (view === 2 ? -1 : 1), false);
            drawLeg(ctx, 0, -stride * (view === 2 ? -1 : 1), false);
        } else {
            drawLeg(ctx, -11, stride * 0.25, false);
            drawLeg(ctx, 11, -stride * 0.25, false);
        }
        ctx.save();
        if (profile) ctx.scale(0.7, 1);
        ctx.fillStyle = SUIT;
        ctx.fill(SHAPES.torso);
        ctx.strokeStyle = RIM;
        ctx.lineWidth = 1.4 / px;
        ctx.stroke(SHAPES.torso);
        ctx.fillStyle = SUIT_DARK;
        ctx.fill(SHAPES.belt);
        ctx.restore();
        if (view === 1) {
            ctx.fillStyle = SUIT_DARK;
            ctx.fill(SHAPES.pack);
            drawFins(ctx, view, descending, accent, time);
        }
        if (view === 0) {
            ctx.fillStyle = accent;
            ctx.fillRect(-4, -200, 8, 8);
        }
        if (view === 0 || profile) drawGun(ctx, view, s.pitch, s.aiming, s.firing, accent);
        if (profile) {
            drawPauldron(ctx, seat, 0, -214, true);
        } else {
            drawPauldron(ctx, seat, -22, -216, false);
            drawPauldron(ctx, seat, 22, -216, false);
        }
        ctx.save();
        if (profile) ctx.scale(0.85, 1);
        ctx.fillStyle = SUIT;
        ctx.fill(SHAPES.helmet);
        ctx.strokeStyle = RIM;
        ctx.lineWidth = 1.4 / px;
        ctx.stroke(SHAPES.helmet);
        ctx.restore();
        if (view === 0) {
            ctx.fillStyle = VISOR;
            ctx.fill(SHAPES.visor);
        } else if (profile) {
            ctx.fillStyle = VISOR;
            ctx.fillRect(view === 2 ? 6 : -17, -263, 11, 5);
        } else {
            ctx.fillStyle = SUIT_DARK;
            ctx.fillRect(-2, -288, 4, 50);
        }
        if (view === 1) drawGun(ctx, view, s.pitch, s.aiming, s.firing, accent);
        ctx.restore();
        return feet.z;
    }

    function drawFins(ctx, view, descending, accent, time) {
        var profile = view === 2 || view === -2;
        var spread = descending ? 10 : 0;
        var offsets = profile ? [view === 2 ? -16 : 16] : [-12 - spread, 12 + spread];
        for (var i = 0; i < offsets.length; i++) {
            ctx.save();
            ctx.translate(offsets[i], 0);
            if (!profile && descending) {
                // Flare each fin outward around its root on the pack.
                ctx.translate(0, -150);
                ctx.rotate((offsets[i] < 0 ? -1 : 1) * 0.18);
                ctx.translate(0, 150);
            }
            ctx.fillStyle = SUIT_DARK;
            ctx.fill(SHAPES.fin);
            ctx.fillStyle = accent;
            ctx.fillRect(-3, -272, 6, 6);
            if (descending) {
                var flicker = SD.prefersReducedMotion() ? 1 : 0.8 + Math.sin(time * 40 + i) * 0.2;
                ctx.globalCompositeOperation = 'lighter';
                ctx.fillStyle = 'rgba(120,210,255,0.55)';
                ctx.beginPath();
                ctx.moveTo(-6, -150);
                ctx.lineTo(6, -150);
                ctx.lineTo(0, -150 + 60 * flicker);
                ctx.closePath();
                ctx.fill();
            }
            ctx.restore();
        }
    }

    /** Helmet and shoulder glyph for the lobby portrait and the HUD callsign. */
    function drawBadge(canvas, seat) {
        var ctx = canvas.getContext('2d');
        var dpr = Math.min(2, window.devicePixelRatio || 1);
        var size = canvas.clientWidth || canvas.width;
        canvas.width = canvas.height = Math.round(size * dpr);
        ctx.setTransform(dpr * size / 100, 0, 0, dpr * size / 100, 0, 0);
        ctx.clearRect(0, 0, 100, 100);
        // The world helmet, enlarged, with one shoulder plate large enough to read the glyph.
        ctx.save();
        ctx.translate(40, 412);
        ctx.scale(1.4, 1.4);
        drawFins(ctx, 0, false, SEATS[seat].accent, 0);
        ctx.fillStyle = SUIT;
        ctx.fill(SHAPES.torso);
        ctx.fill(SHAPES.helmet);
        ctx.strokeStyle = RIM;
        ctx.lineWidth = 1.5;
        ctx.stroke(SHAPES.helmet);
        ctx.fillStyle = VISOR;
        ctx.fill(SHAPES.visor);
        ctx.restore();
        ctx.save();
        ctx.translate(74, 74);
        ctx.scale(1.9, 1.9);
        drawPauldron(ctx, seat, 0, 0, false);
        ctx.restore();
    }

    SD.Soldier = { HIT: HIT, SEATS: SEATS, GLYPHS: GLYPHS, draw: draw, drawBadge: drawBadge, drawGlyph: drawGlyph, eyeLift: eyeLift };
})(window.SD);
