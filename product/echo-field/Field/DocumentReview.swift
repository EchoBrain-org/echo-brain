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
        let suggestion: String?

        var caption: String {
            switch key {
            case "key": "Part"
            case "counted": "Counted"
            case "date": "Date"
            default: label
            }
        }
    }
    let kind: Kind
    let title: String
    let detail: String
    let id: String?
    let fields: [Field]?
    let lines: [String]?
    let choices: [Choice]?

    var hasSuggestion: Bool { kind == .form && fields?.contains { $0.suggestion != nil } == true }

    func fieldValues(useSuggestion: Bool = false) -> [String: String] {
        Dictionary(uniqueKeysWithValues: (fields ?? []).map {
            ($0.key, useSuggestion ? $0.suggestion ?? $0.value : $0.value)
        })
    }

    func validate() throws {
        let keys = (fields ?? []).map(\.key)
        let hasEvidence = lines?.contains { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } == true
        let hasID = UUID(uuidString: id ?? "") != nil
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              Set(keys).count == keys.count else { throw FieldError.invalidReply }
        for field in fields ?? [] {
            if let suggestion = field.suggestion {
                guard kind == .form, field.value.isEmpty, !suggestion.isEmpty else { throw FieldError.invalidReply }
            }
        }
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
                if let view {
                    Section(view.title) {
                        HStack {
                            if view.kind == .saved {
                                Image(systemName: "checkmark.circle.fill")
                                    .foregroundStyle(.delivered)
                                    .accessibilityIdentifier("verifiedSave")
                            }
                            Text(view.detail).font(.headline)
                        }
                        ForEach(view.choices ?? []) { choice in
                            Button(choice.label) { send(ReviewAction(action: "choose", id: choice.id)) }
                        }
                        if values == nil {
                            if let fields = view.fields {
                                VStack(spacing: 5) {
                                    ForEach(fields.filter { $0.key != "location" || !$0.value.isEmpty }, id: \.key) { field in
                                        summary(field, in: view)
                                    }
                                }
                                .font(.subheadline).monospacedDigit()
                            }
                            if let lines = view.lines {
                                VStack(alignment: .leading, spacing: 5) {
                                    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                                        Text(line).frame(maxWidth: .infinity, alignment: .leading)
                                    }
                                }
                                .font(.subheadline.weight(.medium)).monospacedDigit()
                            }
                        } else {
                            let fields = view.fields ?? []
                            let missing = fields.filter { $0.value.isEmpty && $0.key != "location" }
                            if view.kind == .form && !view.hasSuggestion && !missing.isEmpty {
                                let identifiers = ["slip", "key"].compactMap { values?[$0] }.filter { !$0.isEmpty }
                                if !identifiers.isEmpty {
                                    Text(identifiers.joined(separator: " · ")).font(.subheadline.weight(.medium))
                                }
                                ForEach(missing, id: \.key) { editor($0) }
                                DisclosureGroup("Other details") {
                                    ForEach(fields.filter { !$0.value.isEmpty || $0.key == "location" }, id: \.key) { editor($0) }
                                }
                            } else {
                                ForEach(fields, id: \.key) { editor($0) }
                            }
                        }
                    }
                }
                if !waiting {
                    DisclosureGroup("Your request") {
                        Text(capture.text).textSelection(.enabled)
                        if let view, let id = view.id, view.kind == .draft || view.kind == .form || view.kind == .choose {
                            Button("Discard draft", role: .destructive) { send(ReviewAction(action: "discard", id: id)) }
                        }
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
                if result.kind == .form && !result.hasSuggestion { edit(result) }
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
            } else if preview.hasSuggestion {
                Text("Check the suggested counts. Previewing won’t change the file.")
                    .font(.footnote).foregroundStyle(.secondary)
                HStack {
                    Button("Edit details") { edit(preview) }.buttonStyle(.bordered)
                    Button("Yes, preview") {
                        send(ReviewAction(action: "correct", id: id, values: preview.fieldValues(useSuggestion: true)))
                    }.buttonStyle(.borderedProminent).foregroundStyle(.ground)
                }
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

    @ViewBuilder
    private func summary(_ field: DocumentPreview.Field, in preview: DocumentPreview) -> some View {
        HStack {
            Text(field.caption)
            Spacer(minLength: 8)
            Text(field.suggestion ?? field.value)
                .fontWeight(.semibold)
                .foregroundStyle(.primary)
                .underline(field.suggestion != nil, pattern: .dot)
            if preview.kind == .draft, let id = preview.id,
               ["counted", "damaged"].contains(field.key), let count = Int(field.value),
               (0...999_999_999).contains(count) {
                HStack(spacing: 0) {
                    ForEach([-1, 1], id: \.self) { delta in
                        Button {
                            var proposed = preview.fieldValues()
                            proposed[field.key] = String(count + delta)
                            send(ReviewAction(action: "correct", id: id, values: proposed))
                        } label: {
                            Image(systemName: delta < 0 ? "minus" : "plus")
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        .tint(.primary)
                        .disabled(!(0...999_999_999).contains(count + delta))
                        .accessibilityLabel((delta < 0 ? "Decrease " : "Increase ") + field.caption)
                    }
                }
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            }
        }
    }

    @ViewBuilder
    private func editor(_ field: DocumentPreview.Field) -> some View {
        let binding = Binding(get: { values?[field.key] ?? "" }, set: { values?[field.key] = $0 })
        if let options = field.options, !options.isEmpty {
            Picker(field.caption, selection: binding) {
                Text("Choose a part").tag("")
                ForEach(options, id: \.value) { option in Text(option.label).tag(option.value) }
            }
        } else {
            LabeledContent(field.caption) {
                TextField(field.label, text: binding).multilineTextAlignment(.trailing)
                    .submitLabel(.done)
                    .onSubmit {
                        if let id = view?.id, let values {
                            send(ReviewAction(action: "correct", id: id, values: values))
                        }
                    }
            }
        }
    }

    private func edit(_ preview: DocumentPreview) {
        values = preview.fieldValues(useSuggestion: preview.hasSuggestion)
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
