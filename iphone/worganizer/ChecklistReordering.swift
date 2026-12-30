import SwiftUI
import UniformTypeIdentifiers

struct ChecklistDrag: Codable, Transferable {
    let id: UUID

    static var transferRepresentation: some TransferRepresentation {
        CodableRepresentation(contentType: UTType(exportedAs: "com.pec1985.worganizer.checklist-item"))
    }
}

extension EnvironmentValues {
    @Entry var checklistReordering: ChecklistReordering?
}

struct ChecklistReordering {
    let items: [Todo]
    let timeZone: TimeZone

    func move(_ moved: [Todo], to day: Weekday?, before: Todo?) {
        guard !moved.isEmpty else { return }
        var destination = items.filter { $0.day == day && !moved.contains($0) }.sorted(by: Todo.ordered)
        let index = before.flatMap { destination.firstIndex(of: $0) } ?? destination.endIndex
        let now = Date.now
        for item in moved {
            item.move(to: day, in: timeZone, at: now)
        }
        destination.insert(contentsOf: moved, at: index)
        Todo.updatePositions(destination)
    }
}

extension View {
    @ViewBuilder
    func reorderItems(_ items: [Todo], timeZone: TimeZone = .current) -> some View {
        let reordering = ChecklistReordering(items: items, timeZone: timeZone)
        if #available(iOS 27, macOS 27, visionOS 27, *) {
            reorderContainer(for: Todo.self, itemID: \.rowID, in: Weekday?.self) { change in
                let moved = change.sources.compactMap { id in items.first { $0.rowID == id } }
                let before: Todo?
                switch change.destination.position {
                case .before(let id):
                    before = items.first { $0.rowID == id }
                case .end:
                    before = nil
                }
                reordering.move(moved, to: change.destination.collectionID, before: before)
            }
        } else {
            environment(\.checklistReordering, reordering)
        }
    }
}
