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
        guard Set(keys).count == keys.count, !title.isEmpty,
              kind != .draft || lines?.isEmpty == false,
              kind != .choose || choices?.isEmpty == false,
              kind == .saved || kind == .message || UUID(uuidString: id ?? "") != nil
        else { throw FieldError.invalidReply }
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
                    VStack(spacing: 8) {
                        if let values {
                            Button("Preview changes") { send(ReviewAction(action: "correct", id: id, values: values)) }
                                .buttonStyle(.borderedProminent)
                                .tint(.ink)
                                .foregroundStyle(.ground)
                        } else {
                            Text("Approval updates the original on your Mac.")
                                .font(.footnote).foregroundStyle(.secondary)
                            HStack {
                                if view.fields?.isEmpty == false {
                                    Button("Edit change") { edit(view) }.buttonStyle(.bordered)
                                }
                                Button("Approve & save") { send(ReviewAction(action: "approve", id: id)) }
                                    .buttonStyle(.borderedProminent)
                                    .tint(.ink)
                                    .foregroundStyle(.ground)
                                    .accessibilityIdentifier("approveDocument")
                            }
                        }
                    }
                    .controlSize(.large)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .background(.regularMaterial)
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
