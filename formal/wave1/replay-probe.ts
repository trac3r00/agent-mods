#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runReplay } from "../../scripts/formal-replay.ts";
import { HostSlot } from "../../src/modules/intelligence/formal-slot.ts";
import type { Replay } from "../../src/modules/intelligence/formal-replay.ts";

const traces = [{ model: "formal/wave1/async-generation.tla.ts", detail: "Invariant revokedNeverPublishes is violated", steps: ["start", "cancel", "settleFirst"] }];

interface Fixture { readonly replay: Replay; readonly files: Readonly<Record<string, string>>; readonly prepare?: readonly string[] }

const swiftTest = `import Foundation
import XCTest
final class OrderTests: XCTestCase {
    func testReplay() throws {
        let raw = try XCTUnwrap(ProcessInfo.processInfo.environment["UNIFIED_TLA_STEPS"])
        var current = 0
        var stale = false
        let steps = raw.split(separator: "\\n").map { $0.split(separator: "\\t")[1] }
        XCTAssertFalse(steps.isEmpty)
        for step in steps {
            switch step {
            case "start": current = 1
            case "cancel": current = 0
            case "settleFirst": if GUARD { stale = stale || current != 1 }
            default: XCTFail("unknown step")
            }
        }
        XCTAssertFalse(stale)
    }
}
`;
const swiftPackage = `// swift-tools-version:5.9
import PackageDescription
let package = Package(name: "Order", targets: [.testTarget(name: "OrderTests")])
`;

const fixtures: Readonly<Record<string, Fixture>> = {
	pytest: {
		replay: { runner: "pytest", file: "test_order.py", test: "test_replay" },
		files: { "test_order.py": `import os

def test_replay():
    current, stale = 0, False
    steps = [line.split("\\t")[1] for line in os.environ["UNIFIED_TLA_STEPS"].splitlines()]
    assert steps
    for step in steps:
        if step == "start": current = 1
        elif step == "cancel": current = 0
        elif step == "settleFirst":
            if GUARD: stale = stale or current != 1
        else: raise AssertionError(step)
    assert not stale
` },
	},
	go: {
		replay: { runner: "go", module: ".", package: ".", test: "TestReplay" },
		files: { "go.mod": "module order\n\ngo 1.21\n", "order_test.go": `package order

import (
	"os"
	"strings"
	"testing"
)

func TestReplay(t *testing.T) {
	current, stale := 0, false
	for _, line := range strings.Split(os.Getenv("UNIFIED_TLA_STEPS"), "\\n") {
		switch strings.Split(line, "\\t")[1] {
		case "start":
			current = 1
		case "cancel":
			current = 0
		case "settleFirst":
			if GUARD {
				stale = stale || current != 1
			}
		default:
			t.Fatal("unknown step", line)
		}
	}
	if stale {
		t.Fatal("stale result published")
	}
}
` },
	},
	ctest: {
		replay: { runner: "ctest", build: "build", test: "order" },
		prepare: ["cmake", "-S", ".", "-B", "build"],
		files: { "CMakeLists.txt": "cmake_minimum_required(VERSION 3.16)\nproject(order C)\nenable_testing()\nadd_executable(order order.c)\nadd_test(NAME order COMMAND order)\n", "order.c": `#include <stdlib.h>
#include <string.h>
int main(void) {
	int current = 0, stale = 0, count = 0;
	const char *raw = getenv("UNIFIED_TLA_STEPS");
	if (!raw) return 2;
	char *steps = strdup(raw);
	for (char *line = strtok(steps, "\\n"); line; line = strtok(NULL, "\\n"), count++) {
		const char *step = strchr(line, '\\t') + 1;
		if (!strcmp(step, "start")) current = 1;
		else if (!strcmp(step, "cancel")) current = 0;
		else if (!strcmp(step, "settleFirst")) { if (GUARD) stale |= current != 1; }
		else return 3;
	}
	free(steps);
	return !count || stale;
}
` },
	},
	cargo: {
		replay: { runner: "cargo", manifest: "Cargo.toml", target: "order", test: "replay" },
		files: {
			"Cargo.toml": '[package]\nname = "order"\nversion = "0.0.0"\nedition = "2021"\n', "src/lib.rs": "",
			"Cargo.lock": 'version = 4\n\n[[package]]\nname = "order"\nversion = "0.0.0"\n', "tests/order.rs": `#[test]
fn replay() {
    let (mut current, mut stale, mut count) = (0, false, 0);
    for line in std::env::var("UNIFIED_TLA_STEPS").unwrap().lines() {
        count += 1;
        match line.split('\\t').nth(1).unwrap() {
            "start" => current = 1,
            "cancel" => current = 0,
            "settleFirst" => if GUARD { stale |= current != 1 },
            step => panic!("unknown step {step}"),
        }
    }
    assert!(count > 0 && !stale);
}
` },
	},
	swift: { replay: { runner: "swift", package: ".", test: "OrderTests.OrderTests/testReplay" }, files: { "Package.swift": swiftPackage, "Tests/OrderTests/OrderTests.swift": swiftTest } },
	apple: { replay: { runner: "apple", scheme: "Order-Package", targets: ["mac"] }, files: { "Package.swift": swiftPackage, "Tests/OrderTests/OrderTests.swift": swiftTest } },
};

const chosen = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(fixtures);
const stop = new AbortController();
for (const event of ["SIGINT", "SIGTERM"] as const) process.once(event, () => stop.abort());
const slot = new HostSlot({ waitMs: 60_000, signal: stop.signal });
let failed = 0;
try {
	const busy = await slot.acquire();
	if (busy) throw new Error(`deferred: ${busy}`);
	for (const name of chosen) {
		const fixture = fixtures[name];
		if (!fixture) throw new Error(`Unknown runner: ${name}`);
		const root = realpathSync(mkdtempSync(join(tmpdir(), `replay-${name}-`)));
		try {
			let correct = false;
			for (const [version, expected, guard] of [["correct", "passed", "current == 1"], ["faulty", "failed", "1 == 1"]] as const) {
				for (const [file, text] of Object.entries(fixture.files)) {
					mkdirSync(dirname(join(root, file)), { recursive: true });
					writeFileSync(join(root, file), text.replace("GUARD", guard));
				}
				if (fixture.prepare && version === "correct") await Bun.$`${fixture.prepare}`.cwd(root).quiet();
				const began = performance.now();
				const result = await runReplay(fixture.replay, traces, { root, signal: stop.signal });
				if (version === "correct") correct = result.status === "passed";
				const ok = correct && result.status === expected;
				if (!ok) failed++;
				console.log(JSON.stringify({ runner: name, version, status: result.status, detail: result.detail, ok, ms: Math.round(performance.now() - began), ...(!ok && { output: result.output?.slice(-1500) }) }));
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}
} finally {
	slot.release();
}
if (failed) process.exitCode = 1;
