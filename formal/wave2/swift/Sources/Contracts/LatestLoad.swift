import Observation
import SwiftUI

/// `view.tla.ts`: only the newest load of a visible view may change what it shows.
@MainActor @Observable
public final class LatestLoad<ID: Equatable & Sendable, Value: Sendable> {
    public enum Fault: String {
        case compareIDOnly = "compare-id-only"
        case disappearKeepsLoad = "disappear-keeps-load"
    }

    public private(set) var value: Value?
    public private(set) var isLoading = false
    @ObservationIgnored public private(set) var generation = 0
    @ObservationIgnored public private(set) var live = 0
    @ObservationIgnored private var liveID: ID?
    @ObservationIgnored private let fault: Fault?

    public init(fault: Fault? = nil) { self.fault = fault }

    /// An id can come back while its first load still runs, so a generation decides and not the id.
    public func load(_ id: ID, using fetch: (ID) async -> Value) async {
        generation += 1
        let mine = generation
        live = mine
        liveID = id
        value = nil
        isLoading = true
        let loaded = await fetch(id)
        guard live == mine || (fault == .compareIDOnly && live != 0 && liveID == id) else { return }
        live = 0
        isLoading = false
        if !Task.isCancelled { value = loaded }
    }

    public func disappear() {
        guard fault != .disappearKeepsLoad else { return }
        live = 0
        isLoading = false
    }
}

/// Runs a load per id with `.task(id:)` and invalidates it when the view goes away.
public struct LatestLoadView<ID: Equatable & Sendable, Value: Sendable, Content: View>: View {
    private let id: ID
    private let model: LatestLoad<ID, Value>
    private let fetch: @MainActor (ID) async -> Value
    private let content: (Value?, Bool) -> Content

    public init(
        id: ID, model: LatestLoad<ID, Value>, fetch: @escaping @MainActor (ID) async -> Value,
        @ViewBuilder content: @escaping (Value?, Bool) -> Content
    ) {
        self.id = id
        self.model = model
        self.fetch = fetch
        self.content = content
    }

    public var body: some View {
        content(model.value, model.isLoading)
            .task(id: id) { await model.load(id, using: fetch) }
            .onDisappear { model.disappear() }
    }
}
