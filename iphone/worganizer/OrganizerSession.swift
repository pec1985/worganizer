#if os(iOS)
import FirebaseAuth
import GoogleSignIn
import SwiftData
import SwiftUI

@Observable
final class OrganizerSession {
    let uid: String
    let email: String
    let container: ModelContainer
    private let api: OrganizerAPI
    private var baseline: Snapshot?
    private var record: SyncRecord?
    private var pending: Task<Void, Never>?
    private var syncTask: Task<Void, Never>?
    private var saveRequested = false
    private var refreshRequested = false
    private var pendingColor: AssignmentColor?
    private(set) var signedOut = false
    private(set) var users: [FamilyMember] = []
    private(set) var registeredDevice: String?
    private var registeredReminders = false
    var error: String?

    private var context: ModelContext { container.mainContext }

    var weekTimeZone: TimeZone {
        baseline?.week.timeZone.flatMap(TimeZone.init(identifier:)) ?? .current
    }

    var nextRollover: Date? { baseline?.week.nextRollover }

    init(user: FirebaseAuth.User) throws {
        uid = user.uid
        email = user.email ?? ""
        api = try OrganizerAPI(user: user)
        // A separate store keeps private lists isolated when family members share a phone.
        let name = Data(uid.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_")
        let config = ModelConfiguration(url: URL.applicationSupportDirectory.appendingPathComponent(name + ".store"))
        container = try ModelContainer(for: Todo.self, TodoList.self, SyncRecord.self, configurations: config)
        record = try context.fetch(FetchDescriptor<SyncRecord>()).first
        if let record {
            baseline = try JSONDecoder().decode(Snapshot.self, from: record.snapshot)
        }
    }

    func connect() async throws {
        try await pull()
        try await upload()
    }

    func assignmentColor(for memberID: String) -> AssignmentColor {
        if memberID == uid, let pendingColor { return pendingColor }
        let name = users.first(where: { $0.uid == memberID })?.assignmentColor
        return name.flatMap(AssignmentColor.init(rawValue:)) ?? .standard
    }

    func setAssignmentColor(_ color: AssignmentColor) {
        guard color != assignmentColor(for: uid) else { return }
        pendingColor = color
        scheduleSave()
    }

    func scheduleSave() {
        pending?.cancel()
        pending = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
            self?.pending = nil
            await self?.sync()
        }
    }

    func sync(refresh: Bool = false) async {
        guard !signedOut else { return }
        refreshRequested = refreshRequested || refresh
        saveRequested = true
        if let syncTask {
            await syncTask.value
            return
        }
        let task = Task { await runSync() }
        syncTask = task
        await task.value
    }

    private func runSync() async {
        defer { syncTask = nil }
        do {
            repeat {
                saveRequested = false
                if refreshRequested {
                    refreshRequested = false
                    try await pull()
                }
                do {
                    try await upload()
                } catch APIError.conflict {
                    try await pull()
                    try await upload()
                }
            } while refreshRequested || saveRequested
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    // Both the foreground timer and silent pushes check the same authenticated revisions.
    func refreshIfChanged() async throws -> Bool {
        guard !signedOut else { return false }
        let remote = try await api.revisions()
        await syncTask?.value
        guard !signedOut, let baseline else { return false }
        let revisions = Dictionary(uniqueKeysWithValues: baseline.lists.map { ($0.id, $0.revision) })
        guard remote.week != baseline.week.revision || remote.lists.count != revisions.count ||
                remote.lists.contains(where: { revisions[$0.id] != $0.revision }) else { return false }
        await sync(refresh: true)
        if error != nil { throw APIError.unavailable }
        return true
    }

    func setDevice(_ id: String?, reminders: Bool) async {
        guard !signedOut, id != registeredDevice || reminders != registeredReminders else { return }
        do {
            if let previous = registeredDevice, previous != id {
                try await api.unregisterDevice(previous)
                registeredDevice = nil
            }
            if let id {
                try await api.registerDevice(id, reminders: reminders)
                registeredDevice = id
                registeredReminders = reminders
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    func signOut() async {
        pending?.cancel()
        if pendingColor != nil {
            await sync()
            guard pendingColor == nil else { return }
        }
        do {
            if let registeredDevice {
                try await api.unregisterDevice(registeredDevice)
            }
            try context.save()
            try AppAuthentication.auth.signOut()
            if !AppAuthentication.isLocal { GIDSignIn.sharedInstance.signOut() }
            signedOut = true
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func persist(_ snapshot: Snapshot) throws {
        let data = try JSONEncoder().encode(snapshot)
        if let record {
            record.snapshot = data
        } else {
            let newRecord = SyncRecord(snapshot: data)
            context.insert(newRecord)
            record = newRecord
        }
        try context.save()
        baseline = snapshot
        users = snapshot.users
    }

    private func upload() async throws {
        guard var snapshot = baseline else { return }
        if let color = pendingColor, let index = snapshot.users.firstIndex(where: { $0.uid == uid }) {
            try await api.saveAssignmentColor(color.rawValue)
            snapshot.users[index].assignmentColor = color.rawValue
            try persist(snapshot)
            if pendingColor == color { pendingColor = nil }
        }
        let local = try localState()
        if local.week != snapshot.week.items {
            // The server returns the time zone on sync, but only accepts revision and items here.
            let edit = WeekPayload(revision: snapshot.week.revision, items: local.week)
            snapshot.week.revision = try await api.save(edit)
            snapshot.week.items = local.week
            try persist(snapshot)
        }
        for var list in local.lists where !snapshot.lists.contains(list) {
            list.revision = try await api.save(list)
            snapshot.lists.removeAll { $0.id == list.id }
            snapshot.lists.append(list)
            try persist(snapshot)
        }
    }

    private func pull() async throws {
        var remote = try await api.snapshot()
        guard remote.uid == uid else { throw APIError.unauthorized }
        remote.week.items.sort(by: SyncItem.byID)
        for index in remote.lists.indices {
            remote.lists[index].items.sort(by: SyncItem.byID)
        }
        let merged = try baseline.map { try localState().merged(with: remote, since: $0) }
            ?? LocalState(week: remote.week.items, lists: remote.lists)
        try apply(merged)
        try persist(remote)
    }

    private func localState() throws -> LocalState {
        LocalState(items: try context.fetch(FetchDescriptor<Todo>()),
                   lists: try context.fetch(FetchDescriptor<TodoList>()),
                   owner: uid, baseline: baseline)
    }

    private func apply(_ state: LocalState) throws {
        let currentLists = try context.fetch(FetchDescriptor<TodoList>())
        let currentItems = try context.fetch(FetchDescriptor<Todo>())
        let lists = Dictionary(uniqueKeysWithValues: currentLists.map { ($0.syncID, $0) })
        let items = Dictionary(uniqueKeysWithValues: currentItems.map { ($0.syncID, $0) })
        let listIDs = Set(state.lists.map(\.id))
        let itemIDs = Set((state.week + state.lists.flatMap(\.items)).map(\.id))
        for item in currentItems where !itemIDs.contains(item.syncID) { context.delete(item) }
        for list in currentLists where !listIDs.contains(list.syncID) { context.delete(list) }

        func applyItems(_ values: [SyncItem], to list: TodoList?) {
            for value in values {
                let item = items[value.id] ?? Todo(title: value.title)
                if item.modelContext == nil {
                    item.syncID = value.id
                    item.list = list
                    context.insert(item)
                }
                value.apply(to: item)
            }
        }
        applyItems(state.week, to: nil)
        for value in state.lists {
            let list = lists[value.id] ?? TodoList(name: value.name, access: value.access)
            if list.modelContext == nil {
                list.syncID = value.id
                context.insert(list)
            }
            if list.ownerUID != value.ownerUid { list.ownerUID = value.ownerUid }
            if list.name != value.name { list.name = value.name }
            if list.access != value.access { list.access = value.access }
            applyItems(value.items, to: list)
        }
    }
}
#endif
