"use strict";

const canvas = document.getElementById("game");
const context = canvas.getContext("2d");
const scoreElement = document.getElementById("score");
const statusElement = document.getElementById("game-status");
const fpsElement = document.getElementById("fps");
const frameElement = document.getElementById("frame");

// Canvas geometry, mission tuning, and the finite-state graph.
const WIDTH = 960;
const HEIGHT = 640;
const CENTER_X = WIDTH / 2;
const CENTER_Y = HEIGHT / 2;
const ORBIT_RADIUS = 130;
const FIRE_COOLDOWN = 0.22;
const MAX_DELTA = 0.05;
const TWO_PI = Math.PI * 2;
const MAX_NETWORK_INTEGRITY = 5;
const MAX_PARTICLES = 250;
const WARNING_DURATION = 0.6;
const reducedMotion = Boolean(
  window.matchMedia &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches
);
const sceneMotionScale = reducedMotion ? 0.35 : 1;
const PAUSE_BUTTON = { x: 805, y: 13, width: 39, height: 38 };
const MUTE_BUTTON = { x: 855, y: 13, width: 39, height: 38 };
const AIM_KEY_DIRECTIONS = Object.freeze({
  ArrowUp: "up",
  KeyW: "up",
  ArrowRight: "right",
  KeyD: "right",
  ArrowDown: "down",
  KeyS: "down",
  ArrowLeft: "left",
  KeyA: "left"
});
const AUDIO_PREFERENCE_KEY = "g0190-audio-muted";
const BEST_SCORE_KEY = "g0190-best-score";
const GameState = Object.freeze({
  TITLE: "TITLE",
  PLAYING: "PLAYING",
  LEVEL_CLEAR: "LEVEL_CLEAR",
  WIN: "WIN",
  LOSE: "LOSE"
});
const STATE_TRANSITIONS = Object.freeze({
  TITLE: [GameState.PLAYING],
  PLAYING: [GameState.PLAYING, GameState.LEVEL_CLEAR, GameState.WIN, GameState.LOSE],
  LEVEL_CLEAR: [GameState.PLAYING],
  WIN: [GameState.PLAYING],
  LOSE: [GameState.PLAYING]
});
const RESTART_BUTTON = { x: 907, y: 13, width: 39, height: 38 };
const LEVELS = Object.freeze([
  Object.freeze({
    name: "Low Orbit Drift",
    duration: 45,
    spawnInterval: 1.4,
    speedMultiplier: 1,
    largeDebrisChance: 0.62,
    burstChance: 0,
    rampDuration: 15,
    speedRamp: 0.42,
    spawnRamp: 0.24
  }),
  Object.freeze({
    name: "Kessler Cascade",
    duration: 60,
    spawnInterval: 0.95,
    speedMultiplier: 1.48,
    largeDebrisChance: 0.58,
    burstChance: 0.25,
    rampDuration: 0,
    speedRamp: 0,
    spawnRamp: 0
  })
]);
function readAudioPreference() {
  try {
    return window.localStorage.getItem(AUDIO_PREFERENCE_KEY) === "true";
  } catch (error) {
    console.warn("Could not read the saved audio preference.", error);
    return false;
  }
}

function readBestScore() {
  try {
    const storedScore = Number.parseInt(window.localStorage.getItem(BEST_SCORE_KEY), 10);
    return Number.isSafeInteger(storedScore) && storedScore > 0 ? storedScore : 0;
  } catch (error) {
    console.warn("Could not read the saved best score.", error);
    return 0;
  }
}

function saveBestScore(value) {
  try {
    window.localStorage.setItem(BEST_SCORE_KEY, String(value));
  } catch (error) {
    console.warn("Could not save the best score.", error);
  }
}

// Procedural Web Audio effects stay dormant until a user gesture unlocks them.
const SoundFX = (() => {
  let audioContext = null;
  let muted = readAudioPreference();

  function unlock() {
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) {
      return false;
    }

    if (!audioContext) {
      audioContext = new AudioContextConstructor();
    }
    if (audioContext.state === "suspended") {
      audioContext.resume().catch((error) => {
        console.error("Could not resume audio playback.", error);
      });
    }
    return true;
  }

  function tone(startFrequency, endFrequency, duration, waveform, volume, delay = 0) {
    if (muted || !audioContext) {
      return;
    }

    const startTime = audioContext.currentTime + delay;
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    oscillator.type = waveform;
    oscillator.frequency.setValueAtTime(startFrequency, startTime);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(1, endFrequency), startTime + duration);
    gain.gain.setValueAtTime(volume, startTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
    oscillator.connect(gain);
    gain.connect(audioContext.destination);
    oscillator.start(startTime);
    oscillator.stop(startTime + duration);
  }

  return {
    unlock,
    toggle() {
      muted = !muted;
      try {
        window.localStorage.setItem(AUDIO_PREFERENCE_KEY, String(muted));
      } catch (error) {
        console.warn("Could not save the audio preference.", error);
      }
      return muted;
    },
    isMuted() {
      return muted;
    },
    laser() {
      tone(980, 190, 0.11, "sawtooth", 0.055);
    },
    explosion() {
      tone(115, 38, 0.28, "triangle", 0.16);
      tone(510, 90, 0.12, "sawtooth", 0.035);
    },
    satelliteAlarm() {
      tone(700, 260, 0.19, "square", 0.055);
      tone(470, 180, 0.22, "square", 0.045, 0.12);
    },
    levelClear() {
      tone(523, 784, 0.22, "sine", 0.07);
      tone(659, 988, 0.25, "sine", 0.06, 0.17);
      tone(784, 1175, 0.34, "sine", 0.06, 0.34);
    }
  };
})();

// Long-lived scene entities and resettable mission state.
const stars = Array.from({ length: 80 }, () => ({
  x: Math.random() * WIDTH,
  y: Math.random() * HEIGHT,
  radius: 0.45 + Math.random() * 1.35,
  opacity: 0.22 + Math.random() * 0.63,
  phase: Math.random() * TWO_PI,
  twinkleSpeed: 0.7 + Math.random() * 1.8,
  driftSpeed: 2 + Math.random() * 8
}));

const satellites = Array.from({ length: 4 }, () => ({
  phase: 0,
  flash: 0
}));

const projectiles = [];
const debrisField = [];
const particles = [];
const scorePopups = [];
const pendingSpawnWaves = [];
const edgeWarnings = [];
let gameState = GameState.TITLE;
let missionPaused = false;
let score = 0;
let bestScore = readBestScore();
let level = 1;
let timeRemaining = LEVELS[0].duration;
let levelClearBonus = 0;
let networkIntegrity = MAX_NETWORK_INTEGRITY;
let shotsFired = 0;
let shotsHit = 0;
let comboHits = 0;
let comboMultiplier = 1;
let elapsed = 0;
let frameCount = 0;
let fps = 0;
let fpsElapsed = 0;
let fpsFrameCount = 0;
let spawnTimer = LEVELS[0].spawnInterval;
let fireTimer = 0;
let muzzleFlashTimer = 0;
let shakeTimer = 0;
let uiTransitionLock = 0;
let aimAngle = -Math.PI / 2;
let pointerX = CENTER_X;
let pointerY = CENTER_Y - 100;
let pointerVisible = false;
let mouseFiring = false;
let spaceFiring = false;
const aimKeys = new Set();
let windowFocused = true;
let lastTimestamp = 0;

function resizeCanvas() {
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(WIDTH * pixelRatio);
  canvas.height = Math.round(HEIGHT * pixelRatio);
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
}

function updatePointer(event) {
  const bounds = canvas.getBoundingClientRect();
  aimKeys.clear();
  pointerX = ((event.clientX - bounds.left) / bounds.width) * WIDTH;
  pointerY = ((event.clientY - bounds.top) / bounds.height) * HEIGHT;
  pointerVisible = true;
}

class Debris {
  constructor(type, x, y, velocityX, velocityY) {
    this.type = type;
    this.x = x;
    this.y = y;
    this.velocityX = velocityX;
    this.velocityY = velocityY;
    this.radius = type === "shard" ? 24 : 11;
    this.rotation = Math.random() * TWO_PI;
    this.spin = (Math.random() - 0.5) * (type === "shard" ? 1.8 : 3.2);
    this.vertices = this.makeVertices();
  }

  makeVertices() {
    const vertexCount = this.type === "shard"
      ? 9 + Math.floor(Math.random() * 4)
      : 6 + Math.floor(Math.random() * 3);

    return Array.from({ length: vertexCount }, (_, index) => {
      const angle = (index / vertexCount) * TWO_PI;
      const irregularity = this.type === "shard"
        ? 0.63 + Math.random() * 0.48
        : 0.76 + Math.random() * 0.38;
      return {
        x: Math.cos(angle) * this.radius * irregularity,
        y: Math.sin(angle) * this.radius * irregularity
      };
    });
  }

  update(deltaTime) {
    this.x += this.velocityX * deltaTime;
    this.y += this.velocityY * deltaTime;
    this.rotation += this.spin * deltaTime;
  }
}

function getLevelConfig() {
  return LEVELS[level - 1];
}

function getRampProgress(config) {
  if (config.rampDuration <= 0 || timeRemaining >= config.rampDuration) {
    return 0;
  }
  return Math.min(1, (config.rampDuration - timeRemaining) / config.rampDuration);
}

function getCurrentSpeedMultiplier(config) {
  return config.speedMultiplier * (1 + config.speedRamp * getRampProgress(config));
}

function getCurrentSpawnInterval(config) {
  return config.spawnInterval * (1 - config.spawnRamp * getRampProgress(config));
}

function spawnDebris(edge, edgePosition, entry, warned) {
  const margin = warned ? 12 : 36;
  const x = edge === 1
    ? WIDTH + margin
    : edge === 3
      ? -margin
      : edgePosition * WIDTH;
  const y = edge === 0
    ? -margin
    : edge === 2
      ? HEIGHT + margin
      : edgePosition * HEIGHT;
  const targetX = CENTER_X + Math.cos(entry.targetAngle) * ORBIT_RADIUS;
  const targetY = CENTER_Y + Math.sin(entry.targetAngle) * ORBIT_RADIUS;
  const directionX = targetX - x;
  const directionY = targetY - y;
  const distance = Math.hypot(directionX, directionY) || 1;

  debrisField.push(new Debris(
    entry.type,
    x,
    y,
    (directionX / distance) * entry.speed,
    (directionY / distance) * entry.speed
  ));
}

function createSpawnWave() {
  const config = getLevelConfig();
  const edge = Math.floor(Math.random() * 4);
  const edgePosition = 0.16 + Math.random() * 0.68;
  const cluster = Math.random() < config.burstChance;
  const entries = [];
  const speedMultiplier = getCurrentSpeedMultiplier(config);
  const baseTargetAngle = Math.random() * TWO_PI;

  if (cluster) {
    for (let index = 0; index < 3; index += 1) {
      const positionOffset = (index - 1) * 0.045;
      entries.push({
        type: "shard",
        position: Math.max(0.08, Math.min(0.92, edgePosition + positionOffset)),
        targetAngle: baseTargetAngle + (index - 1) * 0.16,
        speed: (65 + Math.random() * 35) * speedMultiplier
      });
    }
  } else {
    const type = Math.random() < config.largeDebrisChance ? "shard" : "bolt";
    const baseSpeed = type === "shard"
      ? 65 + Math.random() * 35
      : 105 + Math.random() * 45;
    entries.push({
      type,
      position: edgePosition,
      targetAngle: baseTargetAngle,
      speed: baseSpeed * speedMultiplier
    });
  }

  return {
    edge,
    position: edgePosition,
    entries,
    warn: cluster || entries.some((entry) => entry.speed >= 125)
  };
}

function launchSpawnWave(wave) {
  for (const entry of wave.entries) {
    spawnDebris(wave.edge, entry.position, entry, wave.warn);
  }
}

function queueSpawnWave() {
  const wave = createSpawnWave();
  if (!wave.warn) {
    launchSpawnWave(wave);
    return;
  }

  pendingSpawnWaves.push({ ...wave, remaining: WARNING_DURATION });
  edgeWarnings.push({
    edge: wave.edge,
    position: wave.position,
    remaining: WARNING_DURATION
  });
}

function updateSpawnWarnings(deltaTime) {
  for (let index = pendingSpawnWaves.length - 1; index >= 0; index -= 1) {
    const wave = pendingSpawnWaves[index];
    wave.remaining -= deltaTime;
    if (wave.remaining <= 0) {
      launchSpawnWave(wave);
      pendingSpawnWaves.splice(index, 1);
    }
  }

  for (let index = edgeWarnings.length - 1; index >= 0; index -= 1) {
    edgeWarnings[index].remaining -= deltaTime;
    if (edgeWarnings[index].remaining <= 0) {
      edgeWarnings.splice(index, 1);
    }
  }
}

function fireProjectile() {
  const muzzleDistance = 42;
  const muzzleX = CENTER_X + Math.cos(aimAngle) * muzzleDistance;
  const muzzleY = CENTER_Y + Math.sin(aimAngle) * muzzleDistance;
  const speed = 560;

  projectiles.push({
    x: muzzleX,
    y: muzzleY,
    velocityX: Math.cos(aimAngle) * speed,
    velocityY: Math.sin(aimAngle) * speed,
    radius: 3.5
  });
  shotsFired += 1;
  muzzleFlashTimer = 0.09;
  SoundFX.laser();
}

function fireIfReady() {
  if (fireTimer <= 0) {
    fireProjectile();
    fireTimer = FIRE_COOLDOWN;
  }
}

function aimTurret(deltaTime, snap = false) {
  const targetAngle = Math.atan2(pointerY - CENTER_Y, pointerX - CENTER_X);
  if (snap) {
    aimAngle = targetAngle;
    return;
  }

  const angleDifference = Math.atan2(
    Math.sin(targetAngle - aimAngle),
    Math.cos(targetAngle - aimAngle)
  );
  aimAngle += angleDifference * (1 - Math.exp(-12 * deltaTime));
}

function updateKeyboardAim() {
  const horizontal = (aimKeys.has("right") ? 1 : 0) - (aimKeys.has("left") ? 1 : 0);
  const vertical = (aimKeys.has("down") ? 1 : 0) - (aimKeys.has("up") ? 1 : 0);
  if (horizontal === 0 && vertical === 0) {
    return;
  }

  const length = Math.hypot(horizontal, vertical);
  pointerX = CENTER_X + (horizontal / length) * 180;
  pointerY = CENTER_Y + (vertical / length) * 180;
  pointerVisible = false;
}

function announce(message) {
  statusElement.textContent = message;
}

function getAccuracyPercent() {
  return shotsFired === 0 ? 0 : Math.round((shotsHit / shotsFired) * 100);
}

// State transitions and mission lifecycle.
function transitionTo(nextState) {
  if (!STATE_TRANSITIONS[gameState].includes(nextState)) {
    throw new Error(`Invalid game state transition: ${gameState} -> ${nextState}`);
  }
  gameState = nextState;
  const announcements = {
    TITLE: "Mission briefing. Click Start Mission or press Enter to begin.",
    PLAYING: `Level ${level}, ${getLevelConfig().name}. Network integrity ${networkIntegrity} of ${MAX_NETWORK_INTEGRITY}.`,
    LEVEL_CLEAR: `Level 1 clear. Survival bonus ${levelClearBonus} points. Launch level 2 to continue.`,
    WIN: `Orbital network secured. Final score ${score}. Accuracy ${getAccuracyPercent()} percent, ${shotsHit} hits from ${shotsFired} shots.`,
    LOSE: `Network collapse. Final score ${score}. Accuracy ${getAccuracyPercent()} percent, ${shotsHit} hits from ${shotsFired} shots.`
  };
  announce(announcements[nextState]);
}

function awardScore(points) {
  score += points;
  scoreElement.textContent = String(score).padStart(6, "0");
  if (score > bestScore) {
    bestScore = score;
    saveBestScore(bestScore);
  }
}

function resetRun() {
  missionPaused = false;
  aimKeys.clear();
  score = 0;
  scoreElement.textContent = "000000";
  level = 1;
  timeRemaining = LEVELS[0].duration;
  levelClearBonus = 0;
  networkIntegrity = MAX_NETWORK_INTEGRITY;
  shotsFired = 0;
  shotsHit = 0;
  comboHits = 0;
  comboMultiplier = 1;
  elapsed = 0;
  spawnTimer = LEVELS[0].spawnInterval;
  fireTimer = 0;
  muzzleFlashTimer = 0;
  shakeTimer = 0;
  uiTransitionLock = 0;
  aimAngle = -Math.PI / 2;
  projectiles.length = 0;
  debrisField.length = 0;
  particles.length = 0;
  scorePopups.length = 0;
  pendingSpawnWaves.length = 0;
  edgeWarnings.length = 0;
  for (const satellite of satellites) {
    satellite.phase = 0;
    satellite.flash = 0;
  }
  mouseFiring = false;
  spaceFiring = false;
}

function beginMission() {
  resetRun();
  transitionTo(GameState.PLAYING);
}

function beginNextLevel() {
  level = 2;
  timeRemaining = LEVELS[1].duration;
  spawnTimer = LEVELS[1].spawnInterval;
  fireTimer = 0;
  projectiles.length = 0;
  debrisField.length = 0;
  pendingSpawnWaves.length = 0;
  edgeWarnings.length = 0;
  transitionTo(GameState.PLAYING);
}

function restartMission() {
  resetRun();
  transitionTo(GameState.PLAYING);
  uiTransitionLock = 0.28;
}

function togglePause() {
  if (gameState !== GameState.PLAYING || uiTransitionLock > 0) {
    return;
  }
  missionPaused = !missionPaused;
  if (missionPaused) {
    mouseFiring = false;
    spaceFiring = false;
  }
  announce(missionPaused ? "Mission paused." : "Mission resumed.");
  lastTimestamp = 0;
  uiTransitionLock = 0.28;
}

function getPrimaryButtonBounds() {
  if (missionPaused) {
    return { x: 354, y: 429, width: 252, height: 48 };
  }
  if (gameState === GameState.TITLE) {
    return { x: 356, y: 418, width: 248, height: 50 };
  }
  if (gameState === GameState.LEVEL_CLEAR) {
    return { x: 332, y: 385, width: 296, height: 48 };
  }
  return { x: 354, y: 429, width: 252, height: 48 };
}

function activatePrimaryAction() {
  if (uiTransitionLock > 0) {
    return;
  }

  if (gameState === GameState.PLAYING && missionPaused) {
    togglePause();
  } else if (gameState === GameState.TITLE) {
    beginMission();
  } else if (gameState === GameState.LEVEL_CLEAR) {
    beginNextLevel();
  } else if (gameState === GameState.WIN || gameState === GameState.LOSE) {
    restartMission();
  }
  uiTransitionLock = 0.28;
}

function isPointInside(pointX, pointY, bounds) {
  return pointX >= bounds.x &&
    pointX <= bounds.x + bounds.width &&
    pointY >= bounds.y &&
    pointY <= bounds.y + bounds.height;
}

function spawnParticleBurst(x, y, color) {
  const count = 12 + Math.floor(Math.random() * 7);
  for (let index = 0; index < count && particles.length < MAX_PARTICLES; index += 1) {
    const angle = Math.random() * TWO_PI;
    const speed = 65 + Math.random() * 155;
    const lifetime = 0.3 + Math.random() * 0.4;
    particles.push({
      x,
      y,
      velocityX: Math.cos(angle) * speed,
      velocityY: Math.sin(angle) * speed,
      age: 0,
      lifetime,
      radius: 1 + Math.random() * 2,
      color
    });
  }
}

function addScorePopup(x, y, points, multiplier) {
  scorePopups.push({
    x,
    y,
    text: `+${points}`,
    multiplier,
    age: 0,
    lifetime: 0.95
  });
}

function spawnFragments(shard) {
  const originalAngle = Math.atan2(shard.velocityY, shard.velocityX);
  const fragmentSpeed = Math.hypot(shard.velocityX, shard.velocityY) * 1.45;
  const splitAngle = (28 * Math.PI) / 180;

  for (const direction of [-1, 1]) {
    const angle = originalAngle + splitAngle * direction;
    debrisField.push(new Debris(
      "bolt",
      shard.x + Math.cos(angle) * 5,
      shard.y + Math.sin(angle) * 5,
      Math.cos(angle) * fragmentSpeed,
      Math.sin(angle) * fragmentSpeed
    ));
  }
}

function projectileIntersectsDebris(projectile, debris) {
  const startX = projectile.previousX ?? projectile.x;
  const startY = projectile.previousY ?? projectile.y;
  const segmentX = projectile.x - startX;
  const segmentY = projectile.y - startY;
  const segmentLengthSquared = segmentX * segmentX + segmentY * segmentY;
  const projection = segmentLengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, (
      (debris.x - startX) * segmentX +
      (debris.y - startY) * segmentY
    ) / segmentLengthSquared));
  const nearestX = startX + projection * segmentX;
  const nearestY = startY + projection * segmentY;
  const collisionRadius = projectile.radius + debris.radius;
  const distanceX = debris.x - nearestX;
  const distanceY = debris.y - nearestY;
  return distanceX * distanceX + distanceY * distanceY <= collisionRadius * collisionRadius;
}

// Delta-time simulation, collision handling, and timed spawn warnings.
function update(deltaTime) {
  uiTransitionLock = Math.max(0, uiTransitionLock - deltaTime);
  if (missionPaused) {
    return;
  }

  elapsed += deltaTime;
  muzzleFlashTimer = Math.max(0, muzzleFlashTimer - deltaTime);
  shakeTimer = Math.max(0, shakeTimer - deltaTime);

  for (const star of stars) {
    star.y += star.driftSpeed * deltaTime * sceneMotionScale;
    if (star.y > HEIGHT + 2) {
      star.y = -2;
      star.x = Math.random() * WIDTH;
    }
  }

  for (const satellite of satellites) {
    satellite.phase += 0.18 * deltaTime * sceneMotionScale;
    satellite.flash = Math.max(0, satellite.flash - deltaTime);
  }

  for (let index = particles.length - 1; index >= 0; index -= 1) {
    const particle = particles[index];
    particle.age += deltaTime;
    particle.x += particle.velocityX * deltaTime;
    particle.y += particle.velocityY * deltaTime;
    particle.velocityX *= 0.985;
    particle.velocityY *= 0.985;
    if (particle.age >= particle.lifetime) {
      particles.splice(index, 1);
    }
  }

  for (let index = scorePopups.length - 1; index >= 0; index -= 1) {
    const popup = scorePopups[index];
    popup.age += deltaTime;
    popup.y -= 28 * deltaTime;
    if (popup.age >= popup.lifetime) {
      scorePopups.splice(index, 1);
    }
  }

  if (gameState !== GameState.PLAYING) {
    return;
  }

  updateSpawnWarnings(deltaTime);
  fireTimer = Math.max(0, fireTimer - deltaTime);
  timeRemaining = Math.max(0, timeRemaining - deltaTime);
  if (timeRemaining <= 0) {
    mouseFiring = false;
    spaceFiring = false;
    if (level === 1) {
      levelClearBonus = networkIntegrity * 250;
      awardScore(levelClearBonus);
      transitionTo(GameState.LEVEL_CLEAR);
    } else {
      transitionTo(GameState.WIN);
    }
    SoundFX.levelClear();
    return;
  }

  aimTurret(deltaTime);

  if (mouseFiring || spaceFiring) {
    fireIfReady();
  }

  spawnTimer -= deltaTime;
  while (spawnTimer <= 0) {
    const config = getLevelConfig();
    queueSpawnWave();
    spawnTimer += getCurrentSpawnInterval(config);
  }

  for (const projectile of projectiles) {
    projectile.previousX = projectile.x;
    projectile.previousY = projectile.y;
    projectile.x += projectile.velocityX * deltaTime;
    projectile.y += projectile.velocityY * deltaTime;
  }

  for (const debris of debrisField) {
    debris.update(deltaTime);
  }

  for (let projectileIndex = projectiles.length - 1; projectileIndex >= 0; projectileIndex -= 1) {
    const projectile = projectiles[projectileIndex];
    let hit = false;

    for (let debrisIndex = debrisField.length - 1; debrisIndex >= 0; debrisIndex -= 1) {
      const debris = debrisField[debrisIndex];
      if (projectileIntersectsDebris(projectile, debris)) {
        projectiles.splice(projectileIndex, 1);
        debrisField.splice(debrisIndex, 1);
        const basePoints = debris.type === "shard" ? 100 : 50;
        comboHits += 1;
        comboMultiplier = Math.min(4, 1 + Math.floor(comboHits / 3));
        awardScore(basePoints * comboMultiplier);
        shotsHit += 1;
        addScorePopup(debris.x, debris.y, basePoints, comboMultiplier);
        spawnParticleBurst(debris.x, debris.y, debris.type === "shard" ? "#ffc36e" : "#71edff");
        SoundFX.explosion();

        if (debris.type === "shard") {
          spawnFragments(debris);
        }

        hit = true;
        break;
      }
    }

    if (hit) {
      continue;
    }

    if (
      projectile.x < -12 ||
      projectile.x > WIDTH + 12 ||
      projectile.y < -12 ||
      projectile.y > HEIGHT + 12
    ) {
      projectiles.splice(projectileIndex, 1);
      comboHits = 0;
      comboMultiplier = 1;
    }
  }

  for (let debrisIndex = debrisField.length - 1; debrisIndex >= 0; debrisIndex -= 1) {
    const debris = debrisField[debrisIndex];
    let impact = null;

    for (let satelliteIndex = 0; satelliteIndex < satellites.length; satelliteIndex += 1) {
      const satellite = satellites[satelliteIndex];
      const angle = satellite.phase + (satelliteIndex * TWO_PI) / 4;
      const satelliteX = CENTER_X + Math.cos(angle) * ORBIT_RADIUS;
      const satelliteY = CENTER_Y + Math.sin(angle) * ORBIT_RADIUS;
      const collisionRadius = debris.radius + 19;
      const distanceX = debris.x - satelliteX;
      const distanceY = debris.y - satelliteY;

      if (distanceX * distanceX + distanceY * distanceY <= collisionRadius * collisionRadius) {
        impact = satellite;
        break;
      }
    }

    if (impact) {
      debrisField.splice(debrisIndex, 1);
      networkIntegrity = Math.max(0, networkIntegrity - 1);
      impact.flash = 0.38;
      shakeTimer = 0.2;
      spawnParticleBurst(debris.x, debris.y, "#ff6d78");
      SoundFX.satelliteAlarm();
      if (networkIntegrity > 0) {
        announce(`Satellite hit. Network integrity ${networkIntegrity} of ${MAX_NETWORK_INTEGRITY}.`);
      }

      if (networkIntegrity === 0) {
        mouseFiring = false;
        spaceFiring = false;
        transitionTo(GameState.LOSE);
        break;
      }
    }
  }

  if (gameState !== GameState.PLAYING) {
    return;
  }

  for (let index = debrisField.length - 1; index >= 0; index -= 1) {
    const debris = debrisField[index];
    const distanceToCenter = Math.hypot(debris.x - CENTER_X, debris.y - CENTER_Y);

    if (
      distanceToCenter <= ORBIT_RADIUS + debris.radius ||
      debris.x < -80 ||
      debris.x > WIDTH + 80 ||
      debris.y < -80 ||
      debris.y > HEIGHT + 80
    ) {
      debrisField.splice(index, 1);
    }
  }
}

// Canvas rendering: world, HUD, effects, and state overlays.
function drawBackground() {
  context.fillStyle = "#070b14";
  context.fillRect(0, 0, WIDTH, HEIGHT);

  const haze = context.createRadialGradient(CENTER_X, CENTER_Y, 30, CENTER_X, CENTER_Y, 500);
  haze.addColorStop(0, "rgba(12, 41, 68, 0.24)");
  haze.addColorStop(1, "rgba(7, 11, 20, 0)");
  context.fillStyle = haze;
  context.fillRect(0, 0, WIDTH, HEIGHT);

  for (const star of stars) {
    const twinkle = reducedMotion
      ? 0.82
      : 0.68 + Math.sin(elapsed * star.twinkleSpeed + star.phase) * 0.32;
    context.globalAlpha = star.opacity * twinkle;
    context.fillStyle = "#d9efff";
    context.beginPath();
    context.arc(star.x, star.y, star.radius, 0, TWO_PI);
    context.fill();
  }
  context.globalAlpha = 1;
}

function drawOrbit() {
  context.save();
  context.strokeStyle = "rgba(90, 174, 207, 0.15)";
  context.lineWidth = 1;
  context.setLineDash([3, 7]);
  context.beginPath();
  context.arc(CENTER_X, CENTER_Y, ORBIT_RADIUS, 0, TWO_PI);
  context.stroke();
  context.setLineDash([]);

  context.strokeStyle = "rgba(78, 142, 175, 0.1)";
  context.beginPath();
  context.arc(CENTER_X, CENTER_Y, ORBIT_RADIUS + 7, 0, TWO_PI);
  context.stroke();

  context.fillStyle = "rgba(101, 156, 185, 0.48)";
  context.font = "700 8px ui-monospace, SFMono-Regular, Consolas, monospace";
  context.textAlign = "left";
  context.fillText("ORBITAL PATH  /  130 KM", CENTER_X - 172, CENTER_Y - 137);

  for (let index = 0; index < satellites.length; index += 1) {
    const satellite = satellites[index];
    const angle = satellite.phase + (index * TWO_PI) / 4;
    const satelliteX = CENTER_X + Math.cos(angle) * ORBIT_RADIUS;
    const satelliteY = CENTER_Y + Math.sin(angle) * ORBIT_RADIUS;
    drawShieldSegments(satelliteX, satelliteY, satellite.flash);
    drawSatellite(
      satelliteX,
      satelliteY,
      angle,
      satellite.flash
    );
  }
  context.restore();
}

function drawShieldSegments(x, y, flash) {
  const activeColor = flash > 0
    ? "#ff6875"
    : networkIntegrity <= 1
      ? "#ff755e"
      : networkIntegrity <= 3
        ? "#f5b75e"
        : "#61e8da";
  context.save();
  context.translate(x, y);
  context.lineWidth = 2.2;
  for (let index = 0; index < MAX_NETWORK_INTEGRITY; index += 1) {
    const startAngle = -Math.PI / 2 + (index * TWO_PI) / MAX_NETWORK_INTEGRITY + 0.1;
    context.strokeStyle = index < networkIntegrity
      ? activeColor
      : "rgba(102, 127, 151, 0.22)";
    context.shadowColor = index < networkIntegrity ? activeColor : "transparent";
    context.shadowBlur = index < networkIntegrity ? 8 : 0;
    context.beginPath();
    context.arc(0, 0, 35, startAngle, startAngle + 0.78);
    context.stroke();
  }
  context.restore();
}

function drawSatellite(x, y, orbitAngle, flash) {
  context.save();
  context.translate(x, y);
  context.rotate(orbitAngle + Math.PI / 2);
  context.shadowColor = flash > 0 ? "rgba(255, 66, 82, 0.9)" : "rgba(68, 211, 240, 0.45)";
  context.shadowBlur = flash > 0 ? 22 : 12;

  context.fillStyle = flash > 0 ? "#8f3341" : "#183c56";
  context.strokeStyle = flash > 0 ? "#ff9aa0" : "#57cfe4";
  context.lineWidth = 1;
  context.fillRect(-24, -8, 15, 16);
  context.strokeRect(-24, -8, 15, 16);
  context.fillRect(9, -8, 15, 16);
  context.strokeRect(9, -8, 15, 16);

  context.shadowBlur = 0;
  context.strokeStyle = "rgba(112, 221, 239, 0.55)";
  context.lineWidth = 0.6;
  for (const panelX of [-24, 9]) {
    context.beginPath();
    context.moveTo(panelX + 5, -8);
    context.lineTo(panelX + 5, 8);
    context.moveTo(panelX + 10, -8);
    context.lineTo(panelX + 10, 8);
    context.stroke();
  }

  context.fillStyle = "#8ae8ed";
  context.strokeStyle = "#d1fbff";
  context.lineWidth = 1;
  context.fillRect(-8, -6, 16, 12);
  context.strokeRect(-8, -6, 16, 12);
  context.fillStyle = "#16455f";
  context.fillRect(-3, -3, 6, 6);
  context.restore();
}

function drawDebris(debris) {
  const isShard = debris.type === "shard";
  context.save();
  context.translate(debris.x, debris.y);
  context.rotate(debris.rotation);
  context.shadowColor = isShard ? "rgba(246, 173, 79, 0.3)" : "rgba(255, 104, 71, 0.3)";
  context.shadowBlur = isShard ? 13 : 9;
  context.fillStyle = isShard ? "rgba(114, 75, 38, 0.48)" : "rgba(103, 47, 42, 0.48)";
  context.strokeStyle = isShard ? "#e4a654" : "#f27759";
  context.lineWidth = isShard ? 1.7 : 1.5;
  context.lineJoin = "round";
  context.beginPath();
  context.moveTo(debris.vertices[0].x, debris.vertices[0].y);
  for (let index = 1; index < debris.vertices.length; index += 1) {
    context.lineTo(debris.vertices[index].x, debris.vertices[index].y);
  }
  context.closePath();
  context.fill();
  context.stroke();
  context.shadowBlur = 0;

  if (isShard) {
    context.strokeStyle = "rgba(245, 188, 111, 0.55)";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(-debris.radius * 0.42, -debris.radius * 0.38);
    context.lineTo(debris.radius * 0.32, debris.radius * 0.28);
    context.lineTo(debris.radius * 0.08, debris.radius * 0.55);
    context.stroke();
  } else {
    context.fillStyle = "#ffb17a";
    context.beginPath();
    context.arc(0, 0, 2.2, 0, TWO_PI);
    context.fill();
  }
  context.restore();
}

function drawProjectiles() {
  for (const projectile of projectiles) {
    const direction = Math.atan2(projectile.velocityY, projectile.velocityX);
    context.save();
    context.translate(projectile.x, projectile.y);
    context.rotate(direction);
    context.shadowColor = "#48e4ff";
    context.shadowBlur = 14;
    context.fillStyle = "rgba(65, 217, 246, 0.28)";
    context.fillRect(-13, -2, 18, 4);
    context.fillStyle = "#bafaff";
    context.beginPath();
    context.ellipse(0, 0, 5, 2.2, 0, 0, TWO_PI);
    context.fill();
    context.restore();
  }
}

function drawEarth() {
  context.save();
  context.shadowColor = "rgba(34, 157, 223, 0.5)";
  context.shadowBlur = 30;
  const earthGradient = context.createRadialGradient(
    CENTER_X - 11,
    CENTER_Y - 13,
    2,
    CENTER_X,
    CENTER_Y,
    33
  );
  earthGradient.addColorStop(0, "#367da1");
  earthGradient.addColorStop(0.55, "#155072");
  earthGradient.addColorStop(1, "#0b243e");
  context.fillStyle = earthGradient;
  context.beginPath();
  context.arc(CENTER_X, CENTER_Y, 29, 0, TWO_PI);
  context.fill();
  context.shadowBlur = 0;

  context.save();
  context.beginPath();
  context.arc(CENTER_X, CENTER_Y, 28, 0, TWO_PI);
  context.clip();
  context.fillStyle = "rgba(89, 190, 166, 0.48)";
  context.beginPath();
  context.moveTo(CENTER_X - 17, CENTER_Y - 15);
  context.lineTo(CENTER_X - 3, CENTER_Y - 18);
  context.lineTo(CENTER_X + 2, CENTER_Y - 10);
  context.lineTo(CENTER_X - 5, CENTER_Y - 5);
  context.lineTo(CENTER_X - 3, CENTER_Y + 2);
  context.lineTo(CENTER_X - 13, CENTER_Y + 7);
  context.lineTo(CENTER_X - 18, CENTER_Y - 1);
  context.closePath();
  context.fill();
  context.beginPath();
  context.moveTo(CENTER_X + 8, CENTER_Y + 2);
  context.lineTo(CENTER_X + 19, CENTER_Y - 3);
  context.lineTo(CENTER_X + 22, CENTER_Y + 5);
  context.lineTo(CENTER_X + 13, CENTER_Y + 14);
  context.lineTo(CENTER_X + 7, CENTER_Y + 9);
  context.closePath();
  context.fill();
  context.restore();

  context.strokeStyle = "rgba(142, 218, 234, 0.42)";
  context.lineWidth = 1;
  context.beginPath();
  context.arc(CENTER_X, CENTER_Y, 29, 0, TWO_PI);
  context.stroke();
  context.restore();
}

function drawTurret() {
  context.save();
  context.translate(CENTER_X, CENTER_Y);
  context.rotate(aimAngle);

  context.shadowColor = "rgba(67, 222, 243, 0.65)";
  context.shadowBlur = 12;
  context.fillStyle = "#172b3b";
  context.strokeStyle = "#70d9e8";
  context.lineWidth = 1.5;
  context.beginPath();
  context.roundRect(2, -5, 40, 10, 4);
  context.fill();
  context.stroke();
  context.shadowBlur = 0;

  context.fillStyle = "#a9f5fb";
  context.fillRect(31, -1.5, 10, 3);
  context.fillStyle = "#132b3d";
  context.strokeStyle = "#83ddea";
  context.lineWidth = 2;
  context.beginPath();
  context.arc(0, 0, 17, 0, TWO_PI);
  context.fill();
  context.stroke();
  context.fillStyle = "#54c7dd";
  context.beginPath();
  context.arc(0, 0, 5, 0, TWO_PI);
  context.fill();

  if (muzzleFlashTimer > 0) {
    context.globalAlpha = muzzleFlashTimer / 0.09;
    context.shadowColor = "#8ff8ff";
    context.shadowBlur = 20;
    context.fillStyle = "#e7ffff";
    context.beginPath();
    context.arc(46, 0, 4 + muzzleFlashTimer * 42, 0, TWO_PI);
    context.fill();
    context.globalAlpha = 1;
    context.shadowBlur = 0;
  }
  context.restore();
}

function drawReticle() {
  if (!pointerVisible || gameState !== GameState.PLAYING) {
    return;
  }

  const pulse = reducedMotion ? 0.75 : 0.75 + Math.sin(elapsed * 4) * 0.12;
  context.save();
  context.translate(pointerX, pointerY);
  context.globalAlpha = pulse;
  context.strokeStyle = "rgba(112, 230, 245, 0.72)";
  context.lineWidth = 1;
  context.beginPath();
  context.arc(0, 0, 8, 0, TWO_PI);
  context.moveTo(-14, 0);
  context.lineTo(-5, 0);
  context.moveTo(5, 0);
  context.lineTo(14, 0);
  context.moveTo(0, -14);
  context.lineTo(0, -5);
  context.moveTo(0, 5);
  context.lineTo(0, 14);
  context.stroke();
  context.fillStyle = "#bdfbff";
  context.beginPath();
  context.arc(0, 0, 1.4, 0, TWO_PI);
  context.fill();
  context.restore();
}

function drawParticles() {
  for (const particle of particles) {
    const opacity = 1 - particle.age / particle.lifetime;
    context.globalAlpha = opacity;
    context.fillStyle = particle.color;
    context.shadowColor = particle.color;
    context.shadowBlur = 9;
    context.beginPath();
    context.arc(particle.x, particle.y, particle.radius, 0, TWO_PI);
    context.fill();
  }
  context.globalAlpha = 1;
  context.shadowBlur = 0;
}

function drawScorePopups() {
  for (const popup of scorePopups) {
    context.globalAlpha = 1 - popup.age / popup.lifetime;
    context.fillStyle = "#ffd083";
    context.shadowColor = "rgba(255, 188, 94, 0.75)";
    context.shadowBlur = 10;
    context.font = "700 15px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.textAlign = "center";
    context.fillText(popup.text, popup.x, popup.y);
    if (popup.multiplier > 1) {
      context.fillStyle = "#83eff1";
      context.font = "700 9px ui-monospace, SFMono-Regular, Consolas, monospace";
      context.fillText(`x${popup.multiplier}`, popup.x + 30, popup.y - 2);
    }
  }
  context.globalAlpha = 1;
  context.shadowBlur = 0;
  context.textAlign = "left";
}

function formatTime(seconds) {
  const totalSeconds = Math.ceil(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const remainder = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function drawMuteControl() {
  const hovered = pointerVisible && isPointInside(pointerX, pointerY, MUTE_BUTTON);
  context.fillStyle = hovered ? "rgba(65, 195, 216, 0.2)" : "rgba(82, 125, 153, 0.1)";
  context.strokeStyle = hovered ? "rgba(107, 227, 239, 0.65)" : "rgba(116, 154, 180, 0.3)";
  context.lineWidth = 1;
  context.beginPath();
  context.roundRect(MUTE_BUTTON.x, MUTE_BUTTON.y, MUTE_BUTTON.width, MUTE_BUTTON.height, 7);
  context.fill();
  context.stroke();

  context.strokeStyle = hovered ? "#a4f6fb" : "#8ea8bb";
  context.fillStyle = context.strokeStyle;
  context.lineWidth = 1.7;
  context.beginPath();
  context.moveTo(864, 27);
  context.lineTo(869, 27);
  context.lineTo(876, 22);
  context.lineTo(876, 42);
  context.lineTo(869, 37);
  context.lineTo(864, 37);
  context.closePath();
  context.fill();

  if (SoundFX.isMuted()) {
    context.strokeStyle = "#f08c89";
    context.beginPath();
    context.moveTo(880, 27);
    context.lineTo(888, 37);
    context.moveTo(888, 27);
    context.lineTo(880, 37);
    context.stroke();
  } else {
    context.beginPath();
    context.arc(876, 32, 7, -0.85, 0.85);
    context.stroke();
    context.beginPath();
    context.arc(876, 32, 11, -0.85, 0.85);
    context.stroke();
  }
}

function drawPauseControl() {
  const hovered = pointerVisible && isPointInside(pointerX, pointerY, PAUSE_BUTTON);
  context.fillStyle = hovered ? "rgba(65, 195, 216, 0.2)" : "rgba(82, 125, 153, 0.1)";
  context.strokeStyle = hovered ? "rgba(107, 227, 239, 0.65)" : "rgba(116, 154, 180, 0.3)";
  context.lineWidth = 1;
  context.beginPath();
  context.roundRect(PAUSE_BUTTON.x, PAUSE_BUTTON.y, PAUSE_BUTTON.width, PAUSE_BUTTON.height, 7);
  context.fill();
  context.stroke();
  context.fillStyle = hovered ? "#a4f6fb" : "#8ea8bb";

  if (missionPaused) {
    context.beginPath();
    context.moveTo(820, 22);
    context.lineTo(820, 42);
    context.lineTo(834, 32);
    context.closePath();
    context.fill();
  } else {
    context.fillRect(817, 23, 5, 18);
    context.fillRect(827, 23, 5, 18);
  }
}

function drawHud() {
  const hudGradient = context.createLinearGradient(0, 0, 0, 64);
  hudGradient.addColorStop(0, "rgba(10, 19, 32, 0.97)");
  hudGradient.addColorStop(1, "rgba(10, 19, 32, 0.82)");
  context.fillStyle = hudGradient;
  context.fillRect(0, 0, WIDTH, 64);
  context.strokeStyle = "rgba(100, 177, 202, 0.24)";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(0, 63.5);
  context.lineTo(WIDTH, 63.5);
  context.stroke();

  context.fillStyle = "#7f96ad";
  context.font = "700 9px ui-monospace, SFMono-Regular, Consolas, monospace";
  context.textAlign = "left";
  context.fillText("SCORE", 27, 21);
  context.fillText("LEVEL", 230, 21);
  context.fillText("TIME REMAINING", 360, 21);
  context.fillText("NETWORK INTEGRITY", 500, 21);

  context.fillStyle = "#7ce9f2";
  context.font = "600 19px ui-monospace, SFMono-Regular, Consolas, monospace";
  context.fillText(String(score).padStart(6, "0"), 27, 46);
  context.fillStyle = "#8ea8bf";
  context.font = "600 10px ui-monospace, SFMono-Regular, Consolas, monospace";
  context.fillText(`BEST ${String(bestScore).padStart(6, "0")}`, 153, 43);
  context.font = "700 10px ui-monospace, SFMono-Regular, Consolas, monospace";
  context.beginPath();
  context.roundRect(106, 31, 31, 19, 5);
  context.fillStyle = comboMultiplier > 1
    ? "rgba(65, 207, 220, 0.18)"
    : "rgba(116, 140, 162, 0.12)";
  context.fill();
  context.fillStyle = comboMultiplier > 1 ? "#83eff1" : "#8da3b7";
  context.textAlign = "center";
  context.fillText(`${comboMultiplier}x`, 121.5, 44);
  context.textAlign = "left";
  context.fillStyle = "#e3eef8";
  context.font = "600 17px ui-monospace, SFMono-Regular, Consolas, monospace";
  context.fillText(`${level} / 2`, 230, 46);
  context.fillText(formatTime(timeRemaining), 360, 46);
  context.fillStyle = "#617c94";
  context.font = "700 7px ui-monospace, SFMono-Regular, Consolas, monospace";
  context.fillText(getLevelConfig().name.toUpperCase(), 230, 57);

  const segmentColor = networkIntegrity <= 1
    ? "#ff725e"
    : networkIntegrity <= 3
      ? "#f5b75e"
      : "#5ce4cf";
  for (let index = 0; index < MAX_NETWORK_INTEGRITY; index += 1) {
    const x = 500 + index * 42;
    context.fillStyle = index < networkIntegrity
      ? segmentColor
      : "rgba(116, 140, 162, 0.2)";
    context.shadowColor = index < networkIntegrity ? segmentColor : "transparent";
    context.shadowBlur = index < networkIntegrity ? 8 : 0;
    context.beginPath();
    context.roundRect(x, 34, 36, 11, 3);
    context.fill();
  }
  context.shadowBlur = 0;
  context.fillStyle = "#afc0d0";
  context.font = "600 10px ui-monospace, SFMono-Regular, Consolas, monospace";
  context.fillText(`${networkIntegrity}/${MAX_NETWORK_INTEGRITY}`, 718, 43);

  drawMuteControl();

  if (gameState === GameState.PLAYING) {
    drawPauseControl();
    const hovered = pointerVisible && isPointInside(pointerX, pointerY, RESTART_BUTTON);
    context.fillStyle = hovered ? "rgba(65, 195, 216, 0.2)" : "rgba(82, 125, 153, 0.1)";
    context.strokeStyle = hovered ? "rgba(107, 227, 239, 0.65)" : "rgba(116, 154, 180, 0.3)";
    context.lineWidth = 1;
    context.beginPath();
    context.roundRect(RESTART_BUTTON.x, RESTART_BUTTON.y, RESTART_BUTTON.width, RESTART_BUTTON.height, 7);
    context.fill();
    context.stroke();
    context.fillStyle = hovered ? "#a4f6fb" : "#8ea8bb";
    context.font = "19px system-ui, sans-serif";
    context.textAlign = "center";
    context.fillText("↻", RESTART_BUTTON.x + RESTART_BUTTON.width / 2, 39);
    context.textAlign = "left";
  }
}

function drawModalPanel(x, y, width, height) {
  context.save();
  context.shadowColor = "rgba(0, 0, 0, 0.55)";
  context.shadowBlur = 35;
  context.fillStyle = "rgba(10, 20, 34, 0.96)";
  context.strokeStyle = "rgba(105, 187, 211, 0.32)";
  context.lineWidth = 1;
  context.beginPath();
  context.roundRect(x, y, width, height, 14);
  context.fill();
  context.shadowBlur = 0;
  context.stroke();
  context.restore();
}

function drawPrimaryButton(label, bounds, accent) {
  const hovered = pointerVisible && isPointInside(pointerX, pointerY, bounds);
  context.save();
  context.shadowColor = accent;
  context.shadowBlur = hovered ? 22 : 12;
  context.fillStyle = hovered ? "rgba(49, 171, 192, 0.36)" : "rgba(30, 115, 139, 0.26)";
  context.strokeStyle = hovered ? "#8ff6f5" : accent;
  context.lineWidth = 1.2;
  context.beginPath();
  context.roundRect(bounds.x, bounds.y, bounds.width, bounds.height, 8);
  context.fill();
  context.stroke();
  context.shadowBlur = 0;
  context.fillStyle = "#e8fbff";
  context.font = "750 12px ui-monospace, SFMono-Regular, Consolas, monospace";
  context.textAlign = "center";
  context.fillText(label, bounds.x + bounds.width / 2, bounds.y + bounds.height / 2 + 4);
  context.restore();
  context.textAlign = "left";
}

function drawStateOverlay() {
  if (gameState === GameState.PLAYING && !missionPaused) {
    return;
  }

  context.fillStyle = "rgba(3, 8, 17, 0.72)";
  context.fillRect(0, 0, WIDTH, HEIGHT);

  if (gameState === GameState.PLAYING && missionPaused) {
    drawModalPanel(260, 205, 440, 230);
    context.textAlign = "center";
    context.fillStyle = "#67e3ed";
    context.font = "700 9px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.fillText("MISSION ON HOLD", CENTER_X, 263);
    context.fillStyle = "#eef8ff";
    context.font = "800 27px system-ui, sans-serif";
    context.fillText("PAUSED", CENTER_X, 313);
    context.fillStyle = "#8ea8bf";
    context.font = "11px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.fillText("PRESS P OR SELECT BELOW TO RESUME", CENTER_X, 354);
    drawPrimaryButton("RESUME MISSION", getPrimaryButtonBounds(), "#55d9e8");
  } else if (gameState === GameState.TITLE) {
    drawModalPanel(220, 150, 520, 360);
    context.textAlign = "center";
    context.fillStyle = "#67e3ed";
    context.font = "700 9px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.fillText("ORBITAL DEFENSE SYSTEM  /  G0190", CENTER_X, 211);
    context.fillStyle = "#eef8ff";
    context.font = "800 25px system-ui, sans-serif";
    context.fillText("G0190: SATELLITE DEFENSE", CENTER_X, 264);
    context.fillStyle = "#8ea8bf";
    context.font = "12px system-ui, sans-serif";
    context.fillText("Protect the orbital network. Survive both sectors.", CENTER_X, 305);
    context.strokeStyle = "rgba(111, 165, 190, 0.18)";
    context.beginPath();
    context.moveTo(300, 338);
    context.lineTo(660, 338);
    context.stroke();
    context.fillStyle = "#b9ccdc";
    context.font = "11px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.fillText("Aim: Mouse   |   Fire: Click / Space", CENTER_X, 374);
    drawPrimaryButton("START MISSION", getPrimaryButtonBounds(), "#55d9e8");
    context.fillStyle = "#647e94";
    context.font = "9px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.fillText("PRESS ENTER TO DEPLOY", CENTER_X, 490);
  } else if (gameState === GameState.LEVEL_CLEAR) {
    drawModalPanel(260, 200, 440, 255);
    context.textAlign = "center";
    context.fillStyle = "#65e5c4";
    context.font = "700 9px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.fillText("SECTOR SECURED", CENTER_X, 254);
    context.fillStyle = "#edf8ff";
    context.font = "750 25px system-ui, sans-serif";
    context.fillText("LEVEL 1 CLEAR", CENTER_X, 300);
    context.fillStyle = "#9bb1c4";
    context.font = "700 12px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.fillText(`SURVIVAL BONUS  +${levelClearBonus}`, CENTER_X, 338);
    context.fillStyle = "#8097ac";
    context.font = "10px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.fillText(`+250 PER INTEGRITY  ·  NETWORK ${networkIntegrity}/${MAX_NETWORK_INTEGRITY}`, CENTER_X, 360);
    drawPrimaryButton("LAUNCH LEVEL 2", getPrimaryButtonBounds(), "#58e3cc");
  } else {
    const won = gameState === GameState.WIN;
    const accent = won ? "#62e5c2" : "#ff7179";
    const accuracy = getAccuracyPercent();
    drawModalPanel(230, 145, 500, 365);
    context.textAlign = "center";
    context.fillStyle = accent;
    context.font = "700 9px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.fillText(won ? "MISSION COMPLETE" : "MISSION TERMINATED", CENTER_X, 204);
    context.fillStyle = "#f0f7ff";
    context.font = "800 25px system-ui, sans-serif";
    context.fillText(won ? "ORBITAL NETWORK SECURED" : "NETWORK COLLAPSE", CENTER_X, 249);
    context.fillStyle = "#819ab0";
    context.font = "700 9px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.fillText("FINAL SCORE", 312, 296);
    context.fillText("ACCURACY", 424, 296);
    context.fillText("HITS / SHOTS", 536, 296);
    context.fillText("LEVEL REACHED", 648, 296);
    context.fillStyle = "#d9edf8";
    context.font = "600 13px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.fillText(String(score).padStart(6, "0"), 312, 321);
    context.fillText(`${accuracy}%`, 424, 321);
    context.fillText(`${shotsHit} / ${shotsFired}`, 536, 321);
    context.fillText(`${level} / 2`, 648, 321);
    drawPrimaryButton("RESTART MISSION", getPrimaryButtonBounds(), accent);
    context.fillStyle = "#657e94";
    context.font = "9px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.fillText("PRESS ENTER TO REDEPLOY", CENTER_X, 493);
  }
  context.textAlign = "left";
}

function drawEdgeWarnings() {
  if (gameState !== GameState.PLAYING) {
    return;
  }

  for (const warning of edgeWarnings) {
    const pulse = reducedMotion ? 0.7 : 0.55 + Math.sin(elapsed * 18) * 0.3;
    const opacity = Math.max(0, Math.min(1, warning.remaining / WARNING_DURATION)) * pulse;
    const alongHorizontalEdge = 28 + warning.position * (WIDTH - 56);
    const alongVerticalEdge = 76 + warning.position * (HEIGHT - 152);
    let x = alongHorizontalEdge;
    let y = 78;

    if (warning.edge === 1) {
      x = WIDTH - 17;
      y = alongVerticalEdge;
    } else if (warning.edge === 2) {
      y = HEIGHT - 18;
    } else if (warning.edge === 3) {
      x = 17;
      y = alongVerticalEdge;
    }

    context.save();
    context.globalAlpha = opacity;
    context.strokeStyle = "#ffbd68";
    context.lineWidth = 1.8;
    context.shadowColor = "#ff9f3f";
    context.shadowBlur = 12;

    for (let index = 0; index < 3; index += 1) {
      const offset = index * 11;
      context.beginPath();
      if (warning.edge === 0) {
        context.moveTo(x - 7, y - 5 + offset);
        context.lineTo(x, y + 2 + offset);
        context.lineTo(x + 7, y - 5 + offset);
      } else if (warning.edge === 1) {
        context.moveTo(x + 5 - offset, y - 7);
        context.lineTo(x - 2 - offset, y);
        context.lineTo(x + 5 - offset, y + 7);
      } else if (warning.edge === 2) {
        context.moveTo(x - 7, y + 5 - offset);
        context.lineTo(x, y - 2 - offset);
        context.lineTo(x + 7, y + 5 - offset);
      } else {
        context.moveTo(x - 5 + offset, y - 7);
        context.lineTo(x + 2 + offset, y);
        context.lineTo(x - 5 + offset, y + 7);
      }
      context.stroke();
    }
    context.restore();
  }
}

function getScreenShakeOffset() {
  if (reducedMotion || shakeTimer <= 0) {
    return { x: 0, y: 0 };
  }
  return {
    x: (Math.random() * 2 - 1) * 4,
    y: (Math.random() * 2 - 1) * 4
  };
}

function drawFrame() {
  drawBackground();
  const { x: shakeX, y: shakeY } = getScreenShakeOffset();
  context.save();
  context.translate(shakeX, shakeY);
  drawOrbit();
  drawEdgeWarnings();

  for (const debris of debrisField) {
    drawDebris(debris);
  }

  drawProjectiles();
  drawEarth();
  drawTurret();
  drawParticles();
  drawScorePopups();
  drawReticle();
  context.restore();
  drawHud();
  drawStateOverlay();
}

function updateTelemetry(realDeltaTime) {
  frameCount += 1;
  fpsFrameCount += 1;
  fpsElapsed += realDeltaTime;

  if (fpsElapsed >= 0.5) {
    fps = Math.round(fpsFrameCount / fpsElapsed);
    fpsElement.textContent = String(fps);
    frameElement.textContent = String(frameCount).padStart(6, "0");
    fpsElapsed = 0;
    fpsFrameCount = 0;
  }
}

function gameLoop(timestamp) {
  if (document.hidden || !windowFocused) {
    lastTimestamp = 0;
    requestAnimationFrame(gameLoop);
    return;
  }

  const realDeltaTime = lastTimestamp === 0
    ? 0
    : Math.max((timestamp - lastTimestamp) / 1000, 0);
  const deltaTime = Math.min(realDeltaTime, MAX_DELTA);
  lastTimestamp = timestamp;

  update(deltaTime);
  drawFrame();
  updateTelemetry(realDeltaTime);
  requestAnimationFrame(gameLoop);
}

// Pointer, keyboard, and document lifecycle controls.
canvas.addEventListener("pointermove", updatePointer);
canvas.addEventListener("pointerenter", (event) => {
  updatePointer(event);
  pointerVisible = true;
});
canvas.addEventListener("pointerleave", () => {
  pointerVisible = false;
});
canvas.addEventListener("pointerdown", (event) => {
  updatePointer(event);
  const isPrimaryPress = event.button === 0 || event.pointerType === "touch";
  if (!isPrimaryPress) {
    return;
  }

  SoundFX.unlock();
  if (uiTransitionLock > 0) {
    event.preventDefault();
    return;
  }
  if (isPointInside(pointerX, pointerY, MUTE_BUTTON)) {
    announce(SoundFX.toggle() ? "Audio muted." : "Audio unmuted.");
    event.preventDefault();
    return;
  }

  if (gameState !== GameState.PLAYING) {
    if (isPointInside(pointerX, pointerY, getPrimaryButtonBounds())) {
      activatePrimaryAction();
    }
    event.preventDefault();
    return;
  }

  if (missionPaused) {
    if (isPointInside(pointerX, pointerY, getPrimaryButtonBounds())) {
      activatePrimaryAction();
    }
    event.preventDefault();
    return;
  }

  if (isPointInside(pointerX, pointerY, PAUSE_BUTTON)) {
    togglePause();
    event.preventDefault();
    return;
  }

  if (isPointInside(pointerX, pointerY, RESTART_BUTTON)) {
    restartMission();
    event.preventDefault();
  } else {
    mouseFiring = true;
    aimTurret(0, true);
    fireIfReady();
    event.preventDefault();
  }
});
window.addEventListener("pointerup", () => {
  mouseFiring = false;
});
window.addEventListener("pointercancel", () => {
  mouseFiring = false;
});
canvas.addEventListener("contextmenu", (event) => event.preventDefault());

window.addEventListener("keydown", (event) => {
  const aimDirection = AIM_KEY_DIRECTIONS[event.code];
  if (aimDirection && gameState === GameState.PLAYING && !missionPaused) {
    event.preventDefault();
    aimKeys.add(aimDirection);
    updateKeyboardAim();
    return;
  }

  if (event.code === "KeyP" && gameState === GameState.PLAYING) {
    event.preventDefault();
    togglePause();
    return;
  }

  if (event.code === "KeyR" && gameState !== GameState.TITLE && uiTransitionLock <= 0) {
    event.preventDefault();
    restartMission();
    return;
  }

  if (event.code === "KeyM") {
    event.preventDefault();
    SoundFX.unlock();
    announce(SoundFX.toggle() ? "Audio muted." : "Audio unmuted.");
    return;
  }

  if (event.code === "Enter" && gameState !== GameState.PLAYING) {
    event.preventDefault();
    activatePrimaryAction();
    return;
  }

  if (event.code === "Space") {
    event.preventDefault();
    if (gameState === GameState.PLAYING && !missionPaused && uiTransitionLock <= 0) {
      SoundFX.unlock();
      spaceFiring = true;
      fireIfReady();
    }
  }
});
window.addEventListener("keyup", (event) => {
  const aimDirection = AIM_KEY_DIRECTIONS[event.code];
  if (aimDirection) {
    aimKeys.delete(aimDirection);
    updateKeyboardAim();
  }
  if (event.code === "Space") {
    spaceFiring = false;
  }
});
window.addEventListener("blur", () => {
  windowFocused = false;
  lastTimestamp = 0;
  mouseFiring = false;
  spaceFiring = false;
});
window.addEventListener("focus", () => {
  windowFocused = true;
  lastTimestamp = 0;
});
document.addEventListener("visibilitychange", () => {
  lastTimestamp = 0;
  if (document.hidden) {
    mouseFiring = false;
    spaceFiring = false;
  }
});
window.addEventListener("resize", resizeCanvas);

resizeCanvas();
requestAnimationFrame(gameLoop);
