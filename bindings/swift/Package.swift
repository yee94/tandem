// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "TandemSDK",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [
        .library(name: "Tandem", targets: ["Tandem"]),
    ],
    targets: [
        .target(
            name: "CTandem",
            path: "Sources/CTandem",
            publicHeadersPath: "include"
        ),
        .target(
            name: "Tandem",
            dependencies: ["CTandem"],
            path: "Sources/Tandem"
        ),
    ]
)
