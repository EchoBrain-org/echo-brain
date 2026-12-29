import SwiftUI

struct FieldView: View {
    @ObservedObject var store: FieldStore
    @Environment(\.scenePhase) private var scenePhase
    @FocusState private var typing: Bool
    @State private var showDestinations = false
    @ScaledMetric(relativeTo: .body) private var editorHeight = 135.0

    private let accent = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor(red: 0.48, green: 0.81, blue: 0.73, alpha: 1)
            : UIColor(red: 0.06, green: 0.39, blue: 0.33, alpha: 1)
    })

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 25) {
                heading
                if store.session == nil { signIn }
                else {
                    composer
                    activity
                }
                if let notice = store.notice {
                    Label(notice, systemImage: "info.circle")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("fieldNotice")
                }
            }
            .padding(24)
            .frame(maxWidth: 550)
            .frame(maxWidth: .infinity)
            .padding(.bottom, 18)
        }
        .background(Color(uiColor: .systemGroupedBackground).ignoresSafeArea())
        .background(BrowserPresenter(url: store.browserURL, dismiss: store.cancelSignIn))
        .scrollDismissesKeyboard(.interactively)
        .tint(accent)
        .sheet(isPresented: $showDestinations) { destinations }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { store.cancelSignIn() }
        }
        .task { await store.refreshProjects() }
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: 10) {
            Image(systemName: "text.bubble.fill")
                .symbolRenderingMode(.hierarchical)
                .font(.title2)
                .foregroundStyle(accent)
                .accessibilityHidden(true)
            Text("Echo Field · Staging")
                .font(.system(.largeTitle, design: .serif, weight: .semibold))
                .accessibilityAddTraits(.isHeader)
            if let session = store.session {
                Menu {
                    Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
                        Task { await store.signOut() }
                    }
                    .disabled(!store.canSignOut)
                    .accessibilityIdentifier("signOut")
                } label: {
                    Label(session.display_name, systemImage: "person.crop.circle")
                        .font(.subheadline.weight(.medium))
                }
                .accessibilityIdentifier("account")
            }
        }
    }

    private var signIn: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Capture a note in Echo staging.")
                .font(.title3)
            Text("Use the Google account already enrolled in Echo Brain.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            primaryButton(store.isSigningIn ? "Opening Google…" : "Sign in with Google",
                          icon: "person.crop.circle.badge.checkmark") {
                Task { await store.signIn() }
            }
            .disabled(!store.canSignIn)
            .accessibilityIdentifier("signIn")
        }
        .padding(18)
        .background(.background, in: .rect(cornerRadius: 20))
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 8) {
                Text("New capture")
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                ZStack(alignment: .topLeading) {
                    if store.draft.isEmpty {
                        Text("Type or dictate a note…")
                            .foregroundStyle(.secondary)
                            .padding(.top, 8)
                            .padding(.leading, 5)
                            .allowsHitTesting(false)
                            .accessibilityHidden(true)
                    }
                    TextEditor(text: $store.draft)
                        .scrollContentBackground(.hidden)
                        .frame(height: editorHeight)
                        .focused($typing)
                        .accessibilityLabel("Capture text")
                        .accessibilityIdentifier("captureText")
                }
            }
            .padding(17)
            .background(.background, in: .rect(cornerRadius: 20))

            Button {
                typing = false
                showDestinations = true
            } label: {
                HStack {
                    Label(store.destination?.name ?? "Choose destination", systemImage: "arrow.up.right.square")
                    Spacer(minLength: 12)
                    Image(systemName: "chevron.up.chevron.down").font(.caption)
                }
                .frame(minHeight: 48)
                .padding(.horizontal, 15)
                .background(.background, in: .rect(cornerRadius: 13))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("destination")

            if let destination = store.destination {
                Text(visibility(of: destination))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("destinationVisibility")
            }
            primaryButton("Save capture", icon: "arrow.up.circle.fill") {
                if store.save() { typing = false }
            }
            .disabled(!store.canSave)
            .accessibilityIdentifier("saveCapture")
        }
    }

    private var activity: some View {
        let captures = store.captures
        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text("Captures").font(.title3.bold()).accessibilityAddTraits(.isHeader)
                Spacer()
                if store.needsSignIn {
                    Button("Sign in again") { Task { await store.signIn() } }
                        .disabled(!store.canSignIn)
                        .accessibilityIdentifier("signIn")
                } else if store.pendingCount > 0 {
                    Button(store.isSending ? "Delivering…" : "Retry pending") {
                        Task { await store.deliverSavedCaptures() }
                    }
                    .disabled(!store.canRetry)
                    .accessibilityIdentifier("retryPending")
                }
            }

            if captures.isEmpty {
                Text("Captures you save will appear here.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            ForEach(captures) { capture in
                VStack(alignment: .leading, spacing: 7) {
                    Text(capture.text)
                        .lineLimit(3)
                        .foregroundStyle(.primary)
                    Text(capture.destination.name)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    HStack(alignment: .firstTextBaseline) {
                        Label(capture.isPending ? "Pending" : "Delivered",
                              systemImage: capture.isPending ? "clock" : "checkmark.circle.fill")
                            .foregroundStyle(capture.isPending ? Color.secondary : accent)
                            .accessibilityIdentifier("captureStatus")
                        Spacer()
                        Text(capture.capturedAt, format: .dateTime.month(.abbreviated).day().hour().minute())
                            .foregroundStyle(.secondary)
                    }
                    .font(.footnote)
                    if case .queued(let reason?) = capture.delivery {
                        Text(reason == .destinationUnavailable
                             ? "Destination unavailable. Check access and retry."
                             : "Delivery unconfirmed. Retry to check.")
                            .font(.footnote)
                            .accessibilityIdentifier("captureReason")
                    } else if capture.id == captures.first?.id,
                              case .confirmed = capture.delivery,
                              case .onlyMe = capture.destination {
                        Text("On ECHO desktop, open this note under Only me and choose Update document for a private edit.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("captureNextStep")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
                .background(.background, in: .rect(cornerRadius: 16))
            }
        }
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
        case .onlyMe: "Visible only to your account in Echo Brain. Use this destination for private document updates."
        case .project: "Visible to current project members in Echo Brain. Choose Only me to start a private document update."
        }
    }

    private func choose(_ destination: Destination) {
        store.destination = destination
        showDestinations = false
    }

    private func primaryButton(_ text: String, icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(text, systemImage: icon)
                .font(.headline)
                .frame(maxWidth: .infinity, minHeight: 36)
        }
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(.roundedRectangle(radius: 13))
        .controlSize(.large)
    }
}
