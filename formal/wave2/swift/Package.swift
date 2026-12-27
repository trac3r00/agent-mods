// swift-tools-version: 6.0; slop-ok: SwiftPM reads the required tools version from this line
import PackageDescription

let package = Package(
    name: "Wave2Contracts",
    platforms: [.macOS(.v15)],
    targets: [
        .target(name: "Contracts"),
        .testTarget(name: "ContractTests", dependencies: ["Contracts"]),
    ]
)
