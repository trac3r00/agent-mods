import Foundation
import os

struct ProbeError: Error { let message: String }

func eventually(_ what: String, _ ready: () async -> Bool) async throws {
    let limit = ContinuousClock.now + .seconds(5)
    while await !ready() {
        guard ContinuousClock.now < limit else { throw ProbeError(message: "timed out: \(what)") }
        await Task.yield()
    }
}

/// Stands in for the bundled engine process. It may still answer after the app told it to stop.
final class Helper: WhisperWorkerProcess, @unchecked Sendable {
    private struct State {
        var launched = false
        var stopped = false
        var exited = false
        var exitSeen = false
        var received: [String] = []
        var answers: [Data] = []
        var reader: CheckedContinuation<Data?, Never>?
    }

    private let state = OSAllocatedUnfairLock(initialState: State())
    var isStopped: Bool { state.withLock { $0.stopped || $0.exited } }
    var isExitSeen: Bool { state.withLock { $0.exitSeen } }
    var received: [String] { state.withLock { $0.received } }
    var isIdle: Bool { state.withLock { $0.reader != nil && $0.answers.isEmpty } }

    var output: AsyncStream<Data> {
        AsyncStream { await self.next() }
    }

    private func next() async -> Data? {
        await withCheckedContinuation { reader in
            let known: Data?? = state.withLock { state in
                if !state.answers.isEmpty { return .some(state.answers.removeFirst()) }
                if state.exited { return .some(nil) }
                state.reader = reader
                return nil
            }
            if let known { reader.resume(returning: known) }
        }
    }

    func launch() throws { state.withLock { $0.launched = true } }
    func closeInput() {}
    func terminate() { state.withLock { $0.stopped = true } }
    func send(_ frame: Data) { state.withLock { $0.received.append(String(decoding: frame.dropFirst(4), as: UTF8.self)) } }
    func waitForExit() async -> WhisperWorkerExit {
        state.withLock { $0.exitSeen = true }
        return WhisperWorkerExit(status: 0, signalled: false, diagnostics: "")
    }

    func answer(_ text: String) {
        let frame = CleanupWorkerWire.frame(Data(text.utf8))
        let reader = state.withLock { state in
            let reader = state.reader
            state.reader = nil
            if reader == nil { state.answers.append(frame) }
            return reader
        }
        reader?.resume(returning: frame)
    }

    func exit() {
        let reader = state.withLock { state in
            state.exited = true
            defer { state.reader = nil }
            return state.reader
        }
        reader?.resume(returning: nil)
    }
}

@MainActor
final class Session {
    private let helpers = OSAllocatedUnfairLock(initialState: [Helper]())
    private var tasks: [Task<Void, Never>] = []
    private var results: [String?] = []
    private var serving: Helper?
    private var oldHelper: Helper?
    private(set) var broken: Set<String> = []
    private lazy var worker = LocalCleanupWorker { [helpers] in
        let helper = Helper()
        helpers.withLock { $0.append(helper) }
        return helper
    }

    private var all: [Helper] { helpers.withLock { $0 } }
    private var live: Helper? { serving.flatMap { $0.isStopped ? nil : $0 } }
    private var waiting: Int? { results.firstIndex { $0 == nil } }
    private func frames(_ number: Int) -> Int { all.reduce(0) { $0 + $1.received.count { $0 == "dictation\(number)" } } }
    private func settled(_ index: Int) async throws { try await eventually("dictation \(index + 1) settles") { results[index] != nil } }

    private func start() async throws {
        guard results.count < 2 else { return }
        let index = results.count
        let busy = waiting != nil
        let launched = all.count
        results.append(nil)
        tasks.append(Task {
            do {
                results[index] = try await worker.clean("dictation\(index + 1)")
            } catch is CancellationError {
                results[index] = "cancelled"
            } catch CleanupWorkerWire.Failure.busy {
                results[index] = "busy"
            } catch CleanupWorkerWire.Failure.unavailable {
                results[index] = "stopped"
            } catch {
                results[index] = "failed \(error)"
            }
        })
        if busy { return try await settled(index) }
        try await eventually("a helper gets dictation \(index + 1)") {
            results[index] != nil || frames(index + 1) > 0 || (all.count > launched && all.last?.isIdle == true)
        }
        if all.count > launched { serving = all.last }
    }

    func run(_ action: String) async throws {
        switch action {
        case "clean": try await start()
        case "helperReady":
            guard let index = waiting, let live, live.received.isEmpty else { break }
            live.answer("READY\n")
            try await eventually("the helper gets its text") { results[index] != nil || frames(index + 1) > 0 }
        case "helperAnswers":
            guard let index = waiting, let live, live.received.last == "dictation\(index + 1)" else { break }
            live.answer("DONE\ntext\(index + 1)")
            try await settled(index)
        case "helperExits":
            guard let live else { break }
            let index = waiting
            live.exit()
            try await eventually("the app notices the exit") { live.isExitSeen }
            if let index { try await settled(index) }
        case "cancelFirst", "cancelSecond":
            let index = action == "cancelFirst" ? 0 : 1
            guard waiting == index else { break }
            let helper = live
            tasks[index].cancel()
            try await settled(index)
            serving = nil
            if index == 0, helper?.received.isEmpty == false { oldHelper = helper }
        case "oldHelperAnswers":
            guard let helper = oldHelper else { break }
            oldHelper = nil
            helper.answer("DONE\ntext1")
            try await eventually("the app reads the late answer") { helper.isIdle }
        default: throw ProbeError(message: "unknown step \(action)")
        }
        for _ in 0..<5 { await Task.yield() }
        if results.count == 2, results[1] == "text1" { broken.insert("answerBelongsToItsDictation") }
        if all.count(where: { !$0.isStopped }) > 1 { broken.insert("oneHelperAtATime") }
    }

    var state: String {
        let shown = [0, 1].map { results.indices.contains($0) ? results[$0] ?? "waiting" : "idle" }
        return "started=\(results.count),first=\(shown[0]),second=\(shown[1]),launches=\(all.count),stopped=\(all.count { $0.isStopped })"
            + ",frames1=\(frames(1)),frames2=\(frames(2))"
    }

    func close() async {
        await worker.stop()
        for helper in all { helper.exit() }
        for task in tasks { await task.value }
    }
}

@main
struct Driver {
    @MainActor
    static func main() async throws {
        setvbuf(stdout, nil, _IOLBF, 0)
        for line in try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8).split(separator: "\n") {
            let session = Session()
            for action in line.split(separator: ",") where session.broken.isEmpty { try await session.run(String(action)) }
            print("\(session.state)\t\(session.broken.sorted().joined(separator: ","))")
            await session.close()
        }
    }
}
