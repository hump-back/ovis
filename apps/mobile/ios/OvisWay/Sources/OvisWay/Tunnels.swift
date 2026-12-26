import Foundation
#if canImport(Phone)
import Network
import Phone
import Security
import UIKit

/// The lines of this app to its PCs (next/connection/phone), one set for the whole process, whichever web view asks.
/// OvisWays.java is the Android twin.
public final class Tunnels: NSObject, PhoneListenerProtocol {
    /// Nil in a build without the core.
    public static let shared: Tunnels? = Tunnels()

    private var hears: ((_ pc: String, _ state: String, _ doors: Set<Int>) -> Void)?
    /// Everything that is asked of the core, in the order it was asked.
    private let queue = DispatchQueue(label: "sh.ovis.way")
    private var ways: PhoneWays?
    private let network = NWPathMonitor()
    private var here: String?

    override private init() {
        super.init()
        let center = NotificationCenter.default
        for (name, awake) in [(UIApplication.didEnterBackgroundNotification, false), (UIApplication.willEnterForegroundNotification, true)] {
            center.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in self?.queue.async { self?.ways?.awake(awake) } }
        }
        network.pathUpdateHandler = { [weak self] in self?.moved($0) }
    }

    /// `method` of the page's plugin for the PC `pc`. `origin`: of the only pages that may ask a PC through this. `doors`:
    /// the ports of this phone at which the lines listen after that, and no others.
    public func ask(_ method: String, pc: String, more: String, origin: String, then: @escaping (_ said: Result<String?, Error>, _ doors: Set<Int>) -> Void) {
        queue.async {
            let said = Result { try self.answer(method, pc, more, self.core(origin)) }
            then(said, self.doors())
        }
    }

    private func doors() -> Set<Int> { Set((ways?.doors() ?? "").split(separator: ",").compactMap { Int($0) }) }

    /// `hears` is told of a PC whose line is another one, and how it is now, on a queue of its own: who said so last.
    public func hears(_ hears: @escaping (_ pc: String, _ state: String, _ doors: Set<Int>) -> Void) {
        queue.async { self.hears = hears }
    }

    /// The page that wanted the lines is gone.
    public func left() {
        queue.async { self.ways?.closeAll() }
    }

    private func answer(_ method: String, _ pc: String, _ more: String, _ ways: PhoneWays) throws -> String? {
        var failed: NSError?, said: String?
        switch method {
        case "key": said = ways.key(pc, error: &failed)
        case "drop": try ways.drop(pc)
        case "keep": try ways.keep(pc, addresses: more)
        case "open": said = ways.open(pc, error: &failed)
        case "close": ways.close(pc)
        case "again": ways.again(pc)
        case "file": said = ways.file(pc, path: more, error: &failed)
        case "only": try ways.only(more)
        default: break
        }
        if let failed { throw failed }
        return said
    }

    private func core(_ origin: String) throws -> PhoneWays {
        if let ways { return ways }
        var failed: NSError?
        guard let made = PhoneNewWays(try Self.folder().path, origin, self, &failed), failed == nil else { throw failed ?? CocoaError(.fileReadUnknown) }
        ways = made
        network.start(queue: queue)
        return made
    }

    /// From the core, on a thread of its own.
    public func changed(_ pc: String?) {
        guard let pc else { return }
        // as it is by then, and one after the other: two changes may come at once
        queue.async { if let state = self.ways?.state(pc) { self.hears?(pc, state, self.doors()) } }
    }

    /// The phone is in another network. A VPN that comes up is none: what is below it stays the same.
    private func moved(_ path: NWPath) {
        let below = path.availableInterfaces.first { $0.type != .other }
        // an IPv6 one may come later than the network, and go in it
        let gateways = path.gateways.filter { if case .hostPort(host: .ipv4, port: _) = $0 { return true } else { return false } }
        let now = path.status == .satisfied ? "\(below?.name ?? "") \(gateways)" : "none", before = here
        here = now
        if let before, before != now, now != "none" { ways?.network() }
    }

    /// Where the keys to the PCs are: in no backup. A new phone that everything was copied to has them too, and two phones
    /// with one key would throw each other out: a mark in the Keychain that stays on this phone tells which are its own.
    private static func folder() throws -> URL {
        let files = FileManager.default
        var all = try files.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true).appendingPathComponent("ways", isDirectory: true)
        let mine = all.appendingPathComponent(try mark(), isDirectory: true)
        try files.createDirectory(at: mine, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        for one in try files.contentsOfDirectory(at: all, includingPropertiesForKeys: nil) where one.lastPathComponent != mine.lastPathComponent { try? files.removeItem(at: one) }
        var kept = URLResourceValues()
        kept.isExcludedFromBackup = true
        try all.setResourceValues(kept)
        return mine
    }

    private static func mark() throws -> String {
        let item: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "sh.ovis.way", kSecAttrAccount: "phone"]
        var found: CFTypeRef?
        var status = SecItemCopyMatching(item.merging([kSecReturnData: true]) { $1 } as CFDictionary, &found)
        if status == errSecSuccess, let data = found as? Data, let mark = String(data: data, encoding: .utf8) { return mark }
        let mark = UUID().uuidString
        // only where there is none: before the phone was unlocked once it cannot be read, and is not to be replaced
        if status == errSecItemNotFound {
            status = SecItemAdd(item.merging([kSecValueData: Data(mark.utf8), kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 } as CFDictionary, nil)
            if status == errSecSuccess { return mark }
        }
        throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
}
#else
/// A build without the core has no such way.
public final class Tunnels {
    public static let shared: Tunnels? = nil
    public func hears(_ hears: @escaping (_ pc: String, _ state: String, _ doors: Set<Int>) -> Void) {}
    public func ask(_ method: String, pc: String, more: String, origin: String, then: @escaping (_ said: Result<String?, Error>, _ doors: Set<Int>) -> Void) {}
    public func left() {}
}
#endif
