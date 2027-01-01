import Foundation
import SwiftUI

@MainActor
final class FieldStore: ObservableObject {
    private enum Work { case login, projects, sending, signOut, reviewing }

    @Published var updateMode = false
    @Published var reviewing: Capture?
    @Published var draft = ""
    @Published private(set) var talk = TalkSession()
    @Published private(set) var session: PersonSession?
    @Published private(set) var notice: String?
    @Published private(set) var browserURL: URL?
    @Published private(set) var needsSignIn = false
    @Published private var outbox = Outbox()
    @Published private var work: Work?
    @Published private var firstSends: Set<Capture.ID> = []
    private var login: BrowserLogin?
    private var ready = false
    private let speech = makeSpeechSource()
    private var askedForSpeech = false
    private var speechProblem: SpeechProblem?
    private var spokenFor: Destination?
    private var listening: Task<Void, Never>?
    private var settling: Task<Void, Never>?
    private var expiry: Task<Void, Never>?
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

    var destination: Destination? {
        if updateMode { return .onlyMe }
        guard let account else { return nil }
        return outbox.destination(for: account)
    }

    var pendingCount: Int { captures.filter(\.isPending).count }
    var retryCount: Int { notesToRetry(captures, firstSends: firstSends) }
    var isSending: Bool { work == .sending || (!firstSends.isEmpty && !needsSignIn) }
    var isSigningIn: Bool { work == .login }
    var isLoadingProjects: Bool { work == .projects }
    var canSignIn: Bool { ready && work == nil }
    var canSignOut: Bool { work == nil }
    var canRetry: Bool { !needsSignIn && work == nil && pendingCount > 0 }
    var canRefreshProjects: Bool { ready && session != nil && !needsSignIn && work == nil }
    var canTalk: Bool { ready && account != nil && destination != nil && work != .login }
    var canSave: Bool { canTalk && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    func status(of capture: Capture) -> CaptureStatus {
        if !capture.isPending { return .sent }
        return isSending ? .sending : .saved
    }

    func choose(_ destination: Destination) {
        updateMode = false
        guard let account else { return }
        var updated = outbox
        updated.remember(destination, for: account)
        do { try save(updated) }
        catch { notice = "Couldn’t save your choice to this iPhone. Try again." }
    }

    func prepareSpeech() async {
        guard !askedForSpeech else { return }
        askedForSpeech = true
        speechProblem = await speech.prepare()
    }

    func recheckSpeechProblem() async {
        guard speechProblem != nil else { return }
        speechProblem = await speech.prepare()
    }

    func talk(_ event: TalkEvent) {
        if case .pressed = event, !canTalk { return }
        var next = talk
        let effects = next.handle(event)
        if next != talk {
            talk = next
            if case .hint(.unavailable(let problem)) = talk.phase { notice = problem.advice }
            scheduleExpiry()
        }
        for effect in effects {
            switch effect {
            case .startListening:
                spokenFor = destination
                if let speechProblem { talk(.failed(speechProblem)) } else { listening = Task { await listen() } }
            case .finishListening:
                speech.finish()
                settling = schedule(.failed(.interrupted), after: .seconds(1))
            case .stopListening:
                listening?.cancel()
                settling?.cancel()
                speech.stop()
            case .draft(let text):
                draft = text
                notice = "Speech was interrupted. Review the words before sending."
            case .send(let text):
                if !maySend(spokenFor: spokenFor, to: destination) {
                    draft = text
                    notice = "Choose where this note goes, then send."
                } else if let id = keep(text) {
                    talk(.saved(captureID: id))
                } else {
                    draft = text
                }
            }
        }
    }

    private func scheduleExpiry() {
        expiry?.cancel()
        switch talk.phase {
        case .idle, .holding, .finishing: break
        case .hint: expiry = schedule(.expired, after: .seconds(2.5))
        case .sent: expiry = schedule(.expired, after: .seconds(1.5))
        }
    }

    private func schedule(_ event: TalkEvent, after delay: Duration) -> Task<Void, Never> {
        Task {
            try? await Task.sleep(for: delay)
            talkUnlessCancelled(event)
        }
    }

    private func listen() async {
        do {
            let results = try await speech.start()
            talkUnlessCancelled(.listening)
            var transcript = Transcript()
            for await result in results {
                if let text = result.text {
                    talkUnlessCancelled(.heard(transcript.take(text, endsUtterance: result.endsUtterance)))
                }
                switch result.status {
                case .partial: continue
                case .final: talkUnlessCancelled(.final)
                case .interrupted: talkUnlessCancelled(.failed(.interrupted))
                }
                return
            }
            talkUnlessCancelled(.failed(.interrupted))
        } catch {
            talkUnlessCancelled(.failed(error as? SpeechProblem ?? .failed))
        }
    }

    private func talkUnlessCancelled(_ event: TalkEvent) {
        if !Task.isCancelled { talk(event) }
    }

    func save() -> Bool {
        guard canSave, keep(draft) != nil else { return false }
        draft = ""
        return true
    }

    private func keep(_ text: String) -> Capture.ID? {
        guard canTalk, let account, let destination else { return nil }
        do {
            var capture = try Capture(text: text, account: account, destination: destination)
            capture.requestsReview = updateMode
            var updated = outbox
            updated.captures.insert(capture, at: 0)
            try save(updated)
            notice = needsSignIn ? "Saved on this iPhone. Sign in again to deliver." : nil
            if !needsSignIn {
                firstSends.insert(capture.id)
                Task { await deliverSavedCaptures() }
            }
            return capture.id
        } catch FieldError.invalidText {
            notice = "Remove unsupported control characters from the note."
        } catch FieldError.noteTooLarge {
            notice = "This note is too long. Shorten it and try again."
        } catch {
            notice = "Couldn’t save to this iPhone. Your text is still here."
        }
        return nil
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
                        firstSends = []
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
        talk(.cancelled)
        self.session = nil
        updateMode = false
        reviewing = nil
        needsSignIn = false
        draft = ""
        notice = nil
        firstSends = []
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
        } catch FieldError.unauthorized {
            notice = "Sign in again to refresh your projects."
        } catch {
            if showError { notice = "Couldn’t refresh projects. Check your connection and try again." }
        }
        work = nil
        if !firstSends.isEmpty { await deliverSavedCaptures() }
    }

    func deliverSavedCaptures() async {
        guard canRetry, let account else { return }
        work = .sending
        notice = nil
        defer {
            work = nil
            firstSends = []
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
                guard capture.recordFailure(.destinationUnavailable) else { continue }
            } catch FieldError.unconfirmed, is DecodingError {
                guard capture.recordFailure(.unconfirmed) else { continue }
            } catch FieldError.storageUnavailable {
                notice = "Couldn’t store the delivery confirmation. The capture is still pending."
                break
            } catch {
                notice = "Couldn’t reach Echo Brain. Check your connection."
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
            if capture.requestsReview == true, !capture.isPending, reviewing == nil { reviewing = capture }
            if stopAfterSave { break }
        }
    }

    func review(_ capture: Capture, action: ReviewAction, requestID: String) async throws -> DocumentPreview {
        guard capture.account == account, capture.destination == .onlyMe,
              case .confirmed(let receipt) = capture.delivery else { throw FieldError.forbidden }
        var exchange = ReviewExchange(op: "submit", request_id: requestID,
                                      context_id: receipt.context_id, command: action)
        for _ in 0..<150 {
            try Task.checkCancellation()
            guard capture.account == account, !needsSignIn else { throw FieldError.unauthorized }
            if work == nil {
                let reply = try await reviewExchange(exchange)
                guard capture.account == account else { throw FieldError.unauthorized }
                if reply.status == "done", let view = reply.view {
                    try view.validate()
                    return view
                }
                guard reply.status == "waiting", reply.view == nil else { throw FieldError.unconfirmed }
                exchange = ReviewExchange(op: "check", request_id: requestID)
            }
            try await Task.sleep(for: .seconds(2))
        }
        throw FieldError.unconfirmed
    }

    private func reviewExchange(_ exchange: ReviewExchange) async throws -> ReviewResponse {
        work = .reviewing
        defer { work = nil }
        return try await withSession { try await authority.exchange(exchange, using: $0) }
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
