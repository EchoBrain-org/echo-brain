import Foundation
import Network
import SafariServices
import Security
import SwiftUI

@MainActor
final class BrowserLogin {
    enum Event {
        case ready(URL, token: String)
        case signedIn(PersonSession)
    }

    let events: AsyncThrowingStream<Event, Error>
    private let updates: AsyncThrowingStream<Event, Error>.Continuation
    private let listener: NWListener
    private let path: String
    private let token: String
    private var connections: [ObjectIdentifier: NWConnection] = [:]
    private var expiry: Task<Void, Never>?
    private var closing = false

    init() throws {
        path = "/\(try Self.randomSecret())"
        token = try Self.randomSecret()
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        parameters.requiredInterfaceType = .loopback
        listener = try NWListener(using: parameters)
        (events, updates) = AsyncThrowingStream.makeStream()
        listener.stateUpdateHandler = { [weak self] state in
            MainActor.assumeIsolated { self?.listenerChanged(state) }
        }
        listener.newConnectionHandler = { [weak self] connection in
            MainActor.assumeIsolated { self?.accept(connection) }
        }
        listener.start(queue: .main)
        expire(in: 600)
    }

    func close(_ failure: Error? = nil) {
        closing = true
        expiry?.cancel()
        listener.cancel()
        for connection in connections.values { connection.cancel() }
        connections.removeAll()
        updates.finish(throwing: failure)
    }

    func expire(in seconds: TimeInterval) {
        expiry?.cancel()
        expiry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(max(0, min(600, seconds)))) }
            catch { return }
            self?.close(FieldError.signInExpired)
        }
    }

    private func listenerChanged(_ state: NWListener.State) {
        switch state {
        case .ready:
            guard let port = listener.port,
                  let url = URL(string: "http://127.0.0.1:\(port.rawValue)\(path)") else {
                close(FieldError.unavailable)
                return
            }
            updates.yield(.ready(url, token: token))
        case .failed(let error): close(error)
        default: break
        }
    }

    private func accept(_ connection: NWConnection) {
        guard !closing, connections.count < 4,
              case .hostPort(let host, _) = connection.endpoint, host == NWEndpoint.Host("127.0.0.1") else {
            connection.cancel()
            return
        }
        let id = ObjectIdentifier(connection)
        connections[id] = connection
        connection.start(queue: .main)
        receive(connection, buffer: Data())
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self, weak connection] in
            guard let connection, self?.connections.removeValue(forKey: id) != nil else { return }
            connection.cancel()
        }
    }

    private func receive(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] chunk, _, ended, error in
            MainActor.assumeIsolated {
                guard let self, !self.closing else { connection.cancel(); return }
                let data = buffer + (chunk ?? Data())
                do {
                    if let form = try self.readForm(data) {
                        let status: Int
                        let result: Result<PersonSession, Error>
                        switch form {
                        case .success(let session): status = 200; result = .success(session)
                        case .failure(let error): status = 400; result = .failure(error)
                        }
                        self.closing = true
                        self.listener.cancel()
                        self.reply(connection, status: status, result: result)
                    } else if ended || error != nil {
                        self.connections.removeValue(forKey: ObjectIdentifier(connection))
                        connection.cancel()
                    } else {
                        self.receive(connection, buffer: data)
                    }
                } catch {
                    self.reply(connection, status: 400)
                }
            }
        }
    }

    private func readForm(_ bytes: Data) throws -> Result<PersonSession, Error>? {
        let boundary = Data("\r\n\r\n".utf8)
        guard bytes.count <= 72 * 1024 else { throw FieldError.invalidReply }
        guard let split = bytes.range(of: boundary) else {
            guard bytes.count <= 8192 else { throw FieldError.invalidReply }
            return nil
        }
        guard split.lowerBound <= 8192,
              let header = String(data: bytes[..<split.lowerBound], encoding: .ascii) else { throw FieldError.invalidReply }
        let lines = header.components(separatedBy: "\r\n")
        guard lines.first == "POST \(path) HTTP/1.1" else { throw FieldError.invalidReply }
        var fields: [String: String] = [:]
        for line in lines.dropFirst() {
            let parts = line.split(separator: ":", maxSplits: 1)
            guard parts.count == 2, fields[parts[0].lowercased()] == nil else { throw FieldError.invalidReply }
            fields[parts[0].lowercased()] = parts[1].trimmingCharacters(in: .whitespaces)
        }
        guard fields["host"] == listener.port.map({ "127.0.0.1:\($0.rawValue)" }),
              fields["transfer-encoding"] == nil,
              let type = fields["content-type"]?.lowercased(),
              ["application/x-www-form-urlencoded", "application/x-www-form-urlencoded;charset=utf-8",
               "application/x-www-form-urlencoded; charset=utf-8"].contains(type),
              let length = fields["content-length"].flatMap(Int.init), (1...(64 * 1024)).contains(length)
        else { throw FieldError.invalidReply }

        let body = bytes[split.upperBound...]
        if body.count < length { return nil }
        guard body.count == length, let content = String(data: body, encoding: .utf8) else { throw FieldError.invalidReply }
        let items = content.split(separator: "&", omittingEmptySubsequences: false)
        guard items.count == 2, items.contains(Substring("token=\(token)")),
              let item = items.first(where: { !$0.hasPrefix("token=") }) else { throw FieldError.invalidReply }
        let payload = item.split(separator: "=", maxSplits: 1)
        guard payload.count == 2
        else { throw FieldError.invalidReply }

        let value = String(payload[1])
        if payload[0] == "error" {
            switch value {
            case "identity_not_bound": return .failure(FieldError.identityNotBound)
            case "retryable": return .failure(FieldError.unavailable)
            default: throw FieldError.invalidReply
            }
        }
        guard payload[0] == "session",
              value.range(of: #"^[A-Za-z0-9_-]+$"#, options: .regularExpression) != nil else {
            throw FieldError.invalidReply
        }
        let padded = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            + String(repeating: "=", count: (4 - value.count % 4) % 4)
        guard let decoded = Data(base64Encoded: padded), decoded.base64URL == value else { throw FieldError.invalidReply }
        let session = try JSONDecoder().decode(PersonSession.self, from: decoded)
        try session.validate()
        return .success(session)
    }

    private func reply(_ connection: NWConnection, status: Int, result: Result<PersonSession, Error>? = nil) {
        let message = status == 200 ? "Sign-in complete. Return to Echo Field." : "Return to Echo Field to continue signing in."
        let body = Data(message.utf8)
        let statusLine = status == 200 ? "200 OK" : "400 Bad Request"
        let header = "HTTP/1.1 \(statusLine)\r\nContent-Length: \(body.count)\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        connection.send(content: Data(header.utf8) + body, completion: .contentProcessed { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { connection.cancel(); return }
                self.connections.removeValue(forKey: ObjectIdentifier(connection))
                connection.cancel()
                if let result {
                    switch result {
                    case .success(let session):
                        self.updates.yield(.signedIn(session))
                        self.close()
                    case .failure(let error): self.close(error)
                    }
                }
            }
        })
    }

    private static func randomSecret() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw FieldError.unavailable
        }
        return Data(bytes).base64URL
    }
}

private extension Data {
    var base64URL: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

struct BrowserPresenter: UIViewControllerRepresentable {
    let url: URL?
    let dismiss: () -> Void

    func makeUIViewController(context: Context) -> UIViewController { UIViewController() }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func updateUIViewController(_ controller: UIViewController, context: Context) {
        context.coordinator.dismiss = dismiss
        if let url, controller.presentedViewController == nil {
            let browser = SFSafariViewController(url: url)
            browser.delegate = context.coordinator
            controller.present(browser, animated: true)
        } else if url == nil, let browser = controller.presentedViewController as? SFSafariViewController {
            browser.dismiss(animated: true)
        }
    }

    final class Coordinator: NSObject, SFSafariViewControllerDelegate {
        var dismiss: () -> Void = {}
        func safariViewControllerDidFinish(_ controller: SFSafariViewController) { dismiss() }
    }
}
