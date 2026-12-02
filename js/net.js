/**
 * Space Defender — room client.
 * Create or join over HTTPS, then hold one WebTransport session to the Go
 * server: a reliable stream of JSON lines (hello, fire, reload, loadout,
 * confirmed outcomes) and unreliable datagrams (30 Hz movement and aim up,
 * snapshots down). The server is authoritative; this module predicts the
 * local soldier, reconciles to acknowledged input and interpolates peers.
 */
(function (SD) {
    'use strict';

    var m = SD.math;
    var TICK_MS = 1000 / 30;
    var INTERP_TICKS = 3;
    var STORE = 'spaceDefenderSeat';
    var BITS = { KeyW: 1, KeyA: 2, KeyS: 4, KeyD: 8, Space: 32 };
    var ERRORS = {
        404: 'No room has that ID. Check it with your host.',
        410: 'That room has expired. Ask the host to create a new one.',
        409: 'That room is full: all five seats are taken.',
        503: 'The room server is at capacity. Try again shortly.'
    };
    var encoder = new TextEncoder();
    var decoder = new TextDecoder();

    function load() {
        try { return JSON.parse(sessionStorage.getItem(STORE)); } catch (e) { return null; }
    }
    function save(seat) {
        try {
            if (seat) sessionStorage.setItem(STORE, JSON.stringify(seat));
            else sessionStorage.removeItem(STORE);
        } catch (e) { /* storage unavailable: a reload starts a new seat */ }
    }
    function keySet(bits) {
        return { has: function (code) { return (bits & (BITS[code] || 0)) !== 0; } };
    }

    var Net = {
        wt: null,
        writer: null,
        dgram: null,
        room: null,
        seat: -1,
        lobby: null,
        run: null,
        datagrams: false,
        offset: null,
        clockEpoch: 0, // the server's clock epoch: it changes when a stall dropped wall time
        lastSnap: -1,
        stale: 0,
        rejects: 0,
        refused: {}, // reject counts by 'what why'
        seq: 0,
        acc: 0,
        sent: [],
        pending: [],
        pred: { x: 0, z: 0 },
        prev: { x: 0, z: 0 },
        moving: false,
        remotes: {},
        loadouts: {},
        shotId: 0,
        reloadSeq: 0,
        reloadId: 0, // the newest reload request; older rejects must not cancel it
        acked: 0, // last own shot the server answered, accepted or not
        accepted: 0, // own shots the server accepted
        connecting: false,

        active: function () { return !!this.wt; },
        isHost: function () { return !!this.lobby && this.lobby.host === this.seat; },
        playersReady: function (map) {
            if (map === 'orbital') return true;
            var online = this.lobby.players.filter(p => p.online);
            return online.length >= (map === 'warden' ? 1 : 2) && online.every(p => p.udp);
        },
        tickNow: function () { return this.offset === null ? 0 : (performance.now() - this.offset) / TICK_MS; },
        saved: function () { return load(); },

        create: function () { return this.enter(null, ''); },

        join: function (id) {
            id = String(id || '').trim().toUpperCase();
            if (!/^[A-HJ-NP-Z2-9]{6}$/.test(id)) {
                return Promise.reject(new Error('Room IDs are six letters and digits, such as K7QMZP.'));
            }
            var seat = load();
            return this.enter(id, seat && seat.room === id ? seat.token : '');
        },

        enter: async function (id, token) {
            this.connecting = true;
            try {
                await this.admit(id, token);
            } finally {
                this.connecting = false;
            }
        },

        admit: async function (id, token) {
            if (this.wt) this.leave();
            if (!window.isSecureContext) {
                throw new Error('Rooms need the secure https:// address that the room server prints when it starts.');
            }
            if (typeof WebTransport !== 'function') {
                throw new Error('This browser has no WebTransport, which rooms need for UDP datagrams. Use a current Chrome, Edge or Firefox.');
            }
            var res;
            try {
                res = await fetch(id ? '/api/rooms/' + id + '/join' : '/api/rooms', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token: token })
                });
            } catch (e) {
                throw new Error('Cannot reach the room server. Open the https:// address it prints when it starts.');
            }
            var body = await res.json().catch(function () { return {}; });
            if (body.error === 'playing') throw new Error('A survival round or quest is in progress. Join when it ends.');
            if (!res.ok) throw new Error(ERRORS[res.status] || 'The room server refused the request (' + res.status + ').');
            save({ room: body.room, token: body.token });
            await this.connect(body);
        },

        connect: async function (a) {
            var hash = Uint8Array.from(atob(a.certHash), function (c) { return c.charCodeAt(0); });
            var wt = new WebTransport('https://' + location.host + a.wt, {
                serverCertificateHashes: [{ algorithm: 'sha-256', value: hash }],
                requireUnreliable: true
            });
            var timer;
            try {
                await Promise.race([wt.ready, new Promise(function (resolve, reject) {
                    timer = setTimeout(function () { reject(new Error('timeout')); }, 8000);
                })]);
            } catch (e) {
                try { wt.close(); } catch (x) { /* already closed */ }
                throw new Error('Could not open a UDP (QUIC) connection to the room server on port ' +
                    (location.port || '443') + '. A firewall or the network may block UDP.');
            } finally {
                clearTimeout(timer);
            }
            var stream = await wt.createBidirectionalStream();
            this.reset();
            this.wt = wt;
            this.writer = stream.writable.getWriter();
            this.dgram = wt.datagrams.writable.getWriter();
            this.room = a.room;
            this.seat = a.seat;
            this.send({ t: 'hello', room: a.room, token: a.token });
            this.readLines(stream.readable, wt);
            this.readDatagrams(wt);
            var self = this;
            wt.closed.catch(function () {}).then(function () { self.closed(wt); });
            setTimeout(function () {
                if (self.wt === wt && !self.datagrams) {
                    SD.UI.lobbyStatus('Connected, but UDP datagrams are not arriving. The network may drop them, so this room cannot be played from here.', 'bad');
                }
            }, 4000);
        },

        reset: function () {
            this.wt = this.writer = this.dgram = this.lobby = this.run = null;
            this.room = null;
            this.seat = -1;
            this.datagrams = false;
            this.offset = null;
            this.clockEpoch = 0;
            this.lastSnap = -1;
            this.stale = this.rejects = this.seq = this.acc = this.shotId = this.acked = this.accepted = 0;
            this.refused = {};
            this.sent = [];
            this.pending = [];
            this.remotes = {};
            this.loadouts = {};
            this.body = null;
            this.zone = 0;
            this.remaining = 0;
            this.recovers = 0;
            this.spectator = null;
        },

        leave: function () {
            var wt = this.wt;
            if (!wt) return;
            this.send({ t: 'leave' });
            save(null);
            this.reset();
            setTimeout(function () { try { wt.close(); } catch (e) { /* closed */ } }, 50);
        },

        closed: function (wt) {
            if (this.wt !== wt) return;
            var room = this.room;
            this.reset();
            SD.Game.leaveRoom('Connection to room ' + room + ' was lost. Join again within 90 seconds to keep your seat and score.');
        },

        send: function (msg) {
            if (this.writer) this.writer.write(encoder.encode(JSON.stringify(msg) + '\n')).catch(function () {});
        },

        readLines: async function (readable, wt) {
            var reader = readable.getReader();
            var buf = '';
            try {
                for (;;) {
                    var r = await reader.read();
                    if (r.done) return;
                    buf += decoder.decode(r.value, { stream: true });
                    for (var i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
                        var line = buf.slice(0, i);
                        buf = buf.slice(i + 1);
                        if (this.wt === wt) this.onMessage(JSON.parse(line));
                    }
                }
            } catch (e) { /* the session closed */ }
        },

        readDatagrams: async function (wt) {
            var reader = wt.datagrams.readable.getReader();
            try {
                for (;;) {
                    var r = await reader.read();
                    if (r.done) return;
                    if (this.wt === wt) this.onSnapshot(JSON.parse(decoder.decode(r.value)));
                }
            } catch (e) { /* the session closed */ }
        },

        onMessage: function (msg) {
            var g = SD.Game;
            switch (msg.t) {
                case 'welcome':
                    this.seat = msg.seat;
                    if (this.offset === null) this.offset = performance.now() - msg.tick * TICK_MS;
                    break;
                case 'room':
                    this.lobby = msg;
                    if (msg.phase === 'lobby' && g.state.phase === 'idle') g.showLobby();
                    SD.UI.renderLobby(this);
                    break;
                case 'run':
                    this.run = { start: msg.start, end: msg.end,
                        land: msg.land ? new SD.Forest(msg.land.map, msg.land.seed) : null,
                        quest: msg.quest ? new SD.Quest(msg.quest) : null };
                    this.lastSnap = Math.max(this.lastSnap, msg.tick);
                    this.pred.x = this.prev.x = msg.you.x;
                    this.pred.z = this.prev.z = msg.you.z;
                    if (this.run.quest) {
                        this.pred.y = this.prev.y = msg.you.y;
                        Object.assign(this.pred, { vy: msg.you.vy, air: msg.you.air, safe: msg.you.safe });
                    }
                    this.remotes = {};
                    this.loadouts = {};
                    this.sent.length = 0;
                    this.pending.length = 0;
                    this.spectator = null;
                    this.reloadId = 0;
                    this.body = this.run.land || this.run.quest ? { x: msg.you.x, z: msg.you.z, y: msg.you.y, vy: msg.you.vy, fall: msg.you.fall, hp: msg.you.hp, braked: false, k: msg.tick } : null;
                    this.zone = msg.land ? msg.land.zone : 0;
                    this.remaining = this.run.land ? this.lobby.players.filter(p => p.online).length : 0;
                    for (var l of msg.loadouts) this.loadouts[l.seat] = l;
                    g.startRun(msg);
                    break;
                case 'spawn':
                    for (var t of msg.targets) g.addNetTarget(t);
                    break;
                case 'shot':
                    if (msg.seat === this.seat) {
                        this.acked = msg.id;
                        this.accepted++;
                    } else this.remote(msg.seat).fired = performance.now();
                    g.onShot(msg, msg.seat === this.seat);
                    break;
                case 'loadout':
                    this.loadouts[msg.seat] = msg;
                    if (msg.seat === this.seat) g.onLoadout(msg);
                    break;
                case 'end':
                    if (this.run) this.run.end = msg.end;
                    break;
                case 'quest':
                    if (this.run && this.run.quest) {
                        this.run.quest.apply(msg);
                        g.onQuest(msg);
                    }
                    break;
                case 'recover':
                    if (msg.seat === this.seat) {
                        this.recovers++;
                        g.onRecover();
                    }
                    break;
                case 'results':
                    this.run = null;
                    g.onResults(msg);
                    break;
                case 'reject':
                    this.rejects++;
                    this.refused[msg.what + ' ' + msg.why] = (this.refused[msg.what + ' ' + msg.why] || 0) + 1;
                    if (msg.what === 'start' && msg.why === 'players') {
                        SD.UI.lobbyStatus('Survival needs at least two players with UDP confirmed.', 'bad');
                    }
                    if (msg.what === 'fire') this.acked = msg.id;
                    // The server's magazine is the truth: an empty or reloading gun reloads here too.
                    if ((msg.why === 'empty' || msg.why === 'reloading') && msg.w in g.weapons.mags) g.weapons.mags[msg.w] = 0;
                    // A refused reload never refills locally: stop it and take the server's magazine.
                    if (msg.what === 'reload' && msg.w in g.weapons.mags && (!msg.id || msg.id === this.reloadId)) {
                        if (g.weapons.current === msg.w) g.weapons.reloading = false;
                        g.weapons.mags[msg.w] = msg.mag;
                    }
                    break;
                case 'error':
                    save(null);
                    var room = this.room;
                    this.reset();
                    g.leaveRoom(msg.error === 'expired' ? ERRORS[410] : 'Your seat in room ' + room + ' has expired. Join again for a new seat.');
                    break;
            }
        },

        remote: function (seat) {
            return this.remotes[seat] || (this.remotes[seat] = { buf: [], fired: -1e9, phase: 0, x: null, z: null });
        },

        onSnapshot: function (s) {
            if (!(s.k > this.lastSnap)) {
                this.stale++; // an older or duplicate snapshot must never override a newer one
                return;
            }
            this.lastSnap = s.k;
            var sample = performance.now() - s.k * TICK_MS;
            if ((s.e || 0) !== this.clockEpoch) {
                this.clockEpoch = s.e || 0;
                this.offset = sample; // the server dropped time in a stall: re-anchor instead of drifting
            } else {
                this.offset = this.offset === null || sample < this.offset ? sample : this.offset + (sample - this.offset) * 0.02;
            }
            if (!this.datagrams) {
                this.datagrams = true;
                SD.UI.renderLobby(this);
            }
            var seen = {};
            var quest = this.run && this.run.quest;
            var bodies = this.run && (this.run.land || quest) && s.v ? new Map(s.v.map(v => [v[0], v])) : null;
            if (quest && s.q) quest.sync(s.q, s.k);
            if (bodies && !quest) {
                this.zone = s.zone;
                this.remaining = s.v.filter(v => v[3] > 0).length;
            }
            for (var row of s.p) {
                var seat = row[0];
                seen[seat] = true;
                var v = bodies && bodies.get(seat);
                if (seat === this.seat) {
                    if (v) {
                        if (v[3] <= 0 && this.body.hp > 0) SD.Game.clearInput();
                        if (quest && v[3] < this.body.hp) SD.Game.onStruck(v[3]);
                        this.body = quest ? { x: row[1], z: row[2], y: v[1], vy: v[2], fall: 0, hp: v[3], braked: false, k: s.k } :
                            { y: v[1], fall: v[2], hp: v[3], braked: v[4] === 1, k: s.k };
                    }
                    this.reconcile(s.a, row[1], row[2], v, s.s);
                    continue;
                }
                var r = this.remote(seat);
                r.buf.push({ k: s.k, x: row[1], z: row[2], yaw: row[3], pitch: row[4], f: row[5],
                    y: v ? v[1] : undefined, fall: v ? (quest ? v[4] : v[2]) : undefined, hp: v ? v[3] : undefined,
                    braked: !quest && v && v[4] === 1 });
                if (r.buf.length > 30) r.buf.shift();
            }
            for (var key in this.remotes) if (!seen[key]) delete this.remotes[key];
        },

        /** Replay unacknowledged inputs from the server state; v and safe carry a quest body. */
        reconcile: function (ack, x, z, v, safe) {
            if (!this.run) {
                this.pred.x = this.prev.x = x;
                this.pred.z = this.prev.z = z;
                this.pending.length = 0;
                return;
            }
            while (this.pending.length && this.pending[0].seq <= ack) this.pending.shift();
            var p = { x: x, z: z, yaw: 0 };
            var quest = this.run.quest && v;
            if (quest) Object.assign(p, { y: v[1], vy: v[2], air: v[4], safe: safe });
            for (var input of this.pending) {
                p.yaw = input.yaw;
                this.predictMove(p, input.keys);
            }
            this.prev.x += p.x - this.pred.x;
            this.prev.z += p.z - this.pred.z;
            if (quest) this.prev.y += p.y - this.pred.y;
            Object.assign(this.pred, p);
        },

        watching: function () { return !!(this.run && (this.run.land || this.run.quest) && this.body.hp <= 0); },

        predictMove: function (p, keys) {
            if (this.run.quest) return this.body.hp > 0 && this.run.quest.step(p, keys);
            if (this.run.land) {
                return this.body.hp > 0 && this.remaining > 1 && this.run.land.move(p, keys, TICK_MS / 1000, this.body.fall > 0);
            }
            return SD.Range.move(p, keys, TICK_MS / 1000);
        },

        /** Per frame: send fixed-rate input, predict, and place the camera. */
        update: function (dt) {
            if (!this.wt) return;
            this.acc = Math.min(this.acc + dt * 1000, 250);
            while (this.acc >= TICK_MS) {
                this.acc -= TICK_MS;
                this.step();
            }
            if (this.run) {
                var cam = SD.Game.camera, k = this.acc / TICK_MS;
                if (this.watching()) {
                    this.spectator = this.spectate();
                    if (this.spectator) {
                        var { x, y, z, yaw, pitch } = this.spectator;
                        Object.assign(cam, { x: x, y: y, z: z, yaw: yaw, pitch: pitch });
                    }
                    return;
                }
                cam.x = m.lerp(this.prev.x, this.pred.x, k);
                cam.z = m.lerp(this.prev.z, this.pred.z, k);
                if (this.run.quest) {
                    cam.y = m.lerp(this.prev.y, this.pred.y, k);
                } else if (this.run.land) {
                    var ground = this.run.land.ground(cam.x, cam.z) - SD.Range.floor;
                    cam.y = this.body.fall > 0 ? Math.max(ground, this.body.y -
                        this.body.fall * m.clamp((this.tickNow() - this.body.k) / 30, 0, 0.12)) : ground;
                } else {
                    cam.y = this.eyeLift(this.tickNow());
                }
            }
        },

        step: function () {
            var g = SD.Game;
            var bits = 0;
            if (g.state.phase === 'playing' && (!this.run || !this.body || this.body.hp > 0 && (!this.run.land || this.remaining > 1))) {
                for (var code in BITS) if (g.heldKeys.has(code)) bits |= BITS[code];
                if (g.weapons.adsHeld) bits |= 16;
            }
            var yaw = Math.atan2(Math.sin(g.camera.yaw), Math.cos(g.camera.yaw));
            var input = { seq: ++this.seq, bits: bits, keys: keySet(bits), yaw: yaw, pitch: m.clamp(g.camera.pitch, -0.65, 0.65) };
            this.prev.x = this.pred.x;
            this.prev.z = this.pred.z;
            this.prev.y = this.pred.y;
            if (this.run) {
                var p = Object.assign({}, this.pred, { yaw: yaw });
                this.moving = this.predictMove(p, input.keys);
                Object.assign(this.pred, p);
                this.pending.push(input);
                if (this.pending.length > 90) this.pending.shift();
            }
            this.sent.unshift(input);
            if (this.sent.length > 3) this.sent.length = 3;
            // Each datagram repeats the two previous inputs so one lost packet costs nothing.
            var msg = { s: input.seq, i: this.sent.map(function (i) { return [i.bits, i.yaw, i.pitch]; }) };
            if (this.dgram) this.dgram.write(encoder.encode(JSON.stringify(msg))).catch(function () {});
        },

        eyeLift: function (tick) {
            return this.run ? SD.Soldier.eyeLift(m.clamp((tick - this.run.start) / 45, 0, 1)) : 0;
        },

        /** Host only. checkpoint retries a wiped quest from its saved clearing checkpoint. */
        startRun: function (map, checkpoint) {
            if (this.isHost() && this.datagrams && this.lobby.phase !== 'playing' && this.playersReady(map)) {
                var mode = map === 'orbital' ? 'range' : map === 'warden' ? 'quest' : 'survival';
                var msg = { t: 'start', mode: mode, map: map };
                if (mode === 'quest') msg.checkpoint = !!checkpoint;
                this.send(msg);
            }
        },
        interact: function () { this.send({ t: 'interact' }); },
        fire: function (power, dir, weapon) {
            var msg = { t: 'fire', id: ++this.shotId, tick: Math.round(this.tickNow() * 100) / 100, seq: this.seq,
                w: weapon, d: [dir.x, dir.y, dir.z] };
            if (power !== undefined) msg.power = power;
            this.send(msg);
        },
        reload: function () {
            this.send({ t: 'reload', id: this.reloadId = ++this.reloadSeq, tick: Math.round(this.tickNow() * 100) / 100 });
        },
        pickup: function (station, slot) { this.send({ t: 'pickup', station: station, slot: slot }); },
        switchTo: function (slot) { this.send({ t: 'switch', slot: slot }); },

        /** The first living squadmate still online: an offline seat keeps its body through the grace period. */
        spectate: function () {
            var online = this.lobby ? this.lobby.players.filter(p => p.online).map(p => p.seat) : [];
            return this.soldiers().find(s => online.includes(s.seat)) || null;
        },

        /** Remote soldiers, interpolated a few ticks behind the newest snapshot. */
        soldiers: function () {
            var out = [];
            var at = this.tickNow() - INTERP_TICKS;
            var dropK = this.run ? m.clamp((at - this.run.start) / 45, 0, 1) : 1;
            for (var seat in this.remotes) {
                var r = this.remotes[seat], buf = r.buf;
                if (!buf.length) continue;
                var i = buf.length - 1;
                while (i > 0 && buf[i].k > at) i--;
                var a = buf[i], b = buf[Math.min(i + 1, buf.length - 1)];
                if (b.hp === 0) continue;
                var k = b.k > a.k ? m.clamp((at - a.k) / (b.k - a.k), 0, 1) : 0;
                var x = m.lerp(a.x, b.x, k), z = m.lerp(a.z, b.z, k);
                if (r.x !== null) r.phase += Math.hypot(x - r.x, z - r.z) * 0.045;
                r.x = x;
                r.z = z;
                var turn = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw));
                out.push({ seat: Number(seat), x: x, z: z, yaw: a.yaw + turn * k, pitch: m.lerp(a.pitch, b.pitch, k),
                    running: (b.f & 1) !== 0, aiming: (b.f & 2) !== 0,
                    firing: performance.now() - r.fired < 120 || (b.f & 4) !== 0,
                    dropK: dropK, phase: r.phase, weapon: this.loadouts[seat] && this.loadouts[seat].cur,
                    coop: !!(this.run && this.run.quest), hp: b.hp,
                    y: b.y === undefined ? undefined : m.lerp(a.y ?? b.y, b.y, k), fall: b.fall, braked: b.braked });
            }
            return out;
        }
    };

    SD.Net = Net;
})(window.SD);
