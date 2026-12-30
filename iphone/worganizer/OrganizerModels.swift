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

    func reminderDate(at time: Date, in zone: TimeZone, from now: Date = .now,
                      nextOccurrence: Bool = false) -> Date? {
        guard self != .backlog, let index = Self.allCases.firstIndex(of: self) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let weekday = (index + 1) % 7 + 1
        let hour = calendar.component(.hour, from: time)
        let minute = calendar.component(.minute, from: time)
        var days = (weekday - calendar.component(.weekday, from: now) + 7) % 7
        if nextOccurrence && days == 0 && (hour, minute) <= (calendar.component(.hour, from: now),
                                                           calendar.component(.minute, from: now)) {
            days = 7
        }
        guard let day = calendar.date(byAdding: .day, value: days, to: calendar.startOfDay(for: now)),
              let date = calendar.date(bySettingHour: hour, minute: minute, second: 0,
                                       of: day, matchingPolicy: .strict),
              calendar.isDate(date, inSameDayAs: day) else { return nil }
        return date
    }
}

enum ListAccess: String, CaseIterable, Codable {
    case personal = "Private"
    case shared = "Shared"
}

@Model
final class TodoList {
    var syncID = UUID()
    var ownerUID: String?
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
    @Transient var isEditing = false

    // Keep the editor mounted when SwiftData assigns an ID to the draft.
    var rowID: ObjectIdentifier { ObjectIdentifier(self) }

    init(title: String, day: Weekday? = nil, list: TodoList? = nil) {
        self.title = title
        self.day = day
        self.list = list
    }

    func move(to destination: Weekday?, in zone: TimeZone, at now: Date = .now) {
        guard day != destination else { return }
        if let time = remindAt {
            remindAt = destination?.reminderDate(at: time, in: zone, from: now, nextOccurrence: true)
        }
        day = destination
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
