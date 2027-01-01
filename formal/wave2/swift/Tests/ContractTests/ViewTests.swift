import AppKit
import Contracts
import Observation
import SwiftUI
import XCTest

/// Loads that ignore cancellation and return only when the test says so. The value is the number of the load.
@MainActor
private final class Loads {
    private var waiting: [Int: CheckedContinuation<Void, Never>] = [:]
    private(set) var started: [String] = []

    func fetch(_ id: String) async -> Int {
        started.append(id)
        let number = started.count
        await withCheckedContinuation { waiting[number] = $0 }
        return number
    }

    func isWaiting(_ number: Int) -> Bool { waiting[number] != nil }

    @discardableResult
    func finish(_ number: Int) -> Bool {
        guard let load = waiting.removeValue(forKey: number) else { return false }
        load.resume()
        return true
    }

    func finishAll() { waiting.keys.sorted().forEach { finish($0) } }
}

@MainActor @Observable
private final class Screen {
    var id = "A"
    var visible = true
}

private struct Root: View {
    let screen: Screen
    let model: LatestLoad<String, Int>
    let loads: Loads
    var body: some View {
        if screen.visible {
            LatestLoadView(id: screen.id, model: model, fetch: loads.fetch) { value, loading in
                Text(loading ? "loading" : value.map(String.init) ?? "empty")
            }
        }
    }
}

@MainActor
final class ViewTests: XCTestCase {
    private typealias Model = LatestLoad<String, Int>

    private func play(_ fault: Model.Fault?, _ actions: [String]) async throws -> (state: String, broken: [String]) {
        let model = Model(fault: fault)
        let loads = Loads()
        var tasks: [Task<Void, Never>] = []
        var hidden = false
        var shownWhenHidden: Int?
        for action in actions {
            switch action {
            case "select":
                guard !hidden, tasks.count < 3 else { continue }
                let number = tasks.count + 1
                tasks.append(Task { await model.load(number == 2 ? "B" : "A", using: loads.fetch) })
                try await eventually("load \(number) starts") { loads.isWaiting(number) }
            case "finishFirst", "finishSecond", "finishThird":
                let number = action == "finishFirst" ? 1 : action == "finishSecond" ? 2 : 3
                if loads.finish(number) { await tasks[number - 1].value }
            case "disappear":
                guard !hidden else { continue }
                hidden = true
                shownWhenHidden = model.value
                model.disappear()
            default: throw ScheduleError(message: "unknown step \(action)")
            }
        }
        let (generation, live, value, loading) = (model.generation, model.live, model.value, model.isLoading)
        loads.finishAll()
        for task in tasks { await task.value }
        var broken: [String] = []
        if let value, value != generation { broken.append("latestLoadWins") }
        if loading != (live != 0) { broken.append("spinnerFollowsLiveLoad") }
        if hidden, value != shownWhenHidden { broken.append("hiddenViewIsFrozen") }
        return ("generation=\(generation),live=\(live),shown=\(value ?? 0),loading=\(loading),hidden=\(hidden)", broken)
    }

    func testReplaysEveryCase() async throws {
        let cases = try cases(for: "view")
        for item in cases {
            let fault = try item.fault.map { try XCTUnwrap(Model.Fault(rawValue: $0)) }
            let (state, broken) = try await play(fault, item.actions)
            XCTAssertEqual(state, item.expect, item.context)
            XCTAssertEqual(broken.isEmpty, item.fault == nil, "\(item.context) broke \(broken)")
        }
        print("view: \(cases.count) cases")
    }

    func testReplaysTrace() async throws {
        let steps = schedule(for: "view", fixed: ["select", "select", "select", "finishFirst", "finishThird", "finishSecond", "disappear"])
        let (state, broken) = try await play(nil, steps)
        XCTAssertEqual(broken, [], state)
    }

    /// SwiftUI itself starts and cancels the loads here. The window stays off screen.
    func testTheHostedViewIgnoresLateLoads() async throws {
        let (screen, model, loads) = (Screen(), Model(), Loads())
        let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 200, height: 80), styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: Root(screen: screen, model: model, loads: loads))
        defer {
            loads.finishAll()
            window.close()
        }
        window.contentView?.layoutSubtreeIfNeeded()
        for (index, id) in ["A", "B", "A"].enumerated() {
            screen.id = id
            try await eventually("SwiftUI starts load \(index + 1)") {
                window.contentView?.layoutSubtreeIfNeeded()
                return loads.isWaiting(index + 1)
            }
        }
        XCTAssertEqual(loads.started, ["A", "B", "A"])
        loads.finish(1)
        try await settle()
        XCTAssertNil(model.value)
        XCTAssertTrue(model.isLoading)
        loads.finish(3)
        try await eventually("the newest load shows") { model.value == 3 }

        screen.id = "B"
        try await eventually("SwiftUI starts load 4") {
            window.contentView?.layoutSubtreeIfNeeded()
            return loads.isWaiting(4)
        }
        screen.visible = false
        try await eventually("SwiftUI reports the disappearance") {
            window.contentView?.layoutSubtreeIfNeeded()
            return !model.isLoading
        }
        loads.finish(4)
        try await settle()
        XCTAssertNil(model.value)
    }

    /// Gives a resumed load many turns on the main actor before a check that nothing changed.
    private func settle() async throws {
        for _ in 0..<100 { await Task.yield() }
    }
}
