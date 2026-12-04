import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const clientPath = resolve(here, '../lib/client.js');

// --- minimal React stub (import-time surface + one render pass) --------------
const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.length ? children : undefined }),
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useRef: (init) => ({ current: init }),
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
  useSyncExternalStore: (_sub, getSnap) => getSnap(),
};

// --- stub DOM canvas so buildDefaultAsset can run ---------------------------
function make2dCtx() {
  return new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === Symbol.toPrimitive) return () => 0;
      return () => {};
    },
    set() { return true; },
  });
}
const canvasStub = { width: 0, height: 0, getContext: () => make2dCtx(), toDataURL: () => 'data:image/png;base64,DUMMY' };
globalThis.document = { createElement: (tag) => (tag === 'canvas' ? canvasStub : {}) };
globalThis.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
globalThis.window = { innerWidth: 1280, innerHeight: 800 };

// --- capture window.__ModuleLoader__.load ------------------------------------
let captured = null;
globalThis.window.__ModuleLoader__ = { load: (arg) => { captured = arg; } };

await import(pathToFileURL(clientPath).href + `?t=${Date.now()}`);

assert.ok(captured, 'client.js must register via window.__ModuleLoader__.load');
assert.equal(captured.id, '@minybear/dsh-pet');
assert.equal(typeof captured.factory, 'function');

const mod = captured.factory((name) => {
  if (name === 'react') return React;
  throw new Error(`unexpected require("${name}")`);
});

// --- plugin body contract: services injected, no DSH 0.1.x api names ---------
assert.equal(typeof mod.apply, 'function');
assert.deepEqual(mod.inject, ['slots', 'sessions']);
assert.equal(typeof mod.PetOverlay, 'function');
assert.equal(typeof mod.BridgeOverlay, 'function');
assert.equal(typeof mod.buildDefaultAsset, 'function');
assert.equal(typeof mod.currentSessionIdOf, 'function');
assert.equal(typeof mod.createAgentErrorSource, 'function');
assert.ok(mod.__petCore, 'the inlined pet-core copy must be exported for parity tests');
assert.equal(typeof mod.__petCore.derivePetState, 'function');
assert.equal(typeof mod.__petCore.parsePetJson, 'function');
assert.equal(typeof mod.__petCore.decaySignals, 'function');

// --- shell.overlay registrations carry entry-scoped hook faces ---------------
// The REAL host contract (dsh-client-ui-renderer + ui-slots):
//   ctx.slots.register(options, Component) -> () => void   (a DISPOSER, no chain)
//   options.inject(sessionId)             -> { hooks: { name: HostObservable } }
//   the HostObservable is bound by bindSnapshotSelector, whose closures call
//   `w.getSnapshot()` / `w.subscribe(fn)` DETACHED — so both must be real methods.
// Earlier fakes returned a chainable handle / a function, hiding the real bugs.
const registrations = [];
const bindingCalls = [];
const fakeCtx = {
  sessions: {
    binding: (id) => {
      bindingCalls.push(id);
      return {
        session: { subscribe: () => () => {}, getSnapshot: () => ({ lastAgentError: null }) },
      };
    },
  },
  slots: {
    inject: (_name, fn) => { fn(); },
    register: (opts, Component) => {
      registrations.push({ opts, Component });
      // A disposer, exactly like the host: nothing may be chained onto it.
      return () => {};
    },
  },
};
mod.apply(fakeCtx);

assert.equal(registrations.length, 2);
// pet overlay (the visible sprite)
assert.equal(registrations[0].opts.name, 'shell.overlay');
assert.equal(registrations[0].opts.id, 'dsh-pet');
assert.equal(typeof registrations[0].Component, 'function');
// headless bridge overlay (pushes state to the dsh-pet-desktop Electron app)
assert.equal(registrations[1].opts.id, 'dsh-pet-bridge');
assert.equal(typeof registrations[1].Component, 'function');

for (const { opts, Component } of registrations) {
  // inject must be a register() OPTION — the host has no chainable handle.
  assert.equal(typeof opts.inject, 'function', 'each entry declares inject as a register() option');
  const face = opts.inject('session-1');
  assert.deepEqual(Object.keys(face), ['hooks']);

  // A hook entry is a BARE OBSERVABLE SOURCE, not a function. The renderer runs
  //   const subscribe = (fn) => w.subscribe(fn); const getSnapshot = () => w.getSnapshot()
  // so both members are called detached: they must be real methods on the object.
  const source = face.hooks.sessionSnapshot;
  assert.equal(typeof source, 'object', 'the hook source is an object, not a function');
  assert.equal(typeof source.getSnapshot, 'function');
  assert.equal(typeof source.subscribe, 'function');
  const detachedGet = source.getSnapshot;
  const detachedSub = source.subscribe;
  const snap = detachedGet();
  assert.equal(snap.lastAgentError, null, 'the detached getSnapshot reads the session face');
  const unsubscribe = detachedSub(() => {});
  assert.equal(typeof unsubscribe, 'function', 'subscribe returns a disposer');

  // Bind it exactly like bindSnapshotSelector does, then feed the component.
  const bindHook = (w) => function useSelector(sel) { return sel(w.getSnapshot()); };
  const useSessionSnapshot = bindHook(source);

  // never re-declare standard kit prop names
  assert.ok(!('sessionsService' in face), 'the DSH 0.1.x sessionsService prop is gone');
  assert.ok(!('useSessions' in face), 'must not re-declare the standard useSessions hook');
  assert.ok(!('useSessionSnapshot' in face), 'must not re-declare a standard hook name');

  // With the injected hook: the component must run its render body.
  const withHook = Component({
    useSessions: (sel) => sel({ byId: {} }),
    useSessionStatus: (sel) => sel(new Map()),
    useSessionSnapshot,
  });
  assert.equal(withHook, null, 'renders empty (no asset yet) without crashing');

  // Regression guard for the shipped bug: the prop being absent must not throw.
  const bare = Component({
    useSessions: (sel) => sel({ byId: {} }),
    useSessionStatus: (sel) => sel(new Map()),
  });
  assert.equal(bare, null, 'renders empty instead of crashing when the hook is missing');
}
assert.ok(bindingCalls.includes('session-1'));

// A missing session must yield an inert source, not a throw (no session open yet).
const inert = mod.createAgentErrorSource(fakeCtx, undefined);
assert.equal(typeof inert.getSnapshot, 'function');
assert.equal(inert.getSnapshot().lastAgentError, null);
assert.equal(typeof inert.subscribe(() => {}), 'function');

// --- current session: the row retained by the main view ---------------------
assert.equal(mod.currentSessionIdOf(null), undefined);
assert.equal(mod.currentSessionIdOf({ byId: {} }), undefined);
assert.equal(mod.currentSessionIdOf({
  byId: {
    a: { id: 'a', retainedBy: { mainView: 0 } },
    b: { id: 'b', retainedBy: { mainView: 2 } },
  },
}), 'b');
// DSH 0.2.x rows always carry retainedBy; a missing one must not throw
assert.equal(mod.currentSessionIdOf({ byId: { c: { id: 'c' } } }), undefined);

// --- built-in pets: five entries, Codex-format grid via `frame` override ---
assert.deepEqual(Object.keys(mod.BUILTIN_PETS).sort(), ['amber', 'berry', 'bluewhale', 'dee', 'graywhale']);
// the two whales are the DeepSeek / DeepSeek Harness logos
assert.equal(mod.BUILTIN_PETS.graywhale.shape, 'whale');
assert.equal(mod.BUILTIN_PETS.bluewhale.shape, 'whale');
assert.equal(mod.BUILTIN_PETS.bluewhale.palette.body, '#4d6bfe');

const asset = mod.buildDefaultAsset();
assert.equal(asset.pet.frame.columns, 8);
assert.equal(asset.pet.frame.rows, 12);
assert.equal(asset.pet.totalFrames, 96);
assert.equal(asset.pet.displayName.length > 0, true);
assert.ok(asset.imageUrl.startsWith('data:image/png'));
// interaction states are declared through the official animations override
assert.deepEqual(asset.pet.animations.eat.frames, [72, 73, 74, 75]);
assert.deepEqual(asset.pet.animations.play.frames, [80, 81, 82, 83]);
assert.deepEqual(asset.pet.animations.drag.frames, [88, 89, 90, 91]);

// palette variants produce distinct pets on the same grid
const amber = mod.buildDefaultAsset('amber');
assert.equal(amber.pet.id, 'dsh-pet-amber');
assert.equal(amber.pet.frame.columns, 8);
assert.notEqual(amber.pet.displayName, asset.pet.displayName);
// whales build on the same grid too
const whale = mod.buildDefaultAsset('bluewhale');
assert.equal(whale.pet.id, 'dsh-pet-bluewhale');
assert.equal(whale.pet.totalFrames, 96);
// unknown palette falls back to the default pet
assert.equal(mod.buildDefaultAsset('nope').pet.id, 'dsh-pet-dee');

// --- overlay component: renders null without a mounted asset (graceful) ------
// The component reads the standard kit (useSessions/useSessionStatus) plus the
// entry-scoped sessionSnapshot hook, so the prop set below mirrors the renderer.
const el = registrations[0].Component({
  useSessions: (sel) => sel({ byId: {} }),
  useSessionStatus: (sel) => sel(new Map()),
  useSessionSnapshot: (sel) => sel(null),
});
assert.equal(el, null, 'overlay is empty until the default sprite is ready');

console.log('client-contract: all assertions passed');
