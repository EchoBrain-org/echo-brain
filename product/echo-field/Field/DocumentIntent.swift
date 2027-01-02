import Foundation

// Both clients bundle the same rules. Missing rules must never block ordinary capture.
private struct DocumentRules: Decodable {
    let exclude, command, document, delivery, quantities: String
    static let shared: Self? = {
        guard let url = Bundle.main.url(forResource: "document-intent", withExtension: "json"),
              let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }()
}

func wantsDocumentReview(_ text: String) -> Bool {
    guard let rules = DocumentRules.shared else { return false }
    let input = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    func matches(_ pattern: String) -> Bool { input.range(of: pattern, options: .regularExpression) != nil }
    guard !matches(rules.exclude) else { return false }
    if matches(rules.command) && matches(rules.document) { return true }
    guard matches(rules.delivery), let pattern = try? NSRegularExpression(pattern: rules.quantities) else { return false }
    let words = pattern.matches(in: input, range: NSRange(input.startIndex..., in: input))
    return Set(words.map { (input as NSString).substring(with: $0.range) }).count >= 2
}
