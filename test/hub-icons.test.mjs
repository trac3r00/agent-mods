import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { startHubServer } from "../src/hub/hub.ts";
import { iconPng } from "../src/hub/icon.ts";

test("manifest and touch icons retain the original diamond at every pixel", () => {
	for (const size of [180, 192, 512]) {
		const png = iconPng(size);
		assert.equal(png.readUInt32BE(16), size);
		assert.equal(png.readUInt32BE(20), size);
		const pixels = zlib.inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
		const stride = 1 + 3 * size;
		const center = (size - 1) / 2;
		assert.equal(pixels.length, stride * size);
		for (let y = 0; y < size; y++) {
			assert.equal(pixels[y * stride], 0);
			for (let x = 0; x < size; x++) {
				const inside = Math.abs(x - center) + Math.abs(y - center) <= size * 0.3;
				assert.equal(pixels.readUIntBE(y * stride + 1 + 3 * x, 3), inside ? 0x9b8cff : 0x0a0c10);
			}
		}
	}
});

test("the hub serves each static icon repeatedly without recompressing it", async () => {
	const dir = mkdtempSync(join(tmpdir(), "hub-icons-"));
	const original = zlib.deflateSync;
	let compressions = 0;
	let hub;
	try {
		zlib.deflateSync = (...args) => { compressions++; return original(...args); };
		syncBuiltinESMExports();
		hub = await startHubServer({ port: 0, sections: () => new Map(), infoPath: join(dir, "hub.json") });
		for (const [path, size] of [["icon-512.png", 512], ["apple-touch-icon.png", 180], ["icon-192.png", 192]]) {
			const get = async () => {
				const res = await fetch(new URL(path, hub.url), { signal: AbortSignal.timeout(3000) });
				assert.equal(res.status, 200);
				assert.equal(res.headers.get("content-type"), "image/png");
				assert.equal(res.headers.get("cache-control"), "public, max-age=86400");
				return Buffer.from(await res.arrayBuffer());
			};
			const first = await get();
			assert.equal(first.readUInt32BE(16), size);
			assert.deepEqual(await get(), first);
		}
		assert.equal(compressions, 3);
	} finally {
		zlib.deflateSync = original;
		syncBuiltinESMExports();
		await hub?.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
