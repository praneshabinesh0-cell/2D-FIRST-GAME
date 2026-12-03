"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "game.js"), "utf8");

function createGame(storage = new Map(), reducedMotion = false, randomValue = Math.random) {
  const listeners = new Map();
  const elements = new Map();
  const gradients = { addColorStop() {} };
  const drawnText = [];
  const context = new Proxy({
    setTransform() {},
    fillText(text) { drawnText.push(String(text)); },
    createRadialGradient() { return gradients; },
    createLinearGradient() { return gradients; }
  }, {
    get(target, key) {
      if (key in target) {
        return target[key];
      }
      return () => {};
    }
  });
  const canvas = {
    width: 960,
    height: 640,
    getContext() { return context; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 960, height: 640 }; },
    addEventListener(name, callback) { listeners.set(`canvas:${name}`, callback); }
  };
  elements.set("game", canvas);
  for (const id of ["score", "fps", "frame", "game-status"]) {
    elements.set(id, { textContent: "000000" });
  }

  const windowListeners = new Map();
  const sandboxWindow = {
    devicePixelRatio: 1,
    addEventListener(name, callback) { windowListeners.set(name, callback); },
    localStorage: {
      getItem(key) { return storage.has(key) ? storage.get(key) : null; },
      setItem(key, value) { storage.set(key, String(value)); }
    },
    matchMedia() { return { matches: reducedMotion }; },
    AudioContext: undefined,
    webkitAudioContext: undefined
  };
  const sandboxMath = Object.create(Math);
  sandboxMath.random = typeof randomValue === "function"
    ? randomValue
    : () => randomValue;
  const sandboxDocument = {
    hidden: false,
    getElementById(id) { return elements.get(id); },
    addEventListener(name, callback) { listeners.set(`document:${name}`, callback); }
  };
  const sandbox = {
    console,
    Math: sandboxMath,
    window: sandboxWindow,
    document: sandboxDocument,
    __listeners: listeners,
    __windowListeners: windowListeners,
    __storage: storage,
    __drawnText: drawnText,
    __elements: elements,
    requestAnimationFrame() {},
    setTimeout,
    clearTimeout
  };

  vm.createContext(sandbox);
  vm.runInContext(
    `${source}\nglobalThis.__gameTest = {
      GameState, LEVELS, particles, projectiles, debrisField, edgeWarnings,
      pendingSpawnWaves, scorePopups, satellites, get gameState() { return gameState; },
      get level() { return level; }, get score() { return score; },
      get bestScore() { return bestScore; },
      get timeRemaining() { return timeRemaining; },
      get networkIntegrity() { return networkIntegrity; },
      get comboMultiplier() { return comboMultiplier; },
      get shotsFired() { return shotsFired; }, get shotsHit() { return shotsHit; },
      get missionPaused() { return missionPaused; },
      get reducedMotionPreference() { return reducedMotion; },
      get mouseFiring() { return mouseFiring; },
      get aimAngle() { return aimAngle; },
      get accessibleStatus() { return __elements.get("game-status").textContent; },
      get uiTransitionLock() { return uiTransitionLock; },
      Debris, SoundFX, beginMission, beginNextLevel, restartMission, togglePause, update,
      spawnParticleBurst, createSpawnWave, queueSpawnWave, updateSpawnWarnings, fireIfReady,
      getScreenShakeOffset,
      triggerCanvas(name, event = {}) { __listeners.get(\`canvas:\${name}\`)(event); },
      triggerWindow(name, event = {}) { __windowListeners.get(name)(event); },
      getSavedPreference(key) { return __storage.get(key); },
      get drawnText() { return __drawnText; },
      drawHud,
      setTime(value) { timeRemaining = value; },
      setIntegrity(value) { networkIntegrity = value; },
      setShakeTimer(value) { shakeTimer = value; },
      setShotStats(fired, hit) { shotsFired = fired; shotsHit = hit; },
      setLevel(value) { level = value; },
      setCombo(hits, multiplier) { comboHits = hits; comboMultiplier = multiplier; },
      get canvasListeners() { return Array.from(listeners.keys()); },
      get windowListeners() { return Array.from(windowListeners.keys()); }
    };`,
    sandbox
  );
  return sandbox.__gameTest;
}

test("level configuration defines the two tuned waves", () => {
  const game = createGame();
  assert.equal(game.LEVELS.length, 2);
  assert.equal(Object.isFrozen(game.LEVELS), true);
  assert.equal(Object.isFrozen(game.LEVELS[0]), true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(game.LEVELS.map(({ name, duration, spawnInterval, burstChance }) => ({
      name, duration, spawnInterval, burstChance
    })))),
    [
      { name: "Low Orbit Drift", duration: 45, spawnInterval: 1.4, burstChance: 0 },
      { name: "Kessler Cascade", duration: 60, spawnInterval: 0.95, burstChance: 0.25 }
    ]
  );
});

test("level two cluster warnings launch three shards from one edge", () => {
  const game = createGame(new Map(), false, 0.1);
  game.beginMission();
  game.setLevel(2);
  const wave = game.createSpawnWave();
  assert.equal(wave.entries.length, 3);
  assert.equal(wave.entries.every((entry) => entry.type === "shard"), true);
  assert.equal(wave.warn, true);

  game.queueSpawnWave();
  assert.equal(game.pendingSpawnWaves.length, 1);
  assert.equal(game.edgeWarnings[0].remaining, 0.6);
  assert.equal(game.debrisField.length, 0);
  game.updateSpawnWarnings(0.6);
  assert.equal(game.debrisField.length, 3);
  assert.equal(game.debrisField.every((debris) => debris.y === -12), true);
});

test("mission start and restart restore the initial mission state", () => {
  const game = createGame();
  game.beginMission();
  game.setIntegrity(2);
  game.setTime(1);
  game.beginNextLevel();
  assert.equal(game.level, 2);
  game.restartMission();
  assert.equal(game.gameState, game.GameState.PLAYING);
  assert.equal(game.level, 1);
  assert.equal(game.timeRemaining, 45);
  assert.equal(game.networkIntegrity, 5);
  assert.equal(game.projectiles.length, 0);
  assert.equal(game.debrisField.length, 0);
});

test("level-clear bonus matches the remaining network integrity", () => {
  const game = createGame();
  game.beginMission();
  game.setIntegrity(3);
  game.setTime(0.01);
  game.update(0.02);
  assert.equal(game.gameState, game.GameState.LEVEL_CLEAR);
  assert.equal(game.score, 750);
  assert.match(game.accessibleStatus, /survival bonus 750 points/i);
  game.beginNextLevel();
  assert.equal(game.level, 2);
  assert.equal(game.timeRemaining, 60);
});

test("pause freezes mission time until the player resumes", () => {
  const game = createGame();
  game.beginMission();
  game.setTime(30);
  game.togglePause();
  const pausedTime = game.timeRemaining;
  game.update(0.5);
  assert.equal(game.timeRemaining, pausedTime);
  game.update(0.3);
  game.togglePause();
  game.update(0.1);
  assert.ok(game.timeRemaining < pausedTime);
});

test("mission transitions announce their status to assistive technology", () => {
  const game = createGame();
  game.beginMission();
  assert.match(game.accessibleStatus, /Level 1, Low Orbit Drift/);
  game.togglePause();
  assert.equal(game.accessibleStatus, "Mission paused.");
  game.update(0.3);
  game.togglePause();
  assert.equal(game.accessibleStatus, "Mission resumed.");
});

test("the win announcement includes hit accuracy", () => {
  const game = createGame();
  game.beginMission();
  game.setLevel(2);
  game.setShotStats(8, 3);
  game.setTime(0.01);
  game.update(0.02);
  assert.equal(game.gameState, game.GameState.WIN);
  assert.match(game.accessibleStatus, /Accuracy 38 percent, 3 hits from 8 shots/);
});

test("the R shortcut restarts an active mission", () => {
  const game = createGame();
  game.beginMission();
  game.setLevel(2);
  game.setTime(12);
  game.setIntegrity(2);
  game.setShotStats(5, 3);
  game.projectiles.push({ x: 100, y: 100, velocityX: 0, velocityY: 0, radius: 3.5 });
  game.triggerWindow("keydown", { code: "KeyR", preventDefault() {} });
  assert.equal(game.gameState, game.GameState.PLAYING);
  assert.equal(game.level, 1);
  assert.equal(game.timeRemaining, 45);
  assert.equal(game.networkIntegrity, 5);
  assert.equal(game.shotsFired, 0);
  assert.equal(game.projectiles.length, 0);
});

test("reduced-motion preference disables screen shake", () => {
  const game = createGame(new Map(), true);
  assert.equal(game.reducedMotionPreference, true);
  game.setShakeTimer(0.2);
  assert.deepEqual(JSON.parse(JSON.stringify(game.getScreenShakeOffset())), { x: 0, y: 0 });
});

test("pointer cancellation stops held mouse firing", () => {
  const game = createGame();
  game.beginMission();
  game.triggerCanvas("pointerdown", {
    button: 0,
    pointerType: "mouse",
    clientX: 120,
    clientY: 120,
    preventDefault() {}
  });
  assert.equal(game.mouseFiring, true);
  game.triggerWindow("pointercancel");
  assert.equal(game.mouseFiring, false);
});

test("the first mouse shot follows the click target immediately", () => {
  const game = createGame();
  game.beginMission();
  game.triggerCanvas("pointerdown", {
    button: 0,
    pointerType: "mouse",
    clientX: 900,
    clientY: 320,
    preventDefault() {}
  });
  assert.equal(game.projectiles.length, 1);
  assert.ok(game.projectiles[0].velocityX > 550);
  assert.ok(Math.abs(game.projectiles[0].velocityY) < 0.001);
});

test("keyboard direction keys rotate the defense turret", () => {
  const game = createGame();
  game.beginMission();
  const startingAngle = game.aimAngle;
  game.triggerWindow("keydown", { code: "ArrowRight", preventDefault() {} });
  game.update(0.05);
  assert.ok(game.aimAngle > startingAngle);
});

test("swept projectile collision catches fast shots crossing debris", () => {
  const game = createGame();
  game.beginMission();
  game.setTime(30);
  game.projectiles.push({
    x: 100,
    y: 200,
    velocityX: 10000,
    velocityY: 0,
    radius: 3.5
  });
  game.debrisField.push(new game.Debris("bolt", 350, 200, 0, 0));
  game.update(0.05);
  assert.equal(game.shotsHit, 1);
  assert.equal(game.debrisField.length, 0);
  assert.equal(game.projectiles.length, 0);
});

test("audio mute preference survives a new game session", () => {
  const storage = new Map();
  const firstGame = createGame(storage);
  assert.equal(firstGame.SoundFX.isMuted(), false);
  firstGame.SoundFX.toggle();
  assert.equal(firstGame.getSavedPreference("g0190-audio-muted"), "true");

  const nextGame = createGame(storage);
  assert.equal(nextGame.SoundFX.isMuted(), true);
});

test("best score persists across runs without resetting the current score", () => {
  const storage = new Map();
  const game = createGame(storage);
  game.beginMission();
  game.setTime(30);
  game.projectiles.push({ x: 100, y: 200, velocityX: 0, velocityY: 0, radius: 3.5 });
  game.debrisField.push(new game.Debris("shard", 100, 200, 0, 0));
  game.update(0.01);
  assert.equal(game.score, 100);
  assert.equal(game.bestScore, 100);
  game.restartMission();
  assert.equal(game.score, 0);
  assert.equal(game.bestScore, 100);
  assert.equal(createGame(storage).bestScore, 100);
});

test("the HUD displays the saved best score", () => {
  const game = createGame(new Map([["g0190-best-score", "1234"]]));
  game.drawHud();
  assert.ok(game.drawnText.includes("BEST 001234"));
});

test("particle bursts respect the global particle limit", () => {
  const game = createGame();
  for (let index = 0; index < 30; index += 1) {
    game.spawnParticleBurst(100, 100, "#fff");
  }
  assert.equal(game.particles.length, 250);
});
