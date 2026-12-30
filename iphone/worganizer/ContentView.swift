import SwiftData
import SwiftUI

struct ContentView: View {
    @Environment(\.modelContext) private var context
    @Query(sort: \TodoList.createdAt) private var lists: [TodoList]
    #if os(iOS)
    @Query private var items: [Todo]
    @Environment(OrganizerSession.self) private var session: OrganizerSession?
    @EnvironmentObject private var notifications: PushNotifications
    @Environment(\.scenePhase) private var scenePhase
    #endif

    var body: some View {
        TabView {
            Tab("Week", systemImage: "calendar") {
                NavigationStack {
                    WeekView()
                }
            }
            Tab("Lists", systemImage: "list.bullet") {
                NavigationStack {
                    ListsView(lists: lists)
                }
            }
            Tab("Settings", systemImage: "gearshape") {
                NavigationStack {
                    SettingsView(lists: lists)
                }
            }
        }
        .onAppear {
            #if os(iOS)
            guard session == nil else { return }
            #endif
            if lists.isEmpty {
                context.insert(TodoList(name: "Shopping", access: .personal))
            }
        }
        #if os(iOS)
        .onChange(of: LocalState(items: items, lists: lists, owner: session?.uid ?? "", baseline: nil)) {
            session?.scheduleSave()
        }
        .task(id: scenePhase) {
            guard scenePhase == .active, let session else { return }
            await notifications.refreshAuthorization()
            await session.sync(refresh: true)
            while !Task.isCancelled && !session.signedOut {
                do {
                    try await Task.sleep(for: .seconds(2))
                    _ = try await session.refreshIfChanged()
                } catch {
                    // Retry after a transient connection failure while the app stays open.
                    try? await Task.sleep(for: .seconds(5))
                }
            }
        }
        .task(id: notifications.installationID) {
            await session?.setDevice(notifications.installationID, reminders: notifications.remindersEnabled)
        }
        .onChange(of: notifications.remindersEnabled) {
            Task { await session?.setDevice(notifications.installationID, reminders: notifications.remindersEnabled) }
        }
        .task(id: localReminders) {
            if let session {
                await notifications.scheduleLocalReminders(localReminders, uid: session.uid)
            }
        }
        .onChange(of: notifications.authorization) {
            if let session {
                Task { await notifications.scheduleLocalReminders(localReminders, uid: session.uid) }
            }
        }
        .onDisappear {
            if AppAuthentication.isLocal {
                Task { await notifications.scheduleLocalReminders([], uid: "") }
            }
        }
        .safeAreaInset(edge: .top) {
            if let session, let error = session.error {
                HStack {
                    Text(error).font(.footnote)
                    Spacer()
                    Button("Retry") {
                        Task {
                            await session.sync(refresh: true)
                            await session.setDevice(notifications.installationID, reminders: notifications.remindersEnabled)
                        }
                    }
                }
                .padding()
                .background(.regularMaterial)
            }
        }
        #endif
    }

    #if os(iOS)
    private var localReminders: [SyncItem] {
        guard AppAuthentication.isLocal, let session else { return [] }
        return items.filter { $0.day != nil && $0.remindAt != nil }.map { SyncItem($0, owner: session.uid) }
    }
    #endif
}

private struct WeekView: View {
    @Query(filter: #Predicate<Todo> { $0.list == nil })
    private var items: [Todo]
    #if os(iOS)
    @Environment(OrganizerSession.self) private var session: OrganizerSession?
    #endif

    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.firstWeekday = 2
        #if os(iOS)
        calendar.timeZone = session?.weekTimeZone ?? .current
        #endif
        return calendar
    }

    private var weekDate: Date {
        #if os(iOS)
        // The family week can roll over on Sunday evening, before calendar Monday.
        if let rollover = session?.nextRollover { return rollover }
        #endif
        return .now
    }

    var body: some View {
        let calendar = self.calendar
        let monday = calendar.dateInterval(of: .weekOfYear, for: weekDate)?.start
        ScrollView {
            VStack(spacing: 16) {
                ForEach(Array(Weekday.allCases.enumerated()), id: \.element) { index, day in
                    let date = day == .backlog ? nil : monday.flatMap {
                        calendar.date(byAdding: .day, value: index, to: $0)
                    }
                    ChecklistSection(title: day.rawValue, items: items.filter { $0.day == day },
                                     day: day, date: date)
                }
            }
            #if os(iOS)
            .reorderItems(items, timeZone: session?.weekTimeZone ?? .current)
            #else
            .reorderItems(items)
            #endif
            .padding()
        }
        .scrollDismissesKeyboard(.interactively)
        .environment(\.timeZone, calendar.timeZone)
        #if os(iOS)
        .refreshable { await session?.sync(refresh: true) }
        #endif
        .navigationTitle("Week")
    }
}

private struct ListsView: View {
    let lists: [TodoList]
    @State private var selectedListID: UUID?

    var body: some View {
        if let list = lists.first(where: { $0.syncID == selectedListID }) ?? lists.first {
            ListView(list: list)
                .toolbar {
                    if lists.count > 1 {
                        Menu("Choose list", systemImage: "list.bullet") {
                            ForEach(lists) { option in
                                Button {
                                    selectedListID = option.syncID
                                } label: {
                                    Label(option.name, systemImage: option == list ? "checkmark" : option.access.icon)
                                }
                            }
                        }
                    }
                }
        }
    }
}

private struct ListView: View {
    let list: TodoList
    #if os(iOS)
    @Environment(OrganizerSession.self) private var session: OrganizerSession?
    #endif

    var body: some View {
        ScrollView {
            ChecklistSection(
                title: list.access.rawValue,
                items: list.items,
                list: list
            )
            .reorderItems(list.items)
            .id(list.persistentModelID)
            .padding()
        }
        .scrollDismissesKeyboard(.interactively)
        #if os(iOS)
        .refreshable { await session?.sync(refresh: true) }
        #endif
        .navigationTitle(list.name)
    }
}

#if os(iOS)
enum AssignmentColor: String, CaseIterable {
    case standard = "default"
    case blue, green, orange, pink, purple, red, teal, yellow

    var color: Color? {
        switch self {
        case .standard: nil
        case .blue: .blue
        case .green: readableColor(light: 0x008044, dark: .systemGreen)
        case .orange: readableColor(light: 0xB65400, dark: .systemOrange)
        case .pink: .pink
        case .purple: .purple
        case .red: .red
        case .teal: readableColor(light: 0x007787, dark: .systemTeal)
        case .yellow: readableColor(light: 0x967000, dark: .systemYellow)
        }
    }

    private func readableColor(light: Int, dark: UIColor) -> Color {
        Color(uiColor: UIColor { traits in
            if traits.userInterfaceStyle == .dark { return dark }
            return UIColor(red: CGFloat(light >> 16) / 255,
                           green: CGFloat((light >> 8) & 255) / 255,
                           blue: CGFloat(light & 255) / 255, alpha: 1)
        })
    }
}
#endif

private struct SettingsView: View {
    let lists: [TodoList]
    @State private var creatingList = false
    #if os(iOS)
    @Environment(OrganizerSession.self) private var session: OrganizerSession?
    #endif

    var body: some View {
        List {
            #if os(iOS)
            if let session {
                Section("Account") {
                    Text(session.email)
                    Picker("Week assignment color", selection: Binding(
                        get: { session.assignmentColor(for: session.uid) },
                        set: { session.setAssignmentColor($0) }
                    )) {
                        ForEach(AssignmentColor.allCases, id: \.self) { option in
                            HStack {
                                Circle()
                                    .fill(option.color ?? .secondary)
                                    .frame(width: 14, height: 14)
                                Text(option.rawValue.capitalized)
                            }
                            .tag(option)
                        }
                    }
                    .pickerStyle(.navigationLink)
                    Button("Sign out", role: .destructive) {
                        Task { await session.signOut() }
                    }
                }
            }
            NotificationSettings()
            #endif
            Section("To-do lists") {
                ForEach(lists) { list in
                    NavigationLink {
                        ListView(list: list)
                    } label: {
                        Label(list.name, systemImage: list.access.icon)
                    }
                }
                Button("New list", systemImage: "plus") {
                    creatingList = true
                }
            }
        }
        .navigationTitle("Settings")
        .sheet(isPresented: $creatingList) {
            NewListView()
        }
    }
}

private extension ListAccess {
    var icon: String {
        self == .shared ? "person.2" : "lock"
    }
}

private struct NewListView: View {
    @Environment(\.modelContext) private var context
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var access = ListAccess.personal
    #if os(iOS)
    @Environment(OrganizerSession.self) private var session: OrganizerSession?
    #endif
    @FocusState private var focused: Bool

    private var trimmedName: String {
        name.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        NavigationStack {
            Form {
                TextField("List name", text: $name)
                    .focused($focused)
                Picker("Access", selection: $access) {
                    ForEach(ListAccess.allCases, id: \.self) { option in
                        Text(option.rawValue).tag(option)
                    }
                }
                .pickerStyle(.segmented)
                if access == .shared {
                    Text("Everyone in your family can see and edit this list.")
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("New list")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        let list = TodoList(name: trimmedName, access: access)
                        #if os(iOS)
                        list.ownerUID = session?.uid
                        #endif
                        context.insert(list)
                        dismiss()
                    }
                    .disabled(trimmedName.isEmpty)
                }
            }
            .onAppear { focused = true }
        }
    }
}

#Preview {
    ContentView()
        .modelContainer(for: [TodoList.self, Todo.self], inMemory: true)
        #if os(iOS)
        .environmentObject(PushNotifications())
        #endif
}
