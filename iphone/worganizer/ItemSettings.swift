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
            if let day = item.day, day != .backlog {
                Button("Schedule notification", systemImage: "bell") { present(.reminder) }
            } else if item.remindAt != nil {
                Button("Remove notification", systemImage: "bell.slash", role: .destructive) {
                    item.remindAt = nil
                }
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
    @State private var time: Date
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var notifications: PushNotifications
    @Environment(OrganizerSession.self) private var session: OrganizerSession?

    init(item: Todo) {
        self.item = item
        _time = State(initialValue: item.remindAt ?? Date.now.addingTimeInterval(3600))
    }

    private var timeZone: TimeZone {
        session?.weekTimeZone ?? .current
    }

    var body: some View {
        let date = item.day?.reminderDate(at: time, in: timeZone,
                                          nextOccurrence: item.remindAt == time && time > .now)
        NavigationStack {
            Form {
                Section {
                    if let date {
                        LabeledContent("Day") {
                            Text(date, format: .dateTime.weekday(.wide).month().day())
                        }
                    }
                    DatePicker("Time", selection: Binding(
                        get: { date ?? time },
                        set: { time = $0 }
                    ), displayedComponents: .hourAndMinute)
                    if timeZone != .current {
                        LabeledContent("Time zone", value: timeZone.identifier)
                    }
                } header: {
                    Text(item.title)
                } footer: {
                    if item.day == .backlog {
                        Text("Move this task to a day to schedule a notification.")
                    } else if date == nil {
                        Text("Choose a different time for this day.")
                    } else if let date, date <= .now {
                        Text("Choose a future time.")
                    } else if item.completed {
                        Text("Completed items don’t send reminders.")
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
                        guard let date, date > .now else { return }
                        item.remindAt = date
                        dismiss()
                        if notifications.authorization == .notDetermined,
                           item.assignedTo == nil || item.assignedTo == session?.uid {
                            Task { await notifications.requestPermission() }
                        }
                    }
                    .disabled((date ?? .distantPast) <= .now)
                }
            }
        }
        .environment(\.timeZone, timeZone)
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
