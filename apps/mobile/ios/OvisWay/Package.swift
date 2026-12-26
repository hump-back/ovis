// swift-tools-version: 5.9
import Foundation
import PackageDescription

// The phone's end of the way to a PC from any network. next/connection/build-ios.sh puts it here as Phone.xcframework; a
// checkout without it builds the app without that way (Tunnels.shared is nil), as every release does.
let built = FileManager.default.fileExists(atPath: "\(Context.packageDirectory)/Phone.xcframework")
let package = Package(
    name: "OvisWay",
    platforms: [.iOS(.v15)],
    products: [.library(name: "OvisWay", targets: ["OvisWay"])],
    targets: [
        .target(name: "OvisWay", dependencies: built ? ["Phone"] : [], linkerSettings: [.linkedLibrary("resolv"), .linkedFramework("SystemConfiguration")])
    ] + (built ? [.binaryTarget(name: "Phone", path: "Phone.xcframework")] : [])
)
