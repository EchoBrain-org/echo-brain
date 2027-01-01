import SwiftUI

struct FieldView: View {
    @ObservedObject var store: FieldStore
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var typing: Bool
    @State private var showDestinations = false

    var body: some View {
        Group {
            if let session = store.session { home(session) } else { signIn }
        }
        .foregroundStyle(.ink)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.ground.ignoresSafeArea())
        .background(BrowserPresenter(url: store.browserURL, dismiss: store.cancelSignIn))
        .sheet(isPresented: $showDestinations) { destinations }
        .sheet(item: $store.reviewing) { capture in
            DocumentReviewSheet(store: store, capture: capture)
        }
        .tint(.ink)
        .preferredColorScheme(.dark)
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { store.cancelSignIn() }
            if phase == .active { Task { await store.recheckSpeechProblem() } } else { store.talk(.cancelled) }
        }
        .task { await store.refreshProjects() }
    }

    private var signIn: some View {
        VStack(alignment: .leading, spacing: 0) {
            Spacer()
            Text("Staging").smallCaps()
            Text("Echo Field")
                .font(.largeTitle.weight(.semibold))
                .padding(.top, 4)
                .accessibilityAddTraits(.isHeader)
            Text("Capture a note in Echo staging.")
                .foregroundStyle(.soft)
                .padding(.top, 16)
            Text("Use the Google account already enrolled in Echo Brain.")
                .font(.footnote)
                .foregroundStyle(.muted)
                .padding(.top, 4)
            notice.padding(.top, 16)
            Button { Task { await store.signIn() } } label: {
                Text(store.isSigningIn ? "Opening Google…" : "Sign in with Google")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 52)
                    .border(.edge)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!store.canSignIn)
            .accessibilityIdentifier("signIn")
            .padding(.top, 28)
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 24)
    }

    private func home(_ session: PersonSession) -> some View {
        VStack(spacing: 0) {
            header(session)
            Picker("Capture type", selection: $store.updateMode) {
                Text("Note").tag(false)
                Text("Update").tag(true)
            }
            .pickerStyle(.segmented)
            .disabled(isTalking || !store.draft.isEmpty)
            .padding(.horizontal, 20)
            .padding(.bottom, 10)
            .accessibilityIdentifier("captureMode")
            Hairline()
            switch store.talk.phase {
            case .holding(let hold) where hold.state != .starting: HoldPanel(hold: hold, isRecording: hold.live)
            case .finishing(let hold) where hold.heardWords: HoldPanel(hold: hold, isRecording: false)
            default: list
            }
            notice
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20)
                .padding(.top, 12)
            VStack(spacing: 0) {
                if showsStrip {
                    RetryStrip(count: store.retryCount, isSending: store.isSending, canRetry: store.canRetry) {
                        Task { await store.deliverSavedCaptures() }
                    }
                }
                CaptureBar(store: store, typing: $typing)
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            .padding(.bottom, 6)
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: showsStrip)
        .task { await store.prepareSpeech() }
        .sensoryFeedback(.impact, trigger: isLive) { _, isLive in isLive }
        .sensoryFeedback(trigger: store.talk.phase) { _, now in
            switch now {
            case .hint(.keepHolding), .hint(.cancelled): .warning
            default: nil
            }
        }
        .sensoryFeedback(trigger: Delivery(sent: store.captures.count - store.pendingCount, isSending: store.isSending)) { before, now in
            if now.sent > before.sent { return .success }
            return before.isSending && !now.isSending && store.pendingCount > 0 && !isTalking ? .warning : nil
        }
    }

    @ViewBuilder private var notice: some View {
        if let notice = store.notice {
            Text(notice)
                .font(.footnote)
                .foregroundStyle(.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("fieldNotice")
        }
    }

    private func header(_ session: PersonSession) -> some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Button {
                    typing = false
                    showDestinations = true
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(store.updateMode ? "Document update" : "Notes go to").smallCaps()
                        HStack(spacing: 8) {
                            Text(store.destination?.name ?? "Choose project")
                                .font(.title3.weight(.semibold))
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                            Image(systemName: "chevron.down").font(.caption).foregroundStyle(.muted)
                        }
                    }
                    .frame(minHeight: 48)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("destination")
                if let destination = store.destination {
                    Text(visibility(of: destination))
                        .font(.footnote)
                        .foregroundStyle(.muted)
                        .accessibilityIdentifier("destinationVisibility")
                }
            }
            Spacer(minLength: 0)
            Menu {
                Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                    Task { await store.signOut() }
                }
                .disabled(!store.canSignOut)
                .accessibilityIdentifier("signOut")
            } label: {
                Text(initials(of: session.display_name))
                    .font(.caption.weight(.semibold))
                    .minimumScaleFactor(0.5)
                    .frame(width: 36, height: 36)
                    .border(.edge)
                    .frame(width: 48, height: 48)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(session.display_name)
            .accessibilityIdentifier("account")
        }
        .padding(.leading, 20)
        .padding(.trailing, 14)
        .padding(.vertical, 8)
        .allowsHitTesting(!isTalking)
    }

    private var isTalking: Bool { store.talk.phase.isTalking }

    private var showsStrip: Bool {
        showsRetryStrip(notes: store.retryCount, during: store.talk.phase, isTyping: typing, needsSignIn: store.needsSignIn)
    }

    private var isLive: Bool {
        if case .holding(let hold) = store.talk.phase { return hold.live }
        return false
    }

    private var list: some View {
        let captures = capturesToShow(store.captures, on: Date(), in: .current)
        return ScrollView {
            VStack(spacing: 0) {
                listHeader
                    .visualEffect { header, place in header.offset(y: max(0, -place.frame(in: .scrollView).minY)) }
                    .zIndex(1)
                if captures.isEmpty {
                    Text("Hold to talk to capture a note.")
                        .foregroundStyle(.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 14)
                        .overlay(alignment: .top) { Hairline() }
                }
                ForEach(Array(captures.enumerated()), id: \.element.id) { index, capture in
                    row(capture, number: index + 1)
                        .overlay(alignment: .top) { Hairline() }
                }
            }
            .padding(.horizontal, 20)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .contentShape(Rectangle())
        .onTapGesture { typing = false }
    }

    private var listHeader: some View {
        HStack {
            Text("Today").smallCaps().accessibilityAddTraits(.isHeader)
            Spacer()
            if store.needsSignIn {
                Button("Sign in again") { Task { await store.signIn() } }
                    .font(.subheadline.weight(.semibold))
                    .disabled(!store.canSignIn)
                    .accessibilityIdentifier("signIn")
            }
        }
        .frame(minHeight: 44)
        .background(.ground)
    }

    private func row(_ capture: Capture, number: Int) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 14) {
            Text(String(format: "%02d", number)).font(.footnote).monospacedDigit().foregroundStyle(.muted)
            VStack(alignment: .leading, spacing: 4) {
                Text(capture.text).lineLimit(3).foregroundStyle(.soft)
                HStack(spacing: 0) {
                    Text("\(time(of: capture)) · \(capture.destination.name)").lineLimit(1)
                    Text(" · ")
                    statusLabel(store.status(of: capture))
                        .layoutPriority(1)
                }
                .font(.footnote)
                .foregroundStyle(.muted)
                if case .queued(let reason?) = capture.delivery {
                    Text(reason == .destinationUnavailable
                         ? "Destination unavailable. Check access and retry."
                         : "Delivery unconfirmed. Retry to check.")
                        .font(.footnote)
                        .accessibilityIdentifier("captureReason")
                } else if case .confirmed = capture.delivery, case .onlyMe = capture.destination {
                    Button(capture.requestsReview == true ? "Check document update" : "Update document") {
                        typing = false
                        store.reviewing = capture
                    }
                    .buttonStyle(.borderless)
                    .font(.subheadline.weight(.medium))
                    .accessibilityIdentifier("captureNextStep")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 14)
    }

    private func statusLabel(_ status: CaptureStatus) -> some View {
        let sent = status == .sent
        return HStack(spacing: 4) {
            if sent {
                Image(systemName: "checkmark")
                    .fontWeight(.semibold)
                    .fixedSize()
                    .transition(.scale(scale: 0.75).combined(with: .opacity))
                    .accessibilityHidden(true)
            }
            Text(status.rawValue)
                .accessibilityIdentifier("captureStatus")
        }
        .foregroundStyle(sent ? Color.delivered : .muted)
        .animation(reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.65), value: sent)
    }

    private var destinations: some View {
        NavigationStack {
            List {
                Button { choose(.onlyMe) } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Label("Only me", systemImage: "lock")
                        Text("Visible to your account in Echo Brain.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .accessibilityIdentifier("destinationOnlyMe")

                Section {
                    if store.isLoadingProjects { ProgressView("Loading projects…") }
                    if !store.isLoadingProjects && store.projects.isEmpty {
                        Text("No projects available.")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(store.projects) { project in
                        Button { choose(.project(project)) } label: {
                            Label(project.name, systemImage: "folder")
                        }
                        .accessibilityIdentifier("destinationProject-\(project.id)")
                    }
                } header: {
                    Text("Projects")
                } footer: {
                    Text("Project captures are visible to current project members in Echo Brain.")
                }
                Button("Refresh projects", systemImage: "arrow.clockwise") {
                    Task { await store.refreshProjects(showError: true) }
                }
                .disabled(!store.canRefreshProjects)
                .accessibilityIdentifier("refreshProjects")
                if let notice = store.notice {
                    Text(notice).font(.footnote).foregroundStyle(.secondary)
                }
            }
            .navigationTitle("Destination")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { showDestinations = false }
                }
            }
        }
        .presentationDragIndicator(.visible)
    }

    private func visibility(of destination: Destination) -> String {
        switch destination {
        case .onlyMe: "Only you can see these notes."
        case .project: "Project members can see these notes."
        }
    }

    private func time(of capture: Capture) -> String {
        let time = Date.FormatStyle.dateTime.hour().minute()
        return capture.capturedAt.formatted(Calendar.current.isDateInToday(capture.capturedAt)
                                            ? time : time.month(.abbreviated).day())
    }

    private func initials(of name: String) -> String {
        let words = name.split(whereSeparator: \.isWhitespace)
        return [words.first, words.dropFirst().last].compactMap { $0?.first.map(String.init) }.joined().uppercased()
    }

    private func choose(_ destination: Destination) {
        store.choose(destination)
        showDestinations = false
    }
}

private struct Delivery: Equatable {
    let sent: Int
    let isSending: Bool
}

private struct HoldPanel: View {
    let hold: Hold
    let isRecording: Bool
    @State private var appeared = Date()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Spacer(minLength: 0)
            if isRecording { recordingRow }
            if !hold.heard.isEmpty {
                ViewThatFits(in: .vertical) {
                    transcript
                    ScrollView { transcript }.defaultScrollAnchor(.bottom)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .padding(.horizontal, 20)
        .padding(.top, 20)
    }

    private var recordingRow: some View {
        TimelineView(.periodic(from: appeared, by: 0.5)) { moment in
            let halves = Int((moment.date.timeIntervalSince(appeared) * 2).rounded())
            HStack(spacing: 8) {
                Color.recording
                    .frame(width: 8, height: 8)
                    .scaleEffect(reduceMotion || halves.isMultiple(of: 2) ? 1 : 1.5)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: halves)
                    .accessibilityHidden(true)
                Text(Duration.seconds(halves / 2).formatted(.time(pattern: .minuteSecond)))
                    .font(.subheadline)
                    .monospacedDigit()
                    .foregroundStyle(.soft)
                Spacer()
                Text("Slide away to cancel").font(.footnote).foregroundStyle(.muted)
            }
        }
    }

    private var transcript: some View {
        let settledEnd = hold.heard.lastIndex(of: " ") ?? hold.heard.startIndex
        var newest = AttributedString(hold.heard[settledEnd...])
        newest.foregroundColor = .ink.opacity(0.45)
        return Text(AttributedString(hold.heard[..<settledEnd]) + newest)
            .font(.title2.weight(.medium))
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("talkTranscript")
    }
}
