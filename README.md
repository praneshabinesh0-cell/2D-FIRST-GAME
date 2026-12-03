# G0190: Satellite Defense

A dependency-free, single-screen HTML5 canvas game. Defend the orbital network
through two timed debris waves.

## Play

Open `index.html` in a modern browser. No build step or external assets are
required.

- Aim with the mouse or arrow keys (`WASD` also works).
- Click or hold the left mouse button to fire.
- Hold `Space` to fire.
- Press `M` or use the speaker control to mute or unmute audio.
- Press `P` to pause or resume during a mission.
- Press `R` to restart the mission.

Destroy debris before it hits a satellite. Large shards split into fragments;
consecutive hits build a score multiplier. Survive both levels to secure the
network.

## Levels

- **Low Orbit Drift:** 45 seconds, with a gradual speed and spawn-rate ramp
  during the final 15 seconds.
- **Kessler Cascade:** 60 seconds, faster debris, and a 25% chance for each
  spawn wave to be a three-shard cluster.

Level 1 grants 250 bonus points per remaining network-integrity point.

## Development

The game uses browser Canvas and Web Audio APIs, with no runtime dependencies.
Check JavaScript syntax with `node --check game.js`. Run the built-in regression
tests with `npm test`.
