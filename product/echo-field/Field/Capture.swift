import Foundation

struct CaptureAccount: Codable, Equatable {
    let authority: String
    let organizationID: String
    let principalID: String
    let membershipID: String
}

struct ProjectChoice: Codable, Hashable, Identifiable {
    let id: String
    let name: String
}

enum Destination: Codable, Hashable {
    case onlyMe
    case project(ProjectChoice)

    var name: String {
        switch self {
        case .onlyMe: "Only me"
        case .project(let project): project.name
        }
    }

    var projectIDs: [String] {
        if case .project(let project) = self { return [project.id] }
        return []
    }

    var audience: UploadAudience {
        switch self {
        case .onlyMe: UploadAudience(kind: "only_me", project_id: nil)
        case .project(let project): UploadAudience(kind: "project", project_id: project.id)
        }
    }
}

struct UploadAudience: Codable, Equatable {
    let kind: String
    let project_id: String?
}

struct Capture: Codable, Identifiable {
    enum PendingReason: String, Codable {
        case destinationUnavailable, unconfirmed
    }

    enum Delivery: Codable {
        case queued(reason: PendingReason?)
        case confirmed(UploadReceipt)
    }

    let id: String
    let capturedAt: Date
    let account: CaptureAccount
    let destination: Destination
    let text: String
    let requestBody: Data
    private(set) var requestsReview: Bool?
    private(set) var delivery: Delivery

    init(text: String, account: CaptureAccount, destination: Destination, capturedAt: Date = Date()) throws {
        struct Upload: Encodable {
            let schema_version = 3
            let kind = "echo-person-update-submit-v3"
            let request_id: String
            let title: String
            let text: String
            let association_project_ids: [String]
            let audience: UploadAudience
        }

        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let invalidControls = CharacterSet(charactersIn: "\u{00}"..."\u{1f}")
            .subtracting(CharacterSet(charactersIn: "\t\r\n"))
            .union(CharacterSet(charactersIn: "\u{7f}"..."\u{9f}"))
        guard !trimmed.isEmpty, text.rangeOfCharacter(from: invalidControls) == nil else {
            throw FieldError.invalidText
        }
        let title = Self.uploadTitle(for: trimmed)
        let id = UUID().uuidString.lowercased()
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let body = try encoder.encode(Upload(request_id: id, title: title, text: text,
                                             association_project_ids: destination.projectIDs,
                                             audience: destination.audience))
        guard body.count <= 1024 * 1024 else { throw FieldError.noteTooLarge }
        self.id = id
        self.capturedAt = capturedAt
        self.account = account
        self.destination = destination
        self.text = text
        self.requestBody = body
        self.requestsReview = destination == .onlyMe && wantsDocumentReview(text)
        self.delivery = .queued(reason: nil)
    }

    private static func uploadTitle(for trimmedText: String) -> String {
        let firstLine = trimmedText.prefix { !$0.isNewline }
            .replacingOccurrences(of: "\t", with: " ")
            .trimmingCharacters(in: .whitespaces)
        guard !firstLine.isEmpty else { return "Field note" }
        let preview = firstLine.prefix(80)
        guard preview.endIndex != firstLine.endIndex else { return firstLine }
        guard let boundary = preview.lastIndex(where: \.isWhitespace) else { return "Field note…" }
        return preview[..<boundary].trimmingCharacters(in: .whitespaces) + "…"
    }

    var isPending: Bool {
        if case .queued = delivery { return true }
        return false
    }

    mutating func recordFailure(_ reason: PendingReason) -> Bool {
        guard case .queued(let previous) = delivery, previous != reason else { return false }
        delivery = .queued(reason: reason)
        return true
    }

    private func matches(_ receipt: UploadReceipt) -> Bool {
        receipt.schema_version == 3 && receipt.kind == "echo-person-update-receipt-v3" &&
            receipt.state == "received" && receipt.request_id == id &&
            receipt.association_project_ids == destination.projectIDs && receipt.audience == destination.audience &&
            receipt.context_id.range(of: #"^ctx_[0-9a-f]{64}$"#, options: .regularExpression) != nil &&
            Authority.timestamp(receipt.received_at) != nil
    }

    mutating func confirm(_ receipt: UploadReceipt) throws {
        guard isPending, matches(receipt) else { throw FieldError.unconfirmed }
        delivery = .confirmed(receipt)
    }

    var reviewReceipt: UploadReceipt? {
        guard destination == .onlyMe, case .confirmed(let receipt) = delivery, matches(receipt) else { return nil }
        return receipt
    }

    func shouldOpenDocumentReview(for account: CaptureAccount?, needsSignIn: Bool) -> Bool {
        self.account == account && !needsSignIn && requestsReview == true &&
            reviewReceipt != nil
    }
}

func capturesToShow(_ captures: [Capture], on date: Date, in calendar: Calendar) -> [Capture] {
    captures.filter { $0.isPending || calendar.isDate($0.capturedAt, inSameDayAs: date) }
        .sorted { $0.capturedAt < $1.capturedAt }
}

func notesToRetry(_ captures: [Capture], firstSends: Set<Capture.ID>) -> Int {
    captures.filter { $0.isPending && !firstSends.contains($0.id) }.count
}

func showsRetryStrip(notes: Int, during phase: TalkPhase, isTyping: Bool, needsSignIn: Bool) -> Bool {
    notes > 0 && !phase.isTalking && !isTyping && !needsSignIn
}

enum CaptureStatus: String {
    case sent = "Sent", sending = "Sending", saved = "Saved on this phone"
}

struct UploadReceipt: Codable {
    let schema_version: Int
    let kind: String
    let state: String
    let request_id: String
    let context_id: String
    let received_at: String
    let association_project_ids: [String]
    let audience: UploadAudience
}

struct Outbox: Codable {
    static let version = 1
    let version: Int
    var captures: [Capture]
    var projectLists: [ProjectList]

    struct ProjectList: Codable {
        let account: CaptureAccount
        var choices: [ProjectChoice] = []
        var lastDestination: Destination?
    }

    init() {
        version = Self.version
        captures = []
        projectLists = []
    }

    static func read(from location: URL) throws -> Outbox {
        let data: Data
        do { data = try Data(contentsOf: location) }
        catch CocoaError.fileReadNoSuchFile { return Outbox() }
        let outbox = try JSONDecoder().decode(Outbox.self, from: data)
        guard outbox.version == version else { throw FieldError.storageUnavailable }
        return outbox
    }

    func write(to location: URL) throws {
        try FileManager.default.createDirectory(at: location.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(self).write(to: location, options: [.atomic, .completeFileProtection])
    }

    func captures(for account: CaptureAccount, pendingOnly: Bool = false) -> [Capture] {
        captures.filter { $0.account == account && (!pendingOnly || $0.isPending) }
    }

    func projects(for account: CaptureAccount) -> [ProjectChoice] {
        projectLists.first { $0.account == account }?.choices ?? []
    }

    func destination(for account: CaptureAccount, allowPrivateDefault: Bool = true) -> Destination? {
        if let list = projectLists.first(where: { $0.account == account }) {
            if case .project(let project) = list.lastDestination {
                guard let current = list.choices.first(where: { $0.id == project.id }) else { return nil }
                return .project(current)
            }
            return list.lastDestination
        }
        return allowPrivateDefault && captures(for: account).isEmpty ? .onlyMe : nil
    }

    mutating func remember(_ destination: Destination, for account: CaptureAccount) {
        updateList(for: account) { $0.lastDestination = destination }
    }

    mutating func replaceProjects(_ choices: [ProjectChoice], for account: CaptureAccount) {
        updateList(for: account) { list in
            list.choices = choices
            if case .project(let last) = list.lastDestination {
                list.lastDestination = choices.first { $0.id == last.id }.map(Destination.project)
            }
        }
    }

    private mutating func updateList(for account: CaptureAccount, _ change: (inout ProjectList) -> Void) {
        var list = projectLists.first { $0.account == account } ?? ProjectList(account: account, lastDestination: destination(for: account))
        change(&list)
        projectLists.removeAll { $0.account == account }
        projectLists.append(list)
    }
}
