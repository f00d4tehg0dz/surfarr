// swift-tools-version:5.9
// The thinking behind SurfArr Player for iPhone and iPad, kept apart from the
// app so it can be tested with `swift test` on any Mac.
import PackageDescription

let package = Package(
    name: "SurfArrCore",
    platforms: [.iOS(.v16), .macOS(.v13), .tvOS(.v16)],
    products: [.library(name: "SurfArrCore", targets: ["SurfArrCore"])],
    targets: [
        .target(name: "SurfArrCore"),
        .testTarget(name: "SurfArrCoreTests", dependencies: ["SurfArrCore"]),
    ]
)
