import Foundation

/// The relay endpoint each PC was given, one slot per PC: named by the PC's own key (its VAPID public key, which the relay
/// pins the endpoint to), never by the page's address. All PCs behind the Ovis relay share one origin, and one PC can be
/// opened by several addresses (the relay, Tailscale). A slot keeps the pages that lead to its PC (`pages`, the saved PC's
/// key as the app names it, the last used first), and the endpoints it had before (`was`), as a PC pushes to the old one
/// until its page has told it the new one. An app from before the slots kept one endpoint per page address: those stay slots
/// of their own, one PC's too, until a page that can have its PC drop the others subscribes. Android's twin is ovis-push's PcSlots; OvisPushPlugin keeps it in UserDefaults.
public struct PcSlots: Codable, Equatable {
    /// The relay drops an endpoint 60 days after its last push or registration (apps/push-relay/worker.ts ENDPOINT_TTL_SECONDS).
    public static let renewAfter: TimeInterval = 30 * 24 * 60 * 60
    private static let wasLimit = 8

    public struct Slot: Codable, Equatable {
        public let vapidKey: String
        public var endpoint: String
        public var token: String
        /// the APNs environment the token is for
        public var environment: String
        /// when the endpoint was registered, in seconds since 1970; 0 for one from before this was kept
        public var at: TimeInterval
        public var pages: [String]
        public var was: [String]

        public init(vapidKey: String, endpoint: String, token: String, environment: String, at: TimeInterval, pages: [String], was: [String] = []) {
            self.vapidKey = vapidKey
            self.endpoint = endpoint
            self.token = token
            self.environment = environment
            self.at = at
            self.pages = pages
            self.was = was
        }

        /// Whether an alert sent to `address` came from this PC.
        public func had(_ address: String?) -> Bool {
            guard let address else { return false }
            return address == endpoint || was.contains(address)
        }

        /// Whether the endpoint is old enough to be registered anew; a clock that was set back says nothing of its age.
        public func ageing(_ now: TimeInterval) -> Bool {
            now - at >= PcSlots.renewAfter || now < at
        }
    }

    /// What an app from before the slots kept under one page's address.
    public struct Kept: Codable {
        public let endpoint: String
        public let token: String
        public let vapidKey: String
        public let environment: String

        public init(endpoint: String, token: String, vapidKey: String, environment: String) {
            self.endpoint = endpoint
            self.token = token
            self.vapidKey = vapidKey
            self.environment = environment
        }
    }

    public private(set) var slots: [Slot] = []

    public init() {}

    /// From what an app before the slots kept, by page address; for the relay's own origin that is the PC opened last
    /// (`held`). The endpoints' age is not known, so each is registered anew at the next chance.
    public init(migrating kept: [String: Kept]) {
        slots = kept.sorted { $0.key < $1.key }.map { page, entry in
            Slot(vapidKey: Self.name(entry.vapidKey), endpoint: entry.endpoint, token: entry.token, environment: entry.environment, at: 0, pages: [page])
        }
    }

    /// What the PC with this key has for `page`: the slot the page subscribed for, else any of the PC's, or nil.
    public func of(_ vapidKey: String, page: String) -> Slot? { index(vapidKey, page).map { slots[$0] } }

    /// The PC `page` last subscribed for, or nil.
    public func at(_ page: String) -> Slot? { slots.first { $0.pages.contains(page) } }

    /// `at`, and for a relay PC that has not subscribed since the update what the app before kept for all of them: maybe
    /// another one's, as it was then.
    public func held(_ page: String) -> Slot? { at(page) ?? Self.hosted(page).flatMap(at) }

    /// The PC an alert sent to `endpoint` came from, its present address or an earlier one, or nil.
    public func sender(_ endpoint: String?) -> Slot? { slots.first { $0.had(endpoint) } }

    /// `page` subscribed for the PC with `vapidKey` and was given `endpoint`: a page leads to one PC, the last it subscribed
    /// for. `one`: it has the PC drop every other endpoint (`was`), so the PC's slots become one.
    @discardableResult
    public mutating func save(_ vapidKey: String, page: String, endpoint: String, token: String, environment: String, now: TimeInterval, one: Bool) -> Slot {
        let key = Self.name(vapidKey)
        let before = index(key, page).map { slots.remove(at: $0) }
        leave(page)
        var over = before.map { [$0] } ?? []
        if one {
            over += slots.filter { $0.vapidKey == key }
            slots.removeAll { $0.vapidKey == key }
        }
        var next = Slot(vapidKey: key, endpoint: endpoint, token: token, environment: environment, at: before?.endpoint == endpoint ? before?.at ?? now : now, pages: [page])
        for slot in over {
            next.pages += slot.pages.filter { !next.pages.contains($0) }
            for earlier in [slot.endpoint] + slot.was where earlier != endpoint && !next.was.contains(earlier) && next.was.count < Self.wasLimit { next.was.append(earlier) }
        }
        // the page named the relay PC the app before knew by the shared origin alone
        if let hosted = Self.hosted(page) { next.pages.removeAll { $0 == hosted } }
        slots.append(next)
        return next
    }

    /// The PC `page` leads to (`held`) pushes to this phone no more.
    public mutating func remove(_ page: String) {
        guard let slot = held(page) else { return }
        slots.removeAll { $0 == slot }
    }

    /// The person removed the saved PC `page`: its slot goes with the last page that leads there.
    public mutating func forget(_ page: String) { leave(page) }

    private mutating func leave(_ page: String) {
        for index in slots.indices { slots[index].pages.removeAll { $0 == page } }
        slots.removeAll { $0.pages.isEmpty }
    }

    private func index(_ vapidKey: String, _ page: String) -> Int? {
        let its = slots.indices.filter { slots[$0].vapidKey == Self.name(vapidKey) }
        return its.first { slots[$0].pages.contains(page) } ?? its.first { Self.hosted(page).map(slots[$0].pages.contains) == true } ?? its.first
    }

    /// The origin a relay PC's page (`<origin>/s/<id>/`) shares with every other's, or nil.
    private static func hosted(_ page: String) -> String? { page.range(of: "/s/").map { String(page[..<$0.lowerBound]) } }

    /// One spelling of a key, whether or not its base64url is padded.
    private static func name(_ vapidKey: String) -> String { vapidKey.replacingOccurrences(of: "=", with: "") }
}
