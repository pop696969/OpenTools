// ==UserScript==
// @name         OpenFront Naval Invasion Alert
// @namespace    http://tampermonkey.net/
// @version      2.0
// @description  Exact AlertFrame-style blue border pulse + custom MP3 when a naval invasion is inbound. No automation, no game advantage.
// @author       Finn
// @match        https://openfront.io/*
// @match        https://*.openfront.io/*
//
// ─── CUSTOM SOUND FILE ────────────────────────────────────────────────────────
//  1. Download or create your .mp3 alert sound.
//  2. Update the path below to wherever you saved it, then uncomment the line.
//  3. Change @grant from "none" to "GM_getResourceURL" (also uncomment that line).
//
// @resource     NAVAL_SOUND file:///C:/Users/prich/Downloads/naval-alert.mp3
// @grant        GM_getResourceURL
//
//  If you leave it commented out the script falls back to a built-in siren tone.
// ──────────────────────────────────────────────────────────────────────────────
//
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    // ════════════════════════════════════════════════════════
    //  CONFIG  —  tweak these to your taste
    // ════════════════════════════════════════════════════════
    const CFG = {
        soundVolume:   0.6,    // 0.0 – 1.0
        useCustomMp3:  false,  // set to true once you've set up @resource above
    };

    // ════════════════════════════════════════════════════════
    //  AUDIO
    //  • If useCustomMp3 is true  → plays your MP3 via @resource
    //  • Otherwise                → Web Audio API fallback siren
    // ════════════════════════════════════════════════════════
    function playAlert() {
        try {
            if (CFG.useCustomMp3 && typeof GM_getResourceURL === 'function') {
                // ── Custom MP3 path ──────────────────────────────────────
                const url   = GM_getResourceURL('NAVAL_SOUND');
                const audio = new Audio(url);
                audio.volume = CFG.soundVolume;
                audio.play().catch(e => console.warn('[NavalAlert] Audio play blocked:', e));
            } else {
                // ── Built-in Web Audio siren (fallback) ──────────────────
                playBuiltInSiren();
            }
        } catch (e) {
            console.warn('[NavalAlert] Audio error:', e);
        }
    }

    let _audioCtx = null;
    function getCtx() {
        if (!_audioCtx) _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (_audioCtx.state === 'suspended') _audioCtx.resume();
        return _audioCtx;
    }

    function playBuiltInSiren() {
        const ctx        = getCtx();
        const master     = ctx.createGain();
        master.gain.setValueAtTime(CFG.soundVolume, ctx.currentTime);
        master.connect(ctx.destination);

        const cycles   = 3;
        const cycleSec = 1.0;   // 1 second per wail cycle

        for (let i = 0; i < cycles; i++) {
            const osc  = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sawtooth';
            osc.connect(gain);
            gain.connect(master);

            const t0  = ctx.currentTime + i * cycleSec;
            const mid = t0 + cycleSec * 0.5;
            const t1  = t0 + cycleSec;

            osc.frequency.setValueAtTime(420, t0);
            osc.frequency.linearRampToValueAtTime(900, mid);
            osc.frequency.linearRampToValueAtTime(420, t1);

            gain.gain.setValueAtTime(0, t0);
            gain.gain.linearRampToValueAtTime(0.45, t0 + 0.04);
            gain.gain.setValueAtTime(0.45, t1 - 0.06);
            gain.gain.linearRampToValueAtTime(0, t1);

            osc.start(t0);
            osc.stop(t1);
        }
    }

    // ════════════════════════════════════════════════════════
    //  ALERT BORDER  —  exact clone of the game's AlertFrame
    //
    //  Source: src/client/graphics/layers/AlertFrame.ts
    //    border: 17px solid
    //    animation: alertBlink 1.6s ease-in-out  ×2
    //    @keyframes alertBlink  0%→opacity:0  50%→opacity:1  100%→opacity:0
    //
    //  Naval colour: #0091ea  (ocean blue, distinct from red/orange)
    // ════════════════════════════════════════════════════════
    const ALERT_CSS = `
        #of-naval-alert-border {
            position:       fixed;
            top:            0;
            left:           0;
            width:          100%;
            height:         100%;
            pointer-events: none;
            border:         17px solid #0091ea;
            box-sizing:     border-box;
            z-index:        99999;
            opacity:        0;
        }
        #of-naval-alert-border.animate {
            animation: ofNavalBlink 1.6s ease-in-out 2;
        }
        @keyframes ofNavalBlink {
            0%   { opacity: 0; }
            50%  { opacity: 1; }
            100% { opacity: 0; }
        }
    `;

    let _borderEl = null;

    function ensureBorder() {
        if (_borderEl) return _borderEl;

        // Inject keyframe CSS once
        const style = document.createElement('style');
        style.textContent = ALERT_CSS;
        document.head.appendChild(style);

        // Create the border element
        const el = document.createElement('div');
        el.id = 'of-naval-alert-border';
        document.body.appendChild(el);
        _borderEl = el;
        return el;
    }

    function triggerBorderPulse() {
        const el = ensureBorder();

        // Remove class, force reflow, re-add to restart the CSS animation
        el.classList.remove('animate');
        void el.offsetWidth; // reflow trick — forces browser to reset the animation
        el.classList.add('animate');

        // Clean up class when animation finishes (2 × 1.6s = 3.2s)
        el.addEventListener('animationend', () => el.classList.remove('animate'), { once: true });
    }

    // ════════════════════════════════════════════════════════
    //  DETECTION  —  MutationObserver on <attacks-display>
    //
    //  Incoming naval boats (AttacksDisplay.ts → renderIncomingBoats):
    //    <button class="text-left text-red-400 …">
    //      <img class="h-5 w-5 inline-block" style="image-rendering: pixelated" …/>
    //      …
    //    </button>
    //
    //  Land-attack buttons also use text-red-400 but their soldier icon
    //  has class="h-4 w-4" + a CSS filter — NOT image-rendering: pixelated.
    // ════════════════════════════════════════════════════════
    let _prevBoatCount = 0;

    function countIncomingNavalBoats(root) {
        const redBtns = root.querySelectorAll('button.text-red-400');
        let n = 0;
        for (const btn of redBtns) {
            const img = btn.querySelector('img');
            if (img && img.style.imageRendering === 'pixelated') n++;
        }
        return n;
    }

    function onDOMChanged(attacksDisplay) {
        const current = countIncomingNavalBoats(attacksDisplay);
        if (current > _prevBoatCount) {
            console.log(`[NavalAlert] Naval invasion! boats ${_prevBoatCount}→${current}`);
            triggerBorderPulse();
            playAlert();
        }
        _prevBoatCount = current;
    }

    function attachObserver(el) {
        console.log('[NavalAlert] ✅ Attached to attacks-display — naval alert active.');
        const mo = new MutationObserver(() => onDOMChanged(el));
        mo.observe(el, { childList: true, subtree: true, characterData: true });
        _prevBoatCount = countIncomingNavalBoats(el);
    }

    // ════════════════════════════════════════════════════════
    //  INIT  —  wait for <attacks-display> to appear
    // ════════════════════════════════════════════════════════
    function init() {
        const existing = document.querySelector('attacks-display');
        if (existing) { attachObserver(existing); return; }

        const bodyObs = new MutationObserver((_, obs) => {
            const el = document.querySelector('attacks-display');
            if (el) { obs.disconnect(); attachObserver(el); }
        });
        bodyObs.observe(document.body, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(init, 600));
    } else {
        setTimeout(init, 600);
    }

})();
