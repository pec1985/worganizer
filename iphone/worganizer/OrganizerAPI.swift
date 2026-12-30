#if os(iOS)
import Foundation
import FirebaseAuth

struct FamilyMember: Codable, Identifiable, Equatable {
    let uid: String
    let email: String
    var assignmentColor: String?
    var id: String { uid }
}

struct SyncItem: Codable, Equatable, Identifiable {
    let id: UUID
    let title: String
    let completed: Bool
    let position: Int
    let day: Weekday?
    let createdBy: String?
    let assignedTo: String?
    let remindAt: Date?

    init(_ item: Todo, owner: String) {
        id = item.syncID
        title = item.title
        completed = item.completed
        position = item.position
        day = item.day
        createdBy = item.day == nil ? nil : (item.createdBy ?? owner)
        assignedTo = item.assignedTo
        remindAt = item.remindAt
    }

    func apply(to item: Todo) {
        if item.title != title { item.title = title }
        if item.completed != completed { item.completed = completed }
        if item.position != position { item.position = position }
        if item.day != day { item.day = day }
        if item.createdBy != createdBy { item.createdBy = createdBy }
        if item.assignedTo != assignedTo { item.assignedTo = assignedTo }
        if item.remindAt != remindAt { item.remindAt = remindAt }
    }
}

struct WeekPayload: Codable, Equatable {
    var revision: Int
    var items: [SyncItem]
    var timeZone: String?
    var nextRollover: Date?
}

struct ListPayload: Codable, Equatable, Identifiable {
    let id: UUID
    let ownerUid: String
    var revision: Int
    var name: String
    var access: ListAccess
    var items: [SyncItem]
}

struct Snapshot: Codable {
    let uid: String
    var users: [FamilyMember]
    var week: WeekPayload
    var lists: [ListPayload]
}

enum APIError: LocalizedError {
    case missingURL, forbidden, unauthorized, conflict, unavailable

    var errorDescription: String? {
        switch self {
        case .missingURL: "Set the server’s HTTPS address in Local.plist or WORGANIZER_API_URL."
        case .forbidden: "This Google account hasn’t been invited to the family."
        case .unauthorized: "Please sign in again."
        case .conflict: "Another device changed this item. Your edits are saved on this phone."
        case .unavailable: "Couldn’t sync with the organizer. Try again."
        }
    }
}

struct OrganizerAPI {
    let token: (Bool) async throws -> String
    let baseURL: URL
    private let session: URLSession

    init(baseURL: URL, session: URLSession = .shared, token: @escaping (Bool) async throws -> String) {
        self.baseURL = baseURL
        self.session = session
        self.token = token
    }

    init(user: FirebaseAuth.User) throws {
        let address = Bundle.main.object(forInfoDictionaryKey: "WorganizerAPIURL") as? String
        let localConfig = Bundle.main.url(forResource: "Local", withExtension: "plist")
            .flatMap { NSDictionary(contentsOf: $0) }
        let endpoint = address?.isEmpty == false ? address : localConfig?["WorganizerAPIURL"] as? String
        if AppAuthentication.isLocal {
            baseURL = URL(string: "http://127.0.0.1:3101")!
        } else if let endpoint, let url = URL(string: endpoint), url.scheme == "https", url.host != nil {
            baseURL = url
        } else {
            #if targetEnvironment(simulator)
            baseURL = URL(string: "http://127.0.0.1:3100")!
            #else
            throw APIError.missingURL
            #endif
        }
        session = .shared
        token = { try await user.getIDToken(forcingRefresh: $0) }
    }

    private func request(_ path: String, method: String = "GET", body: Data? = nil,
                         forceTokenRefresh: Bool = false) async throws -> Data {
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/" + path))
        request.httpMethod = method
        request.setValue("Bearer " + (try await token(forceTokenRefresh)), forHTTPHeaderField: "Authorization")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        let (data, response) = try await session.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
        case 200...299: return data
        case 401: throw APIError.unauthorized
        case 403: throw APIError.forbidden
        case 409: throw APIError.conflict
        default: throw APIError.unavailable
        }
    }

    func snapshot(forceTokenRefresh: Bool = false) async throws -> Snapshot {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let value = try decoder.singleValueContainer().decode(String.self)
            return try Date(value, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true))
        }
        return try decoder.decode(Snapshot.self, from: await request("sync", forceTokenRefresh: forceTokenRefresh))
    }

    func changes(reconnecting: Bool) async throws -> URLSessionWebSocketTask {
        var components = URLComponents(url: baseURL.appendingPathComponent("v1/changes"), resolvingAgainstBaseURL: false)
        components?.scheme = baseURL.scheme == "https" ? "wss" : "ws"
        guard let url = components?.url else { throw APIError.missingURL }
        var request = URLRequest(url: url)
        request.setValue("Bearer " + (try await token(reconnecting)), forHTTPHeaderField: "Authorization")
        return session.webSocketTask(with: request)
    }

    enum Change: Decodable {
        case ready(Versions)
        case changed

        private enum Key: CodingKey { case type }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: Key.self)
            switch try container.decode(String.self, forKey: .type) {
            case "ready": self = .ready(try Versions(from: decoder))
            case "organizer-changed": self = .changed
            default: throw APIError.unavailable
            }
        }
    }

    struct Versions: Decodable {
        let week: Int
        let lists: [ListRevision]
        let users: [FamilyMember]

        struct ListRevision: Decodable {
            let id: UUID
            let revision: Int
        }

        func matches(_ snapshot: Snapshot) -> Bool {
            guard week == snapshot.week.revision, users == snapshot.users,
                  lists.count == snapshot.lists.count else { return false }
            let revisions = Dictionary(uniqueKeysWithValues: snapshot.lists.map { ($0.id, $0.revision) })
            return lists.allSatisfy { revisions[$0.id] == $0.revision }
        }
    }

    func save(_ week: WeekPayload) async throws -> Int {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let data = try await request("week", method: "PUT", body: encoder.encode(week))
        return try JSONDecoder().decode(Revision.self, from: data).revision
    }

    func save(_ list: ListPayload) async throws -> Int {
        struct Edit: Encodable {
            let name: String
            let access: ListAccess
            let revision: Int
            let items: [SyncItem]
        }
        let edit = Edit(name: list.name, access: list.access,
                        revision: list.revision, items: list.items)
        let data = try await request("lists/" + list.id.uuidString, method: "PUT", body: JSONEncoder().encode(edit))
        return try JSONDecoder().decode(Revision.self, from: data).revision
    }

    func saveAssignmentColor(_ color: String) async throws {
        let body = try JSONEncoder().encode(["color": color])
        _ = try await request("assignment-color", method: "PUT", body: body)
    }

    func registerDevice(_ id: String, reminders: Bool) async throws {
        let body = try JSONEncoder().encode(["reminders": reminders])
        _ = try await request("devices/" + id, method: "PUT", body: body)
    }

    func unregisterDevice(_ id: String) async throws {
        _ = try await request("devices/" + id, method: "DELETE")
    }

    private struct Revision: Decodable {
        let revision: Int
    }
}
#endif
