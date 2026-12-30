import SwiftData
import SwiftUI

struct ChecklistSection: View {
    let title: String
    let items: [Todo]
    var day: Weekday?
    var date: Date?
    var list: TodoList?

    @Environment(\.modelContext) private var context
    @Environment(\.checklistReordering) private var reordering
    @Namespace private var sectionSpace
    @State private var rowCenters: [ObjectIdentifier: CGFloat] = [:]
    #if os(iOS)
    @Environment(OrganizerSession.self) private var session: OrganizerSession?
    #endif
    @State private var draft = Todo(title: "")
    @State private var draftIndex = 0
    @State private var focus: RowFocus?

    private var rows: [Todo] {
        var ordered = items.sorted(by: Todo.ordered)
        if !items.contains(draft) && (items.isEmpty || focus?.item === draft || draft.modelContext != nil) {
            ordered.insert(draft, at: min(draftIndex, ordered.count))
        }
        return ordered
    }

    private func assignmentColor(for item: Todo) -> Color? {
        #if os(iOS)
        if let uid = item.assignedTo {
            return session?.assignmentColor(for: uid).color
        }
        #endif
        return nil
    }

    var body: some View {
        let rows = self.rows
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(title).font(.headline)
                if let date {
                    Spacer()
                    Text(date, format: .dateTime.month(.abbreviated).day())
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.bottom, 4)
            let content = ForEach(rows, id: \.rowID) { item in
                let row = HStack(alignment: .top, spacing: 8) {
                    Button {
                        item.completed.toggle()
                    } label: {
                        Image(systemName: item.completed ? "checkmark.square.fill" : "square")
                            .foregroundStyle(item.completed ? Color.accentColor : Color.secondary)
                            .frame(width: 30, height: 36)
                    }
                    .buttonStyle(.plain)
                    .disabled(item === draft)
                    .accessibilityLabel(item.completed ? "Mark incomplete" : "Mark complete")
                    .contextMenu {
                        if item !== draft {
                            Button("Delete", systemImage: "trash", role: .destructive) {
                                context.delete(item)
                            }
                        }
                    }

                    ChecklistEditor(
                        item: item,
                        assignmentColor: assignmentColor(for: item),
                        focus: focus,
                        onChange: { change($0, in: item, rows: rows) },
                        onReturn: { split(item, at: $0, rows: rows) },
                        onBackspace: { removeEmptyRow(item, rows: rows) },
                        onEndEditing: {
                            if item.modelContext != nil && !item.isDeleted && item.title.isEmpty {
                                context.delete(item)
                            }
                            if focus?.item === item {
                                focus = nil
                            }
                        }
                    )
                    .accessibilityLabel("Item in \(title)")
                    #if os(iOS)
                    if item !== draft && (day != nil || list?.access == .shared) {
                        ItemSettings(item: item)
                    }
                    #endif
                }
                if reordering != nil && item !== draft {
                    row
                        .contentShape(Rectangle())
                        .draggable(ChecklistDrag(id: item.syncID))
                        .onGeometryChange(for: CGFloat.self) { geometry in
                            geometry.frame(in: .named(sectionSpace)).midY
                        } action: { center in
                            rowCenters[item.rowID] = center
                        }
                } else {
                    row
                }
            }
            if #available(iOS 27, macOS 27, visionOS 27, *) {
                content.reorderable(collectionID: day)
            } else {
                content
            }
        }
        .coordinateSpace(name: sectionSpace)
        .dropDestination(for: ChecklistDrag.self, isEnabled: reordering != nil) { dragged, session in
            guard let reordering else { return }
            let moved = dragged.compactMap { drag in reordering.items.first { $0.syncID == drag.id } }
            let before = rows.first { item in
                guard let center = rowCenters[item.rowID] else { return false }
                return session.location.y < center && !moved.contains(item)
            }
            reordering.move(moved, to: day, before: before)
        }
        .onChange(of: items.map(\.rowID)) {
            rowCenters = rowCenters.filter { id, _ in items.contains { $0.rowID == id } }
            // Keep the draft in the hierarchy until the query includes the inserted item.
            if items.contains(draft) {
                draft = Todo(title: "")
            }
        }
    }

    private func change(_ text: String, in item: Todo, rows: [Todo]) {
        // Clearing the last character keeps the editor active until Backspace or blur.
        if item === draft && item.modelContext == nil {
            guard !text.isEmpty else { return }
            item.title = text
            item.day = day
            item.list = list
            Todo.updatePositions(rows)
            context.insert(item)
        } else {
            item.title = text
        }
    }

    private func split(_ item: Todo, at selection: NSRange, rows: [Todo]) {
        guard item !== draft, !item.title.isEmpty, let index = rows.firstIndex(of: item),
              let range = Range(selection, in: item.title) else { return }
        let before = String(item.title[..<range.lowerBound])
        let after = String(item.title[range.upperBound...])
        if before.isEmpty || after.isEmpty {
            item.title = before + after
            draftIndex = index + 1
            focus = RowFocus(item: draft, offset: 0)
        } else {
            item.title = before
            let next = Todo(title: after, day: day, list: list)
            // Older items share position zero and keep their original creation order.
            var ordered = items.sorted(by: Todo.ordered)
            ordered.insert(next, at: index + 1)
            Todo.updatePositions(ordered)
            context.insert(next)
            focus = RowFocus(item: next, offset: 0)
        }
    }

    private func removeEmptyRow(_ item: Todo, rows: [Todo]) {
        guard item.title.isEmpty, let index = rows.firstIndex(of: item), index > 0 else { return }
        let previous = rows[index - 1]
        focus = RowFocus(item: previous, offset: previous.title.utf16.count)
        if item.modelContext != nil {
            context.delete(item)
            if item === draft {
                draft = Todo(title: "")
            }
        }
    }
}

struct RowFocus {
    let item: Todo
    let offset: Int
    let id = UUID()
}
