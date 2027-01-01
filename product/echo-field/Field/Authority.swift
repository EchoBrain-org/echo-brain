import Foundation
import Security

enum FieldError: Error {
    case invalidReply, unauthorized, forbidden, unavailable, invalidText, noteTooLarge, unconfirmed
    case storageUnavailable, identityNotBound, signInExpired
}

struct PersonSession: Codable {
    let organization_id: String
    let principal_id: String
    let membership_id: String
    let display_name: String
    let membership_type: String
    let identity_binding_id: String
    let session_family_id: String
    let access_token: String
    let refresh_token: String
    let access_expires_at: String
    let refresh_expires_at: String
    let hard_reauthentication_at: String

    func account(at authority: Authority) -> CaptureAccount {
        CaptureAccount(authority: authority.origin.absoluteString, organizationID: organization_id,
                       principalID: principal_id, membershipID: membership_id)
    }

    func validate() throws {
        guard Authority.identifier(organization_id, prefix: "org"),
              Authority.identifier(principal_id, prefix: "prn"),
              Authority.identifier(membership_id, prefix: "mem"),
              Authority.identifier(identity_binding_id, prefix: "oib"),
              Authority.identifier(session_family_id, prefix: "psf"),
              !display_name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              ["owner", "employee"].contains(membership_type),
              access_token.range(of: #"^[A-Za-z0-9_-]{43}$"#, options: .regularExpression) != nil,
              refresh_token.range(of: #"^[A-Za-z0-9_-]{43}$"#, options: .regularExpression) != nil,
              access_token != refresh_token,
              let access = Authority.timestamp(access_expires_at),
              let refresh = Authority.timestamp(refresh_expires_at),
              access <= refresh, refresh_expires_at == hard_reauthentication_at else {
            throw FieldError.invalidReply
        }
    }
}

struct SessionKeychain {
    let authority: Authority

    private var item: [String: Any] {
        let service = Bundle.main.bundleIdentifier == "org.echobrain.field.staging"
            ? "org.echobrain.field.staging.person" : "org.echobrain.field.person"
        return [kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: authority.origin.absoluteString]
    }

    func read() throws -> PersonSession? {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw FieldError.storageUnavailable }
        let session = try JSONDecoder().decode(PersonSession.self, from: data)
        try session.validate()
        return session
    }

    func write(_ session: PersonSession) throws {
        let data = try JSONEncoder().encode(session)
        let values = [kSecValueData as String: data]
        let result = SecItemUpdate(item as CFDictionary, values as CFDictionary)
        if result == errSecItemNotFound {
            var newItem = item
            newItem[kSecValueData as String] = data
            newItem[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(newItem as CFDictionary, nil) == errSecSuccess else { throw FieldError.storageUnavailable }
        } else if result != errSecSuccess {
            throw FieldError.storageUnavailable
        }
    }

    func remove() throws {
        let status = SecItemDelete(item as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw FieldError.storageUnavailable }
    }
}

struct Authority {
    let origin: URL
    private let transport: URLSession

    init() {
        var origin = URL(string: "https://authority-staging.echobrain.org")!
        #if DEBUG && targetEnvironment(simulator)
        if let override = ProcessInfo.processInfo.environment["ECHO_FIELD_AUTHORITY_URL"],
           let components = URLComponents(string: override), components.scheme == "http",
           components.host == "127.0.0.1", let port = components.port, (1...65535).contains(port),
           components.user == nil, components.password == nil, components.path.isEmpty,
           components.query == nil, components.fragment == nil, let local = components.url {
            origin = local
        }
        #endif
        self.origin = origin
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 6
        config.timeoutIntervalForResource = 12
        config.httpCookieStorage = nil
        config.urlCache = nil
        transport = URLSession(configuration: config, delegate: RejectRedirects(), delegateQueue: nil)
    }

    struct BeginReply: Decodable {
        let authorization_url: URL
        let expires_at: String
    }

    func begin(handoff: URL, token: String) async throws -> BeginReply {
        struct Handoff: Encodable { let url: URL; let token: String }
        struct Begin: Encodable {
            let kind = "existing_identity_login"
            let loopback_handoff: Handoff
        }
        let body = try JSONEncoder().encode(Begin(loopback_handoff: Handoff(url: handoff, token: token)))
        let data = try await request("/v2/session/oidc/begin", status: 201, body: body)
        let result = try JSONDecoder().decode(BeginReply.self, from: data)
        let url = result.authorization_url
        let isGoogle = url.scheme == "https" && url.host == "accounts.google.com" && (url.port == nil || url.port == 443)
        #if DEBUG && targetEnvironment(simulator)
        let isSynthetic = origin.scheme == "http" && url.scheme == "http" && url.host == origin.host && url.port == origin.port
        #else
        let isSynthetic = false
        #endif
        guard (origin.scheme == "https" ? isGoogle : isSynthetic), url.user == nil, url.password == nil, url.fragment == nil,
              let deadline = Self.timestamp(result.expires_at), deadline > Date() else { throw FieldError.invalidReply }
        return result
    }

    func refresh(_ session: PersonSession) async throws -> PersonSession {
        let body = try JSONEncoder().encode(["refresh_token": session.refresh_token])
        let data = try await request("/v2/session/refresh", status: 200, body: body)
        let replacement = try JSONDecoder().decode(PersonSession.self, from: data)
        try replacement.validate()
        guard replacement.account(at: self) == session.account(at: self),
              replacement.identity_binding_id == session.identity_binding_id,
              replacement.session_family_id == session.session_family_id else { throw FieldError.invalidReply }
        return replacement
    }

    func projects(using session: PersonSession) async throws -> [ProjectChoice] {
        struct Page: Decodable {
            struct Project: Decodable {
                let schema_version: Int
                let kind: String
                let project_id: String
                let name: String
                let status: String
                let role: String
            }
            let schema_version: Int
            let kind: String
            let items: [Project]
            let next_cursor: String?
        }
        var choices: [ProjectChoice] = []
        var seen: Set<String> = []
        var cursors: Set<String> = []
        var cursor: String?
        repeat {
            var query = [URLQueryItem(name: "status", value: "active")]
            if let cursor { query.append(URLQueryItem(name: "cursor", value: cursor)) }
            let data = try await request("/v2/person/projects", status: 200, bearer: session.access_token, query: query)
            let page = try JSONDecoder().decode(Page.self, from: data)
            guard page.schema_version == 2, page.kind == "echo-project-list-v2" else { throw FieldError.invalidReply }
            for project in page.items {
                guard project.schema_version == 2, project.kind == "echo-project-summary-v2",
                      project.status == "active", ["lead", "member"].contains(project.role),
                      Self.identifier(project.project_id, prefix: "prj"), !project.name.isEmpty,
                      seen.insert(project.project_id).inserted else { throw FieldError.invalidReply }
                choices.append(ProjectChoice(id: project.project_id, name: project.name))
            }
            cursor = page.next_cursor
            if let cursor, !cursors.insert(cursor).inserted { throw FieldError.invalidReply }
        } while cursor != nil
        return choices
    }

    func submit(_ capture: Capture, using session: PersonSession) async throws -> UploadReceipt {
        guard capture.account == session.account(at: self) else { throw FieldError.unauthorized }
        let data = try await request("/v3/person/updates", status: 202, body: capture.requestBody,
                                     bearer: session.access_token)
        return try JSONDecoder().decode(UploadReceipt.self, from: data)
    }

    func exchange(_ exchange: ReviewExchange, using session: PersonSession) async throws -> ReviewResponse {
        let body = try JSONEncoder().encode(exchange)
        let data = try await request("/v1/person/native-reviews", status: 200, body: body, bearer: session.access_token)
        guard data.count <= 65536 else { throw FieldError.invalidReply }
        let reply = try JSONDecoder().decode(ReviewResponse.self, from: data)
        guard reply.organization_id == session.organization_id, reply.membership_id == session.membership_id
        else { throw FieldError.invalidReply }
        return reply
    }

    func revoke(_ session: PersonSession) async throws {
        _ = try await request("/v2/session/revocations", status: 204, body: Data("{}".utf8),
                              bearer: session.access_token)
    }

    private func request(_ path: String, status: Int, body: Data? = nil, bearer: String? = nil,
                         query: [URLQueryItem] = []) async throws -> Data {
        var url = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        url.path = path
        if !query.isEmpty { url.queryItems = query }
        var request = URLRequest(url: url.url!)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.httpMethod = "POST"
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let bearer { request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") }
        let (data, response) = try await transport.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw FieldError.invalidReply }
        switch http.statusCode {
        case status: return data
        case 401: throw FieldError.unauthorized
        case 403, 404: throw FieldError.forbidden
        default: throw FieldError.unavailable
        }
    }

    static func identifier(_ value: String, prefix: String) -> Bool {
        value.range(of: #"^"# + prefix + #"_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"#,
                    options: .regularExpression) != nil
    }

    static func timestamp(_ value: String) -> Date? {
        guard value.range(of: #"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$"#,
                          options: .regularExpression) != nil else { return nil }
        let format = Date.ISO8601FormatStyle()
        let seconds = String(value.prefix(19)) + "Z"
        guard let date = try? format.parse(seconds), format.format(date) == seconds,
              let milliseconds = Double(value.suffix(4).prefix(3)) else { return nil }
        return date.addingTimeInterval(milliseconds / 1000)
    }
}

private final class RejectRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
