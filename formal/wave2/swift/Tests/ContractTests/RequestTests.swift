import Contracts
import Synchronization
import XCTest

private final class Worker: Sendable {
    private let received = Mutex<[Int]>([])
    var ids: [Int] { received.withLock { $0 } }
    func receive(_ id: Int) { received.withLock { $0.append(id) } }
}

final class RequestTests: XCTestCase {
    private func play(_ fault: RequestSlot.Fault?, _ actions: [String]) async throws -> (state: String, broken: [String]) {
        let worker = Worker()
        let slot = RequestSlot(fault: fault) { worker.receive($0) }
        var requests: [Task<RequestSlot.Outcome, Never>] = []
        var queued: Set<Int> = []
        for action in actions {
            switch action {
            case "submitFirst", "submitSecond":
                let id = action == "submitFirst" ? 1 : 2
                guard requests.count + 1 == id else { continue }
                requests.append(Task { await slot.perform(id) })
                queued.insert(id)
                try await eventually("request \(id) owns the slot") { await slot.ownerID == id }
            case "cancel": await slot.cancel()
            case "dispatchFirst", "dispatchSecond":
                let id = action == "dispatchFirst" ? 1 : 2
                if queued.remove(id) != nil { await slot.dispatch(id) }
            case "replyFirst", "replySecond":
                let id = action == "replyFirst" ? 1 : 2
                if worker.ids.contains(id) { await slot.receive(from: id) }
            default: throw ScheduleError(message: "unknown step \(action)")
            }
        }
        let settlements = await slot.settlements
        let owner = await slot.ownerID
        var claims = ["open", "open"]
        for (index, request) in requests.enumerated() where settlements.contains(index + 1) {
            claims[index] = switch await request.value {
            case .value(let from): "value\(from)"
            case .cancelled(let sent): sent ? "unknown" : "none"
            }
        }
        await slot.cancel()
        let sent = [1, 2].map(worker.ids.contains)
        let resumes = [1, 2].map { id in settlements.count { $0 == id } }
        let state = "submitted=\(requests.count),owner=\(owner),sent1=\(sent[0]),sent2=\(sent[1])"
            + ",resumes1=\(resumes[0]),resumes2=\(resumes[1]),claim1=\(claims[0]),claim2=\(claims[1])"
        var broken: [String] = []
        if resumes.contains(where: { $0 > 1 }) { broken.append("resumedAtMostOnce") }
        if zip(claims, sent).contains(where: { $0 == "none" && $1 }) { broken.append("noEffectClaimIsTrue") }
        if claims[1] == "value1" { broken.append("replyBelongsToRequest") }
        return (state, broken)
    }

    func testReplaysEveryCase() async throws {
        let cases = try cases(for: "request")
        for item in cases {
            let fault = try item.fault.map { try XCTUnwrap(RequestSlot.Fault(rawValue: $0)) }
            let (state, broken) = try await play(fault, item.actions)
            XCTAssertEqual(state, item.expect, item.context)
            XCTAssertEqual(broken.isEmpty, item.fault == nil, "\(item.context) broke \(broken)")
        }
        print("request: \(cases.count) cases")
    }

    func testReplaysTrace() async throws {
        let steps = schedule(for: "request", fixed: [
            "submitFirst", "dispatchFirst", "submitSecond", "replyFirst", "dispatchSecond", "replySecond", "replySecond",
        ])
        let (state, broken) = try await play(nil, steps)
        XCTAssertEqual(broken, [], state)
    }

    /// Real task cancellation races the dispatch. The caller's claim must match what the worker received.
    func testTaskCancellationRacingDispatchNeverMakesAFalseClaim() async throws {
        for _ in 0..<300 {
            let worker = Worker()
            let slot = RequestSlot { worker.receive($0) }
            let request = Task { await slot.perform(1) }
            try await eventually("the request owns the slot") { await slot.ownerID == 1 }
            async let dispatched: Void = slot.dispatch(1)
            request.cancel()
            await dispatched
            let outcome = await request.value
            XCTAssertEqual(outcome, .cancelled(sent: worker.ids == [1]))
            let settlements = await slot.settlements
            XCTAssertEqual(settlements, [1])
        }
    }

    func testATaskCancelledBeforeItStartsStillSettles() async throws {
        let slot = RequestSlot { _ in }
        let request = Task {
            while !Task.isCancelled { await Task.yield() }
            return await slot.perform(1)
        }
        request.cancel()
        try await eventually("the cancelled request settles") { await slot.settlements == [1] }
        let outcome = await request.value
        XCTAssertEqual(outcome, .cancelled(sent: false))
    }
}
