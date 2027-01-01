import SwiftUI

struct ReviewAction: Encodable {
    let action: String
    var id: String? = nil
    var values: [String: String]? = nil
}

struct ReviewExchange: Encodable {
    let op: String
    let request_id: String
    var context_id: String? = nil
    var command: ReviewAction? = nil
}

struct ReviewResponse: Decodable {
    let organization_id: String
    let membership_id: String
    let status: String
    let view: DocumentPreview?
}

struct DocumentPreview: Decodable {
    enum Kind: String, Decodable { case choose, draft, form, saved, message }
    struct Choice: Decodable, Identifiable { let id: String; let label: String }
    struct Option: Decodable { let value: String; let label: String }
    struct Field: Decodable {
        let key: String
        let label: String
        let value: String
        let options: [Option]?
    }
    let kind: Kind
    let title: String
    let detail: String
    let id: String?
    let fields: [Field]?
    let lines: [String]?
    let choices: [Choice]?

    func validate() throws {
        let keys = (fields ?? []).map(\.key)
        let hasEvidence = lines?.contains { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } == true
        let hasID = UUID(uuidString: id ?? "") != nil
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              Set(keys).count == keys.count else { throw FieldError.invalidReply }
        switch kind {
        case .choose:
            guard hasID, choices?.isEmpty == false, fields == nil else { throw FieldError.invalidReply }
        case .form:
            guard hasID, choices == nil, !keys.isEmpty else { throw FieldError.invalidReply }
        case .draft:
            guard hasID, choices == nil, hasEvidence else { throw FieldError.invalidReply }
        case .saved, .message:
            guard id == nil, choices == nil, fields == nil, kind == .message || hasEvidence
            else { throw FieldError.invalidReply }
        }
    }
}

struct DocumentReviewSheet: View {
    @ObservedObject var store: FieldStore
    let capture: Capture
    @Environment(\.dismiss) private var dismiss
    @State private var view: DocumentPreview?
    @State private var values: [String: String]?
    @State private var request = UUID()
    @State private var action = ReviewAction(action: "open")
    @State private var waiting = true
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                Section("Your request") { Text(capture.text) }
                if let view {
                    Section(view.title) {
                        Text(view.detail).font(.headline)
                        ForEach(view.choices ?? []) { choice in
                            Button(choice.label) { send(ReviewAction(action: "choose", id: choice.id)) }
                        }
                        if values == nil {
                            VStack(alignment: .leading, spacing: 7) {
                                ForEach(view.fields ?? [], id: \.key) { field in
                                    LabeledContent(field.label, value: field.value.isEmpty ? "—" : field.value)
                                }
                                if view.fields?.isEmpty == false { Divider() }
                                ForEach(Array((view.lines ?? []).enumerated()), id: \.offset) { _, line in
                                    Text(line).frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }
                            .font(.subheadline)
                            .monospacedDigit()
                        } else {
                            ForEach(view.fields ?? [], id: \.key) { field in
                                let binding = Binding(get: { values?[field.key] ?? "" },
                                                      set: { values?[field.key] = $0 })
                                if let options = field.options, !options.isEmpty {
                                    Picker(field.label, selection: binding) {
                                        Text("Choose a part").tag("")
                                        ForEach(options, id: \.value) { option in Text(option.label).tag(option.value) }
                                    }
                                } else {
                                    VStack(alignment: .leading) {
                                        Text(field.label).font(.caption)
                                        TextField(field.label, text: binding).textFieldStyle(.roundedBorder)
                                    }
                                }
                            }
                        }
                    }
                    if let id = view.id, view.kind == .draft || view.kind == .form || view.kind == .choose {
                        Button("Discard draft", role: .destructive) { send(ReviewAction(action: "discard", id: id)) }
                    }
                    if view.kind == .saved {
                        Label("Verified save", systemImage: "checkmark.circle.fill")
                            .foregroundStyle(.delivered)
                            .accessibilityIdentifier("verifiedSave")
                    }
                }
                if waiting {
                    ProgressView(action.action == "approve" ? "Waiting for save verification…" : "Waiting for your Mac…")
                }
                if let error { Text(error) }
                if error != nil || view?.kind == .message {
                    Button("Check review") { send(ReviewAction(action: "open")) }
                }
            }
            .disabled(waiting)
            .safeAreaInset(edge: .bottom) {
                if let view, let id = view.id, !waiting, view.kind == .draft || view.kind == .form {
                    actions(view, id: id)
                }
            }
            .navigationTitle("Document update")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button(view?.kind == .saved ? "Done" : "Close") { dismiss() } }
        }
        .task(id: request) {
            do {
                let result = try await store.review(capture, action: action, requestID: request.uuidString.lowercased())
                try Task.checkCancellation()
                view = result
                if result.kind == .form { edit(result) }
            } catch {
                guard !Task.isCancelled else { return }
                self.error = action.action == "approve"
                    ? "Save unconfirmed. Check the result before requesting another change."
                    : "Review unavailable. Check that ECHO and ADMS are connected on your Mac."
            }
            waiting = false
        }
    }

    private func actions(_ preview: DocumentPreview, id: String) -> some View {
        VStack(spacing: 8) {
            if let values {
                Button("Preview changes") { send(ReviewAction(action: "correct", id: id, values: values)) }
                    .buttonStyle(.borderedProminent)
                    .foregroundStyle(.ground)
            } else if preview.kind == .draft {
                Text("Approval updates the original on your Mac.")
                    .font(.footnote).foregroundStyle(.secondary)
                HStack {
                    if preview.fields?.isEmpty == false {
                        Button("Edit change") { edit(preview) }.buttonStyle(.bordered)
                    }
                    Button("Approve & save") { send(ReviewAction(action: "approve", id: id)) }
                        .buttonStyle(.borderedProminent)
                        .foregroundStyle(.ground)
                        .accessibilityIdentifier("approveDocument")
                }
            }
        }
        .tint(.ink)
        .controlSize(.large)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 12)
        .background(.regularMaterial)
    }

    private func edit(_ preview: DocumentPreview) {
        values = Dictionary(uniqueKeysWithValues: (preview.fields ?? []).map { ($0.key, $0.value) })
    }

    private func send(_ command: ReviewAction) {
        guard !waiting else { return }
        waiting = true
        view = nil
        values = nil
        error = nil
        action = command
        request = UUID()
    }
}
