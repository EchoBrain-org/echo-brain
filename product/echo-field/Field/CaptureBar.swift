import SwiftUI

struct CaptureBar: View {
    @ObservedObject var store: FieldStore
    let typing: FocusState<Bool>.Binding
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var opened = false
    @State private var pressing = false
    @GestureState private var touching = false

    private static let space = "captureBar"

    private struct Face {
        let title: String
        var icon: String?
        var runs = false
    }

    var body: some View {
        ZStack {
            HStack(spacing: 0) {
                if !fieldIsOpen {
                    talkCell.transition(.move(edge: .leading))
                    typeCell.transition(.opacity)
                }
            }
            if fieldIsOpen { field.transition(.opensFromTypeCell) }
        }
        .frame(maxWidth: .infinity, minHeight: 88)
        .fixedSize(horizontal: false, vertical: true)
        .overlay { if let face { label(face).foregroundStyle(.ink) } }
        .overlay { fill }
        .clipped()
        .border(.edge)
        .coordinateSpace(.named(Self.space))
        .animation(motion, value: fieldIsOpen)
        .animation(motion, value: isFilled)
    }

    private var motion: Animation? { reduceMotion ? nil : .easeOut(duration: 0.2) }

    private var fieldIsOpen: Bool { opened || !store.draft.isEmpty }

    private var hold: Hold? {
        if case .holding(let hold) = store.talk.phase { return hold }
        return nil
    }

    private var isFilled: Bool {
        guard face != nil else { return false }
        return hold?.away != true
    }

    private var face: Face? {
        if fieldIsOpen { return nil }
        switch store.talk.phase {
        case .idle, .hint:
            return nil
        case .holding(let hold):
            if hold.away { return Face(title: "Release to cancel", icon: "xmark") }
            switch hold.state {
            case .starting: return Face(title: "Starting", icon: "mic")
            case .listening: return Face(title: "Release to send", icon: "mic")
            case .finished: return Face(title: "Recording stopped. Release to send", icon: "stop.circle")
            case .interrupted: return Face(title: "Speech interrupted. Release to review", icon: "pencil")
            }
        case .finishing:
            return Face(title: "Finishing", runs: true)
        case .sent(let captureID):
            guard let capture = store.captures.first(where: { $0.id == captureID }) else { return nil }
            let status = store.status(of: capture)
            switch status {
            case .sending: return Face(title: status.rawValue, runs: true)
            case .sent: return Face(title: status.rawValue, icon: "checkmark")
            case .saved: return Face(title: status.rawValue, icon: "iphone")
            }
        }
    }

    private var talkTitle: String {
        guard case .hint(let hint) = store.talk.phase else { return "Hold to talk" }
        return switch hint {
        case .keepHolding: "Keep holding"
        case .cancelled: "Cancelled"
        case .nothingHeard: "Didn't catch that"
        case .unavailable: "Speech is off"
        }
    }

    private var talkCell: some View {
        cell(Face(title: talkTitle, icon: "mic"))
            .gesture(holdToTalk)
            .onChange(of: touching) { _, touching in
                guard !touching, pressing else { return }
                pressing = false
                store.talk(.cancelled)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(voiceOverLabel)
            .accessibilityHint(hold == nil ? "Double tap to start. Double tap again to send." : "")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { store.talk(hold == nil ? .pressed(Date()) : .released(Date())) }
            .accessibilityIdentifier("talk")
            .disabled(!store.canTalk && hold == nil)
    }

    private var voiceOverLabel: String {
        guard let hold else { return face?.title ?? talkTitle }
        switch hold.state {
        case .starting: return "Starting."
        case .listening: return "Recording. Double tap to send."
        case .finished: return "Recording stopped. Double tap to send."
        case .interrupted: return "Speech interrupted. Double tap to review."
        }
    }

    private var holdToTalk: some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .named(Self.space))
            .updating($touching) { _, touching, _ in touching = true }
            .onChanged { touch in
                if !pressing {
                    pressing = true
                    store.talk(.pressed(Date()))
                }
                store.talk(.moved(away: Hold.isAway(pointsAboveBar: -touch.location.y)))
            }
            .onEnded { _ in
                pressing = false
                store.talk(.released(Date()))
            }
    }

    private var typeCell: some View {
        Button { opened = true } label: { cell(Face(title: "Type a note", icon: "keyboard")) }
            .buttonStyle(CellButtonStyle())
            .overlay(alignment: .leading) { divider.opacity(face == nil ? 1 : 0) }
            .disabled(!store.canTalk || face != nil)
            .accessibilityIdentifier("type")
    }

    private var field: some View {
        HStack(spacing: 0) {
            Image(systemName: "keyboard")
                .font(.title2.weight(.light))
                .foregroundStyle(.muted)
                .padding(.leading, 16)
                .accessibilityHidden(true)
            TextField("Capture text", text: $store.draft, prompt: Text("Type a note").foregroundStyle(.muted), axis: .vertical)
                .lineLimit(1...3)
                .focused(typing)
                .padding(.horizontal, 12)
                .accessibilityIdentifier("captureText")
            Button { send() } label: {
                Text(store.destination == .onlyMe && wantsDocumentReview(store.draft) ? "Preview" : "Send")
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 12)
                    .frame(minWidth: 88, maxHeight: .infinity)
                    .opacity(store.canSave ? 1 : 0.4)
                    .contentShape(Rectangle())
            }
            .buttonStyle(CellButtonStyle())
            .overlay(alignment: .leading) { divider }
            .disabled(!store.canSave)
            .accessibilityIdentifier("saveCapture")
        }
        .background(.ground)
        .onAppear { typing.wrappedValue = true }
        .onChange(of: typing.wrappedValue) { _, isTyping in
            opened = isTyping
            if !isTyping, store.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { store.draft = "" }
        }
    }

    private func send() {
        if store.save() { typing.wrappedValue = false }
    }

    private var fill: some View {
        ZStack(alignment: .bottomLeading) {
            Color.ink
            if let face {
                label(face).foregroundStyle(.ground)
                if face.runs { SendingLine() }
            }
        }
        .mask(alignment: .leading) { Rectangle().scaleEffect(x: isFilled ? 1 : 0, anchor: .leading) }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var divider: some View { Color.edge.frame(width: 1) }

    private func cell(_ face: Face) -> some View {
        label(face)
            .opacity(self.face != nil ? 0 : store.canTalk ? 1 : 0.4)
            .contentShape(Rectangle())
    }

    private func label(_ face: Face) -> some View {
        VStack(spacing: 6) {
            if let icon = face.icon { Image(systemName: icon).font(.title2.weight(.light)).frame(minHeight: 28) }
            Text(face.title).font(.subheadline.weight(.semibold)).multilineTextAlignment(.center)
        }
        .contentTransition(.identity)
        .padding(8)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .allowsHitTesting(false)
    }
}

struct RetryStrip: View {
    let count: Int
    let isSending: Bool
    let canRetry: Bool
    let retry: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var justTapped = false

    private var showsSending: Bool { isSending || justTapped }

    private var layout: AnyLayout {
        typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 10))
    }

    private var title: String { "\(count) \(count == 1 ? "note" : "notes") saved on this phone" }
    private var action: String { showsSending ? "Sending…" : "Retry" }

    var body: some View {
        Button {
            justTapped = true
            retry()
        } label: {
            layout {
                HStack(spacing: 10) {
                    if !typeSize.isAccessibilitySize {
                        Image(systemName: "iphone").foregroundStyle(.muted).accessibilityHidden(true)
                    }
                    Text(title).multilineTextAlignment(.leading)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 6) {
                    if !showsSending { Image(systemName: "arrow.clockwise") }
                    Text(action).fixedSize()
                }
                .foregroundStyle(canRetry && !justTapped ? .ink : .muted)
            }
            .font(.subheadline.weight(.semibold))
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 56)
            .fixedSize(horizontal: false, vertical: true)
            .contentShape(Rectangle())
        }
        .buttonStyle(CellButtonStyle())
        .disabled(!canRetry || justTapped)
        // With no connection a retry fails in milliseconds, too fast to see.
        .task(id: justTapped) {
            guard justTapped, (try? await Task.sleep(for: .seconds(1))) != nil else { return }
            justTapped = false
        }
        .accessibilityLabel("\(title), \(action)")
        .accessibilityIdentifier("retryPending")
        .padding(.bottom, 1)
        .border(.edge)
        .padding(.bottom, -1)
        .clipped()
    }
}

private struct CellButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.6 : 1)
    }
}

private struct SendingLine: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { moment in
            GeometryReader { bar in
                let progress = moment.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 0.9) / 0.9
                let width = reduceMotion ? bar.size.width : bar.size.width / 3
                Color.ground
                    .frame(width: width)
                    .offset(x: reduceMotion ? 0 : progress * (bar.size.width + width) - width)
            }
        }
        .frame(height: 3)
    }
}

private struct RevealFromTrailing: ViewModifier {
    let share: Double

    func body(content: Content) -> some View {
        content.mask(alignment: .trailing) { Rectangle().scaleEffect(x: share, anchor: .trailing) }
    }
}

private extension AnyTransition {
    static var opensFromTypeCell: AnyTransition {
        .modifier(active: RevealFromTrailing(share: 0.5), identity: RevealFromTrailing(share: 1))
    }
}
