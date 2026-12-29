import Foundation
import SwiftUI

@MainActor
final class FieldStore: ObservableObject {
    private enum Work { case login, projects, sending, signOut }

    @Published var draft = ""
    @Published var destination: Destination?
    @Published private(set) var session: PersonSession?
    @Published private(set) var notice: String?
    @Published private(set) var browserURL: URL?
    @Published private(set) var needsSignIn = false
    @Published private var outbox = Outbox()
    @Published private var work: Work?
    private var login: BrowserLogin?
    private var ready = false
    private var sendWhenReady = false
    private let location: URL
    private let authority: Authority
    private let keychain: SessionKeychain

    init() {
        let authority = Authority()
        self.authority = authority
        keychain = SessionKeychain(authority: authority)
        let directory = authority.origin.port.map { "EchoField-test-\($0)" } ?? "EchoField"
        location = URL.applicationSupportDirectory.appending(path: directory).appending(path: "outbox.json")
        do {
            outbox = try Outbox.read(from: location)
            session = try keychain.read()
            if let session {
                needsSignIn = (Authority.timestamp(session.refresh_expires_at) ?? .distantPast) <= Date()
            }
            ready = true
        } catch {
            notice = "Couldn’t open Echo Field’s storage. Reopen the app and try again."
        }
    }

    private var account: CaptureAccount? { session?.account(at: authority) }

    var captures: [Capture] {
        guard let account else { return [] }
        return outbox.captures(for: account)
    }

    var projects: [ProjectChoice] {
        guard let account else { return [] }
        return outbox.projects(for: account)
    }

    var pendingCount: Int { captures.filter(\.isPending).count }
    var isSending: Bool { work == .sending }
    var isSigningIn: Bool { work == .login }
    var isLoadingProjects: Bool { work == .projects }
    var canSignIn: Bool { ready && work == nil }
    var canSignOut: Bool { work == nil }
    var canRetry: Bool { !needsSignIn && work == nil && pendingCount > 0 }
    var canRefreshProjects: Bool { ready && session != nil && !needsSignIn && work == nil }
    var canSave: Bool {
        ready && account != nil && destination != nil && work != .login
            && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func save() -> Bool {
        guard canSave, let account, let destination else { return false }
        do {
            let capture = try Capture(text: draft, account: account, destination: destination)
            var updated = outbox
            updated.captures.insert(capture, at: 0)
            try save(updated)
            draft = ""
            self.destination = nil
            notice = needsSignIn ? "Saved on this iPhone. Sign in again to deliver." : nil
            if !needsSignIn {
                sendWhenReady = true
                Task { await deliverSavedCaptures() }
            }
            return true
        } catch FieldError.invalidText {
            notice = "Remove unsupported control characters from the note."
        } catch FieldError.noteTooLarge {
            notice = "This note is too long. Shorten it and try again."
        } catch {
            notice = "Couldn’t save to this iPhone. Your text is still here."
        }
        return false
    }

    func signIn() async {
        guard canSignIn else { return }
        work = .login
        notice = nil
        defer {
            login?.close()
            browserURL = nil
            login = nil
            work = nil
        }
        let receiver: BrowserLogin
        do { receiver = try BrowserLogin() }
        catch {
            notice = "Couldn’t start Google sign-in. Try again."
            return
        }
        login = receiver
        do {
            for try await event in receiver.events {
                switch event {
                case .ready(let handoff, let token):
                    let reply = try await authority.begin(handoff: handoff, token: token)
                    guard login === receiver else { return }
                    receiver.expire(in: Authority.timestamp(reply.expires_at)?.timeIntervalSinceNow ?? 0)
                    browserURL = reply.authorization_url
                case .signedIn(let newSession):
                    guard login === receiver, UIApplication.shared.applicationState != .background else { return }
                    try keychain.write(newSession)
                    if account != newSession.account(at: authority) {
                        draft = ""
                        destination = nil
                        sendWhenReady = false
                    }
                    session = newSession
                    needsSignIn = false
                    Task { await refreshProjects() }
                    return
                }
            }
        } catch FieldError.identityNotBound {
            notice = "This Google account hasn’t been enrolled in Echo Brain."
        } catch FieldError.signInExpired {
            notice = "Sign-in expired. Try again."
        } catch {
            if login != nil { notice = "Couldn’t complete Google sign-in. Try again." }
        }
    }

    func cancelSignIn() {
        login?.close()
        login = nil
        browserURL = nil
    }

    func signOut() async {
        guard let session, work == nil else { return }
        do { try keychain.remove() }
        catch {
            notice = "Couldn’t sign out on this iPhone. Try again."
            return
        }
        work = .signOut
        self.session = nil
        needsSignIn = false
        destination = nil
        draft = ""
        notice = nil
        sendWhenReady = false
        try? await authority.revoke(session)
        work = nil
    }

    func refreshProjects(showError: Bool = false) async {
        guard canRefreshProjects, let account else { return }
        work = .projects
        if showError { notice = nil }
        do {
            let choices = try await withSession { try await authority.projects(using: $0) }
            var updated = outbox
            updated.replaceProjects(choices, for: account)
            try save(updated)
            if case .project(let choice) = destination {
                destination = choices.first { $0.id == choice.id }.map(Destination.project)
            }
        } catch FieldError.unauthorized {
            notice = "Sign in again to refresh your projects."
        } catch {
            if showError { notice = "Couldn’t refresh projects. Check your connection and try again." }
        }
        work = nil
        if sendWhenReady { await deliverSavedCaptures() }
    }

    func deliverSavedCaptures() async {
        guard canRetry, let account else { return }
        work = .sending
        notice = nil
        defer {
            work = nil
            sendWhenReady = false
        }
        var attempted: Set<String> = []
        while var capture = outbox.captures(for: account, pendingOnly: true).last(where: { !attempted.contains($0.id) }) {
            attempted.insert(capture.id)
            var stopAfterSave = false
            do {
                let receipt = try await withSession { try await authority.submit(capture, using: $0) }
                try capture.confirm(receipt)
            } catch FieldError.unauthorized {
                notice = "Your captures are still pending. Sign in again to deliver."
                break
            } catch FieldError.forbidden {
                notice = "A capture is still pending because its destination is unavailable to this account."
                guard capture.recordFailure(.destinationUnavailable) else { continue }
            } catch FieldError.unconfirmed, is DecodingError {
                notice = "Echo Brain didn’t confirm a capture. It’s still pending."
                guard capture.recordFailure(.unconfirmed) else { continue }
            } catch FieldError.storageUnavailable {
                notice = "Couldn’t store the delivery confirmation. The capture is still pending."
                break
            } catch {
                notice = "A capture is still pending. Check your connection and retry."
                guard capture.recordFailure(.unconfirmed) else { break }
                stopAfterSave = true
            }
            guard let index = outbox.captures.firstIndex(where: { $0.id == capture.id }) else { break }
            var updated = outbox
            updated.captures[index] = capture
            do { try save(updated) }
            catch {
                notice = "Couldn’t store the delivery status. The capture is still pending."
                break
            }
            if stopAfterSave { break }
        }
    }

    private func save(_ updated: Outbox) throws {
        do { try updated.write(to: location) }
        catch { throw FieldError.storageUnavailable }
        outbox = updated
    }

    private func withSession<T>(_ use: (PersonSession) async throws -> T) async throws -> T {
        guard let session else { throw FieldError.unauthorized }
        if (Authority.timestamp(session.access_expires_at) ?? .distantPast) > Date() {
            do { return try await use(session) }
            catch FieldError.unauthorized { }
        }
        let replacement = try await refresh(session)
        do { return try await use(replacement) }
        catch FieldError.unauthorized {
            needsSignIn = true
            throw FieldError.unauthorized
        }
    }

    private func refresh(_ session: PersonSession) async throws -> PersonSession {
        do {
            guard let expiry = Authority.timestamp(session.refresh_expires_at), expiry > Date() else {
                throw FieldError.unauthorized
            }
            let replacement = try await authority.refresh(session)
            self.session = replacement
            try keychain.write(replacement)
            return replacement
        } catch FieldError.unauthorized, FieldError.forbidden {
            needsSignIn = true
            throw FieldError.unauthorized
        }
    }
}
