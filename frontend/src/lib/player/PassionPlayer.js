// ── Filter presets ───────────────────────────────────────────────────────────

const _CSS_FILTERS = [
    { name: 'None',      filter: '' },
    { name: 'Warm',      filter: 'sepia(0.3) saturate(1.2) brightness(1.05)' },
    { name: 'Cold',      filter: 'hue-rotate(195deg) saturate(0.85) brightness(0.95)' },
    { name: 'Vivid',     filter: 'saturate(1.6) contrast(1.1)' },
    { name: 'Cinematic', filter: 'contrast(1.15) brightness(0.88) sepia(0.12)' },
    { name: 'B&W',       filter: 'grayscale(1)' },
    { name: 'Soft',      filter: 'brightness(1.08) contrast(0.88) saturate(0.85)' },
];

const _MPV_PRESETS = [
    { name: 'None',      vf: '' },
    { name: 'Sharpen',   vf: 'lavfi=[unsharp=lx=3:ly=3:la=0.8]' },
    { name: 'Denoise',   vf: 'lavfi=[hqdn3d]' },
    { name: 'Vivid',     vf: 'lavfi=[eq=saturation=1.5:contrast=1.1]' },
    { name: 'Cinematic', vf: 'lavfi=[eq=contrast=1.15:brightness=-0.05]' },
    { name: 'B&W',       vf: 'lavfi=[hue=s=0]' },
];

// ── Keybind Engine ──────────────────────────────────────────────────────────

const _KEY_NAME_MAP = {
    'leftarrow': 'ArrowLeft', 'rightarrow': 'ArrowRight',
    'uparrow': 'ArrowUp', 'downarrow': 'ArrowDown',
    'space': 'Space', 'home': 'Home', 'end': 'End',
    'pageup': 'PageUp', 'pagedown': 'PageDown',
    'escape': 'Escape', 'enter': 'Enter', 'tab': 'Tab',
    'backspace': 'Backspace', 'delete': 'Delete',
    'f1':'F1','f2':'F2','f3':'F3','f4':'F4','f5':'F5','f6':'F6',
    'f7':'F7','f8':'F8','f9':'F9','f10':'F10','f11':'F11','f12':'F12',
};

function _tokenToCode(token) {
    const t = token.toLowerCase();
    const mapped = _KEY_NAME_MAP[t];
    if (mapped) return mapped;
    if (t.length === 1) {
        if (t >= '0' && t <= '9') return 'Digit' + t;
        return 'Key' + t.toUpperCase();
    }
    return t[0].toUpperCase() + t.slice(1);
}

function _parseKey(keyStr) {
    const parts = keyStr.split('-');
    const mods = { ctrl: false, shift: false, alt: false, meta: false };
    const nonMods = [];
    for (const part of parts) {
        const p = part.toLowerCase();
        if (p === 'ctrl' || p === 'control') { mods.ctrl = true; continue; }
        if (p === 'shift') { mods.shift = true; continue; }
        if (p === 'alt') { mods.alt = true; continue; }
        if (p === 'meta' || p === 'cmd') { mods.meta = true; continue; }
        nonMods.push(part);
    }
    return { mods, code: nonMods.length > 0 ? _tokenToCode(nonMods[nonMods.length - 1]) : '', nonModCount: nonMods.length };
}

function _modsMatch(ruleMods, e) {
    return ruleMods.ctrl === e.ctrlKey && ruleMods.shift === e.shiftKey &&
           ruleMods.alt === e.altKey && ruleMods.meta === e.metaKey;
}

function _buildRuleMap(dict) {
    const map = new Map();
    const add = (code, rule) => {
        if (!map.has(code)) map.set(code, []);
        map.get(code).push(rule);
    };

    for (const [action, value] of Object.entries(dict)) {
        for (const v of (Array.isArray(value) ? value : [value])) {
            if (v === '__digits__') {
                add('__DIGIT__', { code: '__DIGIT__', mods: { ctrl:false, shift:false, alt:false, meta:false }, type: 'digit', action, pairAction: null });
                continue;
            }
            if (v.includes('{')) {
                const prefix = v.split('{')[0].replace(/\+$/, '');
                const { mods } = _parseKey(prefix || 'ctrl');
                mods.ctrl = true;
                add('__CTRL_DIGIT__', { code: '__CTRL_DIGIT__', mods, type: 'pattern', action, pairAction: null });
                continue;
            }
            if (v.endsWith('[hold]')) {
                const { mods, code, nonModCount } = _parseKey(v.slice(0, -6));
                if (!code || nonModCount > 1) continue;
                add(code, { code, mods, type: 'hold', action, pairAction: null });
                continue;
            }
            // double-tap: "r+r"
            const dtm = v.match(/^(.+)\+\1$/);
            if (dtm) {
                const { mods, code, nonModCount } = _parseKey(dtm[1]);
                if (!code || nonModCount > 1) continue;
                add(code, { code, mods, type: 'doubletap', action, pairAction: null });
                continue;
            }
            const { mods, code, nonModCount } = _parseKey(v);
            if (!code || nonModCount > 1) continue; // skip chords
            add(code, { code, mods, type: 'simple', action, pairAction: null });
        }
    }

    // Link doubletap <-> simple pairs and hold -> simple pairs
    for (const rules of map.values()) {
        const sameModsMatch = (a, b) =>
            a.code === b.code && a.mods.ctrl === b.mods.ctrl &&
            a.mods.shift === b.mods.shift && a.mods.alt === b.mods.alt;
        for (const dt of rules.filter(r => r.type === 'doubletap')) {
            const s = rules.find(r => r.type === 'simple' && sameModsMatch(r, dt));
            if (s) { dt.pairAction = s.action; s.pairAction = dt.action; }
        }
        for (const h of rules.filter(r => r.type === 'hold')) {
            const s = rules.find(r => r.type === 'simple' && sameModsMatch(r, h));
            if (s) h.pairAction = s.action;
        }
    }
    return map;
}

class KeybindEngine {
    constructor(dict, dispatch, isBlocked = null) {
        this._dispatch = dispatch;
        this._isBlocked = isBlocked;
        this._ruleMap = _buildRuleMap(dict);
        this._dtState = null;
        this._holdState = null;
        this._kd = (e) => this._onKeydown(e);
        this._ku = (e) => this._onKeyup(e);
        document.addEventListener('keydown', this._kd);
        document.addEventListener('keyup', this._ku);
    }

    destroy() {
        document.removeEventListener('keydown', this._kd);
        document.removeEventListener('keyup', this._ku);
        if (this._dtState) { clearTimeout(this._dtState.timer); this._dtState = null; }
        if (this._holdState) { clearTimeout(this._holdState.timer); this._holdState = null; }
    }

    _match(e) {
        const candidates = [...(this._ruleMap.get(e.code) ?? [])];
        if (/^Digit\d$/.test(e.code)) {
            candidates.push(...(this._ruleMap.get('__DIGIT__') ?? []));
            candidates.push(...(this._ruleMap.get('__CTRL_DIGIT__') ?? []));
        }
        for (const rule of candidates) {
            if (_modsMatch(rule.mods, e)) {
                const digit = (rule.type === 'digit' || rule.type === 'pattern')
                    ? parseInt(e.code.slice(-1), 10) : null;
                return { rule, digit };
            }
        }
        return null;
    }

    _onKeydown(e) {
        if (this._isBlocked?.()) return;
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;
        const result = this._match(e);
        if (!result) return;
        e.preventDefault();
        const { rule, digit } = result;

        const allForCode = [
            ...(this._ruleMap.get(rule.code) ?? []),
            ...(/^Digit\d$/.test(rule.code) ? [
                ...(this._ruleMap.get('__DIGIT__') ?? []),
                ...(this._ruleMap.get('__CTRL_DIGIT__') ?? []),
            ] : []),
        ];
        const holdRule = allForCode.find(r => r.type === 'hold' && _modsMatch(r.mods, e));
        const dtRule = allForCode.find(r => r.type === 'doubletap' && _modsMatch(r.mods, e));

        if (holdRule) {
            if (this._holdState) return;
            this._holdState = {
                code: rule.code, fired: false,
                tapAction: holdRule.pairAction,
                timer: setTimeout(() => {
                    if (this._holdState) { this._holdState.fired = true; this._dispatch(holdRule.action, {}); }
                }, 750),
            };
            return;
        }

        if (dtRule) {
            if (e.repeat) return;
            if (this._dtState && this._dtState.code === rule.code &&
                this._dtState.mods.ctrl === e.ctrlKey && this._dtState.mods.shift === e.shiftKey) {
                clearTimeout(this._dtState.timer);
                this._dtState = null;
                this._dispatch(dtRule.action, {});
                return;
            }
            if (dtRule.pairAction) this._dispatch(dtRule.pairAction, {});
            this._dtState = {
                code: rule.code,
                mods: { ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey },
                timer: setTimeout(() => { this._dtState = null; }, 500),
            };
            return;
        }

        this._dispatch(rule.action, { digit });
    }

    _onKeyup(e) {
        if (!this._holdState || this._holdState.code !== e.code) return;
        clearTimeout(this._holdState.timer);
        const { fired, tapAction } = this._holdState;
        this._holdState = null;
        if (!fired && tapAction) this._dispatch(tapAction, {});
    }
}

// ── PassionPlayer ────────────────────────────────────────────────────────────

export class PassionPlayer {
    constructor({
        player_id = null,
        hostEl = null,
        src = null,
        poster = null,
        title = null,
        subtitles_srt_src = null,
        autoplay = true,
        mute = false,
        preload = 'auto',
        onMarkersUpdate = null,
        onDatedMarkersUpdate = null,
        keybind_override_elements = null,
        styles = null,
        quiet = true,
        disable_keybinds = false,
        controlsOverlayKey = 'p',
        // headless callbacks
        onPlay = null,
        onPause = null,
        onSeek = null,
        onFullscreen = null,
        onVolumeChange = null,
        onUIVisible = null,
        onSubtitleChange = null,
        onAddSubtitleFile = null,
        onFrameStep = null,
        onSpeedChange = null,
        onMpvFilterChange = null,
        onCssFilterChange = null,
        onThumbnailSizeChange = null,
        thumbnailSize = 1.0,
        resumeKey = null,
        fps = null,
        externalUrl = null,
    }) {
        this.player_id = player_id;
        this.src = src;
        this.poster = poster;
        this.title = title;
        this.externalUrl = externalUrl;
        this.subtitles_srt_src = subtitles_srt_src;
        this.autoplay = autoplay;
        this.mute = mute;
        this.preload = preload;
        this.onMarkersUpdate = onMarkersUpdate;
        this.onDatedMarkersUpdate = onDatedMarkersUpdate;
        this.keybind_override_elements = keybind_override_elements;
        this.dev_styles_path = styles;
        this.quiet = quiet;
        this.disable_keybinds = disable_keybinds;
        this._controlsOverlayKey = controlsOverlayKey;
        this.onPlay = onPlay;
        this.onPause = onPause;
        this.onSeek = onSeek;
        this.onFullscreen = onFullscreen;
        this.onVolumeChange = onVolumeChange;
        this.onUIVisible = onUIVisible;
        this.onSubtitleChange = onSubtitleChange;
        this.onAddSubtitleFile = onAddSubtitleFile;
        this.onFrameStep = onFrameStep;
        this._fps = fps;
        this.onSpeedChange = onSpeedChange;
        this.onMpvFilterChange = onMpvFilterChange;
        this.onCssFilterChange = onCssFilterChange;
        this.onThumbnailSizeChange = onThumbnailSizeChange;

        this.root_element = null;
        this.shadow = null;
        this.video = null;

        // headless playback state
        this._paused = true;
        this._currentTime = 0;
        this._duration = 0;
        this._volume = 100;
        this._muted = false;
        this._playbackSpeed = 1.0;

        // subtitle state
        this._subtitleText = '';
        this._subtitleTracks = [];
        this._activeSid = 0;
        this._subtitleMenuOpen = false;

        // seek thumbs
        this.seekThumbsContainer = null;
        this.seekThumbsSprites = null;
        this.seekThumbsSpritesheetSize = null;
        // cached DOM refs + derived values so _updateSeekThumbnail is layout-read-free
        this._seekThumbHolder = null;
        this._seekThumbTimeEl = null;
        this._seekThumbContWidth = 0;
        this._seekThumbScaleFactor = 0;

        this._clickToTogglePlayback = true;
        this._resumeKey = resumeKey;
        this._resumeUnloadHandler = null;
        this._resumeVisibilityHandler = null;
        this._fsBarBottom = JSON.parse(localStorage.getItem('pp_settings') ?? '{}').fsBarBottom ?? false;
        this._fsActive = false;
        this._settingsMenuOpen = false;
        this._fullscreenChangeHandler = null;
        this._keybindEngine = null;
        this._keydownHandler = null; // kept for compat
        this._hostEl = hostEl;
        this._destroyed = false;
        this._hideTimer = null;
        this._rafId = null;
        this._rafLastTs = 0;
        this._controlsVisible = false;
        this._keybindOverlayVisible = false;
        this._filenameText = title ?? '';

        // OSD timers
        this._osdTimer = null;
        this._seekOsdTimer = null;
        this._volumeOsdTimer = null;

        // markers & playheads
        this._markers = [];
        this._markerCounter = 0;
        this._datedMarkers = [];
        this._dmCounter = 0;
        this._dmMenuOpen = false;
        this._playheads = [{ id: 1, time: 0 }];
        this._playheadCounter = 1;
        this._activePlayheadIndex = 0;

        // filters
        this._cssFilterIndex = 0;
        this._mpvPresetIndex = 0;

        // thumbnail size (multiplier, base = 200px)
        this._thumbSizeMultiplier = JSON.parse(localStorage.getItem('pp_settings') ?? '{}').thumbnailSize ?? thumbnailSize;
        this._lastRenderedDuration = 0;

        this._seekThumbsLoading = false;

        // drag-seek state
        this._seekDragging = false;
        this._seekDragMoveHandler = null;
        this._seekDragUpHandler = null;

        this._progressBarColor = JSON.parse(localStorage.getItem('pp_settings') ?? '{}').progressBarColor ?? '#e8d5b0';
        this._showViewedSegments = JSON.parse(localStorage.getItem('pp_settings') ?? '{}').showViewedSegments ?? true;

        this._viewedSegments = [];

        this._renamingMarker = false;
        this._markersVisible = true;
        this._cKeyCleanup = null;
        this._pendingRenameInput = null;

        this._init();
    }

    // ====================================================================================================
    // Init
    // ====================================================================================================

    async _init() {
        this.root_element = this._hostEl ?? document.getElementById(this.player_id);
        if (!this.root_element) throw new Error(`PassionPlayer: no element #${this.player_id}`);
        this.shadow = this.root_element.shadowRoot ?? this.root_element.attachShadow({ mode: 'open' });
        this.shadow.innerHTML = '';

        await this._addStyles(this.shadow, this.dev_styles_path);
        if (this._destroyed) return;
        this._addHTML(this.shadow);

        if (this.src) {
            await new Promise((resolve) => {
                this.shadow.querySelector('video').addEventListener('loadeddata', resolve, { once: true });
            });
            this.video = this.shadow.querySelector('video');
            this.log('video loaded');
            // Render markers/dated-markers now that duration is known — setMarkers/setDatedMarkers
            // may have been called before loadeddata (from VideoPlayer's MutationObserver), so
            // _renderMarkers returned early due to missing duration. Re-render unconditionally here.
            this._renderMarkers();
            this._renderDatedMarkers();
            if (this._resumeKey) {
                const saved = parseFloat(localStorage.getItem(`pp_resume_${this._resumeKey}`) ?? '');
                if (saved > 3) {
                    const dur = this.video.duration;
                    if (!isFinite(dur) || saved < dur - 5) this.video.currentTime = saved;
                }
                this._resumeUnloadHandler = () => this._saveResumePosition();
                this._resumeVisibilityHandler = () => { if (document.hidden) this._saveResumePosition(); };
                window.addEventListener('beforeunload', this._resumeUnloadHandler);
                document.addEventListener('visibilitychange', this._resumeVisibilityHandler);
            }
        }

        this._hydrate();
        if (!this.disable_keybinds && !this._keybindEngine) this.addKeybinds();
        this._initEventListeners();
        this._applyFsBarClass();
    }

    _addHTML(shadow) {
        const player = document.createElement('div');
        player.className = 'PassionPlayer';
        player.innerHTML = this.getHTML();
        shadow.appendChild(player);
    }

    async _addStyles(shadow, styles_path) {
        let css = this._getStyles();
        if (styles_path) {
            const r = await fetch(styles_path);
            if (r.status !== 200) throw new Error(`Styles not found: ${styles_path}`);
            css = await r.text();
        }
        const style = document.createElement('style');
        style.textContent = css;
        shadow.appendChild(style);
    }

    destroy() {
        this._saveResumePosition();
        if (this._resumeUnloadHandler) {
            window.removeEventListener('beforeunload', this._resumeUnloadHandler);
            document.removeEventListener('visibilitychange', this._resumeVisibilityHandler);
            this._resumeUnloadHandler = null;
            this._resumeVisibilityHandler = null;
        }
        if (this._fullscreenChangeHandler) {
            document.removeEventListener('fullscreenchange', this._fullscreenChangeHandler);
            this._fullscreenChangeHandler = null;
        }
        this._destroyed = true;
        this._stopRaf();
        this.onUIVisible?.(false);
        clearTimeout(this._hideTimer);
        clearTimeout(this._osdTimer);
        clearTimeout(this._seekOsdTimer);
        clearTimeout(this._volumeOsdTimer);
        this._keybindEngine?.destroy();
        this._keybindEngine = null;
        this._cKeyCleanup?.();
        this._cKeyCleanup = null;
        if (this._seekDragMoveHandler) {
            document.removeEventListener('mousemove', this._seekDragMoveHandler);
            document.removeEventListener('mouseup', this._seekDragUpHandler);
        }
        if (this.shadow) this.shadow.innerHTML = '';
    }

    // ====================================================================================================
    // Handlers
    // ====================================================================================================

    _hydrate() {
        if (this.video) {
            const el = this.$('.time-duration-container .duration');
            if (el) el.textContent = this._formatTime(this.video.duration);
        }
        this.updatePlayBtn();
        const fn = this.$('.pp-filename');
        if (fn && this._filenameText) fn.textContent = this._filenameText;
        const fsBarVal = this.$('[data-setting="fsBarBottom"] .pp-settings-value');
        if (fsBarVal) fsBarVal.textContent = this._fsBarBottom ? 'Bottom' : 'Top';
        const viewedSegVal = this.$('[data-setting="showViewedSegments"] .pp-settings-value');
        if (viewedSegVal) viewedSegVal.textContent = this._showViewedSegments ? 'On' : 'Off';
        this._applyProgressBarColor();
    }

    _initEventListeners() {
        this._addVideoClickEventListeners();
        this._addDefaultProgressBarEventListeners();
        this._addPlayBtnEventListeners();
        this._addVolumeEventListeners();
        this._addFullscreenBtnEventListeners();
        this._addDmEventListeners();
        this._addSubtitleEventListeners();
        this._addSettingsEventListeners();
        this._addScrollEventListeners();
        this._initControlsAutoHide();
        this._fullscreenChangeHandler = () => {
            this._fsActive = !!document.fullscreenElement;
            this._applyFsBarClass();
        };
        document.addEventListener('fullscreenchange', this._fullscreenChangeHandler);

        this.shadow.addEventListener('mousedown', (e) => {
            if (e.target.tagName === 'BUTTON' || e.target.closest?.('button')) {
                e.preventDefault();
            }
        }, true);
    }

    _addPlayBtnEventListeners() {
        const btn = this.$('.pp-play-btn');
        if (!btn) return;
        btn.addEventListener('click', (e) => { e.stopPropagation(); this.togglePlayback(); });
        if (this.video) {
            this.video.addEventListener('play', () => { this.updatePlayBtn(); this._resetHideTimer(); });
            this.video.addEventListener('pause', () => this.updatePlayBtn());
            if (this._resumeKey) this.video.addEventListener('pause', () => this._saveResumePosition());
        }
    }

    _addFullscreenBtnEventListeners() {
        const btn = this.$('.pp-fullscreen-btn');
        if (!btn) return;
        btn.addEventListener('click', (e) => { e.stopPropagation(); this.toggleFullscreen(); });
    }

    _addVolumeEventListeners() {
        const slider = this.$('.pp-volume-slider');
        if (!slider) return;
        slider.addEventListener('input', (e) => {
            e.stopPropagation();
            const vol = Number(e.target.value);
            this._volume = vol;
            const effectiveVol = this._muted ? 0 : vol;
            if (this.video) this.video.volume = effectiveVol / 100;
            this.onVolumeChange?.(effectiveVol);
            this.updateVolumeIcon(effectiveVol);
        });
        slider.addEventListener('click', (e) => e.stopPropagation());
        slider.addEventListener('mousedown', (e) => e.stopPropagation());
    }

    _addVideoClickEventListeners() {
        let pb_flag = false;
        let fs_flag = false;
        let pb_timer = null;
        const clickTarget = this.video ?? this.$('.PassionPlayer');

        clickTarget.addEventListener('click', (e) => {
            if (!this.video && e.target.closest('.controls-bar')) return;
            if (!this.video && e.target.closest('#progress-bar-default')) return;
            if (!this.video && e.target.closest('.pp-keybinds-overlay')) return;
            if (pb_flag === false && fs_flag === false) {
                pb_flag = true;
                fs_flag = true;
                pb_timer = setTimeout(() => {
                    if (pb_flag) {
                        if (this._clickToTogglePlayback) this.togglePlayback();
                        pb_flag = false;
                    }
                }, 175);
                setTimeout(() => { fs_flag = false; }, 500);
            } else if (fs_flag) {
                // If pb_timer already fired (pb_flag=false), undo the brief playback toggle
                if (!pb_flag && this._clickToTogglePlayback) this.togglePlayback();
                clearTimeout(pb_timer);
                pb_timer = null;
                this.$$('.pp-icon').forEach(el => { el.style.display = 'none'; });
                this.toggleFullscreen();
                pb_flag = false;
                fs_flag = false;
            }
        });
    }

    _addDefaultProgressBarEventListeners() {
        const zone = this.$('#progress-bar-default');
        const bar = zone.querySelector('.progress-bar');

        if (this.video) {
            this.video.addEventListener('timeupdate', () => {
                const perc = (this.video.currentTime / this.video.duration) * 100;
                bar.style.width = perc + '%';
                this._updateBottomBarFill(perc);
                const cur = this.$('.time-duration-container .current');
                if (cur) cur.textContent = this._formatTime(this.video.currentTime);
                this._updateMarkerActiveStates();
            });
        }

        zone.addEventListener('mouseenter', () => { zone.style.height = '38px'; });
        zone.addEventListener('mouseleave', () => { zone.style.height = '12px'; });

        // drag-seek: mousedown starts, document mousemove continues, mouseup ends
        zone.addEventListener('mousedown', (e) => {
            e.stopPropagation();
            e.preventDefault();
            this._seekDragging = true;
            this._doProgressSeek(e, zone, bar);
        });

        this._seekDragMoveHandler = (e) => {
            if (!this._seekDragging) return;
            this._doProgressSeek(e, zone, bar);
        };
        this._seekDragUpHandler = () => { this._seekDragging = false; };
        document.addEventListener('mousemove', this._seekDragMoveHandler);
        document.addEventListener('mouseup', this._seekDragUpHandler);

        // scroll on progress bar: Shift = thumb size; else seek ±2s
        zone.addEventListener('wheel', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.shiftKey) {
                this._adjustThumbSize(e.deltaY > 0 ? -0.1 : 0.1);
                return;
            }
            const delta = e.deltaY > 0 ? -2 : 2;
            let newFrac;
            if (this.video) {
                const nt = Math.max(0, Math.min(this.video.duration, this.video.currentTime + delta));
                newFrac = nt / this.video.duration;
            } else if (this._duration > 0) {
                const nt = Math.max(0, Math.min(this._duration, this._currentTime + delta));
                newFrac = nt / this._duration;
            } else return;
            this.setPlaybackTime(newFrac, bar);
            this._showSeekOSD();
        }, { passive: false });

        zone.addEventListener('mousemove', (e) => {
            const rect = zone.getBoundingClientRect();
            const perc = ((e.clientX - rect.left) / rect.width) * 100;
            this._updateSeekThumbnail(e.clientX, perc);
        });
        zone.addEventListener('mouseleave', () => this._hideSeekThumbnail());
    }

    _doProgressSeek(e, zone, bar) {
        const rect = zone.getBoundingClientRect();
        const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        this.setPlaybackTime(frac, bar);
    }

    _addScrollEventListeners() {
        const playerDiv = this.$('.PassionPlayer');
        if (!playerDiv) return;
        playerDiv.addEventListener('wheel', (e) => {
            if (!document.fullscreenElement) return;
            e.preventDefault();
            if (e.ctrlKey && e.shiftKey) {
                this._adjustThumbSize(e.deltaY > 0 ? -0.1 : 0.1);
                return;
            }
            this._changeVolume(e.deltaY > 0 ? -5 : 5);
        }, { passive: false });
    }

    _initControlsAutoHide() {
        const playerDiv = this.$('.PassionPlayer');
        if (!playerDiv) return;
        this._resetHideTimer();
        playerDiv.addEventListener('mousemove', () => this._resetHideTimer());
        playerDiv.addEventListener('mouseleave', () => {
            clearTimeout(this._hideTimer);
            const isPaused = this.video ? this.video.paused : this._paused;
            if (!isPaused) this._hideControls();
        });
        playerDiv.addEventListener('mouseenter', () => this._resetHideTimer());
    }

    _resetHideTimer() {
        this._showControls();
        clearTimeout(this._hideTimer);
        const isPaused = this.video ? this.video.paused : this._paused;
        if (!isPaused) {
            this._hideTimer = setTimeout(() => this._hideControls(), 1250);
        }
    }

    _showControls() {
        const controls = this.$('.controls-bar');
        const progressTrack = this.$('.progress-bar-wrapper');
        const viewedLayer = this.$('.pp-viewed-segments-layer');
        const settings = this.$('.pp-settings-control');
        const extBtn = this.$('.pp-ext-btn');
        const player = this.$('.PassionPlayer');
        const filename = this.$('.pp-filename');
        const bottomBar = this.$('.pp-bottom-bar');
        if (controls) { controls.style.transitionDuration = '0ms'; controls.style.opacity = '1'; }
        if (progressTrack) { progressTrack.style.transitionDuration = '0ms'; progressTrack.style.opacity = '1'; }
        if (viewedLayer) { viewedLayer.style.transitionDuration = '0ms'; viewedLayer.style.opacity = '1'; }
        if (settings) { settings.style.transitionDuration = '0ms'; settings.style.opacity = '1'; }
        if (extBtn) { extBtn.style.transitionDuration = '0ms'; extBtn.style.opacity = '1'; }
        if (filename) { filename.style.transitionDuration = '0ms'; filename.style.opacity = '1'; }
        if (bottomBar) { bottomBar.style.transitionDuration = '0ms'; bottomBar.style.opacity = '0'; }
        if (player) player.style.cursor = '';
        if (this.video) this.video.style.cursor = '';
        this._controlsVisible = true;
        this.onUIVisible?.(true);
    }

    _hideControls() {
        const isPaused = this.video ? this.video.paused : this._paused;
        if (isPaused) return;
        const controls = this.$('.controls-bar');
        const progressTrack = this.$('.progress-bar-wrapper');
        const viewedLayer = this.$('.pp-viewed-segments-layer');
        const settings = this.$('.pp-settings-control');
        const extBtn = this.$('.pp-ext-btn');
        const player = this.$('.PassionPlayer');
        const filename = this.$('.pp-filename');
        const bottomBar = this.$('.pp-bottom-bar');
        if (controls) { controls.style.transitionDuration = '500ms'; controls.style.opacity = '0'; }
        if (progressTrack) { progressTrack.style.transitionDuration = '500ms'; progressTrack.style.opacity = '0'; }
        if (viewedLayer) { viewedLayer.style.transitionDuration = '500ms'; viewedLayer.style.opacity = '0'; }
        if (settings) { settings.style.transitionDuration = '500ms'; settings.style.opacity = '0'; }
        if (extBtn) { extBtn.style.transitionDuration = '500ms'; extBtn.style.opacity = '0'; }
        if (filename) { filename.style.transitionDuration = '500ms'; filename.style.opacity = '0'; }
        if (bottomBar) { bottomBar.style.transitionDuration = '500ms'; bottomBar.style.opacity = '0.75'; }
        if (player) player.style.cursor = 'none';
        if (this.video) this.video.style.cursor = 'none';
        this._controlsVisible = false;
        this._closeSubtitleMenu();
        this._closeSettingsMenu();
        this.onUIVisible?.(false);
    }

    // ====================================================================================================
    // region HTML
    // ====================================================================================================

    getHTML() {
        const videoEl = this.src ? `<video src="${this.src}" loop ${this.mute ? 'muted' : ''} ${this.poster ? `poster="${this.poster}"` : ''} preload="metadata"></video>` : '';
        return /* html */ `
            ${videoEl}

            <div class="pp-filename"></div>

            <div class="pp-seek-osd"><div class="pp-seek-osd-fill"></div></div>

            <div class="pp-subtitle-overlay">
                <div class="pp-subtitle-text" style="display:none"></div>
            </div>

            ${this.externalUrl ? `<a class="pp-ext-btn" href="${this.externalUrl}" target="_blank" title="Open video page">↗</a>` : ''}

            <div class="pp-settings-control">
                <button class="pp-settings-btn" title="Settings">⚙</button>
                <div class="pp-settings-menu" style="display:none">
                    <div class="pp-settings-item" data-setting="fsBarBottom">
                        <span>Fullscreen bar</span>
                        <span class="pp-settings-value">Top</span>
                    </div>
                    <div class="pp-settings-item" data-setting="progressBarColor">
                        <span>Progress color</span>
                        <input type="color" class="pp-color-input" value="#e8d5b0">
                    </div>
                    <div class="pp-settings-item" data-setting="showViewedSegments">
                        <span>Viewed sections</span>
                        <span class="pp-settings-value">On</span>
                    </div>
                </div>
            </div>

            <div class="pp-controls-wrapper">
                <div class="pp-progress-container">
                    <div id="progress-bar-default" class="progress-bar-interact-zone">
                        <div class="pp-markers-layer"></div>
                        <div class="progress-bar-wrapper">
                            <div class="progress-bar"></div>
                        </div>
                        <div class="pp-viewed-segments-layer"></div>
                    </div>
                </div>
                <div class="controls-bar">
                    <div class="controls-left">
                        <button class="pp-play-btn" title="Play/Pause">▶</button>
                        <div class="pp-volume-control">
                            <span class="pp-volume-icon">🔊</span>
                            <input class="pp-volume-slider" type="range" min="0" max="100" value="100" title="Volume" />
                        </div>
                        <div class="time-duration-container">
                            <div class="current">00:00</div>
                            <span>/</span>
                            <div class="duration">00:00</div>
                        </div>
                    </div>
                    <div class="controls-right">
                        <div class="pp-dm-control">
                            <button class="pp-dm-btn" title="Dated Markers">DM</button>
                            <div class="pp-dm-menu" style="display:none"></div>
                        </div>
                        <div class="pp-subtitle-control">
                            <button class="pp-subtitle-btn" title="Subtitles">CC</button>
                            <div class="pp-subtitle-menu" style="display:none"></div>
                        </div>
                        <button class="pp-fullscreen-btn" title="Toggle Fullscreen">⛶</button>
                    </div>
                </div>
            </div>

            <div class="pp-osd-message"></div>

            <div class="pp-volume-osd">
                <span class="pp-volume-osd-label"></span>
                <div class="pp-volume-osd-fill"></div>
            </div>

            <div class="play-pause-indicator">
                <svg class="pp-icon pause-icon" width="64px" height="64px" viewBox="-1 0 8 8" version="1.1" xmlns="http://www.w3.org/2000/svg">
                    <g fill="none" fill-rule="evenodd"><g transform="translate(-227 -3765)" fill="#000"><g transform="translate(56 160)">
                        <path d="M172,3605 C171.448,3605 171,3605.448 171,3606 L171,3612 C171,3612.552 171.448,3613 172,3613 C172.552,3613 173,3612.552 173,3612 L173,3606 C173,3605.448 172.552,3605 172,3605 M177,3606 L177,3612 C177,3612.552 176.552,3613 176,3613 C175.448,3613 175,3612.552 175,3612 L175,3606 C175,3605.448 175.448,3605 176,3605 C176.552,3605 177,3605.448 177,3606"/>
                    </g></g></g>
                </svg>
                <svg class="pp-icon play-icon" width="64px" height="64px" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M21.4086 9.35258C23.5305 10.5065 23.5305 13.4935 21.4086 14.6474L8.59662 21.6145C6.53435 22.736 4 21.2763 4 18.9671L4 5.0329C4 2.72368 6.53435 1.26402 8.59661 2.38548L21.4086 9.35258Z" fill="#1C274C"/>
                </svg>
            </div>

            <div id="seek-thumbs-container">
                <div class="time"></div>
                <div class="seek-thumbnail"></div>
            </div>

            <div class="pp-seek-loading-overlay" style="display:none">
                <div class="pp-seek-loading-spinner">
                    <div class="pp-seek-loading-inner"></div>
                </div>
                <span class="pp-seek-loading-text">seek thumbnails loading</span>
            </div>

            <div class="pp-bottom-bar"><div class="pp-bottom-bar-fill"></div></div>

            <div class="pp-keybinds-overlay">
                ${this._buildKeybindOverlayHTML()}
            </div>
        `;
    }

    _buildKeybindOverlayHTML() {
        const keyLabel = (k) => `<span class="pp-kbd">${k}</span>`;
        const keys = (arr) => arr.map(keyLabel).join('');
        const row = (ks, desc) => `<div class="pp-keybinds-row"><div class="pp-keybinds-keys">${keys(ks)}</div><div class="pp-keybinds-desc">${desc}</div></div>`;
        const group = (title, rows) => `<div class="pp-keybinds-group"><div class="pp-keybinds-group-title">${title}</div>${rows}</div>`;

        const overlayKey = (this._controlsOverlayKey || 't').toUpperCase();

        return `<div class="pp-keybinds-content">
            <h2>Keyboard Shortcuts</h2>
            ${group('Seek', [
                row(['A','←','J'], 'Back 7s'),
                row(['Shift+A','Shift+←'], 'Back 1s'),
                row(['Q'], 'Back 45s'),
                row(['D','→','L'], 'Forward 7s'),
                row(['Shift+D','Shift+→'], 'Forward 1s'),
                row(['E'], 'Forward 45s'),
                row(['1–9'], 'Jump to 10%–90%'),
                row(['0'], 'Jump to start'),
                row(['Home'], 'Back to start'),
            ].join(''))}
            ${group('Playback', [
                row(['S','Space','K'], 'Play / Pause'),
                row(['F'], 'Toggle fullscreen'),
                row(['X'], 'Frame forward'),
                row(['Z'], 'Frame back'),
                row(['Shift+X'], 'Speed +0.25×'),
                row(['Shift+Z'], 'Speed −0.25×'),
            ].join(''))}
            ${group('Volume', [
                row(['Shift+W','↑'], 'Volume +5%'),
                row(['Shift+S','↓'], 'Volume −5%'),
                row(['W','M'], 'Toggle mute'),
            ].join(''))}
            ${group('Markers', [
                row(['C'], 'Add marker / press again to delete (when on marker)'),
                row(['C', '(hold)'], 'Rename marker (when on marker)'),
                row(['Shift+C'], 'Toggle markers visibility'),
                row(['Shift+E'], 'Jump to next marker / start'),
                row(['Shift+Q'], 'Jump to previous marker / start'),
                row(['I'], 'Add dated marker at current position'),
            ].join(''))}
            ${group('Playheads', [
                row(['T'], 'Add playhead at current position'),
                row(['T', '(hold)'], 'Delete current playhead'),
                row(['Ctrl+N'], 'Cycle to next playhead'),
                row(['Ctrl+Shift+N'], 'Cycle to previous playhead'),
            ].join(''))}
            ${group('Filters', [
                row(['G'], 'Cycle CSS filter (HTML5 mode)'),
                row(['H'], 'Cycle mpv video preset →'),
                row(['Shift+H'], 'Cycle mpv video preset ←'),
                row(['Ctrl+Shift+Scroll'], 'Adjust seek thumbnail size'),
            ].join(''))}
            ${group('Interface', [
                row([overlayKey], 'Toggle this overlay'),
            ].join(''))}
            <p class="pp-keybinds-dismiss">Press <kbd>${overlayKey}</kbd> to close</p>
        </div>`;
    }

    // ====================================================================================================
    // Keybinds
    // ====================================================================================================

    addKeybinds() {
        const overlayKey = this._controlsOverlayKey || 't';
        const KEYBINDS = {
            'back-7s':               ['a', 'leftArrow', 'j'],
            'back-2s':               ['shift-a', 'shift-leftArrow'],
            'back-45s':              'q',
            'forward-7s':            ['d', 'rightArrow', 'l'],
            'forward-2s':            ['shift-d', 'shift-rightArrow'],
            'forward-45s':           'e',
            'togglePlayback':        ['s', 'space', 'k'],
            'toggleFullscreen':      'f',
            'cycleCssFilter':        'g',
            'cycleMpvPreset':        'h',
            'cycleMpvPresetBack':    'shift-h',
            'volumeUp':              ['shift-w', 'upArrow'],
            'volumeDown':            ['shift-s', 'downArrow'],
            'toggleMute':            ['w', 'm'],
            'forward-1frame':        'x',
            'back-1frame':           'z',
            'increasePlaybackSpeed': 'shift-x',
            'decreasePlaybackSpeed': 'shift-z',
            'seek-pct':              '__digits__',
            'seekToStart':           'home',
            'toggleKeybindsOverlay': overlayKey,
            // Phase 2:
            'toggleMarkersVisibility': 'shift-c',
            'cycleMarkerNext':       'shift-e',
            'cycleMarkerPrev':       'shift-q',
            'addDatedMarker':        'i',
            'spawnNewPlayhead':      't',
            'deleteCurrentPlayhead': 't[hold]',
            'cyclePlayheadNext':     'ctrl-n',
            'cyclePlayheadPrev':     'ctrl-shift-n',
            'addLoopPoint':          'v',
            'removeLoopPoint':       'v+v',
            'toggleLooping':         'shift-v',
        };

        this._keybindEngine = new KeybindEngine(
            KEYBINDS,
            (action, extras) => this._handleAction(action, extras),
            () => this._renamingMarker
        );
        this._addCKeyListeners();
    }

    _handleAction(action, { digit } = {}) {
        const dur = this.video ? this.video.duration : this._duration;
        const cur = this.video ? this.video.currentTime : this._currentTime;
        const pb = this.shadow?.querySelector('#progress-bar-default .progress-bar');

        const seekDelta = (s) => {
            if (!dur || !pb) return;
            const frac = Math.max(0, Math.min(1, (cur + s) / dur));
            this.setPlaybackTime(frac, pb);
            this.showOSD(s > 0 ? `Forward ${Math.abs(s)}s` : `Back ${Math.abs(s)}s`);
            this._showSeekOSD();
        };

        switch (action) {
            case 'togglePlayback':        this.togglePlayback(); break;
            case 'toggleFullscreen':      this.toggleFullscreen(); break;
            case 'back-7s':               seekDelta(-7);  break;
            case 'back-2s':               seekDelta(-1);  break;
            case 'back-45s':              seekDelta(-45); break;
            case 'forward-7s':            seekDelta(7);   break;
            case 'forward-2s':            seekDelta(1);   break;
            case 'forward-45s':           seekDelta(45);  break;
            case 'seekToStart':
                if (pb) { this.setPlaybackTime(0, pb); this.showOSD('Back to start'); this._showSeekOSD(); }
                break;
            case 'seek-pct': {
                if (!pb || !dur) break;
                const frac = ((digit ?? 0) * 10) / 100;
                this.setPlaybackTime(frac, pb);
                this.showOSD(`${(digit ?? 0) * 10}%`);
                this._showSeekOSD();
                break;
            }
            case 'volumeUp':              this._changeVolume(+5);  break;
            case 'volumeDown':            this._changeVolume(-5);  break;
            case 'toggleMute':            this._toggleMute();      break;
            case 'forward-1frame':        this._frameStep(+1);     break;
            case 'back-1frame':           this._frameStep(-1);     break;
            case 'increasePlaybackSpeed': this._changeSpeed(+0.25); break;
            case 'decreasePlaybackSpeed': this._changeSpeed(-0.25); break;
            case 'toggleKeybindsOverlay': this._toggleKeybindsOverlay(); break;
            case 'cycleCssFilter':        this._cycleCssFilter(+1);  break;
            case 'cycleMpvPreset':        this._cycleMpvPreset(+1);  break;
            case 'cycleMpvPresetBack':    this._cycleMpvPreset(-1);  break;
            case 'toggleMarkersVisibility': this._toggleMarkersVisibility(); break;
            case 'cycleMarkerNext':       this._cycleMarker(+1);      break;
            case 'cycleMarkerPrev':       this._cycleMarker(-1);      break;
            case 'addDatedMarker':        this._addDatedMarker();     break;
            case 'spawnNewPlayhead':      this._spawnPlayhead();      break;
            case 'deleteCurrentPlayhead': this._deleteCurrentPlayhead(); break;
            case 'cyclePlayheadNext':     this._cyclePlayhead(+1);    break;
            case 'cyclePlayheadPrev':     this._cyclePlayhead(-1);    break;
            // silent no-ops (future)
            case 'addLoopPoint': case 'removeLoopPoint': case 'toggleLooping':
                break;
        }
    }

    _changeVolume(delta) {
        const newVol = Math.max(0, Math.min(100, this._volume + delta));
        this._volume = newVol;
        if (this._muted && delta > 0) this._muted = false;
        const effectiveVol = this._muted ? 0 : newVol;
        this.onVolumeChange?.(effectiveVol);
        if (this.video) this.video.volume = effectiveVol / 100;
        this.updateVolumeIcon(effectiveVol);
        const slider = this.$('.pp-volume-slider');
        if (slider) slider.value = newVol;
        this.showOSD(this._muted ? 'Muted' : `Volume: ${Math.round(newVol)}%`);
        this._showVolumeOSD(effectiveVol);
    }

    _toggleMute() {
        this._muted = !this._muted;
        const vol = this._muted ? 0 : this._volume;
        this.onVolumeChange?.(vol);
        if (this.video) this.video.muted = this._muted;
        this.updateVolumeIcon(vol);
        this.showOSD(this._muted ? 'Muted' : 'Unmuted');
        this._showVolumeOSD(vol);
    }

    _frameStep(dir) {
        if (this.onFrameStep) {
            this.onFrameStep(dir);
        }
        if (this.video && this._fps) {
            if (!this.video.paused) this.video.pause();
            this.video.currentTime += dir / this._fps;
        }
        this.showOSD(dir > 0 ? 'Frame forward' : 'Frame back');
    }

    _changeSpeed(delta) {
        this._playbackSpeed = Math.max(0.1, Math.min(5.0, parseFloat((this._playbackSpeed + delta).toFixed(2))));
        if (this.onSpeedChange) {
            this.onSpeedChange(this._playbackSpeed);
        } else if (this.video) {
            this.video.playbackRate = this._playbackSpeed;
        }
        this.showOSD(`Speed: ${this._playbackSpeed.toFixed(2)}×`);
    }

    _toggleKeybindsOverlay() {
        this._keybindOverlayVisible = !this._keybindOverlayVisible;
        const overlay = this.$('.pp-keybinds-overlay');
        if (overlay) overlay.style.display = this._keybindOverlayVisible ? 'flex' : 'none';
    }

    // ── CSS / mpv filters ────────────────────────────────────────────────────

    _cycleCssFilter(dir) {
        this._cssFilterIndex = (this._cssFilterIndex + dir + _CSS_FILTERS.length) % _CSS_FILTERS.length;
        const preset = _CSS_FILTERS[this._cssFilterIndex];
        if (this.video) this.video.style.filter = preset.filter;
        this.onCssFilterChange?.(preset.filter, preset.name);
        this.showOSD(`Filter: ${preset.name}`);
    }

    _cycleMpvPreset(dir) {
        this._mpvPresetIndex = (this._mpvPresetIndex + dir + _MPV_PRESETS.length) % _MPV_PRESETS.length;
        const preset = _MPV_PRESETS[this._mpvPresetIndex];
        this.onMpvFilterChange?.(preset.vf, preset.name);
        this.showOSD(`mpv: ${preset.name}`);
    }

    // ── Markers ──────────────────────────────────────────────────────────────

    _doAddMarker() {
        const time = this.video ? this.video.currentTime : this._currentTime;
        const n = ++this._markerCounter;
        this._markers.push({ id: n, time, color: '', name: `Marker ${n}` });
        this._markers.sort((a, b) => a.time - b.time);
        this._renderMarkers();
        this.showOSD(`Marker ${n} added`);
        this.onMarkersUpdate?.(this._markers.map(m => [m.time, m.color ?? '', m.name ?? '']));
    }

    _removeNearestMarker() {
        if (!this._markers.length) { this.showOSD('No markers'); return; }
        const active = this._getActiveMarker();
        if (!active) { this.showOSD('Not on a marker'); return; }
        this._markers = this._markers.filter(m => m.id !== active.id);
        this._renderMarkers();
        this.showOSD(`${active.name} removed`);
        this.onMarkersUpdate?.(this._markers.map(m => [m.time, m.color ?? '', m.name ?? '']));
    }

    _renderMarkers() {
        const layer = this.$('.pp-markers-layer');
        if (!layer) return;
        layer.querySelectorAll('.pp-marker').forEach(el => el.remove());
        const dur = this.video ? this.video.duration : this._duration;
        if (!dur) return;
        for (const m of this._markers) {
            const el = document.createElement('div');
            el.className = 'pp-marker';
            el.style.left = (m.time / dur * 100) + '%';
            const label = document.createElement('span');
            label.className = 'pp-marker-label';
            label.textContent = m.name;
            el.appendChild(label);
            layer.appendChild(el);
        }
    }

    _cycleMarker(dir) {
        if (!this._markers.length) return;
        const vt = this.video ? this.video.currentTime : this._currentTime;
        const dur = this.video ? this.video.duration : this._duration;
        const pb = this.$('#progress-bar-default .progress-bar');
        if (!dur || !pb) return;

        const active = this._getActiveMarker();
        const refTime = active ? active.time : vt;

        if (dir > 0) {
            const target = this._markers.find(m => m.time > refTime);
            if (!target) {
                this.setPlaybackTime(0, pb);
                this.showOSD('Back to start');
                this._showSeekOSD();
                return;
            }
            this.setPlaybackTime(target.time / dur, pb);
            this.showOSD(target.name);
        } else {
            if (vt < 0.5) {
                const last = this._markers[this._markers.length - 1];
                this.setPlaybackTime(last.time / dur, pb);
                this.showOSD(last.name);
                this._showSeekOSD();
                return;
            }
            const target = [...this._markers].reverse().find(m => m.time < refTime);
            if (!target) {
                this.setPlaybackTime(0, pb);
                this.showOSD('Back to start');
                this._showSeekOSD();
                return;
            }
            this.setPlaybackTime(target.time / dur, pb);
            this.showOSD(target.name);
        }
        this._showSeekOSD();
    }

    _getActiveMarker() {
        const vt = this.video ? this.video.currentTime : this._currentTime;
        return this._markers.find(m => vt >= m.time && vt < m.time + 0.5) ?? null;
    }

    _updateMarkerActiveStates() {
        const vt = this.video ? this.video.currentTime : this._currentTime;
        const markerEls = this.$$('.pp-marker');
        this._markers.forEach((m, i) => {
            markerEls[i]?.classList.toggle('pp-marker--active', vt >= m.time && vt < m.time + 0.5);
        });
    }

    _toggleMarkersVisibility() {
        this._markersVisible = !this._markersVisible;
        const layer = this.$('.pp-markers-layer');
        if (layer) layer.style.display = this._markersVisible ? '' : 'none';
        this.showOSD(this._markersVisible ? 'Markers visible' : 'Markers hidden');
    }

    _addCKeyListeners() {
        let holdTimer = null;
        let holdFired = false;
        let dtPending = false;
        let dtTimer = null;

        const isBlocked = () => {
            if (this._renamingMarker) return true;
            const tag = document.activeElement?.tagName;
            return tag === 'INPUT' || tag === 'TEXTAREA' || !!document.activeElement?.isContentEditable;
        };

        const onKeydown = (e) => {
            if (e.code !== 'KeyC' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
            if (e.repeat || isBlocked()) return;
            e.preventDefault();
            if (holdTimer !== null) return;
            holdFired = false;
            holdTimer = setTimeout(() => {
                holdFired = true;
                holdTimer = null;
                if (dtTimer) { clearTimeout(dtTimer); dtTimer = null; dtPending = false; }
                this._renameActiveMarker();
            }, 400);
        };

        const onKeyup = (e) => {
            if (e.code !== 'KeyC' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
            if (holdTimer === null && !holdFired) return;
            if (holdTimer !== null) { clearTimeout(holdTimer); holdTimer = null; }
            if (holdFired) {
                holdFired = false;
                // Focus only now (key is physically up) so repeat 'c' events don't flood the input
                if (this._pendingRenameInput) {
                    this._pendingRenameInput.focus();
                    this._pendingRenameInput.select();
                    this._pendingRenameInput = null;
                }
                return;
            }

            // tap (released before 400ms)
            if (dtPending) {
                clearTimeout(dtTimer);
                dtTimer = null;
                dtPending = false;
                this._removeNearestMarker();
            } else {
                const active = this._getActiveMarker();
                if (active) {
                    this.showOSD('Press C again to delete marker');
                    dtPending = true;
                    dtTimer = setTimeout(() => { dtPending = false; }, 600);
                } else {
                    this._doAddMarker();
                }
            }
        };

        document.addEventListener('keydown', onKeydown);
        document.addEventListener('keyup', onKeyup);

        this._cKeyCleanup = () => {
            document.removeEventListener('keydown', onKeydown);
            document.removeEventListener('keyup', onKeyup);
            if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
            if (dtTimer) { clearTimeout(dtTimer); dtTimer = null; }
        };
    }

    _renameActiveMarker() {
        const active = this._getActiveMarker();
        if (!active) return;
        const markerEls = this.$$('.pp-marker');
        const idx = this._markers.findIndex(m => m.id === active.id);
        const markerEl = markerEls[idx];
        if (!markerEl) return;
        const labelEl = markerEl.querySelector('.pp-marker-label');
        if (!labelEl) return;

        labelEl.style.visibility = 'hidden';
        this._renamingMarker = true;

        const input = document.createElement('input');
        input.className = 'pp-marker-rename-input';
        input.type = 'text';
        input.value = active.name;
        markerEl.appendChild(input);

        let done = false;
        const finish = (save) => {
            if (done) return;
            done = true;
            if (save) {
                active.name = input.value.trim() || active.name;
                this._renderMarkers();
                this.onMarkersUpdate?.(this._markers.map(m => [m.time, m.color ?? '', m.name ?? '']));
            }
            this._renamingMarker = false;
            this._pendingRenameInput = null;
            labelEl.style.visibility = '';
            input.remove();
        };

        input.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key === 'Enter') { e.preventDefault(); finish(true); }
            else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); finish(false); }
        });
        input.addEventListener('blur', () => finish(false));

        // Don't focus yet — _addCKeyListeners focuses on KeyC keyup so the held key
        // doesn't flood the input with 'c' characters before the user releases.
        this._pendingRenameInput = input;
    }

    // ── Playheads ────────────────────────────────────────────────────────────

    _spawnPlayhead() {
        if (this._playheads.length >= 10) { this.showOSD('Max 9 playheads'); return; } // 1 roaming + 9 static
        const time = this.video ? this.video.currentTime : this._currentTime;
        this._playheads.push({ id: ++this._playheadCounter, time });
        this._activePlayheadIndex = this._playheads.length - 1;
        this._renderPlayheads();
        this.showOSD(`+Playhead (${this._playheads.length - 1})`);
    }

    _deleteCurrentPlayhead() {
        const idx = this._activePlayheadIndex;
        if (idx === 0 || this._playheads.length <= 1) { this.showOSD('No playhead to delete'); return; }
        this._playheads.splice(idx, 1);
        // Move to last static playhead (or roaming if none left)
        this._activePlayheadIndex = Math.max(0, this._playheads.length - 1);
        const ph = this._playheads[this._activePlayheadIndex];
        const dur = this.video ? this.video.duration : this._duration;
        if (dur > 0 && this._activePlayheadIndex > 0) {
            const pb = this.$('#progress-bar-default .progress-bar');
            this.setPlaybackTime(ph.time / dur, pb);
            this._showSeekOSD();
        }
        this._renderPlayheads();
        this.showOSD('Playhead removed');
    }

    _cyclePlayhead(dir) {
        const count = this._playheads.length - 1; // static playheads only (skip roaming at 0)
        if (count === 0) { this.showOSD('No playheads set — press C'); return; }
        const current = Math.max(1, this._activePlayheadIndex);
        this._activePlayheadIndex = ((current - 1 + dir + count) % count) + 1;
        const ph = this._playheads[this._activePlayheadIndex];
        const dur = this.video ? this.video.duration : this._duration;
        if (!dur) return;
        const pb = this.$('#progress-bar-default .progress-bar');
        this.setPlaybackTime(ph.time / dur, pb);
        this._showSeekOSD();
    }

    _renderPlayheads() {
        const layer = this.$('.pp-markers-layer');
        if (!layer) return;
        layer.querySelectorAll('.pp-playhead').forEach(el => el.remove());
        const dur = this.video ? this.video.duration : this._duration;
        if (!dur) return;
        for (let i = 0; i < this._playheads.length; i++) {
            const el = document.createElement('div');
            el.className = 'pp-playhead';
            if (i === 0) el.dataset.roaming = '';
            el.style.left = (this._playheads[i].time / dur * 100) + '%';
            layer.appendChild(el);
        }
    }

    // ── Thumbnail size ───────────────────────────────────────────────────────

    _adjustThumbSize(delta) {
        const next = Math.round((this._thumbSizeMultiplier + delta) * 10) / 10;
        this.setThumbnailSize(next);
        this.showOSD(`Thumb: ${Math.round(this._thumbSizeMultiplier * 100)}%`);
    }

    _updateThumbSize() {
        const cont = this.$('#seek-thumbs-container');
        if (!cont) return;
        const newH = Math.round(200 * this._thumbSizeMultiplier);
        cont.style.height = newH + 'px';
        if (this.seekThumbsSprites && this.seekThumbsSpritesheetSize) {
            const holder = cont.querySelector('.seek-thumbnail');
            const thumbW = Math.round(this.seekThumbsSprites[0].w / this.seekThumbsSprites[0].h * newH);
            if (holder) holder.style.width = thumbW + 'px';
            const scaleFactor = newH / this.seekThumbsSprites[0].h;
            const bgSize = `${this.seekThumbsSpritesheetSize.w * scaleFactor}px ${this.seekThumbsSpritesheetSize.h * scaleFactor}px`;
            if (holder) holder.style.backgroundSize = bgSize;
            // keep cache in sync
            this._seekThumbContWidth = thumbW + 2;
            this._seekThumbScaleFactor = scaleFactor;
        }
    }

    // ====================================================================================================
    // OSD
    // ====================================================================================================

    showOSD(text) {
        if (!this.shadow) return;
        const el = this.$('.pp-osd-message');
        if (!el) return;
        el.textContent = text;
        el.style.opacity = '1';
        clearTimeout(this._osdTimer);
        this._osdTimer = setTimeout(() => { el.style.opacity = '0'; }, 1800);
    }

    _showSeekOSD() {
        if (!this.shadow || this._controlsVisible) return;
        const osd = this.$('.pp-seek-osd');
        const fill = this.$('.pp-seek-osd-fill');
        if (!osd || !fill) return;
        const dur = this.video ? this.video.duration : this._duration;
        const cur = this.video ? this.video.currentTime : this._currentTime;
        if (dur > 0) fill.style.width = (cur / dur * 100) + '%';
        osd.style.opacity = '1';
        clearTimeout(this._seekOsdTimer);
        this._seekOsdTimer = setTimeout(() => { osd.style.opacity = '0'; }, 1500);
    }

    _showVolumeOSD(vol) {
        if (!this.shadow || this._controlsVisible) return;
        const osd = this.$('.pp-volume-osd');
        const fill = this.$('.pp-volume-osd-fill');
        const label = this.$('.pp-volume-osd-label');
        if (!osd || !fill) return;
        fill.style.height = vol + '%';
        if (label) label.textContent = Math.round(vol) + '%';
        osd.style.opacity = '1';
        clearTimeout(this._volumeOsdTimer);
        this._volumeOsdTimer = setTimeout(() => { osd.style.opacity = '0'; }, 1500);
    }

    // ====================================================================================================
    // Seek Thumbs
    // ====================================================================================================

    _updateSeekThumbnail(mouse_x, video_perc) {
        if (!this.seekThumbsContainer) {
            if (!this._seekThumbsLoading) return;
            const overlay = this.$('.pp-seek-loading-overlay');
            if (!overlay) return;
            overlay.style.display = 'flex';
            const w = parseInt(getComputedStyle(overlay).width) || 160;
            overlay.style.left = Math.max(8, Math.min(mouse_x - w / 2, document.documentElement.clientWidth - w - 8)) + 'px';
            return;
        }
        const cont = this.seekThumbsContainer;
        cont.style.display = '';
        const cont_wid = this._seekThumbContWidth;
        const padding = 8;
        let x_translate = Math.max(padding, Math.min(mouse_x - cont_wid / 2, document.documentElement.clientWidth - cont_wid - padding));
        cont.style.left = x_translate + 'px';
        const scaleFactor = this._seekThumbScaleFactor;
        const thumbIndex = Math.floor((video_perc / 100) * this.seekThumbsSprites.length);
        const sprite = this.seekThumbsSprites[Math.min(thumbIndex, this.seekThumbsSprites.length - 1)];
        this._seekThumbHolder.style.backgroundPosition = `-${sprite.x * scaleFactor}px -${sprite.y * scaleFactor}px`;
        const duration = this.video ? this.video.duration : this._duration;
        if (this._seekThumbTimeEl) this._seekThumbTimeEl.textContent = this._formatTime((duration * video_perc) / 100);
    }

    _hideSeekThumbnail() {
        const cont = this.seekThumbsContainer ?? this.$('#seek-thumbs-container');
        if (cont) cont.style.display = 'none';
        const overlay = this.$('.pp-seek-loading-overlay');
        if (overlay) overlay.style.display = 'none';
    }

    setViewedSegments(segments) {
        this._viewedSegments = segments ?? [];
        this._renderViewedSegments();
    }

    _renderViewedSegments() {
        const layer = this.$('.pp-viewed-segments-layer');
        if (!layer) return;
        layer.innerHTML = '';
        if (!this._showViewedSegments) return;
        const dur = this.video ? this.video.duration : this._duration;
        if (!dur) return;
        for (const seg of this._viewedSegments) {
            const left = (seg.time_start / dur) * 100;
            const width = (seg.duration_sec / dur) * 100;
            if (width <= 0) continue;
            const el = document.createElement('div');
            el.className = 'pp-viewed-segment';
            el.style.left = `${Math.max(0, left)}%`;
            el.style.width = `${Math.min(width, 100 - Math.max(0, left))}%`;
            layer.appendChild(el);
        }
    }

    setSeekThumbsLoading(loading) {
        this._seekThumbsLoading = loading;
        if (!loading) {
            const overlay = this.$('.pp-seek-loading-overlay');
            if (overlay) overlay.style.display = 'none';
        }
    }

    setSeekThumbs(vttContent, spritesheetUrl) {
        const sprites = this._parseVTT(vttContent);
        if (!sprites.length) return;
        this.seekThumbsSprites = null;
        this.seekThumbsContainer = null;
        this.seekThumbsSpritesheetSize = null;
        this._seekThumbHolder = null;
        this._seekThumbTimeEl = null;
        this._seekThumbContWidth = 0;
        this._seekThumbScaleFactor = 0;
        const img = new Image();
        img.onload = () => {
            const cont = this.shadow?.querySelector('#seek-thumbs-container');
            if (!cont) return;
            const overlay = this.shadow?.querySelector('.pp-seek-loading-overlay');
            if (overlay) overlay.style.display = 'none';
            const holder = cont.querySelector('.seek-thumbnail');
            this.seekThumbsSpritesheetSize = { w: img.naturalWidth, h: img.naturalHeight };
            const thumbH = Math.round(200 * this._thumbSizeMultiplier);
            const thumbW = Math.round(sprites[0].w / sprites[0].h * thumbH);
            const scaleFactor = thumbH / sprites[0].h;
            const bgSize = `${this.seekThumbsSpritesheetSize.w * scaleFactor}px ${this.seekThumbsSpritesheetSize.h * scaleFactor}px`;
            holder.style.backgroundImage = `url("${spritesheetUrl}")`;
            holder.style.backgroundRepeat = 'no-repeat';
            holder.style.backgroundSize = bgSize;
            holder.style.width = thumbW + 'px';
            cont.style.visibility = 'visible';
            cont.style.display = 'none';
            // cache for layout-read-free updates on every mousemove
            this._seekThumbHolder = holder;
            this._seekThumbTimeEl = cont.querySelector('.time');
            this._seekThumbContWidth = thumbW + 2; // +2 for 1px border each side
            this._seekThumbScaleFactor = scaleFactor;
            this.seekThumbsSprites = sprites;
            this.seekThumbsContainer = cont;
            this._seekThumbsLoading = false;
        };
        img.src = spritesheetUrl;
    }

    _parseVTT(vttText) {
        const sprites = [];
        for (const line of vttText.split('\n')) {
            if (line.includes('xywh=')) {
                const coords = line.split('xywh=')[1].split(',');
                if (coords.length === 4) {
                    sprites.push({ x: parseInt(coords[0]), y: parseInt(coords[1]), w: parseInt(coords[2]), h: parseInt(coords[3]) });
                }
            }
        }
        return sprites;
    }

    // ====================================================================================================
    // Public API
    // ====================================================================================================

    setState({ currentTime, duration, paused, volume, speed, muted } = {}) {
        if (currentTime !== undefined) { this._currentTime = currentTime; this._rafLastTs = performance.now(); }
        if (duration !== undefined) this._duration = duration;
        if (paused !== undefined) {
            this._paused = paused;
            if (!paused) this._ensureRaf(); else this._stopRaf();
            if (this.shadow) {
                if (paused && !this._controlsVisible) {
                    // External pause while controls hidden — show them
                    clearTimeout(this._hideTimer);
                    this._showControls();
                } else if (!paused) {
                    // Playback started — begin auto-hide timer even if cursor is outside window
                    this._resetHideTimer();
                }
            }
        }
        if (volume !== undefined) this._volume = volume;
        if (muted !== undefined) this._muted = muted;
        if (speed !== undefined) this._playbackSpeed = speed;

        if (!this.shadow) return;

        if (currentTime !== undefined || duration !== undefined) this._updateProgressDisplay();

        const durationEl = this.$('.time-duration-container .duration');
        if (durationEl) durationEl.textContent = this._formatTime(this._duration);

        if (paused !== undefined) this.updatePlayBtn();

        if (volume !== undefined) {
            const slider = this.$('.pp-volume-slider');
            if (slider) slider.value = volume;
            this.updateVolumeIcon(this._muted ? 0 : volume);
        }
    }

    setTitle(title) {
        this._filenameText = title;
        const el = this.$('.pp-filename');
        if (el) el.textContent = title;
    }

    setClickToTogglePlayback(enabled) {
        this._clickToTogglePlayback = enabled;
    }

    setThumbnailSize(mult) {
        this._thumbSizeMultiplier = Math.max(0.4, Math.min(3.0, mult));
        this._updateThumbSize();
        this.onThumbnailSizeChange?.(this._thumbSizeMultiplier);
        this._saveSettings();
    }

    getThumbnailSize() { return this._thumbSizeMultiplier; }

    setKeybindsEnabled(enabled) {
        if (enabled && !this._keybindEngine) {
            this.addKeybinds();
        } else if (!enabled && this._keybindEngine) {
            this._keybindEngine.destroy();
            this._keybindEngine = null;
        }
    }

    _stopRaf() {
        if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = null; }
    }

    _ensureRaf() {
        if (this._rafId || this._paused || this._destroyed || !this.shadow) return;
        this._rafLastTs = performance.now();
        const tick = (ts) => {
            this._rafId = null;
            if (this._paused || this._destroyed) return;
            const delta = Math.min((ts - this._rafLastTs) / 1000, 0.5);
            this._rafLastTs = ts;
            if (this._duration > 0) this._currentTime = Math.min(this._currentTime + delta, this._duration);
            this._updateProgressDisplay();
            this._rafId = requestAnimationFrame(tick);
        };
        this._rafId = requestAnimationFrame(tick);
    }

    _updateProgressDisplay() {
        if (!this.shadow) return;
        if (this._duration > 0) {
            const perc = (this._currentTime / this._duration) * 100;
            const progressBar = this.$('#progress-bar-default .progress-bar');
            if (progressBar) progressBar.style.width = perc + '%';
            this._updateBottomBarFill(perc);
            // Update roaming playhead (index 0) live
            this._playheads[0].time = this._currentTime;
            const roaming = this.$('.pp-playhead[data-roaming]');
            if (roaming) roaming.style.left = perc + '%';
            // Full re-render only when duration changes
            if (this._duration !== this._lastRenderedDuration) {
                this._lastRenderedDuration = this._duration;
                this._renderMarkers();
                this._renderPlayheads();
            }
        }
        const currentEl = this.$('.time-duration-container .current');
        if (currentEl) currentEl.textContent = this._formatTime(this._currentTime);
    }

    // ====================================================================================================
    // Helpers
    // ====================================================================================================

    $(sel) { return this.shadow.querySelector(sel); }
    $$(sel) { return Array.from(this.shadow.querySelectorAll(sel)); }
    log(msg) { if (!this.quiet) console.log(msg); }

    _saveResumePosition() {
        if (!this._resumeKey || !this.video) return;
        const t = this.video.currentTime;
        const dur = this.video.duration;
        if (t > 3 && (!isFinite(dur) || t < dur - 5)) {
            localStorage.setItem(`pp_resume_${this._resumeKey}`, String(t));
        } else if (isFinite(dur) && t >= dur - 5) {
            localStorage.removeItem(`pp_resume_${this._resumeKey}`);
        }
    }

    setPlaybackTime(perc, progress_bar) {
        if (this.video) {
            this.video.currentTime = this.video.duration * perc;
        } else {
            this._currentTime = perc * this._duration;
            this._rafLastTs = performance.now();
            this.onSeek?.(perc);
        }
        if (progress_bar) progress_bar.style.width = `${perc * 100}%`;
        this._updateBottomBarFill(perc * 100);
    }

    togglePlayback() {
        console.debug(`[PP:togglePlayback] @ ${Date.now()} _paused=${this._paused}`);
        if (this.video) {
            this.video.paused ? this.playVideo() : this.pauseVideo();
        } else {
            if (this._paused) {
                this.onPlay?.();
                this.flashPPIndicator('.play-icon');
                this._resetHideTimer();
            } else {
                this.onPause?.();
                this.flashPPIndicator('.pause-icon');
                clearTimeout(this._hideTimer);
                this._showControls();
            }
            this._paused = !this._paused;
            this.updatePlayBtn();
        }
    }

    pauseVideo() { this.video.pause(); this.flashPPIndicator('.pause-icon'); this.updatePlayBtn(); this._showControls(); }
    playVideo()  { this.video.play();  this.flashPPIndicator('.play-icon');  this.updatePlayBtn(); }

    updatePlayBtn() {
        const btn = this.$('.pp-play-btn');
        if (!btn) return;
        const paused = this.video ? this.video.paused : this._paused;
        btn.textContent = paused ? '▶' : '⏸';
    }

    updateVolumeIcon(vol) {
        const icon = this.$('.pp-volume-icon');
        if (!icon) return;
        if (vol === 0) icon.textContent = '🔇';
        else if (vol < 50) icon.textContent = '🔉';
        else icon.textContent = '🔊';
    }

    flashPPIndicator(selector) {
        ['.play-icon', '.pause-icon'].forEach(sel => {
            const el = this.$(sel);
            if (!el) return;
            el.classList.remove('shown');
            if (el._hideTimer) { clearTimeout(el._hideTimer); el._hideTimer = null; }
            el.style.display = 'none';
        });
        const flash_icon = this.$(selector);
        if (!flash_icon) return;
        flash_icon.style.display = 'block';
        void flash_icon.offsetWidth;
        flash_icon.classList.add('shown');
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                flash_icon.classList.remove('shown');
                flash_icon._hideTimer = setTimeout(() => { flash_icon.style.display = 'none'; }, 500);
            });
        });
    }

    toggleFullscreen() {
        if (this.onFullscreen) { this.onFullscreen(); return; }
        const container = this.video ? this.video.parentElement : this.root_element;
        if (!document.fullscreenElement) container.requestFullscreen().catch(console.error);
        else document.exitFullscreen();
    }

    // ====================================================================================================
    // Markers — public API
    // ====================================================================================================

    // Accepts [video_time, color, tag][] from VideoInteractions.markers.
    setMarkers(markers) {
        this._markers = (markers ?? []).map((m, i) => ({
            id: ++this._markerCounter,
            time: m[0],
            color: m[1] ?? '',
            name: m[2] || `Marker ${i + 1}`,
        }));
        this._markers.sort((a, b) => a.time - b.time);
        this._renderMarkers();
    }

    // Accepts [video_time, datetime][] from VideoInteractions.dated_markers.
    setDatedMarkers(datedMarkers) {
        this._datedMarkers = (datedMarkers ?? []).map(m => ({
            id: ++this._dmCounter,
            time: m[0],
            datetime: m[1],
        }));
        this._renderDatedMarkers();
        if (this._dmMenuOpen) this._updateDmMenu();
    }

    // ====================================================================================================
    // Dated Markers — private
    // ====================================================================================================

    _addDatedMarker() {
        const time = this.video ? this.video.currentTime : this._currentTime;
        const datetime = new Date().toISOString().slice(0, 19).replace('T', ' ');
        this._datedMarkers.push({ id: ++this._dmCounter, time, datetime });
        this._datedMarkers.sort((a, b) => a.time - b.time);
        this._renderDatedMarkers();
        if (this._dmMenuOpen) this._updateDmMenu();
        this.showOSD('Dated marker added');
        this.onDatedMarkersUpdate?.(this._datedMarkers.map(m => [m.time, m.datetime]));
    }

    _removeDatedMarker(id) {
        this._datedMarkers = this._datedMarkers.filter(m => m.id !== id);
        this._renderDatedMarkers();
        this._updateDmMenu();
        this.onDatedMarkersUpdate?.(this._datedMarkers.map(m => [m.time, m.datetime]));
    }

    _editDatedMarkerDatetime(id, newDatetime) {
        const m = this._datedMarkers.find(m => m.id === id);
        if (!m) return;
        m.datetime = newDatetime;
        this.onDatedMarkersUpdate?.(this._datedMarkers.map(m => [m.time, m.datetime]));
    }

    _renderDatedMarkers() {
        const layer = this.$('.pp-markers-layer');
        if (!layer) return;
        layer.querySelectorAll('.pp-dated-marker').forEach(el => el.remove());
        const dur = this.video ? this.video.duration : this._duration;
        if (!dur) return;
        for (const m of this._datedMarkers) {
            const el = document.createElement('div');
            el.className = 'pp-dated-marker';
            el.style.left = (m.time / dur * 100) + '%';
            el.title = m.datetime;
            layer.appendChild(el);
        }
    }

    _toggleDmMenu() { this._dmMenuOpen ? this._closeDmMenu() : this._openDmMenu(); }

    _openDmMenu() {
        const menu = this.$('.pp-dm-menu');
        if (!menu) return;
        this._dmMenuOpen = true;
        this._updateDmMenu();
        menu.style.display = '';
        this.$('.pp-dm-btn')?.classList.add('active');
    }

    _closeDmMenu() {
        const menu = this.$('.pp-dm-menu');
        if (!menu) return;
        this._dmMenuOpen = false;
        menu.style.display = 'none';
        this.$('.pp-dm-btn')?.classList.remove('active');
    }

    _updateDmMenu() {
        const menu = this.$('.pp-dm-menu');
        if (!menu) return;

        const addBtn = `<button class="pp-dm-add">+ Add at current position</button>`;
        const sep = this._datedMarkers.length ? `<div class="pp-dm-separator"></div>` : '';

        const rows = this._datedMarkers.map(m => `
            <div class="pp-dm-item" data-id="${m.id}">
                <input class="pp-dm-dt-input" type="text" value="${m.datetime}" title="Edit datetime (YYYY-MM-DD HH:MM:SS)">
                <span class="pp-dm-time">${this._formatTime(m.time)}</span>
                <button class="pp-dm-del" data-id="${m.id}" title="Remove">×</button>
            </div>
        `).join('');

        const empty = this._datedMarkers.length === 0
            ? `<div class="pp-dm-empty">No dated markers</div>` : '';

        menu.innerHTML = addBtn + sep + rows + empty;

        menu.querySelector('.pp-dm-add')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this._addDatedMarker();
        });

        menu.querySelectorAll('.pp-dm-del').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this._removeDatedMarker(Number(btn.dataset.id));
            });
        });

        menu.querySelectorAll('.pp-dm-dt-input').forEach(input => {
            input.addEventListener('click', (e) => e.stopPropagation());
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { input.blur(); }
                e.stopPropagation();
            });
            input.addEventListener('blur', () => {
                const id = Number(input.closest('.pp-dm-item').dataset.id);
                this._editDatedMarkerDatetime(id, input.value.trim());
            });
        });
    }

    _addDmEventListeners() {
        const btn = this.$('.pp-dm-btn');
        if (!btn) return;
        btn.addEventListener('click', (e) => { e.stopPropagation(); this._toggleDmMenu(); });
        const player = this.$('.PassionPlayer');
        if (player) {
            player.addEventListener('click', (e) => {
                if (!e.target.closest('.pp-dm-control')) this._closeDmMenu();
            });
        }
    }

    // ====================================================================================================
    // Subtitles
    // ====================================================================================================

    setSubtitleState(text, tracks, activeSid) {
        this._subtitleText = text ?? '';
        this._subtitleTracks = tracks ?? [];
        this._activeSid = activeSid ?? 0;
        const textEl = this.$('.pp-subtitle-text');
        if (textEl) { textEl.innerHTML = this._subtitleText; textEl.style.display = this._subtitleText ? '' : 'none'; }
        this._updateSubtitleBtn();
        if (this._subtitleMenuOpen) this._updateSubtitleMenu();
    }

    _addSubtitleEventListeners() {
        const btn = this.$('.pp-subtitle-btn');
        if (!btn) return;
        btn.addEventListener('click', (e) => { e.stopPropagation(); this._toggleSubtitleMenu(); });
        const player = this.$('.PassionPlayer');
        if (player) {
            player.addEventListener('click', (e) => {
                if (!e.target.closest('.pp-subtitle-control')) this._closeSubtitleMenu();
            });
        }
    }

    _toggleSubtitleMenu() { this._subtitleMenuOpen ? this._closeSubtitleMenu() : this._openSubtitleMenu(); }

    _openSubtitleMenu() {
        const menu = this.$('.pp-subtitle-menu');
        if (!menu) return;
        this._subtitleMenuOpen = true;
        this._updateSubtitleMenu();
        menu.style.display = '';
    }

    _closeSubtitleMenu() {
        const menu = this.$('.pp-subtitle-menu');
        if (!menu) return;
        this._subtitleMenuOpen = false;
        menu.style.display = 'none';
    }

    _addSettingsEventListeners() {
        const btn  = this.$('.pp-settings-btn');
        const menu = this.$('.pp-settings-menu');
        const item = this.$('[data-setting="fsBarBottom"]');
        if (!btn || !menu || !item) return;

        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._settingsMenuOpen = !this._settingsMenuOpen;
            menu.style.display = this._settingsMenuOpen ? '' : 'none';
            btn.blur();
        });

        item.addEventListener('click', (e) => {
            e.stopPropagation();
            this._fsBarBottom = !this._fsBarBottom;
            item.querySelector('.pp-settings-value').textContent = this._fsBarBottom ? 'Bottom' : 'Top';
            this._saveSettings();
            this._applyFsBarClass();
            this._closeSettingsMenu();
            e.currentTarget.blur();
        });

        const colorInput = this.$('.pp-color-input');
        if (colorInput) {
            colorInput.value = this._progressBarColor;
            colorInput.addEventListener('input', (e) => {
                e.stopPropagation();
                this._progressBarColor = e.target.value;
                this._applyProgressBarColor();
                this._saveSettings();
            });
            colorInput.addEventListener('click', (e) => e.stopPropagation());
            colorInput.addEventListener('mousedown', (e) => e.stopPropagation());
        }

        const viewedSegItem = this.$('[data-setting="showViewedSegments"]');
        if (viewedSegItem) {
            viewedSegItem.addEventListener('click', (e) => {
                e.stopPropagation();
                this._showViewedSegments = !this._showViewedSegments;
                viewedSegItem.querySelector('.pp-settings-value').textContent = this._showViewedSegments ? 'On' : 'Off';
                this._saveSettings();
                this._renderViewedSegments();
                this._closeSettingsMenu();
                e.currentTarget.blur();
            });
        }

        const player = this.$('.PassionPlayer');
        if (player) {
            player.addEventListener('click', (e) => {
                if (!e.target.closest('.pp-settings-control')) this._closeSettingsMenu();
            });
        }
    }

    _applyProgressBarColor() {
        const pb = this.$('#progress-bar-default .progress-bar');
        const bb = this.$('.pp-bottom-bar-fill');
        if (pb) pb.style.background = this._progressBarColor;
        if (bb) bb.style.background = this._progressBarColor;
    }

    _updateBottomBarFill(perc) {
        const fill = this.$('.pp-bottom-bar-fill');
        if (fill) fill.style.width = perc + '%';
    }

    _closeSettingsMenu() {
        const menu = this.$('.pp-settings-menu');
        if (!menu) return;
        this._settingsMenuOpen = false;
        menu.style.display = 'none';
    }

    _applyFsBarClass() {
        const p = this.$('.PassionPlayer');
        if (!p) return;
        p.classList.toggle('pp-fs-bar-bottom', this._fsActive && this._fsBarBottom);
    }

    _saveSettings() {
        const current = JSON.parse(localStorage.getItem('pp_settings') ?? '{}');
        current.fsBarBottom = this._fsBarBottom;
        current.thumbnailSize = this._thumbSizeMultiplier;
        current.progressBarColor = this._progressBarColor;
        current.showViewedSegments = this._showViewedSegments;
        localStorage.setItem('pp_settings', JSON.stringify(current));
    }

    _updateSubtitleMenu() {
        const menu = this.$('.pp-subtitle-menu');
        if (!menu) return;
        const subTracks = this._subtitleTracks.filter(t => t.type === 'sub');
        const offActive = this._activeSid === 0;
        let html = `<div class="pp-subtitle-menu-item" data-sid="0"><span class="check">${offActive ? '✓' : ''}</span>Off</div>`;
        for (const track of subTracks) {
            const isActive = track.id === this._activeSid;
            const label = track.title || track.lang || `Track ${track.id}${track.codec ? ' (' + track.codec + ')' : ''}`;
            const extSuffix = track.external && track.externalFilename ? ` [${this._basename(track.externalFilename)}]` : '';
            html += `<div class="pp-subtitle-menu-item" data-sid="${track.id}"><span class="check">${isActive ? '✓' : ''}</span>${label}${extSuffix}</div>`;
        }
        html += `<div class="pp-subtitle-menu-separator"></div>`;
        html += `<div class="pp-subtitle-menu-item pp-subtitle-add" data-action="add"><span class="check"></span>Add subtitle file...</div>`;
        menu.innerHTML = html;
        menu.querySelectorAll('.pp-subtitle-menu-item').forEach(item => {
            item.addEventListener('click', (e) => {
                e.stopPropagation();
                if (item.dataset.action === 'add') {
                    this._closeSubtitleMenu();
                    this.onAddSubtitleFile?.();
                } else {
                    const sid = parseInt(item.dataset.sid, 10);
                    this._activeSid = sid;
                    this._closeSubtitleMenu();
                    this._updateSubtitleBtn();
                    this.onSubtitleChange?.(sid);
                }
            });
        });
    }

    _updateSubtitleBtn() {
        const btn = this.$('.pp-subtitle-btn');
        if (!btn) return;
        btn.classList.toggle('active', this._activeSid > 0);
    }

    _basename(path) {
        if (!path) return '';
        return path.split(/[\\/]/).pop();
    }

    _formatTime(seconds_float) {
        if (!seconds_float || isNaN(seconds_float)) return '00:00';
        const hours = Math.floor(seconds_float / 3600);
        const minutes = Math.floor((seconds_float - hours * 3600) / 60);
        const seconds = Math.floor(seconds_float - hours * 3600 - minutes * 60);
        const pad = (n) => n.toString().padStart(2, '0');
        let fmt = pad(minutes) + ':' + pad(seconds);
        if (hours > 0) fmt = pad(hours) + ':' + fmt;
        return fmt;
    }

    // ====================================================================================================
    // CSS
    // ====================================================================================================

    _getStyles() {
        return /* css */ `

.PassionPlayer {
    height: 100%;
    width: 100%;
    background: transparent;
    display: flex;
    justify-content: center;
    position: relative;
    font-family: Nunito, sans-serif;
    user-select: none;
}

button:focus {
    outline: none;
}

video {
    height: 100%;
    width: 100%;
    cursor: default;
    user-drag: none;
    -webkit-user-drag: none;
    user-select: none;
}

/* FILENAME BAR */

.pp-filename {
    position: absolute;
    top: 0;
    left: 0;
    max-width: calc(100% - 20px);
    padding: 5px 10px;
    background: rgba(0,0,0,0.75);
    color: #fff;
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
    z-index: 10;
    opacity: 0;
    transition: opacity 500ms ease;
    border-radius: 0 0 6px 0;
}

/* CONTROLS WRAPPER */

.pp-controls-wrapper {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    display: flex;
    flex-direction: column;
    pointer-events: none;
}

/* PROGRESS BAR */

.pp-progress-container {
    position: relative;
    height: 12px;
    order: 1;
    flex-shrink: 0;
    overflow: visible;
    margin-bottom: 6px;
}

#progress-bar-default {
    position: absolute;
    bottom: 0;
    left: 0;
    width: 100%;
    height: 12px;
    cursor: pointer;
    transition: opacity 500ms ease;
    pointer-events: auto;
}

#progress-bar-default:hover {
    background: rgba(255, 255, 255, 0.12);
}

.progress-bar-wrapper {
    position: absolute;
    bottom: 0;
    left: 0;
    width: 100%;
    height: 5px;
    background: rgba(0, 0, 0, 0.4);
}

.progress-bar {
    height: 100%;
    width: 0;
    background: #e8d5b0;
    opacity: 60%;
}

/* Progress bar fill opacity in bottom mode (bar below controls) */
.pp-fs-bar-bottom .progress-bar {
    opacity: 80%;
}

/* BOTTOM BAR (visible only when controls are hidden) */

.pp-bottom-bar {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    height: 2px;
    background: transparent;
    opacity: 0;
    transition: opacity 500ms ease;
    pointer-events: none;
    z-index: 5;
}
.pp-bottom-bar-fill {
    height: 100%;
    width: 0%;
    background: #e8d5b0;
}

/* CONTROLS BAR */

.controls-bar {
    order: 2;
    display: flex;
    align-items: center;
    justify-content: space-between;
    pointer-events: none;
    transition: opacity 500ms ease;
    margin: 0 8px 8px;
}

/* Fullscreen + bar-at-bottom: swap order, no gap above progress bar */
.PassionPlayer.pp-fs-bar-bottom .pp-progress-container { order: 2; margin-bottom: 0; }
/* pointer-events: auto makes the controls-bar opaque to hit-testing, so the expanded
   progress bar underneath can't be accidentally clicked through the controls area */
.PassionPlayer.pp-fs-bar-bottom .controls-bar { order: 1; margin: 8px 8px 6px; }

.controls-left {
    display: flex;
    align-items: center;
    gap: 6px;
    pointer-events: auto;
}

.controls-right {
    display: flex;
    align-items: center;
    gap: 6px;
    pointer-events: auto;
}

.time-duration-container {
    display: flex;
    align-items: center;
    gap: 4px;
    background: #000b;
    border: 1px solid #fff5;
    border-radius: 6px;
    padding: 0 8px;
    height: 36px;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}

/* PLAY/PAUSE INDICATOR */

.play-pause-indicator {
    width: fit-content;
    height: fit-content;
    position: absolute;
    top: calc(50% - 24px);
    left: calc(50% - 24px);
    pointer-events: none;
}
.play-pause-indicator svg path { fill: #fffd; }
.pp-icon {
    display: none;
    opacity: 0;
    width: 48px;
    height: 48px;
    padding: 1.4rem;
    background: #0005;
    border-radius: 50%;
    border: 1px solid #fff4;
    transform-origin: center;
    transform: scale(110%);
    transition: opacity 500ms ease-out, transform 500ms ease-out;
}
.pp-icon.shown {
    opacity: 1;
    transform: scale(80%);
    transition: none;
}

/* SEEK THUMBS */

#seek-thumbs-container {
    visibility: hidden;
    position: absolute;
    bottom: 90px;
    left: 0;
    height: 200px;
    width: fit-content;
    background: #222;
    border: 1px solid #bbb;
    border-radius: 8px;
    overflow: hidden;
}
.seek-thumbnail { height: 100%; }

.pp-seek-loading-overlay {
    position: absolute;
    bottom: 88px;
    left: 0;
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 7px;
    background: rgba(0, 0, 0, 0.65);
    border-radius: 20px;
    padding: 5px 10px 5px 7px;
    pointer-events: none;
    white-space: nowrap;
}
.pp-seek-loading-spinner {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: linear-gradient(0deg, rgba(255, 61, 0, 0.2) 33%, #ff3d00 100%);
    animation: pp-spin 1s linear infinite;
    position: relative;
    flex-shrink: 0;
}
.pp-seek-loading-inner {
    position: absolute;
    top: 50%; left: 50%;
    transform: translate(-50%, -50%);
    width: 14px; height: 14px;
    border-radius: 50%;
    background: #000;
}
@keyframes pp-spin { to { transform: rotate(360deg); } }
.pp-seek-loading-text {
    color: #bbb;
    font-size: 11px;
}

/* PLAY BUTTON */

.pp-play-btn {
    width: 36px;
    height: 36px;
    background: #000b;
    border: 1px solid #fff5;
    border-radius: 6px;
    color: white;
    font-size: 16px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 150ms;
    flex-shrink: 0;
}
.pp-play-btn:hover { background: #000d; }

/* FULLSCREEN BUTTON */

.pp-fullscreen-btn {
    width: 36px;
    height: 36px;
    background: #000b;
    border: 1px solid #fff5;
    border-radius: 6px;
    color: white;
    font-size: 16px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 150ms;
    flex-shrink: 0;
}
.pp-fullscreen-btn:hover { background: #000d; }

/* SETTINGS BUTTON */

.pp-settings-control {
    position: absolute;
    top: 8px;
    right: 8px;
    z-index: 20;
    opacity: 0;
    transition: opacity 500ms ease;
}

.pp-settings-btn {
    width: 36px;
    height: 36px;
    background: #000b;
    border: 1px solid #fff5;
    border-radius: 6px;
    color: white;
    font-size: 16px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 150ms;
    flex-shrink: 0;
}
.pp-settings-btn:hover { background: #000d; }
.pp-settings-btn:focus { outline: none; }

.pp-ext-btn {
    position: absolute;
    top: 8px;
    right: 52px;
    z-index: 20;
    width: 36px;
    height: 36px;
    background: #000b;
    border: 1px solid #fff5;
    border-radius: 6px;
    color: white;
    font-size: 16px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
    opacity: 0;
    transition: opacity 500ms ease, background 150ms;
}
.pp-ext-btn:hover { background: #000d; }

.pp-settings-menu {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    background: rgba(20,20,20,0.95);
    border: 1px solid rgba(255,255,255,0.18);
    border-radius: 8px;
    min-width: 180px;
    overflow: hidden;
    z-index: 100;
    backdrop-filter: blur(8px);
    padding: 4px;
}

.pp-settings-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px;
    color: #fff;
    font-size: 13px;
    cursor: pointer;
    border-radius: 6px;
    transition: background 100ms;
    font-family: inherit;
    user-select: none;
}
.pp-settings-item:hover { background: rgba(255,255,255,0.1); }
.pp-settings-item:focus { outline: none; }

.pp-settings-value {
    color: #aaa;
    font-size: 12px;
}

.pp-color-input {
    width: 28px;
    height: 22px;
    border: 1px solid #fff3;
    border-radius: 4px;
    cursor: pointer;
    padding: 1px;
    background: none;
    flex-shrink: 0;
}

/* VOLUME CONTROL */

.pp-volume-control {
    display: flex;
    align-items: center;
    gap: 4px;
    background: #000b;
    border: 1px solid #fff5;
    border-radius: 6px;
    padding: 0 8px;
    height: 36px;
}
.pp-volume-icon {
    font-size: 14px;
    line-height: 1;
    cursor: default;
    user-select: none;
}
.pp-volume-slider {
    -webkit-appearance: none;
    appearance: none;
    width: 72px;
    height: 4px;
    border-radius: 2px;
    background: #fff5;
    outline: none;
    cursor: pointer;
}
.pp-volume-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #fff;
    cursor: pointer;
}
.pp-volume-slider::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #fff;
    cursor: pointer;
    border: none;
}

/* SEEK THUMB TIME */

#seek-thumbs-container .time {
    position: absolute;
    left: 3px;
    font-size: 12px;
    padding: 1px 5px;
    background: #0008;
    border-radius: 3px;
    color: #fff;
}

/* SUBTITLE OVERLAY */

.pp-subtitle-overlay {
    position: absolute;
    bottom: 60px;
    left: 0;
    right: 0;
    display: flex;
    justify-content: center;
    align-items: flex-end;
    pointer-events: none;
}
.pp-subtitle-text {
    background: rgba(0,0,0,0.75);
    color: #fff;
    font-size: 18px;
    line-height: 1.4;
    padding: 4px 14px;
    border-radius: 4px;
    max-width: 80%;
    text-align: center;
    white-space: pre-line;
}

/* SUBTITLE BUTTON */

.pp-subtitle-control { position: relative; }
.pp-subtitle-btn {
    width: 36px;
    height: 36px;
    background: #000b;
    border: 1px solid #fff5;
    border-radius: 6px;
    color: #fffc;
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: background 150ms, color 150ms;
    flex-shrink: 0;
    letter-spacing: -0.5px;
    font-family: inherit;
}
.pp-subtitle-btn:hover { background: #000d; color: #fff; }
.pp-subtitle-btn.active { color: #fff; border-color: #fff6; }

.pp-subtitle-menu {
    position: absolute;
    bottom: calc(100% + 6px);
    right: 0;
    background: rgba(20,20,20,0.95);
    border: 1px solid rgba(255,255,255,0.18);
    border-radius: 8px;
    min-width: 160px;
    max-width: 300px;
    overflow: hidden;
    z-index: 100;
    backdrop-filter: blur(8px);
}
.pp-subtitle-menu-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 12px;
    color: #fff;
    font-size: 13px;
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: background 100ms;
    font-family: inherit;
}
.pp-subtitle-menu-item:hover { background: rgba(255,255,255,0.1); }
.pp-subtitle-menu-item .check { width: 14px; font-size: 12px; flex-shrink: 0; color: #7af; }
.pp-subtitle-menu-separator { height: 1px; background: rgba(255,255,255,0.12); margin: 3px 0; }
.pp-subtitle-add { color: #aaa; }
.pp-subtitle-add:hover { color: #fff; }

/* OSD NOTIFICATION */

.pp-osd-message {
    position: absolute;
    bottom: 90px;
    left: 12px;
    background: rgba(0,0,0,0.65);
    color: #fff;
    font-size: 13px;
    padding: 3px 9px;
    border-radius: 4px;
    opacity: 0;
    transition: opacity 0.2s;
    pointer-events: none;
    z-index: 20;
    white-space: nowrap;
}

/* SEEK OSD FLASH */

.pp-seek-osd {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    height: 52px;
    opacity: 0;
    transition: opacity 0.3s;
    pointer-events: none;
    z-index: 4;
}
.pp-seek-osd-fill {
    position: absolute;
    bottom: 0;
    left: 0;
    height: 100%;
    width: 0%;
    background: rgba(255,255,255,0.18);
    transition: width 0.1s;
}

/* VOLUME OSD */

.pp-volume-osd {
    position: absolute;
    right: 20px;
    top: 50%;
    transform: translateY(-50%);
    width: 8px;
    height: 120px;
    background: rgba(255,255,255,0.12);
    border-radius: 4px;
    opacity: 0;
    transition: opacity 0.3s;
    pointer-events: none;
    z-index: 20;
}
.pp-volume-osd-fill {
    position: absolute;
    bottom: 0;
    left: 0;
    width: 100%;
    height: 0%;
    background: #fff;
    border-radius: 4px;
    transition: height 0.15s;
}
.pp-volume-osd-label {
    position: absolute;
    bottom: 100%;
    left: 50%;
    transform: translateX(-50%);
    color: #fff;
    font-size: 11px;
    white-space: nowrap;
    margin-bottom: 4px;
}

/* MARKERS & PLAYHEADS */

.pp-markers-layer {
    position: absolute;
    bottom: 0;
    left: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    z-index: 3;
}

.pp-viewed-segments-layer {
    position: absolute;
    bottom: 0;
    left: 0;
    width: 100%;
    height: 5px;
    pointer-events: none;
    z-index: 2;
    transform: translateY(-5px);
}
.pp-viewed-segment {
    position: absolute;
    top: 0;
    height: 100%;
    background: #fff5;
    outline: 1px solid #0005;
}
.pp-marker {
    position: absolute;
    bottom: 0;
    width: 3px;
    height: 10px;
    background: rgba(80, 150, 255, 0.9);
    transform: translateX(-50%);
    pointer-events: none;
    border-radius: 2px 2px 0 0;
}
.pp-marker-label {
    position: absolute;
    bottom: 100%;
    left: 0;
    transform-origin: bottom left;
    transform: rotate(-30deg);
    color: rgba(100, 170, 255, 0.9);
    font-size: 9px;
    white-space: nowrap;
    margin-bottom: 3px;
    pointer-events: none;
    user-select: none;
    line-height: 1;
    font-weight: 500;
}
.pp-marker-rename-input {
    position: absolute;
    bottom: calc(100% + 6px);
    left: 50%;
    transform: translateX(-50%);
    background: rgba(15, 18, 28, 0.95);
    border: 1px solid rgba(100, 170, 255, 0.7);
    border-radius: 3px;
    color: #e8e8e8;
    font-size: 10px;
    font-family: inherit;
    padding: 2px 5px;
    width: 110px;
    outline: none;
    z-index: 100;
    pointer-events: all;
}
.pp-marker--active {
    background: rgba(255, 200, 80, 0.95);
    height: 14px;
    width: 4px;
}
.pp-marker--active .pp-marker-label {
    color: rgba(255, 200, 80, 0.95);
    font-weight: 700;
}
.pp-playhead {
    position: absolute;
    bottom: 0;
    width: 3px;
    height: 8px;
    background: rgba(235, 228, 215, 0.55);
    transform: translateX(-50%);
    pointer-events: none;
    border-radius: 2px 2px 0 0;
}

/* DATED MARKERS */

.pp-dated-marker {
    position: absolute;
    bottom: 0;
    width: 3px;
    height: 10px;
    background: rgba(215, 156, 41, 0.9);
    transform: translateX(-50%);
    pointer-events: none;
    border-radius: 2px 2px 0 0;
}

/* DATED MARKERS BUTTON */

.pp-dm-control { position: relative; }
.pp-dm-btn {
    width: 36px;
    height: 36px;
    background: #000b;
    border: 1px solid #fff5;
    border-radius: 6px;
    color: #fffc;
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    letter-spacing: -0.5px;
    font-family: inherit;
}
.pp-dm-btn:hover { background: #000d; color: #fff; }
.pp-dm-btn.active { color: #D79C29; border-color: #D79C2966; }

.pp-dm-menu {
    position: absolute;
    bottom: calc(100% + 6px);
    right: 0;
    min-width: 270px;
    background: rgba(20, 20, 20, 0.95);
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 8px;
    padding: 4px 0;
    z-index: 100;
    backdrop-filter: blur(8px);
}
.pp-dm-add {
    display: block;
    width: 100%;
    background: none;
    border: none;
    color: #D79C29;
    font-size: 12px;
    font-weight: 600;
    font-family: inherit;
    text-align: left;
    padding: 6px 10px;
    cursor: pointer;
}
.pp-dm-add:hover { background: rgba(255,255,255,0.08); }
.pp-dm-separator { height: 1px; background: rgba(255,255,255,0.12); margin: 3px 0; }
.pp-dm-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    font-size: 12px;
}
.pp-dm-dt-input {
    flex: 1;
    background: rgba(255,255,255,0.06);
    border: 1px solid transparent;
    border-radius: 4px;
    color: #ddd;
    font-size: 11px;
    font-family: monospace;
    padding: 2px 5px;
    min-width: 0;
    cursor: pointer;
}
.pp-dm-dt-input:hover { border-color: rgba(255,255,255,0.2); }
.pp-dm-dt-input:focus { outline: none; border-color: #D79C29; background: rgba(255,255,255,0.1); color: #fff; cursor: text; }
.pp-dm-time {
    color: #888;
    font-size: 11px;
    font-family: monospace;
    white-space: nowrap;
    flex-shrink: 0;
}
.pp-dm-del {
    background: none;
    border: none;
    color: #666;
    font-size: 14px;
    cursor: pointer;
    padding: 0 2px;
    line-height: 1;
    flex-shrink: 0;
    font-family: inherit;
}
.pp-dm-del:hover { color: #f87171; }
.pp-dm-empty {
    padding: 6px 10px;
    color: #555;
    font-size: 11px;
    font-style: italic;
}

/* KEYBINDS OVERLAY */

.pp-keybinds-overlay {
    position: absolute;
    inset: 0;
    background: rgba(0,0,0,0.88);
    z-index: 50;
    display: none;
    align-items: center;
    justify-content: center;
    padding: 24px 16px;
}
.pp-keybinds-content {
    color: #fff;
    max-width: 840px;
    width: 100%;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0 32px;
}
.pp-keybinds-content h2 {
    grid-column: 1 / -1;
    margin: 0 0 16px;
    font-size: 17px;
    font-weight: 600;
    color: #fff;
}
.pp-keybinds-group {
    margin-bottom: 18px;
}
.pp-keybinds-group-title {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.1em;
    color: #666;
    margin-bottom: 6px;
    font-weight: 600;
}
.pp-keybinds-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 3px 0;
    font-size: 13px;
}
.pp-keybinds-keys {
    display: flex;
    gap: 4px;
    flex-shrink: 0;
    min-width: 160px;
    flex-wrap: wrap;
    align-items: center;
}
.pp-kbd {
    background: rgba(255,255,255,0.08);
    border: 1px solid rgba(255,255,255,0.18);
    border-radius: 4px;
    padding: 1px 6px;
    font-size: 12px;
    font-family: monospace;
    color: #ccc;
    white-space: nowrap;
}
.pp-keybinds-desc {
    color: #999;
    font-size: 13px;
}
.pp-keybinds-dismiss {
    grid-column: 1 / -1;
    margin-top: 16px;
    font-size: 12px;
    color: #555;
    text-align: center;
}
.pp-keybinds-dismiss kbd {
    background: rgba(255,255,255,0.08);
    border: 1px solid rgba(255,255,255,0.18);
    border-radius: 3px;
    padding: 1px 5px;
    font-size: 11px;
    color: #aaa;
}

        `/* end CSS */;
    }
}
