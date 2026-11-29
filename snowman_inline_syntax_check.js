
  (function () {
    'use strict';

    /* =========================================================================
       1. CONSTANTS & PURE PHYSICS / RULES ENGINE
       ========================================================================= */
    const WORLD_W = 360;
    const WORLD_H = 600;
    const SEED_X = 180;
    const SEED_Y = 38;
    const SEED_R = 38;

    const CRANE_MIN_X = 40;
    const CRANE_MAX_X = 320;
    const HELD_GAP = 105;
    const CAMERA_OFFSET = 265;
    const GRAVITY = 1100;

    const FIXED_DT = 1 / 60;
    const MAX_FRAME_DT = 0.10;
    const MAX_STEPS_PER_FRAME = 6;
    const SETTLE_DURATION = 0.24;
    const REWARD_DURATION = 1.0;

    const MISS_STACK_DURATION = 0.32;
    const MISS_STACK_REDUCED_DURATION = 0.14;
    const MISS_GROUND_DURATION = 0.20;
    const MISS_GROUND_REDUCED_DURATION = 0.10;

    const GRADE_EPS = 1e-6;
    const CONTACT_EPS = 1e-9;
    const PRUNE_PADDING = 68;

    const MAX_BACKING_PIXELS = 1250000;
    const NORMAL_DPR_CAP = 2;
    const REDUCED_DPR_CAP = 1.25;
    const NORMAL_MAX_FLAKES = 36;
    const REDUCED_MAX_FLAKES = 16;
    const NORMAL_MAX_PARTICLES = 32;
    const REDUCED_MAX_PARTICLES = 12;

    const STORAGE_BEST_KEY = 'snowman_builder_stack_best_v1';
    const STORAGE_MUTE_KEY = 'snowman_builder_stack_mute_v1';

    const GROUP_PALETTES = [
      { scarfA: '#dc2626', scarfB: '#fef2f2', hat: '#1e293b', band: '#f59e0b', pom: '#fef2f2' },
      { scarfA: '#15803d', scarfB: '#fef9c3', hat: '#7f1d1d', band: '#fbbf24', pom: '#fef9c3' },
      { scarfA: '#1d4ed8', scarfB: '#e0f2fe', hat: '#312e81', band: '#f43f5e', pom: '#e0f2fe' },
      { scarfA: '#9333ea', scarfB: '#fdf4ff', hat: '#1e3a5f', band: '#38bdf8', pom: '#fdf4ff' }
    ];

    function worldToScreenY(worldY, cameraBottom) {
      return WORLD_H - (worldY - cameraBottom);
    }

    function computeCraneSpeed(height) {
      return Math.min(220, 100 + 5 * height);
    }

    function computeActiveRadius(height) {
      return Math.max(24, 34 - Math.floor(height / 3));
    }

    function computeTopSurface(ball) {
      return ball.y + ball.r;
    }

    function computeHeldY(topSurface, activeRadius) {
      return topSurface + activeRadius + HELD_GAP;
    }

    function computeCameraTarget(topSurface) {
      return topSurface - CAMERA_OFFSET;
    }

    function advanceCrane(x, dir, speed, dt) {
      let nx = x + dir * speed * dt;
      let ndir = dir;
      let guard = 0;
      while ((nx < CRANE_MIN_X || nx > CRANE_MAX_X) && guard < 12) {
        if (nx > CRANE_MAX_X) {
          nx = CRANE_MAX_X - (nx - CRANE_MAX_X);
          ndir = -1;
        } else if (nx < CRANE_MIN_X) {
          nx = CRANE_MIN_X + (CRANE_MIN_X - nx);
          ndir = 1;
        }
        guard++;
      }
      if (nx < CRANE_MIN_X) nx = CRANE_MIN_X;
      if (nx > CRANE_MAX_X) nx = CRANE_MAX_X;
      return { x: nx, dir: ndir };
    }

    function nextCraneStartAfterSuccess(releaseX, prevDir) {
      let x = Math.max(CRANE_MIN_X, Math.min(CRANE_MAX_X, releaseX));
      let dir = prevDir >= 0 ? 1 : -1;
      if (x <= CRANE_MIN_X + CONTACT_EPS) {
        x = CRANE_MIN_X;
        dir = 1;
      } else if (x >= CRANE_MAX_X - CONTACT_EPS) {
        x = CRANE_MAX_X;
        dir = -1;
      }
      return { x: x, dir: dir };
    }

    function continueCraneStart(topBallX) {
      const x = Math.max(CRANE_MIN_X, Math.min(CRANE_MAX_X, topBallX));
      const distLeft = x - CRANE_MIN_X;
      const distRight = CRANE_MAX_X - x;
      const dir = distRight >= distLeft ? 1 : -1;
      return { x: x, dir: dir };
    }

    function gradeRatio(ratio) {
      if (ratio <= 0.10 + GRADE_EPS) return 'perfect';
      if (ratio <= 0.30 + GRADE_EPS) return 'good';
      if (ratio <= 0.58 + GRADE_EPS) return 'risky';
      return 'miss';
    }

    function computeDropOutcome(stack, releaseX, activeRadius, cameraBottom) {
      const groundY = activeRadius;
      const offscreenY = cameraBottom - activeRadius;
      const missStopY = Math.max(groundY, offscreenY);
      const baseMissKind = groundY >= offscreenY ? 'ground' : 'offscreen';

      const topBall = stack[stack.length - 1];
      let bestY = -Infinity;
      let bestBall = null;
      let bestIsTop = false;
      let bestD = 0;
      let bestS = 1;

      for (let i = 0; i < stack.length; i++) {
        const b = stack[i];
        const d = Math.abs(releaseX - b.x);
        const S = b.r + activeRadius;
        if (d <= S + CONTACT_EPS) {
          const under = Math.max(0, S * S - d * d);
          const cy = b.y + Math.sqrt(under);
          if (cy >= missStopY - CONTACT_EPS) {
            const isTop = b === topBall;
            const higher = cy > bestY + CONTACT_EPS;
            const exactTiePreferTop = Math.abs(cy - bestY) <= CONTACT_EPS && isTop && !bestIsTop;
            if (higher || exactTiePreferTop) {
              bestY = cy;
              bestBall = b;
              bestIsTop = isTop;
              bestD = d;
              bestS = S;
            }
          }
        }
      }

      if (!bestBall) {
        return {
          stopY: missStopY,
          success: false,
          grade: 'miss',
          missKind: baseMissKind,
          struckBall: null,
          ratio: Infinity
        };
      }

      const ratio = bestD / bestS;
      if (bestIsTop) {
        const grade = gradeRatio(ratio);
        if (grade !== 'miss') {
          return {
            stopY: bestY,
            success: true,
            grade: grade,
            missKind: null,
            struckBall: bestBall,
            ratio: ratio
          };
        }
      }

      return {
        stopY: bestY,
        success: false,
        grade: 'miss',
        missKind: 'stack',
        struckBall: bestBall,
        ratio: ratio
      };
    }

    function pruneStackBalls(stack, cameraBottom, height) {
      if (stack.length <= 1) return stack;
      const cutoff = cameraBottom - PRUNE_PADDING;
      const topIndex = stack.length - 1;
      // Preserve current support and recent placements needed for an active or in-progress decoration group
      const remainder = height % 3;
      const keepRecentCount = Math.max(1, remainder === 0 ? 3 : remainder);
      const minKeepIndex = Math.max(0, stack.length - keepRecentCount);

      const kept = [];
      for (let i = 0; i < stack.length; i++) {
        const b = stack[i];
        const highestPoint = b.y + b.r;
        if (i >= minKeepIndex || i === topIndex || highestPoint >= cutoff) {
          kept.push(b);
        }
      }
      return kept;
    }

    function parseSafeBestScore(raw) {
      if (typeof raw !== 'string') return 0;
      const trimmed = raw.trim();
      if (!/^\d+$/.test(trimmed)) return 0;
      const num = Number(trimmed);
      if (!Number.isSafeInteger(num) || num < 0) return 0;
      return num;
    }

    function easeOutCubic(t) {
      const c = Math.max(0, Math.min(1, t));
      const inv = 1 - c;
      return 1 - inv * inv * inv;
    }

    function easeOutBack(t) {
      const c = Math.max(0, Math.min(1, t));
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
    }

    /* =========================================================================
       2. STORAGE (BEST SCORE & MUTE PREFERENCE WITH SAFE FALLBACK)
       ========================================================================= */
    function readBestScore(storageObj) {
      try {
        const s = storageObj || (typeof localStorage !== 'undefined' ? localStorage : null);
        if (!s) return 0;
        return parseSafeBestScore(s.getItem(STORAGE_BEST_KEY));
      } catch (_) {
        return 0;
      }
    }

    function writeBestScore(value, storageObj) {
      if (!Number.isSafeInteger(value) || value < 0) return false;
      try {
        const s = storageObj || (typeof localStorage !== 'undefined' ? localStorage : null);
        if (!s) return false;
        const storedBest = readBestScore(s);
        const merged = Math.max(storedBest, value);
        s.setItem(STORAGE_BEST_KEY, String(merged));
        return true;
      } catch (_) {
        return false;
      }
    }

    function persistBestScore(candidate, storageObj) {
      const safeCandidate = (Number.isSafeInteger(candidate) && candidate >= 0) ? candidate : 0;
      const storedBest = readBestScore(storageObj);
      const merged = Math.max(storedBest, safeCandidate);
      writeBestScore(merged, storageObj);
      return merged;
    }

    function readMutePref(storageObj) {
      try {
        const s = storageObj || (typeof localStorage !== 'undefined' ? localStorage : null);
        if (!s) return false;
        return s.getItem(STORAGE_MUTE_KEY) === '1';
      } catch (_) {
        return false;
      }
    }

    function writeMutePref(muted, storageObj) {
      try {
        const s = storageObj || (typeof localStorage !== 'undefined' ? localStorage : null);
        if (!s) return false;
        s.setItem(STORAGE_MUTE_KEY, muted ? '1' : '0');
        return true;
      } catch (_) {
        return false;
      }
    }

    /* =========================================================================
       3. GAME STATE MACHINE FACTORY (PURE SIMULATION CORE)
       ========================================================================= */
    function createInitialRun(bestScore) {
      const seed = {
        id: 0,
        x: SEED_X,
        y: SEED_Y,
        r: SEED_R,
        isSeed: true,
        decor: null,
        squashTimer: 0,
        squashDur: SETTLE_DURATION
      };
      const topSurface = computeTopSurface(seed);
      const activeRadius = computeActiveRadius(0);
      const craneSpeed = computeCraneSpeed(0);
      return {
        state: 'title',
        paused: false,
        nextBallId: 1,
        stack: [seed],
        height: 0,
        score: 0,
        bonusCount: 0,
        bestScore: bestScore || 0,
        continueUsed: false,
        groupsCompleted: 0,
        cameraBottom: computeCameraTarget(topSurface),
        camStart: computeCameraTarget(topSurface),
        camTarget: computeCameraTarget(topSurface),
        settleElapsed: 0,

        craneX: CRANE_MIN_X,
        craneDir: 1,
        craneSpeed: craneSpeed,
        activeRadius: activeRadius,
        heldY: computeHeldY(topSurface, activeRadius),
        lastReleaseX: CRANE_MIN_X,
        lastReleaseDir: 1,

        falling: null,
        missAnim: null,
        rewardElapsed: 0,
        lastMissReason: '',
        feedback: null,
        titleTime: 0
      };
    }

    function resetRunForPlay(game) {
      const fresh = createInitialRun(game.bestScore);
      fresh.state = 'aiming';
      Object.assign(game, fresh);
      return game;
    }

    function beginDrop(game) {
      if (game.state !== 'aiming' || game.paused) return false;
      const releaseX = game.craneX;
      const outcome = computeDropOutcome(game.stack, releaseX, game.activeRadius, game.cameraBottom);
      game.lastReleaseX = releaseX;
      game.lastReleaseDir = game.craneDir;
      game.state = 'falling';
      game.falling = {
        x: releaseX,
        y: game.heldY,
        r: game.activeRadius,
        vy: 0,
        outcome: outcome
      };
      return true;
    }

    function beginContinue(game) {
      if (game.state !== 'gameover' || game.continueUsed || game.paused) return false;
      game.continueUsed = true;
      game.missAnim = null;
      game.falling = null;
      game.rewardElapsed = 0;
      game.state = 'reward';
      return true;
    }

    function stepSimulation(game, dt, opts) {
      const reducedMotion = !!(opts && opts.reducedMotion);
      const events = [];

      if (game.paused) return events;

      // Advance decorative reveal animations & feedback even across transitions
      for (let i = 0; i < game.stack.length; i++) {
        const b = game.stack[i];
        if (b.decor && b.decor.revealT < 1) {
          b.decor.revealT = Math.min(1, b.decor.revealT + dt / (reducedMotion ? 0.14 : 0.34));
        }
        if (b.squashTimer > 0) {
          b.squashTimer = Math.max(0, b.squashTimer - dt);
        }
      }

      if (game.feedback) {
        game.feedback.elapsed += dt;
        if (game.feedback.elapsed >= game.feedback.duration) {
          game.feedback = null;
        }
      }

      if (game.state === 'title') {
        game.titleTime += dt;
        return events;
      }

      if (game.state === 'aiming') {
        const next = advanceCrane(game.craneX, game.craneDir, game.craneSpeed, dt);
        game.craneX = next.x;
        game.craneDir = next.dir;
        return events;
      }

      if (game.state === 'falling' && game.falling) {
        const f = game.falling;
        f.y -= f.vy * dt + 0.5 * GRAVITY * dt * dt;
        f.vy += GRAVITY * dt;

        if (f.y <= f.outcome.stopY) {
          f.y = f.outcome.stopY;
          const out = f.outcome;
          if (out.success) {
            const placed = {
              id: game.nextBallId++,
              x: f.x,
              y: out.stopY,
              r: f.r,
              isSeed: false,
              decor: null,
              squashTimer: SETTLE_DURATION,
              squashDur: SETTLE_DURATION
            };
            game.stack.push(placed);
            game.height += 1;
            const isPerfect = out.grade === 'perfect';
            game.score += isPerfect ? 2 : 1;
            if (isPerfect) game.bonusCount += 1;

            let newBest = false;
            if (game.score > game.bestScore) {
              game.bestScore = game.score;
              newBest = true;
            }

            let decoratedGroup = null;
            if (game.height > 0 && game.height % 3 === 0) {
              const groupIdx = game.groupsCompleted++;
              const palette = GROUP_PALETTES[groupIdx % GROUP_PALETTES.length];
              const len = game.stack.length;
              const bottomBall = game.stack[len - 3];
              const midBall = game.stack[len - 2];
              const headBall = game.stack[len - 1];
              if (bottomBall && !bottomBall.isSeed && midBall && headBall) {
                bottomBall.decor = { role: 'bottom', groupIdx: groupIdx, palette: palette, revealT: 0 };
                midBall.decor = { role: 'middle', groupIdx: groupIdx, palette: palette, revealT: 0 };
                headBall.decor = { role: 'head', groupIdx: groupIdx, palette: palette, revealT: 0, hatTilt: groupIdx % 2 === 0 ? -0.18 : 0.18 };
                decoratedGroup = [bottomBall, midBall, headBall];
              }
            }

            game.feedback = {
              grade: out.grade,
              title: isPerfect ? 'Perfect Drop' : (out.grade === 'good' ? 'Good' : 'Risky'),
              sub: isPerfect ? '+1 bonus' : '',
              x: placed.x,
              y: placed.y + placed.r + 16,
              elapsed: 0,
              duration: isPerfect ? 1.05 : 0.78
            };

            const newTopSurface = computeTopSurface(placed);
            game.camStart = game.cameraBottom;
            game.camTarget = computeCameraTarget(newTopSurface);
            game.settleElapsed = 0;
            game.falling = null;
            game.state = 'settling';

            events.push({
              type: 'land',
              grade: out.grade,
              ball: placed,
              newBest: newBest,
              decoratedGroup: decoratedGroup
            });
          } else {
            // Miss!
            game.falling = null;
            if (out.missKind === 'offscreen') {
              game.lastMissReason = 'Your snowball sailed past the tower.';
              game.state = 'gameover';
              events.push({ type: 'miss', kind: 'offscreen', x: f.x, y: out.stopY, r: f.r });
              events.push({ type: 'gameover' });
            } else if (out.missKind === 'ground') {
              game.lastMissReason = 'Your snowball hit the snowy ground.';
              const dur = reducedMotion ? MISS_GROUND_REDUCED_DURATION : MISS_GROUND_DURATION;
              game.missAnim = {
                kind: 'ground',
                x: f.x,
                y: out.stopY,
                r: f.r,
                elapsed: 0,
                duration: dur
              };
              game.state = 'miss';
              events.push({ type: 'miss', kind: 'ground', x: f.x, y: out.stopY, r: f.r });
            } else {
              // Stack reject (over 0.58 on top ball or struck a lower ball)
              game.lastMissReason = out.struckBall === game.stack[game.stack.length - 1]
                ? 'Too far off-center — the snowball slipped away.'
                : 'Your snowball clipped a lower snowball.';
              const struckX = out.struckBall ? out.struckBall.x : SEED_X;
              let dirX;
              if (Math.abs(f.x - struckX) <= CONTACT_EPS) {
                dirX = f.x <= (CRANE_MIN_X + CRANE_MAX_X) * 0.5 ? -1 : 1;
              } else {
                dirX = f.x > struckX ? 1 : -1;
              }
              const dur = reducedMotion ? MISS_STACK_REDUCED_DURATION : MISS_STACK_DURATION;
              game.missAnim = {
                kind: 'stack',
                x: f.x,
                y: out.stopY,
                r: f.r,
                dirX: dirX,
                vx: dirX * (reducedMotion ? 75 : 135),
                vy: reducedMotion ? -80 : -110,
                elapsed: 0,
                duration: dur,
                trailAccum: 0
              };
              game.state = 'miss';
              events.push({ type: 'miss', kind: 'stack', x: f.x, y: out.stopY, r: f.r, dirX: dirX });
            }
          }
        }
        return events;
      }

      if (game.state === 'settling') {
        game.settleElapsed += dt;
        const t = Math.min(1, game.settleElapsed / SETTLE_DURATION);
        const eased = easeOutCubic(t);
        game.cameraBottom = game.camStart + (game.camTarget - game.camStart) * eased;

        if (game.settleElapsed >= SETTLE_DURATION) {
          game.cameraBottom = game.camTarget;
          const topBall = game.stack[game.stack.length - 1];
          topBall.squashTimer = 0;

          game.stack = pruneStackBalls(game.stack, game.cameraBottom, game.height);

          const nextR = computeActiveRadius(game.height);
          const nextSpeed = computeCraneSpeed(game.height);
          const craneStart = nextCraneStartAfterSuccess(game.lastReleaseX, game.lastReleaseDir);
          const topSurface = computeTopSurface(game.stack[game.stack.length - 1]);

          game.activeRadius = nextR;
          game.craneSpeed = nextSpeed;
          game.craneX = craneStart.x;
          game.craneDir = craneStart.dir;
          game.heldY = computeHeldY(topSurface, nextR);
          game.state = 'aiming';
          events.push({ type: 'settled' });
        }
        return events;
      }

      if (game.state === 'miss' && game.missAnim) {
        const m = game.missAnim;
        m.elapsed += dt;
        if (m.kind === 'stack') {
          m.x += m.vx * dt;
          m.vy -= 560 * dt;
          m.y += m.vy * dt;
          m.trailAccum += dt;
          if (m.trailAccum >= 0.045) {
            m.trailAccum = 0;
            events.push({ type: 'miss-trail', x: m.x, y: m.y, r: m.r });
          }
        }
        if (m.elapsed >= m.duration) {
          game.missAnim = null;
          game.state = 'gameover';
          events.push({ type: 'gameover' });
        }
        return events;
      }

      if (game.state === 'reward') {
        game.rewardElapsed += dt;
        if (game.rewardElapsed >= REWARD_DURATION) {
          const topBall = game.stack[game.stack.length - 1];
          const topSurface = computeTopSurface(topBall);
          const nextR = computeActiveRadius(game.height);
          const nextSpeed = computeCraneSpeed(game.height);
          const craneStart = continueCraneStart(topBall.x);

          game.activeRadius = nextR;
          game.craneSpeed = nextSpeed;
          game.craneX = craneStart.x;
          game.craneDir = craneStart.dir;
          game.heldY = computeHeldY(topSurface, nextR);
          game.rewardElapsed = 0;
          game.state = 'aiming';
          events.push({ type: 'reward-complete' });
        }
        return events;
      }

      return events;
    }

    /* =========================================================================
       4. ADAPTIVE PERFORMANCE MONITOR (PURE TRACKER)
       ========================================================================= */
    function createPerfMonitor() {
      return {
        reducedQuality: false,
        windowMs: 0,
        windowFrames: 0,
        slowWindows: 0,
        skipNextSample: false
      };
    }

    function resetPerfWindow(perf, resetStreak) {
      perf.windowMs = 0;
      perf.windowFrames = 0;
      if (resetStreak) {
        perf.slowWindows = 0;
      }
    }

    function resetPerfAfterInterruption(perf) {
      resetPerfWindow(perf, true);
      perf.skipNextSample = true;
    }

    function samplePerfFrame(perf, frameMs, isForegroundPlay, isInterrupted) {
      if (perf.reducedQuality) return false;
      if (!isForegroundPlay) {
        resetPerfAfterInterruption(perf);
        return false;
      }
      if (isInterrupted || perf.skipNextSample) {
        perf.skipNextSample = false;
        resetPerfWindow(perf, true);
        return false;
      }
      if (!Number.isFinite(frameMs) || frameMs <= 0) {
        return false;
      }
      perf.windowMs += frameMs;
      perf.windowFrames += 1;
      if (perf.windowMs >= 1000) {
        const avg = perf.windowMs / perf.windowFrames;
        if (avg > 22) {
          perf.slowWindows += 1;
          if (perf.slowWindows >= 2) {
            perf.reducedQuality = true;
            resetPerfWindow(perf, true);
            return true;
          }
        } else {
          perf.slowWindows = 0;
        }
        resetPerfWindow(perf, false);
      }
      return false;
    }

    /* Expose pure engine strictly for automated unit testing when hook is present */
    if (typeof globalThis !== 'undefined' && globalThis.__SNOWMAN_EXPORT__) {
      Object.assign(globalThis.__SNOWMAN_EXPORT__, {
        WORLD_W, WORLD_H, SEED_X, SEED_Y, SEED_R,
        CRANE_MIN_X, CRANE_MAX_X, HELD_GAP, CAMERA_OFFSET, GRAVITY,
        FIXED_DT, SETTLE_DURATION, REWARD_DURATION, PRUNE_PADDING,
        STORAGE_BEST_KEY, STORAGE_MUTE_KEY,
        worldToScreenY, computeCraneSpeed, computeActiveRadius,
        computeTopSurface, computeHeldY, computeCameraTarget,
        advanceCrane, nextCraneStartAfterSuccess, continueCraneStart,
        gradeRatio, computeDropOutcome, pruneStackBalls, parseSafeBestScore,
        readBestScore, writeBestScore, persistBestScore, readMutePref, writeMutePref,
        createInitialRun, resetRunForPlay, beginDrop, beginContinue,
        stepSimulation, createPerfMonitor, resetPerfWindow, resetPerfAfterInterruption, samplePerfFrame
      });
      return;
    }

    /* =========================================================================
       5. SYNTHESIZED WEB AUDIO ENGINE
       ========================================================================= */
    const audio = {
      ctx: null,
      muted: readMutePref(),
      noiseBuffer: null,

      ensureContext: function () {
        if (this.muted) return null;
        try {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          if (!AudioCtx) return null;
          if (!this.ctx) {
            this.ctx = new AudioCtx();
          }
          if (this.ctx.state === 'suspended') {
            const p = this.ctx.resume();
            if (p && typeof p.catch === 'function') p.catch(function () {});
          }
          if (!this.noiseBuffer && this.ctx) {
            const len = Math.floor(this.ctx.sampleRate * 0.25);
            const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
            const data = buf.getChannelData(0);
            let s = 1337;
            for (let i = 0; i < len; i++) {
              s = (s * 16807) % 2147483647;
              data[i] = (s / 2147483647) * 2 - 1;
            }
            this.noiseBuffer = buf;
          }
          return this.ctx;
        } catch (_) {
          return null;
        }
      },

      setMuted: function (m) {
        this.muted = !!m;
        writeMutePref(this.muted);
      },

      tone: function (freqStart, freqEnd, duration, type, peakGain, delay) {
        if (this.muted) return;
        const ctx = this.ensureContext();
        if (!ctx) return;
        try {
          const now = ctx.currentTime + (delay || 0);
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = type || 'sine';
          osc.frequency.setValueAtTime(freqStart, now);
          if (freqEnd !== freqStart) {
            osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
          }
          gain.gain.setValueAtTime(0.0001, now);
          gain.gain.linearRampToValueAtTime(peakGain, now + 0.012);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.onended = function () {
            try { osc.disconnect(); gain.disconnect(); } catch (_) {}
          };
          osc.start(now);
          osc.stop(now + duration + 0.02);
        } catch (_) {}
      },

      snowPuff: function (duration, cutoff, peakGain, delay) {
        if (this.muted) return;
        const ctx = this.ensureContext();
        if (!ctx || !this.noiseBuffer) return;
        try {
          const now = ctx.currentTime + (delay || 0);
          const src = ctx.createBufferSource();
          src.buffer = this.noiseBuffer;
          const filter = ctx.createBiquadFilter();
          filter.type = 'lowpass';
          filter.frequency.setValueAtTime(cutoff, now);
          filter.frequency.exponentialRampToValueAtTime(220, now + duration);
          const gain = ctx.createGain();
          gain.gain.setValueAtTime(0.0001, now);
          gain.gain.linearRampToValueAtTime(peakGain, now + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
          src.connect(filter);
          filter.connect(gain);
          gain.connect(ctx.destination);
          src.onended = function () {
            try { src.disconnect(); filter.disconnect(); gain.disconnect(); } catch (_) {}
          };
          src.start(now);
          src.stop(now + duration + 0.02);
        } catch (_) {}
      },

      playDrop: function () {
        this.tone(420, 210, 0.09, 'triangle', 0.09, 0);
      },

      playLand: function (grade) {
        this.snowPuff(0.11, 950, 0.14, 0);
        if (grade === 'perfect') {
          this.tone(180, 95, 0.11, 'sine', 0.13, 0);
          this.tone(880, 880, 0.16, 'sine', 0.09, 0.015);
          this.tone(1318.5, 1318.5, 0.24, 'triangle', 0.08, 0.075);
        } else if (grade === 'good') {
          this.tone(190, 105, 0.12, 'sine', 0.13, 0);
          this.tone(523.25, 587.33, 0.11, 'triangle', 0.06, 0.02);
        } else {
          this.tone(160, 88, 0.15, 'sine', 0.13, 0);
          this.tone(330, 294, 0.12, 'triangle', 0.055, 0.02);
        }
      },

      playSnowmanComplete: function () {
        const notes = [523.25, 659.25, 783.99, 1046.5];
        for (let i = 0; i < notes.length; i++) {
          this.tone(notes[i], notes[i], 0.24, 'triangle', 0.085, i * 0.065);
        }
      },

      playMiss: function (kind) {
        if (kind === 'ground') {
          this.snowPuff(0.18, 700, 0.18, 0);
        }
        this.tone(240, 110, 0.26, 'sawtooth', 0.065, 0);
        this.tone(180, 86, 0.28, 'sine', 0.10, 0.04);
      },

      playClick: function () {
        this.tone(520, 620, 0.055, 'triangle', 0.06, 0);
      }
    };

    /* =========================================================================
       6. CACHED PROCEDURAL ARTWORK & POOLED PARTICLES
       ========================================================================= */
    function makeOffscreen(w, h) {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      return c;
    }

    function createArtCache() {
      const cache = {};

      // 1. Cached Twilight Sky Backdrop (360 x 600)
      const sky = makeOffscreen(WORLD_W, WORLD_H);
      const sctx = sky.getContext('2d');
      const skyGrad = sctx.createLinearGradient(0, 0, 0, WORLD_H);
      skyGrad.addColorStop(0, '#071024');
      skyGrad.addColorStop(0.32, '#102246');
      skyGrad.addColorStop(0.68, '#1d3763');
      skyGrad.addColorStop(1, '#2b4d7c');
      sctx.fillStyle = skyGrad;
      sctx.fillRect(0, 0, WORLD_W, WORLD_H);

      // Subtle aurora veil near top
      const aurora = sctx.createRadialGradient(130, 120, 12, 160, 130, 220);
      aurora.addColorStop(0, 'rgba(94, 234, 212, 0.09)');
      aurora.addColorStop(0.55, 'rgba(56, 189, 248, 0.05)');
      aurora.addColorStop(1, 'rgba(56, 189, 248, 0)');
      sctx.fillStyle = aurora;
      sctx.fillRect(0, 0, WORLD_W, 340);

      // Sparse seeded stars
      let seed = 4219;
      function rand() {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      }
      for (let i = 0; i < 42; i++) {
        const sx = 10 + rand() * (WORLD_W - 20);
        const sy = 14 + rand() * 340;
        const sr = 0.6 + rand() * 1.15;
        const sa = 0.25 + rand() * 0.62;
        sctx.fillStyle = 'rgba(226, 240, 255, ' + sa.toFixed(2) + ')';
        sctx.beginPath();
        sctx.arc(sx, sy, sr, 0, Math.PI * 2);
        sctx.fill();
      }
      cache.sky = sky;

      // 2. Cached Moon + Soft Halo Sprite (160 x 160)
      const moon = makeOffscreen(160, 160);
      const mctx = moon.getContext('2d');
      const halo = mctx.createRadialGradient(80, 80, 16, 80, 80, 76);
      halo.addColorStop(0, 'rgba(224, 242, 254, 0.36)');
      halo.addColorStop(0.45, 'rgba(186, 224, 255, 0.14)');
      halo.addColorStop(1, 'rgba(186, 224, 255, 0)');
      mctx.fillStyle = halo;
      mctx.beginPath();
      mctx.arc(80, 80, 76, 0, Math.PI * 2);
      mctx.fill();

      const disc = mctx.createRadialGradient(73, 73, 4, 80, 80, 23);
      disc.addColorStop(0, '#fffef7');
      disc.addColorStop(0.75, '#e8f4ff');
      disc.addColorStop(1, '#c3ddf7');
      mctx.fillStyle = disc;
      mctx.beginPath();
      mctx.arc(80, 80, 22, 0, Math.PI * 2);
      mctx.fill();

      // Subtle moon craters
      mctx.fillStyle = 'rgba(148, 178, 212, 0.22)';
      mctx.beginPath(); mctx.arc(87, 76, 4.2, 0, Math.PI * 2); mctx.fill();
      mctx.beginPath(); mctx.arc(76, 88, 3.0, 0, Math.PI * 2); mctx.fill();
      mctx.beginPath(); mctx.arc(89, 88, 2.2, 0, Math.PI * 2); mctx.fill();
      cache.moon = moon;

      // 3. Cached Distant Mountain Ridge Layer (360 x 220)
      const farHills = makeOffscreen(WORLD_W, 220);
      const fctx = farHills.getContext('2d');
      fctx.fillStyle = '#152a4e';
      fctx.beginPath();
      fctx.moveTo(0, 220);
      fctx.lineTo(0, 118);
      fctx.quadraticCurveTo(64, 52, 130, 96);
      fctx.quadraticCurveTo(192, 42, 260, 88);
      fctx.quadraticCurveTo(315, 58, 360, 96);
      fctx.lineTo(360, 220);
      fctx.closePath();
      fctx.fill();

      // Moonlit snow ridge trim
      fctx.strokeStyle = 'rgba(191, 219, 254, 0.22)';
      fctx.lineWidth = 2;
      fctx.beginPath();
      fctx.moveTo(0, 118);
      fctx.quadraticCurveTo(64, 52, 130, 96);
      fctx.quadraticCurveTo(192, 42, 260, 88);
      fctx.quadraticCurveTo(315, 58, 360, 96);
      fctx.stroke();
      cache.farHills = farHills;

      // 4. Cached Midground Hills & Pine Silhouettes (360 x 240)
      const midHills = makeOffscreen(WORLD_W, 240);
      const pctx = midHills.getContext('2d');
      pctx.fillStyle = '#0f203d';
      pctx.beginPath();
      pctx.moveTo(0, 240);
      pctx.lineTo(0, 134);
      pctx.quadraticCurveTo(95, 92, 195, 132);
      pctx.quadraticCurveTo(285, 94, 360, 126);
      pctx.lineTo(360, 240);
      pctx.closePath();
      pctx.fill();

      function drawPine(ctx, x, baseY, h, w, color) {
        ctx.fillStyle = color;
        for (let tier = 0; tier < 3; tier++) {
          const ty = baseY - h * (0.28 + tier * 0.27);
          const tw = w * (1 - tier * 0.22);
          const th = h * 0.42;
          ctx.beginPath();
          ctx.moveTo(x, ty - th);
          ctx.lineTo(x - tw * 0.5, ty);
          ctx.lineTo(x + tw * 0.5, ty);
          ctx.closePath();
          ctx.fill();
        }
        ctx.fillRect(x - 1.5, baseY - h * 0.28, 3, h * 0.3);
      }

      const pines = [
        [24, 128, 42, 20], [52, 118, 52, 24], [84, 112, 38, 18],
        [268, 114, 46, 22], [302, 108, 56, 25], [336, 120, 40, 19],
        [152, 125, 32, 15], [218, 126, 35, 16]
      ];
      for (let i = 0; i < pines.length; i++) {
        drawPine(pctx, pines[i][0], pines[i][1], pines[i][2], pines[i][3], '#0b1830');
      }
      cache.midHills = midHills;

      // 5. Cached 2.5D Moonlit Snowball Sprite (128 x 128, centered at 64,64, radius 56)
      const ballCanvas = makeOffscreen(128, 128);
      const bctx = ballCanvas.getContext('2d');
      const cx = 64, cy = 64, br = 56;

      bctx.save();
      bctx.beginPath();
      bctx.arc(cx, cy, br, 0, Math.PI * 2);
      bctx.clip();

      // Cool blue-gray base
      bctx.fillStyle = '#9bb2cc';
      bctx.fillRect(0, 0, 128, 128);

      // Broad upper-left moonlit diffuse lighting
      const diffuse = bctx.createRadialGradient(cx - 19, cy - 21, 5, cx - 4, cy - 4, br * 1.18);
      diffuse.addColorStop(0, '#ffffff');
      diffuse.addColorStop(0.45, '#eef6ff');
      diffuse.addColorStop(0.76, '#bdd2e8');
      diffuse.addColorStop(1, '#7c96b8');
      bctx.fillStyle = diffuse;
      bctx.fillRect(0, 0, 128, 128);

      // Soft upper-left highlight
      const spec = bctx.createRadialGradient(cx - 20, cy - 22, 1, cx - 18, cy - 20, 26);
      spec.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
      spec.addColorStop(0.55, 'rgba(255, 255, 255, 0.25)');
      spec.addColorStop(1, 'rgba(255, 255, 255, 0)');
      bctx.fillStyle = spec;
      bctx.beginPath();
      bctx.arc(cx - 18, cy - 20, 26, 0, Math.PI * 2);
      bctx.fill();

      // Understated cool reflected rim along lower-right edge
      bctx.strokeStyle = 'rgba(216, 238, 255, 0.5)';
      bctx.lineWidth = 4.2;
      bctx.beginPath();
      bctx.arc(cx, cy, br - 2.2, 0.18 * Math.PI, 0.78 * Math.PI);
      bctx.stroke();

      // Fine seeded snow grain clipped to sphere
      let gSeed = 9187;
      function gRand() {
        gSeed = (gSeed * 48271) % 2147483647;
        return gSeed / 2147483647;
      }
      for (let i = 0; i < 165; i++) {
        const ang = gRand() * Math.PI * 2;
        const dist = Math.sqrt(gRand()) * (br - 2);
        const gx = cx + Math.cos(ang) * dist;
        const gy = cy + Math.sin(ang) * dist;
        const gr = 0.65 + gRand() * 1.15;
        const bright = gRand() > 0.42;
        bctx.fillStyle = bright
          ? 'rgba(255, 255, 255, ' + (0.14 + gRand() * 0.22).toFixed(2) + ')'
          : 'rgba(110, 138, 174, ' + (0.08 + gRand() * 0.14).toFixed(2) + ')';
        bctx.beginPath();
        bctx.arc(gx, gy, gr, 0, Math.PI * 2);
        bctx.fill();
      }

      // Crisp subtle outer shading rim so ball separates cleanly from night sky & neighbors
      bctx.strokeStyle = 'rgba(42, 66, 102, 0.28)';
      bctx.lineWidth = 1.6;
      bctx.beginPath();
      bctx.arc(cx, cy, br - 0.8, 0, Math.PI * 2);
      bctx.stroke();
      bctx.restore();

      cache.snowball = ballCanvas;
      cache.snowballRadiusPx = br;

      // 6. Cached Contact Shadow Sprite (96 x 32)
      const shadow = makeOffscreen(96, 32);
      const shctx = shadow.getContext('2d');
      const shGrad = shctx.createRadialGradient(48, 16, 4, 48, 16, 44);
      shGrad.addColorStop(0, 'rgba(18, 36, 68, 0.42)');
      shGrad.addColorStop(0.6, 'rgba(24, 48, 86, 0.18)');
      shGrad.addColorStop(1, 'rgba(24, 48, 86, 0)');
      shctx.fillStyle = shGrad;
      shctx.scale(1, 0.36);
      shctx.beginPath();
      shctx.arc(48, 16 / 0.36, 44, 0, Math.PI * 2);
      shctx.fill();
      cache.contactShadow = shadow;

      // 7. Cached Amber Crane Lantern Glow Sprite (64 x 64)
      const glow = makeOffscreen(64, 64);
      const glctx = glow.getContext('2d');
      const glGrad = glctx.createRadialGradient(32, 32, 2, 32, 32, 30);
      glGrad.addColorStop(0, 'rgba(255, 224, 130, 0.92)');
      glGrad.addColorStop(0.35, 'rgba(251, 176, 59, 0.42)');
      glGrad.addColorStop(1, 'rgba(251, 176, 59, 0)');
      glctx.fillStyle = glGrad;
      glctx.beginPath();
      glctx.arc(32, 32, 30, 0, Math.PI * 2);
      glctx.fill();
      cache.amberGlow = glow;

      // 8. Cached Foreground Snowbanks Terrain (360 x 260, ground y=0 sits at sprite y=24)
      const groundCanvas = makeOffscreen(WORLD_W, 260);
      const grctx = groundCanvas.getContext('2d');
      const gy = 24;

      // Back gentle snowbank hill
      grctx.fillStyle = '#9bb6d6';
      grctx.beginPath();
      grctx.moveTo(0, 260);
      grctx.lineTo(0, gy + 8);
      grctx.quadraticCurveTo(90, gy - 16, 185, gy + 2);
      grctx.quadraticCurveTo(280, gy - 14, WORLD_W, gy + 10);
      grctx.lineTo(WORLD_W, 260);
      grctx.closePath();
      grctx.fill();

      // Main foreground snowfield anchored at y = 0
      const snowGrad = grctx.createLinearGradient(0, gy - 8, 0, 220);
      snowGrad.addColorStop(0, '#eaf4ff');
      snowGrad.addColorStop(0.24, '#cfe2f7');
      snowGrad.addColorStop(1, '#8ca8ca');
      grctx.fillStyle = snowGrad;
      grctx.beginPath();
      grctx.moveTo(0, 260);
      grctx.lineTo(0, gy + 12);
      grctx.quadraticCurveTo(105, gy - 4, 180, gy);
      grctx.quadraticCurveTo(265, gy - 4, WORLD_W, gy + 14);
      grctx.lineTo(WORLD_W, 260);
      grctx.closePath();
      grctx.fill();

      // Moonlit snow crest highlight
      grctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      grctx.lineWidth = 2;
      grctx.beginPath();
      grctx.moveTo(0, gy + 12);
      grctx.quadraticCurveTo(105, gy - 4, 180, gy);
      grctx.quadraticCurveTo(265, gy - 4, WORLD_W, gy + 14);
      grctx.stroke();

      // Subtle foreground drift contours
      grctx.fillStyle = 'rgba(130, 162, 198, 0.24)';
      grctx.beginPath();
      grctx.ellipse(90, gy + 56, 110, 22, -0.05, 0, Math.PI * 2);
      grctx.fill();
      grctx.beginPath();
      grctx.ellipse(275, gy + 82, 120, 26, 0.04, 0, Math.PI * 2);
      grctx.fill();
      cache.ground = groundCanvas;
      cache.groundOffsetY = gy;

      return cache;
    }

    // Pre-allocated zero-GC ambient snow and transient particle pools
    const flakePool = new Array(NORMAL_MAX_FLAKES);
    (function initFlakes() {
      let s = 7711;
      function rnd() { s = (s * 16807) % 2147483647; return s / 2147483647; }
      for (let i = 0; i < NORMAL_MAX_FLAKES; i++) {
        const depth = i < 16 ? 0.35 + rnd() * 0.3 : 0.65 + rnd() * 0.35;
        flakePool[i] = {
          x: rnd() * WORLD_W,
          y: rnd() * WORLD_H,
          r: 0.9 + depth * 1.7,
          vy: 14 + depth * 30,
          vx: -6 + rnd() * 12,
          phase: rnd() * Math.PI * 2,
          alpha: 0.18 + depth * 0.52,
          depth: depth
        };
      }
    })();

    const particlePool = new Array(NORMAL_MAX_PARTICLES);
    for (let i = 0; i < NORMAL_MAX_PARTICLES; i++) {
      particlePool[i] = {
        active: false,
        kind: 'powder',
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        size: 2,
        life: 0,
        maxLife: 0.4,
        color: '#ffffff'
      };
    }
    let particleCursor = 0;

    function spawnParticle(kind, x, y, vx, vy, size, maxLife, color, maxAllowed) {
      const cap = Math.min(NORMAL_MAX_PARTICLES, maxAllowed);
      let slot = null;
      for (let i = 0; i < cap; i++) {
        const idx = (particleCursor + i) % cap;
        if (!particlePool[idx].active) {
          slot = particlePool[idx];
          particleCursor = (idx + 1) % cap;
          break;
        }
      }
      if (!slot) {
        slot = particlePool[particleCursor % cap];
        particleCursor = (particleCursor + 1) % cap;
      }
      slot.active = true;
      slot.kind = kind;
      slot.x = x;
      slot.y = y;
      slot.vx = vx;
      slot.vy = vy;
      slot.size = size;
      slot.life = 0;
      slot.maxLife = maxLife;
      slot.color = color;
    }

    function clearParticles() {
      for (let i = 0; i < particlePool.length; i++) {
        particlePool[i].active = false;
      }
    }

    function emitPowderBurst(worldX, worldY, count, spreadX, maxAllowed) {
      for (let i = 0; i < count; i++) {
        const t = count > 1 ? i / (count - 1) : 0.5;
        const ang = Math.PI * 0.1 + t * Math.PI * 0.8 + (Math.random() - 0.5) * 0.2;
        const spd = 28 + Math.random() * spreadX;
        spawnParticle(
          'powder',
          worldX + (Math.random() - 0.5) * 14,
          worldY + (Math.random() - 0.5) * 4,
          Math.cos(ang) * spd,
          Math.sin(ang) * spd * 0.72,
          2.1 + Math.random() * 2.4,
          0.26 + Math.random() * 0.22,
          i % 3 === 0 ? '#dbeafe' : '#ffffff',
          maxAllowed
        );
      }
    }

    function emitSparkles(worldX, worldY, radius, count, goldTone, maxAllowed) {
      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2 + Math.random() * 0.4;
        const dist = radius * (0.45 + Math.random() * 0.55);
        spawnParticle(
          'sparkle',
          worldX + Math.cos(ang) * dist,
          worldY + Math.sin(ang) * dist,
          Math.cos(ang) * (18 + Math.random() * 26),
          14 + Math.random() * 28,
          2.6 + Math.random() * 2.0,
          0.42 + Math.random() * 0.26,
          goldTone && i % 2 === 0 ? '#fde047' : '#e0f2fe',
          maxAllowed
        );
      }
    }

    /* =========================================================================
       7. CANVAS 2D RENDERER
       ========================================================================= */
    function drawSnowballSprite(ctx, cache, sx, sy, r, scaleX, scaleY, anchorBottom) {
      const sprite = cache.snowball;
      const drawR = r * (64 / cache.snowballRadiusPx);
      ctx.save();
      if (anchorBottom) {
        const bottomY = sy + r;
        ctx.translate(sx, bottomY);
        ctx.scale(scaleX, scaleY);
        ctx.drawImage(sprite, -drawR, -r - drawR, drawR * 2, drawR * 2);
      } else {
        ctx.translate(sx, sy);
        ctx.scale(scaleX, scaleY);
        ctx.drawImage(sprite, -drawR, -drawR, drawR * 2, drawR * 2);
      }
      ctx.restore();
    }

    function drawTwigArmsBehind(ctx, sx, sy, r, revealScale, waveAngle) {
      if (revealScale <= 0.01) return;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.globalAlpha = Math.min(1, revealScale);
      ctx.strokeStyle = '#5c3a21';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const armLen = r * 0.58 * revealScale;
      // Left arm
      ctx.save();
      ctx.translate(-r * 0.82, -r * 0.06);
      ctx.rotate(-0.32 + (waveAngle || 0));
      ctx.lineWidth = Math.max(2.1, r * 0.09);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(-armLen, -armLen * 0.28);
      ctx.stroke();
      ctx.lineWidth = Math.max(1.5, r * 0.06);
      ctx.beginPath();
      ctx.moveTo(-armLen * 0.62, -armLen * 0.17);
      ctx.lineTo(-armLen * 0.88, -armLen * 0.55);
      ctx.moveTo(-armLen * 0.78, -armLen * 0.22);
      ctx.lineTo(-armLen * 1.02, -armLen * 0.02);
      ctx.stroke();
      ctx.restore();

      // Right arm
      ctx.save();
      ctx.translate(r * 0.82, -r * 0.06);
      ctx.rotate(0.32 - (waveAngle || 0));
      ctx.lineWidth = Math.max(2.1, r * 0.09);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(armLen, -armLen * 0.28);
      ctx.stroke();
      ctx.lineWidth = Math.max(1.5, r * 0.06);
      ctx.beginPath();
      ctx.moveTo(armLen * 0.62, -armLen * 0.17);
      ctx.lineTo(armLen * 0.88, -armLen * 0.55);
      ctx.moveTo(armLen * 0.78, -armLen * 0.22);
      ctx.lineTo(armLen * 1.02, -armLen * 0.02);
      ctx.stroke();
      ctx.restore();

      ctx.restore();
    }

    function drawButtons(ctx, sx, sy, r, revealScale) {
      if (revealScale <= 0.01) return;
      ctx.save();
      ctx.globalAlpha = Math.min(1, revealScale);
      const offsets = [-0.34, 0, 0.34];
      const br = Math.max(2.2, r * 0.105) * revealScale;
      for (let i = 0; i < offsets.length; i++) {
        const by = sy + offsets[i] * r;
        ctx.fillStyle = '#1e293b';
        ctx.beginPath();
        ctx.arc(sx, by, br, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(226, 238, 255, 0.45)';
        ctx.beginPath();
        ctx.arc(sx - br * 0.3, by - br * 0.3, br * 0.32, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    function traceRoundedRect(ctx, x, y, w, h, radii) {
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, w, h, radii);
        return;
      }
      let tl = 0, tr = 0, br = 0, bl = 0;
      if (typeof radii === 'number') {
        tl = tr = br = bl = radii;
      } else if (Array.isArray(radii)) {
        if (radii.length === 1) {
          tl = tr = br = bl = radii[0];
        } else if (radii.length === 2) {
          tl = br = radii[0];
          tr = bl = radii[1];
        } else if (radii.length === 3) {
          tl = radii[0];
          tr = bl = radii[1];
          br = radii[2];
        } else if (radii.length >= 4) {
          tl = radii[0];
          tr = radii[1];
          br = radii[2];
          bl = radii[3];
        }
      }
      const aw = Math.abs(w);
      const ah = Math.abs(h);
      const rx = w < 0 ? x + w : x;
      const ry = h < 0 ? y + h : y;
      const maxR = Math.min(aw, ah) * 0.5;
      tl = Math.max(0, Math.min(tl || 0, maxR));
      tr = Math.max(0, Math.min(tr || 0, maxR));
      br = Math.max(0, Math.min(br || 0, maxR));
      bl = Math.max(0, Math.min(bl || 0, maxR));
      ctx.moveTo(rx + tl, ry);
      ctx.lineTo(rx + aw - tr, ry);
      if (tr > 0) ctx.quadraticCurveTo(rx + aw, ry, rx + aw, ry + tr);
      ctx.lineTo(rx + aw, ry + ah - br);
      if (br > 0) ctx.quadraticCurveTo(rx + aw, ry + ah, rx + aw - br, ry + ah);
      ctx.lineTo(rx + bl, ry + ah);
      if (bl > 0) ctx.quadraticCurveTo(rx, ry + ah, rx, ry + ah - bl);
      ctx.lineTo(rx, ry + tl);
      if (tl > 0) ctx.quadraticCurveTo(rx, ry, rx + tl, ry);
      ctx.closePath();
    }

    function drawScarf(ctx, sx, sy, r, palette, revealScale, flutter) {
      if (revealScale <= 0.01) return;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.globalAlpha = Math.min(1, revealScale);
      ctx.scale(revealScale, revealScale);

      const bandY = -r * 0.76;
      const bandW = r * 0.78;
      const bandH = Math.max(6.5, r * 0.24);

      // Hanging scarf tail on right side
      ctx.save();
      ctx.translate(r * 0.36, bandY + bandH * 0.45);
      ctx.rotate(0.14 + (flutter || 0));
      ctx.fillStyle = palette.scarfA;
      ctx.beginPath();
      traceRoundedRect(ctx, -bandH * 0.42, 0, bandH * 0.88, r * 0.76, 3.5);
      ctx.fill();

      // Knit stripe on tail
      ctx.fillStyle = palette.scarfB;
      ctx.fillRect(-bandH * 0.38, r * 0.22, bandH * 0.8, r * 0.11);
      ctx.fillRect(-bandH * 0.38, r * 0.50, bandH * 0.8, r * 0.11);

      // Subtle fringe
      ctx.strokeStyle = palette.scarfB;
      ctx.lineWidth = 1.4;
      for (let f = -1; f <= 1; f++) {
        ctx.beginPath();
        ctx.moveTo(f * 2.6, r * 0.75);
        ctx.lineTo(f * 2.8, r * 0.87);
        ctx.stroke();
      }
      ctx.restore();

      // Main knitted collar wrap
      ctx.fillStyle = palette.scarfA;
      ctx.beginPath();
      traceRoundedRect(ctx, -bandW, bandY - bandH * 0.35, bandW * 2, bandH, bandH * 0.48);
      ctx.fill();

      // Contrasting knit stripes
      ctx.fillStyle = palette.scarfB;
      ctx.fillRect(-bandW * 0.58, bandY - bandH * 0.32, bandW * 0.22, bandH * 0.94);
      ctx.fillRect(bandW * 0.12, bandY - bandH * 0.32, bandW * 0.22, bandH * 0.94);

      // Subtle shadow underline for readability
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      traceRoundedRect(ctx, -bandW, bandY - bandH * 0.35, bandW * 2, bandH, bandH * 0.48);
      ctx.stroke();

      ctx.restore();
    }

    function drawFaceAndHat(ctx, sx, sy, r, palette, hatTilt, revealScale, blinkClosed) {
      if (revealScale <= 0.01) return;
      ctx.save();
      ctx.translate(sx, sy);
      ctx.globalAlpha = Math.min(1, revealScale);

      const s = revealScale;
      // Coal Eyes
      const eyeY = -r * 0.18;
      const eyeX = r * 0.30;
      const eyeR = Math.max(2.2, r * 0.105) * s;

      ctx.fillStyle = '#0f172a';
      if (blinkClosed) {
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-eyeX - eyeR, eyeY);
        ctx.lineTo(-eyeX + eyeR, eyeY);
        ctx.moveTo(eyeX - eyeR, eyeY);
        ctx.lineTo(eyeX + eyeR, eyeY);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(-eyeX, eyeY, eyeR, 0, Math.PI * 2);
        ctx.arc(eyeX, eyeY, eyeR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(-eyeX - eyeR * 0.28, eyeY - eyeR * 0.28, eyeR * 0.33, 0, Math.PI * 2);
        ctx.arc(eyeX - eyeR * 0.28, eyeY - eyeR * 0.28, eyeR * 0.33, 0, Math.PI * 2);
        ctx.fill();
      }

      // Coal Smile
      ctx.fillStyle = '#1e293b';
      const smileDots = 5;
      for (let i = 0; i < smileDots; i++) {
        const u = (i / (smileDots - 1)) * 2 - 1;
        const mx = u * r * 0.34;
        const my = r * 0.32 - (u * u) * r * 0.12;
        ctx.beginPath();
        ctx.arc(mx, my, Math.max(1.4, r * 0.062) * s, 0, Math.PI * 2);
        ctx.fill();
      }

      // Subtle warm rosy cheeks
      ctx.fillStyle = 'rgba(244, 114, 132, 0.24)';
      ctx.beginPath();
      ctx.ellipse(-r * 0.44, r * 0.04, r * 0.14 * s, r * 0.09 * s, 0, 0, Math.PI * 2);
      ctx.ellipse(r * 0.44, r * 0.04, r * 0.14 * s, r * 0.09 * s, 0, 0, Math.PI * 2);
      ctx.fill();

      // Warm Orange Carrot Nose
      ctx.save();
      ctx.translate(0, r * 0.04);
      ctx.scale(s, s);
      const noseLen = r * 0.54;
      const noseBase = Math.max(3.2, r * 0.14);
      ctx.fillStyle = '#ea580c';
      ctx.beginPath();
      ctx.moveTo(-1, -noseBase * 0.55);
      ctx.lineTo(noseLen, noseBase * 0.12);
      ctx.lineTo(-1, noseBase * 0.58);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#fb923c';
      ctx.beginPath();
      ctx.moveTo(-0.5, -noseBase * 0.45);
      ctx.lineTo(noseLen * 0.9, noseBase * 0.02);
      ctx.lineTo(-0.5, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Tilted Winter Hat with Contrasting Band (compact margin)
      ctx.save();
      ctx.translate(hatTilt > 0 ? r * 0.10 : -r * 0.10, -r * 0.84);
      ctx.rotate(hatTilt);
      ctx.scale(s, s);

      const brimW = r * 0.94;
      const brimH = Math.max(4.5, r * 0.17);
      const crownW = r * 0.65;
      const crownH = r * 0.54;

      // Hat crown
      ctx.fillStyle = palette.hat;
      ctx.beginPath();
      traceRoundedRect(ctx, -crownW, -crownH, crownW * 2, crownH + 2, [6, 6, 1, 1]);
      ctx.fill();

      // Contrasting band
      ctx.fillStyle = palette.band;
      ctx.fillRect(-crownW, -brimH * 1.15, crownW * 2, brimH * 0.92);

      // Hat brim
      ctx.fillStyle = palette.hat;
      ctx.beginPath();
      traceRoundedRect(ctx, -brimW, -brimH * 0.35, brimW * 2, brimH, brimH * 0.5);
      ctx.fill();

      // Subtle snow trim highlight on brim
      ctx.strokeStyle = 'rgba(226, 240, 255, 0.38)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(-brimW * 0.8, -brimH * 0.25);
      ctx.lineTo(brimW * 0.8, -brimH * 0.25);
      ctx.stroke();

      ctx.restore();
      ctx.restore();
    }

    function drawGroundTerrain(ctx, cache, cameraBottom) {
      const groundScreenY = worldToScreenY(0, cameraBottom);
      if (groundScreenY > WORLD_H + 80) return;
      ctx.drawImage(cache.ground, 0, groundScreenY - cache.groundOffsetY);
    }

    function drawCrane(ctx, cache, game, reducedQuality) {
      const railY = 58;
      const trolleyX = game.craneX;
      const holding = game.state === 'aiming';
      const heldScreenY = worldToScreenY(game.heldY, game.cameraBottom);
      const hookTipY = holding ? (heldScreenY - game.activeRadius - 3) : (railY + 34);

      // Rail support brackets
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(14, railY - 12, 10, 22);
      ctx.fillRect(WORLD_W - 24, railY - 12, 10, 22);

      // Overhead steel rail beam
      ctx.fillStyle = '#334155';
      ctx.fillRect(18, railY - 5, WORLD_W - 36, 10);
      ctx.fillStyle = '#64748b';
      ctx.fillRect(18, railY - 5, WORLD_W - 36, 2.5);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(18, railY + 3, WORLD_W - 36, 2);

      // Travel endpoint stops at x=40 and x=320
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(CRANE_MIN_X - 3, railY - 7, 3, 14);
      ctx.fillRect(CRANE_MAX_X, railY - 7, 3, 14);

      // Warm amber lantern glow behind trolley
      if (!reducedQuality) {
        ctx.drawImage(cache.amberGlow, trolleyX - 28, railY - 22, 56, 56);
      }

      // Rope from trolley down to hook
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(trolleyX, railY + 12);
      ctx.lineTo(trolleyX, hookTipY - 8);
      ctx.stroke();

      // Trolley body
      ctx.fillStyle = '#475569';
      ctx.beginPath();
      traceRoundedRect(ctx, trolleyX - 16, railY - 7, 32, 19, 4);
      ctx.fill();
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Rollers
      ctx.fillStyle = '#e2e8f0';
      ctx.beginPath();
      ctx.arc(trolleyX - 9, railY - 4, 2.6, 0, Math.PI * 2);
      ctx.arc(trolleyX + 9, railY - 4, 2.6, 0, Math.PI * 2);
      ctx.fill();

      // Amber beacon lamp on trolley
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(trolleyX, railY + 4, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fef9c3';
      ctx.beginPath();
      ctx.arc(trolleyX - 1, railY + 3, 1.4, 0, Math.PI * 2);
      ctx.fill();

      // Hook & Clasp
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(trolleyX, hookTipY - 2, 6, Math.PI * 1.15, Math.PI * 2.45);
      ctx.stroke();

      // Draw held snowball if in Aiming
      if (holding) {
        drawSnowballSprite(ctx, cache, trolleyX, heldScreenY, game.activeRadius, 1, 1, false);
        // Subtle warm top rim tint from crane amber lamp
        ctx.save();
        ctx.strokeStyle = 'rgba(253, 224, 71, 0.22)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(trolleyX, heldScreenY, game.activeRadius - 1, -Math.PI * 0.72, -Math.PI * 0.28);
        ctx.stroke();
        ctx.restore();
      }
    }

    function drawTitleSnowman(ctx, cache, time, reducedMotion) {
      const bob = reducedMotion ? 0 : Math.sin(time * 2.2) * 2.2;
      const sway = reducedMotion ? 0 : Math.sin(time * 1.6) * 0.16;
      const flutter = reducedMotion ? 0 : Math.sin(time * 3.1) * 0.08;
      const blinkCycle = time % 4.4;
      const blink = !reducedMotion && blinkCycle > 4.24;

      const baseX = 180;
      const baseY = 382;
      const r1 = 44;
      const r2 = 34;
      const r3 = 26;
      const y1 = baseY;
      const y2 = y1 - r1 - r2 + 10 + bob * 0.5;
      const y3 = y2 - r2 - r3 + 8 + bob;

      // Ground contact shadow
      ctx.drawImage(cache.contactShadow, baseX - r1 * 1.15, y1 + r1 - 12, r1 * 2.3, 24);

      // Twig arms behind middle body
      drawTwigArmsBehind(ctx, baseX, y2, r2, 1, sway);

      // Bottom sphere & buttons
      drawSnowballSprite(ctx, cache, baseX, y1, r1, 1.02, 0.98, true);
      drawButtons(ctx, baseX, y1, r1, 1);

      // Join shadow + Middle sphere & scarf
      ctx.drawImage(cache.contactShadow, baseX - r2 * 0.85, y2 + r2 - 12, r2 * 1.7, 16);
      drawSnowballSprite(ctx, cache, baseX, y2, r2, 1, 1, false);
      drawScarf(ctx, baseX, y2, r2, GROUP_PALETTES[0], 1, flutter);

      // Join shadow + Head sphere & face/hat
      ctx.drawImage(cache.contactShadow, baseX - r3 * 0.8, y3 + r3 - 10, r3 * 1.6, 14);
      drawSnowballSprite(ctx, cache, baseX, y3, r3, 1, 1, false);
      drawFaceAndHat(ctx, baseX, y3, r3, GROUP_PALETTES[0], -0.18, 1, blink);
    }

    function renderScene(ctx, cache, game, reducedMotion, reducedQuality) {
      // 1. Sky
      ctx.drawImage(cache.sky, 0, 0);

      // 2. Moon with very gentle parallax
      const camDelta = Math.max(0, game.cameraBottom + CAMERA_OFFSET - (SEED_Y + SEED_R));
      const parallaxScale = reducedMotion ? 0.25 : 1;
      const moonParallaxY = Math.min(70, camDelta * 0.04 * parallaxScale);
      ctx.drawImage(cache.moon, 214, 48 + moonParallaxY);

      // 3. Layered mountain & pine parallax silhouettes
      if (!reducedQuality) {
        const farY = 265 + camDelta * 0.14 * parallaxScale;
        if (farY < WORLD_H + 30) {
          ctx.drawImage(cache.farHills, 0, farY);
        }
      }
      const midY = 278 + camDelta * 0.28 * parallaxScale;
      if (midY < WORLD_H + 30) {
        ctx.drawImage(cache.midHills, 0, midY);
      }

      // 4. Distant ambient snowflakes (behind stack)
      const maxFlakes = reducedQuality ? REDUCED_MAX_FLAKES : NORMAL_MAX_FLAKES;
      const flakeLimit = reducedMotion ? Math.min(12, maxFlakes) : maxFlakes;
      for (let i = 0; i < flakeLimit; i++) {
        const fl = flakePool[i];
        if (fl.depth >= 0.65) continue;
        ctx.fillStyle = 'rgba(224, 242, 254, ' + fl.alpha.toFixed(2) + ')';
        ctx.beginPath();
        ctx.arc(fl.x, fl.y, fl.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 5. Rejected stack-contact ball drawn BEHIND stack & foreground terrain
      if (game.state === 'miss' && game.missAnim && game.missAnim.kind === 'stack') {
        const m = game.missAnim;
        const alpha = Math.max(0, 1 - m.elapsed / m.duration);
        const msx = m.x;
        const msy = worldToScreenY(m.y, game.cameraBottom);
        if (msy - m.r < WORLD_H + 20 && msy + m.r > -20) {
          ctx.save();
          ctx.globalAlpha = alpha;
          drawSnowballSprite(ctx, cache, msx, msy, m.r, 1, 1, false);
          ctx.restore();
        }
      }

      // 6. Foreground snowbanks & ground terrain
      drawGroundTerrain(ctx, cache, game.cameraBottom);

      // Title screen renders charming animated centerpiece instead of gameplay crane/stack
      if (game.state === 'title') {
        drawTitleSnowman(ctx, cache, game.titleTime, reducedMotion);
      } else {
        // 7. Pass A: Protruding twig arms behind all snowball bodies
        for (let i = 0; i < game.stack.length; i++) {
          const b = game.stack[i];
          if (!b.decor || b.decor.role !== 'middle') continue;
          const sy = worldToScreenY(b.y, game.cameraBottom);
          if (sy - b.r > WORLD_H + 40 || sy + b.r < -40) continue;
          const rev = easeOutBack(b.decor.revealT);
          drawTwigArmsBehind(ctx, b.x, sy, b.r, Math.max(0, rev), 0);
        }

        // 8. Pass B: Stack bodies (bottom-to-top) + join shadows + front accessories
        // Drawing bottom-to-top naturally lets any newer ball above occlude upper hat details!
        for (let i = 0; i < game.stack.length; i++) {
          const b = game.stack[i];
          const sy = worldToScreenY(b.y, game.cameraBottom);
          if (sy - b.r > WORLD_H + 68 || sy + b.r < -68) continue;

          // Contact shadow under each ball
          const shW = b.r * (b.isSeed ? 2.15 : 1.75);
          const shH = b.isSeed ? 20 : 15;
          ctx.drawImage(cache.contactShadow, b.x - shW * 0.5, sy + b.r - shH * 0.58, shW, shH);

          // Squash & recovery draw effect on impact (does not change physics center/radius)
          let sxScale = 1;
          let syScale = 1;
          if (b.squashTimer > 0 && b.squashDur > 0) {
            const p = 1 - b.squashTimer / b.squashDur;
            const remain = 1 - easeOutCubic(p);
            const comp = 0.09 * remain;
            syScale = 1 - comp;
            sxScale = 1 + comp * 0.62;
          }

          drawSnowballSprite(ctx, cache, b.x, sy, b.r, sxScale, syScale, true);

          if (b.decor) {
            const rev = Math.max(0, Math.min(1.08, easeOutBack(b.decor.revealT)));
            if (b.decor.role === 'bottom') {
              drawButtons(ctx, b.x, sy, b.r, Math.min(1, rev));
            } else if (b.decor.role === 'middle') {
              drawScarf(ctx, b.x, sy, b.r, b.decor.palette, Math.min(1, rev), 0);
            } else if (b.decor.role === 'head') {
              drawFaceAndHat(ctx, b.x, sy, b.r, b.decor.palette, b.decor.hatTilt, Math.min(1, rev), false);
            }
          }
        }

        // 9. Ground-miss impact ball (squashing into snow on ground contact)
        if (game.state === 'miss' && game.missAnim && game.missAnim.kind === 'ground') {
          const m = game.missAnim;
          const p = Math.min(1, m.elapsed / m.duration);
          const sy = worldToScreenY(m.y, game.cameraBottom);
          const comp = 0.24 * easeOutCubic(p);
          ctx.save();
          ctx.globalAlpha = Math.max(0.15, 1 - p * 0.78);
          drawSnowballSprite(ctx, cache, m.x, sy, m.r, 1 + comp * 0.9, 1 - comp, true);
          ctx.restore();
        }

        // 10. Falling snowball with subtle ~5% vertical stretch late in the fall
        if (game.state === 'falling' && game.falling) {
          const f = game.falling;
          const sy = worldToScreenY(f.y, game.cameraBottom);
          if (sy - f.r < WORLD_H + 30 && sy + f.r > -30) {
            const speedNorm = Math.min(1, f.vy / 580);
            const stretch = 0.05 * speedNorm * speedNorm;
            const syScale = 1 + stretch;
            const sxScale = 1 / Math.sqrt(syScale);
            drawSnowballSprite(ctx, cache, f.x, sy, f.r, sxScale, syScale, false);
          }
        }

        // 11. Crane assembly (rail, trolley, amber lantern, rope, hook, held ball)
        drawCrane(ctx, cache, game, reducedQuality);

        // 12. Transient particles (powder puffs, sparkles, miss trail)
        const maxParts = reducedQuality ? REDUCED_MAX_PARTICLES : NORMAL_MAX_PARTICLES;
        for (let i = 0; i < maxParts; i++) {
          const pt = particlePool[i];
          if (!pt.active) continue;
          const psy = worldToScreenY(pt.y, game.cameraBottom);
          if (psy < -20 || psy > WORLD_H + 20) continue;
          const alpha = Math.max(0, 1 - pt.life / pt.maxLife);
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.fillStyle = pt.color;
          if (pt.kind === 'sparkle') {
            const sz = pt.size * (0.65 + 0.35 * alpha);
            ctx.translate(pt.x, psy);
            ctx.beginPath();
            ctx.moveTo(0, -sz * 1.4);
            ctx.lineTo(sz * 0.45, -sz * 0.45);
            ctx.lineTo(sz * 1.4, 0);
            ctx.lineTo(sz * 0.45, sz * 0.45);
            ctx.lineTo(0, sz * 1.4);
            ctx.lineTo(-sz * 0.45, sz * 0.45);
            ctx.lineTo(-sz * 1.4, 0);
            ctx.lineTo(-sz * 0.45, -sz * 0.45);
            ctx.closePath();
            ctx.fill();
          } else {
            ctx.beginPath();
            ctx.arc(pt.x, psy, pt.size * (0.55 + 0.45 * alpha), 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }

        // 13. Floating Grade Feedback (text + color, kept readable above contact)
        if (game.feedback) {
          const fb = game.feedback;
          const p = Math.min(1, fb.elapsed / fb.duration);
          const alpha = p < 0.15 ? (p / 0.15) : (p > 0.72 ? (1 - p) / 0.28 : 1);
          const lift = easeOutCubic(p) * (reducedMotion ? 8 : 24);
          const fx = Math.max(76, Math.min(WORLD_W - 76, fb.x));
          const fy = Math.max(108, Math.min(WORLD_H - 90, worldToScreenY(fb.y, game.cameraBottom) - lift));

          ctx.save();
          ctx.globalAlpha = Math.max(0, alpha);
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = '800 18px ui-rounded, "SF Pro Rounded", "Avenir Next", "Segoe UI", system-ui, sans-serif';
          ctx.lineWidth = 4.5;
          ctx.strokeStyle = 'rgba(8, 18, 38, 0.92)';

          const mainColor = fb.grade === 'perfect'
            ? '#fde047'
            : (fb.grade === 'good' ? '#7dd3fc' : '#fdba74');
          ctx.strokeText(fb.title, fx, fy);
          ctx.fillStyle = mainColor;
          ctx.fillText(fb.title, fx, fy);

          if (fb.sub) {
            ctx.font = '700 13px ui-rounded, "SF Pro Rounded", "Avenir Next", "Segoe UI", system-ui, sans-serif';
            ctx.lineWidth = 3.5;
            ctx.strokeText(fb.sub, fx, fy + 20);
            ctx.fillStyle = '#ffffff';
            ctx.fillText(fb.sub, fx, fy + 20);
          }
          ctx.restore();
        }
      }

      // 14. Nearby crisp ambient snowflakes (in front)
      for (let i = 0; i < flakeLimit; i++) {
        const fl = flakePool[i];
        if (fl.depth < 0.65) continue;
        ctx.fillStyle = 'rgba(248, 252, 255, ' + fl.alpha.toFixed(2) + ')';
        ctx.beginPath();
        ctx.arc(fl.x, fl.y, fl.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    function updateVisualEffects(dt, reducedMotion, reducedQuality) {
      const maxFlakes = reducedQuality ? REDUCED_MAX_FLAKES : NORMAL_MAX_FLAKES;
      const flakeLimit = reducedMotion ? Math.min(12, maxFlakes) : maxFlakes;
      const motionMul = reducedMotion ? 0.35 : 1;

      for (let i = 0; i < flakeLimit; i++) {
        const fl = flakePool[i];
        fl.phase += dt * (0.9 + fl.depth * 0.7) * motionMul;
        fl.y += fl.vy * dt * motionMul;
        fl.x += (fl.vx + Math.sin(fl.phase) * 9) * dt * motionMul;
        if (fl.y > WORLD_H + 6) {
          fl.y = -6;
          fl.x = ((fl.x % WORLD_W) + WORLD_W) % WORLD_W;
        }
        if (fl.x < -6) fl.x = WORLD_W + 6;
        if (fl.x > WORLD_W + 6) fl.x = -6;
      }

      const maxParts = reducedQuality ? REDUCED_MAX_PARTICLES : NORMAL_MAX_PARTICLES;
      for (let i = 0; i < maxParts; i++) {
        const pt = particlePool[i];
        if (!pt.active) continue;
        pt.life += dt;
        if (pt.life >= pt.maxLife) {
          pt.active = false;
          continue;
        }
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        if (pt.kind === 'powder') {
          pt.vy -= 180 * dt;
        } else {
          pt.vy *= 0.96;
        }
      }
    }

    /* =========================================================================
       8. DOM WIRING, CANVAS SIZING & MAIN ANIMATION LOOP
       ========================================================================= */
    const canvas = document.getElementById('gameCanvas');
    const stageWrap = document.getElementById('stageWrap');
    const stageBox = document.getElementById('stageBox');
    const gameFrame = document.querySelector('.game-frame');
    const ctx = canvas.getContext('2d', { alpha: false });

    const elHudHeight = document.getElementById('hudHeight');
    const elHudScore = document.getElementById('hudScore');
    const elHudBest = document.getElementById('hudBest');
    const elTitleBestLine = document.getElementById('titleBestLine');
    const elLiveStatus = document.getElementById('liveStatus');

    const overlayTitle = document.getElementById('overlayTitle');
    const overlayGameOver = document.getElementById('overlayGameOver');
    const overlayReward = document.getElementById('overlayReward');
    const overlayPause = document.getElementById('overlayPause');

    const elGoHeight = document.getElementById('goHeight');
    const elGoScore = document.getElementById('goScore');
    const elGoBest = document.getElementById('goBest');
    const elGoReason = document.getElementById('gameOverReason');
    const elGoActions = document.getElementById('gameOverActions');
    const elContinueBlock = document.getElementById('continueBlock');

    const elRewardCountdown = document.getElementById('rewardCountdown');
    const elRewardProgress = document.getElementById('rewardProgressFill');

    const btnStart = document.getElementById('btnStart');
    const btnDrop = document.getElementById('btnDrop');
    const btnMute = document.getElementById('btnMute');
    const btnRestartHud = document.getElementById('btnRestartHud');
    const btnContinue = document.getElementById('btnContinue');
    const btnRestartGameOver = document.getElementById('btnRestartGameOver');
    const btnRestartReward = document.getElementById('btnRestartReward');
    const btnResume = document.getElementById('btnResume');
    const btnRestartPause = document.getElementById('btnRestartPause');
    const iconSoundOn = document.getElementById('iconSoundOn');
    const iconSoundOff = document.getElementById('iconSoundOff');
    const elMuteLabel = document.getElementById('muteLabel');

    const artCache = createArtCache();
    const perfMonitor = createPerfMonitor();
    const game = createInitialRun(readBestScore());

    // Reduced motion media query
    let reducedMotion = false;
    const motionMq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    if (motionMq) {
      reducedMotion = !!motionMq.matches;
      const onMotionChange = function (e) { reducedMotion = !!e.matches; };
      if (typeof motionMq.addEventListener === 'function') {
        motionMq.addEventListener('change', onMotionChange);
      } else if (typeof motionMq.addListener === 'function') {
        motionMq.addListener(onMotionChange);
      }
    }

    // Fit fixed 3:5 stage into available container without cropping, and size canvas backing store
    let canvasScaleX = 1;
    let canvasScaleY = 1;
    let lastFitW = 0;
    let lastFitH = 0;

    function resizeCanvas() {
      const availW = Math.max(120, stageWrap.clientWidth);
      const availH = Math.max(200, stageWrap.clientHeight);
      const fitW = Math.max(120, Math.floor(Math.min(availW, availH * (WORLD_W / WORLD_H))));
      const fitH = Math.max(200, Math.floor(fitW * (WORLD_H / WORLD_W)));

      if (fitW !== lastFitW || fitH !== lastFitH) {
        lastFitW = fitW;
        lastFitH = fitH;
        stageBox.style.width = fitW + 'px';
        stageBox.style.height = fitH + 'px';
        if (gameFrame) {
          gameFrame.style.setProperty('--stage-w', Math.max(280, fitW) + 'px');
        }
      }

      const dprCap = perfMonitor.reducedQuality ? REDUCED_DPR_CAP : NORMAL_DPR_CAP;
      let dpr = Math.min(window.devicePixelRatio || 1, dprCap);
      const pixelCount = fitW * dpr * fitH * dpr;
      if (pixelCount > MAX_BACKING_PIXELS) {
        dpr = Math.sqrt(MAX_BACKING_PIXELS / (fitW * fitH));
      }
      const backingW = Math.max(1, Math.round(fitW * dpr));
      const backingH = Math.max(1, Math.round(fitH * dpr));
      if (canvas.width !== backingW || canvas.height !== backingH) {
        canvas.width = backingW;
        canvas.height = backingH;
      }
      canvasScaleX = backingW / WORLD_W;
      canvasScaleY = backingH / WORLD_H;
      ctx.setTransform(canvasScaleX, 0, 0, canvasScaleY, 0, 0);
    }

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(function () { resizeCanvas(); });
      ro.observe(stageWrap);
    }
    window.addEventListener('resize', resizeCanvas);
    window.addEventListener('orientationchange', resizeCanvas);

    // UI Sync (runs only on discrete state/score changes, never 60Hz DOM churn)
    let lastUiHeight = -1;
    let lastUiScore = -1;
    let lastUiBest = -1;
    let lastUiState = '';
    let lastUiPaused = null;
    let lastUiContinueUsed = null;
    let lastRewardText = '';
    let pendingResumeFocus = false;
    let backgroundInertApplied = false;
    let wasForegroundPlay = false;

    const backgroundButtons = [btnMute, btnRestartHud, btnStart, btnDrop];

    function setElHidden(el, shouldHide) {
      if (!el) return;
      if (shouldHide) {
        el.setAttribute('hidden', '');
      } else {
        el.removeAttribute('hidden');
      }
    }

    function getActiveModal() {
      if (!overlayPause.hasAttribute('hidden')) return overlayPause;
      if (!overlayGameOver.hasAttribute('hidden')) return overlayGameOver;
      if (!overlayReward.hasAttribute('hidden')) return overlayReward;
      return null;
    }

    function getModalFocusables(modal) {
      if (!modal) return [];
      const nodes = modal.querySelectorAll('button:not([disabled])');
      const visible = [];
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if (!el.closest('[hidden]') && el.offsetParent !== null) {
          visible.push(el);
        }
      }
      return visible;
    }

    function setBackgroundInert(isInert) {
      if (backgroundInertApplied === isInert) return;
      backgroundInertApplied = isInert;
      if (gameFrame) {
        if ('inert' in gameFrame) {
          gameFrame.inert = isInert;
        }
        if (isInert) {
          gameFrame.setAttribute('aria-hidden', 'true');
        } else {
          gameFrame.removeAttribute('aria-hidden');
        }
      }
      for (let i = 0; i < backgroundButtons.length; i++) {
        const btn = backgroundButtons[i];
        if (!btn) continue;
        if (isInert) {
          btn.setAttribute('tabindex', '-1');
        } else {
          btn.removeAttribute('tabindex');
        }
      }
    }

    function focusActiveModal() {
      const modal = getActiveModal();
      if (!modal) return false;
      if (modal === overlayPause) {
        btnResume.focus({ preventScroll: true });
        return true;
      }
      if (modal === overlayGameOver) {
        if (!game.continueUsed && !elContinueBlock.hasAttribute('hidden')) {
          btnContinue.focus({ preventScroll: true });
        } else {
          btnRestartGameOver.focus({ preventScroll: true });
        }
        return true;
      }
      if (modal === overlayReward) {
        btnRestartReward.focus({ preventScroll: true });
        return true;
      }
      const focusables = getModalFocusables(modal);
      if (focusables.length > 0) {
        focusables[0].focus({ preventScroll: true });
        return true;
      }
      return false;
    }

    function syncMuteUI() {
      btnMute.setAttribute('aria-pressed', audio.muted ? 'true' : 'false');
      btnMute.setAttribute('aria-label', audio.muted ? 'Unmute sound' : 'Mute sound');
      setElHidden(iconSoundOn, audio.muted);
      setElHidden(iconSoundOff, !audio.muted);
      elMuteLabel.textContent = audio.muted ? 'Muted' : 'Sound';
    }

    function announce(msg) {
      elLiveStatus.textContent = msg;
    }

    function syncUI(manageFocus) {
      if (lastUiHeight !== game.height) {
        lastUiHeight = game.height;
        elHudHeight.textContent = String(game.height);
      }
      if (lastUiScore !== game.score) {
        lastUiScore = game.score;
        elHudScore.textContent = String(game.score);
      }
      if (lastUiBest !== game.bestScore) {
        lastUiBest = game.bestScore;
        elHudBest.textContent = String(game.bestScore);
        elGoBest.textContent = String(game.bestScore);
        elTitleBestLine.textContent = 'Best Score: ' + game.bestScore;
        setElHidden(elTitleBestLine, game.bestScore <= 0);
      }

      const phase = game.paused ? 'paused' : game.state;
      const bodyState = game.paused
        ? 'paused'
        : (game.state === 'title' ? 'title' : (game.state === 'gameover' ? 'gameover' : 'playing'));

      if (lastUiState !== game.state || lastUiPaused !== game.paused || lastUiContinueUsed !== game.continueUsed) {
        const prevPhase = lastUiPaused ? 'paused' : lastUiState;
        lastUiState = game.state;
        lastUiPaused = game.paused;
        lastUiContinueUsed = game.continueUsed;

        if (game.state !== 'aiming' || game.paused) {
          clearActivePointer();
        }

        document.body.dataset.state = bodyState;
        document.body.dataset.phase = phase;

        setElHidden(overlayTitle, game.state !== 'title');
        setElHidden(overlayGameOver, game.state !== 'gameover' || game.paused);
        setElHidden(overlayReward, game.state !== 'reward' || game.paused);
        setElHidden(overlayPause, !game.paused);

        btnDrop.disabled = game.state !== 'aiming' || game.paused;

        if (game.state === 'gameover') {
          elGoHeight.textContent = String(game.height);
          elGoScore.textContent = String(game.score);
          elGoBest.textContent = String(game.bestScore);
          elGoReason.textContent = game.lastMissReason || 'Your snowball missed the stack.';
          setElHidden(elContinueBlock, game.continueUsed);
          if (elGoActions) {
            elGoActions.classList.toggle('is-single', !!game.continueUsed);
          }
        }

        const activeModal = getActiveModal();
        setBackgroundInert(!!activeModal);

        if (manageFocus && prevPhase !== phase) {
          const isActiveGameplay = (
            game.state === 'aiming' ||
            game.state === 'falling' ||
            game.state === 'settling' ||
            game.state === 'miss'
          );
          const fromOverlay = (
            prevPhase === 'title' ||
            prevPhase === 'gameover' ||
            prevPhase === 'paused' ||
            prevPhase === 'reward'
          );
          const focusInHidden = !!(
            document.activeElement &&
            document.activeElement !== document.body &&
            typeof document.activeElement.closest === 'function' &&
            document.activeElement.closest('[hidden]')
          );

          if (activeModal) {
            focusActiveModal();
          } else if (game.state === 'title') {
            btnStart.focus({ preventScroll: true });
          } else if (isActiveGameplay && (fromOverlay || focusInHidden)) {
            canvas.focus({ preventScroll: true });
          }
        }
      }

      if (game.state === 'reward') {
        const rem = Math.max(0, REWARD_DURATION - game.rewardElapsed);
        const text = rem.toFixed(1) + 's';
        if (text !== lastRewardText) {
          lastRewardText = text;
          elRewardCountdown.textContent = text;
        }
        const pct = Math.min(100, (game.rewardElapsed / REWARD_DURATION) * 100);
        elRewardProgress.style.width = pct.toFixed(1) + '%';
      }
    }

    function handleSimEvents(events) {
      const maxParts = perfMonitor.reducedQuality ? REDUCED_MAX_PARTICLES : NORMAL_MAX_PARTICLES;
      const partScale = reducedMotion ? 0.45 : 1;

      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev.type === 'land') {
          if (ev.newBest) {
            game.bestScore = persistBestScore(game.bestScore);
          }
          audio.playLand(ev.grade);
          const puffCount = Math.max(3, Math.round((ev.grade === 'perfect' ? 10 : 7) * partScale));
          emitPowderBurst(ev.ball.x, ev.ball.y - ev.ball.r + 3, puffCount, 62, maxParts);
          if (ev.grade === 'perfect') {
            emitSparkles(ev.ball.x, ev.ball.y, ev.ball.r, Math.max(4, Math.round(9 * partScale)), true, maxParts);
            announce('Perfect Drop! Plus 1 bonus. Score ' + game.score + ', height ' + game.height);
          } else {
            announce((ev.grade === 'good' ? 'Good' : 'Risky') + ' landing. Score ' + game.score + ', height ' + game.height);
          }
          if (ev.decoratedGroup) {
            audio.playSnowmanComplete();
            const head = ev.decoratedGroup[2];
            emitSparkles(head.x, head.y, head.r * 1.15, Math.max(5, Math.round(12 * partScale)), true, maxParts);
            announce('Snowman completed! Height ' + game.height + ', score ' + game.score);
          }
        } else if (ev.type === 'miss') {
          audio.playMiss(ev.kind);
          if (ev.kind === 'ground') {
            emitPowderBurst(ev.x, 3, Math.max(4, Math.round(12 * partScale)), 84, maxParts);
          } else if (ev.kind === 'stack') {
            emitPowderBurst(ev.x, ev.y, Math.max(3, Math.round(6 * partScale)), 54, maxParts);
          }
        } else if (ev.type === 'miss-trail') {
          if (!reducedMotion) {
            spawnParticle(
              'powder',
              ev.x + (Math.random() - 0.5) * 6,
              ev.y + (Math.random() - 0.5) * 6,
              (Math.random() - 0.5) * 18,
              8 + Math.random() * 14,
              2.2,
              0.24,
              '#e0f2fe',
              maxParts
            );
          }
        } else if (ev.type === 'gameover') {
          announce('Game over. Height ' + game.height + ', score ' + game.score + ', best ' + game.bestScore);
        } else if (ev.type === 'reward-complete') {
          audio.playClick();
          announce('Continued run at height ' + game.height);
        }
      }
    }

    // Core User Action Handlers
    function startFreshRun() {
      audio.ensureContext();
      audio.playClick();
      clearActivePointer();
      clearParticles();
      const storedBest = readBestScore();
      if (storedBest > game.bestScore) game.bestScore = storedBest;
      resetRunForPlay(game);
      pendingResumeFocus = false;
      resetPerfAfterInterruption(perfMonitor);
      lastTimestamp = null;
      accumulator = 0;
      syncUI(true);
      announce('New run started');
    }

    function requestDrop() {
      audio.ensureContext();
      if (beginDrop(game)) {
        audio.playDrop();
        syncUI(false);
      }
    }

    function requestContinue() {
      audio.ensureContext();
      if (beginContinue(game)) {
        audio.playClick();
        lastRewardText = '';
        syncUI(true);
        announce('Simulated reward started. Waiting one second.');
      }
    }

    function requestResume() {
      if (!game.paused) return;
      audio.ensureContext();
      audio.playClick();
      clearActivePointer();
      game.paused = false;
      pendingResumeFocus = false;
      lastTimestamp = null;
      accumulator = 0;
      resetPerfAfterInterruption(perfMonitor);
      syncUI(true);
      announce('Game resumed');
    }

    function toggleMute() {
      audio.setMuted(!audio.muted);
      if (!audio.muted) {
        audio.ensureContext();
        audio.playClick();
      }
      syncMuteUI();
    }

    // Button Event Listeners
    btnStart.addEventListener('click', function () {
      if (game.state === 'title') startFreshRun();
    });

    btnDrop.addEventListener('click', function () {
      requestDrop();
    });

    btnMute.addEventListener('click', function () {
      toggleMute();
    });

    btnRestartHud.addEventListener('click', function () {
      if (game.state !== 'title') startFreshRun();
    });

    btnRestartGameOver.addEventListener('click', function () {
      startFreshRun();
    });

    btnRestartReward.addEventListener('click', function () {
      startFreshRun();
    });

    btnRestartPause.addEventListener('click', function () {
      startFreshRun();
    });

    btnContinue.addEventListener('click', function () {
      requestContinue();
    });

    btnResume.addEventListener('click', function () {
      requestResume();
    });

    // Single pointer-event path on unobstructed playfield canvas:
    // Track eligible primary pointer and commit drop only when matching pointerup finishes inside playfield
    let activePointerId = null;

    function isPointerInsideCanvas(e) {
      if (!e || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return false;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      if (
        e.clientX < rect.left ||
        e.clientX >= rect.right ||
        e.clientY < rect.top ||
        e.clientY >= rect.bottom
      ) {
        return false;
      }
      if (typeof document.elementFromPoint === 'function') {
        return document.elementFromPoint(e.clientX, e.clientY) === canvas;
      }
      return true;
    }

    function clearActivePointer() {
      if (activePointerId !== null) {
        const pid = activePointerId;
        activePointerId = null;
        try {
          if (typeof canvas.hasPointerCapture === 'function' && canvas.hasPointerCapture(pid)) {
            canvas.releasePointerCapture(pid);
          }
        } catch (_) {}
      }
    }

    canvas.addEventListener('pointerdown', function (e) {
      if (!e.isPrimary) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (activePointerId !== null) return;
      if (game.state !== 'aiming' || game.paused || getActiveModal()) return;
      activePointerId = e.pointerId;
      e.preventDefault();
      try {
        if (typeof canvas.setPointerCapture === 'function') {
          canvas.setPointerCapture(e.pointerId);
        }
      } catch (_) {}
    });

    canvas.addEventListener('pointerup', function (e) {
      if (!e.isPrimary || activePointerId === null || e.pointerId !== activePointerId) return;
      clearActivePointer();
      if (!isPointerInsideCanvas(e)) return;
      if (game.state !== 'aiming' || game.paused || getActiveModal()) return;
      requestDrop();
    });

    canvas.addEventListener('pointercancel', function (e) {
      if (activePointerId !== null && e.pointerId === activePointerId) {
        clearActivePointer();
      }
    });

    canvas.addEventListener('lostpointercapture', function (e) {
      if (activePointerId !== null && e.pointerId === activePointerId) {
        clearActivePointer();
      }
    });

    // Keyboard input: modal focus trap + guarded Space/Enter gameplay controls
    window.addEventListener('keydown', function (e) {
      const modal = getActiveModal();
      if (modal) {
        if (e.key === 'Tab') {
          const focusables = getModalFocusables(modal);
          if (focusables.length === 0) {
            e.preventDefault();
            return;
          }
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const activeEl = document.activeElement;
          const inside = modal.contains(activeEl);
          if (e.shiftKey) {
            if (!inside || activeEl === first) {
              e.preventDefault();
              last.focus({ preventScroll: true });
            }
          } else {
            if (!inside || activeEl === last) {
              e.preventDefault();
              first.focus({ preventScroll: true });
            }
          }
          return;
        }
        if (e.code === 'Space' || e.key === ' ' || e.code === 'Enter' || e.key === 'Enter') {
          const activeEl = document.activeElement;
          const onModalButton = activeEl && activeEl.tagName === 'BUTTON' && modal.contains(activeEl);
          if (!onModalButton) {
            e.preventDefault();
            focusActiveModal();
          }
        }
        return;
      }

      if (e.repeat) return;
      const active = document.activeElement;
      const onButton = active && active.tagName === 'BUTTON';

      if (e.code === 'Space' || e.key === ' ') {
        if (onButton) return; // Let focused native buttons handle activation normally
        if (game.state === 'title' && !game.paused) {
          e.preventDefault();
          startFreshRun();
        } else if (game.state === 'aiming' && !game.paused) {
          e.preventDefault();
          requestDrop();
        }
      } else if (e.code === 'Enter' || e.key === 'Enter') {
        if (onButton) return;
        if (game.state === 'title' && !game.paused) {
          e.preventDefault();
          startFreshRun();
        }
      }
    });

    // Cross-tab localStorage synchronization for Best Score and Mute preference
    window.addEventListener('storage', function (e) {
      if (!e || e.key === STORAGE_BEST_KEY || e.key === null) {
        const latestBest = readBestScore();
        if (latestBest > game.bestScore) {
          game.bestScore = latestBest;
          syncUI(false);
        }
      }
      if (!e || e.key === STORAGE_MUTE_KEY || e.key === null) {
        audio.muted = readMutePref();
        syncMuteUI();
      }
    });

    // Visibility Pause (freezes play, miss animation, or Reward Wait; Title and Game Over stay as-is)
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        clearActivePointer();
        resetPerfAfterInterruption(perfMonitor);
        lastTimestamp = null;
        accumulator = 0;
        if (
          game.state === 'aiming' ||
          game.state === 'falling' ||
          game.state === 'settling' ||
          game.state === 'miss' ||
          game.state === 'reward'
        ) {
          game.paused = true;
          pendingResumeFocus = true;
          syncUI(false);
        }
      } else {
        lastTimestamp = null;
        accumulator = 0;
        resetPerfAfterInterruption(perfMonitor);
        if (game.paused) {
          syncUI(false);
          if (pendingResumeFocus || !overlayPause.contains(document.activeElement)) {
            pendingResumeFocus = false;
            btnResume.focus({ preventScroll: true });
          }
        }
      }
    });

    window.addEventListener('focus', function () {
      if (game.paused && pendingResumeFocus && !document.hidden) {
        pendingResumeFocus = false;
        btnResume.focus({ preventScroll: true });
      }
    });

    window.addEventListener('blur', function () {
      clearActivePointer();
    });

    window.addEventListener('pagehide', function () {
      clearActivePointer();
      resetPerfAfterInterruption(perfMonitor);
      lastTimestamp = null;
      accumulator = 0;
    });

    window.addEventListener('pageshow', function () {
      resetPerfAfterInterruption(perfMonitor);
      lastTimestamp = null;
      accumulator = 0;
    });

    document.addEventListener('freeze', function () {
      clearActivePointer();
      resetPerfAfterInterruption(perfMonitor);
      lastTimestamp = null;
      accumulator = 0;
    });

    document.addEventListener('resume', function () {
      resetPerfAfterInterruption(perfMonitor);
      lastTimestamp = null;
      accumulator = 0;
    });

    /* =========================================================================
       9. SINGLE REQUESTANIMATIONFRAME LOOP (FIXED 1/60s STEP)
       ========================================================================= */
    let lastTimestamp = null;
    let accumulator = 0;

    function frame(ts) {
      if (lastTimestamp === null) {
        lastTimestamp = ts;
      }
      const rawMs = ts - lastTimestamp;
      lastTimestamp = ts;

      const isForegroundPlay = !document.hidden && !game.paused &&
        (game.state === 'aiming' || game.state === 'falling' || game.state === 'settling');

      if (wasForegroundPlay && !isForegroundPlay) {
        resetPerfAfterInterruption(perfMonitor);
      }
      wasForegroundPlay = isForegroundPlay;

      if (samplePerfFrame(perfMonitor, rawMs, isForegroundPlay)) {
        resizeCanvas();
      }

      if (!game.paused && !document.hidden) {
        const clampedDt = Math.min(MAX_FRAME_DT, Math.max(0, rawMs / 1000));
        accumulator += clampedDt;

        let steps = 0;
        while (accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
          const evs = stepSimulation(game, FIXED_DT, { reducedMotion: reducedMotion });
          if (evs.length > 0) handleSimEvents(evs);
          updateVisualEffects(FIXED_DT, reducedMotion, perfMonitor.reducedQuality);
          accumulator -= FIXED_DT;
          steps++;
        }
        if (steps >= MAX_STEPS_PER_FRAME && accumulator >= FIXED_DT) {
          accumulator = 0;
        }
      }

      syncUI(true);

      ctx.setTransform(canvasScaleX, 0, 0, canvasScaleY, 0, 0);
      renderScene(ctx, artCache, game, reducedMotion, perfMonitor.reducedQuality);

      requestAnimationFrame(frame);
    }

    // Boot
    syncMuteUI();
    resizeCanvas();

    // Support ?autostart=1 for automated testing & quick launch
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('autostart') === '1') {
        resetRunForPlay(game);
      }
    } catch (_) {}

    syncUI(false);
    requestAnimationFrame(frame);
  })();
  