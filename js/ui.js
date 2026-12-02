/**
 * Space Defender — HUD and menu controller.
 * Owns every DOM write so the simulation never touches markup directly.
 */
window.SD = window.SD || {};
(function (SD) {
    'use strict';

    var directions = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'];

    var m = SD.math;
    var d = SD.dom;
    var KIT_STORAGE = 'spaceDefenderKit';

    function readKit() {
        try {
            var kit = JSON.parse(localStorage.getItem(KIT_STORAGE));
            if (Array.isArray(kit) && (kit.length === 2 || kit.length === 3) && kit[0] === 'handgun' &&
                new Set(kit).size === kit.length && kit.every(function (id) { return SD.WEAPON_ORDER.includes(id); })) {
                return kit;
            }
        } catch (e) { /* storage unavailable */ }
        return ['handgun', 'shotgun', 'sniper'];
    }

    var UI = {
        game: null,
        els: {},
        shownScore: 0,
        announceToken: 0,
        bannerToken: 0,
        hitToken: 0,
        flashToken: 0,
        lastAmmo: -1,
        lastLoadout: '',
        lastPhase: '',

        init: function (game) {
            this.game = game;
            var e = this.els;
            e.container = d.$('game-container');
            e.hud = d.$('hud');
            e.score = d.$('score');
            e.combo = d.$('combo');
            e.comboFill = d.$('combo-fill');
            e.accuracy = d.$('accuracy');
            e.timer = d.$('timer');
            e.timerRing = d.$('timer-ring-fill');
            e.wave = d.$('wave');
            e.waveName = d.$('wave-name');
            e.bestHud = d.$('best-score-hud');
            e.bestStart = d.$('best-score-start');
            e.weaponName = d.$('weapon-name');
            e.fireMode = d.$('fire-mode');
            e.ammoCurrent = d.$('ammo-current');
            e.ammoReserve = d.$('ammo-reserve');
            e.reloadBar = d.$('reload-bar');
            e.reloadFill = d.$('reload-fill');
            e.status = d.$('status-line');
            e.hitmarker = d.$('hitmarker');
            e.announce = d.$('announce');
            e.banner = d.$('wave-banner');
            e.bannerWave = d.$('banner-wave');
            e.bannerTitle = d.$('banner-title');
            e.bannerSub = d.$('banner-sub');
            e.killFeed = d.$('kill-feed');
            e.flash = d.$('screen-flash');
            e.startScreen = d.$('start-screen');
            e.resultsScreen = d.$('results-screen');
            e.pauseScreen = d.$('pause-screen');
            e.resultScore = d.$('result-score');
            e.resultRank = d.$('result-rank');
            e.resultBest = d.$('result-best');
            e.resultAccuracy = d.$('result-accuracy');
            e.resultKills = d.$('result-kills');
            e.resultBullseyes = d.$('result-bullseyes');
            e.resultCombo = d.$('result-combo');
            e.muteBtn = d.$('mute-btn');
            e.slots = d.$$('.weapon-slot');
            e.kitSize = d.$('kit-size');
            e.kitThird = d.$('kit-third');
            e.kitGoals = [d.$('kit-slot-2'), d.$('kit-slot-3')];
            e.kitAreas = [d.$('kit-area-2'), d.$('kit-area-3')];
            e.pickup = d.$('pickup-prompt');
            e.lobbyScreen = d.$('lobby-screen');
            e.lobbyRoom = d.$('lobby-room');
            e.lobbySeats = d.$('lobby-seats');
            e.lobbyStatus = d.$('lobby-status');
            e.lobbyStart = d.$('lobby-start-btn');
            e.lobbyMap = d.$('lobby-map');
            e.roomStatus = d.$('room-status');
            e.roomId = d.$('room-id');
            e.roomButtons = d.$$('#create-room-btn, #join-room-btn, #start-btn'); // all disabled while joining
            e.callsign = d.$('hud-callsign');
            e.board = d.$('result-board');
            e.resultNet = d.$('result-net');
            e.ammoBlock = e.ammoCurrent ? e.ammoCurrent.closest('.ammo-block') : null;

            this.initKit();
            this.bind();
            this.setBest(game.state.best);
            this.setMuted(SD.Audio.isMuted());
            this.setPhase('idle');
            this.shownScore = 0;
            this.applyLoadout(game.weapons);
        },

        initKit: function () {
            var e = this.els;
            var kit = readKit();
            e.kitSize.value = String(kit.length);
            e.kitGoals.forEach(function (select, index) {
                SD.Range.stations.slice(1).forEach(function (station) {
                    var def = SD.WEAPON_DEFS[station.id];
                    select.add(new Option(def.name + ' · ' + def.role, station.id));
                });
                select.value = kit[index + 1] || SD.WEAPON_ORDER.find(function (id) { return !kit.includes(id); });
            });
            this.updateKit();
        },

        updateKit: function () {
            var e = this.els;
            var size = Number(e.kitSize.value);
            var first = e.kitGoals[0], second = e.kitGoals[1];
            if (size === 3 && first.value === second.value) {
                second.value = SD.WEAPON_ORDER.find(function (id) { return id !== 'handgun' && id !== first.value; });
            }
            e.kitThird.classList.toggle('hidden', size === 2);
            second.disabled = size === 2;
            e.kitGoals.forEach(function (select, index) {
                var other = e.kitGoals[1 - index].value;
                for (var option of select.options) option.disabled = size === 3 && option.value === other;
                var station = SD.Range.stations.find(function (s) { return s.id === select.value; });
                d.setText(e.kitAreas[index], station.area);
            });
            this.game.kit = size === 2 ? ['handgun', first.value] : ['handgun', first.value, second.value];
            try {
                localStorage.setItem(KIT_STORAGE, JSON.stringify(this.game.kit));
            } catch (e) { /* storage unavailable: keep the session kit */ }
        },

        bind: function () {
            var self = this;
            var g = this.game;

            function on(id, fn) {
                var el = d.$(id);
                if (el) el.addEventListener('click', fn);
            }

            on('start-btn', function () { SD.Audio.uiClick(); g.start(); });
            on('restart-btn', function () { SD.Audio.uiClick(); g.restart(); });
            on('checkpoint-btn', function () { SD.Audio.uiClick(); SD.Net.startRun('warden', true); });
            on('return-title-btn', function () { SD.Audio.uiClick(); g.returnToTitle(); });
            on('resume-btn', function () { SD.Audio.uiClick(); g.resume(); });
            on('restart-pause-btn', function () { SD.Audio.uiClick(); g.restart(); });
            on('mute-btn', function () { self.toggleMute(); });
            on('start-sound-btn', function () { self.toggleMute(); });
            on('pause-sound-btn', function () { self.toggleMute(); });
            on('create-room-btn', function () { SD.Audio.uiClick(); self.enterRoom(SD.Net.create()); });
            d.$('join-form').addEventListener('submit', function (ev) {
                ev.preventDefault();
                SD.Audio.uiClick();
                self.enterRoom(SD.Net.join(self.els.roomId.value));
            });
            on('lobby-start-btn', function () { SD.Audio.uiClick(); SD.Net.startRun(self.els.lobbyMap.value); });
            this.els.lobbyMap.addEventListener('change', function () { self.updateLobbyStart(SD.Net); });
            on('lobby-leave-btn', function () { SD.Audio.uiClick(); g.leaveRoom(''); });

            this.els.slots.forEach(function (slot, index) {
                slot.addEventListener('click', function () {
                    g.selectWeapon(g.weapons.slots[index]);
                });
                slot.addEventListener('mouseenter', function () { SD.Audio.uiHover(); });
            });

            [this.els.kitSize].concat(this.els.kitGoals).forEach(function (select) {
                select.addEventListener('change', function () { self.updateKit(); });
            });

            d.$$('.btn').forEach(function (btn) {
                btn.addEventListener('mouseenter', function () { SD.Audio.uiHover(); });
            });

            // First gesture anywhere unlocks the audio context.
            var unlock = function () {
                SD.Audio.init();
                SD.Audio.unlock();
                window.removeEventListener('pointerdown', unlock);
                window.removeEventListener('keydown', unlock);
            };
            window.addEventListener('pointerdown', unlock);
            window.addEventListener('keydown', unlock);

            // A reload in a room reclaims the same seat with the private token.
            var seat = SD.Net.saved();
            if (seat && seat.room && window.isSecureContext) {
                this.els.roomId.value = seat.room;
                this.enterRoom(SD.Net.join(seat.room));
            }
        },

        enterRoom: function (pending) {
            var e = this.els;
            e.roomButtons.forEach(function (b) { b.disabled = true; });
            this.lobbyStatus('Connecting to the room server…', '');
            var self = this;
            pending.then(function () {
                if (!SD.Net.datagrams) self.lobbyStatus('Checking the UDP datagram path…', '');
            }, function (err) {
                self.lobbyStatus(err.message, 'bad');
            }).then(function () {
                e.roomButtons.forEach(function (b) { b.disabled = false; });
            });
        },

        lobbyStatus: function (text, tone) {
            [this.els.roomStatus, this.els.lobbyStatus].forEach(function (el) {
                el.textContent = text;
                el.className = 'room-status' + (tone ? ' is-' + tone : '');
            });
        },

        renderLobby: function (net) {
            var e = this.els;
            var lobby = net.lobby;
            if (!lobby) return;
            var host = net.isHost();
            d.setText(e.lobbyRoom, lobby.room);
            e.roomId.value = lobby.room;
            var rows = [];
            for (var seat = 0; seat < 5; seat++) {
                var p = lobby.players.find(function (x) { return x.seat === seat; });
                var li = document.createElement('li');
                li.className = 'lobby-seat' + (p ? '' : ' is-open') + (seat === net.seat ? ' is-you' : '');
                li.dataset.seat = String(seat);
                if (p) {
                    var badge = document.createElement('canvas');
                    badge.className = 'seat-badge';
                    badge.setAttribute('aria-hidden', 'true');
                    li.appendChild(badge);
                    var meta = SD.Soldier.SEATS[seat];
                    var name = document.createElement('b');
                    name.textContent = p.callsign;
                    name.style.color = meta.accent;
                    li.appendChild(name);
                    var tags = [meta.glyph + ' glyph'];
                    if (seat === lobby.host) tags.push('host');
                    if (seat === net.seat) tags.push('you');
                    tags.push(!p.online ? 'reconnecting' : p.udp ? 'UDP ok' : 'checking UDP');
                    var info = document.createElement('span');
                    info.textContent = tags.join(' · ');
                    li.appendChild(info);
                } else {
                    li.textContent = 'Open seat';
                }
                rows.push(li);
            }
            e.lobbySeats.replaceChildren.apply(e.lobbySeats, rows);
            rows.forEach(function (li, seat) {
                var badge = li.querySelector('canvas');
                if (badge) SD.Soldier.drawBadge(badge, seat);
            });
            if (!host || e.lobbyMap.dataset.room !== lobby.room) e.lobbyMap.value = lobby.map;
            e.lobbyMap.dataset.room = lobby.room;
            e.lobbyMap.disabled = !host;
            e.lobbyStart.classList.toggle('hidden', !host);
            this.updateLobbyStart(net);
            this.applyRoomButtons();
            if (net.seat >= 0) {
                d.setText(d.$('hud-callsign-text'), SD.Soldier.SEATS[net.seat].callsign);
                d.setText(d.$('hud-room'), 'ROOM ' + lobby.room);
                SD.Soldier.drawBadge(d.$('hud-helmet'), net.seat);
            }
        },

        updateLobbyStart: function (net) {
            var e = this.els, host = net.isHost();
            var ready = net.playersReady(e.lobbyMap.value);
            e.lobbyStart.disabled = !host || !net.datagrams || !ready || net.lobby.phase === 'playing';
            if (net.datagrams) {
                if (host && !ready) this.lobbyStatus(e.lobbyMap.value === 'warden' ? 'Wake the Warden needs every player\'s UDP confirmed.' :
                    'Survival needs at least two players with UDP confirmed.', 'warn');
                else this.lobbyStatus(host ? 'UDP datagrams confirmed. Start when everyone is in.' :
                    'UDP datagrams confirmed. Waiting for ' + SD.Soldier.SEATS[net.lobby.host].callsign + ' (host) to start.', 'good');
            }
        },

        applyRoomButtons: function () {
            var inRoom = SD.Net.active();
            var host = SD.Net.isHost();
            var restart = d.$('restart-btn');
            var waitingForPlayers = host && (!SD.Net.datagrams || !SD.Net.playersReady(SD.Net.lobby.map));
            var quest = inRoom && this.game.netResults && this.game.netResults.quest;
            var wiped = quest && quest.outcome === 'wipe';
            restart.disabled = inRoom && (!host || waitingForPlayers);
            restart.querySelector('span').textContent = waitingForPlayers ? 'WAITING FOR PLAYERS' :
                inRoom && !host ? 'WAITING FOR HOST' : wiped ? 'RESTART QUEST' : 'RUN IT AGAIN';
            // A wiped squad that saved the clearing checkpoint may retry from it; only the host starts runs.
            var retry = d.$('checkpoint-btn');
            retry.classList.toggle('hidden', !(wiped && quest.checkpoint === 'clearing' && host));
            retry.disabled = waitingForPlayers;
            d.setText(d.$('return-title-btn'), inRoom ? 'ROOM LOBBY' : 'CHANGE KIT');
            d.$('restart-pause-btn').classList.toggle('hidden', inRoom);
            d.$('pause-room-hint').classList.toggle('hidden', !inRoom);
            this.els.callsign.classList.toggle('hidden', !inRoom);
        },

        setPhase: function (phase) {
            var e = this.els;
            var before = this.lastPhase;
            this.lastPhase = phase;
            e.container.classList.toggle('is-idle', phase === 'idle');
            e.container.classList.toggle('is-playing', phase === 'playing');
            e.container.classList.toggle('is-paused', phase === 'paused');
            e.container.classList.toggle('is-results', phase === 'results');
            var room = this.game.netResults;
            e.container.classList.toggle('is-survival', !!this.game.land || !!this.game.quest ||
                (phase === 'results' && !!room && (room.winner !== undefined || !!room.quest)));

            e.startScreen.classList.toggle('hidden', phase !== 'idle');
            e.lobbyScreen.classList.toggle('hidden', phase !== 'lobby');
            e.resultsScreen.classList.toggle('hidden', phase !== 'results');
            e.pauseScreen.classList.toggle('hidden', phase !== 'paused');
            e.hud.classList.toggle('hidden', phase === 'idle' || phase === 'lobby' || phase === 'results');
            this.applyRoomButtons();
            e.hud.inert = phase === 'paused';
            if (phase !== 'playing') {
                d.setText(e.pickup, '');
                this.setStatus('RANGE STANDBY', 'normal');
            }
            if (phase === 'paused') d.$('resume-btn').focus();
            if (phase === 'results') {
                d.$(!d.$('checkpoint-btn').classList.contains('hidden') ? 'checkpoint-btn' :
                    d.$('restart-btn').disabled ? 'return-title-btn' : 'restart-btn').focus();
            }
            if (phase === 'lobby') (e.lobbyStart.disabled ? d.$('lobby-leave-btn') : e.lobbyStart).focus();
            if (phase === 'idle' && before && before !== 'idle') e.kitSize.focus();
        },

        setBest: function (best) {
            var text = m.formatScore(best || 0);
            d.setText(this.els.bestHud, text);
            d.setText(this.els.bestStart, text);
        },

        setMuted: function (muted) {
            var e = this.els;
            if (e.muteBtn) {
                e.muteBtn.classList.toggle('is-muted', muted);
                e.muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
            }
            var startBtn = d.$('start-sound-btn');
            var pauseBtn = d.$('pause-sound-btn');
            if (startBtn) {
                startBtn.textContent = muted ? 'SOUND: OFF' : 'SOUND: ON';
                startBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
            }
            if (pauseBtn) {
                pauseBtn.textContent = muted ? 'SOUND: OFF' : 'SOUND: ON';
                pauseBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
            }
        },

        toggleMute: function () {
            var muted = SD.Audio.toggleMuted();
            this.setMuted(muted);
            if (!muted) SD.Audio.uiClick();
        },

        applyLoadout: function (weapons) {
            var loadout = weapons.current + ':' + weapons.slots.join(':');
            if (this.lastLoadout === loadout) return;
            this.lastLoadout = loadout;
            this.els.slots.forEach(function (slot, index) {
                var id = weapons.slots[index];
                var active = id === weapons.current;
                var def = SD.WEAPON_DEFS[id];
                slot.classList.toggle('hidden', index >= weapons.slots.length);
                slot.disabled = !def;
                slot.title = def ? def.name : 'Empty slot';
                slot.setAttribute('aria-label', 'Slot ' + (index + 1) + ', ' + (def ? def.name : 'empty'));
                slot.classList.toggle('is-active', active);
                slot.setAttribute('aria-pressed', active ? 'true' : 'false');
                slot.querySelector('path').setAttribute('d', def ? def.silhouette : '');
            });
        },

        updatePickup: function (game) {
            var pickup = game.pickup;
            var text = '';
            if (game.relay >= 0) {
                text = 'F · ACTIVATE RELAY ' + SD.Quest.RELAYS[game.relay].name;
            } else if (pickup) {
                var name = SD.WEAPON_DEFS[pickup.station.id].name;
                var current = game.weapons.slots[pickup.slot];
                if (game.pendingPickup) {
                    text = current ? 'F to replace ' + SD.WEAPON_DEFS[current].name + ' with ' + name +
                        ' in slot ' + (pickup.slot + 1) : 'F to confirm ' + name + ' in slot ' + (pickup.slot + 1);
                } else if (current || game.kit[pickup.slot] !== pickup.station.id) {
                    text = 'F to preview ' + name + ' in slot ' + (pickup.slot + 1);
                } else {
                    text = 'F to collect ' + name + ' for slot ' + (pickup.slot + 1);
                }
            } else if (game.vault) {
                text = 'SPACE · VAULT';
            }
            d.setText(this.els.pickup, text);
        },

        setStatus: function (text, tone) {
            var el = this.els.status;
            if (!el) return;
            if (el.getAttribute('data-text') === text) return;
            el.setAttribute('data-text', text);
            el.className = 'status-line' + (tone && tone !== 'normal' ? ' ' + tone : '');
            el.textContent = '';
            var dot = document.createElement('span');
            dot.className = 'dot';
            el.appendChild(dot);
            el.appendChild(document.createTextNode(' ' + text));
        },

        hitmarker: function (kind) {
            var el = this.els.hitmarker;
            if (!el) return;
            el.classList.remove('show', 'bullseye');
            // Force a reflow so the animation can restart on rapid fire.
            void el.offsetWidth;
            el.classList.add('show');
            if (kind === 'bullseye') el.classList.add('bullseye');
            var token = ++this.hitToken;
            var self = this;
            window.setTimeout(function () {
                if (self.hitToken === token) el.classList.remove('show', 'bullseye');
            }, 190);
        },

        announce: function (text, kind, duration) {
            var el = this.els.announce;
            if (!el) return;
            el.textContent = text;
            el.className = 'announce show' + (kind ? ' ' + kind : '');
            var token = ++this.announceToken;
            var self = this;
            window.setTimeout(function () {
                if (self.announceToken === token) el.className = 'announce';
            }, duration || 1100);
        },

        banner: function (wave, title, sub) {
            var e = this.els;
            if (!e.banner) return;
            d.setText(e.bannerWave, wave);
            d.setText(e.bannerTitle, title);
            d.setText(e.bannerSub, sub);
            e.banner.classList.remove('show');
            void e.banner.offsetWidth;
            e.banner.classList.add('show');
            var token = ++this.bannerToken;
            var self = this;
            window.setTimeout(function () {
                if (self.bannerToken === token) e.banner.classList.remove('show');
            }, 2400);
        },

        killFeed: function (weaponName, targetLabel, points) {
            var feed = this.els.killFeed;
            if (!feed) return;
            var entry = document.createElement('div');
            entry.className = 'kill-entry';
            var w = document.createElement('span');
            w.className = 'kill-weapon';
            w.textContent = weaponName;
            var arrow = document.createElement('span');
            arrow.className = 'kill-arrow';
            arrow.textContent = '›';
            var t = document.createElement('span');
            t.className = 'kill-target';
            t.textContent = targetLabel;
            var p = document.createElement('span');
            p.className = 'kill-points';
            p.textContent = '+' + points;
            entry.appendChild(w);
            entry.appendChild(arrow);
            entry.appendChild(t);
            entry.appendChild(p);
            feed.appendChild(entry);
            while (feed.children.length > 4) feed.removeChild(feed.firstChild);
            window.setTimeout(function () {
                if (entry.parentNode) entry.parentNode.removeChild(entry);
            }, 2600);
        },

        flash: function (kind) {
            var el = this.els.flash;
            if (!el) return;
            el.className = 'screen-flash';
            void el.offsetWidth;
            el.classList.add('flash');
            if (kind) el.classList.add(kind);
            var token = ++this.flashToken;
            var self = this;
            window.setTimeout(function () {
                if (self.flashToken === token) el.className = 'screen-flash';
            }, 240);
        },

        showResults: function (s) {
            var e = this.els;
            var room = this.game.netResults;
            var survival = room && room.winner !== undefined;
            var quest = room && room.quest;
            var winner = survival && room.players.find(p => p.seat === room.winner);
            d.setText(d.$('result-title'), survival ? (winner ? winner.callsign + ' WINS' : 'NO SURVIVORS') :
                quest ? (quest.outcome === 'victory' ? 'QUEST COMPLETE' : 'SQUAD WIPED') : 'MISSION REPORT');
            d.setText(d.$('result-kills-label'), survival ? 'Eliminations' : quest ? 'Final blow' : 'Targets');
            d.setText(d.$('result-rank-label'), survival || quest ? 'Finish' : 'Rank');
            d.setText(e.resultScore, m.formatScore(s.score));
            d.setText(e.resultAccuracy, Math.round(s.accuracy) + '%');
            d.setText(e.resultKills, s.kills);
            d.setText(e.resultBullseyes, s.bullseyes);
            d.setText(e.resultCombo, '×' + s.bestCombo);
            if (e.resultRank) {
                e.resultRank.textContent = s.rank;
                e.resultRank.setAttribute('data-rank', s.rank);
            }
            if (e.resultBest) {
                e.resultBest.textContent = s.newBest ? 'NEW PERSONAL BEST' : 'PERSONAL BEST ' + m.formatScore(s.best);
                e.resultBest.classList.toggle('is-new', !!s.newBest);
            }
            this.setBest(s.best);
            e.board.classList.toggle('hidden', !room);
            e.resultNet.classList.toggle('hidden', !room);
            if (!room) return;
            var rows = room.players.slice().sort(function (a, b) {
                return (survival ? Number(b.seat === room.winner) - Number(a.seat === room.winner) : 0)
                    || b.score - a.score || a.seat - b.seat;
            });
            e.board.tBodies[0].replaceChildren.apply(e.board.tBodies[0], rows.map(function (p, i) {
                var tr = document.createElement('tr');
                if (p.seat === SD.Net.seat) tr.className = 'is-you';
                var finish = survival ? (p.seat === room.winner ? 'Winner' : 'Eliminated') :
                    quest ? (quest.outcome === 'victory' ? 'Complete' : 'Wiped') : p.rank;
                [i + 1, p.callsign, m.formatScore(p.score), p.accuracy + '%', p.kills, finish].forEach(function (v) {
                    var td = document.createElement('td');
                    td.textContent = v;
                    tr.appendChild(td);
                });
                return tr;
            }));
            var frames = this.game.frameStats();
            e.resultNet.textContent = 'UDP datagrams · server ' + room.server.hz + ' Hz, tick avg ' +
                room.server.avgMs.toFixed(2) + ' ms / max ' + room.server.maxMs.toFixed(2) + ' ms · this device ' +
                frames.fps + ' FPS, frame work p95 ' + frames.workP95 + ' ms';
        },

        update: function (game) {
            var s = game.state;
            var e = this.els;
            var w = game.weapons;

            if (s.phase === 'idle' || s.phase === 'lobby') {
                this.shownScore = 0;
                d.setText(e.score, '0');
                return;
            }
            if (s.phase === 'results') return;

            // Score counts up smoothly instead of snapping.
            var diff = s.score - this.shownScore;
            if (Math.abs(diff) < 0.5) this.shownScore = s.score;
            else this.shownScore += diff * 0.22;
            var land = game.land, quest = game.quest, net = SD.Net, body = land && net.body;
            var watching = net.watching();
            e.container.classList.toggle('is-spectating', watching);
            d.setText(d.$('hud-location'), land ? land.colors.name.toUpperCase() : quest ? 'WAKE THE WARDEN · CANOPY TRAIL' : 'ORBITAL RANGE · SECTOR 7G');
            d.setText(d.$('score-label'), land ? 'DEFENDERS LEFT' : quest ? 'RELAYS ONLINE' : 'SCORE');
            d.setText(d.$('combo-label'), land || quest ? 'HP' : 'COMBO');
            d.setText(e.score, land ? net.remaining : quest ? quest.relays.filter(Boolean).length + '/2' : m.formatScore(this.shownScore));
            d.setText(e.combo, land ? body.hp : quest ? net.body.hp : '×' + s.comboMult);
            d.setText(e.accuracy, Math.round(s.accuracy) + '%');
            if (e.comboFill) e.comboFill.style.width = (s.comboFrac * 100).toFixed(1) + '%';

            var seconds = Math.max(0, Math.ceil(s.timeLeft));
            var duration = land ? (net.run.end - net.run.start) / 30 : 60;
            var frac = m.clamp(s.timeLeft / duration, 0, 1), low = s.timeLeft <= 10;
            if (quest) {
                // The ring tracks the Warden's shared health instead of a clock.
                frac = m.clamp(quest.boss.hp / quest.boss.max, 0, 1);
                seconds = Math.ceil(frac * 100);
                low = quest.open && frac <= 0.25;
            }
            d.setText(e.timer, seconds);
            d.setText(d.$('timer-label'), land ? 'TO CLOSE' : quest ? (quest.open ? 'WARDEN %' : 'DORMANT') : 'SECONDS');
            if (e.timerRing) {
                var circumference = 276.46;
                e.timerRing.style.strokeDashoffset = String(circumference * (1 - frac));
                e.timerRing.classList.toggle('is-low', low);
            }
            if (e.timer) e.timer.classList.toggle('is-low', low);

            d.setText(d.$('wave-label'), land ? 'ZONE' : quest ? 'CHECKPOINT' : 'WAVE');
            if (quest) {
                d.setText(e.wave, quest.checkpoint ? 'SAVED' : 'NONE');
                d.setText(e.waveName, quest.objective());
            } else if (land) {
                var dx = land.campX - game.camera.x, dz = land.campZ - game.camera.z;
                var outside = Math.hypot(dx, dz) > net.zone;
                var bearing = Math.atan2(dx, dz) - game.camera.yaw;
                var direction = directions[Math.round(bearing / (m.TAU / 8)) & 7];
                d.setText(e.wave, net.zone === 0 ? 'CLOSED' : Math.ceil(net.zone / 100) + ' m');
                d.setText(e.waveName, outside ? direction + ' RETURN TO RELAY CAMP' : 'RELAY CAMP');
            } else {
                d.setText(e.wave, s.wave);
                d.setText(e.waveName, s.waveName);
            }
            d.$('brake-hint').classList.toggle('hidden', !body || body.fall === 0 || watching);
            d.$('jump-hint').classList.toggle('hidden', !quest || watching);
            var charging = !!quest && quest.open && quest.boss.state === 1;
            d.$('quest-alert').classList.toggle('hidden', !charging);

            this.applyLoadout(w);
            var def = w.def();
            d.setText(e.weaponName, def.name);
            d.setText(e.fireMode, def.mode);
            var mag = w.mag();
            d.setText(e.ammoCurrent, mag);
            d.setText(e.ammoReserve, '∞');
            if (e.ammoBlock) e.ammoBlock.classList.toggle('low-ammo', mag <= Math.ceil(def.mag * 0.25));

            var reloading = w.reloading;
            if (e.reloadBar) e.reloadBar.classList.toggle('is-active', reloading);
            if (e.reloadFill) e.reloadFill.style.width = (w.reloadProgress() * 100).toFixed(1) + '%';

            if (s.phase === 'playing') {
                this.updatePickup(game);
                if (watching) this.setStatus(net.spectator ? 'SPECTATING ' + SD.Soldier.SEATS[net.spectator.seat].callsign : 'ELIMINATED', 'warn');
                else if (charging) this.setStatus(quest.exposed(game.camera.x, game.camera.y, game.camera.z) ?
                    'WARDEN CHARGING — TAKE COVER' : 'IN COVER', 'warn');
                else if (body && body.braked) this.setStatus('BRAKING FIELD ACTIVE', 'gold');
                else if (reloading) this.setStatus('RELOADING', 'warn');
                else if (w.current === 'kilnwheel' && w.cooling) this.setStatus('KILNWHEEL COOLING', 'warn');
                else if (w.charge !== null) this.setStatus(w.charge >= 1 ? 'FULL CHARGE' : 'CHARGE ' + Math.floor(w.charge * 100) + '%', 'gold');
                else if (w.scoped()) this.setStatus('SCOPE ACTIVE', 'gold');
                else if (s.lockedTarget) this.setStatus('TARGET LOCKED', 'gold');
                else if (quest) this.setStatus(net.pred.air ? 'AIRBORNE' : 'ON FOOT', 'normal');
                else if (land) this.setStatus(outside ? 'OUTSIDE PLAY AREA' : (body.fall > 0 ? 'FREE FALL' : 'ON FOOT'), outside ? 'warn' : 'normal');
                else this.setStatus('RANGE ONLINE', 'normal');
            }

            d.setText(e.bestHud, m.formatScore(s.best));

            if (e.hitmarker) {
                if (!game.locked) {
                    e.hitmarker.style.left = game.aim.x + 'px';
                    e.hitmarker.style.top = game.aim.y + 'px';
                } else {
                    e.hitmarker.style.left = '';
                    e.hitmarker.style.top = '';
                }
            }
        }
    };

    SD.UI = UI;
})(window.SD);
