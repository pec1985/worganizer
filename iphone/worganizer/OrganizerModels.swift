import Foundation
import SwiftData

enum Weekday: String, CaseIterable, Codable {
    case monday = "Monday"
    case tuesday = "Tuesday"
    case wednesday = "Wednesday"
    case thursday = "Thursday"
    case friday = "Friday"
    case saturday = "Saturday"
    case sunday = "Sunday"
    case backlog = "Backlog"
}

enum ListAccess: String, CaseIterable, Codable {
    case personal = "Private"
    case shared = "Shared"
}

@Model
final class TodoList {
    var syncID = UUID()
    var ownerUID: String?
    var memberUIDs: [String] = []
    var name: String
    var access: ListAccess
    var createdAt = Date()

    @Relationship(deleteRule: .cascade, inverse: \Todo.list)
    var items: [Todo] = []

    init(name: String, access: ListAccess) {
        self.name = name
        self.access = access
    }
}

@Model
final class Todo {
    var syncID = UUID()
    var createdBy: String?
    var assignedTo: String?
    var remindAt: Date?
    var title: String
    var completed = false
    var createdAt = Date()
    var position = 0
    var day: Weekday?
    var list: TodoList?

    // Keep the editor mounted when SwiftData assigns an ID to the draft.
    var rowID: ObjectIdentifier { ObjectIdentifier(self) }

    init(title: String, day: Weekday? = nil, list: TodoList? = nil) {
        self.title = title
        self.day = day
        self.list = list
    }

    static func ordered(_ first: Todo, _ second: Todo) -> Bool {
        if first.position == second.position {
            return first.createdAt < second.createdAt
        }
        return first.position < second.position
    }

    static func updatePositions(_ items: [Todo]) {
        for (index, item) in items.enumerated() where item.position != index {
            item.position = index
        }
    }
}

@Model
final class SyncRecord {
    var snapshot: Data

    init(snapshot: Data) {
        self.snapshot = snapshot
    }
}
