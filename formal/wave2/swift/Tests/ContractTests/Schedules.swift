import Foundation
import XCTest

struct Case {
    let fault: String?
    let actions: [String]
    let expect: String
    var context: String { "fault=\(fault ?? "-") \(actions.joined(separator: " > "))" }
}

struct ScheduleError: Error { let message: String }

/// Every case for the model: all transitions when WAVE2_CASES names a file, else the checked-in counterexamples.
func cases(for model: String) throws -> [Case] {
    let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
    let file = ProcessInfo.processInfo.environment["WAVE2_CASES"].map { URL(filePath: $0) }
        ?? root.appending(path: "counterexamples.tsv")
    let found = try String(contentsOf: file, encoding: .utf8).split(separator: "\n").compactMap { line -> Case? in
        let fields = line.split(separator: "\t").map(String.init)
        guard fields.count == 4 else { throw ScheduleError(message: "malformed case: \(line)") }
        guard fields[0] == model else { return nil }
        return Case(
            fault: fields[1] == "-" ? nil : fields[1],
            actions: fields[2].split(separator: ",").map(String.init), expect: fields[3])
    }
    guard !found.isEmpty else { throw ScheduleError(message: "no cases for \(model) in \(file.path)") }
    return found
}

/// Steps of a live violation of this model from the unified-TLA runner, or the fixed schedule.
func schedule(for model: String, fixed: [String]) -> [String] {
    let lines = ProcessInfo.processInfo.environment["UNIFIED_TLA_STEPS"] ?? ""
    let steps = lines.split(separator: "\n").compactMap { line -> String? in
        let fields = line.split(separator: "\t", maxSplits: 1).map(String.init)
        guard fields.count == 2, fields[0].split(separator: "/").last == "\(model).tla.ts" else { return nil }
        return fields[1]
    }
    return steps.isEmpty ? fixed : steps
}

/// Lets other tasks run until the condition holds. Throws at the deadline instead of hanging the suite.
func eventually(_ what: String, isolation: isolated (any Actor)? = #isolation, _ ready: () async -> Bool) async throws {
    let deadline = ContinuousClock.now + .seconds(10)
    while await !ready() {
        guard ContinuousClock.now < deadline else { throw ScheduleError(message: "timed out: \(what)") }
        await Task.yield()
    }
}
