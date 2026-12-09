// swift-tools-version:5.5
import PackageDescription

let package = Package(
    name: "tauri-plugin-browser-view",
    platforms: [
        .iOS(.v15),
    ],
    products: [
        .library(
            name: "tauri-plugin-browser-view",
            type: .static,
            targets: ["tauri-plugin-browser-view"]
        ),
    ],
    dependencies: [
        .package(name: "Tauri", path: "../.tauri/tauri-api"),
    ],
    targets: [
        .target(
            name: "tauri-plugin-browser-view",
            dependencies: [
                .byName(name: "Tauri"),
            ],
            path: "Sources"
        ),
    ]
)
