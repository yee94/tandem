import Foundation
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Registers Tandem Mobile Auto-Updater host actions (`updater.info`, `updater.check`, `updater.apply`).
/// Uses direct HTTPS (`URLSession`) against GitHub Releases manifests with zero dependency on `gh`.
@MainActor func registerUpdaterParts() {
    Vein.answer("updater.info") { _ in
        let version = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0.5.5"
        let build = (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String) ?? "1"
        return "\(version)\t\(build)"
    }
    Vein.answer("updater.check") { urlString in
        try await TandemMobileUpdater.shared.fetchManifest(urlString: urlString)
    }
    Vein.answer("updater.apply") { urlString in
        try await TandemMobileUpdater.shared.openUpdateURL(urlString: urlString)
    }
}

private enum TandemUpdaterError: LocalizedError {
    case invalidURL
    case httpStatus(Int)
    case responseTooLarge
    case openFailed

    var errorDescription: String? {
        switch self {
        case .invalidURL: return "Invalid HTTPS update URL"
        case .httpStatus(let code): return "Update check returned HTTP \(code)"
        case .responseTooLarge: return "Update manifest exceeded size limit"
        case .openFailed: return "Unable to open TestFlight update link"
        }
    }
}

@MainActor
private final class TandemMobileUpdater {
    static let shared = TandemMobileUpdater()

    func fetchManifest(urlString: String) async throws -> String {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("https://"), let url = URL(string: trimmed) else {
            throw TandemUpdaterError.invalidURL
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 12)
        req.setValue("TandemMobile/1.0", forHTTPHeaderField: "User-Agent")

        let (data, response) = try await URLSession.shared.data(for: req)
        if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            throw TandemUpdaterError.httpStatus(http.statusCode)
        }
        guard data.count <= 8192, let text = String(data: data, encoding: .utf8) else {
            throw TandemUpdaterError.responseTooLarge
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func openUpdateURL(urlString: String) async throws -> String {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("https://"), let webURL = URL(string: trimmed) else {
            throw TandemUpdaterError.invalidURL
        }

        #if os(iOS)
        // Prefer launching the native TestFlight app directly when available.
        if trimmed.hasPrefix("https://testflight.apple.com/") {
            let deep = trimmed.replacingOccurrences(of: "https://", with: "itms-beta://")
            if let betaURL = URL(string: deep), UIApplication.shared.canOpenURL(betaURL) {
                let opened = await UIApplication.shared.open(betaURL)
                if opened { return "opened:testflight" }
            }
        }
        let opened = await UIApplication.shared.open(webURL)
        guard opened else { throw TandemUpdaterError.openFailed }
        return "opened:web"
        #elseif os(macOS)
        guard NSWorkspace.shared.open(webURL) else { throw TandemUpdaterError.openFailed }
        return "opened:web"
        #else
        throw TandemUpdaterError.openFailed
        #endif
    }
}
