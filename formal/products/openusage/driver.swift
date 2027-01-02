import Foundation
import os

struct ProbeError: Error { let message: String }

@MainActor
func eventually(_ what: String, _ ready: () -> Bool) async throws {
    let limit = ContinuousClock.now + .seconds(5)
    while !ready() {
        guard ContinuousClock.now < limit else { throw ProbeError(message: "timed out: \(what)") }
        await Task.yield()
    }
}

/// A provider that ignores cancellation, which is the case the product's deadline exists for.
@MainActor
final class Provider {
    private let cancelled = OSAllocatedUnfairLock(initialState: false)
    private var gate: CheckedContinuation<Void, Never>?
    private(set) var returned = false
    private(set) var answer: String?
    private var caller: Task<Void, Never>?
    var isWorking: Bool { gate != nil }
    var isCancelled: Bool { cancelled.withLock { $0 } }

    func refresh(_ number: Int, timeout: TimeInterval) {
        caller = Task {
            let value = await ProviderRefreshDeadline.run(timeout: timeout) { await self.work(number) }
            answer = value.map { "value\($0)" } ?? "timedOut"
        }
    }

    private func work(_ number: Int) async -> Int {
        let cancelled = cancelled
        await withTaskCancellationHandler {
            await withCheckedContinuation { gate = $0 }
        } onCancel: {
            cancelled.withLock { $0 = true }
        }
        returned = true
        return number
    }

    func finish() {
        gate?.resume()
        gate = nil
    }

    func leave() { caller?.cancel() }
}

@MainActor
func play(_ actions: [String]) async throws -> String {
    var providers: [Provider] = []
    var broken: Set<String> = []
    func waiting(_ index: Int) -> Provider? {
        providers.indices.contains(index) && providers[index].answer == nil ? providers[index] : nil
    }
    for (step, action) in actions.enumerated() {
        let index = action.hasSuffix("Second") ? 1 : 0
        switch action {
        case "refresh":
            guard providers.count < 2, waiting(0) == nil else { break }
            let name = providers.isEmpty ? "First" : "Second"
            let ending = actions[step...].first { $0 == "deadline\(name)" || $0 == "finish\(name)" }
            let provider = Provider()
            providers.append(provider)
            provider.refresh(providers.count, timeout: ending == "deadline\(name)" ? 0.004 : 3600)
            try await eventually("the provider starts") { provider.isWorking }
        case "finishFirst", "finishSecond":
            guard providers.indices.contains(index), providers[index].isWorking else { break }
            let provider = providers[index]
            provider.finish()
            try await eventually("the refresh answers") { provider.returned && provider.answer != nil }
            for _ in 0..<20 { await Task.yield() }
        case "deadlineFirst", "deadlineSecond":
            guard let provider = waiting(index) else { break }
            try await eventually("the deadline answers") { provider.answer != nil }
        case "leaveFirst", "leaveSecond": waiting(index)?.leave()
        default: throw ProbeError(message: "unknown step \(action)")
        }
        if providers.contains(where: { $0.answer == "timedOut" && !$0.isCancelled }) { broken.insert("timedOutWorkIsCancelled") }
    }
    let shown = [0, 1].map { providers.indices.contains($0) ? providers[$0].answer ?? "waiting" : "idle" }
    let cancelled = [0, 1].map { providers.indices.contains($0) && providers[$0].isCancelled }
    for provider in providers { provider.finish() }
    return "started=\(providers.count),first=\(shown[0]),second=\(shown[1]),firstCancelled=\(cancelled[0]),secondCancelled=\(cancelled[1])\t\(broken.sorted().joined(separator: ","))"
}

@main
struct Driver {
    static func main() async throws {
        setvbuf(stdout, nil, _IOLBF, 0)
        for line in try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8).split(separator: "\n") {
            print(try await play(line.split(separator: ",").map(String.init)))
        }
    }
}
