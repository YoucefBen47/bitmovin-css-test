/****************************************************************************
 * Fliika additions for Bitmovin Player UI v4 (bitmovin-player-ui 4.25.0)
 *
 * mobile-js-2026-ui4-v6.min.js = Bitmovin's stock bitmovinplayer-ui.min.js 4.25.0
 * followed by this file. Nothing inside Bitmovin's bundle is edited, so a
 * newer UI version only needs the stock file swapped.
 *
 * What it adds (same as the v3 mobile-js-2026 build):
 *  1. Tells the app when the player controls show / hide, through the custom
 *     message handler ("controlsSHow" / "controlsHide", spelling kept: the
 *     app listens for these exact names). The app shows its own buttons with
 *     the player's controls.
 *  2. Clicks on the seekbar markers don't reach the seekbar (no seeking when
 *     tapping a marker).
 *  3. Viewport: no zooming in the player page.
 *  4. (v2) The seekbar keeps moving while the controls are hidden: the
 *     trailer's inline progress line is always visible.
 *  5. (v3) The app can hide the controls: message "hideControls" (sent
 *     when the trailer goes fullscreen, so it starts clean until a tap).
 *  6-7. (v4) Seekbar preview bounds, scrubbing messages (seekStart / seekEnd).
 *  8. (v5) The app can lock the controls hidden: "lockControls" /
 *     "unlockControls" (main player, during the next-episode countdown).
 *  (v6) Unlocking while paused shows the controls.
 ****************************************************************************/
(function () {
  var playerui = window.bitmovin && window.bitmovin.playerui;

  function sendToApp(message) {
    try {
      var handler = window.bitmovin && window.bitmovin.customMessageHandler;
      if (handler) handler.sendSynchronous(message);
    } catch (e) {}
  }

  // 5. Messages from the app. The handler may not exist yet when this file
  // runs, so this is also tried again when the UI is set up (configure).
  var containers = [];
  function hideControls() {
    containers.forEach(function (container) {
      try {
        if (container.uiHideTimeout) container.uiHideTimeout.clear();
        // true: hide now (also fires onControlsHide -> "controlsHide")
        if (typeof container.hideUi === 'function') container.hideUi(true);
      } catch (e) {}
    });
  }
  function listenToApp() {
    var handler = window.bitmovin && window.bitmovin.customMessageHandler;
    if (!handler || typeof handler.on !== 'function' || handler.__fliikaOn) {
      return;
    }
    handler.__fliikaOn = true;
    handler.on('hideControls', hideControls);
  }
  listenToApp();

  // 1. Controls shown / hidden -> app. In UI v4 these events live on the
  // instance manager each UIContainer gets in configure() (the UIManager
  // the factory returns has no onControlsShow), so hook configure itself,
  // which is where the v3 build sent the same messages from.
  var UIContainer = playerui && playerui.UIContainer;
  if (UIContainer && UIContainer.prototype.configure) {
    var configure = UIContainer.prototype.configure;
    UIContainer.prototype.configure = function (player, uimanager) {
      var result = configure.apply(this, arguments);
      if (containers.indexOf(this) < 0) containers.push(this);
      listenToApp();
      // A tap on Android also sends emulated mouse events. The first tap's
      // "mouseenter" showed the controls, then its "click" on the touch
      // overlay toggled them off again (shown and hidden within ~20ms).
      // Touch screens have no hover: drop the mouse handlers and leave taps
      // to the touch overlay (tap = show / hide).
      try {
        var container = this;
        (container.userInteractionEvents || []).forEach(function (event) {
          if (/^mouse/.test(event.name)) {
            container.userInteractionEventSource.off(event.name, event.handler);
          }
        });
      } catch (e) {}
      try {
        if (uimanager && !uimanager.__fliikaControlsHooked) {
          uimanager.__fliikaControlsHooked = true;
          uimanager.onControlsShow.subscribe(function () {
            sendToApp('controlsSHow');
          });
          uimanager.onControlsHide.subscribe(function () {
            sendToApp('controlsHide');
          });
        }
      } catch (e) {
        console.warn('Fliika: controls hook failed: ' + e);
      }
      return result;
    };
  } else {
    console.warn('Fliika: playerui.UIContainer not found, controls hook off');
  }

  // 2. Seekbar markers: stop their clicks. The markers are created after this
  // runs (the v3 build looked for them right away, found nothing and threw
  // "Cannot read properties of null"), so attach once they appear.
  function guardMarkers(element) {
    if (!element || element.__fliikaGuarded) return;
    element.__fliikaGuarded = true;
    element.addEventListener('click', function (event) {
      event.stopPropagation();
    });
  }
  function guardAllMarkers() {
    var list = document.querySelectorAll('.bmpui-seekbar-markers');
    for (var i = 0; i < list.length; i++) guardMarkers(list[i]);
  }
  if (window.MutationObserver && document.documentElement) {
    new MutationObserver(guardAllMarkers).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }
  guardAllMarkers();

  // 4. Seekbar progress while the controls are hidden. UI v4 stops the
  // seekbar's smooth position updater on controls hide (and while playing
  // that updater is the only thing moving the progress; the buffer bar is
  // updated separately). The trailer's inline line is always shown, so it
  // froze ~2s after starting. Restart the updater after Bitmovin stops it.
  var SeekBar = playerui && playerui.SeekBar;
  if (SeekBar && SeekBar.prototype.configure) {
    var seekBarConfigure = SeekBar.prototype.configure;
    SeekBar.prototype.configure = function (player, uimanager) {
      var result = seekBarConfigure.apply(this, arguments);
      var seekBar = this;
      try {
        uimanager.onControlsHide.subscribe(function () {
          try {
            var updater = seekBar.smoothPlaybackPositionUpdater;
            if (
              updater &&
              !updater.isActive() &&
              player.isPlaying() &&
              !player.isLive()
            ) {
              updater.start();
            }
          } catch (e) {}
        });
      } catch (e) {
        console.warn('Fliika: seekbar hook failed: ' + e);
      }
      return result;
    };
  } else {
    console.warn('Fliika: playerui.SeekBar not found, seekbar hook off');
  }

  // 6. (v4) Seekbar preview label stays inside the seekbar's width. Stock
  // clamps it to the whole UI (the screen), so the bigger thumbnail could
  // hang past the seekbar's ends. SeekBar reads this.uiBoundingRect on every
  // move: give it the live seekbar rect instead of the cached UI rect.
  function patchSeekbarBounds() {
    var SB = playerui && playerui.SeekBar;
    if (!SB || !SB.prototype.configure || SB.__fliikaBounds) return;
    SB.__fliikaBounds = true;
    var prev = SB.prototype.configure;
    SB.prototype.configure = function (player, uimanager) {
      var result = prev.apply(this, arguments);
      var bar = this;
      try {
        if (bar.label) {
          Object.defineProperty(bar, 'uiBoundingRect', {
            configurable: true,
            get: function () {
              var el = bar.seekBar && bar.seekBar.get && bar.seekBar.get(0);
              return (el || uimanager.getUI().getDomElement().get(0)).getBoundingClientRect();
            },
            set: function () {},
          });
        }
      } catch (e) {
        console.warn('Fliika: seekbar bounds hook failed: ' + e);
      }
      return result;
    };
  }
  patchSeekbarBounds();

  // 7. (v4) Scrubbing: tell the app when a swipe on the seekbar starts / ends
  // ("seekStart" / "seekEnd") and mark the UI with .fliika-scrubbing, so the
  // CSS fades everything but the seekbar. The end comes from the seekbar's
  // onSeeked, with the finger lifting (touchend / touchcancel) as a backup.
  var scrubbing = false;
  var scrubContainers = [];
  function setScrubbing(on) {
    if (scrubbing === on) return;
    scrubbing = on;
    scrubContainers.forEach(function (c) {
      try {
        var el = c.getDomElement().get(0);
        if (el) el.classList[on ? 'add' : 'remove']('fliika-scrubbing');
      } catch (e) {}
    });
    sendToApp(on ? 'seekStart' : 'seekEnd');
  }
  ['touchend', 'touchcancel'].forEach(function (name) {
    document.addEventListener(name, function () { setScrubbing(false); }, true);
  });
  var SeekBarScrub = playerui && playerui.SeekBar;
  if (SeekBarScrub && SeekBarScrub.prototype.configure) {
    var scrubPrev = SeekBarScrub.prototype.configure;
    SeekBarScrub.prototype.configure = function (player, uimanager) {
      var result = scrubPrev.apply(this, arguments);
      try {
        if (this.label) {
          var ui = uimanager.getUI();
          if (scrubContainers.indexOf(ui) < 0) scrubContainers.push(ui);
          this.onSeek.subscribe(function () { setScrubbing(true); });
          this.onSeeked.subscribe(function () { setScrubbing(false); });
        }
      } catch (e) {
        console.warn('Fliika: scrub hook failed: ' + e);
      }
      return result;
    };
  }

  // 3. Viewport
  if (document.head) {
    var meta = document.createElement('meta');
    meta.name = 'viewport';
    meta.content =
      'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no';
    document.head.appendChild(meta);
  }
})();

(function () {
  // 8. (v5) Lock: "lockControls" hides the controls and keeps them hidden
  // (taps, pause, seek don't bring them back) until "unlockControls". Sent
  // by the main player while the Watch Credits / Next Episode countdown
  // shows. UI v4 sets showUi on each container in configure() and every
  // internal caller (taps, paused state, focus) looks it up at call time, so
  // wrapping it after configure blocks them all. A lock that comes in while
  // the seekbar is swiped waits for the finger to lift, so the seekbar
  // doesn't vanish mid-drag.
  var playerui = window.bitmovin && window.bitmovin.playerui;
  var locked = false;
  var pendingLock = false;
  var lockContainers = [];
  function hideAll() {
    lockContainers.forEach(function (c) {
      try {
        if (c.uiHideTimeout) c.uiHideTimeout.clear();
        if (typeof c.hideUi === 'function') c.hideUi(true);
      } catch (e) {}
    });
  }
  function isScrubbing() {
    return !!document.querySelector('.fliika-scrubbing');
  }
  function lockControls() {
    if (isScrubbing()) {
      pendingLock = true;
      return;
    }
    locked = true;
    hideAll();
  }
  function unlockControls() {
    pendingLock = false;
    locked = false;
    // (v6) Paused while locked (headphones, a call, the app in the
    // background): Bitmovin's own "paused -> show the controls" was blocked
    // by the lock and won't come again, so show them now. Paused keeps them
    // up (Bitmovin's hidingPrevented).
    lockContainers.forEach(function (c) {
      try {
        var p = c.__fliikaPlayer;
        if (p && typeof p.isPaused === 'function' && p.isPaused()) {
          c.showUi();
        }
      } catch (e) {}
    });
  }
  ['touchend', 'touchcancel'].forEach(function (name) {
    document.addEventListener(
      name,
      function () {
        if (!pendingLock) return;
        // after the scrub handler (also on touchend) clears the class
        setTimeout(function () {
          if (!pendingLock) return;
          pendingLock = false;
          locked = true;
          hideAll();
        }, 0);
      },
      true,
    );
  });
  function listenForLock() {
    var handler = window.bitmovin && window.bitmovin.customMessageHandler;
    if (!handler || typeof handler.on !== 'function' || handler.__fliikaLockOn) {
      return;
    }
    handler.__fliikaLockOn = true;
    handler.on('lockControls', lockControls);
    handler.on('unlockControls', unlockControls);
  }
  listenForLock();
  var UIContainer = playerui && playerui.UIContainer;
  if (UIContainer && UIContainer.prototype.configure) {
    var lockPrev = UIContainer.prototype.configure;
    UIContainer.prototype.configure = function (player) {
      var result = lockPrev.apply(this, arguments);
      var c = this;
      c.__fliikaPlayer = player;
      if (lockContainers.indexOf(c) < 0) lockContainers.push(c);
      try {
        var show = c.showUi;
        if (typeof show === 'function' && !show.__fliikaLock) {
          c.showUi = function () {
            if (!locked) return show.apply(c, arguments);
          };
          c.showUi.__fliikaLock = true;
        }
      } catch (e) {
        console.warn('Fliika: lock hook failed: ' + e);
      }
      listenForLock();
      return result;
    };
  } else {
    console.warn('Fliika: playerui.UIContainer not found, lock off');
  }
})();
