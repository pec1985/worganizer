import SwiftUI

extension View {
    func reorderItems(_ items: [Todo], timeZone: TimeZone = .current) -> some View {
        reorderContainer(for: Todo.self, itemID: \.rowID, in: Weekday?.self) { change in
            let moved = change.sources.compactMap { id in items.first { $0.rowID == id } }
            guard !moved.isEmpty else { return }

            let day = change.destination.collectionID
            var destination = items.filter { $0.day == day && !moved.contains($0) }.sorted(by: Todo.ordered)
            let index: Int
            switch change.destination.position {
            case .before(let id):
                index = destination.firstIndex { $0.rowID == id } ?? destination.endIndex
            case .end:
                index = destination.endIndex
            }
            let now = Date.now
            for item in moved {
                item.move(to: day, in: timeZone, at: now)
            }
            destination.insert(contentsOf: moved, at: index)
            Todo.updatePositions(destination)
        }
    }
}
