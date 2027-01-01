/* oxlint-disable */
/* Synced from ink/viewport/web (INKB v3, INKD v2, src 1d23864b04de) via scripts/sync-ink-viewport.mjs */
// ../viewport/web/src/nav/tables.ts
var NO_TREE = 0xffffffff;
var TLAS_DEPTH$1 = 19;
var BINS = 16;
/** The most instances a tree holds. */
var MOST_PLACED = 1 << 18;
/**
* The depth a tree of bodies of at most `count` leaves is built to (`buildTables`), and so the room its walk
* needs on the way back up (common.wgsl `Leaves`, `TREE_STACK`): a tree of n leaves is at most n deep, and a
* balanced one 1 + log2(n); three more levels than that leave the area heuristic its choice of splits. At
* least 4, at most the deepest tree's room (19).
*/
function stackCapOf(count) {
	return Math.min(19, Math.max(4, Math.min(count, Math.ceil(Math.log2(Math.max(count, 2))) + 3)));
}
/** Instance `inst` is drawn in the clear tree: as an override (ghost, `clear`) says, where the sheets can draw them. */
function clearOf(inst, ov, allowClear) {
	return allowClear ? Boolean(ov?.ghost || (ov?.clear !== void 0 ? ov.clear >= .3 : inst.clear)) : inst.clear;
}
function srgbToLinear(c) {
	const x = Math.max(0, Math.min(1, c));
	return x <= .04045 ? x / 12.92 : Math.pow((x + .055) / 1.055, 2.4);
}
function empty(a, o) {
	a[o] = a[o + 1] = a[o + 2] = 1e400;
	a[o + 4] = a[o + 5] = a[o + 6] = -1e400;
}
function grow(a, o, b, p) {
	for (let k = 0; k < 3; k++) {
		if (b[p + k] < a[o + k]) a[o + k] = b[p + k];
		if (b[p + 4 + k] > a[o + 4 + k]) a[o + 4 + k] = b[p + 4 + k];
	}
}
function areaOf(a, o) {
	const dx = Math.max(0, a[o + 4] - a[o]), dy = Math.max(0, a[o + 5] - a[o + 1]), dz = Math.max(0, a[o + 6] - a[o + 2]);
	return dx * dy + dy * dz + dz * dx;
}
/** A look `base` as override `ov` changes it (`ghostFallback`: a ghost drawn as a muted solid). */
function overrideLook(base, ov, ghostFallback) {
	const look = base.slice();
	if (ghostFallback) {
		look[0] = look[0] * .35 + .28;
		look[1] = look[1] * .35 + .33;
		look[2] = look[2] * .35 + .4;
		look[3] = 0;
		look[4] = .85;
		look[7] = 0;
	}
	if (ov.color) {
		look[0] = srgbToLinear(ov.color[0]);
		look[1] = srgbToLinear(ov.color[1]);
		look[2] = srgbToLinear(ov.color[2]);
		look[7] = 0;
	}
	if (ov.dim !== void 0 && ov.dim > 0) {
		const d = Math.max(0, Math.min(1, ov.dim));
		const muted = .16 + .35 * (.2126 * look[0] + .7152 * look[1] + .0722 * look[2]);
		look[0] = look[0] * (1 - d) + muted * d;
		look[1] = look[1] * (1 - d) + muted * d;
		look[2] = look[2] * (1 - d) + muted * 1.04 * d;
		look[3] = look[3] * (1 - .6 * d);
		look[4] = Math.min(.95, look[4] + (.85 - look[4]) * .5 * d);
		look[7] = 0;
	}
	if (ov.highlight) {
		const s = Math.max(0, Math.min(1, ov.highlight[3]));
		for (let c = 0; c < 3; c++) look[c] = look[c] * (1 - s) + srgbToLinear(ov.highlight[c]) * s;
		look[7] = 0;
	}
	if (ov.clear !== void 0) {
		look[5] = Math.max(0, Math.min(.98, ov.clear));
		look[7] = 0;
	}
	return look;
}
/** The packed tables of `instances` (with the pieces of `m`'s belts: `Belts`) at `leaves` (`SceneState.rebuildInstances`), as `overrides` show them. */
function packTables(m, instances, leaves, overrides, allowClear) {
	const nLeaves = leaves.length;
	const maxNodes = Math.max(2 * nLeaves + 2, 1);
	const tlasU32 = new Uint32Array(maxNodes * 8);
	const tlasF32 = new Float32Array(tlasU32.buffer);
	let nodeCount = 0;
	const roots = [NO_TREE, NO_TREE];
	const lInst = new Uint32Array(nLeaves);
	const lBox = new Float32Array(nLeaves * 8);
	const lVol = new Float64Array(nLeaves);
	const solidIds = [];
	const clearIds = [];
	for (let i = 0; i < nLeaves; i++) {
		const b = leaves[i];
		lInst[i] = b.inst;
		lBox.set(b.lo, i * 8);
		lBox.set(b.hi, i * 8 + 4);
		lVol[i] = Math.max(1e-6, b.hi[0] - b.lo[0]) * Math.max(1e-6, b.hi[1] - b.lo[1]) * Math.max(1e-6, b.hi[2] - b.lo[2]);
		(b.clear ? clearIds : solidIds).push(i);
	}
	const clearMost = instances.reduce((n, inst) => n + (inst.clear ? 1 : 0), 0);
	const solidDepth = stackCapOf(instances.length);
	const clearDepth = clearIds.length <= clearMost ? stackCapOf(clearMost) : solidDepth;
	let maxDepth = solidDepth;
	const leastDepth = (n) => 1 + (n <= 1 ? 0 : Math.ceil(Math.log2(n)));
	const bins = /* @__PURE__ */ new Float64Array(128);
	const bCnt = new Int32Array(BINS);
	const rArea = new Float64Array(BINS);
	const smallAfter = /* @__PURE__ */ new Float64Array(32);
	const run = /* @__PURE__ */ new Float64Array(8);
	const centroidOf = (idx, axis) => lBox[idx * 8 + axis] + lBox[idx * 8 + 4 + axis];
	const binOf = (idx, axis, lo0, scale) => Math.min(15, Math.max(0, Math.floor((centroidOf(idx, axis) - lo0) * scale)));
	const insertionSortRange = (ids, start, end, axis) => {
		for (let i = start + 1; i < end; i++) {
			const v = ids[i];
			const kv = centroidOf(v, axis);
			let j = i - 1;
			while (j >= start) {
				const kj = centroidOf(ids[j], axis);
				if (kj > kv || kj === kv && ids[j] > v) {
					ids[j + 1] = ids[j];
					j--;
				} else break;
			}
			ids[j + 1] = v;
		}
	};
	const split = (at, ids, start, end, level) => {
		const w = at * 8;
		empty(tlasF32, w);
		for (let p = start; p < end; p++) grow(tlasF32, w, lBox, ids[p] * 8);
		const n = end - start;
		if (n === 1) {
			const inst = lInst[ids[start]];
			tlasU32[w + 3] = inst;
			tlasU32[w + 7] = NO_TREE;
			return [inst, lVol[ids[start]]];
		}
		const fits = (k) => k > 0 && k < n && level + 1 + leastDepth(Math.max(k, n - k)) <= maxDepth;
		let bestAxis = 0;
		let splitK = n >>> 1;
		if (n <= 32) {
			let bestCost = 1e400;
			for (let axis = 0; axis < 3; axis++) {
				insertionSortRange(ids, start, end, axis);
				empty(run, 0);
				for (let k = n - 1; k >= 1; k--) {
					grow(run, 0, lBox, ids[start + k] * 8);
					smallAfter[k] = areaOf(run, 0) * (n - k);
				}
				empty(run, 0);
				for (let k = 1; k < n; k++) {
					grow(run, 0, lBox, ids[start + k - 1] * 8);
					if (!fits(k)) continue;
					const cost = areaOf(run, 0) * k + smallAfter[k];
					if (cost < bestCost) {
						bestCost = cost;
						bestAxis = axis;
						splitK = k;
					}
				}
			}
			if (bestAxis !== 2) insertionSortRange(ids, start, end, bestAxis);
		} else {
			const cLo = [
				1e400,
				1e400,
				1e400
			];
			const cHi = [
				-1e400,
				-1e400,
				-1e400
			];
			for (let p = start; p < end; p++) for (let axis = 0; axis < 3; axis++) {
				const c = centroidOf(ids[p], axis);
				if (c < cLo[axis]) cLo[axis] = c;
				if (c > cHi[axis]) cHi[axis] = c;
			}
			let bestCost = 1e400;
			let bestBinCut = 0;
			let bestOff = n;
			for (let axis = 0; axis < 3; axis++) {
				const span = cHi[axis] - cLo[axis];
				if (!(span > 0 && Number.isFinite(span))) continue;
				const scale = BINS / span;
				for (let b = 0; b < BINS; b++) {
					empty(bins, b * 8);
					bCnt[b] = 0;
				}
				for (let p = start; p < end; p++) {
					const bin = binOf(ids[p], axis, cLo[axis], scale);
					grow(bins, bin * 8, lBox, ids[p] * 8);
					bCnt[bin]++;
				}
				empty(run, 0);
				let rc = 0;
				for (let k = 15; k >= 1; k--) {
					if (bCnt[k] > 0) {
						grow(run, 0, bins, k * 8);
						rc += bCnt[k];
					}
					rArea[k] = rc > 0 ? areaOf(run, 0) * rc : 0;
				}
				empty(run, 0);
				let lc = 0;
				for (let k = 1; k < BINS; k++) {
					if (bCnt[k - 1] > 0) {
						grow(run, 0, bins, (k - 1) * 8);
						lc += bCnt[k - 1];
					}
					if (!fits(lc)) continue;
					const cost = areaOf(run, 0) * lc + rArea[k];
					const off = Math.abs(lc - (n - lc));
					if (cost < bestCost || cost === bestCost && off < bestOff) {
						bestCost = cost;
						bestAxis = axis;
						bestBinCut = k;
						bestOff = off;
					}
				}
			}
			if (bestCost < 1e400) {
				const scale = BINS / (cHi[bestAxis] - cLo[bestAxis]);
				let l = start;
				let r = end;
				while (l < r) {
					const idx = ids[l];
					if (binOf(idx, bestAxis, cLo[bestAxis], scale) < bestBinCut) l++;
					else {
						r--;
						ids[l] = ids[r];
						ids[r] = idx;
					}
				}
				splitK = l - start;
			} else {
				const ex = tlasF32[w + 4] - tlasF32[w], ey = tlasF32[w + 5] - tlasF32[w + 1], ez = tlasF32[w + 6] - tlasF32[w + 2];
				bestAxis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
				splitK = n >>> 1;
				ids.subarray(start, end).sort((a, b) => centroidOf(a, bestAxis) - centroidOf(b, bestAxis) || a - b);
			}
		}
		const first = nodeCount;
		nodeCount += 2;
		const [repL, volL] = split(first, ids, start, start + splitK, level + 1);
		const [repR, volR] = split(first + 1, ids, start + splitK, end, level + 1);
		const rep = volL >= volR ? repL : repR;
		tlasU32[w + 3] = first;
		tlasU32[w + 7] = (bestAxis & 3 | rep << 2 >>> 0) >>> 0;
		return [rep, volL >= volR ? volL : volR];
	};
	const groups = [solidIds, clearIds];
	for (let g = 0; g < 2; g++) {
		if (groups[g].length > 262144) throw new Error(`Scene has ${groups[g].length} ${g === 0 ? "solid" : "clear"} instances, exceeding TLAS capacity (${MOST_PLACED} at depth ${TLAS_DEPTH$1})`);
		if (groups[g].length > 0) {
			maxDepth = g === 0 ? solidDepth : clearDepth;
			const ids = Uint32Array.from(groups[g]);
			roots[g] = nodeCount;
			nodeCount += 1;
			split(roots[g], ids, 0, ids.length, 0);
		}
	}
	if (nodeCount === 0) nodeCount = 1;
	const tlasWordLen = nodeCount * 8;
	const extraLooks = [];
	const instLookOverride = /* @__PURE__ */ new Map();
	for (const [idx, ov] of overrides) {
		const ghostFallback = !allowClear && Boolean(ov.ghost);
		if (!ghostFallback && ov.color === void 0 && ov.highlight === void 0 && ov.dim === void 0 && ov.clear === void 0) continue;
		const inst = instances[idx];
		if (!inst) continue;
		instLookOverride.set(idx, m.looks.length + extraLooks.length);
		extraLooks.push(overrideLook(m.looks[inst.look] ?? [
			.5,
			.5,
			.5,
			0,
			.5,
			0,
			0,
			0
		], ov, ghostFallback));
	}
	const irecAt = tlasWordLen;
	const looksAt = irecAt + instances.length * 4;
	const totalLooks = m.looks.length + extraLooks.length;
	const words = new Uint32Array(Math.max(looksAt + totalLooks * 8, 8));
	words.set(tlasU32.subarray(0, tlasWordLen), 0);
	for (let i = 0; i < instances.length; i++) {
		const inst = instances[i];
		const ov = overrides.get(i);
		const o = irecAt + i * 4;
		words[o + 0] = (clearOf(inst, ov, allowClear) ? 1 : 0) | (allowClear && ov?.ghost ? 2 : 0);
		words[o + 1] = instLookOverride.get(i) ?? inst.look;
		words[o + 2] = NO_TREE;
		words[o + 3] = 0;
	}
	const floats = new Float32Array(words.buffer);
	m.looks.forEach((look, i) => floats.set(look, looksAt + i * 8));
	extraLooks.forEach((look, i) => floats.set(look, looksAt + (m.looks.length + i) * 8));
	const leafNodeOfInst = new Int32Array(instances.length).fill(-1);
	let baseInternalSa = 0;
	for (let n = 0; n < nodeCount; n++) {
		const w = n * 8;
		if (words[w + 7] === 0xffffffff) {
			const inst = words[w + 3];
			if (inst < leafNodeOfInst.length) leafNodeOfInst[inst] = n;
		} else baseInternalSa += areaOf(floats, w);
	}
	return {
		words,
		floats,
		roots,
		irecAt,
		looksAt,
		nodeCount,
		leafNodeOfInst,
		baseInternalSa
	};
}
// ../viewport/web/src/bundle.ts
/** `b` without its geometry, for once the GPU has it (a wired printer's is 308 MB): its motion's tables copied out of the buffer they are in. */
function withoutGeometry(b) {
	const own = (a) => a && a.byteLength < a.buffer.byteLength ? a.slice() : a;
	return {
		manifest: b.manifest,
		buffer: /* @__PURE__ */ new ArrayBuffer(0),
		binOffset: 0,
		motionXf: own(b.motionXf),
		motionGroupXf: own(b.motionGroupXf),
		motionMemberRel: own(b.motionMemberRel),
		motionMoments: own(b.motionMoments),
		strands: b.strands.map(own)
	};
}
function magicOf(buffer) {
	const b = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
	return String.fromCharCode(...b);
}
/** Each magic's versions: plain, and gzipped (bundle.rs `framed`). */
var VERSIONS = {
	INKB: {
		plain: 2,
		gzipped: 3
	},
	INKD: {
		plain: 1,
		gzipped: 2
	}
};
/** A header's lengths, and where its payload begins. */
function lengths(buffer) {
	const view = new DataView(buffer);
	const jsonLen = view.getUint32(8, true);
	return {
		jsonLen,
		binLen: view.getUint32(12, true),
		binOffset: 16 + Math.ceil(jsonLen / 16) * 16
	};
}
/** `[magic | version | json_len | bin_len | json, padded to 16 | bin]` (bundle.rs `framed`). */
function header(buffer, magic, gzipped) {
	const got = magicOf(buffer);
	if (got !== magic || buffer.byteLength < 16) throw new Error(`Invalid scene bundle magic: ${got} (expected ${magic})`);
	const version = new DataView(buffer).getUint32(4, true);
	const { plain, gzipped: packed } = VERSIONS[magic];
	if (version === packed && gzipped === false) throw new Error(`${magic} version ${version} is gzipped: read it with parseBundleAsync, parseDeltaAsync or parseBundleOrDeltaAsync`);
	if (version !== plain && version !== packed) throw new Error(`Unsupported ${magic} version: ${version} (expected ${plain} or ${packed})`);
	const { jsonLen, binLen, binOffset } = lengths(buffer);
	if (binOffset + binLen > buffer.byteLength) throw new Error(`Truncated scene bundle (${buffer.byteLength} < ${binOffset + binLen})`);
	return {
		gzipped: version === packed,
		jsonLen,
		binLen,
		binOffset
	};
}
/** A plain bundle's or delta's manifest and payload. */
function framed(buffer, magic) {
	const { jsonLen, binOffset, binLen } = header(buffer, magic, false);
	return {
		manifest: JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 16, jsonLen))),
		payload: {
			buffer,
			binOffset,
			binLen
		}
	};
}
/** A bundle's or delta's manifest, plain or gzipped, and its payload: still inflating once the manifest is read. */
async function framedAsync(buffer, magic) {
	const { gzipped, jsonLen, binLen, binOffset } = header(buffer, magic, null);
	if (!gzipped) {
		const { manifest, payload } = framed(buffer, magic);
		return {
			manifest,
			payload: Promise.resolve(payload)
		};
	}
	const manifest = JSON.parse(new TextDecoder().decode(await gunzip(new Uint8Array(buffer, 16, jsonLen))));
	const payload = gunzip(new Uint8Array(buffer, binOffset, binLen)).then((bytes) => ({
		buffer: bytes.buffer,
		binOffset: 0,
		binLen: bytes.byteLength
	}));
	payload.catch(() => {});
	return {
		manifest,
		payload
	};
}
/** The most one byte of deflate inflates to (RFC 1951: a 258-byte match per 2 bits, about 1032). */
var DEFLATE_MOST = 1032;
/**
* The most a small gzip inflates to, 256 MiB: past it a hostile file of a few hundred KB would take what a tab can hold.
* One of a real model's size may be more (`gunzipMost`): a wired printer's 182 MB hold 334 (2026-12).
*/
var GUNZIP_MOST = 256 << 20;
/** The most a gzip of `n` bytes inflates to: `GUNZIP_MOST`, or 8 times itself where that is more, up to 1 GiB. */
function gunzipMost(n) {
	return Math.min(Math.max(GUNZIP_MOST, 8 * n), 1 << 30);
}
/**
* `bytes` inflated (RFC 1952 gzip, one member), by the platform's `DecompressionStream`, into
* a buffer of the size the gzip's trailer gives; refused, its stream cancelled, as soon as it
* inflates past `gunzipMost`.
*/
async function gunzip(bytes) {
	const n = bytes.length;
	const said = n >= 18 ? (bytes[n - 4] | bytes[n - 3] << 8 | bytes[n - 2] << 16 | bytes[n - 1] << 24) >>> 0 : 0;
	const most = gunzipMost(n);
	const size = Math.min(said, n * DEFLATE_MOST, most);
	const ds = new DecompressionStream("gzip");
	const writer = ds.writable.getWriter();
	writer.write(bytes).then(() => writer.close()).catch(() => {});
	const reader = ds.readable.getReader();
	let out = new Uint8Array(size);
	let at = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (at + value.length > most) {
			reader.cancel().catch(() => {});
			throw new Error(`gzip inflates past ${most >> 20} MiB: refused`);
		}
		if (at + value.length > out.length) {
			const grown = new Uint8Array(Math.min(Math.max(out.length * 2, at + value.length), most));
			grown.set(out.subarray(0, at));
			out = grown;
		}
		out.set(value, at);
		at += value.length;
	}
	return at === out.length ? out : out.slice(0, at);
}
/** Offsets in a frame are relative to its binary payload, never its header or trailing bytes. */
function wordRange(offset, bytes, limit) {
	if (!Number.isSafeInteger(offset) || offset < 0 || offset % 4 !== 0 || !Number.isSafeInteger(bytes) || bytes < 0 || bytes % 4 !== 0 || offset + bytes > limit) throw new Error(`Invalid word range: ${bytes} bytes at ${offset} in ${limit} bytes`);
}
/**
* The cross-references a scene's manifest makes (bundle.rs `scene_manifest` writes them in range):
* an instance's slot in `shown`, a slot's body, a moving part's slot and bodies, an instance that
* moves. A torn or hostile file is refused here rather than failing as it is drawn.
*/
function checkScene(m) {
	const index = (what, i, n) => {
		if (!Number.isInteger(i) || i < 0 || i >= n) throw new Error(`Invalid scene: ${what} ${String(i)} of ${n}`);
	};
	const slots = m.shown.length;
	for (const b of m.shown) index("shown body", b, m.bodies.length);
	for (const inst of m.instances) {
		index("instance slot", inst.body, slots);
		if (inst.xf.length !== 12) throw new Error(`Invalid scene: ${inst.xf.length} words in a placement, not 12`);
	}
	for (const mp of m.moving_parts) {
		index("moving part slot", mp.body, slots);
		for (const b of mp.bodies) index("moving part body", b, m.bodies.length);
	}
	if (m.motion) {
		if (m.motion.times.length === 0) throw new Error("Invalid scene: motion without times");
		for (const i of m.motion.moving_instances) index("moving instance", i, m.instances.length);
		for (const g of m.motion.rigid_groups ?? []) for (const i of g) index("rigid group member", i, m.instances.length);
	}
	if (m.belts) checkBelts(m, m.belts, index);
}
/** The same of the belts' pieces: every number that places one, and what it is placed from. */
function checkBelts(m, { frames, belts }, index) {
	const numbers = (what, v, ...lengths) => {
		if (!Array.isArray(v) || !lengths.includes(v.length) || !v.every(Number.isFinite)) throw new Error(`Invalid scene: a belt's ${what}`);
	};
	const lists = (what, ...v) => {
		if (!v.every(Array.isArray)) throw new Error(`Invalid scene: ${what} that are no list`);
	};
	lists("belts' frames", frames, belts);
	const groups = m.motion?.rigid_groups?.length ?? 0;
	for (const f of frames) {
		numbers("frame", f.xf, 12);
		if (f.group != null) index("belt frame's group", f.group, groups);
	}
	const told = /* @__PURE__ */ new Set();
	let drawn = m.instances.length;
	for (const { stands_for, path, strand, members } of belts) {
		index("belt", stands_for, m.instances.length);
		if (told.has(stands_for)) throw new Error(`Invalid scene: belt ${stands_for} twice`);
		told.add(stands_for);
		lists("a belt's pieces", members);
		drawn += members.length;
		if (drawn > 262144) throw new Error(`Invalid scene: ${drawn} instances, more than the ${MOST_PLACED} it can draw`);
		for (const b of members) index("belt piece's slot", b[0], m.shown.length);
		if (strand) {
			lists("a strand's moments", strand.times);
			numbers("strand", [
				strand.radius,
				strand.offset,
				...strand.times
			], strand.times.length + 2);
			if (!(strand.radius > 0) || strand.times.some((t, k) => k > 0 && t <= strand.times[k - 1])) throw new Error("Invalid scene: a strand");
			continue;
		}
		if (path === void 0) {
			for (const b of members) numbers("piece", b, 13);
			continue;
		}
		lists("a belt's path", path?.segs);
		const n = path.segs.length;
		if (!m.motion || n === 0) throw new Error("Invalid scene: a belt that rides no path");
		index("belt's first frame", path.first, frames.length);
		index("belt's last frame", path.first + n + (path.closed ? 0 : 1), frames.length);
		for (const s of path.segs) {
			numbers("path", s, 0, 3);
			if (s.length > 0 && !(s[1] > 0 && Math.abs(s[2]) === 1)) throw new Error("Invalid scene: a belt's wrap");
		}
		numbers("stretch", path.stretch, n);
		if (!path.stretch.every((s) => s > 0)) throw new Error("Invalid scene: a belt's stretch");
		for (const b of members) {
			numbers("piece", b, 2, 3, 5);
			if (b.length < 5) continue;
			index("belt piece's stretch of path", b[1], n);
			index("belt piece's place in it", b[2], b[3]);
		}
	}
}
function checkGeometry(manifest, binLen) {
	wordRange(manifest.geo_offset, manifest.geo_bytes, binLen);
	wordRange(manifest.moment_at * 4, manifest.moment_words * 4, manifest.geo_bytes);
}
function bundleOf(manifest, payload) {
	const { buffer, binOffset } = payload;
	checkGeometry(manifest, payload.binLen);
	checkScene(manifest);
	return {
		manifest,
		buffer,
		binOffset,
		...motionOf(manifest, payload)
	};
}
/** A plain bundle (`INKB` version 2); a gzipped one: `parseBundleAsync`. */
function parseBundle(buffer) {
	const { manifest, payload } = framed(buffer, "INKB");
	return bundleOf(manifest, payload);
}
/** A bundle, plain or gzipped, its manifest read and its payload still inflating. */
async function readBundleAsync(buffer) {
	const { manifest, payload } = await framedAsync(buffer, "INKB");
	const bundle = payload.then((p) => bundleOf(manifest, p));
	bundle.catch(() => {});
	return {
		manifest,
		bundle
	};
}
/**
* What `body` sends: a plain bundle once its manifest is here, its payload still on its way; anything else (a delta, a
* gzipped bundle) whole. An engine on this machine sends a printer's 194 MB in a sixth of a second, in which its
* passes are planned and most of it is handed to the GPU.
*/
async function receiveBundle(body, heard) {
	const reader = body.getReader();
	const stop = () => void reader.cancel().catch(() => {});
	try {
		let got = 0;
		const first = [];
		const more = async (end) => {
			while (got < end) {
				const { done, value } = await reader.read();
				if (done) break;
				heard?.();
				first.push(value);
				got += value.length;
			}
			return await new Blob(first).arrayBuffer();
		};
		const head = await more(16);
		if (got < 16 || magicOf(head) !== "INKB" || new DataView(head).getUint32(4, true) !== VERSIONS.INKB.plain) return await more(1e400);
		const { jsonLen, binLen, binOffset } = lengths(head);
		const size = binOffset + binLen;
		const all = new Uint8Array(size);
		all.set(new Uint8Array(head, 0, Math.min(got, size)));
		const read = async () => {
			const { done, value } = await reader.read();
			if (done) throw new Error(`Truncated scene bundle (${got} < ${size})`);
			heard?.();
			all.set(value.subarray(0, size - got), got);
			got += value.length;
		};
		let next = Promise.resolve();
		const sent = (async () => {
			while (got < size) await (next = read());
		})().finally(stop);
		sent.catch(() => {});
		const upTo = async (end) => {
			while (got < size && !(got >= end)) await next;
		};
		await upTo(16 + jsonLen);
		const manifest = JSON.parse(new TextDecoder().decode(new Uint8Array(all.buffer, 16, jsonLen)));
		const payload = {
			buffer: all.buffer,
			binOffset,
			binLen
		};
		const bundle = sent.then(() => bundleOf(manifest, payload));
		bundle.catch(() => {});
		return {
			manifest,
			bundle,
			arriving: {
				...payload,
				upTo
			}
		};
	} catch (why) {
		stop();
		throw why;
	}
}
/** A bundle, plain or gzipped. */
async function parseBundleAsync(buffer) {
	return (await readBundleAsync(buffer)).bundle;
}
/** A plain delta (`INKD` version 1); a gzipped one: `parseDeltaAsync`. */
function parseDelta(buffer) {
	const { manifest, payload } = framed(buffer, "INKD");
	return deltaOf(manifest, payload);
}
/** A delta, plain or gzipped. */
async function parseDeltaAsync(buffer) {
	const { manifest, payload } = await framedAsync(buffer, "INKD");
	return deltaOf(manifest, await payload);
}
function deltaOf(manifest, payload) {
	const { buffer, binOffset, binLen } = payload;
	wordRange(manifest.patch_geo_offset, manifest.patch_geo_bytes, binLen);
	const at = binOffset + manifest.patch_geo_offset;
	if (!Number.isSafeInteger(manifest.base_geo_words) || manifest.base_geo_words < 0 || manifest.base_geo_words * 4 + manifest.patch_geo_bytes !== manifest.geo_bytes) throw new Error(`A delta's patch at word ${manifest.base_geo_words} does not end its scene's ${manifest.geo_bytes} bytes`);
	checkScene(manifest);
	return {
		manifest,
		patch: new Uint8Array(buffer, at, manifest.patch_geo_bytes),
		...motionOf(manifest, payload)
	};
}
/** A plain bundle or delta, by its magic. */
function parseBundleOrDelta(buffer) {
	return magicOf(buffer) === "INKD" ? {
		kind: "delta",
		delta: parseDelta(buffer)
	} : {
		kind: "full",
		bundle: parseBundle(buffer)
	};
}
/** A bundle (its payload maybe still inflating: `readBundleAsync`) or a delta, plain or gzipped. */
async function readBundleOrDeltaAsync(buffer) {
	return magicOf(buffer) === "INKD" ? {
		kind: "delta",
		delta: await parseDeltaAsync(buffer)
	} : {
		kind: "full",
		bundle: await readBundleAsync(buffer)
	};
}
/** A bundle or a delta, plain or gzipped, by its magic. */
async function parseBundleOrDeltaAsync(buffer) {
	const read = await readBundleOrDeltaAsync(buffer);
	return read.kind === "full" ? {
		kind: "full",
		bundle: await read.bundle.bundle
	} : read;
}
function motionOf(manifest, { buffer, binOffset, binLen }) {
	const row = (offset, words) => {
		wordRange(offset, words * 4, binLen);
		return [
			buffer,
			binOffset + offset,
			words
		];
	};
	let motionXf = null;
	let motionGroupXf = null;
	let motionMemberRel = null;
	let motionMoments = null;
	if (manifest.motion && !manifest.motion_kept) {
		const m = manifest.motion;
		const nTimes = m.times.length;
		const nMoving = m.moving_instances.length;
		if (m.rigid_groups && m.rigid_groups.length > 0 && m.group_xf_offset !== void 0 && m.member_rel_offset !== void 0) {
			motionGroupXf = new Float32Array(...row(m.group_xf_offset, nTimes * m.rigid_groups.length * 12));
			const totalMembers = m.rigid_groups.reduce((s, g) => s + g.length, 0);
			motionMemberRel = new Float32Array(...row(m.member_rel_offset, totalMembers * 12));
		} else if (nMoving > 0) motionXf = new Float32Array(...row(m.xf_offset, nTimes * nMoving * 12));
		if (m.moment_words > 0) motionMoments = new Uint32Array(...row(m.moments_offset, nTimes * m.moment_words));
	}
	const strands = (manifest.belts?.belts ?? []).map(({ strand, members }) => strand ? new Float32Array(...row(strand.offset, Math.max(strand.times.length, 1) * (members.length + 1) * 3)).slice() : null);
	return {
		motionXf,
		motionGroupXf,
		motionMemberRel,
		motionMoments,
		strands
	};
}
/** Opt into the local engine's plain frames and, for deltas, reuse of motion tables.
* Leave remote, signed and static asset URLs alone. Explicit query options win. */
function engineBundleUrl(source, base = globalThis.location?.href) {
	const url = new URL(source, base ?? "http://localhost/");
	if (url.pathname !== "/bundle" || ![
		"localhost",
		"127.0.0.1",
		"[::1]"
	].includes(url.hostname)) return source;
	if (!url.searchParams.has("plain")) url.searchParams.set("plain", "1");
	if (url.searchParams.has("base") && !url.searchParams.has("keep_motion")) url.searchParams.set("keep_motion", "1");
	return url.href;
}
// ../viewport/web/src/nav/pose.ts
var STEEPEST = 89.5;
var TURN_DEG_PER_PX = .3;
var LENS_SCALE = Math.tan(15 * Math.PI / 180);
function poseAxes(p) {
	const y = p.yaw * Math.PI / 180;
	const pt = p.pitch * Math.PI / 180;
	const cp = Math.cos(pt);
	const f = [
		-cp * Math.cos(y),
		-cp * Math.sin(y),
		-Math.sin(pt)
	];
	const n = Math.hypot(f[0], f[1]);
	const r = [
		f[1] / n,
		-f[0] / n,
		0
	];
	return [
		r,
		[
			r[1] * f[2],
			-r[0] * f[2],
			r[0] * f[1] - r[1] * f[0]
		],
		f
	];
}
function fitPose(lo, hi, aspect, yaw = -55, pitch = 30, insets) {
	const center = [
		.5 * (lo[0] + hi[0]),
		.5 * (lo[1] + hi[1]),
		.5 * (lo[2] + hi[2])
	];
	const radius = Math.max(.5 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), 1);
	const clampInset = (v) => Math.max(0, Math.min(.45, v ?? 0));
	const top = clampInset(insets?.top);
	const bottom = clampInset(insets?.bottom);
	const left = clampInset(insets?.left);
	const right = clampInset(insets?.right);
	const hx = Math.max(1 - left - right, .25);
	const hy = Math.max(1 - top - bottom, .25);
	const cx = left - right;
	const cy = bottom - top;
	const scaleX = LENS_SCALE * Math.max(aspect, .2);
	const fill = .88;
	const pose = {
		eye: [
			0,
			0,
			0
		],
		yaw,
		pitch
	};
	const [r, u, f] = poseAxes(pose);
	let dist = radius / Math.max(LENS_SCALE * Math.min(hx, hy), 1e-4) * .25;
	for (let corner = 0; corner < 8; corner++) {
		const dx = (corner & 1 ? hi[0] : lo[0]) - center[0];
		const dy = (corner & 2 ? hi[1] : lo[1]) - center[1];
		const dz = (corner & 4 ? hi[2] : lo[2]) - center[2];
		const rx = dx * r[0] + dy * r[1] + dz * r[2];
		const uy = dx * u[0] + dy * u[1] + dz * u[2];
		const fz = dx * f[0] + dy * f[1] + dz * f[2];
		const dX = Math.abs(rx - cx * fz * scaleX) / (scaleX * hx * fill) - fz;
		const dY = Math.abs(uy - cy * fz * LENS_SCALE) / (LENS_SCALE * hy * fill) - fz;
		const minFront = -fz + radius * .1;
		if (dX > dist) dist = dX;
		if (dY > dist) dist = dY;
		if (minFront > dist) dist = minFront;
	}
	pose.eye = [
		center[0] - f[0] * dist - r[0] * (cx * dist * scaleX) - u[0] * (cy * dist * LENS_SCALE),
		center[1] - f[1] * dist - r[1] * (cx * dist * scaleX) - u[1] * (cy * dist * LENS_SCALE),
		center[2] - f[2] * dist - r[2] * (cx * dist * scaleX) - u[2] * (cy * dist * LENS_SCALE)
	];
	return {
		pose,
		center,
		radius
	};
}
function turnedPose(p, pivot, dyaw, dpitch) {
	const [r, u, f] = poseAxes(p);
	const vx = pivot[0] - p.eye[0];
	const vy = pivot[1] - p.eye[1];
	const vz = pivot[2] - p.eye[2];
	const cr = vx * r[0] + vy * r[1] + vz * r[2];
	const cu = vx * u[0] + vy * u[1] + vz * u[2];
	const cf = vx * f[0] + vy * f[1] + vz * f[2];
	const next = {
		eye: [
			0,
			0,
			0
		],
		yaw: ((p.yaw + dyaw + 180) % 360 + 360) % 360 - 180,
		pitch: Math.max(-89.5, Math.min(STEEPEST, p.pitch + dpitch))
	};
	const [nr, nu, nf] = poseAxes(next);
	next.eye = [
		pivot[0] - (nr[0] * cr + nu[0] * cu + nf[0] * cf),
		pivot[1] - (nr[1] * cr + nu[1] * cu + nf[1] * cf),
		pivot[2] - (nr[2] * cr + nu[2] * cu + nf[2] * cf)
	];
	return next;
}
function orbitPose(p, pivot, dx, dy) {
	return turnedPose(p, pivot, -dx * TURN_DEG_PER_PX, dy * TURN_DEG_PER_PX);
}
function panPose(p, depth, h, dx, dy) {
	const [r, u] = poseAxes(p);
	const perPx = 2 * LENS_SCALE * depth / Math.max(h, 1);
	return {
		...p,
		eye: [
			p.eye[0] + (-dx * r[0] + dy * u[0]) * perPx,
			p.eye[1] + (-dx * r[1] + dy * u[1]) * perPx,
			p.eye[2] + (-dx * r[2] + dy * u[2]) * perPx
		]
	};
}
/**
* How much of a zoom by `k` about `point` is allowed: in, no nearer it than `NEAR`; out, no further
* than `far` from `middle` (nav.rs `Pose::zoomed`). An eye already past a bound is left there, never pulled back.
*/
function zoomWithin(eye, point, k, middle, far) {
	const v = eye.map((e, i) => e - point[i]);
	const m = point.map((q, i) => q - middle[i]);
	const a = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
	if (!(k > 0 && k < 1e400 && a > 0 && a < 1e400)) return 1;
	if (k < 1) return Math.max(k, Math.min(2 / Math.sqrt(a), 1));
	const b = v[0] * m[0] + v[1] * m[1] + v[2] * m[2];
	const c = m[0] * m[0] + m[1] * m[1] + m[2] * m[2] - far * far;
	const disc = b * b - a * c;
	return Math.min(k, Math.max(disc > 0 ? (Math.sqrt(disc) - b) / a : 1, 1));
}
/**
* The eye and its target both scaled by `k` about `point`, which keeps its place in the picture,
* in perspective and in parallel, as the target does its own.
*/
function zoomAbout(p, center, point, k, middle, far) {
	const s = zoomWithin(p.eye, point, k, middle, far);
	if (s === 1) return {
		pose: p,
		center
	};
	const scaled = (q) => [
		point[0] + (q[0] - point[0]) * s,
		point[1] + (q[1] - point[1]) * s,
		point[2] + (q[2] - point[2]) * s
	];
	return {
		pose: {
			...p,
			eye: scaled(p.eye)
		},
		center: scaled(center)
	};
}
/** How far ahead of the eye `point` is, along the view. */
function depthOf(p, point) {
	const f = poseAxes(p)[2];
	return (point[0] - p.eye[0]) * f[0] + (point[1] - p.eye[1]) * f[1] + (point[2] - p.eye[2]) * f[2];
}
/** The point `depth` ahead of the eye shown at `u`, `v` of the picture (0..1 from its top left). */
function pointAtDepth(p, u, v, aspect, depth, orthoDistance = 0) {
	if (orthoDistance) return pixelHit(p, u, v, 1, 1, aspect, depth, orthoDistance);
	const d = pixelRay(p, u, v, 1, 1, aspect);
	const f = poseAxes(p)[2];
	return pixelHit(p, u, v, 1, 1, aspect, depth / (d[0] * f[0] + d[1] * f[1] + d[2] * f[2]), 0);
}
function towardPose(from, to, s) {
	if (s <= 0) return from;
	if (s >= 1) return to;
	const mix = (u, v) => [
		u[0] + (v[0] - u[0]) * s,
		u[1] + (v[1] - u[1]) * s,
		u[2] + (v[2] - u[2]) * s
	];
	const turn = ((to.yaw - from.yaw + 180) % 360 + 360) % 360 - 180;
	const tilt = to.pitch - from.pitch;
	const a = turnedPose(from, from.center, turn * s, tilt * s);
	const b = turnedPose(to, to.center, turn * (s - 1), tilt * (s - 1));
	return {
		eye: mix(a.eye, b.eye),
		yaw: a.yaw,
		pitch: a.pitch,
		center: mix(from.center, to.center),
		radius: from.radius + (to.radius - from.radius) * s
	};
}
function viewPoseAt(p, pivot, yaw, pitch) {
	const d = Math.hypot(pivot[0] - p.eye[0], pivot[1] - p.eye[1], pivot[2] - p.eye[2]);
	const next = {
		eye: [
			0,
			0,
			0
		],
		yaw,
		pitch: Math.max(-90, Math.min(90, pitch))
	};
	const [, , f] = poseAxes(next);
	next.eye = [
		pivot[0] - f[0] * d,
		pivot[1] - f[1] * d,
		pivot[2] - f[2] * d
	];
	return next;
}
function pixelRay(p, x, y, w, h, aspect = w / h) {
	const [r, u, f] = poseAxes(p);
	const px = (2 * x / w - 1) * aspect * LENS_SCALE;
	const py = (1 - 2 * y / h) * LENS_SCALE;
	const dx = f[0] + r[0] * px + u[0] * py;
	const dy = f[1] + r[1] * px + u[1] * py;
	const dz = f[2] + r[2] * px + u[2] * py;
	const len = Math.hypot(dx, dy, dz);
	return [
		dx / len,
		dy / len,
		dz / len
	];
}
/** Reconstruct the point at a G-buffer depth, including the sample jitter in x/y. */
function pixelHit(p, x, y, w, h, aspect, t, orthoDistance) {
	if (!orthoDistance) {
		const d = pixelRay(p, x, y, w, h, aspect);
		return [
			p.eye[0] + d[0] * t,
			p.eye[1] + d[1] * t,
			p.eye[2] + d[2] * t
		];
	}
	const [r, u, f] = poseAxes(p);
	const px = (2 * x / w - 1) * aspect * LENS_SCALE * orthoDistance;
	const py = (1 - 2 * y / h) * LENS_SCALE * orthoDistance;
	return p.eye.map((v, i) => v + r[i] * px + u[i] * py + f[i] * t);
}
function getLensScale() {
	return LENS_SCALE;
}
// ../viewport/web/src/nav/xf.ts
/** 3x4 row-major inverse in f64, written into `out[outOff..+12]`. */
function invertXfInto(x, off, out, outOff) {
	const m00 = x[off + 0], m01 = x[off + 1], m02 = x[off + 2], m03 = x[off + 3];
	const m10 = x[off + 4], m11 = x[off + 5], m12 = x[off + 6], m13 = x[off + 7];
	const m20 = x[off + 8], m21 = x[off + 9], m22 = x[off + 10], m23 = x[off + 11];
	const det = m00 * (m11 * m22 - m12 * m21) - m01 * (m10 * m22 - m12 * m20) + m02 * (m10 * m21 - m11 * m20);
	const inv0 = (m11 * m22 - m12 * m21) / det;
	const inv1 = (m02 * m21 - m01 * m22) / det;
	const inv2 = (m01 * m12 - m02 * m11) / det;
	const inv4 = (m12 * m20 - m10 * m22) / det;
	const inv5 = (m00 * m22 - m02 * m20) / det;
	const inv6 = (m02 * m10 - m00 * m12) / det;
	const inv8 = (m10 * m21 - m11 * m20) / det;
	const inv9 = (m01 * m20 - m00 * m21) / det;
	const inv10 = (m00 * m11 - m01 * m10) / det;
	out[outOff + 0] = inv0;
	out[outOff + 1] = inv1;
	out[outOff + 2] = inv2;
	out[outOff + 3] = -(inv0 * m03 + inv1 * m13 + inv2 * m23);
	out[outOff + 4] = inv4;
	out[outOff + 5] = inv5;
	out[outOff + 6] = inv6;
	out[outOff + 7] = -(inv4 * m03 + inv5 * m13 + inv6 * m23);
	out[outOff + 8] = inv8;
	out[outOff + 9] = inv9;
	out[outOff + 10] = inv10;
	out[outOff + 11] = -(inv8 * m03 + inv9 * m13 + inv10 * m23);
}
/**
* `out = d * b` for row-major 3x4 rigid (or affine) transforms, in f64: `R = R_d R_b`,
* `t = R_d t_b + t_d`. Reads `d[dOff..+12]`, `b[bOff..+12]`; `out` may alias neither.
*/
function composeXfInto(d, dOff, b, bOff, out, outOff) {
	const d0 = d[dOff], d1 = d[dOff + 1], d2 = d[dOff + 2], d3 = d[dOff + 3];
	const d4 = d[dOff + 4], d5 = d[dOff + 5], d6 = d[dOff + 6], d7 = d[dOff + 7];
	const d8 = d[dOff + 8], d9 = d[dOff + 9], d10 = d[dOff + 10], d11 = d[dOff + 11];
	const b0 = b[bOff], b1 = b[bOff + 1], b2 = b[bOff + 2], b3 = b[bOff + 3];
	const b4 = b[bOff + 4], b5 = b[bOff + 5], b6 = b[bOff + 6], b7 = b[bOff + 7];
	const b8 = b[bOff + 8], b9 = b[bOff + 9], b10 = b[bOff + 10], b11 = b[bOff + 11];
	out[outOff + 0] = d0 * b0 + d1 * b4 + d2 * b8;
	out[outOff + 1] = d0 * b1 + d1 * b5 + d2 * b9;
	out[outOff + 2] = d0 * b2 + d1 * b6 + d2 * b10;
	out[outOff + 3] = d0 * b3 + d1 * b7 + d2 * b11 + d3;
	out[outOff + 4] = d4 * b0 + d5 * b4 + d6 * b8;
	out[outOff + 5] = d4 * b1 + d5 * b5 + d6 * b9;
	out[outOff + 6] = d4 * b2 + d5 * b6 + d6 * b10;
	out[outOff + 7] = d4 * b3 + d5 * b7 + d6 * b11 + d7;
	out[outOff + 8] = d8 * b0 + d9 * b4 + d10 * b8;
	out[outOff + 9] = d8 * b1 + d9 * b5 + d10 * b9;
	out[outOff + 10] = d8 * b2 + d9 * b6 + d10 * b10;
	out[outOff + 11] = d8 * b3 + d9 * b7 + d10 * b11 + d11;
}
/** `d * b` as a new 12-float array (f64): see `composeXfInto`. */
function composeXf(d, b) {
	const out = /* @__PURE__ */ new Float64Array(12);
	composeXfInto(d, 0, b, 0, out, 0);
	return out;
}
/**
* Arvo's exact AABB of the local box `[lo, hi]` under the 3x4 transform `x[off..+12]`, padded by
* `pad`: world lo into `out[outOff..+3]`, world hi into `out[outOff+4..+7]` (a tree node's layout).
*/
function affineBoxInto(x, off, lo, hi, pad, out, outOff) {
	for (let r = 0; r < 3; r++) {
		let mn = x[off + r * 4 + 3];
		let mx = mn;
		for (let c = 0; c < 3; c++) {
			const m = x[off + r * 4 + c];
			const a = m * lo[c];
			const b = m * hi[c];
			if (a < b) {
				mn += a;
				mx += b;
			} else {
				mn += b;
				mx += a;
			}
		}
		out[outOff + r] = mn - pad;
		out[outOff + 4 + r] = mx + pad;
	}
}
/** World `[lo, hi]` of the local box `[lo, hi]` under `x[off..+12]` (Arvo, exact), padded by `pad` (1e-3). */
function affineBox(x, off, lo, hi, pad = .001) {
	const o = [
		0,
		0,
		0,
		0,
		0,
		0,
		0,
		0
	];
	affineBoxInto(x, off, lo, hi, pad, o, 0);
	return [[
		o[0],
		o[1],
		o[2]
	], [
		o[4],
		o[5],
		o[6]
	]];
}
/** `rigidMotion`'s word for an instance that does not move rigidly (display.wgsl reads `|w| > 1e30` so). */
var NOT_RIGID = 1e35;
var NOT_RIGID_ROWS = [
	0,
	0,
	0,
	NOT_RIGID,
	0,
	0,
	0,
	NOT_RIGID,
	0,
	0,
	0,
	NOT_RIGID
];
/**
* Per instance, rows `[M | t]` (12 floats) into `out`: a point it shows now relative to `eyeNow`
* carried to where it was relative to `eyeBefore`, `M = R_before R_now^-1`,
* `t = M (eyeNow - t_now) + (t_before - eyeBefore)`, in f64 so far eyes lose nothing (mirrors
* shade.rs `rigid_motion`). An unmoved instance is exactly `[I | eyeNow - eyeBefore]`; one whose
* body changes shape with time (`deforming`), or whose placement cannot be undone, is `NOT_RIGID`.
*/
function rigidMotion(before, now, deforming, eyeBefore, eyeNow, out) {
	const n = Math.floor(Math.min(before.length, now.length, out.length) / 12);
	const e0 = eyeNow[0] - eyeBefore[0], e1 = eyeNow[1] - eyeBefore[1], e2 = eyeNow[2] - eyeBefore[2];
	for (let i = 0; i < n; i++) {
		const o = i * 12;
		if (deforming?.[i]) {
			out.set(NOT_RIGID_ROWS, o);
			continue;
		}
		let same = true;
		for (let k = 0; k < 12 && same; k++) same = before[o + k] === now[o + k];
		if (same) {
			out.set([
				1,
				0,
				0,
				e0,
				0,
				1,
				0,
				e1,
				0,
				0,
				1,
				e2
			], o);
			continue;
		}
		const a = now[o], b = now[o + 1], c = now[o + 2];
		const d = now[o + 4], e = now[o + 5], f = now[o + 6];
		const g = now[o + 8], h = now[o + 9], k = now[o + 10];
		const det = a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g);
		if (!Number.isFinite(det) || Math.abs(det) < 1e-18) {
			out.set(NOT_RIGID_ROWS, o);
			continue;
		}
		const i0 = (e * k - f * h) / det, i1 = (c * h - b * k) / det, i2 = (b * f - c * e) / det;
		const i3 = (f * g - d * k) / det, i4 = (a * k - c * g) / det, i5 = (c * d - a * f) / det;
		const i6 = (d * h - e * g) / det, i7 = (b * g - a * h) / det, i8 = (a * e - b * d) / det;
		const q0 = eyeNow[0] - now[o + 3], q1 = eyeNow[1] - now[o + 7], q2 = eyeNow[2] - now[o + 11];
		for (let r = 0; r < 3; r++) {
			const p0 = before[o + r * 4], p1 = before[o + r * 4 + 1], p2 = before[o + r * 4 + 2];
			const m0 = p0 * i0 + p1 * i3 + p2 * i6;
			const m1 = p0 * i1 + p1 * i4 + p2 * i7;
			const m2 = p0 * i2 + p1 * i5 + p2 * i8;
			out[o + r * 4] = m0;
			out[o + r * 4 + 1] = m1;
			out[o + r * 4 + 2] = m2;
			out[o + r * 4 + 3] = m0 * q0 + m1 * q1 + m2 * q2 + (before[o + r * 4 + 3] - eyeBefore[r]);
		}
	}
}
function blendXf(a, aOff, b, bOff, s, out, outOff) {
	let same = true;
	for (let i = 0; i < 12; i++) if (a[aOff + i] !== b[bOff + i]) {
		same = false;
		break;
	}
	if (same) {
		for (let i = 0; i < 12; i++) out[outOff + i] = a[aOff + i];
		return;
	}
	const ra00 = a[aOff + 0], ra01 = a[aOff + 1], ra02 = a[aOff + 2], ta0 = a[aOff + 3];
	const ra10 = a[aOff + 4], ra11 = a[aOff + 5], ra12 = a[aOff + 6], ta1 = a[aOff + 7];
	const ra20 = a[aOff + 8], ra21 = a[aOff + 9], ra22 = a[aOff + 10], ta2 = a[aOff + 11];
	const rb00 = b[bOff + 0], rb01 = b[bOff + 1], rb02 = b[bOff + 2], tb0 = b[bOff + 3];
	const rb10 = b[bOff + 4], rb11 = b[bOff + 5], rb12 = b[bOff + 6], tb1 = b[bOff + 7];
	const rb20 = b[bOff + 8], rb21 = b[bOff + 9], rb22 = b[bOff + 10], tb2 = b[bOff + 11];
	const detA = ra00 * (ra11 * ra22 - ra12 * ra21) - ra01 * (ra10 * ra22 - ra12 * ra20) + ra02 * (ra10 * ra21 - ra11 * ra20);
	if (Math.abs(detA) < 1e-12) {
		for (let i = 0; i < 12; i++) out[outOff + i] = a[aOff + i] + (b[bOff + i] - a[aOff + i]) * s;
		return;
	}
	const ia00 = (ra11 * ra22 - ra12 * ra21) / detA, ia01 = (ra02 * ra21 - ra01 * ra22) / detA, ia02 = (ra01 * ra12 - ra02 * ra11) / detA;
	const ia10 = (ra12 * ra20 - ra10 * ra22) / detA, ia11 = (ra00 * ra22 - ra02 * ra20) / detA, ia12 = (ra02 * ra10 - ra00 * ra12) / detA;
	const ia20 = (ra10 * ra21 - ra11 * ra20) / detA, ia21 = (ra01 * ra20 - ra00 * ra21) / detA, ia22 = (ra00 * ra11 - ra01 * ra10) / detA;
	const q00 = rb00 * ia00 + rb01 * ia10 + rb02 * ia20, q01 = rb00 * ia01 + rb01 * ia11 + rb02 * ia21, q02 = rb00 * ia02 + rb01 * ia12 + rb02 * ia22;
	const q10 = rb10 * ia00 + rb11 * ia10 + rb12 * ia20, q11 = rb10 * ia01 + rb11 * ia11 + rb12 * ia21, q12 = rb10 * ia02 + rb11 * ia12 + rb12 * ia22;
	const q20 = rb20 * ia00 + rb21 * ia10 + rb22 * ia20, q21 = rb20 * ia01 + rb21 * ia11 + rb22 * ia21, q22 = rb20 * ia02 + rb21 * ia12 + rb22 * ia22;
	const tr = q00 + q11 + q22;
	let qw, qx, qy, qz;
	if (tr >= Math.max(q00, q11, q22)) {
		qw = Math.sqrt(Math.max(0, 1 + tr)) * .5;
		qx = (q21 - q12) / (4 * qw);
		qy = (q02 - q20) / (4 * qw);
		qz = (q10 - q01) / (4 * qw);
	} else if (q00 >= q11 && q00 >= q22) {
		qx = Math.sqrt(Math.max(0, 1 + q00 - q11 - q22)) * .5;
		qy = (q10 + q01) / (4 * qx);
		qz = (q20 + q02) / (4 * qx);
		qw = (q21 - q12) / (4 * qx);
	} else if (q11 >= q22) {
		qy = Math.sqrt(Math.max(0, 1 + q11 - q00 - q22)) * .5;
		qz = (q21 + q12) / (4 * qy);
		qx = (q01 + q10) / (4 * qy);
		qw = (q02 - q20) / (4 * qy);
	} else {
		qz = Math.sqrt(Math.max(0, 1 + q22 - q00 - q11)) * .5;
		qx = (q02 + q20) / (4 * qz);
		qy = (q12 + q21) / (4 * qz);
		qw = (q10 - q01) / (4 * qz);
	}
	const qn = Math.hypot(qw, qx, qy, qz);
	const sign = qw < 0 ? -1 / qn : 1 / qn;
	qw *= sign;
	qx *= sign;
	qy *= sign;
	qz *= sign;
	const half = Math.atan2(Math.hypot(qx, qy, qz), qw);
	const theta = 2 * half;
	const d0 = tb0 - (q00 * ta0 + q01 * ta1 + q02 * ta2);
	const d1 = tb1 - (q10 * ta0 + q11 * ta1 + q12 * ta2);
	const d2 = tb2 - (q20 * ta0 + q21 * ta1 + q22 * ta2);
	if (theta < 1e-9) {
		out[outOff + 0] = ra00;
		out[outOff + 1] = ra01;
		out[outOff + 2] = ra02;
		out[outOff + 3] = ta0 + d0 * s;
		out[outOff + 4] = ra10;
		out[outOff + 5] = ra11;
		out[outOff + 6] = ra12;
		out[outOff + 7] = ta1 + d1 * s;
		out[outOff + 8] = ra20;
		out[outOff + 9] = ra21;
		out[outOff + 10] = ra22;
		out[outOff + 11] = ta2 + d2 * s;
		return;
	}
	const invSin = 1 / Math.sin(half);
	const ax = qx * invSin, ay = qy * invSin, az = qz * invSin;
	const ad = ax * d0 + ay * d1 + az * d2;
	const along0 = ax * ad, along1 = ay * ad, along2 = az * ad;
	const acr0 = d0 - along0, acr1 = d1 - along1, acr2 = d2 - along2;
	const cotHalf = 1 / Math.tan(theta * .5);
	const cx = .5 * (acr0 + (ay * acr2 - az * acr1) * cotHalf);
	const cy = .5 * (acr1 + (az * acr0 - ax * acr2) * cotHalf);
	const cz = .5 * (acr2 + (ax * acr1 - ay * acr0) * cotHalf);
	const ang = s * theta;
	const sa = Math.sin(ang), ca = Math.cos(ang), t = 1 - ca;
	const r00 = ca + ax * ax * t, r01 = ax * ay * t - az * sa, r02 = ax * az * t + ay * sa;
	const r10 = ay * ax * t + az * sa, r11 = ca + ay * ay * t, r12 = ay * az * t - ax * sa;
	const r20 = az * ax * t - ay * sa, r21 = az * ay * t + ax * sa, r22 = ca + az * az * t;
	out[outOff + 0] = r00 * ra00 + r01 * ra10 + r02 * ra20;
	out[outOff + 1] = r00 * ra01 + r01 * ra11 + r02 * ra21;
	out[outOff + 2] = r00 * ra02 + r01 * ra12 + r02 * ra22;
	out[outOff + 4] = r10 * ra00 + r11 * ra10 + r12 * ra20;
	out[outOff + 5] = r10 * ra01 + r11 * ra11 + r12 * ra21;
	out[outOff + 6] = r10 * ra02 + r11 * ra12 + r12 * ra22;
	out[outOff + 8] = r20 * ra00 + r21 * ra10 + r22 * ra20;
	out[outOff + 9] = r20 * ra01 + r21 * ra11 + r22 * ra21;
	out[outOff + 10] = r20 * ra02 + r21 * ra12 + r22 * ra22;
	const px = ta0 - cx, py = ta1 - cy, pz = ta2 - cz;
	out[outOff + 3] = r00 * px + r01 * py + r02 * pz + cx + along0 * s;
	out[outOff + 7] = r10 * px + r11 * py + r12 * pz + cy + along1 * s;
	out[outOff + 11] = r20 * px + r21 * py + r22 * pz + cz + along2 * s;
}
// ../viewport/web/src/nav/moment.ts
function scalar(op, a, b, c) {
	switch (op) {
		case 5: return -a;
		case 6: return Math.abs(a);
		case 7: return Math.sqrt(Math.max(0, a));
		case 8: return a * a;
		case 9: return Math.exp(a);
		case 10: return a < 0 ? 0 : Math.log(a);
		case 11: return Math.sin(a);
		case 12: return Math.cos(a);
		case 13: return Math.tan(a);
		case 14: return Math.floor(a);
		case 15: return a + b;
		case 16: return a - b;
		case 17: return a * b;
		case 18: return b === 0 ? 0 : a / b;
		case 19: return Math.min(a, b);
		case 20: return Math.max(a, b);
		case 21: return Math.atan2(a + 0, b + 0);
		case 22:
			if (a === 1) return 1;
			return a < 0 && !Number.isInteger(b) ? 0 : Math.pow(a + 0, b);
		case 23: return a > 0 && b > 0 ? Math.hypot(a, b) : Math.max(a, b);
		case 24: return a < 0 ? b : c;
		default: throw new Error(`Unknown moment opcode ${op}`);
	}
}
var big = Math.fround(1e18);
var past = 34028234663852886e22;
function compileMoment({ steps, outputs }) {
	const v = new Float64Array(steps.length);
	return (t) => {
		for (let i = 0; i < steps.length; i++) {
			const [op, a, b, c] = steps[i];
			const x = op === 0 ? a : op === 4 ? t : scalar(op, v[a], v[b], v[c]);
			v[i] = Number.isNaN(x) ? 0 : x;
		}
		const words = new Float32Array(outputs.length);
		for (let i = 0; i < outputs.length; i++) {
			const x = v[outputs[i]];
			words[i] = x < -0xde0b6b000000000 ? -34028234663852886e22 : x > big ? past : x;
		}
		return new Uint32Array(words.buffer);
	};
}
// ../viewport/web/src/nav/strands.ts
/** strands.rs `ROD`: the still rod's length along x, and its radius, mm. */
var ROD = 16;
var Strand = class {
	at;
	rods;
	meta;
	given;
	/** Its centre line now, a place more than it has rods. */
	line;
	chords;
	/** `at`: its rods are the drawn instances from there on. `given`: its centre line at each of its moments. */
	constructor(at, rods, meta, given) {
		this.at = at;
		this.rods = rods;
		this.meta = meta;
		this.given = given;
		this.line = new Float64Array((rods + 1) * 3);
		this.chords = new Float64Array(rods * 3);
	}
	/** The centre line at moment `t`, between the two it is given at. */
	settle(t) {
		const { times } = this.meta;
		const n = this.line.length;
		let k = 0;
		for (let end = times.length - 1; k < end;) {
			const mid = k + end + 1 >> 1;
			if (times[mid] <= t) k = mid;
			else end = mid - 1;
		}
		const next = Math.min(k + 1, Math.max(times.length - 1, 0));
		const s = next > k ? Math.min(1, Math.max(0, (t - times[k]) / (times[next] - times[k]))) : 0;
		for (let i = 0; i < n; i++) this.line[i] = this.given[k * n + i] * (1 - s) + this.given[next * n + i] * s;
	}
	/** Taken along by what was done by hand to the parts its ends are on (3x4, none: nothing): each place with both, by how
	* near either end it is. So it keeps its shape where both were moved as one. */
	carry(by) {
		const p = this.line;
		const step = (o) => o + 3 < p.length ? Math.hypot(p[o + 3] - p[o], p[o + 4] - p[o + 1], p[o + 5] - p[o + 2]) : 0;
		let whole = 0;
		for (let o = 0; o < p.length; o += 3) whole += step(o);
		for (let o = 0, far = 0; o < p.length; o += 3) {
			const at = [
				p[o],
				p[o + 1],
				p[o + 2]
			];
			const f = whole > 0 ? far / whole : 0;
			far += step(o);
			for (let k = 0; k < 3; k++) {
				const [a, b] = by.map((m) => m ? m[4 * k] * at[0] + m[4 * k + 1] * at[1] + m[4 * k + 2] * at[2] + m[4 * k + 3] : at[k]);
				p[o + k] = a * (1 - f) + b * f;
			}
		}
	}
	/** Each rod at moment `t` into `out` (12 words an instance), and by how much it turns from end to end into `turns`. */
	place(t, out, turns, by = [null, null]) {
		this.settle(t);
		if (by[0] || by[1]) this.carry(by);
		const { line: p, chords: c, rods } = this;
		const { radius } = this.meta;
		for (let i = 0; i < rods; i++) {
			const o = i * 3;
			const dx = p[o + 3] - p[o], dy = p[o + 4] - p[o + 1], dz = p[o + 5] - p[o + 2];
			const l = Math.hypot(dx, dy, dz);
			if (l > 1e-9) c.set([
				dx / l,
				dy / l,
				dz / l
			], o);
			else if (i > 0) c.copyWithin(o, o - 3, o);
			else c.set([
				1,
				0,
				0
			], o);
		}
		const dot = (a, b) => c[a] * c[b] + c[a + 1] * c[b + 1] + c[a + 2] * c[b + 2];
		const past = (a, b) => {
			const d = Math.min(1, Math.max(-.5, dot(a, b)));
			return radius * Math.sqrt((1 - d) / (1 + d));
		};
		const way = (i) => {
			const a = Math.max(i - 1, 0) * 3, b = Math.min(i, rods - 1) * 3;
			const x = c[a] + c[b], y = c[a + 1] + c[b + 1], z = c[a + 2] + c[b + 2];
			const l = Math.hypot(x, y, z);
			return l > 1e-9 ? [
				x / l,
				y / l,
				z / l
			] : [
				c[b],
				c[b + 1],
				c[b + 2]
			];
		};
		for (let i = 0; i < rods; i++) {
			const o = i * 3;
			const x0 = c[o], x1 = c[o + 1], x2 = c[o + 2];
			const long = Math.max(Math.hypot(p[o + 3] - p[o], p[o + 4] - p[o + 1], p[o + 5] - p[o + 2]), 1e-6);
			const before = i > 0 ? past(o - 3, o) : 0;
			const after = i + 1 < rods ? past(o, o + 3) : 0;
			const whole = long + before + after;
			const from = way(i), to = way(i + 1);
			let u0 = from[0] - to[0], u1 = from[1] - to[1], u2 = from[2] - to[2];
			const along = u0 * x0 + u1 * x1 + u2 * x2;
			u0 -= along * x0;
			u1 -= along * x1;
			u2 -= along * x2;
			let l = Math.hypot(u0, u1, u2);
			const turn = Math.min(l * whole / long, 1);
			if (l <= 1e-9) {
				const least = Math.abs(x0) <= Math.abs(x1) && Math.abs(x0) <= Math.abs(x2) ? 0 : Math.abs(x1) <= Math.abs(x2) ? 1 : 2;
				const e0 = least === 0 ? 1 : 0, e1 = least === 1 ? 1 : 0, e2 = least === 2 ? 1 : 0;
				u0 = x1 * e2 - x2 * e1;
				u1 = x2 * e0 - x0 * e2;
				u2 = x0 * e1 - x1 * e0;
				l = Math.hypot(u0, u1, u2);
			}
			const y0 = u0 / l, y1 = u1 / l, y2 = u2 / l;
			const z0 = x1 * y2 - x2 * y1, z1 = x2 * y0 - x0 * y2, z2 = x0 * y1 - x1 * y0;
			const sx = whole / ROD, sr = radius / ROD, shift = .5 * (after - before);
			const w = (this.at + i) * 12;
			out[w] = x0 * sx;
			out[w + 1] = y0 * sr;
			out[w + 2] = z0 * sr;
			out[w + 3] = .5 * (p[o] + p[o + 3]) + x0 * shift;
			out[w + 4] = x1 * sx;
			out[w + 5] = y1 * sr;
			out[w + 6] = z1 * sr;
			out[w + 7] = .5 * (p[o + 1] + p[o + 4]) + x1 * shift;
			out[w + 8] = x2 * sx;
			out[w + 9] = y2 * sr;
			out[w + 10] = z2 * sr;
			out[w + 11] = .5 * (p[o + 2] + p[o + 5]) + x2 * shift;
			turns[this.at + i] = turn;
		}
	}
	/** The parts its two ends are on, by path. */
	get on() {
		return this.meta.on ?? null;
	}
	/** Whether it moves along the timeline. */
	get moves() {
		return this.meta.times.length > 1;
	}
};
// ../viewport/web/src/nav/belts.ts
var TAU = 2 * Math.PI;
/** `x` in `[0, whole)`. */
var wrapped = (x, whole) => whole > 0 ? (x % whole + whole) % whole : 0;
/** `f`'s frame at `at` about its own z by `th`, then moved (`x`, `y`) in the turned axes, into `out[o..+12]`. */
function turned(f, at, th, x, y, out, o) {
	const s = Math.sin(th), c = Math.cos(th);
	for (let r = 0; r < 12; r += 4) {
		const ax = f[at + r], ay = f[at + r + 1];
		const bx = ax * c + ay * s, by = ay * c - ax * s;
		out[o + r] = bx;
		out[o + r + 1] = by;
		out[o + r + 2] = f[at + r + 2];
		out[o + r + 3] = f[at + r + 3] + bx * x + by * y;
	}
}
/** Every instance of a scene: those its manifest lists, a belt once, then the pieces drawn in place of each. */
function withPieces(m) {
	const all = m.instances.slice();
	for (const { stands_for, path, strand, members } of m.belts?.belts ?? []) {
		const whole = m.instances[stands_for];
		for (const [body, ...where] of members) all.push({
			path: whole.path,
			body,
			look: whole.look,
			clear: whole.clear,
			xf: path || strand ? whole.xf : where
		});
	}
	return all;
}
/** The pieces of a scene's belts, placed. */
var Belts = class {
	/** `withPieces`. */
	instances;
	listed;
	/** The listed instance each piece is part of. */
	of = [];
	pieces = /* @__PURE__ */ new Map();
	belts;
	strands = [];
	/** By how much each piece of a strand turns from end to end (shader.wgsl `bent`); none where there is no strand. */
	turns;
	/** The paths' frames now, 12 words each; and each as given, and the rigid group it rides (-1: none). */
	frames;
	given;
	/** `lines`: each belt's centre lines, of one that is a strand. */
	constructor(m, lines = []) {
		this.listed = m.instances.length;
		this.instances = withPieces(m);
		this.belts = (m.belts?.belts ?? []).map((b, k) => {
			const belt = this.belt(b);
			const line = lines[k];
			if (b.strand && line) this.strands.push(new Strand(belt.at, b.members.length, b.strand, line));
			return belt;
		});
		this.turns = this.strands.length > 0 ? new Float32Array(this.instances.length) : null;
		this.given = (m.belts?.frames ?? []).map((f) => ({
			xf: f.xf,
			group: f.group ?? -1
		}));
		this.frames = new Float64Array(this.given.length * 12);
		this.given.forEach((f, i) => this.frames.set(f.xf, i * 12));
	}
	belt(b) {
		const at = this.listed + this.of.length;
		for (const _ of b.members) this.of.push(b.stands_for);
		this.pieces.set(b.stands_for, b.members.map((_, k) => at + k));
		const n = b.path?.segs.length ?? 0;
		const path = b.path && {
			first: b.path.first,
			n,
			closed: b.path.closed,
			segs: b.path.segs.map(([r = 0, rho = 0, way = 0]) => ({
				r,
				rho,
				way
			})),
			stretch: b.path.stretch,
			sizes: new Float64Array(n),
			before: new Float64Array(n + 1)
		};
		return {
			at,
			where: b.members.map(([, ...where]) => where),
			path: path ?? null
		};
	}
	/** The instance listed for drawn instance `i`: its own, or its belt's. */
	partOf(i) {
		return i < this.listed ? i : this.of[i - this.listed];
	}
	/** What listed instance `i` is drawn as: its pieces, or itself. */
	drawnAs(i) {
		return this.pieces.get(i) ?? [i];
	}
	/** Whether instance `i` is only listed, for the pieces drawn in its place. */
	isStandIn(i) {
		return this.pieces.has(i);
	}
	/** The pieces that ride a path, or move as a strand does. */
	*riders() {
		for (const b of this.belts) if (b.path) for (let k = 0; k < b.where.length; k++) yield b.at + k;
		for (const s of this.strands) if (s.moves) for (let k = 0; k < s.rods; k++) yield s.at + k;
	}
	/** The strands at moment `t`, into `out`; whether there are any. `by`: what was done by hand to the parts one is on. */
	hang(t, out, by) {
		if (this.turns) for (const s of this.strands) s.place(t, out, this.turns, by?.(s));
		return this.turns !== null;
	}
	/** Each rider's placement into `out` (12 words an instance), the rigid groups' leaders at `leads` (12 words each). */
	place(leads, out) {
		this.given.forEach((f, i) => {
			if (f.group >= 0) composeXfInto(leads, f.group * 12, f.xf, 0, this.frames, i * 12);
		});
		for (const b of this.belts) if (b.path) this.placeBelt(b, b.path, out);
	}
	placeBelt(b, p, out) {
		const f = this.frames;
		const { n, segs, stretch, sizes, before } = p;
		const shift = f[(p.first + n + (p.closed ? 0 : 1)) * 12 + 3];
		for (let k = 0; k < n; k++) {
			const o = (p.first + k) * 12;
			const next = k + 1 < n || !p.closed ? k + 1 : 0;
			const q = (p.first + next) * 12;
			const r = next < n ? segs[next].r : 0;
			let x = 0, y = 0;
			for (let a = 0; a < 12; a += 4) {
				const to = f[q + a + 3] + f[q + a] * r - f[o + a + 3];
				x += to * f[o + a];
				y += to * f[o + a + 1];
			}
			const { rho, way } = segs[k];
			let size = x;
			if (way !== 0) {
				size = wrapped(way * Math.atan2(y, x), TAU);
				if (size > TAU - 1e-4) size = 0;
			}
			sizes[k] = size;
			before[k + 1] = before[k] + (way !== 0 ? size * rho : size) / stretch[k];
		}
		const whole = before[n];
		for (let i = 0; i < b.where.length; i++) {
			const where = b.where[i];
			const to = (b.at + i) * 12;
			if (where.length === 4) {
				const [seg, k, of, size] = where;
				const step = of > 1 ? k * (sizes[seg] - size) / (of - 1) : 0;
				const { way } = segs[seg];
				turned(f, (p.first + seg) * 12, way * step, way === 0 ? step : 0, 0, out, to);
				continue;
			}
			const u = p.closed ? wrapped(where[0] + shift, whole) : where[0] + shift;
			let k = 0;
			for (let end = n - 1; k < end;) {
				const mid = k + end >> 1;
				if (before[mid + 1] <= u) k = mid + 1;
				else end = mid;
			}
			const s = (u - before[k]) * stretch[k];
			const { r, rho, way } = segs[k];
			const at = (p.first + k) * 12;
			if (way === 0) turned(f, at, 0, s, 0, out, to);
			else {
				const sag = where.length > 1 ? r * (1 - Math.cos(where[1] * stretch[k] / rho)) : 0;
				turned(f, at, way * (s / rho + Math.PI / 2), 0, way * (sag - r), out, to);
			}
		}
	}
};
/** A copy of `ov` whose `transform` (12 singles) and `offset` are its own. */
function cloneOverride(ov) {
	const out = { ...ov };
	if (ov.transform) out.transform = Float32Array.from(Array.prototype.slice.call(ov.transform, 0, 12));
	if (ov.offset) out.offset = [
		ov.offset[0],
		ov.offset[1],
		ov.offset[2]
	];
	return out;
}
function finiteXf(t) {
	if (!t || t.length < 12) return false;
	for (let k = 0; k < 12; k++) if (!Number.isFinite(t[k])) return false;
	return true;
}
function sameNums(a, b) {
	if (a === b) return true;
	if (!a || !b || a.length !== b.length) return false;
	for (let k = 0; k < a.length; k++) if (a[k] !== b[k] && !(Number.isNaN(a[k]) && Number.isNaN(b[k]))) return false;
	return true;
}
/**
* The most asked each moment which cells hold any of a part (`SceneState.live`): words (5.6 MB of `fmem`, which holds the walks'
* pixels and boxes too: under Metal's 128 MiB a binding 1920x1200 is still one band), so the cells of a part fit how they are noted
* (`LIVE_PLACE`); and parts. (A thin string in a grid of a million cells, a cable wrist's, costs more to ask than it saves.)
*/
var LIVE_MOST_WORDS = 14e5;
var LIVE_MOST_PARTS = 4096;
/** The blocks of 4^`k` cells a side over a window's grid (lit/formula_walk.wgsl `live_grid`). */
var blocksOf$1 = ({ n }, k) => Math.ceil(n[0] / 4 ** k) * Math.ceil(n[1] / 4 ** k) * Math.ceil(n[2] / 4 ** k);
var layersOf = (b) => blocksOf$1(b, 0) + blocksOf$1(b, 1) + blocksOf$1(b, 2) + blocksOf$1(b, 3);
var SceneState = class {
	bundle;
	/** Un-offset transforms (bundle initial poses + time-evaluated motion). */
	baseXf;
	/** Effective transforms (`transform * baseXf + offset` per part override). */
	xf;
	shown;
	instWords;
	instFloats;
	toBody;
	overrides = /* @__PURE__ */ new Map();
	/** True when the active sheets pipeline supports formulas (or the model has no formulas). */
	allowClearOverrides = true;
	movingInsts;
	placedAt = null;
	lastTables = null;
	momentAt;
	/** The rigid groups' leaders now, 12 words each. */
	leads;
	belts;
	/**
	* The parts in windows whose cells are asked at each moment which hold any of them (lit/formula_live.wgsl): each its slot
	* among the bodies, an instance of it, its formula and the place of its first cell, of all their cells' and blocks'
	* (`places`). `cells`: the cells alone; `room`: the words all of it takes.
	*/
	live;
	liveAt = /* @__PURE__ */ new Map();
	/** Every instance drawn: those the manifest lists, then the pieces of its belts (`Belts`). Indices here are of these. */
	instances;
	constructor(bundle) {
		this.bundle = bundle;
		const m = bundle.manifest;
		this.momentAt = m.motion?.moment_program ? compileMoment(m.motion.moment_program) : null;
		this.belts = new Belts(m, bundle.strands);
		this.instances = this.belts.instances;
		const nInst = this.instances.length;
		this.baseXf = new Float32Array(nInst * 12);
		this.xf = new Float32Array(nInst * 12);
		for (let i = 0; i < nInst; i++) this.baseXf.set(this.instances[i].xf, i * 12);
		const groupXf = bundle.motionGroupXf;
		this.leads = groupXf ? groupXf.slice(0, (m.motion?.rigid_groups?.length ?? 0) * 12) : /* @__PURE__ */ new Float32Array(0);
		this.belts.place(this.leads, this.baseXf);
		this.belts.hang(m.time_span?.[0] ?? 0, this.baseXf);
		this.xf.set(this.baseXf);
		this.shown = Uint32Array.from(m.shown);
		this.instWords = new Uint32Array(nInst * 44);
		this.instFloats = new Float32Array(this.instWords.buffer);
		this.toBody = new Float64Array(nInst * 12);
		this.live = this.liveParts();
		for (const p of this.live.parts) this.liveAt.set(p.body, p.at);
		const dyn = /* @__PURE__ */ new Set();
		if (m.motion) {
			if (m.motion.rigid_groups && m.motion.rigid_groups.length > 0) for (const g of m.motion.rigid_groups) for (const idx of g) dyn.add(idx);
			else for (const idx of m.motion.moving_instances) dyn.add(idx);
		}
		for (const idx of this.belts.riders()) dyn.add(idx);
		const dynBodies = /* @__PURE__ */ new Set();
		for (const mp of m.moving_parts) if (mp.bodies.length > 1) dynBodies.add(mp.body);
		if (dynBodies.size > 0) {
			for (let i = 0; i < nInst; i++) if (dynBodies.has(this.instances[i].body)) dyn.add(i);
		}
		for (const i of dyn) if (this.belts.isStandIn(i)) dyn.delete(i);
		this.movingInsts = Uint32Array.from(dyn);
		for (const i of dyn) this.instFloats[i * 44 + 39] = 1;
		this.rebuildInstances();
	}
	/**
	* Replace every override (each cloned, so a caller reusing its arrays cannot change what is
	* stored): what changed, so a placement-only change can skip rebuilding the tables. Of listed
	* instances: a belt's is its every piece's.
	*/
	setOverrides(entries) {
		const prev = new Map(this.overrides);
		this.overrides.clear();
		const nInst = this.bundle.manifest.instances.length;
		for (const [idx, ov] of entries) if (Number.isInteger(idx) && idx >= 0 && idx < nInst) {
			const own = cloneOverride(ov);
			for (const i of this.belts.drawnAs(idx)) this.overrides.set(i, own);
		}
		return this.diffOverrides(prev);
	}
	/** The listed instance drawn instance `i` is of: a belt's, for a tooth. */
	partOf(i) {
		return this.belts.partOf(i);
	}
	/** What listed instance `i` is drawn as: itself, or a belt's pieces. */
	drawnAs(i) {
		return this.belts.drawnAs(i);
	}
	clearOverrides() {
		const prev = new Map(this.overrides);
		this.overrides.clear();
		return this.diffOverrides(prev);
	}
	/** What an override's `transform` does to the part at `path`, a port or frame of one, or to all of an assembly there. */
	movedByHand(path) {
		let i = this.listedAt.get(path);
		if (i === void 0) {
			const listed = this.bundle.manifest.instances;
			i = -1;
			for (let of = path; i < 0 && of.includes("/"); of = of.slice(0, of.lastIndexOf("/"))) {
				i = listed.findIndex((p) => p.path === of);
				if (i < 0) i = listed.findIndex((p) => p.path.startsWith(`${of}/`));
			}
			this.listedAt.set(path, i);
		}
		const by = i < 0 ? void 0 : this.overrides.get(this.belts.drawnAs(i)[0])?.transform;
		return finiteXf(by) ? by : null;
	}
	/** Each path asked of, and its listed instance, -1 where there is none. */
	listedAt = /* @__PURE__ */ new Map();
	/** (One moved by hand itself, with all it is on, goes as any part does.) */
	taken = (s) => this.placedCount === 0 || !s.on || finiteXf(this.overrides.get(s.at)?.transform) ? void 0 : [this.movedByHand(s.on[0]), this.movedByHand(s.on[1])];
	/** The wires whose ends' parts were moved by hand apart from each other, by path: carried along with them, a guess. */
	carriedWires() {
		return this.belts.strands.filter((s) => {
			const by = this.taken(s);
			return by && !sameNums(by[0] ?? void 0, by[1] ?? void 0);
		}).map((s) => this.instances[s.at].path);
	}
	/** The strands placed anew where what they are on was moved by hand: their drawn instances. */
	carryStrands() {
		if (!this.belts.hang(this.placedAt ?? this.bundle.manifest.time_span?.[0] ?? 0, this.baseXf, this.taken)) return [];
		return this.belts.strands.flatMap((s) => Array.from({ length: s.rods }, (_, k) => s.at + k));
	}
	/** True when an active override moves its part (`transform` or `offset`). */
	hasTransformOverrides() {
		return this.placedCount > 0;
	}
	/** True when an active override changes how its part looks or whether it is drawn (anything but `transform`/`offset`). */
	hasAppearanceOverrides() {
		return this.appearanceCount > 0;
	}
	shellContext = false;
	placedCount = 0;
	appearanceCount = 0;
	diffOverrides(prev) {
		this.placedCount = 0;
		this.appearanceCount = 0;
		this.shellContext = false;
		for (const ov of this.overrides.values()) {
			if (ov.ghost && ov.shellContext) this.shellContext = true;
			if (ov.transform || ov.offset) this.placedCount++;
			for (const k in ov) if (k !== "transform" && k !== "offset" && ov[k] !== void 0) {
				this.appearanceCount++;
				break;
			}
		}
		let structural = this.lastTables === null;
		const dirty = [];
		const check = (idx) => {
			const a = prev.get(idx);
			const b = this.overrides.get(idx);
			if (!structural && (a?.hidden !== b?.hidden || a?.ghost !== b?.ghost || a?.shellContext !== b?.shellContext || a?.clear !== b?.clear || a?.dim !== b?.dim || !sameNums(a?.color, b?.color) || !sameNums(a?.highlight, b?.highlight))) structural = true;
			if (!sameNums(a?.transform, b?.transform) || !sameNums(a?.offset, b?.offset)) dirty.push(idx);
		};
		for (const idx of prev.keys()) check(idx);
		for (const idx of this.overrides.keys()) if (!prev.has(idx)) check(idx);
		if (dirty.length > 0) dirty.push(...this.carryStrands());
		return {
			structural,
			dirtyTransformInsts: dirty
		};
	}
	deformingCache;
	formulaInstsCache = null;
	sweptBoundsCache = null;
	/**
	* True when `eye` is inside or immediately adjacent to any deforming / formula-marched body's
	* world AABB (e.g. flying into or inside a timing belt). Runs in O(K) over formula instances
	* directly against the live refit TLAS leaf AABBs (~1 us).
	*/
	eyeNearFormulaBody(eye) {
		const lt = this.lastTables;
		if (!lt) return false;
		if (this.formulaInstsCache === null) {
			const def = this.deformingInstances();
			const list = [];
			if (def) {
				for (let i = 0; i < def.length; i++) if (def[i]) list.push(i);
			} else if (this.bundle.manifest.has_moving) {
				const moving = /* @__PURE__ */ new Set();
				for (const mp of this.bundle.manifest.moving_parts) moving.add(mp.body);
				const insts = this.instances;
				for (let i = 0; i < insts.length; i++) if (moving.has(insts[i].body)) list.push(i);
			}
			this.formulaInstsCache = Int32Array.from(list);
		}
		const insts = this.formulaInstsCache;
		if (insts.length === 0) return false;
		const tf = lt.floats;
		const leafNode = lt.leafNodeOfInst;
		const ex = eye[0], ey = eye[1], ez = eye[2];
		for (let k = 0; k < insts.length; k++) {
			const node = leafNode[insts[k]];
			if (node === void 0 || node < 0) continue;
			const o = node * 8;
			const lx = tf[o], ly = tf[o + 1], lz = tf[o + 2];
			const hx = tf[o + 4], hy = tf[o + 5], hz = tf[o + 6];
			const pad = .25 * Math.max(hx - lx, hy - ly, hz - lz);
			if (ex >= lx - pad && ex <= hx + pad && ey >= ly - pad && ey <= hy + pad && ez >= lz - pad && ez <= hz + pad) return true;
		}
		return false;
	}
	/** Playback can advance body windows even without a motion table. */
	get motionSpan() {
		const m = this.bundle.manifest;
		const span = m.time_span;
		return span && span[1] > span[0] && (m.motion || m.moving_parts.some((mp) => mp.bodies.length > 1)) ? span : null;
	}
	/**
	* World-space manifest bounds expanded by nine playback samples.
	* Cached per scene and restores the state's transforms cleanly after sampling.
	*/
	sweptBounds() {
		if (this.sweptBoundsCache) return this.sweptBoundsCache;
		const m = this.bundle.manifest;
		const lo = [
			m.lo[0],
			m.lo[1],
			m.lo[2]
		];
		const hi = [
			m.hi[0],
			m.hi[1],
			m.hi[2]
		];
		if (this.motionSpan) this.growBySweep(this.baseXf, lo, hi);
		this.sweptBoundsCache = [lo, hi];
		return this.sweptBoundsCache;
	}
	/** The two scene tree roots already bound the visible solid and transparent parts at this pose. */
	visibleBounds() {
		const tables = this.lastTables;
		if (!tables) return null;
		const lo = [
			1e400,
			1e400,
			1e400
		];
		const hi = [
			-1e400,
			-1e400,
			-1e400
		];
		for (const root of tables.roots) {
			if (root === 0xffffffff) continue;
			for (let axis = 0; axis < 3; axis++) {
				lo[axis] = Math.min(lo[axis], tables.floats[root * 8 + axis]);
				hi[axis] = Math.max(hi[axis], tables.floats[root * 8 + 4 + axis]);
			}
		}
		return Number.isFinite(lo[0]) ? [lo, hi] : null;
	}
	/** `sweptBounds`, and wherever the overrides (an explosion, a posed joint) draw a part past them. */
	drawnBounds() {
		const [lo, hi] = this.sweptBounds().map((v) => [...v]);
		if (this.hasTransformOverrides()) {
			if (this.motionSpan) this.growBySweep(this.xf, lo, hi);
			else this.growByInstances(this.xf, lo, hi);
		}
		return [lo, hi];
	}
	growByInstances(xf, lo, hi) {
		const m = this.bundle.manifest;
		for (let i = 0; i < this.instances.length; i++) if (!this.belts.isStandIn(i)) growByCorners(xf, i * 12, m.bodies[this.shown[this.instances[i].body]], lo, hi);
	}
	/** `growByInstances` at nine moments of the playback, the state's transforms put back after. */
	growBySweep(xf, lo, hi) {
		const [t0, t1] = this.motionSpan;
		const savedBaseXf = this.baseXf.slice();
		const savedShown = this.shown.slice();
		const savedTime = this.placedAt;
		const samples = 9;
		for (let s = 0; s < samples; s++) {
			this.setTime(t0 + (t1 - t0) * s / 8);
			this.growByInstances(xf, lo, hi);
		}
		this.baseXf.set(savedBaseXf);
		this.shown.set(savedShown);
		this.placedAt = savedTime;
		this.rebuildInstances();
	}
	/**
	* Per instance, 1 where its body's shape changes with time (`deforming_bodies`, the windows of
	* `moving_parts`); null where the bundle cannot say (an older one with moment words), so no
	* instance's history is carried rigidly across moments.
	*/
	deformingInstances() {
		if (this.deformingCache !== void 0) return this.deformingCache;
		const m = this.bundle.manifest;
		if (!m.deforming_bodies && (m.motion?.moment_words ?? m.moment_words ?? 0) > 0) {
			this.deformingCache = null;
			return null;
		}
		const bodies = new Set(m.deforming_bodies ?? []);
		for (const mp of m.moving_parts) if (mp.bodies.length > 1) bodies.add(mp.body);
		this.deformingCache = Uint8Array.from(this.instances, (inst) => bodies.has(inst.body) ? 1 : 0);
		return this.deformingCache;
	}
	liveParts() {
		const m = this.bundle.manifest;
		const parts = [];
		let places = 0;
		let cells = 0;
		let room = 0;
		for (const mp of m.compiled_ranges ? m.moving_parts : []) {
			const inst = this.instances.findIndex((x, i) => x.body === mp.body && !this.belts.isStandIn(i));
			if (mp.ranged == null || inst < 0 || parts.length === LIVE_MOST_PARTS) continue;
			const windows = mp.bodies.map((b) => m.bodies[b]);
			const most = (of) => Math.max(...windows.map(of));
			const its = most((b) => blocksOf$1(b, 0));
			const words = 2 * most(layersOf) + its + most((b) => blocksOf$1(b, 1));
			if (room + words > LIVE_MOST_WORDS) continue;
			parts.push({
				body: mp.body,
				inst,
				formula: mp.ranged,
				at: places
			});
			places += most(layersOf);
			cells += its;
			room += words;
		}
		return {
			parts,
			places,
			cells,
			room
		};
	}
	/** `live`'s parts in the windows shown now (`LivePart`), and the blocks of 64 a side they are asked from. */
	liveNow() {
		const words = new Uint32Array(this.live.parts.length * 4);
		let tops = 0;
		this.live.parts.forEach((p, k) => {
			words.set([
				p.inst,
				p.formula,
				p.at,
				tops
			], k * 4);
			tops += blocksOf$1(this.bundle.manifest.bodies[this.shown[p.body]], 3);
		});
		return {
			words,
			tops
		};
	}
	/** Set time t (seconds); returns moment words to upload to prg[moment_at..], or null. */
	setTime(t) {
		const m = this.bundle.manifest;
		if (!m.time_span || t === this.placedAt) return {
			moments: null,
			moved: false
		};
		this.placedAt = t;
		const [t0, t1] = m.time_span;
		const tc = Math.max(t0, Math.min(t1, t));
		let moved = false;
		for (const mp of m.moving_parts) {
			const nb = mp.bodies.length;
			if (nb <= 1) continue;
			const wIdx = Math.min(nb - 1, Math.max(0, Math.floor((tc - t0) / Math.max(t1 - t0, 1e-12) * nb)));
			const b = mp.bodies[wIdx];
			if (this.shown[mp.body] !== b) {
				this.shown[mp.body] = b;
				moved = true;
			}
		}
		let moments = null;
		if (m.motion) {
			const times = m.motion.times;
			const nT = times.length;
			let k = 0;
			while (k + 1 < nT && times[k + 1] <= tc) k++;
			const s = k + 1 < nT && tc > times[k] ? (tc - times[k]) / (times[k + 1] - times[k]) : 0;
			const groups = m.motion.rigid_groups;
			const groupXf = this.bundle.motionGroupXf;
			const memberRel = this.bundle.motionMemberRel;
			if (groups && groups.length > 0 && groupXf && memberRel) {
				const k1 = Math.min(k + 1, nT - 1);
				const stride = groups.length * 12;
				const leads = this.leads;
				let memIdx = 0;
				for (let g = 0; g < groups.length; g++) {
					blendXf(groupXf, k * stride + g * 12, groupXf, k1 * stride + g * 12, s, leads, g * 12);
					const members = groups[g];
					for (let j = 0; j < members.length; j++) composeXfInto(leads, g * 12, memberRel, memIdx++ * 12, this.baseXf, members[j] * 12);
				}
				this.belts.place(leads, this.baseXf);
				moved = true;
			} else {
				const moving = m.motion.moving_instances;
				const xfs = this.bundle.motionXf;
				if (xfs && moving.length > 0) {
					const stride = moving.length * 12;
					const k1 = Math.min(k + 1, nT - 1);
					for (let j = 0; j < moving.length; j++) {
						const inst = moving[j];
						blendXf(xfs, k * stride + j * 12, xfs, k1 * stride + j * 12, s, this.baseXf, inst * 12);
					}
					moved = true;
				}
			}
			const mm = this.bundle.motionMoments;
			const mw = m.motion.moment_words;
			if (this.momentAt) moments = this.momentAt(tc);
			else if (mm && mw > 0) {
				moments = new Uint32Array(mw);
				const k1 = Math.min(k + 1, nT - 1);
				if (s === 0 || k === k1) moments.set(mm.subarray(k * mw, (k + 1) * mw));
				else {
					const f32 = new Float32Array(mm.buffer, mm.byteOffset, mm.length);
					const outF = new Float32Array(moments.buffer);
					for (let w = 0; w < mw; w++) {
						const a = f32[k * mw + w];
						const b = f32[k1 * mw + w];
						outF[w] = a + (b - a) * s;
					}
				}
			}
		}
		moved = this.belts.hang(tc, this.baseXf, this.taken) || moved;
		if (moved) this.updateMovingInstances();
		return {
			moments,
			moved
		};
	}
	/** Fast incremental update for only moving/window-swapped instances (zero allocations, skips static parts). */
	updateMovingInstances() {
		const dyn = this.movingInsts;
		for (let idx = 0; idx < dyn.length; idx++) this.applyInstanceTransform(dyn[idx]);
	}
	/** Re-place only `indices` (their overrides' `transform`/`offset` changed): `xf`, `toBody` and their `Inst` words. */
	updateDirtyInstances(indices) {
		const n = this.instances.length;
		for (let k = 0; k < indices.length; k++) {
			const i = indices[k];
			if (i >= 0 && i < n) this.applyInstanceTransform(i);
		}
	}
	/**
	* Instance `i`'s effective placement `xf = transform * baseXf (+ offset)` (composed in f64), its
	* inverse `toBody` (f64), and its `Inst` words: the inverse over the unit split hi/lo, then the
	* shown body's tree, anchor, corner and unit. (shader.wgsl turns normals by `m0..m2` transposed,
	* exact for any invertible placement once `toBody = inv(xf)`.)
	*/
	applyInstanceTransform(i) {
		const m = this.bundle.manifest;
		const f = this.instFloats;
		const u = this.instWords;
		const inst = this.instances[i];
		const ov = this.overrides.get(i);
		const xOff = i * 12;
		const xf = this.xf;
		if (ov && finiteXf(ov.transform)) composeXfInto(ov.transform, 0, this.baseXf, xOff, xf, xOff);
		else for (let k = 0; k < 12; k++) xf[xOff + k] = this.baseXf[xOff + k];
		if (ov?.offset) {
			xf[xOff + 3] += ov.offset[0];
			xf[xOff + 7] += ov.offset[1];
			xf[xOff + 11] += ov.offset[2];
		}
		const b = m.bodies[this.shown[inst.body]];
		invertXfInto(xf, xOff, this.toBody, xOff);
		const base = i * 44;
		for (let r = 0; r < 3; r++) {
			const invU = 1 / b.unit[r];
			for (let c = 0; c < 3; c++) {
				const v = this.toBody[xOff + r * 4 + c] * invU;
				const hi = Math.fround(v);
				f[base + r * 4 + c] = hi;
				f[base + 24 + r * 4 + c] = Math.fround(v - hi);
			}
		}
		f[base + 12] = b.n[0];
		f[base + 13] = b.n[1];
		f[base + 14] = b.n[2];
		f[base + 15] = b.n[3];
		u[base + 16] = b.root;
		u[base + 17] = b.depth;
		u[base + 18] = b.la;
		u[base + 19] = inst.body;
		f[base + 20] = b.anchor[0];
		f[base + 21] = b.anchor[1];
		f[base + 22] = b.anchor[2];
		f[base + 23] = b.anchor[3];
		f[base + 36] = b.lo[0];
		f[base + 37] = b.lo[1];
		f[base + 38] = b.lo[2];
		const turn = this.belts.turns?.[i];
		if (turn) f[base + 39] = 1 + turn;
		f[base + 40] = b.unit[0];
		f[base + 41] = b.unit[1];
		f[base + 42] = b.unit[2];
		const liveAt = this.liveAt.get(inst.body);
		f[base + 43] = liveAt === void 0 ? this.deformingInstances()?.[i] ?? 1 : 2 + liveAt;
	}
	/**
	* Fast O(N) bottom-up TLAS BVH refit for animation frames (zero allocations).
	* Refits the leaves of the timeline's moving instances (unless `includeMoving` is false) and of
	* `extraInsts` (parts whose override placement changed); falls back to a full SAH `buildTables()`
	* only if no cached topology exists or the refit bloated the internal nodes' area by > 1.85x.
	*/
	refitTables(extraInsts, opts) {
		const lt = this.lastTables;
		if (!lt) {
			const t = this.buildTables(this.rebuildInstances());
			return {
				...t,
				tlasWordLen: t.irecAt,
				full: true
			};
		}
		const m = this.bundle.manifest;
		const tf = lt.floats;
		const tu = lt.words;
		const leafNode = lt.leafNodeOfInst;
		const refitLeaf = (i) => {
			const node = leafNode[i];
			if (node < 0) return;
			const b = m.bodies[this.shown[this.instances[i].body]];
			affineBoxInto(this.xf, i * 12, b.bounds_lo, b.bounds_hi, .001, tf, node * 8);
		};
		if (opts?.includeMoving !== false) {
			const dyn = this.movingInsts;
			for (let idx = 0; idx < dyn.length; idx++) refitLeaf(dyn[idx]);
		}
		if (extraInsts) {
			const n = leafNode.length;
			for (let idx = 0; idx < extraInsts.length; idx++) {
				const i = extraInsts[idx];
				if (i >= 0 && i < n) refitLeaf(i);
			}
		}
		let totalInternalSa = 0;
		for (let n = lt.nodeCount - 1; n >= 0; n--) {
			const w = n * 8;
			if (tu[w + 7] === 0xffffffff) continue;
			const a = tu[w + 3] * 8;
			const b = a + 8;
			const lx = tf[a + 0] < tf[b + 0] ? tf[a + 0] : tf[b + 0];
			const ly = tf[a + 1] < tf[b + 1] ? tf[a + 1] : tf[b + 1];
			const lz = tf[a + 2] < tf[b + 2] ? tf[a + 2] : tf[b + 2];
			const hx = tf[a + 4] > tf[b + 4] ? tf[a + 4] : tf[b + 4];
			const hy = tf[a + 5] > tf[b + 5] ? tf[a + 5] : tf[b + 5];
			const hz = tf[a + 6] > tf[b + 6] ? tf[a + 6] : tf[b + 6];
			tf[w + 0] = lx;
			tf[w + 1] = ly;
			tf[w + 2] = lz;
			tf[w + 4] = hx;
			tf[w + 5] = hy;
			tf[w + 6] = hz;
			const dx = hx - lx, dy = hy - ly, dz = hz - lz;
			totalInternalSa += dx * dy + dy * dz + dz * dx;
		}
		if (lt.baseInternalSa > 0 && totalInternalSa > lt.baseInternalSa * 1.85) {
			const t = this.buildTables(this.rebuildInstances());
			return {
				...t,
				tlasWordLen: t.irecAt,
				full: true
			};
		}
		return {
			words: lt.words,
			roots: lt.roots,
			irecAt: lt.irecAt,
			looksAt: lt.looksAt,
			tlasWordLen: lt.nodeCount * 8,
			full: false
		};
	}
	/**
	* Some part is shown a ghost, and nothing clear is much of what is shown as it is: a moving picture may trace what is clear
	* as coarsely as the ghosts (quality.ts `GhostGrain`), which a motor's lamp may be and a window looked at may not
	* (viewer/draw/modes.rs `ghosts_alone_clear`). Of the last tables built.
	*/
	ghostsAloneClear = false;
	seeGhosts(leaves) {
		const long = (lo, hi) => Math.hypot(...[
			0,
			1,
			2
		].map((k) => Math.max(0, hi[k] - lo[k])));
		const lo = [
			1e400,
			1e400,
			1e400
		];
		const hi = [
			-1e400,
			-1e400,
			-1e400
		];
		let ghosts = false;
		let clear = 0;
		for (const l of leaves) {
			if (l.clear && this.overrides.get(l.inst)?.ghost) {
				ghosts = true;
				continue;
			}
			for (let k = 0; k < 3; k++) {
				lo[k] = Math.min(lo[k], l.lo[k]);
				hi[k] = Math.max(hi[k], l.hi[k]);
			}
			if (l.clear) clear = Math.max(clear, long(l.lo, l.hi));
		}
		this.ghostsAloneClear = ghosts && clear <= .5 * long(lo, hi);
	}
	rebuildInstances() {
		const m = this.bundle.manifest;
		const leaves = [];
		const box = [
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			0
		];
		for (let i = 0; i < this.instances.length; i++) {
			this.applyInstanceTransform(i);
			const inst = this.instances[i];
			const ov = this.overrides.get(i);
			const b = m.bodies[this.shown[inst.body]];
			if (b.empty || ov?.hidden || this.belts.isStandIn(i)) continue;
			affineBoxInto(this.xf, i * 12, b.bounds_lo, b.bounds_hi, .001, box, 0);
			leaves.push({
				inst: i,
				clear: clearOf(inst, ov, this.allowClearOverrides),
				lo: [
					box[0],
					box[1],
					box[2]
				],
				hi: [
					box[4],
					box[5],
					box[6]
				]
			});
		}
		return leaves;
	}
	/** Split in double precision into Inst, or just the three high/low pairs for eye_update.wgsl. */
	setEye(eye, packed) {
		const m = this.bundle.manifest;
		const f = packed ?? this.instFloats;
		const first = packed ? 0 : 3;
		const row = packed ? 2 : 4;
		const low = packed ? 1 : 24;
		const stride = packed ? 6 : 44;
		const tb = this.toBody;
		const ex = eye[0], ey = eye[1], ez = eye[2];
		const nInst = this.instances.length;
		for (let i = 0; i < nInst; i++) {
			const b = m.bodies[this.shown[this.instances[i].body]];
			const off = i * 12;
			const base = i * stride + first;
			for (let r = 0; r < 3; r++) {
				const o = off + r * 4;
				const v = (tb[o] * ex + tb[o + 1] * ey + tb[o + 2] * ez + tb[o + 3] - b.lo[r]) / b.unit[r];
				const hi = Math.fround(v);
				f[base + r * row] = hi;
				f[base + r * row + low] = Math.fround(v - hi);
			}
		}
	}
	/** Build packed tables buffer: [tlas (solid + clear) | irec | looks]. */
	buildTables(leaves) {
		const t = packTables(this.bundle.manifest, this.instances, leaves, this.overrides, this.allowClearOverrides);
		this.lastTables = {
			...t,
			roots: [t.roots[0], t.roots[1]]
		};
		this.seeGhosts(leaves);
		return {
			words: t.words,
			roots: t.roots,
			irecAt: t.irecAt,
			looksAt: t.looksAt
		};
	}
};
/**
* `lo`/`hi` grown by the 8 corners of body `b`'s box placed by `xf[off..+12]` (none where it is
* missing or empty).
*/
function growByCorners(xf, off, b, lo, hi) {
	if (!b || b.empty) return;
	for (let corner = 0; corner < 8; corner++) {
		const px = corner & 1 ? b.bounds_hi[0] : b.bounds_lo[0];
		const py = corner & 2 ? b.bounds_hi[1] : b.bounds_lo[1];
		const pz = corner & 4 ? b.bounds_hi[2] : b.bounds_lo[2];
		for (let r = 0; r < 3; r++) {
			const v = xf[off + r * 4] * px + xf[off + r * 4 + 1] * py + xf[off + r * 4 + 2] * pz + xf[off + r * 4 + 3];
			if (v < lo[r]) lo[r] = v;
			if (v > hi[r]) hi[r] = v;
		}
	}
}
// ../viewport/src/shader.wgsl?raw
var shader_default = "// The first thing each pixel's ray hits, in single precision.\n//\n// Lines starting `//S:` are switched on when work is counted per pixel;\n// `//E:` for the frame's own entry point; `//F:` or `//D:` for a fused or\n// Dekker's product; `//H:` when geometry overflows Bank 0 (`prg`)\n// into `geo_hi` (`texture_2d_array<u32>`); `//K:` and `//Q:` for boxes marched with a formula (a\n// refused box: a fitted body's, or any of a part drawn from its formula;\n// frame.rs `Switches`): `//K:` marches it in the walk, `//Q:` notes it for\n// the formula pass (lit/formula_walk.wgsl). Without either it is passed.\n// MAXSTEPS, TREE_STACK and the slices' numbers are put in front by frame.rs.\n\nstruct Cam {\n  eye: vec4f,\n  right: vec4f,\n  up: vec4f,\n  fwd: vec4f,\n  scale: f32,\n  aspect: f32,\n  width: u32,\n  height: u32,\n}\nstruct TNode {\n  lo: vec3f,\n  a: u32,\n  hi: vec3f,\n  b: u32,\n}\n// (What a moving picture's walk reads of a body first, its map and box\n// (`FAST_F32`), in the first 64 bytes; what it reads next before the rest.)\nstruct Inst {\n  m0: vec4f,\n  m1: vec4f,\n  m2: vec4f,\n  n: vec4f,\n  root: u32,\n  depth: u32,\n  la: u32,\n  body: u32,\n  anchor: vec4f,\n  s0: vec4f,\n  s1: vec4f,\n  s2: vec4f,\n  lo: vec4f,     // the body's low corner, mm\n  unit: vec4f,   // a grid unit, mm; w = 1 for deforming instances\n}\nstruct Hit {\n  t: f32,\n  nx: f32,\n  ny: f32,\n  nz: f32,\n  cell: i32,\n  inst: i32,\n}\nstruct Meta {\n  aidx: u32,\n  ops: u32,\n  prg_len: u32,\n  cell: f32,  // near-real's `cell`, mm\n  tree: u32,\n  surf: u32,\n  irec: u32,\n  looks: u32,\n  sky: u32,\n  sum_at: u32,\n  spare0: u32,\n  geo_split: u32,\n}\n\n@group(0) @binding(0) var<uniform> cam: Cam;\n// The scene's tables in 16-byte rows (frame::Meta's `irec`, `looks`, `sky`\n// are word offsets, each a multiple of 4: lit/mod.rs).\n@group(0) @binding(1) var<storage, read> tables: array<vec4u>;\n@group(0) @binding(2) var<storage, read> insts: array<Inst>;\n@group(0) @binding(4) var<storage, read> prg: array<u32>;\n//H: @group(0) @binding(5) var geo_hi: texture_2d_array<u32>;\n@group(0) @binding(6) var<storage, read_write> hits: array<Hit>;\n@group(0) @binding(7) var<uniform> lay: Meta;\n//S: @group(0) @binding(9) var<storage, read_write> stats: array<vec4u>;\n\nfn geo_word(idx: u32) -> u32 {\n//H:   if lay.geo_split != 0u && idx >= lay.geo_split {\n//H:     let hi = idx - lay.geo_split;\n//H:     let texel = hi >> 2u;\n//H:     let x = i32(texel & 1023u);\n//H:     let y = i32((texel >> 10u) & 1023u);\n//H:     let layer = i32(texel >> 20u);\n//H:     let v = textureLoad(geo_hi, vec2i(x, y), layer, 0);\n//H:     let lo2 = select(v.x, v.y, (hi & 1u) != 0u);\n//H:     let hi2 = select(v.z, v.w, (hi & 1u) != 0u);\n//H:     return select(lo2, hi2, (hi & 2u) != 0u);\n//H:   }\n  return prg[idx];\n}\n\nfn tlas_node(i: u32) -> TNode {\n  let p = tables[2u * i];\n  let q = tables[2u * i + 1u];\n  return TNode(bitcast<vec3f>(p.xyz), p.w, bitcast<vec3f>(q.xyz), q.w);\n}\nfn tree_at(i: u32) -> u32 {\n  return geo_word(lay.tree + i);\n}\nfn surf_u32(i: u32) -> u32 {\n  return geo_word(lay.surf + i);\n}\nfn surf_at(i: u32) -> f32 {\n  return bitcast<f32>(geo_word(lay.surf + i));\n}\n\n// A surface along the ray, s running 0 to 1 across the box, is a quadratic\n// (l0 s + l1) s + l2: a plane or a quadric as it is. p + k sqrt(q)\n// (scene.rs, \"rule\") is the plane p and the quadric Q = k^2 q - p^2 with a\n// rule over their two signs; p + k |plane| (\"fold\") is p + k plane, p - k\n// plane and the plane, again with a rule. So a surface is up to three\n// quadratics (\"parts\"), and all the solver ever asks of one is its roots.\nvar<private> n_atoms: u32;\nvar<private> nearest: u32;   // the surface whose crossing is nearest the way in\nvar<private> gap: f32;\nvar<private> ops_at: u32;\nvar<private> table: u32;     // a truth table of up to 32 bits\nvar<private> ref0: u32;      // the box's surfaces if one or two, else\nvar<private> ref1: u32;      // (ref0) where their list starts\nvar<private> tabled: bool;\nvar<private> which: u32;     // the surface crossed\nvar<private> leaving: bool;  // crossed going out of the material\nvar<private> thin: f32;      // THIN as a fraction of the ray's stretch in the box\nvar<private> m_rp: u32;      // surfaces p + k sqrt(q) with k > 0, a bit each\nvar<private> m_rn: u32;      // the same with k < 0\nvar<private> m_f: u32;       // surfaces p + k |plane|\nvar<private> steps: u32;\nvar<private> solves: u32;\n// The work a pixel's rays have done, in units (a step through a tree; a\n// pass over a box's surfaces: a unit a surface, and a unit for every\n// eight steps of its and/or/not tree for each of the four crossings it\n// yields), and the most they may do (`budget`, set by a program that\n// bounds it: the lit frame's passes, lit/common.wgsl `Round`; unbounded\n// otherwise). Work is paid for before it is done: where the next piece of\n// it would pass the budget, the ray stops short of it (`halt` STOPPED) and\n// the walk over the bodies (lit/common.wgsl) asks for more and walks the\n// body it stopped in again, or stops for good (RAN_OUT: drawn again in a\n// later round, or past the ladder's top not drawn in this picture). README,\n// \"Bounded submissions\".\nvar<private> spent: u32;\nvar<private> budget: u32 = 0xffffffffu;\nvar<private> halt: u32;\nvar<private> tier: u32;     // the step of the ladder the budget is on (lit/common.wgsl)\nconst STOPPED: u32 = 1u;\nconst RAN_OUT: u32 = 2u;\n// The quick march (`//K:`, shapes.rs `Cross::Quick`) left a box to the\n// proving march and nothing nearer was found: drawn again in the next\n// round by the proving march (lit/common.wgsl `end_work`).\nconst DEFER: u32 = 4u;\nfn ran_out() -> bool {\n  return halt >= RAN_OUT;\n}\n// Pay `n` units for the work about to be done; false (and STOPPED) where\n// that would pass the budget, and nothing is paid.\n//K: fn changing_pay(n: u32) -> bool {\n//K:   return spend(n);\n//K: }\nfn spend(n: u32) -> bool {\n  if !BOUNDED {\n    return true;\n  }\n  if spent + n > budget {\n    halt = max(halt, STOPPED);\n    return false;\n  }\n  spent += n;\n  return true;\n}\nvar<private> entered_insts: u32;\n// Three things a program that follows other rays than the eye's sets\n// (the lit frame: lamps, clear walls). Whoever does not leaves them be.\nvar<private> ray_from: vec3f;      // where the ray starts, from the eye, mm\nvar<private> seam: bool = true;    // a ray that comes into a box in material has its hit there\n// The clear walls' ray (sheets.wgsl): `seam` only where the box is come into\n// through its body's bounds, or the ray was out of material SEAM_NEAR\n// before the way in. A box whose slot beside it is empty may have material there (the\n// exporter leaves out boxes wholly in material), and the face between them is no face. (Boxes of a part drawn\n// from its formula: no `seam`.)\nvar<private> seam_walls: bool = false;\nconst SEAM_NEAR: f32 = 2e-3;\n// A cut of the scene (lit/common.wgsl `slice_walk`; nothing sets it but the\n// lit frame's passes): the ray begins `clip_t` along (what is before it is\n// cut away). `capping`: where it begins inside a body's material, that is\n// its hit, on the cut, facing `cap_n`. Whether it does is the first box of\n// the body the ray meets from there (`cap_pending`): fitted bodies and\n// parts drawn from their formula keep boxes only about their surfaces, so\n// a point deep in a solid is in no box, and its material is what the first\n// box past it starts in (solve's `start_in` or the formula march's\n// `cross_started_in`).\nvar<private> clip_t: f32 = 0.0;\nvar<private> capping: bool = false;\nvar<private> cap_n: vec3f;\nvar<private> cap_pending: bool = false;\nvar<private> start_in: bool;\n// The nearest along the ray a box of a part drawn from its formula was\n// left unsure (`//K:`, shapes.rs `changing_cross`): a hit no nearer than\n// it, or no hit at all, is unsure (a wall may have been passed there).\nvar<private> unsure_from: f32 = 1e30;\n// The nearest along the ray a march of a part drawn from its formula passed\n// values at or above zero but within their rounding of it (shapes.rs\n// `cross_band`): a graze shallower than rounding may be there, which a\n// reference in double calls a wall (the heat exchanger's: 0.8 nanometres\n// deep for 7 micrometres along a ray). The answer is unsure from there\n// unless the ray's hit is no more than BAND_EXCUSE beyond it (a depth the\n// picture is held to anyway: any wall in the band is that near), or for a\n// lamp's ray, unless it is stopped (`band_unsure`).\nvar<private> band_from: f32 = 1e30;\nconst BAND_EXCUSE: f32 = 0.008;\nfn band_unsure(hit: f32, lamp: bool) {\n  if band_from < 1e30 && (hit >= 1e30 || (!lamp && hit - band_from > BAND_EXCUSE)) {\n    unsure_from = min(unsure_from, band_from);\n  }\n}\n// The nearest along the ray a box was left by the quick march to the\n// proving one (`//K:`, shapes.rs `Cross::Quick`): a hit no nearer than it,\n// or none, is not an answer; the pixel is drawn again (DEFER).\nvar<private> defer_from: f32 = 1e30;\n// A first-hit picture's pixel whose answer is unsure: its word has this bit.\nconst UNSURE_HIT: u32 = 0x40000000u;\nvar<private> tnodes: u32;    // counted: boxes solved with 2 to 4 surfaces, and (from bit 16) more\n\n// The box's jth surface: its kind and where its numbers are.\nfn surface(j: u32) -> u32 {\n  if n_atoms <= 2u {\n    return select(ref1, ref0, j == 0u);\n  }\n  return geo_word(lay.aidx + ref0 + j);\n}\n\nfn opb(i: u32) -> u32 {\n  return (geo_word(lay.ops + (i >> 2u)) >> ((i & 3u) * 8u)) & 255u;\n}\n\n// A quadric c (ten numbers at surf_at(at)) along x + D s.\nfn along(at: u32, plane: bool, x: vec3f, D: vec3f) -> vec3f {\n  let c0 = surf_at(at);\n  let g = vec3f(surf_at(at + 1u), surf_at(at + 2u), surf_at(at + 3u));\n  if plane {\n    return vec3f(0.0, dot(g, D), c0 + dot(g, x));\n  }\n  let sq = vec3f(surf_at(at + 4u), surf_at(at + 5u), surf_at(at + 6u));\n  let mx = vec3f(surf_at(at + 7u), surf_at(at + 8u), surf_at(at + 9u)); // xy, xz, yz\n  let a = dot(sq, D * D) + mx.x * D.x * D.y + mx.y * D.x * D.z + mx.z * D.y * D.z;\n  let b = dot(g, D) + 2.0 * dot(sq, x * D) + mx.x * (x.x * D.y + x.y * D.x) + mx.y * (x.x * D.z + x.z * D.x) + mx.z * (x.y * D.z + x.z * D.y);\n  let c = c0 + dot(g, x) + dot(sq, x * x) + mx.x * x.x * x.y + mx.y * x.x * x.z + mx.z * x.y * x.z;\n  return vec3f(a, b, c);\n}\n\n// Each bit in nz has one packed word. Count through this bit so even a\n// missing coefficient reads inside the record (the preceding coefficient,\n// or the header before the first). Neighbouring rays can then load together\n// even when their surfaces store different coefficients.\nfn unit_coeff(base: u32, nz: u32, um: u32, us: u32, bit: u32) -> f32 {\n  let unit = select(0.0, select(1.0, -1.0, (us & bit) != 0u), (um & bit) != 0u);\n//H:   // The overflow texture costs more to read than the branch saves.\n//H:   if (nz & bit) == 0u { return unit; }\n  let rank = countOneBits(nz & (2u * bit - 1u));\n  let word = surf_u32(base - 1u + rank);\n  return bitcast<f32>(select(bitcast<u32>(unit), word, (nz & bit) != 0u));\n}\n\nfn along_unit_plane(base: u32, h: u32, x: vec3f, D: vec3f) -> vec3f {\n  let nz = h & 15u;\n  let um = (h >> 4u) & 15u;\n  let us = (h >> 8u) & 15u;\n  let c0 = unit_coeff(base, nz, um, us, 1u);\n  let gx = unit_coeff(base, nz, um, us, 2u);\n  let gy = unit_coeff(base, nz, um, us, 4u);\n  let gz = unit_coeff(base, nz, um, us, 8u);\n  let g = vec3f(gx, gy, gz);\n  return vec3f(0.0, dot(g, D), c0 + dot(g, x));\n}\n\nfn along_unit_quadric(base: u32, h: u32, x: vec3f, D: vec3f) -> vec3f {\n  let nz = h & 1023u;\n  let um = (h >> 10u) & 1023u;\n  let us = (h >> 20u) & 1023u;\n  let c0 = unit_coeff(base, nz, um, us, 1u);\n  let gx = unit_coeff(base, nz, um, us, 2u);\n  let gy = unit_coeff(base, nz, um, us, 4u);\n  let gz = unit_coeff(base, nz, um, us, 8u);\n  let sx = unit_coeff(base, nz, um, us, 16u);\n  let sy = unit_coeff(base, nz, um, us, 32u);\n  let sz = unit_coeff(base, nz, um, us, 64u);\n  let g = vec3f(gx, gy, gz);\n  let sq = vec3f(sx, sy, sz);\n  var a = dot(sq, D * D);\n  var b = dot(g, D) + 2.0 * dot(sq, x * D);\n  var c = c0 + dot(g, x) + dot(sq, x * x);\n  if ((nz | um) & 896u) != 0u {\n    let mxy = unit_coeff(base, nz, um, us, 128u);\n    let mxz = unit_coeff(base, nz, um, us, 256u);\n    let myz = unit_coeff(base, nz, um, us, 512u);\n    a += mxy * D.x * D.y + mxz * D.x * D.z + myz * D.y * D.z;\n    b += mxy * (x.x * D.y + x.y * D.x) + mxz * (x.x * D.z + x.z * D.x) + myz * (x.y * D.z + x.z * D.y);\n    c += mxy * x.x * x.y + mxz * x.x * x.z + myz * x.y * x.z;\n  }\n  return vec3f(a, b, c);\n}\n\n// A crossing counts from WIN before the box, so that rounding cannot drop\n// one on a face from both boxes that share the face (near-real: 5e-7, in\n// double).\nconst WIN: f32 = 1e-5;\n// Material the ray is in for under THIN millimetres is not there: two\n// surfaces that should coincide and miss by nanometres (the\n// reference's rule and its 100 nm). Both its\n// crossings are passed, in whichever boxes they fall: a box looks THIN past\n// its far face for the way out, and THIN in from its near face.\nconst THIN: f32 = 1e-4;\n\n// The signs of every surface's parts, a bit a surface: x, y, z the first,\n// second and third part. Which surfaces are negative by their own rules:\nfn negative(n: vec3u) -> u32 {\n  let plain = ~(m_rp | m_rn | m_f);\n  // p + k sqrt(q) < 0: p < 0 and Q < 0 (k > 0), p < 0 or Q > 0 (k < 0).\n  // p + k |plane| < 0: the part for the side of the plane the point is on.\n  return (n.x & plain) | (m_rp & n.x & n.y) | (m_rn & (n.x | ~n.y)) | (m_f & ((n.x & ~n.z) | (n.y & n.z)));\n}\n// Is a point in the material, by the box's and/or tree over those signs?\nfn inside(bits: u32) -> bool {\n  if tabled { // a truth table over the signs\n    return ((table >> bits) & 1u) != 0u;\n  }\n  if opb(ops_at) == 255u {\n    return ((opb(ops_at + 1u + (bits >> 3u)) >> (bits & 7u)) & 1u) != 0u;\n  }\n  // Shared web walks accept either representation. Specialized walks can fold the tag test.\n  if OPS_REG64 || opb(ops_at) == 253u {\n    // Register-allocated boolean DAG (<= 64 live bits in two u32 scalars, zero local-memory spill).\n    var r0 = 0u;\n    var r1 = 0u;\n    let count = opb(ops_at + 1u);\n    var last = 0u;\n    for (var k = 0u; k < count; k++) {\n      let o = ops_at + 2u + 3u * k;\n      let hd = opb(o);\n      let kind = hd >> 6u;\n      let dst = hd & 63u;\n      let a = opb(o + 1u);\n      // Neighbouring rays need different operations. Read the whole step\n      // together and select its result (sign, and, or, not) in registers.\n      let b = opb(o + 2u);\n      let va = (select(r1, r0, a < 32u) >> (a & 31u)) & 1u;\n      let vb = (select(r1, r0, b < 32u) >> (b & 31u)) & 1u;\n      let sign_bit = (bits >> (a & 31u)) & 1u;\n      let low = select(sign_bit, va & vb, kind == 1u);\n      let high = select(va | vb, va ^ 1u, kind == 3u);\n      last = select(low, high, kind >= 2u);\n      let mask = 1u << (dst & 31u);\n      if dst < 32u {\n        r0 = (r0 & ~mask) | (last << (dst & 31u));\n      } else {\n        r1 = (r1 & ~mask) | (last << (dst & 31u));\n      }\n    }\n    return last != 0u;\n  }\n  // Steps in order, each an and/or/not of earlier steps or a surface's sign.\n  var v: array<u32, 8>;\n  let count = opb(ops_at + 1u);\n  var last = 0u;\n  for (var k = 0u; k < count; k++) {\n    let o = ops_at + 2u + 3u * k;\n    let kind = opb(o);\n    let a = opb(o + 1u);\n    let b = opb(o + 2u);\n    let va = (v[a >> 5u] >> (a & 31u)) & 1u;\n    let vb = (v[b >> 5u] >> (b & 31u)) & 1u;\n    if kind == 2u {\n      last = (bits >> a) & 1u;\n    } else if kind == 3u {\n      last = va & vb;\n    } else if kind == 4u {\n      last = va | vb;\n    } else {\n      last = va ^ 1u;\n    }\n    v[k >> 5u] = (v[k >> 5u] & ~(1u << (k & 31u))) | (last << (k & 31u));\n  }\n  return last != 0u;\n}\n// A crossing of part `code >> 5` of surface `code & 31` turns its sign.\nfn turned(n: vec3u, code: u32) -> vec3u {\n  let part = code >> 5u;\n  let bit = 1u << (code & 31u);\n  return n ^ vec3u(select(0u, bit, part == 0u), select(0u, bit, part == 1u), select(0u, bit, part == 2u));\n}\n\n// The solver keeps no list of crossings. A pixel's own list is not memory to\n// a GPU: it is cleared at every call and read through a chain of selects,\n// so a list with room for 32 surfaces made a box of five cost ten times a\n// box of one (README, \"Light frames\"). Instead the surfaces are gone over\n// (\"a pass\") and the four nearest crossings after a given one kept, in\n// order; when those are used up and there are more, the surfaces are gone\n// over again from the last. Most boxes are done in one pass. A crossing is\n// (s, q): where it is along the stretch, and q, which says whose it is and\n// puts crossings at the same s in the order they were found (surface j,\n// part, root: q = j * 8 + part * 2 + root).\nvar<private> ngs: vec3u;     // the signs of every surface's parts, a bit a surface\n// The same at s = -seam_from (`solve`'s `near`): where a ray that comes into a\n// box in material was a little before it.\nvar<private> ngs_before: vec3u;\nvar<private> seam_from: f32 = 1e30;\nvar<private> neg_before: bool;\nvar<private> from_s: f32;    // crossings up to this one are done with\nvar<private> from_q: u32;\nvar<private> e_s: vec4f;     // the next crossings after it, nearest first,\nvar<private> e_q: vec4u;\nvar<private> e_n: u32;       // how many of them,\nvar<private> e_more: bool;   // and whether there are more behind them\n\n// (//TEMPLATE-BEGIN and //TEMPLATE-END used to hold a solver that main.rs\n// made three times over. Nothing is made from them now; they stay, empty,\n// for any other text of the program that still cuts the shader at them.)\n//TEMPLATE-BEGIN\n//TEMPLATE-END\n\n// A crossing found: kept if it comes after (from_s, from_q) and is among\n// the four nearest such.\nfn offer(s: f32, q: u32) {\n  if !(s > from_s || (s == from_s && q > from_q)) {\n    return;\n  }\n  // Each sweep offers crossings in increasing q (surface, part, root).\n  // Equal distances stay in that order. Shift the slots after the first\n  // strictly farther crossing, dropping the fourth when the list is full.\n  let before = vec4f(s) < e_s;\n  let shift = vec4<bool>(false, before.xyz);\n  e_s = select(select(e_s, vec4f(s), before), e_s.xxyz, shift);\n  e_q = select(select(e_q, vec4u(q), before), e_q.xxyz, shift);\n  e_n++;\n}\n\n// One part, q.x s^2 + q.y s + q.z: its roots inside the window are offered\n// as crossings, and its sign where the window starts is returned (true:\n// negative). The sign is never asked of the numbers again: far before the\n// box it is the leading term's, and every root passed since turns it. So\n// what the solver believes about a sign and where it believes the sign\n// changes cannot disagree, whatever the rounding. `loud` parts are real\n// surfaces (the nearest crossing to the way in is the wall when the ray\n// comes in already in material).\nfn roots(q: vec3f, code: u32, loud: bool) -> bool {\n  let A = q.x;\n  let B = q.y;\n  let C = q.z;\n  var neg = select(select((C < 0.0), (B > 0.0), (B != 0.0)), (A < 0.0), (A != 0.0));\n  if SEAM_WALLS {\n    neg_before = neg;\n  }\n  var r0 = 1e30;\n  var r1 = 1e30;\n  if A == 0.0 {\n    if B != 0.0 {\n      r0 = -C / B;\n    }\n  } else {\n    let disc = B * B - 4.0 * A * C;\n    if disc > 0.0 { // (touching zero without crossing it turns nothing)\n      let sq = sqrt(disc);\n      let v = -0.5 * (B + select(sq, -sq, B < 0.0));\n      r0 = v / A;\n      r1 = C / v;\n    }\n  }\n  for (var i = 0u; i < 2u; i++) {\n    let rr = select(r1, r0, i == 0u);\n    if rr >= 1e30 {\n      continue;\n    }\n    if NEED_NORMAL && loud && abs(rr) < gap {\n      gap = abs(rr);\n      nearest = code & 31u;\n    }\n    if SEAM_WALLS && rr <= -seam_from {\n      neg_before = !neg_before;\n    }\n    if rr > -WIN {\n      if rr < 1.0 + WIN + thin {\n        offer(rr, ((code & 31u) << 3u) | ((code >> 5u) << 1u) | i);\n      }\n    } else {\n      neg = !neg;\n    }\n  }\n  return neg;\n}\n\nfn roots_plane(B: f32, C: f32, j: u32) -> bool {\n  var neg = select((C < 0.0), (B > 0.0), (B != 0.0));\n  if SEAM_WALLS {\n    neg_before = neg;\n  }\n  if B != 0.0 {\n    let rr = -C / B;\n    if rr < 1e30 {\n      if NEED_NORMAL && abs(rr) < gap {\n        gap = abs(rr);\n        nearest = j;\n      }\n      if SEAM_WALLS && rr <= -seam_from {\n        neg_before = !neg_before;\n      }\n      if rr > -WIN {\n        if rr < 1.0 + WIN + thin {\n          offer(rr, j << 3u);\n        }\n      } else {\n        neg = !neg;\n      }\n    }\n  }\n  return neg;\n}\n\n// A pass over the box's surfaces: the next crossings after (from_s,\n// from_q), and every part's sign where the window starts. Paid for first:\n// a unit a surface, and for each of the (at most four) crossings it yields\n// the steps of the and/or/not tree `inside` goes through, a unit for eight\n// (none for a box whose tree is a table). False, and nothing done, where\n// that would pass the budget.\nfn sweep(x: vec3f, D: vec3f) -> bool {\n  var units = max(n_atoms, 1u);\n  if !tabled && opb(ops_at) != 255u {\n    units += 4u * ((opb(ops_at + 1u) + 7u) >> 3u);\n  }\n  if !spend(units) {\n    return false;\n  }\n  e_n = 0u;\n  e_s = vec4f(1e30);\n  e_q = vec4u(0xffffffffu);\n  nearest = 0u;\n  gap = 1e30;\n  m_rp = 0u;\n  m_rn = 0u;\n  m_f = 0u;\n  var ng = vec3u(0u);\n  var ngb = vec3u(0u);\n  for (var j = 0u; j < n_atoms; j++) {\n    let r = surface(j);\n    let kind = r >> 30u;\n    let at = r & 0x3fffffffu;\n    let bit = 1u << j;\n    // Every lane needs the first word (masks or the fold's k). Fetch\n    // it together before the lanes split by surface kind.\n    let hdr = surf_u32(at);\n    if kind == 0u {\n      let q = along_unit_plane(at + 1u, hdr, x, D);\n      ng.x |= select(0u, bit, roots_plane(q.y, q.z, j));\n      if SEAM_WALLS { ngb.x |= select(0u, bit, neg_before); }\n    } else if kind == 1u {\n      ng.x |= select(0u, bit, roots(along_unit_quadric(at + 1u, hdr, x, D), j, true));\n      if SEAM_WALLS { ngb.x |= select(0u, bit, neg_before); }\n    } else if kind == 2u {\n      // p + k sqrt(q): sparse plane p and sparse quadric Q; bit 14 of mask is k < 0.\n      // With only the low mask bits set, there are no implicit units.\n      let pm = hdr & 15u;\n      let qm = (hdr >> 4u) & 1023u;\n      ng.x |= select(0u, bit, roots(along_unit_plane(at + 1u, pm, x, D), j, false));\n      if SEAM_WALLS { ngb.x |= select(0u, bit, neg_before); }\n      ng.y |= select(0u, bit, roots(along_unit_quadric(at + 1u + countOneBits(pm), qm, x, D), j | 32u, true));\n      if SEAM_WALLS { ngb.y |= select(0u, bit, neg_before); }\n      if (hdr & 16384u) == 0u {\n        m_rp |= bit;\n      } else {\n        m_rn |= bit;\n      }\n    } else {\n      // p + k |plane|: each side of the plane on its own, nothing squared.\n      let k = bitcast<f32>(hdr);\n      let p = along(at + 1u, false, x, D);\n      let l = along(at + 11u, true, x, D);\n      ng.x |= select(0u, bit, roots(p + k * l, j, true));\n      if SEAM_WALLS { ngb.x |= select(0u, bit, neg_before); }\n      ng.y |= select(0u, bit, roots(p - k * l, j | 32u, true));\n      if SEAM_WALLS { ngb.y |= select(0u, bit, neg_before); }\n      ng.z |= select(0u, bit, roots(l, j | 64u, false));\n      if SEAM_WALLS { ngb.z |= select(0u, bit, neg_before); }\n      m_f |= bit;\n    }\n  }\n  // Count every crossing past the resume key, even one beyond the\n  // nearest four. Only the finished sweep needs the list size and overflow.\n  e_more = e_n > 4u;\n  e_n = min(e_n, 4u);\n  ngs = ng;\n  if SEAM_WALLS { ngs_before = ngb; }\n  return true;\n}\n\n// near-real's `tree` (common.h) as a sweep. The ray inside the box is\n// x + D s, s from 0 to 1. Returns s of the first crossing into material\n// that is not a sheet (or out of it, for a ray that starts inside the box in\n// material), or 9 for none.\nfn solve(prog: u32, x: vec3f, D: vec3f, entered: bool, near: f32) -> f32 {\n  return solve_w0(prog, geo_word(prog), x, D, entered, near);\n}\n\nfn solve_w0(prog: u32, w0: u32, x: vec3f, D: vec3f, entered: bool, near: f32) -> f32 {\n  n_atoms = w0 & 63u;\n  tabled = (w0 & 256u) != 0u;\n  if tabled && n_atoms <= 4u {\n    table = w0 >> 16u;\n    ops_at = 0u;\n    ref0 = 0u;\n    ref1 = 0u;\n    if n_atoms >= 1u {\n      ref0 = geo_word(prog + 1u);\n    }\n    if n_atoms == 2u {\n      ref1 = geo_word(prog + 2u);\n    }\n  } else if (w0 & 1024u) != 0u {\n    table = 0u;\n    ops_at = geo_word(lay.ops + (w0 >> 16u));\n    ref0 = geo_word(prog + 1u);\n    ref1 = 0u;\n  } else {\n    table = geo_word(prog + 1u);\n    ops_at = table;\n    ref0 = geo_word(prog + 2u);\n    ref1 = 0u;\n    if n_atoms == 2u {\n      ref1 = geo_word(prog + 3u);\n    }\n  }\n//S:   tnodes += select(select(1u << 16u, 1u, n_atoms <= 4u), 0u, n_atoms <= 1u);\n  from_s = -1e30;\n  from_q = 0u;\n  seam_from = near;\n  start_in = false;\n  var state = false;\n  var phase = 1u;\n  var bits = 0u;\n  var ng = vec3u(0u);\n  var c = 0.0;\n  var first = 0u;\n  // Up to 32 surfaces of three parts of two roots, four crossings\n  // per sweep. Only the first sweep establishes the material at entry.\n  for (var batch = 0u; batch < 32u * 3u * 2u / 4u; batch++) {\n    if !sweep(x, D) {\n      return 9.0; // out of work: the walk retries this box with more\n    }\n    if batch == 0u {\n      ng = ngs;\n      bits = negative(ng);\n      state = inside(bits);\n      var wall = entered && state;\n      if SEAM_WALLS && wall && near < 1e20 {\n        wall = !inside(negative(ngs_before));\n      }\n      // 0: in material where the ray comes in; 1: looking for a crossing into\n      // material (or out, if it began inside); 2: into material at c, looking\n      // for the way out within THIN. (`near`: how far before the way in, in s,\n      // the ray must have been out of material for that to be a wall; 1e30:\n      // no matter.) 3: checking material at the cut, after the negative roots.\n      phase = select(1u, 0u, wall);\n      if CAN_CAP && cap_pending {\n        phase = 3u;\n      }\n    }\n    // One turn per crossing, plus a last one with no crossing to\n    // resolve a pending wall. If there are more, look at those first.\n    for (var i = 0u; i < 5u; i++) {\n      if i == 4u && e_more {\n        break;\n      }\n      let have = i < e_n;\n      let s = select(select(e_s.z, e_s.w, i >= 3u), select(e_s.x, e_s.y, i == 1u), i < 2u);\n      let q = select(select(e_q.z, e_q.w, i >= 3u), select(e_q.x, e_q.y, i == 1u), i < 2u);\n      if CAN_CAP && phase == 3u {\n        if !(have && s < thin) && state {\n          start_in = true;\n          return 0.0;\n        }\n        if s >= 0.0 && !state {\n          phase = 1u;\n        }\n      }\n      if phase == 2u && !(have && s - c < thin) {\n        // No way out within THIN: a wall.\n        if c >= 1.0 + WIN {\n          return 9.0; // past this box: the next one's to report\n        }\n        if NEED_NORMAL {\n          which = surface(first >> 3u);\n          leaving = false;\n        }\n        return c;\n      }\n      if phase == 0u && !(have && s < thin) {\n        // In material where the ray comes in, and still in it THIN on: that\n        // point is the answer (the box before may not have said so:\n        // near-real's seam rule).\n        if NEED_NORMAL {\n          which = surface(nearest);\n          leaving = false;\n        }\n        return 0.0;\n      }\n      if !have {\n        return 9.0;\n      }\n      // The crossing turns its part's sign.\n      ng = turned(ng, (q >> 3u) | (((q >> 1u) & 3u) << 5u));\n      let nb = negative(ng);\n      if nb == bits {\n        continue;\n      }\n      bits = nb;\n      let now = inside(bits);\n      if CAN_CAP && phase == 3u {\n        state = now;\n        if s >= 0.0 && !now {\n          phase = 1u;\n        }\n      } else if phase == 0u {\n        if !now { // the material ended within THIN of the way in: passed\n          state = false;\n          phase = 1u;\n        }\n      } else if phase == 2u {\n        if !now { // out again within THIN: a sheet, passed\n          phase = 1u;\n        }\n      } else if now != state {\n        if state { // the ray began in this box, in material: the way out\n          if NEED_NORMAL {\n            which = surface(q >> 3u);\n            leaving = true;\n          }\n          return s;\n        }\n        c = s;\n        first = q;\n        phase = 2u;\n      }\n    }\n    // Keep the signs reached so far and resume after the fourth root.\n    from_s = e_s.w;\n    from_q = e_q.w;\n  }\n  return 9.0;\n}\n\nfn grad_quadric(base: u32, nz: u32, um: u32, us: u32, p: vec3f) -> vec3f {\n  var g = vec3f(\n    unit_coeff(base, nz, um, us, 2u),\n    unit_coeff(base, nz, um, us, 4u),\n    unit_coeff(base, nz, um, us, 8u));\n  if ((nz | um) & 112u) != 0u {\n    g += 2.0 * vec3f(\n      unit_coeff(base, nz, um, us, 16u),\n      unit_coeff(base, nz, um, us, 32u),\n      unit_coeff(base, nz, um, us, 64u)) * p;\n  }\n  if ((nz | um) & 896u) != 0u {\n    let mxy = unit_coeff(base, nz, um, us, 128u);\n    let mxz = unit_coeff(base, nz, um, us, 256u);\n    let myz = unit_coeff(base, nz, um, us, 512u);\n    g += vec3f(mxy * p.y + mxz * p.z, mxy * p.x + myz * p.z, mxz * p.x + myz * p.y);\n  }\n  return g;\n}\n// The crossed surface's own slope at h (grid units about the anchor).\nfn slope_of(r: u32, h: vec3f) -> vec3f {\n  let kind = r >> 30u;\n  let at = r & 0x3fffffffu;\n  var base = at + 1u;\n  var nz = 0u;\n  var um = 0u;\n  var us = 0u;\n  var flip = false;\n  var fold_k = 0.0;\n  var fold_g = vec3f(0.0);\n  let hdr = surf_u32(at);\n  if kind == 0u {\n    nz = hdr & 15u;\n    um = (hdr >> 4u) & 15u;\n    us = (hdr >> 8u) & 15u;\n  } else if kind == 1u {\n    nz = hdr & 1023u;\n    um = (hdr >> 10u) & 1023u;\n    us = (hdr >> 20u) & 1023u;\n  } else if kind == 2u {\n    // On the surface the slope of p + k sqrt(q) is Q's, turned by k's sign.\n    base = at + 1u + countOneBits(hdr & 15u);\n    nz = (hdr >> 4u) & 1023u;\n    flip = (hdr & 16384u) != 0u;\n  } else {\n    fold_g = vec3f(surf_at(at + 12u), surf_at(at + 13u), surf_at(at + 14u));\n    let side = surf_at(at + 11u) + dot(fold_g, h);\n    let k = bitcast<f32>(hdr);\n    fold_k = select(k, -k, side < 0.0);\n    nz = 1023u;\n  }\n  var g = grad_quadric(base, nz, um, us, h);\n  if flip {\n    g = -g;\n  }\n  return g + fold_k * fold_g;\n}\n\nfn safe_inv(d: vec3f) -> vec3f {\n  let tiny = vec3f(1e-20);\n  return 1.0 / select(d, select(tiny, -tiny, d < vec3f(0.0)), abs(d) < tiny);\n}\n\nvar<private> best: f32;\nvar<private> res: Hit;\n// `DEFER_NORMAL` (the eye's passes, which want the normal of the hit that\n// stands alone): a box's hit (try_box) notes where its slope is to be had\n// (`win_*`), and `finish_normal` gives `res` it once the walk is done. Every\n// other hit, its normal given, says there is none to give.\nvar<private> win_need_normal: bool = false;\nvar<private> win_which: u32 = 0u;\nvar<private> win_h: vec3f = vec3f(0.0);\nvar<private> win_leaving: bool = false;\n\n// Pairs of singles. A point of a ray is the eye plus a direction times a\n// distance: with the eye 10 m off, or a body 4 m across, those are two\n// numbers in the thousands of grid units whose sum is wanted to a ten\n// millionth of a box, and single precision keeps seven digits. So the eye, the direction and the point where the ray\n// comes into a body are each kept as two singles, the second what the first\n// rounds away, and only where the box's own anchor is taken off is the sum\n// made one number again: from there on every number is the size of the box.\n// (The matrices and the eye are split in double when the camera is set:\n// scene.rs, `set_eye`.)\nvar<private> zero: u32;      // 0, read from a buffer: a compiler cannot know it\nvar<private> dg_lo: vec3f;   // what the direction in a body's grid units rounds away,\nvar<private> o1_lo: vec3f;   // and what the point the walk starts from does\n\n// x, rounded to a single here and now, and nothing a compiler can see\n// through. It may otherwise carry a product straight into the sum after it,\n// unrounded (one fused step), or tidy (a + b) - a into b; the sums below\n// are exact only if every step is done as written and rounded on its own.\n// (Measured: without this the Radeon's compiler left a body 4 m across\n// 1.3 micrometres out, as if the pairs were not there.)\nfn rnd(x: f32) -> f32 {\n  return bitcast<f32>(bitcast<u32>(x) ^ zero);\n}\n// a + b: the rounded sum, and exactly what the rounding lost (Knuth).\nfn two_sum(a: f32, b: f32) -> vec2f {\n  let s = rnd(a + b);\n  let bb = rnd(s - a);\n  return vec2f(s, rnd(rnd(a - rnd(s - bb)) + rnd(b - bb)));\n}\n// The same where a is the larger (Dekker).\nfn tidy(a: f32, b: f32) -> vec2f {\n  let s = rnd(a + b);\n  return vec2f(s, rnd(b - rnd(s - a)));\n}\n// a as two halves of 12 digits each (Veltkamp), whose products are exact.\nfn halves(a: f32) -> vec2f {\n  let c = rnd(4097.0 * a);\n  let hi = rnd(c - rnd(c - a));\n  return vec2f(hi, rnd(a - hi));\n}\n// a * b: the rounded product, and exactly what the rounding lost. Where\n// the GPU's fused multiply-add is exact (`//F:`; frame.rs asks it at the\n// start: `fused`) that is one step; elsewhere (`//D:`) Dekker's sum of the\n// halves' products. (On the GB10 the fused form takes the lit frame's\n// first pass from 14.0 to 12.2 ms.)\nfn two_prod(a: f32, b: f32) -> vec2f {\n  let p = rnd(a * b);\n//F:   return vec2f(p, fma(a, b, -p));\n//D:   let x = halves(a);\n//D:   let y = halves(b);\n//D:   return vec2f(p, rnd(rnd(rnd(rnd(rnd(x.x * y.x) - p) + rnd(x.x * y.y)) + rnd(x.y * y.x)) + rnd(x.y * y.y)));\n}\nfn pair_add(a: vec2f, b: vec2f) -> vec2f {\n  let s = two_sum(a.x, b.x);\n  return tidy(s.x, rnd(s.y + rnd(a.y + b.y)));\n}\nfn pair_times(a: vec2f, b: f32) -> vec2f {\n  let p = two_prod(a.x, b);\n  return tidy(p.x, rnd(p.y + rnd(a.y * b)));\n}\n// Sums of numbers under NEAR grid units are left to single precision,\n// which loses up to a ten-thousandth of a unit of them (a unit is a body's\n// smallest box: 0.02 to 0.1 micrometres on a 1,155-body robot). In pairs a box cost\n// the GB10 up to twice the time (README, \"The far eye\"); with 64 units\n// instead of 1,024 the pairs were still used 4 mm from a wall, because a\n// box's anchor alone is up to 55 units from it.\nconst NEAR: f32 = 1024.0;\n// A point's coordinate (a pair) plus a direction's (a pair) times a\n// distance, less a whole number near it: one single, good to its last digit.\nfn along_ray(o: vec2f, dir: vec2f, t: f32, less: f32) -> f32 {\n  let p = pair_add(o, pair_times(dir, t));\n  return rnd(p.x - less) + p.y;\n}\n\n// A detail cell's entire diagonal must fit within 1.5 pixels. At axial\n// depth z one pixel spans 2*scale*z/height. Foreshorten once more for\n// the radial direction off axis. Use the near side and physical units,\n// not the clipped ray span (even a large cell can be grazed).\nfn tiny_cell(ii: u32, size: i32, t: f32, d: vec3f, lo: vec3f, prog: u32) -> bool {\n  let I = &insts[ii];\n  let cosine = dot(d, cam.fwd.xyz);\n  let limit = 3.0 * cam.scale * t * cosine * cosine / f32(cam.height);\n  let extent = f32(size) * I.unit.xyz;\n  if I.unit.w != 0.0 || dot(extent, extent) >= limit * limit {\n    return false;\n  }\n  // The entry face in world space, as for an ordinary hit. No pending\n  // slope from a farther fitted surface may replace this normal.\n  let row = select(select(I.m2.xyz, I.m1.xyz, lo.y >= lo.z), I.m0.xyz, lo.x >= max(lo.y, lo.z));\n  let n = normalize(row) * select(1.0, -1.0, dot(row, d) > 0.0);\n  best = t;\n  win_need_normal = false;\n  res = Hit(t, n.x, n.y, n.z, i32(prog), i32(ii));\n  return true;\n}\n\n// One box of one instance: clip the ray to it, solve, keep a nearer hit.\n// o1 is a point of the ray in the body's grid units and t0 its distance\n// from the eye; `word` is the box's leaf word, bmin its low corner.\nfn try_box(ii: u32, word: u32, bmin: vec3i, o1: vec3f, t0: f32, came_in: f32, dg: vec3f, inv: vec3f, d: vec3f) -> bool {\n  let I = &insts[ii];\n  let bsz = vec3i(1 << ((word >> 28u) & 7u));\n  var A = I.anchor.xyz;\n  if I.la != 255u {\n    let asz = i32(1u << (2u * I.la));\n    A = vec3f((bmin & vec3i(~(asz - 1))) + vec3i(asz / 2));\n  }\n  // The box about its anchor: whole numbers. The ray's distances to its\n  // faces say whether it meets the box and through which face.\n  // (In a moving picture's passes, `FAST_F32`, in singles alone.)\n  var h0 = o1 - A;\n  if !FAST_F32 {\n    h0 = vec3f(rnd(o1.x - A.x), rnd(o1.y - A.y), rnd(o1.z - A.z)) + o1_lo;\n  }\n  let blo = vec3f(bmin) - A;\n  let bhi = blo + vec3f(bsz);\n  let ta = (blo - h0) * inv;\n  let tb = (bhi - h0) * inv;\n  let lo = min(ta, tb);\n  let hi = max(ta, tb);\n  var te = max(max(lo.x, lo.y), lo.z);\n  let tf = min(min(hi.x, hi.y), hi.z);\n  if !(tf >= max(te, clip_t - t0)) || ((!CAN_CAP || !cap_pending) && t0 + te >= best) {\n    return false;\n  }\n  solves++;\n  // Where the ray comes in: the walk's point plus the direction times the\n  // distance to the box, in pairs of singles, about the box's anchor. Its\n  // distance is only known to the rounding of large numbers, which moves\n  // the point along the ray, not off it; and it is put on the face it came\n  // through exactly. From there on every number is the size of the box.\n  let forward = dg >= vec3f(0.0);\n  // (From where the ray begins: its start, or the cut, `clip_t`.)\n  let outside = te > clip_t - t0 || (t0 == came_in && came_in > 0.0 && clip_t <= came_in);\n  te = max(te, clip_t - t0);\n  var x = h0 + dg * te;\n  if !FAST_F32 && max(max(abs(h0.x), abs(h0.y)), abs(h0.z)) + abs(te) * max(max(abs(dg.x), abs(dg.y)), abs(dg.z)) > NEAR {\n    // (Only where the two numbers are large enough for a single sum to\n    // lose anything: in pairs a box costs the GB10 up to twice the time.)\n    x = vec3f(\n      along_ray(vec2f(o1.x, o1_lo.x), vec2f(dg.x, dg_lo.x), te, A.x),\n      along_ray(vec2f(o1.y, o1_lo.y), vec2f(dg.y, dg_lo.y), te, A.y),\n      along_ray(vec2f(o1.z, o1_lo.z), vec2f(dg.z, dg_lo.z), te, A.z));\n  }\n  x = clamp(x, blo, bhi);\n  if outside {\n    if lo.x >= lo.y && lo.x >= lo.z {\n      x.x = select(bhi.x, blo.x, forward.x);\n    } else if lo.y >= lo.z {\n      x.y = select(bhi.y, blo.y, forward.y);\n    } else {\n      x.z = select(bhi.z, blo.z, forward.z);\n    }\n  }\n  let tv = (select(blo, bhi, forward) - x) * inv;\n  let span = max(min(min(tv.x, tv.y), tv.z), 0.0);\n  let D = dg * span;\n  thin = THIN / max(span, 1e-20);\n  let prog = word & 0xfffffffu;\n//COARSE:   // The floor's map (lit/ground.wgsl) in the desktop viewer: a box smaller than\n//COARSE:   // a texel holds the surface as near as the map can say, where nothing cuts it.\n//COARSE:   // A ray straight up a lead screw's thread solved every box of it, and the map\n//COARSE:   // waited 7 ms for a dozen such rays.\n//COARSE:   let side = f32(bsz.x) * I.unit.xyz;\n//COARSE:   let texel = ground_map.half / 128.0;\n//COARSE:   if I.unit.w == 0.0 && dot(side, side) < texel * texel && all(lit.slice.xyz == vec3f(0.0)) {\n//COARSE:     best = t0 + te;\n//COARSE:     res = Hit(best, 0.0, 0.0, 1.0, i32(prog), i32(ii));\n//COARSE:     return true;\n//COARSE:   }\n  let w0 = geo_word(prog);\n  // A thread can be fitted (a Boolean sweep over several surfaces), or\n  // marched inline or in a separate pass. Never fill an unowned/refused\n  // cell, a deforming window, a cut, or the view from inside a body.\n  if FAST_F32 && EYE_RAY && !SEAM_WALLS && outside && came_in > 0.0 && all(cap_n == vec3f(0.0)) {\n    var detail = (w0 & 63u) > 1u;\n    if (w0 & 0xffffu) == 512u {\n//Q:       detail = (geo_word(prog + 1u) & 0x80000000u) != 0u;\n//K:       let id = geo_word(prog + 1u);\n//K:       detail = (id & 0x80000000u) != 0u && changing_mine(id & 0x7fffffffu);\n    }\n    if detail && tiny_cell(ii, bsz.x, t0 + te, d, lo, prog) {\n//K:       changing_at.w = -1.0;\n      return true;\n    }\n  }\n//K:   if (w0 & 0xffffu) == 512u && (geo_word(prog + 1u) & 0x80000000u) != 0u {\n//K:     // A box of a part drawn from its formula (src/shapes.rs): the formula,\n//K:     // made shader code, marched here in the walk (`changing_cross`), so the\n//K:     // ray stops at its first crossing. Refused by the work bound, `halt`\n//K:     // says so and the body is walked again.\n//K:     let rec = prog;\n//K:     // (The first box past the cut: marched as come into from outside so\n//K:     // a sample inside material at its start can report the cut.\n//K:     // One another group's pass marches is that pass's to say.)\n//K:     let capped = cap_pending;\n//K:     cap_pending = false;\n//K:     if capped && clip_t >= best {\n//K:       return false;\n//K:     }\n//K:     // (A box of a formula another group's pass marches: passed here.)\n//K:     if !changing_mine(geo_word(rec + 1u) & 0x7fffffffu) {\n//K:       return false;\n//K:     }\n//K:     let pm = I.lo.xyz + (A + x) * I.unit.xyz;\n//K:     let md = dg * I.unit.xyz;\n//K:     let far = max(best - (t0 + te), 0.0);\n//K:     // A zero search distance still tests the start for a cap. Keep the\n//K:     // box's end so shallow-cap confirmation uses the right formula.\n//K:     let search = select(min(span, far), span, capped);\n//K:     // (A ray that starts inside the body's bounds, `came_in == 0`, may already be in solid\n//K:     // material when it crosses an internal brick face — e.g. flying inside a belt; only\n//K:     // treat brick faces as `entered` surface seams when the ray entered from outside the\n//K:     // body's bounds or on a slice cap, so interior rays step cleanly to the true exit wall.)\n//K:     cross_begin(rec, pm, md, search, (outside && (!EYE_RAY || came_in > 0.0) && seam && !seam_walls) || capped, far);\n//K:     cross_tin = t0 + te;\n//K:     loop {\n//K:       if cross_turn() {\n//K:         break;\n//K:       }\n//K:     }\n//K:     if capped && cross_started_in && cross_result == 0.0 && halt == 0u {\n//K:       if changing_unsure { unsure_from = min(unsure_from, clip_t); }\n//K:       changing_at.w = -1.0;\n//K:       return cap_hit(ii, rec);\n//K:     }\n//K:     if capped && changing_defer { defer_from = min(defer_from, clip_t); }\n//K:     return cross_end(ii, d);\n//K:   }\n//Q:   if (w0 & 0xffffu) == 512u && (geo_word(prog + 1u) & 0x80000000u) != 0u {\n//Q:     // A box of a part drawn from its formula, marched in a pass of its\n//Q:     // own (lit/formula_walk.wgsl): noted, and the walk goes on as far as\n//Q:     // the next such box.\n//Q:     // (The first box past the cut is marched as come into from outside\n//Q:     // and marked: in material at its start, the hit is the cut's.)\n//Q:     // (See `//K:` above: an eye ray starting inside the body's bounds does not treat\n//Q:     // internal brick faces as `entered` surface seams, preventing inside-belt voxel tearing.)\n//LIVE:     // (None of the part where the ray goes through it now: passed, the ray outside the part there.)\n//LIVE:     if f_empty(ii, bmin, bsz.x, x - blo, D) {\n//LIVE:       cap_pending = false;\n//LIVE:       return false;\n//LIVE:     }\n//Q:     park_offer(ii, prog, t0 + te, I.lo.xyz + (A + x) * I.unit.xyz, span, (outside && (!EYE_RAY || came_in > 0.0) && seam && !seam_walls) || cap_pending, cap_pending);\n//Q:     cap_pending = false;\n//Q:     return false;\n//Q:   }\n  if (w0 & 0xffffu) == 512u {\n//AO:     if (geo_word(prog + 1u) & 0x80000000u) != 0u {\n//AO:       // The same cap test as the inline march. A formula the ray can\n//AO:       // pay for needs the interpreter, so retry that pixel in full.\n//AO:       let capped = cap_pending;\n//AO:       cap_pending = false;\n//AO:       if !(capped && clip_t >= best) {\n//AO:         halt = select(STOPPED, DEFER, (w0 >> 16u) <= budget - spent);\n//AO:       }\n//AO:     }\n//GROUND:     // Only approximate a static surface on an uncut floor. A time window can\n//GROUND:     // precede the part, and a slice can keep empty space inside a cell.\n//GROUND:     if I.unit.w == 0.0 && all(lit.slice.xyz == vec3f(0.0)) && (geo_word(prog + 1u) & 0x80000000u) != 0u && t0 + te < best {\n//GROUND:       best = t0 + te;\n//GROUND:       res = Hit(best, 0.0, 0.0, 1.0, i32(prog), i32(ii));\n//GROUND:       return true;\n//GROUND:     }\n    return false; // (a refused box where none marches it: passed)\n  }\n  var near = 1e30;\n  if SEAM_WALLS && seam_walls {\n    // (Come in through the body's bounds: nothing of it is before.)\n    let k = select(select(2u, 1u, lo.y >= lo.z), 0u, lo.x >= lo.y && lo.x >= lo.z);\n    let face = x[k] + A[k];\n    if face != 0.0 && face != I.n[k] {\n      // (Past the window, WIN before the box, at least.)\n      near = max(SEAM_NEAR / max(span, 1e-20), 2.0 * WIN);\n    }\n  }\n  let s = solve_w0(prog, w0, x, D, outside && seam, near);\n  if CAN_CAP && cap_pending && halt == 0u {\n    // (The first box past the cut: in material where the ray begins in it,\n    // the ray began in the body's material.)\n    cap_pending = false;\n    if start_in {\n      return cap_hit(ii, prog);\n    }\n  }\n  if s > 2.0 {\n    return false;\n  }\n  let t = t0 + te + s * span;\n  if t >= best {\n    return false;\n  }\n  best = t;\n  if NEED_NORMAL && DEFER_NORMAL {\n    win_need_normal = true;\n    win_which = which;\n    win_h = x + D * s;\n    win_leaving = leaving;\n    res = Hit(t, 0.0, 0.0, 0.0, i32(prog), i32(ii));\n  } else if NEED_NORMAL {\n    let g = slope_of(which, x + D * s);\n    var nw = I.m0.xyz * g.x + I.m1.xyz * g.y + I.m2.xyz * g.z;\n    let len = length(nw);\n    if len > 0.0 {\n      nw = nw / len;\n      if (dot(nw, d) > 0.0) != leaving {\n        nw = -nw;\n      }\n    } else {\n      nw = -normalize(d);\n    }\n    res = Hit(t, nw.x, nw.y, nw.z, i32(prog), i32(ii));\n  } else {\n    res = Hit(t, 0.0, 0.0, 0.0, i32(prog), i32(ii));\n  }\n  return true;\n}\n\n// The ray began in the material of body `ii` at the cut: its hit is there.\nfn cap_hit(ii: u32, cell: u32) -> bool {\n  best = clip_t;\n  res = Hit(clip_t, cap_n.x, cap_n.y, cap_n.z, i32(cell), i32(ii));\n  win_need_normal = false;\n  return true;\n}\n\n// The normal of a hit on a rod of a strand (strands.rs), which turns by `lo.w - 1` towards its -y from end to end:\n// turned as the bend it stands for is there.\nfn bent(ii: u32, n: vec3f, t: f32, d: vec3f) -> vec3f {\n  let I = &insts[ii];\n  let turn = I.lo.w - 1.0;\n  if turn <= 0.0 {\n    return n;\n  }\n  let along = (I.m0.w + dot(I.m0.xyz, ray_from + d * t)) / I.n.x - 0.5;\n  return normalize(n + normalize(I.m0.xyz) * (dot(n, normalize(I.m1.xyz)) * turn * along));\n}\n\n// The normal of a box's hit (try_box) put off to the walk's end\n// (`DEFER_NORMAL`): the same numbers as try_box's own.\nfn finish_normal(d: vec3f) {\n  if !DEFER_NORMAL || !win_need_normal || res.inst < 0 {\n    return;\n  }\n  win_need_normal = false;\n  let I = &insts[u32(res.inst)];\n  let g = slope_of(win_which, win_h);\n  var nw = I.m0.xyz * g.x + I.m1.xyz * g.y + I.m2.xyz * g.z;\n  let len = length(nw);\n  if len > 0.0 {\n    nw = nw / len;\n    if (dot(nw, d) > 0.0) != win_leaving {\n      nw = -nw;\n    }\n  } else {\n    nw = -normalize(d);\n  }\n  nw = bent(u32(res.inst), nw, res.t, d);\n  res = Hit(res.t, nw.x, nw.y, nw.z, res.cell, res.inst);\n}\n\n// The ray is followed a slice of distance at a time, every body within the\n// slice before any body beyond it. A body's bounds say where its boxes\n// may be, not where they are: followed a body at a time, a ray walked\n// right through the first body whose bounds it was in, far past the wall\n// another body had for it a few millimetres on, and most of a close-up's\n// time went on boxes behind its picture (README, \"Light frames\").\n// (As they start, a body is followed whole: a program that goes through\n// the bodies its own way, as the lit frame does, need not know of slices.)\nvar<private> slice_from: f32 = 0.0;\nvar<private> slice_to: f32 = 1e30;\nvar<private> cut: u32;       // how many bodies' walks were cut at the slice's end\n\n// Where a ray is inside a node of the instances' tree: in and out.\n//K: // A box of a part drawn from its formula (try_box), its march done:\n//K: // true where what it found is the ray's hit (`res`, its normal given by\n//K: // `changing_normal` once the walk is done). Refused by the work bound,\n//K: // `halt` says so and the body is walked again.\n//K: var<private> cross_tin: f32;\n//K: fn cross_end(ii: u32, d: vec3f) -> bool {\n//K:   let s = cross_result;\n//K:   let rec = cb_rec;\n//K:   let span = cb_span;\n//K:   if changing_unsure && s >= 0.0 {\n//K:     unsure_from = min(unsure_from, cross_tin);\n//K:   }\n//K:   if cross_band >= 0.0 && s >= 0.0 {\n//K:     band_from = min(band_from, cross_tin + cross_band);\n//K:   }\n//K:   if changing_defer && s >= 0.0 {\n//K:     // (Left by the quick march to a later round's proving one: nothing\n//K:     // past it is wanted, a hit there would not be the answer.)\n//K:     defer_from = min(defer_from, cross_tin);\n//K:     best = min(best, defer_from);\n//K:   }\n//K:   if s < 0.0 || s > 1.0 {\n//K:     return false;\n//K:   }\n//K:   // (The depth, its rounding carried: unsure past DEPTH_ROUNDING.)\n//K:   let dd = depth_of(cross_tin, cross_hit);\n//K:   let t = dd.x;\n//K:   if t >= best {\n//K:     return false;\n//K:   }\n//K:   if dd.y > DEPTH_ROUNDING {\n//K:     unsure_from = min(unsure_from, t);\n//K:   }\n//K:   best = t;\n//K:   res = Hit(t, 0.0, 0.0, 1.0, i32(rec), i32(ii));\n//K:   win_need_normal = false;\n//K:   changing_at = vec4f(cb_p + cb_md * cross_hit, t);\n//K:   changing_rec = rec;\n//K:   return true;\n//K: }\n//K: // Where the hit of a part drawn from its formula is (the body's\n//K: // millimetres) and how far: try_box.\n//E: //K: @group(0) @binding(18) var<storage, read_write> kcarry: array<vec2f>;\n//K: var<private> changing_at: vec4f = vec4f(0.0, 0.0, 0.0, -1.0);\n//K: var<private> changing_rec: u32 = 0xffffffffu;\n//K: // The ray's hit, if a part drawn from its formula's (try_box), given its\n//K: // normal: the formula's slope there, turned out of its body. Once a walk\n//K: // is done, by whoever wants it.\n//K: fn changing_normal(d: vec3f) {\n//K:   if res.cell != i32(changing_rec) || res.inst < 0 || res.t != changing_at.w {\n//K:     return;\n//K:   }\n//K:   let rec = u32(res.cell);\n//K:   let I = &insts[u32(res.inst)];\n//K:   let g = changing_slope(geo_word(rec + 1u) & 0x7fffffffu, changing_at.xyz, geo_word(rec + 2u)).yzw * I.unit.xyz;\n//K:   var nw = I.m0.xyz * g.x + I.m1.xyz * g.y + I.m2.xyz * g.z;\n//K:   let len = length(nw);\n//K:   if len > 0.0 {\n//K:     nw = nw / len;\n//K:   } else {\n//K:     nw = -normalize(d);\n//K:   }\n//K:   res = Hit(res.t, nw.x, nw.y, nw.z, res.cell, res.inst);\n//K: }\n\nfn reach(node: u32, eye: vec3f, winv: vec3f) -> vec2f {\n  let nd = tlas_node(node);\n  let ta = (nd.lo - eye) * winv;\n  let tb = (nd.hi - eye) * winv;\n  let lo = min(ta, tb);\n  let hi = max(ta, tb);\n  return vec2f(max(max(max(lo.x, lo.y), lo.z), 0.0), min(min(hi.x, hi.y), hi.z));\n}\n\nfn pair_sum3(x: vec2f, y: vec2f, z: vec2f) -> vec2f {\n  return pair_add(pair_add(x, y), z);\n}\n\n// A row of a matrix (a pair a number) times the ray's direction: a pair.\nfn pair_dot(m: vec3f, m_lo: vec3f, d: vec3f) -> vec2f {\n  return pair_sum3(pair_times(vec2f(m.x, m_lo.x), d.x), pair_times(vec2f(m.y, m_lo.y), d.y), pair_times(vec2f(m.z, m_lo.z), d.z));\n}\n\n// pair_add with a zero pair on either side. Adding zero loses no\n// high bits in two_sum, but the low part still needs renormalizing.\nfn add_zero(p: vec2f) -> vec2f {\n  return tidy(rnd(p.x + 0.0), rnd(p.y + 0.0));\n}\n\n// Transform a ray using both halves of the instance matrix. Test all\n// off-diagonal terms for exact zero, ignoring only the sign bit.\nfn map_ray(ii: u32, d: vec3f) -> mat3x2f {\n  let I = &insts[ii];\n  let off = bitcast<vec2u>(I.m0.yz) | bitcast<vec2u>(I.m1.xz) | bitcast<vec2u>(I.m2.xy);\n  let low = bitcast<vec2u>(I.s0.yz) | bitcast<vec2u>(I.s1.xz) | bitcast<vec2u>(I.s2.xy);\n  if any(((off | low) << vec2u(1u)) != vec2u(0u)) {\n    return mat3x2f(\n      pair_dot(I.m0.xyz, I.s0.xyz, d),\n      pair_dot(I.m1.xyz, I.s1.xyz, d),\n      pair_dot(I.m2.xyz, I.s2.xyz, d));\n  }\n  // Match (x + y) + z: the x and y products pass through both sums,\n  // the z product only through the last.\n  let x = pair_times(vec2f(I.m0.x, I.s0.x), d.x);\n  let y = pair_times(vec2f(I.m1.y, I.s1.y), d.y);\n  let z = pair_times(vec2f(I.m2.z, I.s2.z), d.z);\n  return mat3x2f(\n    add_zero(add_zero(x)),\n    add_zero(add_zero(y)),\n    add_zero(z));\n}\n\nfn oct_half_mask(h: u32) -> u32 {\n  let m0 = select(0u, 0x00330033u, (h & 1u) != 0u);\n  let m1 = select(0u, 0x00cc00ccu, (h & 2u) != 0u);\n  let m2 = select(0u, 0x33003300u, (h & 4u) != 0u);\n  let m3 = select(0u, 0xcc00cc00u, (h & 8u) != 0u);\n  return m0 | m1 | m2 | m3;\n}\n\nfn rank64(mlo: u32, mhi: u32, bit: u32) -> u32 {\n  let mask = (1u << (bit & 31u)) - 1u;\n  let word = select(mhi, mlo, bit < 32u);\n  return countOneBits(word & mask) + select(0u, countOneBits(mlo), bit >= 32u);\n}\n\n// Decode an occupied slot. Solid and transparent walks use the same brick format.\nfn brick_child(cur_word: u32, cur_mlo: u32, cur_mhi: u32, bit: u32) -> u32 {\n  let cur_node = cur_word & 0x3fffffffu;\n  let packed = (cur_word & 0x40000000u) != 0u;\n  let rank = rank64(cur_mlo, cur_mhi, bit);\n  // Fetch the child or the packed node's header in one read across lanes.\n  var kid = tree_at(cur_node + 2u + select(rank, 0u, packed));\n  if packed {\n    let om = kid;\n    if (om & 0x600u) != 0u {\n      let psh = (om >> 9u) - 1u;\n      let per_w_mask = (32u >> psh) - 1u;\n      let idx_w = om & 15u;\n      let pw = tree_at(cur_node + 3u + (rank >> (5u - psh)));\n      let pi = (pw >> ((rank & per_w_mask) << psh)) & ((1u << (1u << psh)) - 1u);\n      kid = tree_at(cur_node + 3u + idx_w + pi);\n    } else if (om & 256u) == 0u {\n      let oct = ((bit >> 1u) & 1u) | ((bit >> 2u) & 2u) | ((bit >> 3u) & 4u);\n      if ((om >> oct) & 1u) != 0u {\n        kid = tree_at(cur_node + 3u + countOneBits(om & ((1u << oct) - 1u)));\n      } else {\n        let rlo = cur_mlo & ~oct_half_mask(om & 15u);\n        let rhi = cur_mhi & ~oct_half_mask((om >> 4u) & 15u);\n        kid = tree_at(cur_node + 3u + countOneBits(om & 255u) + rank64(rlo, rhi, bit));\n      }\n    } else {\n      kid = tree_at(cur_node + 3u);\n    }\n  }\n  return kid;\n}\n\n// Pick the first face crossed, preferring x then y on ties. Keep the axis\n// as a mask so neither walk needs to index the cell coordinates dynamically.\nstruct BrickExit {\n  t: f32,\n  axis: vec3<bool>,\n  next: i32,\n  limit: i32,\n  changed: u32,\n}\nfn brick_exit(tv: vec3f, c: vec3i, next: vec3i, top: vec3i) -> BrickExit {\n  let y = tv.y < tv.x;\n  let xy = select(tv.x, tv.y, y);\n  let z = tv.z < xy;\n  let old = select(select(c.x, c.y, y), c.z, z);\n  let nw = select(select(next.x, next.y, y), next.z, z);\n  let limit = select(select(top.x, top.y, y), top.z, z);\n  return BrickExit(select(xy, tv.z, z), vec3<bool>(!y & !z, y & !z, z), nw, limit, u32(old ^ nw));\n}\n\n// Each lane owns one column beside its scene stack. The solid and clear\n// walks use it in turn, saving a parent only when descending from it.\n// Where the formula interpreter needs that space, keep the path private.\nvar<private> f_lane: u32 = 0u;\nvar<workgroup> brick_nodes: array<u32, select(1u, GROUP_SIZE * BRICK_DEPTH, STACK_SHARED)>;\n\n// One instance: step through its tree of 4 x 4 x 4 blocks, front to back,\n// from where the slice starts to where it ends.\nfn instance(ii: u32, d: vec3f) {\n  let I = &insts[ii];\n//CACHE:   if ground_reuse && I.lo.w == 0.0 { return; }\n  // The ray in the body's grid units, direction and eye: as pairs at rest,\n  // in singles alone in a moving picture's passes (`FAST_F32`), whose boxes\n  // are then met only to the rounding of large numbers.\n  var dg: vec3f;\n  var og: vec3f;\n  var dx: vec2f;\n  var dy: vec2f;\n  var dz: vec2f;\n  var og_lo: vec3f;\n  if FAST_F32 {\n    dg = vec3f(dot(I.m0.xyz, d), dot(I.m1.xyz, d), dot(I.m2.xyz, d));\n    og = vec3f(I.m0.w, I.m1.w, I.m2.w);\n    if (!EYE_RAY || cam.eye.w > 0.0) && any(ray_from != vec3f(0.0)) {\n      og += vec3f(dot(I.m0.xyz, ray_from), dot(I.m1.xyz, ray_from), dot(I.m2.xyz, ray_from));\n    }\n  } else {\n    // First the bounds in singles, padded past anything their rounding\n    // could move them (the eye 71 m off, a ray along a face): a ray they\n    // miss, the pairs below miss too, and costs none of their work.\n    let dg_f = vec3f(dot(I.m0.xyz, d), dot(I.m1.xyz, d), dot(I.m2.xyz, d));\n    var og_f = vec3f(I.m0.w, I.m1.w, I.m2.w);\n    let m_l1 = vec3f(dot(abs(I.m0.xyz), vec3f(1.0)), dot(abs(I.m1.xyz), vec3f(1.0)), dot(abs(I.m2.xyz), vec3f(1.0)));\n    var from_pad = vec3f(0.0);\n    if (!EYE_RAY || cam.eye.w > 0.0) && any(ray_from != vec3f(0.0)) {\n      og_f += vec3f(dot(I.m0.xyz, ray_from), dot(I.m1.xyz, ray_from), dot(I.m2.xyz, ray_from));\n      from_pad = 1e-5 * m_l1 * (abs(ray_from.x) + abs(ray_from.y) + abs(ray_from.z));\n    }\n    let pad_base = vec3f(1e-4) * (abs(og_f) + I.n.xyz + vec3f(1.0)) + from_pad;\n    // (Along an axis the ray all but runs beside, its bounds say nothing of\n    // when it comes in: only whether it is between them, below.)\n    let np = abs(dg_f) > 1e-4 * m_l1;\n    let inv_f = select(vec3f(1.0), vec3f(1.0) / dg_f, np);\n    let ta_f = (-pad_base - og_f) * inv_f;\n    let tb_f = (I.n.xyz + pad_base - og_f) * inv_f;\n    let lo_f = select(vec3f(-1e30), min(ta_f, tb_f), np);\n    let hi_f = select(vec3f(1e30), max(ta_f, tb_f), np);\n    let t0_f = max(max(max(max(lo_f.x, lo_f.y), lo_f.z), 0.0), max(slice_from, clip_t)) * 0.999;\n    let t1_f = min(min(hi_f.x, hi_f.y), hi_f.z) * 1.001;\n    if !(t1_f > t0_f) || t0_f >= best {\n      return;\n    }\n    let t_bound = max(min(t1_f, best), 0.0);\n    let pad_p = pad_base + 2e-4 * m_l1 * t_bound;\n    if any(!np & ((og_f < -pad_p) | (og_f > I.n.xyz + pad_p))) {\n      return;\n    }\n    zero = bitcast<u32>(I.anchor.w);\n    // (The eye, and from it to where this ray starts.)\n    var ex = vec2f(I.m0.w, I.s0.w);\n    var ey = vec2f(I.m1.w, I.s1.w);\n    var ez = vec2f(I.m2.w, I.s2.w);\n    let dir = map_ray(ii, d);\n    dx = dir[0];\n    dy = dir[1];\n    dz = dir[2];\n    if (!EYE_RAY || cam.eye.w > 0.0) && any(ray_from != vec3f(0.0)) {\n      let offset = map_ray(ii, ray_from);\n      ex = pair_add(ex, offset[0]);\n      ey = pair_add(ey, offset[1]);\n      ez = pair_add(ez, offset[2]);\n    }\n    dg = vec3f(dx.x, dy.x, dz.x);\n    dg_lo = vec3f(dx.y, dy.y, dz.y);\n    og = vec3f(ex.x, ey.x, ez.x);\n    og_lo = vec3f(ex.y, ey.y, ez.y);\n  }\n  let inv = safe_inv(dg);\n  let ta = -og * inv;\n  let tb = (I.n.xyz - og) * inv;\n  let lo = min(ta, tb);\n  let hi = max(ta, tb);\n  // (From where this slice starts, if the body was come into before it.)\n  let came_in = max(max(max(lo.x, lo.y), lo.z), 0.0);\n  let t0 = max(max(came_in, slice_from), clip_t);\n  let t1 = min(min(hi.x, hi.y), hi.z);\n  // (Distances from a far eye are only good to their seventh digit: a ray\n  // that by them just misses the bounds is walked all the same, and the\n  // boxes' own tests, which are exact, say what it meets.)\n  if !(t1 * 1.000001 > t0) || t0 >= best {\n    return;\n  }\n  if CAN_CAP {\n    // (Cut inside the body's bounds: the first box met says whether the cut\n    // is in its material.)\n    cap_pending = capping && clip_t > came_in;\n  }\n  entered_insts += u32(came_in >= slice_from);\n  // The point the walk starts from: t0 along the ray, to its last digit.\n  var o1: vec3f;\n  if FAST_F32 {\n    o1 = og + dg * t0;\n  } else {\n    let px = pair_add(vec2f(og.x, og_lo.x), pair_times(dx, t0));\n    let py = pair_add(vec2f(og.y, og_lo.y), pair_times(dy, t0));\n    let pz = pair_add(vec2f(og.z, og_lo.z), pair_times(dz, t0));\n    o1 = vec3f(px.x, py.x, pz.x);\n    o1_lo = vec3f(px.y, py.y, pz.y);\n  }\n  let forward = dg >= vec3f(0.0);\n  let top = vec3i(I.n.xyz);\n  var lvl = I.depth - 1u;\n  var ns: array<u32, BRICK_DEPTH>;\n  var cur_word = I.root;\n  var cur_mlo = tree_at(cur_word & 0x3fffffffu);\n  var cur_mhi = tree_at((cur_word & 0x3fffffffu) + 1u);\n  var t = 0.0;\n  var c = clamp(vec3i(floor(o1)), vec3i(0), top - 1) & vec3i(~((1 << (2u * lvl)) - 1));\n//LIVE:   // (A slot of the block that holds none of the part now is passed as one never held.)\n//LIVE:   var live = f_live(ii, lvl, c);\n  // Gather occupied slots before decoding them, then leaves before solving\n  // them. Rays can reach each stage together after different numbers of\n  // empty slots or descents. A zero size starts a block without advancing.\n  var guard = 0u;\n  var bmin = vec3i(0);\n  var bsz = vec3i(0);\n  loop {\n    var kid: u32;\n    loop {\n      var bit: u32;\n      loop {\n        if bsz.x != 0 {\n          let sh = 2u * lvl;\n          // On to whatever lies past this box or empty slot.\n          let far = vec3f(bmin) + select(vec3f(0.0), vec3f(bsz), forward);\n          let tv = (far - o1) * inv;\n          let face = brick_exit(tv, c, bmin + select(vec3i(-1), bsz, forward), top);\n          let te = face.t;\n          if ((!CAN_CAP || !cap_pending) && t0 + te >= best) || te >= t1 - t0 {\n            return;\n          }\n          if t0 + te >= slice_to {\n            cut++; // the rest of this body is a later slice's\n            return;\n          }\n          t = max(t, te);\n          if u32(face.next) >= u32(face.limit) {\n            return;\n          }\n          // Two bits per axis select the slot. Only a change above those\n          // bits leaves this block and needs the common ancestor.\n          if (face.changed >> (sh + 2u)) != 0u {\n            lvl = firstLeadingBit(face.changed) >> 1u;\n            if STACK_SHARED {\n              cur_word = brick_nodes[lvl * GROUP_SIZE + f_lane];\n            } else {\n              cur_word = ns[lvl];\n            }\n            let next_node = cur_word & 0x3fffffffu;\n            cur_mlo = tree_at(next_node);\n            cur_mhi = tree_at(next_node + 1u);\n          }\n          if bsz.x != (1 << sh) {\n            // A box wider than a slot: the ray may leave it from another\n            // slot than the one it was found in.\n            c = clamp(vec3i(floor(o1 + dg * t)), bmin, bmin + bsz - 1);\n          }\n          c = select(c, vec3i(face.next), face.axis);\n          c = c & vec3i(~((1 << (2u * lvl)) - 1));\n//LIVE:           if (face.changed >> (sh + 2u)) != 0u {\n//LIVE:             live = f_live(ii, lvl, c);\n//LIVE:           }\n        }\n        if guard >= MAXSTEPS {\n          steps += 1u << 20u; // ran out of steps: counted, shown as a miss\n          return;\n        }\n        guard++;\n        steps++;\n        if !spend(1u) {\n          return; // out of work: the ray is drawn again with more\n        }\n        let sh = 2u * lvl;\n        let s = (vec3u(c) >> vec3u(sh)) & vec3u(3u);\n        bit = s.x | (s.y << 2u) | (s.z << 4u);\n        var held = (((select(cur_mhi, cur_mlo, bit < 32u)) >> (bit & 31u)) & 1u) != 0u;\n//LIVE:         held = held && (((select(live.y, live.x, bit < 32u)) >> (bit & 31u)) & 1u) != 0u;\n        bmin = c;\n        bsz = vec3i(1 << sh);\n        if held {\n          break;\n        }\n      }\n      kid = brick_child(cur_word, cur_mlo, cur_mhi, bit);\n      if (kid & 0x80000000u) == 0u {\n        break;\n      }\n      // A smaller block: go in where the ray now is.\n      if STACK_SHARED {\n        brick_nodes[lvl * GROUP_SIZE + f_lane] = cur_word;\n      } else {\n        ns[lvl] = cur_word;\n      }\n      lvl -= 1u;\n      cur_word = kid & 0x7fffffffu;\n      let next_node = cur_word & 0x3fffffffu;\n      cur_mlo = tree_at(next_node);\n      cur_mhi = tree_at(next_node + 1u);\n      let p = vec3i(floor(o1 + dg * t));\n      c = clamp(p, c, c + bsz - 1) & vec3i(~((1 << (2u * lvl)) - 1));\n//LIVE:       live = f_live(ii, lvl, c);\n      bsz = vec3i(0);\n    }\n    bsz = vec3i(1 << ((kid >> 28u) & 7u));\n    bmin = c & ~(bsz - vec3i(1));\n    if try_box(ii, kid, bmin, o1, t0, came_in, dg, inv, d) {\n      return; // boxes come front to back: the first hit is the nearest\n    }\n    if halt != 0u {\n      return; // (the box not paid for: the walk stops at it)\n    }\n  }\n}\n\n// (//E: the frame's own entry point; a program with another leaves it out.)\n//E: @compute @workgroup_size(8, 8)\n//E: fn main(@builtin(global_invocation_id) gid: vec3u) {\n//E:   if gid.x >= cam.width || gid.y >= cam.height {\n//E:     return;\n//E:   }\n//E:   let i = gid.y * cam.width + gid.x;\n//E:   let px = (2.0 * (f32(gid.x) + 0.5) / f32(cam.width) - 1.0) * cam.aspect * cam.scale;\n//E:   let py = (1.0 - 2.0 * (f32(gid.y) + 0.5) / f32(cam.height)) * cam.scale;\n//E:   let dd = cam.fwd.xyz + cam.right.xyz * px + cam.up.xyz * py;\n//E:   let d = dd * (1.0 / sqrt(dot(dd, dd)));\n//E:   best = 1e30;\n//E:   unsure_from = 1e30;\n//E:   band_from = 1e30;\n//E:   res = Hit(3.4028234663852886e38, 0.0, 0.0, 0.0, -1, -1);\n//E: //K:   // (Parts drawn from their formula are marched a group of formulas a\n//E: //K:   // pass (shapes.rs `Moving::groups`, main.rs): each pass walks every\n//E: //K:   // body, marches only its group's boxes, and starts from what the\n//E: //K:   // passes before it found: the nearest hit, where a box was left\n//E: //K:   // unsure, where a band began. The last one's answer is the ray's.)\n//E: //K:   if K_GROUP > 0u {\n//E: //K:     let h = hits[i];\n//E: //K:     if h.cell >= 0 {\n//E: //K:       res = h;\n//E: //K:       best = h.t;\n//E: //K:     }\n//E: //K:     unsure_from = kcarry[i].x;\n//E: //K:     band_from = kcarry[i].y;\n//E: //K:   }\n//E:   // The instances: a small tree of their bounds, the nearer child first\n//E:   // (by where the ray comes into each), gone through once a slice. A slice starts where the last ended and\n//E:   // is SLICE_GROW times as deep (the first: SLICE cells, from the first\n//E:   // bounds the ray comes to). Where at most one body was cut at the end\n//E:   // of the last, nothing competes with it until the next bounds start:\n//E:   // the slice's depth is counted from there. A hit inside a finished\n//E:   // slice is the nearest: every body has been followed that far.\n//E:   let eye = cam.eye.xyz;\n//E:   let winv = safe_inv(d);\n//E:   var stack: array<u32, TREE_STACK>;\n//E:   slice_from = 0.0;\n//E:   slice_to = 0.0;\n//E:   var deep = SLICE * lay.cell;\n//E:   for (var slice = 0u; slice < 64u; slice++) {\n//E:     cut = 0u;\n//E:     var next = 1e30; // the nearest bounds that start beyond this slice\n//E:     var sp = 0u;\n//E:     var node = 0u;\n//E:     // (The whole tree's bounds first; then every node is reached through\n//E:     // its parent, which has looked at its bounds.)\n//E:     let all = reach(0u, eye, winv);\n//E:     var go = all.y * 1.000001 >= all.x && all.x < best && all.y >= slice_from;\n//E:     if go && all.x >= slice_to {\n//E:       next = all.x;\n//E:       go = false;\n//E:     }\n//E:     while go {\n//E:       let nd = tlas_node(node);\n//E:       if nd.b == 0xffffffffu {\n//E:         instance(nd.a, d);\n//E:       } else {\n//E:         // Both children: the nearer first, the other kept for later.\n//E:         let ra = reach(nd.a, eye, winv);\n//E:         let rb = reach(nd.a + 1u, eye, winv);\n//E:         var a = ra.y * 1.000001 >= ra.x && ra.x < best && ra.y >= slice_from;\n//E:         var b = rb.y * 1.000001 >= rb.x && rb.x < best && rb.y >= slice_from;\n//E:         if a && ra.x >= slice_to {\n//E:           next = min(next, ra.x);\n//E:           a = false;\n//E:         }\n//E:         if b && rb.x >= slice_to {\n//E:           next = min(next, rb.x);\n//E:           b = false;\n//E:         }\n//E:         if a && b {\n//E:           let swap = select(rb.x < ra.x || (rb.x == ra.x && d[nd.b & 3u] < 0.0), d[nd.b & 3u] < 0.0, BY_AXIS);\n//E:           stack[sp] = nd.a + u32(!swap);\n//E:           sp++;\n//E:           node = nd.a + u32(swap);\n//E:           continue;\n//E:         } else if a || b {\n//E:           node = nd.a + u32(b);\n//E:           continue;\n//E:         }\n//E:       }\n//E:       if sp == 0u {\n//E:         break;\n//E:       }\n//E:       sp--;\n//E:       node = stack[sp];\n//E:     }\n//E:     if best <= slice_to || (cut == 0u && next >= 1e30) {\n//E:       break;\n//E:     }\n//E:     slice_from = slice_to;\n//E:     slice_to = select(next, slice_to, cut > 1u) + select(1e30, deep, slice < SLICES);\n//E:     deep *= SLICE_GROW;\n//E:   }\n//E: //K:   changing_normal(d);\n//E: //K:   if !K_LAST {\n//E: //K:     hits[i] = res;\n//E: //K:     kcarry[i] = vec2f(unsure_from, band_from);\n//E: //K:     return;\n//E: //K:   }\n//E:   // (Unsure: a hit's word with UNSURE_HIT; no hit, its instance -2.)\n//E:   band_unsure(select(1e30, res.t, res.cell >= 0), false);\n//E:   let unsure = unsure_from < 1e30 && (res.cell < 0 || unsure_from <= res.t);\n//E:   hits[i] = Hit(res.t, res.nx, res.ny, res.nz, select(res.cell, res.cell | i32(UNSURE_HIT), unsure && res.cell >= 0), select(res.inst, -2, unsure && res.cell < 0));\n//E: //S:   stats[i] = vec4u(steps, solves, entered_insts, tnodes);\n//E: }\n";
// ../viewport/src/lit/common.wgsl?raw
var common_default = "// The lit frame: what every pass of it shares. src/bin/lit.rs puts this\n// after shader.wgsl (the boxes, their solver and the walk through a body,\n// used as they are; that file's own `main` is cut off) and before one\n// pass's own file. The frame is `one`'s sharp frame (the C++ look's light.h, in git, with\n// flags mcwsg): each part's own look, clear walls, the lamp's shadow, a\n// floor, the same sky and tone curve.\n//\n// A ray is always the same question, \"what is the first surface from\n// here\", asked of the same boxes. What differs between the passes is who\n// asks: every pixel (eye), the pixels whose ray crossed a clear or ghosted\n// body's bounds (sheets), and every pixel again for its lamp ray and its\n// colour (shade). Boxes marched with a formula are the formula pass's\n// (formula_walk.wgsl).\n//\n\nstruct Lit {\n  sun: vec4f,     // towards the lamp; w: its light on a surface facing it\n  sky_e: vec4f,   // the sky's light on level ground; w: the floor's height\n  centre: vec4f,  // the scene's centre; w: how far out the floor has faded away\n  exposure: f32,\n  eps: f32,       // how far a lamp ray starts off its surface, mm\n  flags: u32,     // `one`'s: LOOKS 1, SHADOW 2, GROUND 4, QUICK 256, CLEAR 512 (clear walls and ghosts)\n  row: u32,       // pixels in a row of the list's dispatch\n  solid: u32,     // where the tree of the solid bodies' bounds starts in `tlas` (NONE: there are none)\n  clear: u32,     // and the clear and ghosted bodies' (the sheets pass's)\n  sample: u32,    // a sum of pictures (shade.wgsl): 0 none, 1 the first, k the k-th\n  spare: u32,\n  slice: vec4f,   // the cut: xyz the unit normal of the half kept, w the eye's height over it (0: no cut)\n}\n// What a pixel's ray found: the first solid surface.\nstruct G {\n  t: f32,\n  nx: f32,\n  ny: f32,\n  nz: f32,\n  inst: i32,   // -1: nothing\n  look: u32,   // which of `looks` (UNFINISHED: `F_WAITS`)\n  flags: u32,  // 1: the ray crossed a clear or ghosted body's bounds; UNFINISHED; UNSURE\n  sun: u32,    // bits 0..7: lamp visibility, 8..15: short-range AO, 16..31: blocker inst + 1\n}\n// A look as ink holds it, colour already linear.\nstruct Look {\n  base: vec3f,\n  metal: f32,\n  rough: f32,\n  clear: f32,\n  spare: vec2f,\n}\n// The light a look gives of itself, its colour's times: bits 12..24 of its\n// seventh number (`spare.x`, looks.rs `Finish`), in 64ths.\nfn glow_of(finish: u32) -> f32 {\n  return f32(finish >> 12u) * (1.0 / 64.0);\n}\n// What the clear walls and ghosts in front of a pixel do to it: the light\n// they send towards the eye, how they tint what is behind, and the nearest\n// one (a clear wall's or a ghost's: what a pick takes where nothing solid is\n// behind).\nstruct Veil {\n  glare: vec3f,\n  front_t: f32,\n  tint: vec3f,\n  front_inst: i32, // -1: no face. Bit 30: the nearest face is unsure. Bit 29: the nearest face leaves material.\n}\nconst VEIL_EXIT: u32 = 0x20000000u;\n\nconst SHADOW: u32 = 2u;\nconst GROUND: u32 = 4u;\nconst CLEAR: u32 = 512u;\n// The sun buffer's low byte holds the lamp result, the next byte holds\n// short-range occlusion (ao.wgsl), and the upper 16 bits hold the previous\n// shadow blocker instance + 1 (0 = none) for moving-frame reuse (lamp.wgsl).\nconst LAMP_MASK: u32 = 255u;\nconst AO_SHIFT: u32 = 8u;\nconst BLOCKER_SHIFT: u32 = 16u;\nconst BLOCKER_MAX: u32 = 65535u;\n\n@group(0) @binding(20) var<uniform> lit: Lit;\n@group(0) @binding(21) var<storage, read_write> gbuf: array<G>;\n// Per placed body (packed in `tables` at `lay.irec`): x bit 0: clear, bit 1: ghosted; y: its look.\n// Looks packed in `tables` at `lay.looks`.\nconst GHOSTED: u32 = 2u;\n\nfn irec_at(i: u32) -> vec4u {\n  return tables[(lay.irec >> 2u) + i];\n}\nfn look_at(i: u32) -> Look {\n  let b = (lay.looks >> 2u) + 2u * i;\n  let p = tables[b];\n  let q = tables[b + 1u];\n  return Look(bitcast<vec3f>(p.xyz), bitcast<f32>(p.w), bitcast<f32>(q.x), bitcast<f32>(q.y), bitcast<vec2f>(q.zw));\n}\n\n// Which pixels a submission draws, and the work each may do (README,\n// \"Bounded submissions\"): a band of rows (`listed` 0: rows y0 to y0 + rows),\n// or `listed` pixels of `todo` from y0 (pixels the round before left).\n//\n// Every unit of work a submission's rays do is paid for, before it is\n// done, out of the submission's `pool`: a pass's group of 64 pixels takes\n// `first` units for each of them when it begins (one ask of the pool for\n// the group), a ray that would pass its own climbs a ladder (`more`, 0:\n// none) a step at a time while the pool lasts, and what the group's rays\n// were given and did not use is given back when the last of them is done\n// (one more). Refused, the pixel is marked (G.flags UNFINISHED: later\n// passes leave it) and put on `left` for the next round; past the ladder's\n// top it is marked and counted, not drawn. The formula pass's marches are\n// paid for out of the same pool (formula_march.wgsl `changing_pay`), and the\n// paint by its formula's steps (shade.wgsl). So a submission's work is at most the pool and the little\n// a pixel does uncounted (draw.rs `Model::draw`, lit/mod.rs `Ladder::most`),\n// whatever the rays. Unbounded (`first` all ones) for a program that does\n// not bound its submissions.\nstruct Round {\n  y0: u32,\n  rows: u32,\n  listed: u32,\n  first: u32,\n  more: vec4u,\n  pool: u32,\n  shares: u32,  // the pool in this many shares\n  spare: vec2u,\n}\n// `spare.x`: the formula walk's parity (bit 0), native-only shade flags\n// (`ROUND_GBUF_READY`, `ROUND_DEFER_SHADE`), and the browser's switches\n// (web/src/layout.ts `ROUND_*`; never set by the window): a moving picture's eye's\n// crossings closed coarser (cross_sampling.wgsl `cross_fast`), and, moving\n// and at rest alike, the clear walls in one layer (sheets.wgsl `one_layer`).\n// `spare.y`: LOD.\n// (A picture's ghosts drawn without their formulas, lit/sheets.wgsl `film_box`: a browser's slow one, and the window's till\n// the shaders that march them are made.)\n// (Bits 1 to 6: a moving picture's clear walls and ghosts traced a pixel in each block of 1, 2 or 4 pixels a side, its\n// logarithm in two bits, then which pixel, two for x and two for y: sheets.wgsl `sheets_tiled`, veil_fill.wgsl.)\n// (A browser's first picture, before the passes that draw what a clear part's own paint and formulas give are made:\n// lit/sheets.wgsl `all_here`.)\nconst ROUND_ALL_HERE: u32 = 0x04000000u;\nconst ROUND_FILM: u32 = 0x08000000u;\nconst ROUND_GBUF_READY: u32 = 0x10000000u;\nconst ROUND_DEFER_SHADE: u32 = 0x20000000u;\nconst ROUND_FAST_CROSS: u32 = 0x40000000u;\nconst ROUND_ONE_LAYER: u32 = 0x80000000u;\n@group(0) @binding(40) var<uniform> round: Round;\n@group(0) @binding(41) var<storage, read> todo: array<u32>;\n// [0]: pixels left for the next round; [1]: the most work one ray did;\n// [2]: the work done, in sixteens; [3]: pixels not drawn (past the\n// ladder's top); [4]: shade deferred (1 when ROUND_DEFER_SHADE skipped shade); [5..9): steps given, a step of\n// the ladder each; [9]: the tiles the eye's pass listed for the clear walls'\n// (eye.wgsl, down from the end of the buffer); [10]: groups the pool refused (counted\n// where asked, but [0] and [3]); [11]: pixels whose eye's ray has an\n// unsure answer, [12]: lamp rays taken as stopped on an unsure answer\n// (shapes.rs `changing_cross`); [13] pixels left to the next round not for\n// want of work (shader.wgsl DEFER, the formula pass's `leave_for_later`, of\n// those in [0]); [14] pieces of boxes the formula pass's quick march left to\n// its proving march; [15]: painted pixels a shade without paint left to\n// `shade_paint` (shade.wgsl `//Y:`, a browser's alone: from [80], as its\n// `left` holds no pixel for a later round); [16..80): the pool given out, in 64\n// shares (a group draws on the share its number hashes to: a million rays\n// adding to one word wait for each other); then from [80] the pixels left.\n@group(0) @binding(42) var<storage, read_write> left: array<atomic<u32>>;\n// A measurement (frame.rs `counting`, src/bin/profile): a pass's rays and\n// their work added up at `b` (0 the eye's, 16 the clear walls', 32 the\n// lamp's): rays, steps through trees, boxes solved, bodies entered, (none),\n// solves of 2 to 4 surfaces and of 5 or more, rays that ran out of work,\n// and the most steps and solves one invocation took.\nconst UNFINISHED: u32 = 4u;\nconst UNSURE: u32 = 8u;   // (a G's flag: its hit is an unsure answer: shapes.rs `changing_cross`)\nconst SHARES: u32 = 64u;\nconst LEFT_AT: u32 = 16u + SHARES;\nconst PAINTED: u32 = 15u;\nvar<private> spent_before: u32;  // (counted work: where this ray's began)\n// The group's: the share of the pool it draws on, whether its rays' first\n// units were given, what its rays give back, and how many are done.\nvar<workgroup> g_share: u32;\nvar<workgroup> g_given: u32;\nvar<workgroup> g_back: atomic<u32>;\nvar<workgroup> g_done: atomic<u32>;\nvar<private> began: bool;\n\n// `n` units from the group's share of the pool, or false and nothing taken.\nfn take(n: u32) -> bool {\n  let at = g_share;\n  if atomicAdd(&left[at], n) + n > round.pool / max(round.shares, 1u) {\n    atomicSub(&left[at], n);\n    return false;\n  }\n  return true;\n}\n\n// A pass's group begins, every thread of it before any leaves: one of them\n// asks the pool for every thread's first units.\nvar<private> f_spill_tid: u32 = 0u;\nfn begin_group(index: u32, group: u32) {\n  f_lane = index;\n  if !BOUNDED {\n    return;\n  }\n  if index == 0u {\n    g_share = 16u + ((group * 2654435761u) >> 26u) % max(round.shares, 1u);\n    g_given = u32(round.first == 0xffffffffu || take(GROUP_SIZE * round.first));\n    atomicStore(&g_back, 0u);\n    atomicStore(&g_done, 0u);\n    if g_given == 0u && lit.spare != 0u {\n      atomicAdd(&left[10], 1u);\n    }\n  }\n  workgroupBarrier();\n  began = false;\n}\n\n// A thread of the group done, every one of them once: what it was given\n// and did not use (all its first units, where it did no counted work) is\n// added up, and the last thread done gives the group's back to the pool.\n// (No barrier: threads done early leave the GPU to others.)\nfn end_group() {\n  if !BOUNDED {\n    return;\n  }\n  var back = select(0u, round.first, g_given != 0u);\n  if began {\n    back = select(0u, budget - spent, budget >= spent);\n  }\n  atomicAdd(&g_back, back);\n  if atomicAdd(&g_done, 1u) == GROUP_SIZE - 1u && round.first != 0xffffffffu {\n    let all = atomicLoad(&g_back);\n    if all > 0u {\n      atomicSub(&left[g_share], all);\n    }\n  }\n}\n\n// The pixel thread `gid` draws this round, or none (x beyond the picture).\n// A list's 64 a group are taken in turn: neighbours in the list are\n// neighbours on the screen, mostly.\nfn pixel_of(gid: vec3u) -> vec2u {\n  if !BOUNDED || round.listed == 0u {\n    let y = gid.y + round.y0;\n    if gid.x >= cam.width || gid.y >= round.rows || y >= cam.height {\n      return vec2u(0xffffffffu, 0u);\n    }\n    return vec2u(gid.x, y);\n  }\n  let k = (gid.x >> 3u) * 64u + gid.y * 8u + (gid.x & 7u);\n  if k >= round.listed {\n    return vec2u(0xffffffffu, 0u);\n  }\n  // (Bit 31: what a pixel carries to this round: lit/formula_walk.wgsl.)\n  let p = todo[round.y0 + k] & 0x7fffffffu;\n  return vec2u(p % cam.width, p / cam.width);\n}\n\n// The most a pixel's rays may do on step `t` of the ladder.\nfn budget_at(t: u32) -> u32 {\n  if t == 0u {\n    return round.first;\n  }\n  return round.more[t - 1u];\n}\n\n// A ray's work in this pass begun: nothing done, its first units to do,\n// if its group was given them (else it asks for them, at its first step).\nfn begin_work() {\n  halt = 0u;\n  if !BOUNDED {\n    return;\n  }\n  if began && round.first != 0xffffffffu {\n    let rem = select(0u, budget - spent, budget >= spent);\n    if rem > 0u {\n      atomicAdd(&g_back, rem);\n    }\n  }\n  spent = 0u;\n  tier = 0u;\n  spent_before = 0u;\n  budget = select(select(0u, round.first, !began && g_given != 0u), 0xffffffffu, round.first == 0xffffffffu);\n  began = true;\n}\n\n// The ladder has a step above step `t`.\nfn has_more(t: u32) -> bool {\n  return t < 4u && round.more[t] > budget_at(t);\n}\n\n// Past its budget: its first units (where its group was not given them)\n// or the next step of the ladder, if the pool has it.\nfn promote() -> bool {\n  var level = budget_at(tier);\n  var up = 0u;\n  if budget >= level {\n    if !has_more(tier) {\n      return false;\n    }\n    level = round.more[tier];\n    up = 1u;\n  }\n  if !take(level - budget) {\n    return false;\n  }\n  if lit.spare != 0u {\n    atomicAdd(&left[5u + min(tier, 3u)], 1u);\n  }\n  tier += up;\n  budget = level;\n  return true;\n}\n\n// Count the ray's work where asked. The formula march reports each piece\n// to its box's answer buffer and leaves the pixel itself to the settle pass.\nfn count_work() {\n  if lit.spare != 0u {\n    atomicMax(&left[1], spent);\n    atomicAdd(&left[2], (spent - spent_before + 15u) >> 4u);\n  }\n}\n\n// Mark pixel `i` unfinished and queue it for a later round (or tally it if past the ladder's top).\nfn leave_pixel(i: u32) {\n  gbuf[i].flags |= UNFINISHED;\n  if halt == DEFER {\n    // (Left by the quick march: the next round's proving march draws it.)\n    atomicAdd(&left[13], 1u);\n    let k = atomicAdd(&left[0], 1u);\n    atomicStore(&left[LEFT_AT + k], i);\n  } else if BOUNDED {\n    if !has_more(tier) {\n      atomicAdd(&left[3], 1u);\n    } else {\n      let k = atomicAdd(&left[0], 1u);\n      atomicStore(&left[LEFT_AT + k], i);\n    }\n  }\n}\n\n// The ray's work done. A ray that ran out is marked and put on the next\n// round's list, or only counted if it is past the ladder's top.\nfn end_work(i: u32) {\n  if BOUNDED {\n    count_work();\n  }\n  if ran_out() {\n    // The composite also needs this when paint ran out and left image[i]\n    // unwritten. A later round traces the pixel afresh.\n    leave_pixel(i);\n  }\n}\n\n// eye.w is zero for a pinhole, or the distance to the plane whose scale\n// stays fixed in parallel projection. Keep hit distances relative to each\n// pixel's origin, and instance transforms relative to the shared camera.\nvar<private> pixel_origin: vec3f;\n\nfn pixel_dir(p: vec2u) -> vec3f {\n  let px = (2.0 * (f32(p.x) + 0.5) / f32(cam.width) - 1.0) * cam.aspect * cam.scale;\n  let py = (1.0 - 2.0 * (f32(p.y) + 0.5) / f32(cam.height)) * cam.scale;\n  if cam.eye.w > 0.0 {\n    // The jitter and tile centre in fwd move the origin, never the direction.\n    let x = px + dot(cam.fwd.xyz, cam.right.xyz);\n    let y = py + dot(cam.fwd.xyz, cam.up.xyz);\n    pixel_origin = (cam.right.xyz * x + cam.up.xyz * y) * cam.eye.w;\n    return normalize(cross(cam.up.xyz, cam.right.xyz));\n  }\n  let dd = cam.fwd.xyz + cam.right.xyz * px + cam.up.xyz * py;\n  return dd * (1.0 / sqrt(dot(dd, dd)));\n}\n\nfn no_hit() -> Hit {\n  return Hit(3.4028234663852886e38, 0.0, 0.0, 0.0, -1, -1);\n}\n\n// The placed bodies of one kind whose bounds a ray meets, one at a time,\n// nearer first (shader.wgsl's own loop over the scene's tree, here over the\n// tree that starts at `root`: the solid bodies' or the clear ones'. A ray\n// meets one kind, never both: light passes clear walls, and the eye's ray\n// notes them apart). `leaves_from` starts it (a root of NONE: a tree with\n// nothing in it, which the walk leaves at once); `next_leaf` gives the next\n// placed body whose bounds overlap the ray (from `o`, the same each call)\n// from `near` to `reach`, or -1, and where that overlap begins in `leaf_t`.\n// (Of the ray's direction a walk keeps one over it, `inv`, whose signs are\n// its own.)\n// A child's bounds are met with its parent, and the walk goes on into the\n// nearer with it in hand, neither read nor met again; the farther is kept\n// (`stack`: its index alone) and read and met again once popped, which is\n// cheaper than carrying where the ray comes into it (a stack of pairs cost\n// Apple's M4 a third of a millisecond in the eye's pass). `node`: where a walk\n// stopped (past its budget, or the root not yet begun) goes on, read and\n// met again.\nstruct Leaves {\n  inv: vec3f,\n  sp: u32,\n  node: u32,\n  stack: array<u32, TREE_STACK>,\n}\nvar<private> leaf_t: f32;\nconst NONE: u32 = 0xffffffffu;\n// The walk's way back up in the group's memory, a column a thread\n// (`STACK_SHARED`: where the formulas' registers leave room). A thread's\n// own array, indexed as it runs, is kept in device\n// memory on Apple's M4, and the walk's every push and pop went there.\nvar<workgroup> g_stack: array<u32, STACK_WORDS>;\nfn stack_push(w: ptr<function, Leaves>, v: u32) {\n  if STACK_SHARED {\n    g_stack[(*w).sp * GROUP_SIZE + (f_lane & (GROUP_SIZE - 1u))] = v;\n  } else {\n    (*w).stack[(*w).sp] = v;\n  }\n  (*w).sp++;\n}\nfn stack_pop(w: ptr<function, Leaves>) -> u32 {\n  (*w).sp--;\n  if STACK_SHARED {\n    return g_stack[(*w).sp * GROUP_SIZE + (f_lane & (GROUP_SIZE - 1u))];\n  }\n  return (*w).stack[(*w).sp];\n}\nfn leaves_from(w: ptr<function, Leaves>, root: u32, d: vec3f) {\n  (*w).inv = safe_inv(d);\n  leaves_again(w, root);\n}\n// The same walk's ray (its `inv` kept) through another tree.\nfn leaves_again(w: ptr<function, Leaves>, root: u32) {\n  (*w).sp = 0u;\n  (*w).node = root;\n}\nfn box_entry_normal(lo: vec3f, d: vec3f) -> vec3f {\n  if lo.x >= lo.y && lo.x >= lo.z {\n    return vec3f(select(-1.0, 1.0, d.x < 0.0), 0.0, 0.0);\n  }\n  if lo.y >= lo.z {\n    return vec3f(0.0, select(-1.0, 1.0, d.y < 0.0), 0.0);\n  }\n  return vec3f(0.0, 0.0, select(-1.0, 1.0, d.z < 0.0));\n}\n// Where a ray from `o` (`inv`: one over its direction) comes into a node's\n// bounds and leaves them.\nfn node_span(o: vec3f, inv: vec3f, nd: TNode) -> vec2f {\n  let ta = (nd.lo - o) * inv;\n  let tb = (nd.hi - o) * inv;\n  let lo = min(ta, tb);\n  let hi = max(ta, tb);\n  return vec2f(max(max(max(lo.x, lo.y), lo.z), 0.0), min(min(hi.x, hi.y), hi.z));\n}\n// The same along a walk: a moving picture's (`FAST_F32`) in one multiply-add\n// a slab, with `noi` = -o * inv worked once a walk; a resting one's exactly\n// as `node_span`.\nfn walk_span(o: vec3f, noi: vec3f, inv: vec3f, nd: TNode) -> vec2f {\n  if FAST_F32 {\n    let ta = fma(nd.lo, inv, noi);\n    let tb = fma(nd.hi, inv, noi);\n    let lo = min(ta, tb);\n    let hi = max(ta, tb);\n    return vec2f(max(max(max(lo.x, lo.y), lo.z), 0.0), min(min(hi.x, hi.y), hi.z));\n  }\n  return node_span(o, inv, nd);\n}\n// Whether a ray in bounds from s.x to s.y is in them between near and reach\n// (allowing for the same far-eye rounding as the body's own bounds test).\nfn span_meets(s: vec2f, near: f32, reach: f32) -> bool {\n  return s.y >= s.x && s.x < reach && (s.y >= near || s.y * 1.000001 >= near);\n}\n\n// (-2: the ray's work is past its budget; asked again after `more_work`,\n// it goes on where it stopped. -3: sub-pixel hierarchical LOD proxy node hit\n// updated `res` and tightened `best` without descending its subtree.)\nfn next_leaf(w: ptr<function, Leaves>, o: vec3f, near: f32, reach: f32, lod_rad: f32) -> i32 {\n  if near >= reach {\n    return -1;\n  }\n  // (`USE_LOD`: a pass that may be given a proxy's size, frame.rs `Switches::no_lod`.)\n  let lod = USE_LOD && lod_rad > 0.0 && !capping;\n  // (A proxy must not straddle the slice's far side, where one is set.)\n  let sliced = USE_LOD && any(lit.slice.xyz != vec3f(0.0));\n  // The node in hand (`idx`, read into `nd`): the ray meets its bounds from\n  // `span.x` to `span.y`. `held`: read and met; else to be read (NONE: the\n  // nearest kept) and met.\n  let inv = (*w).inv;\n  let noi = -o * inv;\n  var idx = (*w).node;\n  (*w).node = NONE;\n  var nd: TNode;\n  var span = vec2f(0.0);\n  var held = false;\n  let max_guard = 2u << TREE_STACK;\n  for (var guard = 0u; guard < max_guard; guard++) {\n    if !held {\n      if idx == NONE {\n        if (*w).sp == 0u {\n          return -1;\n        }\n        idx = stack_pop(w);\n      }\n      nd = tlas_node(idx);\n      span = walk_span(o, noi, inv, nd);\n      if !span_meets(span, near, reach) {\n        // (Passed: the ray's reach has since come in front of it.)\n        idx = NONE;\n        continue;\n      }\n      held = true;\n    }\n    if !spend(1u) {\n      (*w).node = idx;\n      return -2;\n    }\n    // Hierarchical LOD proxy shortcut (eye rays only): when an entire TLAS subtree\n    // (or tiny leaf) projects smaller than `lod_rad` radians and does not straddle\n    // a slice boundary (`!capping && tn > near && (slice off || tf <= reach)`),\n    // collapse it into an O(1) prefiltered proxy hit using the dominant representative\n    // instance packed in `nd.b >> 2u` (0 extra storage buffers, 0 extra VRAM).\n    // (Squared: no square root a node.)\n    if lod && span.x > near && (!sliced || span.y <= reach) {\n      let e = nd.hi - nd.lo;\n      let r = span.x * lod_rad;\n      if dot(e, e) <= r * r {\n        let rep = select(nd.b >> 2u, nd.a, nd.b == NONE);\n        let n = box_entry_normal(min((nd.lo - o) * (*w).inv, (nd.hi - o) * (*w).inv), (*w).inv);\n        best = span.x;\n        // Hit layout: (t, nx, ny, nz, cell, inst); its normal already given.\n        res = Hit(span.x, n.x, n.y, n.z, 0, i32(rep));\n        win_need_normal = false;\n        return -3;\n      }\n    }\n    if nd.b == NONE {\n      leaf_t = max(span.x, near);\n      return i32(nd.a);\n    }\n    // (What is wanted of the node in hand taken before its children are\n    // read: it is not held beside them.)\n    let kids = nd.a;\n    let axis = nd.b & 3u;\n    let ca = tlas_node(kids);\n    let cb = tlas_node(kids + 1u);\n    let sa = walk_span(o, noi, inv, ca);\n    let sb = walk_span(o, noi, inv, cb);\n    let hit_a = span_meets(sa, near, reach);\n    let hit_b = span_meets(sb, near, reach);\n    var to_b = hit_b;\n    if hit_a & hit_b {\n      // Only two hits need ordering. A negative ray along the split axis gives B the tie.\n      to_b = select(sb.x < sa.x, sb.x <= sa.x, inv[axis] < 0.0);\n      stack_push(w, kids + u32(!to_b));\n    }\n    // Into the nearer child met, in hand: neither read nor met again.\n    if hit_a | hit_b {\n      idx = kids + u32(to_b);\n      span = select(sa, sb, to_b);\n      if to_b {\n        nd = cb;\n      } else {\n        nd = ca;\n      }\n    } else {\n      idx = NONE;\n      held = false;\n    }\n  }\n  return -1;\n}\n// The first surface of the bodies of the tree at `root` along the ray from\n// `ray_from` (`res`; `best` is how far the ray reaches). `any`: the first\n// hit found ends it.\n// Past its budget, the walk asks for more in one place, at the top of its\n// loop, and a body it stopped in is walked again from its start (`redo`).\n// (Each place it is asked, and each call of a walk, is code the compiler\n// makes again: asked in three places, the passes were a quarter to twice\n// slower where no ray ran out.)\n// `walk_first`: a body to walk before the tree's (-1: none), for a ray that\n// has a guess at its hit (the eye's in a moving picture: reproj_seed.wgsl).\n// Hit there, the ray's reach is that hit before the tree is walked, and each\n// body in front is left at it; the tree's walk passes the body by.\nvar<private> walk_first: i32 = -1;\n//DEPTH: var<private> walk_limit: f32 = 1e30;\n//DEPTH: var<private> walk_accept: f32;\nfn walk_scene(d: vec3f, root: u32, any: bool) {\n  var w: Leaves;\n  leaves_from(&w, root, d);\n  walk_scene_with(&w, d, any);\n}\n// The same, its walk `w` begun (`leaves_from`) by the caller, which may walk\n// it on through another tree after (the eye's: `clear_bounds_with`).\nfn walk_scene_with(w: ptr<function, Leaves>, d: vec3f, any: bool) {\n  let o = cam.eye.xyz + ray_from;\n  // Keep lamp/shadow rays (`any`) exact so oblique shadows never stretch a proxy footprint.\n  let lod_rad = select(bitcast<f32>(round.spare.y), 0.0, any);\n  let first = walk_first;\n  var redo = first;\n  loop {\n    if halt != 0u && !more_work() {\n      return;\n    }\n    var ii = redo;\n    redo = -1;\n    if ii < 0 {\n      var reach = best;\n//DEPTH:       reach = min(reach, walk_limit);\n      ii = next_leaf(w, o, clip_t, reach, lod_rad);\n      if ii == -2 {\n        continue;\n      }\n      if ii == -3 {\n        if any {\n          return;\n        }\n        continue;\n      }\n      if ii < 0 {\n        return;\n      }\n      if ii == first {\n        continue;\n      }\n    }\n    instance(u32(ii), d);\n//DEPTH:     // A skipped body could have clipped a marginal hit and changed the\n//DEPTH:     // rest of the walk. Require the first hit to clear the margin. From\n//DEPTH:     // then on the same hit bounds both walks, so the trial is over.\n//DEPTH:     if walk_limit < 1e30 && res.cell >= 0 {\n//DEPTH:       if best + 2.0 * held(best) >= walk_accept { return; }\n//DEPTH:       walk_limit = 1e30;\n//DEPTH:     }\n    if halt != 0u {\n      redo = ii;\n    } else if any && res.cell >= 0 {\n      return;\n    }\n  }\n}\n// The ray's work is past its budget: more, if a ticket for it is left;\n// else RAN_OUT, and false.\nfn more_work() -> bool {\n  if !BOUNDED {\n    return false;\n  }\n  // (Once refused, refused: a later ask could be given what another ray\n  // just handed back, and a pixel whose walk was cut short taken as whole.)\n  if ran_out() || !promote() {\n    halt = max(halt, RAN_OUT);\n    return false;\n  }\n  halt = 0u;\n  return true;\n}\n// How far along a ray from the eye the nearest clear body's bounds begin\n// (1e30: it meets none). When `stop_first` is true, returns on the first\n// clear body overlapping `kept` (only whether any clear body lies before\n// the solid hit is needed).\n// Along the ray of walk `w` (its `inv` alone kept: the stack and node are\n// begun again here).\n// The root's bounds are met first, before the stack is touched: most of a\n// picture's rays pass every clear body by (or meet one alone), and are done\n// in a few multiplies.\nfn clear_bounds_with(w: ptr<function, Leaves>, kept: vec2f, stop_first: bool) -> f32 {\n  if lit.clear == NONE || !(kept.x < kept.y) || (lit.flags & CLEAR) == 0u {\n    return 1e30;\n  }\n  if halt != 0u && !more_work() {\n    return 1e30;\n  }\n  let o = cam.eye.xyz + pixel_origin;\n  let root = tlas_node(lit.clear);\n  let rs = node_span(o, (*w).inv, root);\n  if !span_meets(rs, kept.x, kept.y) {\n    return 1e30;\n  }\n  if root.b == NONE {\n    return max(rs.x, kept.x);\n  }\n  leaves_again(w, lit.clear);\n  var near = 1e30;\n  loop {\n    if halt != 0u && !more_work() {\n      break;\n    }\n    let k = next_leaf(w, o, kept.x, min(near, kept.y), 0.0);\n    if k == -2 {\n      continue;\n    }\n    if k < 0 {\n      break;\n    }\n    near = leaf_t;\n    if stop_first {\n      break;\n    }\n  }\n  return near;\n}\n\n// The look of the box just hit (`res`): its body's.\nfn look_of_hit() -> u32 {\n  return irec_at(u32(res.inst)).y;\n}\n\n// How far along a pixel's ray the floor is, or 1e30.\nfn floor_t(d: vec3f) -> f32 {\n  if (lit.flags & GROUND) != 0u && d.z < 0.0 {\n    let t = (lit.sky_e.w - cam.eye.z - pixel_origin.z) / d.z;\n    if t > 0.0 {\n      return t;\n    }\n  }\n  return 1e30;\n}\n\n// An sRGB colour as light.\nfn linear(c: vec3f) -> vec3f {\n  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));\n}\n\n// The sky a surface sees (never the camera): brightest overhead, a band of\n// haze at the horizon, the floor's own bounce below.\n// x to the fifth (Schlick's Fresnel) in three multiplies, not a pow's log and exp.\nfn pow5(x: f32) -> f32 {\n  let x2 = x * x;\n  return x2 * x2 * x;\n}\nfn sky(d: vec3f) -> vec3f {\n  if d.z < 0.0 {\n    return vec3f(0.30) * select(0.6, 1.0, (lit.flags & GROUND) != 0u);\n  }\n  let h = pow(1.0 - d.z, 4.0);\n  return vec3f(0.68, 0.75, 0.88) * (1.0 - h) + vec3f(1.05, 1.0, 0.95) * h;\n}\n\n// The surface a pixel shows, as the colours see it: the first solid surface\n// or the floor where that is nearer; `n` faces the eye.\nstruct Seen {\n  hit: bool,\n  ground: bool,\n  t: f32,\n  n: vec3f,\n}\n// What single precision holds a point at distance t from the eye to: four\n// of its steps there (each at most 2^-23 of t). A ray set off from a\n// surface at t is moved this much more past a clear face, and twice this\n// much more off a lit surface, or rounding can put it back on the near\n// side: at 71 m a step is 0.008 mm, and the 0.001 mm on and the 0.0004 mm\n// off (the small model's `eps`) were lost in it (tests/lit.rs, \"far, 71 m\"\n// and \"plates, 71 m\": 113 tints of 125, and 2,340 lamp answers of 29,519,\n// wrong without it). Close up it is nothing: 0.0001 mm at 100 mm.\nfn held(t: f32) -> f32 {\n  return 4.8e-7 * abs(t);\n}\nfn seen(g: G, d: vec3f) -> Seen {\n  var s = Seen(g.inst >= 0, false, g.t, vec3f(0.0, 0.0, 1.0));\n  let tg = floor_t(d);\n  if tg < 1e30 && tg < select(3.4028234663852886e38, g.t, s.hit) {\n    s = Seen(true, true, tg, vec3f(0.0, 0.0, 1.0));\n  } else if s.hit {\n    let n = vec3f(g.nx, g.ny, g.nz);\n    s.n = select(n, -n, dot(n, d) > 0.0);\n  }\n  return s;\n}\n// How far the floor has faded into the backdrop at a point `p` from the eye\n// (1: wholly, and what lights it no longer shows).\nfn faded(p: vec3f) -> f32 {\n  let q = cam.eye.xyz + p - lit.centre.xyz;\n  let f = min(1.0, sqrt(q.x * q.x + q.y * q.y) / lit.centre.w);\n  return f * f * (3.0 - 2.0 * f);\n}\n\n// The cut (lib.rs `SlicePlane`): what of a ray from `o` (from the eye, mm)\n// along `d` is in the half kept: from x to y along it (x > y: none of it).\n// (0, 1e30) where nothing is cut. The ray's height over the plane is\n// worked out from the eye (`slice.w`, in double on the CPU): at 10 m from\n// the plane's point it is still good to a single's last digit.\nfn slice_span(o: vec3f, d: vec3f) -> vec2f {\n  let n = lit.slice.xyz;\n  if all(n == vec3f(0.0)) {\n    return vec2f(0.0, 1e30);\n  }\n  let h0 = dot(o, n) + lit.slice.w;\n  let dn = dot(d, n);\n  if h0 >= 0.0 {\n    return vec2f(0.0, select(1e30, min(-h0 / dn, 1e30), dn < 0.0));\n  }\n  if dn <= 0.0 {\n    return vec2f(1e30, -1.0);\n  }\n  return vec2f(min(-h0 / dn, 1e30), 1e30);\n}\n// A walk of a ray from `o` along `d` cut to the half kept (shader.wgsl\n// `clip_t`): where it begins is set, and where it ends returned (for\n// `best`; below zero: nothing of it kept). `caps`: a ray that comes into\n// the half kept inside a body's material has its hit there, on the cut.\n// The eye and occlusion rays see caps. Lamp and clear wall rays are only\n// clipped: a lamp ray off a cut face that heads into the half kept goes\n// through the solid's own material, and is stopped by it as it should be.\nfn slice_walk(o: vec3f, d: vec3f, caps: bool) -> f32 {\n  let s = slice_span(o, d);\n  clip_t = min(s.x, 1e30);\n  capping = caps && s.x > 0.0 && s.x < 1e30;\n  cap_n = -lit.slice.xyz;\n  return s.y;\n}\n\n// How far on a thread's next item is where each group has `each` of a list\n// longer than the dispatch. A dispatch that is not told its size (D3D12's\n// indirect ones read 0) ends after a thread's first: the rest is left for\n// the next round, where a step of 0 would never end and hang the GPU.\nfn group_stride(each: u32, groups: vec3u) -> u32 {\n  let n = each * groups.x * groups.y;\n  return select(n, 0x7fffffffu, n == 0u);\n}\n";
// ../viewport/src/lit/eye.wgsl?raw
var eye_default = "// Pass 1, every pixel: the first solid surface along its ray. Clear and\n// ghosted bodies are not met, only their bounds: a pixel whose ray crossed\n// them is marked for the pass that follows it through (sheets.wgsl). A ray\n// that runs out of its round's work is marked unfinished and left for a\n// round with more (common.wgsl `Round`).\n//\n// Where parts are drawn from their formula in passes of their own (`//Q:`,\n// formula_walk.wgsl), a ray that comes to such a box waits for its march;\n// `eye_again` walks the pixels a march put back, from where they were.\n// (`//N:`: the lines for a walk that does not. `//P:`: with a moving picture's\n// body guesses from the picture before, lit/pre.rs.)\n\n//P: // The bodies to walk first (reproj_seed.wgsl; active where `cam.right.w` is set).\n//P: @group(0) @binding(32) var seeds: texture_2d<u32>;\n\n// The clear walls' pass draws a set of rows a tile of 8 x 8 pixels a group,\n// and only the tiles with a marked pixel in them (sheets.wgsl `sheets_tiled`):\n// a group of this pass is such a tile. The first of its threads whose ray\n// crossed a clear or ghosted body's bounds before what is behind lists the\n// tile (`g_tile`: listed), counted at left[9] and put down from the end of\n// `left`, clear of the pixels left for the next round (lit/mod.rs `left_words`).\nvar<workgroup> g_tile: atomic<u32>;\nvar<private> eye_clear: bool = false;\n\n@compute @workgroup_size(8, 8)\nfn eye(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {\n  if lane == 0u {\n    atomicStore(&g_tile, 0u);\n  }\n  begin_group(lane, wg.x + 65536u * wg.y);\n  if !BOUNDED {\n    // (Every thread starts after that store: `begin_group` waits for it only where work is bounded.)\n    workgroupBarrier();\n  }\n  eye_pixel(id);\n  if eye_clear && (!BOUNDED || round.listed == 0u) && atomicExchange(&g_tile, 1u) == 0u {\n    let k = atomicAdd(&left[9], 1u);\n    if LEFT_AT + cam.width * cam.height + k < arrayLength(&left) {\n      atomicStore(&left[arrayLength(&left) - 1u - k], wg.x | (wg.y << 16u));\n    }\n  }\n  end_group();\n}\nfn eye_pixel(id: vec3u) {\n  let px = pixel_of(id);\n  if px.x == 0xffffffffu {\n    return;\n  }\n  let i = px.y * cam.width + px.x;\n//Q:   fslot = slot_of(id);\n//Q:   if !BOUNDED {\n//Q:     eye_ray(i, px, false, false);\n//Q:     return;\n//Q:   }\n//Q:   var again = false;\n//Q:   if carry_in(fslot) {\n//Q:     if (fjob_flags(fslot) & F_EYE_DONE) != 0u {\n//Q:       // (Its eye's answer stands from the round before; the lamp's waits.)\n//Q:       gbuf[i].flags &= ~UNFINISHED;\n//Q:       return;\n//Q:     }\n//Q:     again = true;\n//Q:   }\n//Q:   eye_ray(i, px, again, false);\n//N:   eye_ray(i, px, false, false);\n}\n//Q: // A later round: the pixels the formula's march put back.\n//Q: @compute @workgroup_size(64)\n//Q: fn eye_again(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u, @builtin(num_workgroups) nw: vec3u) {\n//Q:   begin_group(lane, wg.x + nw.x * wg.y);\n//Q:   let slot = walk_slot(gid.x + 64u * nw.x * gid.y);\n//Q:   if slot != 0xffffffffu {\n//Q:     fslot = slot;\n//Q:     let i = pixel_at(slot);\n//Q:     eye_ray(i, vec2u(i % cam.width, i / cam.width), true, true);\n//Q:   }\n//Q:   end_group();\n//Q: }\nfn eye_ray(i: u32, px: vec2u, again: bool, later: bool) {\n  let d = pixel_dir(px);\n  begin_work();\n  ray_from = pixel_origin;\n  seam = true;\n  // (Cut: from where the ray comes into the half kept, a hit on the cut\n  // where that is in a body's material; to where it leaves it.)\n  let kept = slice_walk(ray_from, d, true);\n  best = kept;\n  unsure_from = 1e30;\n  band_from = 1e30;\n  defer_from = 1e30;\n  res = no_hit();\n  win_need_normal = false;\n  var seed = 1e30;\n//Q:   park_begin(again, later);\n//Q:   if again {\n//Q:     // (What this pass does uncounted, paid for in a round after the first.)\n//Q:     while !spend(16u) && more_work() {\n//Q:     }\n//Q:     let g = gbuf[i];\n//Q:     if g.inst >= 0 {\n//Q:       seed = g.t;\n//Q:       best = seed;\n//Q:     }\n//Q:   }\n//P:   // (A moving picture's guess, reproj_seed.wgsl: the body walked first.)\n//P:   walk_first = -1;\n//P:   if cam.right.w != 0.0 && !again && !capping {\n//P:     let raw = textureLoad(seeds, vec2i(px), 0).x;\n//P:     walk_first = select(i32(raw), i32(raw & 0xffffu) - 1, cam.right.w == 1.0);\n//P:   }\n  // (One walk for the solid bodies and, after, the clear ones' bounds: its\n  // ray's `inv` kept, one walk's state in the pass, not three.)\n  var w: Leaves;\n  leaves_from(&w, lit.solid, d);\n//DEPTH:   // A previous sample's depth can prune whole subtrees. Keep the normal\n//DEPTH:   // visit order (including ties) and give each body the real best hit.\n//DEPTH:   // Allow some room for jitter. If no hit stands clearly in front of\n//DEPTH:   // the limit, discard the trial and walk again without it.\n//DEPTH:   if lit.sample > 1u && lit.solid != NONE && cam.right.w == 0.0 && all(lit.slice.xyz == vec3f(0.0)) && bitcast<f32>(round.spare.y) == 0.0 {\n//DEPTH:     let last = gbuf[i];\n//DEPTH:     let root = tlas_node(lit.solid);\n//DEPTH:     // The tree uses world singles, the bodies a split eye. Inside 8192 mm\n//DEPTH:     // their two half-ulp errors fit within the bounds' 0.001 mm pad.\n//DEPTH:     if last.inst >= 0 && last.t > 0.0 && all(max(abs(cam.eye.xyz), max(abs(root.lo), abs(root.hi))) < vec3f(8192.0)) {\n//DEPTH:       // A crossing can precede its box by WIN of the span. Allow for\n//DEPTH:       // that on both the skipped body and the one the trial finds.\n//DEPTH:       let margin = WIN * length(root.hi - root.lo);\n//DEPTH:       walk_limit = last.t * 1.02 + margin;\n//DEPTH:       walk_accept = last.t * 1.02 - margin;\n//DEPTH:     }\n//DEPTH:   }\n//DEPTH:   loop {\n  walk_scene_with(&w, d, false);\n//DEPTH:     if walk_limit >= 1e30 { break; }\n//DEPTH:     walk_limit = 1e30;\n//DEPTH:     best = kept;\n//DEPTH:     res = no_hit();\n//DEPTH:     win_need_normal = false;\n//DEPTH:     leaves_again(&w, lit.solid);\n//DEPTH:   }\n  // (The hit's normal, put off from each box hit to the one that stands.)\n  finish_normal(d);\n//P:   walk_first = -1;\n//K:   changing_normal(d);\n  // (A box left by the quick march with nothing nearer: drawn again.)\n  if defer_from < 1e30 && (res.cell < 0 || defer_from <= res.t) && !ran_out() {\n    halt = DEFER;\n  }\n  var hit_t = select(seed, res.t, res.cell >= 0);\n  var look = 0u;\n  if res.cell >= 0 {\n    look = look_of_hit();\n  }\n  // (As far as the clear walls' pass looks: sheets.wgsl `far`. Nothing\n  // behind, 1e30: held of 1e20, which leaves it 1e30. A march can only bring\n  // the hit nearer, so bounding by the current hit errs on the side of looking.)\n  var reach = best;\n//Q:   reach = hit_t;\n  let behind = min(reach, floor_t(d));\n  let clear_far = min(kept, behind + 2e-3 + held(min(behind, 1e20)));\n  var near = 1e30;\n  // (Where a formula's march waits, every clear body's: the nearest; else\n  // only whether one is before.)\n  var stop_first = true;\n//Q:   stop_first = !(f_n > 0u || f_full);\n//Q:   if again {\n//Q:     near = fjob_load(fslot).near;\n//Q:   } else if !ran_out() {\n  near = clear_bounds_with(&w, vec2f(clip_t, clear_far), stop_first);\n//Q:   }\n  // (Marked for the clear walls' pass, its tile with it: a march can only\n  // bring the hit nearer, so a pixel that waits for one is marked no more\n  // often than its tile is listed.)\n  eye_clear = near < behind + 2e-3 + held(min(behind, 1e20));\n//Q:   if (f_n > 0u || f_full) && !ran_out() {\n//Q:     // A box of a part drawn from its formula to march first: what the\n//Q:     // walk found stands for now, the pixel waits.\n//Q:     if res.cell >= 0 || !again {\n//Q:       gbuf[i] = G(res.t, res.nx, res.ny, res.nz, res.inst, look, 0u, 0u);\n//Q:     }\n//Q:     fjob_set_near(fslot, near);\n//Q:     park(min(hit_t, kept), 0u);\n//Q:     end_work(i);\n//Q:     return;\n//Q:   }\n  var flags = 0u;\n  if eye_clear {\n    flags |= 1u;\n  }\n  // (An unsure answer of a part drawn from its formula: marked and counted.)\n  band_unsure(hit_t, false);\n  if unsure_from < 1e30 && (hit_t >= 1e30 || unsure_from <= hit_t) && !ran_out() {\n    flags |= UNSURE;\n    atomicAdd(&left[11], 1u);\n  }\n  end_work(i);\n  if ran_out() {\n    gbuf[i] = G(1e30, 0.0, 0.0, 1.0, -1, 0u, UNFINISHED, 0u);\n    return;\n  }\n//Q:   if res.cell < 0 && seed < 1e30 {\n//Q:     // (The hit a march found in a round before stands.)\n//Q:     gbuf[i].flags = flags;\n//Q:     return;\n//Q:   }\n  gbuf[i] = G(res.t, res.nx, res.ny, res.nz, res.inst, look, flags, 0u);\n}\n";
// ../viewport/src/lit/sheets.wgsl?raw
var sheets_default = "// Pass 3, the pixels whose ray crossed a clear or ghosted body's bounds\n// before whatever it hit: every clear face and every ghost's face on the\n// way, laid over what is behind them nearest first. A set of rows is drawn a\n// tile of 8 x 8 pixels a group, the tiles the eye's pass found such a pixel\n// in (eye.wgsl; `sheets_tiled`, plan_sheets.wgsl): the rest of the picture\n// starts no thread. A later round's listed pixels are `sheets`. At a clear\n// face a little light mirrors off (more at a glancing angle; the sky by\n// formula, `one`'s \"quick\" setting) and the rest goes on, tinted by its look\n// (its paint where a field gives it: `//K:`). A clear body that glows (an\n// LED's lens: looks.rs `Finish`) gives its look's colour times its glow where\n// the ray goes into it, as a solid one does where it is seen (shade.wgsl).\n// Thin sheets: no bending. A ghost's face (a body shown `InstanceMode::Ghost`,\n// common.wgsl GHOSTED) is a faint grey-blue film, stronger where it turns away\n// from the eye, so its outline reads and what is behind it shows through:\n// ghosts behind ghosts, behind clear walls and in front of them each in their\n// place, in every look (the plain look's veil holds ghosts alone). Neither\n// casts a shadow: the lamp's rays walk the solid bodies only.\n//\n// A clear body's tree is walked once, front to back, and each of its boxes\n// swept once (`sheet_walk`): every face in a box is taken from the box's one\n// list of crossings, where the first-hit walk (shader.wgsl `instance`) would\n// start again from the tree's root for each. What a face is stays that\n// walk's: the first surface of the body from 0.001 mm past the last one\n// (`one`'s numbers; more by what single precision holds the face's distance\n// to: common.wgsl `held`, 0.03 mm at 71 m), so the crossings within that\n// stretch are passed, as a walk started there would not see them. A body\n// with a box of a part drawn from its formula goes on from there a face a\n// walk (`//X:`: the march is `instance`'s).\n//\n// The nearest SHEETS_KEEP faces are kept (sixteen, each body walked for\n// SHEETS_FACES faces), nearest first, and once all are, nothing as far as the\n// farthest is looked for (`s_far`). A moving picture's are a resting one's\n// (in singles alone: `FAST_F32`), so stopping shows no layer of glass that\n// moving did not: with four kept and two a body, a competition robot's stacked and\n// pocketed polycarbonate changed 5.4% of its clear pixels as the eye stopped,\n// some by 184 of 255. A face within 0.002 mm of the last one kept of the same\n// body is the same face (a body's faces are found in order along the ray).\n//\n// A body's faces along a ray alternate, into material and out of it, so a\n// face that goes the same way as the one before it in that body is that\n// face found again, and is passed. In single precision a surface is known\n// to some tens of nanometres across it, which along a ray that meets it at\n// a glancing angle is micrometres (at 2.5 degrees, 0.1 micrometres across\n// is 2.3 along): the walk goes on 0.001 mm on, still within that, and\n// finds the same crossing a few micrometres further, past the 0.002 mm\n// that would have made it the same face. One frame of the GB300 counted\n// such a face twice in 719 of 20,216 pixels looking down a hole of the\n// test model's plate, a Radeon 8060S in 180 (tests/lit.rs, \"down\").\n@group(0) @binding(25) var<storage, read_write> veil: array<Veil>;\n\n// A ghost's film, as light: laid over the picture before its tone curve,\n// it is what the curve makes the screen's grey-blue 0.42 0.52 0.68 (shade.wgsl\n// `curve`, exposure 0.6). And how much of what is behind a face of it covers\n// where it faces the eye and where it turns away: a ray crosses a ghost\n// twice, in and out, the two the one film's 0.12 and 0.55 the window laid\n// over the picture before.\nconst FILM: vec3f = vec3f(0.19, 0.27, 0.48);\nconst FACING: f32 = 0.07;\nconst EDGE: f32 = 0.36;\n\n// Where a face `t` from the eye along `d` is in its body's millimetres (the\n// frame its paint is written in), as shade.wgsl's `body_point`.\nfn face_point(ii: u32, d: vec3f, t: f32) -> vec3f {\n  let I = &insts[ii];\n  let og = vec3f((*I).m0.w, (*I).m1.w, (*I).m2.w) + vec3f(dot((*I).m0.xyz, pixel_origin), dot((*I).m1.xyz, pixel_origin), dot((*I).m2.xyz, pixel_origin));\n  let dg = vec3f(dot((*I).m0.xyz, d), dot((*I).m1.xyz, d), dot((*I).m2.xyz, d));\n  return (*I).lo.xyz + (og + dg * t) * (*I).unit.xyz;\n}\n\n// A direction as two numbers and back (the octahedron's fold).\nfn fold(n: vec3f) -> vec2f {\n  let p = n.xy / (abs(n.x) + abs(n.y) + abs(n.z));\n  let q = (vec2f(1.0) - abs(p.yx)) * select(vec2f(-1.0), vec2f(1.0), p >= vec2f(0.0));\n  return select(p, q, n.z < 0.0);\n}\nfn unfold(p: vec2f) -> vec3f {\n  var n = vec3f(p, 1.0 - abs(p.x) - abs(p.y));\n  let back = max(-n.z, 0.0);\n  n = vec3f(n.xy - back * select(vec2f(-1.0), vec2f(1.0), n.xy >= vec2f(0.0)), n.z);\n  return normalize(n);\n}\n\n//NX: @compute @workgroup_size(8, 8)\n//NX: fn sheets(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {\n//Y:   forget_left(lane);\n//NX:   begin_group(lane, wg.x + 65536u * wg.y);\n//NX:   let px = pixel_of(id);\n//NX:   if px.x != 0xffffffffu {\n//NX:     sheets_pixel(px);\n//NX:   }\n//Y:   leave_pixels(lane);\n//NX:   end_group();\n//NX: }\n//X: // Marching clear walls run 16 threads a group so `changing_slope`'s registers fit in\n//X: // workgroup memory (`fw`, zero private scratch VRAM); each thread covers 2x2 of an 8x8 tile.\n//X: // The 4 sub-pixels share one dynamic loop so drivers do not unroll `sheets_pixel` 4x-8x.\n//X: @compute @workgroup_size(4, 4)\n//X: fn sheets(@builtin(local_invocation_id) at: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u, @builtin(num_workgroups) nw: vec3u) {\n//X:   let wg_idx = wg.x + nw.x * wg.y;\n//X:   begin_group(lane, wg_idx);\n//X:   f_spill_tid = wg_idx * 16u + lane;\n//X:   let listed = BOUNDED && round.listed != 0u;\n//X:   let tx = (cam.width + 7u) >> 3u;\n//X:   let blocks = select(tx * ((round.rows + 7u) >> 3u), (round.listed + 63u) >> 6u, listed);\n//X:   let total = blocks * 4u;\n//X:   let step_block = group_stride(4u, nw) - 3u;\n//X:   var s = wg_idx * 4u;\n//X:   while s < total {\n//X:     let g = s >> 2u;\n//X:     let sub = s & 3u;\n//X:     var q: vec3u;\n//X:     if listed {\n//X:       let local = sub * 16u + lane;\n//X:       q = vec3u(g * 8u + (local & 7u), local >> 3u, 0u);\n//X:     } else {\n//X:       q = vec3u((g % tx) * 8u + at.x * 2u + (sub & 1u), (g / tx) * 8u + at.y * 2u + (sub >> 1u), 0u);\n//X:     }\n//X:     let px = pixel_of(q);\n//X:     if px.x != 0xffffffffu {\n//X:       sheets_pixel(px);\n//X:     }\n//X:     s += select(1u, step_block, sub == 3u);\n//X:   }\n//X:   end_group();\n//X: }\n// Where the pixels a `sheets_tiled` leaves to `sheets_left` or `sheets_paint` are put in `left`: past the ones left for a\n// later round, where there are such (a browser's has none).\nfn left_at() -> u32 {\n  return LEFT_AT + select(0u, cam.width * cam.height, BOUNDED);\n}\n//Y: // A group's pixels whose ray crossed a painted clear body, or met a box drawn\n//Y: // from its formula (`sheets_trace`): how many, each's place among them, its\n//Y: // pixel index, and where they are put in `left`, all together (as\n//Y: // shade.wgsl's `//Y:` does for `shade_paint`).\n//Y: var<workgroup> wg_sheet_n: atomic<u32>;\n//Y: var<workgroup> wg_sheet_base: u32;\n//Y: var<private> sheet_k: u32 = 0xffffffffu;\n//Y: var<private> sheet_px: u32 = 0u;\n//Y: // (The window's groups' memory begins as whatever was in it: frame.rs `zero_initialize_workgroup_memory`. `begin_group`\n//Y: // waits for this.)\n//Y: fn forget_left(lane: u32) {\n//Y:   if BOUNDED && lane == 0u {\n//Y:     atomicStore(&wg_sheet_n, 0u);\n//Y:   }\n//Y: }\n//Y: fn leave_pixels(lane: u32) {\n//Y:   workgroupBarrier();\n//Y:   if lane == 0u {\n//Y:     let n = atomicLoad(&wg_sheet_n);\n//Y:     if n > 0u {\n//Y:       wg_sheet_base = atomicAdd(&left[PAINTED], n);\n//Y:     }\n//Y:   }\n//Y:   workgroupBarrier();\n//Y:   if sheet_k != 0xffffffffu {\n//Y:     atomicStore(&left[left_at() + wg_sheet_base + sheet_k], sheet_px);\n//Y:   }\n//Y: }\n//L: // The walk met a box of a part drawn from its formula, and ended there (`sheet_box`).\n//L: var<private> sheet_marches: bool = false;\n//L: var<private> sheet_marches_from: f32 = 0.0;\n//L: fn leave_box(t: f32) -> bool {\n//L:   sheet_marches = true;\n//L:   sheet_marches_from = t;\n//L:   return true;\n//L: }\n//L: // A ghost's boxes of a formula as they stand, the formula not run: one face where\n//L: // the ray comes into the first of them, that covers what a way in and a way out\n//L: // do on the whole. A moving picture's ghosts, and a resting one's past what a ray\n//L: // may run (`cross_spent`).\n//L: var<private> sheet_film: bool = false;\n//L: // Past this many pixels left to the march a picture's ghosts are all drawn so: by the\n//L: // pass that leaves them from then on, and those it had left by the march's. Or from\n//L: // the first, where the picture is drawn in bands (ROUND_FILM), alike in each.\n//L: // (The window's, whose rays are given their work a round at a time, never: at rest it marches every one.\n//L: // Till the shaders that do are made, ROUND_FILM: nothing is left to them, and what is clear but no ghost is drawn as fitted.)\n//L: fn film_alone() -> bool {\n//L:   return BOUNDED && (round.spare.x & ROUND_FILM) != 0u;\n//L: }\n//L: // Nothing left to a pass still being made (a browser's first picture: ROUND_ALL_HERE). A clear part is in its shape and\n//L: // place meanwhile: in its look's own colour where a field paints it, one face where the ray comes into a formula's boxes.\n//L: fn all_here() -> bool {\n//L:   return !BOUNDED && (round.spare.x & ROUND_ALL_HERE) != 0u;\n//L: }\n//L: fn left_most() -> u32 {\n//L:   if BOUNDED {\n//L:     return 0xffffffffu;\n//L:   }\n//L:   return select(300000u, 0u, (round.spare.x & ROUND_FILM) != 0u);\n//L: }\n//L: fn film_box(f: ptr<function, Faces>, ii: u32, t: f32, d: vec3f) -> bool {\n//L:   if s_way == -1 {\n//L:     return false;\n//L:   }\n//L:   s_way = -1;\n//L:   let across = normalize(cross(d, select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(d.z) > 0.9)));\n//L:   keep_face(f, t, 0.968 * across - 0.25 * d, ii, -1, d);\n//L:   s_along = max(s_along, t);\n//L:   s_faces++;\n//L:   return s_faces >= select(SHEETS_FACES, 1u, one_layer());\n//L: }\n// A set of rows' (`round.listed` 0): group k draws the k-th tile the eye's\n// pass listed, 65535 groups a row of the dispatch (plan_sheets.wgsl).\n//NX: @compute @workgroup_size(8, 8)\n//NX: fn sheets_tiled(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {\n//Y:   forget_left(lane);\n//NX:   begin_group(lane, wg.x + 65536u * wg.y);\n//NX:   // (Of each block of 2 x 2 pixels, or 4 x 4, one alone where `spare.x` has it so (common.wgsl): a group is 4 or 16 tiles.)\n//NX:   let coarse = select(0u, (round.spare.x >> 1u) & 3u, FAST_F32);\n//NX:   let side = 3u - coarse;\n//NX:   let block = lane & ((1u << (2u * side)) - 1u);\n//NX:   let in_tile = vec2u(((block & ((1u << side) - 1u)) << coarse) + ((round.spare.x >> 3u) & 3u), ((block >> side) << coarse) + ((round.spare.x >> 5u) & 3u));\n//NX:   let k = ((wg.x + 65535u * wg.y) << (2u * coarse)) + (lane >> (2u * side));\n//NX:   // (As eye.wgsl put it: down from the end of `left`, clear of the pixels left.)\n//NX:   if k < atomicLoad(&left[9]) && LEFT_AT + cam.width * cam.height + k < arrayLength(&left) {\n//NX:     let tile = atomicLoad(&left[arrayLength(&left) - 1u - k]);\n//NX:     let row = (tile >> 16u) * 8u + in_tile.y;\n//NX:     let px = vec2u((tile & 0xffffu) * 8u + in_tile.x, round.y0 + row);\n//NX:     if px.x < cam.width && row < round.rows && px.y < cam.height {\n//NX:       sheets_pixel(px);\n//NX:     }\n//NX:   }\n//Y:   leave_pixels(lane);\n//NX:   end_group();\n//NX: }\n//X: @compute @workgroup_size(4, 4)\n//X: fn sheets_tiled(@builtin(local_invocation_id) at: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u, @builtin(num_workgroups) nw: vec3u) {\n//X:   let wg_idx = wg.x + nw.x * wg.y;\n//X:   begin_group(lane, wg_idx);\n//X:   f_spill_tid = wg_idx * 16u + lane;\n//X:   let total = atomicLoad(&left[9]) * 4u;\n//X:   let step_tile = group_stride(4u, nw) - 3u;\n//X:   var s = wg_idx * 4u;\n//X:   while s < total {\n//X:     let k = s >> 2u;\n//X:     let sub = s & 3u;\n//X:     if LEFT_AT + cam.width * cam.height + k < arrayLength(&left) {\n//X:       let tile = atomicLoad(&left[arrayLength(&left) - 1u - k]);\n//X:       let row = (tile >> 16u) * 8u + at.y * 2u + (sub >> 1u);\n//X:       let px = vec2u((tile & 0xffffu) * 8u + at.x * 2u + (sub & 1u), round.y0 + row);\n//X:       if px.x < cam.width && row < round.rows && px.y < cam.height {\n//X:         sheets_pixel(px);\n//X:       }\n//X:     }\n//X:     s += select(1u, step_tile, sub == 3u);\n//X:   }\n//X:   end_group();\n//X: }\n//K: // The pixels a paint-free `sheets_tiled` left (`//Y:`, web/src/shader_plan.ts),\n//K: // 32 a group and packed tight: the rare clear bodies with paint (e.g. an\n//K: // electronics housing's transmission field) would otherwise give every\n//K: // unpainted clear panel the paint interpreter's registers and workgroup\n//K: // memory. Its groups are planned by `plan_paint` (plan_sheets.wgsl).\n//K: @compute @workgroup_size(32)\n//K: fn sheets_paint(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {\n//K:   let group = wg.x + 65535u * wg.y;\n//K:   begin_group(lane, group);\n//K:   let k = group * 32u + lane;\n//K:   if k < atomicLoad(&left[PAINTED]) {\n//K:     let i = atomicLoad(&left[left_at() + k]);\n//K:     sheets_pixel(vec2u(i % cam.width, i / cam.width));\n//K:   }\n//K:   end_group();\n//K: }\n//XL: // The pixels a `sheets_tiled` without the formulas left (`//Y:`), 32 a group,\n//XL: // two a thread, each body swept as those are till a box is marched and from\n//XL: // there a face a walk (`//L:`). Where a box is marched here and there among a\n//XL: // model's ghosts, every pixel of all of them would otherwise be walked face\n//XL: // by face through `instance`, with the march's registers (an M4, a robot of 899\n//XL: // parts: 316 ms a moving frame). Its groups are planned by `plan_paint`.\n//XL: @compute @workgroup_size(4, 4)\n//XL: fn sheets_left(@builtin(local_invocation_index) lane: u32,\n//XL: //XS:   @builtin(num_workgroups) nw: vec3u,\n//XL:   @builtin(workgroup_id) wg: vec3u) {\n//XL:   let group = wg.x + 65535u * wg.y;\n//XL:   begin_group(lane, group);\n//XL:   f_spill_tid = group * 16u + lane;\n//XL:   // What the ghosts' formulas may run is the picture's, shared among its pixels (a\n//XL:   // row alone, a pick's, may run it all), and nothing where they are most of a\n//XL:   // close-up (a printer's belts and wires took an M4 5.6 s): their boxes' film then.\n//XL:   let n = max(atomicLoad(&left[PAINTED]), 1u);\n//XL:   cross_film_most = select(select(min(1000000000u / n, 20000u), 20000u, round.rows <= 1u), 0u, n > left_most());\n//XL:   if BOUNDED {\n//XL:     cross_film_most = 0xffffffffu;\n//XL:   }\n//XL:   // (To the list's end, not to 2: a loop a driver could unroll is two copies of the march.)\n//XL:   var end = min(atomicLoad(&left[PAINTED]), group * 32u + 32u);\n//XL:   var k = group * 32u + lane;\n//XL: //XS:   // (As few groups as the spill buffer has room for, each in turn: on by as many again.)\n//XL: //XS:   end = atomicLoad(&left[PAINTED]);\n//XL: //XS:   let on = group_stride(32u, nw) - 16u;\n//XL:   while k < end {\n//XL:     let i = atomicLoad(&left[left_at() + k]);\n//XL:     sheets_pixel(vec2u(i % cam.width, i / cam.width));\n//XL: //XS:     k += select(0u, on - 16u, (k & 31u) >= 16u);\n//XL:     k += 16u;\n//XL:   }\n//XL:   end_group();\n//XL: }\nfn sheets_pixel(px: vec2u) {\n  let i = px.y * cam.width + px.x;\n  let g = gbuf[i];\n  if (g.flags & 1u) == 0u || (g.flags & UNFINISHED) != 0u {\n    return;\n  }\n  let d = pixel_dir(px);\n  let behind = min(select(1e30, g.t, g.inst >= 0), floor_t(d));\n  let out = sheets_trace(i, d, behind);\n//Y:   if sheet_k != 0xffffffffu {\n//Y:     return;\n//Y:   }\n  if ran_out() {\n    gbuf[i].flags = g.flags | UNFINISHED;\n    return;\n  }\n  // (Not where it stands for the pixels about it, which `fill` in veil_fill.wgsl asks.)\n  if out.front_inst < 0 && !(FAST_F32 && ((round.spare.x >> 1u) & 3u) != 0u) {\n    // (No face on the way: the pixel is as if its ray had crossed no clear\n    // body's bounds, and its veil is left unwritten and unread.)\n    gbuf[i].flags = g.flags & ~1u;\n    return;\n  }\n  veil[i] = out;\n}\n\n// The faces kept, nearest first. A face: how far, its slope (two numbers:\n// folded onto a square); what it lets through (its tint, 8 bits a colour; top\n// byte 1 where the ray goes into the body there, 0 where it leaves) or, top\n// byte 255, that it is a ghost's; a dull face's metal, roughness, how much it\n// covers and whether the ray goes into the body there (`dull`); and which\n// instance the face came from.\nstruct Faces {\n  face: array<vec3f, SHEETS_KEEP>,\n  lets: array<u32, SHEETS_KEEP>,\n  dulls: array<u32, SHEETS_KEEP>,\n  bodies: array<i32, SHEETS_KEEP>,\n  n: u32,\n}\n\n// As far as a face is wanted: what is behind (the solid surface or the\n// floor), the cut, and once SHEETS_KEEP faces are kept the farthest of them.\nvar<private> s_far: f32;\n// The body being walked: where its walk goes on from (0: its start), which\n// way its last face went (1 out of material, -1 into it, 0 none yet), and\n// how many faces it has given.\nvar<private> s_along: f32;\nvar<private> s_way: i32;\nvar<private> s_faces: u32;\n// The last face of it kept, how far (-3e38: none yet).\nvar<private> s_kept: f32;\n// The clear walls in one layer: each body's front face alone, and the nearest\n// two faces kept (`round.spare.x`'s ROUND_ONE_LAYER: the browser's `performance`\n// quality, moving and at rest alike, so stopping changes no glass). Unset (the\n// window never sets it), every layer, as ever.\nfn one_layer() -> bool {\n  return (round.spare.x & ROUND_ONE_LAYER) != 0u;\n}\n\n// A face of instance `inst` found `t` along `d`, its slope `nw` (out of\n// material) and which way it goes: kept if it is new and among the nearest.\nfn keep_face(f: ptr<function, Faces>, t: f32, nw: vec3f, inst: u32, way: i32, d: vec3f) {\n  let same = 2e-3 + 2.0 * held(t);\n  if abs(t - s_kept) < same || ((*f).n == SHEETS_KEEP && t >= (*f).face[SHEETS_KEEP - 1u].x) {\n    return;\n  }\n  var through = 0xff000000u;\n  var dull = 0u;\n  if (irec_at(inst).x & GHOSTED) == 0u {\n    let l = look_at(irec_at(inst).y);\n    var base = l.base;\n    var clear = l.clear;\n    var metal = l.metal;\n    var rough = l.rough;\n//K:     // Paint a field gives (shapes.rs `changing_paint`: the look's\n//K:     // eighth number k + 1): its colour and transmission where the\n//K:     // ray crosses, paid for first as shade.wgsl pays for it.\n//K:     _ = geo_word(0u);\n//K:     let kp = bitcast<u32>(l.spare.y);\n//K:     if kp != 0u {\n//K:       let fp = face_point(inst, d, t);\n//K:       let cost = changing_units(changing_paint_steps(kp - 1u, fp), 1u) + 8u;\n//K:       while !spend(cost) && more_work() {\n//K:       }\n//K:       if ran_out() {\n//K:         return;\n//K:       }\n//K:       let c = changing_paint(kp - 1u, fp);\n//K:       base = select(base, linear(clamp(vec3f(c[0], c[1], c[2]), vec3f(0.0), vec3f(1.0))), vec3<bool>(c[0] > -1e29, c[1] > -1e29, c[2] > -1e29));\n//K:       clear = select(clear, clamp(c[5], 0.0, 1.0), c[5] > -1e29);\n//K:       metal = select(metal, clamp(c[3], 0.0, 1.0), c[3] > -1e29);\n//K:       rough = select(rough, max(clamp(c[4], 0.0, 1.0), 0.08), c[4] > -1e29);\n//K:     }\n    // (`CLEAR_DULL` false: every clear body's look is clear enough to see\n    // through, so no face is dull.)\n    if !CLEAR_DULL || clear >= 0.3 {\n      through = pack4x8unorm(vec4f(sqrt(vec3f(clear) + base * (1.0 - clear)), 0.0)) | select(0u, 1u << 24u, way == -1);\n    } else {\n      // A region the field leaves (nearly) opaque: a faceplate, a label,\n      // an insert. Its colour kept as its square root (dark ones keep\n      // their levels in 8 bits), top byte 2.\n      through = pack4x8unorm(vec4f(sqrt(base), 0.0)) | (2u << 24u);\n      dull = pack4x8unorm(vec4f(metal, rough, 1.0 - clear / 0.3, select(0.0, 1.0, way == -1)));\n    }\n  }\n  // In its place among them: the farther ones a slot on, the farthest\n  // dropped once all are kept.\n  var j = min((*f).n, SHEETS_KEEP - 1u);\n  for (; j > 0u && (*f).face[j - 1u].x > t; j--) {\n    (*f).face[j] = (*f).face[j - 1u];\n    (*f).lets[j] = (*f).lets[j - 1u];\n    (*f).dulls[j] = (*f).dulls[j - 1u];\n    (*f).bodies[j] = (*f).bodies[j - 1u];\n  }\n  (*f).face[j] = vec3f(t, fold(nw));\n  (*f).lets[j] = through;\n  (*f).dulls[j] = dull;\n  (*f).bodies[j] = i32(inst) | select(0, i32(VEIL_EXIT), way == 1);\n  (*f).n = min((*f).n + 1u, SHEETS_KEEP);\n  s_kept = t;\n  // (All kept: nothing as far as the farthest is wanted; in one layer, the second nearest.)\n  if (*f).n == SHEETS_KEEP {\n    s_far = min(s_far, (*f).face[SHEETS_KEEP - 1u].x);\n  }\n  if one_layer() && (*f).n >= 2u {\n    s_far = min(s_far, (*f).face[1].x);\n  }\n}\n\n// One box of instance `ii`, as shader.wgsl's `try_box` comes to it (its\n// lines, to the sweep: clipped to where the body's walk goes on from), and\n// every face the ray has in it, each as `solve_w0` would find it from where\n// the last left off: its crossings are gone over once, in order, with that\n// solver's rules (in material where the ray comes in; into material and\n// still in it THIN on; out of material), and after a face those of the next\n// 0.001 mm are passed and the material asked again there. True: the walk of\n// this body ends here (out of work, `halt`; its faces all found; a box of a\n// formula).\nfn sheet_box(ii: u32, word: u32, bmin: vec3i, o1: vec3f, t0: f32, came_in: f32, dg: vec3f, inv: vec3f, d: vec3f, cut_at: f32, f: ptr<function, Faces>) -> bool {\n  let I = &insts[ii];\n  let bsz = vec3i(1 << ((word >> 28u) & 7u));\n  var A = I.anchor.xyz;\n  if I.la != 255u {\n    let asz = i32(1u << (2u * I.la));\n    A = vec3f((bmin & vec3i(~(asz - 1))) + vec3i(asz / 2));\n  }\n  var h0 = o1 - A;\n  if !FAST_F32 {\n    h0 = vec3f(rnd(o1.x - A.x), rnd(o1.y - A.y), rnd(o1.z - A.z)) + o1_lo;\n  }\n  let blo = vec3f(bmin) - A;\n  let bhi = blo + vec3f(bsz);\n  let ta = (blo - h0) * inv;\n  let tb = (bhi - h0) * inv;\n  let lo = min(ta, tb);\n  let hi = max(ta, tb);\n  var te = max(max(lo.x, lo.y), lo.z);\n  let tf = min(min(hi.x, hi.y), hi.z);\n  let clip = max(cut_at, s_along);\n  let origin = vec3f(I.m0.w, I.m1.w, I.m2.w) + vec3f(dot(I.m0.xyz, pixel_origin), dot(I.m1.xyz, pixel_origin), dot(I.m2.xyz, pixel_origin));\n  if !(tf >= max(te, clip - t0)) || t0 + te >= s_far {\n    return false;\n  }\n  let forward = dg >= vec3f(0.0);\n  let outside = te > clip - t0 || (t0 == came_in && came_in > 0.0 && clip <= came_in);\n  te = max(te, clip - t0);\n  var x = h0 + dg * te;\n  if !FAST_F32 && max(max(abs(h0.x), abs(h0.y)), abs(h0.z)) + abs(te) * max(max(abs(dg.x), abs(dg.y)), abs(dg.z)) > NEAR {\n    x = vec3f(\n      along_ray(vec2f(o1.x, o1_lo.x), vec2f(dg.x, dg_lo.x), te, A.x),\n      along_ray(vec2f(o1.y, o1_lo.y), vec2f(dg.y, dg_lo.y), te, A.y),\n      along_ray(vec2f(o1.z, o1_lo.z), vec2f(dg.z, dg_lo.z), te, A.z));\n  }\n  x = clamp(x, blo, bhi);\n  if outside {\n    if lo.x >= lo.y && lo.x >= lo.z {\n      x.x = select(bhi.x, blo.x, forward.x);\n    } else if lo.y >= lo.z {\n      x.y = select(bhi.y, blo.y, forward.y);\n    } else {\n      x.z = select(bhi.z, blo.z, forward.z);\n    }\n  }\n  let tv = (select(blo, bhi, forward) - x) * inv;\n  let span = max(min(min(tv.x, tv.y), tv.z), 0.0);\n  let D = dg * span;\n  thin = THIN / max(span, 1e-20);\n  let prog = word & 0xfffffffu;\n  let w0 = geo_word(prog);\n  if (w0 & 0xffffu) == 512u {\n//L:     // (One a formula marches: shader.wgsl `try_box`. The rest nothing draws.)\n//L:     if (geo_word(prog + 1u) & 0x80000000u) != 0u {\n//L:       if all_here() || ((FAST_F32 || sheet_film) && (irec_at(ii).x & GHOSTED) != 0u) {\n//L:         return film_box(f, ii, max(t0 + te, clip), d);\n//L:       }\n//L:       if film_alone() {\n//L:         return false;\n//L:       }\n//L:       if leave_box(t0 + te) {\n//L:         return true;\n//L:       }\n//L:     }\n    return false; // (a refused box where none marches it: passed)\n  }\n  // A box come into in material is a face into it while the ray is out of\n  // this body's material (a face on a box's side is the box before's at its\n  // end, or the next one's at its start, as rounding has it), and not once\n  // it is in; nor where the ray was in material SEAM_NEAR before a way in\n  // that is not through the body's bounds (shader.wgsl `seam_walls`: a box\n  // beside one left out as wholly in material).\n  let entered = outside && s_way != -1;\n  var near = 1e30;\n  if SEAM_WALLS {\n    let k = select(select(2u, 1u, lo.y >= lo.z), 0u, lo.x >= lo.y && lo.x >= lo.z);\n    let face = x[k] + A[k];\n    if face != 0.0 && face != I.n[k] {\n      near = max(SEAM_NEAR / max(span, 1e-20), 2.0 * WIN);\n    }\n  }\n  // (The box's surfaces and its and/or tree: `solve_w0`'s.)\n  n_atoms = w0 & 63u;\n  tabled = (w0 & 256u) != 0u;\n  if tabled && n_atoms <= 4u {\n    table = w0 >> 16u;\n    ops_at = 0u;\n    ref0 = 0u;\n    ref1 = 0u;\n    if n_atoms >= 1u {\n      ref0 = geo_word(prog + 1u);\n    }\n    if n_atoms == 2u {\n      ref1 = geo_word(prog + 2u);\n    }\n  } else if (w0 & 1024u) != 0u {\n    table = 0u;\n    ops_at = geo_word(lay.ops + (w0 >> 16u));\n    ref0 = geo_word(prog + 1u);\n    ref1 = 0u;\n  } else {\n    table = geo_word(prog + 1u);\n    ops_at = table;\n    ref0 = geo_word(prog + 2u);\n    ref1 = 0u;\n    if n_atoms == 2u {\n      ref1 = geo_word(prog + 3u);\n    }\n  }\n  from_s = -1e30;\n  from_q = 0u;\n  seam_from = near;\n  if !sweep(x, D) {\n    return true;\n  }\n  var ng = ngs;\n  var bits = negative(ng);\n  // Establish the material and any wall on entry once. Only crossings\n  // ahead of us (and the short step past a face) need the loop.\n  var state = inside(bits);\n  var wall = entered && state;\n  if SEAM_WALLS && wall && near < 1e20 {\n    wall = !inside(negative(ngs_before));\n  }\n  // (`solve_w0`'s: 0 in material where the ray comes in, 1 looking for a\n  // crossing into material or out of it, 2 into material at c, looking for\n  // the way out within THIN.)\n  var phase = select(1u, 0u, wall);\n  var c = 0.0;\n  var first = 0u;\n  var i = 0u;\n  // Skip crossings close to a face just taken. Only the signs after\n  // the last skipped crossing matter when the walk resumes.\n  var resuming = false;\n  var resume = 0.0;\n  // (A crossing a turn, and two for each face.)\n  for (var turn = 0u; turn < 320u; turn++) {\n    // A face found this turn: where, its surface, whether the ray leaves material there.\n    var hit = -1.0;\n    var which_r = 0u;\n    var out_of = false;\n    if i >= e_n && e_more {\n      // The four are used up and there are more: again, from the last.\n      from_s = e_s.w;\n      from_q = e_q.w;\n      if !sweep(x, D) {\n        return true;\n      }\n      i = 0u;\n    }\n    let have = i < e_n;\n    let s = select(select(e_s.z, e_s.w, i >= 3u), select(e_s.x, e_s.y, i == 1u), i < 2u);\n    let q = select(select(e_q.z, e_q.w, i >= 3u), select(e_q.x, e_q.y, i == 1u), i < 2u);\n    if resuming {\n      if have && s <= resume {\n        i++;\n        ng = turned(ng, (q >> 3u) | (((q >> 1u) & 3u) << 5u));\n        continue;\n      }\n      phase = 1u;\n      resuming = false;\n      let nb = negative(ng);\n      if nb != bits {\n        bits = nb;\n        state = inside(bits);\n      }\n      continue;\n    } else if phase == 2u && !(have && s - c < thin) {\n      // No way out within THIN: a wall.\n      if c >= 1.0 + WIN {\n        return false; // past this box: the next one's to report\n      }\n      hit = c;\n      which_r = surface(first >> 3u);\n    } else if phase == 0u && !(have && s < thin) {\n      // In material where the ray comes in, and still in it THIN on.\n      hit = 0.0;\n      which_r = surface(nearest);\n    } else if !have {\n      return false;\n    } else {\n      // The crossing turns its part's sign.\n      i++;\n      ng = turned(ng, (q >> 3u) | (((q >> 1u) & 3u) << 5u));\n      let nb = negative(ng);\n      if nb == bits {\n        continue;\n      }\n      bits = nb;\n    }\n    if hit < 0.0 {\n      let now = inside(bits);\n      if phase == 0u {\n        if !now { // the material ended within THIN of the way in: passed\n          state = false;\n          phase = 1u;\n        }\n        continue;\n      }\n      if phase == 2u {\n        if !now { // out again within THIN: a sheet, passed\n          phase = 1u;\n        }\n        continue;\n      }\n      if now == state {\n        continue;\n      }\n      if !state {\n        c = s;\n        first = q;\n        phase = 2u;\n        continue;\n      }\n      // The ray was in material: the way out.\n      hit = s;\n      which_r = surface(q >> 3u);\n      out_of = true;\n    }\n    // A face, `hit` of the way across the box: past it the ray is in\n    // material, or out of it.\n    state = !out_of;\n    let t = t0 + te + hit * span;\n    if t >= s_far {\n      return true;\n    }\n    s_faces++;\n    if t < cut_at {\n      s_along = max(s_along, cut_at) + 1e-3 + held(cut_at);\n    } else if out_of || s_way != -1 {\n      // (The normal is the field's slope: it points out of material. An\n      // into-material crossing always gives way -1, so skip it when already\n      // in material without reading the surface slope.)\n      let g = slope_of(which_r, x + D * hit);\n      var nw = I.m0.xyz * g.x + I.m1.xyz * g.y + I.m2.xyz * g.z;\n      let len = length(nw);\n      if len > 0.0 {\n        nw = nw / len;\n        if (dot(nw, d) > 0.0) != out_of {\n          nw = -nw;\n        }\n      } else {\n        nw = -normalize(d);\n      }\n      let way = select(-1, 1, dot(nw, d) > 0.0);\n      if way != s_way {\n        s_way = way;\n        keep_face(f, t, nw, ii, way, d);\n        if halt != 0u {\n          return true;\n        }\n      }\n      s_along = t + 1e-3 + held(t);\n    } else {\n      s_along = t + 1e-3 + held(t);\n    }\n    if s_faces >= select(SHEETS_FACES, 1u, one_layer()) {\n      return true;\n    }\n    // With no more crossings this box has no further faces.\n    if i >= e_n && !e_more {\n      return false;\n    }\n    resume = (s_along - (t0 + te)) / max(span, 1e-20);\n    if resume > 1.0 {\n      return false;\n    }\n    resuming = true;\n  }\n  return false;\n}\n\n// Instance `ii`'s faces from where its walk goes on from (`s_along`; none\n// before `cut_at`, the cut) as far as `s_far`: its tree of 4 x 4 x 4 blocks\n// stepped through once, front to back (shader.wgsl `instance`'s walk, a body\n// followed whole), each box of it given to `sheet_box`. Out of work (`halt`),\n// it is walked again from `s_along` once given more.\nfn sheet_walk(ii: u32, d: vec3f, cut_at: f32, f: ptr<function, Faces>) {\n  let I = &insts[ii];\n  let clip = max(cut_at, s_along);\n  let origin = vec3f(I.m0.w, I.m1.w, I.m2.w) + vec3f(dot(I.m0.xyz, pixel_origin), dot(I.m1.xyz, pixel_origin), dot(I.m2.xyz, pixel_origin));\n  // The ray in the body's grid units, direction and eye: as pairs at rest,\n  // in singles alone in a moving picture's (`FAST_F32`).\n  var dg: vec3f;\n  var og: vec3f;\n  var dx: vec2f;\n  var dy: vec2f;\n  var dz: vec2f;\n  var og_lo: vec3f;\n  if FAST_F32 {\n    dg = vec3f(dot(I.m0.xyz, d), dot(I.m1.xyz, d), dot(I.m2.xyz, d));\n    og = origin;\n  } else {\n    // First the bounds in singles, padded past anything their rounding\n    // could move them: a ray they miss, the pairs below miss too.\n    let dg_f = vec3f(dot(I.m0.xyz, d), dot(I.m1.xyz, d), dot(I.m2.xyz, d));\n    let og_f = origin;\n    let m_l1 = vec3f(dot(abs(I.m0.xyz), vec3f(1.0)), dot(abs(I.m1.xyz), vec3f(1.0)), dot(abs(I.m2.xyz), vec3f(1.0)));\n    let pad_base = vec3f(1e-4) * (abs(og_f) + I.n.xyz + vec3f(1.0));\n    let np = abs(dg_f) > 1e-4 * m_l1;\n    let inv_f = select(vec3f(1.0), vec3f(1.0) / dg_f, np);\n    let ta_f = (-pad_base - og_f) * inv_f;\n    let tb_f = (I.n.xyz + pad_base - og_f) * inv_f;\n    let lo_f = select(vec3f(-1e30), min(ta_f, tb_f), np);\n    let hi_f = select(vec3f(1e30), max(ta_f, tb_f), np);\n    let t0_f = max(max(max(max(lo_f.x, lo_f.y), lo_f.z), 0.0), clip) * 0.999;\n    let t1_f = min(min(hi_f.x, hi_f.y), hi_f.z) * 1.001;\n    if !(t1_f > t0_f) || t0_f >= s_far {\n      return;\n    }\n    let t_bound = max(min(t1_f, s_far), 0.0);\n    let pad_p = pad_base + 2e-4 * m_l1 * t_bound;\n    if any(!np & ((og_f < -pad_p) | (og_f > I.n.xyz + pad_p))) {\n      return;\n    }\n    zero = bitcast<u32>(I.anchor.w);\n    let dir = map_ray(ii, d);\n    dx = dir[0];\n    dy = dir[1];\n    dz = dir[2];\n    dg = vec3f(dx.x, dy.x, dz.x);\n    dg_lo = vec3f(dx.y, dy.y, dz.y);\n    let delta = map_ray(ii, pixel_origin);\n    let ex = pair_add(vec2f(I.m0.w, I.s0.w), delta[0]);\n    let ey = pair_add(vec2f(I.m1.w, I.s1.w), delta[1]);\n    let ez = pair_add(vec2f(I.m2.w, I.s2.w), delta[2]);\n    og = vec3f(ex.x, ey.x, ez.x);\n    og_lo = vec3f(ex.y, ey.y, ez.y);\n  }\n  let inv = safe_inv(dg);\n  let ta = -og * inv;\n  let tb = (I.n.xyz - og) * inv;\n  let lo = min(ta, tb);\n  let hi = max(ta, tb);\n  let came_in = max(max(max(lo.x, lo.y), lo.z), 0.0);\n  let t0 = max(came_in, clip);\n  let t1 = min(min(hi.x, hi.y), hi.z);\n  if !(t1 * 1.000001 > t0) || t0 >= s_far {\n    return;\n  }\n  // The point the walk starts from: t0 along the ray, to its last digit.\n  var o1: vec3f;\n  if FAST_F32 {\n    o1 = og + dg * t0;\n  } else {\n    let px = pair_add(vec2f(og.x, og_lo.x), pair_times(dx, t0));\n    let py = pair_add(vec2f(og.y, og_lo.y), pair_times(dy, t0));\n    let pz = pair_add(vec2f(og.z, og_lo.z), pair_times(dz, t0));\n    o1 = vec3f(px.x, py.x, pz.x);\n    o1_lo = vec3f(px.y, py.y, pz.y);\n  }\n  let forward = dg >= vec3f(0.0);\n  let top = vec3i(I.n.xyz);\n  var lvl = I.depth - 1u;\n  var ns: array<u32, BRICK_DEPTH>;\n  var cur_word = I.root;\n  var cur_mlo = tree_at(cur_word & 0x3fffffffu);\n  var cur_mhi = tree_at((cur_word & 0x3fffffffu) + 1u);\n  var t = 0.0;\n  var c = clamp(vec3i(floor(o1)), vec3i(0), top - 1) & vec3i(~((1 << (2u * lvl)) - 1));\n  // Like instance(), gather occupied slots, then leaves. A zero size\n  // starts a block without advancing.\n  var guard = 0u;\n  var bmin = vec3i(0);\n  var bsz = vec3i(0);\n  loop {\n    var kid: u32;\n    loop {\n      var bit: u32;\n      loop {\n        if bsz.x != 0 {\n          let sh = 2u * lvl;\n          // On to whatever lies past this box or empty slot.\n          let far = vec3f(bmin) + select(vec3f(0.0), vec3f(bsz), forward);\n          let tv = (far - o1) * inv;\n          let face = brick_exit(tv, c, bmin + select(vec3i(-1), bsz, forward), top);\n          let te = face.t;\n          if t0 + te >= s_far || te >= t1 - t0 {\n            return;\n          }\n          t = max(t, te);\n          if u32(face.next) >= u32(face.limit) {\n            return;\n          }\n          // As in instance(), climb only if a bit above the slot changed.\n          if (face.changed >> (sh + 2u)) != 0u {\n            lvl = firstLeadingBit(face.changed) >> 1u;\n            if STACK_SHARED {\n              cur_word = brick_nodes[lvl * GROUP_SIZE + f_lane];\n            } else {\n              cur_word = ns[lvl];\n            }\n            let next_node = cur_word & 0x3fffffffu;\n            cur_mlo = tree_at(next_node);\n            cur_mhi = tree_at(next_node + 1u);\n          }\n          if bsz.x != (1 << sh) {\n            // A box wider than a slot: the ray may leave it from another\n            // slot than the one it was found in.\n            c = clamp(vec3i(floor(o1 + dg * t)), bmin, bmin + bsz - 1);\n          }\n          c = select(c, vec3i(face.next), face.axis);\n          c = c & vec3i(~((1 << (2u * lvl)) - 1));\n        }\n        if guard >= MAXSTEPS {\n          return;\n        }\n        guard++;\n        if !spend(1u) {\n          return; // out of work: walked again with more\n        }\n        let sh = 2u * lvl;\n        let s = (vec3u(c) >> vec3u(sh)) & vec3u(3u);\n        bit = s.x | (s.y << 2u) | (s.z << 4u);\n        let held = (((select(cur_mhi, cur_mlo, bit < 32u)) >> (bit & 31u)) & 1u) != 0u;\n        bmin = c;\n        bsz = vec3i(1 << sh);\n        if held {\n          break;\n        }\n      }\n      kid = brick_child(cur_word, cur_mlo, cur_mhi, bit);\n      if (kid & 0x80000000u) == 0u {\n        break;\n      }\n      // A smaller block: go in where the ray now is.\n      if STACK_SHARED {\n        brick_nodes[lvl * GROUP_SIZE + f_lane] = cur_word;\n      } else {\n        ns[lvl] = cur_word;\n      }\n      lvl -= 1u;\n      cur_word = kid & 0x7fffffffu;\n      let next_node = cur_word & 0x3fffffffu;\n      cur_mlo = tree_at(next_node);\n      cur_mhi = tree_at(next_node + 1u);\n      let p = vec3i(floor(o1 + dg * t));\n      c = clamp(p, c, c + bsz - 1) & vec3i(~((1 << (2u * lvl)) - 1));\n      bsz = vec3i(0);\n    }\n    bsz = vec3i(1 << ((kid >> 28u) & 7u));\n    bmin = c & ~(bsz - vec3i(1));\n    if sheet_box(ii, kid, bmin, o1, t0, came_in, dg, inv, d, cut_at, f) {\n      return;\n    }\n  }\n}\n\nfn sheets_trace(i: u32, d: vec3f, behind: f32) -> Veil {\n  // As far as what is behind: the solid surface or the floor.\n  s_far = 1e20;\n  if behind < 1e30 {\n    s_far = behind + 2e-3 + held(behind);\n  }\n  // (Cut: the faces in the half kept, none on the cut itself.)\n  let kept = slice_span(pixel_origin, d);\n  s_far = min(s_far, kept.y);\n  var out = Veil(vec3f(0.0), 1e30, vec3f(1.0), -1);\n  if kept.x >= s_far {\n    return out;\n  }\n  begin_work();\n//XL:   cross_spent = u32(cross_film_most == 0u);\n//Y:   sheet_film = film_alone() || atomicLoad(&left[PAINTED]) > left_most();\n  var faces: Faces;\n  seam_walls = true;\n  ray_from = pixel_origin;\n  // (Where a march of a part drawn from its formula was left unsure, or\n  // passed a band, nearest along the ray of every body's: `//X:`.)\n  unsure_from = 1e30;\n  band_from = 1e30;\n  defer_from = 1e30;\n  var w: Leaves;\n  leaves_from(&w, lit.clear, d);\n  // (Past its budget the walk asks for more in one place, and the body it\n  // stopped in is walked on from its last face: common.wgsl `walk_scene`.)\n  var redo = -1;\n  loop {\n    if halt != 0u && !more_work() {\n      break;\n    }\n    var ii = redo;\n    redo = -1;\n    if ii < 0 {\n      ii = next_leaf(&w, cam.eye.xyz + pixel_origin, kept.x, s_far, 0.0);\n      if ii == -2 {\n        continue;\n      }\n      if ii < 0 {\n        break;\n      }\n//Y:       // Painted clear body: leave this pixel to `sheets_paint` (preserving gbuf[i].flags).\n//Y:       let ir = irec_at(u32(ii));\n//Y:       if !film_alone() && !all_here() && (ir.x & GHOSTED) == 0u && bitcast<u32>(look_at(ir.y).spare.y) != 0u {\n//Y:         sheet_k = atomicAdd(&wg_sheet_n, 1u);\n//Y:         sheet_px = i;\n//Y:         return out;\n//Y:       }\n      s_along = 0.0;\n      s_way = 0;\n      s_faces = 0u;\n      s_kept = -3e38;\n    }\n//NX:     sheet_walk(u32(ii), d, kept.x, &faces);\n//Y:     if sheet_marches {\n//Y:       sheet_k = atomicAdd(&wg_sheet_n, 1u);\n//Y:       sheet_px = i;\n//Y:       return out;\n//Y:     }\n//XL:     sheet_marches = false;\n//XL:     sheet_film = cross_spent > cross_film_most;\n//XL:     sheet_walk(u32(ii), d, kept.x, &faces);\n//XL:     if !sheet_marches {\n//XL:       if halt != 0u {\n//XL:         redo = ii;\n//XL:       }\n//XL:       continue;\n//XL:     }\n//XL:     // (A ghost is a faint film: its crossings are wanted to a part of a pixel, not to 0.1 µm.\n//XL:     // Never 0, the eye in its first box: that is a body whose march has no bound. The window's\n//XL:     // are marched as a clear wall's are: only a picture at rest marches them.)\n//XL:     cross_film = select(0.0, max(0.2 * cam.scale / f32(cam.height) * select(sheet_marches_from, cam.eye.w, cam.eye.w > 0.0), 1e-3), !BOUNDED && (irec_at(u32(ii)).x & GHOSTED) != 0u);\n//X:     // Formula-marching clear walls walk every face through `instance` alone (fitted and\n//X:     // formula boxes alike), avoiding compiling both `sheet_walk` and `instance` in one shader.\n//X:     for (; s_faces < select(SHEETS_FACES, 1u, one_layer()); s_faces++) {\n//X:       // (A box come into in material is a face into it while the ray is\n//X:       // out of this body's material, and not once it is in.)\n//X:       seam = s_way != -1;\n//X:       clip_t = max(kept.x, s_along);\n//X:       best = s_far;\n//X:       res = no_hit();\n//X:       instance(u32(ii), d);\n//X:       changing_normal(d);\n//X:       if halt != 0u || res.cell < 0 {\n//X:         break;\n//X:       }\n//X:       let t = res.t;\n//X:       if t < kept.x {\n//X:         s_along = max(s_along, kept.x) + 1e-3 + held(kept.x);\n//X:         continue;\n//X:       }\n//X:       // (The normal is the field's slope: it points out of material.)\n//X:       let nw = vec3f(res.nx, res.ny, res.nz);\n//X:       let way = select(-1, 1, dot(nw, d) > 0.0);\n//X:       if way != s_way {\n//X:         s_way = way;\n//X:         keep_face(&faces, t, nw, u32(ii), way, d);\n//X:         if halt != 0u {\n//X:           break;\n//X:         }\n//X:       }\n//X:       s_along = t + 1e-3 + held(t);\n//X:     }\n//XL:     if cross_film > 0.0 && cross_spent > cross_film_most && s_faces < select(SHEETS_FACES, 1u, one_layer()) {\n//XL:       _ = film_box(&faces, u32(ii), max(sheet_marches_from, s_along), d);\n//XL:     }\n    if halt != 0u {\n      redo = ii;\n    }\n  }\n  if defer_from < 1e30 && !ran_out() {\n    halt = DEFER;\n  }\n  end_work(i);\n  if ran_out() {\n    return out;\n  }\n  // Nearest first.\n  for (var k = 0u; k < faces.n; k++) {\n    if k >= 2u && one_layer() {\n      break;\n    }\n    let t = faces.face[k].x;\n    let n2 = faces.face[k].yz;\n    let through = faces.lets[k];\n    let dull = faces.dulls[k];\n    let body_raw = faces.bodies[k];\n    let body = body_raw & ~i32(VEIL_EXIT);\n    if k == 0u {\n      band_unsure(t, false);\n      out.front_t = t;\n      out.front_inst = body_raw | select(0, i32(UNSURE_HIT), unsure_from <= t);\n    }\n    if lay_face(&out, d, n2, through, dull, body) {\n      break;\n    }\n  }\n  return out;\n}\n\n// A kept face laid over the veil so far, the nearer ones': the light it\n// sends to the eye, and its tint on what is behind. True: nothing behind\n// it shows.\nfn lay_face(out: ptr<function, Veil>, d: vec3f, n2: vec2f, through: u32, dull: u32, body: i32) -> bool {\n  let v = -d;\n  var nw = unfold(n2);\n  if dot(nw, d) > 0.0 {\n    nw = -nw;\n  }\n  let tag = through >> 24u;\n  if tag == 255u {\n    // A ghost's film: more of it where the face turns away.\n    let facing = max(dot(nw, v), 0.0);\n    let edge = (1.0 - facing) * (1.0 - facing);\n    let a = FACING + (EDGE - FACING) * edge;\n    (*out).glare += (*out).tint * FILM * (0.85 + 0.15 * facing) * a;\n    (*out).tint *= 1.0 - a;\n  } else if CLEAR_DULL && tag == 2u {\n    // A dull face: lit as a solid surface is (shade.wgsl, without the\n    // lamp's shadow, which the lamp pass's solid bodies alone cast), over\n    // what is behind as much as it covers; all of it, and nothing behind shows.\n    let c = unpack4x8unorm(through).xyz;\n    let base = c * c;\n    let mr = unpack4x8unorm(dull);\n    var shown = dull_face(base, mr.x, max(mr.y, 0.08), nw, v);\n    let finish = u32(bitcast<f32>(tables[(lay.looks >> 2u) + 2u * irec_at(u32(body)).y + 1u].z));\n    if mr.w > 0.5 && finish >= 4096u {\n      shown += base * glow_of(finish);\n    }\n    (*out).glare += (*out).tint * shown * mr.z;\n    if mr.z >= 0.99 {\n      (*out).tint = vec3f(0.0);\n      return true;\n    }\n    let clear = 0.3 * (1.0 - mr.z);\n    let f = 0.04 + 0.96 * pow5(1.0 - max(dot(nw, v), 0.0));\n    (*out).tint *= (1.0 - mr.z) * sqrt(vec3f(clear) + base * (1.0 - clear)) * (1.0 - f);\n  } else {\n    let f = 0.04 + 0.96 * pow5(1.0 - max(dot(nw, v), 0.0));\n    (*out).glare += (*out).tint * sky(nw * (2.0 * dot(nw, v)) - v) * f;\n    if tag == 1u {\n      // Its own light, where the ray goes in: its look's colour (a\n      // paint's would want one more number kept a face).\n      let lk = irec_at(u32(body)).y;\n      let finish = u32(bitcast<f32>(tables[(lay.looks >> 2u) + 2u * lk + 1u].z));\n      if finish >= 4096u {\n        (*out).glare += (*out).tint * look_at(lk).base * glow_of(finish);\n      }\n    }\n    (*out).tint *= unpack4x8unorm(through).xyz * (1.0 - f);\n  }\n  return false;\n}\n\nconst PI: f32 = 3.14159265;\nconst WARM: vec3f = vec3f(1.0, 0.95, 0.86);\n// A dull face's light towards the eye along `v`: shade.wgsl's lamp (GGX,\n// Smith, Schlick), its sky's matte part, and its mirror of the sky by\n// Karis's fit (`sheen`).\nfn dull_face(base: vec3f, metal: f32, rough: f32, n: vec3f, v: vec3f) -> vec3f {\n  let f0 = vec3f(0.04) * (1.0 - metal) + base * metal;\n  let nv = max(dot(n, v), 1e-4);\n  let l = lit.sun.xyz;\n  let nl = dot(n, l);\n  var c = vec3f(0.0);\n  if nl > 0.0 {\n    let vl = v + l;\n    let hh = dot(vl, vl);\n    if hh > 1e-8 {\n      let nl_s = max(nl, 1e-4);\n      let h = vl * inverseSqrt(hh);\n      let nh = max(dot(n, h), 0.0);\n      let a2 = rough * rough * rough * rough;\n      let q = nh * nh * (a2 - 1.0) + 1.0;\n      let D = a2 / (PI * q * q);\n      let Gs = 0.5 / (nl_s * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * nl_s * nl_s));\n      let F = f0 + (vec3f(1.0) - f0) * pow5(1.0 - max(dot(v, h), 0.0));\n      c = (base * ((1.0 - metal) / PI) * (vec3f(1.0) - F) + F * (D * Gs)) * (nl * lit.sun.w) * WARM;\n    }\n  }\n  let k = 0.5 + 0.5 * n.z;\n  let e = sky(vec3f(0.0, 0.0, -1.0)) * PI * (1.0 - k) + lit.sky_e.xyz * k;\n  let c0 = 1.0 - rough;\n  let a004 = min(c0 * c0, exp2(-9.28 * nv)) * c0 + (-0.0275 * rough + 0.0425);\n  let ab = vec2f(-1.04 * a004 + (-0.572 * rough + 1.04), 1.04 * a004 + (0.022 * rough - 0.04));\n  let sheen = f0 * ab.x + vec3f(ab.y);\n  return c + base * e * ((1.0 - metal) / PI) * (1.0 - (0.04 * ab.x + ab.y)) + sky(n * (2.0 * nv) - v) * max(sheen, vec3f(0.0));\n}\n";
// ../viewport/src/lit/plan_sheets.wgsl?raw
var plan_sheets_default = "// Between the eye's pass and the clear walls' over a set of rows: the groups\n// the clear walls' pass is dispatched with (frame.rs `F_SHEETS_ARGS`), one\n// for each tile of 8 x 8 pixels the eye's pass listed (eye.wgsl: counted at\n// left[9]), 65535 a row, the most a dispatch takes in one dimension. A\n// picture with no clear wall in sight starts no group at all.\n@group(0) @binding(42) var<storage, read_write> left: array<atomic<u32>>;\n@group(0) @binding(54) var<storage, read_write> fargs: array<u32>;\n\n@compute @workgroup_size(1)\nfn plan_sheets() {\n  var n = atomicLoad(&left[9]);\n  let cap = fargs[19];\n  if cap > 0u {\n    n = min(n, cap);\n  }\n  fargs[16] = min(n, 65535u);\n  fargs[17] = (n + 65534u) / 65535u;\n  fargs[18] = 1u;\n}\n\n// The same with no cap, for a pass that runs no formula (`sheets_tiled` where it leaves those to `sheets_left`).\n@compute @workgroup_size(1)\nfn plan_tiles() {\n  let n = atomicLoad(&left[9]);\n  fargs[16] = min(n, 65535u);\n  fargs[17] = (n + 65534u) / 65535u;\n  fargs[18] = 1u;\n}\n\n// After a shade without paint (shade.wgsl `//Y:`): `shade_paint`'s groups\n// (frame.rs `F_PAINT_ARGS`), one for each 32 of the painted pixels it left\n// (counted at left[15]), 65535 a row.\n@compute @workgroup_size(1)\nfn plan_paint() {\n  var groups = (atomicLoad(&left[15]) + 31u) / 32u;\n  // (The window's `sheets_left`: no more than its spill buffer has room for.)\n  let cap = fargs[23];\n  if cap > 0u {\n    groups = min(groups, cap);\n  }\n  fargs[20] = min(groups, 65535u);\n  fargs[21] = (groups + 65534u) / 65535u;\n  fargs[22] = 1u;\n}\n";
// ../viewport/src/lit/veil_fill.wgsl?raw
var veil_fill_default = "// A moving picture's clear walls and ghosts, traced for one pixel in each block of 2 x 2 or 4 x 4 of the picture (sheets.wgsl\n// `sheets_tiled`, `round.spare.x`), and here given to the rest. They are nearly all of what a picture of ghosts costs, and a\n// faint film: so the solid parts among them, which the eye follows, can be drawn at several times as many pixels.\n//\n// A pixel takes the traced ones around it by how near each is, and by whether what is solid behind each is what is solid\n// behind it: a ghost behind a part shows beside it and not over it, up to the part's own edge. Which pixel of a block is\n// traced changes from picture to picture, for the window's history to gather (viewer/show.wgsl).\nstruct G {\n  t: f32,\n  nx: f32,\n  ny: f32,\n  nz: f32,\n  inst: i32,\n  look: u32,\n  flags: u32,  // 1: the ray crossed a clear or ghosted body's bounds, and its veil is to be read\n  sun: u32,\n}\nstruct Veil {\n  glare: vec3f,\n  front_t: f32,\n  tint: vec3f,\n  front_inst: i32,\n}\nstruct Cam {\n  eye: vec4f,\n  right: vec4f,\n  up: vec4f,\n  fwd: vec4f,\n  scale: f32,\n  aspect: f32,\n  width: u32,\n  height: u32,\n}\nstruct Round {\n  y0: u32,\n  rows: u32,\n  listed: u32,\n  first: u32,\n  more: vec4u,\n  pool: u32,\n  shares: u32,\n  spare: vec2u,\n}\n@group(0) @binding(0) var<uniform> cam: Cam;\n@group(0) @binding(21) var<storage, read> gbuf: array<G>;\n@group(0) @binding(25) var<storage, read_write> veil: array<Veil>;\n@group(0) @binding(40) var<uniform> round: Round;\n@group(0) @binding(42) var<storage, read_write> left: array<atomic<u32>>;\n@group(0) @binding(54) var<storage, read_write> fargs: array<u32>;\nconst LEFT_AT: u32 = 80u; // common.wgsl\nconst UNFINISHED: u32 = 4u;\n\n// As plan_sheets.wgsl `plan_tiles`, a group for as many tiles as have 64 blocks.\n@compute @workgroup_size(1)\nfn plan_coarse() {\n  let tiles = 2u * ((round.spare.x >> 1u) & 3u);\n  let n = (atomicLoad(&left[9]) + (1u << tiles) - 1u) >> tiles;\n  fargs[16] = min(n, 65535u);\n  fargs[17] = (n + 65534u) / 65535u;\n  fargs[18] = 1u;\n}\n\n// Every tile's group, for `gather` and `fill`.\n@compute @workgroup_size(1)\nfn plan_fill() {\n  let n = atomicLoad(&left[9]);\n  fargs[16] = min(n, 65535u);\n  fargs[17] = (n + 65534u) / 65535u;\n  fargs[18] = 1u;\n}\n\n// The tile of group `wg`, in pixels. None: x is past the picture.\nfn tile_of(wg: vec3u) -> vec2u {\n  let n = wg.x + 65535u * wg.y;\n  if n >= atomicLoad(&left[9]) || LEFT_AT + cam.width * cam.height + n >= arrayLength(&left) {\n    return vec2u(0xffffffu, 0u);\n  }\n  let tile = atomicLoad(&left[arrayLength(&left) - 1u - n]);\n  return vec2u((tile & 0xffffu) * 8u, round.y0 + (tile >> 16u) * 8u);\n}\n\nfn log_side() -> u32 {\n  return (round.spare.x >> 1u) & 3u;\n}\nfn traced_at() -> vec2u {\n  return vec2u((round.spare.x >> 3u) & 3u, (round.spare.x >> 5u) & 3u);\n}\n// Where block `b`'s is put by, past the picture's own veil: a moving picture has fewer pixels than there is room for.\nfn put_by(b: vec2u) -> u32 {\n  return cam.width * cam.height + b.y * ((cam.width >> log_side()) + 1u) + b.x;\n}\n\n// The traced ones put by, for `fill` to read while it writes over them.\n@compute @workgroup_size(4, 4)\nfn gather(@builtin(local_invocation_id) at: vec3u, @builtin(workgroup_id) wg: vec3u) {\n  let side = 8u >> log_side();\n  let px = tile_of(wg) + (at.xy << vec2u(log_side())) + traced_at();\n  if any(at.xy >= vec2u(side)) || px.x >= cam.width || px.y >= cam.height {\n    return;\n  }\n  let i = px.y * cam.width + px.x;\n  if (gbuf[i].flags & 1u) != 0u {\n    veil[put_by(px >> vec2u(log_side()))] = veil[i];\n  }\n}\n\nstruct Sum {\n  glare: vec3f,\n  tint: vec3f,\n  w: f32,\n  front_t: f32,\n  front_inst: i32,\n  front_w: f32,\n}\n\n// Whether what is solid behind two pixels is one surface: the same body, or as far.\nfn alike(a: G, b: G) -> bool {\n  if a.inst < 0 || b.inst < 0 {\n    return a.inst < 0 && b.inst < 0;\n  }\n  return a.inst == b.inst || abs(a.t - b.t) < 0.02 * a.t;\n}\n\nfn take(s: ptr<function, Sum>, me: G, block: vec2i, near: f32, only_alike: bool) {\n  let q = vec2i(vec2u(max(block, vec2i(0))) << vec2u(log_side())) + vec2i(traced_at());\n  if any(block < vec2i(0)) || q.x >= i32(cam.width) || q.y >= i32(cam.height) {\n    return;\n  }\n  let g = gbuf[u32(q.y) * cam.width + u32(q.x)];\n  if (g.flags & UNFINISHED) != 0u || (only_alike && !alike(me, g)) {\n    return;\n  }\n  (*s).w += near;\n  // (None in front of it: nothing sent, and all let through.)\n  var v = Veil(vec3f(0.0), 1e30, vec3f(1.0), -1);\n  if (g.flags & 1u) != 0u {\n    v = veil[put_by(vec2u(block))];\n  }\n  (*s).glare += near * v.glare;\n  (*s).tint += near * v.tint;\n  if near > (*s).front_w {\n    (*s).front_t = v.front_t;\n    (*s).front_inst = v.front_inst;\n    (*s).front_w = near;\n  }\n}\n\n@compute @workgroup_size(8, 8)\nfn fill(@builtin(local_invocation_id) at: vec3u, @builtin(workgroup_id) wg: vec3u) {\n  let px = tile_of(wg) + at.xy;\n  if px.x >= cam.width || px.y >= cam.height {\n    return;\n  }\n  let i = px.y * cam.width + px.x;\n  let me = gbuf[i];\n  if (me.flags & 1u) == 0u || (me.flags & UNFINISHED) != 0u {\n    return;\n  }\n  // The nine blocks about it, by a quadratic B-spline: the traced pixels themselves too, or they would stand out as dots.\n  let u = (vec2f(px) - vec2f(traced_at())) / f32(1u << log_side());\n  let mid = floor(u + 0.5);\n  let d = u - mid;\n  let wx = array<vec2f, 3>(0.5 * (0.5 - d) * (0.5 - d), 0.75 - d * d, 0.5 * (0.5 + d) * (0.5 + d));\n  var s = Sum(vec3f(0.0), vec3f(0.0), 0.0, 1e30, -1, 0.0);\n  for (var c = 0; c < 9; c++) {\n    let o = vec2i(c % 3, c / 3);\n    take(&s, me, vec2i(mid) + o - 1, wx[o.x].x * wx[o.y].y, true);\n  }\n  if s.w < 1e-3 {\n    // (A part, or a gap, that no traced pixel saw: whatever is behind them.)\n    for (var c = 0; c < 9; c++) {\n      let o = vec2i(c % 3, c / 3);\n      take(&s, me, vec2i(mid) + o - 1, wx[o.x].x * wx[o.y].y + 1e-4, false);\n    }\n  }\n  // (Beside a ghost a pixel has some of its film, and nothing in front: what is there is not the ghost's to be picked by.)\n  if s.w <= 0.0 {\n    veil[i] = Veil(vec3f(0.0), 1e30, vec3f(1.0), -1);\n    return;\n  }\n  veil[i] = Veil(s.glare / s.w, s.front_t, s.tint / s.w, s.front_inst);\n}\n";
// ../viewport/src/lit/lamp.wgsl?raw
var lamp_default = "// Pass 4, every pixel: whether its surface sees the lamp. One ray to it,\n// the first hit of any solid body ending it (clear and ghosted bodies cast\n// none: they are not in the solid tree). The colours (shade.wgsl) read the answer: 0 the lamp\n// does not reach it, 1 it does, 2 no ray was needed (no surface, the\n// surface faces away, the floor has faded there, or no shadows are drawn),\n// 3 not reaching it and 4 reaching it, unsure (a part drawn from its\n// formula left a stretch unproved before the answer: shapes.rs\n// `changing_cross`).\n//\n// Where parts are drawn from their formula in passes of their own (`//Q:`,\n// formula_walk.wgsl: a fitted body's refused boxes too), a ray that comes\n// to such a box with no solid wall on its way waits for the box's march;\n// `lamp_again` walks the pixels a march put back. (`//N:`: the lines for a\n// (`//N:`: the lines for a walk that does not.)\n// Lamp answer is stored in gbuf[i].sun (low byte: visibility, bits 16..31: blocker inst + 1).\n//\n// A moving picture's quad pass (`lamp_half`) parks its one ray the same way\n// (`//QM:`, the browser's moving lamp built parked): the quad's pixels that\n// want the answer ride in its slot's `near` (formula_walk.wgsl `fjob_set_quad`),\n// lit meanwhile, and the march's answer is put to each of them (`fsun_put`).\n//P: // The bodies to walk first (reproj_seed.wgsl; high 16 bits hold the previous blocker when `cam.right.w == 1.0`).\n//P: @group(0) @binding(32) var seeds: texture_2d<u32>;\n\n@compute @workgroup_size(8, 8)\nfn lamp(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {\n  begin_group(lane, wg.x + 65536u * wg.y);\n  lamp_pixel(id);\n  end_group();\n}\nfn lamp_pixel(id: vec3u) {\n  let px = pixel_of(id);\n  if px.x == 0xffffffffu {\n    return;\n  }\n  let i = px.y * cam.width + px.x;\n  let g = gbuf[i];\n  if (g.flags & UNFINISHED) != 0u {\n    return;\n  }\n//Q:   fslot = slot_of(id);\n//Q:   var again = false;\n//Q:   if carry_in(fslot) && (fjob_flags(fslot) & F_LAMP) != 0u {\n//Q:     again = true;\n//Q:   }\n//Q:   lamp_ray(i, px, g, again, false);\n//N:   lamp_ray(i, px, g, false, false);\n}\n//Q: // A later round: the pixels the formula's march put back.\n//Q: @compute @workgroup_size(64)\n//Q: fn lamp_again(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u, @builtin(num_workgroups) nw: vec3u) {\n//Q:   begin_group(lane, wg.x + nw.x * wg.y);\n//Q:   let slot = walk_slot(gid.x + 64u * nw.x * gid.y);\n//Q:   if slot != 0xffffffffu {\n//Q:     fslot = slot;\n//Q:     let i = pixel_at(slot);\n//Q:     lamp_ray(i, vec2u(i % cam.width, i / cam.width), gbuf[i], true, true);\n//Q:   }\n//Q:   end_group();\n//Q: }\nfn lamp_ray(i: u32, px: vec2u, g: G, again: bool, later: bool) {\n  let d = pixel_dir(px);\n  begin_work();\n  let s = seen(g, d);\n  let l = lit.sun.xyz;\n  var k = 2u;\n  if s.hit && (lit.flags & SHADOW) != 0u && dot(s.n, l) > 0.0 && !(s.ground && faded(pixel_origin + d * s.t) >= 1.0) {\n    if (lit.flags & GROUND) != 0u && l.z < 0.0 {\n      k = 0u; // (a lamp below the floor lights nothing)\n    } else {\n      ray_from = pixel_origin + d * s.t + s.n * (lit.eps + 2.0 * held(s.t)) + l * 1e-3;\n      // A box the ray comes into already in material stops it there\n      // (near-real's rule, as the eye's rays have it). Without it such a box\n      // let the lamp ray through, and the printer's shadows sparkled (the\n      // picture review of 2026-11-14, fault 4): of the 851 lamp answers the\n      // rule changes over its opening view and nine close-ups, the kernel\n      // has a wall on every one; on a 1,155-body robot's nine cameras it changes none\n      // (README, \"The seam rule for lamp rays\").\n      seam = true;\n      unsure_from = 1e30;\n      band_from = 1e30;\n      defer_from = 1e30;\n//K:       // (A part drawn from its formula: any crossing stops the ray.)\n//K:       cross_any = true;\n      // (Cut: only what is in the half kept stops it. Off a cut face the\n      // lamp is seen only across the cut, where nothing is.)\n      let kept = slice_walk(ray_from, l, false);\n      best = kept;\n      res = no_hit();\n//P:       // (The blocker this pixel's ray met in the picture before, walked first: a\n//P:       // resting picture's next sample, or a moving one's. Not a walk taken up again.)\n//P:       walk_first = -1;\n//P:       if cam.right.w == 1.0 && lit.solid != NONE && !again {\n//P:         walk_first = i32(textureLoad(seeds, vec2i(px), 0).x >> BLOCKER_SHIFT) - 1;\n//P:       }\n//Q:       park_begin(again, later);\n//Q:       if again {\n//Q:         // (What this pass does uncounted, paid for in a round after the first.)\n//Q:         while !spend(16u) && more_work() {\n//Q:         }\n//Q:       }\n      walk_scene(l, lit.solid, true);\n//P:       walk_first = -1;\n      if defer_from < 1e30 && (res.cell < 0 || defer_from <= res.t) && !ran_out() {\n        halt = DEFER;\n      }\n//Q:       if (f_n > 0u || f_full) && res.cell < 0 && !ran_out() {\n//Q:         // (No solid wall on its way, a box marched with a formula: the\n//Q:         // pixel waits. A first walk's slot stands for its pixel alone: no\n//Q:         // quad a moving picture before left in it; a later one's keeps it.)\n//Q:         if !later {\n//Q:           fjob_set_quad(fslot, 0u);\n//Q:         }\n//Q:         park(max(kept, 0.0), F_LAMP);\n//Q:         end_work(i);\n//Q:         return;\n//Q:       }\n//Q:       if later && ran_out() && fjob_quad(fslot) != 0u {\n//Q:         // (A moving quad's ray out of work: its pixels stay lit, as parked.)\n//Q:         return;\n//Q:       }\n      end_work(i);\n      if ran_out() {\n        gbuf[i].flags = g.flags | UNFINISHED;\n        return;\n      }\n      // (Unsure, a part drawn from its formula left so before the answer: 3\n      // stopped, 4 free.)\n      band_unsure(select(1e30, res.t, res.cell >= 0), true);\n      let unsure = unsure_from < 1e30 && (res.cell < 0 || unsure_from <= res.t);\n      k = select(select(1u, 4u, unsure), select(0u, 3u, unsure), res.cell >= 0);\n      if res.cell >= 0 && res.inst >= 0 && u32(res.inst) < BLOCKER_MAX {\n        k |= (u32(res.inst) + 1u) << BLOCKER_SHIFT;\n      }\n      if unsure {\n        atomicAdd(&left[12], 1u);\n      }\n    }\n  }\n//Q:   if later {\n//Q:     // (A later round's: to the moving quad its ray stood for too.)\n//Q:     fsun_put(fslot, i, k);\n//Q:     return;\n//Q:   }\n  gbuf[i].sun = k;\n}\n//M: // Moving-frame half-resolution shadow pass: one shadow ray per 2x2 pixel quad,\n//M: // from its first sunlit pixel (a part's before the floor's), taken from a corner\n//M: // that turns each moving frame (`cam.up.w`: web/src/renderer.ts), so over four\n//M: // frames each pixel's own ray is traced and quad boundaries do not grid-lock.\n//M: // Back-facing and sky pixels keep 2, no shadow bled across to them.\n//M: @compute @workgroup_size(8, 8)\n//M: fn lamp_half(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {\n//M:   begin_group(lane, wg.x + 65536u * wg.y);\n//M:   lamp_quad(id);\n//M:   end_group();\n//M: }\n//M: fn lamp_quad(id: vec3u) {\n//M:   let x0 = id.x * 2u;\n//M:   let y0 = round.y0 + id.y * 2u;\n//M:   let y_end = min(round.y0 + round.rows, cam.height);\n//M:   if x0 >= cam.width || y0 >= y_end {\n//M:     return;\n//M:   }\n//M:   let l = lit.sun.xyz;\n//M:   let shadows = (lit.flags & SHADOW) != 0u;\n//M:   let has_ground = (lit.flags & GROUND) != 0u;\n//M:   let phase = u32(cam.up.w) & 3u;\n//M:   // (Bit q: pixel (q & 1, q >> 1) of the quad is written; needs the lamp's answer.)\n//M:   var written = 0u;\n//M:   var need = 0u;\n//M:   var rep = 4u;\n//M:   var rep_s = Seen(false, false, 0.0, vec3f(0.0));\n//M:   var rep_origin = vec3f(0.0);\n//M:   var rep_d = vec3f(0.0);\n//M:   var rep_px = vec2u(0u);\n//M:   for (var q_raw = 0u; q_raw < 4u; q_raw++) {\n//M:     let q = (q_raw + phase) & 3u;\n//M:     let px = vec2u(x0 + (q & 1u), y0 + (q >> 1u));\n//M:     if px.x >= cam.width || px.y >= y_end {\n//M:       continue;\n//M:     }\n//M:     let g = gbuf[px.y * cam.width + px.x];\n//M:     if (g.flags & UNFINISHED) != 0u {\n//M:       continue;\n//M:     }\n//M:     written |= 1u << q;\n//M:     if shadows && (g.inst >= 0 || has_ground) {\n//M:       let d = pixel_dir(px);\n//M:       if g.inst >= 0 || d.z < 0.0 {\n//M:         let s = seen(g, d);\n//M:         if s.hit && dot(s.n, l) > 0.0 && !(s.ground && faded(pixel_origin + d * s.t) >= 1.0) {\n//M:           need |= 1u << q;\n//M:           if rep == 4u || (rep_s.ground && !s.ground) {\n//M:             rep = q;\n//M:             rep_s = s;\n//M:             rep_origin = pixel_origin;\n//M:             rep_d = d;\n//M:             rep_px = px;\n//M:           }\n//M:         }\n//M:       }\n//M:     }\n//M:   }\n//M:   var k = 2u;\n//M:   if rep != 4u {\n//M:     if has_ground && l.z < 0.0 {\n//M:       k = 0u; // (a lamp below the floor lights nothing)\n//M:     } else {\n//M:       begin_work();\n//M:       ray_from = rep_origin + rep_d * rep_s.t + rep_s.n * (lit.eps + 2.0 * held(rep_s.t)) + l * 1e-3;\n//M:       let kept = slice_walk(ray_from, l, false);\n//M:       let ri = rep_px.y * cam.width + rep_px.x;\n//M:       // Fast root-AABB cull before loading temporal seeds or walking the TLAS:\n//M:       // ~75% of floor quads point clear of the solid scene's root bounds and are immediately lit.\n//M:       var miss_root = lit.solid == NONE || kept <= 0.0;\n//M:       if !miss_root {\n//M:         let root_span = node_span(cam.eye.xyz + ray_from, safe_inv(l), tlas_node(lit.solid));\n//M:         miss_root = !span_meets(root_span, 0.0, kept);\n//M:       }\n//M:       if miss_root {\n//M:         end_work(ri);\n//M:         k = 1u;\n//M:       } else {\n//M:         seam = true;\n//M:         unsure_from = 1e30;\n//M:         band_from = 1e30;\n//M:         defer_from = 1e30;\n//M:         best = kept;\n//M:         res = no_hit();\n//P://M:         walk_first = -1;\n//P://M:         if cam.right.w == 1.0 && lit.solid != NONE {\n//P://M:           let raw = textureLoad(seeds, vec2i(rep_px), 0).x;\n//P://M:           walk_first = i32(raw >> BLOCKER_SHIFT) - 1;\n//P://M:         }\n//QM:         // (Parked as the resting lamp's rays are: a box of a part drawn from its\n//QM:         // formula waits for the march, its answer the quad's, never a pop on stop.)\n//QM:         fslot = (rep_px.y - round.y0) * cam.width + rep_px.x;\n//QM:         park_begin(false, false);\n//M:         walk_scene(l, lit.solid, true);\n//P://M:         walk_first = -1;\n//QM:         if (f_n > 0u || f_full) && res.cell < 0 && !ran_out() {\n//QM:           // Lit meanwhile (rounds that run out leave it so, never grey), and\n//QM:           // the quad's pixels that want the answer kept in the slot.\n//QM:           for (var q = 0u; q < 4u; q++) {\n//QM:             if (written & (1u << q)) != 0u {\n//QM:               let i = (y0 + (q >> 1u)) * cam.width + x0 + (q & 1u);\n//QM:               gbuf[i].sun = select(2u, 1u, (need & (1u << q)) != 0u);\n//QM:             }\n//QM:           }\n//QM:           fjob_set_quad(fslot, need);\n//QM:           park(max(kept, 0.0), F_LAMP);\n//QM:           end_work(ri);\n//QM:           return;\n//QM:         }\n//M:         end_work(ri);\n//M:         if ran_out() {\n//M:           for (var q = 0u; q < 4u; q++) {\n//M:             if (written & (1u << q)) != 0u {\n//M:               let i = (y0 + (q >> 1u)) * cam.width + x0 + (q & 1u);\n//M:               if (need & (1u << q)) == 0u {\n//M:                 gbuf[i].sun = 2u;\n//M:               } else if q != rep {\n//M:                 leave_pixel(i);\n//M:               }\n//M:             }\n//M:           }\n//M:           return;\n//M:         }\n//M:         k = select(1u, 0u, res.cell >= 0);\n//M:         if res.cell >= 0 && res.inst >= 0 && u32(res.inst) < BLOCKER_MAX {\n//M:           k |= (u32(res.inst) + 1u) << BLOCKER_SHIFT;\n//M:         }\n//M:       }\n//M:     }\n//M:   }\n//M:   for (var q = 0u; q < 4u; q++) {\n//M:     if (written & (1u << q)) != 0u {\n//M:       let i = (y0 + (q >> 1u)) * cam.width + x0 + (q & 1u);\n//M:       gbuf[i].sun = select(2u, k, (need & (1u << q)) != 0u);\n//M:     }\n//M:   }\n//M: }\n";
// ../viewport/src/lit/ao.wgsl?raw
var ao_default = "// Short rays off the surfaces of a resting picture. Run after the lamp's\n// resolves and before shade, over the same pixels. The lamp has already\n// reset the high bits of gbuf[i].sun for these pixels.\n\nconst AO_WORK: u32 = 48u;\n// Between native AO dispatches only, in G.flags. No per-pixel queue.\nconst AO_RETRY: u32 = 16u;\n\nfn ao_hash(x: u32) -> u32 {\n  var h = (x ^ (x >> 16u)) * 0x7feb352du;\n  h = (h ^ (h >> 15u)) * 0x846ca68bu;\n  return h ^ (h >> 16u);\n}\n\n// Cosine-weighted hemisphere, with a per-pixel rotation of a progressive\n// low-discrepancy sequence. The 16 directions cover the hemisphere even\n// where neighbouring pixels get very different rotations. A moving picture\n// (sample 0) steps along the sequence a frame (`cam.up.w`: web/src/renderer.ts),\n// so its one ray a quad does not hold a direction still.\nfn ao_dir(n: vec3f, px: vec2u) -> vec3f {\n  let hash = ao_hash(px.x * 0x9e3779b9u + px.y * 0x85ebca6bu);\n  let rotation = vec2f(f32(hash & 65535u), f32(hash >> 16u)) / 65536.0;\n  let seq = select(lit.sample, u32(cam.up.w), lit.sample == 0u);\n  let uv = fract(rotation + f32(seq) * vec2f(0.754877666, 0.569840296));\n  let angle = 6.2831853 * uv.y;\n  let r = sqrt(uv.x);\n  let b = normalize(cross(select(vec3f(0, 0, 1), vec3f(1, 0, 0), abs(n.z) > 0.99), n));\n  return n * sqrt(1.0 - uv.x) + r * (b * cos(angle) + cross(n, b) * sin(angle));\n}\n\n@compute @workgroup_size(8, GROUP_SIZE / 8u)\nfn ao(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {\n  let px = pixel_of(id);\n  if px.x == NONE || lit.solid == NONE {\n    return;\n  }\n  let i = px.y * cam.width + px.x;\n//RETRY:   if (gbuf[i].flags & AO_RETRY) == 0u { return; }\n//RETRY:   gbuf[i].flags &= ~AO_RETRY;\n  let g = gbuf[i];\n  if (g.flags & (UNFINISHED | UNSURE)) != 0u {\n    return;\n  }\n  let d = pixel_dir(px);\n  let s = seen(g, d);\n  // Leave uncertain lamp answers in their original form for the final\n  // uncertainty tally, which also runs for moving pictures.\n  if !s.hit || (g.sun & LAMP_MASK) > 2u {\n    return;\n  }\n  let k = ao_cast(d, s, px, lane);\n//AO:   if halt == DEFER {\n//AO:     gbuf[i].flags |= AO_RETRY;\n//AO:     return;\n//AO:   }\n  if k != 0u {\n    gbuf[i].sun = g.sun | (k << AO_SHIFT);\n  }\n}\n\n// How much the short ray off surface `s` (seen along `d` from pixel `px`)\n// darkens it, 0 to 255: 0 where no ray is cast or it meets nothing.\nfn ao_cast(d: vec3f, s: Seen, px: vec2u, lane: u32) -> u32 {\n  // light() sets eps to 2e-5 of the scene radius. Use 5% of the\n  // diagonal and the same precision-aware surface lift as the lamp.\n  let reach = 5000.0 * lit.eps;\n  let lift = lit.eps + 2.0 * held(s.t);\n  if !(reach > lift) {\n    return 0u;\n  }\n  let p = pixel_origin + d * s.t;\n//G:   // (The floor's shade is its map's, shade.wgsl `ground_shade_at`: no short rays off it.)\n//G:   if s.ground {\n//G:     return 0u;\n//G:   }\n  if s.ground {\n    let root = tlas_node(lit.solid);\n    let world = cam.eye.xyz + p;\n    // Floor pixels farther than the radius from the solids cannot see any.\n    if any(world < root.lo - reach) || any(world > root.hi + reach) || faded(p) >= 1.0 {\n      return 0u;\n    }\n  }\n  let direction = ao_dir(s.n, px);\n  ray_from = p + s.n * lift;\n  f_lane = lane;\n  spent = 0u;\n  budget = AO_WORK;\n  // (Cut: only what is in the half kept darkens it.)\n  let kept = slice_walk(ray_from, direction, true);\n  if kept < 0.0 {\n    return 0u;\n  }\n  best = min(reach, kept);\n  res = no_hit();\n  unsure_from = 1e30;\n  defer_from = 1e30;\n  var walk: Leaves;\n  leaves_from(&walk, lit.solid, direction);\n  let walk_o = cam.eye.xyz + ray_from;\n  loop {\n    let ii = next_leaf(&walk, walk_o, clip_t, best, 0.0);\n    if ii == -2 {\n      return 0u;\n    }\n    if ii < 0 {\n      break;\n    }\n    instance(u32(ii), direction);\n    if halt != 0u {\n      return 0u;\n    }\n  }\n  if res.cell < 0 {\n    return 0u;\n  }\n  let weight = 1.0 - smoothstep(0.0, reach, res.t);\n  return u32(255.0 * weight + 0.5);\n}\n//M: // A moving picture's: one short ray a 2x2 quad, off its first solid\n//M: // surface the lamp has answered (else its first floor), taken from a corner\n//M: // that turns each frame (`cam.up.w`, as `lamp_quad`), its darkening given to\n//M: // each pixel of the quad on the same surface (as solid, facing within 41\n//M: // degrees, as far within 3%), and none to the others: none across an outline.\n//M: @compute @workgroup_size(8, 8)\n//M: fn ao_half(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {\n//M:   let x0 = id.x * 2u;\n//M:   let y0 = round.y0 + id.y * 2u;\n//M:   let y_end = min(round.y0 + round.rows, cam.height);\n//M:   if x0 >= cam.width || y0 >= y_end || lit.solid == NONE {\n//M:     return;\n//M:   }\n//M:   var ok = array<bool, 4>(false, false, false, false);\n//M:   var seens: array<Seen, 4>;\n//M:   var rep = 4u;\n//M:   let phase = u32(cam.up.w) & 3u;\n//M:   for (var q_raw = 0u; q_raw < 4u; q_raw++) {\n//M:     let q = (q_raw + phase) & 3u;\n//M:     let px = vec2u(x0 + (q & 1u), y0 + (q >> 1u));\n//M:     if px.x >= cam.width || px.y >= y_end {\n//M:       continue;\n//M:     }\n//M:     let g = gbuf[px.y * cam.width + px.x];\n//M:     if (g.flags & (UNFINISHED | UNSURE)) != 0u || (g.sun & LAMP_MASK) > 2u {\n//M:       continue;\n//M:     }\n//M:     let s = seen(g, pixel_dir(px));\n//M:     if !s.hit {\n//M:       continue;\n//M:     }\n//M:     ok[q] = true;\n//M:     seens[q] = s;\n//M:     if rep == 4u || (seens[rep].ground && !s.ground) {\n//M:       rep = q;\n//M:     }\n//M:   }\n//M:   if rep == 4u {\n//M:     return;\n//M:   }\n//M:   let r = seens[rep];\n//M:   let rpx = vec2u(x0 + (rep & 1u), y0 + (rep >> 1u));\n//M:   let k = ao_cast(pixel_dir(rpx), r, rpx, lane);\n//M:   if k == 0u {\n//M:     return;\n//M:   }\n//M:   for (var q = 0u; q < 4u; q++) {\n//M:     let s = seens[q];\n//M:     if ok[q] && s.ground == r.ground && (s.ground || (dot(s.n, r.n) >= 0.75 && abs(s.t - r.t) <= max(0.03 * r.t, 2.0))) {\n//M:       let i = (y0 + (q >> 1u)) * cam.width + x0 + (q & 1u);\n//M:       gbuf[i].sun = gbuf[i].sun | (k << AO_SHIFT);\n//M:     }\n//M:   }\n//M: }\n";
// ../viewport/src/lit/ground.wgsl?raw
var ground_default = "// The floor's ambient shade (web/src/ground.ts, lit/ground.rs): what stands on\n// or hangs over the floor, as the floor sees it, kept in a small map of the\n// floor (not a picture's pixels: it is the same from every eye, and made\n// again only when a part moves). Two rays a texel that has anything over\n// it, straight up from just under the floor and straight down from over the\n// model. These find the lowest and highest surfaces, using the enclosing\n// cells for formula parts. Store the interval (the slab) in units of the\n// map's `half` to fit a half-float. `ground_gather` (lit/ground_ao.wgsl)\n// turns nearby slabs into the fraction of studio light they block.\n// The shade (shade.wgsl `//G:`) dims the floor by that fraction.\n\n// The map: a square of the floor, `half` each way from `centre` (mm).\nstruct Ground {\n  centre: vec2f,\n  half: f32,\n  floor: f32,\n//CACHE:   reuse: f32,\n}\n@group(0) @binding(33) var<uniform> ground_map: Ground;\n@group(0) @binding(31) var ground_slab: texture_storage_2d<rgba16float, write>;\n\n// Nothing over a texel: its slab's low side (lit/ground_ao.wgsl `NONE`).\nconst GROUND_NONE: f32 = 1000.0;\n\n// Web playback: a complete ray that missed or hit a stationary body also\n// gives the nearest hit among just the stationary bodies. Keep that distance\n// (negative for a miss, zero to walk everything), and the ceiling it used.\n// A nearer moving hit leaves any known stationary answer intact.\n//CACHE: struct GroundHits { up: f32, down: f32, ceiling: f32 }\n//CACHE: @group(0) @binding(34) var<storage, read_write> ground_hits: array<GroundHits>;\n//CACHE: var<private> ground_reuse: bool;\n//CACHE: var<private> stationary: f32;\n\n// How far along the ray from `o` (the world's, mm) the first solid surface\n// is, within `reach`; below zero: none.\nfn ground_ray(o: vec3f, dir: vec3f, far: f32) -> f32 {\n  begin_work();\n  ray_from = o - cam.eye.xyz;\n  seam = true;\n  unsure_from = 1e30;\n  band_from = 1e30;\n  defer_from = 1e30;\n  // (Cut: only what is in the half kept shades the floor.)\n  best = min(slice_walk(ray_from, dir, false), far);\n//CACHE:   ground_reuse = stationary != 0.0;\n//CACHE:   if stationary > 0.0 { best = min(best, stationary); }\n  res = no_hit();\n  walk_scene(dir, lit.solid, false);\n//CACHE:   if res.cell < 0 {\n//CACHE:     if !ground_reuse { stationary = -1.0; }\n//CACHE:     return stationary;\n//CACHE:   }\n//CACHE:   if insts[u32(res.inst)].lo.w == 0.0 { stationary = res.t; }\n  return select(-1.0, res.t, res.cell >= 0);\n}\n\n@compute @workgroup_size(8, 8)\nfn ground_cast(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {\n  begin_group(lane, wg.x + 65536u * wg.y);\n  let n = textureDimensions(ground_slab);\n  if id.x < n.x && id.y < n.y {\n    var slab = vec2f(GROUND_NONE, 0.0);\n    var outside = vec2f(0.0);\n//CACHE:     let index = id.x + n.x * id.y;\n//CACHE:     let cache = arrayLength(&ground_hits) >= n.x * n.y;\n//CACHE:     var next: GroundHits;\n    if lit.solid != NONE {\n      let root = tlas_node(lit.solid);\n      let xy = ground_map.centre + ((vec2f(id.xy) + 0.5) / vec2f(n) * 2.0 - 1.0) * ground_map.half;\n      // (Off the floor's own plane: a part standing on it has a face there.)\n      let lift = 0.01 + 100.0 * lit.eps;\n      let tall = root.hi.z - ground_map.floor + 2.0 * lift;\n      if all(xy >= root.lo.xy) && all(xy <= root.hi.xy) && tall > 0.0 {\n//CACHE:         var last: GroundHits;\n//CACHE:         if cache && ground_map.reuse != 0.0 { last = ground_hits[index]; }\n//CACHE:         let same = last.ceiling == root.hi.z;\n//CACHE:         // The way up starts at the floor even when the ceiling moves.\n//CACHE:         // Keep a hit still within reach. A miss needs the same reach.\n//CACHE:         let within = last.up > 0.0 && last.up < tall;\n//CACHE:         stationary = select(0.0, last.up, same || within);\n        let up = ground_ray(vec3f(xy, ground_map.floor - lift), vec3f(0.0, 0.0, 1.0), tall);\n//CACHE:         next = GroundHits(stationary, 0.0, root.hi.z);\n        if up >= 0.0 {\n//CACHE:           stationary = select(0.0, last.down, same);\n          let down = ground_ray(vec3f(xy, root.hi.z + lift), vec3f(0.0, 0.0, -1.0), tall);\n//CACHE:           next.down = stationary;\n          // (The way down missed what the way up met, a sheet edge-on: a slab of no height.)\n          let low = max(up - lift, 0.0);\n          let top = select(low, max(tall - down - lift, low), down >= 0.0);\n          slab = vec2f(low, top) / ground_map.half;\n        }\n      } else {\n        // Which side of the solid bounds this empty texel lies on, per axis.\n        outside = select(vec2f(0.0), vec2f(1.0), xy > root.hi.xy) - select(vec2f(0.0), vec2f(1.0), xy < root.lo.xy);\n      }\n    }\n//CACHE:     if cache { ground_hits[index] = next; }\n    textureStore(ground_slab, vec2i(id.xy), vec4f(slab, outside));\n  }\n  end_group();\n}\n";
// ../viewport/src/lit/shade.wgsl?raw
var shade_default = "// Pass 5, every pixel: its colour. The surface the earlier passes found (or\n// the floor), its look, whether it sees the lamp (lamp.wgsl), the open sky by\n// formula, the clear walls in front, the tone curve. The light is\n// the C++ look's light.h's (in git), formula for formula, for the frame `one` draws with\n// flags mcwsg and no jitter (the lamp is then one point: a sharp shadow).\n@group(0) @binding(25) var<storage, read> veil: array<Veil>;\n// image[0..lay.sum_at]: RGBA8 pixels (alpha 0: not drawn, unfinished; its colour is an\n// older picture's); image[lay.sum_at..]: vec4f resting sum (4 words/pixel), or in a browser's\n// moving picture (`//W:`, sample 0, no sum) what the display's history keys each pixel by:\n// 2 words a pixel (web/src/display.wgsl `hit_of`).\n@group(0) @binding(26) var<storage, read_write> image: array<u32>;\n//I: @group(0) @binding(28) var studio_env: texture_cube<f32>;\n//I: @group(0) @binding(29) var studio_samp: sampler;\n//G: // The floor's ambient shade (lit/ground.wgsl): a map of the floor under the\n//G: // model, `half` each way from `centre`, of how much of the studio's light\n//G: // what stands on it and hangs over it keeps off each place.\n//G: struct Ground {\n//G:   centre: vec2f,\n//G:   half: f32,\n//G:   floor: f32,\n//G: }\n//G: @group(0) @binding(33) var<uniform> ground_map: Ground;\n//G: @group(0) @binding(30) var ground_shade: texture_2d<f32>;\n//G: const FLOOR_KEY: f32 = 0.52;\n//G: fn ground_shade_at(p: vec3f) -> f32 {\n//G:   let uv = (cam.eye.xy + p.xy - ground_map.centre) / (2.0 * ground_map.half) + 0.5;\n//G:   // (None past the map's edge, and none of its last texels' smeared beyond it.)\n//G:   let off = max(abs(uv.x - 0.5), abs(uv.y - 0.5));\n//G:   if !(off < 0.5) {\n//G:     return 0.0;\n//G:   }\n//G:   let kept = textureSampleLevel(ground_shade, studio_samp, uv, 0.0).r * (1.0 - smoothstep(0.44, 0.5, off));\n//G:   // (Slightly tighter contact curve: parts touching the sweep anchor firmly while overhead parts stay soft.)\n//G:   return 1.0 - pow(clamp(1.0 - kept, 0.0, 1.0), 1.85);\n//G: }\n\nfn sum_load(i: u32) -> vec4f {\n  let b = lay.sum_at + 4u * i;\n  return vec4f(bitcast<f32>(image[b]), bitcast<f32>(image[b + 1u]), bitcast<f32>(image[b + 2u]), bitcast<f32>(image[b + 3u]));\n}\nfn sum_store(i: u32, v: vec4f) {\n  let b = lay.sum_at + 4u * i;\n  image[b] = bitcast<u32>(v.x);\n  image[b + 1u] = bitcast<u32>(v.y);\n  image[b + 2u] = bitcast<u32>(v.z);\n  image[b + 3u] = bitcast<u32>(v.w);\n}\n//W: // What the display (web/src/display.wgsl `hit_of`) keys pixel `i`'s\n//W: // history by: its solid hit, or the front of its veil where nothing solid\n//W: // shows through it or the veil hides most of it (a solid behind clear\n//W: // glass keeps its own parallax), as depth and instance (1e30, -1: none; an\n//W: // unfinished pixel, none), so it reads two words a pixel, not the G-buffer\n//W: // and the veil.\n//W: const VEIL_KEY_TINT: f32 = 0.5;\n//W: fn src_meta(i: u32, g: G) {\n//W:   var t = 1e30;\n//W:   var inst = -1;\n//W:   // A packed guess shares the display hit. A missing answer or a veil in place of\n//W:   // the solid hit needs the original G-buffer instead (reproj_seed.wgsl).\n//W:   var blocker = 0xffff0000u;\n//W:   if (g.flags & UNFINISHED) == 0u {\n//W:     t = g.t;\n//W:     inst = g.inst;\n//W:     blocker = g.sun & 0xffff0000u;\n//W:     if (g.flags & 1u) != 0u {\n//W:       let vt = veil[i].front_t;\n//W:       let vi = veil[i].front_inst;\n//W:       let tint = veil[i].tint;\n//W:       if vi >= 0 && (inst < 0 || (vt < t && max(tint.x, max(tint.y, tint.z)) < VEIL_KEY_TINT)) {\n//W:         t = vt;\n//W:         blocker = 0xffff0000u;\n//W:         inst = vi & ~i32(UNSURE_HIT | VEIL_EXIT);\n//W:       }\n//W:     }\n//W:     if inst < 0 {\n//W:       t = 1e30;\n//W:     }\n//W:   }\n//W:   image[lay.sum_at + 2u * i] = bitcast<u32>(t);\n//W:   image[lay.sum_at + 2u * i + 1u] = select(bitcast<u32>(inst), u32(inst + 1) | blocker, cam.right.w == 1.0);\n//W: }\nfn sky_rough_at(idx: u32) -> vec3f {\n  return bitcast<vec3f>(tables[(lay.sky >> 2u) + idx].xyz);\n}\n\nconst PI: f32 = 3.14159265;\n// The lamp is a little warm against the sky's blue, as daylight is.\nconst WARM: vec3f = vec3f(1.0, 0.95, 0.86);\n\nstruct Surf {\n  p: vec3f,  // from the eye\n  n: vec3f,\n  base: vec3f,\n  metal: f32,\n  rough: f32,\n  // A grain's lines (`grained`): along `t`, the mirror part blurred across\n  // them by `-aniso` more and along them by as much less. 0: no lines.\n  t: vec3f,\n  aniso: f32,\n}\n\n// How a surface returns light arriving along l towards the eye along v: a\n// matte part (not for metals) plus a mirror part blurred by roughness (GGX,\n// Smith, Schlick).\nfn returns(s: Surf, v: vec3f, l: vec3f) -> vec3f {\n  let nl = dot(s.n, l);\n  let nv_raw = dot(s.n, v);\n  // (An eye straight down the lamp's ray from behind: no half-way direction.)\n  let vl = v + l;\n  let hh = dot(vl, vl);\n  if nl <= 0.0 || nv_raw <= 0.0 || hh <= 1e-12 {\n    return vec3f(0.0);\n  }\n  let nv = max(nv_raw, 1e-4);\n  let nl_s = max(nl, 1e-4);\n  let h = vl * inverseSqrt(hh);\n  let nh = dot(s.n, h);\n  let vh = max(dot(v, h), 0.0);\n  let a = s.rough * s.rough;\n  let a2 = a * a;\n  let q = nh * nh * (a2 - 1.0) + 1.0;\n  var D = a2 / (PI * q * q);\n  var Gs = 0.5 / (nl_s * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * nl_s * nl_s));\n//B:   if s.aniso != 0.0 {\n//B:     // (Burley's stretched GGX: brushed metal's highlight is a streak across its lines.)\n//B:     let at = max(a * (1.0 + s.aniso), 1e-3);\n//B:     let ab = max(a * (1.0 - s.aniso), 1e-3);\n//B:     let b_ax = cross(s.n, s.t);\n//B:     let w = vec3f(ab * dot(s.t, h), at * dot(b_ax, h), at * ab * nh);\n//B:     let k = at * ab / dot(w, w);\n//B:     D = at * ab * k * k / PI;\n//B: //I:     let tv = dot(s.t, v);\n//B: //I:     let bv = dot(b_ax, v);\n//B: //I:     let tl = dot(s.t, l);\n//B: //I:     let bl = dot(b_ax, l);\n//B: //I:     let lv = nl_s * length(vec3f(at * tv, ab * bv, nv));\n//B: //I:     let ll = nv * length(vec3f(at * tl, ab * bl, nl_s));\n//B: //I:     Gs = 0.5 / max(lv + ll, 1e-5);\n//B:   }\n  let fr = pow5(1.0 - vh);\n  let f0 = f0_of(s);\n  let F = f0 + (vec3f(1.0) - f0) * fr;\n  var matte = s.base * ((1.0 - s.metal) / PI);\n//I:   // (What the mirror part returns of this light the matte part cannot,\n//I:   // plus Disney/Burley rough-diffuse retro-reflection for matte plastics, rubber and FR-4.)\n//I:   let fd90 = 0.5 + 2.0 * s.rough * vh * vh;\n//I:   let fd = (1.0 + (fd90 - 1.0) * pow5(1.0 - nl_s)) * (1.0 + (fd90 - 1.0) * pow5(1.0 - nv));\n//I:   matte *= (vec3f(1.0) - F) * fd;\n  return (matte + F * (D * Gs)) * nl;\n}\n// Mirror strength over all directions, without rays (Karis's fit): f0\n// times x, plus y.\nfn sheen_ab(s: Surf, v: vec3f) -> vec2f {\n  let nv = max(dot(s.n, v), 0.0);\n  let r = s.rough;\n  let c0 = 1.0 - r;\n  let c1 = -0.0275 * r + 0.0425;\n  let c2 = -0.572 * r + 1.04;\n  let c3 = 0.022 * r - 0.04;\n  let a004 = min(c0 * c0, exp2(-9.28 * nv)) * c0 + c1;\n  return vec2f(-1.04 * a004 + c2, 1.04 * a004 + c3);\n}\n//I: // What a clear coat (`shade`'s, over paint and anodising) returns of light\n//I: // arriving along l towards the eye along v: `returns` for a smooth\n//I: // dielectric of no colour (f0 0.04, no matte part, no grain), to the bit.\n//I: fn coat_returns(n: vec3f, v: vec3f, l: vec3f, rough: f32) -> f32 {\n//I:   let nl = dot(n, l);\n//I:   let nv_raw = dot(n, v);\n//I:   let vl = v + l;\n//I:   let hh = dot(vl, vl);\n//I:   if nl <= 0.0 || nv_raw <= 0.0 || hh <= 1e-12 {\n//I:     return 0.0;\n//I:   }\n//I:   let nv = max(nv_raw, 1e-4);\n//I:   let nl_s = max(nl, 1e-4);\n//I:   let h = vl * inverseSqrt(hh);\n//I:   let nh = dot(n, h);\n//I:   let a = rough * rough;\n//I:   let a2 = a * a;\n//I:   let q = nh * nh * (a2 - 1.0) + 1.0;\n//I:   let D = a2 / (PI * q * q);\n//I:   let Gs = 0.5 / (nl_s * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * nl_s * nl_s));\n//I:   let F = 0.04 + 0.96 * pow5(1.0 - max(dot(v, h), 0.0));\n//I:   return F * (D * Gs) * nl;\n//I: }\n//I: // An edge's light. A real part's edges are broken (a file's pass, a tumble,\n//I: // a small chamfer): a sliver of surface that turns from one face to the next\n//I: // and so mirrors some softbox whichever way its faces point, and at an\n//I: // outline turns edge-on to the eye, where every material is a mirror. It is\n//I: // what draws a dark part's form in a photograph. The exact shape has none,\n//I: // so the shading gives each sharp edge a break of EDGE_MM, as much of it as\n//I: // a pixel holds (close up: all of the pixel; a whole machine in view: next\n//I: // to none), from the four pixels beside this one, never the shape, its hits\n//I: // or its shadows:\n//I: // - a fold outwards whose two faces show (found from its left and upper\n//I: //   side: a pixel wide): the normal turned to the fold's middle;\n//I: // - an outline (the next pixel's surface is another part's behind, or\n//I: //   none): some of the light from behind the part, which the break's last\n//I: //   turn mirrors (`RIM`);\n//I: // - a fold inwards, or a part just in front: dimmed, as the bottom of a\n//I: //   corner is.\n//I: const EDGE_MM: f32 = 0.35;\n//I: // How much of the studio behind it an outline's pixel mirrors. A look, not\n//I: // a measure: Schlick's rise over what shows of a round break of EDGE_MM is\n//I: // a tenth or so, over a third of the break's width.\n//I: const RIM: f32 = 0.22;\n//I: struct Edge {\n//I:   n: vec3f,     // a fold outwards: the other face's normal (towards the eye)\n//I:   ridge: f32,   // and how sharp it is, 0 to 1\n//I:   rim: vec2f,   // an outline: the pixels' steps out of the part across it, added up (whole numbers)\n//I:   crease: f32,  // a fold inwards, a part just in front: how much, 0 to 1\n//I:   lamp: bool,   // the fold's other face sees the lamp\n//I: }\n//I: fn edge_at(px: vec2u, p: vec3f, n: vec3f, d: vec3f, inst: i32, t: f32) -> Edge {\n//I:   var e = Edge(vec3f(0.0), 0.0, vec2f(0.0), 0.0, false);\n//I:   let tol = 4.0 * select(t, cam.eye.w, cam.eye.w > 0.0) * cam.scale / f32(cam.height);\n//I:   // (How far over the floor, where there is one: a part meets it in a fold inwards.)\n//I:   let over = select(1e30, abs(cam.eye.z + p.z - lit.sky_e.w), (lit.flags & GROUND) != 0u);\n//I:   // (`pixel_dir`'s ray before it is made a unit, and a pixel's step of it each way.)\n//I:   let fx = (2.0 * (f32(px.x) + 0.5) / f32(cam.width) - 1.0) * cam.aspect * cam.scale;\n//I:   let fy = (1.0 - 2.0 * (f32(px.y) + 0.5) / f32(cam.height)) * cam.scale;\n//I:   let dd = cam.fwd.xyz + cam.right.xyz * fx + cam.up.xyz * fy;\n//I:   let sx = cam.right.xyz * (2.0 * cam.aspect * cam.scale / f32(cam.width));\n//I:   let sy = cam.up.xyz * (-2.0 * cam.scale / f32(cam.height));\n//I:   let facing = max(abs(dot(n, d)), 0.25);\n//I:   // (A band of rows drawn a submission at a time: the rows under it are an\n//I:   // older picture's until theirs is, unless every band has already filled gbuf.)\n//I:   let y_end = i32(select(cam.height, min(round.y0 + round.rows, cam.height), round.listed == 0u && (round.spare.x & ROUND_GBUF_READY) == 0u));\n//I:   for (var k = 0u; k < 4u; k++) {\n//I:     let off = vec2i(select(0, 1 - i32(k & 2u), (k & 1u) == 0u), select(0, 1 - i32(k & 2u), (k & 1u) != 0u));\n//I:     let q = vec2i(px) + off;\n//I:     if q.x < 0 || q.y < 0 || q.x >= i32(cam.width) || q.y >= y_end {\n//I:       continue;\n//I:     }\n//I:     let Q = &gbuf[u32(q.y) * cam.width + u32(q.x)];\n//I:     if ((*Q).flags & UNFINISHED) != 0u {\n//I:       continue;\n//I:     }\n//I:     let hop = vec2f(off);\n//I:     if (*Q).inst < 0 {\n//I:       // (Nothing solid: the backdrop, or the floor.)\n//I:       if over < 2.0 * tol {\n//I:         e.crease = 1.0;\n//I:       } else {\n//I:         e.rim += hop;\n//I:       }\n//I:       continue;\n//I:     }\n//I:     let dq0 = dd + sx * hop.x + sy * hop.y;\n//I:     let dq = select(dq0 * inverseSqrt(dot(dq0, dq0)), d, cam.eye.w > 0.0);\n//I:     let tq = (*Q).t;\n//I:     var nq = vec3f((*Q).nx, (*Q).ny, (*Q).nz);\n//I:     nq = select(nq, -nq, dot(nq, dq) > 0.0);\n//I:     let dp = select(dq * tq - p, d * (tq - t) + (sx * hop.x + sy * hop.y) * cam.eye.w, cam.eye.w > 0.0);\n//I:     // (Two faces that meet between the pixels: each point within a pixel\n//I:     // or two, as the other face shows it, of the other's plane. Else one\n//I:     // is in front of the other.)\n//I:     if abs(dot(dp, n)) * max(abs(dot(nq, dq)), 0.25) <= tol && abs(dot(dp, nq)) * facing <= tol {\n//I:       let sharp = smoothstep(0.03, 0.3, 1.0 - dot(n, nq));\n//I:       if dot(dp, nq - n) <= 0.0 {\n//I:         e.crease = max(e.crease, sharp);\n//I:       } else if k < 2u && (*Q).inst == inst && sharp > e.ridge {\n//I:         let sun = (*Q).sun & LAMP_MASK;\n//I:         e.ridge = sharp;\n//I:         e.n = nq;\n//I:         e.lamp = ((lit.flags & SHADOW) == 0u || (sun != 0u && sun != 3u)) && dot(nq, lit.sun.xyz) > 0.0;\n//I:       }\n//I:     } else if tq > t {\n//I:       // (Behind it the part itself, a bore's far wall, a seam's floor: no\n//I:       // studio's light comes round from there.)\n//I:       if (*Q).inst != inst {\n//I:         e.rim += hop;\n//I:       }\n//I:     } else {\n//I:       // (Within 6 mm in front: a plate on a plate, a screw's head on its seat.)\n//I:       e.crease = max(e.crease, 0.6 * (1.0 - smoothstep(0.0, 6.0, t - tq)));\n//I:     }\n//I:   }\n//I:   return e;\n//I: }\n// Where a pixel's paint is read, in its body's millimetres (the frame its\n// paint is written in): where the ray meets the body (the eye and the ray in\n// the body's grid units, `insts`, as the first pass put them), then `inward`\n// mm into the material, against the normal `n` that faces the eye.\n//\n// Not at the hit itself, which is on either side of the surface: a crossing\n// is closed to within 2 µm (the browser's moving picture, cross_sampling.wgsl\n// `cross_fast`). Over a face two pieces of a paint end on (a heatsink cut by\n// the shroud's cap, both topped at one height) the two are equally near, and\n// the paint (std.ink `paint`) is the heatsink's; just under it, the cap's.\n// Read at the hit, the face was one or the other pixel by pixel: rings. Just\n// inside, the point is in one piece and out of the other by twice `inward`.\nfn paint_point(g: G, d: vec3f, n: vec3f, inward: f32) -> vec3f {\n  let I = &insts[u32(g.inst)];\n  let og = vec3f((*I).m0.w, (*I).m1.w, (*I).m2.w) + vec3f(dot((*I).m0.xyz, pixel_origin), dot((*I).m1.xyz, pixel_origin), dot((*I).m2.xyz, pixel_origin));\n  let dg = vec3f(dot((*I).m0.xyz, d), dot((*I).m1.xyz, d), dot((*I).m2.xyz, d));\n  let ng = vec3f(dot((*I).m0.xyz, n), dot((*I).m1.xyz, n), dot((*I).m2.xyz, n)) * (*I).unit.xyz;\n  return (*I).lo.xyz + (og + dg * g.t) * (*I).unit.xyz - ng * (inward * inverseSqrt(max(dot(ng, ng), 1e-30)));\n}\n// How far in the paint is read (`paint_point`): a tenth of a pixel, and at\n// least 4 µm: past a moving crossing's 2 µm and a single's rounding of a\n// depth far from the eye (a resting picture's hits are within nanometres:\n// tests/lit.rs `pieces_ending_on_one_face_paint_it_one_colour`), and far\n// under any piece drawn to be seen (a fan's blade is half a millimetre).\nfn paint_inward(t: f32) -> f32 {\n  return max(0.004, 0.1 * select(t, cam.eye.w, cam.eye.w > 0.0) * 2.0 * cam.scale / f32(cam.height));\n}\n\n// A look's seventh number (looks.rs `Finish`): its grain (bits 0..2; the\n// body's axis it follows, 2..4; how steep, 4..12) and the light it gives of\n// itself (12..24: common.wgsl `glow_of`).\nconst GRAIN: u32 = 3u;\n// A lattice point's height in -1..1.\nfn grain_hash(c: vec3i) -> f32 {\n  let h = bitcast<vec3u>(c) * vec3u(73856093u, 19349663u, 83492791u);\n  var x = h.x ^ h.y ^ h.z;\n  x = (x ^ (x >> 16u)) * 0x7feb352du;\n  x = (x ^ (x >> 15u)) * 0x846ca68bu;\n  x = x ^ (x >> 16u);\n  return f32(x >> 8u) * (2.0 / 16777216.0) - 1.0;\n}\n// How smooth noise slopes at x, from the eight lattice points round x\n// (Quilez's value noise's derivatives; the grain wants no height).\nfn grain_slope(x: vec3f) -> vec3f {\n  let i = floor(x);\n  let f = x - i;\n  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);\n  let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);\n  let c = vec3i(i);\n  let a = grain_hash(c);\n  let b = grain_hash(c + vec3i(1, 0, 0));\n  let cc = grain_hash(c + vec3i(0, 1, 0));\n  let d = grain_hash(c + vec3i(1, 1, 0));\n  let e = grain_hash(c + vec3i(0, 0, 1));\n  let ff = grain_hash(c + vec3i(1, 0, 1));\n  let g = grain_hash(c + vec3i(0, 1, 1));\n  let h = grain_hash(c + vec3i(1, 1, 1));\n  let k1 = b - a;\n  let k2 = cc - a;\n  let k3 = e - a;\n  let k4 = a - b - cc + d;\n  let k5 = a - cc - e + g;\n  let k6 = a - b - e + ff;\n  let k7 = -a + b + cc - d + e - ff - g + h;\n  return du * vec3f(\n    k1 + k4 * u.y + k6 * u.z + k7 * u.y * u.z,\n    k2 + k5 * u.z + k4 * u.x + k7 * u.z * u.x,\n    k3 + k6 * u.x + k5 * u.y + k7 * u.x * u.y,\n  );\n}\n// A grain (looks.rs `GRAINS`) turns the shading's normal, never the shape:\n// the hit, its shadow and its occlusion stay the exact surface's. Brushed:\n// fine lines along the body's axis; turned: rings around it; blasted: an\n// even stipple. Two scales of it, each faded out as it nears a pixel's\n// width on the surface (what it would alias into; wider where the surface\n// turns away from the eye), its slopes then a little more roughness. Lines\n// blur the mirror across them (`Surf.aniso`).\nfn grained(s: ptr<function, Surf>, g: G, d: vec3f, t: f32, finish: u32) {\n  let kind = finish & GRAIN;\n  let ax = (finish >> 2u) & 3u;\n  let steep = f32((finish >> 4u) & 255u) * (0.25 / 255.0);\n  let period = select(select(0.12, 0.18, kind == 2u), 0.15, kind == 1u);\n  // (A pixel's width where the ray lands, stretched along the surface as it\n  // turns away: up to ten times, past which the grain is gone anyway.)\n  let facing = max(abs(dot((*s).n, d)), 0.1);\n  let pixel = max(select(t, cam.eye.w, cam.eye.w > 0.0) * 2.0 * cam.scale / f32(cam.height) / facing, 1e-7);\n  let ii = u32(g.inst);\n  var n = normalize((*s).n);\n  var axis = vec3f(0.0);\n  // Both scales already under a pixel (the second is finer still): no slope,\n  // all of it roughness, and the body's place and axes unread (the many\n  // pixels of a whole model in view): what the loop below gives with every\n  // `keep` 0, to the bit.\n  let amp1 = steep * 0.6;\n  var lost = steep * steep + amp1 * amp1;\n  if period <= pixel {\n    if kind != 3u {\n      // (Only the one axis the lines follow: a row of `insts`' map to its grid.)\n      if ax == 0u {\n        axis = insts[ii].m0.xyz;\n      } else if ax == 1u {\n        axis = insts[ii].m1.xyz;\n      } else {\n        axis = insts[ii].m2.xyz;\n      }\n      axis = normalize(axis);\n    }\n  } else {\n    let I = &insts[ii];\n    let e = select(select(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), ax == 1u), vec3f(1.0, 0.0, 0.0), ax == 0u);\n    // (A body's axes where the eye is: the rows of `insts`' map to its grid.)\n    let r0 = normalize((*I).m0.xyz);\n    let r1 = normalize((*I).m1.xyz);\n    let r2 = normalize((*I).m2.xyz);\n    axis = r0 * e.x + r1 * e.y + r2 * e.z;\n    // Brushed: slow along the axis; turned: slow across it.\n    let stretch = select(select(vec3f(1.0), mix(vec3f(0.025), vec3f(1.0), e), kind == 2u), mix(vec3f(1.0), vec3f(0.025), e), kind == 1u);\n    // (`body_point`, from the one read of the body above.)\n    let og = vec3f((*I).m0.w, (*I).m1.w, (*I).m2.w) + vec3f(dot((*I).m0.xyz, pixel_origin), dot((*I).m1.xyz, pixel_origin), dot((*I).m2.xyz, pixel_origin));\n    let dg = vec3f(dot((*I).m0.xyz, d), dot((*I).m1.xyz, d), dot((*I).m2.xyz, d));\n    let bp = (*I).lo.xyz + (og + dg * g.t) * (*I).unit.xyz;\n    var slope = vec3f(0.0);\n    lost = 0.0;\n    var p = period;\n    var amp = steep;\n    for (var o = 0u; o < 2u; o++) {\n      let keep = smoothstep(1.0, 3.0, p / pixel);\n      if keep > 0.0 {\n        slope += grain_slope(bp * stretch / p + f32(o) * 17.31) * stretch * (amp * keep);\n      }\n      lost += amp * amp * (1.0 - keep * keep);\n      p *= 0.37;\n      amp *= 0.6;\n    }\n    let gw = r0 * slope.x + r1 * slope.y + r2 * slope.z;\n    n = normalize((*s).n - (gw - (*s).n * dot(gw, (*s).n)));\n  }\n  (*s).n = n;\n  // (Lines' slopes are mostly their streak already: `Surf.aniso`, `streaked`.)\n  (*s).rough = min(sqrt((*s).rough * (*s).rough + select(0.5, 0.15, kind != 3u) * lost), 1.0);\n  if kind != 3u {\n    let along = select(cross(axis, n), axis - n * dot(axis, n), kind == 1u);\n    let l = length(along);\n    if l > 0.2 {\n      (*s).t = along / l;\n      (*s).aniso = -0.55 * smoothstep(0.2, 0.5, l);\n    }\n  }\n}\n\n// What lines (`grained`) mirror: their grooves scatter the mirror across them\n// (along `b`), so three mirrors fanned across the lines, each blurred as the\n// surface is (sharper taps measured darker and gappier: three thin copies of a\n// softbox, not one wide streak), each dimmed where it dips below the true\n// surface `n0` (where it would see the part, not the sky) and the three then\n// shared out again among those left: a silhouette keeps the centre's light.\n// The centre's own dip is the caller's.\nfn streaked(s: Surf, v: vec3f, n0: vec3f) -> vec3f {\n  let b = cross(s.n, s.t);\n  let spread = abs(s.aniso) * clamp(s.rough * 1.45, 0.11, 0.58);\n  var sum = vec3f(0.0);\n  var weight = 0.0;\n  for (var k = -2; k <= 2; k++) {\n    let frac = f32(k) * 0.5;\n    let m = normalize(s.n + (frac * spread) * b);\n    let d = m * (2.0 * dot(m, v)) - v;\n    let under = clamp(1.0 + 1.2 * dot(d, n0), 0.0, 1.0);\n    let kw = select(select(0.11, 0.22, abs(k) == 1), 0.34, k == 0);\n    let w = kw * under * under;\n    sum += mirrored(d, s.rough) * w;\n    weight += w;\n  }\n  return sum / max(weight, 1e-4);\n}\n// The sky a part of roughness `r` mirrors in direction `d`, from the table\n// (or the prefiltered HDR studio softbox cubemap when //I: is enabled: its\n// faces are written for the very direction a lookup sends, studio_env.wgsl\n// `cube_dir`).\nfn mirrored(d: vec3f, r: f32) -> vec3f {\n//I:   return textureSampleLevel(studio_env, studio_samp, d, clamp(r, 0.0, 1.0) * 6.0).rgb;\n//I:   /*\n  let hs = 361.0;\n  let rs = 17.0;\n  let u = clamp((asin(clamp(d.z, -1.0, 1.0)) / PI + 0.5) * (hs - 1.0), 0.0, hs - 1.0);\n  let w = clamp(r, 0.0, 1.0) * (rs - 1.0);\n  let j = min(u32(u), 359u);\n  let k = min(u32(w), 15u);\n  let fu = u - f32(j);\n  let frac = w - f32(k);\n  let base = select(17u * 361u, 0u, (lit.flags & GROUND) != 0u) + k * 361u + j;\n  let a = mix(sky_rough_at(base), sky_rough_at(base + 1u), fu);\n  let b = mix(sky_rough_at(base + 361u), sky_rough_at(base + 362u), fu);\n  return mix(a, b, frac);\n//I:   */\n}\n//I: fn studio_floor_base() -> vec3f {\n//I:   if lay.spare0 == 1u { return vec3f(0.011, 0.013, 0.018); }\n//I:   if lay.spare0 == 2u { return vec3f(0.52, 0.50, 0.47); }\n//I:   return vec3f(0.72, 0.73, 0.75);\n//I: }\n//I: fn studio_backdrop(d: vec3f) -> vec3f {\n//I:   let fb = studio_floor_base();\n//I:   let base = (WARM * (lit.sun.w * lit.sun.z) + lit.sky_e.xyz) * (fb / PI);\n//I:   let grad = clamp(d.z * 0.5 + 0.5, 0.0, 1.0);\n//I:   let edge = select(POOL_EDGE, 0.72, lay.spare0 == 1u);\n//I:   return base * (edge * mix(0.90, 1.08, grad));\n//I: }\n//I: // The pool of light a part stands in on the sweep: the floor a little\n//I: // brighter under it and dimmer away from it, as far as where it has faded\n//I: // into the backdrop (`faded`), which is as dim as the pool's edge. So the\n//I: // part sits in the picture's brightest place and not in an even grey.\n//I: const POOL_EDGE: f32 = 0.90;\n//I: fn studio_pool(p: vec3f) -> f32 {\n//I:   let q = cam.eye.xyz + p - lit.centre.xyz;\n//I:   let x = min(1.0, sqrt(q.x * q.x + q.y * q.y) / lit.centre.w);\n//I:   let edge = select(POOL_EDGE, 0.72, lay.spare0 == 1u);\n//I:   let peak = select(1.06, 1.02, lay.spare0 == 1u);\n//I:   return mix(peak, edge, smoothstep(0.08, 1.0, x));\n//I: }\n// The floor with nothing on it: the floor fades into this far away, so\n// there is no horizon, only what the machine does to the floor.\nfn backdrop() -> vec3f {\n  return (WARM * (lit.sun.w * lit.sun.z) + lit.sky_e.xyz) * (0.42 / PI);\n}\n// Film-like roll-off (Narkowicz's fit of ACES), then the display's curve.\nfn film(c: vec3f) -> vec3f {\n  return clamp(c * (2.51 * c + 0.03) / (c * (2.43 * c + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));\n}\n//I: // Studio PBR Neutral tone map (Khronos PBR Neutral + smooth AgX-style highlight\n//I: // desaturation): preserves deep blacks on anodised aluminium and rubber without\n//I: // milky lift, keeps exact hues on PETG/FR-4/anodising, and rolls bright metallic\n//I: // speculars and LEDs cleanly to luminous white with zero hue skew.\n//I: fn studio_neutral(lin: vec3f) -> vec3f {\n//I:   var c = max(lin, vec3f(0.0));\n//I:   let lo = min(c.x, min(c.y, c.z));\n//I:   let offset = select(0.018, 0.45 * (lo - 6.25 * lo * lo), lo < 0.08);\n//I:   c = max(c - vec3f(offset), vec3f(0.0));\n//I:   let peak = max(c.x, max(c.y, c.z));\n//I:   const START: f32 = 0.68;\n//I:   if peak > START {\n//I:     let d = 1.0 - START;\n//I:     let new_peak = 1.0 - (d * d) / (peak + d - START);\n//I:     c *= new_peak / peak;\n//I:     let g = 1.0 - 1.0 / (0.15 * (peak - new_peak) + 1.0);\n//I:     c = mix(c, vec3f(new_peak), g);\n//I:   }\n//I:   return clamp(c, vec3f(0.0), vec3f(1.0));\n//I: }\nfn curve(lin: vec3f) -> vec3f {\n//I:   let x = studio_neutral(lin);\n//I:   return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, 12.92 * x, x <= vec3f(0.0031308));\n//I:   /*\n  let x = film(lin);\n  return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, 12.92 * x, x <= vec3f(0.0031308));\n//I:   */\n}\n\n// The mirror's strength head on (Schlick's f0): a dielectric's 4%, a metal's own colour.\nfn f0_of(s: Surf) -> vec3f {\n  return vec3f(0.04) * (1.0 - s.metal) + s.base * s.metal;\n}\n// What surface `s` returns towards the eye along `v`: the lamp where it sees\n// it (`sunlit`), the sky and the studio, less what its short rays found in\n// the way (`sun`'s, `//A:`), and on the floor its map's shade (`//G:`).\n// `n0`: the surface's own normal, which a grain turns `s.n` from (its coat\n// lies on `n0`). `shadowed`: another part keeps the lamp off it. `blur`: the\n// least roughness it mirrors the studio with (an edge's break).\nfn shade_solid(s: Surf, v: vec3f, n0: vec3f, ground: bool, sunlit: bool, shadowed: bool, blur: f32, sun: u32) -> vec3f {\n  var lamp = vec3f(0.0);\n  if sunlit {\n    lamp = returns(s, v, lit.sun.xyz);\n  }\n  // The sky as if nothing were in the way: its matte part and its mirror\n  // part, blurred by the part's roughness.\n  let k = 0.5 + 0.5 * s.n.z;\n  var e = sky(vec3f(0.0, 0.0, -1.0)) * PI * (1.0 - k) + lit.sky_e.xyz * k;\n//I:   // Studio floor bounce matches the actual studio sweep (dark sweep in Dark Studio,\n//I:   // bright luminous sweep in Lightbox) instead of legacy daytime floor bounce.\n//I:   let floor_e = (WARM * (lit.sun.w * max(lit.sun.z, 0.0)) + lit.sky_e.xyz) * studio_floor_base() * 0.85;\n//I:   e = floor_e * (1.0 - k) + lit.sky_e.xyz * k;\n  var diffuse = s.base * e * ((1.0 - s.metal) / PI);\n//I:   if !ground {\n//I:     let env_diff = mirrored(s.n, 1.0) * (0.55 * PI);\n//I:     diffuse = s.base * mix(e, env_diff, 0.55) * ((1.0 - s.metal) / PI);\n//I:   }\n  let refl_dir = s.n * (2.0 * dot(s.n, v)) - v;\n  var env_refl = vec3f(0.0);\n//B:   if s.aniso != 0.0 {\n//B:     env_refl = streaked(s, v, n0);\n//B:   } else {\n  var env_rough = s.rough;\n//I:   env_rough = max(env_rough, blur);\n  env_refl = mirrored(refl_dir, env_rough);\n//B:   }\n//B:   // (A mirror the grain turned below the true surface sees the part, not the sky.)\n//B:   let under = clamp(1.0 + 1.2 * dot(refl_dir, n0), 0.0, 1.0);\n//B:   env_refl *= under * under;\n  let ab = sheen_ab(s, v);\n  let f0 = f0_of(s);\n  var reflection = (f0 * ab.x + vec3f(ab.y)) * env_refl;\n//I:   if !ground {\n//I:     // What the mirror part returns the matte part cannot: a matte\n//I:     // surface's edges are not lit twice over (Karis's fit, f0 0.04).\n//I:     // And what a rough metal returns in more than one bounce among its\n//I:     // facets, which one GGX bounce leaves out and which keeps rough\n//I:     // aluminium from going grey (Fdez-Aguera 2019).\n//I:     diffuse *= 1.0 - (0.04 * ab.x + ab.y);\n//I:     reflection *= vec3f(1.0) + f0 * (1.0 / max(ab.x + ab.y, 0.5) - 1.0);\n//I:     // A thin clear coat over smooth paint and anodising, over any grain:\n//I:     // its own sharp mirror and highlight, and what it mirrors the layer\n//I:     // under it does not get. Fades out on bare metals so raw aluminium,\n//I:     // steel, brass and copper keep full unattenuated metallic reflectance.\n//I:     let w = 0.3 * (1.0 - smoothstep(0.2, 0.6, s.rough)) * (1.0 - 0.85 * smoothstep(0.7, 0.95, s.metal));\n//I:     if w > 0.0 {\n//I:       let coat_rough = max(s.rough * 0.35, 0.05);\n//I:       let coat = (0.04 + 0.96 * pow5(1.0 - max(dot(n0, v), 0.0))) * w;\n//I:       let rc = n0 * (2.0 * dot(n0, v)) - v;\n//I:       diffuse *= 1.0 - coat;\n//I:       reflection = reflection * (1.0 - coat) + mirrored(rc, coat_rough) * coat;\n//I:       // (The lamp's light crosses the coat twice, in along l and out\n//I:       // along v, and loses what it mirrors each way.)\n//I:       let coat_l = (0.04 + 0.96 * pow5(1.0 - max(dot(n0, lit.sun.xyz), 0.0))) * w;\n//I:       lamp *= (1.0 - coat) * (1.0 - coat_l);\n//I:       if sunlit {\n//I:         lamp += vec3f(coat_returns(n0, v, lit.sun.xyz, coat_rough) * w);\n//I:       }\n//I:     }\n//I:   }\n//I:   if !ground && shadowed {\n//I:     // In another part's shadow: what keeps the lamp off a place keeps\n//I:     // some of the studio's light off it too (it is near, and in the\n//I:     // way of the sky by the lamp). Without rays of its own to say how\n//I:     // much: 0.7 of it left, so the inside of a machine is dimmer than\n//I:     // its outside and a shadow on a part is one. (A mirror's own, less:\n//I:     // what it mirrors is one way, mostly not the way of the lamp.)\n//I:     diffuse *= 0.7;\n//I:     reflection *= mix(1.0, 0.7, smoothstep(0.08, 0.5, s.rough));\n//I:   }\n//A:   var occlusion = f32((sun >> AO_SHIFT) & 255u) * (0.8 / 255.0);\n//A: //G:   // (The floor's shade is its map's alone, `ground_shade_at`: its short rays are not cast, ao.wgsl `ao_cast`.)\n//A: //G:   occlusion = select(occlusion, 0.0, ground);\n//A: //I:   if occlusion > 0.0 {\n//A: //I:     let vis = clamp(1.0 - occlusion * 1.12, 0.0, 1.0);\n//A: //I:     // Jimenez multi-bounce colored diffuse AO keeps crevices on anodised parts and PETG rich in hue.\n//A: //I:     let ao_a = 2.0404 * s.base - vec3f(0.3324);\n//A: //I:     let ao_b = -4.7951 * s.base + vec3f(0.6417);\n//A: //I:     let ao_c = 2.7552 * s.base + vec3f(0.6903);\n//A: //I:     let diff_ao = clamp(vis * (vis * (vis * ao_a + ao_b) + ao_c), vec3f(0.0), vec3f(1.0));\n//A: //I:     // Lagarde/Frostbite specular occlusion darkens metallic crevices, heatsink fins, and bores realistically.\n//A: //I:     let nv_ao = max(dot(s.n, v), 0.0);\n//A: //I:     let spec_ao = clamp(pow(nv_ao + vis, exp2(-16.0 * s.rough - 1.0)) - 1.0 + vis, 0.0, 1.0);\n//A: //I:     diffuse *= diff_ao;\n//A: //I:     reflection *= mix(0.22, 1.0, mix(vis, spec_ao, 0.72));\n//A: //I:   }\n//A: //I:   /*\n//A:   diffuse *= 1.0 - occlusion;\n//A:   reflection *= 1.0 - occlusion * smoothstep(0.08, 0.65, s.rough);\n//A: //I:   */\n//G:   if ground {\n//G:     // The sweep is lit as a photographer lights one: mostly by the\n//G:     // studio from all round, the lamp only FLOOR_KEY of what it gives a\n//G:     // part (the rest of its light on the floor comes from all round\n//G:     // too: an open floor is as bright as it was). So the lamp's shadow\n//G:     // is a light one, and what grounds a part is the soft shade under\n//G:     // and round it: the studio's light the part itself keeps off.\n//G:     // (Of the lamp's matte light alone: its highlight on a glossy floor is the lamp's.)\n//G:     // (`dim`, not the pass's own name: web/src/shaders.ts `liveWgsl` keeps what a name reads.)\n//G:     let dim = ground_shade_at(s.p);\n//G:     // (The lamp's matte light as `returns` has it: less what the floor mirrors of it.)\n//G:     let vl = v + lit.sun.xyz;\n//G:     let matte = 0.96 * (1.0 - pow5(1.0 - max(dot(v, vl) * inverseSqrt(max(dot(vl, vl), 1e-12)), 0.0)));\n//G:     let fill = s.base * (max(lit.sun.z, 0.0) * matte * (1.0 - FLOOR_KEY) / PI);\n//G:     diffuse += fill * WARM * lit.sun.w;\n//G:     if sunlit {\n//G:       lamp = max(lamp - fill, vec3f(0.0));\n//G:     }\n//G:     diffuse *= 1.0 - dim;\n//G:     reflection *= 1.0 - dim;\n//G:     lamp *= 1.0 - 0.52 * dim;\n//G:   }\n//I:   if ground {\n//I:     // (The pool: of the floor's matte light, and damped floor glare in Dark Studio so the\n//I:     // obsidian sweep stays sleek without a bright grey circular spotlight blob.)\n//I:     let pool = studio_pool(s.p);\n//I:     diffuse *= pool;\n//I:     lamp *= pool;\n//I:     reflection *= select(1.0, 0.28, lay.spare0 == 1u);\n//I:   }\n  return lamp * WARM * lit.sun.w + diffuse + reflection;\n}\n\n//Y: // A group's painted pixels (`shade_pixel`): how many, each's place among\n//Y: // them, and where they are put in `left`, all together.\n//Y: var<workgroup> wg_paint_n: atomic<u32>;\n//Y: var<workgroup> wg_paint_base: u32;\n//Y: var<private> paint_k: u32 = 0xffffffffu;\n@compute @workgroup_size(8, GROUP_SIZE / 8u)\nfn shade(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {\n  begin_group(lane, wg.x + 65536u * wg.y);\n  // (This round's pixels, and not one left unfinished: common.wgsl `Round`.)\n  let px = pixel_of(id);\n  // When shade shares round 0 with trace, skip shading if any pixel was left\n  // unfinished so edge_at only runs after every neighbour in gbuf is final.\n  if BOUNDED && (round.spare.x & ROUND_DEFER_SHADE) != 0u && atomicLoad(&left[0]) != 0u {\n    if id.x == 0u && id.y == 0u {\n      atomicStore(&left[4], 1u);\n    }\n  } else if px.x != 0xffffffffu {\n    shade_pixel(px);\n  }\n//Y:   // The group's painted pixels side by side in `left`, one count added for\n//Y:   // them all: a group of `shade_paint` is then neighbours on the screen, which\n//Y:   // mostly share a leaf of their paint, not the 64 that took a place first.\n//Y:   // (A group's memory starts at 0.)\n//Y:   workgroupBarrier();\n//Y:   if lane == 0u {\n//Y:     let n = atomicLoad(&wg_paint_n);\n//Y:     if n > 0u {\n//Y:       wg_paint_base = atomicAdd(&left[PAINTED], n);\n//Y:     }\n//Y:   }\n//Y:   workgroupBarrier();\n//Y:   if paint_k != 0xffffffffu {\n//Y:     atomicStore(&left[LEFT_AT + wg_paint_base + paint_k], px.y * cam.width + px.x);\n//Y:   }\n  end_group();\n}\n//K: // The painted pixels a shade without paint left (`//Y:`, web/src/shader_plan.ts), 32 a\n//K: // group and packed tight: the 2% of a picture that is painted, scattered, would\n//K: // otherwise hold every group of the whole picture's shade to its slowest lane and\n//K: // the paint's registers. 32, not 64: half the group's memory for the\n//K: // interpreter's registers (interp.wgsl `F_LANES`), twice the groups a core\n//K: // holds. Its groups are planned by `plan_paint` (plan_sheets.wgsl).\n//K: @compute @workgroup_size(32)\n//K: fn shade_paint(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u) {\n//K:   let group = wg.x + 65535u * wg.y;\n//K:   begin_group(lane, group);\n//K:   let k = group * 32u + lane;\n//K:   if k < atomicLoad(&left[PAINTED]) {\n//K:     let i = atomicLoad(&left[LEFT_AT + k]);\n//K:     shade_pixel(vec2u(i % cam.width, i / cam.width));\n//K:   }\n//K:   end_group();\n//K: }\nfn shade_pixel(px: vec2u) {\n  let i = px.y * cam.width + px.x;\n//W:   var stand_in = false;\n  let g = gbuf[i];\n//W:   if lit.sample == 0u {\n//W:     src_meta(i, g);\n//W:   }\n  if (g.flags & UNFINISHED) != 0u {\n    // (Not drawn in this submission; a later round draws it. The first\n    // picture of a sum empties its sum, so nothing of another picture's is\n    // left in it where none of this one's comes. Its colour, an older\n    // picture's, is marked so: alpha 0.)\n    image[i] &= 0x00ffffffu;\n    if lit.sample == 1u {\n      sum_store(i, vec4f(0.0));\n    }\n//W:     // (A browser's is presented as it is. So the samples that did finish; or\n//W:     // else what was found behind the box it waits for, marked a stand-in:\n//W:     // display.wgsl `STAND_IN`.)\n//W:     let a = sum_load(i);\n//W:     if lit.sample > 1u && a.w > 0.0 {\n//W:       image[i] = pack4x8unorm(vec4f(a.xyz / a.w, 1.0));\n//W:       return;\n//W:     }\n//W:     stand_in = true;\n//W:   }\n//W:   if (g.flags & UNFINISHED) != 0u && !stand_in {\n    return;\n  }\n  let d = pixel_dir(px);\n  let v = -d;\n  let seen = seen(g, d);\n  let hit = seen.hit;\n  let ground = seen.ground;\n  var s: Surf;\n  s.n = seen.n;\n  var finish = 0u;\n  if ground {\n    s.base = vec3f(0.42);\n    s.metal = 0.0;\n    s.rough = 0.9;\n//I:     s.base = studio_floor_base();\n//I:     s.rough = select(0.78, 0.38, lay.spare0 == 1u);\n  } else if hit {\n    let l = look_at(g.look);\n//Y:     // Painted: left to `shade_paint`, which draws it with its paint after\n//Y:     // this pass (one word a pixel, up from `LEFT_AT`: a browser's `left`\n//Y:     // holds no pixel for a later round).\n//Y:     if bitcast<u32>(l.spare.y) != 0u {\n//Y:       paint_k = atomicAdd(&wg_paint_n, 1u);\n//Y:       return;\n//Y:     }\n    s.base = l.base;\n    s.metal = l.metal;\n    s.rough = l.rough;\n//K:     // Paint a field gives on a part drawn from its formula (src/shapes.rs):\n//K:     // the look's eighth number is k + 1, part k's paint made shader code,\n//K:     // run where the ray lands; a channel it does not give is the look's.\n//K:     // Paid for first, a unit a step (and eight for its channels),\n//K:     // as any work of a submission is (common.wgsl); refused, the pixel\n//K:     // is drawn in a later round.\n//K:     _ = geo_word(0u); // (bound whatever the paint reads: lit/mod.rs)\n//K:     let kp = bitcast<u32>(l.spare.y);\n//K:     if kp != 0u {\n//K:       let bp = paint_point(g, d, seen.n, paint_inward(seen.t));\n//K:       // (Unbounded, a browser's: nothing to pay, nothing refused.)\n//K:       if BOUNDED {\n//K:         let cost = changing_units(changing_paint_steps(kp - 1u, bp), 1u) + 8u;\n//K:         begin_work();\n//K:         while !spend(cost) && more_work() {\n//K:         }\n//K:         end_work(i);\n//K:         if ran_out() {\n//K:           image[i] &= 0x00ffffffu;\n//K:           if lit.sample == 1u {\n//K:             sum_store(i, vec4f(0.0));\n//K:           }\n//K:           return;\n//K:         }\n//K:       }\n//K:       let c = changing_paint(kp - 1u, bp);\n//K:       let rgb = linear(clamp(vec3f(c[0], c[1], c[2]), vec3f(0.0), vec3f(1.0)));\n//K:       s.base = select(s.base, rgb, vec3<bool>(c[0] > -1e29, c[1] > -1e29, c[2] > -1e29));\n//K:       s.metal = select(s.metal, clamp(c[3], 0.0, 1.0), c[3] > -1e29);\n//K:       s.rough = select(s.rough, max(clamp(c[4], 0.0, 1.0), 0.08), c[4] > -1e29);\n//K:     }\n    finish = u32(l.spare.x);\n//B:     if (finish & GRAIN) != 0u {\n//B:       grained(&s, g, d, seen.t, finish);\n//B:     }\n  }\n  s.p = pixel_origin + d * seen.t;\n  var c = backdrop();\n//I:   c = studio_backdrop(d);\n//I:   var edge = Edge(vec3f(0.0), 0.0, vec2f(0.0), 0.0, false);\n//I:   var edge_cover = 0.0;\n//I:   if hit && !ground {\n//I:     // (How much of the pixel a break of EDGE_MM is.)\n//I:     edge_cover = clamp(EDGE_MM * f32(cam.height) / max(select(seen.t, cam.eye.w, cam.eye.w > 0.0) * 2.0 * cam.scale, 1e-6), 0.0, 1.0);\n//I:     edge = edge_at(px, s.p, seen.n, d, g.inst, seen.t);\n//I:   }\n  if hit {\n    // The lamp, unless the lamp pass found something solid between it and\n    // here, or the true surface faces away from it: the lamp pass sends no\n    // ray from there (2), and a grain may turn the shading's normal to it.\n    // (Without shadows, SHADOW unset, nothing is shadowed: quality.ts's `performance`.)\n    let lighting = g.sun;\n    var direct = lighting;\n    direct &= LAMP_MASK;\n//W:     // (No lamp's ray was sent from what stands in: it is not in a shadow.)\n//W:     if stand_in {\n//W:       direct = 1u;\n//W:     }\n    let shadowed = (lit.flags & SHADOW) != 0u && (direct == 0u || direct == 3u);\n    let sunlit = !shadowed && dot(seen.n, lit.sun.xyz) > 0.0;\n    c = shade_solid(s, v, seen.n, ground, sunlit, shadowed, 0.0, lighting);\n//I:     // A fold outwards: its break, `ridge` of the pixel, shaded as a face at\n//I:     // the fold's middle (it mirrors every way between its faces' ways: a\n//I:     // wide blur, and no grain's streak across it), lit where either face\n//I:     // sees the lamp, and mixed in as the share of the pixel it is: so a\n//I:     // break keeps its light however coarsely the picture is drawn.\n//I:     let ridge = edge.ridge * edge_cover;\n//I:     let mid = seen.n + edge.n;\n//I:     if ridge > 0.0 && dot(mid, mid) > 1e-6 {\n//I:       var break_s = s;\n//I:       break_s.n = normalize(mid);\n//I:       break_s.aniso = 0.0;\n//I:       let edge_blur = mix(0.42, 0.22, s.metal);\n//I:       let lit_break = shade_solid(break_s, v, break_s.n, false, sunlit || edge.lamp, shadowed && !edge.lamp, edge_blur, lighting);\n//I:       c = mix(c, lit_break, ridge);\n//I:     }\n//I:     if !ground {\n//I:       c *= 1.0 - 0.36 * edge.crease * edge_cover;\n//I:       // An outline's break turns edge-on to the eye, and mirrors the\n//I:       // studio from behind the part, a little to the outline's side.\n//I:       // (Not a round part's limb: its own shading has that already. Nor\n//I:       // a pixel with outlines on opposite sides, which add up to none.)\n//I:       let rl = dot(edge.rim, edge.rim);\n//I:       let sharp = smoothstep(0.15, 0.5, dot(seen.n, v)) * edge_cover;\n//I:       if rl > 0.5 && sharp > 0.0 {\n//I:         let side = (cam.right.xyz * edge.rim.x - cam.up.xyz * edge.rim.y) * inverseSqrt(rl);\n//I:         let rim_k = select(RIM, 0.30, lay.spare0 == 1u);\n//I:         c += mirrored(normalize(d + side * 0.45), 0.28) * (vec3f(1.0) - f0_of(s)) * (rim_k * sharp);\n//I:       }\n//I:     }\n    // Light of its own (an LED's lens): neither shadowed nor occluded.\n    if finish >= 4096u {\n      c += s.base * glow_of(finish);\n    }\n    if ground {\n      let f = faded(s.p);\n      var bg = backdrop();\n//I:       bg = studio_backdrop(d);\n      c = c * (1.0 - f) + bg * f;\n    }\n  }\n  if (g.flags & 1u) != 0u {\n    c = veil[i].glare + veil[i].tint * c;\n  }\n  // One very bright pixel is held to 20 (as `one` holds a sample).\n  let m = max(c.x, max(c.y, c.z));\n  if m > 20.0 {\n    c = c * (20.0 / m);\n  }\n  // A single lens and grain pattern across the whole picture, even when drawn in tiles.\n  var film_px = px;\n  var film_size = vec2u(cam.width, cam.height);\n//W:   if round.more.z != 0u {\n//W:     film_px += round.more.xy;\n//W:     film_size = round.more.zw;\n//W:   }\n//I:   // A lens's fall-off towards the picture's corners: clean bright sweep in Lightbox, subtle studio frame in Dark.\n//I:   let vg = (vec2f(film_px) + 0.5) / vec2f(film_size) - 0.5;\n//I:   let vig = select(0.05, 0.11, lay.spare0 == 1u);\n//I:   c *= 1.0 - vig * smoothstep(0.08, 0.5, dot(vg, vg));\n  var shown = curve(c * lit.exposure);\n//W:   if stand_in {\n//W:     image[i] = (pack4x8unorm(vec4f(shown, 0.0)) & 0x00ffffffu) | (1u << 24u);\n//W:     return;\n//W:   }\n  // At rest the window draws the picture again from eyes moved by parts of\n  // a pixel and shows the mean (view.rs): each pixel becomes the share of\n  // it each thing covers, as the screen's colours are mixed.\n  if lit.sample == 1u {\n    sum_store(i, vec4f(shown, 1.0));\n  } else if lit.sample > 1u {\n    let a = sum_load(i) + vec4f(shown, 1.0);\n    sum_store(i, a);\n    shown = a.xyz / a.w;\n  }\n  // Rounded to the screen's 256 levels at a point of its own in each pixel\n  // (interleaved gradient noise, Jimenez 2014), not always at the half: a\n  // gradient that changes by one level over hundreds of pixels, as the floor\n  // fading into the backdrop, is then a fine grain, not rings. The same in\n  // every picture of a pixel, so the moving picture stays the resting one.\n  var grain = fract(52.9829189 * fract(0.06711056 * f32(film_px.x) + 0.00583715 * f32(film_px.y)));\n//W:   // (The browser's moving picture is rounded at the half: its display\n//W:   // dithers it once, at the display's own size, display.wgsl; a grain here\n//W:   // would be scaled up and dithered over again.)\n//W:   if lit.sample == 0u {\n//W:     grain = 0.5;\n//W:   }\n  let o = vec3u(clamp(255.0 * shown + grain, vec3f(0.0), vec3f(255.0)));\n  image[i] = o.x | (o.y << 8u) | (o.z << 16u) | 0xff000000u;\n}\n";
// ../viewport/src/lit/formula_walk.wgsl?raw
var formula_walk_default = "// Parts drawn from their formula, marched in passes of their own (README,\n// \"Formulas in a pass of their own\"). The walk of the boxes (the eye's and\n// the lamp's passes, `//Q:` lines) runs no formula: where a ray comes to a\n// box of such a part it notes the box and goes on, and the pixel waits.\n// Then the march (formula_march.wgsl) runs the boxes of every waiting\n// pixel, each box's stretch cut in as many pieces as the GPU has threads\n// to spare, all at once in passes of small shaders; and a last pass\n// settles each pixel or puts it back for another round of the walk, which\n// passes every box marched before.\n//\n// Which boxes a round marches: of the boxes of formula parts the ray comes\n// to that no earlier round marched, the first few by (earliest possible\n// hit, box entry, instance, record). A cap can hit at the cut, before its\n// box entry. The first box left out bounds the walk and settling (`q`).\n// How many: F_KFIRST in the first round, twice as many each round after,\n// as far as the boxes' room (`fbox`) holds for every pixel the round walks,\n// at most F_KMOST. Room is handed out to a pixel at the first such box it\n// comes to; where there is none left, the pixel keeps none this round and\n// is walked again in the next (a round's waiting pixels hold room, not\n// every pixel of the picture).\n\n// What a pixel's rounds know (a slot each pixel of a submission's set; 36\n// bytes, frame.rs `FormulaJob`).\nstruct FJob {\n  q: f32,        // nearest possible hit of a box not kept (1e30: none)\n  unsure: f32,   // the nearest a box was left unsure, so far\n  best: f32,     // the nearest hit so far (1e30: none)\n  near: f32,     // (the eye) where the nearest clear body's bounds begin\n  packed: u32,   // flags (bits 0..4) | n (bits 5..9) | base (bits 10..31)\n  dtin: f32,     // the key of the last box marched: where the ray came in,\n  dinst: u32,    // its instance,\n  drec: u32,     // its record\n  band: f32,     // shader.wgsl `band_from`, so far\n}\nconst F_MARCHED: u32 = 1u;  // boxes up to the key d are done\nconst F_LAMP: u32 = 2u;     // a lamp's ray (any crossing stops it)\nconst F_MARCHED_CAP: u32 = 4u; // the resume key's earliest hit is at the cut\nconst F_EYE_DONE: u32 = 8u; // (carried) the eye's answer is in gbuf, the lamp's is waited on\nconst F_WAITS: u32 = 0x80000000u;\n\nstruct FLay {\n  cap: u32,\n  carry_cap: u32,\n  box_cap: u32,\n  job_at: u32,\n  list_at: u32,\n  carry_at: u32,\n  box_at: u32,\n  bin_at: u32, // fbin: a stage-0 march's boxes by group (fbin_scatter), box_cap words after fbox\n//LIVE:   live_at: u32, // lit/formula_live.wgsl: 0 where it is not asked\n//LIVE:   live_cells: u32, // (noted to ask)\n//LIVE:   live_blocks: u32,\n}\n@group(0) @binding(49) var<uniform> flay: FLay;\n// Packed formula scratch: [fjob | flist | fcarry | fbox | fbin] at offsets in `flay`.\n@group(0) @binding(50) var<storage, read_write> fmem: array<u32>;\n// Packed formula atomics: [fctl (0..16) | the march's groups (16..112) | fres (112..)].\n@group(0) @binding(52) var<storage, read_write> fatom: array<atomic<u32>>;\n// The dispatches' sizes (x, y, z, and a spare): the walk's, the march's,\n// the proving march's, the settling's, (the clear walls' and the paint's,)\n// the binning's and each group's march (a buffer of their own: a dispatch\n// may not bind the one it reads its size from).\n@group(0) @binding(54) var<storage, read_write> fargs: array<u32>;\n\nconst F_JOB: u32 = 9u;\nconst F_FLAGS_MASK: u32 = 31u;\nconst F_N_SHIFT: u32 = 5u;\nconst F_N_MASK: u32 = 31u;\nconst F_BASE_SHIFT: u32 = 10u;\nconst F_BOX: u32 = 8u;\nconst F_RES_AT: u32 = 112u;\nconst F_CAP: u32 = 0x40000000u;\nconst F_REC: u32 = 0x3fffffffu;\nconst F_REFUSED: u32 = 1u;\nconst F_STARTED_IN: u32 = 2u;\nconst F_CUR: u32 = 0u;\nconst F_N: u32 = 1u;\nconst F_PARKED: u32 = 3u;\nconst F_PROOF: u32 = 4u;\nconst F_M1: u32 = 5u;\nconst F_M2: u32 = 6u;\nconst F_K: u32 = 7u;\nconst F_ROUND: u32 = 8u;\nconst F_BLOCKS: u32 = 9u;\nconst F_USED: u32 = 10u; // bits 0..7: rounds that ran; bit 31: fbox overflowed\n// A stage-0 march of several groups' shaders marches each group's boxes\n// alone (lit/mod.rs `Marches::bin`): how many each (F_GCNT), where its\n// run of fbin begins (F_GOFF), and where its next box goes (F_GCUR).\nconst F_MAX_GROUPS: u32 = 32u;\nconst F_GCNT: u32 = 16u;\nconst F_GOFF: u32 = 48u;\nconst F_GCUR: u32 = 80u;\nconst F_KFIRST: u32 = 4u;\nconst F_KMOST: u32 = 31u;\nconst F_WALK_ARGS: u32 = 0u;\nconst F_MARCH_ARGS: u32 = 4u;\nconst F_PROOF_ARGS: u32 = 8u;\nconst F_SETTLE_ARGS: u32 = 12u;\nconst F_BIN_ARGS: u32 = 24u;\nconst F_GROUP_ARGS: u32 = 28u; // F_MAX_GROUPS of them\n// Each group's normals, a thread a waiting slot where its group kept boxes,\n// else none (F_MAX_GROUPS of them; only where `fargs` has room: the web\n// player's, lit/mod.rs's has none and runs every normal on F_SETTLE_ARGS).\nconst F_NORM_ARGS: u32 = 156u;\nconst CARRIED: u32 = 0x80000000u;\nconst F_INF: u32 = 0x7f800000u;\n\nfn fcap() -> u32 {\n  return flay.cap;\n}\nfn fcarry_cap() -> u32 {\n  return flay.carry_cap;\n}\nfn fboxes() -> u32 {\n  return flay.box_cap;\n}\nfn fjob_base(slot: u32) -> u32 {\n  return flay.job_at + slot * F_JOB;\n}\nfn fjob_pack(flags: u32, n: u32, base: u32) -> u32 {\n  return (flags & F_FLAGS_MASK) | ((n & F_N_MASK) << F_N_SHIFT) | (base << F_BASE_SHIFT);\n}\nfn fjob_flags_of(p: u32) -> u32 {\n  return p & F_FLAGS_MASK;\n}\nfn fjob_n_of(p: u32) -> u32 {\n  return (p >> F_N_SHIFT) & F_N_MASK;\n}\nfn fjob_base_of(p: u32) -> u32 {\n  return p >> F_BASE_SHIFT;\n}\nfn fjob_load(slot: u32) -> FJob {\n  let b = fjob_base(slot);\n  return FJob(\n    bitcast<f32>(fmem[b]),\n    bitcast<f32>(fmem[b + 1u]),\n    bitcast<f32>(fmem[b + 2u]),\n    bitcast<f32>(fmem[b + 3u]),\n    fmem[b + 4u],\n    bitcast<f32>(fmem[b + 5u]),\n    fmem[b + 6u],\n    fmem[b + 7u],\n    bitcast<f32>(fmem[b + 8u]),\n  );\n}\nfn fjob_flags(slot: u32) -> u32 {\n  return fmem[fjob_base(slot) + 4u] & F_FLAGS_MASK;\n}\nfn fjob_set_flags(slot: u32, v: u32) {\n  let idx = fjob_base(slot) + 4u;\n  fmem[idx] = (fmem[idx] & ~F_FLAGS_MASK) | (v & F_FLAGS_MASK);\n}\nfn fjob_set_near(slot: u32, v: f32) {\n  fmem[fjob_base(slot) + 3u] = bitcast<u32>(v);\n}\n// A lamp's `near`: F_QUAD | a moving quad's pixels that want its answer\n// (lamp.wgsl `lamp_quad`), or 0.\nconst F_QUAD: u32 = 0x80000000u;\nfn fjob_set_quad(slot: u32, need: u32) {\n  fmem[fjob_base(slot) + 3u] = select(0u, F_QUAD | (need & 15u), need != 0u);\n}\nfn fjob_quad(slot: u32) -> u32 {\n  let q = fmem[fjob_base(slot) + 3u];\n  return select(0u, q, (q & F_QUAD) != 0u);\n}\n// The lamp's answer `k` for the pixel `i` of `slot`, and for every pixel of its\n// quad that wants it where its ray stood for a moving quad.\nfn fsun_put(slot: u32, i: u32, k: u32) {\n  gbuf[i].sun = k;\n  let quad = fjob_quad(slot);\n  if quad == 0u {\n    return;\n  }\n  // (The quads begin on the band's even rows: lamp.wgsl `lamp_quad`.)\n  let x0 = (i % cam.width) & ~1u;\n  let y = i / cam.width;\n  let y0 = round.y0 + ((y - round.y0) & ~1u);\n  for (var q = 0u; q < 4u; q++) {\n    if (quad & (1u << q)) != 0u {\n      gbuf[(y0 + (q >> 1u)) * cam.width + x0 + (q & 1u)].sun = k;\n    }\n  }\n}\nfn fjob_set_n(slot: u32, v: u32) {\n  let idx = fjob_base(slot) + 4u;\n  fmem[idx] = (fmem[idx] & ~(F_N_MASK << F_N_SHIFT)) | ((v & F_N_MASK) << F_N_SHIFT);\n}\nfn flist_at(i: u32) -> u32 {\n  return flay.list_at + i;\n}\nfn fres_at(r: u32) -> u32 {\n  return F_RES_AT + r;\n}\n\n// The walk's: the slot, where its boxes go and how many it may keep, how\n// many it keeps, the last of them by key, where the first not kept\n// begins, and the key of the last box marched.\nvar<private> fslot: u32;\nvar<private> f_base: u32;\nvar<private> f_k: u32 = 1u;\n// The round's own k (`F_K`: every walk's alike), which the march strides by; a\n// pixel short of room may keep fewer (`park_offer`), never more.\nvar<private> f_k_round: u32 = 1u;\nvar<private> f_n: u32 = 0u;\n// No room was left for its boxes: none kept, walked again next round.\nvar<private> f_full: bool = false;\nvar<private> fm_key: FKey;\nvar<private> fm_at: u32;\nvar<private> fq: f32 = 1e30;\nvar<private> fd_have: bool = false;\nvar<private> fd_key: FKey;\n// The flags the rounds before left.\nvar<private> f_was: u32 = 0u;\n\nstruct FKey {\n  earliest: f32,\n  tin: f32,\n  inst: u32,\n  rec: u32, // includes F_CAP for saving and restoring the resume key\n}\n\nfn fkey(tin: f32, ii: u32, rec: u32, at_cut: f32) -> FKey {\n  return FKey(select(tin, min(tin, at_cut), (rec & F_CAP) != 0u), tin, ii, rec & (F_REC | F_CAP));\n}\n\nfn fkey_before(a: FKey, b: FKey) -> bool {\n  if a.earliest != b.earliest {\n    return a.earliest < b.earliest;\n  }\n  if a.tin != b.tin {\n    return a.tin < b.tin;\n  }\n  if a.inst != b.inst {\n    return a.inst < b.inst;\n  }\n  return (a.rec & F_REC) < (b.rec & F_REC);\n}\n\n// The next single above x (x finite): a box that begins exactly where the\n// first not kept begins is still met.\nfn f_above(x: f32) -> f32 {\n  if x >= 1e30 {\n    return x;\n  }\n  return bitcast<f32>(bitcast<u32>(x) + select(1u, 0xffffffffu, x < 0.0));\n}\n\nfn fbox_at(rec: u32) -> u32 {\n  return flay.box_at + rec * F_BOX;\n}\nfn fbox_key(b: u32, at_cut: f32) -> FKey {\n  return fkey(bitcast<f32>(fmem[b + 4u]), fmem[b + 5u], fmem[b + 6u], at_cut);\n}\n\n//LIVE: // Which cells of a part in windows hold any of it at this moment (lit/formula_live.wgsl), two words each\n//LIVE: // of `fmem`: first every cell's 4 x 4 x 4 parts, then as the grid's own tree, each block's of 4 x 4 x 4\n//LIVE: // cells, of 16 and of 64. `unit.w`: 2 and the place of the window's first. (Else, or deeper: all held.)\n//LIVE: // Layer `k`'s place after the first, for a grid of `n` cells.\n//LIVE: fn live_layer(n: vec3u, k: u32) -> u32 {\n//LIVE:   var at = 0u;\n//LIVE:   for (var j = 0u; j < k; j++) {\n//LIVE:     let b = live_grid(n, j);\n//LIVE:     at += b.x * b.y * b.z;\n//LIVE:   }\n//LIVE:   return at;\n//LIVE: }\n//LIVE: fn live_grid(n: vec3u, k: u32) -> vec3u {\n//LIVE:   return (n + (1u << (2u * k)) - 1u) >> vec3u(2u * k);\n//LIVE: }\n//LIVE: fn live_word(at: u32, n: vec3u, k: u32, q: vec3u) -> u32 {\n//LIVE:   let b = live_grid(n, k);\n//LIVE:   return flay.live_at + 2u * (at + live_layer(n, k) + q.x + b.x * (q.y + b.y * q.z));\n//LIVE: }\n//LIVE: const LIVE_LAYERS: u32 = 4u;\n//LIVE: // The slots of the tree's block at `c`, level `lvl` (walk_body), that hold any of instance `ii`'s part.\n//LIVE: fn f_live(ii: u32, lvl: u32, c: vec3i) -> vec2u {\n//LIVE:   let w = insts[ii].unit.w;\n//LIVE:   if flay.live_at == 0u || w < 2.0 || lvl + 1u >= LIVE_LAYERS {\n//LIVE:     return vec2u(0xffffffffu);\n//LIVE:   }\n//LIVE:   let at = live_word(u32(w) - 2u, vec3u(insts[ii].n.xyz), lvl + 1u, vec3u(c) >> vec3u(2u * lvl + 2u));\n//LIVE:   return vec2u(fmem[at], fmem[at + 1u]);\n//LIVE: }\n//LIVE: // The parts 0..4 of a cell along each axis from `lo` to `hi`, a bit each: x, then y, then z.\n//LIVE: fn f_cells(lo: vec3f, hi: vec3f) -> vec2u {\n//LIVE:   let a = vec3u(clamp(vec3i(floor(lo)), vec3i(0), vec3i(3)));\n//LIVE:   let b = vec3u(clamp(vec3i(floor(hi)), vec3i(0), vec3i(3)));\n//LIVE:   let m = ((vec3u(2u) << b) - 1u) & ~((vec3u(1u) << a) - 1u);\n//LIVE:   let y = (m.y & 1u) | ((m.y & 2u) << 3u) | ((m.y & 4u) << 6u) | ((m.y & 8u) << 9u);\n//LIVE:   let layer = m.x * y;\n//LIVE:   return vec2u(layer * ((m.z & 1u) | ((m.z & 2u) << 15u)), layer * (((m.z >> 2u) & 1u) | ((m.z & 8u) << 13u)));\n//LIVE: }\n//LIVE: // Whether the ray meets none of instance `ii`'s part in its box of one cell at `bmin`: from `x` into\n//LIVE: // the box and `D` on, in cells.\n//LIVE: fn f_empty(ii: u32, bmin: vec3i, size: i32, x: vec3f, D: vec3f) -> bool {\n//LIVE:   let w = insts[ii].unit.w;\n//LIVE:   if flay.live_at == 0u || w < 2.0 || size != 1 {\n//LIVE:     return false;\n//LIVE:   }\n//LIVE:   let at = live_word(u32(w) - 2u, vec3u(insts[ii].n.xyz), 0u, vec3u(bmin));\n//LIVE:   let held = vec2u(fmem[at], fmem[at + 1u]);\n//LIVE:   // (In eight stretches, each within two parts along each axis, and a little about it.)\n//LIVE:   for (var s = 0u; s < 8u; s++) {\n//LIVE:     let a = 4.0 * (x + D * (f32(s) * 0.125));\n//LIVE:     let b = 4.0 * (x + D * (f32(s + 1u) * 0.125));\n//LIVE:     if any((held & f_cells(min(a, b) - 0.01, max(a, b) + 0.01)) != vec2u(0u)) {\n//LIVE:       return false;\n//LIVE:     }\n//LIVE:   }\n//LIVE:   return true;\n//LIVE: }\n\n// try_box (`//Q:`): a box of a part drawn from its formula, which the ray\n// comes into `tin` from where it starts. Kept if among the f_k first by\n// key; the first not kept bounds the walk. (A box met twice, its body\n// walked again with more work, may be kept twice: it is marched twice,\n// and the rest is as it would be.)\nfn park_offer(ii: u32, rec: u32, tin: f32, p: vec3f, span: f32, entered: bool, cap: bool) {\n  let key = fkey(tin, ii, rec | select(0u, F_CAP, cap), clip_t);\n  if fd_have && !fkey_before(fd_key, key) {\n    return; // (marched in an earlier round)\n  }\n  if f_n == 0u && !f_full {\n    // (The pixel's room, at its first such box. Where half the room is taken a\n    // pixel keeps one box, where a quarter is two: a view inside a part drawn\n    // from its formula, every pixel at its boxes, walks more pixels a round,\n    // each fewer boxes, rather than leave most for a round that may not come.\n    // Where room is plenty, as many as ever. The room's last few, to the last.)\n    let room = fboxes();\n    let used = atomicLoad(&fatom[F_BLOCKS]);\n    if f_k > 1u && used >= (room >> 1u) {\n      f_k = 1u;\n    } else if f_k > 2u && used >= (room >> 2u) {\n      f_k = 2u;\n    } else if f_k > 4u && used >= (room >> 3u) {\n      f_k = 4u;\n    }\n    f_base = atomicAdd(&fatom[F_BLOCKS], f_k);\n    if f_base < room && f_base + f_k > room {\n      f_k = room - f_base;\n      f_full = false;\n    } else {\n      f_full = f_base + f_k > room;\n    }\n  }\n  if f_full || (f_n >= f_k && !fkey_before(key, fm_key)) {\n    fq = min(fq, key.earliest);\n    best = min(best, f_above(fq));\n    return;\n  }\n  var at = f_n;\n  let replaced = f_n >= f_k;\n  if replaced {\n    at = fm_at;\n    fq = min(fq, fm_key.earliest);\n    best = min(best, f_above(fq));\n  } else {\n    f_n++;\n  }\n  let b = fbox_at(f_base + at);\n  fmem[b] = bitcast<u32>(p.x);\n  fmem[b + 1u] = bitcast<u32>(p.y);\n  fmem[b + 2u] = bitcast<u32>(p.z);\n  fmem[b + 3u] = bitcast<u32>(span);\n  fmem[b + 4u] = bitcast<u32>(tin);\n  fmem[b + 5u] = ii;\n  fmem[b + 6u] = key.rec | (u32(entered) << 31u);\n  fmem[b + 7u] = fslot;\n  // The last kept, by key.\n  if replaced {\n    fm_key = key;\n    fm_at = at;\n    for (var k = 0u; k < f_n; k++) {\n      let kept = fbox_key(fbox_at(f_base + k), clip_t);\n      if fkey_before(fm_key, kept) {\n        fm_key = kept;\n        fm_at = k;\n      }\n    }\n  } else if f_n == 1u || fkey_before(fm_key, key) {\n    fm_key = key;\n    fm_at = at;\n  }\n}\n\n// Binned as the walk parks them (the web player, 2 to 8 groups' shaders):\n// at the end of fmem, past each group's run of box_cap words of fbin, a\n// byte a formula (its group, 0xff none) and then two words, how many\n// formulas the bytes tell (0: not binned here; `fbin_*` or one shader) and\n// where the bytes begin. lit/mod.rs's fmem ends at fbin: never binned here.\nfn f_direct_bin() -> bool {\n  let n = arrayLength(&fmem);\n  return n > flay.bin_at + flay.box_cap + 2u && fmem[n - 2u] > 0u;\n}\nfn f_group_lut(fid: u32) -> u32 {\n  let n = arrayLength(&fmem);\n  if fid >= fmem[n - 2u] {\n    return 0xffffffffu;\n  }\n  return (fmem[fmem[n - 1u] + (fid >> 2u)] >> ((fid & 3u) * 8u)) & 0xffu;\n}\n\n// A walk begins: nothing kept; in a later round, the key of the last box\n// marched and what the rounds before knew (`again`). `later`: a later\n// round's walk.\nfn park_begin(again: bool, later: bool) {\n  f_n = 0u;\n  f_full = false;\n  // (A moving picture's first walk keeps twice as many where the room is\n  // large: its rounds are few. A resting one's, F_KFIRST, as ever.)\n  let k_first = select(F_KFIRST, 2u * F_KFIRST, (round.spare.x & ROUND_FAST_CROSS) != 0u && fboxes() >= 262144u);\n  f_k = select(k_first, max(atomicLoad(&fatom[F_K]), 1u), later);\n  f_k_round = f_k;\n  fq = 1e30;\n  fd_have = false;\n  f_was = 0u;\n  if again {\n    let j = fjob_load(fslot);\n    let fl = fjob_flags_of(j.packed);\n    fd_have = (fl & F_MARCHED) != 0u;\n    fd_key = fkey(j.dtin, j.dinst, j.drec | select(0u, F_CAP, (fl & F_MARCHED_CAP) != 0u), clip_t);\n    unsure_from = j.unsure;\n    band_from = j.band;\n    f_was = fl;\n  }\n}\n\n// The walk done, boxes to march: the pixel waits on the march's list (or,\n// where none could be kept, on the next walk's).\nfn park(best_so_far: f32, flags: u32) {\n  let jb = fjob_base(fslot);\n  let fl = flags | (f_was & (F_MARCHED | F_MARCHED_CAP));\n  fmem[jb] = bitcast<u32>(fq);\n  fmem[jb + 1u] = bitcast<u32>(unsure_from);\n  fmem[jb + 8u] = bitcast<u32>(band_from);\n  fmem[jb + 2u] = bitcast<u32>(best_so_far);\n  if f_n == 0u {\n    fmem[jb + 4u] = fjob_pack(fl, 0u, 0u);\n    let next = 1u - (atomicLoad(&fatom[F_CUR]) & 1u);\n    fmem[flist_at(next * fcap() + atomicAdd(&fatom[F_N + next], 1u))] = fslot;\n    return;\n  }\n  fmem[jb + 4u] = fjob_pack(fl, f_n, f_base);\n  atomicStore(&fatom[F_K], f_k_round);\n  let direct = f_direct_bin();\n  for (var k = 0u; k < f_n; k++) {\n    let bk = f_base + k;\n    let r = fres_at(4u * bk);\n    atomicStore(&fatom[r], F_INF);\n    atomicStore(&fatom[r + 1u], F_INF);\n    atomicStore(&fatom[r + 2u], 0u);\n    atomicStore(&fatom[r + 3u], F_INF);\n    if direct {\n      // (Its group's run of fbin, for that group's march alone: `fplan_direct`.)\n      let g = f_group_lut(geo_word((fmem[fbox_at(bk) + 6u] & F_REC) + 1u) & 0x7fffffffu);\n      if g < F_MAX_GROUPS {\n        let dst = atomicAdd(&fatom[F_GCNT + g], 1u);\n        if dst < flay.box_cap {\n          fmem[flay.bin_at + g * flay.box_cap + dst] = bk;\n        }\n      }\n    }\n  }\n  let k = atomicAdd(&fatom[F_PARKED], 1u);\n  fmem[flist_at(2u * fcap() + k)] = fslot;\n}\n\n// What a later round of the picture carries: the pixel's place on `left`\n// (k) and the half of fcarry its round writes.\nfn carry_out(k: u32, i: u32) -> u32 {\n  let half = 1u - (round.spare.x & 1u);\n  if k >= fcarry_cap() / 2u {\n    return i;\n  }\n  let at = flay.carry_at + 8u * (half * (fcarry_cap() / 2u) + k);\n  let j = fjob_load(fslot);\n  fmem[at] = bitcast<u32>(j.dtin);\n  fmem[at + 1u] = j.dinst;\n  fmem[at + 2u] = j.drec;\n  fmem[at + 3u] = fjob_flags_of(j.packed);\n  fmem[at + 4u] = bitcast<u32>(j.unsure);\n  fmem[at + 5u] = 0u;\n  fmem[at + 6u] = bitcast<u32>(j.near);\n  fmem[at + 7u] = bitcast<u32>(j.band);\n  return i | CARRIED;\n}\n// A pixel the round before left with what it carries, read into its slot:\n// true where it carries anything.\nfn carry_in(k: u32) -> bool {\n  let half = round.spare.x & 1u;\n  if !BOUNDED || round.listed == 0u || (todo[round.y0 + k] & CARRIED) == 0u {\n    return false;\n  }\n  let at = flay.carry_at + 8u * (half * (fcarry_cap() / 2u) + round.y0 + k);\n  let jb = fjob_base(fslot);\n  fmem[jb + 5u] = fmem[at];\n  fmem[jb + 6u] = fmem[at + 1u];\n  fmem[jb + 7u] = fmem[at + 2u];\n  fmem[jb + 4u] = fmem[at + 3u] & F_FLAGS_MASK;\n  fmem[jb + 1u] = fmem[at + 4u];\n  fmem[jb + 3u] = fmem[at + 6u];\n  fmem[jb + 8u] = fmem[at + 7u];\n  return true;\n}\n\n// A pixel left after the submission's last round of the formula's march:\n// on `left` for a later round of the picture, with what it carries.\nfn leave_for_later(i: u32) {\n  atomicAdd(&left[13], 1u);\n  let k = atomicAdd(&left[0], 1u);\n  atomicStore(&left[LEFT_AT + k], carry_out(k, i));\n}\n\n// The slot of the pixel thread `gid` draws in a pass over the submission's\n// set (`pixel_of`'s order).\nfn slot_of(gid: vec3u) -> u32 {\n  if round.listed == 0u {\n    return gid.y * cam.width + gid.x;\n  }\n  return (gid.x >> 3u) * 64u + gid.y * 8u + (gid.x & 7u);\n}\n// The pixel of a slot.\nfn pixel_at(slot: u32) -> u32 {\n  if round.listed == 0u {\n    return round.y0 * cam.width + slot;\n  }\n  return todo[round.y0 + slot] & 0x7fffffffu;\n}\n// The k-th slot on the walk list a later round takes, or none.\nfn walk_slot(k: u32) -> u32 {\n  let cur = atomicLoad(&fatom[F_CUR]) & 1u;\n  if k >= atomicLoad(&fatom[F_N + cur]) {\n    return 0xffffffffu;\n  }\n  return fmem[flist_at(cur * fcap() + k)];\n}\n\n// Between the passes of a round, one thread: the sizes of the next\n// dispatch, for `n` threads (64 a group; wide lists in rows of groups).\nfn f_args(at: u32, n: u32, cap: u32) {\n  var g = (n + 63u) / 64u;\n  if cap > 0u && fargs[cap + 3u] > 0u {\n    g = min(g, fargs[cap + 3u]);\n  }\n  let x = min(g, 32768u);\n  fargs[at] = x;\n  fargs[at + 1u] = select((g + x - 1u) / max(x, 1u), 0u, g == 0u);\n  fargs[at + 2u] = 1u;\n}\n// The threads the march passes aim to keep busy: a box's stretch is cut\n// in as many pieces as leave a list this long, at most F_MOST.\nconst F_THREADS: u32 = 262144u;\nconst F_MOST: u32 = 32u;\n// (The proving march's: its pieces are fewer and each takes longer.)\nconst F_THREADS2: u32 = 262144u;\nconst F_MOST2: u32 = 256u;\n\nfn f_left() -> u32 {\n  return 2u * fcap() + min(fcap(), fboxes());\n}\nfn f_room() -> u32 {\n  let avail = flay.carry_at - flay.list_at;\n  let used = f_left();\n  if avail <= used {\n    return 0u;\n  }\n  return (avail - used) >> 1u;\n}\n\n// The samples' grid is the walk's, spare slots and all, binned or not: else\n// it would move as compiled shaders replace bytecode.\n// `fargs[F_WALK_ARGS + 3u]` caps pieces per box when non-zero (e.g. 1 in\n// native passes so adaptive banding and retry batches never shift ray samples).\nfn f_slots(parked: u32) -> u32 {\n  return parked * max(atomicLoad(&fatom[F_K]), 1u);\n}\nfn f_plan_pieces(parked: u32) -> u32 {\n  let cap = fargs[F_WALK_ARGS + 3u];\n  let most = select(F_MOST, min(F_MOST, cap), cap > 0u);\n  let m = clamp(F_THREADS / max(f_slots(parked), 1u), 1u, most);\n  atomicStore(&fatom[F_M1], m);\n  f_args(F_SETTLE_ARGS, parked, F_SETTLE_ARGS);\n  return m;\n}\n@compute @workgroup_size(1)\nfn fplan_march() {\n  let parked = atomicLoad(&fatom[F_PARKED]);\n  let m = f_plan_pieces(parked);\n  f_args(F_MARCH_ARGS, f_slots(parked) * m, F_MARCH_ARGS);\n}\n// Before binning a march of several groups' shaders: no box in any group\n// yet, and a thread a box the round's walk kept.\n@compute @workgroup_size(1)\nfn fplan_bin() {\n  for (var g = 0u; g < F_MAX_GROUPS; g++) {\n    atomicStore(&fatom[F_GCNT + g], 0u);\n  }\n  f_args(F_BIN_ARGS, f_slots(atomicLoad(&fatom[F_PARKED])), 0u);\n}\n// Between counting and placing them: each group's run of fbin, how many\n// pieces a box (one for every group: the proving march cuts again by it),\n// and each group's march, a thread a piece of its boxes alone.\nfn f_plan_g() {\n  let parked = atomicLoad(&fatom[F_PARKED]);\n  let m = f_plan_pieces(parked);\n  for (var g = 0u; g < F_MAX_GROUPS; g++) {\n    let c = atomicLoad(&fatom[F_GCNT + g]);\n    f_args(F_GROUP_ARGS + 4u * g, c * m, F_MARCH_ARGS);\n    if F_NORM_ARGS + 4u * g + 2u < arrayLength(&fargs) {\n      f_args(F_NORM_ARGS + 4u * g, select(0u, parked, c > 0u), F_SETTLE_ARGS);\n    }\n  }\n}\n@compute @workgroup_size(1)\nfn fplan_groups() {\n  var off = 0u;\n  for (var g = 0u; g < F_MAX_GROUPS; g++) {\n    let c = atomicLoad(&fatom[F_GCNT + g]);\n    atomicStore(&fatom[F_GOFF + g], off);\n    atomicStore(&fatom[F_GCUR + g], off);\n    off += c;\n  }\n  f_plan_g();\n}\n@compute @workgroup_size(1)\nfn fplan_direct() {\n  for (var g = 0u; g < F_MAX_GROUPS; g++) {\n    atomicStore(&fatom[F_GOFF + g], g * flay.box_cap);\n  }\n  f_plan_g();\n}\n//J: // A box the round's walk kept, as a thread of the binning's (`fbin_count`'s\n//J: // order: the k-th box of every waiting slot, then the next k), and the\n//J: // group whose shader marches its formula (`formula_group`, made with the\n//J: // groups' shaders): none past the slot's boxes or of no group's formula.\n//J: fn fbin_box(t: u32) -> vec2u {\n//J:   let parked = atomicLoad(&fatom[F_PARKED]);\n//J:   let fk = max(atomicLoad(&fatom[F_K]), 1u);\n//J:   if t >= parked * fk {\n//J:     return vec2u(0u, 0xffffffffu);\n//J:   }\n//J:   let slot = fmem[flist_at(2u * fcap() + t % parked)];\n//J:   let packed = fmem[fjob_base(slot) + 4u];\n//J:   let kk = t / parked;\n//J:   if kk >= fjob_n_of(packed) {\n//J:     return vec2u(0u, 0xffffffffu);\n//J:   }\n//J:   let k = fjob_base_of(packed) + kk;\n//J:   let rec = fmem[fbox_at(k) + 6u];\n//J:   return vec2u(k, formula_group(geo_word((rec & F_REC) + 1u) & 0x7fffffffu));\n//J: }\n//J: @compute @workgroup_size(64)\n//J: fn fbin_count(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nw: vec3u) {\n//J:   _ = lay.prg_len;\n//J:   let b = fbin_box(gid.x + 64u * nw.x * gid.y);\n//J:   if b.y < F_MAX_GROUPS {\n//J:     atomicAdd(&fatom[F_GCNT + b.y], 1u);\n//J:   }\n//J: }\n//J: @compute @workgroup_size(64)\n//J: fn fbin_scatter(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nw: vec3u) {\n//J:   _ = lay.prg_len;\n//J:   let b = fbin_box(gid.x + 64u * nw.x * gid.y);\n//J:   if b.y < F_MAX_GROUPS {\n//J:     fmem[flay.bin_at + atomicAdd(&fatom[F_GCUR + b.y], 1u)] = b.x;\n//J:   }\n//J: }\n// Before the proving march: the pieces the quick one left, each cut again.\n@compute @workgroup_size(1)\nfn fplan_proof() {\n  let n = min(atomicLoad(&fatom[F_PROOF]), f_room());\n  let m = clamp(F_THREADS2 / max(n, 1u), 1u, F_MOST2);\n  atomicStore(&fatom[F_M2], m);\n  f_args(F_PROOF_ARGS, n * m, F_MARCH_ARGS);\n}\n// Before settling: the slots that waited. (`fplan_march`, `fplan_groups`\n// and `fplan_direct` size it too: nothing dispatches this now.)\n@compute @workgroup_size(1)\nfn fplan_settle() {\n  f_args(F_SETTLE_ARGS, atomicLoad(&fatom[F_PARKED]), F_SETTLE_ARGS);\n}\n// Before the next walk: the list the march put pixels back on is the one\n// walked; the one walked before, and the march's, emptied.\n@compute @workgroup_size(1)\nfn fplan_walk() {\n  let cur = atomicLoad(&fatom[F_CUR]) & 1u;\n  let next = 1u - cur;\n  let cur_n = atomicLoad(&fatom[F_N + cur]);\n  let parked = atomicLoad(&fatom[F_PARKED]);\n  let blocks = atomicLoad(&fatom[F_BLOCKS]);\n  let r_now = atomicLoad(&fatom[F_ROUND]);\n  let n = atomicLoad(&fatom[F_N + next]);\n  var used = atomicLoad(&fatom[F_USED]);\n  if parked > 0u || cur_n > 0u {\n    used = (used & 0x80000000u) | max(used & 255u, r_now + 1u);\n  }\n  if n > 0u {\n    used = (used & 0x80000000u) | max(used & 255u, r_now + 2u);\n  }\n  if blocks > fboxes() {\n    used |= 0x80000000u;\n  }\n  atomicStore(&fatom[F_USED], used);\n  atomicStore(&fatom[F_CUR], next);\n  atomicStore(&fatom[F_N + cur], 0u);\n  atomicStore(&fatom[F_PARKED], 0u);\n  atomicStore(&fatom[F_PROOF], 0u);\n  atomicStore(&fatom[F_BLOCKS], 0u);\n  // (The next walk bins its boxes afresh: `park`.)\n  for (var g = 0u; g < F_MAX_GROUPS; g++) {\n    atomicStore(&fatom[F_GCNT + g], 0u);\n  }\n  // (Boxes a pixel: twice the round before's, as many as their room holds\n  // for every one walked. At rest the round before's is at most\n  // F_KFIRST << (r - 1); a moving picture's first may be more.)\n  let r = min(atomicAdd(&fatom[F_ROUND], 1u) + 1u, 8u);\n  let twice = max(F_KFIRST << r, 2u * atomicLoad(&fatom[F_K]));\n  atomicStore(&fatom[F_K], clamp(fboxes() / max(n, 1u), 1u, min(F_KMOST, twice)));\n  f_args(F_WALK_ARGS, n, 0u);\n}\n// The part a pixel left for good was in (web/src/layout.ts `waitsOn`).\nfn waits_on(i: u32, slot: u32) {\n  if !BOUNDED && (fjob_flags(slot) & F_MARCHED) != 0u {\n    gbuf[i].look = F_WAITS | fmem[fjob_base(slot) + 6u];\n  }\n}\n// After a submission's last round of the eye's (or the lamp's) walk: the\n// pixels still waiting are left for a later round of the picture, with\n// what they carry to it.\n@compute @workgroup_size(64)\nfn fleave_eye(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nw: vec3u) {\n  let slot = walk_slot(gid.x + 64u * nw.x * gid.y);\n  if slot == 0xffffffffu {\n    return;\n  }\n  fslot = slot;\n  let i = pixel_at(slot);\n  gbuf[i].flags |= UNFINISHED;\n  waits_on(i, slot);\n  leave_for_later(i);\n}\n@compute @workgroup_size(64)\nfn fleave_lamp(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nw: vec3u) {\n  let slot = walk_slot(gid.x + 64u * nw.x * gid.y);\n  if slot == 0xffffffffu {\n    return;\n  }\n  fslot = slot;\n  // (A moving quad's: left lit, as `lamp_quad` left it.)\n  if fjob_quad(slot) != 0u {\n    return;\n  }\n  let i = pixel_at(slot);\n  if (round.spare.x & 0x40000000u) != 0u {\n    gbuf[i].sun = 1u;\n    atomicAdd(&left[13], 1u);\n    return;\n  }\n  gbuf[i].flags |= UNFINISHED;\n  waits_on(i, slot);\n  fjob_set_flags(slot, fjob_flags(slot) | F_EYE_DONE);\n  leave_for_later(i);\n}\n";
// ../viewport/src/lit/formula_live.wgsl?raw
var formula_live_default = "// Which cells of a part that comes in windows hold any of it at this moment.\n//\n// A window's boxes hold all the part passes in its stretch of time (ink_open/bodies.rs), so a\n// thin part that moves far, a cable of a harness, leaves nearly all of them empty at any one\n// moment; and a ray that comes to an empty one waits a round of the march to learn it. So as the\n// moment changes, each cell of the window's grid, and each of its 4 x 4 x 4 parts, is asked by\n// the range of the part's whole formula there (`changing_range`, prelude.wgsl: outward rounded)\n// whether any of the part can be in it. Only where the range is all past LIVE_NEAR is it empty:\n// what is not proved is held. The walks pass what is empty (formula_walk.wgsl `f_live`, `f_empty`).\n//\n// From the top of the grid's tree down: a group a block of the layer (`live_layer`), a thread one of\n// its 4 x 4 x 4 parts; the parts that may hold some are the next layer's groups (`flive_next`).\n// Parts of other shapes may be asked by other passes, each over every block of the layer (`ranged_mine`,\n// web/src/shaders.ts `rangesApart`).\nstruct LivePart {\n  inst: u32,    // an instance of it: its window's grid\n  formula: u32, // its whole formula\n  at: u32,      // its first cell's place among all the parts'\n  first: u32,   // its first block's group in the top layer\n}\n@group(0) @binding(55) var<storage, read> live_parts: array<LivePart>;\n\n// Farther than the formula's value in singles is from its real one: a cell passed is one no\n// sample of the march could have found any of the part in.\nconst LIVE_NEAR: f32 = 1e-3;\n\n// The prelude's `iv_round`, wider and a tenth of the code: the ranges are nearly all calls of it, and\n// with its rounding to the bit a harness's eleven cables took 13 s to compile. (A unit of `r` is at\n// most 2^-23 of it: `n` of them, two each as there, and one and a bit for rounding here, a flush beside.\n// Its ends fenced as there: else a compiler may take `out` from what an end is worked out of.)\nfn iv_round(s: vec2f, n: vec2f, ab: f32) -> vec2f {\n  let r = fz2(s);\n  let out = abs(r) * ((2.0 * n + 1.5) * IV_U) + vec2f(ab + 2.0 * IV_TINY);\n  let lo = r.x - out.x;\n  let hi = r.y + out.y;\n  return vec2f(select(min(lo, IV_BIG), IV_NEG_INF, !(lo >= -IV_BIG)), select(max(hi, -IV_BIG), IV_INF, !(hi <= IV_BIG)));\n}\n\nfn may_hold(k: u32, lo: vec3f, hi: vec3f) -> bool {\n  // (A ray's point in the cell is worked out in singles: it may be this far outside.)\n  let out = 1e-4 + 1e-6 * max(abs(lo), abs(hi));\n  let a = lo - out;\n  let b = hi + out;\n  let r = changing_range(k, iv_coord(a.x, b.x), iv_coord(a.y, b.y), iv_coord(a.z, b.z), 0xffffffffu);\n  return !(r.x > LIVE_NEAR);\n}\n\n// fctl's: how many layers are done, the blocks this one asks, and those noted for the next.\nconst F_LIVE_DONE: u32 = 11u;\nconst F_LIVE_HERE: u32 = 12u;\nconst F_LIVE_N: u32 = 13u;\nconst F_LIVE_ARGS: u32 = 284u; // (past F_NORM_ARGS')\nconst LIVE_ROW: u32 = 4096u;\n// A block noted: its part, and its place in its layer (scene.ts `LIVE_MOST_WORDS`).\nconst LIVE_PLACE: u32 = 20u;\n\nfn live_noted(layer: u32) -> u32 {\n  return select(flay.live_cells, flay.live_blocks, layer == 1u);\n}\n\nvar<workgroup> live_block: array<atomic<u32>, 2>;\n\n@compute @workgroup_size(64)\nfn flive(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lane: u32) {\n  let layer = LIVE_LAYERS - 1u - atomicLoad(&fatom[F_LIVE_DONE]);\n  let g = wg.x + LIVE_ROW * wg.y;\n  var k = 0u;\n  var place = 0u;\n  let here = layer == LIVE_LAYERS - 1u || g < atomicLoad(&fatom[F_LIVE_HERE]);\n  if layer == LIVE_LAYERS - 1u {\n    while k + 1u < arrayLength(&live_parts) && live_parts[k + 1u].first <= g {\n      k++;\n    }\n    place = g - live_parts[k].first;\n  } else if here {\n    let noted = fmem[live_noted(layer) + g];\n    k = noted >> LIVE_PLACE;\n    place = noted & ((1u << LIVE_PLACE) - 1u);\n  }\n  let part = live_parts[k];\n  let own = here && ranged_mine(part.formula);\n  let I = &insts[part.inst];\n  let n = vec3u((*I).n.xyz);\n  let b = live_grid(n, layer);\n  let q = vec3u(place % b.x, (place / b.x) % b.y, place / (b.x * b.y));\n  let c = 4u * q + vec3u(lane & 3u, (lane >> 2u) & 3u, lane >> 4u);\n  let side = 0.25 * f32(1u << (2u * layer));\n  let lo = vec3f(c) * side;\n  if own && all(lo < vec3f(n)) {\n    let hi = min(lo + side, vec3f(n));\n    if may_hold(part.formula, (*I).lo.xyz + lo * (*I).unit.xyz, (*I).lo.xyz + hi * (*I).unit.xyz) {\n      atomicOr(&live_block[lane >> 5u], 1u << (lane & 31u));\n      if layer > 0u {\n        let under = live_grid(n, layer - 1u);\n        fmem[live_noted(layer - 1u) + atomicAdd(&fatom[F_LIVE_N], 1u)] = (k << LIVE_PLACE) | (c.x + under.x * (c.y + under.y * c.z));\n      }\n    }\n  }\n  workgroupBarrier();\n  if own && lane == 0u {\n    let at = live_word(part.at, n, layer, q);\n    fmem[at] = atomicLoad(&live_block[0]);\n    fmem[at + 1u] = atomicLoad(&live_block[1]);\n  }\n}\n\n// Between two layers: the groups of the next.\n@compute @workgroup_size(1)\nfn flive_next() {\n  let n = atomicLoad(&fatom[F_LIVE_N]);\n  atomicStore(&fatom[F_LIVE_N], 0u);\n  atomicStore(&fatom[F_LIVE_HERE], n);\n  atomicAdd(&fatom[F_LIVE_DONE], 1u);\n  fargs[F_LIVE_ARGS] = min(n, LIVE_ROW);\n  fargs[F_LIVE_ARGS + 1u] = (n + LIVE_ROW - 1u) / LIVE_ROW;\n  fargs[F_LIVE_ARGS + 2u] = 1u;\n}\n";
// ../viewport/src/lit/formula_march.wgsl?raw
var formula_march_default = "// The march of the boxes the walk left waiting (formula_walk.wgsl), in\n// passes of their own: their shader holds the formulas and the march\n// (shapes.rs `changing_cross`) and nothing of the walk, so it is small and\n// every thread of a group marches. Each box's stretch is cut in pieces\n// (as many as leave F_THREADS threads busy, at most F_MOST: one where the\n// GPU is full, many where only a few rays are left), each marched by a\n// thread of its own as a box is, and each box's answer is the first of\n// its pieces': its first crossing, and the nearest a piece was left\n// unsure. F_STAGE (put in front by lit/mod.rs): 0 the march of the\n// round's boxes, whose pieces the quick march leaves go on the proving\n// march's list; 1 that proving march, each piece cut again. F_GROUP (put\n// in front too): in a stage-0 march of several groups' shaders binned by\n// group (formula_walk.wgsl `fbin_scatter`), this shader's group, whose\n// boxes alone it is given; else 0xffffffff, every box offered. Then\n// `fsettle` settles each pixel from its boxes' answers, or puts it back.\n//\n// A piece is marched as a box whose ray comes in from outside (a crossing\n// at its start is the crossing there: what the march of the whole box\n// finds there too). A box whose ray starts in material and looks for where\n// it leaves it (not `entered`, an eye's ray) is not cut.\n\n// What settling a pixel costs beside its formula, in units (reading the\n// boxes, the slope at a hit, the marks): paid before, as all work is.\nconst F_SETTLE: u32 = 16u;\n\n// The pixel a thread marches for (what WFH_FORMULA_TRACE follows).\nvar<private> pix: u32;\n\n// The march's pay (shapes.rs `changing_cross`): the ray's work, more from\n// the pool when that runs out, as a walk's ray climbs its ladder.\nfn changing_pay(n: u32) -> bool {\n  while !spend(n) {\n    if !more_work() {\n      return false;\n    }\n  }\n  return true;\n}\n\n// The ray's direction in a box's body, a millimetre of it (as the walk\n// works it out: the matrices' rows in pairs, shader.wgsl `instance`).\nfn f_md(ii: u32, d: vec3f) -> vec3f {\n  let I = &insts[ii];\n  zero = bitcast<u32>(I.anchor.w);\n  let dir = map_ray(ii, d);\n  return vec3f(dir[0].x, dir[1].x, dir[2].x) * I.unit.xyz;\n}\n// The ray's direction: the eye's through the pixel, or the lamp's.\nfn f_dir(slot: u32, lamp: bool) -> vec3f {\n  if lamp {\n    return lit.sun.xyz;\n  }\n  let i = pixel_at(slot);\n  return pixel_dir(vec2u(i % cam.width, i / cam.width));\n}\n\nfn f_cut(d: vec3f, lamp: bool) -> f32 {\n  if lamp {\n    return 0.0;\n  }\n  return slice_span(pixel_origin, d).x;\n}\n\n@compute @workgroup_size(64)\nfn fmarch(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u, @builtin(num_workgroups) nw: vec3u) {\n  _ = lay.prg_len;\n  let wg_idx = wg.x + nw.x * wg.y;\n  begin_group(lane, wg_idx);\n  let t0 = wg_idx * 64u + lane;\n  f_spill_tid = t0;\n  let stride = group_stride(64u, nw);\n  if F_STAGE == 0u && F_GROUP != 0xffffffffu {\n    // A thread a piece of a box of this shader's group alone (fbin, laid out\n    // by formula_walk.wgsl `fbin_scatter`): box-innermost, as below.\n    let cnt = atomicLoad(&fatom[F_GCNT + F_GROUP]);\n    if cnt > 0u {\n      let m = max(atomicLoad(&fatom[F_M1]), 1u);\n      let total = cnt * m;\n      let goff = atomicLoad(&fatom[F_GOFF + F_GROUP]);\n      for (var t = t0; t < total; t += stride) {\n        let k = fmem[flay.bin_at + goff + t % cnt];\n        let slot = fmem[fbox_at(k) + 7u];\n        march_piece(slot, fjob_load(slot), k, t / cnt, m, 0u, 1u, 0.0);\n      }\n    }\n  } else if F_STAGE == 0u {\n    // Pixel-innermost mapping: wave 0 runs box 0 / piece 0 for every parked pixel\n    // (100% active lanes, coherent adjacent pixels), so later pieces and boxes see\n    // hits written to `fatom` and early-out before calling `changing_cross`.\n    let parked = atomicLoad(&fatom[F_PARKED]);\n    if parked > 0u {\n      let m = max(atomicLoad(&fatom[F_M1]), 1u);\n      let fk = max(atomicLoad(&fatom[F_K]), 1u);\n      let total = parked * m * fk;\n      for (var t = t0; t < total; t += stride) {\n        let si = t % parked;\n        let rem = t / parked;\n        let piece = rem % m;\n        let kk = rem / m;\n        let slot = fmem[flist_at(2u * fcap() + si)];\n        let j = fjob_load(slot);\n        if kk < fjob_n_of(j.packed) {\n          march_piece(slot, j, fjob_base_of(j.packed) + kk, piece, m, 0u, 1u, 0.0);\n        }\n      }\n    }\n  } else {\n    // A thread a part of a piece the quick march left (piece-innermost so part 0\n    // runs across all deferred pieces before later parts launch).\n    let n = min(atomicLoad(&fatom[F_PROOF]), f_room());\n    if n > 0u {\n      let m = max(atomicLoad(&fatom[F_M2]), 1u);\n      let total = n * m;\n      let m1 = atomicLoad(&fatom[F_M1]);\n      for (var t = t0; t < total; t += stride) {\n        let k = t % n;\n        let part = t / n;\n        let e = fmem[flist_at(f_left() + 2u * k)];\n        let done = bitcast<f32>(fmem[flist_at(f_left() + 2u * k + 1u)]);\n        let slot = fmem[fbox_at(e >> 6u) + 7u];\n        march_piece(slot, fjob_load(slot), e >> 6u, e & 63u, m1, part, m, done);\n      }\n    }\n  }\n  end_group();\n}\n\n// Piece `part` of `parts` of piece `piece` of `pieces` of box `k` (in\n// fbox) of `slot`. False where nothing past it is wanted (a crossing\n// found or known before it, or refused).\n// (`done`: of piece `piece`, what the quick march proved before is passed.)\nfn march_piece(slot: u32, j: FJob, k: u32, piece: u32, pieces: u32, part: u32, parts: u32, done: f32) -> bool {\n  let b = fbox_at(k);\n  let r = fres_at(4u * k);\n  let lamp = (fjob_flags_of(j.packed) & F_LAMP) != 0u;\n  let jn = fjob_n_of(j.packed);\n  let jbase = fjob_base_of(j.packed);\n  let rec = fmem[b + 6u];\n  let entered = (rec >> 31u) != 0u;\n  let cut = entered || lamp;\n  if !cut && (piece > 0u || part > 0u) {\n    return true; // (not cut: the first piece is the whole box)\n  }\n  let tin = bitcast<f32>(fmem[b + 4u]);\n  let far = j.best - tin;\n  let cap = (rec & F_CAP) != 0u && !lamp;\n  if cap && far <= 0.0 && (piece > 0u || part > 0u) {\n    return false;\n  }\n  // (A box of a formula another group's shader marches: not this one's.\n  // shapes.rs `Moving::groups`. A binned march is given its own alone.)\n  if F_GROUP == 0xffffffffu && !changing_mine(geo_word((rec & F_REC) + 1u) & 0x7fffffffu) {\n    return true;\n  }\n  // Fast shadow early-out before computing ray direction / box slices: any box\n  // of this pixel that already found an occluder settles the shadow ray.\n  if lamp {\n    for (var q = 0u; q < jn; q++) {\n      if bitcast<f32>(atomicLoad(&fatom[fres_at(4u * (jbase + q))])) < 3.4e38 {\n        return false;\n      }\n    }\n  }\n  let extent = bitcast<f32>(fmem[b + 3u]);\n  let span = select(min(extent, max(far, 0.0)), extent, cap);\n  let ii = fmem[b + 5u];\n  // (The piece of the box: [a0, e0]; its part: [a, e].)\n  let np = select(1u, pieces, cut);\n  let ip = select(0u, piece, cut);\n  let a0 = span * f32(ip) / f32(np) + done;\n  let e0 = select(span, span * f32(ip + 1u) / f32(np), ip + 1u < np);\n  let nq = select(1u, parts, cut);\n  let iq = select(0u, part, cut);\n  let a = select(a0, a0 + (e0 - a0) * f32(iq) / f32(nq), iq > 0u);\n  let e = select(e0, a0 + (e0 - a0) * f32(iq + 1u) / f32(nq), iq + 1u < nq);\n  let at = u32(a > 0.0);\n  // A proved cap hits at the cut. At equal depth, settle keeps the walk's\n  // hit first, then the first box in this batch.\n  let d = f_dir(slot, lamp);\n  let at_cut = f_cut(d, lamp);\n  var known = j.best;\n  var known_box = 0u;\n  var known_cap = false;\n  if !lamp {\n    for (var q = 0u; q < jn; q++) {\n      let qb = fbox_at(jbase + q);\n      let qr = fres_at(4u * (jbase + q));\n      let c = bitcast<f32>(atomicLoad(&fatom[qr]));\n      if c < 3.4e38 {\n        let capped = (fmem[qb + 6u] & F_CAP) != 0u && (atomicLoad(&fatom[qr + 2u]) & F_STARTED_IN) != 0u;\n        let hit = select(bitcast<f32>(fmem[qb + 4u]) + c, at_cut, capped);\n        if hit < known {\n          known = hit;\n          known_box = q + 1u;\n          known_cap = capped;\n        }\n      }\n    }\n  }\n  let starts_cap = cap && a == 0.0;\n  let earliest = select(tin + a, at_cut, starts_cap);\n  let own_box = k - jbase + 1u;\n  let wins_tie = ((starts_cap || known_cap) && known_box > own_box) || (starts_cap && known_box == own_box && !known_cap);\n  if earliest >= known && !(earliest == known && wins_tie) {\n    return false;\n  }\n  let wall_can_win = tin < known || (tin == known && known_box > own_box);\n  let known_far = min(far, known - tin);\n  // Keep the piece's own span fixed so concurrent hits from sibling boxes only\n  // early-out via `search` without shifting sample steps or brackets.\n  let e_eff = e;\n  let search = select(known_far - a, 0.0, starts_cap && !wall_can_win);\n  begin_work();\n  pix = pixel_at(slot);\n  cross_any = lamp;\n  // (Coarser crossings for a moving picture's eye alone, and only a ray come\n  // into the box from outside: one that starts in material looks for where it\n  // leaves it, past walls as thin as a belt's, and steps as a resting one's.)\n  cross_fast = !lamp && entered && (round.spare.x & ROUND_FAST_CROSS) != 0u;\n  let md = f_md(ii, d);\n  let p = vec3f(bitcast<f32>(fmem[b]), bitcast<f32>(fmem[b + 1u]), bitcast<f32>(fmem[b + 2u]));\n  cross_from(p, a);\n  changing_unsure = false;\n  changing_defer = false;\n  cross_band = -1.0;\n  quick_done = 0.0;\n  var s = -1.0;\n  if changing_pay(F_SETTLE) {\n    s = changing_cross(rec & F_REC, p, md, e_eff - a, entered || at > 0u, search);\n  }\n  if s < 0.0 || ran_out() {\n    atomicOr(&fatom[r + 2u], F_REFUSED);\n    count_work();\n    return false;\n  }\n  count_work();\n  if changing_defer {\n    let q = atomicAdd(&fatom[F_PROOF], 1u);\n    atomicAdd(&left[14], 1u);\n    if q >= f_room() {\n      atomicOr(&fatom[r + 2u], F_REFUSED);\n      return false;\n    }\n    fmem[flist_at(f_left() + 2u * q)] = (k << 6u) | piece;\n    fmem[flist_at(f_left() + 2u * q + 1u)] = bitcast<u32>(quick_done);\n    return true;\n  }\n  if changing_unsure {\n    atomicMin(&fatom[r + 1u], bitcast<u32>(a));\n  }\n  if cross_band >= 0.0 {\n    atomicMin(&fatom[r + 3u], bitcast<u32>(a + cross_band));\n  }\n  if s <= 1.0 {\n    if cap && a == 0.0 && cross_started_in && cross_hit == 0.0 {\n      atomicOr(&fatom[r + 2u], F_STARTED_IN);\n    }\n    atomicMin(&fatom[r], bitcast<u32>(a + cross_hit));\n    return false;\n  }\n  return true;\n}\n\n// A thread a waiting slot: its boxes' answers settle the pixel, or put it\n// back for the next round's walk.\n@compute @workgroup_size(64)\nfn fsettle(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) wg: vec3u, @builtin(num_workgroups) nw: vec3u) {\n  let wg_idx = wg.x + nw.x * wg.y;\n  begin_group(lane, wg_idx);\n  let parked = atomicLoad(&fatom[F_PARKED]);\n  let stride = group_stride(64u, nw);\n  for (var t = wg_idx * 64u + lane; t < parked; t += stride) {\n    settle(fmem[flist_at(2u * fcap() + t)]);\n  }\n  end_group();\n}\n\nfn settle(slot: u32) {\n  fslot = slot;\n  let j = fjob_load(slot);\n  let i = pixel_at(slot);\n  let lamp = (fjob_flags_of(j.packed) & F_LAMP) != 0u;\n  let jn = fjob_n_of(j.packed);\n  let jbase = fjob_base_of(j.packed);\n  let at_cut = f_cut(f_dir(slot, lamp), lamp);\n  begin_work();\n  pix = i;\n  var hit = 1e30;\n  var win = 0u;\n  var cap = false;\n  var unsure = j.unsure;\n  band_from = j.band;\n  var refused = !changing_pay(F_SETTLE);\n  // The nearest a box whose march was refused could hit. Its refusal leaves\n  // the pixel unfinished only where that is not past the nearest hit found:\n  // whether a box beyond it marched before a nearer box's hit stopped it\n  // (march_piece's `known`) is down to the GPU's order, the answer is not.\n  var refused_from = 1e30;\n  var refused_by = 0u;\n  var m = FKey(-3.4e38, -3.4e38, 0u, 0u);\n  for (var k = 0u; k < jn; k++) {\n    let b = fbox_at(jbase + k);\n    let r = fres_at(4u * (jbase + k));\n    let tin = bitcast<f32>(fmem[b + 4u]);\n    let c = bitcast<f32>(atomicLoad(&fatom[r]));\n    let u = bitcast<f32>(atomicLoad(&fatom[r + 1u]));\n    let answer = atomicLoad(&fatom[r + 2u]);\n    if (answer & F_REFUSED) != 0u {\n      // (A cap can hit at the cut, before its box entry.)\n      let earliest = select(tin, min(tin, at_cut), (fmem[b + 6u] & F_CAP) != 0u && !lamp);\n      if earliest < refused_from {\n        refused_from = earliest;\n        refused_by = F_WAITS | fmem[b + 5u];\n      }\n    }\n    if c < 3.4e38 && (fmem[b + 6u] & F_CAP) != 0u && (answer & F_STARTED_IN) != 0u && !lamp {\n      if u <= 0.0 {\n        unsure = min(unsure, at_cut);\n      }\n      if at_cut < hit {\n        hit = at_cut;\n        win = k;\n        cap = true;\n      }\n    } else if c < 3.4e38 && tin + c < hit {\n      hit = tin + c;\n      win = k;\n      cap = false;\n    }\n    if u < 3.4e38 {\n      unsure = min(unsure, tin + u);\n    }\n    let bd = bitcast<f32>(atomicLoad(&fatom[r + 3u]));\n    if bd < 3.4e38 {\n      band_from = min(band_from, tin + bd);\n    }\n    // Only a box left before the walk's hit can send this ray back for\n    // another round. Otherwise put_back will never need the resume key.\n    if !(j.q >= j.best) {\n      let key = fbox_key(b, at_cut);\n      if fkey_before(m, key) {\n        m = key;\n      }\n    }\n  }\n  // (A lamp's ray asks whether anything is there: any crossing answers it.)\n  refused = refused || (refused_from < 1e30 && select(refused_from <= min(hit, j.best), !(hit < j.best), lamp));\n  if !refused && !lamp && hit < j.best && !cap {\n    let wb = fbox_at(jbase + win);\n    let wrec = fmem[wb + 6u] & F_REC;\n    let units = changing_units(changing_cost(changing_rec_steps(geo_word(wrec)), geo_word(wrec + 1u) & 0x7fffffffu), CHANGING_SLOPE_COST);\n    refused = !changing_pay(units);\n  }\n  if refused {\n    halt = RAN_OUT;\n    end_work(i);\n    if lamp {\n      // (A moving quad's ray: its pixels stay lit, as `lamp_quad` left them.)\n      if fjob_quad(slot) == 0u {\n        gbuf[i].flags |= UNFINISHED;\n        if !BOUNDED {\n          gbuf[i].look = refused_by;\n        }\n      }\n    } else {\n      gbuf[i] = G(1e30, 0.0, 0.0, 1.0, -1, refused_by, UNFINISHED, 0u);\n    }\n    return;\n  }\n  end_work(i);\n  if lamp {\n    unsure_from = unsure;\n    if hit < j.best || j.q >= j.best {\n      band_unsure(select(1e30, hit, hit < j.best), true);\n      unsure = unsure_from;\n    }\n    if hit < j.best {\n      let u = unsure < 1e30 && unsure <= hit;\n      fsun_put(slot, i, select(0u, 3u, u));\n      if u {\n        atomicAdd(&left[12], 1u);\n      }\n    } else if j.q >= j.best {\n      let u = unsure < 1e30;\n      fsun_put(slot, i, select(1u, 4u, u));\n      if u {\n        atomicAdd(&left[12], 1u);\n      }\n    } else {\n      put_back(slot, unsure, m);\n    }\n    return;\n  }\n  if hit < j.best && !cap {\n    let wb = fbox_at(jbase + win);\n    let dd = depth_of(bitcast<f32>(fmem[wb + 4u]), bitcast<f32>(atomicLoad(&fatom[fres_at(4u * (jbase + win))])));\n    hit = dd.x;\n    if dd.y > DEPTH_ROUNDING {\n      unsure = min(unsure, hit);\n    }\n  }\n  if hit < j.best {\n    let b = fbox_at(jbase + win);\n    let ii = fmem[b + 5u];\n    let d = f_dir(slot, false);\n    if cap {\n      gbuf[i] = G(hit, -lit.slice.x, -lit.slice.y, -lit.slice.z, i32(ii), irec_at(ii).y, 0u, gbuf[i].sun);\n    } else {\n      gbuf[i] = G(hit, -d.x, -d.y, -d.z, i32(ii), irec_at(ii).y, 0u, gbuf[i].sun);\n      fjob_set_flags(slot, fjob_flags(slot) | F_NORMAL);\n    }\n    fjob_set_n(slot, win);\n  } else {\n    hit = j.best;\n  }\n  if hit <= j.q {\n    unsure_from = unsure;\n    band_unsure(hit, false);\n    settle_eye(i, hit, unsure_from, j);\n  } else {\n    put_back(slot, unsure, m);\n  }\n}\n\nconst F_NORMAL: u32 = 16u;\n@compute @workgroup_size(16)\nfn fnormal(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lane: u32, @builtin(num_workgroups) nw: vec3u) {\n  _ = lay.prg_len;\n  let wg_idx = wg.x + nw.x * wg.y;\n  f_lane = lane;\n  f_spill_tid = wg_idx * 16u + lane;\n  let parked = atomicLoad(&fatom[F_PARKED]);\n  let stride = group_stride(64u, nw);\n  for (var base = 64u * wg_idx; base < parked; base += stride) {\n    for (var sub = 0u; sub < 4u; sub++) {\n      let t = base + sub * 16u + lane;\n      if t < parked {\n        fnormal_one(t);\n      }\n    }\n  }\n}\n\nfn fnormal_one(t: u32) {\n  let slot = fmem[flist_at(2u * fcap() + t)];\n  let j = fjob_load(slot);\n  let fl = fjob_flags_of(j.packed);\n  if (fl & F_NORMAL) == 0u {\n    return;\n  }\n  let b = fbox_at(fjob_base_of(j.packed) + fjob_n_of(j.packed));\n  let rec = fmem[b + 6u] & F_REC;\n  let k = geo_word(rec + 1u) & 0x7fffffffu;\n  if !changing_mine(k) {\n    return;\n  }\n  fjob_set_flags(slot, fl & ~F_NORMAL);\n  let i = pixel_at(slot);\n  let ii = fmem[b + 5u];\n  let d = f_dir(slot, false);\n  let md = f_md(ii, d);\n  let tin = bitcast<f32>(fmem[b + 4u]);\n  let at = vec3f(bitcast<f32>(fmem[b]), bitcast<f32>(fmem[b + 1u]), bitcast<f32>(fmem[b + 2u])) + md * (gbuf[i].t - tin);\n  let I = &insts[ii];\n  let g = changing_slope(k, at, geo_word(rec + 2u)).yzw * I.unit.xyz;\n  var n = I.m0.xyz * g.x + I.m1.xyz * g.y + I.m2.xyz * g.z;\n  let len = length(n);\n  if len > 0.0 {\n    n = n / len;\n  } else {\n    n = -d;\n  }\n  gbuf[i].nx = n.x;\n  gbuf[i].ny = n.y;\n  gbuf[i].nz = n.z;\n}\n\nfn settle_eye(i: u32, hit: f32, unsure: f32, j: FJob) {\n  let d = pixel_dir(vec2u(i % cam.width, i / cam.width));\n  var flags = 0u;\n  let behind = min(hit, floor_t(d));\n  if j.near < behind + 2e-3 + held(min(behind, 1e20)) {\n    flags |= 1u;\n  }\n  if unsure < 1e30 && (hit >= 1e30 || unsure <= hit) {\n    flags |= UNSURE;\n    atomicAdd(&left[11], 1u);\n  }\n  gbuf[i].flags = flags;\n}\n\nfn put_back(slot: u32, unsure: f32, m: FKey) {\n  let jb = fjob_base(slot);\n  fmem[jb + 1u] = bitcast<u32>(unsure);\n  fmem[jb + 8u] = bitcast<u32>(band_from);\n  let old_p = fmem[jb + 4u];\n  let fl = (fjob_flags_of(old_p) & ~F_MARCHED_CAP) | F_MARCHED | select(0u, F_MARCHED_CAP, (m.rec & F_CAP) != 0u);\n  fmem[jb + 4u] = (old_p & ~F_FLAGS_MASK) | fl;\n  fmem[jb + 5u] = bitcast<u32>(m.tin);\n  fmem[jb + 6u] = m.inst;\n  fmem[jb + 7u] = m.rec & F_REC;\n  let next = 1u - (atomicLoad(&fatom[F_CUR]) & 1u);\n  let n = atomicAdd(&fatom[F_N + next], 1u);\n  fmem[flist_at(next * fcap() + n)] = slot;\n}\n\n";
// ../viewport/src/interp.wgsl?raw
var interp_default = "// Formulas run by one interpreter (interp.rs, its layout there): the same\n// text for every model, its formulas words of `prg`. Each step is the\n// arithmetic compiled.rs writes for it (its plain value `NAME`, its slope\n// `NAME_slope`), so the picture is the compiled code's. Registers are the\n// thread's own (F_REGS), in its group's memory; a program that needs more\n// and may not spill (a paint, or a formula of more slots than its head can\n// say; interp.rs `WIDE`) has its head say so, and is run with every register in\n// the thread's own memory (F_WIDE, slower: `fx_run`, the same loop made of\n// `fw_run` by interp.rs `wgsl`). Only a model with such a program is drawn\n// with the text that has that loop (F_WIDE over 1): the loop in a pass\n// slows every formula's (the robot arm's picture by 40%), run or not.\n// A formula needing more than the group's registers spills values to\n// slots of the thread's own memory (`fs`, F_SPILL of them; `fds` for a\n// slope's), stored where made and loaded again where read (interp.rs\n// `allot`): its instructions are in the `//V:` lines, which only the text\n// of a model with such a program has (interp.rs `wgsl`), so no other\n// model's pays for them. A pass that reaches `fs` zeroes it for every\n// thread it starts, so paints, run once a pixel, are run by `fp_run`, a\n// loop without them (paint.rs splits a paint until it fits). A text that\n// runs paints alone (interp.rs `Text::paint`) has as many registers as its\n// paints name (F_REGS). Every register a program names is under its file's\n// size (interp.rs `program` refuses one that needs more), masked to it\n// anyway. (A register past the last is the last: interp.rs never names one.)\nfn f_reg(r: u32) -> u32 {\n  return min(r, F_REGS - 1u);\n}\nconst F_SWAP: u32 = 32u;\nconst F_BCONST: u32 = 64u;\nconst F_BMOMENT: u32 = 128u;\nconst F_MOMENT: u32 = 29u;\nconst F_PIECE: u32 = 26u;\nconst F_JOIN: u32 = 27u;\nconst F_NOP: u32 = 28u;\nconst F_NONE: u32 = 255u;\n// (interp.rs `NO_STORE`: a value no instruction reads.)\nconst F_NO_STORE: u32 = 248u;\n// (A program's head's second word: its registers are the wide file's.)\nconst F_WIDE_BIT: u32 = 65536u;\n// (A paint's head's second word, its first 0: no instructions, its six\n// channels' values the words after it, a channel given where its bit of the\n// low six is: interp.rs `CONST_PAINT`.)\nconst F_CONST_PAINT: u32 = 32768u;\n// (interp.rs SPILL and RELOAD.)\nconst F_SPILL_OP: u32 = 30u;\nconst F_RELOAD: u32 = 31u;\n//VP: var<private> fs: array<f32, F_SPILL>;\n//VP: fn f_spilled(s: u32) -> f32 { return fs[min(s, F_SPILL - 1u)]; }\n//VP: fn f_spill(s: u32, v: f32) { fs[min(s, F_SPILL - 1u)] = v; }\n//VP: var<private> fds: array<vec4f, F_SPILLD>;\n//VP: fn fd_spilled(s: u32) -> vec4f { return fds[min(s, F_SPILLD - 1u)]; }\n//VP: fn fd_spill(s: u32, v: vec4f) { fds[min(s, F_SPILLD - 1u)] = v; }\n//VS: @group(0) @binding(51) var<storage, read_write> fspill: array<u32>;\n//VS: fn f_spilled(s: u32) -> f32 { return bitcast<f32>(fspill[f_spill_tid * F_SPILL + min(s, F_SPILL - 1u)]); }\n//VS: fn f_spill(s: u32, v: f32) { fspill[f_spill_tid * F_SPILL + min(s, F_SPILL - 1u)] = bitcast<u32>(v); }\n//VS: fn fd_spilled(s: u32) -> vec4f { let i = (f_spill_tid * F_SPILLD + min(s, F_SPILLD - 1u)) * 4u; return vec4f(bitcast<f32>(fspill[i]), bitcast<f32>(fspill[i + 1u]), bitcast<f32>(fspill[i + 2u]), bitcast<f32>(fspill[i + 3u])); }\n//VS: fn fd_spill(s: u32, v: vec4f) { let i = (f_spill_tid * F_SPILLD + min(s, F_SPILLD - 1u)) * 4u; fspill[i] = bitcast<u32>(v.x); fspill[i + 1u] = bitcast<u32>(v.y); fspill[i + 2u] = bitcast<u32>(v.z); fspill[i + 3u] = bitcast<u32>(v.w); }\n\n// The table's place: the programs' last word.\nfn f_head() -> u32 {\n  return geo_word(lay.prg_len - 1u);\n}\n// The table's first word is 0 at run time, which no compiler can know.\nfn fence_word() -> u32 {\n  return geo_word(f_head());\n}\nfn grids_at() -> u32 {\n  return geo_word(f_head() + 1u);\n}\n// Formula k's program (a formula of no model's: none).\nfn f_program(k: u32) -> u32 {\n  let h = f_head();\n  return select(0xffffffffu, geo_word(h + 4u + 3u * k), k < geo_word(h + 2u));\n}\nfn changing_mine(k: u32) -> bool {\n  return true;\n}\n// Its part's whole formula, and the steps that runs with every piece.\nfn changing_whole(k: u32) -> vec2u {\n  let h = f_head();\n  if k >= geo_word(h + 2u) {\n    return vec2u(k, 0u);\n  }\n  return vec2u(geo_word(h + 5u + 3u * k), geo_word(h + 6u + 3u * k));\n}\n\n// (The registers in the group's memory, a column a thread: `f_lane`, the\n// thread's place in its group of F_LANES (64, or 32 for scalar passes), set by\n// common.wgsl `begin_group`.)\nvar<workgroup> fw: array<f32, F_REGS * F_LANES>;\nfn fw_get(r: u32) -> f32 {\n  return fw[f_reg(r) * F_LANES + (f_lane & (F_LANES - 1u))];\n}\nfn fw_set(r: u32, v: f32) {\n  fw[f_reg(r) * F_LANES + (f_lane & (F_LANES - 1u))] = v;\n}\n// (The wide file: the thread's own.)\nvar<private> fx: array<f32, F_WIDE>;\nfn fx_get(r: u32) -> f32 {\n  return fx[min(r, F_WIDE - 1u)];\n}\nfn fx_set(r: u32, v: f32) {\n  fx[min(r, F_WIDE - 1u)] = v;\n}\nfn f_get(r: u32, wide: bool) -> f32 {\n  if F_WIDE > 1u && wide {\n    return fx_get(r);\n  }\n  return fw_get(r);\n}\n\n// Four instructions of a program from word w.\nfn f_block(w: u32) -> array<vec2u, 4> {\n  return array<vec2u, 4>(vec2u(geo_word(w), geo_word(w + 1u)), vec2u(geo_word(w + 2u), geo_word(w + 3u)), vec2u(geo_word(w + 4u), geo_word(w + 5u)), vec2u(geo_word(w + 6u), geo_word(w + 7u)));\n}\n\n// Whether a piece's guard (F_PIECE: word 0 `w0`, word 1 `w1`) runs it in\n// a box of pieces `pieces`: a mask's bits (w1 the pieces it guards), or,\n// with F_SWAP, a piece by number (an indexed formula's, interp.rs) looked\n// for in the box's set at word `pieces` (every piece: 0xffffffff); with\n// F_BCONST too, 32 pieces by their word w1 of the set (none where it is 0).\nfn f_piece(pieces: u32, w0: u32, w1: u32) -> bool {\n  if (w0 & F_SWAP) == 0u {\n    return (pieces & w1) != 0u;\n  }\n  if pieces == 0xffffffffu {\n    return true;\n  }\n  if (w0 & F_BCONST) != 0u {\n    return geo_word(pieces + w1) != 0u;\n  }\n  return ((geo_word(pieces + (w1 >> 5u)) >> (w1 & 31u)) & 1u) != 0u;\n}\n\n// RUN: (from here to END, the loop on the group's registers; interp.rs\n// `wgsl` makes `fx_` of every `fw_` in it for the wide file.)\n// The second operand: a constant, a moment's number (read from its word\n// where it is read: interp.rs), or a register.\nfn fw_b(w0: u32, w1: u32) -> f32 {\n  if (w0 & F_BCONST) != 0u {\n    return bitcast<f32>(w1);\n  }\n  if (w0 & F_BMOMENT) != 0u {\n    return bitcast<f32>(geo_word(w1));\n  }\n  return fw_get(w0 >> 24u);\n}\n\n// x, y and z in registers 0, 1 and 2 from a program's start (interp.rs\n// `PINNED`); its instructions after the head.\nfn fw_begin(at: u32, p: vec3f) -> u32 {\n  fw_set(0u, p.x);\n  fw_set(1u, p.y);\n  fw_set(2u, p.z);\n  return at + 4u;\n}\n\n// The program at `at` at p, the pieces `pieces` run: its value (its\n// registers left in `fw`, a paint's channels among them). Four\n// instructions are fetched at once, and the next four while they run (a\n// program has eight NOPs after its last): a thread waits on what it reads\n// (instructions, a grid's samples, a moment's number: read where an\n// instruction reads it, from words every thread shares); the kind of step\n// is found in a few tests, not one a kind (each thread of a group runs its\n// own formula).\nfn fw_run(at: u32, p: vec3f, pieces: u32) -> f32 {\n  let n = geo_word(at);\n  let out = geo_word(at + 1u);\n  let joins = (out >> 8u) & 255u;\n  // (The union's start: the largest single, not an infinity.)\n  var r = bitcast<f32>(select(0xff7fffffu, 0x7f7fffffu, joins == 19u));\n  let base = fw_begin(at, p);\n  var i = 0u;\n  var c = f_block(base);\n  while i < n {\n    let nx = f_block(base + 2u * i + 8u);\n    // (Where the next four begin: four on, or where a piece skipped ends.)\n    var to = i + 4u;\n    for (var k = 0u; k < 4u; k++) {\n      let w0 = c[k].x;\n      let w1 = c[k].y;\n      let op = w0 & 31u;\n      let a0 = fw_get((w0 >> 16u) & 255u);\n      var a = a0;\n      var v = 0.0;\n      if op < 15u {\n        if op < 9u {\n          if op == 0u {\n            v = bitcast<f32>(w1);\n          } else if op < 4u {\n            v = select(select(p.z, p.y, op == 2u), p.x, op == 1u);\n          } else {\n            // neg, abs, sqrt, square\n            let s = select(sqrt(max(a, 0.0)), a * a, op == 8u);\n            v = select(select(s, abs(a), op == 6u), -a, op == 5u);\n          }\n        } else {\n          switch op {\n            case 9u: { v = exp(a); }\n            case 10u: { v = select(0.0, log(a), a > 0.0); }\n            case 11u: { v = sin(a); }\n            case 12u: { v = cos(a); }\n            case 13u: { v = select(0.0, tan(a), cos(a) != 0.0); }\n            default: { v = floor(a); }\n          }\n        }\n      } else if op < 21u {\n        // add, sub, mul, div, min, max\n        let b0 = fw_b(w0, w1);\n        let sw = (w0 & F_SWAP) != 0u;\n        a = select(a0, b0, sw);\n        let b = select(b0, a0, sw);\n        let s = select(a + b, a - b, op == 16u);\n        let m = select(min(a, b), max(a, b), op == 20u);\n        let d = select(0.0, a / b, b != 0.0);\n        v = select(select(select(m, d, op == 18u), a * b, op == 17u), s, op < 17u);\n      } else if op < 24u {\n        let b0 = fw_b(w0, w1);\n        let sw = (w0 & F_SWAP) != 0u;\n        a = select(a0, b0, sw);\n        let b = select(b0, a0, sw);\n        switch op {\n          case 21u: { v = atan2(a, b); }\n          case 22u: { v = c_power(a, b); }\n          default: { v = emax(a, b); }\n        }\n      } else if op == 24u {\n        v = fw_get(select(w1 & 255u, w0 >> 24u, a < 0.0));\n      } else if op == 25u {\n        v = grid_value(w1 >> 11u, (w1 >> 8u) & 7u, vec3f(a, fw_get(w0 >> 24u), fw_get(w1 & 255u)));\n      } else if op == F_MOMENT {\n        v = bitcast<f32>(geo_word(w1));\n//V:      } else if op == F_RELOAD {\n//V:        v = f_spilled(w1);\n      } else {\n        // A piece's guard (its pieces not run: skipped), a piece joined, a\n        // NOP, a spill: no register written.\n//V:        if op == F_SPILL_OP {\n//V:          f_spill(w1, a);\n//V:        }\n        if op == F_PIECE && !f_piece(pieces, w0, w1) {\n          to = i + k + 1u + (w0 >> 8u);\n          break;\n        }\n        if op == F_JOIN {\n          r = select(max(r, a), min(r, a), joins == 19u);\n        }\n        continue;\n      }\n      let o = (w0 >> 8u) & 255u;\n      if o < F_NO_STORE {\n        fw_set(o, v);\n      }\n    }\n    if to == i + 4u {\n      c = nx;\n    } else {\n      c = f_block(base + 2u * to);\n    }\n    i = to;\n  }\n  if joins != 0u {\n    return r;\n  }\n  return fw_get(out & 255u);\n}\n// END\n\n// The program at `at` at p (`fw_run`), in the file its head says.\nfn f_run(at: u32, p: vec3f, pieces: u32) -> f32 {\n  if F_WIDE > 1u && (geo_word(at + 1u) & F_WIDE_BIT) != 0u {\n    return fx_run(at, p, pieces);\n  }\n  return fw_run(at, p, pieces);\n}\n\n// (Formula k's place kept the same way.)\nvar<private> fi_k: u32 = 0xffffffffu;\nvar<private> fi_kat: u32 = 0xffffffffu;\nfn changing_value(k: u32, p: vec3f, pieces: u32) -> f32 {\n  if k != fi_k {\n    fi_k = k;\n    fi_kat = f_program(k);\n  }\n  if fi_kat == 0xffffffffu {\n    return 1.0;\n  }\n  return f_run(fi_kat, p, pieces);\n}\n\n// The value and its gradient (compiled.rs `NAME_slope`): a register's\n// value in x, its gradient per millimetre in yzw. Narrow programs reuse\n// `fw` in workgroup memory (16 threads * 63 vec4f = 16,128 bytes, zero\n// private scratch VRAM); only wide programs (`F_SLOPE_PRIV > 1`) use\n// private memory.\nvar<private> fd_wide: array<vec4f, F_SLOPE_PRIV>;\nfn fd_get(r: u32) -> vec4f {\n  if F_SLOPE_PRIV > 1u || F_LANES < 64u {\n    return fd_wide[min(r, F_SLOPE_PRIV - 1u)];\n  }\n  let i = f_reg(r) * 64u + (f_lane & 15u);\n  return vec4f(fw[i], fw[i + 16u], fw[i + 32u], fw[i + 48u]);\n}\nfn fd_set(r: u32, v: vec4f) {\n  if F_SLOPE_PRIV > 1u || F_LANES < 64u {\n    fd_wide[min(r, F_SLOPE_PRIV - 1u)] = v;\n    return;\n  }\n  let i = f_reg(r) * 64u + (f_lane & 15u);\n  fw[i] = v.x;\n  fw[i + 16u] = v.y;\n  fw[i + 32u] = v.z;\n  fw[i + 48u] = v.w;\n}\nfn f_bd(w0: u32, w1: u32) -> vec4f {\n  if (w0 & F_BCONST) != 0u {\n    return vec4f(bitcast<f32>(w1), 0.0, 0.0, 0.0);\n  }\n  if (w0 & F_BMOMENT) != 0u {\n    return vec4f(bitcast<f32>(geo_word(w1)), 0.0, 0.0, 0.0);\n  }\n  return fd_get(w0 >> 24u);\n}\nfn changing_slope(k: u32, p: vec3f, pieces: u32) -> vec4f {\n  let at = f_program(k);\n  if at == 0xffffffffu {\n    return vec4f(1.0, 0.0, 0.0, 0.0);\n  }\n  let n = geo_word(at);\n  let out = geo_word(at + 1u);\n  let joins = (out >> 8u) & 255u;\n  var r = bitcast<f32>(select(0xff7fffffu, 0x7f7fffffu, joins == 19u));\n  var g = vec3f(0.0);\n  let base = at + 4u;\n  var i = 0u;\n  fd_set(0u, vec4f(p.x, 1.0, 0.0, 0.0));\n  fd_set(1u, vec4f(p.y, 0.0, 1.0, 0.0));\n  fd_set(2u, vec4f(p.z, 0.0, 0.0, 1.0));\n  while i < n {\n    let w0 = geo_word(base + 2u * i);\n    let w1 = geo_word(base + 2u * i + 1u);\n    i++;\n    let op = w0 & 31u;\n    if op == F_PIECE {\n      if !f_piece(pieces, w0, w1) {\n        i += w0 >> 8u;\n      }\n      continue;\n    }\n    let A0 = fd_get((w0 >> 16u) & 255u);\n    let a = A0.x;\n    let da = A0.yzw;\n    if op == F_JOIN {\n      if select(a > r, a < r, joins == 19u) {\n        r = a;\n        g = da;\n      }\n      continue;\n    }\n    var v = 0.0;\n    var d = vec3f(0.0);\n    switch op {\n      case 0u: { v = bitcast<f32>(w1); }\n      case 1u: { v = p.x; d = vec3f(1.0, 0.0, 0.0); }\n      case 2u: { v = p.y; d = vec3f(0.0, 1.0, 0.0); }\n      case 3u: { v = p.z; d = vec3f(0.0, 0.0, 1.0); }\n      case 5u: { v = -a; d = -da; }\n      case 6u: { v = abs(a); d = select(da, -da, a < 0.0); }\n      case 7u: {\n        v = sqrt(max(a, 0.0));\n        d = select(vec3f(0.0), da * (0.5 / v), a > 0.0);\n      }\n      case 8u: { v = a * a; d = 2.0 * a * da; }\n      case 9u: { v = exp(a); d = v * da; }\n      case 10u: {\n        v = select(0.0, log(a), a > 0.0);\n        d = select(vec3f(0.0), da / a, a > 0.0);\n      }\n      case 11u: { v = sin(a); d = cos(a) * da; }\n      case 12u: { v = cos(a); d = -sin(a) * da; }\n      case 13u: {\n        v = select(0.0, tan(a), cos(a) != 0.0);\n        d = select(vec3f(0.0), da / (cos(a) * cos(a)), cos(a) != 0.0);\n      }\n      case 14u: { v = floor(a); }\n      case 29u: { v = bitcast<f32>(geo_word(w1)); }\n//V:      case 30u: { fd_spill(w1, A0); }\n//V:      case 31u: { let s = fd_spilled(w1); v = s.x; d = s.yzw; }\n      case 15u, 16u, 17u, 18u, 19u, 20u, 21u, 22u, 23u: {\n        let B0 = f_bd(w0, w1);\n        let sw = (w0 & F_SWAP) != 0u;\n        let A = select(A0, B0, sw);\n        let B = select(B0, A0, sw);\n        let a = A.x;\n        let da = A.yzw;\n        let b = B.x;\n        let db = B.yzw;\n        switch op {\n          case 15u: { v = a + b; d = da + db; }\n          case 16u: { v = a - b; d = da - db; }\n          case 17u: { v = a * b; d = a * db + b * da; }\n          case 18u: {\n            v = select(0.0, a / b, b != 0.0);\n            d = select(vec3f(0.0), (da - v * db) / b, b != 0.0);\n          }\n          case 19u: { v = min(a, b); d = select(db, da, a < b); }\n          case 20u: { v = max(a, b); d = select(db, da, a > b); }\n          case 21u: { v = atan2(a, b); d = atan2_slope(a, b, da, db); }\n          case 22u: {\n            v = c_power(a, b);\n            d = select(vec3f(0.0), v * (b / a * da + log(max(a, 1e-30)) * db), a > 0.0);\n          }\n          default: { v = emax(a, b); d = emax_slope(a, b, da, db, v); }\n        }\n      }\n      case 24u: {\n        let chosen = fd_get(select(w1 & 255u, w0 >> 24u, a < 0.0));\n        v = chosen.x;\n        d = chosen.yzw;\n      }\n      case 25u: {\n        let B = fd_get(w0 >> 24u);\n        let C = fd_get(w1 & 255u);\n        let id = w1 >> 11u;\n        let m = (w1 >> 8u) & 7u;\n        let q = vec3f(a, B.x, C.x);\n        v = grid_value(id, m, q);\n        // (The interpolant's slope by the chain rule through its\n        // coordinates: each axis's derivative the component with that\n        // axis more, 0 along one it already has or a coordinate that does\n        // not change.)\n        let dq = array<vec3f, 3>(da, B.yzw, C.yzw);\n        for (var ax = 0u; ax < 3u; ax++) {\n          if ((m >> ax) & 1u) == 0u && any(dq[ax] != vec3f(0.0)) {\n            d += grid_value(id, m | (1u << ax), q) * dq[ax];\n          }\n        }\n      }\n      default: {}\n    }\n    let o = (w0 >> 8u) & 255u;\n    if o < F_NO_STORE {\n      fd_set(o, vec4f(v, d));\n    }\n  }\n  if joins != 0u {\n    return vec4f(r, g);\n  }\n  return fd_get(out & 255u);\n}\n\n// A paint's program at `at` at p, on `fp_get`/`fp_set` (a thread's own array\n// `fp_r` in `shade_paint`, the group's `fw` elsewhere: interp.rs `wgsl`).\n// Keeps `fw_run`'s four-wide prefetch and branchless arithmetic (to the bit)\n// without pieces, joins or spills; its grids go through `fp_grid`, which a\n// text whose paints read none makes 0.\nfn fp_b(w0: u32, w1: u32) -> f32 {\n  if (w0 & F_BCONST) != 0u {\n    return bitcast<f32>(w1);\n  }\n  if (w0 & F_BMOMENT) != 0u {\n    return bitcast<f32>(geo_word(w1));\n  }\n  return fp_get(w0 >> 24u);\n}\nfn fp_begin(at: u32, p: vec3f) -> u32 {\n  fp_set(0u, p.x);\n  fp_set(1u, p.y);\n  fp_set(2u, p.z);\n  return at + 4u;\n}\nfn fp_read(r: u32, wide: bool) -> f32 {\n  if F_WIDE > 1u && wide {\n    return fx_get(r);\n  }\n  return fp_get(r);\n}\nfn fp_run(at: u32, p: vec3f) {\n  let n = geo_word(at);\n  let base = fp_begin(at, p);\n  var i = 0u;\n  var c = f_block(base);\n  while i < n {\n    let nx = f_block(base + 2u * i + 8u);\n    for (var k = 0u; k < 4u; k++) {\n      let w0 = c[k].x;\n      let w1 = c[k].y;\n      let op = w0 & 31u;\n      let a0 = fp_get((w0 >> 16u) & 255u);\n      var a = a0;\n      var v = 0.0;\n      if op < 15u {\n        if op < 9u {\n          if op == 0u {\n            v = bitcast<f32>(w1);\n          } else if op < 4u {\n            v = select(select(p.z, p.y, op == 2u), p.x, op == 1u);\n          } else {\n            // neg, abs, sqrt, square\n            let s = select(sqrt(max(a, 0.0)), a * a, op == 8u);\n            v = select(select(s, abs(a), op == 6u), -a, op == 5u);\n          }\n        } else {\n          switch op {\n            case 9u: { v = exp(a); }\n            case 10u: { v = select(0.0, log(a), a > 0.0); }\n            case 11u: { v = sin(a); }\n            case 12u: { v = cos(a); }\n            case 13u: { v = select(0.0, tan(a), cos(a) != 0.0); }\n            default: { v = floor(a); }\n          }\n        }\n      } else if op < 21u {\n        // add, sub, mul, div, min, max\n        let b0 = fp_b(w0, w1);\n        let sw = (w0 & F_SWAP) != 0u;\n        a = select(a0, b0, sw);\n        let b = select(b0, a0, sw);\n        let s = select(a + b, a - b, op == 16u);\n        let m = select(min(a, b), max(a, b), op == 20u);\n        let d = select(0.0, a / b, b != 0.0);\n        v = select(select(select(m, d, op == 18u), a * b, op == 17u), s, op < 17u);\n      } else if op < 24u {\n        let b0 = fp_b(w0, w1);\n        let sw = (w0 & F_SWAP) != 0u;\n        a = select(a0, b0, sw);\n        let b = select(b0, a0, sw);\n        switch op {\n          case 21u: { v = atan2(a, b); }\n          case 22u: { v = c_power(a, b); }\n          default: { v = emax(a, b); }\n        }\n      } else if op == 24u {\n        v = fp_get(select(w1 & 255u, w0 >> 24u, a < 0.0));\n      } else if op == 25u {\n        v = fp_grid(w1 >> 11u, (w1 >> 8u) & 7u, vec3f(a, fp_get(w0 >> 24u), fp_get(w1 & 255u)));\n      } else if op == F_MOMENT {\n        v = bitcast<f32>(geo_word(w1));\n      } else {\n        continue;\n      }\n      let o = (w0 >> 8u) & 255u;\n      if o < F_NO_STORE {\n        fp_set(o, v);\n      }\n    }\n    c = nx;\n    i += 4u;\n  }\n}\n\n// Part k's paint's program where p is: its cells' tree (interp.rs `table`,\n// paint.rs), two words a node, a leaf's first word 3 (none: 0xffffffff).\n// (Kept for the next ask where a pixel asks its cost, then its paint: a\n// bounded pass's. Another asks once.)\nvar<private> fp_key: vec4u = vec4u(0xffffffffu);\nvar<private> fp_at: u32 = 0xffffffffu;\nfn f_paint_at(k: u32, p: vec3f) -> u32 {\n  if !BOUNDED {\n    return f_paint_find(k, p);\n  }\n  let key = vec4u(k, bitcast<vec3u>(p));\n  if all(key == fp_key) {\n    return fp_at;\n  }\n  fp_key = key;\n  fp_at = f_paint_find(k, p);\n  return fp_at;\n}\nfn f_paint_find(k: u32, p: vec3f) -> u32 {\n  let h = f_head();\n  if k >= geo_word(h + 3u) {\n    return 0xffffffffu;\n  }\n  let t = geo_word(h + 4u + 3u * geo_word(h + 2u) + 2u * k);\n  if t == 0xffffffffu {\n    return t;\n  }\n  var n = t;\n  for (var d = 0u; d < 64u; d++) {\n    let w0 = geo_word(n);\n    if (w0 & 3u) == 3u {\n      break;\n    }\n    n = t + 2u * ((w0 >> 2u) + select(1u, 0u, p[w0 & 3u] < bitcast<f32>(geo_word(n + 1u))));\n  }\n  return geo_word(n + 1u);\n}\n// Part k's paint at p (compiled.rs `wgsl_paint`): its six channels, -1e30\n// where the body's own number holds. A leaf of constants (`F_CONST_PAINT`)\n// is its words, read without running anything.\nfn changing_paint(k: u32, p: vec3f) -> array<f32, 6> {\n  var c = array<f32, 6>(-1e30, -1e30, -1e30, -1e30, -1e30, -1e30);\n  let at = f_paint_at(k, p);\n  if at == 0xffffffffu {\n    return c;\n  }\n  let head = geo_word(at + 1u);\n  if geo_word(at) == 0u && (head & F_CONST_PAINT) != 0u {\n    for (var j = 0u; j < 6u; j++) {\n      if ((head >> j) & 1u) != 0u {\n        c[j] = bitcast<f32>(geo_word(at + 2u + j));\n      }\n    }\n    return c;\n  }\n  let wide = (head & F_WIDE_BIT) != 0u;\n  if F_WIDE > 1u && wide {\n    fx_run(at, p, 0xffffffffu);\n  } else {\n    fp_run(at, p);\n  }\n  let ch = vec2u(geo_word(at + 2u), geo_word(at + 3u));\n  for (var j = 0u; j < 6u; j++) {\n    let r = (ch[j / 4u] >> (8u * (j % 4u))) & 255u;\n    if r != F_NONE {\n      c[j] = fp_read(r, wide);\n    }\n  }\n  return c;\n}\n// Its steps there, what running it costs (shade.wgsl pays for them): as\n// many steps of shader code as `changing_cost` says.\nfn changing_paint_steps(k: u32, p: vec3f) -> u32 {\n  let at = f_paint_at(k, p);\n  if at == 0xffffffffu {\n    return 0u;\n  }\n  return min(geo_word(at), 0xfffffffu / F_COST) * F_COST;\n}\n// What an instruction costs, in steps of shader code (TURNS\n// `changing_cost`, interp.rs `COST`): a native group's formula (one\n// `changing_mine` leaves to them, interp.rs `wgsl_mine`) its own step.\nfn changing_step_cost(k: u32) -> u32 {\n  return select(1u, F_COST, changing_mine(k));\n}\n";
// ../viewport/src/prelude.wgsl?raw
var prelude_default = "// What every formula made shader code needs once (compiled.rs PRELUDE).\n//\n// The value of a formula (`NAME`, `NAME_slope`) is plain single precision:\n// what the sampling march, the hit's normal and paint use. What the proving\n// marches rely on (`NAME_range`: every value a formula takes over a box;\n// `NAME_drange`: that and its slope's range along a way; `NAME_err`, a\n// point's value and bound, is the range over the point's own small box) is\n// interval arithmetic: every number is a pair (lo, hi) the real value is\n// between, and every operation on them is one of the PRIMITIVES below,\n// whose ends are moved out, once, in `iv_round`, by what the GPU's\n// arithmetic may take from them under WGSL's rules (section \"Floating\n// Point Accuracy\"):\n// - + - * are correctly rounded, but either way: under one unit (2^-23 of\n//   the value). / is 2.5 units for a divisor in [2^-126, 2^126]; sqrt as\n//   1 / inverseSqrt, taken as 8; exp and exp2 3 + 2|x| units; log and log2\n//   3 units, or 2^-21 within [0.5, 2].\n// - Subnormal numbers may be flushed to zero, in an operand or a result:\n//   every end is moved out by IV_TINY beside its units, more than a flush\n//   of a result takes; an end that is itself subnormal is first moved out\n//   to IV_TINY (`iv_norm`), so a flush of an operand only ever moves an end\n//   outward.\n// - A compiler may reassociate (WGSL 15.7.5): each primitive's result is\n//   passed through `fz` (an exclusive or with a word that is 0 at run time\n//   but that no compiler can know is: `fence_word`), so each operation\n//   runs on the operands written.\n// - It may assume no overflow, infinity or NaN, and once an intermediate\n//   overflows or is infinite or NaN the value is indeterminate (WGSL 15.7):\n//   nothing can be caught after the fact, so the rule is a precondition,\n//   kept BEFORE each operation. Every number the bound arithmetic runs on\n//   is finite: an end is within IV_BIG or is the mark IV_INF = 1e19\n//   (unbounded that way, perhaps infinite), so sums stay under 2e19 and\n//   products under 1e38, a single's; every argument of a division, sqrt,\n//   exp and log is checked or clamped into its domain before the call.\n//   What comes in is finite by construction: a constant and a moment's\n//   number by the CPU (compiled.rs `interval_of`, `moment_word`: an\n//   infinite kernel value comes in as a finite mark of its sign), a grid's\n//   samples (grids.rs `Grid::unsound`: no bound reads a grid with one not\n//   finite), the slope bound (shapes.rs `lip_of`, by its bits), the held ray (the\n//   walk's singles). `iv_norm`'s comparisons\n//   normalise finite ends; they are not a NaN detector.\n// - An interval holds the KERNEL's value (ink-core graph.rs `un_f64`,\n//   `bin_f64`: an extended real; NaN never, for a provable formula,\n//   compiled.rs `Changing::unprovable`): an unbounded end holds the\n//   infinity that way too, and each operation's special points (ln 0 =\n//   -infinity, x / 0 = 0, pow(0, -n) = +infinity, atan2 of either zero on\n//   the negative axis = +pi, ...) are the kernel's\n//   (tests/kernel_semantics.rs `special_points_are_the_kernels`, its\n//   table in the README).\n// The COMPOSITES (sin, cos, tan, atan2, powers, emax, a grid's reading,\n// slope ranges, the marches' proofs) are written only as calls of the\n// primitives, a polynomial's remainder stated as one interval added; none\n// does float arithmetic of its own (tests/mechanism.rs\n// `bound_code_does_no_arithmetic_but_the_primitives_own` checks the\n// shader text).\n\n// The fence (above): every `_range`, `_drange` and march sets it first\n// (`iv_begin`).\nvar<private> fz0: u32 = 0u;\nfn fz(x: f32) -> f32 {\n  return bitcast<f32>(bitcast<u32>(x) ^ fz0);\n}\nfn fz2(x: vec2f) -> vec2f {\n  return bitcast<vec2f>(bitcast<vec2u>(x) ^ vec2u(fz0));\n}\nfn fz3(x: vec3f) -> vec3f {\n  return bitcast<vec3f>(bitcast<vec3u>(x) ^ vec3u(fz0));\n}\nfn iv_begin() {\n  fz0 = fence_word();\n}\n\n// A unit in the last place, relative (2^-23).\nconst IV_U: f32 = 1.1920929e-7;\n// More than any flush to zero takes (2^-126 = 1.2e-38), many times over.\nconst IV_TINY: f32 = 1e-36;\n// Ends past this are unbounded; an unbounded end is IV_INF (its sums with\n// any end stay past IV_BIG, its products finite: 1e38).\nconst IV_BIG: f32 = 1e18;\nconst IV_INF: f32 = 1e19;\nconst IV_NEG_INF: f32 = -1e19;\n// Arguments the GPU's functions are trusted on: sqrt's and log's above\n// IV_LEAST (2^-100: well normal), exp's and exp2's within these.\nconst IV_LEAST: f32 = 7.888609e-31;\nconst IV_SQRT_LEAST: f32 = 8.881784e-16;\n\n// ==== PRIMITIVES ====\n// Each takes and gives normalised intervals (`iv_norm`); tests/mechanism.rs\n// `primitives_hold_every_value_on_this_gpu` holds each against double.\n\n// An interval as every primitive leaves it: an end past IV_BIG, infinite\n// or NaN unbounded that way (a lower end past +IV_BIG lowered to IV_BIG,\n// an upper end past -IV_BIG raised to it: both still bounds); a subnormal\n// end moved out to IV_TINY (a GPU may flush it to 0, which could move it\n// in).\nfn iv_norm(o: vec2f) -> vec2f {\n  // (The subnormal ends found from their bits, before any operation that\n  // might flush them.)\n  let b = bitcast<vec2u>(o);\n  let sub = ((b & vec2u(0x7f800000u)) == vec2u(0u)) & ((b & vec2u(0x007fffffu)) != vec2u(0u));\n  let lo = select(min(o.x, IV_BIG), IV_NEG_INF, !(o.x >= -IV_BIG));\n  let hi = select(max(o.y, -IV_BIG), IV_INF, !(o.y <= IV_BIG));\n  return vec2f(select(lo, -IV_TINY, sub.x), select(hi, IV_TINY, sub.y));\n}\n// The one place rounding is accounted: `r`'s ends, each worked out by one\n// operation of the GPU on its operands, each within `n` units in the last\n// place of its real value s (and `ab` more, absolute) beside a flush.\n// Moved out by that many units of the end c as computed (a unit of s is at\n// most one of c where n <= 1: c is s rounded; else at most two), plus ab\n// and IV_TINY (a flush: what only a tiny c can have lost), then one single\n// further out (`iv_next_out`: what rounding that subtraction itself may\n// have taken), normalised. The unit of c is its exponent's power of two\n// times 2^-23, read from its bits: d is exact but for the IV_TINY and ab\n// added.\nfn iv_round(r: vec2f, n: vec2f, ab: f32) -> vec2f {\n  let c = fz2(r);\n  let p2 = bitcast<vec2f>(bitcast<vec2u>(c) & vec2u(0x7f800000u));\n  let m = select(2.0 * n, n, n <= vec2f(1.0));\n  let d = p2 * (m * IV_U) + vec2f(ab + IV_TINY);\n  let o = fz2(vec2f(c.x - d.x, c.y + d.y));\n  return iv_norm(iv_next_out(o));\n}\n// The single below o.x and the one above o.y (a 0 end: IV_TINY out).\nfn iv_next_out(o: vec2f) -> vec2f {\n  let b = bitcast<vec2u>(o);\n  let lo = select(select(-IV_TINY, bitcast<f32>(b.x + 1u), o.x < 0.0), bitcast<f32>(b.x - 1u), o.x > 0.0);\n  let hi = select(select(IV_TINY, bitcast<f32>(b.y + 1u), o.y > 0.0), bitcast<f32>(b.y - 1u), o.y < 0.0);\n  return vec2f(lo, hi);\n}\nfn iv_all() -> vec2f {\n  return vec2f(IV_NEG_INF, IV_INF);\n}\nfn iv_known(a: vec2f) -> bool {\n  return a.x >= -IV_BIG && a.y <= IV_BIG;\n}\nfn iv_zero(a: vec2f) -> bool {\n  return a.x == 0.0 && a.y == 0.0;\n}\n// A single that is the value exactly (a sample, a box's end, a whole number).\nfn iv_exact(x: f32) -> vec2f {\n  return iv_norm(vec2f(x));\n}\n// A box's own ends, as given (each coordinate's least and most).\nfn iv_coord(lo: f32, hi: f32) -> vec2f {\n  return iv_norm(vec2f(lo, hi));\n}\n// A single within `n` units of the value (a moment's number, rounded from\n// double: half a unit, and a flush).\nfn iv_single(x: f32, n: f32) -> vec2f {\n  if !(abs(x) <= IV_BIG) {\n    return iv_all();\n  }\n  return iv_round(vec2f(x), vec2f(n), 0.0);\n}\nfn iv_neg(a: vec2f) -> vec2f {\n  return vec2f(-a.y, -a.x);\n}\nfn iv_abs(a: vec2f) -> vec2f {\n  return vec2f(max(max(a.x, -a.y), 0.0), max(-a.x, a.y));\n}\nfn iv_min(a: vec2f, b: vec2f) -> vec2f {\n  return min(a, b);\n}\nfn iv_max(a: vec2f, b: vec2f) -> vec2f {\n  return max(a, b);\n}\n// Either of a and b.\nfn iv_hull(a: vec2f, b: vec2f) -> vec2f {\n  return vec2f(min(a.x, b.x), max(a.y, b.y));\n}\n// a, where the value is known to be within k too (sin within [-1, 1]).\nfn iv_meet(a: vec2f, k: vec2f) -> vec2f {\n  let r = vec2f(max(a.x, k.x), min(a.y, k.y));\n  return select(r, k, r.x > r.y);\n}\nfn iv_floor(a: vec2f) -> vec2f {\n  return floor(a);\n}\n// The kernel's select: b where a < 0, else c.\nfn iv_select(a: vec2f, b: vec2f, c: vec2f) -> vec2f {\n  return select(select(iv_hull(b, c), c, a.x >= 0.0), b, a.y < 0.0);\n}\nfn iv_fix(r: vec2f, lo_inf: bool, hi_inf: bool) -> vec2f {\n  return vec2f(select(r.x, IV_NEG_INF, lo_inf), select(r.y, IV_INF, hi_inf));\n}\n// (An exact 0 added or multiplied by changes nothing or makes 0 exactly:\n// no widening, so a chain of them stays exact.)\n// (An unbounded end plus any end is past IV_BIG: unbounded.)\nfn iv_add(a: vec2f, b: vec2f) -> vec2f {\n  let r = iv_round(a + b, vec2f(1.0), 0.0);\n  return select(select(r, a, iv_zero(b)), b, iv_zero(a));\n}\nfn iv_sub(a: vec2f, b: vec2f) -> vec2f {\n  return iv_add(a, iv_neg(b));\n}\nfn iv_mul(a: vec2f, b: vec2f) -> vec2f {\n  let p = vec4f(a.x * b.x, a.x * b.y, a.y * b.x, a.y * b.y);\n  let r = iv_round(vec2f(min(min(p.x, p.y), min(p.z, p.w)), max(max(p.x, p.y), max(p.z, p.w))), vec2f(1.0), 0.0);\n  return select(select(iv_all(), r, iv_known(a) && iv_known(b)), vec2f(0.0), iv_zero(a) || iv_zero(b));\n}\n// The kernel's a / b (graph.rs `div_f64`): 0 where b is 0, either zero. A\n// divisor exactly 0: 0; a dividend exactly 0: 0 (0 / x, and the kernel's\n// 0 / 0); one whose\n// range holds 0, or comes within 2^-100 of it, or a quotient past IV_BIG:\n// unbounded.\nfn iv_div(a: vec2f, b: vec2f) -> vec2f {\n  if iv_zero(a) || iv_zero(b) {\n    return vec2f(0.0);\n  }\n  if !iv_known(a) || !iv_known(b) || !(b.x > 0.0 || b.y < 0.0) {\n    return iv_all();\n  }\n  let least = select(-b.y, b.x, b.x > 0.0);\n  let most = max(abs(a.x), abs(a.y));\n  if !(least >= IV_LEAST) || !(most <= IV_BIG * least) {\n    return iv_all();\n  }\n  let p = vec4f(a.x / b.x, a.x / b.y, a.y / b.x, a.y / b.y);\n  return iv_round(vec2f(min(min(p.x, p.y), min(p.z, p.w)), max(max(p.x, p.y), max(p.z, p.w))), vec2f(2.5), 0.0);\n}\nfn iv_sq(a: vec2f) -> vec2f {\n  let m = iv_abs(a);\n  let r = iv_round(m * m, vec2f(1.0), 0.0);\n  return vec2f(max(r.x, 0.0), r.y);\n}\n// sqrt(max(a, 0)), the kernel's (+infinity's root unbounded, -infinity's\n// 0): an end under IV_LEAST taken as 0 (below)\n// or IV_LEAST (above), whose roots are exact bounds.\nfn iv_sqrt(a: vec2f) -> vec2f {\n  if a.y <= 0.0 {\n    return vec2f(0.0);\n  }\n  let l = select(sqrt(clamp(a.x, IV_LEAST, IV_BIG)), 0.0, a.x <= IV_LEAST);\n  let h = select(sqrt(clamp(a.y, IV_LEAST, IV_BIG)), IV_SQRT_LEAST, a.y <= IV_LEAST);\n  let r = iv_round(vec2f(l, h), vec2f(8.0), 0.0);\n  return iv_fix(vec2f(max(r.x, 0.0), r.y), false, a.y > IV_BIG);\n}\n// exp: rising; an argument below -87 gives at least 0, above 41 unbounded.\nfn iv_exp(a: vec2f) -> vec2f {\n  let x = clamp(a, vec2f(-87.0), vec2f(41.0));\n  let r = iv_round(exp(x), vec2f(3.0) + 2.0 * abs(x), 0.0);\n  return iv_fix(vec2f(select(max(r.x, 0.0), 0.0, a.x < -87.0), r.y), false, a.y > 41.0);\n}\nfn iv_exp2(a: vec2f) -> vec2f {\n  let x = clamp(a, vec2f(-125.0), vec2f(59.0));\n  let r = iv_round(exp2(x), vec2f(3.0) + 2.0 * abs(x), 0.0);\n  return iv_fix(vec2f(select(max(r.x, 0.0), 0.0, a.x < -125.0), r.y), false, a.y > 59.0);\n}\n// The kernel's ln (graph.rs `ln_f64`): ln a where a > 0, -infinity where\n// a is 0 (either zero), 0 where a < 0. A wholly negative a: exactly 0.\n// Else an argument that may be under IV_LEAST (0 among it) leaves the low\n// end unbounded; the high end is ln of max(a.y, IV_LEAST) (rising), and 0\n// where a may be negative. (It was 0 at a = 0, the old viewer's own rule:\n// round eight, finding 2.)\nfn iv_log(a: vec2f) -> vec2f {\n  if a.y < 0.0 {\n    return vec2f(0.0);\n  }\n  let x = clamp(a, vec2f(IV_LEAST), vec2f(IV_BIG));\n  let r = iv_round(log(x), vec2f(3.0), 4.8e-7);\n  let lo = select(r.x, IV_NEG_INF, a.x < IV_LEAST);\n  let hi = select(r.y, max(r.y, 0.0), a.x < 0.0);\n  return iv_fix(vec2f(lo, hi), false, a.y > IV_BIG);\n}\n// log2 where a > 0 (pow's; the caller has a above IV_LEAST).\nfn iv_log2(a: vec2f) -> vec2f {\n  if !(a.x >= IV_LEAST) {\n    return iv_all();\n  }\n  let x = clamp(a, vec2f(IV_LEAST), vec2f(IV_BIG));\n  let r = iv_round(log2(x), vec2f(3.0), 4.8e-7);\n  return iv_fix(r, false, a.y > IV_BIG);\n}\n\n// A point's value and bound from the range over its box (`NAME_err`): a\n// value near its middle and how far either end is from it, rounded up\n// (unknown: IV_BIG).\nfn iv_midrad(r: vec2f) -> vec2f {\n  if !iv_known(r) {\n    return vec2f(0.0, IV_BIG);\n  }\n  let m = fz(0.5 * r.x + 0.5 * r.y);\n  let s = fz2(vec2f(r.y - m, m - r.x));\n  let t = fz2(s + abs(s) * (3.0 * IV_U) + vec2f(IV_TINY));\n  return vec2f(m, max(max(t.x, t.y), 0.0));\n}\n// The box p - pe .. p + pe (pe >= 0), each end rounded out: per axis.\nfn iv_box(p: vec3f, pe: vec3f) -> array<vec2f, 3> {\n  let lo = fz3(p - pe);\n  let hi = fz3(p + pe);\n  let l = fz3(lo - fz3(abs(lo) * (3.0 * IV_U) + vec3f(IV_TINY)));\n  let h = fz3(hi + fz3(abs(hi) * (3.0 * IV_U) + vec3f(IV_TINY)));\n  return array<vec2f, 3>(iv_norm(vec2f(l.x, h.x)), iv_norm(vec2f(l.y, h.y)), iv_norm(vec2f(l.z, h.z)));\n}\n\n// ==== COMPOSITES ====\n// Only calls of the primitives, comparisons of ends (which way to go) and\n// constant intervals (a remainder stated as one).\n\n// Plain values (no bound), for the sampling march, normals and paint:\n// not bound code.\nfn c_power(a: f32, b: f32) -> f32 {\n  var v = 0.0;\n  if a > 0.0 {\n    v = pow(a, b);\n  } else if a == 0.0 {\n    v = select(0.0, 1.0, b == 0.0);\n  } else if floor(b) == b {\n    v = pow(-a, b) * select(1.0, -1.0, fract(abs(b) * 0.5) == 0.5);\n  }\n  return select(0.0, v, abs(v) < 3.0e38);\n}\nfn emax(a: f32, b: f32) -> f32 {\n  let m = max(a, b);\n  let pa = max(a, 0.0);\n  let pb = max(b, 0.0);\n  return select(m, sqrt(pa * pa + pb * pb), m > 0.0);\n}\n// (atan2's slope, a function so that no constant operand's square is left\n// for the compiler to fold past a single: round eight, finding 4.)\nfn atan2_slope(a: f32, b: f32, da: vec3f, db: vec3f) -> vec3f {\n  let r = a * a + b * b;\n  return select(vec3f(0.0), (b * da - a * db) / r, r > 0.0);\n}\nfn emax_slope(a: f32, b: f32, da: vec3f, db: vec3f, v: f32) -> vec3f {\n  let m = max(a, b);\n  let pa = max(a, 0.0);\n  let pb = max(b, 0.0);\n  return select(select(db, da, a > b), (pa * da + pb * db) / max(v, 1e-30), m > 0.0);\n}\n\n// A moment's number: the kernel's value rounded from double to a single by\n// the CPU (half a unit); one past IV_BIG, infinite among them, comes as the\n// largest single of its sign (compiled.rs `moment_word`, finite): at least\n// IV_BIG that way, perhaps infinite.\nfn iv_moment(m: f32) -> vec2f {\n  if m > IV_BIG {\n    return vec2f(IV_BIG, IV_INF);\n  }\n  if m < -IV_BIG {\n    return vec2f(IV_NEG_INF, -IV_BIG);\n  }\n  return iv_single(m, 0.5);\n}\n\n// sin and cos over a (the sin's range, then the cos's): at a single m near\n// a's middle (`iv_sincos_at`), then about it: sin x = sin m + cos m D -\n// sin(xi) D^2 / 2 and cos x = cos m - sin m D - cos(xi) D^2 / 2 for D = x -\n// m, the last term stated as [-1/2, 1/2] D^2 (a box's range stays as narrow\n// as its slope makes it; Horner's rule on a wide interval is not). Within\n// [-1, 1]. |a| past 1e5: [-1, 1].\nfn iv_sincos(a: vec2f) -> vec4f {\n  let unit = vec4f(-1.0, 1.0, -1.0, 1.0);\n  if !(a.x >= -1e5) || !(a.y <= 1e5) {\n    return unit;\n  }\n  let m = iv_midrad(a).x;\n  let sc = iv_sincos_at(m);\n  let d = iv_sub(a, iv_exact(m));\n  let rest = iv_mul(vec2f(-0.5, 0.5), iv_sq(d));\n  let s = iv_add(iv_add(sc.xy, iv_mul(sc.zw, d)), rest);\n  let c = iv_add(iv_sub(sc.zw, iv_mul(sc.xy, d)), rest);\n  return vec4f(iv_meet(s, unit.xy), iv_meet(c, unit.zw));\n}\n// sin and cos of a single x (taken exactly), as intervals. x = k pi/2 + r\n// for a whole k (any k is right): r = x - k C1 - k C2 - k C3 (k C1, k C2\n// exact for |k| < 2^16), less k times pi/2's rest (C1 + C2 + C3 is pi/2 to\n// 5.2e-14: the interval S_REST). Then sin r and cos r by their Taylor\n// polynomials to r^13 and r^14 for |r| <= 1.6, coefficients as intervals\n// holding 1/n!, remainders under 1.6^15/15! = 8.9e-10 and 1.6^16/16! =\n// 8.9e-11 (S_TAIL, C_TAIL); the quadrant k mod 4 then says which is which,\n// and the sign.\nconst S_C1: f32 = 1.5703125;\nconst S_C2: f32 = 4.8255920410156250e-4;\nconst S_C3: f32 = 1.2675908e-6;\nconst S_REST: vec2f = vec2f(-6e-14, 6e-14);\nconst S_TAIL: vec2f = vec2f(-9e-10, 9e-10);\nconst C_TAIL: vec2f = vec2f(-9e-11, 9e-11);\nconst S_TWO_PI: vec2f = vec2f(0.6366197466850281, 0.6366198062896729);\n// (The coefficients of sin r / r and cos r in r^2, highest first: intervals\n// holding 1/n! with its sign; sin's has one 0 first, to run with cos's.)\nvar<private> S_SIN: array<vec2f, 8> = array<vec2f, 8>(\n  vec2f(0.0),\n  vec2f(1.6059042984295502e-10, 1.6059044372074283e-10),\n  vec2f(-2.5052109720036242e-08, -2.5052107943679403e-08),\n  vec2f(2.7557318844628753e-06, 2.7557321118365508e-06),\n  vec2f(-0.00019841270113829523, -0.00019841268658638),\n  vec2f(0.00833333283662796, 0.008333333767950535),\n  vec2f(-0.1666666716337204, -0.1666666567325592),\n  vec2f(1.0),\n);\nvar<private> S_COS: array<vec2f, 8> = array<vec2f, 8>(\n  vec2f(-1.1470746227870698e-11, -1.147074536050896e-11),\n  vec2f(2.0876755879584152e-09, 2.08767581000302e-09),\n  vec2f(-2.755731998149713e-07, -2.7557317139326187e-07),\n  vec2f(2.48015858232975e-05, 2.4801587642286904e-05),\n  vec2f(-0.0013888889225199819, -0.00138888880610466),\n  vec2f(0.0416666641831398, 0.0416666679084301),\n  vec2f(-0.5),\n  vec2f(1.0),\n);\nfn iv_sincos_at(x: f32) -> vec4f {\n  let unit = vec4f(-1.0, 1.0, -1.0, 1.0);\n  let a = iv_exact(x);\n  // (k: x times 2/pi, plus a half, its floor: a choice, not a bound.)\n  let kk = iv_floor(iv_add(iv_mul(a, S_TWO_PI), vec2f(0.5)));\n  let k = iv_exact(kk.x);\n  var r = iv_sub(a, iv_mul(k, vec2f(S_C1)));\n  r = iv_sub(r, iv_mul(k, vec2f(S_C2)));\n  r = iv_sub(r, iv_mul(k, vec2f(S_C3)));\n  r = iv_sub(r, iv_mul(iv_abs(k), S_REST));\n  if !(r.x >= -1.6) || !(r.y <= 1.6) {\n    return unit;\n  }\n  // (Horner's rule for both, highest power first, as a loop the compiler\n  // cannot unroll: its count is the fence's 0 plus 8.)\n  let q = iv_sq(r);\n  var ps = vec2f(0.0);\n  var pc = vec2f(0.0);\n  for (var j = 0u; j < 8u + fz0; j++) {\n    ps = iv_add(iv_mul(ps, q), S_SIN[j]);\n    pc = iv_add(iv_mul(pc, q), S_COS[j]);\n  }\n  let s = iv_add(iv_mul(ps, r), S_TAIL);\n  let c = iv_add(pc, C_TAIL);\n  // (The quadrant: k mod 4, from k's whole value.)\n  let quad = i32(kk.x) & 3;\n  var sc = vec4f(s, c);\n  if quad == 1 {\n    sc = vec4f(c, iv_neg(s));\n  } else if quad == 2 {\n    sc = vec4f(iv_neg(s), iv_neg(c));\n  } else if quad == 3 {\n    sc = vec4f(iv_neg(c), s);\n  }\n  return vec4f(iv_meet(sc.xy, unit.xy), iv_meet(sc.zw, unit.zw));\n}\n// tan: sin over cos (a cos that may be 0, near a pole: unbounded).\nfn iv_tan(a: vec2f) -> vec2f {\n  let sc = iv_sincos(a);\n  return iv_div(sc.xy, sc.zw);\n}\n// atan of a single z (taken exactly): its size m; past 1, pi/2 - atan(1/m)\n// (1/m an interval); then past tan(pi/8) = 0.41421356, pi/4 +\n// atan((w - 1) / (w + 1)); atan v for |v| <= 0.4143 by its series to v^17,\n// coefficients as intervals holding 1/n, remainder under 0.4143^19/19 =\n// 2.9e-9 (A_TAIL); its sign z's. Each case chosen by a select of\n// intervals, so the series is worked out once.\nconst A_TAIL: vec2f = vec2f(-3e-9, 3e-9);\nconst A_PI4: vec2f = vec2f(0.7853981256484985, 0.7853981852531433);\nconst A_PI2: vec2f = vec2f(1.570796251296997, 1.5707963705062866);\nconst A_PI: vec2f = vec2f(3.141592502593994, 3.1415927410125732);\nvar<private> A_SER: array<vec2f, 9> = array<vec2f, 9>(\n  vec2f(0.05882352590560913, 0.05882352963089943),\n  vec2f(-0.06666667014360428, -0.06666666269302368),\n  vec2f(0.07692307233810425, 0.07692307978868484),\n  vec2f(-0.09090909361839294, -0.09090908616781235),\n  vec2f(0.1111111044883728, 0.1111111119389534),\n  vec2f(-0.1428571492433548, -0.1428571343421936),\n  vec2f(0.19999998807907104, 0.20000000298023224),\n  vec2f(-0.3333333432674408, -0.3333333134651184),\n  vec2f(1.0),\n);\nfn iv_atan_at(z: f32) -> vec2f {\n  if !(z <= IV_BIG) {\n    return A_PI2;\n  }\n  if !(z >= -IV_BIG) {\n    return iv_neg(A_PI2);\n  }\n  let m = iv_abs(iv_exact(z));\n  let big = m.x > 1.0;\n  let w = select(m, iv_div(vec2f(1.0), m), big);\n  let red = w.x > 0.41421356;\n  let v = select(w, iv_div(iv_sub(w, vec2f(1.0)), iv_add(w, vec2f(1.0))), red);\n  if !(v.x >= -0.4143) || !(v.y <= 0.4143) {\n    return iv_hull(iv_neg(A_PI2), A_PI2);\n  }\n  let q = iv_sq(v);\n  var p = vec2f(0.0);\n  for (var j = 0u; j < 9u + fz0; j++) {\n    p = iv_add(iv_mul(p, q), A_SER[j]);\n  }\n  var t = iv_add(iv_mul(p, v), A_TAIL);\n  t = select(t, iv_add(A_PI4, t), red);\n  t = select(t, iv_sub(A_PI2, t), big);\n  return select(t, iv_neg(t), z < 0.0);\n}\n// atan over an interval z: rising, so its low end's low end and its high\n// end's high end (one end at a time, in a loop the compiler keeps).\nfn iv_atan(z: vec2f) -> vec2f {\n  var r = vec2f(IV_INF, IV_NEG_INF);\n  for (var e = 0u; e < 2u + fz0; e++) {\n    let end = select(z.xx, z.yy, e == 1u);\n    r = iv_hull(r, iv_atan_at(end.x));\n  }\n  return r;\n}\n// The kernel's atan2(a, b) over a box: where b > 0 throughout, atan(a/b);\n// where a > 0 throughout, pi/2 - atan(b/a); where a < 0 throughout,\n// -pi/2 - atan(b/a); else (the box may hold the origin, or the cut along\n// negative b where the value jumps by 2 pi) all it can be, [-pi, pi]. A\n// quotient past IV_BIG is unbounded, and atan's unbounded ends are +-pi/2.\nfn iv_atan2(a: vec2f, b: vec2f) -> vec2f {\n  let all = iv_hull(iv_neg(A_PI), A_PI);\n  let right = b.x > 0.0;\n  if !right && !(a.x > 0.0) && !(a.y < 0.0) {\n    return all;\n  }\n  let t = iv_atan(iv_div(select(b, a, right), select(a, b, right)));\n  let off = select(select(iv_neg(A_PI2), A_PI2, a.x > 0.0), vec2f(0.0), right);\n  return iv_meet(iv_add(off, select(iv_neg(t), t, right)), all);\n}\n// The kernel's power (graph.rs `pow_f64`) a^n for a whole n, |n| < 64, by\n// squaring: an even power of |a| (its ranges' products rising), an odd one\n// a times that; a negative one 1 over it, where that may be 0 (0 among\n// it) unbounded: the kernel's pow(0, -n) is +infinity, not division's 0.\n// (Past double's reach the kernel's value is the infinity, which an\n// unbounded end holds; the old rule took 0 in there: round eight.)\nfn iv_powi(a: vec2f, n: i32) -> vec2f {\n  if n == 0 {\n    return vec2f(1.0);\n  }\n  let m = u32(abs(n));\n  let e = iv_powe(iv_abs(a), m & ~1u);\n  var r = select(e, iv_mul(a, e), (m & 1u) == 1u);\n  if n < 0 {\n    if !(r.x > 0.0 || r.y < 0.0) {\n      return iv_all();\n    }\n    r = iv_div(vec2f(1.0), r);\n  }\n  return r;\n}\n// x^m for x >= 0 (an interval of them), m even or 0, by squaring.\nfn iv_powe(x: vec2f, m: u32) -> vec2f {\n  var r = vec2f(1.0);\n  var b = x;\n  var k = m;\n  loop {\n    if k == 0u {\n      break;\n    }\n    if (k & 1u) != 0u {\n      r = iv_mul(r, b);\n    }\n    k = k >> 1u;\n    if k != 0u {\n      b = iv_sq(b);\n    }\n  }\n  return r;\n}\n// The kernel's pow(a, b), nothing known of b: where a is surely above\n// IV_LEAST, exp2(b log2 a) (an unbounded b: [0, unbounded], which holds\n// the kernel's 0, 1 and +infinity); else all it can be (0 for a negative\n// base to a power not whole, +infinity for 0 to a negative one).\nfn iv_pow(a: vec2f, b: vec2f) -> vec2f {\n  if !(a.x >= IV_LEAST) {\n    return iv_all();\n  }\n  return iv_exp2(iv_mul(b, iv_log2(a)));\n}\n// emax: where max(a, b) > 0, sqrt(max(a,0)^2 + max(b,0)^2), else max(a,\n// b); where the switch may be inside, either (the two meet at it).\nfn iv_emax(a: vec2f, b: vec2f) -> vec2f {\n  let m = iv_max(a, b);\n  let p = iv_sqrt(iv_add(iv_sq(iv_max(a, vec2f(0.0))), iv_sq(iv_max(b, vec2f(0.0)))));\n  return select(select(iv_hull(m, p), m, m.y <= 0.0), p, m.x > 0.0);\n}\n\n// ---- Slope ranges (`_drange`) ----\n// How far a stretch's value may jump beside what its slope's range says\n// (`_drange` sets it, its high end): its change over the stretch is the\n// slope's range times the stretch's length, give or take this. Unbounded:\n// unknown.\nvar<private> dr_jump: f32 = 0.0;\n// A floor's steps over r: none where r is one whole number's, else how many.\nfn dr_jfloor(r: vec2f) -> vec2f {\n  let f = iv_floor(r);\n  return iv_hull(vec2f(0.0), iv_sub(iv_exact(f.y), iv_exact(f.x)));\n}\n// The range of a step's slope along a direction over a box, by the chain\n// rule on the ranges of its operands and their slopes; all it can be\n// (`iv_all`) where the step may jump or its slope has no bound.\nfn dr_abs(r: vec2f, q: vec2f) -> vec2f {\n  return select(select(iv_hull(q, iv_neg(q)), iv_neg(q), r.y < 0.0), q, r.x > 0.0);\n}\nfn dr_sqrt(r: vec2f, q: vec2f) -> vec2f {\n  if r.y <= 0.0 || iv_zero(q) {\n    return vec2f(0.0);\n  }\n  if r.x > IV_LEAST {\n    return iv_mul(q, iv_div(vec2f(0.5), iv_sqrt(r)));\n  }\n  return iv_all();\n}\n// (ln is 0 for a negative argument and -infinity at 0: a stretch whose\n// argument may reach 0 jumps there, all it can be.)\nfn dr_log(r: vec2f, q: vec2f) -> vec2f {\n  if r.y < 0.0 || iv_zero(q) {\n    return vec2f(0.0);\n  }\n  if r.x > 0.0 {\n    return iv_div(q, r);\n  }\n  return iv_all();\n}\nfn dr_div(ra: vec2f, qa: vec2f, rb: vec2f, qb: vec2f) -> vec2f {\n  if iv_zero(rb) {\n    return vec2f(0.0);\n  }\n  return iv_div(iv_sub(iv_mul(qa, rb), iv_mul(ra, qb)), iv_sq(rb));\n}\n// min(a, b): a's slope where a is below b throughout, b's where above, else either.\nfn dr_min(ra: vec2f, qa: vec2f, rb: vec2f, qb: vec2f) -> vec2f {\n  return select(select(iv_hull(qa, qb), qb, rb.y < ra.x), qa, ra.y < rb.x);\n}\nfn dr_union(a: vec4f, b: vec4f) -> vec4f {\n  return vec4f(iv_min(a.xy, b.xy), dr_min(a.xy, a.zw, b.xy, b.zw));\n}\nfn dr_cut(a: vec4f, b: vec4f) -> vec4f {\n  return vec4f(iv_max(a.xy, b.xy), dr_min(iv_neg(a.xy), a.zw, iv_neg(b.xy), b.zw));\n}\n// atan2's slope, (b qa - a qb) / (a^2 + b^2), where the box leaves out the\n// cut along negative b and the origin (as iv_atan2).\nfn dr_atan2(ra: vec2f, qa: vec2f, rb: vec2f, qb: vec2f) -> vec2f {\n  if rb.x > 0.0 || ra.x > 0.0 || ra.y < 0.0 {\n    return iv_div(iv_sub(iv_mul(rb, qa), iv_mul(ra, qb)), iv_add(iv_sq(ra), iv_sq(rb)));\n  }\n  return iv_all();\n}\nfn dr_powi(ra: vec2f, qa: vec2f, n: i32) -> vec2f {\n  if n == 0 {\n    return vec2f(0.0);\n  }\n  return iv_mul(iv_mul(iv_exact(f32(n)), iv_powi(ra, n - 1)), qa);\n}\nfn dr_pow(ra: vec2f, qa: vec2f, rb: vec2f, qb: vec2f, r: vec2f) -> vec2f {\n  if ra.x > IV_LEAST {\n    return iv_mul(r, iv_add(iv_mul(rb, iv_div(qa, ra)), iv_mul(iv_log(ra), qb)));\n  }\n  return iv_all();\n}\n// emax's slope is a's times a weight in [0, 1] plus b's times another.\nfn dr_emax(qa: vec2f, qb: vec2f) -> vec2f {\n  return iv_add(iv_hull(qa, vec2f(0.0)), iv_hull(qb, vec2f(0.0)));\n}\n";
// ../viewport/src/grids.wgsl?raw
var grids_default = "// A sampled grid's reading (grids.rs): `grid_value` plain (the sampling\n// march's, normals'), `grid_range` an interval holding the kernel's\n// component over a box (the proving marches'), `grid_dq` its change along\n// a way. The bound code is made of PRELUDE's primitives only: the cell\n// coordinate (q - o) / h worked out on intervals (the descriptor holds the\n// singles either side of the kernel's origin and spacing), clamped into the\n// grid as the kernel clamps it, and per cell the box meets the lerps on\n// intervals of the samples (exact singles), divided by the spacing once per\n// differentiated axis. A flush or rounding anywhere is in the interval it\n// happened in, carried through the division: round seven of the review,\n// finding 1 (a difference of two samples flushed to 0, then divided by a\n// spacing of 1e-6, drew a surface 0.735 mm off, sure).\nfn grid_sample(at: u32, n: vec3u, i: vec3u) -> f32 {\n  return bitcast<f32>(geo_word(at + (i.z * n.y + i.y) * n.x + i.x));\n}\nfn grid_value(id: u32, mask: u32, q: vec3f) -> f32 {\n  let b = grids_at() + GRID_DESC * id;\n  let o = vec3f(bitcast<f32>(geo_word(b)), bitcast<f32>(geo_word(b + 1u)), bitcast<f32>(geo_word(b + 2u)));\n  // The lower endpoint doubles as the sentinel for unreadable bounds.\n  let h = bitcast<f32>(geo_word(b + 11u));\n  let n = vec3u(geo_word(b + 4u), geo_word(b + 5u), geo_word(b + 6u));\n  let at = geo_word(b + 7u);\n  let u = clamp((q - o) / h, vec3f(0.0), vec3f(n - 1u));\n  let i = min(vec3u(floor(u)), max(n, vec3u(2u)) - 2u);\n  let t = u - vec3f(i);\n  let j = min(i + 1u, n - 1u);\n  let d = vec3<bool>((mask & 1u) != 0u, (mask & 2u) != 0u, (mask & 4u) != 0u);\n  let x00 = grid_lerp(grid_sample(at, n, i), grid_sample(at, n, vec3u(j.x, i.y, i.z)), t.x, d.x);\n  let x10 = grid_lerp(grid_sample(at, n, vec3u(i.x, j.y, i.z)), grid_sample(at, n, vec3u(j.x, j.y, i.z)), t.x, d.x);\n  let x01 = grid_lerp(grid_sample(at, n, vec3u(i.x, i.y, j.z)), grid_sample(at, n, vec3u(j.x, i.y, j.z)), t.x, d.x);\n  let x11 = grid_lerp(grid_sample(at, n, vec3u(i.x, j.y, j.z)), grid_sample(at, n, j), t.x, d.x);\n  var r = grid_lerp(grid_lerp(x00, x10, t.y, d.y), grid_lerp(x01, x11, t.y, d.y), t.z, d.z);\n  for (var k = 0u; k < countOneBits(mask); k++) {\n    r = r / h;\n  }\n  return r;\n}\n// a + (b - a) t, or b - a along a differentiated axis (plain).\nfn grid_lerp(a: f32, b: f32, t: f32, diff: bool) -> f32 {\n  let d = b - a;\n  return select(a + d * t, d, diff);\n}\n\n// ---- Bound code (PRELUDE's primitives only) ----\n// The grid's origin along each axis and spacing as intervals holding the\n// kernel's doubles (grids.rs `words`); a spacing whose low end is 0 marks\n// a grid whose samples are not all finite singles within IV_BIG: unknown.\nfn grid_o(b: u32, k: u32) -> vec2f {\n  return iv_coord(bitcast<f32>(geo_word(b + k)), bitcast<f32>(geo_word(b + 8u + k)));\n}\nfn grid_h(b: u32) -> vec2f {\n  return iv_coord(bitcast<f32>(geo_word(b + 3u)), bitcast<f32>(geo_word(b + 11u)));\n}\n// A grid index as a single, exactly: every index of a grid the bounds read\n// is at most 2^24 (grids.rs MOST_POINTS: a grid with an axis longer is\n// unsound, its spacing word 0, and no bound reads it), and every whole\n// number to 2^24 is a single (round eight, finding 3: f32(16777217u)\n// rounded to 16777216).\nfn grid_index(i: u32) -> f32 {\n  return f32(i);\n}\n// The cell coordinate along an axis of a coordinate's interval a, clamped\n// into the grid's [0, n - 1] as the kernel clamps it.\nfn grid_u(a: vec2f, o: vec2f, h: vec2f, n: u32) -> vec2f {\n  let u = iv_div(iv_sub(a, o), h);\n  return iv_min(iv_max(u, vec2f(0.0)), iv_exact(grid_index(n - 1u)));\n}\n// The cells an axis's coordinate interval meets (the kernel's cell of u is\n// min(floor(u), n - 2)): first and last.\nfn grid_cells(u: vec2f, n: u32) -> vec2u {\n  let f = iv_floor(u);\n  let last = max(n, 2u) - 2u;\n  return vec2u(min(u32(f.x), last), min(u32(f.y), last));\n}\n// u's part in cell c, less c: t in [0, 1].\nfn grid_t(u: vec2f, c: u32) -> vec2f {\n  let cc = iv_exact(grid_index(c));\n  return iv_meet(iv_sub(iv_meet(u, iv_hull(cc, iv_add(cc, vec2f(1.0)))), cc), vec2f(0.0, 1.0));\n}\nfn grid_s(at: u32, n: vec3u, i: vec3u) -> vec2f {\n  return iv_exact(grid_sample(at, n, i));\n}\n// a + (b - a) t on intervals, or b - a along a differentiated axis.\nfn grid_ilerp(a: vec2f, b: vec2f, t: vec2f, diff: bool) -> vec2f {\n  let d = iv_sub(b, a);\n  return select(iv_add(a, iv_mul(d, t)), d, diff);\n}\n// Component `mask` over the box ax x ay x az (`_range`'s grid step): the\n// hull over the cells it meets (at most 64, else all it can be) of the\n// cell's interpolant over the box's part in it, divided by the spacing\n// once per differentiated axis.\nfn grid_range(id: u32, mask: u32, ax: vec2f, ay: vec2f, az: vec2f) -> vec2f {\n  let b = grids_at() + GRID_DESC * id;\n  let h = grid_h(b);\n  if !(h.x > 0.0) || !iv_known(ax) || !iv_known(ay) || !iv_known(az) {\n    return iv_all();\n  }\n  let n = vec3u(geo_word(b + 4u), geo_word(b + 5u), geo_word(b + 6u));\n  let at = geo_word(b + 7u);\n  let ux = grid_u(ax, grid_o(b, 0u), h, n.x);\n  let uy = grid_u(ay, grid_o(b, 1u), h, n.y);\n  let uz = grid_u(az, grid_o(b, 2u), h, n.z);\n  let cx = grid_cells(ux, n.x);\n  let cy = grid_cells(uy, n.y);\n  let cz = grid_cells(uz, n.z);\n  // (Each axis's count first: their product could wrap past 2^32.)\n  if cx.y - cx.x >= 64u || cy.y - cy.x >= 64u || cz.y - cz.x >= 64u || (cx.y - cx.x + 1u) * (cy.y - cy.x + 1u) * (cz.y - cz.x + 1u) > 64u {\n    return iv_all();\n  }\n  let d = vec3<bool>((mask & 1u) != 0u, (mask & 2u) != 0u, (mask & 4u) != 0u);\n  var r = vec2f(IV_INF, IV_NEG_INF);\n  for (var kz = cz.x; kz <= cz.y; kz++) {\n    for (var ky = cy.x; ky <= cy.y; ky++) {\n      for (var kx = cx.x; kx <= cx.y; kx++) {\n        let i = vec3u(kx, ky, kz);\n        let j = min(i + 1u, n - 1u);\n        let tx = grid_t(ux, kx);\n        let ty = grid_t(uy, ky);\n        let tz = grid_t(uz, kz);\n        let x00 = grid_ilerp(grid_s(at, n, i), grid_s(at, n, vec3u(j.x, i.y, i.z)), tx, d.x);\n        let x10 = grid_ilerp(grid_s(at, n, vec3u(i.x, j.y, i.z)), grid_s(at, n, vec3u(j.x, j.y, i.z)), tx, d.x);\n        let x01 = grid_ilerp(grid_s(at, n, vec3u(i.x, i.y, j.z)), grid_s(at, n, vec3u(j.x, i.y, j.z)), tx, d.x);\n        let x11 = grid_ilerp(grid_s(at, n, vec3u(i.x, j.y, j.z)), grid_s(at, n, j), tx, d.x);\n        let v = grid_ilerp(grid_ilerp(x00, x10, ty, d.y), grid_ilerp(x01, x11, ty, d.y), tz, d.z);\n        r = iv_hull(r, v);\n      }\n    }\n  }\n  for (var k = 0u; k < countOneBits(mask); k++) {\n    r = iv_div(r, h);\n  }\n  return r;\n}\n// The range of the change of component `mask` along a way whose\n// coordinates change by qx, qy, qz over the box ax x ay x az (`_drange`'s\n// chain rule): per axis it is not differentiated along, the range of its\n// derivative there (0 among it where the box leaves the grid along that\n// axis: the component reads the point clamped into the grid) times that\n// coordinate's change. All it can be where the component is differentiated\n// along an axis the box crosses a cell's face along (it jumps there).\nfn grid_dq(id: u32, mask: u32, ax: vec2f, ay: vec2f, az: vec2f, qx: vec2f, qy: vec2f, qz: vec2f) -> vec2f {\n  let b = grids_at() + GRID_DESC * id;\n  let h = grid_h(b);\n  if !(h.x > 0.0) || !iv_known(ax) || !iv_known(ay) || !iv_known(az) {\n    return iv_all();\n  }\n  let n = vec3u(geo_word(b + 4u), geo_word(b + 5u), geo_word(b + 6u));\n  let a3 = array<vec2f, 3>(ax, ay, az);\n  let qs = array<vec2f, 3>(qx, qy, qz);\n  var r = vec2f(0.0);\n  for (var k = 0u; k < 3u; k++) {\n    let nk = n[k];\n    let u = iv_div(iv_sub(a3[k], grid_o(b, k)), h);\n    let top = iv_exact(grid_index(nk - 1u));\n    let c = grid_cells(iv_min(iv_max(u, vec2f(0.0)), top), nk);\n    if (mask & (1u << k)) != 0u {\n      if c.x != c.y {\n        return iv_all();\n      }\n      continue;\n    }\n    let q = qs[k];\n    if iv_zero(q) {\n      continue;\n    }\n    var dk = grid_range(id, mask | (1u << k), ax, ay, az);\n    // (Outside the grid along k, or possibly: 0 there.)\n    if u.x < 0.0 || u.y > top.x {\n      dk = iv_hull(dk, vec2f(0.0));\n    }\n    r = iv_add(r, iv_mul(dk, q));\n  }\n  return r;\n}\n";
// ../viewport/src/cross_turns.wgsl?raw
var cross_turns_default = "// A box's record's steps, from its first word (shapes.rs `steps_code`).\nfn changing_rec_steps(w: u32) -> u32 {\n  let c = w >> 16u;\n  if c < 0x8000u {\n    return c;\n  }\n  return (0x800u | (c & 0x7ffu)) << (((c >> 11u) & 15u) + 4u);\n}\n// What `steps` of formula k cost, in steps of shader code (what a unit of\n// work is made of: shapes.rs STEPS_PER_UNIT): as many where the formula is\n// shader code, more where the interpreter runs it (interp.rs `COST`); to\n// 2^28, so eight points of it stay in 32 bits.\nfn changing_cost(steps: u32, k: u32) -> u32 {\n  let c = changing_step_cost(k);\n  return min(steps, 0xfffffffu / c) * c;\n}\nvar<private> cb_rec: u32;\nvar<private> cb_p: vec3f;\nvar<private> cb_md: vec3f;\nvar<private> cb_span: f32;\nvar<private> cb_entered: bool;\nvar<private> cb_far: f32;\nvar<private> cross_result: f32;\n// What the quick march proved of a stretch it left to the proving march:\n// [0, quick_done) (the formula pass starts the proving march there).\nvar<private> quick_done: f32 = 0.0;\n// Where a band of values within rounding of zero began (-1: none), along\n// the stretch: the quick and proving marches' `changing_cross`.\nvar<private> cross_band: f32 = -1.0;\n// The ray a march is given is the box's point and way as the GPU holds them\n// (shader.wgsl try_box `pm`, `md`; the formula pass's box record): `cross_p0`\n// and md. Every point the march asks is p0 + md (a + q), a where the march\n// starts along the box's ray (0 in the walk, a piece's start in the formula\n// pass: `cross_from`), q along its stretch: worked out on intervals\n// (PRELUDE's primitives), the box the point is in, coordinate by\n// coordinate (`cross_x`, `cross_y`, `cross_z`), which the formula's range\n// is taken over (round six of the review, finding 2: a point at z = 1e6\n// rounded onto the plane z = 999999.75 itself).\nvar<private> cross_p0: vec3f = vec3f(0.0);\nvar<private> cross_a: f32 = 0.0;\nvar<private> cross_x: vec2f;\nvar<private> cross_y: vec2f;\nvar<private> cross_z: vec2f;\nfn cross_at(md: vec3f, q: f32) {\n  let t = iv_add(iv_exact(cross_a), iv_exact(q));\n  cross_x = iv_add(iv_exact(cross_p0.x), iv_mul(iv_exact(md.x), t));\n  cross_y = iv_add(iv_exact(cross_p0.y), iv_mul(iv_exact(md.y), t));\n  cross_z = iv_add(iv_exact(cross_p0.z), iv_mul(iv_exact(md.z), t));\n}\n// The march from a along the box's ray from its point p0 (the march is\n// then given p0 as its p).\nfn cross_from(p0: vec3f, a: f32) {\n  cross_p0 = p0;\n  cross_a = a;\n}\n// The march's own proofs, on PRELUDE's primitives (a stretch it calls\n// empty is no longer than what its numbers prove: every quotient and end\n// rounded the safe way).\n// A box's slope bound from its word (`prg[4 rec + 3]`, the file's single):\n// one whose exponent bits are all ones (an infinity, NaN: none given) or\n// whose sign is set is 0, none, decided on its bits before any float\n// operation reads it (PRELUDE's rule: no infinity or NaN reaches the bound\n// arithmetic, WGSL 15.7).\nfn lip_of(w: u32) -> f32 {\n  return bitcast<f32>(select(w, 0u, (w & 0x7f800000u) == 0x7f800000u || (w & 0x80000000u) != 0u));\n}\n// The slope along md at most: lip |md|.\nfn pr_reach(lip: f32, md: vec3f) -> vec2f {\n  let m2 = iv_add(iv_add(iv_sq(iv_exact(md.x)), iv_sq(iv_exact(md.y))), iv_sq(iv_exact(md.z)));\n  return iv_mul(iv_exact(lip), iv_sqrt(m2));\n}\n// How far a value at least `lo` proves empty, the slope at most `reach`:\n// lo / reach, rounded down (0 or less: nothing).\nfn pr_step(lo: f32, reach: vec2f) -> f32 {\n  return iv_div(iv_exact(lo), reach).x;\n}\n// x + s, rounded down: where a stretch proved from x for s ends.\nfn pr_on(x: f32, s: f32) -> f32 {\n  return iv_add(iv_exact(x), iv_exact(s)).x;\n}\n// Whether what the values at xp and x (their ranges' low ends lop, lo)\n// prove from each end, over the slope bound, covers [xp, x].\nfn pr_cover(lop: f32, lo: f32, reach: vec2f, xp: f32, x: f32) -> bool {\n  let s = iv_add(iv_div(iv_exact(lop), reach), iv_div(iv_exact(lo), reach));\n  return s.x >= iv_sub(iv_exact(x), iv_exact(xp)).y;\n}\n// A value's low end less a jump, rounded down.\nfn pr_less(lo: f32, jump: f32) -> f32 {\n  return iv_sub(iv_exact(lo), iv_exact(jump)).x;\n}\n// Whether a value at least fe at x, falling at most -slope_lo a unit,\n// stays above 0 to x2.\nfn pr_holds(fe: f32, slope_lo: f32, x: f32, x2: f32) -> bool {\n  let len = iv_sub(iv_exact(x2), iv_exact(x));\n  return iv_add(iv_exact(fe), iv_mul(iv_min(iv_exact(slope_lo), vec2f(0.0)), len)).x > 0.0;\n}\n// How far a value at least fe proves on, the slope at least slope_lo < 0:\n// fe / -slope_lo, rounded down.\nfn pr_reach_at(fe: f32, slope_lo: f32) -> f32 {\n  return iv_div(iv_exact(fe), iv_neg(iv_exact(slope_lo))).x;\n}\n// Where a march found its crossing, along its stretch (`cross_hit`), and\n// that as a fraction of the stretch (its answer).\nvar<private> cross_hit: f32 = 0.0;\nvar<private> cross_started_in: bool = false;\nfn cross_found(at: f32, span: f32) -> f32 {\n  cross_hit = at;\n  return at / max(span, 1e-20);\n}\n// The depth of a sure hit (round seven of the review, finding 2): the box's\n// distance from the eye `tin` (a single, the walk's: the ray as held) plus\n// the crossing `c` along the box's ray (a single within one rounding of\n// its value: a piece's start plus the march's crossing in it). Its real\n// value's interval, as a value and how far the interval's ends are from it\n// (`iv_midrad`): the depth is sure only where that is at most\n// DEPTH_ROUNDING (the formula pass's settling says the pixel unsure\n// otherwise). With the march's own 0.008 (CHANGING_CONFIRM and its\n// halving, BAND_EXCUSE) and the choice between boxes by their sums as\n// singles (a unit of the depth, under 0.0005 mm there), a sure depth is\n// within 0.01 mm. A single's unit is 2^-23 of it; two roundings and their\n// bound's own: past about 4 m from the eye a depth is unsure.\nconst DEPTH_ROUNDING: f32 = 0.0015;\nfn depth_of(tin: f32, c: f32) -> vec2f {\n  iv_begin();\n  return iv_midrad(iv_add(iv_exact(tin), iv_single(c, 1.0)));\n}\n// (The same of a piece's start a and its crossing at: a + at, as the\n// formula pass adds them, then the depth.)\nfn depth_from(tin: f32, a: f32, at: f32) -> vec2f {\n  return depth_of(tin, a + at);\n}\nfn cross_begin(rec: u32, p: vec3f, md: vec3f, span: f32, entered: bool, far: f32) {\n  cross_from(p, 0.0);\n  cb_rec = rec;\n  cb_p = p;\n  cb_md = md;\n  cb_span = span;\n  cb_entered = entered;\n  cb_far = far;\n}\nfn cross_turn() -> bool {\n  cross_result = changing_cross(cb_rec, cb_p, cb_md, cb_span, cb_entered, cb_far);\n  return true;\n}\n";
// ../viewport/src/cross_sampling.wgsl?raw
var cross_sampling_default = "const CROSS_THIN: f32 = 1e-4;\nconst CROSS_GRAIN: f32 = 1.0 / 1048576.0;\nconst CROSS_OVER: f32 = 1.6;\nconst CROSS_PROBE: f32 = 0.008;\n// The bracket halves at least every other turn. Twenty halvings reach CROSS_GRAIN.\nconst CROSS_CLOSE_RUNS: u32 = 2u * 20u;\nfn changing_units(steps: u32, points: u32) -> u32 {\n  return (steps * points + 255u) / 256u;\n}\n// (One place runs the formula, whatever the march is doing: the GPU's\n// compiler copies a function into every place that calls it, and each\n// copy of every part's formula took code and registers from the whole walk.)\n// A ray that only asks whether anything is there (the lamp's) sets this:\n// a change of sign is its answer, with no closing in on it.\nvar<private> cross_any: bool = false;\n// The browser's moving picture's eye ray (formula_march.wgsl `march_piece`,\n// common.wgsl ROUND_FAST_CROSS) sets this: a crossing closed to 2 µm (still\n// far finer than a pixel), a bolder first jump, and at most 512 runs, so one\n// grazing ray never holds its wavefront. Unset (a resting picture's ray, a\n// pick's, the lamp's, the window's, shapes.rs's), it is as before.\nvar<private> cross_fast: bool = false;\n// A ghost's film (lit/sheets.wgsl `sheets_left`) sets this, a tenth of a pixel\n// where it is: no step is shorter, nor a crossing closed finer. 0: as before.\n// And its ray runs `cross_film_most` steps of formulas in all, then finds no more\n// (`cross_spent`: past it once it has).\nvar<private> cross_film: f32 = 0.0;\nvar<private> cross_film_most: u32 = 0u;\nvar<private> cross_spent: u32 = 0u;\nconst CROSS_SAMPLE: u32 = 0u;\nconst CROSS_OVER_TRY: u32 = 1u;\nconst CROSS_PROBE_TRY: u32 = 2u;\nconst CROSS_CLOSE: u32 = 3u;\nfn changing_cross(rec: u32, p: vec3f, md: vec3f, span: f32, entered: bool, far: f32) -> f32 {\n  changing_unsure = false;\n  cross_started_in = false;\n  let r = rec;\n  let k = geo_word(r + 1u) & 0x7fffffffu;\n  let pieces = geo_word(r + 2u);\n  let lip = bitcast<f32>(geo_word(r + 3u));\n  let steps = changing_rec_steps(geo_word(r));\n  let md_len = length(md);\n  let bounded = lip > 0.0 && lip < 3.0e38;\n  let reach = lip * md_len;\n  var sphere_ok = bounded && reach > 0.0 && reach < 3.0e38 && span > 0.0;\n  let stop = max(max(select(select(CROSS_THIN, 2e-3, cross_fast), 1e-3, cross_any), span * CROSS_GRAIN), cross_film);\n  let probe = max(CROSS_PROBE, stop);\n  let over_from = select(CROSS_OVER, 1.75, cross_fast);\n  let max_runs = select(2048u, 512u, cross_fast);\n  let limit = min(span, max(far, 0.0));\n  // Lamp rays (`cross_any`) never sample past `limit` (e.g. a slice plane);\n  // eye rays step to `span` and early-out via `limit` so concurrent `known`\n  // updates from sibling boxes never alter step sizes or root brackets.\n  let step_end = select(span, limit, cross_any);\n  // Uniform-grid parameters used only when `!sphere_ok` (unbounded or extreme Lipschitz).\n  let plain = span * md_len / CROSS_STEP;\n  let finer = select(clamp(CROSS_FINE_STEPS / max(f32(steps) * plain, 1.0), 1.0, CROSS_FINER), 1.0, bounded || cross_any);\n  let step = CROSS_STEP / finer;\n  // Near a wall, let eye rays take steps as short as the probe. A\n  // coarser minimum can skip a grazing edge even when the samples\n  // are closing in on it. Keep room for the endpoint and closing in.\n  let intervals = max(span * md_len / step, select(span / probe, 0.0, cross_any));\n  let points = clamp(u32(ceil(intervals)) + 1u, 4u, min(1024u, max_runs - CROSS_CLOSE_RUNS - 1u));\n  let min_step = max(span / f32(points - 1u), stop);\n  var mode = CROSS_SAMPLE;\n  var x = 0.0;      // where the formula is run next\n  var q = 0u;       // sample index (0 = first eval; >0 = uniform index when !sphere_ok)\n  var tp = 0.0;     // last proved point, and the formula value there\n  var fp = 0.0;\n  var over = over_from;\n  var ahead_after = 0.0;\n  var obs_reach = max(4.0 * md_len, 1e-6);\n  var lo = 0.0;     // a change of sign, closing in\n  var hi = 0.0;\n  var flo = 0.0;\n  var fhi = 0.0;\n  var fa = 0.0;     // their weights (Illinois), and which end moved last\n  var fb = 0.0;\n  var side = 0;\n  var halve = false;\n  // (Paid for eight points at a time; a point of more than 256 units, one\n  // at a time: eight of an interpreted wheel's 396,716 instructions are\n  // more than a pixel's rays may do, draw.rs TOP.)\n  let cost = changing_cost(steps, k);\n  let each = select(8u, 1u, cost > 65536u);\n  for (var runs = 0u; runs < max_runs; runs++) {\n    if runs % each == 0u && !changing_pay(changing_units(cost, each)) {\n      return -1.0;\n    }\n    if cross_film > 0.0 {\n      cross_spent += steps;\n      if cross_spent > cross_film_most {\n        return 2.0;\n      }\n    }\n    // (From the piece's start, `cross_a` along the box's ray from p: the\n    // formula pass cuts a box's stretch in pieces, `cross_from`.)\n    let f = changing_value(k, p + md * (cross_a + x), pieces);\n    // What it says, and where the formula is run next.\n    var advance = false;\n    if mode == CROSS_SAMPLE {\n      if q == 0u {\n        if (entered || cross_any) && f < 0.0 {\n          cross_started_in = true;\n          return cross_found(0.0, span);\n        }\n        tp = 0.0;\n        fp = f;\n        advance = true;\n      } else if (f < 0.0) != (fp < 0.0) {\n        if cross_any {\n          return cross_found(tp, span);\n        }\n        lo = tp; hi = x; flo = fp; fhi = f;\n        mode = CROSS_CLOSE;\n      } else {\n        if sphere_ok {\n          if abs(f) > abs(fp) * 1.05 {\n            over = over_from;\n          }\n        } else {\n          obs_reach = max(obs_reach, 2.0 * abs(f - fp) / max(x - tp, 1e-6));\n        }\n        tp = x;\n        fp = f;\n        advance = true;\n      }\n    } else if mode == CROSS_OVER_TRY {\n      // Over-relaxed Lipschitz jump: verified empty iff the two spheres cover [tp, x].\n      if (f < 0.0) == (fp < 0.0) && abs(fp) + abs(f) > reach * (x - tp) {\n        tp = x;\n        fp = f;\n        mode = CROSS_SAMPLE;\n        advance = true;\n      } else if (f < 0.0) != (fp < 0.0) && cross_any {\n        return cross_found(tp, span);\n      } else {\n        over = 1.0;\n        mode = CROSS_SAMPLE;\n        x = min(tp + max(0.98 * abs(fp) / reach, stop), step_end);\n      }\n    } else if mode == CROSS_PROBE_TRY {\n      // Short lookahead probe near a surface to break Lipschitz Zeno stepping.\n      if (f < 0.0) != (fp < 0.0) {\n        if cross_any {\n          return cross_found(tp, span);\n        }\n        lo = tp; hi = x; flo = fp; fhi = f;\n        mode = CROSS_CLOSE;\n      } else if abs(fp) + abs(f) > reach * (x - tp) {\n        tp = x;\n        fp = f;\n        mode = CROSS_SAMPLE;\n        advance = true;\n      } else {\n        // A loose box bound can spend every run near the entry, leaving\n        // a wall unseen. Use the same sampler as for an unbounded box\n        // from tp only if the observed slope would allow both the probe\n        // and the sampler's minimum step from either end. Keep the fine\n        // steps on a graze.\n        obs_reach = max(obs_reach, 2.0 * abs(f - fp) / (x - tp));\n        mode = CROSS_SAMPLE;\n        if min(abs(fp), abs(f)) > obs_reach * max(probe, min_step) {\n          sphere_ok = false;\n          advance = true;\n        } else {\n          ahead_after = x;\n          over = 1.0;\n          x = min(tp + max(0.98 * abs(fp) / reach, stop), step_end);\n        }\n      }\n    } else {\n      if f == 0.0 {\n        return cross_found(x, span);\n      }\n      let width = hi - lo;\n      if (f < 0.0) == (flo < 0.0) {\n        lo = x; flo = f; fa = f;\n        if side == -1 { fb *= 0.5; }\n        side = -1;\n      } else {\n        hi = x; fhi = f; fb = f;\n        if side == 1 { fa *= 0.5; }\n        side = 1;\n      }\n      halve = !halve && hi - lo > 0.5 * width;\n    }\n    if mode == CROSS_SAMPLE && advance {\n      if sphere_ok {\n        let r0 = abs(fp) / reach;\n        if tp >= limit || tp + r0 * 0.999 >= limit {\n          return 2.0;\n        }\n        q = 1u;\n        if r0 < probe && tp >= ahead_after && tp + probe <= step_end {\n          mode = CROSS_PROBE_TRY;\n          x = tp + probe;\n        } else if over > 1.0 && r0 >= 4.0 * stop {\n          mode = CROSS_OVER_TRY;\n          x = min(tp + over * r0, step_end);\n        } else {\n          x = min(tp + max(r0 * 0.98, stop), step_end);\n        }\n      } else {\n        if tp >= limit {\n          return 2.0;\n        }\n        if q == 0u {\n          // Take one fine step first so `obs_reach` measures the local slope before jumping.\n          q = 1u;\n          x = min(tp + min_step, step_end);\n        } else {\n          let cap_step = select(0.35, 0.5, cross_any) / max(md_len, 1e-6);\n          let jump = clamp(abs(fp) / obs_reach, min_step, max(cap_step, min_step));\n          x = min(tp + jump, step_end);\n        }\n      }\n    }\n    if mode == CROSS_CLOSE {\n      if lo >= far {\n        return 2.0;\n      }\n      if cross_any {\n        // The far sample may be exactly at the cut, with a crossing\n        // strictly before it. As in the proving march, keep the bracket's\n        // start for a ray that only asks whether it was stopped.\n        return cross_found(lo, span);\n      }\n      let width = hi - lo;\n      if width <= stop {\n        break;\n      }\n      if side == 0 {\n        fa = flo;\n        fb = fhi;\n      }\n      x = lo + 0.5 * width;\n      if !halve {\n        x = clamp(lo + width * abs(fa) / max(abs(fa) + abs(fb), 1e-30), lo + 0.01 * width, hi - 0.01 * width);\n      }\n    }\n  }\n  if mode != CROSS_CLOSE {\n    changing_unsure = true;\n    return 2.0;\n  }\n  return cross_found(lo + (hi - lo) * abs(flo) / max(abs(flo) + abs(fhi), 1e-30), span);\n}\n";
// ../viewport/src/lit/reproj_seed.wgsl?raw
var reproj_seed_default = "// A moving picture's pass before the eye's (and, in the web player, a big\n// model's first resting sample's): for each pixel, the body the picture before\n// showed where this pixel's ray now looks, for the eye to walk first (eye.wgsl\n// `walk_first`), and the blocker its lamp ray met (lamp.wgsl). Only a guess:\n// the eye's walk tests it and every body that could be nearer as it does any,\n// so a wrong one costs a little time and nothing else. Most are right (the same body nine pixels of\n// ten on a turning model), and a ray that has its hit before it walks the\n// tree stops in each body in front at that hit, not at the body's far side.\n//\n// Where the ray's surface is, to find it in the picture before: first at the\n// depth the picture before had at this screen position (else about how far the\n// model is), then refined at the surface the picture before had there, thrice.\n\nstruct Cam {\n  eye: vec4f,    // `before`: its eye from this picture's, w: fallback distance to model centre.\n  right: vec4f,\n  up: vec4f,\n  fwd: vec4f,    // `before`, w: the floor's height from this picture's eye (1e30: no floor).\n  scale: f32,\n  aspect: f32,\n  width: u32,\n  height: u32,\n}\nconst UNFINISHED: u32 = 4u;\nconst NONE: u32 = 0xffffffffu;\n\n@group(0) @binding(0) var<uniform> cam: Cam;\n@group(0) @binding(1) var<uniform> before: Cam;\n// What each pixel of the picture before saw (the eye's pass has yet to write this one's):\n// its G (common.wgsl, 32 bytes) as two 16-byte rows, gbuf[2i] = (t, nx, ny, nz) and\n// gbuf[2i + 1] = (inst, look, flags, sun). The second alone tells sky, floor and the\n// unfinished; only a body's pixel reads its depth from the first.\n@group(0) @binding(2) var<storage, read> gbuf: array<vec4u>;\n@group(0) @binding(3) var seeds: texture_storage_2d<r32uint, write>;\n\n//W: // Moving web frames with fewer than 65535 instances can reuse the display hit\n//W: // (shade.wgsl src_meta) instead of reading 32 bytes per pixel. Its high half is\n//W: // the blocker + 1, or 65535 to use the original hit (glass or unfinished).\n//W: @group(0) @binding(4) var<storage, read> image: array<u32>;\n//W: fn packed_hit(i: u32) -> u32 {\n//W:   if before.right.w > 0.0 {\n//W:     return image[u32(before.right.w) + 2u * i + 1u];\n//W:   }\n//W:   return NONE;\n//W: }\n\n// A pixel of the picture before: its instance, flags and lamp's answer (`gbuf[2i + 1]`).\nstruct Seen {\n  inst: i32,\n  flags: u32,\n  sun: u32,\n}\nfn seen_at(i: u32) -> Seen {\n//W:   let key = packed_hit(i);\n//W:   if (key >> 16u) != 65535u {\n//W:     return Seen(i32(key & 65535u) - 1, 0u, key & 0xffff0000u);\n//W:   }\n  let b = gbuf[2u * i + 1u];\n  return Seen(bitcast<i32>(b.x), b.z, b.w);\n}\n// Its depth (`gbuf[2i].x`), read only where it shows a body.\nfn depth_at(i: u32) -> f32 {\n//W:   if (packed_hit(i) >> 16u) != 65535u {\n//W:     return bitcast<f32>(image[u32(before.right.w) + 2u * i]);\n//W:   }\n  return bitcast<f32>(gbuf[2u * i].x);\n}\n\nfn facing(c: Cam) -> vec3f {\n  let f = cross(c.up.xyz, c.right.xyz);\n  return normalize(select(-f, f, dot(f, c.fwd.xyz) > 0.0));\n}\nfn dir_of(c: Cam, p: vec2u) -> vec3f {\n  let px = (2.0 * (f32(p.x) + 0.5) / f32(c.width) - 1.0) * c.aspect * c.scale;\n  let py = (1.0 - 2.0 * (f32(p.y) + 0.5) / f32(c.height)) * c.scale;\n  return normalize(c.fwd.xyz + c.right.xyz * px + c.up.xyz * py);\n}\n// What `pixel_at` reads of a camera that is the same for every point: its\n// facing, and its forward's share along that, its right and its up.\nstruct Facing {\n  f0: vec3f,\n  fz: f32,\n  fx: f32,\n  fy: f32,\n}\nfn facing_of(c: Cam) -> Facing {\n  let f0 = facing(c);\n  return Facing(f0, dot(c.fwd.xyz, f0), dot(c.fwd.xyz, c.right.xyz), dot(c.fwd.xyz, c.up.xyz));\n}\n// The pixel of `c` (facing `cf`) whose ray passes the point `q` from its eye (x below zero: none).\nfn pixel_at(c: Cam, cf: Facing, q: vec3f) -> vec2i {\n  let z = dot(q, cf.f0);\n  if !(z > 0.0) {\n    return vec2i(-1);\n  }\n  let s = z / cf.fz;\n  let px = dot(q, c.right.xyz) / s - cf.fx;\n  let py = dot(q, c.up.xyz) / s - cf.fy;\n  let at = vec2f((px / (c.aspect * c.scale) + 1.0) * 0.5 * f32(c.width), (1.0 - py / c.scale) * 0.5 * f32(c.height));\n  if !(at.x >= 0.0 && at.y >= 0.0 && at.x < f32(c.width) && at.y < f32(c.height)) {\n    return vec2i(-1);\n  }\n  return vec2i(at);\n}\n\n@compute @workgroup_size(8, 8)\nfn seed(@builtin(global_invocation_id) id: vec3u) {\n  if id.x >= cam.width || id.y >= cam.height {\n    return;\n  }\n  var out = NONE;\n  var blocker = 0u;\n  let d = dir_of(cam, id.xy);\n  var t = before.eye.w;\n  // Seed initial depth guess from the same screen UV in the picture before\n  // (already within ~1% of the true surface depth on a 60 FPS orbit, even on wide 10x scenes).\n  let q0 = vec2u(\n    min((id.x * before.width) / max(cam.width, 1u), before.width - 1u),\n    min((id.y * before.height) / max(cam.height, 1u), before.height - 1u),\n  );\n  let i0 = q0.y * before.width + q0.x;\n  let g0 = seen_at(i0);\n  let bf = facing_of(before);\n  // (The blockers are packed only where `cam.right.w == 1.0`: else none is looked for.)\n  let blockers = cam.right.w == 1.0;\n  if (g0.flags & UNFINISHED) == 0u {\n    if g0.inst >= 0 {\n      let t0 = dot(before.eye.xyz + dir_of(before, q0) * depth_at(i0), d);\n      if t0 > 0.0 {\n        t = t0;\n      }\n    } else if blockers {\n      // Floor pixels carry their shadow blocker in the upper 16 bits of g.sun:\n      // the one the picture before had where this ray meets the floor (else\n      // at the same screen position).\n      blocker = g0.sun & 0xffff0000u;\n      if d.z < -1e-4 && before.fwd.w < 1e20 {\n        let ft = before.fwd.w / d.z;\n        if ft > 0.0 && ft < 1e7 {\n          let q = pixel_at(before, bf, d * ft - before.eye.xyz);\n          if q.x >= 0 {\n            let g = seen_at(u32(q.y) * before.width + u32(q.x));\n            if (g.flags & UNFINISHED) == 0u && g.inst < 0 {\n              blocker = g.sun & 0xffff0000u;\n            }\n          }\n        }\n      }\n    }\n  }\n  // Stationary camera (e.g. animation playback): same screen pixel is already the exact guess.\n  let same_cam = dot(before.eye.xyz, before.eye.xyz) < 1e-10 && dot(cam.fwd.xyz, before.fwd.xyz) > 0.99999;\n  if same_cam {\n    if (g0.flags & UNFINISHED) == 0u && g0.inst >= 0 {\n      out = u32(g0.inst);\n      blocker = g0.sun & 0xffff0000u;\n    }\n  } else {\n    // (Once the pixel found repeats, so do its body and depth: nothing more to find.)\n    var prev_q = vec2i(-1);\n    for (var k = 0u; k < 2u; k++) {\n      let q = pixel_at(before, bf, d * t - before.eye.xyz);\n      if q.x < 0 || all(q == prev_q) {\n        break;\n      }\n      prev_q = q;\n      let qi = u32(q.y) * before.width + u32(q.x);\n      let g = seen_at(qi);\n      if (g.flags & UNFINISHED) != 0u {\n        break;\n      }\n      if g.inst < 0 {\n        break;\n      }\n      out = u32(g.inst);\n      blocker = g.sun & 0xffff0000u;\n      let t_new = dot(before.eye.xyz + dir_of(before, vec2u(q)) * depth_at(qi), d);\n      // (Within a hundredth of the depth guessed: the next look finds the same.)\n      let near_same = abs(t_new - t) <= 0.01 * max(t, 1e-3);\n      t = t_new;\n      if !(t > 0.0) || (k == 0u && near_same) {\n        break;\n      }\n    }\n  }\n  // When `cam.right.w == 1.0` (< 65535 instances), pack both eye guess (low 16 bits, +1)\n  // and shadow blocker guess (high 16 bits, +1) into the same r32uint texel (0 extra VRAM).\n  var packed = out;\n  if blockers {\n    let eye_lo = select(0u, out + 1u, out < 65535u);\n    packed = eye_lo | blocker;\n  }\n  textureStore(seeds, vec2i(id.xy), vec4u(packed, 0u, 0u, 0u));\n}\n";
// ../viewport/web/src/shaders.ts
var TLAS_DEPTH = 19;
var BRICK_DEPTH = 8;
var F_REGS = 63;
var F_WIDE_MAX = 248;
var F_COST = 32;
var SLOPE_COST = 4;
var GRID_DESC = 12;
function cut(text, on) {
	const lines = text.split("\n");
	const out = new Array(lines.length);
	for (let i = 0; i < lines.length; i++) {
		let l = lines[i];
		let changed = true;
		while (changed) {
			changed = false;
			for (const m of on) if (l.startsWith(m)) {
				let rest = l.slice(m.length);
				if (rest.startsWith(" //")) rest = rest.slice(1);
				l = rest;
				changed = true;
				break;
			}
		}
		out[i] = l;
	}
	return out.join("\n") + "\n";
}
var DECL = /^(?:@[A-Za-z_]\w*(?:\s*\([^)]*\))?\s*)*(fn|struct|var(?:\s*<[^>]*>)?|const|override|alias)\s+([A-Za-z_]\w*)/;
var IDENT = /[A-Za-z_]\w*/g;
/** A struct's member's name, declared (`name:`, in a struct) or read (`.name`): never a module-scope name it shares. */
var MEMBER = /[A-Za-z_]\w*\s*:/g;
var ACCESS = /\.\s*[A-Za-z_]\w*/g;
/**
* `code` with only the module-scope declarations its entry points (`@compute`, `@vertex`,
* `@fragment`) reach, each as written: a pass that shares `shader.wgsl`'s bindings and structs
* but not its walk (the formulas' plan, the shade) leaves the walk's 1,300 lines out. A name
* read anywhere in a kept declaration keeps that declaration, so what is cut is never read. (A struct's
* members' names are not reads: `struct Meta { sky: u32 }` and `meta.sky` keep no `fn sky`.)
* With `entry`, that entry point alone.
*/
function liveWgsl(code, entry) {
	const decls = [];
	let from = 0;
	let bare = "";
	let depth = 0;
	for (let i = 0; i < code.length; i++) {
		const c = code[i];
		if (c === "/" && code[i + 1] === "/") {
			const end = code.indexOf("\n", i);
			i = end < 0 ? code.length : end - 1;
			continue;
		}
		if (c === "/" && code[i + 1] === "*") {
			let open = 1;
			i += 2;
			for (; i < code.length && open > 0; i++) if (code[i] === "/" && code[i + 1] === "*") open++, i++;
			else if (code[i] === "*" && code[i + 1] === "/") open--, i++;
			i--;
			bare += " ";
			continue;
		}
		bare += c;
		if (c === "{") depth++;
		else if (c === "}") depth--;
		if (depth === 0 && (c === ";" || c === "}")) {
			decls.push({
				text: code.slice(from, i + 1),
				bare
			});
			from = i + 1;
			bare = "";
		}
	}
	const tail = code.slice(from);
	const byName = /* @__PURE__ */ new Map();
	const roots = [];
	const reads = decls.map((d) => d.bare.replace(ACCESS, "."));
	for (let k = 0; k < decls.length; k++) {
		const b = decls[k].bare.trim();
		const m = DECL.exec(b);
		if (m && m[1] === "struct") {
			const open = reads[k].indexOf("{");
			if (open >= 0) reads[k] = reads[k].slice(0, open) + reads[k].slice(open).replace(MEMBER, ":");
		}
		if (!m) {
			if (b !== "" && b !== ";") roots.push(k);
			continue;
		}
		if (byName.has(m[2])) throw new Error(`liveWgsl: ${m[2]} declared twice`);
		byName.set(m[2], k);
		if (m[1] === "fn" && /@(?:compute|vertex|fragment)\b/.test(b.slice(0, m.index + m[0].length)) && (entry === void 0 || m[2] === entry)) roots.push(k);
	}
	const live = /* @__PURE__ */ new Set();
	while (roots.length > 0) {
		const k = roots.pop();
		if (live.has(k)) continue;
		live.add(k);
		for (const id of reads[k].match(IDENT) ?? []) {
			const at = byName.get(id);
			if (at !== void 0 && !live.has(at)) roots.push(at);
		}
	}
	let out = "";
	for (let k = 0; k < decls.length; k++) if (live.has(k)) out += decls[k].text;
	return out + tail;
}
/** Between the eye's pass and the clear walls': the tiles to draw (lit/plan_sheets.wgsl; frame.rs `PLAN_SHEETS`). */
var PLAN_SHEETS_WGSL = plan_sheets_default;
/** A moving picture's ghosts traced a pixel a block, given to the block's others (lit/veil_fill.wgsl; frame.rs `VEIL_FILL`). */
var VEIL_FILL_WGSL = veil_fill_default;
function firstHit(opts) {
	const header = `const MAXSTEPS: u32 = 4096u;\nconst TREE_STACK: u32 = ${opts.treeStack ?? TLAS_DEPTH}u;\nconst BRICK_DEPTH: u32 = ${opts.brickDepth ?? BRICK_DEPTH}u;\nconst SLICE: f32 = 1.0;\nconst SLICE_GROW: f32 = 8.0;\nconst SLICES: u32 = 3u;\nconst BY_AXIS: bool = false;\nconst BOUNDED: bool = ${opts.bounded ?? false};\nconst NEED_NORMAL: bool = ${opts.needNormal ?? true};\nconst DEFER_NORMAL: bool = ${opts.deferNormal ?? false};\nconst EYE_RAY: bool = ${opts.eyeRay ?? false};\nconst SEAM_WALLS: bool = ${opts.seamWalls ?? false};\nconst CAN_CAP: bool = ${opts.canCap ?? true};\nconst OPS_REG64: bool = ${opts.opsReg64 ?? false};\nconst FAST_F32: bool = ${opts.fastF32 ?? false};\nconst SHEETS_FACES: u32 = ${opts.sheetsFaces ?? 32}u;\nconst SHEETS_KEEP: u32 = ${opts.sheetsKeep ?? 16}u;\nconst USE_LOD: bool = ${opts.useLod ?? true};\nconst CLEAR_DULL: bool = ${opts.clearDull ?? true};\nconst GROUP_SIZE: u32 = ${opts.groupSize ?? 64}u;\nconst STACK_SHARED: bool = true;\nconst STACK_WORDS: u32 = ${(opts.treeStack ?? TLAS_DEPTH) * (opts.groupSize ?? 64)}u;\n`;
	const on = [opts.fused ? "//F:" : "//D:"];
	if (opts.geoHi) on.push("//H:");
	if (opts.changing) on.push("//K:");
	if (opts.parked) on.push("//Q:", "//LIVE:");
	if (opts.ground) on.push("//GROUND:");
	return header + cut(shader_default, on);
}
/**
* `code` with its walk's stack in the group's memory (common.wgsl `STACK_SHARED`), unless the formulas'
* registers take that memory (interp.wgsl `fw`, 16 KiB of WebGPU's least 16 KiB): then each thread's own.
*/
function placeStack(code) {
	if (!code.includes("var<workgroup> fw")) return code;
	return code.replace("const STACK_SHARED: bool = true;\n", "const STACK_SHARED: bool = false;\n").replace(/const STACK_WORDS: u32 = \d+u;\n/, "const STACK_WORDS: u32 = 1u;\n");
}
var ALL_MINE = "fn changing_mine(k: u32) -> bool {\n  return true;\n}\n";
/**
* The sizes most machines' formulas fit, and their paints', the least first. One within them is interpreted by theirs:
* so the shaders most machines draw a first picture with are the same few texts, made once and ahead (`firstShaders`).
*/
var COMMON_FORMULAS = [
	{
		wide: false,
		slots: 0,
		slope_slots: 0
	},
	{
		wide: false,
		slots: 32,
		slope_slots: 32
	},
	{
		wide: true,
		slots: 80,
		slope_slots: 80
	}
];
var COMMON_PAINTS = [
	{
		wide: false,
		paint_wide: false,
		paint_regs: 32
	},
	{
		wide: false,
		paint_wide: false,
		paint_regs: F_REGS
	},
	{
		wide: true,
		paint_wide: true,
		paint_regs: F_REGS
	}
].map((c) => ({
	...c,
	slots: 0,
	slope_slots: 0,
	paint_slots: 0,
	paint_grids: false
}));
/** With `mine`, the interpreter marches those formulas alone (interp.rs `wgsl_mine`), beside compiled groups. */
function buildInterpWgsl(own, mine) {
	const text = interpText((mine ? null : COMMON_FORMULAS.find((c) => c.wide === own.wide && c.slots >= own.slots && c.slope_slots >= own.slope_slots)) ?? own, F_REGS, 64, true);
	if (!mine) return text;
	if (!text.includes(ALL_MINE)) throw new Error("interp.wgsl's changing_mine");
	const marched = mine.length === 0 ? "fn changing_mine(k: u32) -> bool {\n  return false;\n}\n" : `fn changing_mine(k: u32) -> bool {\n  switch k {\n    case ${mine.map((k) => `${k}u`).join(", ")}: { return true; }\n    default: { return false; }\n  }\n}\n`;
	return text.replace(ALL_MINE, marched);
}
/**
* The interpreter's text for `shade_paint` (interp.rs `Text::shade_paint`): its groups of 32
* (shade.wgsl), the wide file only where a paint needs it, the paints' registers and spill slots,
* their grids only where one reads one. (A bundle from before these were written: every register,
* the formulas' slots, grids.)
*/
function buildShadePaintInterpWgsl(cfg, sharedPaint = false) {
	const wide = cfg.wide && Boolean(cfg.paint_wide);
	const slots = cfg.paint_slots ?? cfg.slots;
	const grids = cfg.paint_grids ?? true;
	const own = Math.min(cfg.paint_regs ?? F_REGS, F_REGS);
	const common = slots === 0 && !grids ? COMMON_PAINTS.find((c) => c.wide === wide && c.paint_regs >= own) : void 0;
	return interpText({
		wide,
		slots,
		slope_slots: 0
	}, common?.paint_regs ?? Math.max(own, 8), 32, grids, sharedPaint);
}
function interpText(cfg, regs, lanes, grids, sharedPaint = false) {
	const runIdx = interp_default.indexOf("// RUN:");
	const endIdx = interp_default.indexOf("// END");
	const spills = (s) => cfg.slots > 0 ? s.replaceAll("//V:", "").replaceAll("//VP:", "") : s;
	const files = cfg.wide ? F_WIDE_MAX : 1;
	const slopePriv = cfg.wide ? F_WIDE_MAX : 1;
	const run = interp_default.slice(runIdx, endIdx);
	const loop = cfg.wide ? spills(run).replaceAll("fw_", "fx_") : "fn fx_run(at: u32, p: vec3f, pieces: u32) -> f32 {\n  return 1.0;\n}\n";
	const paintRegs = lanes === 32 && !sharedPaint ? "var<private> fp_r: array<f32, F_REGS>;\nfn fp_get(r: u32) -> f32 {\n  return fp_r[f_reg(r)];\n}\nfn fp_set(r: u32, v: f32) {\n  fp_r[f_reg(r)] = v;\n}\n" : "fn fp_get(r: u32) -> f32 {\n  return fw_get(r);\n}\nfn fp_set(r: u32, v: f32) {\n  fw_set(r, v);\n}\n";
	const paintGrids = grids ? "fn fp_grid(id: u32, m: u32, q: vec3f) -> f32 {\n  return grid_value(id, m, q);\n}\n" : "fn fp_grid(id: u32, m: u32, q: vec3f) -> f32 {\n  return 0.0;\n}\n";
	const gridsText = `const GRID_DESC: u32 = ${GRID_DESC}u;\n${grids_default}`;
	return `const F_REGS: u32 = ${regs}u;\nconst F_LANES: u32 = ${lanes}u;\nconst F_WIDE: u32 = ${files}u;\nconst F_SLOPE_PRIV: u32 = ${slopePriv}u;\nconst F_SPILL: u32 = ${Math.max(cfg.slots, 1)}u;\nconst F_SPILLD: u32 = ${Math.max(cfg.slope_slots, 1)}u;\nconst F_COST: u32 = ${F_COST}u;\n` + spills(interp_default) + loop + paintRegs + paintGrids + prelude_default + gridsText;
}
function crossSampling() {
	return cross_turns_default + `const CROSS_STEP: f32 = 0.02;
const CROSS_FINER: f32 = 8.0;
const CROSS_FINE_STEPS: f32 = 32768.0;
const CHANGING_SLOPE_COST: u32 = ${SLOPE_COST}u;\nvar<private> changing_unsure: bool = false;\nvar<private> changing_defer: bool = false;\n` + cross_sampling_default;
}
function sanitizeFormulaWgsl(code) {
	return code.includes("3.4028235e38") ? code.replaceAll("3.4028235e38", "3.4028234e38") : code;
}
/** With `entry`, that entry point alone and what it reaches (`liveWgsl`): its bindings are `bindingsOf` the text. */
function buildLitChanging(fused, own, changing, extraMarks = [], spec = {}, entry) {
	const marks = changing ? [
		"//N:",
		"//K:",
		...extraMarks
	] : ["//N:", ...extraMarks];
	const code = placeStack(firstHit({
		fused,
		changing: changing !== null,
		...spec
	}) + cut(common_default + own, marks) + (changing ? sanitizeFormulaWgsl(changing) + crossSampling() : ""));
	return entry === void 0 ? code : liveWgsl(code, entry);
}
/**
* The clear walls' pass (frame.rs `lit_sheets`): a resting picture's or a moving one's (`//M:`, in
* singles; as many faces as at rest, so stopping shows no layer moving did not). `marches`: some clear or ghosted body is drawn from formulas
* `changing` marches (`//X:`); else `changing` is at most a clear part's paint.
* `leavePaint`: without either, each pixel that needs them is left to a pass that has them: `sheets_paint`,
* or (any part made a ghost) `entry` `sheets_left`, which marches a body only from its first marched box on.
*/
function buildLitSheets(fused, changing, moving, marches, spec = {}, leavePaint = false, entry) {
	const marching = marches && changing !== null;
	const marks = [
		...moving ? ["//M:"] : [],
		marching ? "//X:" : "//NX:",
		...leavePaint ? ["//Y:", "//L:"] : [],
		...entry === "sheets_left" ? ["//L:", "//XL:"] : []
	];
	const own = moving ? { fastF32: true } : {};
	return liveWgsl(buildLitChanging(fused, sheets_default, changing, marks, {
		...spec,
		needNormal: true,
		eyeRay: true,
		seamWalls: true,
		canCap: false,
		groupSize: marching ? 16 : 64,
		...own
	}), entry);
}
/**
* Shade pass only calls `changing_paint` (never `crossSampling`), keeping register pressure low.
* `grain`: some look has a grain (looks.rs `Finish`), so the `//B:` lines are in (they read `insts`, binding 2).
* `leavePaint`: a shade without paint (`paint` null) that leaves each painted pixel to `shade_paint`
* (shade.wgsl `//Y:`), whose code is this with the paint: `shade_paint` alone.
*/
function buildLitShade(fused, paint, withAo, spec = {}, grain = false, leavePaint = false) {
	const extra = [
		...withAo ? ["//A:"] : [],
		...grain ? ["//B:"] : [],
		...leavePaint ? ["//Y:"] : [],
		"//I:",
		"//W:",
		"//G:"
	];
	const marks = paint ? [
		"//N:",
		"//K:",
		...extra
	] : ["//N:", ...extra];
	const unitsFn = "fn changing_units(steps: u32, points: u32) -> u32 {\n  return (steps * points + 255u) / 256u;\n}\n";
	return liveWgsl(placeStack(firstHit({
		fused,
		changing: false,
		...spec
	}) + common_default + cut(shade_default, marks) + (paint ? sanitizeFormulaWgsl(paint) + unitsFn : "")), paint ? "shade_paint" : void 0);
}
/** Floor shadows use fitted surfaces and the boxes enclosing formula surfaces (frame.rs `ground_text`). */
function buildLitGround(fused, spec = {}) {
	return liveWgsl(placeStack(cut(firstHit({
		fused,
		ground: true,
		...spec
	}) + common_default + ground_default, ["//CACHE:"])), "ground_cast");
}
/** The bindings a pass's code declares (after `liveWgsl`: those its entry point reaches, which a bind group must give). */
function bindingsOf(code) {
	return [...code.matchAll(/^\s*@group\(0\)\s*@binding\((\d+)\)/gm)].map((m) => Number(m[1])).sort((a, b) => a - b);
}
/**
* `own` (the eye's or the lamp's), its boxes left to the formulas' passes; with none, those passes' plan
* (`fplan_*`, `fleave_*`). With `entry`, that entry point alone (`liveWgsl`). `extraMarks`: `own`'s lines
* of a moving picture's pass parked too (the lamp's quads: `['//M:', '//QM:']`; frame.rs never builds them).
*/
function buildLitParked(fused, own, spec = {}, entry, extraMarks = []) {
	return liveWgsl(placeStack(firstHit({
		fused,
		parked: true,
		...spec
	}) + common_default + cut(formula_walk_default, ["//Q:", "//LIVE:"]) + cut(own, ["//Q:", ...extraMarks])), entry);
}
/**
* A formula march's text (frame.rs `lit_formula_march_group`); `group`: its shader's group in a march
* binned by group (its boxes alone, lit/formula_march.wgsl `F_GROUP`), else every box offered.
*/
function buildLitFormulaMarch(fused, changing, stage = 0, spec = {}, group = null) {
	return placeStack(firstHit({
		fused,
		...spec
	}) + common_default + `const F_STAGE: u32 = ${stage}u;\nconst F_GROUP: u32 = ${group ?? 0xffffffff}u;\n` + formula_walk_default + formula_march_default + sanitizeFormulaWgsl(changing) + crossSampling());
}
/** The formulas (compiled/wgsl.rs) an entry of a march's text reads: a march their values, the normals their slopes. */
var READS = {
	fmarch: /^fn changing\d+\(/,
	fnormal: /^fn changing\d+_slope\(/
};
var FORMULA = /^fn changing\d+(?:_slope)?\(/;
/**
* One entry of a formula march's text, `code`, alone. (A browser reads a text on the thread that draws, some 0.4 ms a
* thousand characters: a group's, whole, is up to 1.4 million, of which its march reads 0.4.)
*/
function marchWgsl(code, entry) {
	let own = "";
	let first = "";
	const rest = code.split(/^(?=fn changing)/m).map((f) => {
		if (!FORMULA.test(f)) return f;
		const end = f.indexOf("\n}\n") + 3;
		if (!READS[entry].test(f)) return f.slice(end);
		own += f.slice(0, end);
		if (first !== "") return f.slice(end);
		first = f.slice(0, f.indexOf("(") + 1);
		return `${first}) { STANDS_FOR_ALL }\n${f.slice(end)}`;
	}).join("");
	if (first === "") return liveWgsl(code, entry);
	const names = [...new Set(own.match(/\b(?![vd]\d)[A-Za-z_]\w*/g))].join("; ");
	return liveWgsl(rest.replace("STANDS_FOR_ALL", names), entry).replace(`${first}) { ${names} }\n`, () => own);
}
/** The formulas of a group's text that read a moment: those of the parts that bend as the model plays. */
function bendingIds(code) {
	return code.split(/^(?=fn )/m).flatMap((f) => {
		const id = /^fn changing(\d+)\(/.exec(f);
		return id && f.includes("changing_moment(") ? [Number(id[1])] : [];
	});
}
/** A group's text with the formulas `ids` alone, and marked as marching those. */
function formulasOf(code, ids) {
	const own = new Set(ids);
	return code.split(/^(?=fn )/m).filter((f) => {
		const id = /^fn changing(\d+)(?:_slope)?\(/.exec(f);
		return !id || own.has(Number(id[1]));
	}).join("").replace(/^.*\{ return changing(\d+)(?:_slope)?\(p, pieces\); \}\n/gm, (line, id) => own.has(Number(id)) ? line : "").replace(/case [^:]*: \{ return true; \}/, `case ${ids.map((k) => `${k}u`).join(", ")}: { return true; }`);
}
/** The most shaders the parts in windows are asked by at a moment: each is a pass more a layer. */
var LIVE_SHADERS = 3;
/**
* The ranges' text (shapes.rs `wgsl_ranges`) as one for each shape of part, LIVE_SHADERS at most, each saying whose cells it
* asks (`ranged_mine`): a driver makes them side by side, and one of two shapes in over twice the time of either (an RTX
* 3080, a harness's ribbon and its cores: 1.2 to 1.9 s, 0.7 each).
*/
function rangesApart(ranges) {
	const parts = ranges.split(/^(?=fn |const )/m);
	const shapeOf = (f) => /^fn changing(\d+)_ranged\(/.exec(f)?.[1];
	const shapes = parts.filter((f) => shapeOf(f) !== void 0).sort((a, b) => b.length - a.length);
	const listed = /while i < (\d+)u/.exec(ranges);
	if (shapes.length < 2 || !listed) return [ranges];
	const table = [...ranges.matchAll(/^const RANGED\d+: [^(]*\(([^)]*)\)/gm)].flatMap((m) => m[1].split(", ").map((w) => Number.parseInt(w, 10)));
	const bins = Array.from({ length: Math.min(LIVE_SHADERS, shapes.length) }, () => ({
		size: 0,
		own: /* @__PURE__ */ new Set()
	}));
	for (const f of shapes) {
		const least = bins.reduce((a, b) => b.size < a.size ? b : a);
		least.size += f.length;
		least.own.add(shapeOf(f));
	}
	const asked = Array.from({ length: Number(listed[1]) / 3 }, (_, i) => ({
		id: table[3 * i],
		shape: String(table[3 * i + 1])
	}));
	if (!asked.every(({ id, shape }) => Number.isInteger(id) && bins.some(({ own }) => own.has(shape)))) return [ranges];
	return bins.map(({ own }) => {
		const mine = `fn ranged_mine(k: u32) -> bool {\n  switch k {\n    case ${asked.filter(({ shape }) => own.has(shape)).map(({ id }) => `${id}u`).join(", ")}: { return true; }\n    default: { return false; }\n  }\n}\n`;
		return parts.filter((f) => own.has(shapeOf(f) ?? "") || shapeOf(f) === void 0).join("").replace(/^.*\{ return changing(\d+)_ranged\(.*\n/gm, (line, shape) => own.has(shape) ? line : "") + mine;
	});
}
/** Which cells of the parts in windows hold any of them at a moment (lit/formula_live.wgsl), by `ranges` (`compiled_ranges`), its `iv_round` in place of theirs. */
function buildLitFormulaLive(fused, ranges, entry, spec = {}) {
	const at = ranges.indexOf("fn iv_round(");
	const own = at < 0 ? ranges : ranges.slice(0, at) + ranges.slice(ranges.indexOf("\n}\n", at) + 3);
	return liveWgsl(placeStack(firstHit({
		fused,
		...spec
	}) + common_default + cut(formula_walk_default, ["//LIVE:"]) + formula_live_default + sanitizeFormulaWgsl(own) + (own.includes("fn ranged_mine(") ? "" : "fn ranged_mine(k: u32) -> bool {\n  return true;\n}\n")), entry);
}
/** The most formulas binning may tell apart, in one switch (shapes.rs `formula_group_wgsl`; Tint: 16,383 cases). */
var BIN_MOST_CASES = 12e3;
/**
* The formulas a march shader's text marks its own (shapes.rs `Moving::text`, interp.rs `wgsl_mine`:
* its `changing_mine`): null where it marks every one.
*/
function formulaMineIds(code) {
	const at = code.indexOf("fn changing_mine(k: u32) -> bool {");
	if (at < 0) return null;
	const body = code.slice(at, code.indexOf("\n}\n", at));
	if (/^\s*return true;/m.test(body)) return null;
	const cases = /case ([^:]*):/.exec(body);
	return cases ? cases[1].split(",").map((c) => Number.parseInt(c.trim(), 10)) : [];
}
/**
* The group whose shader marches each formula a march's shaders mark theirs (shapes.rs
* `formula_group_wgsl`): null where binning cannot tell the groups apart (one shader, more than
* F_MAX_GROUPS, a formula two mark or one marks every formula, too many for one switch).
*/
function formulaGroupWgsl(mines) {
	if (mines.length < 2 || mines.length > 32 || mines.some((m) => m === null)) return null;
	const all = mines.flat();
	if (all.length > BIN_MOST_CASES || new Set(all).size !== all.length) return null;
	let out = "fn formula_group(k: u32) -> u32 {\n  switch k {\n";
	mines.forEach((ids, g) => {
		if (ids.length > 0) out += `    case ${ids.map((k) => `${k}u`).join(", ")}: { return ${g}u; }\n`;
	});
	return out + "    default: { return 0xffffffffu; }\n  }\n}\n";
}
/**
* What a walk bins its boxes by as it parks them (lit/formula_walk.wgsl `f_group_lut`): a byte a formula, its
* group (0xff: none), four a word, and how many formulas they tell. Null where binning cannot tell the groups
* apart (`formulaGroupWgsl`), they are more than F_DIRECT_GROUPS, or they mark no formula.
*/
function formulaGroupLut(mines) {
	if (mines.length < 2 || mines.length > 8 || mines.some((m) => m === null)) return null;
	const all = mines.flat();
	if (all.length === 0 || new Set(all).size !== all.length || all.some((k) => !Number.isInteger(k) || k < 0)) return null;
	const count = all.reduce((a, k) => Math.max(a, k), 0) + 1;
	const bytes = new Uint8Array(Math.ceil(count / 4) * 4).fill(255);
	mines.forEach((ids, g) => {
		for (const k of ids) bytes[k] = g;
	});
	const words = new Uint32Array(bytes.length / 4);
	for (let i = 0; i < words.length; i++) words[i] = (bytes[4 * i] | bytes[4 * i + 1] << 8 | bytes[4 * i + 2] << 16 | bytes[4 * i + 3] << 24) >>> 0;
	return {
		groups: mines.length,
		count,
		words
	};
}
/**
* A frame's clears as dispatches (the player's one compute pass a frame: a `clearBuffer` would end it):
* `left`'s counters (frame.rs `LEFT_BYTES`) and the formulas' (`fctl` and the groups', frame.rs
* `FORMULA_CTL_BYTES`) with `clear_frame`, `left`'s alone with `clear_left`, the formulas' alone with
* `clear_fatom`, and the painted pixels' count (common.wgsl `PAINTED`) with `clear_painted`.
*/
var CLEAR_WGSL = `@group(0) @binding(42) var<storage, read_write> left: array<atomic<u32>>;
@group(0) @binding(52) var<storage, read_write> fatom: array<atomic<u32>>;
const LEFT_WORDS: u32 = 80u;
const CTL_WORDS: u32 = 112u;
fn clear_left_words(lane: u32) {
  for (var i = lane; i < LEFT_WORDS; i += 64u) {
    atomicStore(&left[i], 0u);
  }
}
fn clear_fatom_words(lane: u32) {
  for (var i = lane; i < CTL_WORDS; i += 64u) {
    atomicStore(&fatom[i], 0u);
  }
}
@compute @workgroup_size(64)
fn clear_frame(@builtin(local_invocation_index) lane: u32) {
  clear_left_words(lane);
  clear_fatom_words(lane);
}
@compute @workgroup_size(64)
fn clear_left(@builtin(local_invocation_index) lane: u32) {
  clear_left_words(lane);
}
@compute @workgroup_size(64)
fn clear_fatom(@builtin(local_invocation_index) lane: u32) {
  clear_fatom_words(lane);
}
@compute @workgroup_size(1)
fn clear_painted() {
  atomicStore(&left[15u], 0u);
}
`;
/** The binning of a march's boxes by group (frame.rs `lit_formula_bin_with`): `entry` alone, `groups` `formulaGroupWgsl`'s. */
function buildLitFormulaBin(fused, groups, entry, spec = {}) {
	return liveWgsl(placeStack(firstHit({
		fused,
		parked: true,
		...spec
	}) + common_default + cut(formula_walk_default, [
		"//Q:",
		"//J:",
		"//LIVE:"
	]) + groups), entry);
}
/**
* The eye's pass as drawn (frame.rs `eye_text`): with the moving picture's body guesses
* (`//P:`, binding 32), written first by `REPROJ_SEED_WGSL` (lit/pre.rs). `RAW_PASSES.eye`,
* without them, is the formula pass's `eye_again`. Marked pure so a bundle that uses no shader
* (the desktop app's SpaceMouse device check) drops them.
*/
var EYE_WITH_SEEDS = /* @__PURE__ */ cut(eye_default, ["//P:"]);
var LAMP_WITH_SEEDS = /* @__PURE__ */ cut(lamp_default, ["//P:"]);
var REPROJ_SEED_WGSL = /* @__PURE__ */ cut(reproj_seed_default, ["//W:"]);
var RAW_PASSES = {
	eye: eye_default,
	sheets: sheets_default,
	lamp: lamp_default,
	ao: ao_default,
	shade: shade_default
};
// ../viewport/src/lit/studio_env.wgsl?raw
var studio_env_default = "// Procedural HDR Studio Softbox IBL generator (prefiltered GGX mip levels).\n// Shared single source of truth for native Vulkan/Metal (lit/studio.rs) and WebGPU (web/src/studio.ts).\n// Renders the studio environment (z-up) into the six faces of an rgba16float\n// cubemap (one array layer a face), a roughness a mip level.\n\nstruct EnvParams {\n  width: u32,\n  height: u32,\n  preset: u32,     // 0: Lightbox, 1: Dark Studio, 2: Workshop\n  rough_bits: u32, // bitcast f32 roughness for this mip\n}\n\n@group(0) @binding(0) var<uniform> params: EnvParams;\n@group(0) @binding(1) var out_env: texture_storage_2d_array<rgba16float, write>;\n\nconst PI: f32 = 3.14159265;\nconst TAU: f32 = 6.28318530;\n\n// Soft-edged rectangular studio softbox in spherical coordinates (az, el in rad)\nfn softbox(d: vec3f, center_az: f32, center_el: f32, half_az: f32, half_el: f32, feather: f32) -> f32 {\n  let az = atan2(d.y, d.x);\n  let el = asin(clamp(d.z, -1.0, 1.0));\n  var da = az - center_az;\n  if da > PI { da -= TAU; }\n  if da < -PI { da += TAU; }\n  let de = el - center_el;\n  let wx = 1.0 - smoothstep(half_az - feather, half_az + feather, abs(da));\n  let wy = 1.0 - smoothstep(half_el - feather, half_el + feather, abs(de));\n  return wx * wy;\n}\n\n// Overhead rectangular ceiling softbox projected onto z > 0 plane, with an\n// optional directional scrim gradient (`gx`, `gy`) so even flat horizontal\n// aluminum panels sweep smoothly from luminous highlight to rich midtone.\nfn overhead_box(d: vec3f, cx: f32, cy: f32, hx: f32, hy: f32, feather: f32) -> f32 {\n  if d.z <= 0.08 {\n    return 0.0;\n  }\n  let p = d.xy / d.z;\n  let wx = 1.0 - smoothstep(hx - feather, hx + feather, abs(p.x - cx));\n  let wy = 1.0 - smoothstep(hy - feather, hy + feather, abs(p.y - cy));\n  return wx * wy;\n}\n\nfn grad_overhead_box(d: vec3f, cx: f32, cy: f32, hx: f32, hy: f32, feather: f32, gx: f32, gy: f32) -> f32 {\n  let w = overhead_box(d, cx, cy, hx, hy, feather);\n  if w <= 0.0 {\n    return 0.0;\n  }\n  let p = (d.xy / d.z - vec2f(cx, cy)) / vec2f(max(hx, 1e-3), max(hy, 1e-3));\n  let ramp = clamp(1.0 + gx * p.x + gy * p.y, 0.35, 1.55);\n  return w * ramp;\n}\n\n// Graduated vertical studio light card: smooth falloff from top-key edge to bottom\n// so vertical sheet-metal walls and extrusions show natural photographic gradation.\nfn grad_softbox(d: vec3f, center_az: f32, center_el: f32, half_az: f32, half_el: f32, feather: f32, gaz: f32, gel: f32) -> f32 {\n  let az = atan2(d.y, d.x);\n  let el = asin(clamp(d.z, -1.0, 1.0));\n  var da = az - center_az;\n  if da > PI { da -= TAU; }\n  if da < -PI { da += TAU; }\n  let de = el - center_el;\n  let wx = 1.0 - smoothstep(half_az - feather, half_az + feather, abs(da));\n  let wy = 1.0 - smoothstep(half_el - feather, half_el + feather, abs(de));\n  let w = wx * wy;\n  if w <= 0.0 {\n    return 0.0;\n  }\n  let ramp = clamp(1.0 + gaz * (da / max(half_az, 1e-3)) + gel * (de / max(half_el, 1e-3)), 0.35, 1.55);\n  return w * ramp;\n}\n\n// A crisp bright band just above the horizon all the way round (a cyclorama's\n// lit sweep): the specular horizon line along every cylinder, fillet, and chamfer\n// that reads unmistakably as machined metal.\nfn horizon_line(d: vec3f) -> f32 {\n  let el = asin(clamp(d.z, -1.0, 1.0));\n  return 1.0 - smoothstep(0.012, 0.042, abs(el - 0.045));\n}\n\n// The floor's own bounce below the horizon: brightest where it meets the sweep,\n// gently darker straight down while preserving form on undersides.\nfn floor_bounce(d: vec3f) -> f32 {\n  return 0.72 + 0.95 * exp(5.2 * min(d.z, 0.0));\n}\n\nfn eval_studio(d: vec3f, preset: u32) -> vec3f {\n  // 0 = Lightbox (KeyShot/Apple-style luminous product cyclorama: wide graduated overhead scrim,\n  //     warm key wall + cool fill card spanning below the horizon, focused negative-fill flags, crisp rim strips)\n  // 1 = Dark Studio (sleek Leica/Apple dark sweep: high-contrast graduated key/overhead scrims,\n  //     sculpted lower-horizon metallic cards, crisp dual cool rim strips for black hardware separation)\n  // 2 = Workshop (warm neutral daylight softboxes + balanced bench bounce)\n  if preset == 1u {\n    // Dark Studio\n    var c = mix(vec3f(0.036, 0.042, 0.056), vec3f(0.095, 0.112, 0.150), clamp(d.z * 0.5 + 0.5, 0.0, 1.0));\n    if d.z < 0.0 {\n      c = vec3f(0.038, 0.043, 0.055) * floor_bounce(d);\n    }\n    // Deep negative-fill studio flags between light strips for razor-sharp chrome & anodized banding\n    let neg1 = softbox(d, -0.32, 0.06, 0.26, 0.30, 0.07);\n    let neg2 = softbox(d, -2.92, 0.06, 0.26, 0.30, 0.07);\n    let neg3 = softbox(d, 1.72, 0.08, 0.26, 0.28, 0.07);\n    c *= 1.0 - 0.65 * max(neg1, max(neg2, neg3));\n    // Subtle graduated ceiling wash: sweeps flat horizontal metal plates without flooding curved chrome/domes\n    c += vec3f(0.55, 0.58, 0.64) * grad_overhead_box(d, -0.12, 0.32, 1.75, 1.35, 0.36, -0.50, -0.35);\n    // Crisp high-contrast overhead studio light bar (sharp specular reflections on cylinders, chamfers, domes)\n    c += vec3f(5.4, 5.35, 5.25) * overhead_box(d, -0.05, 0.15, 0.92, 0.28, 0.08);\n    // Tall warm-white key strip spanning across horizon so front vertical metal walls have a silky gradient\n    c += vec3f(4.4, 4.15, 3.80) * grad_softbox(d, -1.82, 0.16, 0.34, 0.48, 0.08, 0.25, 0.35);\n    // Sculpted cool-silver fill card (front-right, deliberately softer than key for 3D face separation)\n    c += vec3f(1.25, 1.36, 1.56) * grad_softbox(d, 0.60, -0.16, 0.36, 0.30, 0.10, -0.22, 0.28);\n    // Secondary back-left subtle bounce card for 360-degree orbit continuity\n    c += vec3f(0.95, 1.04, 1.20) * grad_softbox(d, 2.38, -0.16, 0.36, 0.28, 0.10, 0.20, 0.25);\n    // Crisp dual cool rim strips (back-right & back-left) so black belts, heatsinks & screws pop cleanly\n    c += vec3f(4.6, 5.3, 6.4) * softbox(d, 0.98, 0.34, 0.12, 0.46, 0.04);\n    c += vec3f(3.2, 3.7, 4.5) * softbox(d, 2.48, 0.32, 0.12, 0.44, 0.04);\n    c += vec3f(0.68, 0.76, 0.92) * horizon_line(d);\n    return c;\n  }\n\n  if preset == 2u {\n    // Neutral Workshop\n    var c: vec3f;\n    if d.z < 0.0 {\n      c = vec3f(0.38, 0.36, 0.33) * floor_bounce(d);\n    } else {\n      let h = pow(1.0 - d.z, 2.6);\n      c = mix(vec3f(0.42, 0.43, 0.46), vec3f(0.78, 0.73, 0.66), h);\n    }\n    // Focused negative-fill contrast flags\n    let neg1 = softbox(d, -0.35, 0.10, 0.26, 0.28, 0.08);\n    let neg2 = softbox(d, 1.68, 0.10, 0.26, 0.28, 0.08);\n    c *= 1.0 - 0.58 * max(neg1, neg2);\n    // Subtle graduated warm ceiling wash + crisp overhead skylight panel\n    c += vec3f(0.75, 0.72, 0.66) * grad_overhead_box(d, -0.12, 0.28, 1.75, 1.35, 0.36, -0.45, -0.30);\n    c += vec3f(4.2, 4.02, 3.76) * overhead_box(d, -0.08, 0.10, 0.98, 0.44, 0.14);\n    // Tall warm side window key spanning across the horizon\n    c += vec3f(3.7, 3.48, 3.16) * grad_softbox(d, -1.80, 0.16, 0.40, 0.48, 0.10, 0.25, 0.32);\n    // Lower-horizon bounce fill card (front-right)\n    c += vec3f(1.35, 1.34, 1.32) * grad_softbox(d, 0.62, -0.18, 0.44, 0.34, 0.12, -0.22, 0.28);\n    // Cool opposite rim/fill strip\n    c += vec3f(2.4, 2.55, 2.90) * softbox(d, 1.08, 0.36, 0.18, 0.42, 0.07);\n    c += vec3f(1.15, 1.10, 1.00) * horizon_line(d);\n    return c;\n  }\n\n  // Preset 0: Lightbox (Apple/KeyShot-style industrial product cyclorama)\n  var c: vec3f;\n  if d.z < 0.0 {\n    // Balanced luminous sweep bounce so vertical aluminum reads crisp silver with real tonal depth\n    c = vec3f(0.35, 0.37, 0.40) * floor_bounce(d);\n  } else {\n    let h = pow(1.0 - d.z, 2.6);\n    c = mix(vec3f(0.34, 0.37, 0.43), vec3f(0.76, 0.78, 0.82), h);\n  }\n  // Crisp negative-fill studio flags placed between light cards so curved & chamfered metals\n  // display unmistakable dark-to-bright machined banding without blacking out flat vertical walls.\n  let neg1 = softbox(d, -0.32, 0.06, 0.27, 0.31, 0.07);\n  let neg2 = softbox(d, -2.92, 0.06, 0.27, 0.31, 0.07);\n  let neg3 = softbox(d, 1.72, 0.06, 0.25, 0.29, 0.07);\n  c *= 1.0 - 0.72 * max(neg1, max(neg2, neg3));\n  // Subtle graduated overhead scrim: sweeps flat aluminum covers smoothly without washing out chrome/domes\n  c += vec3f(0.85, 0.88, 0.92) * grad_overhead_box(d, -0.12, 0.32, 1.80, 1.40, 0.36, -0.55, -0.38);\n  // Crisp main overhead softbox core (razor-clean studio reflection on domes, bends, fasteners, cylinders)\n  c += vec3f(5.0, 5.05, 5.15) * overhead_box(d, -0.05, 0.08, 0.95, 0.34, 0.09);\n  // Tall front-left warm key light wall spanning across the horizon\n  c += vec3f(3.85, 3.74, 3.58) * grad_softbox(d, -1.82, 0.14, 0.38, 0.48, 0.09, 0.25, 0.35);\n  // Front-right sculpted cool fill card (deliberately lower than key so adjacent faces separate cleanly)\n  c += vec3f(1.15, 1.22, 1.32) * grad_softbox(d, 0.62, -0.18, 0.40, 0.32, 0.11, -0.22, 0.28);\n  // Back-left lower-horizon bounce card (keeps vertical faces luminous from rear/left orbits)\n  c += vec3f(1.05, 1.11, 1.20) * grad_softbox(d, 2.38, -0.18, 0.38, 0.30, 0.11, 0.20, 0.25);\n  // Crisp cool rim strips on opposite back corners for sharp silver edge definition\n  c += vec3f(4.0, 4.45, 5.20) * softbox(d, 1.00, 0.36, 0.13, 0.44, 0.045);\n  c += vec3f(2.8, 3.15, 3.85) * softbox(d, 2.52, 0.34, 0.13, 0.40, 0.045);\n  c += vec3f(1.25, 1.28, 1.33) * horizon_line(d);\n  return c;\n}\n\n// The direction a cubemap lookup sends to texel (u, v) (each -1..1, u along\n// a row, v down the rows) of face `face` (+X, -X, +Y, -Y, +Z, -Z): the\n// inverse of the Vulkan / WebGPU / Metal face selection (major axis ma, then\n// u = sc / |ma|, v = tc / |ma|), so `textureSampleLevel(env, samp, d, lod)`\n// reads back what was written for `d`, whatever way is up.\nfn cube_dir(face: u32, u: f32, v: f32) -> vec3f {\n  switch face {\n    case 0u: { return normalize(vec3f(1.0, -v, -u)); }\n    case 1u: { return normalize(vec3f(-1.0, -v, u)); }\n    case 2u: { return normalize(vec3f(u, 1.0, v)); }\n    case 3u: { return normalize(vec3f(u, -1.0, -v)); }\n    case 4u: { return normalize(vec3f(u, -v, 1.0)); }\n    default: { return normalize(vec3f(-u, -v, -1.0)); }\n  }\n}\n\nfn radical_inverse(bits_in: u32) -> f32 {\n  var bits = bits_in;\n  bits = (bits << 16u) | (bits >> 16u);\n  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);\n  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);\n  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);\n  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);\n  return f32(bits) * 2.3283064365386963e-10;\n}\n\n@compute @workgroup_size(8, 8)\nfn build_env(@builtin(global_invocation_id) id: vec3u) {\n  if id.x >= params.width || id.y >= params.height || id.z >= 6u {\n    return;\n  }\n  let uv = (vec2f(id.xy) + 0.5) / vec2f(f32(params.width), f32(params.height)) * 2.0 - 1.0;\n  let n = cube_dir(id.z, uv.x, uv.y);\n  let rough = bitcast<f32>(params.rough_bits);\n\n  if rough <= 0.02 {\n    let col = eval_studio(n, params.preset);\n    textureStore(out_env, vec2i(id.xy), i32(id.z), vec4f(col, 1.0));\n    return;\n  }\n\n  let up = select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(n.z) > 0.99);\n  let tangent = normalize(cross(up, n));\n  let bitangent = cross(n, tangent);\n\n  let a = rough * rough;\n  let a2 = a * a;\n  let samples = 256u;\n  var acc = vec3f(0.0);\n  var wsum = 0.0;\n\n  for (var i = 0u; i < samples; i++) {\n    let u = (f32(i) + 0.5) / f32(samples);\n    let v = radical_inverse(i);\n    let phi = TAU * v;\n    let cos_h = sqrt((1.0 - u) / (1.0 + (a2 - 1.0) * u));\n    let sin_h = sqrt(max(0.0, 1.0 - cos_h * cos_h));\n    let h = tangent * (sin_h * cos(phi)) + bitangent * (sin_h * sin(phi)) + n * cos_h;\n    let l = normalize(2.0 * dot(n, h) * h - n);\n    let nl = dot(n, l);\n    if nl > 0.0 {\n      acc += eval_studio(l, params.preset) * nl;\n      wsum += nl;\n    }\n  }\n\n  let col = acc / max(wsum, 1e-4);\n  textureStore(out_env, vec2i(id.xy), i32(id.z), vec4f(col, 1.0));\n}\n";
// ../viewport/web/src/studio.ts
var STUDIO_PRESETS = [
	{
		id: 0,
		name: "Lightbox",
		dark: false,
		sunAz: -48,
		sunEl: 50,
		sunE: 3.7,
		exposure: .68,
		skyDiffuse: [
			1.95,
			2.02,
			2.12
		],
		floorBase: [
			.72,
			.73,
			.75
		]
	},
	{
		id: 1,
		name: "Dark Studio",
		dark: true,
		sunAz: -45,
		sunEl: 46,
		sunE: 3.5,
		exposure: .74,
		skyDiffuse: [
			.62,
			.68,
			.8
		],
		floorBase: [
			.011,
			.013,
			.018
		]
	},
	{
		id: 2,
		name: "Workshop",
		dark: false,
		sunAz: -40,
		sunEl: 54,
		sunE: 3.5,
		exposure: .68,
		skyDiffuse: [
			2.02,
			1.96,
			1.85
		],
		floorBase: [
			.52,
			.5,
			.47
		]
	}
];
var ENV_SIZE = 128;
var ENV_MIPS = 7;
var StudioEnv = class StudioEnv {
	texture;
	view;
	sampler;
	pipeline;
	uniformBuf;
	paramStride;
	constructor(device, pipeline) {
		this.pipeline = pipeline;
		const align = Math.max(device.limits?.minUniformBufferOffsetAlignment ?? 256, 16);
		this.paramStride = Math.ceil(16 / align) * align;
		this.texture = device.createTexture({
			label: "studio-hdr-ibl",
			size: [
				ENV_SIZE,
				ENV_SIZE,
				6
			],
			mipLevelCount: ENV_MIPS,
			format: "rgba16float",
			usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
		});
		this.view = this.texture.createView({
			dimension: "cube",
			arrayLayerCount: 6
		});
		this.sampler = device.createSampler({
			label: "studio-ibl-sampler",
			magFilter: "linear",
			minFilter: "linear",
			mipmapFilter: "linear",
			addressModeU: "clamp-to-edge",
			addressModeV: "clamp-to-edge",
			addressModeW: "clamp-to-edge"
		});
		this.uniformBuf = device.createBuffer({
			label: "studio-env-params",
			size: this.paramStride * ENV_MIPS,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
	}
	static async create(device, presetIndex = 0) {
		const mod = device.createShaderModule({
			label: "studio-env",
			code: studio_env_default
		});
		const pipeline = await device.createComputePipelineAsync({
			label: "build-studio-env",
			layout: "auto",
			compute: {
				module: mod,
				entryPoint: "build_env"
			}
		});
		const env = new StudioEnv(device, pipeline);
		env.rebuild(device, presetIndex);
		return env;
	}
	rebuild(device, presetIndex) {
		const tmpF = /* @__PURE__ */ new Float32Array(1);
		const tmpU = new Uint32Array(tmpF.buffer);
		const enc = device.createCommandEncoder({ label: "rebuild-studio-env" });
		for (let mip = 0; mip < ENV_MIPS; mip++) {
			const w = Math.max(1, ENV_SIZE >> mip);
			tmpF[0] = mip / 6;
			const offset = mip * this.paramStride;
			device.queue.writeBuffer(this.uniformBuf, offset, new Uint32Array([
				w,
				w,
				presetIndex,
				tmpU[0]
			]));
			const mipView = this.texture.createView({
				dimension: "2d-array",
				baseMipLevel: mip,
				mipLevelCount: 1,
				arrayLayerCount: 6
			});
			const bg = device.createBindGroup({
				layout: this.pipeline.getBindGroupLayout(0),
				entries: [{
					binding: 0,
					resource: {
						buffer: this.uniformBuf,
						offset,
						size: 16
					}
				}, {
					binding: 1,
					resource: mipView
				}]
			});
			const pass = enc.beginComputePass();
			pass.setPipeline(this.pipeline);
			pass.setBindGroup(0, bg);
			pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(w / 8), 6);
			pass.end();
		}
		device.queue.submit([enc.finish()]);
	}
};
// ../viewport/web/src/device.ts
/** A high-performance adapter's device, within the W3C baseline of 8 storage buffers a stage. */
async function openDevice() {
	if (!navigator.gpu) throw new Error("WebGPU is not available in this browser.");
	const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
	if (!adapter) throw new Error("No WebGPU adapter found.");
	const maxBuf = Math.min(adapter.limits.maxBufferSize, 0x80000000);
	const maxBind = Math.min(adapter.limits.maxStorageBufferBindingSize, 0x40000000);
	const requiredFeatures = Boolean(adapter.features?.has("timestamp-query")) ? ["timestamp-query"] : [];
	return adapter.requestDevice({
		requiredFeatures,
		requiredLimits: {
			maxBufferSize: maxBuf,
			maxStorageBufferBindingSize: maxBind,
			maxStorageBuffersPerShaderStage: 8,
			maxComputeWorkgroupStorageSize: 16384
		}
	});
}
/** Whether paints' registers are the group's on `device`: private ones, dynamically indexed, spill on Radeon. */
function sharesPaint(device) {
	return device.adapterInfo?.vendor === "amd";
}
/** Whether `fma` on `device` is truly fused (one rounding): the shaders take its `//F:` lines where it is, else `//D:`. */
async function probeFma(device) {
	const pairs = new Float32Array([
		1.0000001,
		1.0000001,
		3.2517391,
		2.6130875,
		0xffffff,
		1.0000001,
		.001,
		12345.678,
		-7.123456,
		9.876543,
		4097,
		4097,
		.1,
		.1,
		123456.79,
		-.0012345679
	]);
	const inBuf = device.createBuffer({
		size: 64,
		usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
	});
	device.queue.writeBuffer(inBuf, 0, pairs);
	const outBuf = device.createBuffer({
		size: 32,
		usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
	});
	const readBuf = device.createBuffer({
		size: 32,
		usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
	});
	const mod = device.createShaderModule({
		label: "fma-probe",
		code: `
    @group(0) @binding(0) var<storage, read> pairs: array<vec2f, 8>;
    @group(0) @binding(1) var<storage, read_write> lost: array<f32, 8>;
    @compute @workgroup_size(1) fn main() {
      for (var i = 0u; i < 8u; i++) {
        let a = pairs[i].x; let b = pairs[i].y;
        let p = bitcast<f32>(bitcast<u32>(a * b) ^ bitcast<u32>(lost[i]));
        lost[i] = fma(a, b, -p);
      }
    }
  `
	});
	const pipe = await device.createComputePipelineAsync({
		layout: "auto",
		compute: {
			module: mod,
			entryPoint: "main"
		}
	});
	const bg = device.createBindGroup({
		layout: pipe.getBindGroupLayout(0),
		entries: [{
			binding: 0,
			resource: { buffer: inBuf }
		}, {
			binding: 1,
			resource: { buffer: outBuf }
		}]
	});
	const enc = device.createCommandEncoder();
	const pass = enc.beginComputePass();
	pass.setPipeline(pipe);
	pass.setBindGroup(0, bg);
	pass.dispatchWorkgroups(1, 1, 1);
	pass.end();
	enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, 32);
	device.queue.submit([enc.finish()]);
	await readBuf.mapAsync(GPUMapMode.READ);
	const res = new Float32Array(readBuf.getMappedRange().slice(0));
	readBuf.unmap();
	inBuf.destroy();
	outBuf.destroy();
	readBuf.destroy();
	for (let i = 0; i < 8; i++) {
		const a = pairs[2 * i];
		const b = pairs[2 * i + 1];
		const exact = Math.fround(a * b - Math.fround(a * b));
		if (res[i] !== exact) return false;
	}
	return true;
}
// ../viewport/web/src/display.wgsl?raw
var display_default = "// WebGPU display composite + Temporal Super-Resolution (TAA) during motion:\n// compute pass writes ping-pong rgba8unorm history (a moving picture's dithered a level,\n// so 8 bits never stall on a smooth gradient; its alpha the samples it holds, `MAX_ACCUM`,\n// never shown: blit.wgsl) and, where a selection or arrows are drawn\n// over it (FLAG_WRITE_OUT), a full-resolution rgba8unorm output texture (0 storage writes\n// in fragment!), followed by a trivial 0-storage-buffer blit of whichever it wrote last.\n\nstruct DisplayUniform {\n  src_size: vec2u,\n  dst_size: vec2u,\n  selected_inst: i32,\n  flags: u32,       // bit 0: taa_active, bit 1: has_history, bit 2: has_floor, bit 3: redisplay_only, bit 4: has_selection, bit 5: rigid_motion\n  hist_w: u32,      // width of the active history region (= dst_size.x)\n  hist_h: u32,      // height of the active history region (= dst_size.y)\n  curr_r: vec4f,    // xyz = current right, w = aspect * lens_scale\n  curr_u: vec4f,    // xyz = current up,    w = lens_scale\n  curr_f: vec4f,    // xyz = current unjittered fwd, w = floor_z\n  eye_delta: vec4f, // xyz = curr_eye - prev_eye (computed in f64 on CPU), w = scene_eps\n  prev_r: vec4f,    // xyz = prev right, w = prev_aspect * prev_lens_scale\n  prev_u: vec4f,    // xyz = prev up,    w = prev_lens_scale\n  prev_f: vec4f,    // xyz = prev unjittered fwd, w = curr_eye.z\n  jitter_uv: vec4f, // xy = curr jitter in src px, zw = active history UV scale (dstW/texW, dstH/texH)\n  sum_at: u32,      // where a moving picture's shade put each pixel's `hit_of` (FLAG_FAST_META)\n  pad0: u32,\n  pad1: u32,\n  pad2: u32,\n}\n\n@group(0) @binding(0) var<uniform> disp: DisplayUniform;\n@group(0) @binding(1) var<storage, read> image_buf: array<u32>;\n@group(0) @binding(2) var<storage, read> gbuf: array<u32>;\n@group(0) @binding(3) var<storage, read> veil: array<u32>;\n// What surface each history texel holds, 4 bytes (`pack_meta`): read from the history, written for the next.\n@group(0) @binding(4) var prev_meta: texture_2d<u32>;\n@group(0) @binding(5) var curr_meta: texture_storage_2d<r32uint, write>;\n@group(0) @binding(6) var prev_hist: texture_2d<f32>;\n@group(0) @binding(7) var curr_hist: texture_storage_2d<rgba8unorm, write>;\n@group(0) @binding(8) var out_tex: texture_storage_2d<rgba8unorm, write>;\n@group(0) @binding(9) var<storage, read> selected_bits: array<u32>;\n// Per instance, three rows `[M | t]` taking a point it shows now (relative to the eye now) to\n// where it was in the history (relative to the eye then), worked in f64 on the CPU\n// (nav.ts `rigidMotion`); `|t.x| > 1e30`: it does not move rigidly. Read only with FLAG_RIGID_MOTION.\n@group(0) @binding(10) var<storage, read> motion: array<vec4f>;\n// The history's own bilinear filter, where all four texels of a footprint are the surface's.\n@group(0) @binding(11) var hist_samp: sampler;\n\nconst UNFINISHED: u32 = 4u;\nconst UNSURE_HIT: i32 = 1 << 30;\nconst VEIL_EXIT: i32 = 1 << 29;\nconst VEIL_FLAGS: i32 = UNSURE_HIT | VEIL_EXIT;\nconst FLAG_TAA: u32 = 1u;\nconst FLAG_HAS_HIST: u32 = 2u;\nconst FLAG_HAS_FLOOR: u32 = 4u;\nconst FLAG_REDISPLAY: u32 = 8u;\nconst FLAG_HAS_SEL: u32 = 16u;\nconst FLAG_RIGID_MOTION: u32 = 32u;\n// The shade wrote each pixel's `hit_of` at `sum_at` (lit/shade.wgsl `//W:`, sample 0).\nconst FLAG_FAST_META: u32 = 64u;\n// Something is drawn over the picture (a selection, arrows), or it is read back: `out_tex` is written.\nconst FLAG_WRITE_OUT: u32 = 128u;\n// Native HiDPI/5K tile write: copies interior `(pad1.x, pad1.y) + id` from `image_buf` directly\n// into `(pad0.x, pad0.y) + id` of `out_tex` without touching moving TAA history.\nconst FLAG_TILE_WRITE: u32 = 256u;\n// The low half of the instance word holds instance + 1. The next frame uses the high half.\nconst FLAG_PACKED_HITS: u32 = 512u;\nconst INST_FLOOR: i32 = -2;\n// An image word's alpha where the ray ran out of rounds before its answer (lit/shade.wgsl): its colour is of what was\n// found behind. Not a surface to blend or keep: shown only where there is no earlier picture of the place.\nconst STAND_IN: u32 = 1u;\n\nfn clamped(p: vec2i) -> u32 {\n  let q = clamp(p, vec2i(0), vec2i(i32(disp.src_size.x) - 1, i32(disp.src_size.y) - 1));\n  return u32(q.y) * disp.src_size.x + u32(q.x);\n}\n\nfn decode_rgb(c: u32) -> vec3f {\n  return vec3f(f32(c & 255u), f32((c >> 8u) & 255u), f32((c >> 16u) & 255u)) / 255.0;\n}\n\n// What is shown of a place no ray and no earlier picture has an answer for: what lies behind it.\nfn stand_in(p: vec2i) -> vec3f {\n  return decode_rgb(image_buf[clamped(p)]);\n}\n\nfn sample_img_fill(p: vec2i) -> vec4f {\n  var sum = vec3f(0.0);\n  var cnt = 0.0;\n  let c0 = image_buf[clamped(p + vec2i(-1, 0))];\n  if (c0 >> 24u) > STAND_IN { sum += decode_rgb(c0); cnt += 1.0; }\n  let c1 = image_buf[clamped(p + vec2i(1, 0))];\n  if (c1 >> 24u) > STAND_IN { sum += decode_rgb(c1); cnt += 1.0; }\n  let c2 = image_buf[clamped(p + vec2i(0, -1))];\n  if (c2 >> 24u) > STAND_IN { sum += decode_rgb(c2); cnt += 1.0; }\n  let c3 = image_buf[clamped(p + vec2i(0, 1))];\n  if (c3 >> 24u) > STAND_IN { sum += decode_rgb(c3); cnt += 1.0; }\n  if cnt > 0.0 {\n    return vec4f(sum / cnt, 1.0);\n  }\n  let d0 = image_buf[clamped(p + vec2i(-1, -1))];\n  if (d0 >> 24u) > STAND_IN { sum += decode_rgb(d0); cnt += 1.0; }\n  let d1 = image_buf[clamped(p + vec2i(1, -1))];\n  if (d1 >> 24u) > STAND_IN { sum += decode_rgb(d1); cnt += 1.0; }\n  let d2 = image_buf[clamped(p + vec2i(-1, 1))];\n  if (d2 >> 24u) > STAND_IN { sum += decode_rgb(d2); cnt += 1.0; }\n  let d3 = image_buf[clamped(p + vec2i(1, 1))];\n  if (d3 >> 24u) > STAND_IN { sum += decode_rgb(d3); cnt += 1.0; }\n  if cnt > 0.0 {\n    return vec4f(sum / cnt, 1.0);\n  }\n  return vec4f(0.0, 0.0, 0.0, 0.0);\n}\n\n// (An unfinished pixel's colour has alpha `STAND_IN` at most: lit/shade.wgsl.\n// Never decode stale RGB bytes from image_buf when alpha is 0 because movingScale changes\n// image_buf's row stride across frames, turning stale reads into horizontal stripes or ghosts.)\nfn sample_img_valid(p: vec2i) -> vec4f {\n  let c = image_buf[clamped(p)];\n  if (c >> 24u) > STAND_IN {\n    return vec4f(decode_rgb(c), 1.0);\n  }\n  return sample_img_fill(p);\n}\n\n// Lightweight cross-tap color read for variance clipping (falls back to valid footprint RGB).\nfn sample_img_fast(p: vec2i, fallback: vec3f) -> vec3f {\n  let c = image_buf[clamped(p)];\n  return select(fallback, decode_rgb(c), (c >> 24u) > STAND_IN);\n}\n\n// (A clear body's front face keys a pixel's history only where nothing solid shows through\n// it, or it hides most of what does: a solid behind clear glass keeps its own parallax.\n// lit/shade.wgsl `src_meta`, as written for FLAG_FAST_META.)\nconst VEIL_KEY_TINT: f32 = 0.5;\n\nfn hit_of(p: vec2i) -> vec2u {\n  let i = clamped(p);\n  if (disp.flags & FLAG_FAST_META) != 0u {\n    return hit_fast(p);\n  }\n  let flags = gbuf[8u * i + 6u];\n  if (flags & UNFINISHED) != 0u {\n    return vec2u(bitcast<u32>(1e30), bitcast<u32>(-1));\n  }\n  var t = bitcast<f32>(gbuf[8u * i]);\n  var inst = bitcast<i32>(gbuf[8u * i + 4u]);\n  if (flags & 1u) != 0u {\n    let vt = bitcast<f32>(veil[8u * i + 3u]);\n    let vinst_raw = bitcast<i32>(veil[8u * i + 7u]);\n    let tint = bitcast<vec3f>(vec3u(veil[8u * i + 4u], veil[8u * i + 5u], veil[8u * i + 6u]));\n    if vinst_raw >= 0 && (inst < 0 || (vt < t && max(tint.x, max(tint.y, tint.z)) < VEIL_KEY_TINT)) {\n      t = vt;\n      inst = vinst_raw & ~VEIL_FLAGS;\n    }\n  }\n  if inst < 0 {\n    t = 1e30;\n  }\n  return vec2u(bitcast<u32>(t), bitcast<u32>(inst));\n}\n\n// Lightweight 2-word fast hit read for moving TAA (avoids inlining gbuf+veil fallback).\nfn hit_fast(p: vec2i) -> vec2u {\n  let b = disp.sum_at + 2u * clamped(p);\n  let key = image_buf[b + 1u];\n  return vec2u(image_buf[b], select(key, (key & 65535u) - 1u, (disp.flags & FLAG_PACKED_HITS) != 0u));\n}\n\n// Fast-path source hit metadata (reads the 2-word fast table directly when FLAG_FAST_META is set).\nfn hit_at(p: vec2i) -> vec2u {\n  if (disp.flags & FLAG_FAST_META) != 0u {\n    return hit_fast(p);\n  }\n  return hit_of(p);\n}\n\nfn is_selected(inst: i32) -> bool {\n  if (disp.flags & FLAG_HAS_SEL) == 0u || inst < 0 {\n    return false;\n  }\n  let word = u32(inst) >> 5u;\n  return word < arrayLength(&selected_bits) && (selected_bits[word] & (1u << (u32(inst) & 31u))) != 0u;\n}\n\nfn selected_at(p: vec2i) -> bool {\n  if (disp.flags & FLAG_HAS_SEL) == 0u {\n    return false;\n  }\n  let i = clamped(p);\n  let flags = gbuf[8u * i + 6u];\n  if (flags & UNFINISHED) != 0u {\n    return false;\n  }\n  if is_selected(bitcast<i32>(gbuf[8u * i + 4u])) {\n    return true;\n  }\n  if (flags & 1u) != 0u {\n    let inst = bitcast<i32>(veil[8u * i + 7u]);\n    return inst >= 0 && is_selected(inst & ~VEIL_FLAGS);\n  }\n  return false;\n}\n\n// The outline is two display pixels wide even when navigation lowers the render\n// resolution. Use the same pixel centres and jitter as the image and picking.\nfn selection_sample(p: vec2f, ratio: vec2f, dx: i32, dy: i32) -> vec2i {\n  return vec2i(floor(p + vec2f(vec2i(dx, dy)) * ratio + 0.5));\n}\n\nfn apply_selection(color: vec3f, nearest_src: vec2i, p: vec2f, ratio: vec2f) -> vec3f {\n  if (disp.flags & FLAG_HAS_SEL) == 0u {\n    return color;\n  }\n  let c_idx = clamped(nearest_src);\n  if (gbuf[8u * c_idx + 6u] & UNFINISHED) != 0u {\n    return color;\n  }\n  let is_1d = disp.src_size.x <= 1u || disp.src_size.y <= 1u;\n  // At 1:1, centre the moving outline on the display pixel between the\n  // jittered rays. The nearest ray still picks the part.\n  let native_taa = (disp.flags & FLAG_TAA) != 0u && all(disp.src_size == disp.dst_size) && !is_1d;\n  let offset = select(vec2f(0.0), p - vec2f(nearest_src), native_taa);\n  let sx = vec2i(select(-1, 1, offset.x > 0.0), 0);\n  let sy = vec2i(0, select(-1, 1, offset.y > 0.0));\n  let inside = selected_at(nearest_src);\n  if inside {\n    if is_1d {\n      return mix(color, vec3f(0.18, 0.56, 0.96), 0.48);\n    }\n    if !native_taa || (selected_at(nearest_src + sx) && selected_at(nearest_src + sy) && selected_at(nearest_src + sx + sy)) {\n      return color;\n    }\n  }\n  // Probe every other display pixel before gathering the full mask.\n  var near_sel = is_1d || inside;\n  for (var y = -2; y <= 2 && !near_sel; y += 2) {\n    for (var x = -2; x <= 2; x += 2) {\n      if (x != 0 || y != 0) && selected_at(selection_sample(p, ratio, x, y)) {\n        near_sel = true;\n        break;\n      }\n    }\n  }\n  if !near_sel {\n    return color;\n  }\n  var srow: array<u32, 7>;\n  var frow: array<u32, 7>;\n  for (var ry = 0; ry < 7; ry++) {\n    var sb = 0u;\n    var fb = 0u;\n    for (var rx = 0; rx < 7; rx++) {\n      let q = selection_sample(p, ratio, rx - 3, ry - 3);\n      if (gbuf[8u * clamped(q) + 6u] & UNFINISHED) == 0u {\n        fb |= 1u << u32(rx);\n        if selected_at(q) {\n          sb |= 1u << u32(rx);\n        }\n      }\n    }\n    srow[ry] = sb;\n    frow[ry] = fb;\n  }\n  var sel_w = 0.0;\n  var tot_w = 0.0;\n  for (var dy = -2; dy <= 2; dy++) {\n    let r = dy + 3;\n    let sr = srow[r];\n    let fr = frow[r];\n    let su = srow[r - 1];\n    let sd = srow[r + 1];\n    for (var dx = -2; dx <= 2; dx++) {\n      let b = u32(dx + 3);\n      if ((fr >> b) & 1u) == 0u {\n        continue;\n      }\n      let d = vec2f(f32(dx), f32(dy)) - offset;\n      let w = exp(-0.42 * dot(d, d));\n      tot_w += w;\n      if ((sr >> b) & 1u) != 0u {\n        let solid = is_1d\n          || ((((sr >> (b - 1u)) | (sr >> (b + 1u))) & 1u) != 0u\n          && (((su >> b) | (sd >> b)) & 1u) != 0u);\n        if solid {\n          sel_w += w;\n        }\n      }\n    }\n  }\n  let g = select(0.0, sel_w / tot_w, tot_w > 1e-5);\n  var out = color;\n  if g > 0.02 {\n    let lum = dot(color, vec3f(0.2126, 0.7152, 0.0722));\n    let accent = mix(vec3f(0.26, 0.64, 1.0), vec3f(0.08, 0.44, 0.92), smoothstep(0.22, 0.68, lum));\n    let core = smoothstep(0.06, 0.22, g);\n    let casing = smoothstep(0.02, 0.08, g) * (1.0 - core) * 0.72;\n    if casing > 1e-4 {\n      let rim = select(vec3f(0.96, 0.98, 1.0), vec3f(0.04, 0.06, 0.10), lum > 0.38);\n      out = mix(out, rim, casing);\n    }\n    if core > 1e-4 {\n      out = mix(out, accent, core * 0.96);\n    }\n  }\n  // Paint only the fraction outside the selection. The four bracketing\n  // rays are already in the mask, centred at column and row 3.\n  if !native_taa { return out; }\n  let x = u32(3 + sx.x);\n  let y = 3 + sy.y;\n  // An unfinished neighbour says nothing about the boundary. Keep it on\n  // the centre ray's side so a missing sample cannot paint a blue speck.\n  let row0 = srow[3] | select(0u, ~frow[3], inside);\n  let row1 = srow[y] | select(0u, ~frow[y], inside);\n  let a = mix(f32((row0 >> 3u) & 1u), f32((row0 >> x) & 1u), abs(offset.x));\n  let b = mix(f32((row1 >> 3u) & 1u), f32((row1 >> x) & 1u), abs(offset.x));\n  return mix(out, color, mix(a, b, abs(offset.y)));\n}\n\nfn rgb_to_ycocg(c: vec3f) -> vec3f {\n  let co = c.r - c.b;\n  let t = c.b + co * 0.5;\n  let cg = c.g - t;\n  let y = t + cg * 0.5;\n  return vec3f(y, co, cg);\n}\n\nfn ycocg_to_rgb(ycc: vec3f) -> vec3f {\n  let t = ycc.x - ycc.z * 0.5;\n  let g = ycc.z + t;\n  let b = t - ycc.y * 0.5;\n  let r = b + ycc.y;\n  return vec3f(r, g, b);\n}\n\n// Ray-to-AABB clip from `center` towards `dst`, preserving chroma on metallic highlights.\nfn clip_aabb(aabb_min: vec3f, aabb_max: vec3f, center: vec3f, dst: vec3f) -> vec3f {\n  let d = dst - center;\n  let eps = vec3f(1e-6);\n  let t_lo = (aabb_min - center) / select(d, eps, abs(d) < eps);\n  let t_hi = (aabb_max - center) / select(d, eps, abs(d) < eps);\n  let t_exit = max(t_lo, t_hi);\n  var t = 1.0;\n  if abs(d.x) >= 1e-6 { t = min(t, t_exit.x); }\n  if abs(d.y) >= 1e-6 { t = min(t, t_exit.y); }\n  if abs(d.z) >= 1e-6 { t = min(t, t_exit.z); }\n  return center + d * clamp(t, 0.0, 1.0);\n}\n\nfn pixel_ray(id: vec2u) -> vec3f {\n  let ndc_x = (2.0 * (f32(id.x) + 0.5) / f32(disp.dst_size.x) - 1.0) * disp.curr_r.w;\n  let ndc_y = (1.0 - 2.0 * (f32(id.y) + 0.5) / f32(disp.dst_size.y)) * disp.curr_u.w;\n  return normalize(disp.curr_f.xyz + disp.curr_r.xyz * ndc_x + disp.curr_u.xyz * ndc_y);\n}\n\nfn floor_hit_t(d: vec3f) -> f32 {\n  if (disp.flags & FLAG_HAS_FLOOR) != 0u && d.z < -1e-4 {\n    let ft = (disp.curr_f.w - disp.prev_f.w) / d.z;\n    if ft > 0.0 && ft < 1e7 {\n      return ft;\n    }\n  }\n  return 1e30;\n}\n\n// Two of this frame's surfaces (`surface_at`) the same: one instance, at about one depth.\nfn same_surface(a: vec2u, b: vec2u) -> bool {\n  let ia = bitcast<i32>(a.y);\n  if ia != bitcast<i32>(b.y) {\n    return false;\n  }\n  if ia < 0 && ia != INST_FLOOR {\n    return true;\n  }\n  let ta = bitcast<f32>(a.x);\n  let tb = bitcast<f32>(b.x);\n  return abs(ta - tb) <= max(0.05 * max(ta, tb), disp.eye_delta.w * 250.0);\n}\n\n// This frame's surface at source pixel `p` (depth, instance), using precomputed floor distance `ft`.\nfn surface_at_ft(p: vec2i, ft: f32) -> vec2u {\n  let h = select(hit_of(p), hit_fast(p), (disp.flags & FLAG_FAST_META) != 0u);\n  if bitcast<i32>(h.y) < 0 && ft < 1e29 {\n    return vec2u(bitcast<u32>(ft), bitcast<u32>(INST_FLOOR));\n  }\n  return h;\n}\n\n// Moving-path surface test using the 2-word fast table directly (zero gbuf/veil register bloat).\nfn same_fast_surface(p: vec2i, ft: f32, ref_surf: vec2u) -> bool {\n  let h = hit_fast(p);\n  let s = select(h, vec2u(bitcast<u32>(ft), bitcast<u32>(INST_FLOOR)), bitcast<i32>(h.y) < 0 && ft < 1e29);\n  return same_surface(s, ref_surf);\n}\n\n// This frame's colour of surface `near` over the 2x2 source footprint round a display pixel:\n// its taps' bilinear weights `w`, over the taps that show `near` alone, so a silhouette just\n// revealed (no history) is as sharp as the source draws it, never bled with what is behind.\nfn edge_aware(i0: vec2i, w: vec4f, c00: vec3f, c10: vec3f, c01: vec3f, c11: vec3f, near: vec2u, ft: f32, nearest: vec3f) -> vec3f {\n  let hi = vec2i(disp.src_size) - vec2i(1);\n  var sum = vec3f(0.0);\n  var ws = 0.0;\n  if w.x > 0.0 && same_surface(surface_at_ft(clamp(i0, vec2i(0), hi), ft), near) {\n    sum += c00 * w.x;\n    ws += w.x;\n  }\n  if w.y > 0.0 && same_surface(surface_at_ft(clamp(i0 + vec2i(1, 0), vec2i(0), hi), ft), near) {\n    sum += c10 * w.y;\n    ws += w.y;\n  }\n  if w.z > 0.0 && same_surface(surface_at_ft(clamp(i0 + vec2i(0, 1), vec2i(0), hi), ft), near) {\n    sum += c01 * w.z;\n    ws += w.z;\n  }\n  if w.w > 0.0 && same_surface(surface_at_ft(clamp(i0 + vec2i(1, 1), vec2i(0), hi), ft), near) {\n    sum += c11 * w.w;\n    ws += w.w;\n  }\n  return select(nearest, sum / max(ws, 1e-6), ws > 1e-6);\n}\n\n// A surface (depth, instance) as the history keeps it, in one word: the depth's top 16 bits\n// (bfloat16: its whole range, within 0.8%, well inside the 5% a match allows) and the\n// instance's 16 (mod 65533; 0xfffe the floor, 0xffff nothing).\nconst META_FLOOR: u32 = 0xfffeu;\nconst META_NONE: u32 = 0xffffu;\nfn pack_meta(surf: vec2u) -> u32 {\n  let inst = bitcast<i32>(surf.y);\n  let inst_u = select(select(META_NONE, META_FLOOR, inst == INST_FLOOR), u32(inst) % 65533u, inst >= 0);\n  return (surf.x & 0xffff0000u) | inst_u;\n}\nfn unpack_meta(packed: u32) -> vec2u {\n  let lo = packed & 0xffffu;\n  let inst = select(i32(lo), select(-1, INST_FLOOR, lo == META_FLOOR), lo >= META_FLOOR);\n  return vec2u(packed & 0xffff0000u, bitcast<u32>(inst));\n}\nfn load_meta(p: vec2i) -> vec2u {\n  return unpack_meta(textureLoad(prev_meta, p, 0).x);\n}\nfn store_meta(p: vec2u, surf: vec2u) {\n  textureStore(curr_meta, vec2i(p), vec4u(pack_meta(surf), 0u, 0u, 0u));\n}\n\nfn meta_matches(pt: f32, pinst: i32, reproj_inst: i32, expected_t: f32, depth_tol: f32) -> bool {\n  if reproj_inst >= 0 {\n    // (The history keeps an instance mod 65533: `pack_meta`.)\n    return pinst == i32(u32(reproj_inst) % 65533u) && abs(pt - expected_t) <= depth_tol;\n  }\n  if reproj_inst == INST_FLOOR {\n    return pinst == INST_FLOOR && abs(pt - expected_t) <= 0.1 * expected_t;\n  }\n  return pinst < 0 && pinst != INST_FLOOR;\n}\n\n// The history keeps each pixel's colour and, in `.a`, how many samples it holds (of MAX_ACCUM):\n// a resting picture's, all of them. While the camera is still, jittered rays landing inside the\n// display pixel accumulate unconditionally (converging to multi-sample AA without silhouette\n// shimmer); while moving, history weight is capped so speculars and shadows stay responsive.\nconst MAX_ACCUM: f32 = 24.0;\n// A moving history's weight is capped by how far the picture moved under the pixel: fast\n// (>= 4.5 display px a frame) it tracks; slow (<= 0.75) it holds still, a thin edge the most.\nconst MAX_HIST_W_FAST: f32 = 4.2;\nconst MAX_HIST_W_SLOW: f32 = 8.0;\nconst MAX_HIST_W_SLOW_EDGE: f32 = 10.0;\n// At 1:1 every pixel has a ray of its own. A longer history smears fine\n// detail across a turn. Keep some extra history when moving slowly for shadows.\nconst MAX_HIST_W_NATIVE: f32 = 2.0;\n// How many standard deviations of the source's neighbourhood a moving history may stray from\n// its mean (variance clipping, Salvi 2016), beyond the 2x2 footprint's own extremes.\nconst CLIP_GAMMA: f32 = 1.25;\n// At a silhouette, the same of the taps showing the history's own surface alone, a little\n// wider (one tap has no spread of its own: at least `EDGE_SIGMA_FLOOR`).\nconst EDGE_CLIP_GAMMA: f32 = 1.55;\nconst EDGE_SIGMA_FLOOR: vec3f = vec3f(0.015, 0.008, 0.008);\n\n// This frame's surface at source pixel `p` (depth, instance), the floor's under the display\n// pixel's ray `d` where no solid shows.\nfn surface_at(p: vec2i, d: vec3f) -> vec2u {\n  let h = hit_at(p);\n  if bitcast<i32>(h.y) < 0 {\n    let ft = floor_hit_t(d);\n    if ft < 1e29 {\n      return vec2u(bitcast<u32>(ft), bitcast<u32>(INST_FLOOR));\n    }\n  }\n  return h;\n}\n\n// Where the history saw surface `surf` along the display pixel's ray `d`: its place in the\n// history (`uv`), the 2x2 texels round it (`p0`, `pf`), and which of them are this surface's\n// (`ok`, bit k: texel (k & 1, k >> 1); 0: none, or out of the history).\nstruct Reproj {\n  uv: vec2f,\n  p0: vec2i,\n  pf: vec2f,\n  ok: u32,\n}\n\nfn reproject(d: vec3f, surf: vec2u) -> Reproj {\n  var r = Reproj(vec2f(0.0), vec2i(0), vec2f(0.0), 0u);\n  let t = bitcast<f32>(surf.x);\n  let inst = bitcast<i32>(surf.y);\n  var p_prev = select(d, disp.eye_delta.xyz + d * t, t < 1e29);\n  var rigid = true;\n  if (disp.flags & FLAG_RIGID_MOTION) != 0u && inst >= 0 {\n    // Parts moved since the history: carry the point back by its own instance's motion.\n    let at = 3u * u32(inst);\n    rigid = at + 2u < arrayLength(&motion);\n    if rigid {\n      let m0 = motion[at];\n      let m1 = motion[at + 1u];\n      let m2 = motion[at + 2u];\n      let p = d * t;\n      rigid = abs(m0.w) <= 1e30;\n      p_prev = vec3f(dot(m0.xyz, p) + m0.w, dot(m1.xyz, p) + m1.w, dot(m2.xyz, p) + m2.w);\n    }\n  }\n  let pz = select(-1.0, dot(p_prev, disp.prev_f.xyz), rigid);\n  if pz <= 1e-4 {\n    return r;\n  }\n  let prev_ndc = vec2f(dot(p_prev, disp.prev_r.xyz) / (pz * disp.prev_r.w), dot(p_prev, disp.prev_u.xyz) / (pz * disp.prev_u.w));\n  r.uv = vec2f(prev_ndc.x * 0.5 + 0.5, 0.5 - prev_ndc.y * 0.5);\n  if !(all(r.uv > vec2f(0.0)) && all(r.uv < vec2f(1.0))) {\n    return r;\n  }\n  // Strict instance + depth validation over the 2x2 bilinear history footprint.\n  let expected_t = select(1e30, length(p_prev), t < 1e29);\n  let depth_tol = max(0.05 * expected_t, disp.eye_delta.w * 250.0);\n  let ppx = r.uv * vec2f(disp.dst_size) - 0.5;\n  r.p0 = vec2i(floor(ppx));\n  r.pf = clamp(ppx - vec2f(r.p0), vec2f(0.0), vec2f(1.0));\n  let dst_max = vec2i(i32(disp.hist_w) - 1, i32(disp.hist_h) - 1);\n  for (var k = 0u; k < 4u; k++) {\n    let pq = clamp(r.p0 + vec2i(i32(k & 1u), i32(k >> 1u)), vec2i(0), dst_max);\n    let pm = load_meta(pq);\n    if meta_matches(bitcast<f32>(pm.x), bitcast<i32>(pm.y), inst, expected_t, depth_tol) {\n      r.ok |= 1u << k;\n    }\n  }\n  return r;\n}\n\n// The history at texel position `p` (in texels of the active region), filtered.\nfn hist_at(p: vec2f, inv: vec2f) -> vec4f {\n  return textureSampleLevel(prev_hist, hist_samp, p * inv, 0.0);\n}\n\n// What the history holds of the surface `r` found, colour and weight (`.a`), or `.a` < 0: none.\n// (`is_sky`: the backdrop, a smooth gradient, its footprint's bilinear blend in one fetch.)\nfn history_of(r: Reproj, is_sky: bool) -> vec4f {\n  let dst_max = vec2i(i32(disp.hist_w) - 1, i32(disp.hist_h) - 1);\n  if is_sky && r.ok == 15u && all(r.p0 >= vec2i(0)) && all(r.p0 + vec2i(1) <= dst_max) {\n    return textureSampleLevel(prev_hist, hist_samp, r.uv * disp.jitter_uv.zw, 0.0);\n  }\n  if r.ok == 15u && all(r.p0 >= vec2i(1)) && all(r.p0 + vec2i(2) <= dst_max) {\n    // Inside a surface, away from the history's edge: Catmull-Rom in five bilinear taps\n    // (Jimenez 2016), so a history resampled every frame of an orbit is not blurred again\n    // each time. The cubic overshoots: the result is held to its own five taps' extremes (the\n    // outer taps' weights are negative, so it never leans toward what lies past a silhouette).\n    let inv = 1.0 / vec2f(textureDimensions(prev_hist));\n    let f = r.pf;\n    let f2 = f * f;\n    let f3 = f2 * f;\n    let w0 = -0.5 * f3 + f2 - 0.5 * f;\n    let w1 = 1.5 * f3 - 2.5 * f2 + 1.0;\n    let w2 = -1.5 * f3 + 2.0 * f2 + 0.5 * f;\n    let w3 = 0.5 * f3 - 0.5 * f2;\n    let w12 = w1 + w2;\n    let c = vec2f(r.p0) + 0.5;\n    let t12 = c + w2 / w12;\n    let t0 = c - 1.0;\n    let t3 = c + 2.0;\n    let ta = hist_at(vec2f(t12.x, t0.y), inv);\n    let tb = hist_at(vec2f(t0.x, t12.y), inv);\n    let tm = hist_at(t12, inv);\n    let te = hist_at(vec2f(t3.x, t12.y), inv);\n    let tg = hist_at(vec2f(t12.x, t3.y), inv);\n    let wsum = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;\n    let cr = (ta * (w12.x * w0.y) + tb * (w0.x * w12.y) + tm * (w12.x * w12.y) + te * (w3.x * w12.y) + tg * (w12.x * w3.y)) / max(wsum, 1e-6);\n    return clamp(cr, min(min(ta, tb), min(tm, min(te, tg))), max(max(ta, tb), max(tm, max(te, tg))));\n  }\n  // A silhouette, or the history's edge: the texels of this surface alone, weighted as a\n  // bilinear tap would.\n  var sum = vec4f(0.0);\n  var w_sum = 0.0;\n  for (var k = 0u; k < 4u; k++) {\n    if (r.ok & (1u << k)) != 0u {\n      let pq = clamp(r.p0 + vec2i(i32(k & 1u), i32(k >> 1u)), vec2i(0), dst_max);\n      let w = select(1.0 - r.pf.x, r.pf.x, (k & 1u) != 0u) * select(1.0 - r.pf.y, r.pf.y, k >= 2u);\n      sum += textureLoad(prev_hist, pq, 0) * w;\n      w_sum += w;\n    }\n  }\n  if w_sum <= 1e-4 {\n    return vec4f(-1.0);\n  }\n  return sum / w_sum;\n}\n\n@compute @workgroup_size(8, 8)\nfn composite(@builtin(global_invocation_id) id: vec3u) {\n  if id.x >= disp.dst_size.x || id.y >= disp.dst_size.y {\n    return;\n  }\n  if (disp.flags & FLAG_TILE_WRITE) != 0u {\n    let src_p = vec2i(id.xy) + vec2i(i32(disp.pad1 & 0xffffu), i32(disp.pad1 >> 16u));\n    let dst_p = vec2i(id.xy) + vec2i(i32(disp.pad0 & 0xffffu), i32(disp.pad0 >> 16u));\n    let s = sample_img_valid(src_p);\n    let c = select(stand_in(src_p), s.rgb, s.a > 0.0);\n    textureStore(out_tex, dst_p, vec4f(apply_selection(c, src_p, vec2f(src_p), vec2f(1.0)), 1.0));\n    return;\n  }\n  let ratio = vec2f(disp.src_size) / vec2f(disp.dst_size);\n  let p_center = (vec2f(id.xy) + 0.5) * ratio;\n  let p_unjit = p_center - 0.5 - disp.jitter_uv.xy;\n  // Match floor(x + 0.5) tie-breaking with JS Math.round() and f >= 0.5 so color, metadata,\n  // and pick() always agree on exact midpoints.\n  let nearest_src = clamp(vec2i(floor(p_unjit + 0.5)), vec2i(0), vec2i(disp.src_size) - vec2i(1));\n\n  // Fast selection-only re-composite from the latest resolved history without altering history.\n  if (disp.flags & FLAG_REDISPLAY) != 0u {\n    let base = textureLoad(prev_hist, vec2i(id.xy), 0).rgb;\n    textureStore(out_tex, vec2i(id.xy), vec4f(apply_selection(base, nearest_src, p_unjit, ratio), 1.0));\n    return;\n  }\n\n  // Non-TAA path (full-res rest samples or initial fallback): exact pass-through + seed history.\n  if (disp.flags & FLAG_TAA) == 0u {\n    let p = p_center - 0.5;\n    let i0 = vec2i(floor(p));\n    let f = p - floor(p);\n    let s00 = sample_img_valid(i0);\n    var c = s00.rgb;\n    var valid = s00.a > 0.0;\n    if any(f != vec2f(0.0)) {\n      let s10 = sample_img_valid(i0 + vec2i(1, 0));\n      let s01 = sample_img_valid(i0 + vec2i(0, 1));\n      let s11 = sample_img_valid(i0 + vec2i(1, 1));\n      let w00 = (1.0 - f.x) * (1.0 - f.y) * s00.a;\n      let w10 = f.x * (1.0 - f.y) * s10.a;\n      let w01 = (1.0 - f.x) * f.y * s01.a;\n      let w11 = f.x * f.y * s11.a;\n      let ws = w00 + w10 + w01 + w11;\n      if ws > 0.0 {\n        c = (s00.rgb * w00 + s10.rgb * w10 + s01.rgb * w01 + s11.rgb * w11) / ws;\n        valid = true;\n      } else {\n        valid = false;\n      }\n    }\n    if !valid {\n      if (disp.flags & FLAG_HAS_HIST) != 0u {\n        c = textureLoad(prev_hist, vec2i(id.xy), 0).rgb;\n      } else {\n        c = stand_in(nearest_src);\n      }\n    }\n    // (Weight 1, all of MAX_ACCUM: a resting picture is the whole of what the history holds.)\n    textureStore(curr_hist, vec2i(id.xy), vec4f(c, select(1.0 / 255.0, 1.0, valid)));\n    store_meta(id.xy, surface_at(nearest_src, pixel_ray(id.xy)));\n    if (disp.flags & FLAG_WRITE_OUT) != 0u {\n      textureStore(out_tex, vec2i(id.xy), vec4f(apply_selection(c, nearest_src, p_unjit, ratio), 1.0));\n    }\n    return;\n  }\n\n  // Moving Temporal Super-Resolution: read the 4 enclosing source pixels once (bilinear\n  // fallback + tight 2x2 YCoCg clamp + nearest sample).\n  let i0 = vec2i(floor(p_unjit));\n  let f = p_unjit - vec2f(i0);\n  let s00 = sample_img_valid(i0);\n  let s10 = sample_img_valid(i0 + vec2i(1, 0));\n  let s01 = sample_img_valid(i0 + vec2i(0, 1));\n  let s11 = sample_img_valid(i0 + vec2i(1, 1));\n  let any_valid = (s00.a + s10.a + s01.a + s11.a) > 0.0;\n  if !any_valid {\n    let fallback_hist = select(vec4f(stand_in(nearest_src), 1.0 / 255.0), textureLoad(prev_hist, vec2i(id.xy), 0), (disp.flags & FLAG_HAS_HIST) != 0u);\n    let kept_w = clamp(fallback_hist.a * 0.5, 1.0 / 255.0, 1.0);\n    textureStore(curr_hist, vec2i(id.xy), vec4f(fallback_hist.rgb, kept_w));\n    let kept_meta = select(pack_meta(vec2u(bitcast<u32>(1e30), bitcast<u32>(-1))), textureLoad(prev_meta, vec2i(id.xy), 0).x, (disp.flags & FLAG_HAS_HIST) != 0u);\n    textureStore(curr_meta, vec2i(id.xy), vec4u(kept_meta, 0u, 0u, 0u));\n    if (disp.flags & FLAG_WRITE_OUT) != 0u {\n      textureStore(out_tex, vec2i(id.xy), vec4f(apply_selection(fallback_hist.rgb, nearest_src, p_unjit, ratio), 1.0));\n    }\n    return;\n  }\n  let w00 = (1.0 - f.x) * (1.0 - f.y) * s00.a;\n  let w10 = f.x * (1.0 - f.y) * s10.a;\n  let w01 = (1.0 - f.x) * f.y * s01.a;\n  let w11 = f.x * f.y * s11.a;\n  let w_sum = w00 + w10 + w01 + w11;\n  let fallback_rgb = (s00.rgb * s00.a + s10.rgb * s10.a + s01.rgb * s01.a + s11.rgb * s11.a) / (s00.a + s10.a + s01.a + s11.a);\n  let c00 = select(fallback_rgb, s00.rgb, s00.a > 0.0);\n  let c10 = select(fallback_rgb, s10.rgb, s10.a > 0.0);\n  let c01 = select(fallback_rgb, s01.rgb, s01.a > 0.0);\n  let c11 = select(fallback_rgb, s11.rgb, s11.a > 0.0);\n  let curr_rgb = select(fallback_rgb, (s00.rgb * w00 + s10.rgb * w10 + s01.rgb * w01 + s11.rgb * w11) / max(w_sum, 1e-6), w_sum > 1e-6);\n  let near_x = select(c00, c10, f.x >= 0.5);\n  let near_y = select(c01, c11, f.x >= 0.5);\n  let nearest_rgb = select(near_x, near_y, f.y >= 0.5);\n\n  // (How far, in display pixels, the nearest source sample landed from this pixel's centre.)\n  let off_dst = (p_unjit - vec2f(nearest_src)) / ratio;\n  let off_x = abs(off_dst.x) > 0.5;\n  let off_y = abs(off_dst.y) > 0.5;\n  let in_pixel = !off_x && !off_y;\n  let g_near = exp(-2.0 * dot(off_dst, off_dst));\n\n  let d_cur = pixel_ray(id.xy);\n  let ft_cur = floor_hit_t(d_cur);\n  let near = surface_at_ft(nearest_src, ft_cur);\n  let native = all(disp.src_size == disp.dst_size);\n  var key = near;\n  var resolved = curr_rgb;\n  var out_w = select(0.25, g_near, in_pixel);\n  var did_update = true;\n\n  let cam_moved =\n    dot(disp.eye_delta.xyz, disp.eye_delta.xyz) > 1e-8\n    || dot(disp.curr_f.xyz, disp.prev_f.xyz) < 0.999999\n    || dot(disp.curr_r.xyz, disp.prev_r.xyz) < 0.999999\n    || (disp.flags & FLAG_RIGID_MOTION) != 0u;\n\n  if (disp.flags & FLAG_HAS_HIST) != 0u {\n    if !cam_moved {\n      // Still camera: zero motion and zero disocclusion. Accumulate every jittered ray that\n      // lands inside this display pixel directly (unclipped, no silhouette rejection) so edges\n      // and thin features converge smoothly to exact multi-sample AA without shimmering.\n      let hist = textureLoad(prev_hist, vec2i(id.xy), 0);\n      let prev_w = hist.a * MAX_ACCUM;\n      if in_pixel && prev_w < MAX_ACCUM - 0.5 {\n        if prev_w < 0.5 {\n          // First in-pixel ray replaces the soft off-pixel fallback cleanly with zero bilinear bias.\n          resolved = nearest_rgb;\n          out_w = g_near;\n        } else {\n          let w_s = g_near;\n          resolved = mix(hist.rgb, nearest_rgb, w_s / max(prev_w + w_s, 1e-6));\n          out_w = min(prev_w + w_s, MAX_ACCUM);\n        }\n        key = near;\n      } else {\n        resolved = hist.rgb;\n        out_w = prev_w;\n        key = load_meta(vec2i(id.xy));\n        did_update = false;\n      }\n    } else if bitcast<i32>(near.y) == -1\n      && all(max(max(c00, c10), max(c01, c11)) - min(min(c00, c10), min(c01, c11)) < vec3f(0.004)) {\n      // Pure smooth backdrop away from silhouettes (all 4 taps within 1/255): bilinear curr_rgb is\n      // already exact, skipping 4 prev_meta loads, prev_hist fetch, and YCoCg variance clipping.\n      resolved = curr_rgb;\n      out_w = MAX_HIST_W_FAST;\n      key = near;\n    } else {\n      var surf = near;\n      var matched_other = false;\n      var matched_rgb = nearest_rgb;\n      var g_sample = g_near;\n      var r = reproject(d_cur, near);\n      // When an off-pixel silhouette jitter misses history, check only neighbor taps along the\n      // axis(es) where `nearest_src` actually landed outside this display pixel (never cross a\n      // vertical edge in X just because Y was off-pixel, which would comb sibling rows).\n      if r.ok == 0u && !in_pixel {\n        var best_g = -1.0;\n        for (var k = 0; k < 4; k++) {\n          let tc = clamp(i0 + vec2i(k & 1, k >> 1u), vec2i(0), vec2i(disp.src_size) - vec2i(1));\n          if all(tc == nearest_src) {\n            continue;\n          }\n          if (tc.x != nearest_src.x && !off_x) || (tc.y != nearest_src.y && !off_y) {\n            continue;\n          }\n          let tap = surface_at_ft(tc, ft_cur);\n          if any(tap != near) {\n            let tr = reproject(d_cur, tap);\n            if tr.ok != 0u {\n              let toff = (p_unjit - vec2f(tc)) / ratio;\n              let tg = exp(-2.0 * dot(toff, toff));\n              if tg > best_g {\n                best_g = tg;\n                r = tr;\n                surf = tap;\n                matched_other = true;\n                let tx = select(c00, c10, (k & 1) != 0);\n                let ty = select(c01, c11, (k & 1) != 0);\n                matched_rgb = select(tx, ty, k >= 2);\n                g_sample = tg;\n              }\n            }\n          }\n        }\n      }\n      let surf_inst = bitcast<i32>(surf.y);\n      let is_sky = surf_inst < 0 && surf_inst != INST_FLOOR;\n      let y00 = rgb_to_ycocg(c00);\n      let y10 = rgb_to_ycocg(c10);\n      let y01 = rgb_to_ycocg(c01);\n      let y11 = rgb_to_ycocg(c11);\n      var y_min = min(min(y00, y10), min(y01, y11));\n      var y_max = max(max(y00, y10), max(y01, y11));\n      let luma_span = y_max.x - y_min.x;\n      // Smooth backdrop (sky, or unshadowed floor gradient away from shadow edges): 1-tap hardware\n      // bilinear is exact and cuts 4K history texture traffic by 5x.\n      let smooth_bg = is_sky || (surf_inst == INST_FLOOR && luma_span < 0.03);\n      let hist = history_of(r, smooth_bg);\n      if hist.a >= 0.0 {\n        var mu = 0.25 * (y00 + y10 + y01 + y11);\n        var is_edge = r.ok != 15u;\n        if smooth_bg && !is_edge {\n          // Smooth sky or unshadowed floor interior: keep the 2x2 footprint box directly (0 extra reads).\n        } else {\n          let cx = f.x >= 0.5;\n          let cy = f.y >= 0.5;\n          let po_x = nearest_src + vec2i(select(-1, 1, cx), 0);\n          let po_y = nearest_src + vec2i(0, select(-1, 1, cy));\n          let ox = rgb_to_ycocg(sample_img_fast(po_x, fallback_rgb));\n          let oy = rgb_to_ycocg(sample_img_fast(po_y, fallback_rgb));\n          // Check depth/instance discontinuity only on silhouettes or high-contrast pixels\n          // (thin struts, gear teeth, screw holes) using fast 2-word metadata (0 gbuf/veil spill).\n          if (disp.flags & FLAG_FAST_META) != 0u && (is_edge || luma_span >= 0.06) {\n            let s00 = same_fast_surface(i0, ft_cur, surf);\n            let s10 = same_fast_surface(i0 + vec2i(1, 0), ft_cur, surf);\n            let s01 = same_fast_surface(i0 + vec2i(0, 1), ft_cur, surf);\n            let s11 = same_fast_surface(i0 + vec2i(1, 1), ft_cur, surf);\n            is_edge = is_edge || !(s00 && s10 && s01 && s11);\n            if is_edge && !native {\n              // Clipped toward the taps of the history's own surface alone, so what lies past\n              // a silhouette never drags a thin feature's valid history to its own colour.\n              var cnt = 0.0;\n              var s1 = vec3f(0.0);\n              var s2 = vec3f(0.0);\n              y_min = vec3f(1e9);\n              y_max = vec3f(-1e9);\n              if s00 { cnt += 1.0; s1 += y00; s2 += y00 * y00; y_min = min(y_min, y00); y_max = max(y_max, y00); }\n              if s10 { cnt += 1.0; s1 += y10; s2 += y10 * y10; y_min = min(y_min, y10); y_max = max(y_max, y10); }\n              if s01 { cnt += 1.0; s1 += y01; s2 += y01 * y01; y_min = min(y_min, y01); y_max = max(y_max, y01); }\n              if s11 { cnt += 1.0; s1 += y11; s2 += y11 * y11; y_min = min(y_min, y11); y_max = max(y_max, y11); }\n              if cnt == 0.0 {\n                let ym = rgb_to_ycocg(matched_rgb);\n                cnt = 1.0; s1 = ym; s2 = ym * ym; y_min = ym; y_max = ym;\n              }\n              mu = s1 / cnt;\n              let spread = EDGE_CLIP_GAMMA * max(sqrt(max(s2 / cnt - mu * mu, vec3f(0.0))), EDGE_SIGMA_FLOOR);\n              y_min = min(y_min, mu - spread);\n              y_max = max(y_max, mu + spread);\n            }\n          }\n          if !is_edge {\n            // Inside a surface: the 2x2 footprint's box, widened by the spread of the cross, so\n            // where the picture is busy valid history is not clipped to flicker.\n            let n_x = select(select(y00, y10, !cx), select(y01, y11, !cx), cy);\n            let n_y = select(select(y00, y10, cx), select(y01, y11, cx), !cy);\n            let yn = rgb_to_ycocg(nearest_rgb);\n            let m1 = (yn + n_x + n_y + ox + oy) * 0.2;\n            let m2 = (yn * yn + n_x * n_x + n_y * n_y + ox * ox + oy * oy) * 0.2;\n            let sigma = sqrt(max(m2 - m1 * m1, vec3f(0.0)));\n            y_min = min(y_min, m1 - CLIP_GAMMA * sigma);\n            y_max = max(y_max, m1 + CLIP_GAMMA * sigma);\n          }\n        }\n        let h_ycc = clip_aabb(y_min, y_max, mu, rgb_to_ycocg(hist.rgb));\n        let h_rgb = clamp(ycocg_to_rgb(h_ycc), vec3f(0.0), vec3f(1.0));\n\n        // On flat interiors (r.ok == 15), blend bilinear curr_rgb with sharp nearest_rgb to avoid\n        // spatial phase shift on gradients; on silhouettes, use only this surface's sample color.\n        let sample_rgb = select(matched_rgb, mix(curr_rgb, nearest_rgb, g_sample * 0.65), !matched_other && r.ok == 15u);\n        // (How far, in display pixels, the history moved under this pixel.)\n        let motion_px = length(r.uv * vec2f(disp.dst_size) - (vec2f(id.xy) + 0.5));\n        let slow = 1.0 - smoothstep(0.75, 4.5, motion_px);\n        let fast_limit = select(MAX_HIST_W_FAST, MAX_HIST_W_NATIVE, native);\n        let slow_limit = select(select(MAX_HIST_W_SLOW, MAX_HIST_W_SLOW_EDGE, is_edge), MAX_HIST_W_FAST, native);\n        let w_hist = min(hist.a * MAX_ACCUM, mix(fast_limit, slow_limit, slow));\n        // Steady on flat interiors (effective alpha ~0.04..0.2 as the motion slows), the clip\n        // keeping it from ghosting; gentle on off-pixel silhouette taps, so a slow orbit's\n        // jitter never tugs a thin edge back and forth.\n        let w_sample = select(0.35 + 0.85 * g_sample, 0.30 * g_sample, matched_other) * select(1.0, 0.65, is_edge && !in_pixel);\n        resolved = mix(h_rgb, sample_rgb, w_sample / max(w_hist + w_sample, 1e-6));\n        out_w = min(w_hist + w_sample, MAX_ACCUM);\n        key = surf;\n        // At 1:1 the four current rays bracket the display pixel. Their weights\n        // estimate coverage across a silhouette. Keeping just the nearest ray's\n        // surface makes the whole pixel jump sides with the subpixel jitter.\n        if native && is_edge {\n          resolved = curr_rgb;\n          out_w = g_near;\n        }\n      } else if !native {\n        resolved = edge_aware(i0, vec4f(w00, w10, w01, w11), c00, c10, c01, c11, near, ft_cur, nearest_rgb);\n      }\n    }\n  } else if !native {\n    resolved = edge_aware(i0, vec4f(w00, w10, w01, w11), c00, c10, c01, c11, near, ft_cur, nearest_rgb);\n  }\n\n  // (Kept in 8 bits a channel, rounded at a point of its own in each pixel and frame: a\n  // triangular dither of a level, Jimenez's interleaved gradient noise twice, so a blend\n  // that moves a colour by less than half a level still moves it on average. Skipped when\n  // an untouched still-camera pixel is copied straight through, preventing ±1 LSB drift.)\n  var kept = resolved;\n  if did_update {\n    let seed = vec2f(id.xy) + fract(disp.jitter_uv.xy * 7.31) * 97.0;\n    let n1 = fract(52.9829189 * fract(dot(seed, vec2f(0.06711056, 0.00583715))));\n    let n2 = fract(52.9829189 * fract(dot(seed + vec2f(47.0, 17.0), vec2f(0.06711056, 0.00583715))));\n    kept = clamp(resolved + vec3f((n1 + n2 - 1.0) / 255.0), vec3f(0.0), vec3f(1.0));\n  }\n  textureStore(curr_hist, vec2i(id.xy), vec4f(kept, clamp(out_w / MAX_ACCUM, 1.0 / 255.0, 1.0)));\n  store_meta(id.xy, key);\n  if (disp.flags & FLAG_WRITE_OUT) != 0u {\n    textureStore(out_tex, vec2i(id.xy), vec4f(apply_selection(resolved, nearest_src, p_unjit, ratio), 1.0));\n  }\n}\n";
// ../viewport/web/src/blit.wgsl?raw
var blit_default = "// Zero-storage-buffer fullscreen hardware-filtered blit from composite texture sub-rect to canvas,\n// sharpened where the picture was scaled up (FidelityFX RCAS, robust contrast-adaptive sharpening).\n\nstruct Blit {\n  uv: vec4f,     // xy = active UV scale (w/texW, h/texH), zw = max safe center UV\n  params: vec4f, // xy = one texel in UV (1/texW, 1/texH), z = RCAS strength (0: none), w = 0\n}\n\n@group(0) @binding(0) var src_tex: texture_2d<f32>;\n@group(0) @binding(1) var src_samp: sampler;\n@group(0) @binding(2) var<uniform> blit: Blit;\n\nstruct VsOut {\n  @builtin(position) pos: vec4f,\n  @location(0) uv: vec2f,\n}\n\n@vertex\nfn vs(@builtin(vertex_index) i: u32) -> VsOut {\n  let x = f32((i << 1u) & 2u);\n  let y = f32(i & 2u);\n  return VsOut(vec4f(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0), vec2f(x, y));\n}\n\n// The most a tap may pull against its neighbours (RCAS's limit: 0.25 - 1/16).\nconst RCAS_LIMIT: f32 = 0.1875;\n\nfn tap(uv: vec2f) -> vec3f {\n  return textureSampleLevel(src_tex, src_samp, clamp(uv, vec2f(0.0), blit.uv.zw), 0.0).rgb;\n}\n\nfn luma(c: vec3f) -> f32 {\n  return dot(c, vec3f(0.5, 1.0, 0.5));\n}\n\n@fragment\nfn fs(in: VsOut) -> @location(0) vec4f {\n  let uv = clamp(in.uv * blit.uv.xy, vec2f(0.0), blit.uv.zw);\n  // (Opaque: a history's alpha is its TSR weight, display.wgsl `MAX_ACCUM`.)\n  let c = textureSampleLevel(src_tex, src_samp, uv, 0.0).rgb;\n  let strength = blit.params.z;\n  if strength <= 0.001 {\n    return vec4f(c, 1.0);\n  }\n  // A cross of four neighbours; the negative lobe each pulls with is the most that neither\n  // clips the result below 0 nor above 1 where the cross's own extremes are, so it never rings.\n  let t = blit.params.xy;\n  let n = tap(uv - vec2f(0.0, t.y));\n  let s = tap(uv + vec2f(0.0, t.y));\n  let e = tap(uv + vec2f(t.x, 0.0));\n  let w = tap(uv - vec2f(t.x, 0.0));\n  let mn4 = min(min(n, s), min(e, w));\n  let mx4 = max(max(n, s), max(e, w));\n  let hit_min = min(mn4, c) / max(4.0 * mx4, vec3f(1e-5));\n  let hit_max = (vec3f(1.0) - max(mx4, c)) / min(4.0 * mn4 - 4.0, vec3f(-1e-5));\n  let lobe_rgb = max(-hit_min, hit_max);\n  let lobe = max(-RCAS_LIMIT, min(max(lobe_rgb.r, max(lobe_rgb.g, lobe_rgb.b)), 0.0)) * strength;\n  // (Noise: where the centre stands out of an otherwise flat cross, pull less.)\n  let ln = luma(n);\n  let ls = luma(s);\n  let le = luma(e);\n  let lw = luma(w);\n  let lc = luma(c);\n  let range = max(max(max(ln, ls), max(le, lw)), lc) - min(min(min(ln, ls), min(le, lw)), lc);\n  let noise = saturate(abs(0.25 * (ln + ls + le + lw) - lc) / max(range, 1e-5));\n  let k = lobe * (1.0 - 0.5 * noise);\n  let sharp = (c + k * (n + s + e + w)) / (1.0 + 4.0 * k);\n  return vec4f(clamp(sharp, vec3f(0.0), vec3f(1.0)), 1.0);\n}\n";
// ../viewport/web/src/display.ts
var DISP_UNIFORM_BYTES = 176;
/** Each native tile's border drawn past it (so its edge pixels filter as the picture's), and its most pixels. */
var HI_RES_GUTTER = 2;
var HI_RES_TILE_MAX_PX = 2048e3;
/** The composite's pipeline (display.wgsl) and the blit's to a `format` canvas (blit.wgsl), each begun when called. */
function displayPipelines(device, cache, format) {
	const blitMod = cache.module("blit", blit_default);
	return {
		composite: () => device.createComputePipelineAsync({
			label: "display-composite",
			layout: "auto",
			compute: {
				module: cache.module("display", display_default),
				entryPoint: "composite"
			}
		}),
		blit: () => device.createRenderPipelineAsync({
			label: "display-blit",
			layout: "auto",
			vertex: {
				module: blitMod,
				entryPoint: "vs"
			},
			fragment: {
				module: blitMod,
				entryPoint: "fs",
				targets: [{ format }]
			},
			primitive: { topology: "triangle-list" }
		})
	};
}
/** A `cw` x `ch` canvas cut into tiles of at most `maxRenderPx` pixels with their gutters, in rows. */
function planHiResTiles(cw, ch, maxRenderPx) {
	const maxTilePx = Math.min(HI_RES_TILE_MAX_PX, maxRenderPx);
	let cols = 1;
	let rows = 1;
	while ((Math.ceil(cw / cols) + 4) * (Math.ceil(ch / rows) + 4) > maxTilePx) if (cw / cols >= ch / rows) cols++;
	else rows++;
	const tiles = [];
	for (let r = 0; r < rows; r++) {
		const y0 = Math.floor(r * ch / rows);
		const y1 = Math.floor((r + 1) * ch / rows);
		for (let c = 0; c < cols; c++) {
			const x0 = Math.floor(c * cw / cols);
			const x1 = Math.floor((c + 1) * cw / cols);
			tiles.push({
				x0,
				y0,
				w: x1 - x0,
				h: y1 - y0
			});
		}
	}
	return tiles;
}
/** Tile `t` of a `cw` x `ch` canvas with its gutter (`last`: the picture's last). */
function hiResTileOf(t, cw, ch, last) {
	const ox = Math.max(0, t.x0 - HI_RES_GUTTER);
	const oy = Math.max(0, t.y0 - HI_RES_GUTTER);
	const ex = Math.min(cw, t.x0 + t.w + HI_RES_GUTTER);
	const ey = Math.min(ch, t.y0 + t.h + HI_RES_GUTTER);
	return {
		x0: t.x0,
		y0: t.y0,
		w: t.w,
		h: t.h,
		ox,
		oy,
		tw: ex - ox,
		th: ey - oy,
		last
	};
}
var DisplayTargets = class {
	device;
	context;
	blitPipe;
	retire;
	dispTex = null;
	histTex = null;
	/** What surface each history texel holds (display.wgsl `pack_meta`): `r32uint`, 4 B/px, read and written in turn. */
	histMeta = null;
	dispTexSize = [0, 0];
	/** The composite reading history 0 (writing 1), and the reverse. */
	dispGroups = null;
	blitGroup = null;
	/** The blit of each history texture (display.wgsl): a picture with nothing over it is shown from its history. */
	histBlitGroups = null;
	/** The texture the canvas was last drawn from (a snapshot reads it back). */
	shownTex = null;
	hiResTex = null;
	hiResTexSize = [0, 0];
	hiResBlitGroup = null;
	hiResDispGroup = null;
	dispUniform;
	blitUniform;
	blitSamp;
	/** display.wgsl's `composite` (compute, 0 storage writes in a fragment), here once `made` is. */
	dispPipe;
	made;
	constructor(device, context, composite, blitPipe, retire) {
		this.device = device;
		this.context = context;
		this.blitPipe = blitPipe;
		this.retire = retire;
		this.made = Promise.resolve(composite).then((pipe) => void (this.dispPipe = pipe));
		this.made.catch(() => {});
		this.dispUniform = device.createBuffer({
			label: "disp",
			size: DISP_UNIFORM_BYTES,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
		this.blitUniform = device.createBuffer({
			label: "blit-uv",
			size: 32,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
		this.blitSamp = device.createSampler({
			magFilter: "linear",
			minFilter: "linear"
		});
	}
	/** The composite's groups on the frame's buffers are made again at the next frame (`all`: and the blit's, nothing shown). */
	unbind(all = false) {
		this.dispGroups = null;
		this.hiResDispGroup = null;
		if (all) {
			this.blitGroup = null;
			this.histBlitGroups = null;
			this.shownTex = null;
		}
	}
	/** The native tiles' target, dropped (`retire`). */
	dropHiRes() {
		this.retire(this.hiResTex);
		this.hiResTex = null;
		this.hiResTexSize = [0, 0];
		this.hiResBlitGroup = null;
		this.hiResDispGroup = null;
	}
	/** Every target dropped, so no picture of a scene before bleeds into the next. */
	drop() {
		this.retire(this.dispTex);
		this.retire(this.hiResTex);
		this.retire(this.histTex?.[0]);
		this.retire(this.histTex?.[1]);
		this.retire(this.histMeta?.[0]);
		this.retire(this.histMeta?.[1]);
		this.dispTex = null;
		this.dispTexSize = [0, 0];
		this.histTex = null;
		this.histMeta = null;
		this.hiResTex = null;
		this.hiResTexSize = [0, 0];
		this.hiResBlitGroup = null;
		this.hiResDispGroup = null;
		this.unbind(true);
	}
	/**
	* The TSR target and its history, grown (never shrunk, within `capPx` pixels) to hold `w` x `h`,
	* its groups on `src`: the rect drawn, within `maxTextureDimension2D`. `resized`: made again, the history lost.
	*/
	ensure(w, h, capPx, src) {
		const maxDim = this.device.limits.maxTextureDimension2D;
		const needW = Math.max(1, Math.min(w, maxDim));
		const needH = Math.max(1, Math.min(h, maxDim));
		if (this.dispTex && this.histTex && this.histMeta && needW <= this.dispTexSize[0] && needH <= this.dispTexSize[1] && this.dispGroups && this.blitGroup) return {
			size: [needW, needH],
			resized: false
		};
		const needResize = !this.dispTex || !this.histTex || !this.histMeta || needW > this.dispTexSize[0] || needH > this.dispTexSize[1];
		let tw = Math.min(maxDim, Math.max(needW, this.dispTexSize[0]));
		let th = Math.min(maxDim, Math.max(needH, this.dispTexSize[1]));
		if (tw * th > Math.max(capPx, needW * needH)) {
			tw = needW;
			th = needH;
		}
		if (needResize) {
			this.retire(this.dispTex);
			this.retire(this.hiResTex);
			this.hiResTex = null;
			this.hiResTexSize = [0, 0];
			this.hiResBlitGroup = null;
			this.hiResDispGroup = null;
			this.retire(this.histTex?.[0]);
			this.retire(this.histTex?.[1]);
			this.retire(this.histMeta?.[0]);
			this.retire(this.histMeta?.[1]);
			this.dispTex = this.device.createTexture({
				label: "display-out",
				size: [
					tw,
					th,
					1
				],
				format: "rgba8unorm",
				usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT
			});
			const histUsage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC;
			this.histTex = [this.device.createTexture({
				label: "taa-hist-0",
				size: [
					tw,
					th,
					1
				],
				format: "rgba8unorm",
				usage: histUsage
			}), this.device.createTexture({
				label: "taa-hist-1",
				size: [
					tw,
					th,
					1
				],
				format: "rgba8unorm",
				usage: histUsage
			})];
			this.shownTex = null;
			const metaUsage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
			this.histMeta = [this.device.createTexture({
				label: "taa-meta-0",
				size: [
					tw,
					th,
					1
				],
				format: "r32uint",
				usage: metaUsage
			}), this.device.createTexture({
				label: "taa-meta-1",
				size: [
					tw,
					th,
					1
				],
				format: "r32uint",
				usage: metaUsage
			})];
			this.dispTexSize = [tw, th];
		}
		const outView = this.dispTex.createView();
		const histViews = [this.histTex[0].createView(), this.histTex[1].createView()];
		const metaViews = [this.histMeta[0].createView(), this.histMeta[1].createView()];
		this.dispGroups = [this.dispGroupOf(outView, metaViews[0], metaViews[1], histViews[0], histViews[1], src), this.dispGroupOf(outView, metaViews[1], metaViews[0], histViews[1], histViews[0], src)];
		this.blitGroup = this.blitGroupOf(outView);
		this.histBlitGroups = [this.blitGroupOf(histViews[0]), this.blitGroupOf(histViews[1])];
		return {
			size: [needW, needH],
			resized: needResize
		};
	}
	/** The native tiles' `cw` x `ch` target and its groups: false where it cannot be made (yet). */
	ensureHiRes(cw, ch, src) {
		const maxDim = this.device.limits.maxTextureDimension2D;
		if (cw > maxDim || ch > maxDim || !src.imageBuf || !src.gbuf || !src.veilBuf || !this.histTex || !this.histMeta || !src.selectedBuf) return false;
		if (!this.hiResTex || this.hiResTexSize[0] !== cw || this.hiResTexSize[1] !== ch) {
			this.retire(this.hiResTex);
			this.hiResTex = this.device.createTexture({
				label: "hi-res-out",
				size: [
					cw,
					ch,
					1
				],
				format: "rgba8unorm",
				usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC
			});
			this.hiResTexSize = [cw, ch];
			this.hiResBlitGroup = null;
			this.hiResDispGroup = null;
		}
		const view = this.hiResTex.createView();
		this.hiResBlitGroup ??= this.blitGroupOf(view);
		if (!this.hiResDispGroup) {
			const [m0, m1, h0, h1] = [
				this.histMeta[0].createView(),
				this.histMeta[1].createView(),
				this.histTex[0].createView(),
				this.histTex[1].createView()
			];
			this.hiResDispGroup = this.dispGroupOf(view, m0, m1, h0, h1, src);
		}
		return true;
	}
	/** The composite (display.wgsl) into `out`, reading the history `histRead` and its meta, writing the others. */
	dispGroupOf(out, metaRead, metaWrite, histRead, histWrite, src) {
		return this.device.createBindGroup({
			layout: this.dispPipe.getBindGroupLayout(0),
			entries: [
				{
					binding: 0,
					resource: { buffer: this.dispUniform }
				},
				{
					binding: 1,
					resource: { buffer: src.imageBuf }
				},
				{
					binding: 2,
					resource: { buffer: src.gbuf }
				},
				{
					binding: 3,
					resource: { buffer: src.veilBuf }
				},
				{
					binding: 4,
					resource: metaRead
				},
				{
					binding: 5,
					resource: metaWrite
				},
				{
					binding: 6,
					resource: histRead
				},
				{
					binding: 7,
					resource: histWrite
				},
				{
					binding: 8,
					resource: out
				},
				{
					binding: 9,
					resource: { buffer: src.selectedBuf }
				},
				{
					binding: 10,
					resource: { buffer: src.motionBuf }
				},
				{
					binding: 11,
					resource: this.blitSamp
				}
			]
		});
	}
	blitGroupOf(view) {
		return this.device.createBindGroup({
			layout: this.blitPipe.getBindGroupLayout(0),
			entries: [
				{
					binding: 0,
					resource: view
				},
				{
					binding: 1,
					resource: this.blitSamp
				},
				{
					binding: 2,
					resource: { buffer: this.blitUniform }
				}
			]
		});
	}
	/**
	* The blit's uniform (blit.wgsl `Blit`): `bw` x `bh` of a `texW` x `texH` texture to the canvas,
	* RCAS-sharpened by `rcas`.
	*/
	writeBlit(bw, bh, texW, texH, rcas) {
		this.device.queue.writeBuffer(this.blitUniform, 0, new Float32Array([
			bw / texW,
			bh / texH,
			Math.max(0, (bw - .5) / texW),
			Math.max(0, (bh - .5) / texH),
			1 / texW,
			1 / texH,
			rcas,
			0
		]));
	}
	/** The composite's uniform (display.wgsl `Disp`) for `d`. */
	writeDisplay(d) {
		const { eye, r, u, f0, scale: lensScale, aspect } = d.cam;
		const pCam = d.prev ?? d.cam;
		const buf = new ArrayBuffer(DISP_UNIFORM_BYTES);
		const du = new Uint32Array(buf);
		const di = new Int32Array(buf);
		const df = new Float32Array(buf);
		du[0] = d.srcW;
		du[1] = d.srcH;
		du[2] = d.dstW;
		du[3] = d.dstH;
		di[4] = d.selectedInst | 0;
		du[5] = d.flags | (d.selectedCount > 0 ? 16 : 0);
		du[6] = d.dstW;
		du[7] = d.dstH;
		df.set([
			r[0],
			r[1],
			r[2],
			aspect * lensScale
		], 8);
		df.set([
			u[0],
			u[1],
			u[2],
			lensScale
		], 12);
		df.set([
			f0[0],
			f0[1],
			f0[2],
			d.floorZ
		], 16);
		df.set([
			eye[0] - pCam.eye[0],
			eye[1] - pCam.eye[1],
			eye[2] - pCam.eye[2],
			d.sceneEps
		], 20);
		df.set([
			pCam.r[0],
			pCam.r[1],
			pCam.r[2],
			pCam.aspect * pCam.scale
		], 24);
		df.set([
			pCam.u[0],
			pCam.u[1],
			pCam.u[2],
			pCam.scale
		], 28);
		df.set([
			pCam.f0[0],
			pCam.f0[1],
			pCam.f0[2],
			eye[2]
		], 32);
		df.set([
			d.jx,
			d.jy,
			d.dstW / Math.max(d.texW, 1),
			d.dstH / Math.max(d.texH, 1)
		], 36);
		du[40] = d.sumAt;
		du[41] = (d.tile0 ?? 0) >>> 0;
		du[42] = (d.tile1 ?? 0) >>> 0;
		this.device.queue.writeBuffer(this.dispUniform, 0, buf);
	}
	/** The blit to the canvas from `group`'s texture (`label`, `timestampWrites`: as the frame's pass is timed). */
	present(enc, group, label, timestampWrites) {
		const rp = enc.beginRenderPass({
			...label ? { label } : {},
			...timestampWrites ? { timestampWrites } : {},
			colorAttachments: [{
				view: this.context.getCurrentTexture().createView(),
				loadOp: "clear",
				storeOp: "store",
				clearValue: {
					r: 0,
					g: 0,
					b: 0,
					a: 1
				}
			}]
		});
		rp.setPipeline(this.blitPipe);
		rp.setBindGroup(0, group);
		rp.draw(3);
		rp.end();
	}
	/**
	* The picture last shown (`shownTex`, else `display-out`), its first `srcW` x `srcH`, as a PNG:
	* Each requested side is clamped to 64–2048 px. With one side specified, preserve
	* the aspect ratio down to a single pixel on the other side.
	*/
	async snapshot(srcW, srcH, options) {
		const bytesPerRow = Math.ceil(srcW * 4 / 256) * 256;
		const staging = this.device.createBuffer({
			label: "snapshot-readback",
			size: bytesPerRow * srcH,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
		});
		try {
			const enc = this.device.createCommandEncoder({ label: "snapshot-copy" });
			enc.copyTextureToBuffer({
				texture: this.shownTex ?? this.dispTex,
				origin: {
					x: 0,
					y: 0,
					z: 0
				}
			}, {
				buffer: staging,
				bytesPerRow,
				rowsPerImage: srcH
			}, {
				width: srcW,
				height: srcH,
				depthOrArrayLayers: 1
			});
			this.device.queue.submit([enc.finish()]);
			await staging.mapAsync(GPUMapMode.READ);
			const mapped = new Uint8Array(staging.getMappedRange());
			const rgba = new Uint8ClampedArray(srcW * srcH * 4);
			for (let y = 0; y < srcH; y++) rgba.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + srcW * 4), y * srcW * 4);
			for (let k = 3; k < rgba.length; k += 4) rgba[k] = 255;
			staging.unmap();
			return encodePng(rgba, srcW, srcH, options);
		} finally {
			staging.destroy();
		}
	}
	destroy() {
		this.dispUniform.destroy();
		this.blitUniform.destroy();
		this.dispTex?.destroy();
		this.hiResTex?.destroy();
		this.hiResTex = null;
		this.hiResTexSize = [0, 0];
		this.hiResBlitGroup = null;
		this.hiResDispGroup = null;
		this.histTex?.[0].destroy();
		this.histTex?.[1].destroy();
		this.histMeta?.[0].destroy();
		this.histMeta?.[1].destroy();
	}
};
function snapshotSize(srcW, srcH, options) {
	const side = (v) => Math.max(64, Math.min(2048, Math.round(v)));
	const width = options?.width ? side(options.width) : srcW;
	const height = options?.height ? side(options.height) : srcH;
	if (options?.width && !options.height) return {
		width,
		height: Math.max(1, Math.round(width * srcH / srcW))
	};
	if (options?.height && !options.width) return {
		width: Math.max(1, Math.round(height * srcW / srcH)),
		height
	};
	return {
		width,
		height
	};
}
/** `rgba` (`srcW` x `srcH`) as a PNG, scaled as `DisplayTargets.snapshot` says. */
function encodePng(rgba, srcW, srcH, options) {
	const canvasOf = (w, h) => {
		const c = document.createElement("canvas");
		c.width = w;
		c.height = h;
		return c;
	};
	const srcCanvas = canvasOf(srcW, srcH);
	const srcCtx = srcCanvas.getContext("2d");
	if (!srcCtx) throw new Error("2D canvas context unavailable for snapshot encoding.");
	srcCtx.putImageData(new ImageData(rgba, srcW, srcH), 0, 0);
	const { width: outW, height: outH } = snapshotSize(srcW, srcH, options);
	let targetCanvas = srcCanvas;
	if (outW !== srcW || outH !== srcH) {
		targetCanvas = canvasOf(outW, outH);
		const outCtx = targetCanvas.getContext("2d");
		if (!outCtx) throw new Error("2D canvas context unavailable for snapshot resize.");
		outCtx.drawImage(srcCanvas, 0, 0, outW, outH);
	}
	const dataUrl = targetCanvas.toDataURL("image/png");
	return {
		pngBase64: dataUrl.startsWith("data:image/png;base64,") ? dataUrl.slice(22) : dataUrl,
		width: outW,
		height: outH
	};
}
// ../viewport/web/src/layout.ts
var AO_FLAG = 1 << 17;
var FORMULA_CTL_WORDS = 112;
var FORMULA_CTL_BYTES = 4 * FORMULA_CTL_WORDS;
var FORMULA_ARGS_BYTES = 1152;
/** Which cells hold any of their part, a layer below the top (lit/formula_live.wgsl `F_LIVE_ARGS`). */
var F_LIVE_ARGS = 1136;
var FORMULA_JOB_WORDS = 9;
var FORMULA_BOX_WORDS = 8;
var FORMULA_RES_WORDS = 4;
/** Group g's normals at F_NORM_ARGS + 16 g: a thread a waiting slot, none where its group kept no box (lit/formula_walk.wgsl `F_NORM_ARGS`). */
var F_NORM_ARGS = 624;
/**
* A moving picture's switches in `round.spare.x` (lit/common.wgsl; bit 0 is the formula walk's
* parity): its eye's formula crossings closed to 2 µm (cross_sampling.wgsl `cross_fast`), and its
* clear walls in one layer (lit/sheets.wgsl `one_layer`).
*/
/** The passes that finish the clear walls (`sheets_paint`, `sheets_left`) are still being made: none is left to them (lit/sheets.wgsl `all_here`). */
var ROUND_ALL_HERE = 67108864;
/** A resting picture drawn in bands: its ghosts' formulas are not run (lit/sheets.wgsl `film_box`). */
var ROUND_FILM = 0x8000000;
var ROUND_FAST_CROSS = 0x40000000;
var ROUND_ONE_LAYER = 0x80000000;
/**
* Bits 1 to 6 of `round.spare.x`: the `n`th moving picture's clear walls traced for one pixel in each block of `1 << log` a
* side (lit/veil_fill.wgsl), and which one: each of a block's once in turn, far from the one before (viewer/view/pace.rs `traced`).
*/
function roundBlocks(log, n) {
	const bit = (k) => n >> k & 1;
	let x = 0;
	let y = 0;
	for (let k = 0; k < log; k++) {
		x = x << 1 | bit(2 * k) ^ bit(2 * k + 1);
		y = y << 1 | bit(2 * k);
	}
	return log << 1 | x << 3 | y << 5;
}
/** The veil's entries `lit/veil_fill.wgsl` puts the traced ones by in, past the picture's own `w` x `h` (its `put_by`). */
function blocksOf(log, w, h) {
	return ((w >> log) + 1) * ((h >> log) + 1);
}
/** The most bytes one binding of `device` may hold. */
function bindLimit(device) {
	return Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
}
/** `cam` (80 bytes): the eye, its right, up and (jittered) forward, the lens, and the pixels drawn. */
function packCam(eye, r, u, f, lensScale, aspect, w, h, orthoDistance = 0) {
	const buf = /* @__PURE__ */ new ArrayBuffer(80);
	const camF = new Float32Array(buf);
	const camU = new Uint32Array(buf);
	camF.set([
		eye[0],
		eye[1],
		eye[2],
		orthoDistance
	], 0);
	camF.set([
		r[0],
		r[1],
		r[2],
		0
	], 4);
	camF.set([
		u[0],
		u[1],
		u[2],
		0
	], 8);
	camF.set([
		f[0],
		f[1],
		f[2],
		0
	], 12);
	camF[16] = lensScale;
	camF[17] = aspect;
	camU[18] = w;
	camU[19] = h;
	return buf;
}
/** `round` (48 bytes): the rows `[y0, y0 + rows)` a band draws, its switches (`ROUND_*`) and LOD radius. */
function packRound(y0, rows, frame, spare = frame?.roundSpare ?? 0) {
	const buf = /* @__PURE__ */ new ArrayBuffer(48);
	const roundU = new Uint32Array(buf);
	roundU[0] = y0;
	roundU[1] = rows;
	roundU[2] = 0;
	roundU[3] = 0xffffffff;
	if (frame?.tile) roundU.set([
		frame.tile.ox,
		frame.tile.oy,
		frame.cw,
		frame.ch
	], 4);
	roundU[8] = 0;
	roundU[9] = 1;
	roundU[10] = spare;
	new Float32Array(buf)[11] = frame?.lodRad ?? 0;
	return buf;
}
/** `lay` (48 bytes): where the scene's sections are in `geo` and the tables, and `sum` in `image`. */
function packLay(m, irecAt, looksAt, sumAt, preset, geoSplit) {
	const buf = /* @__PURE__ */ new ArrayBuffer(48);
	const layU = new Uint32Array(buf);
	const layF = new Float32Array(buf);
	layU[0] = m.meta_aidx;
	layU[1] = m.meta_ops;
	layU[2] = m.prg_len;
	layF[3] = m.cell;
	layU[4] = m.tree_at;
	layU[5] = m.surf_at;
	if ((irecAt | looksAt) & 3) throw new Error("the tables' parts start on 16-byte rows");
	layU[6] = irecAt;
	layU[7] = looksAt;
	layU[8] = 0;
	layU[9] = sumAt;
	layU[10] = preset;
	layU[11] = geoSplit;
	return buf;
}
/** `lit` (96 bytes): the studio's light, the scene's floor and size, the frame's flags, roots and sample, and the slice plane. */
function packLit(l) {
	const buf = /* @__PURE__ */ new ArrayBuffer(96);
	const litF = new Float32Array(buf);
	const litU = new Uint32Array(buf);
	litF.set([
		l.sun[0],
		l.sun[1],
		l.sun[2],
		l.sunE
	], 0);
	litF.set([
		l.sky[0],
		l.sky[1],
		l.sky[2],
		l.floorZ
	], 4);
	litF.set([
		l.center[0],
		l.center[1],
		l.center[2],
		l.radius * 2.4
	], 8);
	litF[12] = l.exposure;
	litF[13] = 2e-5 * l.radius;
	litU[14] = l.flags;
	litU[15] = 0;
	litU[16] = l.roots[0];
	litU[17] = l.roots[1];
	litU[18] = l.sample;
	litU[19] = 0;
	const n = l.slice?.normal;
	litF.set(n && Number.isFinite(l.slice.h) ? [
		n[0],
		n[1],
		n[2],
		Math.max(-1e30, Math.min(1e30, l.slice.h))
	] : [
		0,
		0,
		0,
		0
	], 20);
	return buf;
}
/**
* The formulas' scratch for `alloc` pixels within `maxBind`: `fmem`'s sections (words), its
* pixels' and boxes' room, and where a direct bin's group bytes go (`lut`: its groups and words).
* `liveRoom`: the words of the parts' cells asked each moment which hold any of them (`SceneState.live`).
* `binned`: whether the scene bins boxes by group (`directBin` or `fbin_*`); single-shader scenes need no `fbin`.
*/
function formulaScratch(alloc, maxBind, lut, liveRoom = 0, binned = Boolean(lut)) {
	let cap = alloc;
	const BASE_BOXES = 9e5;
	const wanted = Math.max(BASE_BOXES, Math.min(alloc, 2304e3));
	let boxCap = wanted;
	const binRuns = lut ? lut.groups : 1;
	const lutWords = lut ? lut.words.length + 2 : liveRoom > 0 ? 2 : 0;
	const calcFmem = (c, bc, bins = binRuns * bc) => {
		const listWords = 2 * c + Math.min(c, bc);
		const jobAt = 0;
		const listAt = jobAt + c * FORMULA_JOB_WORDS;
		const carryAt = listAt + listWords;
		const boxAt = carryAt;
		const binAt = boxAt + bc * FORMULA_BOX_WORDS;
		const liveAt = binAt + bins;
		const lutAt = liveAt + liveRoom;
		return {
			jobAt,
			listAt,
			carryAt,
			boxAt,
			binAt,
			liveAt,
			lutAt,
			bytes: (lutAt + lutWords) * 4
		};
	};
	let layout = calcFmem(cap, boxCap);
	const fewer = Math.floor((maxBind - calcFmem(cap, 0).bytes) / 4 / (FORMULA_BOX_WORDS + binRuns + 1));
	if (layout.bytes > maxBind && fewer >= (lut ? 262144 : .75 * BASE_BOXES)) {
		boxCap = Math.min(boxCap, fewer);
		layout = calcFmem(cap, boxCap);
	}
	while ((layout.bytes > maxBind || (FORMULA_CTL_WORDS + boxCap * FORMULA_RES_WORDS) * 4 > maxBind) && (cap > 4096 || boxCap > 4096)) {
		cap = Math.max(4096, Math.floor(cap * .75));
		boxCap = Math.max(4096, Math.floor(boxCap * .75));
		layout = calcFmem(cap, boxCap);
	}
	const boxes = Math.min(boxCap, cap * 31);
	const bins = lut ? lut.groups * boxCap : binned ? boxes : 0;
	layout = calcFmem(cap, boxes, bins);
	return {
		cap,
		limited: cap < alloc || boxCap < wanted,
		boxes,
		layout,
		fatomBytes: (FORMULA_CTL_WORDS + boxes * FORMULA_RES_WORDS) * 4,
		/** `flay`: the scratch's room and sections (`live_at` 0 till the cells are asked: `FLAY_LIVE_AT`). */
		flay: new Uint32Array([
			cap,
			0,
			boxCap,
			layout.jobAt,
			layout.listAt,
			layout.carryAt,
			layout.boxAt,
			layout.binAt,
			0,
			0,
			0,
			0
		])
	};
}
/**
* What a pixel's `gbuf` and `veil` entries (read back together) say was hit: the nearest instance
* and its distance, the solid's or the veil's nearer; null where the pixel is unfinished. A part
* faded to a ghost (`ghosted`) is seen through to the solid behind it, and hit only before none; one
* whose own material is clear is hit as any other.
*/
function readHit(raw, ghosted) {
	return hitAt(new DataView(raw), 0, 32, ghosted);
}
/** The instances the unfinished pixels of `raw` (`gbuf` entries) wait on, added to `into` (lit/formula_walk.wgsl `waits_on`). */
function waitsOn(raw, into) {
	for (let at = 0; at < raw.length; at += 8) if ((raw[at + 6] & 4) !== 0 && raw[at + 5] >= 0x80000000) into.add(raw[at + 5] - 0x80000000);
}
/** `readHit` of the pixel whose `gbuf` entry is at byte `g` of `dv`, its `veil` entry at `v`. */
function hitAt(dv, g, v, ghosted) {
	const flags = dv.getUint32(g + 24, true);
	if ((flags & 4) !== 0) return null;
	let inst = dv.getInt32(g + 16, true);
	let t = dv.getFloat32(g, true);
	if ((flags & 1) !== 0) {
		const veilT = dv.getFloat32(v + 12, true);
		const veilInst = dv.getInt32(v + 28, true) & -0x60000001;
		if (veilInst >= 0 && (inst < 0 || veilT < t && !ghosted(veilInst))) {
			inst = veilInst;
			t = veilT;
		}
	}
	return {
		inst,
		t
	};
}
/**
* Rows of `w` pixels read back as each row's `gbuf` entries then its `veil` entries: per row, the
* runs of columns `[first, last]` that pick `instance` (what `partOf` says a hit is of) and the first and last known hits on any
* part. An unfinished pixel ends a run and marks the row incomplete.
*/
function rowRuns(raw, w, rows, instance, ghosted, partOf = (inst) => inst) {
	const dv = new DataView(raw);
	const stride = w * 64;
	const out = [];
	for (let row = 0; row < rows; row++) {
		const runs = [];
		let scene = null;
		let start = -1;
		let complete = true;
		for (let c = 0; c <= w; c++) {
			const hit = c < w ? hitAt(dv, row * stride + c * 32, row * stride + w * 32 + c * 32, ghosted) : null;
			if (c < w && !hit) complete = false;
			if (hit && hit.inst >= 0) {
				if (scene) scene[1] = c;
				else scene = [c, c];
			}
			if (hit && hit.inst >= 0 && partOf(hit.inst) === instance) {
				if (start < 0) start = c;
			} else if (start >= 0) {
				runs.push([start, c - 1]);
				start = -1;
			}
		}
		out.push({
			runs,
			scene,
			complete
		});
	}
	return out;
}
// ../viewport/web/src/frame.ts
/**
* The interpreter's first picture is left as it is this long for the compiled passes' to take its place, which most
* models' do. Then it is sharpened as it is: a wired printer's compiled passes took 31 s of a new browser profile (2026-12).
*/
var PREVIEW_HELD_MS = 1e3;
/** How long nothing has moved when shaders are made that no picture waits for (`atRest`). */
var AT_REST_MS = 1e3;
var MIN_BAND_ROWS = 64;
var FIRST_BAND_ROWS = 128;
/** Bands whose unfinished/used stats a frame reads back (16 B/band). */
var STAT_BANDS = 1024;
/** The most of `gbuf` read back at once to name the parts a view waits on (`findUndrawn`). */
var UNDRAWN_READ_BYTES = 1 << 24;
/** 2.3M px cap per pass (<= 74 MiB gbuf; settled 5K tiles into native hiResTex). */
var MAX_INTERNAL_PIXELS = 2304e3;
/** A band's rows, from the last frame's time a pixel (`pxMs`, 0: none yet) within `capRows` (`watchdog`: a band passed WATCHDOG_BAND_MS). */
function bandRowsFor(pxMs, w, capRows, watchdog) {
	return Math.min(capRows, pxMs > 0 ? Math.max(watchdog ? 16 : MIN_BAND_ROWS, Math.floor(350 / (pxMs * w))) : FIRST_BAND_ROWS);
}
/** The rounds a band is drawn again with where rays were still on their way after `rounds`. */
function moreRounds(rounds) {
	return rounds < 8 ? 8 : Math.min(128, 2 * rounds);
}
/**
* The bands to draw again with `rounds`, twice those before at most, where the last took `rowMs` a row: each cut to take
* about `BAND_MS`, as one submission too long resets a slow GPU. (A round walks past every box marched before it, so
* twice the rounds are up to four times the work.)
*/
function cutForRounds(bands, rowMs) {
	const most = Math.max(16, Math.floor(350 / Math.max(4 * rowMs, 1e-6)));
	return bands.flatMap(([y0, rows]) => Array.from({ length: Math.ceil(rows / most) }, (_, k) => [y0 + k * most, Math.min(most, rows - k * most)]));
}
/**
* What a resting frame's bands left (`left`: each band's [eyeUnfin, lampUnfin, eyeUsed, lampUsed],
* the used words' top bit an fbox overflow, and one more than the rounds run where rays were still
* on their way), drawn with `eyeRounds` and `lampRounds`: the bands finished's most rounds used; whether to run
* more (`moreRounds`: each passes a box a ray at least, so they end; none helps a ray that was refused)
* (`bumpEye`, `bumpLamp`); and the bands to draw again (`retry`): each unfinished one, halved where
* fbox overflowed (`halves`), and without a bump only those halved, the rest `dropped`.
*/
function checkBands(left, bands, eyeRounds, lampRounds) {
	const eyeUnfin = (b) => left[4 * b] > 0;
	const lampUnfin = (b) => left[4 * b + 1] > left[4 * b];
	const overflowed = (b) => ((left[4 * b + 2] | left[4 * b + 3]) & 0x80000000) !== 0;
	const unfinished = [];
	let eyeUsed = 0;
	let lampUsed = 0;
	for (let b = 0; b < bands.length; b++) if (eyeUnfin(b) || lampUnfin(b)) unfinished.push(b);
	else {
		eyeUsed = Math.max(eyeUsed, left[4 * b + 2] & 255);
		lampUsed = Math.max(lampUsed, left[4 * b + 3] & 255);
	}
	const underWay = (word, rounds) => rounds < 128 && (word & 255) > rounds;
	const bumpEye = bands.some((_, b) => eyeUnfin(b) && underWay(left[4 * b + 2], eyeRounds));
	const bumpLamp = bands.some((_, b) => lampUnfin(b) && underWay(left[4 * b + 3], lampRounds));
	const retry = [];
	const halves = [];
	const dropped = [];
	for (const b of unfinished) {
		const [y0, rows] = bands[b];
		if (overflowed(b) && rows >= 16) {
			const half = rows + 1 >> 1;
			retry.push([y0, half], [y0 + half, rows - half]);
			halves.push(half);
		} else if (bumpEye || bumpLamp) retry.push([y0, rows]);
		else dropped.push([y0, rows]);
	}
	return {
		unfinished,
		eyeUsed,
		lampUsed,
		bumpEye,
		bumpLamp,
		retry,
		halves,
		dropped
	};
}
/**
* A frame's compute work in one compute pass (`fuse`): Dawn pays a pass's begin and end, and Vulkan a
* barrier over everything, for each of a frame's ten passes and three `clearBuffer`s; within a pass each
* dispatch is a usage scope of its own, so what one writes the next reads (and `seedTex`, written by the
* seed's and read by the eye's, may share one). Ended before anything that is no dispatch (a copy, a
* render pass, an overlay's passes, `finish`) and begun again after. Unfused (a pick, profiling), each
* dispatch's pass is its own, timed while profiling (`GpuTimer.passDesc`).
*/
var FrameEncoder = class {
	timer;
	fargs;
	fuse;
	cp = null;
	tsWrites = void 0;
	sheetsWrites = void 0;
	/** The frame's timed span began with its compute pass (`timeFrom`). */
	timed = false;
	constructor(timer, fargs, fuse) {
		this.timer = timer;
		this.fargs = fargs;
		this.fuse = fuse;
	}
	/** The frame's next compute pass begins its timed span. */
	timeFrom(writes) {
		this.tsWrites = writes;
	}
	/** The next clear walls' passes (`sheets`) are a compute pass of their own, timed by `writes`. */
	timeSheets(writes) {
		this.sheetsWrites = writes;
	}
	/** The frame's compute pass, begun if need be; none unfused. */
	cpOf(enc) {
		if (!this.fuse) return void 0;
		if (!this.cp) {
			if (this.tsWrites) {
				this.cp = enc.beginComputePass({
					label: "frame-compute",
					timestampWrites: this.tsWrites
				});
				this.tsWrites = void 0;
				this.timed = true;
			} else this.cp = enc.beginComputePass({ label: "frame-compute" });
		}
		return this.cp;
	}
	/** The frame's compute pass ended (before a copy, a render pass, `finish`). */
	end() {
		this.cp?.end();
		this.cp = null;
	}
	finish(enc) {
		this.end();
		return enc.finish();
	}
	/** One dispatch's pass: the frame's, else one of its own, ended by `done`. */
	begin(enc, label) {
		return this.cpOf(enc) ?? enc.beginComputePass(this.timer.passDesc(label));
	}
	done(cp) {
		if (cp !== this.cp) cp.end();
	}
	/** `p` over `gx` x `gy` workgroups. */
	pass(enc, p, gx, gy, label = "pass") {
		const cp = this.begin(enc, label);
		cp.setPipeline(p.pipeline);
		cp.setBindGroup(0, p.group);
		cp.dispatchWorkgroups(gx, gy, 1);
		this.done(cp);
	}
	/** A clear: a dispatch in the frame's pass, else `clearBuffer` (`left`'s and, with formulas, theirs; theirs; the painted pixels' count). */
	clear(enc, passes, which, left, fatom) {
		const clears = passes.clears;
		const pass = !clears ? null : which === "frame" ? passes.formula ? clears.frame : clears.left : clears[which];
		if (this.fuse && pass) {
			const cp = this.cpOf(enc);
			cp.setPipeline(pass.pipeline);
			cp.setBindGroup(0, pass.group);
			cp.dispatchWorkgroups(1, 1, 1);
			return;
		}
		this.end();
		if (which === "frame") {
			enc.clearBuffer(left, 0, 320);
			if (passes.formula) enc.clearBuffer(fatom, 0, FORMULA_CTL_BYTES);
		} else if (which === "fatom") enc.clearBuffer(fatom, 0, FORMULA_CTL_BYTES);
		else enc.clearBuffer(left, 60, 4);
	}
	/** A pass that plans (`plan`, one workgroup) then runs `p`, each in turn, over what it planned (the indirect arguments at `at`). */
	planned(enc, label, plan, p, at) {
		const cp = this.begin(enc, label);
		cp.setPipeline(plan.pipeline);
		cp.setBindGroup(0, plan.group);
		cp.dispatchWorkgroups(1, 1, 1);
		for (const x of Array.isArray(p) ? p : [p]) {
			cp.setPipeline(x.pipeline);
			cp.setBindGroup(0, x.group);
			cp.dispatchWorkgroupsIndirect(this.fargs, at);
		}
		this.done(cp);
	}
	/**
	* The clear walls over the rows the eye's pass just drew: a group for each tile it listed, and no other. Then `left`, over
	* the pixels `p` left it. `blocks`: those are a pixel a block (`roundBlocks`), and the others are filled in from them.
	*/
	sheets(enc, plan, p, planLeft, left, blocks = null) {
		if (!plan) return;
		const timed = this.fuse && this.sheetsWrites;
		if (timed) {
			this.end();
			this.cp = enc.beginComputePass({
				label: "frame-sheets",
				timestampWrites: timed
			});
			this.sheetsWrites = void 0;
		}
		this.planned(enc, "sheets", blocks ? blocks.planCoarse : plan, p, 64);
		if (left && planLeft) this.planned(enc, "sheets-left", planLeft, left, 80);
		if (blocks) this.planned(enc, "veil-fill", blocks.planFill, [blocks.gather, blocks.fill], 64);
		if (timed) this.end();
	}
	/** The painted pixels the shade left, with their paint (`plan_paint`: their groups). */
	shadePaint(enc, planPaint, paint) {
		this.planned(enc, "shade-paint", planPaint, paint, 80);
	}
	/** Which cells of the parts in windows hold any of them now: `ask` over the top layer's `tops` blocks, then over what each layer left, `next` between. */
	live(enc, { ask, next }, tops) {
		for (const pass of ask) this.pass(enc, pass, tops, 1, "live");
		for (let layer = 1; layer < 4; layer++) this.planned(enc, "live", next, ask, F_LIVE_ARGS);
	}
	/**
	* The formulas' rounds after the eye's (or the lamp's) pass. `moving`: a moving picture drawn with its own eye
	* (`eyeFast`), whose later walks are in singles too (`eyeAgainFast`), as its lamp's parked quads' are (`lampAgainFast`).
	* `busy`: the rounds that lately had boxes to march; those past them are marched by one pass (`every`), not each group's: a browser
	* checks each indirect dispatch with a buffer and a dispatch of its own, empty or not (a printer's 83 a frame: 33 ms of an RTX 3080's, idle).
	*/
	formulaRounds(enc, passes, lamp, rounds, moving = false, busy = rounds) {
		const fpass = passes.formula;
		if (!fpass) return;
		const cp = this.begin(enc, lamp ? "lamp-formula" : "eye-formula");
		const exec = (p, indirectOff) => {
			cp.setPipeline(p.pipeline);
			cp.setBindGroup(0, p.group);
			if (indirectOff !== null) cp.dispatchWorkgroupsIndirect(this.fargs, indirectOff);
			else cp.dispatchWorkgroups(1, 1, 1);
		};
		const eyeAgain = moving && passes.eyeAgainFast ? passes.eyeAgainFast : fpass.eyeAgain;
		const lampAgain = moving && passes.lampAgainFast ? passes.lampAgainFast : fpass.lampAgain;
		const { marches, normals } = moving && fpass.moving ? fpass.moving : fpass;
		const grouped = (fpass.directBin || fpass.bin !== null) && normals.length === marches.length;
		for (let rIdx = 0; rIdx < rounds; rIdx++) {
			const every = rIdx >= busy && marches.length > 1 ? fpass.every : void 0;
			if (every) {
				exec(fpass.planMarch, null);
				exec(every[0], 16);
			} else if (fpass.directBin) {
				exec(fpass.planDirect, null);
				marches.forEach((mPass, g) => exec(mPass, 112 + 16 * g));
			} else if (fpass.bin) {
				exec(fpass.planBin, null);
				exec(fpass.bin[0], 96);
				exec(fpass.planGroups, null);
				exec(fpass.bin[1], 96);
				marches.forEach((mPass, g) => exec(mPass, 112 + 16 * g));
			} else {
				exec(fpass.planMarch, null);
				for (const mPass of marches) exec(mPass, 16);
			}
			exec(fpass.settle, 48);
			if (!lamp && every) exec(every[1], 48);
			else if (!lamp) normals.forEach((nPass, g) => exec(nPass, grouped ? F_NORM_ARGS + 16 * g : 48));
			exec(fpass.planWalk, null);
			exec(rIdx + 1 < rounds ? lamp ? lampAgain : eyeAgain : lamp ? fpass.leaveLamp : fpass.leaveEye, 0);
		}
		this.done(cp);
	}
};
// ../viewport/web/src/shader_plan.ts
function sameFlags(a, b) {
	return a.useGeoHi === b.useGeoHi && a.opsReg64 === b.opsReg64 && a.hasClear === b.hasClear;
}
var veilFillJobs = {
	planCoarse: {
		label: "veil-plan-coarse",
		entry: "plan_coarse",
		code: VEIL_FILL_WGSL,
		bindings: [
			40,
			42,
			54
		]
	},
	planFill: {
		label: "veil-plan-fill",
		entry: "plan_fill",
		code: VEIL_FILL_WGSL,
		bindings: [42, 54]
	},
	gather: {
		label: "veil-gather",
		entry: "gather",
		code: VEIL_FILL_WGSL,
		bindings: [
			0,
			21,
			25,
			40,
			42
		]
	},
	fill: {
		label: "veil-fill",
		entry: "fill",
		code: VEIL_FILL_WGSL,
		bindings: [
			0,
			21,
			25,
			40,
			42
		]
	}
};
function noPasses() {
	return {
		eye: null,
		eyeFast: null,
		eyeAgainFast: null,
		lampAgainFast: null,
		clears: null,
		sheets: null,
		sheetsPaint: null,
		sheetsFast: null,
		sheetsFastPaint: null,
		sheetsOverride: null,
		sheetsOverrideFast: null,
		sheetsOverrideLeft: null,
		sheetsOverrideLeftFast: null,
		planOverrideLeft: null,
		veilFill: null,
		planSheets: null,
		lamp: null,
		lampFast: null,
		ao: null,
		aoFast: null,
		ground: null,
		shade: null,
		shadePaint: null,
		planPaint: null,
		formula: null
	};
}
/** Every pass made, each once (to bind them all again: `Renderer.rebindAll`). */
function allPasses(p) {
	const out = [];
	const add = (...ps) => {
		for (const x of ps) if (x) out.push(x);
	};
	add(p.eye, p.eyeFast, p.eyeAgainFast, p.lampAgainFast);
	if (p.clears) add(p.clears.frame, p.clears.left, p.clears.fatom, p.clears.painted);
	add(p.sheets, p.sheetsPaint, p.sheetsFast, p.sheetsFastPaint, p.sheetsOverride, p.sheetsOverrideFast, p.sheetsOverrideLeft, p.sheetsOverrideLeftFast, p.planOverrideLeft, p.planSheets, p.lamp, p.lampFast, p.ao, p.aoFast, p.ground);
	if (p.veilFill) add(p.veilFill.planCoarse, p.veilFill.planFill, p.veilFill.gather, p.veilFill.fill);
	add(...p.shade ?? [], ...p.shadePaint ?? [], p.planPaint);
	const f = p.formula;
	if (f) {
		add(f.eyeAgain, f.lampAgain, f.planMarch, f.planWalk, f.leaveEye, f.leaveLamp, f.settle, f.planBin, f.planGroups, f.planDirect);
		add(...f.marches, ...f.bin ?? [], ...f.normals);
	}
	if (f?.live) add(...f.live.ask, f.live.next);
	if (f?.every) add(...f.every);
	if (f?.moving) add(f.moving.marches.at(-1), f.moving.normals.at(-1));
	return out;
}
var TINT_SAFE_SWITCH_CASES = 12e3;
function exceedsTintSwitchLimit(code) {
	if (!code || code.length < 15e4) return false;
	let count = 0;
	let pos = 0;
	while ((pos = code.indexOf("case ", pos)) !== -1) {
		count++;
		if (count > TINT_SAFE_SWITCH_CASES) return true;
		pos += 5;
	}
	return false;
}
/** Where in `shaderPlan`'s jobs the lamp's is. */
var LAMP_AT = 2;
function job(label, entry, code, bindings = bindingsOf(code)) {
	return {
		label,
		entry,
		code,
		bindings
	};
}
var compact = {
	treeStack: 12,
	brickDepth: 3
};
var thinGlass = {
	treeStack: 4,
	brickDepth: 3
};
var sheetsBindings = [
	0,
	1,
	2,
	4,
	5,
	7,
	20,
	21,
	25,
	40,
	42
];
function makeLibrary(fused, wide) {
	const walk = {
		geoHi: wide,
		opsReg64: !wide,
		bounded: false
	};
	const jobs = [];
	const add = (j) => {
		jobs.push(j);
		return j;
	};
	const both = (make) => {
		const off = make(false), on = make(true);
		return (flag) => flag ? on : off;
	};
	const eye = {
		...walk,
		deferNormal: true,
		eyeRay: true
	};
	const lamp = {
		...walk,
		needNormal: false,
		canCap: false,
		useLod: false
	};
	const ao = {
		...lamp,
		bounded: true,
		canCap: true
	};
	const walls = {
		...walk,
		useLod: false
	};
	const scene = both((parked) => {
		const ray = (label, entry, source, spec, marks = []) => add(job(label, entry, parked ? buildLitParked(fused, source, spec, entry, marks) : buildLitChanging(fused, source, null, marks, spec, entry)));
		const eyePass = ray("eye", "eye", EYE_WITH_SEEDS, eye, parked ? [] : ["//DEPTH:"]);
		const lampPass = both((seed) => ray("lamp", "lamp", seed ? LAMP_WITH_SEEDS : RAW_PASSES.lamp, lamp));
		const eyeAgain = parked ? ray("eye_again", "eye_again", RAW_PASSES.eye, eye) : null;
		const lampAgain = parked ? ray("lamp_again", "lamp_again", RAW_PASSES.lamp, lamp) : null;
		const moving = (small, lean) => {
			const spec = {
				fastF32: true,
				...small ? { treeStack: stackCapOf(127) } : lean ? compact : {}
			};
			const front = {
				...eye,
				...spec,
				useLod: !small
			};
			const shadow = {
				...lamp,
				...spec
			};
			return {
				eyeFast: ray("eye-fast", "eye", EYE_WITH_SEEDS, front),
				lampFast: ray("lamp-fast", "lamp_half", small ? RAW_PASSES.lamp : LAMP_WITH_SEEDS, shadow, ["//M:", ...parked ? ["//QM:"] : []]),
				eyeAgainFast: parked ? ray("eye_again-fast", "eye_again", RAW_PASSES.eye, front) : null,
				lampAgainFast: parked ? ray("lamp_again-fast", "lamp_again", RAW_PASSES.lamp, shadow) : null
			};
		};
		const full = moving(false, false);
		return {
			eye: eyePass,
			lamp: lampPass,
			eyeAgain,
			lampAgain,
			small: wide ? full : moving(true, false),
			compact: wide ? full : moving(false, true),
			full
		};
	});
	const glassBindings = wide ? sheetsBindings : sheetsBindings.filter((b) => b !== 5);
	const glass = (spec) => both((split) => both((fast) => add(job(fast ? "sheets-fast" : "sheets", "sheets_tiled", buildLitSheets(fused, null, fast, false, spec, split, "sheets_tiled"), glassBindings))));
	const sheets = glass(walls);
	const thin = wide ? () => sheets : both((clearDull) => glass({
		...walls,
		...thinGlass,
		clearDull
	}));
	const shade = both((paint) => both((withAo) => add(job(withAo ? "shade-ao" : "shade-no-ao", "shade", buildLitShade(fused, null, withAo, walk, true, paint), [
		0,
		1,
		7,
		20,
		21,
		25,
		26,
		28,
		29,
		30,
		33,
		40,
		41,
		42,
		2
	]))));
	const plan = buildLitParked(fused, "", walk);
	const control = (entry, bindings) => add(job(entry, entry, plan, bindings));
	return {
		jobs,
		scene,
		sheets,
		thin,
		shade,
		planSheets: add(job("plan-sheets", "plan_sheets", PLAN_SHEETS_WGSL, [42, 54])),
		planPaint: add(job("plan-paint", "plan_paint", PLAN_SHEETS_WGSL, [42, 54])),
		ground: add(job("ground-cast", "ground_cast", buildLitGround(fused, lamp))),
		ao: add(job("ao", "ao", buildLitChanging(fused, RAW_PASSES.ao, null, ["//G:"], ao, "ao"))),
		aoFast: both((lean) => add(job("ao-fast", "ao_half", buildLitChanging(fused, RAW_PASSES.ao, null, ["//M:", "//G:"], {
			...ao,
			...lean && !wide ? compact : {},
			fastF32: true
		}, "ao_half")))),
		march: control("fplan_march", [52, 54]),
		walk: control("fplan_walk", [
			49,
			52,
			54
		]),
		leaveEye: control("fleave_eye", [
			0,
			21,
			40,
			41,
			42,
			49,
			50,
			52
		]),
		leaveLamp: control("fleave_lamp", [
			0,
			21,
			40,
			41,
			42,
			49,
			50,
			52
		]),
		bin: control("fplan_bin", [52, 54]),
		groups: control("fplan_groups", [52, 54]),
		direct: control("fplan_direct", [
			49,
			52,
			54
		])
	};
}
function libraryOf(fused) {
	const single = makeLibrary(fused, false);
	const wide = makeLibrary(fused, true);
	return {
		single,
		wide,
		jobs: [...single.jobs, ...wide.jobs]
	};
}
var libraries = /* @__PURE__ */ new Map();
function baseShaders(fused) {
	let library = libraries.get(fused);
	if (!library) libraries.set(fused, library = libraryOf(fused));
	return library;
}
/**
* The passes a scene's manifest takes, compiled (`loadBundle`) or begun before its payload is
* read (`prewarm`): with its geometry past Bank 0 (`useGeoHi`), its ops in 64 registers
* (`buildOpsReg64`) and clear instances (`hasClear`). `lodSet`: `setLod` asked for a size, so the
* eye's passes take LOD proxies whatever the scene. `made`: whether a pass is made already.
*/
function shaderPlan(m, { useGeoHi, opsReg64, hasClear }, fused, lodSet, sharedPaint = false, made = () => false) {
	const hasFormulas = hasFormulasOf(m);
	const interpCode = m.has_moving && m.interp ? buildInterpWgsl(m.interp) : null;
	const shadePaintInterpCode = m.has_moving && m.interp ? buildShadePaintInterpWgsl(m.interp, sharedPaint) : null;
	const rawGroups = m.compiled_groups && m.compiled_groups.length > 0 ? m.compiled_groups : null;
	const safeGroups = rawGroups && (!interpCode || rawGroups.length <= 32) && rawGroups.every((g) => !exceedsTintSwitchLimit(g)) ? rawGroups : null;
	const compiledGroups = safeGroups && (!m.hybrid || interpCode && m.hybrid.ids.length <= TINT_SAFE_SWITCH_CASES) ? safeGroups : null;
	const hybridCode = compiledGroups && m.hybrid ? buildInterpWgsl(m.hybrid, m.hybrid.ids) : null;
	const movingHybrid = hybridCode && m.hybrid?.moving && !exceedsTintSwitchLimit(m.hybrid.moving) ? m.hybrid.moving : null;
	const fastTexts = compiledGroups ? hybridCode ? [...compiledGroups, hybridCode] : compiledGroups : null;
	const fastBins = fastTexts ? formulaGroupWgsl(fastTexts.map(formulaMineIds)) : null;
	const directLut = fastBins ? formulaGroupLut(fastTexts.map(formulaMineIds)) : null;
	const safeEmpty = m.compiled_empty && !exceedsTintSwitchLimit(m.compiled_empty) ? m.compiled_empty : null;
	const fastSettle = hybridCode ?? safeEmpty;
	const safePaint = m.compiled_paint && (!shadePaintInterpCode || m.compiled_paint.length <= 128e3) && !exceedsTintSwitchLimit(m.compiled_paint) ? m.compiled_paint : null;
	const baseSpec = {
		geoHi: useGeoHi,
		bounded: false,
		opsReg64
	};
	const withGeoHi = (bindings) => useGeoHi ? bindings : bindings.filter((b) => b !== 5);
	const lone = compiledGroups?.length === 1 && !hybridCode ? compiledGroups[0] : null;
	const quick = lone !== null && lone.length <= 25e4;
	const ahead = quick && interpCode && m.marched <= 8e4 ? interpreterJobs(fused, interpCode, baseSpec, withGeoHi) : null;
	const deferCompiled = Boolean(fastTexts && interpCode && (!quick || ahead?.every(made)));
	const initialFormulaTexts = deferCompiled ? [interpCode] : fastTexts ?? (interpCode ? [interpCode] : []);
	const settleText = !deferCompiled && compiledGroups && fastSettle ? fastSettle : interpCode;
	const first = deferCompiled && lone !== null ? bendingFirst(lone, m.interp) : null;
	const hasAnyPaint = m.looks.some((l) => l[7] !== 0);
	const paintText = m.has_moving && hasAnyPaint ? safePaint ?? shadePaintInterpCode : null;
	const clearNeedsFormulas = hasFormulas || Boolean(m.clear_needs_formulas);
	const clearPainted = clearPaintedOf(m);
	const inlineFormulaText = !clearNeedsFormulas ? null : clearPainted && (interpCode || !hasFormulas && safePaint) ? interpCode ?? safePaint : quick || !interpCode ? lone : interpCode;
	const clearHasFormulas = clearHasFormulasOf(m);
	const leavesBoxes = clearHasFormulas && inlineFormulaText !== null;
	const leavesPaint = !clearHasFormulas && clearPainted && paintText !== null;
	const sheetsSupportsFormulas = !hasFormulas || Boolean(inlineFormulaText);
	const parked = hasFormulas && initialFormulaTexts.length > 0;
	const usingInterp = parked && (deferCompiled || !compiledGroups);
	const library = baseShaders(fused);
	const base = useGeoHi || !opsReg64 ? library.wide : library.single;
	const rays = base.scene(parked);
	const { lean, small, seed, leanGlass, dull } = walkFlags(m, sheetsSupportsFormulas);
	const eyeLod = !small || lodSet;
	const glass = (leanGlass ? base.thin(dull) : base.sheets)(leavesBoxes || leavesPaint);
	const shade = base.shade(paintText !== null);
	const sheetsLeft = (fast) => job(fast ? "sheets-left-fast" : "sheets-left", "sheets_left", buildLitSheets(fused, inlineFormulaText, fast, true, {
		...baseSpec,
		useLod: false
	}, false, "sheets_left"));
	const sheetsOverride = (fast) => ({
		tiles: base.sheets(inlineFormulaText !== null)(fast),
		left: inlineFormulaText === null ? null : sheetsLeft(fast)
	});
	const sheetsOverrideJobs = {
		rest: sheetsOverride(false),
		fast: sheetsOverride(true),
		planLeft: base.planPaint
	};
	const sheetsPaint = (fast) => job(fast ? "sheets-fast-paint" : "sheets-paint", "sheets_paint", buildLitSheets(fused, paintText, fast, false, {
		...baseSpec,
		useLod: false
	}, false, "sheets_paint"), withGeoHi(sheetsBindings));
	const shadePaintJob = (ao) => paintText === null ? null : shadePaintOf(fused, paintText, ao, baseSpec, withGeoHi);
	const jobs = [
		rays.eye,
		glass(false),
		rays.lamp(seed),
		shade(false),
		base.planSheets
	];
	const paintAt = paintText === null ? null : jobs.length;
	if (paintText !== null) jobs.push(shadePaintJob(false), base.planPaint);
	const sheetsRest = leavesBoxes ? sheetsLeft : leavesPaint ? sheetsPaint : null;
	const sheetsPaintAt = sheetsRest === null ? null : jobs.length;
	if (sheetsRest !== null) jobs.push(sheetsRest(false));
	if (sheetsRest !== null && paintText === null) jobs.push(base.planPaint);
	const planPaintAt = paintAt !== null ? paintAt + 1 : sheetsPaintAt !== null ? sheetsPaintAt + 1 : null;
	const moving = {
		...!eyeLod ? rays.small : lean ? rays.compact : rays.full,
		sheetsFast: hasClear ? glass(true) : null,
		sheetsFastPaint: hasClear && sheetsRest !== null ? sheetsRest(true) : null
	};
	const aoJobs = {
		ao: base.ao,
		aoFast: base.aoFast(lean),
		shade: shade(true),
		shadePaint: shadePaintJob(true)
	};
	const groundJob = base.ground;
	const ranges = parked && m.compiled_ranges && !exceedsTintSwitchLimit(m.compiled_ranges) ? m.compiled_ranges : null;
	const liveJob = (entry, text) => job(entry, entry, buildLitFormulaLive(fused, text, entry, baseSpec));
	const liveJobs = ranges === null ? null : [...rangesApart(ranges).map((text) => liveJob("flive", text)), liveJob("flive_next", ranges)];
	const nGroups = parked ? initialFormulaTexts.length : 0;
	const initialBins = parked && settleText ? formulaGroupWgsl(initialFormulaTexts.map(formulaMineIds)) : null;
	const initialDirect = Boolean(initialBins && directLut && !deferCompiled);
	const formulaBase = jobs.length;
	if (parked && settleText) {
		jobs.push(rays.eyeAgain, rays.lampAgain, base.march, base.walk, base.leaveEye, base.leaveLamp, settleOf(fused, settleText, baseSpec, withGeoHi), base.bin, base.groups, base.direct);
		jobs.push(...marchJobs(fused, initialFormulaTexts, initialBins, !initialDirect, baseSpec, withGeoHi, ""));
	}
	return {
		jobs,
		moving,
		aoJobs,
		groundJob,
		liveJobs,
		nGroups,
		formulaBase,
		paintAt,
		sheetsPaintAt,
		planPaintAt,
		sheetsOverrideJobs,
		eyeLod,
		parked,
		settleText,
		deferCompiled,
		first,
		fastTexts,
		fastSettle,
		fastBins,
		directLut,
		initialBins,
		initialDirect,
		hybridCode,
		movingHybrid,
		baseSpec,
		withGeoHi,
		sheetsSupportsFormulas,
		usingInterp
	};
}
/**
* What a first picture is drawn with on nearly every machine, whatever its model, the most waited for first: made ahead,
* a model waits for none of them. (Its formulas' own shaders take the interpreter's place as they are made. Not the
* lamp's, `lateJobs`: a large scene turns at half the pictures a second with them till its moving ones are made.)
*/
function firstShaders(fused, sharedPaint) {
	const { scene, sheets, shade, planSheets, planPaint, march, walk, leaveEye, leaveLamp, bin, groups, direct } = baseShaders(fused).single;
	const { eye, eyeAgain } = scene(true);
	const spec = {
		geoHi: false,
		bounded: false,
		opsReg64: true
	};
	const one = (bindings) => bindings.filter((b) => b !== 5);
	return [
		eye,
		eyeAgain,
		shade(true)(false),
		sheets(true)(false),
		sheets(false)(false),
		...COMMON_PAINTS.map((c) => shadePaintOf(fused, buildShadePaintInterpWgsl(c, sharedPaint), false, spec, one)),
		...COMMON_FORMULAS.flatMap((c) => interpreterJobs(fused, buildInterpWgsl(c), spec, one)),
		planSheets,
		planPaint,
		march,
		walk,
		leaveEye,
		leaveLamp,
		bin,
		groups,
		direct,
		scene(false).eye
	];
}
function interpreterJobs(fused, text, spec, withGeoHi) {
	return [...marchJobs(fused, [text], null, false, spec, withGeoHi, ""), settleOf(fused, text, spec, withGeoHi)];
}
function shadePaintOf(fused, paint, ao, spec, withGeoHi) {
	return job(ao ? "shade-paint-ao" : "shade-paint-no-ao", "shade_paint", buildLitShade(fused, paint, ao, spec, true), [
		0,
		1,
		7,
		20,
		21,
		25,
		26,
		28,
		29,
		30,
		33,
		40,
		42,
		...withGeoHi([
			2,
			4,
			5
		])
	]);
}
function settleOf(fused, text, spec, withGeoHi) {
	return job("fsettle", "fsettle", buildLitFormulaMarch(fused, text, 0, spec), withGeoHi(SETTLE_BINDINGS));
}
var MARCH_BINDINGS = {
	fmarch: [
		0,
		2,
		4,
		5,
		7,
		20,
		40,
		41,
		42,
		49,
		50,
		52
	],
	fnormal: [
		0,
		2,
		4,
		5,
		7,
		20,
		21,
		40,
		41,
		49,
		50,
		52
	]
};
var SETTLE_BINDINGS = [
	0,
	1,
	4,
	5,
	7,
	20,
	21,
	40,
	41,
	42,
	49,
	50,
	52
];
/**
* Each formula group's march and normals (`fmarch`, `fnormal`: `entries`) from its text, then where several
* groups' shaders march (`bins`) and the walk does not bin their boxes itself (`binPasses`), the
* passes binning them (`fbin_count`, `fbin_scatter`). `suffix`: the moving passes' labels' ('-fast').
*/
function marchJobs(fused, texts, bins, binPasses, spec, withGeoHi, suffix, firstGroup = 0, entries = ["fmarch", "fnormal"]) {
	const jobs = [];
	texts.forEach((text, i) => {
		const g = firstGroup + i;
		const code = buildLitFormulaMarch(fused, text, 0, spec, bins ? g : null);
		for (const entry of entries) jobs.push({
			label: `${entry}${suffix}-${g}`,
			entry,
			code: marchWgsl(code, entry),
			bindings: withGeoHi(MARCH_BINDINGS[entry])
		});
	});
	if (bins && binPasses) {
		const bindings = withGeoHi([
			4,
			5,
			7,
			49,
			50,
			52
		]);
		for (const entry of ["fbin_count", "fbin_scatter"]) jobs.push({
			label: `${entry}${suffix}`,
			entry,
			code: buildLitFormulaBin(fused, bins, entry, spec),
			bindings
		});
	}
	return jobs;
}
/**
* Which of `plan.jobs` a first picture is right without, by their place among them: what finishes the clear walls that
* hold paint or formulas (till then in one plain face: `ROUND_ALL_HERE`), and the lamp's where the quality casts no
* shadows. Beside the others they held it back: a printer's own took an RTX 3080 9 s.
*/
function lateJobs({ sheetsPaintAt, parked, settleText, formulaBase }, shadows) {
	return [...sheetsPaintAt === null ? [] : [sheetsPaintAt], ...shadows ? [] : [LAMP_AT, ...parked && settleText ? [formulaBase + 1] : []]];
}
/** The formulas' passes made of a plan's first jobs (`compiled`, in `plan.jobs`' order; null: late), or none. */
function formulaPassesOf(plan, compiled) {
	const { parked, settleText, nGroups, formulaBase: at } = plan;
	if (!parked || !settleText) return null;
	const marches = [];
	const normals = [];
	for (let g = 0; g < nGroups; g++) {
		marches.push(compiled[at + 10 + g * 2]);
		normals.push(compiled[at + 11 + g * 2]);
	}
	const binAt = at + 10 + nGroups * 2;
	return {
		eyeAgain: compiled[at],
		lampAgain: compiled[at + 1],
		planMarch: compiled[at + 2],
		planWalk: compiled[at + 3],
		leaveEye: compiled[at + 4],
		leaveLamp: compiled[at + 5],
		settle: compiled[at + 6],
		planBin: compiled[at + 7],
		planGroups: compiled[at + 8],
		planDirect: compiled[at + 9],
		marches,
		bin: plan.initialBins && !plan.initialDirect ? [compiled[binAt], compiled[binAt + 1]] : null,
		directBin: plan.initialDirect,
		normals,
		...plan.deferCompiled ? { every: [marches[0], normals[0]] } : {}
	};
}
/** The most of a group's text its bending parts' formulas may be to have their own shader first (`bendingFirst`): past it, that is hardly made sooner than the group's. */
var BENDING_FIRST_SHARE = .5;
/**
* A group's formulas in two shaders, till its own is made: those of the parts that bend as the model plays, and the
* interpreter for the others. (Kestrel's eleven cables: interpreted, 70 ms a moving picture; their own shader is made in
* 0.4 s, the whole group's in 1.8.) Null where most of the group bends, or none.
*/
function bendingFirst(group, interp) {
	const all = formulaMineIds(group);
	const bends = bendingIds(group);
	if (!all || bends.length === 0) return null;
	const text = formulasOf(group, bends);
	if (text.length > group.length * BENDING_FIRST_SHARE) return null;
	const own = new Set(bends);
	return [text, buildInterpWgsl(interp, all.filter((id) => !own.has(id)))];
}
/** The marches of `bendingFirst`, each reading every box: the interpreter's scene has its boxes in no groups. */
function firstJobs({ first, baseSpec, withGeoHi }, fused) {
	return first ? marchJobs(fused, first, null, false, baseSpec, withGeoHi, "-first", 0, ["fmarch"]) : [];
}
/**
* Where a scene first draws its formulas with the interpreter (`deferCompiled`): the compiled groups'
* passes, made in the background (`WebGpuPlayer.loadBundle`) to take its place (`upgradeFormula`). Not their
* normals, two thirds of the text: the interpreter's do, to 3e-5 the same, till there is time for them (`normalJobs`).
*/
function upgradeJobs(plan, fused) {
	const { deferCompiled, fastTexts, fastSettle, settleText, fastBins, directLut, baseSpec, withGeoHi } = plan;
	if (!deferCompiled || !fastTexts) return null;
	return [
		{
			label: "fsettle-fast",
			entry: "fsettle",
			code: buildLitFormulaMarch(fused, fastSettle ?? settleText, 0, baseSpec),
			bindings: withGeoHi(SETTLE_BINDINGS)
		},
		...marchJobs(fused, fastTexts, fastBins, !directLut, baseSpec, withGeoHi, "-fast", 0, ["fmarch"]),
		...plan.movingHybrid ? marchJobs(fused, [plan.movingHybrid], fastBins, false, baseSpec, withGeoHi, "-moving", fastTexts.length - 1, ["fmarch"]) : []
	];
}
/** A moving picture's own passes, null where the scene has none of one. */
function movingJobs({ moving: m }) {
	return [
		m.eyeFast,
		m.lampFast,
		m.sheetsFast,
		m.sheetsFastPaint,
		m.eyeAgainFast,
		m.lampAgainFast
	];
}
/** `f` drawing with the compiled groups' passes (`made`, in `upgradeJobs`' order). */
function upgradeFormula(f, plan, made) {
	const n = plan.fastTexts.length;
	f.settle = made[0];
	f.marches = made.slice(1, 1 + n);
	f.bin = plan.fastBins && !plan.directLut ? [made[1 + n], made[2 + n]] : null;
	f.directBin = Boolean(plan.directLut);
	if (plan.movingHybrid && made.at(-1)) f.moving = {
		marches: [...f.marches.slice(0, -1), made.at(-1)],
		normals: f.normals
	};
}
/**
* The compiled groups' own normals, for `upgradeNormals`: 3 ms a frame of a machine's cables quicker than the
* interpreter's. (Each made when asked for: a machine's are 7 million characters together.)
*/
function* normalJobs(plan, fused) {
	const { fastTexts, fastBins, movingHybrid, baseSpec, withGeoHi } = plan;
	const normals = (text, suffix, g) => marchJobs(fused, [text], fastBins, false, baseSpec, withGeoHi, suffix, g, ["fnormal"]);
	for (const [g, text] of fastTexts.entries()) yield* normals(text, "-fast", g);
	if (movingHybrid) yield* normals(movingHybrid, "-moving", fastTexts.length - 1);
}
/** `f`'s normals from the compiled groups' passes (`made`, in `normalJobs`' order). */
function upgradeNormals(f, plan, made) {
	const n = plan.fastTexts.length;
	f.normals = made.slice(0, n);
	if (f.moving) f.moving.normals = [...f.normals.slice(0, -1), made[n]];
}
/** Whether a clear body is drawn from formulas, not its paint alone (bundle.rs; older bundles: `clear_needs_formulas`). */
function clearHasFormulasOf(m) {
	return m.clear_has_formulas ?? Boolean(m.clear_needs_formulas);
}
/** The fixed passes this scene can use. Keep delta validation and selection in step.
* The small sheets pass only draws the original clear tree. Overrides have their own full walk. */
function walkFlags(m, overrides) {
	const instances = withPieces(m);
	const n = instances.length;
	const clear = instances.reduce((count, inst) => count + Number(inst.clear), 0);
	const lean = stackCapOf(n) <= compact.treeStack && brickDepthOf(m, false, overrides) <= compact.brickDepth;
	const leanGlass = clear <= thinGlass.treeStack && brickDepthOf(m, true, overrides) <= thinGlass.brickDepth;
	const dull = leanGlass && m.instances.some((inst) => {
		const look = m.looks[inst.look];
		return inst.clear && look[5] < .3 && look[7] === 0;
	});
	return {
		lean,
		small: n < 128,
		seed: n < 65535 && n - clear >= 128,
		leanGlass,
		dull
	};
}
/**
* Room for a body's walk back up its tree of blocks (shader.wgsl `BRICK_DEPTH`): the deepest body an instance
* in the clear bodies' tree (`clear`), or the solid ones', may show at any time (`moving_parts`' windows); any
* instance's where an override may move it from one tree to the other (`overrides`). At least 1.
*/
function brickDepthOf(m, clear, overrides) {
	const slots = /* @__PURE__ */ new Map();
	for (const mp of m.moving_parts) slots.set(mp.body, mp.bodies);
	let most = 1;
	const standIns = new Set(m.belts?.belts.map((b) => b.stands_for));
	for (const [i, inst] of withPieces(m).entries()) {
		if (standIns.has(i)) continue;
		if (!overrides && inst.clear !== clear) continue;
		for (const b of [m.shown[inst.body], ...slots.get(inst.body) ?? []]) most = Math.max(most, m.bodies[b]?.depth ?? 8);
	}
	return most;
}
function clearPaintedOf(m) {
	return m.instances.some((inst) => inst.clear && (m.looks[inst.look]?.[7] ?? 0) !== 0);
}
/** Something drawn is marched by a formula: not a belt drawn as its pieces, whose own is in the bundle for older players. */
function hasFormulasOf(m) {
	return m.has_moving && m.marched > 0 && (m.belts?.formulas ?? true);
}
/**
* What a scene's passes are made for that its manifest's changing fields can change
* (`WebGpuPlayer.applyDelta`): `overrides`, whether its clear walls take overrides of formula parts.
*/
function passFlagsOf(m, hasClear, overrides) {
	return [
		m.looks.some((l) => l[7] !== 0),
		hasClear,
		hasFormulasOf(m),
		Boolean(m.clear_needs_formulas),
		clearHasFormulasOf(m),
		clearPaintedOf(m),
		...Object.values(walkFlags(m, overrides))
	].join();
}
// ../viewport/web/src/pipelines.ts
/** Compiled pipelines (and shader modules) kept, least used dropped first. */
var MAX_CACHED_PIPELINES = 96;
/** Moves `key` to the most recently used end of `cache`, made by `make` where missing, dropping the least used past the cap. */
function kept(cache, key, make) {
	let made = cache.get(key);
	if (made) cache.delete(key);
	else made = make();
	cache.set(key, made);
	while (cache.size > MAX_CACHED_PIPELINES) cache.delete(cache.keys().next().value);
	return made;
}
/** `s` told from any other text a page meets: its length and 64 bits of it. */
function textId(s) {
	let a = -0x61c88647;
	let b = -0x7a143595;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		a = Math.imul(a ^ c, 16777619);
		b = Math.imul(b ^ c, 0x5bd1e995) ^ b >>> 15;
	}
	return `${s.length}.${a >>> 0}.${b >>> 0}`;
}
/** The page's next picture begun, what the user did meanwhile known by then; no longer than a hidden page, which draws none, should wait. */
function nextFrame() {
	return new Promise((r) => {
		setTimeout(r, 100);
		globalThis.requestAnimationFrame?.(() => r());
	});
}
var PipelineCache = class {
	device;
	modules;
	base = /* @__PURE__ */ new Map();
	pipelines = /* @__PURE__ */ new Map();
	compiled = /* @__PURE__ */ new WeakSet();
	/** Each code met since `made`, and its `textId`. */
	ids = /* @__PURE__ */ new Map();
	warmPaused = 0;
	/** Done when the last module asked for in turn is read (`computeInTurn`). */
	reading = Promise.resolve();
	/** How long the next waits after one that took `tookMs` to read (`READ_FREE_MS`): asked again while it waits. */
	readGap = (_tookMs) => 0;
	warmWaiters = [];
	/** Pause speculative `warmBase` launches while a scene load or first picture is in flight. */
	pauseWarm() {
		this.warmPaused++;
	}
	/** Resume speculative `warmBase` launches once foreground scene compilation and first draw finish. */
	resumeWarm() {
		if (this.warmPaused > 0 && --this.warmPaused === 0) for (const r of this.warmWaiters.splice(0)) r();
	}
	waitUnpaused() {
		if (this.warmPaused === 0) return void 0;
		return new Promise((r) => this.warmWaiters.push(r));
	}
	key(entry, code) {
		let id = this.ids.get(code);
		if (id === void 0) this.ids.set(code, id = textId(code));
		return `${entry}\0${id}`;
	}
	/** Pipelines asked for together are all made: their code, and the modules made of it, let go of. (One still to come makes its own again.) */
	made() {
		this.ids.clear();
		this.modules.clear();
	}
	/** A cache hit can still be compiling. Only a finished pipeline can skip the preview. */
	ready(entry, code) {
		const key = this.key(entry, code);
		const made = this.base.get(key) ?? this.pipelines.get(key);
		return !!made && this.compiled.has(made);
	}
	constructor(device, modules = /* @__PURE__ */ new Map()) {
		this.device = device;
		this.modules = modules;
	}
	/** `code`'s shader module, made once while kept. */
	module(label, code) {
		return kept(this.modules, code, () => this.device.createShaderModule({
			label,
			code
		}));
	}
	/** Reserve the library outside the formula LRU. Start one job so a load can immediately
	* submit its first picture, then leave half the compile slots free for scene work. */
	async warmBase(jobs, ready = async () => {}) {
		for (const { entry, code } of jobs) {
			const key = this.key(entry, code);
			if (this.base.has(key)) continue;
			this.base.set(key, this.pipelines.get(key) ?? null);
			this.pipelines.delete(key);
		}
		let cursor = 0;
		const next = () => {
			const { label, entry, code } = jobs[cursor++];
			return this.compute(label, entry, code).catch(() => {});
		};
		if (jobs.length) {
			await this.waitUnpaused();
			if (!this.base.size) return;
			await next();
		}
		await Promise.all(Array.from({ length: 4 }, async () => {
			while (this.base.size && cursor < jobs.length) {
				do {
					await this.waitUnpaused();
					await ready();
				} while (this.warmPaused > 0);
				if (!this.base.size || cursor >= jobs.length) break;
				await next();
			}
		}));
		this.made();
	}
	/** A compute pipeline, made once for its entry and code. */
	compute(label, entry, code) {
		const key = this.key(entry, code);
		const make = () => {
			const made = this.device.createComputePipelineAsync({
				label,
				layout: "auto",
				compute: {
					module: this.module(label, code),
					entryPoint: entry
				}
			});
			made.then(() => this.compiled.add(made), () => {
				if (this.base.get(key) === made) this.base.set(key, null);
				if (this.pipelines.get(key) === made) this.pipelines.delete(key);
			});
			return made;
		};
		const base = this.base.get(key);
		if (base === void 0) return kept(this.pipelines, key, make);
		if (base) return base;
		const made = make();
		this.base.set(key, made);
		return made;
	}
	/**
	* `compute` in the background, its code read only after what was asked so before it. A browser reads a module's
	* code on the thread that also draws: a load's background passes handed over at once held the picture till all were
	* read. In turn, a frame waits for one.
	*/
	async computeInTurn(label, entry, code) {
		const before = this.reading;
		let read;
		this.reading = new Promise((r) => read = r);
		await before;
		const from = performance.now();
		try {
			return this.compute(label, entry, code);
		} finally {
			const next = async () => {
				const readAt = performance.now();
				const took = readAt - from;
				if (took > 50) await nextFrame();
				const left = () => readAt + this.readGap(took) - performance.now();
				for (let ms = left(); ms > 0; ms = left()) await new Promise((r) => setTimeout(r, Math.min(ms, 15)));
				read();
			};
			Promise.resolve(this.modules.get(code)?.getCompilationInfo?.()).then(next, next);
		}
	}
	clear() {
		this.base.clear();
		this.pipelines.clear();
		this.made();
		this.reading = Promise.resolve();
		this.warmPaused = 0;
		for (const r of this.warmWaiters.splice(0)) r();
	}
};
// ../viewport/web/src/ops_reg64.ts
/**
* Rewrite the `opb == 254` boolean DAG at `off` of `ops` (a copy, never a caller's bundle) in place
* as `opb == 253` (64-register-allocated 3-byte steps: `[(kind<<6)|dst, a, b]`), so WGSL compiles
* `inside()` with two scalar `u32`s and zero local-memory spill. False, `ops` part rewritten,
* where the DAG needs more than 64 live registers or does not fit before `end`.
*/
function rewriteOpsBlobReg64(ops, off, end) {
	if (!Number.isSafeInteger(off) || off < 0 || !Number.isSafeInteger(end) || end > ops.length || off + 2 > end || ops[off] !== 254) return false;
	const cnt = ops[off + 1];
	if (off + 2 + cnt * 3 > end) return false;
	const base = off + 2;
	const lastUse = (/* @__PURE__ */ new Int16Array(256)).fill(-1, 0, cnt);
	const regOf = (/* @__PURE__ */ new Int8Array(256)).fill(-1, 0, cnt);
	for (let k = 0; k < cnt; k++) {
		const o = base + 3 * k;
		const kind = ops[o];
		const a = ops[o + 1];
		const b = ops[o + 2];
		if (kind === 3 || kind === 4) {
			if (a >= k || b >= k) return false;
			lastUse[a] = k;
			lastUse[b] = k;
		} else if (kind !== 2) {
			if (a >= k) return false;
			lastUse[a] = k;
		}
	}
	let freeLo = 0xffffffff;
	let freeHi = 0xffffffff;
	const allocReg = () => {
		if (freeLo !== 0) {
			const bit = freeLo & -freeLo;
			freeLo ^= bit;
			return 31 - Math.clz32(bit);
		}
		if (freeHi !== 0) {
			const bit = freeHi & -freeHi;
			freeHi ^= bit;
			return 63 - Math.clz32(bit);
		}
		return -1;
	};
	const freeReg = (r) => {
		if (r < 32) freeLo |= 1 << r;
		else freeHi |= 1 << r - 32;
	};
	for (let k = 0; k < cnt; k++) {
		const o = base + 3 * k;
		const kind = ops[o];
		const a = ops[o + 1];
		const b = ops[o + 2];
		let encKind;
		let encA;
		let encB = 0;
		if (kind === 2) {
			encKind = 0;
			encA = a;
		} else {
			const ra = regOf[a];
			if (ra < 0) return false;
			encA = ra;
			if (kind === 3 || kind === 4) {
				const rb = regOf[b];
				if (rb < 0) return false;
				encKind = kind === 3 ? 1 : 2;
				encB = rb;
				if (lastUse[a] === k) {
					freeReg(ra);
					regOf[a] = -1;
				}
				if (lastUse[b] === k && regOf[b] >= 0) {
					freeReg(rb);
					regOf[b] = -1;
				}
			} else {
				encKind = 3;
				if (lastUse[a] === k) {
					freeReg(ra);
					regOf[a] = -1;
				}
			}
		}
		let dst = 0;
		if (k + 1 < cnt) {
			dst = allocReg();
			if (dst < 0) return false;
			if (lastUse[k] > k) regOf[k] = dst;
			else freeReg(dst);
		}
		ops[o] = encKind << 6 | dst;
		ops[o + 1] = encA;
		ops[o + 2] = encB;
	}
	ops[off] = 253;
	return true;
}
/** Every byte of `base` written once: `over`'s, in turn and apart, in its own bytes' place. */
function writesOver(base, over) {
	const writes = [];
	let at = 0;
	for (const w of over) {
		writes.push({
			at,
			bytes: base.subarray(at, w.at)
		}, w);
		at = w.at + w.bytes.length;
	}
	return [...writes, {
		at,
		bytes: base.subarray(at)
	}];
}
/**
* The `254` DAGs at byte offsets `offs` from `opsStart` (scene.rs `patch_ops`) rewritten in place in
* `bytes`, a copy of geo from byte `from` (`rewriteOpsBlobReg64`; one already `253` is left).
*/
function rewritePatchOpsReg64(bytes, from, opsStart, offs) {
	for (const off of offs) {
		const at = opsStart + off - from;
		if (!Number.isSafeInteger(off) || off < 0 || at < 0 || at >= bytes.length) return false;
		if (bytes[at] === 253) {
			if (at + 2 > bytes.length || at + 2 + bytes[at + 1] * 3 > bytes.length) return false;
		} else if (!rewriteOpsBlobReg64(bytes, at, bytes.length)) return false;
	}
	return true;
}
/**
* Copies of the geo sections holding `opb == 254` boolean DAGs (`geo[metaOps..treeAt]`, the ops
* table's, and those a patch appended, `patchOps`), each rewritten as `253`
* (`rewriteOpsBlobReg64`), for upload without mutating the caller's `SceneBundle` buffer.
* `ok` iff every DAG fits in <= 64 live registers and within Bank 0.
*/
function buildOpsReg64(geoBytes, metaOps, treeAt, bank0Bytes, patchOps = []) {
	const fail = {
		ok: false,
		writes: []
	};
	const opsStart = metaOps * 4;
	const opsEnd = treeAt * 4;
	const end = Math.min(geoBytes.byteLength, bank0Bytes);
	if (!Number.isSafeInteger(metaOps) || !Number.isSafeInteger(treeAt) || metaOps < 0 || treeAt < metaOps || !Number.isSafeInteger(end) || opsEnd > end) return fail;
	const writes = [];
	if (opsEnd > opsStart + 4) {
		const dv = new DataView(geoBytes.buffer, geoBytes.byteOffset + opsStart, opsEnd - opsStart);
		const tableBytes = dv.getUint32(0, true);
		if (tableBytes !== 0) {
			if (tableBytes < 4 || (tableBytes & 3) !== 0 || tableBytes >= opsEnd - opsStart) return fail;
			const touched = [];
			for (let i = 0; i < tableBytes >>> 2; i++) {
				const off = dv.getUint32(i * 4, true);
				if (off + 2 > opsEnd - opsStart) return fail;
				const tag = geoBytes[opsStart + off];
				if (tag === 255) continue;
				if (tag === 253) {
					if (off + 2 + geoBytes[opsStart + off + 1] * 3 > opsEnd - opsStart) return fail;
					continue;
				}
				if (tag !== 254) return fail;
				touched.push(off);
			}
			if (touched.length > 0) {
				const opsCopy = new Uint8Array(geoBytes.subarray(opsStart, opsEnd));
				for (const off of touched) if (!rewriteOpsBlobReg64(opsCopy, off, opsCopy.length)) return fail;
				writes.push({
					at: opsStart,
					bytes: opsCopy
				});
			}
		}
	}
	if (patchOps.length > 0) {
		let first = end;
		for (const off of patchOps) first = Math.min(first, opsStart + off);
		const from = first - first % 4;
		if (end % 4 !== 0 || from < opsEnd || from >= end) return fail;
		const copy = new Uint8Array(geoBytes.subarray(from, end));
		if (!rewritePatchOpsReg64(copy, from, opsStart, patchOps)) return fail;
		writes.push({
			at: from,
			bytes: copy
		});
	}
	return {
		ok: true,
		writes
	};
}
// ../viewport/web/src/geometry.ts
/**
* Bank 0's cap: all a box's word can name (28 bits: 1 GiB), as frame.rs `GEO_BANK0_MAX_WORDS`; a device that binds less
* has the rest in `geo_hi`, which takes other shaders, slower ones.
*/
var GEO_BANK0_MAX_WORDS = 1 << 28;
var GEO_TEX_WIDTH = 1024;
var GEO_TEX_HEIGHT = 1024;
var GEO_TEX_LAYER_TEXELS = GEO_TEX_WIDTH * GEO_TEX_HEIGHT;
/** The most words Bank 0 holds on `device`. */
function bank0Words(device) {
	return Math.max(4, Math.min(GEO_BANK0_MAX_WORDS, Math.floor(bindLimit(device) / 4)) & -4);
}
/** Bank 0's words of a scene's `geoBytes` (`geoSplit`), and the most it holds (`limitWords`). */
function geoSplitOf(device, geoBytes) {
	const totalGeoWords = geoBytes / 4;
	const limitWords = bank0Words(device);
	return {
		geoSplit: totalGeoWords <= limitWords ? totalGeoWords : limitWords,
		limitWords
	};
}
/** A geo buffer's size for `bytes` of words: a quarter more (at most 8 MiB) for deltas', within `limit`. */
function geoRoom(bytes, limit) {
	return Math.max(16, Math.min(limit, bytes + Math.min(bytes >>> 2, 8388608)) & -4);
}
/**
* The most of a scene written or read at once. The browser and its GPU process each hold a write till the GPU has
* taken it, so a whole printer's at once was 308 MB more in both.
*/
var GEO_PIECE = 32 << 20;
/** The most written at a time, of one still being sent to the page too. */
var GEO_WRITE = 8 << 20;
/** `writes` made to `buf` in turn, a piece at a time, each once its bytes are `here`; false, the rest unwritten, once `stale`. */
async function writeGeo(device, buf, writes, stale, here = () => null) {
	let held = 0;
	for (const { at, bytes } of writes) for (let i = 0; i < bytes.length;) {
		if (held === GEO_PIECE) {
			await device.queue.onSubmittedWorkDone();
			if (stale()) return false;
			held = 0;
		}
		const piece = bytes.subarray(i, i + Math.min(GEO_WRITE, GEO_PIECE - held));
		const coming = here(piece);
		if (coming) {
			await coming;
			if (stale()) return false;
		}
		device.queue.writeBuffer(buf, at + i, piece);
		i += piece.length;
		held += piece.length;
	}
	return true;
}
/** The first `bytes` of a scene's geometry as the GPU holds it: `split` words in Bank 0, the rest in `geo_hi`; null once `stale`, its buffers another's or gone. */
async function readGeo(device, bank0, hi, split, bytes, stale) {
	const out = new Uint8Array(bytes);
	const staged = device.createBuffer({
		label: "geo-read",
		size: GEO_PIECE,
		usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
	});
	try {
		const read = async (at, n, copy) => {
			const enc = device.createCommandEncoder({ label: "geo-read" });
			copy(enc);
			device.queue.submit([enc.finish()]);
			await staged.mapAsync(GPUMapMode.READ, 0, n + 7 & -8);
			out.set(new Uint8Array(staged.getMappedRange(0, n + 7 & -8), 0, n), at);
			staged.unmap();
			return !stale();
		};
		const low = Math.min(split * 4, bytes);
		for (let at = 0; at < low; at += GEO_PIECE) {
			const n = Math.min(GEO_PIECE, low - at);
			if (!await read(at, n, (enc) => enc.copyBufferToBuffer(bank0, at, staged, 0, n))) return null;
		}
		const layer = GEO_TEX_LAYER_TEXELS * 16;
		for (let at = low, z = 0; at < bytes; at += layer, z++) if (!await read(at, Math.min(layer, bytes - at), (enc) => enc.copyTextureToBuffer({
			texture: hi,
			origin: [
				0,
				0,
				z
			]
		}, {
			buffer: staged,
			bytesPerRow: GEO_TEX_WIDTH * 16,
			rowsPerImage: hi.height
		}, [
			GEO_TEX_WIDTH,
			hi.height,
			1
		]))) return null;
		return out;
	} finally {
		staged.destroy();
	}
}
/** `geo_hi` holding `hi`, the words past Bank 0 (none: one empty texel); null once `stale`. */
async function makeGeoHi(device, hi, stale = () => false) {
	const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC;
	const maxLayers = Math.max(1, device.limits.maxTextureArrayLayers ?? 256);
	if (!hi) {
		const tex = device.createTexture({
			label: "geo-hi-empty",
			size: [
				1,
				1,
				Math.min(2, maxLayers)
			],
			format: "rgba32uint",
			usage
		});
		device.queue.writeTexture({ texture: tex }, /* @__PURE__ */ new Uint32Array(4), {
			bytesPerRow: 16,
			rowsPerImage: 1
		}, [
			1,
			1,
			1
		]);
		return tex;
	}
	const hiWords = hi.length;
	const texels = Math.ceil(hiWords / 4);
	const layers = Math.ceil(texels / GEO_TEX_LAYER_TEXELS);
	if (layers > maxLayers) throw new Error(`Geometry overflow needs ${layers} layers of 16 MiB, exceeding device maxTextureArrayLayers (${maxLayers})`);
	const allocLayers = Math.min(Math.max(layers, 2), maxLayers);
	const h = layers > 1 ? GEO_TEX_HEIGHT : Math.ceil(texels / GEO_TEX_WIDTH);
	const tex = device.createTexture({
		label: "geo-hi",
		size: [
			GEO_TEX_WIDTH,
			h,
			allocLayers
		],
		format: "rgba32uint",
		usage
	});
	const layerWords = GEO_TEX_WIDTH * h * 4;
	let scratch = null;
	for (let l = 0; l < layers; l++) {
		if (l > 0 && l % (GEO_PIECE / (GEO_TEX_LAYER_TEXELS * 16)) === 0) {
			await device.queue.onSubmittedWorkDone();
			if (stale()) {
				tex.destroy();
				return null;
			}
		}
		const start = l * GEO_TEX_LAYER_TEXELS * 4;
		const end = Math.min(start + layerWords, hiWords);
		let src;
		if (end - start === layerWords) src = hi.subarray(start, end);
		else {
			if (!scratch || scratch.length !== layerWords) scratch = new Uint32Array(layerWords);
			scratch.fill(0);
			scratch.set(hi.subarray(start, end), 0);
			src = scratch;
		}
		device.queue.writeTexture({
			texture: tex,
			origin: [
				0,
				0,
				l
			]
		}, src.buffer, {
			offset: src.byteOffset,
			bytesPerRow: GEO_TEX_WIDTH * 16,
			rowsPerImage: h
		}, [
			GEO_TEX_WIDTH,
			h,
			1
		]);
	}
	return tex;
}
/** Update whole texels, retaining the original geometry on either side of the moving words. */
function writeGeoHi(device, tex, hi, hiStart, update) {
	if (!update.length) return;
	const hiEnd = hiStart + update.length;
	if (!Number.isSafeInteger(hiStart) || hiStart < 0 || hiEnd > hi.length) throw new Error("Motion outside geometry");
	const t1 = hiEnd + 3 >>> 2;
	for (let cur = hiStart >>> 2; cur < t1;) {
		const layer = Math.floor(cur / GEO_TEX_LAYER_TEXELS);
		const rem = cur - layer * GEO_TEX_LAYER_TEXELS;
		const y = Math.floor(rem / GEO_TEX_WIDTH);
		const x = rem - y * GEO_TEX_WIDTH;
		const rowEnd = Math.min(cur + (GEO_TEX_WIDTH - x), t1);
		const count = rowEnd - cur;
		const texels = new Uint32Array(count * 4);
		for (let i = 0; i < count * 4; i++) {
			const index = cur * 4 + i;
			if (index < hi.length) texels[i] = index >= hiStart && index < hiEnd ? update[index - hiStart] : hi[index];
		}
		device.queue.writeTexture({
			texture: tex,
			origin: [
				x,
				y,
				layer
			]
		}, texels, {
			bytesPerRow: count * 16,
			rowsPerImage: 1
		}, [
			count,
			1,
			1
		]);
		cur = rowEnd;
	}
}
// ../viewport/web/src/quality.ts
var LEGACY_QUALITY = {
	low: "performance",
	light: "performance",
	medium: "standard",
	high: "standard",
	balanced: "standard",
	ultra: "studio"
};
/** A quality's name (or an old one's), else null. */
function parseQualityTier(v) {
	if (v === "auto" || v === "performance" || v === "standard" || v === "studio") return v;
	return Object.prototype.hasOwnProperty.call(LEGACY_QUALITY, v) ? LEGACY_QUALITY[v] : null;
}
/** A stored or asked-for quality as one of today's: an old name as its new, anything else `auto`. */
function normalizeQualityTier(tier) {
	return (typeof tier === "string" ? parseQualityTier(tier) : null) ?? "auto";
}
var QUALITY = {
	performance: {
		rounds: [1, 2],
		lampRounds: [0, 0],
		floor: .4,
		emergencyFloor: .3,
		emergencyMs: 30,
		fitMs: 14.8,
		slowMs: 15.5,
		displayPixels: 2304e3,
		rcas: .65,
		shadows: false,
		fullResShadows: false,
		oneLayerGlass: true,
		ao: false
	},
	standard: {
		rounds: [2, 3],
		lampRounds: [2, 4],
		floor: .5,
		emergencyFloor: .45,
		emergencyMs: 30,
		fitMs: 14.8,
		slowMs: 15.5,
		displayPixels: 8294400,
		rcas: .45,
		shadows: true,
		fullResShadows: false,
		oneLayerGlass: false,
		ao: false
	},
	studio: {
		rounds: [2, 4],
		lampRounds: [4, 8],
		floor: .65,
		emergencyFloor: .65,
		emergencyMs: 1e400,
		fitMs: 18,
		slowMs: 20.5,
		displayPixels: 8294400,
		rcas: .45,
		shadows: true,
		fullResShadows: true,
		oneLayerGlass: false,
		ao: true
	}
};
/** Where `auto` starts: 60 frames a second on an everyday GPU at once, stepping up where there is room; no AO to compile. */
var AUTO_START = "performance";
/**
* `auto` below `performance`, on a GPU too weak for it (`AutoQuality.judge`): after AUTO_DOWN_FRAMES
* moving frames at `performance`'s floor still over `ms`, the moving scale may go as low as
* `floor` (a quarter of the pixels at its emergency floor's); once the scale climbs back to
* SURVIVAL_EXIT_SCALE, it is `performance` again. (Fewer pixels of motion besides would not hold:
* the passes are drawn at least that many, and a cap on them would make leaving it a jump in cost.)
*/
var AUTO_SURVIVAL = {
	ms: 22,
	floor: .2
};
/**
* `auto`'s moves between qualities, from the moving frames' own cost alone (never the GPU's name):
* up after AUTO_UP_FRAMES moving frames in a row at least `scale` and under `ms`; down after
* AUTO_DOWN_FRAMES at most `scale` and over `ms`. After a move down, no move up for AUTO_HOLD_FRAMES.
*/
var AUTO_UP = {
	performance: {
		to: "standard",
		scale: .85,
		ms: 11.5
	},
	standard: {
		to: "studio",
		scale: .95,
		ms: 10
	}
};
var AUTO_DOWN = {
	studio: {
		to: "standard",
		scale: .75,
		ms: 18
	},
	standard: {
		to: "performance",
		scale: .55,
		ms: 18
	}
};
var AUTO_UP_FRAMES = 20;
var AUTO_DOWN_FRAMES = 6;
var AUTO_HOLD_FRAMES = 120;
/** `auto`'s count of moving frames asking for each move (`AUTO_UP`, `AUTO_DOWN`, AUTO_SURVIVAL). */
var AutoQuality = class {
	up = 0;
	down = 0;
	hold = 0;
	/** (At `performance`: moving frames in a row at its floor and still slow; and whether it is drawn below it.) */
	survive = 0;
	survival = false;
	/** A new quality drawn: its moves counted afresh (a move down's hold kept). */
	restart() {
		this.up = this.down = this.survive = 0;
		this.survival = false;
	}
	/** One moving frame's say, at `tier`, by the scale `s` and smoothed time `ms` it left: the quality to move to, if any (`coarse`: none up, as only its ghosts traced coarser made room: `GhostGrain`). */
	judge(tier, s, ms, coarse = false) {
		if (this.hold > 0) this.hold--;
		const up = AUTO_UP[tier];
		const down = AUTO_DOWN[tier];
		this.up = up && !coarse && this.hold === 0 && s >= up.scale - 1e-6 && ms < up.ms ? this.up + 1 : 0;
		this.down = down && s <= down.scale + 1e-6 && ms > down.ms ? this.down + 1 : 0;
		if (tier === "performance") {
			if (this.survival) {
				if (s >= .499999) this.survival = false;
			} else {
				this.survive = s <= QUALITY.performance.floor + 1e-6 && ms > AUTO_SURVIVAL.ms ? this.survive + 1 : 0;
				if (this.survive >= AUTO_DOWN_FRAMES) {
					this.survival = true;
					this.survive = this.up = 0;
					this.hold = AUTO_HOLD_FRAMES;
				}
			}
		}
		if (down && this.down >= AUTO_DOWN_FRAMES) {
			this.hold = AUTO_HOLD_FRAMES;
			return down.to;
		}
		return up && this.up >= AUTO_UP_FRAMES ? up.to : null;
	}
};
/**
* How much coarser than its solid parts a moving picture's ghosts are traced: a pixel in each block of 1, 2 or 4 a side,
* the others filled in from those (lit/veil_fill.wgsl; the window's: viewer/view/pace.rs `with_ghosts`). Parts looked at
* among ghosts cost next to nothing and the ghosts, a faint film, nearly all: 71 of 75 ms of a robot close by on an M4.
*/
var GhostGrain = class {
	/** A block's side, its logarithm: a pixel each, till that has cost too much. */
	log = 0;
	slow = 0;
	roomy = 0;
	/** How many times less ghosts cost so than traced a pixel each (an M4: 5.5 to 7.2 at the coarsest). */
	static CHEAPER = [
		1,
		2.7,
		6
	];
	/** The most of its pixels each way such a picture may be drawn at: what is traced is put by in the veil's room past them. */
	static MOST = [
		1,
		.85,
		.95
	];
	/**
	* A moving picture's say, drawn at `log` and quality `q`: the moving scale `s` it left, the milliseconds `ms` it is taken
	* to cost at that and its ghosts' `part` of them. Returns the scale to go on at where the blocks get finer.
	* Coarser where the solid parts are at under GRAIN_FINE_SCALE for the ghosts' sake; finer where they would still be above it.
	*/
	judge(q, s, ms, part) {
		this.slow = this.log < 2 && s < GRAIN_FINE_SCALE - 1e-6 && part > .5 ? this.slow + 1 : 0;
		const fits = s * Math.sqrt(.9 * q.fitMs / Math.max(ms * (1 + 3 * part), .001));
		this.roomy = this.log > 0 && (fits >= GRAIN_FINE_SCALE + .1 || part < .12) ? this.roomy + 1 : 0;
		if (this.slow >= AUTO_DOWN_FRAMES) {
			this.log++;
			this.slow = this.roomy = 0;
			return null;
		}
		if (this.roomy >= AUTO_UP_FRAMES) {
			this.log--;
			this.slow = this.roomy = 0;
			return Math.min(s, fits);
		}
		return null;
	}
};
var GRAIN_FINE_SCALE = .6;
var MOVING_FIXED_MS = 3.5;
var MOVING_FIXED_GPU_MS = 1.2;
var MOVING_STEP = .05;
/** An isolated frame spike (a GC pause, a screenshot, an IPC stall) is taken as at most this. */
var SPIKE_CAP_MS = 60;
/**
* A moving frame took `frameMs` at `renderedScale`, drawn at `q`: the fit after it (`at` before).
* `isGpuTime`: `frameMs` is hardware `timestamp-query` time (pure GPU compute ms, without Dawn or
* driver IPC latency); `survival`: drawn below `performance` (AUTO_SURVIVAL). `judged`: the
* frame was not an isolated spike, and so has its say in the quality.
*/
function fitMovingScale(q, at, frameMs, renderedScale, isGpuTime, survival) {
	const fixedCap = isGpuTime ? MOVING_FIXED_GPU_MS : MOVING_FIXED_MS;
	const spike = frameMs > Math.max(q.slowMs * 1.4, 2.5 * at.smoothMs);
	const isolated = spike && !at.spikeHeld;
	const fms = isolated ? Math.min(frameMs, SPIKE_CAP_MS) : frameMs;
	const fixed = Math.min(fixedCap, fms * .4);
	const ms = fixed + Math.max(.5, fms - fixed) * (at.scale / renderedScale) ** 2;
	const alpha = !isolated && ms > q.slowMs * 1.4 ? .55 : .3;
	let smoothMs = at.smoothMs * (1 - alpha) + ms * alpha;
	if (isolated) return {
		scale: at.scale,
		smoothMs,
		spikeHeld: spike,
		judged: false
	};
	const s = at.scale;
	const smoothFixed = Math.min(fixedCap, smoothMs * .4);
	const smoothPx = Math.max(.5, smoothMs - smoothFixed);
	const after = (k) => smoothFixed + smoothPx * ((s + k * MOVING_STEP) / s) ** 2;
	let next = s;
	if (smoothMs > q.slowMs) {
		const targetPx = Math.max(.5, q.fitMs - smoothFixed);
		next = Math.min(s - MOVING_STEP, s * Math.sqrt(targetPx / smoothPx));
		next = Math.floor(next / MOVING_STEP + 1e-6) * MOVING_STEP;
	} else if (after(2) < q.fitMs * .75) next = s + 2 * MOVING_STEP;
	else if (after(1) < q.fitMs * .92) next = s + MOVING_STEP;
	const floor = survival ? AUTO_SURVIVAL.floor : smoothMs > q.emergencyMs ? q.emergencyFloor : q.floor;
	next = Math.min(1, Math.max(floor, Math.round(next / MOVING_STEP) / (1 / MOVING_STEP)));
	if (next !== s) smoothMs = smoothFixed + smoothPx * (next / s) ** 2;
	return {
		scale: next,
		smoothMs,
		spikeHeld: spike,
		judged: true
	};
}
/**
* RCAS strength for a picture drawn `srcW` x `srcH` and shown on a `cw` x `ch` canvas: none where it
* is not scaled up (a native tile, a resting picture as large as the canvas), `q`'s from 1.5x up.
*/
function rcasOf(q, cw, ch, srcW, srcH) {
	const up = Math.min(Math.max(1, cw) / Math.max(srcW, 1), Math.max(1, ch) / Math.max(srcH, 1));
	if (up <= 1.001) return 0;
	return q.rcas * Math.min(1, (up - 1) / .5);
}
// ../viewport/web/src/arrows.wgsl?raw
var arrows_default = "// Lightweight depth-tested 3D arrow overlay (mirrors viewport/src/viewer/arrows.wgsl).\n// Drawn onto dispTex (rgba8unorm, sRGB-encoded) after display composite using a two-pass\n// depth-prepass + equal-depth alpha-blend so overlapping arrows never double-blend, and\n// occluded portions behind SDF geometry (gbuf) render faint (X-ray) for clear assembly guidance.\n\nstruct ArrowView {\n  win: vec4f,     // xy: dispW, dispH; z: unused; w: near plane distance (mm)\n  right: vec4f,   // xyz: camera right, w: aspect * lens_scale\n  up: vec4f,      // xyz: camera up,    w: lens_scale\n  fwd: vec4f,     // xyz: camera fwd,   w: unused\n  seen: vec4f,    // xy: src jitter (px); zw: srcW, srcH\n}\n\n@group(0) @binding(0) var<uniform> view: ArrowView;\n@group(0) @binding(1) var<storage, read> gbuf: array<u32>;\n\nconst UNFINISHED: u32 = 4u;\nconst SLACK: f32 = 1.002;\nconst FAINT: f32 = 0.28;\n\nstruct Out {\n  @builtin(position) pos: vec4f,\n  @location(0) rel: vec3f,\n  @location(1) n: vec3f,\n  @location(2) color: vec3f,\n}\n\n@vertex\nfn vs(\n  @location(0) m: vec4f,     // xy: ring unit circle, z: ring kind 0..5\n  @location(1) tail: vec4f,  // xyz: tail - eye (mm), w: length (mm)\n  @location(2) dir: vec4f,   // xyz: unit axis, w: shaft radius (mm)\n  @location(3) side: vec4f,  // xyz: unit perp, w: head length (mm)\n  @location(4) color: vec4f, // xyz: sRGB color, w: head radius (mm)\n) -> Out {\n  let len = tail.w;\n  let base = max(0.0, len - side.w);\n  let cone = normalize(vec3f(m.xy * max(side.w, 1e-4), max(color.w, 1e-4)));\n  var z = 0.0;\n  var rad = dir.w;\n  var n = vec3f(m.xy, 0.0);\n  switch u32(m.z) {\n    case 0u: {}\n    case 1u: { z = base; }\n    case 2u: { n = vec3f(0.0, 0.0, -1.0); }\n    case 3u: { z = base; rad = color.w; n = vec3f(0.0, 0.0, -1.0); }\n    case 4u: { z = base; rad = color.w; n = cone; }\n    default: { z = len; rad = 0.0; n = cone; }\n  }\n  let across = cross(dir.xyz, side.xyz);\n  let v = tail.xyz + side.xyz * (m.x * rad) + across * (m.y * rad) + dir.xyz * z;\n  var o: Out;\n  // Reversed-Z depth: near / z_cam in [0, 1] -> greater-equal depth compare.\n  o.pos = vec4f(\n    dot(v, view.right.xyz) / view.right.w,\n    dot(v, view.up.xyz) / view.up.w,\n    view.win.w,\n    dot(v, view.fwd.xyz),\n  );\n  if view.win.z > 0.0 {\n    // Reversed depth with a constant homogeneous divisor.\n    o.pos = vec4f(o.pos.xy, view.win.z * view.win.z / (max(0.0, o.pos.w) + view.win.z), view.win.z);\n  }\n  o.rel = v;\n  o.n = side.xyz * n.x + across * n.y + dir.xyz * n.z;\n  o.color = color.xyz;\n  return o;\n}\n\n@fragment\nfn fs(o: Out) -> @location(0) vec4f {\n  let src_size = view.seen.zw;\n  let near = vec2i(floor(o.pos.xy * src_size / view.win.xy - 0.5 - view.seen.xy + 0.5));\n  let max_p = vec2i(max(i32(src_size.x) - 1, 0), max(i32(src_size.y) - 1, 0));\n  let p = clamp(near, vec2i(0), max_p);\n  let i = u32(p.y) * u32(src_size.x) + u32(p.x);\n  var behind = false;\n  if (gbuf[8u * i + 6u] & UNFINISHED) == 0u && bitcast<i32>(gbuf[8u * i + 4u]) >= 0 {\n    behind = select(length(o.rel), dot(o.rel, view.fwd.xyz), view.win.z > 0.0) > bitcast<f32>(gbuf[8u * i]) * SLACK;\n  }\n  let d = select(normalize(o.rel), view.fwd.xyz, view.win.z > 0.0);\n  let n = normalize(o.n);\n  let l = normalize(-d + 0.35 * view.up.xyz - 0.25 * view.right.xyz);\n  let lit = max(dot(n, l), 0.0);\n  let shine = pow(max(dot(n, normalize(l - d)), 0.0), 40.0);\n  let sky = 0.5 + 0.5 * n.z;\n  let col = min(o.color * (0.30 + 0.62 * lit + 0.08 * sky) + vec3f(0.16 * shine), vec3f(1.0));\n  let alpha = select(1.0, FAINT, behind);\n  return vec4f(col * alpha, alpha);\n}\n";
// ../viewport/web/src/arrows.ts
var ARROW_VIEW_BYTES = 80;
var ARROW_INST_BYTES = 64;
var ARROW_NEAR = .001;
var ARROW_SEGMENTS = 16;
var ARROW_VERTEX_COUNT = 240;
/** The arrows asked for that can be drawn: finite, longer than 0.1 µm, their colours clamped to [0, 1]. */
function cleanArrows(arrows) {
	const clean = [];
	for (const a of arrows) {
		if (!a.from.every(Number.isFinite) || !a.to.every(Number.isFinite) || a.color && !a.color.every(Number.isFinite)) continue;
		const len = Math.hypot(a.to[0] - a.from[0], a.to[1] - a.from[1], a.to[2] - a.from[2]);
		if (!Number.isFinite(len) || len <= 1e-4) continue;
		clean.push({
			from: [
				a.from[0],
				a.from[1],
				a.from[2]
			],
			to: [
				a.to[0],
				a.to[1],
				a.to[2]
			],
			color: a.color ? [
				Math.max(0, Math.min(1, a.color[0])),
				Math.max(0, Math.min(1, a.color[1])),
				Math.max(0, Math.min(1, a.color[2]))
			] : void 0,
			radius: a.radius,
			headLength: a.headLength,
			headRadius: a.headRadius
		});
	}
	return clean;
}
function buildArrowMesh() {
	const out = /* @__PURE__ */ new Float32Array(960);
	let k = 0;
	const push = (x, y, ring) => {
		out[k++] = x;
		out[k++] = y;
		out[k++] = ring;
		out[k++] = 0;
	};
	for (let i = 0; i < ARROW_SEGMENTS; i++) {
		const a0 = 2 * Math.PI * i / ARROW_SEGMENTS;
		const a1 = 2 * Math.PI * (i + 1) / ARROW_SEGMENTS;
		const am = 2 * Math.PI * (i + .5) / ARROW_SEGMENTS;
		const ax = Math.cos(a0), ay = Math.sin(a0);
		const bx = Math.cos(a1), by = Math.sin(a1);
		const mx = Math.cos(am), my = Math.sin(am);
		push(ax, ay, 0);
		push(bx, by, 0);
		push(ax, ay, 1);
		push(bx, by, 0);
		push(bx, by, 1);
		push(ax, ay, 1);
		push(0, 0, 2);
		push(bx, by, 2);
		push(ax, ay, 2);
		push(0, 0, 3);
		push(bx, by, 3);
		push(ax, ay, 3);
		push(ax, ay, 4);
		push(bx, by, 4);
		push(mx, my, 5);
	}
	return out;
}
var ArrowOverlay = class {
	device;
	cache;
	retire;
	/** The caller's arrows (`cleanArrows`), and those drawn: theirs and a sim overlay's vectors (`combine`). */
	explicit = [];
	all = [];
	pipes = null;
	loading = false;
	destroyed = false;
	layout;
	compLayout = null;
	compGroup = null;
	viewBuf;
	meshBuf;
	instBuf = null;
	instCap = 0;
	/** On the frame's `gbuf`: made again after it is (`unbind`). */
	group = null;
	depthTex = null;
	msaaTex = null;
	resolveTex = null;
	size = [0, 0];
	constructor(device, cache, retire) {
		this.device = device;
		this.cache = cache;
		this.retire = retire;
		this.layout = device.createBindGroupLayout({
			label: "arrows",
			entries: [{
				binding: 0,
				visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" }
			}, {
				binding: 1,
				visibility: GPUShaderStage.FRAGMENT,
				buffer: { type: "read-only-storage" }
			}]
		});
		this.viewBuf = device.createBuffer({
			label: "arrow-view",
			size: ARROW_VIEW_BYTES,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
		const meshData = buildArrowMesh();
		this.meshBuf = device.createBuffer({
			label: "arrow-mesh",
			size: meshData.byteLength,
			usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
		});
		device.queue.writeBuffer(this.meshBuf, 0, meshData);
	}
	/** The arrows drawn: the caller's and `vectors`; their pipelines begun where there are any (`onReady` once made). */
	combine(vectors, onReady) {
		this.all = [...this.explicit, ...vectors];
		if (this.all.length > 0) this.ensurePipes(onReady);
	}
	/** The `gbuf` was made again: its bind group is, at the next draw. */
	unbind() {
		this.group = null;
	}
	/** The arrows' 4x MSAA depth, colour, and composite pipelines (arrows.wgsl), made with the first arrows shown. */
	ensurePipes(onReady) {
		if (this.pipes || this.loading || this.destroyed) return;
		this.loading = true;
		const module = this.cache.module("arrows", arrows_default);
		const compModule = this.cache.module("arrows-comp", `@group(0) @binding(0) var arrow_tex: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let x = select(-1.0, 3.0, i == 1u);
  let y = select(-1.0, 3.0, i == 2u);
  return vec4f(x, y, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return textureLoad(arrow_tex, vec2i(pos.xy), 0);
}`);
		const layout = this.device.createPipelineLayout({
			label: "arrows",
			bindGroupLayouts: [this.layout]
		});
		const compLayout = this.device.createBindGroupLayout({
			label: "arrows-comp",
			entries: [{
				binding: 0,
				visibility: GPUShaderStage.FRAGMENT,
				texture: { sampleType: "float" }
			}]
		});
		this.compLayout = compLayout;
		const compPipeLayout = this.device.createPipelineLayout({
			label: "arrows-comp",
			bindGroupLayouts: [compLayout]
		});
		const buffers = [{
			arrayStride: 16,
			stepMode: "vertex",
			attributes: [{
				format: "float32x4",
				offset: 0,
				shaderLocation: 0
			}]
		}, {
			arrayStride: ARROW_INST_BYTES,
			stepMode: "instance",
			attributes: [
				{
					format: "float32x4",
					offset: 0,
					shaderLocation: 1
				},
				{
					format: "float32x4",
					offset: 16,
					shaderLocation: 2
				},
				{
					format: "float32x4",
					offset: 32,
					shaderLocation: 3
				},
				{
					format: "float32x4",
					offset: 48,
					shaderLocation: 4
				}
			]
		}];
		Promise.all([
			this.device.createRenderPipelineAsync({
				label: "arrows-depth",
				layout,
				vertex: {
					module,
					entryPoint: "vs",
					buffers
				},
				fragment: {
					module,
					entryPoint: "fs",
					targets: [{
						format: "rgba8unorm",
						writeMask: 0
					}]
				},
				primitive: {
					topology: "triangle-list",
					cullMode: "back"
				},
				multisample: { count: 4 },
				depthStencil: {
					format: "depth32float",
					depthWriteEnabled: true,
					depthCompare: "greater"
				}
			}),
			this.device.createRenderPipelineAsync({
				label: "arrows-color",
				layout,
				vertex: {
					module,
					entryPoint: "vs",
					buffers
				},
				fragment: {
					module,
					entryPoint: "fs",
					targets: [{ format: "rgba8unorm" }]
				},
				primitive: {
					topology: "triangle-list",
					cullMode: "back"
				},
				multisample: { count: 4 },
				depthStencil: {
					format: "depth32float",
					depthWriteEnabled: false,
					depthCompare: "equal"
				}
			}),
			this.device.createRenderPipelineAsync({
				label: "arrows-comp",
				layout: compPipeLayout,
				vertex: {
					module: compModule,
					entryPoint: "vs"
				},
				fragment: {
					module: compModule,
					entryPoint: "fs",
					targets: [{
						format: "rgba8unorm",
						blend: {
							color: {
								srcFactor: "one",
								dstFactor: "one-minus-src-alpha",
								operation: "add"
							},
							alpha: {
								srcFactor: "one",
								dstFactor: "one-minus-src-alpha",
								operation: "add"
							}
						}
					}]
				},
				primitive: { topology: "triangle-list" }
			})
		]).then((pipes) => {
			this.loading = false;
			if (this.destroyed) return;
			this.pipes = pipes;
			if (this.all.length > 0) onReady();
		}).catch(() => {
			this.loading = false;
		});
	}
	/** The arrows drawn into the first `tw` x `th` of `dispTex` (`dispTexSize` its texture's) from `v`, depth-tested against `gbuf`. */
	encode(enc, dispTex, dispTexSize, gbuf, tw, th, v, orthoDistance = 0) {
		const { eye, r, u, f0, lensScale, aspect, srcW, srcH, jx, jy } = v;
		const n = this.all.length;
		if (n === 0 || !this.pipes) return;
		const [texW, texH] = dispTexSize;
		if (!this.depthTex || !this.msaaTex || !this.resolveTex || this.size[0] !== texW || this.size[1] !== texH) {
			this.retire(this.depthTex);
			this.retire(this.msaaTex);
			this.retire(this.resolveTex);
			this.depthTex = this.device.createTexture({
				label: "arrow-depth",
				size: [
					texW,
					texH,
					1
				],
				sampleCount: 4,
				format: "depth32float",
				usage: GPUTextureUsage.RENDER_ATTACHMENT
			});
			this.msaaTex = this.device.createTexture({
				label: "arrow-msaa",
				size: [
					texW,
					texH,
					1
				],
				sampleCount: 4,
				format: "rgba8unorm",
				usage: GPUTextureUsage.RENDER_ATTACHMENT
			});
			this.resolveTex = this.device.createTexture({
				label: "arrow-resolve",
				size: [
					texW,
					texH,
					1
				],
				format: "rgba8unorm",
				usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
			});
			this.compGroup = null;
			this.size = [texW, texH];
		}
		if (!this.compGroup && this.compLayout && this.resolveTex) this.compGroup = this.device.createBindGroup({
			label: "arrows-comp",
			layout: this.compLayout,
			entries: [{
				binding: 0,
				resource: this.resolveTex.createView()
			}]
		});
		if (!this.group) this.group = this.device.createBindGroup({
			label: "arrows",
			layout: this.layout,
			entries: [{
				binding: 0,
				resource: { buffer: this.viewBuf }
			}, {
				binding: 1,
				resource: { buffer: gbuf }
			}]
		});
		const needBytes = n * ARROW_INST_BYTES;
		if (!this.instBuf || needBytes > this.instCap) {
			this.instCap = Math.max(needBytes * 2, 1024);
			this.retire(this.instBuf);
			this.instBuf = this.device.createBuffer({
				label: "arrow-insts",
				size: this.instCap,
				usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
			});
		}
		let longest = 0;
		for (const a of this.all) {
			const len = Math.hypot(a.to[0] - a.from[0], a.to[1] - a.from[1], a.to[2] - a.from[2]);
			if (len > longest) longest = len;
		}
		const instData = new Float32Array(n * 16);
		for (let i = 0; i < n; i++) {
			const a = this.all[i];
			const vx = a.to[0] - a.from[0];
			const vy = a.to[1] - a.from[1];
			const vz = a.to[2] - a.from[2];
			const len = Math.hypot(vx, vy, vz);
			const dx = vx / len;
			const dy = vy / len;
			const dz = vz / len;
			const defaultR = Math.min(.25 * len, Math.max(.01 * longest, Math.min(.022 * longest, .035 * len)));
			const shaftR = a.radius !== void 0 && Number.isFinite(a.radius) && a.radius > 0 ? a.radius : defaultR;
			const headLen = a.headLength !== void 0 && Number.isFinite(a.headLength) && a.headLength > 0 ? Math.min(a.headLength, len * .9) : Math.min(4.5 * shaftR, .5 * len);
			const headR = a.headRadius !== void 0 && Number.isFinite(a.headRadius) && a.headRadius > 0 ? a.headRadius : 2.2 * shaftR;
			const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
			let ux = 0, uy = 0, uz = 0;
			if (ax <= ay && ax <= az) ux = 1;
			else if (ay <= az) uy = 1;
			else uz = 1;
			const cx = dy * uz - dz * uy;
			const cy = dz * ux - dx * uz;
			const cz = dx * uy - dy * ux;
			const clen = Math.hypot(cx, cy, cz) || 1;
			const col = a.color ?? [
				1,
				.55,
				.12
			];
			const o = i * 16;
			instData[o + 0] = a.from[0] - eye[0];
			instData[o + 1] = a.from[1] - eye[1];
			instData[o + 2] = a.from[2] - eye[2];
			instData[o + 3] = len;
			instData[o + 4] = dx;
			instData[o + 5] = dy;
			instData[o + 6] = dz;
			instData[o + 7] = shaftR;
			instData[o + 8] = cx / clen;
			instData[o + 9] = cy / clen;
			instData[o + 10] = cz / clen;
			instData[o + 11] = headLen;
			instData[o + 12] = col[0];
			instData[o + 13] = col[1];
			instData[o + 14] = col[2];
			instData[o + 15] = headR;
		}
		this.device.queue.writeBuffer(this.instBuf, 0, instData);
		const viewData = /* @__PURE__ */ new Float32Array(20);
		viewData.set([
			tw,
			th,
			orthoDistance,
			ARROW_NEAR
		], 0);
		viewData.set([
			r[0],
			r[1],
			r[2],
			aspect * lensScale
		], 4);
		viewData.set([
			u[0],
			u[1],
			u[2],
			lensScale
		], 8);
		viewData.set([
			f0[0],
			f0[1],
			f0[2],
			0
		], 12);
		viewData.set([
			jx,
			jy,
			srcW,
			srcH
		], 16);
		this.device.queue.writeBuffer(this.viewBuf, 0, viewData);
		const rp = enc.beginRenderPass({
			label: "arrows",
			colorAttachments: [{
				view: this.msaaTex.createView(),
				resolveTarget: this.resolveTex.createView(),
				loadOp: "clear",
				clearValue: {
					r: 0,
					g: 0,
					b: 0,
					a: 0
				},
				storeOp: "discard"
			}],
			depthStencilAttachment: {
				view: this.depthTex.createView(),
				depthLoadOp: "clear",
				depthStoreOp: "discard",
				depthClearValue: 0
			}
		});
		rp.setViewport(0, 0, tw, th, 0, 1);
		rp.setScissorRect(0, 0, tw, th);
		rp.setBindGroup(0, this.group);
		rp.setVertexBuffer(0, this.meshBuf);
		rp.setVertexBuffer(1, this.instBuf);
		rp.setPipeline(this.pipes[0]);
		rp.draw(ARROW_VERTEX_COUNT, n);
		rp.setPipeline(this.pipes[1]);
		rp.draw(ARROW_VERTEX_COUNT, n);
		rp.end();
		if (this.compGroup) {
			const comp = enc.beginRenderPass({
				label: "arrows-comp",
				colorAttachments: [{
					view: dispTex.createView(),
					loadOp: "load",
					storeOp: "store"
				}]
			});
			comp.setViewport(0, 0, tw, th, 0, 1);
			comp.setScissorRect(0, 0, tw, th);
			comp.setPipeline(this.pipes[2]);
			comp.setBindGroup(0, this.compGroup);
			comp.draw(3);
			comp.end();
		}
	}
	destroy() {
		this.destroyed = true;
		this.viewBuf.destroy();
		this.meshBuf.destroy();
		this.instBuf?.destroy();
		this.depthTex?.destroy();
		this.msaaTex?.destroy();
		this.resolveTex?.destroy();
	}
};
// ../viewport/web/src/spacemouse.ts
var VIEW_PRESETS = {
	iso: [-55, 30],
	front: [-90, 0],
	back: [90, 0],
	left: [180, 0],
	right: [0, 0],
	top: [-90, 88.8],
	bottom: [-90, -88.8]
};
function mapSpaceMouseButton(code) {
	switch (code) {
		case 2: return { kind: "fit" };
		case 3: return {
			kind: "view",
			yaw: VIEW_PRESETS.top[0],
			pitch: VIEW_PRESETS.top[1]
		};
		case 4: return {
			kind: "view",
			yaw: VIEW_PRESETS.left[0],
			pitch: VIEW_PRESETS.left[1]
		};
		case 5: return {
			kind: "view",
			yaw: VIEW_PRESETS.right[0],
			pitch: VIEW_PRESETS.right[1]
		};
		case 6: return {
			kind: "view",
			yaw: VIEW_PRESETS.front[0],
			pitch: VIEW_PRESETS.front[1]
		};
		case 7: return {
			kind: "view",
			yaw: VIEW_PRESETS.bottom[0],
			pitch: VIEW_PRESETS.bottom[1]
		};
		case 8: return {
			kind: "view",
			yaw: VIEW_PRESETS.back[0],
			pitch: VIEW_PRESETS.back[1]
		};
		case 11:
		case 12: return {
			kind: "view",
			yaw: VIEW_PRESETS.iso[0],
			pitch: VIEW_PRESETS.iso[1]
		};
		case 27: return { kind: "lockRotation" };
		default: return null;
	}
}
var CAP = {
	slide: 5,
	zoom: 4,
	turn: 7,
	power: 1.5,
	dead: .05,
	maxDt: .05
};
function capSpeeds(axes, rotate) {
	const on = [
		true,
		true,
		true,
		rotate,
		false,
		rotate
	];
	const out = [
		0,
		0,
		0,
		0,
		0,
		0
	];
	for (let k = 0; k < 6; k++) {
		if (!on[k]) continue;
		const v = axes[k] ?? 0;
		const mag = Math.min(1, Math.max(0, (Math.abs(v) - CAP.dead) / (1 - CAP.dead)));
		out[k] = mag > 0 ? Math.pow(mag, CAP.power) * Math.sign(v) : 0;
	}
	return out;
}
var VENDOR_3DCONNEXION = 9583;
var VENDOR_LOGITECH = 1133;
var CADMOUSE_PRODUCT_IDS = /* @__PURE__ */ new Set([
	50768,
	50769,
	50772,
	50774,
	50775,
	50778,
	50788,
	50789,
	50793
]);
var LOGITECH_3DCONNEXION_PRODUCT_IDS = /* @__PURE__ */ new Set([
	50691,
	50693,
	50694,
	50721,
	50723,
	50725,
	50726,
	50727,
	50728,
	50729,
	50731,
	50752
]);
var SPACEMOUSE_NAME_RE = /3dconnexion|spacemouse|spacenavigator|spacepilot|spaceexplorer|spacetraveler/i;
var CADMOUSE_NAME_RE = /cadmouse/i;
/**
* Whether a HID device is a 3Dconnexion 6-DOF SpaceMouse (never a 2D CadMouse or regular Logitech
* mouse). The one table for the browser and the desktop app's zero-click WebHID grant; the native
* reader's copy is `viewport/src/viewer/spacemouse/mod.rs`, held equal by `test/spacemouse.test.ts`.
*/
function isSpaceMouseHidDevice(device) {
	const label = device.name ?? device.productName;
	if (label && CADMOUSE_NAME_RE.test(label)) return false;
	if (!(device.vendorId === 9583 ? device.productId === void 0 || !CADMOUSE_PRODUCT_IDS.has(device.productId) : device.vendorId === 1133 && (device.productId !== void 0 && LOGITECH_3DCONNEXION_PRODUCT_IDS.has(device.productId) || Boolean(label && SPACEMOUSE_NAME_RE.test(label))))) return false;
	if (device.collections && device.collections.length > 0) return device.collections.some((c) => c.usagePage === 1 && c.usage === 8);
	return true;
}
var HID_FILTERS = [{
	vendorId: VENDOR_3DCONNEXION,
	usagePage: 1,
	usage: 8
}, {
	vendorId: VENDOR_LOGITECH,
	usagePage: 1,
	usage: 8
}];
function getHid() {
	return (typeof navigator !== "undefined" ? navigator : null)?.hid ?? null;
}
function clampAxis(v) {
	if (!Number.isFinite(v)) return 0;
	return Math.max(-1, Math.min(1, v));
}
var SpaceMouse = class {
	hidDevices = /* @__PURE__ */ new Map();
	hidAxes = [
		0,
		0,
		0,
		0,
		0,
		0
	];
	hidButtonsPrev = 0;
	externalActive = false;
	externalAxes = [
		0,
		0,
		0,
		0,
		0,
		0
	];
	gpButtonsPrev = [];
	queuedActions = [];
	onConnect = null;
	onDisconnect = null;
	onWake;
	/** Destroyed: a device or listener an await brings back after it is let go, not taken. */
	destroyed = false;
	handleWindowBlur = () => {
		this.hidAxes = [
			0,
			0,
			0,
			0,
			0,
			0
		];
	};
	handleVisibilityChange = () => {
		if (typeof document !== "undefined" && document.hidden) this.zeroAllAxes();
	};
	constructor(onWake) {
		this.onWake = onWake ?? null;
		if (typeof window !== "undefined") window.addEventListener("blur", this.handleWindowBlur);
		if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.handleVisibilityChange);
		this.autoReconnectHid();
	}
	/** Whether WebHID is available in this browser (Chrome/Edge/Arc/Brave/Electron). */
	static get hidSupported() {
		return getHid() !== null;
	}
	/** Whether a SpaceMouse is currently connected via either the native desktop bridge or WebHID. */
	get connected() {
		return this.externalActive || this.hidDevices.size > 0;
	}
	/** Whether the native desktop bridge is currently active (muting WebHID & Gamepad polling). */
	get nativeActive() {
		return this.externalActive;
	}
	/**
	* Enable or disable the authoritative native desktop bridge source.
	* When active, WebHID and Gamepad API inputs are ignored so motion is never double-applied.
	* The desktop host keeps this on across window blur while its native helper lives, so a
	* backgrounded window never falls back to browser HID input.
	*/
	setExternalActive(active) {
		if (this.externalActive === active) return;
		this.externalActive = active;
		if (active) {
			this.hidAxes = [
				0,
				0,
				0,
				0,
				0,
				0
			];
			this.hidButtonsPrev = 0;
			this.gpButtonsPrev.length = 0;
		} else this.externalAxes = [
			0,
			0,
			0,
			0,
			0,
			0
		];
		this.onWake?.();
	}
	/** Inject a 6-DOF frame and 1-based button presses from the native desktop SpaceMouse bridge. */
	pushExternalInput(axes, buttonCodes = []) {
		this.externalActive = true;
		for (let i = 0; i < 6; i++) this.externalAxes[i] = clampAxis(axes[i] ?? 0);
		for (const code of buttonCodes) {
			const act = mapSpaceMouseButton(code);
			if (act) this.queuedActions.push(act);
		}
		this.onWake?.();
	}
	/** Zero held axes immediately (e.g. on window blur or tab hide so a held cap never drifts). */
	zeroAllAxes() {
		this.hidAxes = [
			0,
			0,
			0,
			0,
			0,
			0
		];
		this.externalAxes = [
			0,
			0,
			0,
			0,
			0,
			0
		];
	}
	/** Prompt the user (one-time browser picker) to pair a 3Dconnexion SpaceMouse via WebHID. */
	async connect() {
		if (this.externalActive) return true;
		const hid = getHid();
		if (!hid) return false;
		try {
			const picked = await hid.requestDevice({ filters: HID_FILTERS });
			let ok = false;
			for (const dev of picked) if (isSpaceMouseHidDevice(dev) && await this.attachHid(dev)) ok = true;
			return ok;
		} catch {
			return false;
		}
	}
	async autoReconnectHid() {
		const hid = getHid();
		if (!hid) return;
		try {
			const existing = await hid.getDevices();
			if (this.destroyed) return;
			for (const dev of existing) if (isSpaceMouseHidDevice(dev)) await this.attachHid(dev);
			this.onConnect = (ev) => {
				if (isSpaceMouseHidDevice(ev.device)) this.attachHid(ev.device);
			};
			this.onDisconnect = (ev) => {
				const handler = this.hidDevices.get(ev.device);
				if (handler) {
					ev.device.removeEventListener("inputreport", handler);
					this.hidDevices.delete(ev.device);
					if (this.hidDevices.size === 0) {
						this.hidAxes = [
							0,
							0,
							0,
							0,
							0,
							0
						];
						this.hidButtonsPrev = 0;
						this.onWake?.();
					}
				}
			};
			if (this.destroyed) return;
			hid.addEventListener?.("connect", this.onConnect);
			hid.addEventListener?.("disconnect", this.onDisconnect);
		} catch {}
	}
	async attachHid(dev) {
		if (this.hidDevices.has(dev)) return true;
		if (this.destroyed) return false;
		try {
			if (!dev.opened) await dev.open();
		} catch {
			return false;
		}
		if (this.destroyed) {
			dev.close().catch(() => {});
			return false;
		}
		if (this.hidDevices.has(dev)) return true;
		const handler = (ev) => this.handleHidReport(ev.reportId, ev.data);
		dev.addEventListener("inputreport", handler);
		this.hidDevices.set(dev, handler);
		return true;
	}
	handleHidReport(reportId, data) {
		if (this.externalActive) return;
		const scale = 1 / 350;
		if (reportId === 1) {
			if (data.byteLength >= 12) {
				this.hidAxes[0] = clampAxis(data.getInt16(0, true) * scale);
				this.hidAxes[1] = clampAxis(data.getInt16(2, true) * scale);
				this.hidAxes[2] = clampAxis(data.getInt16(4, true) * scale);
				this.hidAxes[3] = clampAxis(data.getInt16(6, true) * scale);
				this.hidAxes[4] = clampAxis(data.getInt16(8, true) * scale);
				this.hidAxes[5] = clampAxis(data.getInt16(10, true) * scale);
			} else if (data.byteLength >= 6) {
				this.hidAxes[0] = clampAxis(data.getInt16(0, true) * scale);
				this.hidAxes[1] = clampAxis(data.getInt16(2, true) * scale);
				this.hidAxes[2] = clampAxis(data.getInt16(4, true) * scale);
			}
			this.onWake?.();
		} else if (reportId === 2 && data.byteLength >= 6) {
			this.hidAxes[3] = clampAxis(data.getInt16(0, true) * scale);
			this.hidAxes[4] = clampAxis(data.getInt16(2, true) * scale);
			this.hidAxes[5] = clampAxis(data.getInt16(4, true) * scale);
			this.onWake?.();
		} else if (reportId === 3 && data.byteLength >= 1) {
			let mask = 0;
			const bytes = Math.min(data.byteLength, 4);
			for (let i = 0; i < bytes; i++) mask |= data.getUint8(i) << i * 8;
			const rising = mask & ~this.hidButtonsPrev;
			this.hidButtonsPrev = mask;
			if (rising !== 0) {
				for (let bit = 0; bit < 32; bit++) if ((rising & 1 << bit) !== 0) {
					const act = mapSpaceMouseButton(bit + 1);
					if (act) this.queuedActions.push(act);
				}
				this.onWake?.();
			}
		}
	}
	/** Poll current 6-DOF axes and drain any button actions pressed since last frame. */
	poll() {
		const actions = this.queuedActions.length > 0 ? this.queuedActions.splice(0) : [];
		if (this.externalActive) return {
			axes: [...this.externalAxes],
			actions
		};
		if (this.hidDevices.size > 0) return {
			axes: [...this.hidAxes],
			actions
		};
		const gps = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
		for (const gp of gps) {
			if (!gp || !gp.connected || gp.axes.length < 6 || !SPACEMOUSE_NAME_RE.test(gp.id) || CADMOUSE_NAME_RE.test(gp.id)) continue;
			const axes = [
				clampAxis(gp.axes[0] ?? 0),
				clampAxis(gp.axes[1] ?? 0),
				clampAxis(gp.axes[2] ?? 0),
				clampAxis(gp.axes[3] ?? 0),
				clampAxis(gp.axes[4] ?? 0),
				clampAxis(gp.axes[5] ?? 0)
			];
			for (let i = 0; i < gp.buttons.length; i++) {
				const down = gp.buttons[i]?.pressed ?? false;
				const was = this.gpButtonsPrev[i] ?? false;
				this.gpButtonsPrev[i] = down;
				if (down && !was) {
					const act = mapSpaceMouseButton(i + 1);
					if (act) actions.push(act);
				}
			}
			return {
				axes,
				actions,
				gamepad: true
			};
		}
		if (this.gpButtonsPrev.length > 0) this.gpButtonsPrev.length = 0;
		return {
			axes: [
				0,
				0,
				0,
				0,
				0,
				0
			],
			actions
		};
	}
	destroy() {
		this.destroyed = true;
		if (typeof window !== "undefined") window.removeEventListener("blur", this.handleWindowBlur);
		if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.handleVisibilityChange);
		const hid = getHid();
		if (hid) {
			if (this.onConnect) {
				hid.removeEventListener?.("connect", this.onConnect);
				this.onConnect = null;
			}
			if (this.onDisconnect) {
				hid.removeEventListener?.("disconnect", this.onDisconnect);
				this.onDisconnect = null;
			}
		}
		for (const [dev, handler] of this.hidDevices) {
			dev.removeEventListener("inputreport", handler);
			dev.close().catch(() => {});
		}
		this.hidDevices.clear();
		this.externalActive = false;
		this.zeroAllAxes();
	}
};
// ../viewport/web/src/jitter.ts
var R2_G = 1.324717957244746;
var R2_A1 = 1 / R2_G;
var R2_A2 = 1 / (R2_G * R2_G);
var MOVING_QUADS = [
	[-.25, -.25],
	[.25, .25],
	[.25, -.25],
	[-.25, .25]
];
var MOVING_JITTER_PHASES = 64;
var MOVING_JITTER_SPAN = .44;
function movingJitter(frame) {
	const q = frame & 3;
	const k = ((frame >> 2) + q * 17) % MOVING_JITTER_PHASES;
	const rx = ((.5 + k * R2_A1) % 1 - .5) * MOVING_JITTER_SPAN;
	const ry = ((.5 + k * R2_A2) % 1 - .5) * MOVING_JITTER_SPAN;
	return [MOVING_QUADS[q][0] + rx, MOVING_QUADS[q][1] + ry];
}
/** A resting picture's sub-pixel jitter, sample by sample (matches viewer/draw.rs). */
function restJitter(sample) {
	if (sample <= 1) return [0, 0];
	const n = sample - 1;
	return [n * R2_A1 % 1 - .5, n * R2_A2 % 1 - .5];
}
/**
* Subtle, grain-free studio area-light penumbra jitter across resting samples. Sample 1 uses the
* exact key-light direction so frame 1 at rest matches moving frames with zero pop, then samples
* 2..N softly feather shadow edges without speckle.
*/
function softLightDir(base, sample, coneRad = .052) {
	if (sample <= 1) return base;
	const n = sample - 1;
	const u = n / R2_G % 1;
	const v = n / (R2_G * R2_G) % 1;
	const ramp = Math.min(1, n / 6);
	const r = Math.sqrt(u) * Math.tan(coneRad * ramp);
	const phi = 2 * Math.PI * v;
	const up = Math.abs(base[2]) > .99 ? [
		1,
		0,
		0
	] : [
		0,
		0,
		1
	];
	const tx = up[1] * base[2] - up[2] * base[1];
	const ty = up[2] * base[0] - up[0] * base[2];
	const tz = up[0] * base[1] - up[1] * base[0];
	const tl = Math.hypot(tx, ty, tz);
	const t = [
		tx / tl,
		ty / tl,
		tz / tl
	];
	const b = [
		base[1] * t[2] - base[2] * t[1],
		base[2] * t[0] - base[0] * t[2],
		base[0] * t[1] - base[1] * t[0]
	];
	const dx = base[0] + r * (Math.cos(phi) * t[0] + Math.sin(phi) * b[0]);
	const dy = base[1] + r * (Math.cos(phi) * t[1] + Math.sin(phi) * b[1]);
	const dz = base[2] + r * (Math.cos(phi) * t[2] + Math.sin(phi) * b[2]);
	const dl = Math.hypot(dx, dy, dz);
	return [
		dx / dl,
		dy / dl,
		dz / dl
	];
}
// ../viewport/src/lit/eye_update.wgsl?raw
var eye_update_default = "// Copy the CPU's split doubles as bits, even for subnormal residuals.\n// GpuInst is 44 words. Only the w lanes of m0..2 and s0..2 move.\n@group(0) @binding(0) var<storage, read> origins: array<array<vec2u, 3>>;\n@group(0) @binding(1) var<storage, read_write> instances: array<array<u32, 44>>;\n\n@compute @workgroup_size(64)\nfn update_eye(@builtin(global_invocation_id) id: vec3u) {\n    let i = id.x;\n    if i >= arrayLength(&origins) { return; }\n    instances[i][3] = origins[i][0].x;\n    instances[i][7] = origins[i][1].x;\n    instances[i][11] = origins[i][2].x;\n    instances[i][27] = origins[i][0].y;\n    instances[i][31] = origins[i][1].y;\n    instances[i][35] = origins[i][2].y;\n}\n";
// ../viewport/src/lit/ground_ao.wgsl?raw
var ground_ao_default = "// The floor's ambient shade, from the slabs over it (lit/ground.wgsl\n// `ground_cast`: the lowest and highest solid surface over each texel of the\n// floor's map, as heights in the map's `half`s, so a texel's side is 2 / n).\n// A place on the floor loses the studio's light from every way a slab stands\n// in: along each of DIRS ways round it, each slab met is seen from its\n// underside to its top, as sines squared of their heights above the horizon,\n// between which lies the share of that way's light it keeps off level ground\n// (a disc of radius r hung at height h over a place keeps r^2 / (r^2 + h^2)\n// of it off: this, to the letter). The shares of the slabs along a way are\n// put together as 32 bits, one a thirty-second of the way's light: an arm\n// overhead and a foot on the floor keep off their own two shares, not all\n// that lies between them. A slab is taken as solid from its underside to\n// its top, which a part mostly is.\n// No rays: the same map for the same model. A place is taken as no nearer a\n// slab than a texel, and the map is smoothed over its neighbours after\n// (`ground_smooth`): the shade is soft even where a rail lies a millimetre\n// over the floor, where the truth is a line finer than the map's texels.\n\n@group(0) @binding(1) var slab: texture_2d<f32>;\n@group(0) @binding(2) var shade_out: texture_storage_2d<rgba16float, write>;\n\nconst DIRS: u32 = 32u;\nconst STEPS: u32 = 12u;\n// A slab's low side at or past this: nothing over the texel (lit/ground.wgsl `GROUND_NONE`).\nconst NONE: f32 = 500.0;\n\n// The bits of a way's 32 that a slab from `low` to `top` (heights) at a\n// distance whose square is `d2` stands in. `turn`: where in a bit its\n// edges fall, the way's own, so the ways together round no one way.\nfn stands_in(low: f32, top: f32, d2: f32, turn: f32) -> u32 {\n  let a = u32(clamp(32.0 * low * low / (low * low + d2) + turn, 0.0, 32.0));\n  let b = u32(clamp(32.0 * top * top / (top * top + d2) + turn, 0.0, 32.0));\n  if b <= a {\n    return 0u;\n  }\n  return (0xffffffffu >> (32u - (b - a))) << a;\n}\n\n@compute @workgroup_size(8, 8)\nfn ground_gather(@builtin(global_invocation_id) id: vec3u) {\n  let n = vec2i(textureDimensions(slab));\n  if i32(id.x) >= n.x || i32(id.y) >= n.y {\n    return;\n  }\n  let c = vec2f(id.xy) + 0.5;\n  let texel = 2.0 / f32(n.x);\n  let own = textureLoad(slab, vec2i(id.xy), 0);\n  // (The ways turned a little from texel to texel, interleaved gradient\n  // noise: no spokes from a thin post, and `ground_smooth` smooths it.)\n  let turn = fract(52.9829189 * fract(0.06711056 * c.x + 0.00583715 * c.y));\n  var sum = 0u;\n  for (var k = 0u; k < DIRS; k++) {\n    let a = (f32(k) + turn) * (6.2831853 / f32(DIRS));\n    let dir = vec2f(cos(a), sin(a));\n    // Outside on either axis and stepping farther out: every tap is empty.\n    if any(dir * own.zw > vec2f(0.0)) {\n      continue;\n    }\n    let edge = fract(turn + f32(k) * 0.754877666);\n    var bits = 0u;\n    // (What is over the place itself, as if a texel off.)\n    if own.x < NONE {\n      bits = stands_in(own.x, own.y, texel * texel, edge);\n    }\n    // (Half as far again each step, begun at a distance of the way's own.)\n    var d = 0.75 * pow(1.5, fract(f32(k) * 0.618034));\n    for (var s = 0u; s < STEPS; s++) {\n      let q = vec2i(floor(c + dir * d));\n      if any(q < vec2i(0)) || any(q >= n) {\n        break;\n      }\n      let sl = textureLoad(slab, q, 0).rg;\n      if sl.x < NONE {\n        bits |= stands_in(sl.x, sl.y, (d * d + 1.0) * texel * texel, edge);\n      }\n      d *= 1.5;\n    }\n    sum += countOneBits(bits);\n  }\n  textureStore(shade_out, vec2i(id.xy), vec4f(f32(sum) / f32(32u * DIRS), 0.0, 0.0, 1.0));\n}\n\n// The shade smoothed over five texels by five (1 4 6 4 1 each way), from the\n// gather's texture (bound as `slab`) to the one the shade reads: the turned\n// ways' grain gone, and a line a texel wide a soft one.\n@compute @workgroup_size(8, 8)\nfn ground_smooth(@builtin(global_invocation_id) id: vec3u) {\n  let n = vec2i(textureDimensions(slab));\n  if i32(id.x) >= n.x || i32(id.y) >= n.y {\n    return;\n  }\n  var sum = 0.0;\n  for (var j = -2; j <= 2; j++) {\n    let wj = select(select(1.0, 4.0, abs(j) == 1), 6.0, j == 0);\n    for (var i = -2; i <= 2; i++) {\n      let wi = select(select(1.0, 4.0, abs(i) == 1), 6.0, i == 0);\n      let q = clamp(vec2i(id.xy) + vec2i(i, j), vec2i(0), n - vec2i(1));\n      sum += wi * wj * textureLoad(slab, q, 0).r;\n    }\n  }\n  textureStore(shade_out, vec2i(id.xy), vec4f(sum / 256.0, 0.0, 0.0, 1.0));\n}\n";
// ../viewport/web/src/ground.ts
/** The map's side, texels: 256 x 256 of 8 bytes, twice (0.5 MiB each). */
var GROUND_SIZE = 256;
var GroundShade = class {
	device;
	/**
	* The map: what `ground_cast` writes (each texel's slab, binding 31) and, when `bake` is done,
	* what the shade reads (the floor's shade there, 0 to 1, binding 30). One texture for both: the
	* slabs are no use once gathered.
	*/
	mapView;
	/** The map's place on the floor (binding 33; lit/ground.wgsl `Ground`). */
	placeBuf;
	hits = null;
	eye = null;
	radius = 0;
	mapTex;
	/** The gather's shade, before it is smoothed back into the map. */
	roughTex;
	pipes = null;
	/** Done when `bake` can run: its later passes are made off the caller's thread. */
	whenReady;
	constructor(device) {
		this.device = device;
		const tex = (label) => device.createTexture({
			label,
			size: [GROUND_SIZE, GROUND_SIZE],
			format: "rgba16float",
			usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
		});
		this.mapTex = tex("ground-map");
		this.roughTex = tex("ground-rough");
		this.mapView = this.mapTex.createView();
		const roughView = this.roughTex.createView();
		this.placeBuf = device.createBuffer({
			label: "ground-place",
			size: 32,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
		device.queue.writeBuffer(this.placeBuf, 0, new Float32Array([
			0,
			0,
			1,
			0
		]));
		const module = device.createShaderModule({
			label: "ground-ao",
			code: ground_ao_default
		});
		const make = (entryPoint) => device.createComputePipelineAsync({
			label: entryPoint,
			layout: "auto",
			compute: {
				module,
				entryPoint
			}
		});
		this.whenReady = Promise.all([make("ground_gather"), make("ground_smooth")]).then(([gather, smooth]) => {
			this.pipes = {
				gather,
				smooth,
				gatherGroup: device.createBindGroup({
					layout: gather.getBindGroupLayout(0),
					entries: [{
						binding: 1,
						resource: this.mapView
					}, {
						binding: 2,
						resource: roughView
					}]
				}),
				smoothGroup: device.createBindGroup({
					layout: smooth.getBindGroupLayout(0),
					entries: [{
						binding: 1,
						resource: roughView
					}, {
						binding: 2,
						resource: this.mapView
					}]
				})
			};
		}).catch((e) => console.warn("[ground shade]", e));
	}
	/** A delta may add motion without rebuilding the pass. Bind one record until playback needs the map. */
	stationaryHits(playback) {
		const size = (playback ? GROUND_SIZE * GROUND_SIZE : 1) * 12;
		if (!this.hits || this.hits.size < size) {
			this.hits?.destroy();
			this.hits = this.device.createBuffer({
				label: "ground-hits",
				size,
				usage: GPUBufferUsage.STORAGE
			});
		}
		return this.hits;
	}
	forgetHits() {
		this.eye = null;
	}
	/** Hide any previous scene's floor map until the new scene's `ground_cast` bakes. */
	clear() {
		this.device.queue.writeBuffer(this.placeBuf, 0, new Float32Array([
			1e9,
			1e9,
			1,
			1e9
		]));
	}
	/**
	* The map laid over a model of bounds `lo`..`hi` (mm): the model's footprint and, each way
	* beyond it, as far as its shade reaches (about its height, held between a quarter of the
	* footprint and all of it).
	*/
	place(lo, hi, eye, radius) {
		const side = .5 * Math.max(hi[0] - lo[0], hi[1] - lo[1], .001);
		const tall = Math.max(hi[2] - lo[2], 0);
		const half = 1.05 * side + Math.min(Math.max(tall, .25 * side), side);
		const reuse = this.eye?.every((x, i) => x === eye[i]) && this.radius === radius;
		this.eye = eye;
		this.radius = radius;
		this.device.queue.writeBuffer(this.placeBuf, 0, new Float32Array([
			.5 * (lo[0] + hi[0]),
			.5 * (lo[1] + hi[1]),
			half,
			lo[2],
			reuse ? 1 : 0
		]));
	}
	/** The map made again: `cast` is the scene's `ground_cast`, bound. */
	bake(enc, cast) {
		if (!this.pipes || !cast.group) return;
		const groups = Math.ceil(GROUND_SIZE / 8);
		const pass = (label, pipeline, group) => {
			const p = enc.beginComputePass({ label });
			p.setPipeline(pipeline);
			p.setBindGroup(0, group);
			p.dispatchWorkgroups(groups, groups, 1);
			p.end();
		};
		pass("ground-cast", cast.pipeline, cast.group);
		pass("ground-gather", this.pipes.gather, this.pipes.gatherGroup);
		pass("ground-smooth", this.pipes.smooth, this.pipes.smoothGroup);
	}
	destroy() {
		this.hits?.destroy();
		this.mapTex.destroy();
		this.roughTex.destroy();
		this.placeBuf.destroy();
	}
};
// ../viewport/web/src/ao_filter.wgsl?raw
var ao_filter_default = "// Edge-aware workgroup-tiled bilateral filter for short-range AO.\n// Rest frames run a 2-pass separable A-Trous filter (step 1 into `scratch`,\n// step 2 back into `gbuf`, smoothing 1-sample stochastic AO over a 9x9 radius\n// while preserving sharp normal/depth/solid-ground creases). Moving frames run\n// a single-pass separable 3x3 filter at step 2 (`filter_fast`) directly in\n// shared memory with zero `scratch` traffic: its taps fall in three different\n// 2x2 quads each way, so it smooths across the quads' one ray each (lit/ao.wgsl\n// `ao_half`). Empty tiles (all AO == 0: sky, the floor, open faces) early-out\n// after loading their AO alone, never reading the surfaces' depth and normals\n// (`gbuf[2i]`), nor doing any math or `gbuf` write.\n\nstruct AoFilterUniform {\n  width: u32,\n  height: u32,\n  pad0: u32,\n  pad1: u32,\n}\n\n@group(0) @binding(0) var<uniform> af: AoFilterUniform;\n// A pixel's G (8 words) as two 16-byte loads: gbuf[2i] = (t, nx, ny, nz),\n// gbuf[2i + 1] = (inst, look, flags, sun).\n@group(0) @binding(1) var<storage, read_write> gbuf: array<vec4u>;\n@group(0) @binding(2) var<storage, read_write> scratch: array<f32>;\n\nconst UNFINISHED: u32 = 4u;\nconst UNSURE: u32 = 8u;\n\n// Encoded surface in shared memory:\n//   x < 0.0 : out-of-bounds, unfinished, or unsure (zero edge weight)\n//   x == 0.0: ground / sky (inst < 0); yzw unused\n//   x > 0.0 : solid surface with depth x and unit normal yzw\nfn tile_edge_weight(cg: vec4f, inv_dt: f32, qg: vec4f) -> f32 {\n  if qg.x < 0.0 {\n    return 0.0;\n  }\n  let c_solid = cg.x > 0.0;\n  let q_solid = qg.x > 0.0;\n  if q_solid != c_solid {\n    return 0.0;\n  }\n  if !c_solid {\n    // Ground plane: all ground pixels share normal (0,0,1).\n    return 1.0;\n  }\n  let nd = max(dot(cg.yzw, qg.yzw), 0.0);\n  if nd < 0.72 {\n    return 0.0;\n  }\n  // (nd^16 in four squarings, not a pow's log and exp.)\n  let n2 = nd * nd;\n  let n4 = n2 * n2;\n  let n8 = n4 * n4;\n  let dt = (qg.x - cg.x) * inv_dt;\n  return (n8 * n8) * exp(-dt * dt);\n}\n\n// A pixel's surface from its second row `b` alone: none (x < 0), the floor or sky (x == 0),\n// or a solid's to read (x > 0, `load_geo`).\nfn geo_kind(b: vec4u) -> vec4f {\n  if (b.z & (UNFINISHED | UNSURE)) != 0u {\n    return vec4f(-1.0, 0.0, 0.0, 0.0);\n  }\n  if bitcast<i32>(b.x) < 0 {\n    return vec4f(0.0, 0.0, 0.0, 1.0);\n  }\n  return vec4f(1.0, 0.0, 0.0, 0.0);\n}\n\n// A solid's depth and normal (`gbuf[2i]`), where `kind` (`geo_kind`) says it shows one.\nfn load_geo(q_idx: u32, kind: vec4f) -> vec4f {\n  if kind.x <= 0.0 {\n    return kind;\n  }\n  let a = bitcast<vec4f>(gbuf[2u * q_idx]);\n  return vec4f(max(a.x, 1e-6), a.yzw);\n}\n\n// --- The 16x8 tile + 2px halo = 20x12 (5.4 KB) read from `gbuf`: rest pass 1, and the moving pass ---\nvar<workgroup> s1_geo: array<vec4f, 240>;\nvar<workgroup> s1_ao: array<f32, 240>;\nvar<workgroup> s1_h: array<f32, 192>;\nvar<workgroup> s1_any: atomic<u32>;\nvar<workgroup> s1_flag: u32;\n\n// Workgroup `wg`'s tile, its AO and surfaces, into `s1_ao` and `s1_geo`: whether any of it has AO.\nfn load_tile20(wg: vec3u, lane: u32) -> u32 {\n  if lane == 0u {\n    atomicStore(&s1_any, 0u);\n  }\n  workgroupBarrier();\n\n  let w_i = i32(af.width);\n  let h_i = i32(af.height);\n  let bx = i32(wg.x) * 16 - 2;\n  let by = i32(wg.y) * 8 - 2;\n\n  for (var k = lane; k < 240u; k += 128u) {\n    let gx = bx + i32(k % 20u);\n    let gy = by + i32(k / 20u);\n    if gx < 0 || gy < 0 || gx >= w_i || gy >= h_i {\n      s1_geo[k] = vec4f(-1.0, 0.0, 0.0, 0.0);\n      s1_ao[k] = 0.0;\n    } else {\n      let q_idx = u32(gy) * af.width + u32(gx);\n      let b = gbuf[2u * q_idx + 1u];\n      let ao_u = (b.w >> 8u) & 255u;\n      s1_ao[k] = f32(ao_u);\n      if ao_u != 0u {\n        atomicStore(&s1_any, 1u);\n      }\n      s1_geo[k] = geo_kind(b);\n    }\n  }\n  workgroupBarrier();\n  if lane == 0u {\n    s1_flag = atomicLoad(&s1_any);\n  }\n  let any_ao = workgroupUniformLoad(&s1_flag);\n  if any_ao == 0u {\n    return 0u;\n  }\n  // (Some AO in the tile: its solids' depths and normals, each by the lane that kinded it.)\n  for (var k = lane; k < 240u; k += 128u) {\n    let gx = bx + i32(k % 20u);\n    let gy = by + i32(k / 20u);\n    if gx >= 0 && gy >= 0 && gx < w_i && gy < h_i {\n      s1_geo[k] = load_geo(u32(gy) * af.width + u32(gx), s1_geo[k]);\n    }\n  }\n  workgroupBarrier();\n  return any_ao;\n}\n\n// --- Rest pass 1: step=1 separable 5x5 into `scratch` ---\n@compute @workgroup_size(16, 8)\nfn filter_to_scratch(\n  @builtin(workgroup_id) wg: vec3u,\n  @builtin(local_invocation_id) lid: vec3u,\n  @builtin(local_invocation_index) lane: u32,\n) {\n  let any_ao = load_tile20(wg, lane);\n\n  let px = wg.x * 16u + lid.x;\n  let py = wg.y * 8u + lid.y;\n  let in_bounds = px < af.width && py < af.height;\n\n  if any_ao == 0u {\n    if in_bounds {\n      scratch[py * af.width + px] = 0.0;\n    }\n    return;\n  }\n\n  // Horizontal 5-tap (step=1) for all 16x12 = 192 interior-X rows.\n  for (var k = lane; k < 192u; k += 128u) {\n    let hx = k & 15u;\n    let hy = k >> 4u;\n    let ck = hy * 20u + (hx + 2u);\n    let cg = s1_geo[ck];\n    if cg.x < 0.0 {\n      s1_h[k] = s1_ao[ck];\n    } else {\n      let inv_dt = 1.0 / max(0.025 * cg.x, 1.5);\n      var sum = s1_ao[ck] * 0.375;\n      var wsum = 0.375;\n      let w_m2 = 0.0625 * tile_edge_weight(cg, inv_dt, s1_geo[ck - 2u]);\n      let w_m1 = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck - 1u]);\n      let w_p1 = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck + 1u]);\n      let w_p2 = 0.0625 * tile_edge_weight(cg, inv_dt, s1_geo[ck + 2u]);\n      sum += s1_ao[ck - 2u] * w_m2 + s1_ao[ck - 1u] * w_m1 + s1_ao[ck + 1u] * w_p1 + s1_ao[ck + 2u] * w_p2;\n      wsum += w_m2 + w_m1 + w_p1 + w_p2;\n      s1_h[k] = sum / wsum;\n    }\n  }\n  workgroupBarrier();\n\n  if !in_bounds {\n    return;\n  }\n  let idx = py * af.width + px;\n  let ck = (lid.y + 2u) * 20u + (lid.x + 2u);\n  let cg = s1_geo[ck];\n  let sun = gbuf[2u * idx + 1u].w;\n  if cg.x < 0.0 || (sun & 255u) > 2u {\n    scratch[idx] = s1_ao[ck];\n    return;\n  }\n  let hk = (lid.y + 2u) * 16u + lid.x;\n  let inv_dt = 1.0 / max(0.025 * cg.x, 1.5);\n  var sum = s1_h[hk] * 0.375;\n  var wsum = 0.375;\n  let w_m2 = 0.0625 * tile_edge_weight(cg, inv_dt, s1_geo[ck - 40u]);\n  let w_m1 = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck - 20u]);\n  let w_p1 = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck + 20u]);\n  let w_p2 = 0.0625 * tile_edge_weight(cg, inv_dt, s1_geo[ck + 40u]);\n  sum += s1_h[hk - 32u] * w_m2 + s1_h[hk - 16u] * w_m1 + s1_h[hk + 16u] * w_p1 + s1_h[hk + 32u] * w_p2;\n  wsum += w_m2 + w_m1 + w_p1 + w_p2;\n  scratch[idx] = sum / wsum;\n}\n\n// --- Rest pass 2: step=2 separable 5x5 (16x8 tile + 4px halo = 24x16, 8.5 KB) ---\nvar<workgroup> s2_geo: array<vec4f, 384>;\nvar<workgroup> s2_ao: array<f32, 384>;\nvar<workgroup> s2_h: array<f32, 256>;\nvar<workgroup> s2_any: atomic<u32>;\nvar<workgroup> s2_flag: u32;\n\n@compute @workgroup_size(16, 8)\nfn filter_to_gbuf(\n  @builtin(workgroup_id) wg: vec3u,\n  @builtin(local_invocation_id) lid: vec3u,\n  @builtin(local_invocation_index) lane: u32,\n) {\n  if lane == 0u {\n    atomicStore(&s2_any, 0u);\n  }\n  workgroupBarrier();\n\n  let w_i = i32(af.width);\n  let h_i = i32(af.height);\n  let bx = i32(wg.x) * 16 - 4;\n  let by = i32(wg.y) * 8 - 4;\n\n  for (var k = lane; k < 384u; k += 128u) {\n    let gx = bx + i32(k % 24u);\n    let gy = by + i32(k / 24u);\n    if gx < 0 || gy < 0 || gx >= w_i || gy >= h_i {\n      s2_geo[k] = vec4f(-1.0, 0.0, 0.0, 0.0);\n      s2_ao[k] = 0.0;\n    } else {\n      let ao = scratch[u32(gy) * af.width + u32(gx)];\n      s2_ao[k] = ao;\n      if ao > 0.0 {\n        atomicStore(&s2_any, 1u);\n      }\n    }\n  }\n  workgroupBarrier();\n  if lane == 0u {\n    s2_flag = atomicLoad(&s2_any);\n  }\n  // (No AO in the tile: its surfaces never read.)\n  if workgroupUniformLoad(&s2_flag) == 0u {\n    return;\n  }\n  for (var k = lane; k < 384u; k += 128u) {\n    let gx = bx + i32(k % 24u);\n    let gy = by + i32(k / 24u);\n    if gx >= 0 && gy >= 0 && gx < w_i && gy < h_i {\n      let q_idx = u32(gy) * af.width + u32(gx);\n      s2_geo[k] = load_geo(q_idx, geo_kind(gbuf[2u * q_idx + 1u]));\n    }\n  }\n  workgroupBarrier();\n\n  // Horizontal 5-tap (step=2) for all 16x16 = 256 interior-X rows.\n  for (var k = lane; k < 256u; k += 128u) {\n    let hx = k & 15u;\n    let hy = k >> 4u;\n    let ck = hy * 24u + (hx + 4u);\n    let cg = s2_geo[ck];\n    if cg.x < 0.0 {\n      s2_h[k] = s2_ao[ck];\n    } else {\n      let inv_dt = 1.0 / max(0.025 * cg.x, 1.5);\n      var sum = s2_ao[ck] * 0.375;\n      var wsum = 0.375;\n      let w_m2 = 0.0625 * tile_edge_weight(cg, inv_dt, s2_geo[ck - 4u]);\n      let w_m1 = 0.25 * tile_edge_weight(cg, inv_dt, s2_geo[ck - 2u]);\n      let w_p1 = 0.25 * tile_edge_weight(cg, inv_dt, s2_geo[ck + 2u]);\n      let w_p2 = 0.0625 * tile_edge_weight(cg, inv_dt, s2_geo[ck + 4u]);\n      sum += s2_ao[ck - 4u] * w_m2 + s2_ao[ck - 2u] * w_m1 + s2_ao[ck + 2u] * w_p1 + s2_ao[ck + 4u] * w_p2;\n      wsum += w_m2 + w_m1 + w_p1 + w_p2;\n      s2_h[k] = sum / wsum;\n    }\n  }\n  workgroupBarrier();\n\n  let px = wg.x * 16u + lid.x;\n  let py = wg.y * 8u + lid.y;\n  if px >= af.width || py >= af.height {\n    return;\n  }\n  let ck = (lid.y + 4u) * 24u + (lid.x + 4u);\n  let cg = s2_geo[ck];\n  if cg.x < 0.0 {\n    return;\n  }\n  let idx = py * af.width + px;\n  let sun = gbuf[2u * idx + 1u].w;\n  if (sun & 255u) > 2u {\n    return;\n  }\n  let hk = (lid.y + 4u) * 16u + lid.x;\n  let inv_dt = 1.0 / max(0.025 * cg.x, 1.5);\n  var sum = s2_h[hk] * 0.375;\n  var wsum = 0.375;\n  let w_m2 = 0.0625 * tile_edge_weight(cg, inv_dt, s2_geo[ck - 96u]);\n  let w_m1 = 0.25 * tile_edge_weight(cg, inv_dt, s2_geo[ck - 48u]);\n  let w_p1 = 0.25 * tile_edge_weight(cg, inv_dt, s2_geo[ck + 48u]);\n  let w_p2 = 0.0625 * tile_edge_weight(cg, inv_dt, s2_geo[ck + 96u]);\n  sum += s2_h[hk - 64u] * w_m2 + s2_h[hk - 32u] * w_m1 + s2_h[hk + 32u] * w_p1 + s2_h[hk + 64u] * w_p2;\n  wsum += w_m2 + w_m1 + w_p1 + w_p2;\n  let ao_byte = u32(clamp(round(sum / wsum), 0.0, 255.0));\n  if ao_byte != ((sun >> 8u) & 255u) {\n    gbuf[2u * idx + 1u].w = (sun & 0xffff00ffu) | (ao_byte << 8u);\n  }\n}\n\n// --- Moving single-pass: step=2 separable 3x3 (taps 2 px apart, in the same 20x12 tile) ---\n@compute @workgroup_size(16, 8)\nfn filter_fast(\n  @builtin(workgroup_id) wg: vec3u,\n  @builtin(local_invocation_id) lid: vec3u,\n  @builtin(local_invocation_index) lane: u32,\n) {\n  if load_tile20(wg, lane) == 0u {\n    return;\n  }\n\n  // Horizontal 3-tap (1/4, 1/2, 1/4) at step 2 for all 16x12 = 192 interior-X rows.\n  for (var k = lane; k < 192u; k += 128u) {\n    let hx = k & 15u;\n    let hy = k >> 4u;\n    let ck = hy * 20u + (hx + 2u);\n    let cg = s1_geo[ck];\n    if cg.x < 0.0 {\n      s1_h[k] = s1_ao[ck];\n    } else {\n      let inv_dt = 1.0 / max(0.025 * cg.x, 1.5);\n      let wl = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck - 2u]);\n      let wr = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck + 2u]);\n      s1_h[k] = (s1_ao[ck] * 0.5 + s1_ao[ck - 2u] * wl + s1_ao[ck + 2u] * wr) / (0.5 + wl + wr);\n    }\n  }\n  workgroupBarrier();\n\n  let px = wg.x * 16u + lid.x;\n  let py = wg.y * 8u + lid.y;\n  if px >= af.width || py >= af.height {\n    return;\n  }\n  let ck = (lid.y + 2u) * 20u + (lid.x + 2u);\n  let cg = s1_geo[ck];\n  if cg.x < 0.0 {\n    return;\n  }\n  let idx = py * af.width + px;\n  let sun = gbuf[2u * idx + 1u].w;\n  if (sun & 255u) > 2u {\n    return;\n  }\n  let hk = (lid.y + 2u) * 16u + lid.x;\n  let inv_dt = 1.0 / max(0.025 * cg.x, 1.5);\n  let wu = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck - 40u]);\n  let wd = 0.25 * tile_edge_weight(cg, inv_dt, s1_geo[ck + 40u]);\n  let filtered = (s1_h[hk] * 0.5 + s1_h[hk - 32u] * wu + s1_h[hk + 32u] * wd) / (0.5 + wu + wd);\n  let ao_byte = u32(clamp(round(filtered), 0.0, 255.0));\n  if ao_byte != ((sun >> 8u) & 255u) {\n    gbuf[2u * idx + 1u].w = (sun & 0xffff00ffu) | (ao_byte << 8u);\n  }\n}\n";
// ../viewport/web/src/ao_filter.ts
var AoFilters = class {
	device;
	pipes = null;
	/** On the frame's `gbuf` and `todo` (`bind`): none till the pipelines are made. */
	groups = null;
	uniform;
	destroyed = false;
	constructor(device) {
		this.device = device;
		this.uniform = device.createBuffer({
			label: "ao-filter",
			size: 16,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
	}
	get made() {
		return this.pipes !== null;
	}
	get bound() {
		return this.groups !== null;
	}
	/** The pipelines, made once (`onMade`: then, to bind them). */
	make(cache, onMade) {
		if (this.pipes) return Promise.resolve();
		const module = cache.module("ao-filter", ao_filter_default);
		const make = (label, entryPoint) => this.device.createComputePipelineAsync({
			label,
			layout: "auto",
			compute: {
				module,
				entryPoint
			}
		});
		return Promise.all([
			make("ao-filter-1", "filter_to_scratch"),
			make("ao-filter-2", "filter_to_gbuf"),
			make("ao-filter-fast", "filter_fast")
		]).then((pipes) => {
			if (this.destroyed || this.pipes) return;
			this.pipes = pipes;
			onMade();
		});
	}
	/** The bind groups on the frame's buffers (none until the pipelines are made). */
	bind(gbuf, todo) {
		if (!this.pipes || !gbuf || !todo) return;
		const group = (pipe, withScratch) => this.device.createBindGroup({
			layout: pipe.getBindGroupLayout(0),
			entries: withScratch ? [
				{
					binding: 0,
					resource: { buffer: this.uniform }
				},
				{
					binding: 1,
					resource: { buffer: gbuf }
				},
				{
					binding: 2,
					resource: { buffer: todo }
				}
			] : [{
				binding: 0,
				resource: { buffer: this.uniform }
			}, {
				binding: 1,
				resource: { buffer: gbuf }
			}]
		});
		this.groups = [
			group(this.pipes[0], true),
			group(this.pipes[1], true),
			group(this.pipes[2], false)
		];
	}
	/** The frame's buffers are made again: the groups are, with them (`bind`). */
	unbind() {
		this.groups = null;
	}
	/** The picture's size, `w` x `h`. */
	write(w, h) {
		this.device.queue.writeBuffer(this.uniform, 0, new Uint32Array([
			w,
			h,
			0,
			0
		]));
	}
	/** The filters over `w16` x `h8` workgroups: a moving picture's one pass (`fast`), else the two. */
	encode(fe, enc, fast, w16, h8) {
		const [p1, p2, pFast] = this.pipes;
		const [g1, g2, gFast] = this.groups;
		const steps = fast ? [[
			"ao-filter",
			pFast,
			gFast
		]] : [[
			"ao-filter-1",
			p1,
			g1
		], [
			"ao-filter-2",
			p2,
			g2
		]];
		for (const [label, pipe, group] of steps) {
			const cp = fe.begin(enc, label);
			cp.setPipeline(pipe);
			cp.setBindGroup(0, group);
			cp.dispatchWorkgroups(w16, h8, 1);
			fe.done(cp);
		}
	}
	destroy() {
		this.destroyed = true;
		this.uniform.destroy();
	}
};
// ../viewport/web/src/sim_scalar.wgsl?raw
var sim_scalar_default = "// WebGPU per-sample compute pass for scalar field overlays (runs right after shadePass\n// and before display/TAA composite so resting multi-sample supersampling and moving TAA\n// anti-alias scalar-shaded silhouettes identically to PBR materials with zero edge fringe).\n\nstruct ScalarUniform {\n  origin: vec4f, // xyz: volume origin_mm; w: min\n  step: vec4f,   // xyz: volume step_mm; w: max\n  dims: vec4u,   // xyz: volume dims [nx, ny, nz]; w: flags\n  info: vec4u,   // x: colormap (0..3); y: sum_at (roomPixels); z: mask_words; w: part_values_len\n  blend: vec4f,  // x: opacity; y: center; z: unused; w: unused\n}\n\nstruct Cam {\n  eye: vec4f,\n  right: vec4f,\n  up: vec4f,\n  fwd: vec4f,\n  scale: f32,\n  aspect: f32,\n  width: u32,\n  height: u32,\n}\n\nstruct Lit {\n  sun: vec4f,\n  sky_e: vec4f,\n  centre: vec4f,\n  exposure: f32,\n  eps: f32,\n  flags: u32,\n  row: u32,\n  solid: u32,\n  clear: u32,\n  sample: u32,\n  spare: u32,\n  slice: vec4f,\n}\n\n@group(0) @binding(0) var<uniform> ov: ScalarUniform;\n@group(0) @binding(1) var<uniform> cam: Cam;\n@group(0) @binding(2) var<uniform> lit: Lit;\n@group(0) @binding(3) var<storage, read> seen: array<u32>;\n@group(0) @binding(4) var<storage, read> volume: array<u32>;\n@group(0) @binding(5) var<storage, read> part_values: array<u32>;\n@group(0) @binding(6) var<storage, read> masks: array<u32>;\n@group(0) @binding(7) var<storage, read_write> image: array<u32>;\n@group(0) @binding(8) var<storage, read_write> prev_sum: array<vec4f>;\n@group(0) @binding(9) var<storage, read> veil: array<u32>;\n\nconst PI: f32 = 3.14159265;\nconst WARM: vec3f = vec3f(1.0, 0.95, 0.86);\nconst UNFINISHED: u32 = 4u;\nconst VEIL_EXIT: i32 = 1 << 29;\nconst LAMP_MASK: u32 = 255u;\nconst AO_SHIFT: u32 = 8u;\nconst SHADOW: u32 = 2u;\nconst FLAG_SCALAR: u32 = 1u;\nconst FLAG_VOLUME: u32 = 2u;\nconst FLAG_PART_VALS: u32 = 4u;\nconst FLAG_SCALAR_FILTER: u32 = 8u;\nconst FLAG_FLUID: u32 = 16u;\nconst NO_MASK: u32 = 0xffffffffu;\n\nfn is_finite_bits(bits: u32) -> bool {\n  return (bits & 0x7f800000u) != 0x7f800000u;\n}\n\nfn mask_has(base: u32, inst: u32) -> bool {\n  if base == NO_MASK {\n    return true;\n  }\n  let word = inst >> 5u;\n  if word >= ov.info.z {\n    return false;\n  }\n  let idx = base + word;\n  return idx < arrayLength(&masks) && (masks[idx] & (1u << (inst & 31u))) != 0u;\n}\n\nfn srgb_to_linear(c: vec3f) -> vec3f {\n  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));\n}\n\nfn film(c: vec3f) -> vec3f {\n  return clamp(c * (2.51 * c + 0.03) / (c * (2.43 * c + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));\n}\n\nfn curve(lin: vec3f) -> vec3f {\n  let c = max(lin, vec3f(0.0));\n  var x = film(c);\n  let peak = max(c.x, max(c.y, c.z));\n  x = mix(x, c * (film(vec3f(peak)).x / max(peak, 1e-6)), 0.5);\n  return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, 12.92 * x, x <= vec3f(0.0031308));\n}\n\nfn pow5(x: f32) -> f32 {\n  let x2 = x * x;\n  return x2 * x2 * x;\n}\n\nfn sample_viridis(t: f32) -> vec3f {\n  let stops = array<vec3f, 11>(\n    vec3f(0.2670, 0.0049, 0.3294),\n    vec3f(0.2826, 0.1409, 0.4575),\n    vec3f(0.2539, 0.2653, 0.5299),\n    vec3f(0.2068, 0.3718, 0.5531),\n    vec3f(0.1636, 0.4711, 0.5581),\n    vec3f(0.1276, 0.5669, 0.5506),\n    vec3f(0.1347, 0.6586, 0.5176),\n    vec3f(0.2669, 0.7488, 0.4406),\n    vec3f(0.4775, 0.8214, 0.3182),\n    vec3f(0.7414, 0.8734, 0.1496),\n    vec3f(0.9932, 0.9062, 0.1439),\n  );\n  let s = clamp(t, 0.0, 1.0) * 10.0;\n  let i = min(u32(floor(s)), 9u);\n  return mix(stops[i], stops[i + 1u], s - f32(i));\n}\n\nfn sample_inferno(t: f32) -> vec3f {\n  let stops = array<vec3f, 11>(\n    vec3f(0.0015, 0.0005, 0.0139),\n    vec3f(0.0874, 0.0446, 0.2248),\n    vec3f(0.2582, 0.0386, 0.4064),\n    vec3f(0.4163, 0.0902, 0.4329),\n    vec3f(0.5783, 0.1480, 0.4044),\n    vec3f(0.7357, 0.2159, 0.3302),\n    vec3f(0.8650, 0.3168, 0.2261),\n    vec3f(0.9545, 0.4687, 0.1190),\n    vec3f(0.9876, 0.6453, 0.0399),\n    vec3f(0.9644, 0.8439, 0.2734),\n    vec3f(0.9884, 0.9984, 0.6449),\n  );\n  let s = clamp(t, 0.0, 1.0) * 10.0;\n  let i = min(u32(floor(s)), 9u);\n  return mix(stops[i], stops[i + 1u], s - f32(i));\n}\n\nfn sample_coolwarm(t: f32) -> vec3f {\n  let stops = array<vec3f, 9>(\n    vec3f(0.2298, 0.2987, 0.7537),\n    vec3f(0.3827, 0.5060, 0.9163),\n    vec3f(0.5529, 0.6902, 0.9961),\n    vec3f(0.7222, 0.8141, 0.9765),\n    vec3f(0.8654, 0.8654, 0.8654),\n    vec3f(0.9592, 0.7686, 0.6784),\n    vec3f(0.9570, 0.5961, 0.4784),\n    vec3f(0.8706, 0.3765, 0.3020),\n    vec3f(0.7057, 0.0156, 0.1502),\n  );\n  let s = clamp(t, 0.0, 1.0) * 8.0;\n  let i = min(u32(floor(s)), 7u);\n  return mix(stops[i], stops[i + 1u], s - f32(i));\n}\n\nfn sample_turbo(t: f32) -> vec3f {\n  let x = clamp(t, 0.0, 1.0);\n  let x2 = x * x;\n  let x3 = x2 * x;\n  let x4 = x2 * x2;\n  let x5 = x4 * x;\n  let r = 0.13572138 + 4.6153926 * x - 42.66032258 * x2 + 132.13108234 * x3 - 152.94239396 * x4 + 59.28637943 * x5;\n  let g = 0.09140261 + 2.19418839 * x + 4.84296658 * x2 - 14.18503333 * x3 + 4.27729857 * x4 + 2.82956604 * x5;\n  let b = 0.10667330 + 12.64194608 * x - 60.58204836 * x2 + 110.36276771 * x3 - 89.90310912 * x4 + 27.34824973 * x5;\n  return clamp(vec3f(r, g, b), vec3f(0.0), vec3f(1.0));\n}\n\nfn colormap_srgb(kind: u32, t: f32) -> vec3f {\n  switch kind {\n    case 1u: { return sample_inferno(t); }\n    case 2u: { return sample_coolwarm(t); }\n    case 3u: { return sample_turbo(t); }\n    default: { return sample_viridis(t); }\n  }\n}\n\nfn normalize_val(v: f32) -> f32 {\n  let lo = ov.origin.w;\n  let hi = ov.step.w;\n  if !(hi > lo) {\n    return 0.5;\n  }\n  if ov.info.x == 2u {\n    let mid = ov.blend.y;\n    if mid > lo && mid < hi {\n      if v <= mid {\n        return clamp(0.5 * (v - lo) / (mid - lo), 0.0, 0.5);\n      }\n      return clamp(0.5 + 0.5 * (v - mid) / (hi - mid), 0.5, 1.0);\n    }\n  }\n  return clamp((v - lo) / (hi - lo), 0.0, 1.0);\n}\n\nfn sample_volume(world_p: vec3f, strict_bounds: bool) -> vec3f {\n  let dims = ov.dims.xyz;\n  if dims.x == 0u || dims.y == 0u || dims.z == 0u {\n    return vec3f(0.0, 0.0, 0.0);\n  }\n  let rel = (world_p - ov.origin.xyz) / ov.step.xyz;\n  let df = vec3f(dims);\n  let pad = select(1.25, 0.0, strict_bounds);\n  if any(rel < vec3f(-pad)) || any(rel > df + vec3f(pad)) {\n    return vec3f(0.0, 0.0, 0.0);\n  }\n  let u = clamp(rel - vec3f(0.5), vec3f(0.0), max(df - vec3f(1.0), vec3f(0.0)));\n  let i0 = vec3u(floor(u));\n  let i1 = min(i0 + vec3u(1u), dims - vec3u(1u));\n  let f = select(u - vec3f(i0), vec3f(0.0), dims <= vec3u(1u));\n\n  let nx = dims.x;\n  let nxy = dims.x * dims.y;\n  var sum_v = 0.0;\n  var sum_w = 0.0;\n  for (var dz = 0u; dz < 2u; dz++) {\n    let wz = select(1.0 - f.z, f.z, dz == 1u);\n    let iz = select(i0.z, i1.z, dz == 1u);\n    for (var dy = 0u; dy < 2u; dy++) {\n      let wy = select(1.0 - f.y, f.y, dy == 1u);\n      let iy = select(i0.y, i1.y, dy == 1u);\n      for (var dx = 0u; dx < 2u; dx++) {\n        let wx = select(1.0 - f.x, f.x, dx == 1u);\n        let ix = select(i0.x, i1.x, dx == 1u);\n        let idx = ix + nx * iy + nxy * iz;\n        if idx < arrayLength(&volume) {\n          let bits = volume[idx];\n          if is_finite_bits(bits) {\n            let w = wx * wy * wz;\n            sum_v += bitcast<f32>(bits) * w;\n            sum_w += w;\n          }\n        }\n      }\n    }\n  }\n  if sum_w <= 1e-6 {\n    return vec3f(0.0, 0.0, 0.0);\n  }\n  return vec3f(sum_v / sum_w, 1.0, sum_w);\n}\n\nfn filter_lighting(p: vec2i, inst: i32, t_hit: f32, n: vec3f) -> vec2f {\n  let max_xy = vec2i(max(i32(cam.width) - 1, 0), max(i32(cam.height) - 1, 0));\n  var sum_lit = 0.0;\n  var sum_occ = 0.0;\n  var sum_w = 0.0;\n  let t_tol = max(0.35, t_hit * 0.03);\n  for (var dy = -2; dy <= 2; dy++) {\n    for (var dx = -2; dx <= 2; dx++) {\n      let q = clamp(p + vec2i(dx, dy), vec2i(0), max_xy);\n      let j = u32(q.y) * cam.width + u32(q.x);\n      let fl = seen[8u * j + 6u];\n      let ji = bitcast<i32>(seen[8u * j + 4u]);\n      if (fl & UNFINISHED) != 0u || ji != inst {\n        continue;\n      }\n      let jt = bitcast<f32>(seen[8u * j]);\n      if abs(jt - t_hit) > t_tol {\n        continue;\n      }\n      let jn = vec3f(bitcast<f32>(seen[8u * j + 1u]), bitcast<f32>(seen[8u * j + 2u]), bitcast<f32>(seen[8u * j + 3u]));\n      let jnl = length(jn);\n      if jnl > 1e-6 && abs(dot(n, jn / jnl)) < 0.88 {\n        continue;\n      }\n      let w = exp(-0.22 * f32(dx * dx + dy * dy));\n      let sw = seen[8u * j + 7u];\n      let direct = sw & LAMP_MASK;\n      // (As shade.wgsl: with no shadows drawn no lamp pass ran, and its byte's 0 is no answer.)\n      let j_lit = select(1.0, 0.0, (lit.flags & SHADOW) != 0u && (direct == 0u || direct == 3u));\n      let j_occ = f32((sw >> AO_SHIFT) & 255u) / 255.0;\n      sum_lit += j_lit * w;\n      sum_occ += j_occ * w;\n      sum_w += w;\n    }\n  }\n  let lit_f = select(1.0, sum_lit / sum_w, sum_w > 1e-5);\n  let occ_f = select(0.0, sum_occ / sum_w, sum_w > 1e-5);\n  return vec2f(lit_f, occ_f);\n}\n\nfn shade_studio_scalar(base_srgb: vec3f, n: vec3f, v: vec3f, lit_f: f32, occ_f: f32) -> vec3f {\n  let raw_lin = srgb_to_linear(base_srgb);\n  let base = max(raw_lin, vec3f(0.020, 0.020, 0.028));\n  let l = lit.sun.xyz;\n  let nl = max(dot(n, l), 0.0);\n  let nv = max(dot(n, v), 1e-4);\n\n  let rough = 0.58;\n  let a = rough * rough;\n  let a2 = a * a;\n  let f0 = vec3f(0.04);\n\n  var lamp = vec3f(0.0);\n  if lit_f > 1e-4 && nl > 0.0 {\n    let vl = v + l;\n    let hh = dot(vl, vl);\n    if hh > 1e-12 {\n      let h = vl * inverseSqrt(hh);\n      let nh = max(dot(n, h), 0.0);\n      let vh = max(dot(v, h), 0.0);\n      let q = nh * nh * (a2 - 1.0) + 1.0;\n      let D = a2 / (PI * q * q);\n      let nl_s = max(nl, 1e-4);\n      let Gs = 0.5 / (nl_s * sqrt(a2 + (1.0 - a2) * nv * nv) + nv * sqrt(a2 + (1.0 - a2) * nl_s * nl_s));\n      let F = f0 + (vec3f(1.0) - f0) * pow5(1.0 - vh);\n      let matte = base * (1.0 / PI) * (vec3f(1.0) - F);\n      lamp = (matte + F * (D * Gs) * 0.22) * (nl * lit_f);\n    }\n  }\n\n  let k = 0.5 + 0.5 * n.z;\n  let floor_bounce = max(lit.sky_e.xyz * 0.52, vec3f(0.46) * PI);\n  let e = floor_bounce * (1.0 - k) + lit.sky_e.xyz * k;\n  var diffuse = base * e * (1.0 / PI);\n\n  let shadow_dim = mix(0.84, 1.0, lit_f);\n  diffuse *= shadow_dim * (1.0 - occ_f * 0.34);\n  diffuse = max(diffuse, base * 0.18);\n\n  let linear_out = lamp * WARM * lit.sun.w + diffuse;\n  return curve(linear_out * lit.exposure);\n}\n\nfn pack_dithered(shown: vec3f, px: vec2u) -> u32 {\n  let grain = fract(52.9829189 * fract(0.06711056 * f32(px.x) + 0.00583715 * f32(px.y)));\n  let o = vec3u(clamp(255.0 * shown + grain, vec3f(0.0), vec3f(255.0)));\n  return o.x | (o.y << 8u) | (o.z << 16u) | 0xff000000u;\n}\n\n@compute @workgroup_size(8, 8)\nfn cs(@builtin(global_invocation_id) id: vec3u) {\n  if id.x >= cam.width || id.y >= cam.height {\n    return;\n  }\n  let i = id.y * cam.width + id.x;\n  let flags = seen[8u * i + 6u];\n  if (flags & UNFINISHED) != 0u {\n    if lit.sample == 1u {\n      prev_sum[i] = vec4f(0.0);\n    }\n    return;\n  }\n\n  var sum_after = vec4f(0.0);\n  var acc_prev = vec4f(0.0);\n  var base_rgb = vec3f(0.0);\n  if lit.sample == 0u {\n    let c = image[i];\n    base_rgb = vec3f(f32(c & 255u), f32((c >> 8u) & 255u), f32((c >> 16u) & 255u)) / 255.0;\n  } else {\n    let b = ov.info.y + 4u * i;\n    sum_after = vec4f(\n      bitcast<f32>(image[b]),\n      bitcast<f32>(image[b + 1u]),\n      bitcast<f32>(image[b + 2u]),\n      bitcast<f32>(image[b + 3u]),\n    );\n    if lit.sample == 1u {\n      base_rgb = sum_after.rgb;\n    } else {\n      acc_prev = prev_sum[i];\n      base_rgb = max(sum_after.rgb - acc_prev.rgb, vec3f(0.0));\n    }\n  }\n\n  let inst = bitcast<i32>(seen[8u * i + 4u]);\n  var sample_rgb = base_rgb;\n  var did_scalar = false;\n  let ov_flags = ov.dims.w;\n  if (ov_flags & FLAG_SCALAR) != 0u {\n    let is_fluid = (ov_flags & FLAG_FLUID) != 0u;\n    let fx = (2.0 * (f32(id.x) + 0.5) / f32(cam.width) - 1.0) * cam.aspect * cam.scale;\n    let fy = (1.0 - 2.0 * (f32(id.y) + 0.5) / f32(cam.height)) * cam.scale;\n    let lateral = cam.right.xyz * fx + cam.up.xyz * fy;\n    let forward = normalize(cross(cam.up.xyz, cam.right.xyz));\n    let d = select(normalize(cam.fwd.xyz + lateral), forward, cam.eye.w > 0.0);\n    let origin = (lateral + cam.fwd.xyz - forward) * cam.eye.w;\n    let has_slice = any(lit.slice.xyz != vec3f(0.0));\n\n    // Open fluid section cut-plane (internal pipe/manifold cavities or external wakes).\n    if has_slice && (ov_flags & FLAG_VOLUME) != 0u {\n      let h0 = lit.slice.w + dot(origin, lit.slice.xyz);\n      let dn = dot(d, lit.slice.xyz);\n      if h0 < 0.0 && dn > 1e-5 {\n        let t_slice = -h0 / dn;\n        let v_inst = select(-1, bitcast<i32>(veil[8u * i + 7u]), (flags & 1u) != 0u);\n        let v_valid = v_inst >= 0;\n        let v_exit = v_valid && (v_inst & VEIL_EXIT) != 0;\n        let v_t = select(1e30, bitcast<f32>(veil[8u * i + 3u]), v_valid);\n        let solid_backed = inst >= 0;\n        let backed = solid_backed || (v_valid && !v_exit);\n        let t_solid = select(select(1e30, v_t, v_valid), bitcast<f32>(seen[8u * i]), solid_backed);\n        var hit_on_cap = v_exit;\n        if solid_backed && abs(t_solid - t_slice) < max(0.12, t_slice * 4.0e-3) {\n          var gn = vec3f(\n            bitcast<f32>(seen[8u * i + 1u]),\n            bitcast<f32>(seen[8u * i + 2u]),\n            bitcast<f32>(seen[8u * i + 3u]),\n          );\n          let gnl = length(gn);\n          if gnl > 1e-6 {\n            gn = gn / gnl;\n            gn = select(gn, -gn, dot(gn, d) > 0.0);\n            hit_on_cap = hit_on_cap || dot(gn, -lit.slice.xyz) > 0.90;\n          }\n        }\n        if !hit_on_cap && t_slice > 0.0 && t_slice <= t_solid + 0.04 {\n          let slice_p = cam.eye.xyz + origin + d * t_slice;\n          let s_cut = sample_volume(slice_p, !backed);\n          if s_cut.y > 0.5 && (backed || s_cut.z >= 0.42) {\n            let tn = normalize_val(s_cut.x);\n            let cmap_srgb = colormap_srgb(ov.info.x, tn);\n            sample_rgb = mix(base_rgb, cmap_srgb, clamp(ov.blend.x, 0.0, 1.0));\n            did_scalar = true;\n          }\n        }\n      }\n    }\n\n    if !did_scalar && inst >= 0 {\n      if is_fluid && has_slice {\n        // Desaturate context solid housing cleanly so all color belongs exclusively to the fluid field.\n        let lum = dot(base_rgb, vec3f(0.2126, 0.7152, 0.0722));\n        let neutral = vec3f(lum * 0.94, lum * 0.98, lum * 1.03);\n        sample_rgb = mix(base_rgb, neutral, 0.80);\n        did_scalar = true;\n      } else {\n        let allowed = (ov_flags & FLAG_SCALAR_FILTER) == 0u || mask_has(0u, u32(inst));\n        if allowed {\n          let t_hit = bitcast<f32>(seen[8u * i]);\n          let rel_hit = origin + d * t_hit;\n          let world_p = cam.eye.xyz + rel_hit;\n          var n = vec3f(\n            bitcast<f32>(seen[8u * i + 1u]),\n            bitcast<f32>(seen[8u * i + 2u]),\n            bitcast<f32>(seen[8u * i + 3u]),\n          );\n          let nl_n = length(n);\n          n = select(vec3f(0.0, 0.0, 1.0), n / nl_n, nl_n > 1e-6);\n          n = select(n, -n, dot(n, d) > 0.0);\n          let on_cap = has_slice\n            && abs(dot(rel_hit, lit.slice.xyz) + lit.slice.w) < max(0.08, t_hit * 3.0e-3)\n            && dot(n, -lit.slice.xyz) > 0.96;\n\n          var val = 0.0;\n          var has_val = false;\n          if (ov_flags & FLAG_VOLUME) != 0u && !(is_fluid && on_cap) {\n            let s = sample_volume(world_p, false);\n            if s.y > 0.5 && (!on_cap || s.z >= 0.45) {\n              val = s.x;\n              has_val = true;\n            }\n          }\n          if !has_val && (ov_flags & FLAG_PART_VALS) != 0u && u32(inst) < ov.info.w && u32(inst) < arrayLength(&part_values) {\n            let bits = part_values[u32(inst)];\n            if is_finite_bits(bits) {\n              val = bitcast<f32>(bits);\n              has_val = true;\n            }\n          }\n          if has_val {\n            let tn = normalize_val(val);\n            let cmap_srgb = colormap_srgb(ov.info.x, tn);\n            let filt = filter_lighting(vec2i(id.xy), inst, t_hit, n);\n            let scalar_rgb = select(shade_studio_scalar(cmap_srgb, n, -d, filt.x, filt.y), cmap_srgb, on_cap);\n            sample_rgb = mix(base_rgb, scalar_rgb, clamp(ov.blend.x, 0.0, 1.0));\n            did_scalar = true;\n          }\n        }\n      }\n    }\n  }\n\n  if lit.sample == 0u {\n    if did_scalar {\n      image[i] = pack_dithered(sample_rgb, id.xy);\n    }\n    return;\n  }\n\n  let acc = select(sum_after, vec4f(acc_prev.rgb + sample_rgb, sum_after.w), did_scalar);\n  prev_sum[i] = acc;\n  if did_scalar {\n    let b = ov.info.y + 4u * i;\n    image[b] = bitcast<u32>(acc.x);\n    image[b + 1u] = bitcast<u32>(acc.y);\n    image[b + 2u] = bitcast<u32>(acc.z);\n    image[b + 3u] = bitcast<u32>(acc.w);\n    image[i] = pack_dithered(acc.rgb / max(acc.w, 1.0), id.xy);\n  }\n}\n";
// ../viewport/web/src/sim_overlay.wgsl?raw
var sim_overlay_default = "// WebGPU screen-space simulation witness reticle pass (drawn onto dispTex after\n// display composite and before blit; scalar fields run per-sample in sim_scalar.wgsl\n// so resting multi-sample AA and moving TAA preserve crisp, fringe-free silhouettes).\n\nstruct OverlayUniform {\n  win: vec4f,  // xy: dispW, dispH; z: unused; w: studio_dark (0 light, 1 dark)\n  seen: vec4f, // xy: src jitter (px); zw: unused\n  info: vec4u, // x: witness_count; yzw: unused\n}\n\nstruct Cam {\n  eye: vec4f,\n  right: vec4f,\n  up: vec4f,\n  fwd: vec4f,\n  scale: f32,\n  aspect: f32,\n  width: u32,\n  height: u32,\n}\n\nstruct WitnessGpu {\n  a: vec4f,\n  b: vec4f,\n  color: vec4f,\n  info: vec4u,\n}\n\n@group(0) @binding(0) var<uniform> ov: OverlayUniform;\n@group(0) @binding(1) var<uniform> cam: Cam;\n@group(0) @binding(2) var<storage, read> seen: array<u32>;\n@group(0) @binding(3) var<storage, read> witnesses: array<WitnessGpu>;\n\nconst PI: f32 = 3.14159265;\nconst UNFINISHED: u32 = 4u;\n\n@vertex\nfn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {\n  return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);\n}\n\nfn project_world(pt: vec3f) -> vec3f {\n  let rel = pt - cam.eye.xyz;\n  let z = select(dot(rel, cam.fwd.xyz), cam.eye.w, cam.eye.w > 0.0);\n  if z <= 1e-4 {\n    return vec3f(-1e6, -1e6, -1.0);\n  }\n  let ndc_x = dot(rel, cam.right.xyz) / (z * cam.aspect * cam.scale);\n  let ndc_y = dot(rel, cam.up.xyz) / (z * cam.scale);\n  let sx = (ndc_x * 0.5 + 0.5) * ov.win.x;\n  let sy = (0.5 - ndc_y * 0.5) * ov.win.y;\n  return vec3f(sx, sy, z);\n}\n\nfn is_occluded_at(proj: vec3f, world_pt: vec3f) -> bool {\n  let size = vec2f(f32(cam.width), f32(cam.height));\n  let q = clamp(\n    vec2i(floor(proj.xy * size / ov.win.xy - 0.5 - ov.seen.xy + 0.5)),\n    vec2i(0),\n    vec2i(max(i32(cam.width) - 1, 0), max(i32(cam.height) - 1, 0)),\n  );\n  let idx = u32(q.y) * cam.width + u32(q.x);\n  if (seen[8u * idx + 6u] & UNFINISHED) != 0u || bitcast<i32>(seen[8u * idx + 4u]) < 0 {\n    return false;\n  }\n  let g_t = bitcast<f32>(seen[8u * idx]);\n  let pt_dist = select(length(world_pt - cam.eye.xyz), dot(world_pt - cam.eye.xyz, cross(cam.up.xyz, cam.right.xyz)), cam.eye.w > 0.0);\n  return pt_dist > g_t * 1.018;\n}\n\nfn reticle_ring_sdf(severity: u32, delta: vec2f, d_px: f32, r_px: f32) -> f32 {\n  if severity == 0u {\n    return abs(d_px - r_px);\n  }\n  let ang = atan2(delta.y, delta.x);\n  if severity == 1u {\n    let sector = (2.0 * PI) / 8.0;\n    let c_ang = round(ang / sector) * sector;\n    let half_span = 0.27 * sector;\n    let clamped = clamp(ang, c_ang - half_span, c_ang + half_span);\n    let arc_pt = vec2f(cos(clamped), sin(clamped)) * r_px;\n    return length(delta - arc_pt);\n  }\n  let sector = (2.0 * PI) / 12.0;\n  let c_ang = round(ang / sector) * sector;\n  let dot_pt = vec2f(cos(c_ang), sin(c_ang)) * r_px;\n  return max(length(delta - dot_pt) - 0.55, 0.0);\n}\n\nfn blend_over(dst_rgb: vec3f, dst_a: f32, src_rgb: vec3f, src_a: f32) -> vec4f {\n  let out_a = src_a + dst_a * (1.0 - src_a);\n  if out_a <= 1e-6 {\n    return vec4f(0.0);\n  }\n  let out_rgb = (src_rgb * src_a + dst_rgb * dst_a * (1.0 - src_a)) / out_a;\n  return vec4f(out_rgb, out_a);\n}\n\n@fragment\nfn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {\n  var out_rgb = vec3f(0.0);\n  var out_a = 0.0;\n\n  let w_count = min(ov.info.x, arrayLength(&witnesses));\n  if w_count > 0u {\n    let default_outline = select(vec3f(0.07, 0.08, 0.10), vec3f(0.96, 0.97, 0.99), ov.win.w > 0.5);\n    for (var k = 0u; k < w_count; k++) {\n      let w = witnesses[k];\n      let c_mm = select(w.a.xyz, 0.5 * (w.a.xyz + w.b.xyz), w.b.w > 0.5);\n      let proj = project_world(c_mm);\n      if proj.z <= 0.0 {\n        continue;\n      }\n      let w_lum = dot(w.color.xyz, vec3f(0.2126, 0.7152, 0.0722));\n      let outline_rgb = select(default_outline, vec3f(0.06, 0.07, 0.10), w_lum > 0.60);\n      let px_mm = max(2.0 * proj.z * cam.scale / max(ov.win.y, 1.0), 1e-4);\n      let r_min = select(18.0, 10.5, w.info.x == 2u);\n      let r_max = select(34.0, 16.5, w.info.x == 2u);\n      let r_px = clamp(w.a.w / px_mm, r_min, r_max);\n      let delta = pos.xy - proj.xy;\n      let d_px = length(delta);\n      if d_px > r_px + 6.0 {\n        continue;\n      }\n      let occluded = is_occluded_at(proj, c_mm);\n      let vis = select(0.98, 0.78, occluded);\n\n      let sdf_px = reticle_ring_sdf(w.info.x, delta, d_px, r_px);\n      if sdf_px < 3.8 {\n        let halo_a = (1.0 - smoothstep(2.25, 3.35, sdf_px)) * 0.98 * vis;\n        if halo_a > 0.005 {\n          let b = blend_over(out_rgb, out_a, outline_rgb, halo_a);\n          out_rgb = b.xyz; out_a = b.w;\n        }\n        let core_a = (1.0 - smoothstep(0.95, 1.65, sdf_px)) * vis;\n        if core_a > 0.005 {\n          let b = blend_over(out_rgb, out_a, w.color.xyz, core_a);\n          out_rgb = b.xyz; out_a = b.w;\n        }\n      }\n\n      if d_px < 4.8 {\n        let dot_halo = (1.0 - smoothstep(2.7, 3.9, d_px)) * 0.98 * vis;\n        if dot_halo > 0.005 {\n          let b = blend_over(out_rgb, out_a, outline_rgb, dot_halo);\n          out_rgb = b.xyz; out_a = b.w;\n        }\n        let dot_core = (1.0 - smoothstep(1.4, 2.2, d_px)) * vis;\n        if dot_core > 0.005 {\n          let b = blend_over(out_rgb, out_a, w.color.xyz, dot_core);\n          out_rgb = b.xyz; out_a = b.w;\n        }\n      }\n    }\n  }\n\n  if out_a <= 1e-4 {\n    discard;\n  }\n\n  return vec4f(out_rgb, out_a);\n}\n";
// ../viewport/web/src/polylines.wgsl?raw
var polylines_default = "// WebGPU 4x MSAA depth-tested 3D polyline / streamline / witness-caliper capsule shader.\n// Mirrors viewport/src/viewer/polylines.wgsl, outputting premultiplied sRGB for 4x MSAA resolve.\n\nstruct PolyView {\n  win: vec4f,    // xy: dispW, dispH; z: unused; w: near plane (mm)\n  right: vec4f,  // xyz: camera right; w: aspect * scale\n  up: vec4f,     // xyz: camera up; w: scale\n  fwd: vec4f,    // xyz: camera fwd; w: time_s\n  seen: vec4f,   // xy: src jitter (px); zw: srcW, srcH\n}\n\nstruct Lit {\n  sun: vec4f,\n  sky_e: vec4f,\n  centre: vec4f,\n  exposure: f32,\n  eps: f32,\n  flags: u32,\n  row: u32,\n  solid: u32,\n  clear: u32,\n  sample: u32,\n  spare: u32,\n  slice: vec4f,\n}\n\n@group(0) @binding(0) var<uniform> view: PolyView;\n@group(0) @binding(1) var<storage, read> gbuf: array<u32>;\n@group(0) @binding(2) var<uniform> lit: Lit;\n@group(0) @binding(3) var<storage, read> veil: array<u32>;\n\nconst UNFINISHED: u32 = 4u;\nconst VEIL_EXIT: i32 = 1 << 29;\nconst SLACK: f32 = 1.002;\nconst FAINT: f32 = 0.44;\n\nstruct Out {\n  @builtin(position) pos: vec4f,\n  @location(0) rel: vec3f,\n  @location(1) n: vec3f,\n  @location(2) color: vec3f,\n  @location(3) uv: vec4f,\n}\n\n@vertex\nfn vs(\n  @location(0) m: vec4f,\n  @location(1) p0: vec4f,\n  @location(2) p1: vec4f,\n  @location(3) c0: vec4f,\n  @location(4) c1: vec4f,\n) -> Out {\n  let seg = p1.xyz - p0.xyz;\n  let seg_len = length(seg);\n  let dir = select(vec3f(0.0, 0.0, 1.0), seg / seg_len, seg_len > 1e-6);\n  let ref_ax = select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(dir.z) > 0.9);\n  let side = normalize(cross(dir, ref_ax));\n  let across = cross(dir, side);\n  let rad = max(p0.w, 1e-3);\n  let t_end = clamp(m.z, 0.0, 1.0);\n  let overlap = min(rad * 0.22, seg_len * 0.18);\n  let center = mix(p0.xyz, p1.xyz, t_end) + dir * ((t_end * 2.0 - 1.0) * overlap);\n  let v = center + (side * m.x + across * m.y) * rad;\n\n  var o: Out;\n  o.pos = vec4f(dot(v, view.right.xyz) / view.right.w, dot(v, view.up.xyz) / view.up.w, view.win.w, dot(v, view.fwd.xyz));\n  if view.win.z > 0.0 {\n    // Reversed depth with a constant homogeneous divisor.\n    o.pos = vec4f(o.pos.xy, view.win.z * view.win.z / (max(0.0, o.pos.w) + view.win.z), view.win.z);\n  }\n  o.rel = v;\n  o.n = normalize(side * m.x + across * m.y);\n  o.color = mix(c0.xyz, c1.xyz, t_end);\n  o.uv = vec4f(mix(p1.w, c0.w, t_end), c1.w, t_end, rad);\n  return o;\n}\n\n@fragment\nfn fs(o: Out) -> @location(0) vec4f {\n  let n_raw = normalize(o.n);\n  let has_slice = any(lit.slice.xyz != vec3f(0.0));\n  if has_slice {\n    let center_rel = o.rel - n_raw * o.uv.w;\n    let h_center = dot(center_rel, lit.slice.xyz) + lit.slice.w;\n    let front_tol = max(o.uv.w * 2.5, 0.28);\n    let back_slab = max(o.uv.w * 11.0, 1.15);\n    if h_center < -front_tol || h_center > back_slab {\n      discard;\n    }\n  }\n\n  let src_size = view.seen.zw;\n  let near = vec2i(floor(o.pos.xy * src_size / view.win.xy - 0.5 - view.seen.xy + 0.5));\n  let max_p = vec2i(max(i32(src_size.x) - 1, 0), max(i32(src_size.y) - 1, 0));\n  let p = clamp(near, vec2i(0), max_p);\n  let i = u32(p.y) * u32(src_size.x) + u32(p.x);\n\n  let g_flags = gbuf[8u * i + 6u];\n  let g_finished = (g_flags & UNFINISHED) == 0u;\n  let g_valid = g_finished && bitcast<i32>(gbuf[8u * i + 4u]) >= 0;\n  let g_t = select(1e30, bitcast<f32>(gbuf[8u * i]), g_valid);\n  let v_inst = select(-1, bitcast<i32>(veil[8u * i + 7u]), g_finished && (g_flags & 1u) != 0u);\n  let v_valid = v_inst >= 0;\n  let v_exit = v_valid && (v_inst & VEIL_EXIT) != 0;\n  let v_t = select(1e30, bitcast<f32>(veil[8u * i + 3u]), v_valid);\n  var behind = false;\n  if g_valid {\n    behind = select(length(o.rel), dot(o.rel, view.fwd.xyz), view.win.z > 0.0) > g_t * SLACK;\n  }\n  if has_slice {\n    if v_exit {\n      discard;\n    }\n    if g_valid {\n      if behind {\n        discard;\n      }\n      let d_ray = select(normalize(o.rel), view.fwd.xyz, view.win.z > 0.0);\n      let dn_s = dot(d_ray, lit.slice.xyz);\n      if lit.slice.w < 0.0 && dn_s > 1e-5 {\n        let t_slice_ray = -lit.slice.w / dn_s;\n        if g_t <= t_slice_ray + max(0.08, t_slice_ray * 3.0e-3) {\n          var gn = vec3f(\n            bitcast<f32>(gbuf[8u * i + 1u]),\n            bitcast<f32>(gbuf[8u * i + 2u]),\n            bitcast<f32>(gbuf[8u * i + 3u]),\n          );\n          let gnl = length(gn);\n          if gnl > 1e-6 {\n            gn = gn / gnl;\n            gn = select(gn, -gn, dot(gn, d_ray) > 0.0);\n            if dot(gn, -lit.slice.xyz) > 0.85 {\n              discard;\n            }\n          }\n        }\n      }\n    } else if !v_valid || select(length(o.rel), dot(o.rel, view.fwd.xyz), view.win.z > 0.0) > v_t * SLACK {\n      discard;\n    }\n  }\n\n  let d = select(normalize(o.rel), view.fwd.xyz, view.win.z > 0.0);\n  let n = select(n_raw, -n_raw, dot(n_raw, d) > 0.0);\n  let l = normalize(-d + 0.35 * view.up.xyz - 0.25 * view.right.xyz);\n  let diffuse = max(dot(n, l), 0.0);\n  let shine = pow(max(dot(n, normalize(l - d)), 0.0), 48.0);\n  let sky = 0.5 + 0.5 * n.z;\n  let ndotv = max(dot(n, -d), 0.0);\n  let rim = mix(0.46, 1.0, pow(ndotv, 0.38));\n  var base = o.color;\n\n  let flags = u32(round(o.uv.y));\n  if (flags & 2u) != 0u {\n    let pitch = max(o.uv.w * 36.0, 4.4);\n    let base_lum = dot(base, vec3f(0.2126, 0.7152, 0.0722));\n    let lift_scale = mix(0.22, 0.45, smoothstep(0.08, 0.45, base_lum));\n    let phase = fract(o.uv.x / pitch - view.fwd.w * 1.25);\n    let tail = smoothstep(0.45, 0.90, phase) * (1.0 - smoothstep(0.90, 0.955, phase));\n    base = min(base * (1.0 + lift_scale * tail), vec3f(1.0));\n  }\n\n  let col = min(base * (0.30 + 0.60 * diffuse + 0.10 * sky) * rim + vec3f(0.18 * shine), vec3f(1.0));\n  let alpha = select(1.0, FAINT, behind);\n  return vec4f(col * alpha, alpha);\n}\n";
// ../viewport/web/src/overlay.ts
function colormapId(c) {
	switch (c) {
		case "inferno": return 1;
		case "coolwarm": return 2;
		case "turbo": return 3;
		default: return 0;
	}
}
function severityId(s) {
	switch (s) {
		case "warning": return 1;
		case "info": return 2;
		default: return 0;
	}
}
function severitySrgb(s) {
	switch (s) {
		case "warning": return [
			.769,
			.482,
			.078
		];
		case "info": return [
			.149,
			.651,
			.784
		];
		default: return [
			.788,
			.165,
			.165
		];
	}
}
function effectiveCenter(s) {
	if (typeof s.center === "number" && Number.isFinite(s.center) && s.center > s.min && s.center < s.max) return s.center;
	if (s.colormap === "coolwarm" && s.min < 0 && s.max > 0) return 0;
	return .5 * (s.min + s.max);
}
function normalizeScalar(v, min, max, colormap, center) {
	if (!Number.isFinite(v) || !Number.isFinite(min) || !Number.isFinite(max) || !(max > min)) return .5;
	if (colormap === "coolwarm" && Number.isFinite(center) && center > min && center < max) {
		if (v <= center) return Math.min(.5, Math.max(0, .5 * (v - min) / (center - min)));
		return Math.min(1, Math.max(.5, .5 + .5 * (v - center) / (max - center)));
	}
	return Math.min(1, Math.max(0, (v - min) / (max - min)));
}
var VIRIDIS = [
	[
		.267,
		.0049,
		.3294
	],
	[
		.2826,
		.1409,
		.4575
	],
	[
		.2539,
		.2653,
		.5299
	],
	[
		.2068,
		.3718,
		.5531
	],
	[
		.1636,
		.4711,
		.5581
	],
	[
		.1276,
		.5669,
		.5506
	],
	[
		.1347,
		.6586,
		.5176
	],
	[
		.2669,
		.7488,
		.4406
	],
	[
		.4775,
		.8214,
		.3182
	],
	[
		.7414,
		.8734,
		.1496
	],
	[
		.9932,
		.9062,
		.1439
	]
];
var INFERNO = [
	[
		.0015,
		5e-4,
		.0139
	],
	[
		.0874,
		.0446,
		.2248
	],
	[
		.2582,
		.0386,
		.4064
	],
	[
		.4163,
		.0902,
		.4329
	],
	[
		.5783,
		.148,
		.4044
	],
	[
		.7357,
		.2159,
		.3302
	],
	[
		.865,
		.3168,
		.2261
	],
	[
		.9545,
		.4687,
		.119
	],
	[
		.9876,
		.6453,
		.0399
	],
	[
		.9644,
		.8439,
		.2734
	],
	[
		.9884,
		.9984,
		.6449
	]
];
var COOLWARM = [
	[
		.2298,
		.2987,
		.7537
	],
	[
		.3827,
		.506,
		.9163
	],
	[
		.5529,
		.6902,
		.9961
	],
	[
		.7222,
		.8141,
		.9765
	],
	[
		.8654,
		.8654,
		.8654
	],
	[
		.9592,
		.7686,
		.6784
	],
	[
		.957,
		.5961,
		.4784
	],
	[
		.8706,
		.3765,
		.302
	],
	[
		.7057,
		.0156,
		.1502
	]
];
function sampleRamp(stops, t) {
	const n = stops.length - 1;
	const s = Math.min(1, Math.max(0, t)) * n;
	const i = Math.min(Math.floor(s), n - 1);
	const f = s - i;
	const a = stops[i];
	const b = stops[i + 1];
	return [
		a[0] + (b[0] - a[0]) * f,
		a[1] + (b[1] - a[1]) * f,
		a[2] + (b[2] - a[2]) * f
	];
}
function colormapSrgb(colormap, t) {
	const x = Math.min(1, Math.max(0, t));
	if (colormap === "inferno") return sampleRamp(INFERNO, x);
	if (colormap === "coolwarm") return sampleRamp(COOLWARM, x);
	if (colormap === "turbo") {
		const x2 = x * x, x3 = x2 * x, x4 = x2 * x2, x5 = x4 * x;
		const r = .13572138 + 4.6153926 * x - 42.66032258 * x2 + 132.13108234 * x3 - 152.94239396 * x4 + 59.28637943 * x5;
		const g = .09140261 + 2.19418839 * x + 4.84296658 * x2 - 14.18503333 * x3 + 4.27729857 * x4 + 2.82956604 * x5;
		const b = .1066733 + 12.64194608 * x - 60.58204836 * x2 + 110.36276771 * x3 - 89.90310912 * x4 + 27.34824973 * x5;
		return [
			Math.min(1, Math.max(0, r)),
			Math.min(1, Math.max(0, g)),
			Math.min(1, Math.max(0, b))
		];
	}
	return sampleRamp(VIRIDIS, x);
}
function niceStep(raw) {
	const mag = 10 ** Math.floor(Math.log10(Math.abs(raw)));
	const frac = raw / mag;
	return (frac <= 1.5 ? 1 : frac <= 3 ? 2 : frac <= 7 ? 5 : 10) * mag;
}
function decimalsForStep(step) {
	if (!Number.isFinite(step) || step <= 0 || step >= 1) return 0;
	return Math.min(4, Math.ceil(-Math.log10(step)));
}
function formatTick(value, decimals) {
	const s = (Math.abs(value) < .5 * 10 ** -decimals ? 0 : value).toFixed(decimals);
	return s.startsWith("-") ? `\u2212${s.slice(1)}` : s;
}
function niceTicks(min, max, colormap, center, targetCount = 5) {
	if (!Number.isFinite(min) || !Number.isFinite(max)) return [{
		t: .5,
		label: "—"
	}];
	const span = max - min;
	if (!(span > 1e-12)) return [{
		t: .5,
		label: formatTick(min, decimalsForStep(Math.max(Math.abs(min), 1) * .1))
	}];
	const step = niceStep(span / Math.max(1, targetCount - 1));
	let dec = decimalsForStep(step);
	if (dec === 0 && span < 10) dec = 1;
	const first = Math.ceil(min / step);
	const last = Math.floor(max / step);
	const edgeTol = .16 * span;
	const vals = [min];
	if (last >= first && last - first <= 12) for (let k = first; k <= last; k++) {
		const v = k * step;
		if (v > min + edgeTol && v < max - edgeTol) vals.push(v);
	}
	vals.push(max);
	if (colormap === "coolwarm" && Number.isFinite(center) && center > min + edgeTol && center < max - edgeTol) {
		if (vals.every((v) => Math.abs(v - center) > .12 * span)) {
			vals.push(center);
			vals.sort((a, b) => a - b);
		}
	}
	const out = [];
	for (const v of vals) {
		const t = normalizeScalar(v, min, max, colormap, center);
		const isEndpoint = Math.abs(v - min) <= 1e-12 * Math.max(span, 1) || Math.abs(v - max) <= 1e-12 * Math.max(span, 1);
		let tickDec = dec;
		if (isEndpoint && tickDec < 4) {
			const scale = 10 ** tickDec;
			if (Math.abs(v - Math.round(v * scale) / scale) > .001 * span) tickDec += 1;
		}
		const label = formatTick(v, tickDec);
		const prev = out[out.length - 1];
		if (prev && (prev.label === label || Math.abs(t - prev.t) < .13)) continue;
		out.push({
			t,
			label
		});
	}
	return out;
}
/** Decode a portable `.inkv` binary container (or JSON fallback) into a `SimOverlay`. */
async function parseInkvAsync(buf) {
	const bytes = new Uint8Array(buf);
	if (bytes.length >= 4 && bytes[0] === 73 && bytes[1] === 78 && bytes[2] === 75 && bytes[3] === 86) {
		if (bytes.length < 16) throw new Error("INKV payload shorter than 16-byte header");
		const view = new DataView(buf);
		const version = view.getUint32(4, true);
		if (version !== 1) throw new Error(`Unsupported INKV version ${version}`);
		const jsonLen = view.getUint32(8, true);
		const binLen = view.getUint32(12, true);
		const binStart = 16 + Math.ceil(jsonLen / 16) * 16;
		if (binStart + binLen > bytes.length) throw new Error("Truncated INKV payload");
		const [jsonRaw, binRaw] = await Promise.all([gunzip(bytes.subarray(16, 16 + jsonLen)), gunzip(bytes.subarray(binStart, binStart + binLen))]);
		const header = JSON.parse(new TextDecoder().decode(jsonRaw));
		if (binRaw.byteLength % 4) throw new Error("Partial INKV float");
		const floats = new Float32Array(binRaw.buffer, binRaw.byteOffset, binRaw.byteLength / 4);
		const range = (at, count) => {
			if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(count) || count < 0 || at + count > floats.length) throw new Error("Invalid INKV float range");
			return floats.subarray(at, at + count);
		};
		const scalar = header.scalar ? {
			units: header.scalar.units ?? "",
			min: header.scalar.min,
			max: header.scalar.max,
			center: header.scalar.center ?? null,
			colormap: header.scalar.colormap ?? "viridis",
			opacity: header.scalar.opacity ?? 1,
			volume: header.scalar.volume ? {
				origin_mm: header.scalar.volume.origin_mm,
				step_mm: header.scalar.volume.step_mm,
				dims: header.scalar.volume.dims,
				values: range(header.scalar.volume.float_offset, header.scalar.volume.float_len).slice()
			} : null,
			part_values: header.scalar.part_values ?? {},
			part_filter: header.scalar.part_filter ?? [],
			fluid: Boolean(header.scalar.fluid)
		} : null;
		const polylines = (header.polylines ?? []).map((p) => {
			const pts = [];
			const pOff = Number(p.points_offset ?? 0);
			const pCount = Number(p.point_count ?? 0);
			const points = range(pOff, pCount * 3);
			for (let i = 0; i < points.length; i += 3) pts.push([
				points[i],
				points[i + 1],
				points[i + 2]
			]);
			const vOff = Number(p.values_offset ?? 0);
			const vCount = Number(p.value_count ?? 0);
			return {
				points_mm: pts,
				values: Array.from(range(vOff, vCount)),
				colormap: p.colormap ?? "viridis",
				min: Number(p.min ?? 0),
				max: Number(p.max ?? 1),
				color: p.color ?? [
					.106,
					.478,
					.62
				],
				radius_mm: Number(p.radius_mm ?? .4),
				directed: Boolean(p.directed),
				animated: Boolean(p.animated)
			};
		});
		return {
			id: header.id,
			title: header.title,
			visible: header.visible ?? true,
			scalar,
			vectors: header.vectors ?? [],
			polylines,
			witnesses: header.witnesses ?? []
		};
	}
	return JSON.parse(new TextDecoder().decode(bytes));
}
/** Generate a CSS linear-gradient string (top = max, bottom = min) for the minimal colorbar. */
function colormapCssGradient(colormap) {
	const stops = [];
	for (let i = 0; i <= 10; i++) {
		const [r, g, b] = colormapSrgb(colormap, 1 - i / 10);
		stops.push(`rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}) ${i * 10}%`);
	}
	return `linear-gradient(to bottom, ${stops.join(", ")})`;
}
// ../viewport/web/src/overlay_gpu.ts
var POLY_INST_BYTES = 64;
var POLY_SEGMENTS = 16;
var NO_MASK = 0xffffffff;
function pathMatches(path, query) {
	let end = query.length;
	while (end > 0 && query[end - 1] === "/") end--;
	const q = query.slice(0, end);
	if (!q) return true;
	if (!path.startsWith(q)) return false;
	return path.length === q.length || path[q.length] === "/";
}
function buildPolyMesh() {
	const out = /* @__PURE__ */ new Float32Array(384);
	let k = 0;
	for (let i = 0; i < POLY_SEGMENTS; i++) {
		const a0 = 2 * Math.PI * i / POLY_SEGMENTS;
		const a1 = 2 * Math.PI * (i + 1) / POLY_SEGMENTS;
		const [ax, ay] = [Math.cos(a0), Math.sin(a0)];
		const [bx, by] = [Math.cos(a1), Math.sin(a1)];
		const verts = [
			[
				ax,
				ay,
				0
			],
			[
				bx,
				by,
				0
			],
			[
				ax,
				ay,
				1
			],
			[
				bx,
				by,
				0
			],
			[
				bx,
				by,
				1
			],
			[
				ax,
				ay,
				1
			]
		];
		for (const [x, y, z] of verts) {
			out[k++] = x;
			out[k++] = y;
			out[k++] = z;
			out[k++] = 0;
		}
	}
	return out;
}
var SimOverlayGpu = class {
	device;
	scalarPipe = null;
	surfPipe = null;
	polyPipes = null;
	loading = false;
	destroyed = false;
	scalarLayout;
	surfLayout;
	polyLayout;
	polyCompLayout;
	scalarUniform;
	surfUniform;
	polyView;
	polyMesh;
	polyVerts = 96;
	volBuf;
	partValsBuf;
	masksBuf;
	witBuf;
	prevSumBuf = null;
	prevSumPixels = 0;
	polyInstBuf = null;
	polyInstCap = 0;
	polyDepthTex = null;
	polyMsaaTex = null;
	polyResolveTex = null;
	polyCompGroup = null;
	polyDepthSize = [0, 0];
	scalarGroup = null;
	surfGroup = null;
	polyGroup = null;
	boundGbuf = null;
	boundVeilBuf = null;
	boundImageBuf = null;
	overlays = [];
	focusedWitness = null;
	activeScalar = null;
	vectors = [];
	segments = [];
	partPaths = [];
	scalarFlags = 0;
	scalarOrigin = [
		0,
		0,
		0
	];
	scalarStep = [
		1,
		1,
		1
	];
	scalarDims = [
		0,
		0,
		0
	];
	maskWords = 1;
	partValsLen = 0;
	witnessCount = 0;
	dirtyGpu = false;
	constructor(device) {
		this.device = device;
		const roBuf = (binding, type, vis) => ({
			binding,
			visibility: vis,
			buffer: { type }
		});
		this.scalarLayout = device.createBindGroupLayout({
			label: "sim-scalar",
			entries: [
				roBuf(0, "uniform", GPUShaderStage.COMPUTE),
				roBuf(1, "uniform", GPUShaderStage.COMPUTE),
				roBuf(2, "uniform", GPUShaderStage.COMPUTE),
				roBuf(3, "read-only-storage", GPUShaderStage.COMPUTE),
				roBuf(4, "read-only-storage", GPUShaderStage.COMPUTE),
				roBuf(5, "read-only-storage", GPUShaderStage.COMPUTE),
				roBuf(6, "read-only-storage", GPUShaderStage.COMPUTE),
				roBuf(7, "storage", GPUShaderStage.COMPUTE),
				roBuf(8, "storage", GPUShaderStage.COMPUTE),
				roBuf(9, "read-only-storage", GPUShaderStage.COMPUTE)
			]
		});
		this.surfLayout = device.createBindGroupLayout({
			label: "sim-overlay",
			entries: [
				roBuf(0, "uniform", GPUShaderStage.FRAGMENT),
				roBuf(1, "uniform", GPUShaderStage.FRAGMENT),
				roBuf(2, "read-only-storage", GPUShaderStage.FRAGMENT),
				roBuf(3, "read-only-storage", GPUShaderStage.FRAGMENT)
			]
		});
		this.polyLayout = device.createBindGroupLayout({
			label: "polylines",
			entries: [
				roBuf(0, "uniform", GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT),
				roBuf(1, "read-only-storage", GPUShaderStage.FRAGMENT),
				roBuf(2, "uniform", GPUShaderStage.FRAGMENT),
				roBuf(3, "read-only-storage", GPUShaderStage.FRAGMENT)
			]
		});
		this.polyCompLayout = device.createBindGroupLayout({
			label: "polylines-comp",
			entries: [{
				binding: 0,
				visibility: GPUShaderStage.FRAGMENT,
				texture: { sampleType: "unfilterable-float" }
			}]
		});
		this.scalarUniform = device.createBuffer({
			label: "sim-sc-u",
			size: 80,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
		this.surfUniform = device.createBuffer({
			label: "sim-ov-u",
			size: 48,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
		this.polyView = device.createBuffer({
			label: "poly-view",
			size: 80,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
		const mesh = buildPolyMesh();
		this.polyMesh = device.createBuffer({
			label: "poly-mesh",
			size: mesh.byteLength,
			usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
		});
		device.queue.writeBuffer(this.polyMesh, 0, mesh);
		const makeDummy = (label, size) => device.createBuffer({
			label,
			size,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
		});
		this.volBuf = makeDummy("sim-vol", 16);
		this.partValsBuf = makeDummy("sim-pvals", 16);
		this.masksBuf = makeDummy("sim-masks", 16);
		this.witBuf = makeDummy("sim-wit", 64);
	}
	hasScalar() {
		return (this.scalarFlags & 1) !== 0;
	}
	hasWitnesses() {
		return this.witnessCount > 0;
	}
	hasPolylines() {
		return this.segments.length > 0;
	}
	hasPostOverlay() {
		return this.hasWitnesses() || this.hasPolylines();
	}
	isActive() {
		return this.hasScalar() || this.hasPostOverlay() || this.vectors.length > 0;
	}
	setPartPaths(paths) {
		this.partPaths = paths;
		if (this.overlays.length > 0) this.dirtyGpu = true;
	}
	setOverlays(overlays, onReady) {
		this.overlays = overlays.map((o) => ({ ...o }));
		this.dirtyGpu = true;
		this.rebuildCpuAndBuffers();
		if (this.isActive()) this.ensurePipes(onReady);
	}
	setFocusedWitness(focused, onReady) {
		this.focusedWitness = focused;
		this.dirtyGpu = true;
		this.rebuildCpuAndBuffers();
		if (this.isActive()) this.ensurePipes(onReady);
	}
	invalidateScene() {
		this.scalarGroup = null;
		this.surfGroup = null;
		this.polyGroup = null;
		this.boundGbuf = null;
		this.boundVeilBuf = null;
		this.boundImageBuf = null;
	}
	destroy() {
		this.destroyed = true;
		this.scalarUniform.destroy();
		this.surfUniform.destroy();
		this.polyView.destroy();
		this.polyMesh.destroy();
		this.volBuf.destroy();
		this.partValsBuf.destroy();
		this.masksBuf.destroy();
		this.witBuf.destroy();
		this.prevSumBuf?.destroy();
		this.polyInstBuf?.destroy();
		this.polyDepthTex?.destroy();
		this.polyMsaaTex?.destroy();
		this.polyResolveTex?.destroy();
	}
	ensurePipes(onReady) {
		if (this.scalarPipe && this.surfPipe && this.polyPipes || this.loading || this.destroyed) return;
		this.loading = true;
		const scalarMod = this.device.createShaderModule({
			label: "sim-scalar",
			code: sim_scalar_default
		});
		const surfMod = this.device.createShaderModule({
			label: "sim-overlay",
			code: sim_overlay_default
		});
		const polyMod = this.device.createShaderModule({
			label: "polylines",
			code: polylines_default
		});
		const polyCompMod = this.device.createShaderModule({
			label: "polylines-comp",
			code: `@group(0) @binding(0) var poly_tex: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let x = select(-1.0, 3.0, i == 1u);
  let y = select(-1.0, 3.0, i == 2u);
  return vec4f(x, y, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return textureLoad(poly_tex, vec2i(pos.xy), 0);
}`
		});
		const scalarPl = this.device.createPipelineLayout({
			label: "sim-scalar",
			bindGroupLayouts: [this.scalarLayout]
		});
		const surfPl = this.device.createPipelineLayout({
			label: "sim-overlay",
			bindGroupLayouts: [this.surfLayout]
		});
		const polyPl = this.device.createPipelineLayout({
			label: "polylines",
			bindGroupLayouts: [this.polyLayout]
		});
		const polyCompPl = this.device.createPipelineLayout({
			label: "polylines-comp",
			bindGroupLayouts: [this.polyCompLayout]
		});
		const polyBufs = [{
			arrayStride: 16,
			stepMode: "vertex",
			attributes: [{
				format: "float32x4",
				offset: 0,
				shaderLocation: 0
			}]
		}, {
			arrayStride: POLY_INST_BYTES,
			stepMode: "instance",
			attributes: [
				{
					format: "float32x4",
					offset: 0,
					shaderLocation: 1
				},
				{
					format: "float32x4",
					offset: 16,
					shaderLocation: 2
				},
				{
					format: "float32x4",
					offset: 32,
					shaderLocation: 3
				},
				{
					format: "float32x4",
					offset: 48,
					shaderLocation: 4
				}
			]
		}];
		Promise.all([
			this.device.createComputePipelineAsync({
				label: "sim-scalar",
				layout: scalarPl,
				compute: {
					module: scalarMod,
					entryPoint: "cs"
				}
			}),
			this.device.createRenderPipelineAsync({
				label: "sim-overlay",
				layout: surfPl,
				vertex: {
					module: surfMod,
					entryPoint: "vs"
				},
				fragment: {
					module: surfMod,
					entryPoint: "fs",
					targets: [{
						format: "rgba8unorm",
						blend: {
							color: {
								srcFactor: "src-alpha",
								dstFactor: "one-minus-src-alpha",
								operation: "add"
							},
							alpha: {
								srcFactor: "one",
								dstFactor: "one-minus-src-alpha",
								operation: "add"
							}
						}
					}]
				},
				primitive: { topology: "triangle-list" }
			}),
			this.device.createRenderPipelineAsync({
				label: "polylines-depth",
				layout: polyPl,
				vertex: {
					module: polyMod,
					entryPoint: "vs",
					buffers: polyBufs
				},
				fragment: {
					module: polyMod,
					entryPoint: "fs",
					targets: [{
						format: "rgba8unorm",
						writeMask: 0
					}]
				},
				primitive: {
					topology: "triangle-list",
					cullMode: "back"
				},
				depthStencil: {
					format: "depth32float",
					depthWriteEnabled: true,
					depthCompare: "greater"
				},
				multisample: { count: 4 }
			}),
			this.device.createRenderPipelineAsync({
				label: "polylines-color",
				layout: polyPl,
				vertex: {
					module: polyMod,
					entryPoint: "vs",
					buffers: polyBufs
				},
				fragment: {
					module: polyMod,
					entryPoint: "fs",
					targets: [{ format: "rgba8unorm" }]
				},
				primitive: {
					topology: "triangle-list",
					cullMode: "back"
				},
				depthStencil: {
					format: "depth32float",
					depthWriteEnabled: false,
					depthCompare: "equal"
				},
				multisample: { count: 4 }
			}),
			this.device.createRenderPipelineAsync({
				label: "polylines-comp",
				layout: polyCompPl,
				vertex: {
					module: polyCompMod,
					entryPoint: "vs"
				},
				fragment: {
					module: polyCompMod,
					entryPoint: "fs",
					targets: [{
						format: "rgba8unorm",
						blend: {
							color: {
								srcFactor: "one",
								dstFactor: "one-minus-src-alpha",
								operation: "add"
							},
							alpha: {
								srcFactor: "one",
								dstFactor: "one-minus-src-alpha",
								operation: "add"
							}
						}
					}]
				},
				primitive: { topology: "triangle-list" }
			})
		]).then(([scalar, surf, pDepth, pColor, pComp]) => {
			this.loading = false;
			if (this.destroyed) return;
			this.scalarPipe = scalar;
			this.surfPipe = surf;
			this.polyPipes = [
				pDepth,
				pColor,
				pComp
			];
			onReady();
		}).catch(() => {
			this.loading = false;
		});
	}
	uploadU32(old, label, data) {
		old.destroy();
		const byteLen = Math.max(16, data.byteLength);
		const buf = this.device.createBuffer({
			label,
			size: byteLen,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
		});
		this.device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
		return buf;
	}
	rebuildCpuAndBuffers() {
		this.dirtyGpu = false;
		this.activeScalar = null;
		this.scalarFlags = 0;
		this.scalarOrigin = [
			0,
			0,
			0
		];
		this.scalarStep = [
			1,
			1,
			1
		];
		this.scalarDims = [
			0,
			0,
			0
		];
		this.segments = [];
		this.vectors = [];
		const nParts = this.partPaths.length;
		const maskWords = Math.max(1, Math.ceil(nParts / 32));
		this.maskWords = maskWords;
		this.partValsLen = nParts;
		for (const ov of this.overlays) {
			if (ov.visible === false) continue;
			if (ov.scalar) this.activeScalar = {
				title: ov.title,
				scalar: ov.scalar
			};
		}
		const masks = new Array(maskWords).fill(0);
		let volU32 = new Uint32Array([
			0x7fc00000,
			0x7fc00000,
			0x7fc00000,
			0x7fc00000
		]);
		const partF32 = new Float32Array(Math.max(1, nParts));
		partF32.fill(NaN);
		if (this.activeScalar) {
			const s = this.activeScalar.scalar;
			let flags = 1;
			if (s.volume && s.volume.dims.every((d) => d > 0) && s.volume.values.length > 0) {
				flags |= 2;
				this.scalarOrigin = s.volume.origin_mm;
				this.scalarStep = s.volume.step_mm;
				this.scalarDims = s.volume.dims;
				const f32 = s.volume.values instanceof Float32Array && s.volume.values.buffer instanceof ArrayBuffer ? s.volume.values : new Float32Array(s.volume.values);
				volU32 = new Uint32Array(f32.buffer, f32.byteOffset, f32.length);
			}
			if (s.part_values && Object.keys(s.part_values).length > 0 && nParts > 0) {
				flags |= 4;
				const entries = Object.entries(s.part_values);
				for (let i = 0; i < nParts; i++) {
					const path = this.partPaths[i];
					if (Object.hasOwn(s.part_values, path)) partF32[i] = s.part_values[path];
					else {
						const found = entries.find(([k]) => pathMatches(path, k));
						if (found) partF32[i] = found[1];
					}
				}
			}
			if (s.part_filter && s.part_filter.length > 0 && nParts > 0) {
				flags |= 8;
				for (let i = 0; i < nParts; i++) if (s.part_filter.some((q) => pathMatches(this.partPaths[i], q))) masks[i >>> 5] |= 1 << (i & 31);
			}
			if (s.fluid) flags |= 16;
			this.scalarFlags = flags;
		}
		const witRecords = [];
		let polyIdx = 0;
		for (const ov of this.overlays) {
			if (ov.visible === false) continue;
			const ovIsFluid = Boolean(ov.scalar?.fluid);
			for (const v of ov.vectors ?? []) this.vectors.push({
				from: [
					v.origin_mm[0],
					v.origin_mm[1],
					v.origin_mm[2]
				],
				to: [
					v.origin_mm[0] + v.vector_mm[0],
					v.origin_mm[1] + v.vector_mm[1],
					v.origin_mm[2] + v.vector_mm[2]
				],
				color: v.color
			});
			for (const p of ov.polylines ?? []) {
				if (!p.points_mm || p.points_mm.length < 2) continue;
				const useVals = Boolean(p.values && p.values.length === p.points_mm.length);
				const cmap = p.colormap ?? "viridis";
				const pMin = p.min ?? 0;
				const pMax = p.max ?? 1;
				const center = cmap === "coolwarm" && pMin < 0 && pMax > 0 ? 0 : .5 * (pMin + pMax);
				const pColor = p.color ?? [
					.106,
					.478,
					.62
				];
				const pFlags = (p.directed ? 1 : 0) | (p.animated ? 2 : 0);
				const rad = Math.max(.05, p.radius_mm ?? .4);
				const pitch = Math.max(rad * 34, 4.2);
				let arc = polyIdx * .61803399 % 1 * pitch;
				polyIdx++;
				for (let i = 0; i + 1 < p.points_mm.length; i++) {
					const a = p.points_mm[i];
					const b = p.points_mm[i + 1];
					const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
					if (!(d > 1e-6 && Number.isFinite(d))) continue;
					const c0 = useVals ? colormapSrgb(cmap, normalizeScalar(p.values[i], pMin, pMax, cmap, center)) : pColor;
					const c1 = useVals ? colormapSrgb(cmap, normalizeScalar(p.values[i + 1], pMin, pMax, cmap, center)) : pColor;
					this.segments.push({
						a,
						b,
						c0,
						c1,
						radius: rad,
						s0: arc,
						s1: arc + d,
						flags: pFlags
					});
					arc += d;
				}
			}
			for (const w of ov.witnesses ?? []) {
				const isSeg = w.geometry.kind === "segment";
				const a = w.geometry.kind === "segment" ? w.geometry.a_mm : w.geometry.at_mm;
				const b = w.geometry.kind === "segment" ? w.geometry.b_mm : w.geometry.at_mm;
				const focused = this.focusedWitness !== null && this.focusedWitness[0] === ov.id && this.focusedWitness[1] === w.id;
				let maskOff = NO_MASK;
				if (w.parts && w.parts.length > 0 && nParts > 0) {
					maskOff = masks.length;
					const slice = new Array(maskWords).fill(0);
					for (let i = 0; i < nParts; i++) if (w.parts.some((q) => pathMatches(this.partPaths[i], q))) slice[i >>> 5] |= 1 << (i & 31);
					masks.push(...slice);
				}
				const col = ovIsFluid && w.severity === "info" ? [
					.96,
					.97,
					.99
				] : severitySrgb(w.severity);
				witRecords.push(a[0], a[1], a[2], Math.max(.25, w.radius_mm), b[0], b[1], b[2], isSeg ? 1 : 0, col[0], col[1], col[2], focused ? .44 : .28, severityId(w.severity), maskOff, focused ? 1 : 0, 0);
				if (isSeg) {
					const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
					if (d > 1e-4 && Number.isFinite(d)) {
						const rad = Math.min(Math.max(.08, w.radius_mm * .12), Math.min(.3, Math.max(.08, d * .14)));
						this.segments.push({
							a,
							b,
							c0: col,
							c1: col,
							radius: rad,
							s0: 0,
							s1: d,
							flags: 0
						});
					}
				}
			}
		}
		this.witnessCount = witRecords.length / 16;
		const witBufData = new ArrayBuffer(Math.max(1, this.witnessCount) * 64);
		const witF = new Float32Array(witBufData);
		const witU = new Uint32Array(witBufData);
		for (let k = 0; k < this.witnessCount; k++) {
			const base = k * 16;
			for (let j = 0; j < 12; j++) witF[base + j] = witRecords[base + j];
			for (let j = 12; j < 16; j++) witU[base + j] = witRecords[base + j] >>> 0;
		}
		this.volBuf = this.uploadU32(this.volBuf, "sim-vol", volU32);
		this.partValsBuf = this.uploadU32(this.partValsBuf, "sim-pvals", new Uint32Array(partF32.buffer));
		this.masksBuf = this.uploadU32(this.masksBuf, "sim-masks", new Uint32Array(masks));
		this.witBuf = this.uploadU32(this.witBuf, "sim-wit", new Uint32Array(witBufData));
		this.scalarGroup = null;
		this.surfGroup = null;
	}
	encodeScalar(enc, camBuf, litBuf, gbuf, veilBuf, imageBuf, roomPixels, srcW, srcH) {
		if (this.dirtyGpu) this.rebuildCpuAndBuffers();
		if (!this.hasScalar() || !this.scalarPipe || !this.activeScalar) return;
		if (!this.prevSumBuf || this.prevSumPixels < roomPixels) {
			this.prevSumBuf?.destroy();
			this.prevSumPixels = Math.max(1, roomPixels);
			this.prevSumBuf = this.device.createBuffer({
				label: "sim-prev-sum",
				size: this.prevSumPixels * 16,
				usage: GPUBufferUsage.STORAGE
			});
			this.scalarGroup = null;
		}
		if (this.boundGbuf !== gbuf || this.boundVeilBuf !== veilBuf) {
			this.scalarGroup = null;
			this.surfGroup = null;
			this.polyGroup = null;
			this.boundGbuf = gbuf;
			this.boundVeilBuf = veilBuf;
		}
		if (this.boundImageBuf !== imageBuf) {
			this.scalarGroup = null;
			this.boundImageBuf = imageBuf;
		}
		if (!this.scalarGroup) this.scalarGroup = this.device.createBindGroup({
			label: "sim-scalar",
			layout: this.scalarLayout,
			entries: [
				{
					binding: 0,
					resource: { buffer: this.scalarUniform }
				},
				{
					binding: 1,
					resource: { buffer: camBuf }
				},
				{
					binding: 2,
					resource: { buffer: litBuf }
				},
				{
					binding: 3,
					resource: { buffer: gbuf }
				},
				{
					binding: 4,
					resource: { buffer: this.volBuf }
				},
				{
					binding: 5,
					resource: { buffer: this.partValsBuf }
				},
				{
					binding: 6,
					resource: { buffer: this.masksBuf }
				},
				{
					binding: 7,
					resource: { buffer: imageBuf }
				},
				{
					binding: 8,
					resource: { buffer: this.prevSumBuf }
				},
				{
					binding: 9,
					resource: { buffer: veilBuf }
				}
			]
		});
		const s = this.activeScalar.scalar;
		const ub = /* @__PURE__ */ new ArrayBuffer(80);
		const uf = new Float32Array(ub);
		const uu = new Uint32Array(ub);
		uf[0] = this.scalarOrigin[0];
		uf[1] = this.scalarOrigin[1];
		uf[2] = this.scalarOrigin[2];
		uf[3] = s.min;
		uf[4] = this.scalarStep[0];
		uf[5] = this.scalarStep[1];
		uf[6] = this.scalarStep[2];
		uf[7] = s.max;
		uu[8] = this.scalarDims[0];
		uu[9] = this.scalarDims[1];
		uu[10] = this.scalarDims[2];
		uu[11] = this.scalarFlags;
		uu[12] = colormapId(s.colormap);
		uu[13] = roomPixels;
		uu[14] = this.maskWords;
		uu[15] = this.partValsLen;
		uf[16] = Math.min(1, Math.max(0, s.opacity ?? 1));
		uf[17] = effectiveCenter(s);
		uf[18] = 0;
		uf[19] = 0;
		this.device.queue.writeBuffer(this.scalarUniform, 0, ub);
		const cp = enc.beginComputePass({ label: "sim-scalar" });
		cp.setPipeline(this.scalarPipe);
		cp.setBindGroup(0, this.scalarGroup);
		cp.dispatchWorkgroups(Math.ceil(srcW / 8), Math.ceil(srcH / 8), 1);
		cp.end();
	}
	encode(enc, dispTex, dispTexSize, tw, th, camBuf, litBuf, gbuf, veilBuf, eye, r, u, f0, lensScale, aspect, srcW, srcH, jx, jy, darkStudio, timeS, orthoDistance = 0) {
		if (this.dirtyGpu) this.rebuildCpuAndBuffers();
		if (!this.hasPostOverlay()) return;
		if (this.boundGbuf !== gbuf || this.boundVeilBuf !== veilBuf) {
			this.scalarGroup = null;
			this.surfGroup = null;
			this.polyGroup = null;
			this.boundGbuf = gbuf;
			this.boundVeilBuf = veilBuf;
		}
		if (this.segments.length > 0 && this.polyPipes) {
			const [texW, texH] = dispTexSize;
			if (!this.polyDepthTex || !this.polyMsaaTex || !this.polyResolveTex || this.polyDepthSize[0] !== texW || this.polyDepthSize[1] !== texH) {
				this.polyDepthTex?.destroy();
				this.polyMsaaTex?.destroy();
				this.polyResolveTex?.destroy();
				this.polyDepthTex = this.device.createTexture({
					label: "poly-depth",
					size: [
						texW,
						texH,
						1
					],
					sampleCount: 4,
					format: "depth32float",
					usage: GPUTextureUsage.RENDER_ATTACHMENT
				});
				this.polyMsaaTex = this.device.createTexture({
					label: "poly-msaa",
					size: [
						texW,
						texH,
						1
					],
					sampleCount: 4,
					format: "rgba8unorm",
					usage: GPUTextureUsage.RENDER_ATTACHMENT
				});
				this.polyResolveTex = this.device.createTexture({
					label: "poly-resolve",
					size: [
						texW,
						texH,
						1
					],
					format: "rgba8unorm",
					usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
				});
				this.polyCompGroup = this.device.createBindGroup({
					label: "polylines-comp",
					layout: this.polyCompLayout,
					entries: [{
						binding: 0,
						resource: this.polyResolveTex.createView()
					}]
				});
				this.polyDepthSize = [texW, texH];
			}
			if (!this.polyGroup) this.polyGroup = this.device.createBindGroup({
				label: "polylines",
				layout: this.polyLayout,
				entries: [
					{
						binding: 0,
						resource: { buffer: this.polyView }
					},
					{
						binding: 1,
						resource: { buffer: gbuf }
					},
					{
						binding: 2,
						resource: { buffer: litBuf }
					},
					{
						binding: 3,
						resource: { buffer: veilBuf }
					}
				]
			});
			const needBytes = this.segments.length * POLY_INST_BYTES;
			if (!this.polyInstBuf || needBytes > this.polyInstCap) {
				this.polyInstCap = Math.max(needBytes * 2, 1024);
				this.polyInstBuf?.destroy();
				this.polyInstBuf = this.device.createBuffer({
					label: "poly-insts",
					size: this.polyInstCap,
					usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
				});
			}
			const instF = new Float32Array(this.segments.length * 16);
			for (let i = 0; i < this.segments.length; i++) {
				const s = this.segments[i];
				const b = i * 16;
				instF[b] = s.a[0] - eye[0];
				instF[b + 1] = s.a[1] - eye[1];
				instF[b + 2] = s.a[2] - eye[2];
				instF[b + 3] = s.radius;
				instF[b + 4] = s.b[0] - eye[0];
				instF[b + 5] = s.b[1] - eye[1];
				instF[b + 6] = s.b[2] - eye[2];
				instF[b + 7] = s.s0;
				instF[b + 8] = s.c0[0];
				instF[b + 9] = s.c0[1];
				instF[b + 10] = s.c0[2];
				instF[b + 11] = s.s1;
				instF[b + 12] = s.c1[0];
				instF[b + 13] = s.c1[1];
				instF[b + 14] = s.c1[2];
				instF[b + 15] = s.flags;
			}
			this.device.queue.writeBuffer(this.polyInstBuf, 0, instF);
			this.device.queue.writeBuffer(this.polyView, 0, new Float32Array([
				tw,
				th,
				orthoDistance,
				.001,
				r[0],
				r[1],
				r[2],
				aspect * lensScale,
				u[0],
				u[1],
				u[2],
				lensScale,
				f0[0],
				f0[1],
				f0[2],
				timeS,
				jx,
				jy,
				srcW,
				srcH
			]));
			const rp = enc.beginRenderPass({
				label: "polylines",
				colorAttachments: [{
					view: this.polyMsaaTex.createView(),
					resolveTarget: this.polyResolveTex.createView(),
					loadOp: "clear",
					clearValue: {
						r: 0,
						g: 0,
						b: 0,
						a: 0
					},
					storeOp: "discard"
				}],
				depthStencilAttachment: {
					view: this.polyDepthTex.createView(),
					depthLoadOp: "clear",
					depthClearValue: 0,
					depthStoreOp: "discard"
				}
			});
			rp.setViewport(0, 0, tw, th, 0, 1);
			rp.setBindGroup(0, this.polyGroup);
			rp.setVertexBuffer(0, this.polyMesh);
			rp.setVertexBuffer(1, this.polyInstBuf, 0, needBytes);
			rp.setPipeline(this.polyPipes[0]);
			rp.draw(this.polyVerts, this.segments.length);
			rp.setPipeline(this.polyPipes[1]);
			rp.draw(this.polyVerts, this.segments.length);
			rp.end();
			if (this.polyCompGroup) {
				const comp = enc.beginRenderPass({
					label: "polylines-comp",
					colorAttachments: [{
						view: dispTex.createView(),
						loadOp: "load",
						storeOp: "store"
					}]
				});
				comp.setViewport(0, 0, tw, th, 0, 1);
				comp.setScissorRect(0, 0, tw, th);
				comp.setPipeline(this.polyPipes[2]);
				comp.setBindGroup(0, this.polyCompGroup);
				comp.draw(3);
				comp.end();
			}
		}
		if (this.hasWitnesses() && this.surfPipe) {
			if (!this.surfGroup) this.surfGroup = this.device.createBindGroup({
				label: "sim-overlay",
				layout: this.surfLayout,
				entries: [
					{
						binding: 0,
						resource: { buffer: this.surfUniform }
					},
					{
						binding: 1,
						resource: { buffer: camBuf }
					},
					{
						binding: 2,
						resource: { buffer: gbuf }
					},
					{
						binding: 3,
						resource: { buffer: this.witBuf }
					}
				]
			});
			const ub = /* @__PURE__ */ new ArrayBuffer(48);
			const uf = new Float32Array(ub);
			const uu = new Uint32Array(ub);
			uf[0] = tw;
			uf[1] = th;
			uf[2] = 0;
			uf[3] = darkStudio ? 1 : 0;
			uf[4] = jx;
			uf[5] = jy;
			uf[6] = 0;
			uf[7] = 0;
			uu[8] = this.witnessCount;
			uu[9] = 0;
			uu[10] = 0;
			uu[11] = 0;
			this.device.queue.writeBuffer(this.surfUniform, 0, ub);
			const rp = enc.beginRenderPass({
				label: "sim-overlay",
				colorAttachments: [{
					view: dispTex.createView(),
					loadOp: "load",
					storeOp: "store"
				}]
			});
			rp.setViewport(0, 0, tw, th, 0, 1);
			rp.setPipeline(this.surfPipe);
			rp.setBindGroup(0, this.surfGroup);
			rp.draw(3);
			rp.end();
		}
	}
};
// ../viewport/web/src/timer.ts
/** A timestamp pair's milliseconds, or null where the GPU gave none worth taking. */
function pairMs(raw, at = 0) {
	if (raw.length < at + 2 || raw[at + 1] <= raw[at]) return null;
	const ms = Number(raw[at + 1] - raw[at]) / 1e6;
	return Number.isFinite(ms) && ms >= .05 && ms < 5e3 ? ms : null;
}
var GpuTimer = class {
	device;
	frameQuerySet = null;
	frameResolveBuf = null;
	frameReadBufs = null;
	frameBusy = [false, false];
	frameSlot = 0;
	/** Profiling (`profilePasses`): each pass its own, timed (none fused), its label in `slots`. */
	profiling = false;
	profileBusy = false;
	slots = [];
	querySet = null;
	resolveBuf = null;
	readBuf = null;
	constructor(device) {
		this.device = device;
		if (device.features?.has("timestamp-query") === true) {
			this.frameQuerySet = device.createQuerySet({
				label: "frame-ts",
				type: "timestamp",
				count: 8
			});
			this.frameResolveBuf = device.createBuffer({
				label: "frame-ts-resolve",
				size: 512,
				usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC
			});
			this.frameReadBufs = [device.createBuffer({
				label: "frame-ts-read-0",
				size: 32,
				usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
			}), device.createBuffer({
				label: "frame-ts-read-1",
				size: 32,
				usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
			})];
		}
	}
	/** The ring's slot a frame is timed in, the ring moved on; -1 where the frames cannot be timed or the slot is still read. */
	takeFrameSlot() {
		if (!this.frameQuerySet || !this.frameReadBufs) return -1;
		const slot = this.frameSlot;
		if (this.frameBusy[slot]) return -1;
		this.frameSlot = 1 - slot;
		return slot;
	}
	/** A frame's span in `slot`: from the start of its compute pass to the end of its blit. */
	frameBegin(slot) {
		return {
			querySet: this.frameQuerySet,
			beginningOfPassWriteIndex: slot * 4
		};
	}
	/** Its clear walls' pass, within that (`FrameEncoder.timeSheets`). */
	sheetsSpan(slot) {
		return {
			querySet: this.frameQuerySet,
			beginningOfPassWriteIndex: slot * 4 + 2,
			endOfPassWriteIndex: slot * 4 + 3
		};
	}
	frameEnd(slot) {
		return {
			querySet: this.frameQuerySet,
			endOfPassWriteIndex: slot * 4 + 1
		};
	}
	/** `slot`'s spans copied for reading (`readFrameMs`): the frame's, and where `sheets` its clear walls'. */
	resolveFrame(enc, slot, sheets) {
		const resolveOff = slot * 256;
		enc.resolveQuerySet(this.frameQuerySet, slot * 4, sheets ? 4 : 2, this.frameResolveBuf, resolveOff);
		enc.copyBufferToBuffer(this.frameResolveBuf, resolveOff, this.frameReadBufs[slot], 0, sheets ? 32 : 16);
	}
	/** `slot`'s frame's GPU milliseconds once the GPU is done, and its clear walls' of them (`sheets`), without blocking a submit. */
	readFrameMs(slot, sheets) {
		const bufs = this.frameReadBufs;
		const none = [null, null];
		if (!bufs) return Promise.resolve(none);
		const bytes = sheets ? 32 : 16;
		const buf = bufs[slot];
		this.frameBusy[slot] = true;
		return Promise.resolve(buf.mapAsync(GPUMapMode.READ, 0, bytes)).then(() => {
			const raw = new BigUint64Array(buf.getMappedRange(0, bytes).slice(0));
			buf.unmap();
			return [pairMs(raw), pairMs(raw, 2)];
		}).catch(() => none).finally(() => {
			this.frameBusy[slot] = false;
		});
	}
	/** A compute pass of its own (`label`), timed while profiling (up to 32 passes). */
	passDesc(label) {
		if (!this.profiling || !this.querySet || this.slots.length >= 32) return { label };
		const idx = this.slots.length;
		this.slots.push(label);
		return {
			label,
			timestampWrites: {
				querySet: this.querySet,
				beginningOfPassWriteIndex: idx * 2,
				endOfPassWriteIndex: idx * 2 + 1
			}
		};
	}
	/**
	* Each pass `draw` encodes timed, after `settle` (the frames already on the GPU done, none of
	* them timed): its GPU milliseconds by label, and their total (none without `timestamp-query`).
	*/
	async profile(settle, draw) {
		if (this.profileBusy || !this.device.features?.has("timestamp-query")) return {};
		this.profileBusy = true;
		try {
			return await this.measure(settle, draw);
		} finally {
			this.profileBusy = false;
		}
	}
	async measure(settle, draw) {
		if (!this.querySet) {
			this.querySet = this.device.createQuerySet({
				type: "timestamp",
				count: 64
			});
			this.resolveBuf = this.device.createBuffer({
				label: "ts-resolve",
				size: 512,
				usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC
			});
			this.readBuf = this.device.createBuffer({
				label: "ts-read",
				size: 512,
				usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
			});
		}
		await settle();
		this.slots = [];
		this.profiling = true;
		try {
			await draw();
		} finally {
			this.profiling = false;
		}
		const n = this.slots.length;
		if (n === 0) return {};
		const enc = this.device.createCommandEncoder({ label: "ts-resolve" });
		enc.resolveQuerySet(this.querySet, 0, n * 2, this.resolveBuf, 0);
		enc.copyBufferToBuffer(this.resolveBuf, 0, this.readBuf, 0, n * 16);
		this.device.queue.submit([enc.finish()]);
		await this.readBuf.mapAsync(GPUMapMode.READ, 0, n * 16);
		const raw = new BigUint64Array(this.readBuf.getMappedRange(0, n * 16).slice(0));
		this.readBuf.unmap();
		const out = {};
		let total = 0;
		for (let i = 0; i < n; i++) {
			const ns = Number(raw[i * 2 + 1] - raw[i * 2]);
			const ms = Math.max(0, ns / 1e6);
			const name = this.slots[i];
			out[name] = +((out[name] ?? 0) + ms).toFixed(3);
			total += ms;
		}
		out.totalGpuMs = +total.toFixed(3);
		return out;
	}
	destroy() {
		this.querySet?.destroy();
		this.resolveBuf?.destroy();
		this.readBuf?.destroy();
		this.frameQuerySet?.destroy();
		this.frameResolveBuf?.destroy();
		this.frameReadBufs?.[0].destroy();
		this.frameReadBufs?.[1].destroy();
	}
};
// ../viewport/web/src/renderer/resources.ts
/** The GPU state of the scene a `WebGpuPlayer` holds (`Renderer`, draw.ts, draws each frame from it). */
var RendererResources = class {
	device;
	context;
	format;
	fused;
	studio;
	canvas;
	state = null;
	/** The scene and camera pose most recently traced into `gbuf` (so `pick()` stays exact across deltas). */
	gbufState = null;
	gbufPose = null;
	hasFormulas = false;
	roots = [NO_TREE, NO_TREE];
	irecAt = 0;
	looksAt = 0;
	pipes;
	camBuf;
	layBuf;
	litBuf;
	roundBuf;
	flayBuf;
	geoBuf = null;
	geoHiTex = null;
	geoHiView = null;
	geoSplit = 0;
	geoHiWords = null;
	tablesBuf = null;
	tablesCapBytes = 0;
	instBuf = null;
	selectedBuf = null;
	selectedWords = /* @__PURE__ */ new Uint32Array(1);
	selectedCount = 0;
	selectedSet = /* @__PURE__ */ new Set();
	overridesDirty = false;
	motionDirty = false;
	/** The timeline moved the moving instances since the tables were last refit (`setTime`). */
	timeMotionDirty = false;
	/** Bumped whenever an override's `transform`/`offset` alone changes (the history is carried across it). */
	overrideTransformVersion = 0;
	/** Instances whose override placement changed since the tables were last refit. */
	dirtyOverrideInsts = /* @__PURE__ */ new Set();
	pendingMoments = null;
	pendingComposite = false;
	gbuf = null;
	veilBuf = null;
	imageBuf = null;
	todoBuf = null;
	leftBuf = null;
	fmemBuf = null;
	fatomBuf = null;
	fargsBuf;
	roomPixels = 0;
	fcap = 0;
	passes = noPasses();
	/** The formulas' groups the walk bins its boxes by (`FormulaPasses.directBin`), written at the end of `fmem`. */
	directLut = null;
	/** Whether the scene's formula marches bin boxes by group (`directBin` or `fbin_*`, so `fmem` needs `fbin`). */
	hasFormulaBin = false;
	/** Where in `fmem` (words) the group bytes begin: the two words after them say how many and where. */
	fmemLutAt = 0;
	/** `SceneState.live`: its parts in the windows shown (binding 55), how many words `fmem` has for its cells and where. */
	liveBuf = null;
	liveRoom = 0;
	fmemLiveAt = 0;
	/** The moment's cells are not asked yet (`encodeLive`): another moment, another window, another `fmem`. */
	liveDirty = true;
	/** The eye's passes are made with LOD proxies (common.wgsl `USE_LOD`): `setLod` away from 'auto' wants them. */
	eyeLod = false;
	/** The floor's ambient shade (ground.ts): its map, and whether a part has moved since it was made. */
	ground;
	groundDirty = true;
	floorZ = 0;
	/** AO's passes and filters, made the first time AO is on for a scene (`ensureAo`): the generation they are made for. */
	aoLoadingGen = -1;
	aoJobs = null;
	aoFilters;
	seedPipe;
	seedCamBuf;
	seedTex = null;
	seedGroup = null;
	seedFrom = null;
	seedsLive = false;
	display;
	nativeHiRes = true;
	lowPowerMode = "auto";
	quality = "auto";
	resolvedQuality = AUTO_START;
	onQualityChange = null;
	auto = new AutoQuality();
	grain = new GhostGrain();
	spikeHeld = false;
	hiResTiles = [];
	hiResTileIdx = 0;
	hiResValid = false;
	hiResGbufDirty = false;
	/** Per instance, how it moved since the history (nav.ts `rigidMotion`): written only when parts moved. */
	motionBuf;
	motionWords = /* @__PURE__ */ new Float32Array(0);
	/** Where the instances were in the history's frame (a model whose parts move); null: not known. */
	prevXf = null;
	arrows;
	simOverlay;
	slicePlane = null;
	pose = {
		eye: [
			0,
			-500,
			300
		],
		yaw: -55,
		pitch: 30
	};
	center = [
		0,
		0,
		0
	];
	radius = 200;
	presetIndex = 0;
	selectedInst = -1;
	playing = false;
	autoLoop = true;
	/** Wake a sleeping viewport for any new picture, including late lighting or a tiled selection. */
	requestFrame;
	time = 0;
	dirty = true;
	dirtyEpoch = 0;
	/** A stationary hit survives changes to lighting alone. */
	pickEpoch = 0;
	lastMoveAt = -1e400;
	/** When the scene's first picture was drawn, or a delta last added to it (`allIn`). */
	lastAddedAt = -1e400;
	lastNonDragAt = -1e400;
	/** When `setTime` last moved the picture: a page that plays a motion by its own clock does so every frame. */
	lastTimedAt = -1e400;
	restSample = 0;
	movingScale = .75;
	/** AO as `setAo` asked (null: as the quality draws it, `QUALITY[..].ao`). */
	aoOverride = null;
	lodMode = "auto";
	lastLodRad = 0;
	renderW = 0;
	renderH = 0;
	dispW = 0;
	dispH = 0;
	movingFrame = 0;
	lastJitter = [0, 0];
	orthographic = false;
	lastOrthoDistance = 0;
	lastRenderPose = null;
	lastRenderSlice = null;
	lastRenderAspect = 1;
	histIdx = 0;
	histValid = false;
	prevCam = null;
	shaderCompileMs = 0;
	uploadMs = 0;
	lastFrameMs = 0;
	/** Latest pipelined resting sample's measured duration (ms; GPU timestamp when available), cleared on move. */
	lastRestMs = null;
	/** The resting picture's samples timed so far, and the least any took: one is slow once for a shader's first use or a busy machine. */
	restPace = {
		timed: 0,
		least: 1e400
	};
	inFlight = false;
	/** Number of callers awaiting `idle()` (e.g. background shader swap); pauses new frames so swaps never starve. */
	idlePending = 0;
	inFlightWaiters = [];
	idleDoneWaiters = [];
	bgCompileActive = 0;
	/** Begins the scene's background compiles, which wait for its first picture (`loadBundle`); null once begun. */
	afterFirstPicture = null;
	/** The `pickEpoch` the scene's last resting picture (or its first of any kind) was drawn for; -1: none yet (`step`). */
	previewEpoch = -1;
	/** The interpreter's picture stays as shown while the compiled passes are made (`loadBundle`), for `PREVIEW_HELD_MS` at most: `step` draws what `markDirty` asks alone. */
	previewHeld = false;
	/** Passes the first picture was drawn without are still being made (`lateJobs`), and whether the one that finishes the clear walls (`sheetsPaint`) is missing. */
	passesLate = false;
	sheetsLate = false;
	/** Each kind put to use; refused where one could not be made. */
	lates = {
		sheets: Promise.resolve(),
		lamps: Promise.resolve()
	};
	/** `ROUND_ALL_HERE` where the clear walls are drawn (`encodeSheets`) with no pass after them to finish them yet. */
	allHere(moving) {
		const { sheetsFast, sheetsOverride } = this.passes;
		return this.sheetsLate && !(moving && sheetsFast) && !(sheetsOverride && this.state?.hasAppearanceOverrides()) ? ROUND_ALL_HERE : 0;
	}
	/** The lamp's passes are here to cast shadows with. */
	lampMade() {
		return this.passes.lamp !== null && this.passes.formula?.lampAgain !== null;
	}
	bgCompileWaiters = [];
	pendingWork = [];
	restStatPending = [];
	lastGpuDoneAt = 0;
	pickPending = false;
	smoothMs = 8;
	generation = 0;
	destroyed = false;
	bgUpgrading = false;
	usingInterp = false;
	rowsPerBand = 0;
	pacedBands = false;
	bandPxMs = 0;
	/** How many times `bandPxMs` it had been, its ghosts traced a pixel each (`GhostGrain`): what a rest may cost is told by that. */
	eachDearer = 1;
	/** The last moving picture's time per pixel: its ghosts' as if traced a pixel each (`GhostGrain`), and all else's. */
	moved = {
		rest: 0,
		ghosts: 0
	};
	/** The same two of the last resting frame, which a moving one, however light, says little of; `px` 0: none yet, -1: its parts are shown otherwise since. */
	restBands = {
		px: 0,
		paced: false
	};
	/** The frame drawn is wanted as it is (a capture): it does not give way to a move. */
	holdFrame = false;
	watchdogBand = false;
	eyeRounds = 3;
	lampRounds = 3;
	/** The resting picture's first sample has pixels no more rounds would answer (`drawFrame`): what stands for them is what lies behind. */
	restStuck = false;
	movingEyeRounds = 3;
	movingLampRounds = 3;
	/** The rounds of the last picture read back (moving or at rest) that had boxes to march: a moving one's past them are one pass each (`formulaRounds`). */
	eyeBusy = 3;
	lampBusy = 3;
	/** Moving frames' GPU time (`timestamp-query`), and each pass's when profiling. */
	timer;
	lastGpuFrameMs = null;
	/**
	* Moving frames left in which the eye may run up to FORMULA_ROUNDS: set where a moving frame's
	* eye left pixels unfinished or overflowed its boxes' room (read back unawaited, `movingStatRead`),
	* counted down by clean ones. (Flying inside a belt every pixel waits on its formula.)
	*/
	movingOverflowHold = 0;
	/**
	* The rounds a moving picture's eye and lamp run while the pass that asks which boxes hold any of a part in windows
	* is being made (0: not known yet, the last resting picture's); null else. Till it is made, a ray waits on every box it
	* passes, and cut at FORMULA_ROUNDS up to 4 pixels in 10 near a cable were guesses: slow and whole, for less than a second.
	*/
	unasked = null;
	/** A moving frame's counts, read back without a wait: none copied in while one is mapped. */
	movingStatRead;
	movingStatBusy = false;
	/** 2-slot ring for unawaited unfinished-pixel checks on pipelined resting samples (2..16). */
	restStatRead;
	restStatBusy = [false, false];
	restStatSlot = 0;
	overflowBandRows = 0;
	/** Per-view minimum formula rounds held across a restarted settle after async rest unfinished-pixel recovery. */
	restEyeFloor = 0;
	restLampFloor = 0;
	statBuf;
	statRead;
	zoomLeft = 0;
	/** What the zoom under way keeps still; null: the target. */
	zoomAt = null;
	fly = null;
	constructor(canvas, device, context, format, fused, studio, composite, blitPipe, seedPipe, pipes) {
		this.canvas = canvas;
		this.device = device;
		this.context = context;
		this.format = format;
		this.fused = fused;
		this.studio = studio;
		this.seedPipe = seedPipe;
		this.pipes = pipes instanceof PipelineCache ? pipes : new PipelineCache(device, pipes);
		const uniform = (label, size) => device.createBuffer({
			label,
			size,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
		this.camBuf = uniform("cam", 80);
		this.seedCamBuf = uniform("seed-cam", 80);
		this.layBuf = uniform("lay", 48);
		this.litBuf = uniform("lit", 96);
		this.roundBuf = uniform("round", 64);
		this.flayBuf = uniform("flay", 48);
		this.fargsBuf = device.createBuffer({
			label: "fargs",
			size: FORMULA_ARGS_BYTES,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST
		});
		device.queue.writeBuffer(this.fargsBuf, 12, new Uint32Array([1]));
		this.statBuf = device.createBuffer({
			label: "stat",
			size: STAT_BANDS * 16,
			usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
		});
		this.statRead = device.createBuffer({
			label: "stat-read",
			size: STAT_BANDS * 16,
			usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
		});
		this.movingStatRead = device.createBuffer({
			label: "moving-stat-read",
			size: STAT_BANDS * 16,
			usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
		});
		this.restStatRead = [device.createBuffer({
			label: "rest-stat-read-0",
			size: 16,
			usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
		}), device.createBuffer({
			label: "rest-stat-read-1",
			size: 16,
			usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
		})];
		this.timer = new GpuTimer(device);
		this.ground = new GroundShade(device);
		this.aoFilters = new AoFilters(device);
		const retire = (res) => this.retire(res);
		this.display = new DisplayTargets(device, context, composite, blitPipe, retire);
		this.selectedBuf = this.storageBuf("selected-bits", 16);
		this.motionBuf = this.storageBuf("rigid-motion", 48);
		this.arrows = new ArrowOverlay(device, this.pipes, retire);
		this.simOverlay = new SimOverlayGpu(device);
	}
	/** Clears `inFlight` and wakes any microtask waiters immediately (zero setTimeout polling lag). */
	endInFlight() {
		this.inFlight = false;
		const waiters = this.inFlightWaiters;
		if (waiters && waiters.length > 0) {
			this.inFlightWaiters = [];
			for (const wake of waiters) wake();
		}
	}
	/** Wakes any callers waiting on `idlePending === 0` (e.g. `capturePng` or `destroy`). */
	wakeIdleDone() {
		const waiters = this.idleDoneWaiters;
		if (waiters && waiters.length > 0) {
			this.idleDoneWaiters = [];
			for (const wake of waiters) wake();
		}
	}
	/** Waits until no `idle()` drain is pending so explicit renders like `capturePng` don't get skipped. */
	async waitNoIdlePending() {
		while (!this.destroyed && (this.idlePending ?? 0) > 0) await new Promise((r) => {
			(this.idleDoneWaiters ??= []).push(r);
		});
	}
	/** The scene's first picture is on the screen (once `drawn`, where it is still on the GPU), or none is waited for: its background compiles begin. */
	firstPictureShown(drawn) {
		const begin = this.afterFirstPicture;
		this.afterFirstPicture = null;
		if (!begin) return;
		if (drawn) drawn.finally(begin);
		else begin();
	}
	/** Caps concurrent background pipeline compiles at `COMPILE_BATCH` even across superseding `loadBundle` calls. */
	async runInCompileBatch(fn) {
		while ((this.bgCompileActive ?? 0) >= 8) await new Promise((r) => {
			(this.bgCompileWaiters ??= []).push(r);
		});
		this.bgCompileActive = (this.bgCompileActive ?? 0) + 1;
		try {
			return await fn();
		} finally {
			this.bgCompileActive = Math.max(0, (this.bgCompileActive ?? 1) - 1);
			const next = this.bgCompileWaiters?.shift();
			if (next) next();
		}
	}
	/** Drains all in-flight GPU work and holds the frame gate (`idlePending`) until `fn` finishes. */
	async runIdle(fn) {
		const isBusy = () => this.inFlight || this.pendingWork.length > 0 || (this.restStatPending?.length ?? 0) > 0;
		this.idlePending = (this.idlePending ?? 0) + 1;
		try {
			do {
				await this.notInFlight();
				await this.flushPendingWork();
			} while (!this.destroyed && isBusy());
			return await fn();
		} finally {
			this.idlePending = Math.max(0, (this.idlePending ?? 1) - 1);
			if (this.idlePending === 0) this.wakeIdleDone();
		}
	}
	/** Waits till no frame is being made and all in-flight GPU work has drained (pausing new frames so swaps never starve). */
	async idle() {
		await this.runIdle(() => void 0);
	}
	/** The player was destroyed, or moved on from generation `gen` (another scene loaded). */
	stale(gen) {
		return this.destroyed || this.generation !== gen;
	}
	/** Waits till no frame is being made (event-driven microtask wakeup, no timer polling). */
	async notInFlight() {
		while (this.inFlight) await new Promise((r) => {
			(this.inFlightWaiters ??= []).push(r);
		});
	}
	/** A storage buffer the CPU writes (`extra`: more usages). */
	storageBuf(label, size, extra = 0) {
		return this.device.createBuffer({
			label,
			size,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | extra
		});
	}
	/** The history and the temporal guesses forgotten (another scene, or its geometry changed). */
	forgetHistory() {
		if (this.zoomAt) delete this.zoomAt.surface;
		this.histValid = false;
		this.prevCam = null;
		this.prevXf = null;
		this.seedFrom = null;
		this.lastRenderPose = null;
		this.lastRenderSlice = null;
		this.movingFrame = 0;
		this.lastRestMs = null;
	}
	/**
	* AO's passes for the scene shown (the shade's with AO, the AO rays at rest and moving) and its
	* filters, made the first time AO is on for it: until then, and until they are made, no AO is drawn.
	*/
	ensureAo() {
		const gen = this.generation;
		const passes = this.passes;
		if (!this.aoEnabled || this.destroyed || !this.state || !passes.shade || !this.aoJobs || this.aoLoadingGen === gen) return;
		if (passes.shade[1] && (!passes.shadePaint || passes.shadePaint[1]) && passes.ao && passes.aoFast && this.aoFilters.made) return;
		this.aoLoadingGen = gen;
		const { ao, aoFast, shade, shadePaint } = this.aoJobs;
		const make = (j) => this.pipes.compute(j.label, j.entry, j.code);
		const filters = () => this.aoFilters.make(this.pipes, () => this.aoFilters.bind(this.gbuf, this.todoBuf));
		Promise.all([
			make(shade),
			shadePaint ? make(shadePaint) : null,
			make(ao),
			make(aoFast),
			filters()
		]).then(([shadePipe, shadePaintPipe, aoPipe, aoFastPipe]) => {
			if (this.aoLoadingGen === gen) this.aoLoadingGen = -1;
			const p = this.passes;
			if (this.stale(gen) || !p.shade) return;
			const made = (j, pipeline) => {
				const pass = {
					label: j.label,
					pipeline,
					bindings: j.bindings,
					group: null
				};
				this.bindPass(pass);
				return pass;
			};
			p.shade[1] = made(shade, shadePipe);
			if (p.shadePaint && shadePaint && shadePaintPipe) p.shadePaint[1] = made(shadePaint, shadePaintPipe);
			p.ao = made(ao, aoPipe);
			p.aoFast = made(aoFast, aoFastPipe);
			this.invalidateShading();
		}).catch(() => {
			if (this.aoLoadingGen === gen) this.aoLoadingGen = -1;
		});
	}
	/** Maximum internal render pixels that fit every storage buffer within device limits. */
	maxRenderPixels() {
		const byLimit = Math.max(64, Math.floor(bindLimit(this.device) / Math.max(32, 32)) - 64);
		return Math.min(byLimit, MAX_INTERNAL_PIXELS);
	}
	ensureFrameBuffers(pixels) {
		if (!this.state) return;
		const limit = this.maxRenderPixels();
		const peak = Math.max(64, this.roomPixels, Math.min(pixels, limit));
		const liveRoom = this.state.live.room;
		if (peak === this.roomPixels && liveRoom <= this.liveRoom) return;
		this.gbufState = this.seedFrom = null;
		this.histValid = false;
		const lut = this.directLut;
		const plan = (n) => this.hasFormulas ? formulaScratch(n, bindLimit(this.device), lut, liveRoom, this.hasFormulaBin) : null;
		const scratch = plan(peak);
		const capacity = this.roomPixels ? this.gbuf.size / 32 : 0;
		if (peak <= capacity && liveRoom <= this.liveRoom) {
			this.roomPixels = peak;
			this.liveRoom = liveRoom;
			if (scratch) {
				this.fcap = scratch.cap;
				this.device.queue.writeBuffer(this.flayBuf, 0, scratch.flay.subarray(0, 8));
			}
			return;
		}
		let alloc = peak;
		let storage = scratch;
		const growing = peak > this.roomPixels;
		const spare = Math.min(limit, capacity + Math.floor(capacity / 16));
		if (growing && peak > capacity && peak < spare) {
			const larger = plan(spare);
			if (!larger?.limited) {
				alloc = spare;
				storage = larger;
			}
		}
		for (const b of [this.fmemBuf, this.fatomBuf]) b?.destroy();
		if (growing || capacity > peak) this.allocatePixels(alloc, alloc);
		const rw = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
		if (scratch && storage) {
			this.fmemLiveAt = storage.layout.liveAt;
			this.fcap = scratch.cap;
			this.fmemBuf = this.device.createBuffer({
				label: "fmem",
				size: storage.layout.bytes,
				usage: rw
			});
			this.fatomBuf = this.device.createBuffer({
				label: "fatom",
				size: storage.fatomBytes,
				usage: rw
			});
			this.device.queue.writeBuffer(this.flayBuf, 0, scratch.flay);
			if (lut) {
				this.fmemLutAt = storage.layout.lutAt;
				this.device.queue.writeBuffer(this.fmemBuf, storage.layout.lutAt * 4, lut.words);
				this.writeLutCount();
			}
		} else {
			this.fcap = 0;
			this.fmemBuf = this.device.createBuffer({
				label: "fmem-empty",
				size: 16,
				usage: rw
			});
			this.fatomBuf = this.device.createBuffer({
				label: "fatom-empty",
				size: FORMULA_CTL_BYTES,
				usage: rw
			});
		}
		this.roomPixels = peak;
		this.liveRoom = liveRoom;
		this.tellLive();
		this.rebindAll();
	}
	/** Frame storage, after the previous picture has supplied any guesses the next one needs. */
	allocatePixels(alloc, peak) {
		this.gbufState = this.seedFrom = null;
		for (const b of [
			this.gbuf,
			this.imageBuf,
			this.veilBuf,
			this.todoBuf,
			this.leftBuf
		]) b?.destroy();
		const rw = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
		this.gbuf = this.device.createBuffer({
			label: "gbuf",
			size: alloc * 32,
			usage: rw
		});
		this.veilBuf = this.device.createBuffer({
			label: "veil",
			size: alloc * 32,
			usage: rw
		});
		this.imageBuf = this.device.createBuffer({
			label: "image+sum",
			size: peak * 4 + alloc * 16,
			usage: rw
		});
		this.todoBuf = this.device.createBuffer({
			label: "todo",
			size: alloc * 4,
			usage: rw
		});
		this.leftBuf = this.device.createBuffer({
			label: "left",
			size: 320 + (alloc + Math.ceil(alloc / 8)) * 4,
			usage: rw
		});
	}
	/**
	* The two words that end `fmem` (lit/formula_walk.wgsl `f_direct_bin`): how many formulas its group bytes
	* tell, 0 till their groups' shaders march (`directBin`: the interpreter's one shader is offered every box),
	* and where the bytes begin.
	*/
	writeLutCount() {
		const lut = this.directLut;
		const formula = this.passes.formula;
		if (!lut || !this.fmemBuf || !formula || this.fcap === 0) return;
		const at = this.fmemLutAt + lut.words.length;
		this.device.queue.writeBuffer(this.fmemBuf, at * 4, new Uint32Array([formula.directBin ? lut.count : 0, this.fmemLutAt]));
	}
	/** Another scene, another `fmem` or the pass just made: every cell is held (`flay`'s `live_at` 0) till the next frame asks. */
	tellLive() {
		this.liveDirty = true;
		const n = this.state.live.parts.length;
		if (n > 0) this.device.queue.writeBuffer(this.flayBuf, 32, /* @__PURE__ */ new Uint32Array(3));
		const bytes = Math.max(n, 1) * 4 * 4;
		if (this.liveBuf?.size === bytes) return;
		this.liveBuf?.destroy();
		this.liveBuf = this.storageBuf("live-parts", bytes);
	}
	/** The cells of the parts in windows asked again which hold any of them, where the moment is another (lit/formula_live.wgsl). */
	encodeLive(fe, enc) {
		const live = this.passes.formula?.live;
		const { parts, places, cells } = this.state.live;
		if (!this.liveDirty || !live || parts.length === 0) return;
		this.liveDirty = false;
		const { words, tops } = this.state.liveNow();
		const at = this.fmemLiveAt;
		this.device.queue.writeBuffer(this.flayBuf, 32, new Uint32Array([
			at,
			at + 2 * places,
			at + 2 * places + cells
		]));
		this.device.queue.writeBuffer(this.liveBuf, 0, words);
		fe.live(enc, live, tops);
	}
	bufferEntry(binding) {
		switch (binding) {
			case 0: return { buffer: this.camBuf };
			case 1: return { buffer: this.tablesBuf };
			case 2: return { buffer: this.instBuf };
			case 4: return { buffer: this.geoBuf };
			case 5: return this.geoHiView;
			case 7: return { buffer: this.layBuf };
			case 20: return { buffer: this.litBuf };
			case 21: return { buffer: this.gbuf };
			case 25: return { buffer: this.veilBuf };
			case 26: return { buffer: this.imageBuf };
			case 28: return this.studio.view;
			case 29: return this.studio.sampler;
			case 30: return this.ground.mapView;
			case 31: return this.ground.mapView;
			case 33: return { buffer: this.ground.placeBuf };
			case 34: return { buffer: this.ground.stationaryHits(Boolean(this.state?.motionSpan)) };
			case 32: return this.seedView();
			case 40: return { buffer: this.roundBuf };
			case 41: return { buffer: this.todoBuf };
			case 42: return { buffer: this.leftBuf };
			case 49: return { buffer: this.flayBuf };
			case 50: return { buffer: this.fmemBuf };
			case 52: return { buffer: this.fatomBuf };
			case 54: return { buffer: this.fargsBuf };
			case 55: return { buffer: this.liveBuf };
			default: throw new Error(`Unknown binding ${binding}`);
		}
	}
	/** Per band (4 u32): [eyeUnfin, lampUnfin, eyeUsed|overflow, lampUsed|overflow]. */
	async readStats(bands) {
		const enc = this.device.createCommandEncoder({ label: "stat-read" });
		enc.copyBufferToBuffer(this.statBuf, 0, this.statRead, 0, bands * 16);
		this.device.queue.submit([enc.finish()]);
		return this.mapWords(this.statRead, bands * 16);
	}
	/** The parts that kept a resting picture from being drawn whole: none, once one is (`WebGpuPlayer.create`'s `onUndrawn`). */
	setUndrawn(_instances) {}
	/**
	* Which parts the pixels of `bands` (a resting picture's, `w` wide, given up on) wait on, read back once per such view
	* and not awaited by a frame; left be where the view has changed since `epoch`, as its own picture asks again.
	*/
	async findUndrawn(bands, w, epoch) {
		const found = /* @__PURE__ */ new Set();
		const gen = this.generation;
		const gbuf = this.gbuf;
		const same = () => !this.stale(gen) && this.dirtyEpoch === epoch && this.gbuf === gbuf;
		const most = Math.max(1, Math.floor(UNDRAWN_READ_BYTES / (w * 32)));
		const bytes = w * 32 * Math.min(most, Math.max(0, ...bands.map((b) => b[1])));
		const read = bytes > 0 ? this.device.createBuffer({
			label: "undrawn-read",
			size: bytes,
			usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
		}) : null;
		try {
			for (const [y0, rows] of read ? bands : []) for (let y = y0; y < y0 + rows; y += most) {
				if (!same()) return;
				const size = w * 32 * Math.min(most, y0 + rows - y);
				const enc = this.device.createCommandEncoder({ label: "undrawn-read" });
				enc.copyBufferToBuffer(gbuf, y * w * 32, read, 0, size);
				this.device.queue.submit([enc.finish()]);
				waitsOn(await this.mapWords(read, size), found);
			}
			if (same()) this.setUndrawn([...found].sort((a, b) => a - b));
		} catch {} finally {
			read?.destroy();
		}
	}
	/** The first `bytes` of `buf` (MAP_READ), once the GPU is done with them. */
	async mapWords(buf, bytes) {
		await buf.mapAsync(GPUMapMode.READ, 0, bytes);
		try {
			return new Uint32Array(buf.getMappedRange(0, bytes).slice(0));
		} finally {
			buf.unmap();
		}
	}
	bindPass(p) {
		p.group = this.device.createBindGroup({
			...p.label ? { label: p.label } : {},
			layout: p.pipeline.getBindGroupLayout(0),
			entries: p.bindings.map((b) => ({
				binding: b,
				resource: this.bufferEntry(b)
			}))
		});
	}
	rebindAll(keepHistory = false) {
		for (const p of allPasses(this.passes)) this.bindPass(p);
		this.aoFilters.bind(this.gbuf, this.todoBuf);
		this.seedGroup = null;
		this.display.unbind();
		this.arrows.unbind();
		if (!keepHistory) this.histValid = false;
	}
	/** Where the tables' trees, instance records and looks begin. */
	useTables(tables) {
		this.roots = tables.roots;
		this.irecAt = tables.irecAt;
		this.looksAt = tables.looksAt;
	}
	uploadTables(tables) {
		this.useTables(tables);
		this.seedFrom = null;
		if (!this.tablesBuf || tables.words.byteLength > this.tablesCapBytes) {
			this.tablesCapBytes = Math.max(tables.words.byteLength * 2, 1024);
			this.tablesBuf?.destroy();
			this.tablesBuf = this.storageBuf("tables", this.tablesCapBytes);
			this.device.queue.writeBuffer(this.tablesBuf, 0, tables.words);
			this.rebindAll();
		} else this.device.queue.writeBuffer(this.tablesBuf, 0, tables.words);
	}
	/** The temporal body guesses texture (binding 32), grown to `w` x `h`: whether made again. */
	ensureSeedTexture(w, h) {
		const [hw, hh] = this.seedTex?.size ?? [0, 0];
		if (this.seedTex && w <= hw && h <= hh) return false;
		this.seedTex?.tex.destroy();
		const size = [Math.max(hw, w, 1), Math.max(hh, h, 1)];
		const tex = this.device.createTexture({
			label: "seeds",
			size,
			format: "r32uint",
			usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
		});
		this.seedTex = {
			size,
			tex,
			view: tex.createView()
		};
		this.seedGroup = null;
		return true;
	}
	seedView() {
		this.ensureSeedTexture(1, 1);
		return this.seedTex.view;
	}
	/** The frame's buffers the composite reads. */
	displaySources() {
		return {
			imageBuf: this.imageBuf,
			gbuf: this.gbuf,
			veilBuf: this.veilBuf,
			selectedBuf: this.selectedBuf,
			motionBuf: this.motionBuf
		};
	}
	/** The canvas's aspect. */
	aspect() {
		return Math.max(this.canvas.width, 1) / Math.max(this.canvas.height, 1);
	}
	/** Start again at a whole frame, even if only its overlays changed. */
	restartSamples() {
		this.dirty = true;
		this.restSample = 0;
		this.hiResTiles = [];
		this.hiResTileIdx = 0;
		this.hiResValid = false;
		this.requestFrame?.();
	}
	/** Release the pointer's grace period without cutting short a scrub, zoom or resize. */
	endDrag() {
		this.lastMoveAt = Math.min(this.lastMoveAt, this.lastNonDragAt);
	}
	markDirty(moving = true) {
		this.pickEpoch++;
		if (moving) {
			this.lastMoveAt = performance.now();
			if (moving !== "drag") this.lastNonDragAt = this.lastMoveAt;
		}
		this.invalidateShading();
	}
	/** Redraw even if a frame is in flight. A light becoming ready cannot move a surface. */
	invalidateShading() {
		this.restartSamples();
		this.dirtyEpoch++;
		this.overflowBandRows = 0;
		this.restEyeFloor = 0;
		this.restLampFloor = 0;
	}
	/**
	* The interpreter's picture is sharpened from here, not left as it is. (All of it due again, for one that takes more than
	* half a second counts as settled, however small: `endFrame`, of this frame too if one is being drawn.)
	*/
	endPreviewHold() {
		if (!this.previewHeld) return;
		this.previewHeld = false;
		this.invalidateShading();
	}
	/** Draw moving pictures at `next` from now; false where already. */
	resolveQuality(next) {
		if (next === this.resolvedQuality) return false;
		this.resolvedQuality = next;
		this.auto.restart();
		const q = QUALITY[next];
		this.movingScale = Math.min(1, Math.max(q.floor, this.movingScale));
		this.smoothMs = Math.min(this.smoothMs, q.fitMs);
		this.markDirty(false);
		this.ensureAo();
		this.onQualityChange?.({
			tier: this.quality,
			resolved: next
		});
		return true;
	}
	/** AO is drawn: as `setAo` asked, else as the quality draws it. */
	get aoEnabled() {
		return this.aoOverride ?? QUALITY[this.resolvedQuality].ao;
	}
	/** RCAS strength for a picture drawn `srcW` x `srcH` and shown on the canvas (quality.ts `rcasOf`). */
	rcasFor(srcW, srcH) {
		return rcasOf(QUALITY[this.resolvedQuality], this.canvas.width, this.canvas.height, srcW, srcH);
	}
	uploadMoments(moments) {
		this.liveDirty = true;
		if (!this.state || !moments) return;
		const m = this.state.bundle.manifest;
		if (m.moment_words <= 0) return;
		if (moments.length > m.moment_words) throw new Error("Motion exceeds the scene moment table");
		const start = m.moment_at;
		const end = start + moments.length;
		const split = this.geoSplit;
		if (start < split) {
			const loLen = Math.min(end, split) - start;
			this.device.queue.writeBuffer(this.geoBuf, start * 4, moments.subarray(0, loLen));
		}
		if (end > split && this.geoHiTex && this.geoHiWords) writeGeoHi(this.device, this.geoHiTex, this.geoHiWords, Math.max(0, start - split), moments.subarray(Math.max(0, split - start)));
	}
	setTime(t) {
		if (!this.state) {
			if (Number.isFinite(t)) this.time = t;
			return;
		}
		this.time = t;
		const { moments, moved } = this.state.setTime(t);
		if (moments) this.pendingMoments = moments;
		if (moved) {
			this.motionDirty = true;
			this.timeMotionDirty = true;
			if (!this.state.bundle.manifest.motion || !this.state.deformingInstances()) this.histValid = false;
		}
		if (moved || moments) {
			this.lastTimedAt = performance.now();
			this.markDirty(!this.playing);
		}
	}
	/** Waits for the in-flight frames on the GPU till at most `keep` remain (and async rest checks when draining to 0). */
	async flushPendingWork(keep = 0) {
		while (this.pendingWork.length > keep) await this.pendingWork[0];
		if (keep === 0 && this.restStatPending) while (this.restStatPending.length > 0) await this.restStatPending[0];
	}
	/** Destroys `res` once the moving frames on the GPU are done with it. */
	retire(res) {
		if (!res) return;
		const last = this.pendingWork[this.pendingWork.length - 1];
		if (last) last.finally(() => res.destroy());
		else res.destroy();
	}
};
// ../viewport/web/src/renderer/passes.ts
/** The passes a frame is encoded with, from the GPU state (`RendererResources`). */
var RendererPasses = class extends RendererResources {
	/** The display composited again now, or after the frame being made. */
	recomposite() {
		if (this.inFlight) this.pendingComposite = true;
		else this.redrawCompositeOnly();
	}
	/** The display's camera-dependent overlays over its first `tw` x `th`: a sim overlay's, and the arrows. */
	drawOverlays(enc, tw, th, v) {
		const { dispTex, dispTexSize } = this.display;
		if (!dispTex || !this.gbuf || !this.veilBuf) return;
		if (this.simOverlay.hasPostOverlay()) this.simOverlay.encode(enc, dispTex, dispTexSize, tw, th, this.camBuf, this.litBuf, this.gbuf, this.veilBuf, v.eye, v.r, v.u, v.f0, v.lensScale, v.aspect, v.srcW, v.srcH, v.jx, v.jy, STUDIO_PRESETS[this.presetIndex].dark, performance.now() * .001, this.lastOrthoDistance);
		if (this.arrows.all.length > 0) this.arrows.encode(enc, dispTex, dispTexSize, this.gbuf, tw, th, v, this.lastOrthoDistance);
	}
	/** The last picture composited again (a selection, arrows or an overlay changed), and shown. */
	redrawCompositeOnly() {
		if (this.hiResGbufDirty) {
			this.restartSamples();
			return;
		}
		if (!this.gbufState) return;
		const d = this.display;
		const [texW, texH] = d.dispTexSize;
		if (this.inFlight || this.pendingWork.length > 0 || !texW || !texH || !this.renderW || !this.renderH || !this.dispW || !this.dispH || !d.dispGroups || !d.blitGroup) {
			if (this.pendingWork.length > 0 && !this.inFlight) this.pendingComposite = true;
			return;
		}
		const tw = Math.min(this.dispW, texW);
		const th = Math.min(this.dispH, texH);
		const camPose = this.lastRenderPose ?? this.pose;
		const [r, u, f0] = poseAxes(camPose);
		const lensScale = getLensScale();
		const aspect = this.lastRenderAspect > 0 ? this.lastRenderAspect : this.aspect();
		const [jx, jy] = this.lastJitter;
		d.writeDisplay({
			srcW: this.renderW,
			srcH: this.renderH,
			dstW: tw,
			dstH: th,
			flags: (this.histValid ? 8 | (this.movingFrame ? 1 : 0) : 0) | 128,
			selectedInst: this.selectedInst,
			selectedCount: this.selectedCount,
			cam: {
				eye: camPose.eye,
				r,
				u,
				f0,
				scale: lensScale,
				aspect
			},
			prev: this.prevCam,
			floorZ: this.floorZ,
			sceneEps: 2e-5 * this.radius,
			jx,
			jy,
			texW,
			texH,
			sumAt: this.roomPixels
		});
		d.writeBlit(tw, th, texW, texH, this.rcasFor(this.renderW, this.renderH));
		const enc = this.device.createCommandEncoder();
		const cp = enc.beginComputePass();
		cp.setPipeline(d.dispPipe);
		cp.setBindGroup(0, d.dispGroups[this.histIdx]);
		cp.dispatchWorkgroups(Math.ceil(tw / 8), Math.ceil(th / 8), 1);
		cp.end();
		this.drawOverlays(enc, tw, th, {
			eye: camPose.eye,
			r,
			u,
			f0,
			lensScale,
			aspect,
			srcW: this.renderW,
			srcH: this.renderH,
			jx,
			jy
		});
		d.present(enc, d.blitGroup);
		this.device.queue.submit([enc.finish()]);
		d.shownTex = d.dispTex;
	}
	/**
	* A moving frame's counts, copied to `movingStatRead` (each band's [eyeUnfin, lampUnfin, eyeUsed, lampUsed];
	* `bands` null: a frame in one submission, both counts of unfinished pixels in the first), read once the GPU is done and never awaited by a frame, which `ran` so many rounds. None is copied in again till this one is read (`movingStatBusy`).
	*/
	readMovingStats(bands, gen, ran) {
		const bytes = (bands ?? 1) * 16;
		const buf = this.movingStatRead;
		this.movingStatBusy = true;
		this.mapWords(buf, bytes).then((v) => {
			if (this.stale(gen)) return;
			let unfinished = 0;
			let overflowed = false;
			if (bands === null) unfinished = v[0] ?? 0;
			else for (let b = 0; b < bands; b++) {
				unfinished += v[4 * b] ?? 0;
				overflowed ||= ((v[4 * b + 2] ?? 0) & 0x80000000) !== 0;
			}
			const used = (at) => v.reduce((most, x, i) => i % 4 === at ? Math.max(most, x & 255) : most, 1);
			this.eyeBusy = used(2);
			this.lampBusy = used(3);
			if (this.unasked) {
				const next = (took, rounds) => took > rounds ? moreRounds(rounds) : Math.min(128, took + 1);
				this.unasked = {
					eye: next(used(2), ran.eyeRounds),
					lamp: ran.lampRounds > 0 ? next(used(3), ran.lampRounds) : 0
				};
			}
			this.noteMovingStats(unfinished, overflowed);
		}).catch(() => {}).finally(() => {
			this.movingStatBusy = false;
		});
	}
	/** Next free ring slot for a pipelined resting sample's unfinished-pixel readback, or -1 if both are busy. */
	takeRestStatSlot() {
		for (let i = 0; i < 2; i++) {
			const slot = this.restStatSlot + i & 1;
			if (!this.restStatBusy[slot]) {
				this.restStatSlot = 1 - slot;
				return slot;
			}
		}
		return -1;
	}
	/**
	* Unawaited unfinished-pixel check for a pipelined resting sample (2..16): in the rare event a
	* sub-pixel jitter hits an extra formula round or overflows `fbox`, bumps rounds / caps band rows
	* and restarts the settle cleanly (`shade.wgsl` never adds unfinished pixels into `sum`).
	*/
	readRestStats(slot, gen, startEpoch, eyeRounds, lampRounds, rows) {
		const eyeShort = eyeRounds < 128;
		const lampShort = lampRounds < 128;
		const buf = this.restStatRead[slot];
		this.restStatBusy[slot] = true;
		const job = this.mapWords(buf, 4).then((v) => {
			if (this.stale(gen)) return;
			if ((v[0] ?? 0) === 0 || this.restStuck) return;
			const nextEyeFloor = eyeShort ? moreRounds(eyeRounds) : this.restEyeFloor;
			const nextLampFloor = lampShort ? moreRounds(lampRounds) : this.restLampFloor;
			const nextOverflowRows = !eyeShort && !lampShort && rows >= 16 && this.dirtyEpoch === startEpoch ? Math.min(this.overflowBandRows || rows, rows + 1 >> 1) : this.overflowBandRows;
			if (eyeShort) this.eyeRounds = nextEyeFloor;
			if (lampShort) this.lampRounds = nextLampFloor;
			if (this.dirtyEpoch === startEpoch) {
				this.markDirty(false);
				this.restEyeFloor = nextEyeFloor;
				this.restLampFloor = nextLampFloor;
				this.overflowBandRows = nextOverflowRows;
			}
		}).catch(() => {}).finally(() => {
			this.restStatBusy[slot] = false;
			const at = this.restStatPending.indexOf(job);
			if (at >= 0) this.restStatPending.splice(at, 1);
		});
		this.restStatPending.push(job);
	}
	/**
	* What a moving frame's eye left: a real tear or box-pool overflow (at least 0.02% of pixels,
	* clamped to [64, 256] px, e.g. flying inside a belt where pixels wait on its formula) holds
	* eye rounds up to FORMULA_ROUNDS for MOVING_OVERFLOW_HOLD moving frames, whatever the quality's
	* cap; isolated grazing edge pixels (< 64 px) are filled cleanly by TSR without paying 8-round
	* dispatch overhead. Clean frames count down and restore the scene's settled round count.
	*/
	noteMovingStats(unfinished, overflowed) {
		if (unfinished >= Math.min(256, Math.max(64, Math.floor(this.renderW * this.renderH * 2e-4))) || overflowed) {
			this.movingOverflowHold = 30;
			this.movingEyeRounds = 8;
		} else if (this.movingOverflowHold > 0) {
			this.movingOverflowHold--;
			if (this.movingOverflowHold === 0) this.movingEyeRounds = Math.min(this.movingEyeRounds, this.eyeRounds);
		}
	}
	/**
	* A moving frame took `frameMs` at `renderedScale`, drawn at quality `tier`: the next moving
	* frame's scale (quality.ts `fitMovingScale`), and (`judge`, `auto`) its say in the quality.
	* `isGpuTime`: `frameMs` comes from hardware `timestamp-query`. `ghostLog`: the blocks its ghosts were traced in (null: no
	* say in them), `ghostPart` their part of its time: not measured (no `timestamp-query`), they stay as they are, a pixel each.
	*/
	adaptMovingScale(frameMs, renderedScale, tier = this.resolvedQuality, judge = true, isGpuTime = false, ghostLog = null, ghostPart = null) {
		const current = tier === this.resolvedQuality;
		const at = {
			scale: this.movingScale,
			smoothMs: this.smoothMs,
			spikeHeld: this.spikeHeld
		};
		const fit = fitMovingScale(QUALITY[tier], at, frameMs, renderedScale, isGpuTime, this.auto.survival && current);
		this.movingScale = fit.scale;
		this.smoothMs = fit.smoothMs;
		this.spikeHeld = fit.spikeHeld;
		if (fit.judged && judge && this.quality === "auto" && current) {
			const to = this.auto.judge(this.resolvedQuality, this.movingScale, this.smoothMs, Boolean(ghostLog));
			if (to) {
				this.resolveQuality(to);
				return;
			}
		}
		if (fit.judged && judge && current && ghostPart !== null && ghostLog === this.grain.log) {
			const s = this.grain.judge(QUALITY[tier], this.movingScale, this.smoothMs, ghostPart);
			if (s !== null) this.movingScale = Math.max(QUALITY[tier].floor, Math.floor(s * 20 + 1e-6) / 20);
		}
	}
	/** Waits (under `step()`'s `inFlight` lock) till at most `keep` frames are on the GPU: false if the player changed or `idle()` is waiting. */
	async waitFrames(keep) {
		if (this.pendingWork.length <= keep) return !(this.idlePending > 0);
		const gen0 = this.generation;
		await this.flushPendingWork(keep);
		return !(this.stale(gen0) || !this.state || !this.passes.eye || !this.passes.shade || this.pickPending || this.idlePending > 0);
	}
	applyFraming({ eye, yaw, pitch, center, radius }) {
		this.pose = {
			eye,
			yaw,
			pitch
		};
		this.center = center;
		this.radius = radius;
	}
	/** The camera zoomed by `k` about `point`, its target with it. */
	zoomBy(point, k) {
		const m = this.state?.bundle.manifest;
		const span = m ? Math.hypot(m.hi[0] - m.lo[0], m.hi[1] - m.lo[1], m.hi[2] - m.lo[2]) : NaN;
		const known = Number.isFinite(span);
		const middle = known ? [
			.5 * (m.lo[0] + m.hi[0]),
			.5 * (m.lo[1] + m.hi[1]),
			.5 * (m.lo[2] + m.hi[2])
		] : this.center;
		const far = 16 * Math.max(this.radius, known ? .5 * span : 0);
		const to = zoomAbout(this.pose, this.center, point, k, middle, far);
		this.pose = to.pose;
		this.center = to.center;
	}
	/** Looks up the surface under `zoomAt` in the picture drawn (`WebGpuPlayer`). */
	findZoomSurface() {}
	/** Smooth wheel zoom and view flights, `dtSec` on: whether the camera moved. */
	glide(dtSec) {
		let gliding = false;
		if (this.zoomLeft !== 0 && dtSec > 0) {
			let take = this.zoomLeft * (1 - Math.exp(-dtSec / .045));
			let rest = this.zoomLeft - take;
			if (Math.abs(rest) < .002) {
				take = this.zoomLeft;
				rest = 0;
			}
			this.findZoomSurface();
			this.zoomBy(this.zoomAt?.point ?? this.center, Math.exp(take));
			this.zoomLeft = rest;
			this.markDirty(true);
			gliding = true;
		}
		if (this.fly && dtSec > 0) {
			this.fly.t += dtSec;
			const s = Math.min(this.fly.t / .25, 1);
			this.applyFraming(towardPose(this.fly.from, this.fly.to, s * s * (3 - 2 * s)));
			if (s >= 1) this.fly = null;
			this.markDirty(false);
			gliding ||= s < 1;
		}
		return gliding;
	}
	/** The moments, tables and instances on the GPU brought up to the scene's (a time set, overrides changed). */
	syncScene(state) {
		if (this.groundDirty || this.overridesDirty || this.dirtyOverrideInsts.size) this.ground.forgetHits();
		if (this.timeMotionDirty) this.liveDirty = true;
		if (this.pendingMoments) {
			const moments = this.pendingMoments;
			this.pendingMoments = null;
			this.uploadMoments(moments);
			this.groundDirty = true;
		}
		if (this.overridesDirty) {
			this.overridesDirty = false;
			this.motionDirty = false;
			this.timeMotionDirty = false;
			this.dirtyOverrideInsts.clear();
			this.uploadTables(state.buildTables(state.rebuildInstances()));
			this.seedFrom = null;
			this.groundDirty = true;
		} else if (this.motionDirty) {
			this.motionDirty = false;
			const extra = this.dirtyOverrideInsts.size > 0 ? Array.from(this.dirtyOverrideInsts) : void 0;
			const tables = state.refitTables(extra, { includeMoving: this.timeMotionDirty || !extra });
			this.timeMotionDirty = false;
			this.dirtyOverrideInsts.clear();
			if (tables.full || !this.tablesBuf || tables.words.byteLength > this.tablesCapBytes) this.uploadTables(tables);
			else {
				this.useTables(tables);
				this.device.queue.writeBuffer(this.tablesBuf, 0, tables.words, 0, tables.tlasWordLen);
			}
			this.groundDirty = true;
		}
	}
	/** Release pixel storage at a quarter of its area. Size for the canvas, independent of
	* moving scale, and any extra entries for ghost blocks in a narrow view. */
	fitPixelBuffers(f) {
		if (f.tile || f.sample > 1) return;
		const held = this.gbuf.size / 32;
		const traced = f.w * f.h + (f.ghostLog ? blocksOf(f.ghostLog, f.w, f.h) : 0);
		const need = Math.min(this.roomPixels, Math.max(64, f.cw * f.ch, traced));
		if (need <= held && 4 * need > held) return;
		if (f.seed) {
			const enc = this.device.createCommandEncoder();
			this.encodeSeed(f, enc);
			this.device.queue.submit([f.fe.finish(enc)]);
		}
		const alloc = need <= held ? need : Math.min(this.roomPixels, Math.max(need, 2 * held));
		this.allocatePixels(alloc, this.roomPixels);
		this.rebindAll(true);
		this.display.ensure(f.tw, f.th, QUALITY[f.tier].displayPixels, this.displaySources());
		f.dispGroup = this.display.dispGroups[this.histIdx];
	}
	/** Temporal guesses (reproj_seed.wgsl), encoded once before the first band's eye overwrites `gbuf`. */
	encodeSeed(f, enc) {
		f.seed = false;
		this.seedGroup ??= this.device.createBindGroup({
			layout: this.seedPipe.getBindGroupLayout(0),
			entries: [
				{
					binding: 0,
					resource: { buffer: this.camBuf }
				},
				{
					binding: 1,
					resource: { buffer: this.seedCamBuf }
				},
				{
					binding: 2,
					resource: { buffer: this.gbuf }
				},
				{
					binding: 3,
					resource: this.seedTex.view
				},
				{
					binding: 4,
					resource: { buffer: this.imageBuf }
				}
			]
		});
		const cp = f.fe.begin(enc, "seed");
		cp.setPipeline(this.seedPipe);
		cp.setBindGroup(0, this.seedGroup);
		cp.dispatchWorkgroups(f.w8, f.h8, 1);
		f.fe.done(cp);
	}
	/** `left`'s unfinished count and, with formulas, the rounds used, copied into `stat` at byte `at` (and `at` + 8). */
	copyStat(f, enc, at) {
		f.fe.end();
		enc.copyBufferToBuffer(this.leftBuf, 52, this.statBuf, at, 4);
		if (this.passes.formula) enc.copyBufferToBuffer(this.fatomBuf, 40, this.statBuf, at + 8, 4);
	}
	/** One band's `rows` traced: the eye, the clear walls, the lamp (`stat`: its 16-byte slot for the counts, or none; `told`: the eye's rounds used alone, for `readMovingStats`). */
	traceBand(f, enc, rows, stat, told = false) {
		const { fe } = f;
		const p = this.passes;
		const gy = Math.ceil(rows / 8);
		if (f.seed) this.encodeSeed(f, enc);
		fe.clear(enc, p, "frame", this.leftBuf, this.fatomBuf);
		this.encodeLive(fe, enc);
		fe.pass(enc, f.movingEye ? p.eyeFast : p.eye, f.w8, gy, "eye");
		if (f.eyeRounds > 0) fe.formulaRounds(enc, p, false, f.eyeRounds, f.movingEye, f.moving ? this.eyeBusy : f.eyeRounds);
		if (stat !== null) this.copyStat(f, enc, stat * 16);
		if (told) {
			fe.end();
			enc.copyBufferToBuffer(this.fatomBuf, 40, this.movingStatRead, 8, 4);
		}
		this.encodeSheets(fe, enc, f.moving, f.ghostLog ? p.veilFill : null);
		if (f.shadows && f.moving && !f.fullResShadows && p.lampFast) {
			const parkedQuads = p.formula !== null && f.lampRounds > 0;
			if (parkedQuads) fe.clear(enc, p, "fatom", this.leftBuf, this.fatomBuf);
			fe.pass(enc, p.lampFast, Math.ceil(Math.ceil(f.w / 2) / 8), Math.ceil(Math.ceil(rows / 2) / 8), "lamp");
			if (parkedQuads) fe.formulaRounds(enc, p, true, f.lampRounds, f.moving, this.lampBusy);
		} else if (f.shadows) {
			if (p.formula) fe.clear(enc, p, "fatom", this.leftBuf, this.fatomBuf);
			fe.pass(enc, p.lamp, f.w8, gy, "lamp");
			if (f.lampRounds > 0) fe.formulaRounds(enc, p, true, f.lampRounds, f.moving, f.moving ? this.lampBusy : f.lampRounds);
		}
		if (stat !== null) this.copyStat(f, enc, stat * 16 + 4);
	}
	/** The clear walls' pass, where there are any: overrides' looks (`blocks`: a pixel a block of those traced), else the moving or resting sheets. */
	encodeSheets(fe, enc, moving, blocks = null) {
		const p = this.passes;
		if (this.roots[1] === 0xffffffff) return;
		if (this.state.hasAppearanceOverrides() && p.sheetsOverride !== null) {
			const fast = moving && p.sheetsOverrideFast !== null;
			fe.sheets(enc, p.planSheets, fast ? p.sheetsOverrideFast : p.sheetsOverride, p.planOverrideLeft, fast ? p.sheetsOverrideLeftFast : p.sheetsOverrideLeft, blocks);
		} else if (moving && p.sheetsFast) fe.sheets(enc, p.planSheets, p.sheetsFast, p.planPaint, p.sheetsFastPaint);
		else if (p.sheets) fe.sheets(enc, p.planSheets, p.sheets, p.planPaint, p.sheetsPaint);
	}
	/** The display composited again, if asked for while generation `gen`'s frame was being made. */
	compositeIfPending(gen) {
		if (this.pendingComposite && !this.inFlight && !this.stale(gen)) {
			this.pendingComposite = false;
			this.redrawCompositeOnly();
		}
	}
	/** After the bands: AO, the shade, a scalar overlay, the composite (into the TSR target, or a native tile), and the overlays. */
	post(f, enc) {
		const { fe } = f;
		const p = this.passes;
		const w16 = Math.ceil(f.w / 16);
		if (f.doAo && f.moving && p.aoFast) {
			fe.pass(enc, p.aoFast, Math.ceil(Math.ceil(f.w / 2) / 8), Math.ceil(Math.ceil(f.h / 2) / 8), "ao");
			this.aoFilters.encode(fe, enc, true, w16, f.h8);
		} else if (f.doAo && p.ao) {
			fe.pass(enc, p.ao, f.w8, f.h8, "ao");
			this.aoFilters.encode(fe, enc, false, w16, f.h8);
		}
		const withAo = f.doAo ? 1 : 0;
		if (p.shadePaint) fe.clear(enc, p, "painted", this.leftBuf, this.fatomBuf);
		fe.pass(enc, p.shade[withAo], f.w8, f.h8, "shade");
		if (p.shadePaint && p.planPaint) fe.shadePaint(enc, p.planPaint, p.shadePaint[withAo]);
		if (this.simOverlay.hasScalar() && this.imageBuf && this.gbuf && this.veilBuf) {
			fe.end();
			this.simOverlay.encodeScalar(enc, this.camBuf, this.litBuf, this.gbuf, this.veilBuf, this.imageBuf, this.roomPixels, f.w, f.h);
		}
		const cp = fe.begin(enc, "composite");
		cp.setPipeline(this.display.dispPipe);
		cp.setBindGroup(0, f.dispGroup);
		cp.dispatchWorkgroups(Math.ceil((f.tile ? f.tile.w : f.tw) / 8), Math.ceil((f.tile ? f.tile.h : f.th) / 8), 1);
		fe.done(cp);
		fe.end();
		if (!f.tile) this.drawOverlays(enc, f.tw, f.th, f.view);
	}
	/**
	* Pass 7: the picture blitted to the canvas (`endTs`: the frame's timed span ends with it). False,
	* nothing drawn, for a native tile but the last: the settled picture stays shown, then the whole
	* native one is swapped in at once.
	*/
	present(f, enc, endTs) {
		f.fe.end();
		if (f.tile && (!f.tile.last || this.pendingComposite)) return false;
		const d = this.display;
		const other = 1 - this.histIdx;
		d.present(enc, f.tile ? d.hiResBlitGroup : f.writeOut ? d.blitGroup : d.histBlitGroups[other], "blit", endTs);
		d.shownTex = f.tile ? d.hiResTex : f.writeOut ? d.dispTex : d.histTex[other];
		if (d.hiResTex && !f.tile && 4 * f.cw * f.ch <= d.hiResTexSize[0] * d.hiResTexSize[1]) d.dropHiRes();
		return true;
	}
	/** `round` (`packRound`) for `rows` rows from `y0` of `frame`. */
	writeRound(frame, y0, rows) {
		this.device.queue.writeBuffer(this.roundBuf, 0, packRound(y0, rows, frame));
	}
};
// ../viewport/web/src/renderer/types.ts
/** `w` x `h` scaled down to at most `most` pixels. */
function fitPixels(w, h, most) {
	if (w * h <= most) return [w, h];
	const fit = Math.sqrt(most / (w * h));
	return [Math.max(1, Math.floor(w * fit)), Math.max(1, Math.floor(h * fit))];
}
// ../viewport/web/src/renderer/plan.ts
/** A frame planned before any of it is encoded (`Renderer`, draw.ts, draws it). */
var RendererPlan = class extends RendererPasses {
	uploadedEye = null;
	scatter = null;
	/** On a new scene or delta the instance buffer, its contents or its active length may have changed. */
	resetEye() {
		this.uploadedEye = null;
		this.scatter?.buffer.destroy();
		this.scatter = null;
	}
	prepareEye(state) {
		this.resetEye();
		const n = state.instances.length;
		if (n < 32768 || Math.ceil(n / 64) > this.device.limits.maxComputeWorkgroupsPerDimension) return;
		this.pipes.compute("update-eye", "update_eye", eye_update_default).then((pipe) => {
			if (this.destroyed || this.state !== state) return;
			const words = new Float32Array(n * 6);
			const buffer = this.storageBuf("eye-origins", words.byteLength);
			const group = this.device.createBindGroup({
				layout: pipe.getBindGroupLayout(0),
				entries: [{
					binding: 0,
					resource: { buffer }
				}, {
					binding: 1,
					resource: { buffer: this.instBuf }
				}]
			});
			this.scatter = {
				pipe,
				group,
				buffer,
				words
			};
		}).catch((e) => console.warn("[update-eye] using full instance uploads", e));
	}
	writeEye(state, eye) {
		const prev = this.uploadedEye;
		const scatter = this.scatter;
		if (prev && scatter) {
			if (eye.every((v, k) => Object.is(v, prev[k]))) return;
			state.setEye(eye, scatter.words);
			this.device.queue.writeBuffer(scatter.buffer, 0, scatter.words);
			const enc = this.device.createCommandEncoder();
			const pass = enc.beginComputePass({ label: "update-eye" });
			pass.setPipeline(scatter.pipe);
			pass.setBindGroup(0, scatter.group);
			pass.dispatchWorkgroups(Math.ceil(state.instances.length / 64));
			pass.end();
			this.device.queue.submit([enc.finish()]);
		} else {
			state.setEye(eye);
			this.device.queue.writeBuffer(this.instBuf, 0, state.instWords);
		}
		this.uploadedEye = eye;
	}
	/** The pixels a picture at scale 1 is drawn of, at most: fewer moving, where an interpreter draws it in bands. */
	mostPixels(moving) {
		const most = this.maxRenderPixels();
		return moving && this.usingInterp && this.rowsPerBand > 0 ? Math.min(most, 48e4) : most;
	}
	/**
	* A frame's decisions, before anything of it is encoded: its sizes and targets, its camera and
	* jitter, the uniforms its passes read (written), its formulas' rounds and its LOD.
	*/
	planFrame(state, isMoving, stepMovingScale) {
		const m = state.bundle.manifest;
		const startEpoch = this.dirtyEpoch;
		const tier = this.resolvedQuality;
		const tierSpec = QUALITY[tier];
		const plain = this.passesLate && (this.allHere(isMoving) !== 0 || tierSpec.shadows && !this.lampMade());
		const judgeTier = !this.bgUpgrading && !plain;
		const cw = Math.max(1, this.canvas.width);
		const ch = Math.max(1, this.canvas.height);
		const maxPx = this.mostPixels(isMoving);
		const [baseW, baseH] = fitPixels(cw, ch, maxPx);
		if (this.motionDirty || this.overridesDirty) this.uploadedEye = null;
		this.syncScene(state);
		const bounds = state.hasTransformOverrides() ? state.visibleBounds() : null;
		const floorZ = Math.min(m.lo[2], bounds?.[0][2] ?? m.lo[2]);
		if (floorZ !== this.floorZ) {
			this.floorZ = floorZ;
			this.groundDirty = true;
			this.ground.forgetHits();
			this.seedFrom = null;
		}
		this.ensureFrameBuffers(Math.min(cw * ch, maxPx));
		const placedByOverrides = this.overrideTransformVersion > 0 || state.hasTransformOverrides();
		const motionBytes = state.bundle.manifest.motion || placedByOverrides ? state.xf.length * 4 : 0;
		if (motionBytes > this.motionBuf.size) {
			this.retire(this.motionBuf);
			this.motionBuf = this.storageBuf("rigid-motion", motionBytes);
			this.display.unbind();
		}
		const dispCap = Math.max(64, tierSpec.displayPixels);
		const [dispW, dispH] = fitPixels(cw, ch, dispCap);
		const target = this.display.ensure(Math.max(dispW, baseW), Math.max(dispH, baseH), dispCap, this.displaySources());
		if (target.resized) this.histValid = false;
		const [tw, th] = target.size;
		const [tileW, tileH] = this.display.hiResTexSize;
		if (this.restSample && (baseW !== this.renderW || baseH !== this.renderH) || this.hiResTiles.length && (cw !== tileW || ch !== tileH)) this.restartSamples();
		const wantHiRes = !isMoving && !this.bgUpgrading && this.nativeHiRes && cw * ch > maxPx && this.arrows.all.length === 0 && !this.simOverlay.hasPostOverlay() && !this.dirty && this.restSample >= 1 && this.restPace.least <= 500 && !this.hiResValid && this.display.ensureHiRes(cw, ch, this.displaySources());
		let tile = null;
		if (wantHiRes) {
			if (this.hiResTiles.length === 0) {
				this.hiResTiles = planHiResTiles(cw, ch, this.maxRenderPixels());
				this.hiResTileIdx = 0;
			}
			if (this.hiResTileIdx < this.hiResTiles.length) tile = hiResTileOf(this.hiResTiles[this.hiResTileIdx], cw, ch, this.hiResTileIdx + 1 >= this.hiResTiles.length);
		}
		const bgScale = Math.min(1, Math.sqrt(64e4 / Math.max(baseW * baseH, 1)));
		let ghostLog = isMoving && (this.quality !== "auto" || tier === "performance") && state.ghostsAloneClear && this.roots[1] !== 0xffffffff && this.passes.sheetsOverrideFast !== null && this.passes.veilFill !== null ? this.grain.log : null;
		let scale = isMoving ? Math.min(stepMovingScale, this.bgUpgrading ? bgScale : 1, GhostGrain.MOST[ghostLog ?? 0]) : this.previewHeld ? bgScale : 1;
		const scaled = (side) => Math.min(side, Math.max(64, Math.round(side * scale)));
		let w = tile ? tile.tw : scaled(baseW);
		let h = tile ? tile.th : scaled(baseH);
		if (ghostLog) {
			const most = this.passes.formula && this.fcap > 0 ? Math.floor(this.fcap / w) : h;
			if (Math.min(w, h) < 1 << ghostLog || w * h + blocksOf(ghostLog, w, h) > this.roomPixels || bandRowsFor(this.moved.rest + this.moved.ghosts / GhostGrain.CHEAPER[ghostLog], w, most, false) < h) {
				ghostLog = 0;
				scale = Math.min(scale, tierSpec.floor);
				w = scaled(baseW);
				h = scaled(baseH);
			}
		}
		const sample = tile ? 1 : isMoving || this.previewHeld ? 0 : this.restSample + 1;
		if (!tile) {
			this.renderW = w;
			this.renderH = h;
			this.dispW = tw;
			this.dispH = th;
		}
		this.hiResGbufDirty = tile !== null;
		if (tile !== null) {
			this.seedFrom = null;
			this.seedsLive = false;
		}
		const frameEye = [
			this.pose.eye[0],
			this.pose.eye[1],
			this.pose.eye[2]
		];
		const framePose = {
			eye: frameEye,
			yaw: this.pose.yaw,
			pitch: this.pose.pitch
		};
		const frameTime = this.time;
		const framePreset = this.presetIndex;
		const frameXf = (state.bundle.manifest.motion || placedByOverrides) && state.deformingInstances() ? state.xf.slice() : null;
		const frameXfVersion = this.overrideTransformVersion;
		const [r, u, f0] = poseAxes(framePose);
		const orthoDistance = this.orthographic ? Math.hypot(...frameEye.map((v, i) => v - this.center[i])) : 0;
		if (orthoDistance) for (let i = 0; i < 3; i++) frameEye[i] -= f0[i] * this.radius;
		const useTaa = !orthoDistance && isMoving && !this.bgUpgrading && !tile;
		if (useTaa) this.movingFrame = this.movingFrame + 1 & 0x7fffffff;
		else if (!isMoving) this.movingFrame = 0;
		const [jx, jy] = tile ? [0, 0] : useTaa ? movingJitter(this.movingFrame) : restJitter(sample);
		const baseLensScale = getLensScale();
		const fullAspect = cw / ch;
		if (!tile) {
			this.lastJitter = [jx, jy];
			this.lastRenderPose = framePose;
			this.lastRenderSlice = this.slicePlane;
			this.lastOrthoDistance = orthoDistance;
			this.lastRenderAspect = fullAspect;
		}
		let lensScale = baseLensScale;
		let aspect = fullAspect;
		let sx;
		let sy;
		if (tile) {
			lensScale = baseLensScale * (tile.th / ch);
			aspect = tile.tw / tile.th;
			sx = (2 * (tile.ox + tile.tw * .5) / cw - 1) * fullAspect * baseLensScale;
			sy = (1 - 2 * (tile.oy + tile.th * .5) / ch) * baseLensScale;
		} else {
			sx = 2 * jx / w * aspect * lensScale;
			sy = -2 * jy / h * lensScale;
		}
		const f = [
			f0[0] + r[0] * sx + u[0] * sy,
			f0[1] + r[1] * sx + u[1] * sy,
			f0[2] + r[2] * sx + u[2] * sy
		];
		if (sample <= 1) this.writeEye(state, frameEye);
		const maxDim = this.device.limits.maxTextureDimension2D;
		const seedFrom = this.seedFrom;
		const canSeed = !orthoDistance && (useTaa || !isMoving && !tile && !this.bgUpgrading && state.instances.length >= 1e3) && w <= maxDim && h <= maxDim && seedFrom !== null && seedFrom.root === this.roots[0] && seedFrom.preset === framePreset && f0[0] * seedFrom.f0[0] + f0[1] * seedFrom.f0[1] + f0[2] * seedFrom.f0[2] > .94;
		const seedsMade = canSeed && this.ensureSeedTexture(w, h);
		if (seedsMade) {
			for (const p of [
				this.passes.eye,
				this.passes.eyeFast,
				this.passes.lamp,
				this.passes.lampFast
			]) if (p && p.bindings.includes(32)) this.bindPass(p);
		}
		const keepSeeds = canSeed && !seedsMade && !isMoving && sample >= 2 && this.seedsLive;
		this.seedsLive = canSeed;
		const camBuf = packCam(frameEye, r, u, f, lensScale, aspect, w, h, orthoDistance);
		const camF = new Float32Array(camBuf);
		const shownCam = camBuf.slice(0);
		camF[7] = canSeed ? state.instances.length < 65535 ? 1 : 2 : 0;
		const packedHits = sample === 0 && camF[7] === 1;
		if (packedHits) new Float32Array(shownCam)[7] = this.roomPixels;
		camF[11] = isMoving ? this.movingFrame >> 2 & 3 | (this.movingFrame & 255) + 1 << 2 : 0;
		this.device.queue.writeBuffer(this.camBuf, 0, camBuf);
		if (canSeed) {
			const before = new Float32Array(seedFrom.cam.slice(0));
			for (let k = 0; k < 3; k++) before[k] = seedFrom.eye[k] - frameEye[k];
			before[3] = Math.hypot(this.center[0] - frameEye[0], this.center[1] - frameEye[1], this.center[2] - frameEye[2]);
			before[15] = Number.isFinite(floorZ) ? floorZ - frameEye[2] : 1e30;
			this.device.queue.writeBuffer(this.seedCamBuf, 0, before);
		}
		this.device.queue.writeBuffer(this.layBuf, 0, packLay(m, this.irecAt, this.looksAt, this.roomPixels, this.presetIndex, this.geoSplit));
		const preset = STUDIO_PRESETS[this.presetIndex];
		const az = (this.pose.yaw + preset.sunAz) * Math.PI / 180;
		const el = preset.sunEl * Math.PI / 180;
		const lowPowerMoving = isMoving && this.lowPowerMode === true;
		const passes = this.passes;
		const shadows = tierSpec.shadows && this.lampMade();
		const doAo = this.aoEnabled && !lowPowerMoving && this.roots[0] !== 0xffffffff && Boolean(passes.shade?.[1] && (!passes.shadePaint || passes.shadePaint[1]) && passes.ao && this.aoFilters.bound);
		const flags = (shadows ? 2 : 0) | 773 | (doAo ? AO_FLAG : 0);
		const slice = this.slicePlane;
		this.device.queue.writeBuffer(this.litBuf, 0, packLit({
			sun: softLightDir([
				Math.cos(el) * Math.cos(az),
				Math.cos(el) * Math.sin(az),
				Math.sin(el)
			], sample),
			sunE: preset.sunE,
			sky: preset.skyDiffuse,
			exposure: preset.exposure,
			floorZ,
			center: this.center,
			radius: this.radius,
			flags,
			roots: this.roots,
			sample,
			slice: slice && {
				normal: slice.normal,
				h: (frameEye[0] - slice.origin[0]) * slice.normal[0] + (frameEye[1] - slice.origin[1]) * slice.normal[1] + (frameEye[2] - slice.origin[2]) * slice.normal[2]
			}
		}));
		if (doAo) this.aoFilters.write(w, h);
		const d = this.display;
		const [texW, texH] = d.dispTexSize;
		const prevXf = this.prevXf;
		const sameXf = this.prevCam !== null && this.prevCam.time === frameTime && this.prevCam.xfVersion === frameXfVersion;
		const carried = this.prevCam !== null && !sameXf && frameXf !== null && prevXf !== null && prevXf.length === frameXf.length && frameXf.length * 4 <= this.motionBuf.size;
		const canReproject = useTaa && this.histValid && this.prevCam !== null && this.prevCam.dstW === tw && this.prevCam.dstH === th && (sameXf || carried) && this.prevCam.preset === framePreset;
		const rigidMotion$1 = canReproject && carried;
		if (rigidMotion$1) {
			if (this.motionWords.length !== frameXf.length) this.motionWords = new Float32Array(frameXf.length);
			rigidMotion(prevXf, frameXf, state.deformingInstances(), this.prevCam.eye, frameEye, this.motionWords);
			this.device.queue.writeBuffer(this.motionBuf, 0, this.motionWords);
		}
		const writeOut = this.selectedCount > 0 || this.arrows.all.length > 0 || this.simOverlay.hasPostOverlay();
		d.writeDisplay({
			srcW: w,
			srcH: h,
			dstW: tile ? tile.w : tw,
			dstH: tile ? tile.h : th,
			flags: tile ? 260 : (useTaa ? 1 : 0) | (canReproject ? 2 : 0) | 4 | (rigidMotion$1 ? 32 : 0) | (sample === 0 ? 64 : 0) | (writeOut ? 128 : 0) | (packedHits ? 512 : 0),
			selectedInst: this.selectedInst,
			selectedCount: this.selectedCount,
			cam: {
				eye: frameEye,
				r,
				u,
				f0,
				scale: lensScale,
				aspect
			},
			prev: this.prevCam,
			floorZ,
			sceneEps: 2e-5 * this.radius,
			jx,
			jy,
			texW: tile ? cw : texW,
			texH: tile ? ch : texH,
			sumAt: this.roomPixels,
			tile0: tile ? tile.x0 & 65535 | (tile.y0 & 65535) << 16 : 0,
			tile1: tile ? tile.x0 - tile.ox & 65535 | (tile.y0 - tile.oy & 65535) << 16 : 0
		});
		if (!tile) d.writeBlit(tw, th, texW, texH, this.rcasFor(w, h));
		else if (tile.last) d.writeBlit(cw, ch, cw, ch, 0);
		const gen = this.generation;
		const eyeNearFormula = isMoving && passes.formula !== null && state.eyeNearFormulaBody(frameEye);
		const allRounds = this.movingOverflowHold > 0 || eyeNearFormula;
		const least = (rounds, lately, resting) => lately === void 0 ? rounds : Math.max(rounds, lately || resting);
		const unasked = isMoving ? this.unasked : null;
		const eyeRounds = least(!isMoving ? this.eyeRounds : this.usingInterp ? Math.min(8, Math.max(this.movingEyeRounds, 4)) : eyeNearFormula ? 8 : Math.min(allRounds ? 8 : tierSpec.rounds[1], Math.max(this.movingEyeRounds, tierSpec.rounds[0])), unasked?.eye, this.eyeRounds);
		const lampRounds = !shadows || !passes.formula ? 0 : least(!isMoving ? this.lampRounds : allRounds ? 8 : Math.min(tierSpec.lampRounds[1], Math.max(this.movingLampRounds, tierSpec.lampRounds[0])), unasked?.lamp, this.lampRounds);
		const nInst = state.instances.length;
		const lodPx = this.lodMode !== "auto" ? tile ? 0 : this.lodMode : !isMoving ? 0 : nInst >= 4e4 ? 4 : nInst >= 4e3 ? 2.5 : nInst >= 128 ? lowPowerMoving || stepMovingScale <= .65 ? 1.5 : 1 : 0;
		const lodRad = !orthoDistance && lodPx > 0 ? lodPx * 2 * lensScale / Math.max(h, 1) : 0;
		this.lastLodRad = lodRad;
		const thinGlass = tierSpec.oneLayerGlass || state.shellContext;
		const roundSpare = (sample === 0 ? ROUND_FAST_CROSS : 0) | (thinGlass ? ROUND_ONE_LAYER : 0) | (ghostLog ? roundBlocks(ghostLog, this.movingFrame) : 0) | this.allHere(isMoving);
		return {
			gen,
			startEpoch,
			tier,
			judgeTier,
			scale,
			sample,
			cw,
			ch,
			time: frameTime,
			preset: framePreset,
			xf: frameXf,
			xfVersion: frameXfVersion,
			shownCam,
			roundSpare,
			ghostLog,
			lodRad,
			pipelined: false,
			fe: new FrameEncoder(this.timer, this.fargsBuf, !this.timer.profiling),
			w,
			h,
			w8: Math.ceil(w / 8),
			h8: Math.ceil(h / 8),
			moving: isMoving,
			movingEye: isMoving && passes.eyeFast !== null,
			shadows,
			fullResShadows: tierSpec.fullResShadows,
			doAo,
			eyeRounds,
			lampRounds,
			seed: canSeed && !keepSeeds,
			tile,
			tw,
			th,
			dispGroup: tile ? d.hiResDispGroup : d.dispGroups[this.histIdx],
			writeOut,
			pose: framePose,
			view: {
				eye: frameEye,
				r,
				u,
				f0,
				lensScale,
				aspect,
				srcW: w,
				srcH: h,
				jx,
				jy
			}
		};
	}
};
// ../viewport/web/src/renderer/draw.ts
/** The GPU state of the scene a `WebGpuPlayer` holds, and each frame drawn from it (`step`). */
var Renderer = class extends RendererPlan {
	/** The submitted picture's model time and when its draw began on the performance clock. */
	get presentedFrame() {
		return this.state ? this.prevCam : null;
	}
	animating() {
		return this.playing || this.fly !== null || this.zoomLeft !== 0;
	}
	/**
	* Waits till nothing has moved for a while, for work that would hold up a picture that moves: a browser reads a shader
	* on the thread that draws, and a driver makes it on every core it finds. False once `gone`.
	*/
	async atRest(gone, since = () => this.lastMoveAt) {
		while (!gone() && (this.animating() || performance.now() - since() < 1e3)) await new Promise((r) => setTimeout(r, AT_REST_MS / 4));
		return !gone();
	}
	/**
	* `atRest`, and nothing more of the model come in for as long, nor its first picture: for shaders no picture waits for. A printer's own normals, 728,000
	* characters begun while its parts came in, held one of its pictures 340 ms on an RTX 3080.
	*/
	allIn(gone) {
		return this.atRest(gone, () => Math.max(this.lastMoveAt, this.lastAddedAt));
	}
	/** The picture moves by itself, or the user moved it just now: the next is drawn as a moving one. */
	inMotion() {
		return this.animating() || performance.now() - this.lastMoveAt < 110;
	}
	/** Whether a viewport has more pictures to draw, including refinement after a move. */
	needsFrame(moving = this.inMotion()) {
		if (!this.state) return false;
		if (this.previewHeld) return this.previewEpoch !== this.pickEpoch || this.animating();
		return this.dirty || moving || this.restSample < 16;
	}
	/** Render one frame if needed; returns stats if a frame was rendered. */
	async step(dtSec) {
		if (this.destroyed || !this.state || !this.passes.eye || !this.passes.shade || this.inFlight || this.pickPending || this.idlePending > 0) return null;
		const stepMovingScale = this.movingScale;
		const movingSoon = this.inMotion();
		if (!this.needsFrame(movingSoon)) return null;
		const restKeep = () => {
			const wantHiResSoon = this.nativeHiRes && !this.hiResValid && this.canvas.width * this.canvas.height > this.maxRenderPixels();
			if (this.dirty || this.bgUpgrading || this.pacedBands || this.groundDirty || this.timer.profiling || wantHiResSoon || this.restSample < 1 || this.restSample >= 16) return 0;
			return this.lastRestMs !== null && this.lastRestMs < 40 ? 1 : 0;
		};
		let frameGen = null;
		let stats = null;
		this.inFlight = true;
		try {
			const keepBefore = movingSoon ? 1 : restKeep();
			if (this.pendingWork.length > keepBefore) {
				if (!await this.waitFrames(keepBefore) || this.idlePending > 0) return null;
			}
			const gliding = this.glide(dtSec);
			const m = this.state.bundle.manifest;
			if (this.playing && m.time_span) {
				const [t0, t1] = m.time_span;
				const span = Math.max(t1 - t0, 1e-6);
				const next = t0 + ((this.time + dtSec - t0) % span + span) % span;
				this.setTime(next);
			}
			let isMoving = gliding || this.inMotion();
			if (!isMoving) {
				const keepRest = restKeep();
				if (this.pendingWork.length > keepRest) {
					if (!await this.waitFrames(keepRest) || this.idlePending > 0) return null;
					isMoving = gliding || this.inMotion();
				}
			}
			if (!this.needsFrame(isMoving)) return null;
			const asked = this.pickEpoch;
			const first = this.previewEpoch < 0;
			const frame = this.planFrame(this.state, isMoving, stepMovingScale);
			this.fitPixelBuffers(frame);
			frameGen = frame.gen;
			if (!await this.drawFrame(frame) || this.stale(frameGen)) return null;
			if (first || !isMoving) this.previewEpoch = asked;
			if (first && this.usingInterp && !frame.pipelined) {
				const { fitMs, emergencyFloor } = QUALITY[frame.tier];
				const [fullW, fullH] = fitPixels(frame.cw, frame.ch, this.mostPixels(true));
				const fits = Math.sqrt(fitMs / this.lastFrameMs * (frame.w * frame.h / (fullW * fullH)));
				this.movingScale = Math.min(this.movingScale, Math.max(emergencyFloor, fits));
			}
			if (first) {
				this.lastAddedAt = performance.now();
				this.firstPictureShown(frame.pipelined ? this.pendingWork[this.pendingWork.length - 1] : void 0);
			}
			stats = this.endFrame(frame);
		} finally {
			this.endInFlight();
		}
		if (frameGen !== null) this.compositeIfPending(frameGen);
		return stats;
	}
	/**
	* A planned frame drawn: the floor's map where due, the bands traced (a resting frame's checked
	* and retried till nothing is left unfinished), the post passes and the blit; a moving frame
	* returned at its submit (`pendingWork`). False where the player changed meanwhile.
	*/
	async drawFrame(frame) {
		const { fe, w, h, tw, th, moving: isMoving, tile, gen, sample, scale, tier, judgeTier, startEpoch } = frame;
		const { eye: frameEye, r, u, f0, lensScale, aspect } = frame.view;
		const m = this.state.bundle.manifest;
		const passes = this.passes;
		const writeRound = (y0, rows) => this.writeRound(frame, y0, rows);
		if (this.groundDirty && passes.ground) {
			this.ground.place([
				m.lo[0],
				m.lo[1],
				this.floorZ
			], m.hi, frameEye, this.radius);
			writeRound(0, h);
			const enc = this.device.createCommandEncoder({ label: "ground" });
			this.ground.bake(enc, passes.ground);
			this.device.queue.submit([enc.finish()]);
			this.groundDirty = false;
		}
		const t0 = performance.now();
		{
			const maxBandRows = passes.formula && this.fcap > 0 ? Math.max(8, Math.min(h, Math.floor(this.fcap / Math.max(w, 1)))) : h;
			const capRows = !isMoving && this.overflowBandRows > 0 ? Math.min(maxBandRows, this.overflowBandRows) : maxBandRows;
			const watchdog = this.watchdogBand;
			const rowsFor = (pxMs) => bandRowsFor(pxMs, w, capRows, watchdog);
			const rest = this.restBands;
			const blocks = Boolean(frame.ghostLog);
			const movedPx = this.moved.rest + this.moved.ghosts / GhostGrain.CHEAPER[frame.ghostLog ?? 0];
			let bandRows = rowsFor(blocks ? movedPx : isMoving ? this.bandPxMs : rest.px < 0 ? 0 : Math.max(this.bandPxMs * this.eachDearer, rest.px));
			const noteBands = (pxMs, bandMs, frameMs) => {
				this.bandPxMs = pxMs;
				this.eachDearer = 1;
				this.watchdogBand = bandMs > 600;
				this.pacedBands = bandMs > 175;
				if (isMoving) this.moved = {
					rest: pxMs,
					ghosts: 0
				};
				else this.restBands = {
					px: pxMs,
					paced: this.pacedBands
				};
				const nextRows = rowsFor(pxMs);
				this.rowsPerBand = nextRows < maxBandRows ? nextRows : 0;
				this.lastFrameMs = frameMs;
			};
			let paced = blocks ? movedPx * w * h > 175 : this.pacedBands || !isMoving && rest.paced;
			if (!isMoving && !tile && rest.px >= 0 && (paced || bandRows < h)) frame.roundSpare |= ROUND_FILM;
			let slowestPxMs = 0;
			let slowestBandMs = 0;
			const traceBand = async (y0, rows, stat) => {
				writeRound(y0, rows);
				const enc = this.device.createCommandEncoder({ label: `band-${y0}` });
				this.traceBand(frame, enc, rows, stat);
				const tb0 = performance.now();
				this.device.queue.submit([fe.finish(enc)]);
				if (paced) {
					await this.device.queue.onSubmittedWorkDone();
					const bandMs = performance.now() - tb0;
					slowestBandMs = Math.max(slowestBandMs, bandMs);
					slowestPxMs = Math.max(slowestPxMs, bandMs / (rows * w));
					bandRows = rowsFor(slowestPxMs);
				}
			};
			const wanted = () => !this.holdFrame && (this.inMotion() || this.bgUpgrading && this.idlePending > 0);
			const leave = () => {
				this.gbufState = this.gbufPose = this.seedFrom = null;
				this.seedsLive = false;
				return false;
			};
			let bands = [];
			let tallest = 0;
			let check = !isMoving && passes.formula !== null && Math.ceil(h / 16) <= 1024;
			let postDone = false;
			let blitted = false;
			const dropped = [];
			let frameMaxEyeUsed = 0;
			let frameMaxLampUsed = 0;
			let firstLeft = null;
			const movingStat = isMoving && passes.formula !== null && !this.movingStatBusy;
			const restPipe = !isMoving && !tile && !this.bgUpgrading && !paced && bandRows >= h && fe.fuse && (!check || sample >= 2);
			if (isMoving) this.lastRestMs = null;
			if (!paced && bandRows >= h && (!check || sample <= 1 || restPipe)) {
				tallest = h;
				bands.push([0, h]);
				writeRound(0, h);
				const enc = this.device.createCommandEncoder({ label: "frame" });
				const syncCheck = check && !restPipe;
				const restStatSlot = restPipe && check ? this.takeRestStatSlot() : -1;
				let tsSlot = (isMoving || restPipe) && !syncCheck && fe.fuse ? this.timer.takeFrameSlot() : -1;
				const ghostsTimed = tsSlot >= 0 && frame.ghostLog !== null;
				if (tsSlot >= 0) fe.timeFrom(this.timer.frameBegin(tsSlot));
				if (ghostsTimed) fe.timeSheets(this.timer.sheetsSpan(tsSlot));
				this.traceBand(frame, enc, h, syncCheck ? 0 : null, movingStat);
				this.post(frame, enc);
				if (movingStat) {
					fe.end();
					enc.copyBufferToBuffer(this.leftBuf, 52, this.movingStatRead, 0, 4);
					enc.copyBufferToBuffer(this.fatomBuf, 40, this.movingStatRead, 12, 4);
				} else if (restStatSlot >= 0) {
					fe.end();
					enc.copyBufferToBuffer(this.leftBuf, 52, this.restStatRead[restStatSlot], 0, 4);
				}
				const timed = tsSlot >= 0 && fe.timed && !syncCheck;
				if (syncCheck) {
					fe.end();
					enc.copyBufferToBuffer(this.statBuf, 0, this.statRead, 0, 16);
				} else if (!this.present(frame, enc, timed ? this.timer.frameEnd(tsSlot) : void 0)) tsSlot = -1;
				if (timed && tsSlot >= 0) this.timer.resolveFrame(enc, tsSlot, ghostsTimed);
				else tsSlot = -1;
				const submitAt = performance.now();
				this.device.queue.submit([fe.finish(enc)]);
				if (movingStat) this.readMovingStats(null, gen, frame);
				if (restStatSlot >= 0) this.readRestStats(restStatSlot, gen, startEpoch, frame.eyeRounds, frame.shadows ? frame.lampRounds : 128, h);
				if (syncCheck) {
					firstLeft = await this.mapWords(this.statRead, 16);
					if (this.stale(gen)) return false;
					postDone = true;
				} else if (isMoving || restPipe) {
					check = false;
					blitted = true;
					frame.pipelined = true;
					const workDone = Promise.resolve(this.device.queue.onSubmittedWorkDone());
					const finishWork = (gpuMs, ghostMs) => {
						const doneAt = performance.now();
						const gpuStart = Math.max(submitAt, this.lastGpuDoneAt);
						this.lastGpuDoneAt = doneAt;
						const wallMs = Math.max(.5, doneAt - gpuStart);
						if (this.stale(gen)) return;
						const hasGpu = gpuMs !== null && Number.isFinite(gpuMs) && gpuMs >= .05 && gpuMs < 5e3;
						const frameMs = hasGpu ? gpuMs : wallMs;
						this.lastGpuFrameMs = hasGpu ? gpuMs : null;
						const pxMs = frameMs / (w * h);
						noteBands(pxMs, pxMs * tallest * w, frameMs);
						if (isMoving) {
							const part = ghostsTimed && hasGpu ? Math.min(1, (ghostMs ?? 0) / gpuMs) : null;
							if (part !== null) {
								this.moved = {
									rest: pxMs * (1 - part),
									ghosts: pxMs * part * GhostGrain.CHEAPER[frame.ghostLog]
								};
								this.eachDearer = (this.moved.rest + this.moved.ghosts) / pxMs;
							}
							this.adaptMovingScale(frameMs, scale, tier, judgeTier, hasGpu, frame.ghostLog, part);
						} else {
							this.lastRestMs = frameMs;
							this.noteRest(sample, frameMs);
						}
					};
					const done = (tsSlot >= 0 ? Promise.all([workDone, this.timer.readFrameMs(tsSlot, ghostsTimed)]).then(([, [gpuMs, ghostMs]]) => finishWork(gpuMs, ghostMs)) : workDone.then(() => finishWork(null, null))).finally(() => {
						const at = this.pendingWork.indexOf(done);
						if (at >= 0) this.pendingWork.splice(at, 1);
						this.compositeIfPending(gen);
					});
					this.pendingWork.push(done);
				} else {
					await this.device.queue.onSubmittedWorkDone();
					this.lastGpuDoneAt = performance.now();
					blitted = true;
				}
			} else {
				frame.ghostLog = null;
				frame.roundSpare &= -127;
				for (let y0 = 0; y0 < h;) {
					if (this.stale(gen)) return false;
					if (y0 > 0 && !isMoving && paced && wanted()) return leave();
					const rows = Math.min(bandRows, h - y0);
					tallest = Math.max(tallest, rows);
					await traceBand(y0, rows, check || movingStat && bands.length < 1024 ? bands.length : null);
					if (this.stale(gen)) return false;
					bands.push([y0, rows]);
					y0 += rows;
				}
			}
			let drawnAt = t0;
			while (check) {
				const left = firstLeft ?? await this.readStats(bands.length);
				firstLeft = null;
				if (this.stale(gen)) return false;
				const rowMs = (performance.now() - drawnAt) / bands.reduce((n, b) => n + b[1], 0);
				drawnAt = performance.now();
				const c = checkBands(left, bands, frame.eyeRounds, frame.shadows ? frame.lampRounds : 128);
				frameMaxEyeUsed = Math.max(frameMaxEyeUsed, c.eyeUsed);
				frameMaxLampUsed = Math.max(frameMaxLampUsed, c.lampUsed);
				if (c.unfinished.length === 0) {
					if (dropped.length === 0) {
						this.eyeRounds = Math.min(128, Math.max(3, this.restEyeFloor, frameMaxEyeUsed + 1));
						this.lampRounds = Math.min(128, Math.max(3, this.restLampFloor, frameMaxLampUsed + 1));
						[this.eyeBusy, this.lampBusy] = [Math.max(1, frameMaxEyeUsed), Math.max(1, frameMaxLampUsed)];
						if (frameMaxEyeUsed > 0) this.movingEyeRounds = Math.min(8, Math.max(1, frameMaxEyeUsed));
						if (frameMaxLampUsed > 0) this.movingLampRounds = Math.min(8, Math.max(1, frameMaxLampUsed));
					}
					break;
				}
				dropped.push(...c.dropped);
				if (c.retry.length === 0) break;
				if (c.bumpEye) {
					this.eyeRounds = frame.eyeRounds = moreRounds(frame.eyeRounds);
					if (frame.shadows && frame.lampRounds < frame.eyeRounds) this.lampRounds = frame.lampRounds = frame.eyeRounds;
				} else if (c.bumpLamp) this.lampRounds = frame.lampRounds = moreRounds(frame.lampRounds);
				if (c.halves.length > 0 && this.dirtyEpoch === startEpoch) this.overflowBandRows = Math.min(this.overflowBandRows || h, ...c.halves);
				postDone = false;
				bands = c.retry;
				if (frame.eyeRounds > 8 || frame.lampRounds > 8) {
					paced = true;
					bands = cutForRounds(bands, rowMs);
				}
				check = bands.length <= STAT_BANDS;
				for (let b = 0; b < bands.length; b++) {
					if (this.stale(gen)) return false;
					if (wanted()) return leave();
					await traceBand(bands[b][0], bands[b][1], check ? b : null);
					if (this.stale(gen)) return false;
				}
			}
			if (!isMoving && (sample <= 1 || dropped.length > 0)) {
				this.restStuck = dropped.length > 0;
				if (!tile && !this.holdFrame) this.findUndrawn(dropped, w, startEpoch);
			}
			if (this.restStuck) {
				this.eyeRounds = Math.min(this.eyeRounds, 8);
				this.lampRounds = Math.min(this.lampRounds, 8);
			}
			if (!blitted) {
				if (!postDone) writeRound(0, h);
				const enc = this.device.createCommandEncoder({ label: postDone ? "blit" : "post-blit" });
				if (!postDone) this.post(frame, enc);
				const statBands = movingStat ? Math.min(bands.length, STAT_BANDS) : 0;
				if (statBands > 0) {
					fe.end();
					enc.copyBufferToBuffer(this.statBuf, 0, this.movingStatRead, 0, statBands * 16);
				}
				this.present(frame, enc);
				this.device.queue.submit([fe.finish(enc)]);
				if (statBands > 0) this.readMovingStats(statBands, gen, frame);
				if (!postDone) {
					await this.device.queue.onSubmittedWorkDone();
					this.lastGpuDoneAt = performance.now();
				}
			}
			if (!frame.pipelined) {
				if (!paced) {
					slowestPxMs = (performance.now() - t0) / (w * h);
					slowestBandMs = slowestPxMs * tallest * w;
				}
				const frameMs = performance.now() - t0;
				noteBands(slowestPxMs, slowestBandMs, frameMs);
				if (!isMoving && !tile) this.noteRest(sample, frameMs);
			}
			if (!this.stale(gen) && !tile) {
				this.gbufState = this.state;
				this.gbufPose = frame.pose;
				this.histIdx = 1 - this.histIdx;
				this.histValid = !this.bgUpgrading;
				this.prevCam = {
					eye: frameEye,
					r,
					u,
					f0,
					scale: lensScale,
					aspect,
					dstW: tw,
					dstH: th,
					time: frame.time,
					startedAt: t0,
					preset: frame.preset,
					xfVersion: frame.xfVersion
				};
				this.prevXf = frame.xf;
				this.seedFrom = {
					eye: frameEye,
					f0,
					cam: frame.shownCam,
					root: this.roots[0],
					time: frame.time,
					preset: frame.preset
				};
			} else if (tile) {
				this.seedFrom = null;
				this.seedsLive = false;
			}
		}
		return true;
	}
	/** Sample `sample` of the resting picture took `ms`. */
	noteRest(sample, ms) {
		const { timed, least } = sample <= 1 ? {
			timed: 0,
			least: 1e400
		} : this.restPace;
		this.restPace = {
			timed: timed + 1,
			least: Math.min(least, ms)
		};
	}
	/** After a frame: the moving scale fitted, or the resting picture's samples (or native tiles) moved on; its stats. */
	endFrame(frame) {
		const { w, h, moving: isMoving, tile, sample, scale, tier, judgeTier, startEpoch, cw, ch, tw, th, pipelined } = frame;
		if (isMoving) {
			if (!pipelined) this.adaptMovingScale(this.lastFrameMs, scale, tier, judgeTier);
			this.restSample = 0;
		} else if (tile && this.dirtyEpoch === startEpoch) {
			this.hiResTileIdx++;
			if (tile.last) {
				this.hiResValid = true;
				this.restSample = 16;
			}
			this.dirty = false;
		} else if (this.dirtyEpoch === startEpoch) {
			const { timed, least } = this.restPace;
			if (timed >= 2 && (least > 500 || least > 200 && sample >= 8)) this.restSample = 16;
			else this.restSample = sample;
			this.dirty = false;
		}
		const whole = tile?.last;
		return {
			ms: this.lastFrameMs,
			width: whole ? cw : w,
			height: whole ? ch : h,
			scale: whole ? 1 : scale,
			sample,
			moving: isMoving,
			shaderCompileMs: this.shaderCompileMs,
			uploadMs: this.uploadMs,
			resolvedQuality: tier,
			displayWidth: whole ? cw : tw,
			displayHeight: whole ? ch : th
		};
	}
};
// ../viewport/web/src/player/camera.ts
/** A zoom's gesture lasts this long after its last event, and while the pointer stays within so many CSS pixels. */
var ZOOM_GESTURE_MS = 200;
var ZOOM_GESTURE_PX = 3;
function sameFraming(a, b) {
	return a.yaw === b.yaw && a.pitch === b.pitch && a.radius === b.radius && a.eye.every((v, i) => v === b.eye[i] && a.center[i] === b.center[i]);
}
/** The camera the user drives (`Renderer` glides it each frame: `glide`). */
var PlayerCamera = class extends Renderer {
	/** In close-ups, keep the surface just zoomed into still when the next orbit starts. */
	orbitZoomSurface = false;
	capRotate = true;
	capActive = false;
	lastView = null;
	/** The whole model as last fitted. */
	whole;
	fitInsets = {};
	setOrthographic(enabled) {
		if (this.orthographic === enabled) return;
		this.orthographic = enabled;
		this.zoomAt = null;
		this.histValid = false;
		this.seedFrom = null;
		this.markDirty(false);
	}
	getFitInsets() {
		return this.fitInsets;
	}
	setFitInsets(insets) {
		this.fitInsets = { ...insets };
	}
	resetHome(animate = true) {
		this.fitView(true, animate);
	}
	/** The camera's glides (a wheel zoom, a flight) stopped. */
	stopGlide() {
		this.fly = null;
		this.zoomLeft = 0;
		this.zoomAt = null;
	}
	/** The camera to `to`: flown there (`animate`), else at once. */
	flyTo(to, animate) {
		this.zoomLeft = 0;
		this.zoomAt = null;
		if (animate && this.fly && sameFraming(this.fly.to, to)) return;
		const from = this.getCameraState();
		if (sameFraming(from, to)) {
			this.fly = null;
			return;
		}
		if (animate) this.fly = {
			from,
			to,
			t: 0
		};
		else {
			this.fly = null;
			this.applyFraming(to);
		}
		this.markDirty(false);
	}
	presetAngles(view) {
		if (this.orthographic && (view === "top" || view === "bottom")) return [VIEW_PRESETS[view][0], view === "top" ? 90 : -90];
		return VIEW_PRESETS[view];
	}
	fitView(home = false, animate = true, view) {
		if (!this.state) return;
		const [yaw, pitch] = view ? this.presetAngles(view) : home ? VIEW_PRESETS.iso : [this.pose.yaw, this.pose.pitch];
		const [lo, hi] = this.state.drawnBounds();
		const fitted = fitPose(lo, hi, this.aspect(), yaw, pitch, this.fitInsets);
		this.whole = {
			...fitted.pose,
			center: fitted.center,
			radius: fitted.radius
		};
		this.flyTo(this.whole, animate);
	}
	/** Whether the camera is at the last fit of the whole model, or on its way there: anywhere else is someone's own view. */
	showsWhole() {
		return !!this.whole && sameFraming(this.whole, this.fly?.to ?? {
			...this.pose,
			center: this.center,
			radius: this.radius
		});
	}
	setView(preset, animate = true) {
		const [yaw, pitch] = typeof preset === "string" ? this.presetAngles(preset) : [preset.yaw, preset.pitch];
		if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
		const view = viewPoseAt(this.pose, this.center, yaw, pitch);
		const last = this.lastView;
		const target = last && last.yaw === view.yaw && last.pitch === view.pitch && (this.fly ? this.fly.to === last : sameFraming(last, this.getCameraState())) ? last : {
			...view,
			center: this.center,
			radius: this.radius
		};
		this.flyTo(target, animate);
		this.lastView = this.fly?.to ?? target;
	}
	getCameraState() {
		return {
			orthographic: this.orthographic,
			eye: [...this.pose.eye],
			center: [...this.center],
			yaw: this.pose.yaw,
			pitch: this.pose.pitch,
			radius: this.radius,
			time: this.time,
			whole: this.showsWhole()
		};
	}
	placeCamera(at) {
		this.center = [...at.center];
		this.radius = at.radius;
		this.pose = {
			eye: [...at.eye],
			yaw: at.yaw,
			pitch: at.pitch
		};
		this.whole = at.whole ? {
			...this.pose,
			center: this.center,
			radius: this.radius
		} : void 0;
	}
	restoreCameraState(saved) {
		this.stopGlide();
		this.capActive = false;
		this.placeCamera(saved);
		if (saved.time !== this.time) this.setTime(saved.time);
		this.markDirty(false);
	}
	setCameraPose(eye, target, animate = true) {
		const dx = target[0] - eye[0];
		const dy = target[1] - eye[1];
		const dz = target[2] - eye[2];
		const len = Math.hypot(dx, dy, dz);
		if (!(len >= 1e-6 && len < 1e400)) return;
		const fx = dx / len;
		const fy = dy / len;
		const fz = dz / len;
		const pitch = Math.max(-89.5, Math.min(89.5, Math.asin(Math.max(-1, Math.min(1, -fz))) * 180 / Math.PI));
		const yaw = Math.hypot(fx, fy) > 1e-6 ? Math.atan2(-fy, -fx) * 180 / Math.PI : this.pose.yaw;
		this.flyTo({
			eye: [...eye],
			yaw,
			pitch,
			center: [...target],
			radius: this.radius
		}, animate);
	}
	focusInstances(indices, animate = true, view) {
		if (!this.state || indices.length === 0) return false;
		const m = this.state.bundle.manifest;
		const xf = this.state.xf;
		const lo = [
			1e400,
			1e400,
			1e400
		];
		const hi = [
			-1e400,
			-1e400,
			-1e400
		];
		for (const idx of indices) for (const i of m.instances[idx] ? this.state.drawnAs(idx) : []) growByCorners(xf, i * 12, m.bodies[this.state.shown[this.state.instances[i].body]], lo, hi);
		if (!Number.isFinite(lo[0]) || !Number.isFinite(hi[0])) return false;
		const [yaw, pitch] = view ? this.presetAngles(view) : [this.pose.yaw, this.pose.pitch];
		const fitted = fitPose(lo, hi, this.aspect(), yaw, pitch, this.fitInsets);
		this.flyTo({
			...fitted.pose,
			center: fitted.center,
			radius: fitted.radius
		}, animate);
		return true;
	}
	/** Whether the surface zoomed onto is still where it was read: not reloaded, moved, reshaped, hidden or cut anew since. */
	zoomSurfaceStays(on) {
		const { state } = this;
		if (!on || !state || on.slice !== this.slicePlane || state.overrides.get(on.inst)?.hidden) return false;
		if (on.time !== this.time && (state.deformingInstances()?.[on.inst] ?? 1)) return false;
		return on.xf.every((v, k) => v === state.xf[on.inst * 12 + k]);
	}
	orbit(dx, dy, pivot) {
		if (!pivot && this.orbitZoomSurface && this.zoomAt?.inward && this.zoomSurfaceStays(this.zoomAt.surface)) this.center = [...this.zoomAt.point];
		this.stopGlide();
		this.pose = orbitPose(this.pose, pivot ?? this.center, dx, dy);
		this.markDirty("drag");
	}
	pan(dx, dy) {
		this.stopGlide();
		const d = Math.hypot(this.pose.eye[0] - this.center[0], this.pose.eye[1] - this.center[1], this.pose.eye[2] - this.center[2]);
		const before = this.pose.eye;
		this.pose = panPose(this.pose, d, Math.max(this.canvas.clientHeight, 1), dx, dy);
		this.center = [
			this.center[0] + (this.pose.eye[0] - before[0]),
			this.center[1] + (this.pose.eye[1] - before[1]),
			this.center[2] + (this.pose.eye[2] - before[2])
		];
		this.markDirty("drag");
	}
	/**
	* Zooms in by `notches` of a wheel (out, negative), gliding there, about what the picture shows
	* at the pointer (`clientX`, `clientY`), which stays under it; with no pointer, about the target.
	*/
	zoom(notches, clientX = NaN, clientY = NaN) {
		if (!Number.isFinite(notches) || notches === 0) return;
		this.fly = null;
		this.aimZoom(clientX, clientY);
		if (this.zoomAt) this.zoomAt.inward = notches > 0;
		this.zoomLeft += notches * Math.log(.8);
		this.markDirty(true);
	}
	/**
	* `zoomAt` for a zoom at the pointer: the gesture's own while it lasts, so zooming never jumps
	* between parts; else a point of the target's depth, till the surface there is read back
	* (`findZoomSurface`). Any depth holds the pixel still, so neither the wait nor the change shows.
	*/
	aimZoom(clientX, clientY) {
		const now = performance.now();
		const was = this.zoomAt;
		if (was && (this.zoomLeft !== 0 || now - was.lastAt < ZOOM_GESTURE_MS) && Math.hypot(clientX - was.clientX, clientY - was.clientY) <= ZOOM_GESTURE_PX) {
			was.lastAt = now;
			return;
		}
		this.zoomAt = null;
		if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
		const rect = this.canvas.getBoundingClientRect();
		const u = (clientX - rect.left) / rect.width;
		const v = (clientY - rect.top) / rect.height;
		if (!Number.isFinite(u) || !Number.isFinite(v)) return;
		const ahead = depthOf(this.pose, this.center);
		const across = this.orthographic ? Math.hypot(...this.pose.eye.map((e, i) => e - this.center[i])) : 0;
		const point = pointAtDepth(this.pose, u, v, this.aspect(), ahead > 0 ? ahead : this.radius, across);
		this.zoomAt = {
			clientX,
			clientY,
			lastAt: now,
			u,
			v,
			point,
			unread: !this.orthographic
		};
		if (!this.inFlight) this.findZoomSurface();
	}
	/** The zoom under way kept about the surface `depth` ahead of the eye under its pointer. */
	zoomOnto(at, depth) {
		at.point = pointAtDepth(this.pose, at.u, at.v, this.aspect(), depth);
		const ahead = depthOf(this.pose, this.center);
		if (ahead > depth / 2 && ahead < depth * 2) return;
		const { eye } = this.pose;
		const f = poseAxes(this.pose)[2];
		this.center = ahead > 0 ? eye.map((e, i) => e + (this.center[i] - e) * depth / ahead) : eye.map((e, i) => e + f[i] * depth);
	}
	/** Whether the SpaceMouse cap is currently deflecting the camera. */
	get isSpaceMouseMoving() {
		return this.capActive;
	}
	/** Apply 3Dconnexion SpaceMouse 6-DOF axes & button actions (mirrors nav.rs `cap_step`). */
	applySpaceMouse(axes, actions, dtSec) {
		let moved = false;
		for (const act of actions) if (act.kind === "fit") {
			this.fitView(false, true);
			moved = true;
		} else if (act.kind === "view") {
			this.setView({
				yaw: act.yaw,
				pitch: act.pitch
			}, true);
			moved = true;
		} else if (act.kind === "lockRotation") this.capRotate = !this.capRotate;
		const s = capSpeeds(axes, this.capRotate);
		if (s[0] !== 0 || s[1] !== 0 || s[2] !== 0 || s[3] !== 0 || s[5] !== 0) {
			const dt = Math.min(Math.max(dtSec, 0), CAP.maxDt);
			this.stopGlide();
			if (dt > 0) {
				const [r, u] = poseAxes(this.pose);
				const h = 2 * Math.hypot(this.center[0] - this.pose.eye[0], this.center[1] - this.pose.eye[1], this.center[2] - this.pose.eye[2]) * getLensScale();
				const k = -CAP.slide * h * dt;
				const sx = (r[0] * s[0] - u[0] * s[1]) * k;
				const sy = (r[1] * s[0] - u[1] * s[1]) * k;
				const sz = (r[2] * s[0] - u[2] * s[1]) * k;
				this.center = [
					this.center[0] + sx,
					this.center[1] + sy,
					this.center[2] + sz
				];
				this.pose = {
					...this.pose,
					eye: [
						this.pose.eye[0] + sx,
						this.pose.eye[1] + sy,
						this.pose.eye[2] + sz
					]
				};
				this.zoomBy(this.center, Math.exp(CAP.zoom * s[2] * dt));
				const radToDeg = 180 / Math.PI;
				this.pose = turnedPose(this.pose, this.center, CAP.turn * s[5] * dt * radToDeg, CAP.turn * s[3] * dt * radToDeg);
			}
			this.capActive = true;
			this.markDirty("drag");
			moved = true;
		} else if (this.capActive) {
			this.capActive = false;
			this.endDrag();
		}
		return moved;
	}
};
// ../viewport/web/src/player/parts.ts
/** Copies of `entries`, each override its own (`cloneOverride`). */
var cloneEntries = (entries) => entries.map((e) => ({
	...e,
	override: cloneOverride(e.override)
}));
/** Keep the same occurrence of a repeated path across edits, in selection order. */
function occurrences(state, indices) {
	if (!indices.length) return [];
	const { instances } = state.bundle.manifest;
	const counts = /* @__PURE__ */ new Map();
	const byIndex = /* @__PURE__ */ new Map();
	for (const i of indices) {
		const path = instances[i].path;
		counts.set(path, 0);
		byIndex.set(i, {
			path,
			ordinal: 0
		});
	}
	for (let i = 0; i < instances.length; i++) {
		const path = instances[i].path;
		const n = counts.get(path);
		if (n === void 0) continue;
		const part = byIndex.get(i);
		if (part) part.ordinal = n;
		counts.set(path, n + 1);
	}
	return [...byIndex.values()];
}
/** What the user asks of the parts shown. */
var PlayerParts = class extends PlayerCamera {
	savedSelection = [];
	pendingSelectedQuery = null;
	pendingSelectedIndices = null;
	lastOverrideEntries = null;
	sheetsOverrideJobs = null;
	sheetsOverrideLoading = false;
	onScalarOverlayChange;
	getSlicePlane() {
		if (!this.slicePlane) return null;
		return {
			origin: [...this.slicePlane.origin],
			normal: [...this.slicePlane.normal]
		};
	}
	getPartOverridesSnapshot() {
		return this.lastOverrideEntries ? cloneEntries(this.lastOverrideEntries) : null;
	}
	restorePartOverridesSnapshot(entries) {
		if (!this.state) return;
		if (!entries || entries.length === 0) {
			this.clearPartOverrides();
			return;
		}
		this.overridesChanged(this.restoreOverrides(entries));
	}
	/** Missing occurrences drop out, even if another instance has the same path. */
	resolveOccurrences(selected) {
		if (!selected.length) return [];
		const { instances } = this.state.bundle.manifest;
		const slots = /* @__PURE__ */ new Map();
		for (const { path } of selected) slots.set(path, []);
		for (let i = 0; i < instances.length; i++) slots.get(instances[i].path)?.push(i);
		return selected.flatMap(({ path, ordinal }) => slots.get(path)[ordinal] ?? []);
	}
	/** `indices` (each a valid instance, once) added to the selection's set and bits. */
	addSelected(indices) {
		for (const idx of indices) if (!this.selectedSet.has(idx)) {
			this.selectedSet.add(idx);
			for (const i of this.state.drawnAs(idx)) this.selectedWords[i >>> 5] |= 1 << (i & 31);
		}
		this.selectedCount = this.selectedSet.size;
		this.selectedInst = this.selectedCount > 0 ? this.selectedSet.values().next().value : -1;
	}
	/** A selection buffer sized for the new scene. */
	initSelection(indices) {
		const { bundle: { manifest: { instances } }, instances: drawn } = this.state;
		const selWordCount = Math.max(4, Math.ceil(Math.max(drawn.length, 1) / 32));
		this.selectedWords = new Uint32Array(selWordCount);
		this.selectedBuf?.destroy();
		this.selectedBuf = this.storageBuf("selected-bits", selWordCount * 4);
		this.selectedSet.clear();
		this.addSelected(indices.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < instances.length));
		this.device.queue.writeBuffer(this.selectedBuf, 0, this.selectedWords);
	}
	matchParts(query) {
		if (!this.state) return [];
		const trimmed = query.trim();
		if (!trimmed) return [];
		const m = this.state.bundle.manifest;
		if (trimmed === "*") return Array.from({ length: m.instances.length }, (_, i) => i);
		const needle = trimmed.toLowerCase();
		const paths = m.instances.map((inst) => inst.path.toLowerCase());
		const exact = paths.flatMap((p, i) => p === needle || p.startsWith(`${needle}/`) || p.endsWith(`/${needle}`) ? [i] : []);
		return exact.length > 0 ? exact : paths.flatMap((p, i) => p.includes(needle) ? [i] : []);
	}
	getSelectedInstances() {
		return Array.from(this.selectedSet);
	}
	selectInstances(indices) {
		if (!this.state || !this.selectedBuf) {
			this.pendingSelectedQuery = null;
			this.savedSelection = [];
			const clean = indices.filter((raw) => Number.isInteger(raw) && raw >= 0);
			this.pendingSelectedIndices = clean.length > 0 ? clean : null;
			return;
		}
		this.pendingSelectedQuery = null;
		this.pendingSelectedIndices = null;
		if (indices.length <= 1 && indices.length === this.selectedCount && (indices[0] ?? -1) === this.selectedInst) return;
		const nInst = this.state.bundle.manifest.instances.length;
		this.selectedSet.clear();
		this.selectedWords.fill(0);
		this.addSelected(indices.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < nInst));
		this.device.queue.writeBuffer(this.selectedBuf, 0, this.selectedWords);
		this.recomposite();
	}
	selectInstance(index) {
		this.selectInstances(index === null ? [] : [index]);
	}
	selectPart(query) {
		if (!query || !query.trim()) {
			this.selectInstances([]);
			return [];
		}
		if (!this.state) {
			this.pendingSelectedQuery = query.trim();
			this.pendingSelectedIndices = null;
			this.savedSelection = [];
			return [];
		}
		const matches = this.matchParts(query);
		this.selectInstances(matches);
		return matches;
	}
	restoreOverrides(entries) {
		if (!this.state) return {
			structural: false,
			dirtyTransformInsts: []
		};
		const m = this.state.bundle.manifest;
		const pathToIndices = /* @__PURE__ */ new Map();
		for (let i = 0; i < m.instances.length; i++) {
			const p = m.instances[i].path;
			let list = pathToIndices.get(p);
			if (!list) {
				list = [];
				pathToIndices.set(p, list);
			}
			list.push(i);
		}
		const resolved = /* @__PURE__ */ new Map();
		const normalized = [];
		for (const entry of entries) if (entry.exactPath !== void 0) {
			for (const idx of pathToIndices.get(entry.exactPath) ?? []) resolved.set(idx, entry.override);
			normalized.push({
				exactPath: entry.exactPath,
				override: cloneOverride(entry.override)
			});
		} else if (entry.query !== void 0) {
			const hits = this.matchParts(entry.query);
			if (hits.length === 0 && entry.index !== void 0) {
				const idx = entry.index;
				if (Number.isInteger(idx) && idx >= 0 && idx < m.instances.length) {
					resolved.set(idx, entry.override);
					normalized.push({
						exactPath: m.instances[idx].path,
						override: cloneOverride(entry.override)
					});
				}
			} else {
				for (const idx of hits) resolved.set(idx, entry.override);
				normalized.push({
					query: entry.query,
					override: cloneOverride(entry.override)
				});
			}
		} else if (entry.index !== void 0) {
			const idx = entry.index;
			if (Number.isInteger(idx) && idx >= 0 && idx < m.instances.length) {
				resolved.set(idx, entry.override);
				normalized.push({
					exactPath: m.instances[idx].path,
					override: cloneOverride(entry.override)
				});
			}
		}
		const diff = this.state.setOverrides(resolved.entries());
		this.lastOverrideEntries = normalized.length > 0 ? normalized : null;
		return diff;
	}
	applyOverrideMapToState(overrides) {
		if (!this.state) return {
			structural: false,
			dirtyTransformInsts: []
		};
		const instances = this.state.bundle.manifest.instances;
		const resolved = /* @__PURE__ */ new Map();
		const ordered = [];
		const entries = overrides instanceof Map ? overrides.entries() : Object.entries(overrides);
		const byIndex = (idx, ov) => {
			if (!Number.isInteger(idx) || idx < 0 || idx >= instances.length) return;
			resolved.set(idx, ov);
			const path = instances[idx]?.path;
			if (path) ordered.push({
				exactPath: path,
				override: ov
			});
		};
		for (const [key, ov] of entries) {
			if (typeof key === "number") {
				byIndex(key, ov);
				continue;
			}
			const trimmed = key.trim();
			const matches = this.matchParts(trimmed);
			if (/^\d+$/.test(trimmed) && matches.length === 0) byIndex(Number(trimmed), ov);
			else {
				for (const mIdx of matches) resolved.set(mIdx, ov);
				ordered.push({
					query: key,
					override: ov
				});
			}
		}
		const diff = this.state.setOverrides(resolved.entries());
		this.lastOverrideEntries = ordered.length > 0 ? cloneEntries(ordered) : null;
		return diff;
	}
	/** The overridden looks' passes made: the resting one, then a moving picture's own, which draws with the resting one till it is. */
	ensureSheetsOverride() {
		const jobs = this.sheetsOverrideJobs;
		const passes = this.passes;
		if (!jobs || passes.sheetsOverride || this.sheetsOverrideLoading || this.destroyed) return;
		this.sheetsOverrideLoading = true;
		const gen = this.generation;
		const made = async (job) => ({
			pipeline: await this.pipes.compute(job.label, job.entry, job.code),
			bindings: job.bindings,
			group: null
		});
		const install = async (from, tiles, left) => {
			const [a, b, plan] = await Promise.all([
				made(from.tiles),
				from.left && made(from.left),
				from.left && made(jobs.planLeft)
			]);
			if (this.stale(gen)) return;
			if (this.roomPixels > 0) {
				for (const pass of [
					a,
					b,
					plan
				]) if (pass) this.bindPass(pass);
			}
			passes.planOverrideLeft = plan;
			passes[tiles] = a;
			passes[left] = b;
		};
		install(jobs.rest, "sheetsOverride", "sheetsOverrideLeft").then(() => {
			if (this.stale(gen)) return;
			this.sheetsOverrideLoading = false;
			if (this.state?.hasAppearanceOverrides()) this.markDirty(false);
			return install(jobs.fast, "sheetsOverrideFast", "sheetsOverrideLeftFast");
		}).then(async () => {
			const { planCoarse, planFill, gather, fill } = veilFillJobs;
			const all = await Promise.all([
				planCoarse,
				planFill,
				gather,
				fill
			].map(made));
			if (this.stale(gen)) return;
			if (this.roomPixels > 0) for (const pass of all) this.bindPass(pass);
			passes.veilFill = {
				planCoarse: all[0],
				planFill: all[1],
				gather: all[2],
				fill: all[3]
			};
		}).catch(() => {
			if (!this.stale(gen)) this.sheetsOverrideLoading = false;
		});
	}
	setPartOverrides(overrides) {
		if (!this.state) {
			const ordered = [];
			const entries = overrides instanceof Map ? overrides.entries() : Object.entries(overrides);
			for (const [key, ov] of entries) if (typeof key === "number") ordered.push({
				index: key,
				override: cloneOverride(ov)
			});
			else {
				const trimmed = key.trim();
				if (/^\d+$/.test(trimmed)) ordered.push({
					query: key,
					index: Number(trimmed),
					override: cloneOverride(ov)
				});
				else if (trimmed) ordered.push({
					query: key,
					override: cloneOverride(ov)
				});
			}
			this.lastOverrideEntries = ordered.length > 0 ? ordered : null;
			return;
		}
		this.overridesChanged(this.applyOverrideMapToState(overrides));
	}
	/** The wires drawn between parts moved by hand apart from each other, by path: carried along with them, a guess. */
	carriedWires() {
		return this.state?.carriedWires() ?? [];
	}
	clearPartOverrides() {
		this.lastOverrideEntries = null;
		if (!this.state) return;
		const diff = this.state.clearOverrides();
		this.overridesChanged(diff);
	}
	/**
	* After the state's overrides changed: where only placements (`transform`/`offset`) did and the
	* tables are on the GPU, the parts are re-placed now (so `focusInstances` and the like see them)
	* and their leaves refit next frame, the history carried by their rigid motion; else the tables
	* are rebuilt and the history dropped.
	*/
	overridesChanged(diff) {
		if (!this.state) return;
		if (this.state.hasAppearanceOverrides()) this.ensureSheetsOverride();
		if (diff.dirtyTransformInsts.length > 0) this.state.updateDirtyInstances(diff.dirtyTransformInsts);
		if (!diff.structural && !this.overridesDirty && this.tablesBuf) {
			if (diff.dirtyTransformInsts.length > 0) {
				for (const i of diff.dirtyTransformInsts) this.dirtyOverrideInsts.add(i);
				this.overrideTransformVersion++;
				this.motionDirty = true;
				this.markDirty(true);
			}
			return;
		}
		this.overridesDirty = true;
		this.restBands = {
			px: -1,
			paced: true
		};
		this.dirtyOverrideInsts.clear();
		this.histValid = false;
		this.markDirty(true);
	}
	/** Solids cut through show their material on the plane; the floor is not cut. Kept through reloads. */
	setSlicePlane(plane) {
		let next = null;
		if (plane && plane.origin.every(Number.isFinite) && plane.normal.every(Number.isFinite)) {
			const len = Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]);
			if (len > 0 && Number.isFinite(len)) next = {
				origin: [
					plane.origin[0],
					plane.origin[1],
					plane.origin[2]
				],
				normal: [
					plane.normal[0] / len,
					plane.normal[1] / len,
					plane.normal[2] / len
				]
			};
		}
		const prev = this.slicePlane;
		const offset = (s) => s.origin[0] * s.normal[0] + s.origin[1] * s.normal[1] + s.origin[2] * s.normal[2];
		if (prev === null || next === null ? prev === next : Math.hypot(prev.normal[0] - next.normal[0], prev.normal[1] - next.normal[1], prev.normal[2] - next.normal[2]) <= 1e-6 && Math.abs(offset(prev) - offset(next)) <= 1e-5) return;
		this.slicePlane = next;
		this.groundDirty = true;
		this.histValid = false;
		this.seedFrom = null;
		this.markDirty(true);
	}
	setArrows(arrows) {
		this.arrows.explicit = cleanArrows(arrows);
		this.syncCombinedArrows();
	}
	clearArrows() {
		if (this.arrows.explicit.length === 0) return;
		this.arrows.explicit = [];
		this.syncCombinedArrows();
	}
	/** The arrows drawn: the caller's and the sim overlays' vectors (their pipelines made with the first). */
	combineArrows() {
		this.arrows.combine(this.simOverlay.vectors, () => this.recomposite());
	}
	syncCombinedArrows() {
		this.combineArrows();
		this.recomposite();
	}
	setOnScalarOverlayChange(cb) {
		this.onScalarOverlayChange = cb;
		cb(this.simOverlay.activeScalar);
	}
	setSimOverlays(overlays) {
		const hadScalar = this.simOverlay.hasScalar();
		if (this.state) this.simOverlay.setPartPaths(this.state.instances.map((i) => i.path));
		this.simOverlay.setOverlays(overlays, () => {
			if (this.simOverlay.hasScalar()) {
				this.histValid = false;
				this.markDirty(false);
			} else this.recomposite();
		});
		this.onScalarOverlayChange?.(this.simOverlay.activeScalar);
		if (hadScalar || this.simOverlay.hasScalar()) {
			this.combineArrows();
			this.histValid = false;
			this.markDirty(false);
		} else this.syncCombinedArrows();
	}
	clearSimOverlays() {
		if (this.simOverlay.overlays.length === 0) return;
		this.setSimOverlays([]);
	}
	getSimOverlays() {
		return this.simOverlay.overlays;
	}
	focusWitness(overlayId, witnessId, animate = true) {
		const w = this.simOverlay.overlays.find((o) => o.id === overlayId)?.witnesses?.find((x) => x.id === witnessId);
		if (!w) return false;
		this.simOverlay.setFocusedWitness([overlayId, witnessId], () => this.recomposite());
		const center = w.camera_focus?.target_mm ?? (w.geometry.kind === "segment" ? [
			.5 * (w.geometry.a_mm[0] + w.geometry.b_mm[0]),
			.5 * (w.geometry.a_mm[1] + w.geometry.b_mm[1]),
			.5 * (w.geometry.a_mm[2] + w.geometry.b_mm[2])
		] : w.geometry.at_mm);
		const rad = Math.max(.5, w.camera_focus?.radius_mm ?? w.radius_mm ?? 2);
		const dist = Math.max(rad / (.28 * Math.tan(17.5 * Math.PI / 180)), Math.max(2, this.radius * .04));
		let dir = w.camera_focus?.direction ?? null;
		if (!dir) {
			const yawR = this.pose.yaw * Math.PI / 180;
			const pitchR = this.pose.pitch * Math.PI / 180;
			dir = [
				Math.cos(pitchR) * Math.cos(yawR),
				Math.cos(pitchR) * Math.sin(yawR),
				Math.sin(pitchR)
			];
		}
		const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
		const eye = [
			center[0] + dir[0] / len * dist,
			center[1] + dir[1] / len * dist,
			center[2] + dir[2] / len * dist
		];
		this.setCameraPose(eye, center, animate);
		return true;
	}
	focusPart(query, animate = true, view) {
		if (!this.state) return false;
		const trimmed = query.trim();
		if (!trimmed) {
			this.fitView(false, animate, view);
			return true;
		}
		return this.focusInstances(this.matchParts(trimmed), animate, view);
	}
};
// ../viewport/web/src/player/load.ts
/** Done when all but `n` of `work` are. */
function allBut(n, work) {
	let left = work.length - n;
	return new Promise((done, failed) => {
		if (left <= 0) done();
		for (const w of work) w.then(() => --left === 0 && done(), failed);
	});
}
/** Whether anything may be drawn clear: now (someone may see through a solid part), or once a clear part named already has its shape. */
function drawsClear(m, roots) {
	return roots[1] !== 0xffffffff || m.instances.some((i) => i.clear);
}
/** Bundles and deltas loaded into the player. */
var PlayerScene = class extends PlayerParts {
	/** `geoBuf`'s size: room past the scene's words for a delta's (`applyDelta`). */
	geoCapBytes = 0;
	opsReg64 = false;
	/** What the passes were made for that a delta may change (`passFlagsOf`): another, and a delta is refused. */
	passFlags = "";
	revision = null;
	/** The scene's moment words as it was loaded: the GPU's are those of the moment shown. */
	firstMoments = /* @__PURE__ */ new Uint32Array(0);
	hasLoadedOnce = false;
	rootGpuError = null;
	bgCompile = Promise.resolve();
	/** Begins the library's other shaders, for scenes to come: once the first scene has all its own, whose first picture they held up. */
	warmLibrary = null;
	/**
	* The scene's background passes made and put to use (a moving picture's own, the compiled
	* formulas'). They wait for the scene's first picture (`afterFirstPicture`); a caller that asks
	* for them may draw none, so asking begins them.
	*/
	get compileReady() {
		this.firstPictureShown();
		return this.bgCompile;
	}
	/** The late passes this quality's picture uses, in use (begun by the asking); refused where one could not be made. */
	async latesUsed() {
		for (let seen; seen !== this.lates;) {
			seen = this.lates;
			if (this.passesLate) this.firstPictureShown();
			const unlessGone = (why) => {
				if (seen === this.lates) throw why;
			};
			if (this.sheetsLate) await seen.sheets.catch(unlessGone);
			if (QUALITY[this.resolvedQuality].shadows && !this.lampMade()) await seen.lamps.catch(unlessGone);
		}
	}
	/**
	* Show a bundle; one still inflating (`readBundleAsync`) has its passes compiled from its
	* manifest meanwhile (`prewarm`), its payload awaited where its buffers are written.
	*/
	async loadBundle(source, options) {
		let gen = ++this.generation;
		const tUpload0 = performance.now();
		this.pipes.pauseWarm();
		this.pipes.readGap = this.readGap;
		let warmHeld = true;
		let handedOff = false;
		const releaseWarm = () => {
			if (!warmHeld) return;
			warmHeld = false;
			this.pipes.resumeWarm();
		};
		try {
			const beside = Boolean(options?.preserveCamera && this.state && this.passes.eye);
			const warm = beside || !("buffer" in source) ? this.prewarm(source.manifest, !beside) : null;
			if (beside) {
				this.endPreviewHold();
				this.firstPictureShown();
				const { jobs } = warm.plan;
				const later = [...upgradeJobs(warm.plan, this.fused) ?? [], ...movingJobs(warm.plan)];
				const ready = [...jobs, ...later].every((j) => !j || this.pipes.ready(j.entry, j.code));
				const makePasses = async () => {
					const from = performance.now();
					const goesOn = () => this.playing || performance.now() - this.lastTimedAt < 1e3 || performance.now() - from > 1e4;
					if (!ready) await this.atRest(() => this.stale(gen) || goesOn());
					if (this.stale(gen)) return;
					await Promise.all(jobs.map((j) => this.pipes.compute(j.label, j.entry, j.code).catch(() => {})));
					if (this.playing) await Promise.all(later.map((j) => j && this.runInCompileBatch(() => this.pipes.computeInTurn(j.label, j.entry, j.code)).catch(() => {})));
				};
				await Promise.all([makePasses(), "buffer" in source ? source : source.bundle]);
				if (this.stale(gen)) return;
				gen = ++this.generation;
			} else if (this.state && "arriving" in source) {
				await source.bundle;
				if (this.stale(gen)) return;
			}
			const preserveCamera = Boolean(options?.preserveCamera && (this.state || this.hasLoadedOnce));
			if (preserveCamera) {
				if (this.state) {
					this.savedSelection = occurrences(this.state, this.getSelectedInstances());
					this.pendingSelectedQuery = null;
					this.pendingSelectedIndices = null;
				}
			} else {
				this.hasLoadedOnce = false;
				this.savedSelection = [];
				this.pendingSelectedQuery = null;
				this.pendingSelectedIndices = null;
				this.lastOverrideEntries = null;
				this.slicePlane = null;
				this.playing = false;
				this.stopGlide();
			}
			this.rootGpuError = null;
			this.bgUpgrading = false;
			this.previewHeld = false;
			this.firstPictureShown();
			this.setUndrawn([]);
			this.state = null;
			this.gbufState = null;
			this.gbufPose = null;
			this.passes = noPasses();
			this.passesLate = this.sheetsLate = false;
			this.lates = {
				sheets: Promise.resolve(),
				lamps: Promise.resolve()
			};
			this.directLut = null;
			this.hasFormulaBin = false;
			this.sheetsOverrideJobs = null;
			this.sheetsOverrideLoading = false;
			this.groundDirty = true;
			this.ground.clear();
			this.display.unbind(true);
			this.arrows.unbind();
			this.aoFilters.unbind();
			this.forgetHistory();
			const hadGpuScene = Boolean(this.geoBuf || this.tablesBuf || this.instBuf || this.geoHiTex);
			await this.idle();
			if (hadGpuScene) await this.device.queue.onSubmittedWorkDone();
			if (this.stale(gen)) return;
			const m = source.manifest;
			let payload = "buffer" in source ? void 0 : source.arriving;
			if (!payload) {
				const { buffer, binOffset } = "buffer" in source ? source : await source.bundle;
				payload = {
					buffer,
					binOffset,
					binLen: buffer.byteLength - binOffset
				};
				if (this.stale(gen)) return;
			}
			const sent = await this.sendGeometry(m, payload, gen);
			if (!sent) return;
			const bundle = "buffer" in source ? source : await source.bundle;
			if (this.stale(gen)) return;
			const { opsReg64, geoSplit } = this;
			const { geoAt } = sent;
			const useGeoHi = geoSplit < m.geo_bytes / 4;
			const hi = useGeoHi ? new Uint32Array(bundle.buffer, geoAt + geoSplit * 4, m.geo_bytes / 4 - geoSplit) : null;
			const uploaded = sent.low.then((all) => all ? makeGeoHi(this.device, hi, () => this.stale(gen)) : null);
			uploaded.catch(() => {});
			this.geoHiWords = hi && m.moment_words > 0 && m.moment_at + m.moment_words > geoSplit ? hi.slice() : null;
			this.firstMoments = new Uint32Array(bundle.buffer.slice(geoAt + m.moment_at * 4, geoAt + (m.moment_at + m.moment_words) * 4));
			const state = new SceneState(withoutGeometry(bundle));
			this.state = state;
			this.hasLoadedOnce = true;
			this.floorZ = m.lo[2];
			this.hasFormulas = hasFormulasOf(m);
			this.selectedInst = -1;
			this.selectedSet.clear();
			this.selectedCount = 0;
			this.overridesDirty = false;
			this.motionDirty = false;
			this.timeMotionDirty = false;
			this.dirtyOverrideInsts.clear();
			this.pendingComposite = false;
			this.hiResTiles = [];
			this.hiResTileIdx = 0;
			this.hiResValid = false;
			this.hiResGbufDirty = false;
			if (!preserveCamera) this.display.drop();
			this.time = preserveCamera ? m.time_span ? Math.min(Math.max(this.time, m.time_span[0]), m.time_span[1]) : 0 : m.time_span ? m.time_span[0] : 0;
			if (!m.time_span) this.playing = false;
			const savedMoments = preserveCamera && m.time_span ? state.setTime(this.time).moments : null;
			if (preserveCamera && this.lastOverrideEntries) this.restoreOverrides(this.lastOverrideEntries);
			if (!preserveCamera) {
				this.lastOverrideEntries = null;
				this.savedSelection = [];
				this.pendingSelectedQuery = null;
				this.pendingSelectedIndices = null;
				this.arrows.explicit = [];
				this.arrows.all = [];
				this.simOverlay.setOverlays([], () => {});
				this.onScalarOverlayChange?.(null);
			}
			this.simOverlay.setPartPaths(state.instances.map((i) => i.path));
			this.simOverlay.invalidateScene();
			const pendingQuery = preserveCamera ? this.pendingSelectedQuery : null;
			const pendingIndices = preserveCamera ? this.pendingSelectedIndices : null;
			this.pendingSelectedQuery = null;
			this.pendingSelectedIndices = null;
			this.initSelection(pendingIndices ?? (pendingQuery ? this.matchParts(pendingQuery) : this.resolveOccurrences(this.savedSelection)));
			this.savedSelection = [];
			const tables = state.buildTables(state.rebuildInstances());
			this.useTables(tables);
			const tablesCapBytes = Math.max(tables.words.byteLength + Math.min(tables.words.byteLength, 4194304), 1024);
			this.tablesCapBytes = tablesCapBytes;
			this.tablesBuf?.destroy();
			this.tablesBuf = this.storageBuf("tables", tablesCapBytes);
			this.device.queue.writeBuffer(this.tablesBuf, 0, tables.words);
			this.instBuf?.destroy();
			this.instBuf = this.storageBuf("insts", Math.max(state.instWords.byteLength, 16));
			this.device.queue.writeBuffer(this.instBuf, 0, state.instWords);
			if (!preserveCamera) {
				const [lo, hi] = state.sweptBounds();
				const { pose, center, radius } = fitPose(lo, hi, this.aspect(), -55, 30, this.fitInsets);
				this.placeCamera(options?.camera ?? {
					...pose,
					center,
					radius,
					time: this.time,
					whole: true
				});
			}
			this.lastLodRad = 0;
			this.pendingMoments = null;
			this.uploadMs = performance.now() - tUpload0;
			const tComp0 = performance.now();
			const hasClear = drawsClear(m, this.roots);
			const flags = {
				useGeoHi,
				opsReg64,
				hasClear
			};
			const plan = warm && sameFlags(warm.flags, flags) ? warm.plan : this.planShaders(m, flags);
			state.allowClearOverrides = plan.sheetsSupportsFormulas;
			if (!plan.sheetsSupportsFormulas && state.overrides.size > 0) {
				this.uploadTables(state.buildTables(state.rebuildInstances()));
				this.device.queue.writeBuffer(this.instBuf, 0, state.instWords);
			}
			this.usingInterp = plan.usingInterp;
			const bandRows = (interpreted) => interpreted && m.marched > 8e4 ? 64 : 0;
			this.rowsPerBand = bandRows(this.usingInterp || Boolean(plan.hybridCode));
			this.pacedBands = true;
			this.bandPxMs = 0;
			this.restBands = {
				px: 0,
				paced: false
			};
			this.watchdogBand = false;
			this.eyeRounds = 3;
			this.lampRounds = 3;
			this.movingEyeRounds = 3;
			this.movingLampRounds = 3;
			this.eyeBusy = this.lampBusy = 3;
			this.movingOverflowHold = 0;
			this.overflowBandRows = 0;
			this.movingScale = this.firstMovingScale();
			this.auto.survival = false;
			this.grain = new GhostGrain();
			this.moved = {
				rest: 0,
				ghosts: 0
			};
			const makePass = async (j) => ({
				label: j.label,
				pipeline: await this.pipes.compute(j.label, j.entry, j.code),
				bindings: j.bindings,
				group: null
			});
			const makeLater = async (j) => ({
				label: j.label,
				pipeline: await this.pipes.computeInTurn(j.label, j.entry, j.code),
				bindings: j.bindings,
				group: null
			});
			this.aoJobs = plan.aoJobs;
			this.sheetsOverrideJobs = plan.sheetsOverrideJobs;
			const late = this.latesOf(plan).filter((i) => !this.pipes.ready(plan.jobs[i].entry, plan.jobs[i].code));
			const jobs = plan.jobs.map((j, i) => late.includes(i) ? null : makePass(j));
			const begun = jobs.filter((j) => j !== null);
			const upgrade = upgradeJobs(plan, this.fused);
			const firsts = upgrade?.every((j) => this.pipes.ready(j.entry, j.code)) ? [] : firstJobs(plan, this.fused);
			const soon = (made) => {
				const passes = made.length > 0 ? allBut(1, begun).then(() => this.stale(gen) ? [] : Promise.all(made.map(makeLater))) : null;
				passes?.catch(() => {});
				return passes;
			};
			const liveMade = soon(state.live.parts.length > 0 ? plan.liveJobs ?? [] : []);
			const firstMade = soon(firsts);
			this.passFlags = passFlagsOf(m, hasClear, state.allowClearOverrides);
			this.revision = options?.revision ?? null;
			const clearJob = (entry, bindings) => makePass({
				label: entry,
				entry,
				code: liveWgsl(CLEAR_WGSL, entry),
				bindings
			});
			const clearJobs = Promise.all([
				clearJob("clear_frame", [42, 52]),
				clearJob("clear_left", [42]),
				clearJob("clear_fatom", [52]),
				...plan.paintAt === null ? [] : [clearJob("clear_painted", [42])]
			]);
			const [compiled, clears, geoHiTex] = await Promise.all([
				Promise.all(jobs),
				clearJobs,
				uploaded,
				this.display.made
			]);
			if (!geoHiTex || this.stale(gen)) {
				geoHiTex?.destroy();
				return;
			}
			this.geoHiTex = geoHiTex;
			this.geoHiView = geoHiTex.createView({ dimension: "2d-array" });
			if (savedMoments) this.uploadMoments(savedMoments);
			const p = this.passes;
			[p.eye, p.sheets, p.lamp, p.shade, p.planSheets] = [
				compiled[0],
				compiled[1],
				compiled[2],
				[compiled[3], null],
				compiled[4]
			];
			this.eyeLod = plan.eyeLod;
			p.shadePaint = plan.paintAt === null ? null : [compiled[plan.paintAt], null];
			p.planPaint = plan.planPaintAt === null ? null : compiled[plan.planPaintAt];
			p.sheetsPaint = plan.sheetsPaintAt === null ? null : compiled[plan.sheetsPaintAt];
			this.sheetsLate = plan.sheetsPaintAt !== null && p.sheetsPaint === null;
			this.passesLate = late.length > 0;
			const lateMade = new Map(late.map((idx) => {
				let used, refused;
				const made = new Promise((yes, no) => [used, refused] = [yes, no]);
				made.catch(() => {});
				return [idx, {
					made,
					used,
					refused
				}];
			}));
			this.lates = {
				sheets: Promise.all(late.filter((i) => i === plan.sheetsPaintAt).map((i) => lateMade.get(i).made)),
				lamps: Promise.all(late.filter((i) => i !== plan.sheetsPaintAt).map((i) => lateMade.get(i).made))
			};
			for (const made of Object.values(this.lates)) made.catch(() => {});
			if (state.hasAppearanceOverrides()) this.ensureSheetsOverride();
			p.clears = {
				frame: clears[0],
				left: clears[1],
				fatom: clears[2],
				painted: clears[3] ?? null
			};
			p.formula = formulaPassesOf(plan, compiled);
			this.directLut = p.formula ? plan.directLut : null;
			this.hasFormulaBin = Boolean(p.formula && plan.fastBins);
			this.shaderCompileMs = performance.now() - tComp0;
			this.roomPixels = 0;
			this.ensureFrameBuffers(Math.max(this.canvas.width, 1) * Math.max(this.canvas.height, 1));
			this.ensureAo();
			this.prepareEye(state);
			const movingList = movingJobs(plan);
			const bending = firstMade?.then((made) => {
				const f = p.formula;
				if (this.stale(gen) || !this.usingInterp || !f) return;
				for (const pass of made) this.bindPass(pass);
				f.marches = made;
			}).catch((e) => console.warn("[bending parts]", e));
			Promise.all([bending ? bending.then(() => makeLater(plan.groundJob)) : makeLater(plan.groundJob), this.ground.whenReady]).then(([pass]) => {
				if (this.stale(gen)) return;
				this.bindPass(pass);
				p.ground = pass;
				this.groundDirty = true;
				this.invalidateShading();
			}).catch((e) => console.warn("[ground shade]", e));
			const cached = !this.bgCompileActive && upgrade !== null && late.length === 0 && [...movingList, ...upgrade].every((j) => !j || this.pipes.ready(j.entry, j.code));
			this.markDirty(this.rowsPerBand > 0 && (!cached || Boolean(plan.hybridCode)));
			this.previewEpoch = -1;
			this.bgUpgrading = Boolean(plan.deferCompiled && plan.fastTexts);
			this.previewHeld = this.bgUpgrading;
			const firstPicture = [
				...late.map((i) => plan.jobs[i]),
				...movingList,
				...upgrade ?? []
			].filter((j) => j !== null).every((j) => this.pipes.ready(j.entry, j.code)) ? Promise.resolve() : new Promise((shown) => this.afterFirstPicture = shown);
			this.unasked = liveMade && {
				eye: 0,
				lamp: 0
			};
			liveMade?.then(async (made) => {
				await this.notInFlight();
				if (this.stale(gen) || !p.formula) return;
				p.formula.live = {
					ask: made.slice(0, -1),
					next: made.at(-1)
				};
				this.tellLive();
				for (const pass of made) this.bindPass(pass);
			}).catch((e) => console.warn("[formula cells]", e)).finally(() => {
				if (!this.stale(gen)) this.unasked = null;
			});
			this.bgCompile = firstPicture.then(async () => {
				if (upgrade) setTimeout(() => {
					if (!this.stale(gen)) this.endPreviewHold();
				}, PREVIEW_HELD_MS);
				const lateTasks = (which) => late.filter(which).map((idx) => ({
					kind: "late",
					idx,
					job: plan.jobs[idx]
				}));
				const tasks = lateTasks((idx) => idx === plan.sheetsPaintAt);
				const shown = () => !this.destroyed && this.passes === p;
				const wanted = (task) => task.kind === "late" ? shown() : !this.stale(gen);
				const install = async (idx, pass) => {
					await this.notInFlight();
					if (!shown()) throw new Error("Its scene is gone.");
					this.bindPass(pass);
					if (idx === plan.sheetsPaintAt) {
						p.sheetsPaint = pass;
						this.sheetsLate = false;
					} else if (idx > plan.formulaBase) p.formula.lampAgain = pass;
					else p.lamp = pass;
					if (idx === plan.sheetsPaintAt || QUALITY[this.resolvedQuality].shadows) this.markDirty(false);
				};
				let lateRemaining = late.length;
				let upgradeRemaining = 0;
				if (upgrade) {
					const order = upgrade.map((job, idx) => ({
						job,
						idx
					})).sort((a, b) => b.job.code.length - a.job.code.length);
					for (const { job, idx } of order) tasks.push({
						kind: "upgrade",
						idx,
						job
					});
					upgradeRemaining = upgrade.length;
				}
				let movingRemaining = 0;
				movingList.forEach((job, idx) => {
					if (job) {
						tasks.push({
							kind: "moving",
							idx,
							job
						});
						movingRemaining++;
					}
				});
				tasks.push(...lateTasks((idx) => idx !== plan.sheetsPaintAt));
				const movingMade = new Array(movingList.length).fill(null);
				let movingFailed = false;
				let movingInstalled = Promise.resolve();
				const installMoving = () => {
					movingInstalled = (async () => {
						if (movingFailed) return;
						await Promise.resolve();
						await this.idle();
						if (this.stale(gen)) return;
						for (const pass of movingMade) if (pass) this.bindPass(pass);
						[p.eyeFast, p.lampFast, p.sheetsFast, p.sheetsFastPaint, p.eyeAgainFast, p.lampAgainFast] = movingMade;
					})();
				};
				const fast = upgrade ? new Array(upgrade.length) : [];
				let upgradeFailed = false;
				let upgradeInstalled = Promise.resolve();
				const installUpgrade = () => {
					upgradeInstalled = (async () => {
						if (!upgrade || upgradeFailed || this.stale(gen)) return;
						await this.idle();
						if (this.stale(gen) || !p.formula) return;
						upgradeFormula(p.formula, plan, fast);
						this.writeLutCount();
						this.bgUpgrading = false;
						this.previewHeld = false;
						this.usingInterp = false;
						this.rowsPerBand = bandRows(Boolean(plan.hybridCode));
						this.bandPxMs = 0;
						if (this.moved.rest === 0) this.movingScale = this.firstMovingScale();
						this.pacedBands = this.rowsPerBand > 0;
						this.rebindAll();
						this.markDirty(false);
					})();
				};
				if (movingRemaining === 0) installMoving();
				let cursor = 0;
				const worker = async () => {
					while (cursor < tasks.length) {
						const task = tasks[cursor++];
						if (!wanted(task)) continue;
						if (task.kind === "upgrade" && upgradeFailed) continue;
						await this.runInCompileBatch(async () => {
							if (!wanted(task)) return;
							if (task.kind === "late") {
								const { used, refused } = lateMade.get(task.idx);
								await makeLater(task.job).then((pass) => install(task.idx, pass)).then(used, (e) => {
									refused(e);
									if (shown()) this.handleUncapturedGpuError(`${task.job.label}: ${e instanceof Error ? e.message : e}`);
								});
								if (--lateRemaining === 0 && shown()) this.passesLate = false;
							} else if (task.kind === "moving") {
								try {
									movingMade[task.idx] = await makeLater(task.job);
								} catch (e) {
									if (!movingFailed) console.warn("[moving passes]", e);
									movingFailed = true;
								}
								if (--movingRemaining === 0) installMoving();
							} else {
								if (!upgradeFailed) try {
									fast[task.idx] = await makeLater(task.job);
								} catch (e) {
									if (!upgradeFailed) console.warn("[background compile]", e);
									if (!(plan.movingHybrid && task.idx === fast.length - 1)) upgradeFailed = true;
								}
								if (--upgradeRemaining === 0) installUpgrade();
							}
						});
					}
				};
				await Promise.all(Array.from({ length: Math.min(8, tasks.length) }, () => worker()));
				await Promise.all([movingInstalled, upgradeInstalled]);
				if (upgrade && !upgradeFailed && !this.stale(gen)) this.makeNormals(gen, plan, makeLater).catch((e) => console.warn("[normals]", e));
			}).catch((e) => console.warn("[background compile]", e)).finally(() => {
				for (const { refused } of lateMade.values()) refused(/* @__PURE__ */ new Error("Not made."));
				if (this.passes === p) this.passesLate = false;
				if (!this.stale(gen)) {
					this.endPreviewHold();
					this.pipes.made();
					this.warmLibrary?.();
					this.warmLibrary = null;
				}
				releaseWarm();
			});
			handedOff = true;
			if (cached) await this.bgCompile;
		} finally {
			if (!handedOff) releaseWarm();
		}
	}
	/**
	* A scene's packed geometry [prg | tree | surf], at `geo_offset` of its payload, begun on its way to the GPU: Bank 0's words
	* (geometry.ts), all there once `low` says so. Before there is a scene to draw or move. Null once another load is begun.
	*/
	async sendGeometry(m, { buffer, binOffset, binLen, upTo }, gen) {
		if (!Number.isSafeInteger(binOffset) || binOffset < 0 || binOffset % 4 !== 0) throw new Error("Invalid geometry payload offset");
		checkGeometry(m, binLen);
		const { geoSplit, limitWords } = geoSplitOf(this.device, m.geo_bytes);
		const bank0Bytes = geoSplit * 4;
		const geoAt = binOffset + m.geo_offset;
		await upTo?.(m.patch_ops_offsets?.length ? buffer.byteLength : Math.min(geoAt + Math.max(m.tree_at * 4, 0), buffer.byteLength));
		if (this.stale(gen)) return null;
		const opsStaged = buildOpsReg64(new Uint8Array(buffer, geoAt, m.geo_bytes), m.meta_ops, m.tree_at, bank0Bytes, m.patch_ops_offsets);
		const geoCapBytes = geoSplit < m.geo_bytes / 4 ? Math.max(bank0Bytes, 16) : geoRoom(bank0Bytes, limitWords * 4);
		this.geoBuf?.destroy();
		this.geoHiTex?.destroy();
		this.geoHiTex = null;
		this.geoBuf = this.storageBuf("geo", geoCapBytes, GPUBufferUsage.COPY_SRC);
		this.geoSplit = geoSplit;
		this.geoCapBytes = geoCapBytes;
		this.opsReg64 = opsStaged.ok;
		const here = upTo && ((piece) => piece.buffer === buffer ? upTo(piece.byteOffset + piece.byteLength) : null);
		const low = writeGeo(this.device, this.geoBuf, writesOver(new Uint8Array(buffer, geoAt, bank0Bytes), opsStaged.writes), () => this.stale(gen), here);
		low.catch(() => {});
		return {
			geoAt,
			low
		};
	}
	/**
	* The compiled formulas' normals made and put to use, each read while the picture is at rest: most of a model's
	* shaders' text, and nothing is drawn while a browser reads one.
	*/
	async makeNormals(gen, plan, make) {
		const made = [];
		const jobs = normalJobs(plan, this.fused);
		while (await this.allIn(() => this.stale(gen))) {
			const job = jobs.next().value;
			if (!job) break;
			try {
				made.push(await make(job));
			} finally {
				if (!this.stale(gen)) this.pipes.made();
			}
		}
		await this.idle();
		const { formula } = this.passes;
		if (this.stale(gen) || !formula) return;
		for (const pass of made) this.bindPass(pass);
		upgradeNormals(formula, plan, made);
	}
	/** `PipelineCache.readGap`, by the GPU's own time: a picture's from its submit holds what the reading kept it waiting. (No load's: it would keep that one's shaders' text.) */
	readGap = (tookMs) => this.inMotion() && (this.lastGpuFrameMs ?? 0) < 40 ? 3 * Math.max(0, tookMs - 50) : 0;
	/** A scene's moving scale till a picture of it has told what it costs. */
	firstMovingScale() {
		return this.rowsPerBand > 0 ? .5 : .75;
	}
	planShaders(m, flags) {
		return shaderPlan(m, flags, this.fused, this.lodMode !== "auto", sharesPaint(this.device), (j) => this.pipes.ready(j.entry, j.code));
	}
	latesOf(plan) {
		return lateJobs(plan, QUALITY[this.resolvedQuality].shadows);
	}
	/**
	* The passes a manifest's scene likely takes (`shaderPlan`), and (`begin`) a start on compiling the first picture's, before its
	* payload is read: its ops in 64 registers where they are in Bank 0, its clear instances the manifest's.
	*/
	prewarm(m, begin = true) {
		const geoSplit = geoSplitOf(this.device, m.geo_bytes).geoSplit;
		const flags = {
			useGeoHi: geoSplit < m.geo_bytes / 4,
			opsReg64: m.tree_at <= geoSplit,
			hasClear: m.instances.some((i) => i.clear)
		};
		const plan = this.planShaders(m, flags);
		if (begin) for (const j of plan.jobs.filter((_, i) => !this.latesOf(plan).includes(i))) this.pipes.compute(j.label, j.entry, j.code).catch(() => {});
		return {
			flags,
			plan
		};
	}
	/** The revision of the scene shown (`LoadBundleOptions.revision`, or a delta's), if known. */
	get bundleRevision() {
		return this.revision;
	}
	/**
	* The scene shown as a bundle that loads it again (after a capture of another, or for other passes), with its revision:
	* its geometry read back from the GPU, which alone holds it.
	*/
	async readLoadedBundle() {
		const { state, revision, geoBuf, firstMoments } = this;
		if (!state || !geoBuf) return null;
		const m = state.bundle.manifest;
		const geo = await readGeo(this.device, geoBuf, this.geoHiTex, this.geoSplit, m.geo_bytes, () => this.state !== state);
		if (!geo) throw new Error("The scene changed while it was read.");
		new Uint32Array(geo.buffer).set(firstMoments, m.moment_at);
		return {
			bundle: {
				...state.bundle,
				manifest: {
					...m,
					geo_offset: 0
				},
				buffer: geo.buffer
			},
			revision
		};
	}
	/** What the scene shown says of its parts. */
	getManifest() {
		return this.state?.bundle.manifest ?? null;
	}
	getInstanceCount() {
		return this.state ? this.state.bundle.manifest.instances.length : 0;
	}
	getInstancePaths() {
		return this.state ? this.state.bundle.manifest.instances.map((i) => i.path) : [];
	}
	/**
	* Apply a delta (`parseDelta`) from the scene shown, keeping every pipeline, the camera, the
	* selection and the overrides: its words written after the geometry's, its instances, looks and
	* motion in place of theirs. False, the scene as it was, where the delta is not from the
	* revision shown, or needs other passes or more room than Bank 0 has: then load the bundle.
	*/
	async applyDelta(delta) {
		const gen = this.generation;
		const tUpload0 = performance.now();
		const old = this.state;
		const d = { ...delta.manifest };
		if (!old || !this.passes.eye || !this.geoBuf || this.revision === null || d.base_revision !== this.revision) return false;
		const was = old.bundle.manifest;
		const limitBytes = bank0Words(this.device) * 4;
		const baseBytes = was.geo_bytes;
		if (!Number.isSafeInteger(d.base_geo_words) || d.base_geo_words * 4 !== baseBytes || this.geoSplit * 4 < baseBytes || d.geo_bytes > limitBytes || delta.patch.byteLength !== d.patch_geo_bytes || d.patch_geo_bytes % 4 !== 0 || baseBytes + d.patch_geo_bytes !== d.geo_bytes) return false;
		const patch = delta.patch.slice();
		if (this.opsReg64 && d.patch_ops_offsets.length > 0) {
			if (!rewritePatchOpsReg64(patch, baseBytes, was.meta_ops * 4, d.patch_ops_offsets)) return false;
		}
		const manifest = {
			...was,
			name: d.name,
			lo: d.lo,
			hi: d.hi,
			cell: d.cell,
			clear_needs_formulas: d.clear_needs_formulas,
			clear_has_formulas: d.clear_has_formulas,
			bodies: d.bodies,
			shown: d.shown,
			instances: d.instances,
			looks: d.looks,
			moving_parts: d.moving_parts,
			deforming_bodies: d.deforming_bodies,
			time_span: d.time_span,
			motion: d.motion,
			belts: d.belts,
			geo_offset: was.geo_offset,
			geo_bytes: d.geo_bytes,
			patch_ops_offsets: [...was.patch_ops_offsets ?? [], ...d.patch_ops_offsets]
		};
		const motion = d.motion_kept ? old.bundle : delta;
		const state = new SceneState(withoutGeometry({
			manifest,
			buffer: old.bundle.buffer,
			binOffset: 0,
			motionXf: motion.motionXf,
			motionGroupXf: motion.motionGroupXf,
			motionMemberRel: motion.motionMemberRel,
			motionMoments: motion.motionMoments,
			strands: delta.strands
		}));
		state.allowClearOverrides = old.allowClearOverrides;
		return this.runIdle(async () => {
			await this.device.queue.onSubmittedWorkDone();
			if (this.stale(gen) || this.state !== old) return false;
			const nextTime = manifest.time_span ? Math.min(Math.max(this.time, manifest.time_span[0]), manifest.time_span[1]) : 0;
			const moments = manifest.time_span ? state.setTime(nextTime).moments : null;
			const overrides = this.lastOverrideEntries ? this.lastOverrideEntries.map((e) => ({ ...e })) : null;
			const selected = occurrences(old, this.getSelectedInstances());
			this.state = state;
			if (overrides) this.restoreOverrides(overrides);
			const tables = state.buildTables(state.rebuildInstances());
			if (passFlagsOf(manifest, drawsClear(manifest, tables.roots), state.allowClearOverrides) !== this.passFlags) {
				this.state = old;
				if (overrides) this.lastOverrideEntries = overrides;
				return false;
			}
			this.time = nextTime;
			if (!manifest.time_span) this.playing = false;
			this.pendingMoments = null;
			this.motionDirty = false;
			this.timeMotionDirty = false;
			this.overridesDirty = false;
			this.forgetHistory();
			this.dirtyOverrideInsts.clear();
			this.pendingComposite = false;
			if (d.geo_bytes > this.geoCapBytes) {
				const cap = geoRoom(d.geo_bytes, limitBytes);
				const grown = this.storageBuf("geo", cap, GPUBufferUsage.COPY_SRC);
				const enc = this.device.createCommandEncoder();
				enc.copyBufferToBuffer(this.geoBuf, 0, grown, 0, baseBytes);
				this.device.queue.submit([enc.finish()]);
				this.geoBuf.destroy();
				this.geoBuf = grown;
				this.geoCapBytes = cap;
			}
			if (d.patch_geo_bytes > 0) this.device.queue.writeBuffer(this.geoBuf, baseBytes, patch);
			this.geoSplit = d.geo_bytes / 4;
			this.simOverlay?.setPartPaths(state.instances.map((i) => i.path));
			this.simOverlay?.invalidateScene();
			this.initSelection(this.resolveOccurrences(selected));
			this.uploadTables(tables);
			if (!this.instBuf || this.instBuf.size < state.instWords.byteLength) {
				this.instBuf?.destroy();
				this.instBuf = this.storageBuf("insts", Math.max(state.instWords.byteLength, 16));
			}
			this.device.queue.writeBuffer(this.instBuf, 0, state.instWords);
			this.prepareEye(state);
			this.uploadMoments(moments);
			if (state.live.room > this.liveRoom) this.ensureFrameBuffers(this.roomPixels);
			this.tellLive();
			this.revision = d.revision;
			this.lastAddedAt = performance.now();
			this.uploadMs = performance.now() - tUpload0;
			this.shaderCompileMs = 0;
			this.rebindAll();
			this.groundDirty = true;
			this.markDirty(false);
			return true;
		});
	}
};
// ../viewport/web/src/player/player.ts
var MAX_VISIBLE_ROWS = 64;
async function makeReady() {
	const device = await openDevice();
	return readyOn(device).catch((e) => {
		device.destroy();
		throw e;
	});
}
async function readyOn(device) {
	const format = navigator.gpu.getPreferredCanvasFormat();
	const cache = new PipelineCache(device, /* @__PURE__ */ new Map());
	const display = displayPipelines(device, cache, format);
	const composite = display.composite();
	composite.catch(() => {});
	const [fused, studio, seedPipe, blitPipe] = await Promise.all([
		probeFma(device).then((fma) => {
			const { scene, shade } = baseShaders(fma).single;
			const { eye, eyeAgain } = scene(true);
			for (const j of [
				eye,
				eyeAgain,
				shade(true)(false)
			]) cache.compute(j.label, j.entry, j.code).catch(() => {});
			return fma;
		}),
		StudioEnv.create(device, 0),
		device.createComputePipelineAsync({
			label: "reproj-seed",
			layout: "auto",
			compute: {
				module: cache.module("reproj-seed", REPROJ_SEED_WGSL),
				entryPoint: "seed"
			}
		}),
		display.blit(),
		...[
			"clear_frame",
			"clear_left",
			"clear_fatom",
			"clear_painted"
		].map((entry) => cache.compute(entry, entry, liveWgsl(CLEAR_WGSL, entry)).catch(() => null))
	]);
	const ready = {
		device,
		lost: false,
		format,
		fused,
		studio,
		composite,
		blitPipe,
		seedPipe,
		cache,
		rest: async () => {}
	};
	device.lost.then(() => ready.lost = true);
	return ready;
}
/** The next player's, made before there is one (`WebGpuPlayer.prepare`). */
var prepared = null;
/** A WebGPU viewport of an Ink scene: loads bundles and deltas, and does what the user asks of the picture. */
var WebGpuPlayer = class WebGpuPlayer extends PlayerScene {
	/** This player moves parts by `PartOverride.transform` (SE(3) deltas), refitting rather than rebuilding. */
	supportsTransformOverrides = true;
	onErrorCb;
	onUndrawnCb;
	undrawn = [];
	/**
	* Makes ahead what the next player draws with, so its model is all it waits for: called where one is likely to be
	* opened. The browser keeps what it makes of a shader, so later ones take little.
	*/
	static async prepare() {
		const ahead = prepared ??= makeReady();
		try {
			const ready = await ahead;
			const { cache, fused, device } = ready;
			device.lost.then(() => {
				if (prepared === ahead) prepared = null;
			});
			await cache.warmBase(firstShaders(fused, sharesPaint(device)), () => ready.rest());
		} catch (e) {
			if (prepared === ahead) prepared = null;
			throw e;
		}
	}
	static async create(canvas, options) {
		const ahead = prepared;
		prepared = null;
		const early = await ahead?.catch(() => null);
		const ready = early && !early.lost ? early : await makeReady();
		const { device, format, fused, studio, composite, blitPipe, seedPipe, cache } = ready;
		const context = canvas.getContext("webgpu");
		if (!context) {
			device.destroy();
			throw new Error("Failed to create WebGPU canvas context.");
		}
		context.configure({
			device,
			format,
			alphaMode: "opaque"
		});
		const player = new WebGpuPlayer(canvas, device, context, format, fused, studio, composite, blitPipe, seedPipe, cache);
		ready.rest = async () => player.hasLoadedOnce && player.allIn(() => player.destroyed);
		player.warmLibrary = () => void cache.warmBase(baseShaders(fused).jobs, ready.rest);
		player.onErrorCb = options?.onError;
		player.onUndrawnCb = options?.onUndrawn;
		device.addEventListener("uncapturederror", (ev) => {
			const msg = ev.error?.message || String(ev.error);
			player.handleUncapturedGpuError(msg);
		});
		device.lost.then((info) => {
			if (!player.destroyed) {
				const msg = `WebGPU device lost (${info.reason}): ${info.message}`;
				console.error(msg);
				options?.onError?.(msg);
			}
		});
		return player;
	}
	setUndrawn(instances) {
		const all = this.state?.bundle.manifest.instances;
		const paths = [...new Set(instances.flatMap((i) => all?.[i]?.path ?? []))];
		if (paths.join("\n") === this.undrawn.join("\n")) return;
		this.undrawn = paths;
		this.onUndrawnCb?.(paths);
	}
	/**
	* Surfaces the first root WebGPU error for the current scene without letting cascading
	* secondary `"is invalid due to a previous error"` messages overwrite it.
	*/
	handleUncapturedGpuError(msg) {
		console.error("[WebGPU uncaptured error]", msg);
		const isCascading = msg.includes("is invalid due to a previous error");
		if (isCascading && this.rootGpuError !== null) return;
		if (!isCascading && this.rootGpuError === null) this.rootGpuError = msg;
		this.onErrorCb?.(msg);
	}
	/** Enable or disable progressive native-resolution (e.g. 5K) tiled crisp snap-back when settled. */
	setNativeHiRes(enabled) {
		const next = Boolean(enabled);
		if (this.nativeHiRes === next) return;
		this.nativeHiRes = next;
		if (!next) this.display.dropHiRes();
		this.markDirty(false);
	}
	getNativeHiRes() {
		return this.nativeHiRes;
	}
	/** Configure weak-GPU / low-power interactive shading budget ('auto' | true | false). */
	setLowPowerMode(mode) {
		const next = mode === "auto" ? "auto" : Boolean(mode);
		if (this.lowPowerMode === next) return;
		this.lowPowerMode = next;
		this.markDirty(false);
	}
	getLowPowerMode() {
		return this.lowPowerMode;
	}
	/**
	* How the picture spends the GPU (`QUALITY`): `auto` (from AUTO_START) steps among
	* `performance`, `standard` and `studio` by measured moving frame time (and below `performance`
	* where even that is slow: AUTO_SURVIVAL); any other is held. An old name (`low`, `light`,
	* `medium`, `high`, `balanced`, `ultra`) is taken as its new one; an unknown one throws.
	*/
	setQuality(asked) {
		const tier = typeof asked === "string" ? parseQualityTier(asked) : null;
		if (tier === null) throw new Error(`unknown quality: ${String(asked)}`);
		if (tier === this.quality) return;
		this.quality = tier;
		this.auto = new AutoQuality();
		if (!this.resolveQuality(tier === "auto" ? "performance" : tier)) this.onQualityChange?.({
			tier: this.quality,
			resolved: this.resolvedQuality
		});
		this.markDirty(false);
	}
	getQuality() {
		return this.quality;
	}
	getResolvedQuality() {
		return this.resolvedQuality;
	}
	/** Told of each change of quality, asked for or `auto`'s own. */
	setOnQualityChange(cb) {
		this.onQualityChange = cb;
	}
	/** Re-present the retained picture and copy it before WebGPU releases the
	* canvas texture. This includes the final sharpening at full device size,
	* without stopping playback or changing the camera for an inspection. */
	async captureCanvasPng() {
		if (this.inFlight) await this.notInFlight();
		this.holdFrame = true;
		try {
			if (this.dirty && !await this.step(0)) throw new Error("Picture is not ready.");
		} finally {
			this.holdFrame = false;
		}
		const d = this.display;
		if (this.destroyed || !this.state || !d.shownTex) throw new Error("No displayed picture.");
		const enc = this.device.createCommandEncoder({ label: "snapshot-present" });
		d.present(enc, d.blitGroupOf(d.shownTex.createView()));
		this.device.queue.submit([enc.finish()]);
		return new Promise((resolve, reject) => {
			this.canvas.toBlob((blob) => blob ? resolve(blob) : reject(/* @__PURE__ */ new Error("PNG encoding failed.")), "image/png");
		});
	}
	async capturePng(options) {
		if (this.destroyed || !this.state) throw new Error("No scene is currently loaded in the viewport.");
		const prevAutoLoop = this.autoLoop;
		this.autoLoop = false;
		this.holdFrame = true;
		try {
			if (this.bgUpgrading) await this.compileReady;
			await this.latesUsed();
			if (this.inFlight) await this.notInFlight();
			await this.flushPendingWork();
			await this.waitNoIdlePending();
			if (this.destroyed || !this.state) throw new Error("Viewport was destroyed before capture.");
			this.stopGlide();
			this.lastMoveAt = -1e400;
			const d = this.display;
			for (let attempt = 0; attempt < 4 && (this.dirty || this.restSample === 0 || !d.dispTex || this.renderW === 0 || this.renderH === 0); attempt++) {
				await this.waitNoIdlePending();
				if (this.destroyed || !this.state) throw new Error("Viewport was destroyed before capture.");
				await this.latesUsed();
				this.dirty = true;
				this.restSample = 0;
				await this.step(0);
				await this.flushPendingWork();
			}
			if (this.destroyed || !this.state) throw new Error("Viewport was destroyed before capture.");
			if (this.dirty || this.restSample === 0 || !d.dispTex || this.dispW <= 0 || this.dispH <= 0) throw new Error("Viewport display texture is not ready.");
			const hiRes = d.shownTex !== null && d.shownTex === d.hiResTex && d.hiResTexSize[0] > 0;
			return await d.snapshot(hiRes ? d.hiResTexSize[0] : this.dispW, hiRes ? d.hiResTexSize[1] : this.dispH, options);
		} finally {
			this.autoLoop = prevAutoLoop;
			this.holdFrame = false;
		}
	}
	/** AO on or off whatever the quality (null: as the quality draws it, only `studio`). */
	setAo(enabled) {
		const next = enabled === null ? null : Boolean(enabled);
		if (this.aoOverride === next) return;
		this.aoOverride = next;
		this.ensureAo();
		this.markDirty(false);
	}
	/** Configure hierarchical LOD proxy threshold in pixels ('auto' or explicit px; 0 disables LOD). */
	setLod(mode) {
		const next = mode === "auto" ? "auto" : Number.isFinite(mode) ? Math.max(0, mode) : "auto";
		if (this.lodMode === next) return;
		this.lodMode = next;
		this.histValid = false;
		if (next !== "auto" && !this.eyeLod && this.state) {
			this.reloadForLod().catch((e) => console.warn("[setLod]", e));
			return;
		}
		this.markDirty(false);
	}
	async reloadForLod() {
		while (this.lodMode !== "auto" && !this.eyeLod && this.state) {
			const state = this.state;
			const b = await this.readLoadedBundle().catch((e) => {
				if (this.state === state) throw e;
				return null;
			});
			if (b) return this.loadBundle(b.bundle, {
				preserveCamera: true,
				revision: b.revision ?? void 0
			});
		}
	}
	getLod() {
		return this.lodMode;
	}
	setStudio(index) {
		const n = STUDIO_PRESETS.length;
		const i = Number.isFinite(index) ? Math.round(index) : 0;
		this.presetIndex = (i % n + n) % n;
		this.studio.rebuild(this.device, this.presetIndex);
		this.seedFrom = null;
		this.seedsLive = false;
		this.markDirty(false);
		return STUDIO_PRESETS[this.presetIndex].name;
	}
	cycleStudio() {
		return this.setStudio(this.presetIndex + 1);
	}
	destroy() {
		this.destroyed = true;
		this.warmLibrary = null;
		this.generation++;
		this.endInFlight();
		this.wakeIdleDone();
		this.pendingWork = [];
		this.restStatPending = [];
		this.resetEye();
		this.pipes.clear();
		for (const b of [
			this.camBuf,
			this.layBuf,
			this.litBuf,
			this.roundBuf,
			this.flayBuf,
			this.fargsBuf,
			this.statBuf,
			this.statRead,
			this.movingStatRead,
			...this.restStatRead
		]) b.destroy();
		for (const b of [
			this.aoFilters,
			this.display,
			this.simOverlay
		]) b.destroy();
		for (const b of [
			this.geoBuf,
			this.geoHiTex,
			this.tablesBuf,
			this.instBuf,
			this.gbuf,
			this.veilBuf,
			this.imageBuf,
			this.todoBuf,
			this.leftBuf,
			this.fmemBuf,
			this.fatomBuf,
			this.liveBuf
		]) b?.destroy();
		for (const b of [
			this.selectedBuf,
			this.motionBuf,
			this.arrows,
			this.seedTex?.tex,
			this.seedCamBuf,
			this.studio.texture,
			this.ground,
			this.timer
		]) b?.destroy();
		this.context.unconfigure();
		this.device.destroy();
	}
	/** Never mistake a refining picture for empty space, or wait across a move or reload. */
	async finishRestFrame() {
		if (this.playing || this.fly || this.zoomLeft || performance.now() - this.lastMoveAt < 110) return false;
		const epoch = this.pickEpoch;
		const gen = this.generation;
		await this.notInFlight();
		return !this.stale(gen) && this.pickEpoch === epoch;
	}
	/**
	* Waits for the frame being drawn, for a click on what it shows: false where the view or the scene
	* changed meanwhile. A model playing under a still camera is clicked as any other.
	*/
	async finishClickedFrame() {
		if (this.fly || this.zoomLeft) return false;
		const { pose, generation } = this;
		await this.notInFlight();
		return !this.stale(generation) && this.pose === pose;
	}
	/**
	* Which pixels would pick this occurrence, without changing selection. Sample up to 64
	* canvas-relative CSS rows in the resting view. A tile or proxy needs an exact row trace.
	* Null for a busy or stale picture. Only known hits contribute to the intervals.
	*/
	async visibleRows(instance, asked) {
		if (this.inFlight && !await this.finishRestFrame()) return null;
		const state = this.state;
		if (!state || this.destroyed || !Number.isInteger(instance) || !state.bundle.manifest.instances[instance]) return null;
		if (this.fly || this.zoomLeft || this.playing || this.inFlight || this.pickPending || this.restSample < 1 || this.gbufState !== state || performance.now() - this.lastMoveAt < 110) return null;
		const rect = this.canvas.getBoundingClientRect();
		const w = this.renderW;
		const h = this.renderH;
		const retrace = this.gbufInexact();
		if (!this.gbuf || !this.veilBuf || !w || !h || !(rect.width > 0 && rect.height > 0)) return null;
		if (retrace && !this.canRetrace()) return null;
		const [jx, jy] = this.lastJitter;
		const epoch = this.pickEpoch;
		const rows = [...new Set(asked.slice(0, MAX_VISIBLE_ROWS).filter((y) => y >= 0 && y < rect.height).map((y) => Math.min(h - 1, Math.max(0, Math.round(y / rect.height * h - .5 - jy)))))].sort((a, b) => a - b);
		const location = (read) => {
			const sx = rect.width / w;
			const sy = rect.height / h;
			const x = (c) => (c + .5 + jx) * sx;
			return {
				pixel: [sx, sy],
				rows: read.map((r, i) => ({
					y: (rows[i] + .5 + jy) * sy,
					complete: r.complete,
					runs: r.runs.map(([a, b]) => [x(a), x(b)]),
					scene: r.scene && [x(r.scene[0]), x(r.scene[1])]
				}))
			};
		};
		if (!rows.length) return location([]);
		const gen = this.generation;
		const rowBytes = w * 64;
		const staging = this.device.createBuffer({
			size: rows.length * rowBytes,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
		});
		let backup = null;
		try {
			if (retrace) {
				if (this.hiResGbufDirty) this.writeFrameCam(this.lastRenderPose ?? this.pose, w, h, this.lastRenderAspect, jx, jy);
				backup = this.rowBackup(w, "locate-row-backup");
			}
			let enc = this.device.createCommandEncoder();
			for (const [i, row] of rows.entries()) {
				if (backup) this.retraceRow(enc, backup, row, w);
				enc.copyBufferToBuffer(this.gbuf, row * w * 32, staging, i * rowBytes, w * 32);
				enc.copyBufferToBuffer(this.veilBuf, row * w * 32, staging, i * rowBytes + w * 32, w * 32);
				if (backup) this.restoreRow(enc, backup, row, w);
				if (backup || i === rows.length - 1) {
					this.device.queue.submit([enc.finish()]);
					if (i < rows.length - 1) enc = this.device.createCommandEncoder();
				}
			}
			try {
				await staging.mapAsync(GPUMapMode.READ);
			} catch {
				return null;
			}
			if (this.stale(gen) || this.state !== state || this.pickEpoch !== epoch) return null;
			return location(rowRuns(staging.getMappedRange(), w, rows.length, instance, (i) => Boolean(state.overrides.get(i)?.ghost), (i) => state.partOf(i)));
		} finally {
			staging.destroy();
			backup?.destroy();
		}
	}
	/** The G-buffer does not hold the full frame's exact hits: LOD proxies drew it, or a native tile was drawn over it. */
	gbufInexact() {
		return this.lastLodRad > 0 || this.hiResGbufDirty;
	}
	/** A row of the full frame can be traced again (`retraceRow`). */
	canRetrace() {
		return this.passes.eye !== null && this.leftBuf !== null;
	}
	/** `cam` back to the full frame's (`w` x `h` through jitter `jx`, `jy`), where a native tile's sub-frustum was. */
	writeFrameCam(pose, w, h, aspect, jx, jy) {
		const [r, u, f0] = poseAxes(pose);
		const lens = getLensScale();
		const sx = 2 * jx / w * aspect * lens;
		const sy = -2 * jy / h * lens;
		const f = [
			f0[0] + r[0] * sx + u[0] * sy,
			f0[1] + r[1] * sx + u[1] * sy,
			f0[2] + r[2] * sx + u[2] * sy
		];
		this.device.queue.writeBuffer(this.camBuf, 0, packCam(pose.eye, r, u, f, lens, aspect, w, h, this.lastOrthoDistance));
	}
	/** Room for one row of `w` pixels' `gbuf` and `veil` entries (`retraceRow`). */
	rowBackup(w, label) {
		return this.device.createBuffer({
			label,
			size: w * 64,
			usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST
		});
	}
	/**
	* Encodes row `row` (of `w` pixels) traced again exactly, without LOD proxies, at the camera on
	* `cam`, into `gbuf` and `veil`, the row as drawn kept in `backup` first (`restoreRow` puts it back).
	* Submit before encoding another: it writes `round`.
	*/
	retraceRow(enc, backup, row, w) {
		const passes = this.passes;
		enc.copyBufferToBuffer(this.gbuf, row * w * 32, backup, 0, w * 32);
		enc.copyBufferToBuffer(this.veilBuf, row * w * 32, backup, w * 32, w * 32);
		this.device.queue.writeBuffer(this.roundBuf, 0, packRound(row, 1, void 0, this.allHere(false)));
		enc.clearBuffer(this.leftBuf, 0, 320);
		if (passes.formula && this.fatomBuf) enc.clearBuffer(this.fatomBuf, 0, FORMULA_CTL_BYTES);
		const fe = new FrameEncoder(this.timer, this.fargsBuf, false);
		fe.pass(enc, passes.eye, Math.ceil(w / 8), 1);
		if (passes.formula && this.fcap >= w) fe.formulaRounds(enc, passes, false, Math.max(8, this.eyeRounds));
		this.encodeSheets(fe, enc, false);
	}
	/** Puts back the row `retraceRow` kept in `backup`. */
	restoreRow(enc, backup, row, w) {
		enc.copyBufferToBuffer(backup, 0, this.gbuf, row * w * 32, w * 32);
		enc.copyBufferToBuffer(backup, w * 32, this.veilBuf, row * w * 32, w * 32);
	}
	/**
	* What the picture last drawn shows at `u`, `v` (0..1 from its top left): the instance (-1: none),
	* which of its pieces is `drawn` there, and the point of it, of the scene `state`; null where unfinished or the player changed.
	* `exact` traces the row again where LOD proxies drew it; one a native tile was drawn over always
	* is. All it encodes is submitted before it first waits, so frames may be drawn meanwhile.
	*/
	async readPicture(u, v, exact) {
		const state = this.gbufState;
		const retrace = exact ? this.gbufInexact() : this.hiResGbufDirty;
		if (!state || retrace && (state !== this.state || !this.canRetrace())) return null;
		const gen = this.generation;
		const w = this.renderW;
		const h = this.renderH;
		const aspect = this.lastRenderAspect > 0 ? this.lastRenderAspect : w / Math.max(h, 1);
		const orthoDistance = this.lastOrthoDistance;
		const [jx, jy] = this.lastJitter;
		const from = this.lastRenderPose ?? this.gbufPose ?? this.pose;
		const pose = {
			eye: [...from.eye],
			yaw: from.yaw,
			pitch: from.pitch
		};
		const px = Math.min(w - 1, Math.max(0, Math.round(u * w - .5 - jx)));
		const py = Math.min(h - 1, Math.max(0, Math.round(v * h - .5 - jy)));
		const idx = py * w + px;
		const staging = this.device.createBuffer({
			size: 64,
			usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
		});
		let rowBackup = null;
		try {
			const enc = this.device.createCommandEncoder();
			if (retrace) {
				if (this.hiResGbufDirty) this.writeFrameCam(pose, w, h, aspect, jx, jy);
				rowBackup = this.rowBackup(w, "pick-row-backup");
				this.retraceRow(enc, rowBackup, py, w);
			}
			enc.copyBufferToBuffer(this.gbuf, idx * 32, staging, 0, 32);
			enc.copyBufferToBuffer(this.veilBuf, idx * 32, staging, 32, 32);
			if (rowBackup) this.restoreRow(enc, rowBackup, py, w);
			this.device.queue.submit([enc.finish()]);
			try {
				await staging.mapAsync(GPUMapMode.READ);
			} catch {
				return null;
			}
			if (this.stale(gen) || !this.state) return null;
			const hit = readHit(staging.getMappedRange(), (i) => Boolean(state.overrides.get(i)?.ghost));
			return hit && {
				inst: hit.inst < 0 ? hit.inst : state.partOf(hit.inst),
				drawn: hit.inst,
				point: pixelHit(pose, px + .5 + jx, py + .5 + jy, w, h, aspect, hit.t, orthoDistance),
				state
			};
		} finally {
			staging.destroy();
			rowBackup?.destroy();
		}
	}
	/**
	* The part shown at a point of the page, selected: null over empty space, 'busy' where the picture
	* could not be read (it is moving, unfinished, or another pick has it), which says nothing of either.
	*/
	async pick(clientX, clientY) {
		if (this.inFlight && !await this.finishClickedFrame()) return "busy";
		if (!this.state || !this.gbufState || !this.gbuf || !this.veilBuf || this.renderW === 0 || this.pickPending || this.inFlight || this.destroyed) return "busy";
		this.pickPending = true;
		try {
			const rect = this.canvas.getBoundingClientRect();
			const hit = await this.readPicture((clientX - rect.left) / Math.max(rect.width, 1), (clientY - rect.top) / Math.max(rect.height, 1), true);
			if (!hit || !this.state) return "busy";
			if (hit.inst < 0) {
				this.selectInstances([]);
				return null;
			}
			const { point } = hit;
			const hitInstMeta = hit.state.bundle.manifest.instances[hit.inst];
			if (this.state !== hit.state) {
				const hitPath = hitInstMeta?.path;
				if (!hitPath) return "busy";
				const [remapped] = this.resolveOccurrences(occurrences(hit.state, [hit.inst]));
				if (remapped === void 0) {
					this.selectInstances([]);
					return null;
				}
				this.selectInstances([remapped]);
				return {
					instance: remapped,
					path: hitPath,
					point,
					fromPreviousScene: true
				};
			}
			this.selectInstances([hit.inst]);
			return {
				instance: hit.inst,
				path: hitInstMeta?.path ?? `part ${hit.inst}`,
				point
			};
		} finally {
			this.pickPending = false;
		}
	}
	/**
	* Reads how far the surface under a zoom's pointer is, for the zoom to be about it. The glide does
	* not wait, nor is a frame held. (Called where no frame is being encoded: at an event, or as `step` begins.)
	*/
	findZoomSurface() {
		const at = this.zoomAt;
		if (!at?.unread || !this.state || this.gbufState !== this.state || !this.gbuf || !this.veilBuf || this.renderW === 0) return;
		at.unread = false;
		if (this.hiResGbufDirty && !this.canRetrace()) return;
		const xf = this.prevXf;
		const time = this.prevCam?.time ?? this.time;
		const slice = this.lastRenderSlice;
		this.readPicture(at.u, at.v, false).then((hit) => {
			if (!hit || hit.inst < 0 || hit.state !== this.state || this.zoomAt !== at) return;
			const depth = depthOf(this.pose, hit.point);
			if (!(depth > 0 && depth < 1e400)) return;
			if (this.orbitZoomSurface && (xf || !hit.state.hasTransformOverrides())) {
				const placement = (xf ?? hit.state.baseXf).slice(hit.drawn * 12, hit.drawn * 12 + 12);
				at.surface = {
					inst: hit.drawn,
					xf: placement,
					time,
					slice
				};
			}
			this.zoomOnto(at, depth);
		});
	}
	/**
	* Profile one frame's per-pass GPU compute times (ms) using WebGPU `timestamp-query`. At rest,
	* `fresh` draws its first sample; else the sample after the last one drawn (its guesses from that).
	*/
	async profilePasses(moving, forcedScale = 1, fresh = true) {
		return this.timer.profile(() => this.flushPendingWork(), async () => {
			const savedScale = this.movingScale;
			this.movingScale = forcedScale;
			this.forceFrame(moving, fresh);
			try {
				await this.step(1 / 60);
				await this.flushPendingWork();
			} finally {
				this.movingScale = savedScale;
			}
		});
	}
	/** The next `step` draws: a moving frame (an orbit), else a resting one from its first sample (`fresh`) or the next. */
	forceFrame(moving, fresh) {
		if (moving) this.orbit(2.5, 0);
		else {
			this.lastMoveAt = 0;
			this.dirty = true;
			this.previewEpoch = Math.min(this.previewEpoch, this.pickEpoch - 1);
			if (fresh) this.restSample = 0;
		}
	}
	/** Benchmark helper: run N forced frames at specified scale & moving/rest mode. */
	async benchmark(frames, moving, forcedScale = 1) {
		const savedScale = this.movingScale;
		const times = [];
		let w = 0, h = 0;
		for (let i = 0; i < frames; i++) {
			this.movingScale = forcedScale;
			this.forceFrame(moving, i === 0);
			await this.notInFlight();
			const st = await this.step(1 / 60);
			if (st) {
				times.push(st.ms);
				w = st.width;
				h = st.height;
			}
		}
		await this.flushPendingWork();
		this.movingScale = savedScale;
		times.sort((a, b) => a - b);
		const avgMs = times.reduce((a, b) => a + b, 0) / Math.max(times.length, 1);
		return {
			avgMs,
			minMs: times[0] ?? 0,
			maxMs: times[times.length - 1] ?? 0,
			p50Ms: times[Math.floor(times.length / 2)] ?? 0,
			fps: avgMs > 0 ? 1e3 / avgMs : 0,
			width: w,
			height: h,
			shaderCompileMs: this.shaderCompileMs,
			uploadMs: this.uploadMs
		};
	}
};
// ../viewport/web/src/overlay_colorbar.ts
var ColorbarHud = class {
	root = null;
	host;
	constructor(canvas) {
		this.host = canvas.parentElement;
	}
	update(active, dark) {
		if (!active || !this.host || typeof document === "undefined") {
			this.remove();
			return;
		}
		if (!this.root) {
			const el = document.createElement("div");
			el.className = "ink-sim-colorbar";
			el.setAttribute("aria-label", "Simulation scalar colorbar");
			Object.assign(el.style, {
				position: "absolute",
				right: "20px",
				bottom: "20px",
				pointerEvents: "none",
				userSelect: "none",
				display: "flex",
				flexDirection: "column",
				alignItems: "flex-end",
				gap: "10px",
				fontFamily: "ui-monospace, SFMono-Regular, \"JetBrains Mono\", Menlo, monospace",
				fontSize: "11px",
				lineHeight: "1",
				fontVariantNumeric: "tabular-nums"
			});
			if (getComputedStyle(this.host).position === "static") this.host.style.position = "relative";
			this.host.appendChild(el);
			this.root = el;
		}
		const { title, scalar } = active;
		const heading = scalar.units.trim() ? `${title.trim()} (${scalar.units.trim()})` : title.trim();
		const ink = dark ? "#E8ECF2" : "#1A1D22";
		const shadow = dark ? "0 1px 2px rgba(0,0,0,0.65)" : "0 1px 2px rgba(255,255,255,0.75)";
		const border = dark ? "rgba(255,255,255,0.16)" : "rgba(20,24,30,0.16)";
		const center = effectiveCenter(scalar);
		const ticks = niceTicks(scalar.min, scalar.max, scalar.colormap, center, 5);
		this.root.style.color = ink;
		this.root.style.textShadow = shadow;
		this.root.replaceChildren();
		if (heading) {
			const headEl = document.createElement("div");
			headEl.textContent = heading;
			headEl.style.fontWeight = "500";
			headEl.style.letterSpacing = "0.01em";
			this.root.appendChild(headEl);
		}
		const body = document.createElement("div");
		Object.assign(body.style, {
			display: "flex",
			alignItems: "stretch",
			gap: "6px",
			height: "160px"
		});
		const ticksCol = document.createElement("div");
		Object.assign(ticksCol.style, {
			position: "relative",
			height: "160px",
			minWidth: "36px"
		});
		for (const tick of ticks) {
			const lbl = document.createElement("span");
			lbl.textContent = tick.label;
			Object.assign(lbl.style, {
				position: "absolute",
				right: "0",
				top: `${(1 - tick.t) * 100}%`,
				transform: "translateY(-50%)",
				whiteSpace: "nowrap"
			});
			ticksCol.appendChild(lbl);
		}
		const ramp = document.createElement("div");
		Object.assign(ramp.style, {
			width: "10px",
			height: "160px",
			background: colormapCssGradient(scalar.colormap),
			backgroundRepeat: "no-repeat",
			boxShadow: `inset 0 0 0 1px ${border}`
		});
		body.appendChild(ticksCol);
		body.appendChild(ramp);
		this.root.appendChild(body);
	}
	remove() {
		this.root?.remove();
		this.root = null;
	}
};
// ../viewport/web/src/wheel.ts
/** What a mouse wheel's notch is told as, in pixels and in lines, and a page of scrolling in notches. */
var NOTCH_PX = 100;
var NOTCH_LINES = 3;
var PAGE_NOTCHES = 4;
/** The most one event may ask: a freewheel's or a stalled page's pent-up scroll is no leap through the model. */
var MOST_NOTCHES = 4;
var MOST_PINCH_NOTCHES = 1.5;
var clamp = (n, most) => Number.isFinite(n) ? Math.max(-most, Math.min(most, n)) : 0;
/** The notches that magnify the picture by e^`growth`, as fingers pinching the model itself would. */
function pinchNotches(growth) {
	return clamp(growth / -Math.log(.8), MOST_PINCH_NOTCHES);
}
/** A wheel event's notches, in positive. A browser tells a trackpad's pinch as Ctrl and 100 ln(its scale) pixels. */
function wheelNotches(e) {
	if (e.deltaMode === 1) return clamp(-e.deltaY / NOTCH_LINES, MOST_NOTCHES);
	if (e.deltaMode === 2) return clamp(-e.deltaY * PAGE_NOTCHES, MOST_NOTCHES);
	return e.ctrlKey ? pinchNotches(-e.deltaY / 100) : clamp(-e.deltaY / NOTCH_PX, MOST_NOTCHES);
}
/** A wheel event as a drag of the picture, in CSS pixels: scrolled as a page is, across and down. */
function wheelPan(e) {
	const px = e.deltaMode === 1 ? NOTCH_PX / NOTCH_LINES : e.deltaMode === 2 ? 400 : 1;
	const most = 400;
	return [clamp(-e.deltaX * px, most), clamp(-e.deltaY * px, most)];
}
// ../viewport/web/src/index.ts
function resolveStudio(preset) {
	if (typeof preset === "number") return preset;
	if (preset === "dark") return 1;
	if (preset === "workshop") return 2;
	return 0;
}
/** Makes the next viewport's device and shaders ahead (`WebGpuPlayer.prepare`). */
function prepareViewport() {
	return WebGpuPlayer.prepare();
}
async function createViewport(canvas, options = {}) {
	const maxDpr = options.maxDpr ?? 2;
	const syncSize = () => {
		const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
		const rect = canvas.getBoundingClientRect();
		const w = Math.max(1, Math.round((rect.width || window.innerWidth) * dpr));
		const h = Math.max(1, Math.round((rect.height || window.innerHeight) * dpr));
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
			return true;
		}
		return false;
	};
	syncSize();
	const player = await WebGpuPlayer.create(canvas, {
		onError: options.onError,
		onUndrawn: options.onUndrawn
	});
	try {
		if (options.studio !== void 0) player.setStudio(resolveStudio(options.studio));
		if (options.fitInsets) player.setFitInsets(options.fitInsets);
		if (options.nativeHiRes !== void 0) player.setNativeHiRes(options.nativeHiRes);
		if (options.lowPowerMode !== void 0) player.setLowPowerMode(options.lowPowerMode);
		if (options.onQualityChange) player.setOnQualityChange(options.onQualityChange);
		if (options.quality !== void 0) player.setQuality(options.quality);
	} catch (e) {
		player.destroy();
		throw e;
	}
	let alive = true;
	let rafId = null;
	let prev = 0;
	const wake = () => {
		if (!alive || rafId !== null) return;
		prev = performance.now();
		rafId = requestAnimationFrame(loop);
	};
	const spaceMouse = new SpaceMouse(wake);
	const colorbar = new ColorbarHud(canvas);
	let activeScalar = null;
	player.setOnScalarOverlayChange((next) => {
		activeScalar = next;
		colorbar.update(activeScalar, STUDIO_PRESETS[player.presetIndex].dark);
	});
	const notifyStudio = () => {
		const p = STUDIO_PRESETS[player.presetIndex];
		colorbar.update(activeScalar, p.dark);
		options.onStudioChange?.({
			index: player.presetIndex,
			name: p.name,
			dark: p.dark
		});
	};
	notifyStudio();
	const onContainerResize = () => {
		player.markDirty(true);
	};
	const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onContainerResize) : null;
	ro?.observe(canvas);
	window.addEventListener("resize", onContainerResize);
	let dragId = null;
	let panning = false;
	let moved = false;
	let lastX = 0;
	let lastY = 0;
	const onPointerDown = (e) => {
		if (dragId !== null && !e.isPrimary) return;
		dragId = e.pointerId;
		panning = e.button === 1 || e.button === 2 || e.shiftKey;
		moved = false;
		lastX = e.clientX;
		lastY = e.clientY;
		canvas.classList.add("dragging");
		canvas.setPointerCapture(e.pointerId);
	};
	const onPointerMove = (e) => {
		if (e.pointerId !== dragId) return;
		const dx = e.clientX - lastX;
		const dy = e.clientY - lastY;
		if (!moved && Math.hypot(dx, dy) <= 2) return;
		moved = true;
		lastX = e.clientX;
		lastY = e.clientY;
		if (panning) player.pan(dx, dy);
		else player.orbit(dx, dy);
	};
	const letGo = () => {
		dragId = null;
		canvas.classList.remove("dragging");
		player.endDrag();
	};
	/** The drag by `e`'s pointer ended: whether it was one (and so may pick). */
	const endDrag = (e) => {
		if (e.pointerId !== dragId) return false;
		letGo();
		return true;
	};
	const onPointerUp = async (e) => {
		if (endDrag(e) && !moved && e.button === 0) {
			const hit = await player.pick(e.clientX, e.clientY);
			if (alive && hit !== "busy") options.onPick?.(hit);
		}
	};
	const onPointerCancel = (e) => {
		endDrag(e);
	};
	const onContextMenu = (e) => e.preventDefault();
	let scrollPans = false;
	const onWheel = (e) => {
		e.preventDefault();
		if (e.ctrlKey && pinchScale !== null) return;
		if ((e.shiftKey || scrollPans && e.deltaMode === 0) && !e.ctrlKey) player.pan(...wheelPan(e));
		else player.zoom(wheelNotches(e), e.clientX, e.clientY);
	};
	let pinchScale = null;
	const onGestureStart = (e) => {
		e.preventDefault();
		pinchScale = 1;
		if (dragId !== null) letGo();
	};
	const onGestureChange = (e) => {
		e.preventDefault();
		const { scale, clientX, clientY } = e;
		if (pinchScale === null || !(scale > 0 && scale < 1e400)) return;
		player.zoom(pinchNotches(Math.log(scale / pinchScale)), clientX, clientY);
		pinchScale = scale;
	};
	const onGestureEnd = (e) => {
		e.preventDefault();
		pinchScale = null;
	};
	canvas.addEventListener("pointerdown", onPointerDown);
	canvas.addEventListener("pointermove", onPointerMove);
	canvas.addEventListener("pointerup", onPointerUp);
	canvas.addEventListener("pointercancel", onPointerCancel);
	canvas.addEventListener("lostpointercapture", onPointerCancel);
	canvas.addEventListener("contextmenu", onContextMenu);
	canvas.addEventListener("wheel", onWheel, { passive: false });
	canvas.addEventListener("gesturestart", onGestureStart, { passive: false });
	canvas.addEventListener("gesturechange", onGestureChange, { passive: false });
	canvas.addEventListener("gestureend", onGestureEnd, { passive: false });
	let hasMotion = false;
	const onKeyDown = (e) => {
		if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing) return;
		const t = e.target;
		if (t && (t.isContentEditable || [
			"INPUT",
			"TEXTAREA",
			"SELECT"
		].includes(t.tagName))) return;
		if (e.key === "h" || e.key === "H" || e.key === "f" || e.key === "F") player.resetHome(true);
		else if (e.key === "s" || e.key === "S") {
			player.cycleStudio();
			notifyStudio();
		} else if (e.key === "m" || e.key === "M") spaceMouse.connect();
		else if (e.key === " " && hasMotion) {
			e.preventDefault();
			player.playing = !player.playing;
			player.markDirty(false);
		}
	};
	if (options.keyboard !== false) window.addEventListener("keydown", onKeyDown);
	let stepBusy = false;
	let wasSpaceMouseMoving = false;
	const loop = (timestamp) => {
		if (!alive) return;
		rafId = requestAnimationFrame(loop);
		options.onFrame?.(timestamp);
		if (!alive || stepBusy) return;
		const now = performance.now();
		const dt = Math.min((now - prev) / 1e3, .1);
		prev = now;
		if (player.autoLoop) {
			if (syncSize()) player.markDirty(true);
			const { axes, actions, gamepad } = spaceMouse.poll();
			player.applySpaceMouse(axes, actions, dt);
			const movingNow = player.isSpaceMouseMoving;
			if (movingNow) {
				if (!wasSpaceMouseMoving) options.onSpaceMouseInput?.("move");
			} else if (wasSpaceMouseMoving) options.onSpaceMouseInput?.("end");
			else if (actions.length > 0) options.onSpaceMouseInput?.("action");
			wasSpaceMouseMoving = movingNow;
			if (!gamepad && !movingNow && options.canSleep?.() && !player.needsFrame()) {
				cancelAnimationFrame(rafId);
				rafId = null;
				return;
			}
			stepBusy = true;
			player.step(dt).finally(() => {
				stepBusy = false;
			});
		}
	};
	if (options.canSleep) {
		player.requestFrame = wake;
		window.addEventListener("gamepadconnected", wake);
	}
	wake();
	return {
		player,
		spaceMouse,
		supportsTransformOverrides: true,
		async load(source, loadOptions) {
			if (typeof source === "string") {
				const got = async (url) => {
					const resp = await fetch(engineBundleUrl(url));
					if (!resp.ok) throw new Error(`Failed to fetch ${url}: ${resp.status} ${resp.statusText}`);
					const rawRev = resp.headers.get("x-ink-bundle-revision");
					const parsedRev = rawRev !== null && rawRev.trim() !== "" ? Number(rawRev) : NaN;
					const sent = resp.body ? await receiveBundle(resp.body) : await resp.arrayBuffer();
					return {
						read: sent instanceof ArrayBuffer ? await readBundleOrDeltaAsync(sent) : {
							kind: "full",
							bundle: sent
						},
						revision: Number.isFinite(parsedRev) ? parsedRev : void 0
					};
				};
				let { read, revision } = await got(source);
				if (read.kind === "delta") {
					if (await player.applyDelta(read.delta)) {
						hasMotion = Boolean(read.delta.manifest.time_span);
						return;
					}
					const baseHref = typeof location !== "undefined" ? location.href : "http://localhost";
					const whole = new URL(source, baseHref);
					whole.searchParams.delete("base");
					({read, revision} = await got(whole.toString()));
					if (read.kind === "delta") throw new Error(`${whole} sent a delta, not a bundle`);
				}
				hasMotion = Boolean(read.bundle.manifest.time_span);
				await player.loadBundle(read.bundle, {
					revision,
					...loadOptions
				});
				return;
			}
			const read = source instanceof ArrayBuffer ? await readBundleOrDeltaAsync(source) : "patch" in source ? {
				kind: "delta",
				delta: source
			} : {
				kind: "full",
				bundle: source
			};
			if (read.kind === "delta") {
				if (!await player.applyDelta(read.delta)) throw new Error("a delta from another revision than the one shown");
				hasMotion = Boolean(read.delta.manifest.time_span);
				return;
			}
			hasMotion = Boolean(read.bundle.manifest.time_span);
			await player.loadBundle(read.bundle, loadOptions);
		},
		receive: receiveBundle,
		get bundleRevision() {
			return player.bundleRevision;
		},
		setStudio(preset) {
			player.setStudio(resolveStudio(preset));
			notifyStudio();
		},
		cycleStudio() {
			player.cycleStudio();
			notifyStudio();
		},
		setView(preset, animate = true) {
			player.setView(preset, animate);
		},
		setCameraPose(eye, target, animate = true) {
			player.setCameraPose(eye, target, animate);
		},
		focusPart(query, animate = true, view) {
			return player.focusPart(query, animate, view);
		},
		selectPart(query) {
			return player.selectPart(query);
		},
		selectInstance(index) {
			player.selectInstance(index);
		},
		selectInstances(indices) {
			player.selectInstances(indices);
		},
		setPartOverrides(overrides) {
			player.setPartOverrides(overrides);
		},
		clearPartOverrides() {
			player.clearPartOverrides();
		},
		setSlicePlane(plane) {
			player.setSlicePlane(plane);
		},
		setArrows(arrows) {
			player.setArrows(arrows);
		},
		clearArrows() {
			player.clearArrows();
		},
		setSimOverlays(overlays) {
			player.setSimOverlays(overlays);
		},
		clearSimOverlays() {
			player.clearSimOverlays();
		},
		focusWitness(overlayId, witnessId, animate = true) {
			return player.focusWitness(overlayId, witnessId, animate);
		},
		setLod(mode) {
			player.setLod(mode);
		},
		setNativeHiRes(enabled) {
			player.setNativeHiRes(enabled);
		},
		setLowPowerMode(mode) {
			player.setLowPowerMode(mode);
		},
		setQuality(tier) {
			player.setQuality(tier);
		},
		getQuality() {
			return player.getQuality();
		},
		getResolvedQuality() {
			return player.getResolvedQuality();
		},
		setFitInsets(insets) {
			player.setFitInsets(insets);
		},
		resetHome(animate = true) {
			player.resetHome(animate);
		},
		setTime(seconds) {
			player.setTime(seconds);
		},
		setPlaying(playing) {
			player.playing = playing;
			player.markDirty(false);
		},
		pick(clientX, clientY) {
			return player.pick(clientX, clientY);
		},
		setScrollPans(enabled) {
			scrollPans = enabled;
		},
		async captureSnapshot(snapshotOptions) {
			const onlyList = (snapshotOptions?.only ?? []).map((s) => s.trim()).filter(Boolean);
			const hideList = (snapshotOptions?.hide ?? []).map((s) => s.trim()).filter(Boolean);
			const hasVisibilityOverride = onlyList.length > 0 || hideList.length > 0;
			const hasSliceOverride = Boolean(snapshotOptions?.slice);
			const hasBundleOverride = snapshotOptions?.bundle !== void 0;
			const hasCameraOverride = Boolean(hasBundleOverride || hasVisibilityOverride || snapshotOptions?.focus || snapshotOptions?.view || snapshotOptions?.camera || typeof snapshotOptions?.t === "number");
			const savedBundle = hasBundleOverride ? await player.readLoadedBundle() : null;
			const savedCamera = hasCameraOverride ? player.getCameraState() : null;
			const savedSlice = hasSliceOverride || hasBundleOverride ? player.getSlicePlane() : void 0;
			const savedOverrides = hasVisibilityOverride || hasBundleOverride ? player.getPartOverridesSnapshot() : void 0;
			const savedSelected = hasBundleOverride ? player.getSelectedInstances() : null;
			const savedPlaying = hasBundleOverride ? player.playing : false;
			const savedFitInsets = player.getFitInsets();
			try {
				player.setFitInsets({});
				if (snapshotOptions?.bundle !== void 0) {
					const src = snapshotOptions.bundle;
					const read = typeof src === "string" ? await (async () => {
						const resp = await fetch(src);
						if (!resp.ok) throw new Error(`Failed to fetch snapshot bundle ${src}: ${resp.status} ${resp.statusText}`);
						return readBundleOrDeltaAsync(await resp.arrayBuffer());
					})() : src instanceof ArrayBuffer ? await readBundleOrDeltaAsync(src) : {
						kind: "full",
						bundle: src
					};
					if (read.kind !== "full") throw new Error("Snapshot target bundle must be a full INKB bundle.");
					await player.loadBundle(read.bundle, { preserveCamera: false });
				}
				if (typeof snapshotOptions?.t === "number") player.setTime(snapshotOptions.t);
				let focused = false;
				if (hasVisibilityOverride) {
					const nInst = player.getInstanceCount();
					const hiddenSet = /* @__PURE__ */ new Set();
					let visibleIndices = null;
					if (onlyList.length > 0) {
						const kept = /* @__PURE__ */ new Set();
						for (const q of onlyList) for (const idx of player.matchParts(q)) kept.add(idx);
						if (kept.size === 0) {
							const sample = player.getInstancePaths().slice(0, 8).join(", ");
							throw new Error(`No parts matched snapshot only=${JSON.stringify(onlyList)} (sample parts: ${sample})`);
						}
						for (let i = 0; i < nInst; i++) if (!kept.has(i)) hiddenSet.add(i);
						visibleIndices = Array.from(kept);
					}
					if (hideList.length > 0) {
						for (const q of hideList) for (const idx of player.matchParts(q)) hiddenSet.add(idx);
						if (visibleIndices) visibleIndices = visibleIndices.filter((i) => !hiddenSet.has(i));
					}
					const overrides = /* @__PURE__ */ new Map();
					for (const idx of hiddenSet) overrides.set(idx, { hidden: true });
					player.setPartOverrides(overrides);
					if (visibleIndices && visibleIndices.length > 0 && !snapshotOptions?.focus && !snapshotOptions?.camera) focused = player.focusInstances(visibleIndices, false, snapshotOptions?.view);
				}
				if (snapshotOptions?.slice) player.setSlicePlane(snapshotOptions.slice);
				if (snapshotOptions?.focus) focused = player.focusPart(snapshotOptions.focus, false, snapshotOptions.view);
				if (!focused && snapshotOptions?.view) player.setView(snapshotOptions.view, false);
				if (snapshotOptions?.camera) player.setCameraPose(snapshotOptions.camera.eye, snapshotOptions.camera.target, false);
				return await player.capturePng({
					width: snapshotOptions?.width,
					height: snapshotOptions?.height
				});
			} finally {
				player.setFitInsets(savedFitInsets);
				if (savedBundle) {
					await player.loadBundle(savedBundle.bundle, {
						preserveCamera: false,
						revision: savedBundle.revision ?? void 0
					});
					if (savedSelected && savedSelected.length > 0) player.selectInstances(savedSelected);
					if (savedPlaying) {
						player.playing = true;
						player.markDirty(false);
					}
				}
				if (savedOverrides !== void 0) player.restorePartOverridesSnapshot(savedOverrides);
				if (savedSlice !== void 0) player.setSlicePlane(savedSlice);
				if (savedCamera) player.restoreCameraState(savedCamera);
			}
		},
		connectSpaceMouse() {
			return spaceMouse.connect();
		},
		destroy() {
			alive = false;
			if (rafId !== null) cancelAnimationFrame(rafId);
			player.requestFrame = void 0;
			window.removeEventListener("gamepadconnected", wake);
			ro?.disconnect();
			window.removeEventListener("resize", onContainerResize);
			window.removeEventListener("keydown", onKeyDown);
			canvas.removeEventListener("pointerdown", onPointerDown);
			canvas.removeEventListener("pointermove", onPointerMove);
			canvas.removeEventListener("pointerup", onPointerUp);
			canvas.removeEventListener("pointercancel", onPointerCancel);
			canvas.removeEventListener("lostpointercapture", onPointerCancel);
			canvas.removeEventListener("contextmenu", onContextMenu);
			canvas.removeEventListener("wheel", onWheel);
			canvas.removeEventListener("gesturestart", onGestureStart);
			canvas.removeEventListener("gesturechange", onGestureChange);
			canvas.removeEventListener("gestureend", onGestureEnd);
			colorbar.remove();
			spaceMouse.destroy();
			player.destroy();
		}
	};
}
export { STUDIO_PRESETS, SpaceMouse, VENDOR_3DCONNEXION, VENDOR_LOGITECH, WebGpuPlayer, affineBox, colormapSrgb, composeXf, createViewport, gunzip, isSpaceMouseHidDevice, niceTicks, normalizeQualityTier, normalizeScalar, parseBundle, parseBundleAsync, parseBundleOrDelta, parseBundleOrDeltaAsync, parseDelta, parseDeltaAsync, parseInkvAsync, prepareViewport, readBundleAsync, readBundleOrDeltaAsync };
