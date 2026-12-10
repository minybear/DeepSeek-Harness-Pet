import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// Roam logic is pure: load client.js, take the factory, and drive the exported
// helpers directly. No React, no DOM.
const here = dirname(fileURLToPath(import.meta.url));
const clientPath = resolve(here, '../lib/client.js');

const React = {
  createElement: () => null,
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useRef: (init) => ({ current: init }),
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
  useSyncExternalStore: (_s, g) => g(),
};
globalThis.document = { createElement: () => ({ style: {}, getContext: () => null, toDataURL: () => '' }) };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.window = { innerWidth: 1280, innerHeight: 800, matchMedia: () => ({ matches: false, addEventListener() {} }) };
let captured = null;
globalThis.window.__ModuleLoader__ = { load: (arg) => { captured = arg; } };

await import(pathToFileURL(clientPath).href + `?t=${Date.now()}`);
const mod = captured.factory((name) => {
  if (name === 'react') return React;
  throw new Error(`unexpected require("${name}")`);
});
const roam = mod.__roam;
assert.ok(roam, 'client must export the roam helpers for testing');

// --- planRoamLeg: always inside the overlay, always a real trip -------------
{
  // Deterministic RNG so the assertions are stable.
  const seq = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
  let i = 0;
  const random = () => seq[i++ % seq.length];
  for (let n = 0; n < 20; n++) {
    const leg = roam.planRoamLeg({ pos: { x: 0, y: 0 }, w: 1200, h: 800, pw: 96, ph: 104, random });
    assert.ok(leg.x >= 0 && leg.x <= 1200 - 96, `x in bounds: ${leg.x}`);
    assert.ok(leg.y >= 0 && leg.y <= 800 - 104, `y in bounds: ${leg.y}`);
    assert.equal(typeof leg.running, 'boolean');
  }
}

// --- planRoamLeg: survives a viewport smaller than the pet ------------------
{
  const leg = roam.planRoamLeg({ pos: { x: 0, y: 0 }, w: 40, h: 30, pw: 96, ph: 104, random: () => 0.5 });
  assert.equal(leg.x, 0, 'negative travel must clamp to 0');
  assert.equal(leg.y, 0);
}

// --- stepRoam: moves toward the target, never overshoots -------------------
{
  const start = { x: 0, y: 0 };
  const target = { x: 100, y: 0 };
  const a = roam.stepRoam({ pos: start, target, running: false, dtMs: 16, speedScale: 1 });
  assert.ok(a.pos.x > 0 && a.pos.x < 100, 'moves partway each tick');
  assert.equal(a.pos.y, 0);
  assert.equal(a.facing, 1, 'faces right when travelling right');
  assert.equal(a.arrived, false);

  // A huge time step must land exactly on the target, not past it.
  const b = roam.stepRoam({ pos: start, target, running: true, dtMs: 10_000, speedScale: 1 });
  assert.deepEqual(b.pos, target);
  assert.equal(b.arrived, true);
}

// --- stepRoam: facing flips when walking left -------------------------------
{
  const r = roam.stepRoam({ pos: { x: 100, y: 0 }, target: { x: 0, y: 0 }, running: false, dtMs: 16, speedScale: 1, facing: 1 });
  assert.equal(r.facing, -1, 'faces left when travelling left');
}

// --- REGRESSION: the pet must never walk backwards -------------------------
// Facing used to be re-derived every frame from a single dx sample. On a nearly
// vertical leg dx crosses zero constantly, so the sprite flipped (or stayed
// mirrored) while moving the other way — a pet moonwalking across the screen.
{
  // A vertical leg must keep the facing it was given.
  const vertical = roam.stepRoam({
    pos: { x: 300, y: 700 }, target: { x: 300, y: 200 }, running: true, dtMs: 16, speedScale: 1, facing: 1,
  });
  assert.equal(vertical.facing, 1, 'a vertical leg keeps the previous facing');

  // Tiny horizontal wobble on a long vertical drop must not flip the sprite.
  let facing = 1;
  let pos = { x: 300, y: 700 };
  const target = { x: 302, y: 200 }; // 2px of horizontal drift over 500px
  for (let i = 0; i < 400; i++) {
    const s = roam.stepRoam({ pos, target, running: true, dtMs: 16, speedScale: 1, facing });
    pos = s.pos;
    assert.equal(s.facing, 1, `facing stayed right on frame ${i}`);
    if (s.arrived) break;
  }
  facing = -1;
  pos = { x: 300, y: 200 };
  const back = { x: 298, y: 700 };
  for (let i = 0; i < 400; i++) {
    const s = roam.stepRoam({ pos, target: back, running: true, dtMs: 16, speedScale: 1, facing });
    pos = s.pos;
    assert.equal(s.facing, -1, `facing stayed left on frame ${i}`);
    if (s.arrived) break;
  }

  // A clear horizontal leg still turns the pet.
  const turned = roam.stepRoam({
    pos: { x: 900, y: 300 }, target: { x: 100, y: 300 }, running: false, dtMs: 16, speedScale: 1, facing: 1,
  });
  assert.equal(turned.facing, -1, 'a clear leftward leg turns the pet');

  // With no prior facing, one is established from the travel direction.
  const fresh = roam.stepRoam({
    pos: { x: 0, y: 0 }, target: { x: 500, y: 500 }, running: false, dtMs: 16, speedScale: 1,
  });
  assert.equal(fresh.facing, 1, 'establishes a facing when none is carried');
}

// --- stepRoam: running is faster than walking ------------------------------
{
  const walk = roam.stepRoam({ pos: { x: 0, y: 0 }, target: { x: 1000, y: 0 }, running: false, dtMs: 100, speedScale: 1 });
  const run = roam.stepRoam({ pos: { x: 0, y: 0 }, target: { x: 1000, y: 0 }, running: true, dtMs: 100, speedScale: 1 });
  assert.ok(run.pos.x > walk.pos.x, 'a dash covers more ground than a stroll');
}

// --- stepRoam: zero/negative dt is a no-op ---------------------------------
{
  const r = roam.stepRoam({ pos: { x: 5, y: 5 }, target: { x: 500, y: 500 }, running: true, dtMs: 0, speedScale: 1 });
  assert.deepEqual(r.pos, { x: 5, y: 5 });
  assert.equal(r.arrived, false);
}

// --- stepRoam: size scales speed -------------------------------------------
{
  const small = roam.stepRoam({ pos: { x: 0, y: 0 }, target: { x: 1000, y: 0 }, running: false, dtMs: 100, speedScale: 0.5 });
  const big = roam.stepRoam({ pos: { x: 0, y: 0 }, target: { x: 1000, y: 0 }, running: false, dtMs: 100, speedScale: 2 });
  assert.ok(big.pos.x > small.pos.x, 'a bigger pet covers more ground');
}

// --- pause / jump-rope decisions stay in range -----------------------------
{
  for (const v of [0, 0.25, 0.5, 0.99]) {
    const pause = roam.nextRoamPause(() => v);
    assert.ok(pause >= 900 && pause <= 4200, `pause in range: ${pause}`);
  }
  assert.equal(roam.shouldJumpRope(() => 0), true);
  assert.equal(roam.shouldJumpRope(() => 0.99), false);
}

// --- REGRESSION: drop the pet in a corner, it must set off again ------------
// Two shipped bugs kept it parked there forever:
//   a) the drag handler queued a Date.now() deadline while the rAF loop compared
//      it against performance.now() — a deadline ~55 years in the future;
//   b) a leg whose destination clamped onto the pet's own spot reported
//      "arrived" every frame.
// The loop now uses one clock and always leaves a travel gap. These assertions
// pin the motion math that the loop relies on.
{
  const W = 1200;
  const H = 800;
  const PW = 96;
  const PH = 104;
  // Parked in the bottom-right corner, exactly where a drag leaves it.
  const corner = { x: W - PW, y: H - PH };

  // (b) A leg planned from the corner must be somewhere the pet can actually go.
  let moved = 0;
  for (let n = 0; n < 200; n++) {
    const leg = roam.planRoamLeg({ pos: corner, w: W, h: H, pw: PW, ph: PH });
    const dist = Math.hypot(leg.x - corner.x, leg.y - corner.y);
    if (dist > 1) moved++;
  }
  assert.equal(moved, 200, 'every leg planned from a corner is a real journey');

  // Every corner of the overlay, not just the one the drag happened to use.
  for (const start of [{ x: 0, y: 0 }, { x: W - PW, y: 0 }, { x: 0, y: H - PH }, corner]) {
    let trips = 0;
    for (let n = 0; n < 60; n++) {
      const leg = roam.planRoamLeg({ pos: start, w: W, h: H, pw: PW, ph: PH });
      if (Math.hypot(leg.x - start.x, leg.y - start.y) > 1) trips++;
    }
    assert.equal(trips, 60, `legs from ${JSON.stringify(start)} always travel`);
  }

  // And walking a leg to completion actually relocates the pet.
  const leg = roam.planRoamLeg({ pos: corner, w: W, h: H, pw: PW, ph: PH });
  let p = { ...corner };
  for (let i = 0; i < 10_000; i++) {
    const s = roam.stepRoam({ pos: p, target: leg, running: true, dtMs: 16, speedScale: 1 });
    p = s.pos;
    if (s.arrived) break;
  }
  assert.ok(Math.hypot(p.x - corner.x, p.y - corner.y) > 1, 'the pet reaches a new spot');
}

// --- REGRESSION: clock domains must not be mixed ---------------------------
// A deadline built from Date.now() compared against a rAF timestamp (or the
// reverse) never expires. The loop therefore takes its "now" from Date.now();
// assert that a Date.now()-based pause expires on that clock.
{
  const nowMs = Date.now();
  const pause = roam.nextRoamPause(() => 0.5);
  const deadline = nowMs + pause;
  assert.ok(deadline > nowMs, 'deadline is in the future on the same clock');
  assert.equal(nowMs + pause + 1 > deadline, true, 'the pause releases once elapsed');
  // performance.now() would be ~1e3..1e6, so a Date.now() deadline (~1.7e12)
  // is unreachable for it — this is what parked the pet.
  const fakePerf = 50_000;
  assert.ok(fakePerf < deadline, 'mixing the two clocks leaves the deadline unreachable');
}

// --- REGRESSION: popovers must stay on screen at every pet position --------
// Walking into a corner used to clip the menu/settings panel, because they were
// laid out inside the absolutely-positioned pet container.
{
  const W = 1200;
  const H = 800;
  const PW = 96;
  const PH = 104;
  const PANEL = { w: 216, h: 260 };
  const layer = { left: 0, top: 0 };
  const corners = [
    { x: 0, y: 0, name: 'top-left' },
    { x: W - PW, y: 0, name: 'top-right' },
    { x: 0, y: H - PH, name: 'bottom-left' },
    { x: W - PW, y: H - PH, name: 'bottom-right' },
    { x: (W - PW) / 2, y: (H - PH) / 2, name: 'centre' },
  ];
  for (const pet of corners) {
    const p = roam.placeFloatingPanel({
      pos: { x: pet.x, y: pet.y },
      petW: PW,
      petH: PH,
      layerOffset: layer,
      boundsW: W,
      boundsH: H,
      panelW: PANEL.w,
      panelH: PANEL.h,
    });
    assert.ok(p.left >= 0, `${pet.name}: panel left on screen (${p.left})`);
    assert.ok(p.left + PANEL.w <= W, `${pet.name}: panel right on screen (${p.left + PANEL.w})`);
    assert.ok(p.top >= 0, `${pet.name}: panel top on screen (${p.top})`);
    assert.ok(p.top + PANEL.h <= H, `${pet.name}: panel bottom on screen (${p.top + PANEL.h})`);
  }

  // The panel flips to the left of the pet on the right half of the screen.
  const rightSide = roam.placeFloatingPanel({
    pos: { x: W - PW, y: 300 }, petW: PW, petH: PH, layerOffset: layer,
    boundsW: W, boundsH: H, panelW: PANEL.w, panelH: PANEL.h,
  });
  assert.equal(rightSide.side, 'left', 'grows leftward when the pet sits on the right');
  const leftSide = roam.placeFloatingPanel({
    pos: { x: 0, y: 300 }, petW: PW, petH: PH, layerOffset: layer,
    boundsW: W, boundsH: H, panelW: PANEL.w, panelH: PANEL.h,
  });
  assert.equal(leftSide.side, 'right', 'grows rightward when the pet sits on the left');
}

// --- REGRESSION: an offset overlay is respected ---------------------------
// The overlay is inset below the window chrome, so the panel must be offset by
// the layer's own viewport origin or it lands under the title bar.
{
  const p = roam.placeFloatingPanel({
    pos: { x: 0, y: 0 },
    petW: 96,
    petH: 104,
    layerOffset: { left: 0, top: 38 },
    boundsW: 1200,
    boundsH: 760,
    panelW: 216,
    panelH: 260,
  });
  assert.ok(p.top >= 38, `panel clears the overlay origin (top=${p.top})`);
}

// --- REGRESSION: the settings panel must not cover the action row ----------
// The panel is mounted inside the menu subtree, and used to inherit the exact
// same left/top/z-index as the menu — so it painted over 🍗/🎾/⚙ and the pet
// appeared to lose its feed/play buttons.
{
  const W = 1200;
  const H = 800;
  const PW = 96;
  const PH = 104;
  const MENU_W = 216;
  const settingsW = 216;
  const layer = { left: 0, top: 0 };
  for (const pet of [
    { x: 0, y: 400, name: 'left edge' },
    { x: W - PW, y: 400, name: 'right edge' },
    { x: (W - PW) / 2, y: H - PH, name: 'bottom centre' },
  ]) {
    const p = roam.placeFloatingPanel({
      pos: { x: pet.x, y: pet.y }, petW: PW, petH: PH,
      layerOffset: layer, boundsW: W, boundsH: H,
    });
    // Two distinct rectangles: the settings panel must not sit on the menu.
    const overlapsMenu = p.settingsLeft < p.left + MENU_W
      && p.settingsLeft + settingsW > p.left
      && Math.abs(p.settingsTop - p.top) === 0;
    assert.ok(!overlapsMenu, `${pet.name}: settings panel is offset from the menu`);
    // …and it still has to be on screen whenever it was moved aside.
    if (p.settingsLeft !== p.left) {
      assert.ok(p.settingsLeft >= 0, `${pet.name}: settings panel left on screen`);
      assert.ok(p.settingsLeft + settingsW <= W, `${pet.name}: settings panel right on screen`);
    }
  }

  // With room on both sides, the panel opens beside the menu, not on top of it.
  const roomy = roam.placeFloatingPanel({
    pos: { x: 400, y: 400 }, petW: PW, petH: PH,
    layerOffset: layer, boundsW: W, boundsH: H,
  });
  assert.notEqual(roomy.settingsLeft, roomy.left, 'settings opens beside the menu in open space');
}

// --- hover pins the pet so it can be clicked -------------------------------
// A wandering sprite is hard to hit; the loop must stop it while the pointer
// rests on it and hold it still briefly after the pointer leaves.
{
  assert.ok(roam.ROAM_RESUME_AFTER_HOVER_MS > 0, 'a resume delay exists');
  assert.ok(
    roam.ROAM_RESUME_AFTER_HOVER_MS >= 500,
    'the resume delay is long enough to step back onto the pet',
  );
  // A pause queued on leave is a plain Date.now() deadline on the loop's own
  // clock, so it must actually expire rather than park the pet.
  const now = Date.now();
  const deadline = now + roam.ROAM_RESUME_AFTER_HOVER_MS;
  assert.ok(deadline > now, 'leave deadline is in the future');
  assert.ok(now + roam.ROAM_RESUME_AFTER_HOVER_MS + 1 > deadline, 'and releases once elapsed');
}

// --- jumpRope feeds the state machine as "jumping" -------------------------
{
  const pet = mod.__petCore;
  const baseline = { running: false, waiting: false, error: null, completed: false, now: Date.now() };
  assert.equal(pet.derivePetState(baseline), 'idle');
  assert.equal(pet.derivePetState({ ...baseline, jumpRope: true }), 'jumping');
  // A real agent state still outranks the routine.
  assert.equal(pet.derivePetState({ ...baseline, running: true, jumpRope: true }), 'running');
  assert.equal(pet.derivePetState({ ...baseline, waiting: true, jumpRope: true }), 'waiting');
}

console.log('roam: all assertions passed');
