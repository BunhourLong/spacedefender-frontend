/**
 * Space Defender — procedural audio engine.
 * CONTRACT (owned by js/audio.js):
 *
 *   SD.Audio.init()                     Create/resume the AudioContext. Safe to call repeatedly.
 *   SD.Audio.unlock()                   Called from a user gesture; resumes a suspended context.
 *   SD.Audio.setMuted(boolean)
 *   SD.Audio.isMuted()
 *   SD.Audio.toggleMuted()
 *   SD.Audio.shot(weaponId, opts)       weaponId: 'handgun' | 'shotgun' | 'sniper'; opts: {ads:boolean}
 *   SD.Audio.dryFire()
 *   SD.Audio.reloadStart(weaponId)
 *   SD.Audio.reloadStep(weaponId)
 *   SD.Audio.reloadEnd(weaponId)
 *   SD.Audio.switchWeapon()
 *   SD.Audio.hit(kind)                  kind: 'body' | 'bullseye' | 'kill'
 *   SD.Audio.impact()
 *   SD.Audio.waveStart(wave)
 *   SD.Audio.gameOver()
 *   SD.Audio.quest(kind)                kind: 'relay' | 'checkpoint' | 'recover' | 'windup' | 'strike'
 *   SD.Audio.uiHover()
 *   SD.Audio.uiClick()
 *   SD.Audio.update(dt)                 Optional ambient bed / voice cleanup. dt in seconds.
 *
 * Rules: 100% procedural WebAudio (no asset files, no network), no-ops before
 * init, master limiter to prevent clipping, voice limiting, and every call
 * must be safe when the context is suspended.
 */
window.SD = window.SD || {};
(function (SD) {
    'use strict';

    var MASTER_GAIN = 0.7;
    var MAX_VOICES = 28;

    var ctx = null;
    var comp = null;
    var master = null;
    var noiseBuf = null;
    var voices = [];
    var muted = false;
    var ambient = null;
    var ambientFailed = false;
    // resume() settles asynchronously; this wall-clock grace lets the very
    // first sounds from the same user gesture schedule instead of being lost.
    var unlockGraceUntil = 0;

    // ---------------------------------------------------------------------
    // Context / master chain
    // ---------------------------------------------------------------------

    function tryResume() {
        if (!ctx || !ctx.resume || ctx.state === 'running' || ctx.state === 'closed') return;
        try {
            var p = ctx.resume();
            if (p && typeof p.catch === 'function') p.catch(function () {});
        } catch (e) { /* resume is best-effort */ }
    }

    /** True when the graph exists and a sound can be scheduled right now. */
    function audioReady() {
        if (!ctx || !comp || !master) return false;
        if (typeof ctx.state !== 'string') return true;
        if (ctx.state === 'running') return true;
        if (ctx.state === 'suspended') {
            // Allow the unlock gesture's own sounds while resume() is in flight.
            if (Date.now() < unlockGraceUntil) return true;
            tryResume();
        }
        return false;
    }

    function buildGraph() {
        comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.knee.value = 10;
        comp.ratio.value = 6;
        comp.attack.value = 0.002;
        comp.release.value = 0.2;

        master = ctx.createGain();
        master.gain.value = muted ? 0 : MASTER_GAIN;
        comp.connect(master);
        master.connect(ctx.destination);

        // One shared noise table for every noise burst. Never reallocated.
        var len = Math.max(1, Math.round(ctx.sampleRate));
        noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
        var data = noiseBuf.getChannelData(0);
        for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

        startAmbient();
    }

    function init() {
        if (ctx && ctx.state !== 'closed') {
            tryResume();
            return;
        }
        if (ctx && ctx.state === 'closed') {
            ctx = null;
            comp = null;
            master = null;
            noiseBuf = null;
            voices.length = 0;
            ambient = null;
            ambientFailed = false;
        }
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        try {
            ctx = new AC();
        } catch (e) {
            ctx = null;
            return;
        }
        try {
            buildGraph();
        } catch (e2) {
            try { ctx.close(); } catch (e3) {}
            ctx = null;
            comp = null;
            master = null;
            noiseBuf = null;
            ambient = null;
            return;
        }
        tryResume();
    }

    function unlock() {
        init();
        if (ctx && ctx.state === 'suspended') unlockGraceUntil = Date.now() + 400;
        tryResume();
    }

    function rampMaster(seconds) {
        if (!ctx || !master) return;
        var t = ctx.currentTime;
        var target = muted ? 0 : MASTER_GAIN;
        var g = master.gain;
        try {
            // cancelAndHoldAtTime prevents a click when mute is toggled mid-ramp.
            if (typeof g.cancelAndHoldAtTime === 'function') {
                g.cancelAndHoldAtTime(t);
            } else {
                g.cancelScheduledValues(t);
                g.setValueAtTime(g.value, t);
            }
            g.linearRampToValueAtTime(target, t + seconds);
        } catch (e) {
            try { g.value = target; } catch (e2) {}
        }
    }

    function setMuted(v) {
        var m = !!v;
        if (m === muted) return;
        muted = m;
        if (master) rampMaster(0.06);
    }

    // ---------------------------------------------------------------------
    // Voice bookkeeping
    // ---------------------------------------------------------------------

    function releaseVoice(v) {
        if (!v || v.dead) return;
        v.dead = true;
        for (var i = 0; i < v.nodes.length; i++) {
            try { v.nodes[i].disconnect(); } catch (e) {}
        }
        v.nodes.length = 0;
        for (var j = voices.length - 1; j >= 0; j--) {
            if (voices[j] === v) voices.splice(j, 1);
        }
    }

    function pruneVoices() {
        if (!ctx) return;
        var t = ctx.currentTime;
        for (var i = voices.length - 1; i >= 0; i--) {
            var v = voices[i];
            if (v.dead || v.end <= t) releaseVoice(v);
        }
    }

    /**
     * Reserve a voice slot. Returns null when the cap is reached.
     * An optional trim scales that voice's whole bus, giving loud shots
     * deterministic headroom in front of the compressor.
     */
    function voice(duration, trim) {
        pruneVoices();
        if (voices.length >= MAX_VOICES) return null;
        var v = { nodes: [], pending: 0, end: ctx.currentTime + duration, dead: false, bus: null };
        if (trim && trim < 1) {
            v.bus = ctx.createGain();
            v.bus.gain.value = trim;
            v.bus.connect(comp);
            v.nodes.push(v.bus);
        }
        voices.push(v);
        return v;
    }

    function voiceEnd(v, t) {
        if (t > v.end) v.end = t;
    }

    /** Start a source, stop it just after its envelope, and free the voice. */
    function armSource(v, src, when, dur, offset) {
        var stopAt = when + dur + 0.03;
        v.pending++;
        src.onended = function () {
            src.onended = null;
            v.pending--;
            if (v.pending <= 0) releaseVoice(v);
        };
        try {
            if (offset === undefined) src.start(when);
            else src.start(when, offset);
            src.stop(stopAt);
        } catch (e) {
            v.pending--;
            try { src.disconnect(); } catch (e2) {}
        }
        voiceEnd(v, stopAt + 0.02);
    }

    /** Per-layer output, with a panner when the browser supports it. */
    function outputFor(v, pan) {
        var node;
        if (typeof ctx.createStereoPanner === 'function') {
            node = ctx.createStereoPanner();
            var p = pan || 0;
            node.pan.value = p < -1 ? -1 : (p > 1 ? 1 : p);
        } else {
            node = ctx.createGain();
        }
        node.connect(v.bus || comp);
        v.nodes.push(node);
        return node;
    }

    /**
     * Filtered noise burst.
     * opts: when, dur, type, freq, endFreq, q, peak, attack, pan, rate
     */
    function noiseLayer(v, o) {
        if (!v || !noiseBuf) return;
        var when = o.when;
        var dur = Math.max(0.02, o.dur);
        var attack = Math.max(0.001, o.attack || 0.002);
        var peak = o.peak || 0.2;
        var end = Math.max(when + attack + 0.005, when + dur);

        var src = ctx.createBufferSource();
        src.buffer = noiseBuf;
        src.loop = true;
        src.playbackRate.value = o.rate || 1;

        var filt = ctx.createBiquadFilter();
        filt.type = o.type || 'bandpass';
        filt.frequency.setValueAtTime(o.freq || 1000, when);
        if (o.endFreq) filt.frequency.exponentialRampToValueAtTime(o.endFreq, when + dur);
        filt.Q.value = o.q === undefined ? 1 : o.q;

        var g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, when);
        g.gain.linearRampToValueAtTime(peak, when + attack);
        g.gain.exponentialRampToValueAtTime(0.0001, end);

        var out = outputFor(v, o.pan);
        src.connect(filt);
        filt.connect(g);
        g.connect(out);
        v.nodes.push(src, filt, g);

        armSource(v, src, when, dur, Math.random() * 0.85);
    }

    /**
     * Pitched layer with an optional pitch glide.
     * opts: when, dur, type, freq, endFreq, peak, attack, pan, detune
     */
    function toneLayer(v, o) {
        if (!v) return;
        var when = o.when;
        var dur = Math.max(0.03, o.dur);
        var attack = Math.max(0.001, o.attack === undefined ? 0.002 : o.attack);
        var peak = o.peak || 0.15;
        var end = Math.max(when + attack + 0.005, when + dur);

        var osc = ctx.createOscillator();
        osc.type = o.type || 'sine';
        osc.frequency.setValueAtTime(o.freq, when);
        if (o.endFreq) {
            osc.frequency.exponentialRampToValueAtTime(o.endFreq, when + Math.max(0.02, dur * 0.8));
        }
        if (o.detune) osc.detune.value = o.detune;

        var g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, when);
        g.gain.linearRampToValueAtTime(peak, when + attack);
        g.gain.exponentialRampToValueAtTime(0.0001, end);

        var out = outputFor(v, o.pan);
        osc.connect(g);
        g.connect(out);
        v.nodes.push(osc, g);

        armSource(v, osc, when, dur);
    }

    // ---------------------------------------------------------------------
    // Ambient bed: two detuned low oscillators, slow filter LFO.
    // Deliberately outside the voice cap; it is a permanent, very quiet layer.
    // ---------------------------------------------------------------------

    function startAmbient() {
        if (ambient || ambientFailed || !ctx || !comp) return;
        try {
            var t = ctx.currentTime;

            var out = ctx.createGain();
            out.gain.setValueAtTime(0.0001, t);
            out.gain.linearRampToValueAtTime(0.05, t + 2);

            var filt = ctx.createBiquadFilter();
            filt.type = 'lowpass';
            filt.frequency.value = 180;
            filt.Q.value = 1.4;

            var lfo = ctx.createOscillator();
            lfo.type = 'sine';
            lfo.frequency.value = 0.07;
            var depth = ctx.createGain();
            depth.gain.value = 55;
            lfo.connect(depth);
            depth.connect(filt.frequency);

            var a = ctx.createOscillator();
            a.type = 'sine';
            a.frequency.value = 55;
            var b = ctx.createOscillator();
            b.type = 'triangle';
            b.frequency.value = 55.4;

            var mix = ctx.createGain();
            mix.gain.value = 0.5;
            a.connect(mix);
            b.connect(mix);
            mix.connect(filt);
            filt.connect(out);
            out.connect(comp);

            lfo.start(t);
            a.start(t);
            b.start(t);

            ambient = { out: out, filter: filt, lfo: lfo, a: a, b: b };
        } catch (e) {
            ambient = null;
            ambientFailed = true;
        }
    }

    // ---------------------------------------------------------------------
    // Weapons
    // ---------------------------------------------------------------------

    function weaponPitch(id) {
        if (id === 'shotgun') return 0.86;
        if (id === 'sniper') return 0.74;
        if (id === 'ternburst') return 1.12;
        if (id === 'kilnwheel') return 0.68;
        if (id === 'slipfin') return 1.3;
        if (id === 'parallax') return 1.45;
        return 1;
    }

    function playHandgun(ads, t) {
        var v = voice(0.4, 0.8);
        if (!v) return;
        var pan = (Math.random() - 0.5) * (ads ? 0.08 : 0.14);

        // Tight high crack plus a short transient edge.
        noiseLayer(v, {
            when: t, dur: ads ? 0.055 : 0.07, type: 'bandpass',
            freq: ads ? 2450 : 2200, q: 1.2, peak: ads ? 0.42 : 0.5,
            attack: 0.001, pan: pan, rate: 0.98 + Math.random() * 0.04
        });
        noiseLayer(v, {
            when: t, dur: 0.018, type: 'highpass', freq: 4400, q: 0.7,
            peak: 0.16, attack: 0.001, pan: pan
        });
        // Body thump.
        toneLayer(v, {
            when: t, freq: 150, endFreq: 65, dur: ads ? 0.11 : 0.13,
            type: 'sine', peak: ads ? 0.58 : 0.52, attack: 0.002, pan: pan
        });
        // Slide/chamber mechanical tail.
        noiseLayer(v, {
            when: t + (ads ? 0.045 : 0.055), dur: 0.03, type: 'bandpass',
            freq: 3600, q: 5, peak: 0.08, attack: 0.001, pan: pan
        });
    }

    function playShotgun(ads, t) {
        var v = voice(0.9, 0.72);
        if (!v) return;
        var pan = (Math.random() - 0.5) * 0.1;
        var width = ads ? 0.09 : 0.2;

        // Hard transient.
        noiseLayer(v, {
            when: t, dur: 0.04, type: 'highpass', freq: 1300, q: 0.7,
            peak: ads ? 0.42 : 0.54, attack: 0.001,
            pan: pan - width * 0.5, rate: 0.95 + Math.random() * 0.1
        });
        noiseLayer(v, {
            when: t, dur: 0.02, type: 'bandpass', freq: 2800, q: 2,
            peak: 0.22, attack: 0.001, pan: pan
        });
        // Broad low boom.
        noiseLayer(v, {
            when: t + 0.002, dur: ads ? 0.22 : 0.26, type: 'lowpass',
            freq: 900, endFreq: 220, q: 0.9, peak: ads ? 0.48 : 0.62,
            attack: 0.003, pan: pan
        });
        toneLayer(v, {
            when: t, freq: 95, endFreq: 38, dur: ads ? 0.22 : 0.26,
            type: 'sine', peak: ads ? 0.55 : 0.66, attack: 0.003, pan: pan
        });
        // Long room tail, panned wide for weight.
        noiseLayer(v, {
            when: t + 0.03, dur: ads ? 0.22 : 0.34, type: 'lowpass',
            freq: 420, endFreq: 150, q: 0.8, peak: ads ? 0.1 : 0.17,
            attack: 0.012, pan: pan + width * 0.5
        });
    }

    function playSniper(ads, t) {
        var v = voice(1.0, 0.68);
        if (!v) return;
        var pan = (Math.random() - 0.5) * 0.1;

        // Supersonic crack.
        noiseLayer(v, {
            when: t, dur: 0.045, type: 'highpass', freq: 2500, q: 0.8,
            peak: ads ? 0.36 : 0.52, attack: 0.001,
            pan: pan, rate: 0.96 + Math.random() * 0.08
        });
        noiseLayer(v, {
            when: t, dur: 0.018, type: 'bandpass', freq: 5200, q: 1.4,
            peak: 0.18, attack: 0.001, pan: pan
        });
        // Deep boom.
        toneLayer(v, {
            when: t, freq: 75, endFreq: 32, dur: ads ? 0.34 : 0.42,
            type: 'sine', peak: ads ? 0.68 : 0.8, attack: 0.003, pan: pan
        });
        noiseLayer(v, {
            when: t + 0.004, dur: ads ? 0.26 : 0.32, type: 'lowpass',
            freq: 520, endFreq: 140, q: 0.9, peak: ads ? 0.26 : 0.38,
            attack: 0.004, pan: pan
        });
        // Airy delayed tail with a slow lowpass sweep.
        noiseLayer(v, {
            when: t + 0.06, dur: ads ? 0.38 : 0.5, type: 'lowpass',
            freq: 3000, endFreq: 500, q: 0.7, peak: ads ? 0.08 : 0.15,
            attack: 0.02, pan: pan + 0.18
        });
        // Distance slap.
        noiseLayer(v, {
            when: t + 0.11, dur: 0.1, type: 'bandpass', freq: 1200, q: 1.2,
            peak: ads ? 0.04 : 0.08, attack: 0.003, pan: pan - 0.22
        });
    }

    var armorySounds = {
        ternburst: { freq: 410, end: 230, noise: 2100, duration: 0.075, type: 'triangle' },
        kilnwheel: { freq: 105, end: 56, noise: 920, duration: 0.15, type: 'sawtooth' },
        slipfin: { freq: 680, end: 380, noise: 3600, duration: 0.045, type: 'square' },
        parallax: { freq: 810, end: 108, noise: 1350, duration: 0.24, type: 'triangle' }
    };

    function shot(weaponId, opts) {
        if (!audioReady()) return;
        var ads = !!(opts && opts.ads);
        var t = ctx.currentTime;
        if (weaponId === 'shotgun') playShotgun(ads, t);
        else if (weaponId === 'sniper') playSniper(ads, t);
        else if (weaponId === 'handgun') playHandgun(ads, t);
        else {
            var sound = armorySounds[weaponId];
            var v = voice(sound.duration + 0.04, 0.68);
            if (!v) return;
            var power = opts && opts.power !== undefined ? 0.42 + opts.power * 0.58 : 1;
            toneLayer(v, { when: t, freq: sound.freq * power, endFreq: sound.end,
                dur: sound.duration, type: sound.type, peak: 0.22 * power, attack: 0.002 });
            noiseLayer(v, { when: t, freq: sound.noise, q: 2, type: 'bandpass',
                dur: sound.duration * 0.52, peak: (ads ? 0.16 : 0.21) * power, attack: 0.001 });
        }
    }

    function charge() {
        if (!audioReady()) return;
        var v = voice(0.19);
        if (!v) return;
        toneLayer(v, { when: ctx.currentTime, freq: 220, endFreq: 660,
            dur: 0.17, type: 'sine', peak: 0.1, attack: 0.025 });
    }

    function dryFire() {
        if (!audioReady()) return;
        var t = ctx.currentTime;
        var v = voice(0.2);
        if (!v) return;
        var pan = (Math.random() - 0.5) * 0.1;
        noiseLayer(v, {
            when: t, dur: 0.02, type: 'bandpass', freq: 3300, q: 6,
            peak: 0.08, attack: 0.001, pan: pan
        });
        noiseLayer(v, {
            when: t + 0.05, dur: 0.022, type: 'bandpass', freq: 2400, q: 5,
            peak: 0.065, attack: 0.001, pan: pan
        });
    }

    function reloadStart(id) {
        if (!audioReady()) return;
        var t = ctx.currentTime;
        var v = voice(0.25);
        if (!v) return;
        var s = weaponPitch(id);
        var pan = (Math.random() - 0.5) * 0.08;
        // Magazine release clack.
        noiseLayer(v, {
            when: t, dur: 0.05, type: 'bandpass', freq: 2200 * s, q: 3,
            peak: 0.18, attack: 0.001, pan: pan
        });
        toneLayer(v, {
            when: t, freq: 170 * s, endFreq: 80, dur: 0.055,
            type: 'sine', peak: 0.12, attack: 0.001, pan: pan
        });
        noiseLayer(v, {
            when: t + 0.035, dur: 0.022, type: 'bandpass', freq: 3800 * s, q: 5,
            peak: 0.055, attack: 0.001, pan: pan
        });
    }

    function reloadStep(id) {
        if (!audioReady()) return;
        var t = ctx.currentTime;
        var v = voice(0.3);
        if (!v) return;
        // Slight per-step variation so repeated shells do not sound machine-like.
        var s = weaponPitch(id) * (0.96 + Math.random() * 0.08);
        var pan = (Math.random() - 0.5) * 0.12;
        noiseLayer(v, {
            when: t, dur: 0.04, type: 'bandpass', freq: 2900 * s, q: 4,
            peak: 0.16, attack: 0.001, pan: pan
        });
        noiseLayer(v, {
            when: t + 0.012, dur: 0.018, type: 'bandpass', freq: 4200 * s, q: 6,
            peak: 0.06, attack: 0.001, pan: pan
        });
        // Metallic ring.
        toneLayer(v, {
            when: t + 0.004, freq: 2500 * s, dur: 0.08,
            type: 'sine', peak: 0.05, attack: 0.001, pan: pan
        });
        toneLayer(v, {
            when: t + 0.006, freq: 3720 * s, dur: 0.05,
            type: 'sine', peak: 0.028, attack: 0.001, pan: pan
        });
    }

    function reloadEnd(id) {
        if (!audioReady()) return;
        var t = ctx.currentTime;
        var v = voice(0.4);
        if (!v) return;
        var s = weaponPitch(id);
        var pan = (Math.random() - 0.5) * 0.08;
        // Bolt slam.
        noiseLayer(v, {
            when: t, dur: 0.07, type: 'lowpass', freq: 1500, q: 0.9,
            peak: 0.24, attack: 0.001, pan: pan
        });
        toneLayer(v, {
            when: t, freq: 140 * s, endFreq: 62, dur: 0.12,
            type: 'sine', peak: 0.26, attack: 0.001, pan: pan
        });
        // Small servo whir.
        toneLayer(v, {
            when: t + 0.035, freq: 700 * s, endFreq: 1050 * s, dur: 0.12,
            type: 'triangle', peak: 0.045, attack: 0.01, pan: pan
        });
        noiseLayer(v, {
            when: t + 0.04, dur: 0.03, type: 'bandpass', freq: 2500 * s, q: 4,
            peak: 0.07, attack: 0.001, pan: pan
        });
    }

    function switchWeapon() {
        if (!audioReady()) return;
        var t = ctx.currentTime;
        var v = voice(0.5);
        if (!v) return;
        var pan = (Math.random() - 0.5) * 0.1;
        // Mechanical clack.
        noiseLayer(v, {
            when: t, dur: 0.045, type: 'bandpass', freq: 2700, q: 3,
            peak: 0.15, attack: 0.001, pan: pan
        });
        toneLayer(v, {
            when: t, freq: 180, endFreq: 90, dur: 0.06,
            type: 'sine', peak: 0.11, attack: 0.001, pan: pan
        });
        // Servo whir.
        toneLayer(v, {
            when: t + 0.04, freq: 480, endFreq: 860, dur: 0.18,
            type: 'triangle', peak: 0.05, attack: 0.02, pan: pan
        });
        noiseLayer(v, {
            when: t + 0.045, dur: 0.12, type: 'bandpass', freq: 1800, q: 2,
            peak: 0.025, attack: 0.02, pan: pan
        });
    }

    // ---------------------------------------------------------------------
    // Feedback
    // ---------------------------------------------------------------------

    function hit(kind) {
        if (!audioReady()) return;
        var t = ctx.currentTime;
        var pan = (Math.random() - 0.5) * 0.18;
        var v;

        if (kind === 'bullseye') {
            v = voice(0.8);
            if (!v) return;
            // Two-note bell with a beating shimmer and a sparkle octave.
            toneLayer(v, {
                when: t, freq: 1320, dur: 0.35, type: 'sine',
                peak: 0.22, attack: 0.001, pan: pan
            });
            toneLayer(v, {
                when: t, freq: 1324, dur: 0.3, type: 'sine',
                peak: 0.09, attack: 0.001, pan: pan
            });
            toneLayer(v, {
                when: t + 0.09, freq: 1760, dur: 0.45, type: 'sine',
                peak: 0.2, attack: 0.001, pan: pan
            });
            toneLayer(v, {
                when: t + 0.09, freq: 2640, dur: 0.16, type: 'sine',
                peak: 0.045, attack: 0.001, pan: pan
            });
            noiseLayer(v, {
                when: t + 0.09, dur: 0.02, type: 'bandpass', freq: 5000,
                q: 2, peak: 0.035, attack: 0.001, pan: pan
            });
        } else if (kind === 'kill') {
            v = voice(0.7);
            if (!v) return;
            // Low confirm thud plus a short rising zap.
            toneLayer(v, {
                when: t, freq: 95, endFreq: 52, dur: 0.28,
                type: 'sine', peak: 0.26, attack: 0.002, pan: pan
            });
            noiseLayer(v, {
                when: t, dur: 0.2, type: 'lowpass', freq: 320, endFreq: 120,
                q: 0.8, peak: 0.14, attack: 0.004, pan: pan
            });
            toneLayer(v, {
                when: t + 0.03, freq: 320, endFreq: 980, dur: 0.16,
                type: 'triangle', peak: 0.055, attack: 0.004, pan: pan
            });
        } else {
            v = voice(0.25);
            if (!v) return;
            // Short bright body blip.
            toneLayer(v, {
                when: t, freq: 945 + Math.random() * 15, dur: 0.06,
                type: 'sine', peak: 0.2, attack: 0.001, pan: pan
            });
            noiseLayer(v, {
                when: t, dur: 0.024, type: 'bandpass', freq: 4200, q: 3,
                peak: 0.075, attack: 0.001, pan: pan
            });
        }
    }

    function impact() {
        if (!audioReady()) return;
        var t = ctx.currentTime;
        var v = voice(0.15);
        if (!v) return;
        var pan = (Math.random() - 0.5) * 0.24;
        // Very quiet range-floor tick.
        noiseLayer(v, {
            when: t, dur: 0.03, type: 'bandpass', freq: 1700, q: 1.6,
            peak: 0.035, attack: 0.001, pan: pan
        });
        toneLayer(v, {
            when: t, freq: 220, endFreq: 160, dur: 0.035,
            type: 'sine', peak: 0.03, attack: 0.001, pan: pan
        });
    }

    function waveStart(wave) {
        if (!audioReady()) return;
        var t = ctx.currentTime;
        var w = Number(wave);
        if (!isFinite(w) || w < 1) w = 1;
        w = Math.min(8, Math.round(w));
        // Pitch climbs with the wave number, clamped so it never gets shrill.
        var f = 110 * Math.pow(2, ((w - 1) * 1.5) / 12);
        var v = voice(1.0);
        if (!v) return;
        var pan = (Math.random() - 0.5) * 0.06;

        toneLayer(v, {
            when: t, freq: f, endFreq: f * 2, dur: 0.8,
            type: 'triangle', peak: 0.16, attack: 0.22, pan: pan
        });
        toneLayer(v, {
            when: t, freq: f * 1.007, endFreq: f * 2.014, dur: 0.8,
            type: 'triangle', peak: 0.06, attack: 0.26, pan: pan
        });
        toneLayer(v, {
            when: t, freq: f * 0.5, dur: 0.8,
            type: 'sine', peak: 0.06, attack: 0.2, pan: pan
        });
        noiseLayer(v, {
            when: t + 0.05, dur: 0.7, type: 'lowpass', freq: 300, endFreq: 2400,
            q: 0.7, peak: 0.035, attack: 0.2, pan: pan
        });
        // Confirming beep on top of the swell.
        toneLayer(v, {
            when: t + 0.6, freq: f * 3, dur: 0.18,
            type: 'sine', peak: 0.12, attack: 0.002, pan: pan
        });
    }

    function gameOver() {
        if (!audioReady()) return;
        var t = ctx.currentTime;
        var v = voice(1.6);
        if (!v) return;
        var notes = [220, 174.61, 146.83]; // A3, F3, D3: descending D-minor shape.
        var pan = (Math.random() - 0.5) * 0.04;
        for (var i = 0; i < notes.length; i++) {
            var at = t + i * 0.32;
            toneLayer(v, {
                when: at, freq: notes[i], dur: 0.62,
                type: 'sine', peak: 0.16, attack: 0.008, pan: pan
            });
            toneLayer(v, {
                when: at, freq: notes[i] * 2, dur: 0.4,
                type: 'triangle', peak: 0.035, attack: 0.008, pan: pan
            });
        }
    }

    // Quest cues as [frequency, delay, end frequency, duration, wave] notes.
    var QUEST_CUES = {
        relay: [[523.25, 0], [783.99, 0.09]],
        checkpoint: [[392, 0], [523.25, 0.12], [659.25, 0.24], [783.99, 0.36, 0, 0.5]],
        recover: [[660, 0, 330, 0.18], [440, 0.12, 0, 0.16]],
        windup: [[55, 0, 220, 1.7, 'sawtooth']],
        strike: [[96, 0, 38, 0.4, 'square']]
    };

    function quest(kind) {
        var notes = QUEST_CUES[kind];
        if (!notes || !audioReady()) return;
        var t = ctx.currentTime;
        var v = voice(2);
        if (!v) return;
        notes.forEach(function (n) {
            toneLayer(v, { when: t + n[1], freq: n[0], endFreq: n[2] || 0, dur: n[3] || 0.22,
                type: n[4] || 'triangle', peak: 0.13, attack: 0.006, pan: 0 });
        });
    }

    // ---------------------------------------------------------------------
    // UI
    // ---------------------------------------------------------------------

    function uiHover() {
        if (!audioReady()) return;
        var t = ctx.currentTime;
        var v = voice(0.12);
        if (!v) return;
        noiseLayer(v, {
            when: t, dur: 0.018, type: 'bandpass', freq: 3600, q: 8,
            peak: 0.028, attack: 0.001, pan: (Math.random() - 0.5) * 0.08
        });
    }

    function uiClick() {
        if (!audioReady()) return;
        var t = ctx.currentTime;
        var v = voice(0.2);
        if (!v) return;
        var pan = (Math.random() - 0.5) * 0.08;
        noiseLayer(v, {
            when: t, dur: 0.018, type: 'bandpass', freq: 2900, q: 6,
            peak: 0.048, attack: 0.001, pan: pan
        });
        noiseLayer(v, {
            when: t + 0.045, dur: 0.02, type: 'bandpass', freq: 2400, q: 5,
            peak: 0.036, attack: 0.001, pan: pan
        });
    }

    function update(dt) {
        if (!ctx) return;
        pruneVoices();
        // The ambient bed is fully scheduled inside WebAudio; retry the graph
        // if an earlier attempt failed to build. dt is accepted for future
        // per-frame modulation but no JS integration is required today.
        if (!ambient && !ambientFailed) startAmbient();
    }

    // ---------------------------------------------------------------------
    // Public API
    // ---------------------------------------------------------------------

    SD.Audio = {
        init: init,
        unlock: unlock,
        setMuted: setMuted,
        isMuted: function () { return muted; },
        toggleMuted: function () {
            setMuted(!muted);
            return muted;
        },
        shot: shot,
        charge: charge,
        dryFire: dryFire,
        reloadStart: reloadStart,
        reloadStep: reloadStep,
        reloadEnd: reloadEnd,
        switchWeapon: switchWeapon,
        hit: hit,
        impact: impact,
        waveStart: waveStart,
        gameOver: gameOver,
        quest: quest,
        uiHover: uiHover,
        uiClick: uiClick,
        update: update
    };
})(window.SD);
