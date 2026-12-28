import XCTest
@testable import OvisPushCore

/// Android's twin: PcSlotsTest in ovis-push.
final class PcSlotsTests: XCTestCase {
    private let a = "capacitor://app.ovis.sh/s/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"
    private let b = "capacitor://app.ovis.sh/s/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/"
    private let hosted = "capacitor://app.ovis.sh"
    private let tailnet = "https://desk.tail1e211e.ts.net"
    private let day: TimeInterval = 24 * 60 * 60

    private func address(_ id: String) -> String { "https://push.ovis.sh/v1/push/" + id }

    private func save(_ slots: inout PcSlots, _ key: String, _ page: String, _ id: String, at: TimeInterval = 1, one: Bool = true) {
        slots.save(key, page: page, endpoint: address(id), token: "t", environment: "production", now: at, one: one)
    }

    private func again(_ slots: PcSlots) throws -> PcSlots {
        try JSONDecoder().decode(PcSlots.self, from: JSONEncoder().encode(slots))
    }

    func testPcsBehindOneOriginKeepAnAddressEach() throws {
        var slots = PcSlots()
        save(&slots, "keyA", a, "a")
        save(&slots, "keyB", b, "b")
        slots = try again(slots)
        // A opened again finds its own, so nothing is registered, and each page turns off its own
        XCTAssertEqual(slots.of("keyA", page: a)?.endpoint, address("a"))
        XCTAssertEqual(slots.of("keyA=", page: a)?.endpoint, address("a"))
        XCTAssertEqual(slots.at(b)?.endpoint, address("b"))
        XCTAssertEqual(slots.sender(address("a"))?.pages, [a])
        slots.remove(a)
        XCTAssertNil(slots.at(a))
        XCTAssertNil(slots.sender(address("a")))
        XCTAssertEqual(slots.at(b)?.endpoint, address("b"))
    }

    func testOnePcOpenedByTwoAddressesHasOneSlot() {
        var slots = PcSlots()
        save(&slots, "keyA", tailnet, "a", at: 5)
        save(&slots, "keyA", a, "a", at: 9)
        XCTAssertEqual(slots.sender(address("a"))?.pages, [a, tailnet])
        XCTAssertEqual(slots.of("keyA", page: a)?.at, 5)
        var forgotten = slots
        forgotten.forget(a)
        XCTAssertEqual(forgotten.sender(address("a"))?.pages, [tailnet])
        forgotten.forget(tailnet)
        XCTAssertEqual(forgotten, PcSlots())
        slots.remove(tailnet)
        XCTAssertNil(slots.at(a))
    }

    func testAnAlertToAnEarlierAddressStillNamesItsPc() {
        var slots = PcSlots()
        for index in 0..<12 { save(&slots, "keyA", a, "a\(index)", at: TimeInterval(index)) }
        XCTAssertEqual(slots.of("keyA", page: a)?.endpoint, address("a11"))
        XCTAssertEqual(slots.of("keyA", page: a)?.at, 11)
        XCTAssertEqual(slots.sender(address("a10"))?.pages, [a])
        XCTAssertEqual(slots.sender(address("a3"))?.pages, [a])
        XCTAssertNil(slots.sender(address("a2")))
        XCTAssertNil(slots.sender(nil))
    }

    func testAPageLeadsToOnePcTheLastItSubscribedFor() {
        var slots = PcSlots()
        save(&slots, "old", tailnet, "a")
        save(&slots, "old", a, "a")
        // another PC answers at the address now
        save(&slots, "new", tailnet, "b")
        XCTAssertEqual(slots.at(tailnet)?.endpoint, address("b"))
        XCTAssertEqual(slots.sender(address("a"))?.pages, [a])
        save(&slots, "new", a, "b")
        XCTAssertNil(slots.of("old", page: a))
    }

    private func keptUnderTwoAddresses() -> PcSlots {
        func kept(_ id: String) -> PcSlots.Kept { .init(endpoint: address(id), token: "t", vapidKey: "keyA=", environment: "production") }
        return PcSlots(migrating: [hosted: kept("r"), tailnet: kept("d")])
    }

    func testARelayPageReachesAndTakesOverWhatTheAppBeforeKeptForItsOrigin() throws {
        var slots = try again(keptUnderTwoAddresses())
        XCTAssertNil(slots.at(a))
        XCTAssertEqual(slots.held(a)?.endpoint, address("r"))
        XCTAssertNil(slots.held("https://other.lan"))
        XCTAssertNil(slots.of("keyC", page: a))
        XCTAssertEqual(slots.of("keyA", page: a)?.ageing(20000 * day), true)
        var off = slots
        off.remove(a)
        XCTAssertNil(off.held(a))
        XCTAssertNil(off.sender(address("r")))
        XCTAssertEqual(off.held(tailnet)?.endpoint, address("d"))
        save(&slots, "keyA", a, "r", one: false)
        XCTAssertEqual(slots.at(a)?.pages, [a])
        XCTAssertNil(slots.held(b))
        slots.forget(a)
        XCTAssertNil(slots.sender(address("r")))
    }

    /// An older PC's page asks for one address, has the PC drop it, and then the app: each of the two has to come up.
    func testEachAddressOfOnePcStillTurnsOffItsOwn() {
        var slots = keptUnderTwoAddresses()
        save(&slots, "keyA", tailnet, "d", one: false)
        XCTAssertEqual(slots.held(tailnet)?.endpoint, address("d"))
        slots.remove(tailnet)
        XCTAssertEqual(slots.held(a)?.endpoint, address("r"))
    }

    func testAPageThatCanHaveThePcDropTheOthersMakesThemOne() {
        var slots = keptUnderTwoAddresses()
        save(&slots, "keyA", tailnet, "n", at: 5)
        XCTAssertEqual(slots.slots.count, 1)
        XCTAssertEqual(slots.at(tailnet)?.was, [address("d"), address("r")])
        XCTAssertEqual(slots.at(tailnet)?.at, 5)
        XCTAssertEqual(slots.of("keyA", page: a)?.endpoint, address("n"))
    }

    func testAnAddressIsRegisteredAnewAfterThirtyDays() {
        let slot = PcSlots.Slot(vapidKey: "k", endpoint: address("a"), token: "t", environment: "production", at: 100 * day, pages: [a])
        XCTAssertFalse(slot.ageing(100 * day))
        XCTAssertFalse(slot.ageing(130 * day - 1))
        XCTAssertTrue(slot.ageing(130 * day))
        XCTAssertTrue(slot.ageing(99 * day))
    }
}
