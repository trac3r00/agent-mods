/// `request.tla.ts`: one caller slot that can be replaced or cancelled while its worker is busy.
public actor RequestSlot {
    /// Removes one guard so that a replay can show the failure it prevents.
    public enum Fault: String, Sendable {
        case dispatchAfterCancel = "dispatch-after-cancel"
        case replyWithoutGeneration = "reply-without-generation"
        case cancelKeepsContinuation = "cancel-keeps-continuation"
    }

    public enum Outcome: Equatable, Sendable {
        /// The value and the request that produced it.
        case value(from: Int)
        /// Cancelled or replaced. `sent` tells whether the worker may have acted.
        case cancelled(sent: Bool)
    }

    private struct Owner {
        let id: Int
        var sent = false
        var continuation: CheckedContinuation<Outcome, Never>?
    }

    private var owner: Owner?
    private let fault: Fault?
    private let transport: @Sendable (Int) -> Void
    public private(set) var settlements: [Int] = []

    public init(fault: Fault? = nil, transport: @escaping @Sendable (Int) -> Void) {
        self.fault = fault
        self.transport = transport
    }

    public var ownerID: Int { owner?.id ?? 0 }

    /// Replaces the current request and waits for this one to settle. Cancelling the calling task cancels only it.
    public func perform(_ id: Int) async -> Outcome {
        await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                cancel()
                owner = Owner(id: id, continuation: continuation)
                cancelIfHandlerRanBeforeOwnership()
            }
        } onCancel: {
            Task { await self.cancel(id) }
        }
    }

    /// The connection is ready for this request. Check and send have no suspension between them.
    public func dispatch(_ id: Int) {
        if owner?.id == id {
            owner?.sent = true
        } else if fault != .dispatchAfterCancel {
            return
        }
        transport(id)
    }

    public func receive(from id: Int) {
        guard let owner, owner.id == id || fault == .replyWithoutGeneration else { return }
        settle(.value(from: id))
    }

    public func cancel() {
        guard let owner else { return }
        settle(.cancelled(sent: owner.sent))
        if fault == .cancelKeepsContinuation {
            self.owner = Owner(id: owner.id, sent: owner.sent)
        }
    }

    private func cancelIfHandlerRanBeforeOwnership() {
        if Task.isCancelled { cancel() }
    }

    private func cancel(_ id: Int) {
        if owner?.id == id { cancel() }
    }

    private func settle(_ outcome: Outcome) {
        guard let settled = owner else { return }
        owner = nil
        settlements.append(settled.id)
        settled.continuation?.resume(returning: outcome)
    }
}
