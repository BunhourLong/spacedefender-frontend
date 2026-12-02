/**
 * Space Defender — core utilities.
 * Loaded first. Owns the SD namespace, math helpers, spring physics,
 * viewport sizing and the pseudo-3D camera projection shared by every module.
 */
window.SD = window.SD || {};
(function (SD) {
    'use strict';

    var TAU = Math.PI * 2;
    var DEG = Math.PI / 180;

    function clamp(v, min, max) { return v < min ? min : v > max ? max : v; }
    function lerp(a, b, t) { return a + (b - a) * t; }
    function invLerp(a, b, v) { return clamp((v - a) / (b - a), 0, 1); }
    function damp(a, b, lambda, dt) { return lerp(a, b, 1 - Math.exp(-lambda * dt)); }
    function rand(min, max) {
        if (min === undefined) { min = 0; max = 1; }
        if (max === undefined) { max = min; min = 0; }
        return min + Math.random() * (max - min);
    }
    function randInt(min, max) { return Math.floor(rand(min, max + 1)); }
    function chance(p) { return Math.random() < p; }
    function pick(list) { return list[(Math.random() * list.length) | 0]; }
    function sign(v) { return v < 0 ? -1 : v > 0 ? 1 : 0; }

    function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
    function easeInCubic(t) { return t * t * t; }
    function easeInOutCubic(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
    function easeOutExpo(t) { return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t); }
    function easeOutBack(t) {
        var c1 = 1.70158, c3 = c1 + 1;
        return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    }
    function smoothstep(a, b, x) {
        var t = clamp((x - a) / (b - a), 0, 1);
        return t * t * (3 - 2 * t);
    }

    function formatScore(n) { return Math.round(n).toLocaleString('en-US'); }
    function pad2(n) { return String(n).padStart(2, '0'); }

    /**
     * Semi-implicit spring integrator. Sub-steps so stiff springs stay stable
     * at low frame rates. dt is in seconds.
     */
    function Spring(value, stiffness, damping) {
        this.value = value || 0;
        this.target = this.value;
        this.velocity = 0;
        this.stiffness = stiffness || 170;
        this.damping = damping || 18;
    }
    Spring.prototype.set = function (v) {
        this.value = v;
        this.target = v;
        this.velocity = 0;
        return this;
    };
    Spring.prototype.kick = function (v) {
        this.velocity += v;
        return this;
    };
    Spring.prototype.update = function (dt) {
        var steps = clamp(Math.ceil(dt / 0.008), 1, 5);
        var h = dt / steps;
        for (var i = 0; i < steps; i++) {
            var force = (this.target - this.value) * this.stiffness - this.velocity * this.damping;
            this.velocity += force * h;
            this.value += this.velocity * h;
        }
        return this.value;
    };

    // ---------------------------------------------------------------------
    // Viewport + projection
    // ---------------------------------------------------------------------

    var BASE_FOV = 68;
    var view = {
        w: 0, h: 0, dpr: 1,
        cx: 0, cy: 0, px: 0, py: 0,
        f: 1, baseF: 1, fov: BASE_FOV,
        near: 30, far: 7000
    };

    function setProjection(aim) {
        // Scale the picture about the free cursor so its ray stays fixed as
        // the focal length changes. Pointer lock uses the viewport center.
        var scale = view.f / view.baseF;
        view.px = aim ? aim.x + (view.cx - aim.x) * scale : view.cx;
        view.py = aim ? aim.y + (view.cy - aim.y) * scale : view.cy;
    }

    function setFov(fov, aim) {
        view.fov = fov;
        view.f = (view.h * 0.5) / Math.tan(fov * DEG * 0.5);
        setProjection(aim);
    }

    function resize(canvas, container) {
        var rect = (container || canvas).getBoundingClientRect();
        var w = Math.max(320, Math.round(rect.width));
        var h = Math.max(240, Math.round(rect.height));
        var dpr = Math.min(2, window.devicePixelRatio || 1);
        view.w = w;
        view.h = h;
        view.dpr = dpr;
        view.cx = w * 0.5;
        view.cy = h * 0.5;
        view.baseF = view.cy / Math.tan(BASE_FOV * DEG * 0.5);
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.width = w + 'px';
        canvas.style.height = h + 'px';
        setFov(view.fov);
        return view;
    }

    /** World point -> camera space (+z forward, +y up). */
    function toCamera(x, y, z, camera, out) {
        x -= camera.x || 0;
        y -= camera.y || 0;
        z -= camera.z || 0;
        var cyw = Math.cos(camera.yaw), syw = Math.sin(camera.yaw);
        var cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
        var dx = x * cyw - z * syw;
        var dz0 = x * syw + z * cyw;
        var dy = y * cp - dz0 * sp;
        var dz = y * sp + dz0 * cp;
        out = out || {};
        out.x = dx;
        out.y = dy;
        out.z = dz;
        return out;
    }

    var _cam = {};
    /**
     * Project a world point to screen space.
     * Returns {x, y, z, scale, visible}; scale converts world units to pixels.
     */
    function project(x, y, z, camera, out) {
        return cameraToScreen(toCamera(x, y, z, camera, _cam), out);
    }

    /** Screen point -> normalized camera-space ray direction. */
    function screenRay(sx, sy) {
        var nx = (sx - view.px) / view.f;
        var ny = -(sy - view.py) / view.f;
        var len = Math.sqrt(nx * nx + ny * ny + 1);
        return { x: nx / len, y: ny / len, z: 1 / len };
    }

    /** Closest approach of camera-space point to a ray. Returns t (depth) and squared distance. */
    function rayPointDistance(ray, point) {
        var t = point.x * ray.x + point.y * ray.y + point.z * ray.z;
        var px = point.x - ray.x * t;
        var py = point.y - ray.y * t;
        var pz = point.z - ray.z * t;
        return { t: t, d2: px * px + py * py + pz * pz };
    }

    /** Project a camera-space point straight to screen (no rotation). */
    function cameraToScreen(p, out) {
        out = out || {};
        if (p.z <= view.near) {
            out.visible = false;
            out.x = -1e5; out.y = -1e5; out.scale = 0; out.z = p.z;
            return out;
        }
        out.x = view.px + (p.x / p.z) * view.f;
        out.y = view.py - (p.y / p.z) * view.f;
        out.scale = view.f / p.z;
        out.z = p.z;
        out.visible = true;
        return out;
    }

    function worldRay(ray, camera) {
        var cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw);
        var cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
        var z = ray.z * cp - ray.y * sp;
        return { x: ray.x * cy + z * sy, y: ray.y * cp + ray.z * sp, z: z * cy - ray.x * sy };
    }

    function clipNear(a, b) {
        var z = view.near + 0.01;
        var t = (z - a.z) / (b.z - a.z);
        return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: z };
    }

    // ---------------------------------------------------------------------
    // DOM helpers
    // ---------------------------------------------------------------------

    function $(id) { return document.getElementById(id); }
    function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
    function show(el) { if (el) el.classList.remove('hidden'); }
    function hide(el) { if (el) el.classList.add('hidden'); }
    function setText(el, text) { if (el && el.textContent !== String(text)) el.textContent = text; }

    var motionPreference = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    function prefersReducedMotion() { return !!(motionPreference && motionPreference.matches); }

    SD.math = {
        TAU: TAU, DEG: DEG,
        clamp: clamp, lerp: lerp, invLerp: invLerp, damp: damp,
        rand: rand, randInt: randInt, chance: chance, pick: pick, sign: sign,
        easeOutCubic: easeOutCubic, easeInCubic: easeInCubic,
        easeInOutCubic: easeInOutCubic, easeOutExpo: easeOutExpo,
        easeOutBack: easeOutBack, smoothstep: smoothstep,
        formatScore: formatScore, pad2: pad2,
        Spring: Spring
    };

    SD.view = view;
    SD.resize = resize;
    SD.setFov = setFov;
    SD.setProjection = setProjection;
    SD.toCamera = toCamera;
    SD.project = project;
    SD.screenRay = screenRay;
    SD.worldRay = worldRay;
    SD.clipNear = clipNear;
    SD.rayPointDistance = rayPointDistance;
    SD.cameraToScreen = cameraToScreen;

    SD.dom = { $: $, $$: $$, show: show, hide: hide, setText: setText };
    SD.prefersReducedMotion = prefersReducedMotion;
})(window.SD);
