// ==UserScript==
// @name         OpenFront Naval Invasion Alert
// @namespace    http://tampermonkey.net/
// @version      2.7
// @description  Exact AlertFrame-style blue border pulse + custom MP3 when a naval invasion is inbound. No automation, no game advantage.
// @author       Finn
// @match        https://openfront.io/*
// @match        https://*.openfront.io/*
// @grant        GM_getResourceURL
// @grant        GM_xmlhttpRequest
// @connect      raw.githubusercontent.com
// @resource     NAVAL_SOUND https://raw.githubusercontent.com/pop696969/OpenTools/main/Naval_Invasion.mp3?v=2
// ==/UserScript==
//
//  MP3 cache: Tampermonkey stores @resource files locally — replacing the file on GitHub does NOT
//  refresh that copy until the script URL changes. When you upload a new MP3 (same filename),
//  bump ?v= on BOTH the @resource line above and CFG.mp3Url below (e.g. ?v=2 → ?v=3), then save
//  the script in Tampermonkey so it re-downloads. @connect must list the MP3 host for XHR fallback.

(function () {
    'use strict';

    // ════════════════════════════════════════════════════════
    //  CONFIG  —  tweak these to your taste
    // ════════════════════════════════════════════════════════
    const STORAGE = 'ofNavalAlertKeys_v1';

    const CFG = {
        soundVolume:   0.6,    // 0.0 – 1.0
        useCustomMp3:  true,   // try MP3 first; on failure → built-in naval synth
        // Must match @resource NAVAL_SOUND (including ?v=) so TM + XHR use the same revision
        mp3Url:
            'https://raw.githubusercontent.com/pop696969/OpenTools/main/Naval_Invasion.mp3?v=2',
        /** KeyboardEvent.code for “jump camera to latest incoming naval row” (same as clicking that row). */
        jumpToLatestNavalCode: 'KeyG',
        /** Optional: toggle warship build ghost (same as clicking the warship icon in unit-display). */
        toggleWarshipBuildCode: 'KeyB',
        enableWarshipHotkey: true,
        showMiniMenu: true,
    };

    function loadKeyPrefs() {
        try {
            const raw = localStorage.getItem(STORAGE);
            if (!raw) return;
            const o = JSON.parse(raw);
            if (o.jumpToLatestNavalCode) CFG.jumpToLatestNavalCode = o.jumpToLatestNavalCode;
            if (o.toggleWarshipBuildCode) CFG.toggleWarshipBuildCode = o.toggleWarshipBuildCode;
            if (typeof o.enableWarshipHotkey === 'boolean') CFG.enableWarshipHotkey = o.enableWarshipHotkey;
        } catch (_) { /* ignore */ }
    }

    function saveKeyPrefs() {
        try {
            localStorage.setItem(
                STORAGE,
                JSON.stringify({
                    jumpToLatestNavalCode: CFG.jumpToLatestNavalCode,
                    toggleWarshipBuildCode: CFG.toggleWarshipBuildCode,
                    enableWarshipHotkey: CFG.enableWarshipHotkey,
                })
            );
        } catch (_) { /* ignore */ }
    }

    // ════════════════════════════════════════════════════════
    //  AUDIO
    //  Order: (1) <audio> + GM_getResourceURL blob (2) GM_xmlhttpRequest → Blob URL
    //         (3) direct <audio src=mp3Url> (4) built-in Web Audio “naval” synth
    //
    //  Tweaking the built-in alarm (playBuiltInNavalAlarm):
    //  • Foghorn: change hornStartHz / hornEndHz / hornSweepSec / hornBlasts — pitch slide = “bwooo”
    //  • Klaxon:  klaxonHiHz / klaxonLoHz / klaxonStepSec / klaxonPulses — two-tone beeps
    //  • Mix:     hornGain vs klaxonGain (0–1, scaled by soundVolume on master)
    // ════════════════════════════════════════════════════════
    let _cachedMp3ObjectUrl = null;

    function playAlert() {
        if (!CFG.useCustomMp3) {
            playBuiltInNavalAlarm();
            return;
        }
        tryPlayExternalMp3()
            .then((ok) => {
                if (!ok) {
                    console.warn('[NavalAlert] MP3 failed — using built-in naval synth');
                    playBuiltInNavalAlarm();
                }
            })
            .catch(() => playBuiltInNavalAlarm());
    }

    function tryPlayExternalMp3() {
        const tryUrl = (url) =>
            new Promise((resolve) => {
                if (!url) return resolve(false);
                const a = new Audio();
                a.volume = CFG.soundVolume;
                let settled = false;
                const done = (ok) => {
                    if (settled) return;
                    settled = true;
                    a.removeEventListener('canplay', onCanPlay);
                    a.removeEventListener('error', onErr);
                    resolve(ok);
                };
                const onErr = () => done(false);
                let playStarted = false;
                const onCanPlay = () => {
                    if (playStarted) return;
                    playStarted = true;
                    a.play()
                        .then(() => done(true))
                        .catch(() => done(false));
                };
                a.addEventListener('error', onErr);
                a.addEventListener('canplay', onCanPlay, { once: true });
                a.src = url;
                a.load();
                if (a.readyState >= 2) queueMicrotask(onCanPlay);
                setTimeout(() => done(false), 4500);
            });

        return (async () => {
            if (typeof GM_getResourceURL === 'function') {
                try {
                    const blobUrl = GM_getResourceURL('NAVAL_SOUND');
                    if (await tryUrl(blobUrl)) return true;
                } catch (_) { /* continue */ }
            }
            if (typeof GM_xmlhttpRequest === 'function' && CFG.mp3Url) {
                try {
                    const buf = await xhrArrayBuffer(CFG.mp3Url);
                    if (buf && buf.byteLength) {
                        if (_cachedMp3ObjectUrl) URL.revokeObjectURL(_cachedMp3ObjectUrl);
                        _cachedMp3ObjectUrl = URL.createObjectURL(
                            new Blob([buf], { type: 'audio/mpeg' })
                        );
                        if (await tryUrl(_cachedMp3ObjectUrl)) return true;
                    }
                } catch (e) {
                    console.warn('[NavalAlert] MP3 XHR:', e);
                }
            }
            if (CFG.mp3Url && (await tryUrl(CFG.mp3Url))) return true;
            return false;
        })();
    }

    function xhrArrayBuffer(url) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url,
                responseType: 'arraybuffer',
                onload(r) {
                    if (r.status >= 200 && r.status < 300 && r.response) resolve(r.response);
                    else reject(new Error('HTTP ' + r.status));
                },
                onerror: () => reject(new Error('network')),
            });
        });
    }

    let _audioCtx = null;
    function getCtx() {
        if (!_audioCtx) _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (_audioCtx.state === 'suspended') _audioCtx.resume();
        return _audioCtx;
    }

    /** Naval-style alarm: low foghorn + two-tone klaxon (all synthesized — no samples). */
    function playBuiltInNavalAlarm() {
        const ctx = getCtx();
        const t0 = ctx.currentTime;

        const hornStartHz   = 155;
        const hornEndHz     = 58;
        const hornSweepSec  = 0.95;
        const hornBlasts    = 2;
        const blastGapSec   = 1.35;
        const hornGain      = 0.5;

        const klaxonHiHz    = 840;
        const klaxonLoHz    = 580;
        const klaxonStepSec = 0.26;
        const klaxonPulses  = 12;
        const klaxonGain    = 0.14;

        const master = ctx.createGain();
        master.gain.setValueAtTime(0.0001, t0);
        master.gain.exponentialRampToValueAtTime(
            Math.max(0.001, CFG.soundVolume),
            t0 + 0.03
        );
        master.connect(ctx.destination);

        for (let b = 0; b < hornBlasts; b++) {
            const start = t0 + b * blastGapSec;
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = 'sine';
            osc.connect(g);
            g.connect(master);
            osc.frequency.setValueAtTime(hornStartHz, start);
            osc.frequency.exponentialRampToValueAtTime(
                Math.max(hornEndHz, 1),
                start + hornSweepSec * 0.95
            );
            g.gain.setValueAtTime(0, start);
            g.gain.linearRampToValueAtTime(hornGain, start + 0.07);
            g.gain.setValueAtTime(hornGain, start + hornSweepSec - 0.12);
            g.gain.linearRampToValueAtTime(0, start + hornSweepSec);
            osc.start(start);
            osc.stop(start + hornSweepSec + 0.05);
        }

        const kStart = t0 + 0.12;
        for (let i = 0; i < klaxonPulses; i++) {
            const s = kStart + i * klaxonStepSec;
            const f = i % 2 === 0 ? klaxonHiHz : klaxonLoHz;
            const osc = ctx.createOscillator();
            const filt = ctx.createBiquadFilter();
            const g = ctx.createGain();
            osc.type = 'square';
            osc.frequency.setValueAtTime(f, s);
            filt.type = 'lowpass';
            filt.frequency.setValueAtTime(2400, s);
            filt.Q.setValueAtTime(0.7, s);
            osc.connect(filt);
            filt.connect(g);
            g.connect(master);
            g.gain.setValueAtTime(0, s);
            g.gain.linearRampToValueAtTime(klaxonGain, s + 0.02);
            g.gain.setValueAtTime(klaxonGain, s + klaxonStepSec * 0.82);
            g.gain.linearRampToValueAtTime(0, s + klaxonStepSec * 0.98);
            osc.start(s);
            osc.stop(s + klaxonStepSec);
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
    //  HOTKEYS — jump to latest naval (clicks the row = GoToUnit)
    //  AttacksDisplay incoming boat: @click emits GoToUnitEvent(boat)
    // ════════════════════════════════════════════════════════
    function isTypingTarget(node) {
        const el = node && node.nodeType === 1 ? node : null;
        if (!el) return false;
        const tag = el.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
        if (el.isContentEditable) return true;
        return false;
    }

    function getIncomingNavalButtons(root) {
        const out = [];
        const redBtns = root.querySelectorAll('button.text-red-400');
        for (const btn of redBtns) {
            const img = btn.querySelector('img');
            if (img && img.style.imageRendering === 'pixelated') out.push(btn);
        }
        return out;
    }

    /** Same effect as clicking the last incoming naval invasion row (camera follows transport). */
    function jumpToLatestNavalInvasion() {
        const ad = document.querySelector('attacks-display');
        if (!ad) {
            console.warn('[NavalAlert] No attacks-display — not in game UI yet.');
            return;
        }
        const btns = getIncomingNavalButtons(ad);
        if (!btns.length) {
            console.warn('[NavalAlert] No incoming naval rows to jump to.');
            return;
        }
        const latest = btns[btns.length - 1];
        latest.click();
        console.log('[NavalAlert] Jumped to latest incoming naval (simulated row click).');
    }

    /** Toggle warship place mode by clicking the warship slot in unit-display (Lit). */
    function toggleWarshipBuildGhost() {
        const ud = document.querySelector('unit-display');
        if (!ud) {
            console.warn('[NavalAlert] No unit-display.');
            return;
        }
        const img = ud.querySelector('img[src*="Battleship"], img[src*="battleship"], img[src*="Warship"]');
        if (!img) {
            console.warn('[NavalAlert] Warship icon not found in unit-display.');
            return;
        }
        let el = img;
        while (el && el !== ud) {
            if (el.classList && el.classList.contains('cursor-pointer')) {
                el.click();
                console.log('[NavalAlert] Toggled warship build slot (simulated click).');
                return;
            }
            el = el.parentElement;
        }
        console.warn('[NavalAlert] Could not find clickable warship cell.');
    }

    let _listeningForKey = null;

    function mountMiniMenu() {
        if (!CFG.showMiniMenu || document.getElementById('of-naval-alert-menu')) return;

        const wrap = document.createElement('div');
        wrap.id = 'of-naval-alert-menu';
        wrap.setAttribute('translate', 'no');
        wrap.style.cssText = [
            'position:fixed',
            'bottom:12px',
            'left:12px',
            'z-index:100002',
            'font:12px/1.35 system-ui,sans-serif',
            'color:#e2e8f0',
            'background:rgba(15,23,42,0.92)',
            'border:1px solid rgba(56,189,248,0.35)',
            'border-radius:10px',
            'padding:10px 12px',
            'box-shadow:0 6px 24px rgba(0,0,0,0.45)',
            'max-width:280px',
            'pointer-events:auto',
        ].join(';');

        const title = document.createElement('div');
        title.style.cssText = 'font-weight:800;margin-bottom:8px;color:#7dd3fc';
        title.textContent = 'Naval alert';

        const line1 = document.createElement('div');
        line1.style.marginBottom = '6px';
        const b1 = document.createElement('button');
        b1.type = 'button';
        b1.style.cssText =
            'margin-right:8px;padding:4px 8px;border-radius:6px;border:1px solid #64748b;background:#1e293b;color:#e2e8f0;cursor:pointer';
        b1.textContent = 'Set jump key';
        const s1 = document.createElement('span');
        s1.style.opacity = '0.85';
        s1.id = 'of-naval-jump-label';
        line1.appendChild(b1);
        line1.appendChild(s1);

        const line2 = document.createElement('div');
        line2.style.marginBottom = '4px';
        const b2 = document.createElement('button');
        b2.type = 'button';
        b2.style.cssText =
            'margin-right:8px;padding:4px 8px;border-radius:6px;border:1px solid #64748b;background:#1e293b;color:#e2e8f0;cursor:pointer';
        b2.textContent = 'Set warship key';
        const s2 = document.createElement('span');
        s2.style.opacity = '0.85';
        s2.id = 'of-naval-warship-label';
        line2.appendChild(b2);
        line2.appendChild(s2);

        const line3 = document.createElement('label');
        line3.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:8px;cursor:pointer';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = CFG.enableWarshipHotkey;
        cb.addEventListener('change', () => {
            CFG.enableWarshipHotkey = cb.checked;
            saveKeyPrefs();
            refreshLabels();
        });
        line3.appendChild(cb);
        line3.appendChild(document.createTextNode('Enable warship hotkey'));

        function refreshLabels() {
            s1.textContent = ` → ${CFG.jumpToLatestNavalCode} (jump latest naval)`;
            s2.textContent = CFG.enableWarshipHotkey
                ? ` → ${CFG.toggleWarshipBuildCode} (toggle warship build)`
                : ' (disabled)';
        }

        function waitForKey(which) {
            _listeningForKey = which;
            b1.disabled = which === 'jump';
            b2.disabled = which === 'warship';
            title.textContent = which === 'jump' ? 'Press a key… (jump)' : 'Press a key… (warship)';
        }

        b1.addEventListener('click', () => waitForKey('jump'));
        b2.addEventListener('click', () => waitForKey('warship'));

        wrap.appendChild(title);
        wrap.appendChild(line1);
        wrap.appendChild(line2);
        wrap.appendChild(line3);
        document.body.appendChild(wrap);
        refreshLabels();

        window.addEventListener(
            'keydown',
            (e) => {
                if (_listeningForKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (_listeningForKey === 'jump') CFG.jumpToLatestNavalCode = e.code;
                    else CFG.toggleWarshipBuildCode = e.code;
                    saveKeyPrefs();
                    refreshLabels();
                    title.textContent = 'Naval alert';
                    b1.disabled = false;
                    b2.disabled = false;
                    _listeningForKey = null;
                    return;
                }
                if (isTypingTarget(e.target)) return;
                if (e.ctrlKey || e.metaKey || e.altKey) return;
                if (e.code === CFG.jumpToLatestNavalCode) {
                    e.preventDefault();
                    jumpToLatestNavalInvasion();
                } else if (CFG.enableWarshipHotkey && e.code === CFG.toggleWarshipBuildCode) {
                    e.preventDefault();
                    toggleWarshipBuildGhost();
                }
            },
            true
        );
    }

    // ════════════════════════════════════════════════════════
    //  INIT  —  wait for <attacks-display> to appear
    // ════════════════════════════════════════════════════════
    function init() {
        loadKeyPrefs();
        mountMiniMenu();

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
