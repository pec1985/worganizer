#if os(iOS)
import Foundation

extension SyncItem {
    nonisolated static func byID(_ a: SyncItem, _ b: SyncItem) -> Bool {
        a.id.uuidString < b.id.uuidString
    }
}

struct LocalState: Equatable {
    let week: [SyncItem]
    let lists: [ListPayload]

    init(week: [SyncItem], lists: [ListPayload]) {
        self.week = week
        self.lists = lists
    }

    init(items: [Todo], lists: [TodoList], owner: String, baseline: Snapshot?) {
        func payload(_ items: [Todo]) -> [SyncItem] {
            items.filter { !$0.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
                .map { SyncItem($0, owner: owner) }.sorted(by: SyncItem.byID)
        }
        week = payload(items.filter { $0.day != nil })
        self.lists = lists.map { list in
            let revision = baseline?.lists.first { $0.id == list.syncID }?.revision ?? 0
            return ListPayload(id: list.syncID, ownerUid: list.ownerUID ?? owner, revision: revision,
                               name: list.name, access: list.access, memberUids: list.memberUIDs.sorted(),
                               items: payload(list.items))
        }
    }

    func merged(with remote: Snapshot, since base: Snapshot) throws -> LocalState {
        let week = try mergeItems(week, remote.week.items, base.week.items)
        var mergedLists: [ListPayload] = []
        for var list in remote.lists {
            if let original = base.lists.first(where: { $0.id == list.id }),
               let local = lists.first(where: { $0.id == list.id }) {
                list.items = try mergeItems(local.items, list.items, original.items)
                // A refresh can arrive before the owner's new recipients have been uploaded.
                if local.memberUids != original.memberUids && local.ownerUid == remote.uid {
                    guard list.access == local.access,
                          list.memberUids == original.memberUids || list.memberUids == local.memberUids
                    else { throw APIError.conflict }
                    list.memberUids = local.memberUids
                }
            }
            mergedLists.append(list)
        }
        // Keep lists created while offline, but discard lists that were removed or unshared.
        mergedLists += lists.filter { local in
            local.revision == 0 && !remote.lists.contains(where: { $0.id == local.id })
        }
        return LocalState(week: week, lists: mergedLists)
    }

    private func mergeItems(_ local: [SyncItem], _ remote: [SyncItem], _ base: [SyncItem]) throws -> [SyncItem] {
        let before = Dictionary(uniqueKeysWithValues: base.map { ($0.id, $0) })
        let mine = Dictionary(uniqueKeysWithValues: local.map { ($0.id, $0) })
        let theirs = Dictionary(uniqueKeysWithValues: remote.map { ($0.id, $0) })
        let ids = Set(mine.keys).union(theirs.keys)
        return try ids.compactMap { id -> SyncItem? in
            if mine[id] == before[id] { return theirs[id] }
            if theirs[id] == before[id] || theirs[id] == mine[id] { return mine[id] }
            throw APIError.conflict
        }.sorted(by: SyncItem.byID)
    }
}
#endif
