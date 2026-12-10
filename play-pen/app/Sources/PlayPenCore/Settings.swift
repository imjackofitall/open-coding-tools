import Foundation

/// Chipolata's settings file, which Play Pen's Settings window edits. Chipolata reads it as each cook starts.
public struct ChipolataSettings {
    public static let stopKey = "cookSpendStopUsd"
    /// Chipolata's stop when the file or the key is missing.
    public static let defaultStop = 25.0

    public let url: URL

    public init(home: URL) {
        url = home.appendingPathComponent("Library/Application Support/Chipolata/settings.json")
    }

    /// The cook spending stop in US dollars, or the default when it isn't set.
    public func stop() throws -> Double {
        guard let value = try keys()[Self.stopKey] else { return Self.defaultStop }
        guard let usd = value as? NSNumber, CFGetTypeID(usd) != CFBooleanGetTypeID() else {
            throw PaneError("\(url.path) sets \(Self.stopKey) to something other than a number. Enter a stop to replace it.")
        }
        return usd.doubleValue
    }

    /// Sets the stop, keeping every other key the file holds.
    public func setStop(_ usd: Double) throws {
        guard usd.isFinite, usd > 0 else { throw PaneError("Enter an amount greater than zero.") }
        var all = try keys()
        all[Self.stopKey] = usd
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: all, options: [.prettyPrinted, .sortedKeys]).write(to: url, options: .atomic)
    }

    /// The file's keys, or none when there is no file yet. A file that isn't a JSON object throws, so saving never
    /// replaces keys it could not read.
    private func keys() throws -> [String: Any] {
        let data: Data
        do { data = try Data(contentsOf: url) } catch CocoaError.fileReadNoSuchFile { return [:] }
        guard let all = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            throw PaneError("\(url.path) is not a JSON object. Fix or remove it, then set the stop again.")
        }
        return all
    }
}
