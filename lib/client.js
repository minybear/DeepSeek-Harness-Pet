/**
 * dsh-pet — browser half (DSH client plugin).
 *
 * A Codex-style desktop pet: a floating animated sprite in the frame-wide
 * `shell.overlay` layer, driven by the current session's agent state
 * (running / waiting-for-input / error / just-finished / review / idle).
 *
 * Codex fidelity:
 *  - the 9 official V1 atlas rows, incl. running-right / running-left while
 *    dragging (direction), waving on session start, jumping on completion;
 *  - ambient state lifetimes (openai/codex ambient.rs): Running decays after
 *    3min, Failed after 1h, Waiting after 24h, Review after 7d;
 *  - reduced-motion mode (media query `prefers-reduced-motion` or a manual
 *    setting) pins the sprite to the first idle frame;
 *  - official state labels: Running / Needs input / Ready / Blocked;
 *  - custom pets in the Codex package format (pet.json + a row-major
 *    spritesheet, no external atlas file) can be imported from disk.
 *
 * Beyond Codex: eat / play interactions (extra atlas rows declared through
 * the official `animations` override), drag-to-reposition, size / opacity
 * settings, three built-in palettes, all persisted to localStorage.
 *
 * Loaded by the DSH client runner via window.__ModuleLoader__ — same contract
 * as every @deepseek-ai/dsh-client-ui-* package (see its lib/client.js).
 */
window.__ModuleLoader__.load({
	id: "@minybear/dsh-pet",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");

		// ---------------------------------------------------------------------
		// pet-core (mirror of ../pet-core.js — inlined because the module loader
		// only resolves registered DSH packages, not our own files).
		// test/parity.test.mjs asserts this copy behaves identically.
		// ---------------------------------------------------------------------
		const DEFAULT_FRAME = Object.freeze({ width: 192, height: 208, columns: 8, rows: 9 });
		const STATE_ROWS = Object.freeze({
			idle: 0, "running-right": 1, "running-left": 2, waving: 3,
			jumping: 4, failed: 5, waiting: 6, running: 7, review: 8,
		});
		const STATE_FRAME_COUNTS = Object.freeze({
			idle: 6, "running-right": 8, "running-left": 8, waving: 4,
			jumping: 5, failed: 8, waiting: 6, running: 6, review: 6,
		});
		const STATE_DURATIONS_MS = Object.freeze({
			idle: [280, 110, 110, 140, 140, 320],
			"running-right": [120, 120, 120, 120, 120, 120, 120, 220],
			"running-left": [120, 120, 120, 120, 120, 120, 120, 220],
			waving: [140, 140, 140, 280],
			jumping: [140, 140, 140, 140, 280],
			failed: [140, 140, 140, 140, 140, 140, 140, 240],
			waiting: [150, 150, 150, 150, 150, 260],
			running: [120, 120, 120, 120, 120, 220],
			review: [150, 150, 150, 150, 150, 280],
		});
		const STATE_TTLS_MS = Object.freeze({
			running: 3 * 60_000,
			failed: 60 * 60_000,
			waiting: 24 * 60 * 60_000,
			review: 7 * 24 * 60 * 60_000,
		});
		const STATE_LABELS = Object.freeze({
			idle: null,
			"running-right": null,
			"running-left": null,
			waving: "Hi!",
			jumping: "Done!",
			failed: "Blocked",
			waiting: "Needs input",
			running: "Running",
			review: "Ready",
			drag: null,
			eat: "Yum!",
			play: "Whee!",
		});
		const POSITIVE_INT = (v) => Number.isInteger(v) && v > 0;

		function parsePetJson(json, fallbackId = "dsh-pet") {
			if (json == null || typeof json !== "object") {
				throw new Error("pet.json must be a JSON object");
			}
			const id = typeof json.id === "string" && json.id !== "" ? json.id : fallbackId;
			const displayName = typeof json.displayName === "string" && json.displayName !== "" ? json.displayName : id;
			const description = typeof json.description === "string" ? json.description : "";
			const spritesheetPath = typeof json.spritesheetPath === "string" && json.spritesheetPath !== "" ? json.spritesheetPath : "spritesheet.webp";

			let frame = { ...DEFAULT_FRAME };
			if (json.frame != null) {
				const f = json.frame;
				if (!POSITIVE_INT(f.width) || !POSITIVE_INT(f.height) || !POSITIVE_INT(f.columns) || !POSITIVE_INT(f.rows)) {
					throw new Error("pet.json frame must be { width, height, columns, rows } of positive integers");
				}
				frame = { width: f.width, height: f.height, columns: f.columns, rows: f.rows };
			}
			const totalFrames = frame.columns * frame.rows;
			if (totalFrames > 256) throw new Error("pet.json frame grid exceeds 256 total frames");

			const animations = {};
			if (json.animations != null) {
				for (const [name, spec] of Object.entries(json.animations)) {
					if (spec == null || !Array.isArray(spec.frames) || spec.frames.length === 0) {
						throw new Error(`pet.json animations.${name}.frames must be a non-empty array`);
					}
					const frames = spec.frames.map(Number);
					for (const idx of frames) {
						if (!Number.isInteger(idx) || idx < 0 || idx >= totalFrames) {
							throw new Error(`pet.json animations.${name} frame index ${idx} out of range (0..${totalFrames - 1})`);
						}
					}
					const fps = spec.fps == null ? 8.0 : Number(spec.fps);
					if (!Number.isFinite(fps) || fps <= 0 || fps > 60) {
						throw new Error(`pet.json animations.${name}.fps must satisfy 0 < fps <= 60`);
					}
					const loop = spec.loop !== false;
					const fallback = typeof spec.fallback === "string" && spec.fallback !== "" ? spec.fallback : "idle";
					animations[name] = { frames, fps, loop, fallback };
				}
			}

			return {
				id, displayName, description, spritesheetPath, frame, totalFrames, animations,
				spriteVersionNumber: Number.isInteger(json.spriteVersionNumber) ? json.spriteVersionNumber : undefined,
			};
		}

		function spriteGrid(pet) {
			const { columns, rows, width, height } = pet.frame;
			return { columns, rows, frameWidth: width, frameHeight: height, totalFrames: columns * rows };
		}
		function frameRect(index, grid) {
			const col = index % grid.columns;
			const row = Math.floor(index / grid.columns);
			return { x: col * grid.frameWidth, y: row * grid.frameHeight, w: grid.frameWidth, h: grid.frameHeight };
		}
		function stateFrames(state, pet) {
			const custom = pet.animations[state];
			if (custom) return custom.frames.slice();
			const row = STATE_ROWS[state] ?? STATE_ROWS.idle;
			const count = STATE_FRAME_COUNTS[state] ?? 1;
			const start = row * pet.frame.columns;
			const frames = [];
			for (let i = 0; i < count; i++) frames.push(start + i);
			return frames;
		}
		function stateDurations(state, pet) {
			const custom = pet.animations[state];
			if (custom) {
				const per = Math.round(1000 / custom.fps);
				return custom.frames.map(() => per);
			}
			return (STATE_DURATIONS_MS[state] ?? STATE_DURATIONS_MS.idle).slice();
		}
		function alive(at, ttl, now) {
			return typeof at === "number" && now - at < ttl;
		}
		function decaySignals(input) {
			const now = typeof input.now === "number" ? input.now : Date.now();
			return {
				running: input.running === true && (input.runningAt == null || alive(input.runningAt, STATE_TTLS_MS.running, now)),
				waiting: input.waiting === true && (input.waitingAt == null || alive(input.waitingAt, STATE_TTLS_MS.waiting, now)),
				error: input.error != null && (input.errorAt == null || alive(input.errorAt, STATE_TTLS_MS.failed, now)) ? input.error : null,
				completed: input.completed === true && (input.completedAt == null || alive(input.completedAt, STATE_TTLS_MS.review, now)),
			};
		}
		function derivePetState(input) {
			const now = typeof input.now === "number" ? input.now : Date.now();
			const s = (input.runningAt != null || input.waitingAt != null || input.errorAt != null || input.completedAt != null)
				? decaySignals({ ...input, now })
				: { running: input.running === true, waiting: input.waiting === true, error: input.error ?? null, completed: input.completed === true };

			const waveActive = input.wave === true || (typeof input.waveUntil === "number" && now < input.waveUntil);
			const celebrateActive = typeof input.celebrateUntil === "number" && now < input.celebrateUntil;

			if (input.drag) {
				if (input.dragDir > 0) return "running-right";
				if (input.dragDir < 0) return "running-left";
				return "drag";
			}
			if (input.eat) return "eat";
			if (input.play) return "play";
			if (waveActive) return "waving";
			if (s.running) return "running";
			if (s.error) return "failed";
			if (s.waiting) return "waiting";
			if (celebrateActive) return "jumping";
			if (s.completed) return "review";
			// Roaming's jump-rope routine fills an otherwise idle spell.
			if (input.jumpRope === true) return "jumping";
			return "idle";
		}
		const DRIVABLE_STATES = Object.freeze([
			"idle", "running", "running-right", "running-left", "waiting", "failed",
			"jumping", "waving", "review", "drag", "eat", "play",
		]);

		// --- care stats (mirror of pet-core.js; parity-tested) ------------------
		const STAT_DECAY_PER_HOUR = Object.freeze({ hunger: 12.5, mood: 100 / 6 });
		const STAT_RESTORE = Object.freeze({ feed: 30, play: 25 });
		const STAT_LOW_THRESHOLD = 20;
		const clampStat = (v) => Math.min(100, Math.max(0, Math.round(v * 10) / 10));
		function decayStats(stored, now = Date.now()) {
			const s = stored && typeof stored === "object" ? stored : {};
			const updatedAt = typeof s.updatedAt === "number" ? s.updatedAt : now;
			const hours = Math.max(0, (now - updatedAt) / 3_600_000);
			return {
				hunger: clampStat((typeof s.hunger === "number" ? s.hunger : 100) - hours * STAT_DECAY_PER_HOUR.hunger),
				mood: clampStat((typeof s.mood === "number" ? s.mood : 100) - hours * STAT_DECAY_PER_HOUR.mood),
				updatedAt: now,
			};
		}
		function feedStats(stored, now = Date.now()) {
			const cur = decayStats(stored, now);
			return { ...cur, hunger: clampStat(cur.hunger + STAT_RESTORE.feed) };
		}
		function playStats(stored, now = Date.now()) {
			const cur = decayStats(stored, now);
			return { ...cur, mood: clampStat(cur.mood + STAT_RESTORE.play) };
		}
		function statHint(stored, now = Date.now()) {
			const cur = decayStats(stored, now);
			if (cur.hunger < STAT_LOW_THRESHOLD) return "hungry";
			if (cur.mood < STAT_LOW_THRESHOLD) return "bored";
			return null;
		}

		/**
		 * Decide whether a session switch should trigger a "waving" greeting.
		 * Wave on every genuinely new session (including the very first one)
		 * but never twice for the same session id — selecting the same
		 * session twice in a row must not re-trigger the animation.
		 *
		 * Pure, side-effect free, exported for testing.
		 */
		function shouldWave(lastWavedForId, currentId) {
			if (!currentId) return false;
			return currentId !== lastWavedForId;
		}

		// ---------------------------------------------------------------------
		// Roaming: the pet wanders across the overlay layer on its own.
		// Kept as pure functions over a plain state object so the motion rules
		// are unit-testable without React or a DOM.
		// ---------------------------------------------------------------------
		/** Roam speeds in px per second, before any size scaling. */
		const ROAM_SPEED = Object.freeze({ walk: 46, run: 132 });
		/** How long the pet stays put between strolls, in ms. */
		const ROAM_PAUSE_MS = Object.freeze({ min: 900, max: 4200 });
		/** Chance a new stroll is a dash instead of a walk. */
		const ROAM_RUN_CHANCE = 0.32;
		/** Chance an idle spell becomes a jump-rope routine instead of resting. */
		const ROAM_JUMP_CHANCE = 0.22;
		/** How long the pet rests where you dropped it before roaming again, in ms. */
		const ROAM_REST_AFTER_DRAG_MS = 2500;
		/** How long the pet waits after the pointer leaves before roaming again, in ms. */
		const ROAM_RESUME_AFTER_HOVER_MS = 1200;

		/**
		 * Plan the next leg of a stroll inside a `w` x `h` overlay.
		 * @param {object} input
		 * @param {{x:number,y:number}} input.pos current top-left position
		 * @param {number} input.w overlay width
		 * @param {number} input.h overlay height
		 * @param {number} input.pw rendered pet width
		 * @param {number} input.ph rendered pet height
		 * @param {() => number} [input.random] injectable RNG for tests
		 * @returns {{x:number,y:number,running:boolean}} destination and gait
		 */
		function planRoamLeg(input) {
			const rnd = typeof input.random === "function" ? input.random : Math.random;
			const maxX = Math.max(0, input.w - input.pw);
			const maxY = Math.max(0, input.h - input.ph);
			// Aim somewhere on the opposite side so a leg is visible, not a nudge.
			const goingRight = rnd() < 0.5;
			const targetX = goingRight
				? maxX * (0.55 + rnd() * 0.45)
				: maxX * (rnd() * 0.45);
			// Mostly stay near the bottom band (desktop-pet habit), occasionally roam the middle.
			const highJump = rnd() < 0.35;
			const targetY = highJump ? maxY * (0.2 + rnd() * 0.6) : maxY * (0.75 + rnd() * 0.25);
			return {
				x: clamp(targetX, 0, maxX),
				y: clamp(targetY, 0, maxY),
				running: rnd() < ROAM_RUN_CHANCE,
			};
		}

		/**
		 * Advance one stroll step toward a destination.
		 * @param {object} input
		 * @param {{x:number,y:number}} input.pos current position
		 * @param {{x:number,y:number}} input.target destination
		 * @param {boolean} input.running dash instead of walk
		 * @param {number} input.dtMs elapsed milliseconds
		 * @param {number} input.speedScale size-derived multiplier
		 * @param {number} [input.facing] facing carried over from the previous step
		 * @returns {{pos:{x:number,y:number}, facing:number, arrived:boolean}}
		 */
		function stepRoam(input) {
			const speed = (input.running ? ROAM_SPEED.run : ROAM_SPEED.walk) * (input.speedScale || 1);
			const budget = speed * Math.max(0, input.dtMs) / 1000;
			const dx = input.target.x - input.pos.x;
			const dy = input.target.y - input.pos.y;
			const dist = Math.hypot(dx, dy);
			// Facing must not flip-flop on a nearly vertical leg: only turn when the
			// remaining horizontal travel is worth turning for, otherwise keep the
			// pose we already have (a pet walking "backwards" is the visible bug).
			const previous = input.facing === 1 || input.facing === -1 ? input.facing : 0;
			const threshold = Math.max(ROAM_TURN_MIN_PX, dist * ROAM_TURN_RATIO);
			let facing = previous;
			if (Math.abs(dx) > threshold) facing = dx > 0 ? 1 : -1;
			else if (previous === 0) facing = dx >= 0 ? 1 : -1;
			if (dist <= budget || dist === 0) {
				return { pos: { x: input.target.x, y: input.target.y }, facing, arrived: true };
			}
			const k = budget / dist;
			return {
				pos: { x: input.pos.x + dx * k, y: input.pos.y + dy * k },
				facing,
				arrived: false,
			};
		}

		/** Smallest horizontal travel that justifies turning around, in px. */
		const ROAM_TURN_MIN_PX = 10;
		/** …and as a fraction of the remaining leg, so long legs turn promptly. */
		const ROAM_TURN_RATIO = 0.12;

		/** Next pause length before the pet sets off again. */
		function nextRoamPause(random) {
			const rnd = typeof random === "function" ? random : Math.random;
			return Math.round(ROAM_PAUSE_MS.min + rnd() * (ROAM_PAUSE_MS.max - ROAM_PAUSE_MS.min));
		}

		/** Whether an idle spell should become a jump-rope routine. */
		function shouldJumpRope(random) {
			const rnd = typeof random === "function" ? random : Math.random;
			return rnd() < ROAM_JUMP_CHANCE;
		}

		/**
		 * Place a floating panel (menu / settings) beside the pet so it stays on
		 * screen. The pet's container is absolutely positioned at `pos`, so a panel
		 * mounted inside it would be clipped at the overlay edge; the panel instead
		 * uses `position: fixed`, and this function returns VIEWPORT coordinates
		 * (the pet's position plus the overlay's own viewport offset).
		 * The growth side flips when there is no room on the default side.
		 * @param {object} input
		 * @param {{x:number,y:number}} input.pos pet top-left, in overlay coordinates
		 * @param {number} input.petW rendered pet width
		 * @param {number} input.petH rendered pet height
		 * @param {{left:number,top:number}} input.layerOffset overlay's viewport origin
		 * @param {number} input.boundsW overlay width
		 * @param {number} input.boundsH overlay height
		 * @param {number} [input.panelW] panel width (defaults to the menu width)
		 * @param {number} [input.panelH] panel height estimate
		 * @returns {{left:number, top:number, side:'left'|'right'}} viewport-clamped position
		 */
		function placeFloatingPanel(input) {
			const panelW = input.panelW || PANEL_FALLBACK_W;
			const panelH = input.panelH || PANEL_FALLBACK_H;
			const boundsW = input.boundsW || window.innerWidth;
			const boundsH = input.boundsH || window.innerHeight;
			const originLeft = (input.layerOffset && input.layerOffset.left) || 0;
			const originTop = (input.layerOffset && input.layerOffset.top) || 0;
			const petVx = originLeft + input.pos.x;
			const petVy = originTop + input.pos.y;
			const petCx = petVx + input.petW / 2;
			// Grow toward the roomier side, judged from the pet's centre.
			const side = petCx > originLeft + boundsW / 2 ? "left" : "right";
			let left = side === "left" ? petVx + input.petW - panelW : petVx;
			left = clamp(left, 4, Math.max(4, originLeft + boundsW - panelW - 4));
			// Prefer above the pet; fall back below when the top would clip.
			let top = petVy - panelH - PANEL_GAP;
			if (top < 4) top = petVy + input.petH + PANEL_GAP;
			top = clamp(top, 4, Math.max(4, originTop + boundsH - panelH - 4));

			// The settings panel opens BESIDE the menu, on the far side from the pet,
			// so it never covers the action row that opened it. When that would leave
			// the screen, stack it over the menu instead and let z-index win.
			const menuW = PANEL_MENU_W;
			const settingsW = PANEL_SETTINGS_W;
			const maxLeft = Math.max(4, originLeft + boundsW - settingsW - 4);
			let settingsLeft = side === "right" ? left + menuW + PANEL_GAP : left - settingsW - PANEL_GAP;
			if (settingsLeft < 4 || settingsLeft > maxLeft) settingsLeft = left;
			const settingsTop = clamp(top, 4, Math.max(4, originTop + boundsH - PANEL_SETTINGS_H - 4));

			return { left, top, side, settingsLeft, settingsTop };
		}
		const PANEL_GAP = 8;
		const PANEL_FALLBACK_W = 216;
		const PANEL_FALLBACK_H = 260;
		/** Menu footprint, used to place the settings panel beside it. */
		const PANEL_MENU_W = 216;
		const PANEL_SETTINGS_W = 216;
		const PANEL_SETTINGS_H = 420;

		// ---------------------------------------------------------------------
		// Built-in pets: the same creature drawn in several palettes on a canvas
		// as a row-major atlas. Rows 0–8 are the 9 Codex V1 states; rows 9–11
		// are the interaction states (eat / play / drag) supplied via the
		// official `animations` override.
		// ---------------------------------------------------------------------
		const CELL = Object.freeze({ width: 96, height: 104, columns: 8, rows: 12 });
		const EXTRA_FRAME_COUNTS = Object.freeze({ eat: 4, play: 4, drag: 4 });
		const C_OUTLINE = "#1f2430";
		const C_EYE = "#1f2430";
		const C_FOOD = "#e35d5d";
		const C_BALL = "#5b8def";

		const BUILTIN_PETS = Object.freeze({
			dee: {
				displayName: "Dee",
				description: "A tiny teal companion that mirrors the agent's running state.",
				palette: { body: "#35c1a9", belly: "#8ef0da", accent: "#ffb84d" },
			},
			amber: {
				displayName: "Amber",
				description: "A warm orange companion that mirrors the agent's running state.",
				palette: { body: "#f2a03d", belly: "#ffd9a0", accent: "#35c1a9" },
			},
			berry: {
				displayName: "Berry",
				description: "A soft violet companion that mirrors the agent's running state.",
				palette: { body: "#9b7ede", belly: "#d9ccff", accent: "#ff8fb2" },
			},
			graywhale: {
				displayName: "灰鲸 (Harness)",
				description: "The DeepSeek Harness gray whale, mirroring the agent's running state.",
				shape: "whale",
				palette: { body: "#8b95a5", belly: "#dde3ec", accent: "#5b6472" },
			},
			bluewhale: {
				displayName: "蓝鲸 (DeepSeek)",
				description: "The DeepSeek brand blue whale, mirroring the agent's running state.",
				shape: "whale",
				palette: { body: "#4d6bfe", belly: "#c9d6ff", accent: "#2f49c8" },
			},
		});

		function roundRectPath(ctx, x, y, w, h, r) {
			const rr = Math.min(r, w / 2, h / 2);
			ctx.beginPath();
			ctx.moveTo(x + rr, y);
			ctx.arcTo(x + w, y, x + w, y + h, rr);
			ctx.arcTo(x + w, y + h, x, y + h, rr);
			ctx.arcTo(x, y + h, x, y, rr);
			ctx.arcTo(x, y, x + w, y, rr);
			ctx.closePath();
		}

		function drawEye(ctx, x, y, mode, px, es = 1) {
			ctx.save();
			ctx.translate(x, y);
			ctx.scale(es, es);
			ctx.fillStyle = C_EYE;
			if (mode === "blink") {
				ctx.fillRect(-5, -1, 10, 2);
			} else if (mode === "x") {
				ctx.strokeStyle = C_EYE; ctx.lineWidth = 2; ctx.lineCap = "round";
				ctx.beginPath(); ctx.moveTo(-3.5, -3.5); ctx.lineTo(3.5, 3.5); ctx.moveTo(3.5, -3.5); ctx.lineTo(-3.5, 3.5); ctx.stroke();
			} else {
				const r = mode === "narrow" ? 2.6 : (mode === "wide" ? 5 : 4);
				ctx.beginPath(); ctx.arc(px, 0, r, 0, Math.PI * 2); ctx.fill();
				if (mode !== "narrow") {
					ctx.fillStyle = "#ffffff";
					ctx.beginPath(); ctx.arc(px + 1.4, -1.4, 1.4, 0, Math.PI * 2); ctx.fill();
				}
			}
			ctx.restore();
		}

		function drawCreature(ctx, p, pal) {
			// p: {cx, cy, s(scaleY), y(offset), eyes, px(pupil x), arm(bool), foot(-1..1), flat(bool), droop(bool), gear(bool), dangle(bool)}
			const bw = 48, bh = 50;
			const bodyH = bh * p.s;
			const cx = p.cx, cy = p.cy + p.y;
			ctx.save();
			ctx.translate(cx, cy);

			// antenna
			const tipX = p.droop ? -7 : 0;
			const tipY = -bodyH / 2 - 9 + (p.droop ? 8 : 0);
			ctx.strokeStyle = C_OUTLINE; ctx.lineWidth = 3; ctx.lineCap = "round";
			ctx.beginPath(); ctx.moveTo(0, -bodyH / 2); ctx.lineTo(tipX, tipY); ctx.stroke();
			ctx.fillStyle = pal.accent;
			ctx.beginPath(); ctx.arc(tipX, tipY - 4, 4.5, 0, Math.PI * 2); ctx.fill();

			// feet (alternate when running / dangle when carried)
			ctx.fillStyle = C_OUTLINE;
			const fdx = p.foot * 6;
			const footY = bodyH / 2 - 2 + (p.dangle ? 7 : 0);
			ctx.fillRect(-bw / 2 + 5 + fdx, footY, 15, 6);
			ctx.fillRect(bw / 2 - 20 - fdx, footY, 15, 6);

			// body
			ctx.fillStyle = pal.body;
			roundRectPath(ctx, -bw / 2, -bodyH / 2, bw, bodyH, 13);
			ctx.fill();
			ctx.strokeStyle = C_OUTLINE; ctx.lineWidth = 2.5;
			ctx.stroke();

			// belly
			ctx.fillStyle = pal.belly;
			roundRectPath(ctx, -bw / 2 + 8, -bodyH / 2 + 11, bw - 16, bodyH - 22, 8);
			ctx.fill();

			// waving arm
			if (p.arm) {
				ctx.strokeStyle = pal.body; ctx.lineWidth = 6;
				ctx.beginPath(); ctx.moveTo(bw / 2 - 2, 2); ctx.lineTo(bw / 2 + 8, -12); ctx.lineTo(bw / 2 + 12, -22); ctx.stroke();
				ctx.fillStyle = C_OUTLINE;
				ctx.beginPath(); ctx.arc(bw / 2 + 12, -23, 3.5, 0, Math.PI * 2); ctx.fill();
			}

			// eyes
			const eyeY = -bodyH / 2 + 17;
			drawEye(ctx, -9, eyeY, p.eyes, p.px);
			drawEye(ctx, 9, eyeY, p.eyes, p.px);

			// "working" gear
			if (p.gear) {
				ctx.fillStyle = pal.accent;
				ctx.beginPath(); ctx.arc(0, -bodyH / 2 - 16, 4, 0, Math.PI * 2); ctx.fill();
				ctx.strokeStyle = C_OUTLINE; ctx.lineWidth = 1.5;
				ctx.beginPath(); ctx.arc(0, -bodyH / 2 - 16, 6.5, 0, Math.PI * 2); ctx.stroke();
			}
			ctx.restore();
		}

		// ---------------------------------------------------------------------
		// Whale shape (DeepSeek / DeepSeek Harness logos). Side-view creature:
		// body ellipse + head circle + tail fluke, blowhole spout on idle,
		// bubbles while working, flipper wave, breach on jumping.
		// Drawn facing right; callers mirror with ctx.scale(-1, 1) via `facing`.
		// ---------------------------------------------------------------------
		const C_WATER = "#9fd8ff";

		function drawWhale(ctx, p, pal) {
			// p: {cx, cy, s(scaleY), y(offset), eyes, px(pupil x, local/facing coords),
			//     facing(1 right / -1 left), spout(0..1), droopSpout(bool), flipper(bool),
			//     tailWag(-1..1), flat(bool), bubbles(bool), frame(f), total}
			const cx = p.cx, cy = p.cy + p.y;
			ctx.save();
			ctx.translate(cx, cy);
			ctx.scale(p.facing || 1, 1);

			// tail fluke (drawn first, behind the body)
			const wag = (p.tailWag || 0) * 0.22;
			ctx.fillStyle = pal.body;
			ctx.save();
			ctx.translate(-23, -1);
			ctx.rotate(-0.55 + wag);
			ctx.beginPath(); ctx.ellipse(-6, -4, 10, 4.4, 0, 0, Math.PI * 2); ctx.fill();
			ctx.restore();
			ctx.save();
			ctx.translate(-23, 1);
			ctx.rotate(0.55 + wag);
			ctx.beginPath(); ctx.ellipse(-6, 4, 10, 4.4, 0, 0, Math.PI * 2); ctx.fill();
			ctx.restore();

			// body + head
			ctx.save();
			ctx.scale(1, p.s);
			ctx.fillStyle = pal.body;
			ctx.beginPath(); ctx.ellipse(-2, 0, 24, 16, 0, 0, Math.PI * 2); ctx.fill();
			ctx.beginPath(); ctx.arc(13, -3, 14, 0, Math.PI * 2); ctx.fill();
			// outline
			ctx.strokeStyle = C_OUTLINE; ctx.lineWidth = 2.2;
			ctx.beginPath(); ctx.ellipse(-2, 0, 24, 16, 0, Math.PI * 0.62, Math.PI * 1.9); ctx.stroke();
			ctx.beginPath(); ctx.arc(13, -3, 14, Math.PI * 1.1, Math.PI * 1.95); ctx.stroke();
			// belly
			ctx.fillStyle = pal.belly;
			ctx.beginPath(); ctx.ellipse(3, 7, 15, 6.5, 0, 0, Math.PI * 2); ctx.fill();
			ctx.restore();

			// pectoral fin (flipper); raised when waving
			ctx.fillStyle = pal.accent;
			if (p.flipper) {
				ctx.save(); ctx.translate(4, 0); ctx.rotate(-1.15);
				ctx.beginPath(); ctx.ellipse(0, 0, 8, 3.4, 0, 0, Math.PI * 2); ctx.fill();
				ctx.restore();
			} else {
				ctx.save(); ctx.translate(0, 10); ctx.rotate(0.45);
				ctx.beginPath(); ctx.ellipse(0, 0, 7, 3, 0, 0, Math.PI * 2); ctx.fill();
				ctx.restore();
			}

			// eye (whale eyes are small)
			drawEye(ctx, 13, -8, p.eyes, p.px, 0.7);

			// mouth: gentle smile
			ctx.strokeStyle = C_OUTLINE; ctx.lineWidth = 1.6; ctx.lineCap = "round";
			ctx.beginPath(); ctx.arc(15, -1, 5, 0.25, Math.PI * 0.7); ctx.stroke();

			// blowhole spout (idle breathing); droops to the side when failed
			if (p.droopSpout) {
				ctx.strokeStyle = C_WATER; ctx.lineWidth = 2; ctx.lineCap = "round";
				ctx.beginPath(); ctx.moveTo(6, -15); ctx.quadraticCurveTo(12, -13, 13, -7); ctx.stroke();
			} else if (p.spout > 0) {
				const t = p.spout;
				ctx.strokeStyle = C_WATER; ctx.lineWidth = 2; ctx.lineCap = "round";
				ctx.beginPath(); ctx.moveTo(6, -15); ctx.lineTo(6, -15 - 9 * t); ctx.stroke();
				ctx.fillStyle = C_WATER;
				ctx.beginPath(); ctx.arc(6, -17 - 10 * t, 1.4 + 1.6 * t, 0, Math.PI * 2); ctx.fill();
				ctx.beginPath(); ctx.arc(3, -15 - 12 * t, 1 + 1.2 * t, 0, Math.PI * 2); ctx.fill();
				ctx.beginPath(); ctx.arc(9, -15 - 12 * t, 1 + 1.2 * t, 0, Math.PI * 2); ctx.fill();
			}

			// bubbles while working
			if (p.bubbles) {
				const rise = (p.frame / Math.max(1, p.total)) * 6;
				ctx.strokeStyle = C_WATER; ctx.lineWidth = 1.4;
				ctx.beginPath(); ctx.arc(19, -12 - rise, 1.6, 0, Math.PI * 2); ctx.stroke();
				ctx.beginPath(); ctx.arc(22, -18 - rise, 2.1, 0, Math.PI * 2); ctx.stroke();
				ctx.beginPath(); ctx.arc(18, -24 - rise, 1.3, 0, Math.PI * 2); ctx.stroke();
			}
			ctx.restore();
		}

		function drawCell(ctx, col, row, state, f, total, pal, shape) {
			const px = col * CELL.width, py = row * CELL.height;
			ctx.clearRect(px, py, CELL.width, CELL.height);
			const cx = px + CELL.width / 2;
			const cy = py + CELL.height / 2 + 4;
			const blob = { cx, cy, s: 1, y: 0, eyes: "open", px: 0, arm: false, foot: 0, flat: false, droop: false, gear: false, dangle: false };
			// whale params: facing is 1 (right) by default; px is in local facing
			// coords so pupils always look "forward" after the mirror.
			const whale = { cx, cy: cy - 2, s: 1, y: 0, eyes: "open", px: 0, facing: 1, spout: 0, droopSpout: false, flipper: false, tailWag: 0, flat: false, bubbles: false, frame: f, total };

			switch (state) {
				case "idle": {
					blob.s = 1 + 0.03 * Math.sin((f / total) * Math.PI * 2);
					if (f % 3 === 2) blob.eyes = "blink";
					whale.s = 1 + 0.03 * Math.sin((f / total) * Math.PI * 2);
					if (f % 3 === 2) whale.eyes = "blink";
					whale.spout = [0.15, 0.4, 0.85, 0.95, 0.5, 0.2][f % 6];
					break;
				}
				case "running-right": {
					blob.foot = f % 2 === 0 ? 1 : -1;
					blob.px = 1.5;
					whale.facing = 1;
					whale.tailWag = f % 2 === 0 ? 1 : -1;
					whale.px = 1.5;
					break;
				}
				case "running-left": {
					blob.foot = f % 2 === 0 ? -1 : 1;
					blob.px = -1.5;
					whale.facing = -1;
					whale.tailWag = f % 2 === 0 ? 1 : -1;
					whale.px = 1.5; // forward in local coords -> left on screen after flip
					break;
				}
				case "waving": {
					blob.arm = true;
					blob.s = f % 2 === 0 ? 1.03 : 1;
					whale.flipper = true;
					whale.s = f % 2 === 0 ? 1.03 : 1;
					break;
				}
				case "jumping": {
					const seq = [0, -14, -24, -14, 0];
					blob.y = seq[f] ?? 0;
					blob.s = f === 0 ? 1.08 : f === 4 ? 0.9 : 1;
					// a whale breach: bigger arc, slight tilt at the peak
					const wseq = [0, -16, -28, -16, 0];
					whale.y = wseq[f] ?? 0;
					whale.s = f === 0 ? 1.06 : f === 4 ? 0.92 : 1;
					break;
				}
				case "failed": {
					blob.flat = true;
					blob.s = 0.72;
					blob.eyes = "x";
					blob.droop = true;
					blob.y = 8;
					whale.flat = true;
					whale.s = 0.72;
					whale.eyes = "x";
					whale.droopSpout = true;
					whale.y = 8;
					break;
				}
				case "waiting": {
					blob.px = f % 4 < 2 ? -2 : 2;
					blob.s = 1.02;
					whale.px = f % 4 < 2 ? -1.5 : 1.5;
					whale.s = 1.02;
					break;
				}
				case "running": {
					blob.eyes = "narrow";
					blob.gear = true;
					blob.s = 1 + 0.02 * Math.sin((f / total) * Math.PI * 2);
					blob.px = 0.5;
					whale.eyes = "narrow";
					whale.bubbles = true;
					whale.s = 1 + 0.02 * Math.sin((f / total) * Math.PI * 2);
					whale.px = 0.5;
					break;
				}
				case "review": {
					const scan = [-2.5, -1.2, 0, 1.2, 2.5, 1.2];
					blob.px = scan[f] ?? 0;
					whale.px = (scan[f] ?? 0) * 0.7;
					break;
				}
				case "eat": {
					blob.eyes = "narrow";
					blob.s = 1.02;
					whale.eyes = "narrow";
					whale.s = 1.02;
					break;
				}
				case "play": {
					const seq = [0, -10, -18, -10];
					blob.y = seq[f] ?? 0;
					blob.eyes = "open";
					whale.y = seq[f] ?? 0;
					break;
				}
				case "drag": {
					blob.eyes = "wide";
					blob.dangle = true;
					blob.foot = f % 2 === 0 ? -1 : 1;
					blob.s = 1.04;
					whale.eyes = "wide";
					whale.tailWag = f % 2 === 0 ? -1 : 1;
					whale.s = 1.04;
					break;
				}
			}
			if (shape === "whale") drawWhale(ctx, whale, pal);
			else drawCreature(ctx, blob, pal);

			// post-draw extras for the interaction states
			if (state === "eat") {
				const bite = [6, 4, 2.5, 1.5][f] ?? 4;
				ctx.fillStyle = C_FOOD;
				ctx.beginPath(); ctx.arc(cx + 27, cy + 1, bite, 0, Math.PI * 2); ctx.fill();
				ctx.fillStyle = C_EYE;
				ctx.beginPath(); ctx.arc(cx + 13, cy + 6, 3, 0, Math.PI * 2); ctx.fill();
			} else if (state === "play") {
				const ballY = [8, -14, -20, -6][f] ?? 0;
				ctx.fillStyle = C_BALL;
				ctx.beginPath(); ctx.arc(cx + 32, cy + ballY, 6, 0, Math.PI * 2); ctx.fill();
				ctx.strokeStyle = C_OUTLINE; ctx.lineWidth = 1.5;
				ctx.beginPath(); ctx.arc(cx + 32, cy + ballY, 6, 0, Math.PI * 2); ctx.stroke();
			}
		}

		function buildDefaultAsset(paletteKey = "dee") {
			const key = Object.prototype.hasOwnProperty.call(BUILTIN_PETS, paletteKey) ? paletteKey : "dee";
			const def = BUILTIN_PETS[key];
			const pal = def.palette;
			const shape = def.shape === "whale" ? "whale" : "blob";
			const canvas = document.createElement("canvas");
			canvas.width = CELL.columns * CELL.width;
			canvas.height = CELL.rows * CELL.height;
			const ctx = canvas.getContext("2d");
			const order = ["idle", "running-right", "running-left", "waving", "jumping", "failed", "waiting", "running", "review", "eat", "play", "drag"];
			for (let row = 0; row < order.length; row++) {
				const state = order[row];
				const count = STATE_FRAME_COUNTS[state] ?? EXTRA_FRAME_COUNTS[state] ?? 1;
				for (let f = 0; f < count; f++) drawCell(ctx, f, row, state, f, count, pal, shape);
			}
			const dataUrl = canvas.toDataURL("image/png");
			const animations = {
				eat: { frames: [72, 73, 74, 75], fps: 6 },
				play: { frames: [80, 81, 82, 83], fps: 7 },
				drag: { frames: [88, 89, 90, 91], fps: 5 },
			};
			const frame = { width: CELL.width, height: CELL.height, columns: CELL.columns, rows: CELL.rows };
			const pet = {
				id: `dsh-pet-${key}`,
				displayName: `${def.displayName} (DSH pet)`,
				description: def.description,
				spritesheetPath: "spritesheet.png",
				frame: { ...frame },
				totalFrames: CELL.columns * CELL.rows,
				animations,
			};
			return { pet, imageUrl: dataUrl };
		}

		// ---------------------------------------------------------------------
		// Custom pets (Codex package format) imported by the user and persisted
		// in localStorage as { id, manifest (raw pet.json), imageDataUrl }.
		// ---------------------------------------------------------------------
		const LS = {
			size: "dsh-pet:size",
			opacity: "dsh-pet:opacity",
			pos: "dsh-pet:pos",
			petId: "dsh-pet:petId",
			customPets: "dsh-pet:customPets",
			motion: "dsh-pet:motion",
			stats: "dsh-pet:stats",
			roam: "dsh-pet:roam",
		};
		const CUSTOM_IMAGE_LIMIT = 3 * 1024 * 1024; // ~3MB data URL, localStorage-friendly

		function readJSON(key, def) {
			try {
				const v = localStorage.getItem(key);
				return v == null ? def : JSON.parse(v);
			} catch { return def; }
		}
		function writeJSON(key, value) {
			try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
		}
		function readNum(key, def) {
			try {
				const v = localStorage.getItem(key);
				if (v == null) return def;
				const n = Number(v);
				return Number.isFinite(n) ? n : def;
			} catch { return def; }
		}
		const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

		function loadCustomPets() {
			const list = readJSON(LS.customPets, []);
			return Array.isArray(list) ? list.filter((e) => e && typeof e.id === "string" && typeof e.imageDataUrl === "string") : [];
		}

		/** Resolve an asset ({ pet, imageUrl }) for a pet id: built-in palette or imported custom pet. */
		function loadAsset(petId, customs) {
			if (Object.prototype.hasOwnProperty.call(BUILTIN_PETS, petId)) return buildDefaultAsset(petId);
			const entry = (customs ?? []).find((e) => e.id === petId);
			if (entry) {
				const pet = parsePetJson(entry.manifest, entry.id);
				return { pet, imageUrl: entry.imageDataUrl };
			}
			return buildDefaultAsset("dee");
		}

		function readFileAsDataURL(file) {
			return new Promise((resolvePromise, rejectPromise) => {
				const r = new FileReader();
				r.onload = () => resolvePromise(String(r.result));
				r.onerror = () => rejectPromise(r.error ?? new Error("failed to read file"));
				r.readAsDataURL(file);
			});
		}

		// ---------------------------------------------------------------------
		// React: animated sprite view
		// ---------------------------------------------------------------------
		function PetView({ state, pet, imageUrl, scale, title, reduced }) {
			const grid = React.useMemo(() => spriteGrid(pet), [pet]);
			const frames = React.useMemo(() => stateFrames(state, pet), [state, pet]);
			const durs = React.useMemo(() => stateDurations(state, pet), [state, pet]);
			const anim = pet.animations ? pet.animations[state] : undefined;
			const loop = anim ? anim.loop !== false : true;

			const [idx, setIdx] = React.useState(0);
			React.useEffect(() => setIdx(0), [state, pet]);
			React.useEffect(() => {
				if (reduced) return undefined;
				const i = Math.min(idx, frames.length - 1);
				const delay = durs[i] ?? 150;
				const t = setTimeout(() => {
					setIdx((cur) => {
						if (cur + 1 < frames.length) return cur + 1;
						return loop ? 0 : cur;
					});
				}, delay);
				return () => clearTimeout(t);
			}, [reduced, state, idx, frames, durs, loop]);

			// Codex reduced-motion: pin the first idle frame.
			const frameIndex = reduced ? stateFrames("idle", pet)[0] : frames[Math.min(idx, frames.length - 1)];
			const cellW = Math.round(grid.frameWidth * scale);
			const cellH = Math.round(grid.frameHeight * scale);
			const rect = frameRect(frameIndex, grid);
			return React.createElement("div", {
				role: "img",
				title,
				"aria-label": title,
				style: {
					width: cellW,
					height: cellH,
					backgroundImage: `url(${imageUrl})`,
					backgroundSize: `${grid.columns * cellW}px ${grid.rows * cellH}px`,
					backgroundPosition: `${-rect.x * scale}px ${-rect.y * scale}px`,
					backgroundRepeat: "no-repeat",
					imageRendering: "pixelated",
				},
			});
		}

		// ---------------------------------------------------------------------
		// React: overlay entry (agent state + interaction + persisted settings)

		/** Re-render on a short interval while any time-based state is active, so it can lapse. */
		function useTransientTick(active) {
			const [, setTick] = React.useState(0);
			React.useEffect(() => {
				if (!active) return undefined;
				const id = setInterval(() => setTick((t) => t + 1), 400);
				return () => clearInterval(id);
			}, [active]);
		}

		/**
		 * The current session: the one retained by the main conversation view.
		 * DSH 0.2.x carries no `current` field on the session list, so every
		 * surface derives it from `retainedBy.mainView` (the same rule the
		 * official document-title and shell consumers follow).
		 */
		function currentSessionIdOf(sessions) {
			if (sessions == null || sessions.byId == null) return undefined;
			for (const row of Object.values(sessions.byId)) {
				if (row != null && (row.retainedBy?.mainView ?? 0) > 0) return row.id;
			}
			return undefined;
		}

		/** Track the OS reduced-motion preference. */
		function usePrefersReducedMotion() {
			const get = () => {
				try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
			};
			const [matches, setMatches] = React.useState(get);
			React.useEffect(() => {
				let mq;
				try { mq = window.matchMedia("(prefers-reduced-motion: reduce)"); } catch { return undefined; }
				const onChange = () => setMatches(mq.matches);
				if (mq.addEventListener) mq.addEventListener("change", onChange);
				else if (mq.addListener) mq.addListener(onChange);
				return () => {
					if (mq.removeEventListener) mq.removeEventListener("change", onChange);
					else if (mq.removeListener) mq.removeListener(onChange);
				};
			}, []);
			return matches;
		}

		/**
		 * Build the bare HostObservable source for the current session's snapshot,
		 * mirroring the official inject hooks (e.g. dsh-client-ui-goal):
		 * a `{ getSnapshot, subscribe }` object. Both are METHODS on the object, so
		 * the renderer's `w.getSnapshot()` / `w.subscribe(fn)` calls resolve with
		 * `this` = the source (a detached function reference would lose it).
		 * The session binding is captured once, here, at registration time — never
		 * inside a render. A missing session yields an inert source instead of
		 * throwing, so the pet still mounts before any session is open.
		 */
		function createAgentErrorSource(ctx, sessionId) {
			const binding = sessionId ? ctx.sessions.binding(sessionId) : undefined;
			if (binding === undefined) {
				const empty = { lastAgentError: null };
				return {
					getSnapshot: function () { return empty; },
					subscribe: function () { return () => {}; },
				};
			}
			const session = binding.session;
			return {
				getSnapshot: function () { return session.getSnapshot(); },
				subscribe: function (listener) { return session.subscribe(listener); },
			};
		}

		/**
		 * Read the session's last agent error without ever crashing the entry.
		 * The renderer binds the injected source into a selector hook and passes it
		 * as the `useSessionSnapshot` prop; if a host ever fails to deliver it we
		 * still consume one hook call (keeping hook order stable) and report "no
		 * error" rather than throwing and blanking the whole overlay.
		 */
		function useAgentError(useSessionSnapshot) {
			const { useFallback } = useAgentError;
			const hook = typeof useSessionSnapshot === "function" ? useSessionSnapshot : useFallback;
			const snap = hook((snapshot) => snapshot);
			return snap != null && snap.lastAgentError != null ? snap.lastAgentError : null;
		}
		/** Identity selector hook used when the injected hook is absent. */
		useAgentError.useFallback = function (selector) { return selector(null); };

		function PetOverlay(props) {
			// DSH 0.2.x standard kit: useSessions / useSessionStatus come from the
			// root roster (ui-session); registered owner props and the entry inject
			// face land here after the kit. `useSessionSnapshot` is this plugin's own
			// entry hook (see apply()).
			const useSessions = props.useSessions;
			const useSessionStatus = props.useSessionStatus;
			const useSessionSnapshot = props.useSessionSnapshot;
			const sessions = useSessions((s) => s);
			const statuses = useSessionStatus((m) => m);
			const currentId = currentSessionIdOf(sessions);
			const status = currentId != null && statuses ? statuses.get(currentId) : undefined;

			const running = status != null && status.running === true;
			const waiting = status != null && status.pendingInteraction != null;
			// A stop observed outside the main view stays "Ready" until acknowledged.
			const completed = status != null && status.completionUnread === true;
			const error = useAgentError(useSessionSnapshot);

			// --- transient interaction state ----------------------------------
			const [celebrateUntil, setCelebrateUntil] = React.useState(0);
			const [waveUntil, setWaveUntil] = React.useState(0);
			const [eatUntil, setEatUntil] = React.useState(0);
			const [playUntil, setPlayUntil] = React.useState(0);
			const [dragging, setDragging] = React.useState(false);
			const [dragDir, setDragDir] = React.useState(0);

			// --- persisted settings -------------------------------------------
			const [menuOpen, setMenuOpen] = React.useState(false);
			const [showSettings, setShowSettings] = React.useState(false);
			const [size, setSize] = React.useState(() => clamp(readNum(LS.size, 0.9), 0.5, 1.5));
			const [opacity, setOpacity] = React.useState(() => clamp(readNum(LS.opacity, 1), 0.2, 1));
			const [motion, setMotion] = React.useState(() => {
				const v = readJSON(LS.motion, "auto");
				return v === "full" || v === "reduced" ? v : "auto";
			});
			const [petId, setPetId] = React.useState(() => {
				const v = readJSON(LS.petId, "dee");
				return typeof v === "string" && v !== "" ? v : "dee";
			});
			const [customPets, setCustomPets] = React.useState(loadCustomPets);
			const [pos, setPos] = React.useState(() => readJSON(LS.pos, null));
			// care stats: stored record {hunger, mood, updatedAt}; displayed
			// values are always decay-derived at render time.
			const [stats, setStats] = React.useState(() => decayStats(readJSON(LS.stats, null)));
			// --- roam mode: the pet strolls across the overlay on its own -------
			const [roam, setRoam] = React.useState(() => readJSON(LS.roam, true) === true);
			// Mirrors of state the animation loop reads without re-subscribing.
			const roamRef = React.useRef({ enabled: true, target: null, running: false, pauseUntil: 0, restUntilMs: 0, facing: 0 });
			const boundsRef = React.useRef({ w: 0, h: 0 });
			const draggingRef = React.useRef(false);
			// True while the agent is busy/waiting/blocked: the pet holds still then.
			const busyRef = React.useRef(false);
			// True while the pointer rests on the pet: roaming pauses so it can be clicked.
			const hoverRef = React.useRef(false);
			// Latest position for the RAF loop (state lags one frame behind).
			const posRef = React.useRef(null);
			posRef.current = pos;
			const [jumpRope, setJumpRope] = React.useState(false);
			const jumpRopeRef = React.useRef(false);

			// --- ambient lifetimes: first-seen timestamps for session signals --
			const now = Date.now();
			const sig = React.useRef({ runningAt: null, waitingAt: null, errorAt: null, errorRef: null, completedAt: null });
			const s = sig.current;
			if (running) { if (s.runningAt == null) s.runningAt = now; } else s.runningAt = null;
			if (waiting) { if (s.waitingAt == null) s.waitingAt = now; } else s.waitingAt = null;
			if (error != null) {
				if (s.errorRef !== error) { s.errorRef = error; s.errorAt = now; }
			} else { s.errorRef = null; s.errorAt = null; }
			if (completed) { if (s.completedAt == null) s.completedAt = now; } else s.completedAt = null;

			// running true->false edge: celebrate briefly (Codex "Done!" jump)
			const prevRunning = React.useRef(false);
			React.useEffect(() => {
				if (prevRunning.current === true && running === false) setCelebrateUntil(Date.now() + 2600);
				prevRunning.current = running;
			}, [running]);

			// session switch: wave hello (Codex SessionStart -> waving) — but only
			// once per session id, so re-selecting the same session in the
			// sidebar doesn't trigger a second greeting.
			const lastWavedFor = React.useRef(null);
			React.useEffect(() => {
				if (shouldWave(lastWavedFor.current, currentId)) {
					setWaveUntil(Date.now() + 1700);
					lastWavedFor.current = currentId;
				}
			}, [currentId]);

			// --- pet asset ------------------------------------------------------
			const [asset, setAsset] = React.useState(null);
			React.useEffect(() => {
				let aliveLocal = true;
				try {
					const a = loadAsset(petId, customPets);
					if (aliveLocal) setAsset(a);
				} catch (e) {
					console.error("[dsh-pet] failed to load pet asset:", e);
					try { if (aliveLocal) setAsset(buildDefaultAsset("dee")); } catch { /* give up */ }
				}
				return () => { aliveLocal = false; };
			}, [petId, customPets]);

			// --- reduced motion (manual override or OS preference) -------------
			const prefersReduced = usePrefersReducedMotion();
			const reduced = motion === "reduced" || (motion === "auto" && prefersReduced);

			// initial position (bottom-right) once the overlay layer is measurable
			const rootRef = React.useRef(null);
			const frameW = asset ? asset.pet.frame.width : CELL.width;
			const frameH = asset ? asset.pet.frame.height : CELL.height;
			const displayScale = size * Math.min(1.5, 96 / frameW);
			const pw = Math.round(frameW * displayScale);
			const ph = Math.round(frameH * displayScale);
			React.useLayoutEffect(() => {
				if (pos !== null || !asset) return;
				const layer = rootRef.current?.closest("[data-shell-overlay]");
				const w = layer ? layer.clientWidth : window.innerWidth;
				const h = layer ? layer.clientHeight : window.innerHeight;
				setPos({ x: w - pw - 16, y: h - ph - 16 });
			}, [pos, asset, pw, ph]);

			// --- roam engine ---------------------------------------------------
			// Keep the loop's mirrors current without adding re-subscriptions.
			roamRef.current.enabled = roam && !reduced;
			// The loop mirrors agent activity so a working pet never wanders.
			busyRef.current = running || waiting || error != null || completed;
			draggingRef.current = dragging;
			React.useEffect(() => { writeJSON(LS.roam, roam); }, [roam]);

			// Measure the overlay (it resizes with the window and the sidebars).
			React.useLayoutEffect(() => {
				if (!asset) return undefined;
				const layer = rootRef.current?.closest("[data-shell-overlay]");
				const measure = () => {
					boundsRef.current = {
						w: layer ? layer.clientWidth : window.innerWidth,
						h: layer ? layer.clientHeight : window.innerHeight,
					};
				};
				measure();
				window.addEventListener("resize", measure);
				return () => window.removeEventListener("resize", measure);
			}, [asset]);

			// One RAF loop drives both the stroll and the jump-rope routine.
			// All deadlines are Date.now() based: rAF timestamps (performance.now)
			// share no epoch with Date.now, and mixing them parks the pet forever.
			React.useEffect(() => {
				if (!asset) return undefined;
				let raf = 0;
				let last = 0;
				let jumpUntil = 0;
				let jumpNext = 0;
				const tick = (ts) => {
					raf = requestAnimationFrame(tick);
					if (last === 0) { last = ts; return; }
					const dt = Math.min(120, ts - last);
					last = ts;
					const r = roamRef.current;
					if (!r.enabled || draggingRef.current || reduced) return;
					// Hovering pins the pet in place: a moving target makes the menu
					// buttons and the sprite itself hard to click.
					if (hoverRef.current) {
						r.target = null;
						r.pauseUntil = 0;
						return;
					}
					// While the agent is busy, waiting, or blocked the pet must stand
					// still and report that state — roaming is an idle-time behaviour.
					if (busyRef.current) {
						// Dropping the leg keeps the pose truthful when work resumes mid-stroll.
						r.target = null;
						r.pauseUntil = 0;
						return;
					}
					const b = boundsRef.current;
					if (b.w <= 0 || b.h <= 0) return;
					const now = Date.now();
					// A rest queued by a drag is expressed in the same clock.
					if (r.restUntilMs > 0) {
						const restEnd = now + r.restUntilMs;
						r.restUntilMs = 0;
						r.pauseUntil = Math.max(r.pauseUntil, restEnd);
					}
					// In an idle spell: maybe start a jump-rope routine.
					if (r.target === null) {
						if (now < r.pauseUntil) return;
						if (jumpUntil > now) return;
						// A finished routine must hand the pet back to its idle pose,
						// even if it never sets off again.
						if (jumpRopeRef.current) {
							jumpRopeRef.current = false;
							setJumpRope(false);
						}
						if (now >= jumpNext && shouldJumpRope()) {
							jumpUntil = now + 1500 + Math.random() * 900;
							jumpNext = now + 6000 + Math.random() * 8000;
							jumpRopeRef.current = true;
							setJumpRope(true);
							return;
						}
						r.target = planRoamLeg({
							pos: posRef.current,
							w: b.w,
							h: b.h,
							pw,
							ph,
						});
					}
					const step = stepRoam({
						pos: posRef.current,
						target: r.target,
						running: r.running,
						dtMs: dt,
						speedScale: displayScale,
						facing: r.facing,
					});
					r.facing = step.facing;
					posRef.current = step.pos;
					if (step.arrived) {
						r.target = null;
						// A destination that resolves onto the pet's own spot would
						// otherwise report "arrived" every frame: always leave a real
						// travel gap before the next leg.
						r.pauseUntil = now + Math.max(ROAM_PAUSE_MS.min, nextRoamPause());
						setJumpRope(false);
					}
					setPos(step.pos);
				};
				raf = requestAnimationFrame(tick);
				return () => cancelAnimationFrame(raf);
			}, [asset, reduced, pw, ph, displayScale]);


			// persist settings on change
			React.useEffect(() => { try { localStorage.setItem(LS.size, String(size)); } catch { /* ignore */ } }, [size]);
			React.useEffect(() => { try { localStorage.setItem(LS.opacity, String(opacity)); } catch { /* ignore */ } }, [opacity]);
			React.useEffect(() => { writeJSON(LS.motion, motion); }, [motion]);
			React.useEffect(() => { writeJSON(LS.petId, petId); }, [petId]);
			React.useEffect(() => { writeJSON(LS.customPets, customPets); }, [customPets]);
			React.useEffect(() => { writeJSON(LS.stats, stats); }, [stats]);

			// close menu on outside click
			React.useEffect(() => {
				if (!menuOpen) return undefined;
				const onDown = (e) => {
					if (rootRef.current && !rootRef.current.contains(e.target)) setMenuOpen(false);
				};
				document.addEventListener("pointerdown", onDown);
				return () => document.removeEventListener("pointerdown", onDown);
			}, [menuOpen]);

			// ALL hooks above this line — the early return below must not
			// change the hook count between renders.
			const dragRef = React.useRef(null);
			const jsonFileRef = React.useRef(null);
			const imgFileRef = React.useRef(null);
			const [importing, setImporting] = React.useState(false);
			const [importError, setImportError] = React.useState(null);

			const eatActive = eatUntil !== 0 && now < eatUntil;
			const playActive = playUntil !== 0 && now < playUntil;
			const celebrateActive = celebrateUntil !== 0 && now < celebrateUntil;
			const waveActive = waveUntil !== 0 && now < waveUntil;
			useTransientTick(eatActive || playActive || celebrateActive || waveActive || running || waiting || error != null || completed);

			if (!asset) return null;

			const state = derivePetState({
				drag: dragging,
				dragDir,
				eat: eatActive,
				play: playActive,
				waveUntil,
				running,
				error,
				waiting,
				completed,
				runningAt: s.runningAt,
				waitingAt: s.waitingAt,
				errorAt: s.errorAt,
				completedAt: s.completedAt,
				celebrateUntil,
				jumpRope,
				now,
			});
			// Strolling overrides the resting pose, but never a session state: while
			// the agent is busy/waiting/blocked the pet stays put and reports it.
			const roamState = roam && !reduced && !dragging
				&& roamRef.current.target !== null
				&& (state === "idle" || state === "waving")
				? (roamRef.current.facing < 0 ? "running-left" : "running-right")
				: null;
			const finalState = roamState !== null ? roamState : state;
			const label = reduced ? null : STATE_LABELS[finalState];
			// care-stat hint badge: only when the pet would otherwise be idle
			// (session states and interactions always outrank the hint).
			const curStats = decayStats(stats, now);
			const hint = (label == null && state === "idle") ? statHint(stats, now) : null;
			const hintLabel = hint === "hungry" ? "🍖 饿了" : hint === "bored" ? "🎾 想玩" : null;
			const finalLabel = label != null ? label : hintLabel;

			// hover handlers: pause roaming while the pointer rests on the pet
			const onPetHoverIn = () => {
				if (hoverRef.current) return;
				hoverRef.current = true;
				// Clear the leg immediately so the sprite stops on this very frame,
				// then rest briefly after the pointer leaves.
				roamRef.current.target = null;
				roamRef.current.pauseUntil = 0;
			};
			const onPetHoverOut = () => {
				if (!hoverRef.current) return;
				hoverRef.current = false;
				// Give the user a moment to step back onto it before it runs off.
				roamRef.current.pauseUntil = Date.now() + ROAM_RESUME_AFTER_HOVER_MS;
			};

			// drag handlers (click vs drag disambiguated by movement threshold)
			const onPointerDown = (e) => {
				const layer = e.currentTarget.closest("[data-shell-overlay]");
				const lw = layer ? layer.clientWidth : window.innerWidth;
				const lh = layer ? layer.clientHeight : window.innerHeight;
				const base = pos ?? { x: lw - pw - 16, y: lh - ph - 16 };
				dragRef.current = { startX: e.clientX, startY: e.clientY, baseX: base.x, baseY: base.y, moved: 0 };
				try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
			};
			const onPointerMove = (e) => {
				const d = dragRef.current;
				if (!d) return;
				const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
				d.moved = Math.max(d.moved, Math.abs(dx) + Math.abs(dy));
				if (d.moved >= 4) setDragging(true);
				setDragDir(dx > 2 ? 1 : dx < -2 ? -1 : 0);
				const layer = e.currentTarget.closest("[data-shell-overlay]");
				const lw = layer ? layer.clientWidth : window.innerWidth;
				const lh = layer ? layer.clientHeight : window.innerHeight;
				setPos({ x: clamp(d.baseX + dx, 0, lw - pw), y: clamp(d.baseY + dy, 0, lh - ph) });
			};
			const onPointerUp = () => {
				const d = dragRef.current;
				dragRef.current = null;
				const wasDrag = d != null && d.moved >= 4;
				setDragging(false);
				setDragDir(0);
				if (wasDrag) {
					writeJSON(LS.pos, pos);
					// The pet was carried somewhere by hand: let it rest there first.
					// The roam loop's clock is rAF time (performance.now), NOT
					// Date.now — mixing them parks the pet forever.
					roamRef.current.target = null;
					roamRef.current.restUntilMs = ROAM_REST_AFTER_DRAG_MS;
					roamRef.current.pauseUntil = 0;
				} else {
					setMenuOpen((open) => !open);
				}
			};

			const doEat = () => { setEatUntil(Date.now() + 2200); setStats((cur) => feedStats(cur)); setMenuOpen(false); };
			const doPlay = () => { setPlayUntil(Date.now() + 2600); setStats((cur) => playStats(cur)); setMenuOpen(false); };

			// --- custom pet import ---------------------------------------------
			const doImport = async () => {
				const jf = jsonFileRef.current?.files?.[0];
				const pf = imgFileRef.current?.files?.[0];
				if (!jf || !pf) { setImportError("请选择 pet.json 和图集图片两个文件"); return; }
				setImporting(true);
				setImportError(null);
				try {
					const manifestRaw = JSON.parse(await jf.text());
					const folderId = typeof manifestRaw.id === "string" && manifestRaw.id !== "" ? manifestRaw.id : jf.name.replace(/\.json$/i, "");
					const pet = parsePetJson(manifestRaw, folderId); // validates grid/animations, throws on bad input
					const imageDataUrl = await readFileAsDataURL(pf);
					if (imageDataUrl.length > CUSTOM_IMAGE_LIMIT) {
						throw new Error(`图集过大（${Math.round(imageDataUrl.length / 1024)}KB），请用 <2MB 的 WebP/PNG`);
					}
					const entry = { id: pet.id, manifest: manifestRaw, imageDataUrl };
					setCustomPets((list) => {
						const next = list.filter((e) => e.id !== entry.id);
						next.push(entry);
						return next;
					});
					setPetId(pet.id);
					if (jsonFileRef.current) jsonFileRef.current.value = "";
					if (imgFileRef.current) imgFileRef.current.value = "";
				} catch (err) {
					setImportError(err && err.message ? err.message : String(err));
				} finally {
					setImporting(false);
				}
			};
			const removeCustomPet = (id) => {
				setCustomPets((list) => list.filter((e) => e.id !== id));
				if (petId === id) setPetId("dee");
			};

			// --- styles ----------------------------------------------------------
			const menuBtn = {
				background: "var(--dsw-alias-bg-base, #fff)",
				border: "1px solid var(--dsw-alias-border-l1, #e5e6eb)",
				borderRadius: 8,
				width: 32, height: 32,
				cursor: "pointer",
				fontSize: 16,
				lineHeight: "30px",
				padding: 0,
				textAlign: "center",
			};
			const labelStyle = { font: "12px system-ui, sans-serif", color: "var(--dsw-alias-label-primary, #333)" };
			const selectStyle = {
				width: "100%",
				font: "12px system-ui, sans-serif",
				color: "var(--dsw-alias-label-primary, #333)",
				background: "var(--dsw-alias-bg-base, #fff)",
				border: "1px solid var(--dsw-alias-border-l1, #e5e6eb)",
				borderRadius: 6,
				padding: "2px 4px",
			};
			const smallBtn = {
				font: "12px system-ui, sans-serif",
				color: "var(--dsw-alias-label-primary, #333)",
				background: "var(--dsw-alias-bg-base, #fff)",
				border: "1px solid var(--dsw-alias-border-l1, #e5e6eb)",
				borderRadius: 6,
				padding: "3px 10px",
				cursor: "pointer",
			};

			const petOptions = Object.keys(BUILTIN_PETS).map((key) =>
				React.createElement("option", { key, value: key }, BUILTIN_PETS[key].displayName)
			).concat(customPets.map((e) => {
				const name = e.manifest && typeof e.manifest.displayName === "string" && e.manifest.displayName !== "" ? e.manifest.displayName : e.id;
				return React.createElement("option", { key: e.id, value: e.id }, `${name}（自定义）`);
			}));

			// Popovers use position: fixed so walking to the window edge cannot clip
			// them; their coordinates come from the pet's viewport position.
			const layerEl = rootRef.current?.closest("[data-shell-overlay]");
			const layerRect = layerEl && typeof layerEl.getBoundingClientRect === "function" ? layerEl.getBoundingClientRect() : null;
			const panelPlacement = placeFloatingPanel({
				pos: pos || { x: 0, y: 0 },
				petW: pw,
				petH: ph,
				layerOffset: { left: layerRect ? layerRect.left : 0, top: layerRect ? layerRect.top : 0 },
				boundsW: boundsRef.current.w || window.innerWidth,
				boundsH: boundsRef.current.h || window.innerHeight,
			});

			return React.createElement("div", {
				ref: rootRef,
				style: {
					position: "absolute",
					left: pos ? pos.x : undefined,
					top: pos ? pos.y : undefined,
					right: pos ? undefined : 16,
					bottom: pos ? undefined : 16,
					zIndex: 21,
					pointerEvents: "none",
					display: "flex",
					flexDirection: "column",
					alignItems: "flex-end",
					gap: 6,
					userSelect: "none",
					opacity,
				},
			},
				menuOpen && React.createElement("div", {
					onMouseEnter: onPetHoverIn,
					onMouseLeave: onPetHoverOut,
					style: {
						pointerEvents: "auto",
						position: "fixed",
						left: panelPlacement.left,
						top: panelPlacement.top,
						display: "flex",
						flexDirection: "column",
						gap: 8,
						background: "var(--dsw-alias-bg-base, #fff)",
						border: "1px solid var(--dsw-alias-border-l1, #e5e6eb)",
						borderRadius: 12,
						padding: 10,
						boxShadow: "0 4px 16px rgba(0,0,0,0.16)",
						maxWidth: 240,
						zIndex: 30,
					},
				},
					React.createElement("div", { style: { display: "flex", gap: 8 } },
						React.createElement("button", { type: "button", title: "Feed", style: menuBtn, onClick: doEat }, "🍗"),
						React.createElement("button", { type: "button", title: "Play", style: menuBtn, onClick: doPlay }, "🎾"),
						React.createElement("button", { type: "button", title: "Settings", style: menuBtn, onClick: () => setShowSettings((v) => !v) }, "⚙")
					),
					React.createElement("div", { style: { display: "flex", flexDirection: "column", gap: 4, minWidth: 150 } },
						[["🍖 饱食", curStats.hunger, "#e35d5d"], ["😊 心情", curStats.mood, "#5b8def"]].map(([name, value, color]) =>
							React.createElement("div", { key: name, style: { display: "flex", alignItems: "center", gap: 6 } },
								React.createElement("span", { style: { font: "11px system-ui, sans-serif", color: "var(--dsw-alias-label-primary, #333)", width: 52 } }, name),
								React.createElement("div", { style: { flex: 1, height: 6, borderRadius: 3, background: "var(--dsw-alias-border-l1, #e5e6eb)", overflow: "hidden" } },
									React.createElement("div", { style: { width: `${Math.round(value)}%`, height: "100%", background: color, borderRadius: 3 } })
								),
								React.createElement("span", { style: { font: "10px system-ui, sans-serif", color: "var(--dsw-alias-label-secondary, #888)", width: 26, textAlign: "right" } }, String(Math.round(value)))
							)
						)
					),
					showSettings && React.createElement("div", {
						style: {
							pointerEvents: "auto",
							// Pinned beside the menu, never over it: the 🍗/🎾/⚙ row that
							// opens this panel must stay visible and clickable.
							position: "fixed",
							left: panelPlacement.settingsLeft,
							top: panelPlacement.settingsTop,
							zIndex: 31,
							display: "flex",
							flexDirection: "column",
							gap: 6,
							minWidth: 190,
							maxWidth: 240,
							maxHeight: "70vh",
							overflowY: "auto",
							background: "var(--dsw-alias-bg-base, #fff)",
							border: "1px solid var(--dsw-alias-border-l1, #e5e6eb)",
							borderRadius: 12,
							padding: 10,
							boxShadow: "0 4px 16px rgba(0,0,0,0.16)",
						},
					},
						React.createElement("label", { style: labelStyle },
							"尺寸 " + size.toFixed(2),
							React.createElement("input", { type: "range", min: 0.5, max: 1.5, step: 0.05, value: size, style: { width: "100%" }, onChange: (e) => setSize(clamp(Number(e.target.value), 0.5, 1.5)) })
						),
						React.createElement("label", { style: labelStyle },
							"透明度 " + opacity.toFixed(2),
							React.createElement("input", { type: "range", min: 0.2, max: 1, step: 0.05, value: opacity, style: { width: "100%" }, onChange: (e) => setOpacity(clamp(Number(e.target.value), 0.2, 1)) })
						),
						React.createElement("label", { style: labelStyle },
							"动画",
							React.createElement("select", {
								value: motion,
								style: selectStyle,
								onChange: (e) => setMotion(e.target.value),
							},
								React.createElement("option", { value: "auto" }, "自动（跟随系统）"),
								React.createElement("option", { value: "full" }, "完整"),
								React.createElement("option", { value: "reduced" }, "减少动态")
							)
						),
						React.createElement("label", { style: { ...labelStyle, display: "flex", alignItems: "center", gap: 6 } },
							React.createElement("input", {
								type: "checkbox",
								checked: roam,
								onChange: (e) => setRoam(e.target.checked),
							}),
							"满屏漫游（跑步 / 跳绳）"
						),
						React.createElement("label", { style: labelStyle },
							"宠物",
							React.createElement("select", {
								value: petId,
								style: selectStyle,
								onChange: (e) => setPetId(e.target.value),
							}, petOptions)
						),
						React.createElement("div", { style: { borderTop: "1px solid var(--dsw-alias-border-l1, #e5e6eb)", paddingTop: 6, display: "flex", flexDirection: "column", gap: 4 } },
							React.createElement("span", { style: labelStyle }, "导入 Codex 宠物包"),
							React.createElement("input", { ref: jsonFileRef, type: "file", accept: ".json,application/json", style: { font: "11px system-ui, sans-serif", width: "100%" } }),
							React.createElement("input", { ref: imgFileRef, type: "file", accept: "image/png,image/webp,image/gif", style: { font: "11px system-ui, sans-serif", width: "100%" } }),
							React.createElement("button", { type: "button", style: smallBtn, disabled: importing, onClick: doImport }, importing ? "导入中…" : "导入"),
							importError != null && React.createElement("span", { style: { font: "11px system-ui, sans-serif", color: "#d4380d" } }, importError)
						),
						customPets.length > 0 && React.createElement("div", { style: { display: "flex", flexDirection: "column", gap: 4 } },
							customPets.map((e) => React.createElement("div", { key: e.id, style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 } },
								React.createElement("span", { style: { ...labelStyle, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, e.id),
								React.createElement("button", { type: "button", style: smallBtn, onClick: () => removeCustomPet(e.id) }, "删除")
							))
						)
					)
				),
				finalLabel != null && React.createElement("div", {
					style: {
						font: "12px/18px system-ui, sans-serif",
						color: "var(--dsw-alias-label-primary, #333)",
						background: "var(--dsw-specific-tip, #f5f6f8)",
						border: "1px solid var(--dsw-alias-border-l1, #e5e6eb)",
						borderRadius: 10,
						padding: "2px 10px",
						boxShadow: "0 1px 4px rgba(0,0,0,0.08)",
						// Keep the bubble inside the overlay when the pet hugs an edge.
						maxWidth: Math.max(80, boundsRef.current.w - 16),
						overflow: "hidden",
						textOverflow: "ellipsis",
						whiteSpace: "nowrap",
					},
				}, finalLabel),
				React.createElement("div", {
					onPointerDown,
					onPointerMove,
					onPointerUp,
					// Pinning on hover: a wandering sprite is nearly impossible to click.
					onMouseEnter: onPetHoverIn,
					onMouseLeave: onPetHoverOut,
					title: asset.pet.displayName,
					style: {
						pointerEvents: "auto",
						cursor: dragging ? "grabbing" : "grab",
						touchAction: "none",
						filter: "drop-shadow(0 2px 6px rgba(0,0,0,0.18))",
					},
				}, React.createElement(PetView, {
					key: finalState,
					state: finalState,
					pet: asset.pet,
					imageUrl: asset.imageUrl,
					scale: displayScale,
					title: asset.pet.displayName,
					reduced,
				}))
			);
		}

		// ---------------------------------------------------------------------
		// BridgeOverlay — a headless shell.overlay entry that pushes the
		// session state to a local HTTP endpoint (the dsh-pet-desktop
		// Electron app listens on http://127.0.0.1:8765/pet-state). It has
		// no UI; its sole purpose is to keep an off-tab consumer in sync
		// with the agent's running/waiting/error/completed signals.
		// Safe to install alongside PetOverlay — both subscribe to the
		// same sessions service independently.
		// ---------------------------------------------------------------------
		const BRIDGE_URL = "http://127.0.0.1:8765/pet-state";
		function BridgeOverlay(props) {
			const useSessions = props.useSessions;
			const useSessionStatus = props.useSessionStatus;
			const useSessionSnapshot = props.useSessionSnapshot;
			const sessions = useSessions((s) => s);
			const statuses = useSessionStatus((m) => m);
			const currentId = currentSessionIdOf(sessions);
			const status = currentId != null && statuses ? statuses.get(currentId) : undefined;
			const running = status != null && status.running === true;
			const waiting = status != null && status.pendingInteraction != null;
			const completed = status != null && status.completionUnread === true;
			const error = useAgentError(useSessionSnapshot);

			const lastPosted = React.useRef({ currentId: null, running: false, waiting: false, completed: false, errorKey: null });
			React.useEffect(function () {
				var last = lastPosted.current;
				var errorKey = error != null ? String((error && error.message) || error) : null;
				if (last.currentId === currentId && last.running === running && last.waiting === waiting && last.completed === completed && last.errorKey === errorKey) return;
				lastPosted.current = { currentId: currentId, running: running, waiting: waiting, completed: completed, errorKey: errorKey };
				var body = JSON.stringify({
					currentId: currentId,
					running: running,
					waiting: waiting,
					completed: completed,
					errorMessage: errorKey,
				});
				try {
					if (navigator.sendBeacon) {
						navigator.sendBeacon(BRIDGE_URL, new Blob([body], { type: "application/json" }));
					} else {
						fetch(BRIDGE_URL, { method: "POST", body: body, headers: { "Content-Type": "application/json" }, mode: "no-cors", keepalive: true }).catch(function () {});
					}
				} catch (_e) { /* offline / not running -> silent */ }
			}, [currentId, running, waiting, completed, error]);
			return null;
		}

		// ---------------------------------------------------------------------
		// plugin body
		// ---------------------------------------------------------------------
		const inject = ["slots", "sessions"];

		/**
		 * Register one shell.overlay entry.
		 *
		 * `inject` is a register() OPTION (the host has no chainable registration
		 * handle), and an entry hook is a bare observable SOURCE, not a function:
		 * the renderer calls `bindSnapshotSelector(source)` and hands the resulting
		 * selector hook to the component as the `useSessionSnapshot` prop. Returning
		 * anything else makes the renderer's `w.getSnapshot()` throw, which is what
		 * blanked the overlay before.
		 */
		function overlayRegistration(ctx, id, order, label) {
			return {
				name: "shell.overlay",
				id: id,
				order: order,
				label: label,
				inject: function (sessionId) {
					return {
						hooks: {
							sessionSnapshot: createAgentErrorSource(ctx, sessionId),
						},
					};
				},
			};
		}

		function apply(ctx) {
			ctx.slots.inject("shell.overlay", function () { return ctx.slots.register(overlayRegistration(ctx, "dsh-pet", 1000, "Codex Pet"), PetOverlay); });
			ctx.slots.inject("shell.overlay", function () { return ctx.slots.register(overlayRegistration(ctx, "dsh-pet-bridge", 999, "Codex Pet (bridge)"), BridgeOverlay); });
		}

		exports.PetOverlay = PetOverlay;
		exports.BridgeOverlay = BridgeOverlay;
		exports.BRIDGE_URL = BRIDGE_URL;
		exports.buildDefaultAsset = buildDefaultAsset;
		exports.loadAsset = loadAsset;
		exports.BUILTIN_PETS = BUILTIN_PETS;
		exports.shouldWave = shouldWave;
		exports.currentSessionIdOf = currentSessionIdOf;
		exports.createAgentErrorSource = createAgentErrorSource;
		exports.apply = apply;
		exports.inject = inject;
		// exposed for test/roam.test.mjs: the roaming motion rules are pure.
		exports.__roam = {
			ROAM_SPEED, ROAM_PAUSE_MS, ROAM_RUN_CHANCE, ROAM_JUMP_CHANCE,
			ROAM_REST_AFTER_DRAG_MS, ROAM_RESUME_AFTER_HOVER_MS,
			planRoamLeg, stepRoam, nextRoamPause, shouldJumpRope, placeFloatingPanel,
		};
		// exposed for test/parity.test.mjs: must behave identically to ../pet-core.js
		exports.__petCore = {
			DEFAULT_FRAME, STATE_ROWS, STATE_FRAME_COUNTS, STATE_DURATIONS_MS, STATE_TTLS_MS, STATE_LABELS,
			parsePetJson, spriteGrid, frameRect, stateFrames, stateDurations, decaySignals, derivePetState, DRIVABLE_STATES,
			STAT_DECAY_PER_HOUR, STAT_RESTORE, STAT_LOW_THRESHOLD, decayStats, feedStats, playStats, statHint,
		};
		return module.exports;
	},
});
