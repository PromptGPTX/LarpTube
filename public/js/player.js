window.YTApp = window.YTApp || {};

(function () {
  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4];
  const SLEEP_OPTIONS = [
    { label: 'Off', minutes: 0 },
    { label: '15 minutes', minutes: 15 },
    { label: '30 minutes', minutes: 30 },
    { label: '60 minutes', minutes: 60 },
    { label: 'End of video', minutes: -1 }
  ];

  class ProPlayer {
    constructor() {
      this.currentVideo = null;
      this.quality = 'Original';
      this.audioOnly = false;
      this.loop = false;
      this.speed = 1;
      this.theater = false;
      this.mini = false;
      this.ambientEnabled = true;
      this.sleepMinutes = 0;
      this.sleepTimeout = null;
      this.settingsPanel = 'root'; // root | speed | quality | sleep
      this.onEndedCallback = null;
      this.audioCtx = null;
      this.analyser = null;
      this.sourceNodes = new WeakMap();
      this.lastProgressSaved = 0;
      this.lastTickMs = 0;
      this.pendingWatchDelta = 0;
      this.lastViewFlushMs = 0;
      this.onViewUpdatedCallback = null;

      this.initElements();
      this.bindEvents();
      this.startRenderLoops();
    }

    initElements() {
      this.root = document.getElementById('proPlayer');
      this.parking = document.getElementById('playerParking');
      this.frame = document.getElementById('proPlayerFrame');
      this.ambientCanvas = document.getElementById('ambientCanvas');
      this.mainVideo = document.getElementById('mainVideo');
      this.mainAudio = document.getElementById('mainAudio');

      this.audioOverlay = document.getElementById('audioVisualizerOverlay');
      this.audioBgBlur = document.getElementById('audioBgBlur');
      this.audioCoverImg = document.getElementById('audioCoverImg');
      this.audioTrackTitle = document.getElementById('audioTrackTitle');
      this.audioTrackArtist = document.getElementById('audioTrackArtist');
      this.spectrumCanvas = document.getElementById('audioSpectrumCanvas');

      this.osd = document.getElementById('playerOsd');
      this.qualityBadge = document.getElementById('playerQualityBadge');
      this.watermarkBtn = document.getElementById('playerWatermarkBtn');
      this.watermarkImg = document.getElementById('playerWatermarkImg');
      this.cardTeaser = document.getElementById('playerCardTeaser');
      this.cardsPanel = document.getElementById('playerCardsPanel');
      this.endScreenOverlay = document.getElementById('playerEndScreenOverlay');
      this.endScreenDismissed = false;
      this.lastTeaserCardIdx = -1;

      this.playBtn = document.getElementById('ctrlPlayBtn');
      this.muteBtn = document.getElementById('ctrlMuteBtn');
      this.volumeSlider = document.getElementById('ctrlVolumeSlider');
      this.timeDisplay = document.getElementById('ctrlTimeDisplay');

      this.scrubberWrap = document.getElementById('scrubberWrap');
      this.scrubberBuffered = document.getElementById('scrubberBuffered');
      this.scrubberPlayed = document.getElementById('scrubberPlayed');
      this.scrubberThumb = document.getElementById('scrubberThumb');

      this.settingsBtn = document.getElementById('ctrlSettingsBtn');
      this.settingsMenu = document.getElementById('ctrlSettingsMenu');
      this.miniBtn = document.getElementById('ctrlMiniBtn');
      this.pipBtn = document.getElementById('ctrlPipBtn');
      this.theaterBtn = document.getElementById('ctrlTheaterBtn');
      this.fullscreenBtn = document.getElementById('ctrlFullscreenBtn');

      this.miniDock = document.getElementById('miniPlayerDock');
      this.miniStage = document.getElementById('miniPlayerStage');
      this.miniTitle = document.getElementById('miniPlayerTitle');
      this.miniChannel = document.getElementById('miniPlayerChannel');
    }

    getActiveMedia() {
      return this.audioOnly && this.mainAudio.src ? this.mainAudio : this.mainVideo;
    }

    mountTo(containerEl) {
      if (!containerEl) return;
      containerEl.appendChild(this.root);
    }

    park() {
      this.stopAllMedia();
      this.miniDock.classList.add('hidden');
      this.mini = false;
      this.parking.appendChild(this.root);
    }

    stopAllMedia() {
      [this.mainVideo, this.mainAudio].forEach((el) => {
        el.pause();
        el.removeAttribute('src');
        el.load();
      });
    }

    closeSettingsMenu() {
      this.settingsMenu.classList.add('hidden');
      this.frame.classList.remove('menu-open');
      this.settingsPanel = 'root';
    }

    renderSettingsMenu() {
      const sleepLabel = SLEEP_OPTIONS.find((s) => s.minutes === this.sleepMinutes)?.label || 'Off';

      if (this.settingsPanel === 'speed') {
        this.settingsMenu.innerHTML = `
          <button type="button" class="settings-back-btn" data-back>‹ Playback speed</button>
          <div class="speed-grid">
            ${SPEEDS.map((s) => `
              <button type="button" class="ctrl-menu-item ${s === this.speed ? 'active' : ''}" data-pick-speed="${s}">${s === 1 ? 'Normal (1x)' : `${s}x`}</button>
            `).join('')}
          </div>
        `;
      } else if (this.settingsPanel === 'quality') {
        const variants = Object.keys(this.currentVideo?.qualities || {});
        const opts = ['Original', ...new Set(['1080p', '720p', '360p', ...variants])];
        this.settingsMenu.innerHTML = `
          <button type="button" class="settings-back-btn" data-back>‹ Quality</button>
          ${opts.map((q) => {
            const avail = q === 'Original' || variants.includes(q);
            return `<button type="button" class="ctrl-menu-item ${q === this.quality ? 'active' : ''}" data-pick-quality="${q}">${q}${avail && q !== 'Original' ? ' ✓' : ''}</button>`;
          }).join('')}
        `;
      } else if (this.settingsPanel === 'sleep') {
        this.settingsMenu.innerHTML = `
          <button type="button" class="settings-back-btn" data-back>‹ Sleep timer</button>
          ${SLEEP_OPTIONS.map((o) => `
            <button type="button" class="ctrl-menu-item ${o.minutes === this.sleepMinutes ? 'active' : ''}" data-pick-sleep="${o.minutes}">${o.label}</button>
          `).join('')}
        `;
      } else {
        this.settingsMenu.innerHTML = `
          <button type="button" class="settings-row" data-toggle-loop>
            <span>🔁 Loop video</span>
            <span class="settings-row-value">${this.loop ? 'On' : 'Off'}</span>
          </button>
          <button type="button" class="settings-row" data-toggle-ambient>
            <span>✨ Ambient mode</span>
            <span class="settings-row-value">${this.ambientEnabled ? 'On' : 'Off'}</span>
          </button>
          <button type="button" class="settings-row" data-toggle-audio-only>
            <span>🎵 Audio-only mode</span>
            <span class="settings-row-value">${this.audioOnly ? 'On' : 'Off'}</span>
          </button>
          <button type="button" class="settings-row" data-toggle-captions>
            <span>💬 Subtitles / CC</span>
            <span class="settings-row-value">${this.getCaptionsStateLabel()}</span>
          </button>
          <button type="button" class="settings-row" data-open-panel="speed">
            <span>⚡ Playback speed</span>
            <span class="settings-row-value">${this.speed === 1 ? 'Normal' : `${this.speed}x`} ›</span>
          </button>
          <button type="button" class="settings-row" data-open-panel="quality">
            <span>🎚 Quality</span>
            <span class="settings-row-value">${this.quality} ›</span>
          </button>
          <button type="button" class="settings-row" data-open-panel="sleep">
            <span>😴 Sleep timer</span>
            <span class="settings-row-value">${sleepLabel} ›</span>
          </button>
        `;
      }

      this.settingsMenu.querySelector('[data-back]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.settingsPanel = 'root';
        this.renderSettingsMenu();
      });
      this.settingsMenu.querySelector('[data-toggle-loop]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleLoop();
        this.renderSettingsMenu();
      });
      this.settingsMenu.querySelector('[data-toggle-ambient]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setAmbient(!this.ambientEnabled);
        window.YTApp.API.patch('/api/settings', { ambient_mode: this.ambientEnabled }).catch(() => {});
        this.renderSettingsMenu();
      });
      this.settingsMenu.querySelector('[data-toggle-audio-only]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleAudioOnly();
        this.closeSettingsMenu();
      });
      this.settingsMenu.querySelector('[data-toggle-captions]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleCaptions();
        this.renderSettingsMenu();
      });
      this.settingsMenu.querySelectorAll('[data-open-panel]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.settingsPanel = btn.dataset.openPanel;
          this.renderSettingsMenu();
        });
      });
      this.settingsMenu.querySelectorAll('[data-pick-speed]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.setSpeed(Number(btn.dataset.pickSpeed));
          this.closeSettingsMenu();
        });
      });
      this.settingsMenu.querySelectorAll('[data-pick-quality]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.setQuality(btn.dataset.pickQuality);
          this.closeSettingsMenu();
        });
      });
      this.settingsMenu.querySelectorAll('[data-pick-sleep]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.setSleepTimer(Number(btn.dataset.pickSleep));
          this.closeSettingsMenu();
        });
      });
    }

    getCaptionsStateLabel() {
      const tracks = this.mainVideo?.textTracks;
      if (!tracks || tracks.length === 0) return 'None';
      return tracks[0].mode === 'showing' ? 'On' : 'Off';
    }

    toggleCaptions() {
      const tracks = this.mainVideo?.textTracks;
      if (!tracks || tracks.length === 0) return this.showOsd('No subtitles available');
      const next = tracks[0].mode === 'showing' ? 'hidden' : 'showing';
      tracks[0].mode = next;
      this.showOsd(next === 'showing' ? '💬 Subtitles ON' : 'Subtitles OFF');
    }

    setSleepTimer(minutes) {
      clearTimeout(this.sleepTimeout);
      this.sleepMinutes = minutes;
      if (minutes > 0) {
        this.sleepTimeout = setTimeout(() => {
          this.pause();
          this.showOsd('😴 Sleep timer paused playback');
          this.sleepMinutes = 0;
        }, minutes * 60 * 1000);
        this.showOsd(`Sleep timer: ${minutes}m`);
      } else if (minutes === -1) {
        this.showOsd('Sleep timer: End of video');
      } else {
        this.showOsd('Sleep timer off');
      }
    }

    showOsd(text) {
      this.osd.textContent = text;
      this.osd.classList.remove('hidden');
      clearTimeout(this.osdTimer);
      this.osdTimer = setTimeout(() => this.osd.classList.add('hidden'), 900);
    }

    bindEvents() {
      this.playBtn.addEventListener('click', () => this.togglePlay());
      this.mainVideo.addEventListener('click', () => this.togglePlay());
      this.muteBtn.addEventListener('click', () => this.toggleMute());

      this.volumeSlider.addEventListener('input', () => {
        const vol = Number(this.volumeSlider.value);
        this.mainVideo.volume = vol;
        this.mainAudio.volume = vol;
        this.mainVideo.muted = vol === 0;
        this.mainAudio.muted = vol === 0;
        this.updateMuteUI();
      });

      this.settingsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isHidden = this.settingsMenu.classList.contains('hidden');
        if (isHidden) {
          this.settingsPanel = 'root';
          this.renderSettingsMenu();
          this.settingsMenu.classList.remove('hidden');
          this.frame.classList.add('menu-open');
        } else {
          this.closeSettingsMenu();
        }
      });

      document.addEventListener('click', () => this.closeSettingsMenu());

      this.miniBtn.addEventListener('click', () => this.toggleMiniPlayer(true));
      this.pipBtn.addEventListener('click', () => this.toggleNativePip());
      this.theaterBtn.addEventListener('click', () => this.toggleTheater());
      this.fullscreenBtn.addEventListener('click', () => this.toggleFullscreen());

      // Scrubber seeking (mouse + touch + zero-width safety)
      let scrubbing = false;
      const seekAtClientX = (clientX) => {
        const media = this.getActiveMedia();
        const dur = media.duration || 0;
        if (!dur) return;
        const rect = this.scrubberWrap.getBoundingClientRect();
        if (!rect.width || rect.width <= 0) return;
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        this.seekTo(ratio * dur);
      };
      this.scrubberWrap.addEventListener('mousedown', (e) => {
        scrubbing = true;
        seekAtClientX(e.clientX);
      });
      window.addEventListener('mousemove', (e) => {
        if (scrubbing) seekAtClientX(e.clientX);
      });
      window.addEventListener('mouseup', () => {
        scrubbing = false;
      });
      this.scrubberWrap.addEventListener('touchstart', (e) => {
        if (e.touches?.[0]) {
          scrubbing = true;
          seekAtClientX(e.touches[0].clientX);
        }
      }, { passive: true });
      window.addEventListener('touchmove', (e) => {
        if (scrubbing && e.touches?.[0]) seekAtClientX(e.touches[0].clientX);
      }, { passive: true });
      window.addEventListener('touchend', () => {
        scrubbing = false;
      });

      this.watermarkBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        const chId = this.currentVideo?.channel?.id || this.currentVideo?.channelId;
        if (chId) window.YTApp.navigate?.(`/channel/${encodeURIComponent(chId)}`);
      });
      this.cardTeaser?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleCardsPanel();
      });

      document.getElementById('miniPlayPauseBtn')?.addEventListener('click', () => this.togglePlay());
      document.getElementById('miniExpandBtn')?.addEventListener('click', () => {
        if (this.currentVideo) {
          this.mini = false;
          this.miniDock.classList.add('hidden');
          window.YTApp.navigate(`/watch?v=${encodeURIComponent(this.currentVideo.videoId)}`);
        }
      });
      document.getElementById('miniCloseBtn')?.addEventListener('click', () => this.park());

      [this.mainVideo, this.mainAudio].forEach((media) => {
        media.addEventListener('play', () => {
          this.frame.classList.remove('paused');
          this.playBtn.textContent = '⏸';
          this.lastTickMs = Date.now();
          this.ensureAudioAnalyser(media);
        });
        media.addEventListener('pause', () => {
          this.frame.classList.add('paused');
          this.playBtn.textContent = '▶';
          this.lastTickMs = 0;
          this.flushViewHeartbeat(media, true);
        });
        media.addEventListener('seeked', () => {
          this.lastTickMs = media.paused ? 0 : Date.now();
        });
        media.addEventListener('timeupdate', () => this.onTimeUpdate(media));
        media.addEventListener('ended', () => {
          this.lastTickMs = 0;
          this.flushViewHeartbeat(media, true);
          if (this.sleepMinutes === -1) {
            this.sleepMinutes = 0;
            this.showOsd('😴 Sleep timer ended playback');
            return;
          }
          if (this.loop) {
            this.seekTo(0);
            this.play();
          } else if (typeof this.onEndedCallback === 'function') {
            this.onEndedCallback();
          }
        });
      });
    }

    ensureAudioAnalyser(mediaEl) {
      if (!mediaEl || !mediaEl.src) return;
      try {
        if (!this.audioCtx) {
          const Ctx = window.AudioContext || window.webkitAudioContext;
          if (!Ctx) return;
          this.audioCtx = new Ctx();
        }
        if (this.audioCtx.state === 'suspended') {
          this.audioCtx.resume().catch(() => {});
        }
        if (!this.analyser) {
          this.analyser = this.audioCtx.createAnalyser();
          this.analyser.fftSize = 128;
          this.analyser.connect(this.audioCtx.destination);
        }
        if (!this.sourceNodes.has(mediaEl)) {
          const srcNode = this.audioCtx.createMediaElementSource(mediaEl);
          srcNode.connect(this.analyser);
          this.sourceNodes.set(mediaEl, srcNode);
        }
      } catch {
        // Fallback visualizer animation handles unsupported audio contexts
      }
    }

    async loadVideo(video, options = {}) {
      if (this.currentVideo) {
        this.flushViewHeartbeat(this.getActiveMedia(), true);
      }
      this.currentVideo = video;
      this.lastTickMs = 0;
      this.pendingWatchDelta = 0;
      this.lastViewFlushMs = 0;
      const startTime = Number(options.startTime || 0);

      this.miniTitle.textContent = video.title || 'Playing video';
      this.miniChannel.textContent = video.channel?.name || video.channelName || '';
      this.audioTrackTitle.textContent = video.title || 'Audio Track';
      this.audioTrackArtist.textContent = video.musicArtist || video.channel?.name || video.channelName || 'LarpTube';
      const thumb = video.thumbnail || '';
      if (thumb) {
        this.audioCoverImg.src = thumb;
        this.audioBgBlur.src = thumb;
        this.audioCoverImg.style.display = '';
        this.audioBgBlur.style.display = '';
      } else {
        this.audioCoverImg.removeAttribute('src');
        this.audioBgBlur.removeAttribute('src');
        this.audioCoverImg.style.display = 'none';
        this.audioBgBlur.style.display = 'none';
      }

      this.endScreenDismissed = false;
      this.lastTeaserCardIdx = -1;
      this.cardsPanel?.classList.add('hidden');
      this.cardTeaser?.classList.add('hidden');
      this.endScreenOverlay?.classList.add('hidden');
      const wm = video.channel?.watermark;
      if (this.watermarkImg && this.watermarkBtn) {
        if (wm) this.watermarkImg.src = wm;
        else this.watermarkImg.removeAttribute('src');
        const wmStart = Number(video.watermarkStartSeconds || 0);
        this.watermarkBtn.classList.toggle('hidden', !(wm && !this.audioOnly && startTime >= wmStart));
      }

      this.stopAllMedia();
      const isPureAudio = /\.(mp3|m4a|wav|ogg)$/i.test(video.mediaUrl || '');

      const applySeekOnMeta = (el, t) => {
        if (t <= 0) return;
        const doSeek = () => {
          try {
            const clamped = el.duration ? Math.min(el.duration, t) : t;
            el.currentTime = clamped;
          } catch {}
        };
        if (el.readyState >= 1) doSeek();
        else el.addEventListener('loadedmetadata', doSeek, { once: true });
      };

      if (this.audioOnly || isPureAudio) {
        this.audioOverlay.classList.remove('hidden');
        this.mainVideo.classList.add('hidden');
        this.mainAudio.src = `/api/stream/${encodeURIComponent(video.videoId)}${video.audioUrl ? '?kind=audio' : ''}`;
        this.mainAudio.playbackRate = this.speed;
        this.mainAudio.loop = this.loop;
        this.qualityBadge.textContent = 'Audio Mode';
        applySeekOnMeta(this.mainAudio, startTime);
        this.mainAudio.play().catch(() => {});
      } else {
        this.audioOverlay.classList.add('hidden');
        this.mainVideo.classList.remove('hidden');
        const qParam = this.quality && this.quality !== 'Original' ? `?quality=${encodeURIComponent(this.quality)}` : '';
        this.mainVideo.src = `/api/stream/${encodeURIComponent(video.videoId)}${qParam}`;
        this.mainVideo.playbackRate = this.speed;
        this.mainVideo.loop = this.loop;
        this.qualityBadge.textContent = this.quality;
        applySeekOnMeta(this.mainVideo, startTime);
        this.mainVideo.play().catch(() => {});
      }
    }

    async setQuality(q) {
      this.quality = q || 'Original';
      this.qualityBadge.textContent = this.quality;
      this.showOsd(`Quality: ${this.quality}`);
      if (!this.currentVideo || this.audioOnly || /\.(mp3|m4a|wav|ogg)$/i.test(this.currentVideo.mediaUrl || '')) return;
      const curTime = this.mainVideo.currentTime || 0;
      const wasPaused = this.mainVideo.paused;
      const qParam = this.quality !== 'Original' ? `?quality=${encodeURIComponent(this.quality)}` : '';
      this.mainVideo.src = `/api/stream/${encodeURIComponent(this.currentVideo.videoId)}${qParam}`;
      this.mainVideo.playbackRate = this.speed;
      this.mainVideo.loop = this.loop;
      this.mainVideo.addEventListener('loadedmetadata', () => {
        if (curTime > 0 && this.mainVideo.duration) {
          this.mainVideo.currentTime = Math.min(this.mainVideo.duration, curTime);
        }
        if (!wasPaused) this.mainVideo.play().catch(() => {});
      }, { once: true });
    }

    toggleCardsPanel(forceState) {
      if (!this.cardsPanel || !this.currentVideo) return;
      const show = typeof forceState === 'boolean' ? forceState : this.cardsPanel.classList.contains('hidden');
      this.cardsPanel.classList.toggle('hidden', !show);
      if (!show) return;
      const cards = this.currentVideo.cards || [];
      const esc = window.YTApp.esc || ((s) => String(s || ''));
      this.cardsPanel.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
          <strong style="font-size:13px;">Suggested Cards</strong>
          <button type="button" class="icon-btn-sm" id="closeCardsPanelBtn">&times;</button>
        </div>
        ${cards.length ? cards.map((c) => `
          <div class="notif-item" style="border-radius:8px;border:1px solid rgba(255,255,255,0.12);" data-inplayer-card-seek="${Number(c.timeSeconds || 0)}">
            <div>
              <div style="font-weight:600;font-size:12px;">${esc(c.title || 'Info Card')}</div>
              ${c.customMessage ? `<div class="muted" style="font-size:11px;">${esc(c.customMessage)}</div>` : ''}
            </div>
          </div>
        `).join('') : `<div class="muted" style="font-size:12px;">No info cards on this video.</div>`}
      `;
      this.cardsPanel.querySelector('#closeCardsPanelBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.cardsPanel.classList.add('hidden');
      });
      this.cardsPanel.querySelectorAll('[data-inplayer-card-seek]').forEach((el) => {
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          this.seekTo(Number(el.dataset.inplayerCardSeek || 0));
          this.cardsPanel.classList.add('hidden');
        });
      });
    }

    renderEndScreenOverlay() {
      if (!this.endScreenOverlay || !this.currentVideo || this.endScreenDismissed) return;
      const es = this.currentVideo.endScreen;
      const isArr = Array.isArray(es) && es.length > 0;
      const isObj = es && !Array.isArray(es) && es.enabled;
      if (!isArr && !isObj) return;
      const targetVidId = isArr ? es[0]?.videoId : es?.videoId;
      const targetRel = targetVidId
        ? (this.currentVideo.related || []).find((r) => r.videoId === targetVidId) || { videoId: targetVidId, title: 'Watch Recommended Video' }
        : this.currentVideo.related?.[0];
      const ch = this.currentVideo.channel || {};
      const esc = window.YTApp.esc || ((s) => String(s || ''));
      this.endScreenOverlay.innerHTML = `
        <div style="max-width:460px;">
          <div class="gold-tag" style="margin-bottom:8px;">UP NEXT &amp; CHANNEL</div>
          <h3 style="margin:0 0 12px;">${esc((!isArr && es?.title) || 'Thanks for watching!')}</h3>
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
            ${targetRel ? `<button type="button" class="pill-btn primary" id="esPlayNextBtn">▶ Next: ${esc(targetRel.title)}</button>` : ''}
            ${ch.id ? `<button type="button" class="pill-btn" id="esVisitChBtn">📺 Visit ${esc(ch.name || 'Channel')}</button>` : ''}
            <button type="button" class="pill-btn" id="esDismissBtn">Dismiss</button>
          </div>
        </div>
      `;
      this.endScreenOverlay.classList.remove('hidden');
      this.endScreenOverlay.querySelector('#esPlayNextBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.endScreenOverlay.classList.add('hidden');
        if (targetRel?.videoId) window.YTApp.navigate?.(`/watch?v=${encodeURIComponent(targetRel.videoId)}`);
      });
      this.endScreenOverlay.querySelector('#esVisitChBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.endScreenOverlay.classList.add('hidden');
        if (ch.id) window.YTApp.navigate?.(`/channel/${encodeURIComponent(ch.id)}`);
      });
      this.endScreenOverlay.querySelector('#esDismissBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.endScreenDismissed = true;
        this.endScreenOverlay.classList.add('hidden');
      });
    }

    play() {
      this.getActiveMedia().play().catch(() => {});
    }

    pause() {
      this.mainVideo.pause();
      this.mainAudio.pause();
    }

    togglePlay() {
      const m = this.getActiveMedia();
      if (m.paused) {
        this.play();
        this.showOsd('▶ Play');
      } else {
        this.pause();
        this.showOsd('⏸ Pause');
      }
    }

    seekTo(seconds) {
      const m = this.getActiveMedia();
      const clamped = Math.max(0, Math.min(m.duration || 0, seconds));
      m.currentTime = clamped;
    }

    seekBy(delta) {
      const m = this.getActiveMedia();
      this.seekTo((m.currentTime || 0) + delta);
      this.showOsd(delta < 0 ? `${delta}s` : `+${delta}s`);
    }

    toggleMute() {
      const muted = !this.mainVideo.muted;
      this.mainVideo.muted = muted;
      this.mainAudio.muted = muted;
      this.updateMuteUI();
      this.showOsd(muted ? '🔇 Muted' : '🔊 Unmuted');
    }

    updateMuteUI() {
      const muted = this.mainVideo.muted || this.mainVideo.volume === 0;
      this.muteBtn.textContent = muted ? '🔇' : '🔊';
      this.volumeSlider.value = muted ? 0 : this.mainVideo.volume;
    }

    setSpeed(rate) {
      this.speed = rate;
      this.mainVideo.playbackRate = rate;
      this.mainAudio.playbackRate = rate;
      this.showOsd(`Speed: ${rate}x`);
    }

    toggleLoop() {
      this.loop = !this.loop;
      this.mainVideo.loop = this.loop;
      this.mainAudio.loop = this.loop;
      this.showOsd(this.loop ? '🔁 Loop ON' : 'Loop OFF');
    }

    async toggleAudioOnly() {
      if (!this.currentVideo) return;
      const t = this.getActiveMedia().currentTime || 0;
      this.audioOnly = !this.audioOnly;
      await this.loadVideo(this.currentVideo, { startTime: t });
      this.showOsd(this.audioOnly ? '🎵 Audio-Only Mode' : '🎬 Video Mode');
    }

    toggleTheater() {
      this.theater = !this.theater;
      this.theaterBtn.classList.toggle('active', this.theater);
      const layout = document.getElementById('watchLayout');
      const normalSlot = document.getElementById('watchPlayerSlot');
      const theaterSlot = document.getElementById('watchTheaterSlot');
      if (layout && normalSlot && theaterSlot) {
        layout.classList.toggle('theater', this.theater);
        this.mountTo(this.theater ? theaterSlot : normalSlot);
      }
      this.showOsd(this.theater ? 'Theater Mode' : 'Default View');
    }

    toggleMiniPlayer(navigateHomeIfOnWatch = false) {
      if (!this.currentVideo) return;
      this.mini = !this.mini;
      if (this.mini) {
        this.miniDock.classList.remove('hidden');
        this.mountTo(this.miniStage);
        if (navigateHomeIfOnWatch && window.location.pathname === '/watch') {
          window.YTApp.navigate('/');
        }
      } else {
        this.miniDock.classList.add('hidden');
        const slot = this.theater
          ? document.getElementById('watchTheaterSlot')
          : document.getElementById('watchPlayerSlot');
        if (slot) this.mountTo(slot);
      }
    }

    async toggleNativePip() {
      if (!document.pictureInPictureEnabled || this.mainVideo.classList.contains('hidden')) {
        this.toggleMiniPlayer(false);
        return;
      }
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await this.mainVideo.requestPictureInPicture();
      } catch {
        this.toggleMiniPlayer(false);
      }
    }

    toggleFullscreen() {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else this.frame.requestFullscreen().catch(() => {});
    }

    setAmbient(enabled) {
      this.ambientEnabled = Boolean(enabled);
      this.ambientCanvas.classList.toggle('disabled', !this.ambientEnabled);
    }

    flushViewHeartbeat(media, force = false) {
      if (!this.currentVideo || !window.YTApp?.API) return;
      const now = Date.now();
      const delta = this.pendingWatchDelta;
      if (!force && (now - this.lastViewFlushMs < 1500 || delta < 0.25)) return;
      if (delta <= 0) return;
      this.pendingWatchDelta = 0;
      this.lastViewFlushMs = now;
      const vidId = this.currentVideo.videoId;
      const dur = Number(media?.duration || this.currentVideo.durationSeconds || 0);
      window.YTApp.API.post(`/api/video/${encodeURIComponent(vidId)}/view`, {
        deltaSeconds: delta,
        durationSeconds: Number.isFinite(dur) ? dur : 0
      }).then((res) => {
        if (this.currentVideo?.videoId === vidId) {
          this.onViewUpdatedCallback?.(res);
        }
      }).catch(() => {});
    }

    onTimeUpdate(media) {
      if (media !== this.getActiveMedia()) return;
      const now = Date.now();
      if (!media.paused && !media.ended && media.readyState >= 2) {
        if (this.lastTickMs > 0) {
          const dt = Math.min(1.5, Math.max(0, (now - this.lastTickMs) / 1000));
          this.pendingWatchDelta += dt;
        }
        this.lastTickMs = now;
      }
      this.flushViewHeartbeat(media, false);

      const cur = media.currentTime || 0;
      const dur = media.duration || 0;
      this.timeDisplay.textContent = `${window.YTApp.formatTime(cur)} / ${window.YTApp.formatTime(dur)}`;
      if (dur > 0) {
        const pct = (cur / dur) * 100;
        this.scrubberPlayed.style.width = `${pct}%`;
        this.scrubberThumb.style.left = `${pct}%`;
        if (media.buffered.length > 0) {
          const bufEnd = media.buffered.end(media.buffered.length - 1);
          this.scrubberBuffered.style.width = `${(bufEnd / dur) * 100}%`;
        }
      }
      if (this.currentVideo && now - this.lastProgressSaved > 5000 && cur > 1) {
        this.lastProgressSaved = now;
        window.YTApp.API.patch(`/api/history/${encodeURIComponent(this.currentVideo.videoId)}/progress`, {
          progressSeconds: cur
        }).catch(() => {});
      }

      // Channel Watermark timing
      if (this.watermarkBtn && this.currentVideo) {
        const wm = this.currentVideo.channel?.watermark;
        const wmStart = Number(this.currentVideo.watermarkStartSeconds || 0);
        const showWm = Boolean(wm && !this.audioOnly && cur >= wmStart);
        this.watermarkBtn.classList.toggle('hidden', !showWm);
      }

      // Interactive Info Card teaser
      if (this.cardTeaser && this.currentVideo) {
        const showCards = window.YTApp?.state?.settings?.show_info_cards !== false;
        const cards = this.currentVideo.cards || [];
        const hitIdx = showCards
          ? cards.findIndex((c) => {
              const t = Number(c.timeSeconds || 0);
              return cur >= t && cur <= t + 6;
            })
          : -1;
        if (hitIdx >= 0) {
          if (this.lastTeaserCardIdx !== hitIdx) {
            this.lastTeaserCardIdx = hitIdx;
            this.cardTeaser.textContent = `ⓘ ${cards[hitIdx].title || 'Suggested'}`;
          }
          this.cardTeaser.classList.remove('hidden');
        } else {
          this.lastTeaserCardIdx = -1;
          this.cardTeaser.classList.add('hidden');
        }
      }

      // Interactive End Screen in final 12 seconds
      const es = this.currentVideo?.endScreen;
      const hasEndScreen = (Array.isArray(es) && es.length > 0) || Boolean(es && !Array.isArray(es) && es.enabled);
      if (this.endScreenOverlay && hasEndScreen && !this.endScreenDismissed && dur > 15 && cur >= dur - 12) {
        if (this.endScreenOverlay.classList.contains('hidden')) {
          this.renderEndScreenOverlay();
        }
      } else if (this.endScreenOverlay && !this.endScreenOverlay.classList.contains('hidden') && (!dur || cur < dur - 12)) {
        this.endScreenOverlay.classList.add('hidden');
      }
    }

    startRenderLoops() {
      const ambCtx = this.ambientCanvas.getContext('2d');
      const specCtx = this.spectrumCanvas.getContext('2d');
      let phase = 0;

      const tick = () => {
        if (this.ambientEnabled && !this.mainVideo.paused && !this.mainVideo.classList.contains('hidden') && this.mainVideo.readyState >= 2) {
          try {
            ambCtx.drawImage(this.mainVideo, 0, 0, this.ambientCanvas.width, this.ambientCanvas.height);
          } catch {
            // ignore
          }
        }

        if (!this.audioOverlay.classList.contains('hidden')) {
          const w = this.spectrumCanvas.width;
          const h = this.spectrumCanvas.height;
          specCtx.clearRect(0, 0, w, h);
          const bars = 48;
          const barW = w / bars;
          const playing = !this.getActiveMedia().paused;
          let freqData = null;
          if (this.analyser && playing) {
            freqData = new Uint8Array(this.analyser.frequencyBinCount);
            this.analyser.getByteFrequencyData(freqData);
          }
          phase += playing ? 0.08 : 0.015;
          for (let i = 0; i < bars; i++) {
            let amp = 0.08;
            if (freqData && freqData.some((v) => v > 0)) {
              amp = Math.max(0.08, freqData[i % freqData.length] / 255);
            } else if (playing) {
              amp = 0.22 + 0.52 * Math.abs(Math.sin(phase + i * 0.33) * Math.cos(phase * 0.6 + i * 0.14));
            }
            const bh = Math.max(6, amp * (h - 10));
            const grad = specCtx.createLinearGradient(0, h - bh, 0, h);
            grad.addColorStop(0, '#ffd700');
            grad.addColorStop(1, '#ff0033');
            specCtx.fillStyle = grad;
            specCtx.beginPath();
            specCtx.roundRect(i * barW + 2, h - bh, barW - 4, bh, 3);
            specCtx.fill();
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
  }

  window.YTApp.ProPlayer = ProPlayer;
})();
