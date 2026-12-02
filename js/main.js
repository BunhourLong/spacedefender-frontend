/**
 * Space Defender — bootstrap. Wires input, pointer lock, resize and audio.
 */
(function (SD) {
    'use strict';

    function boot() {
        var canvas = document.getElementById('gameCanvas');
        var container = document.getElementById('game-container');
        if (!canvas || !container) return;

        SD.Game.init(canvas, container);
        SD.UI.init(SD.Game);
        SD.Game.ui = SD.UI;
        SD.UI.setPhase('idle');

        window.addEventListener('resize', function () {
            SD.Game.resize();
        });

        window.addEventListener('keydown', function (e) {
            if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.code === 'KeyM' && !(e.target instanceof HTMLSelectElement) && !(e.target instanceof HTMLInputElement)) {
                SD.UI.toggleMute();
                return;
            }
            SD.Game.onKeyDown(e.code, e);
        });

        window.addEventListener('keyup', function (e) {
            SD.Game.heldKeys.delete(e.code);
        });

        window.addEventListener('mousemove', function (e) {
            SD.Game.onMouseMove(e);
        });

        window.addEventListener('mousedown', function (e) {
            SD.Game.onMouseDown(e);
        });

        window.addEventListener('mouseup', function (e) {
            SD.Game.onMouseUp(e);
        });

        window.addEventListener('wheel', function (e) {
            if (SD.Game.state.phase === 'playing') {
                e.preventDefault();
                SD.Game.onWheel(e.deltaY);
            }
        }, { passive: false });

        canvas.addEventListener('contextmenu', function (e) {
            e.preventDefault();
        });

        document.addEventListener('pointerlockchange', function () {
            SD.Game.onPointerLockChange();
        });

        document.addEventListener('pointerlockerror', function () {
            // Fall back to free-mouse aiming; the reticle follows the cursor.
            SD.Game.locked = false;
        });

        document.addEventListener('visibilitychange', function () {
            if (document.hidden) SD.Game.pause();
        });

        window.addEventListener('blur', function () {
            if (SD.Game.state.phase === 'playing') SD.Game.pause();
        });

        // Menu ambience: audio starts on the first interaction.
        SD.Audio.init();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})(window.SD);
