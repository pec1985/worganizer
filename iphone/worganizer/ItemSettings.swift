#if os(iOS)
import SwiftUI
import UIKit

struct ItemSettings: View {
    let item: Todo
    @State private var dialog: Dialog?

    private enum Dialog: Identifiable {
        case reminder, assignment
        var id: Self { self }
    }

    var body: some View {
        Menu {
            if item.day != nil {
                Button("Schedule notification", systemImage: "bell") { present(.reminder) }
            }
            Button("Assign to", systemImage: "person") { present(.assignment) }
        } label: {
            Image(systemName: item.remindAt != nil || item.assignedTo != nil ? "gearshape.fill" : "gearshape")
                .foregroundStyle(item.remindAt != nil || item.assignedTo != nil ? Color.accentColor : .secondary)
                .frame(width: 36, height: 36)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Settings for \(item.title)")
        .sheet(item: $dialog) { choice in
            switch choice {
            case .reminder: ReminderEditor(item: item)
            case .assignment: AssignmentEditor(item: item)
            }
        }
    }

    private func present(_ choice: Dialog) {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        dialog = choice
    }
}

private struct ReminderEditor: View {
    let item: Todo
    @State private var date: Date
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var notifications: PushNotifications
    @Environment(OrganizerSession.self) private var session: OrganizerSession?

    init(item: Todo) {
        self.item = item
        let calendar = Calendar.current
        let nextHour = Date.now.addingTimeInterval(3600)
        var initial = item.remindAt ?? nextHour
        if item.remindAt == nil, let day = item.day, day != .backlog,
           let index = Weekday.allCases.firstIndex(of: day) {
            let weekday = (index + 1) % 7 + 1
            let days = (weekday - calendar.component(.weekday, from: nextHour) + 7) % 7
            initial = calendar.date(byAdding: .day, value: days, to: nextHour) ?? nextHour
        }
        _date = State(initialValue: initial)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    DatePicker("Date", selection: $date, displayedComponents: .date)
                    DatePicker("Time", selection: $date, displayedComponents: .hourAndMinute)
                } header: {
                    Text(item.title)
                } footer: {
                    if item.completed {
                        Text("Completed items don’t send reminders.")
                    } else if date <= .now {
                        Text("Choose a future date and time.")
                    } else if let uid = item.assignedTo, let recipient = session?.users.first(where: { $0.uid == uid }) {
                        Text("Reminder for \(recipient.email)")
                    } else {
                        Text("Unassigned reminders go to the person who created the item.")
                    }
                }
                if item.remindAt != nil {
                    Button("Remove notification", role: .destructive) {
                        item.remindAt = nil
                        dismiss()
                    }
                }
            }
            .navigationTitle("Schedule notification")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        item.remindAt = Calendar.current.dateInterval(of: .minute, for: date)?.start ?? date
                        dismiss()
                        if notifications.authorization == .notDetermined,
                           item.assignedTo == nil || item.assignedTo == session?.uid {
                            Task { await notifications.requestPermission() }
                        }
                    }
                    .disabled(date <= .now)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

private struct AssignmentEditor: View {
    let item: Todo
    @Environment(\.dismiss) private var dismiss
    @Environment(OrganizerSession.self) private var session: OrganizerSession?

    private var members: [FamilyMember] {
        (session?.users ?? []).filter { member in
            guard let list = item.list else { return true }
            return list.ownerUID == member.uid || list.memberUIDs.contains(member.uid)
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section(item.title) {
                    option("Unassigned", uid: nil)
                    ForEach(members) { member in
                        option(member.email, uid: member.uid)
                    }
                }
            }
            .navigationTitle("Assign to")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func option(_ title: String, uid: String?) -> some View {
        Button {
            item.assignedTo = uid
            dismiss()
        } label: {
            HStack {
                Text(title)
                Spacer()
                if item.assignedTo == uid { Image(systemName: "checkmark") }
            }
        }
    }
}
#endif
