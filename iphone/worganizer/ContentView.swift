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
            Tab("Shopping", systemImage: "cart") {
                NavigationStack {
                    ShoppingView(lists: lists)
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
            if scenePhase == .active {
                await notifications.refreshAuthorization()
                await session?.sync(refresh: true)
            }
        }
        .task(id: notifications.installationID) {
            await session?.setDevice(notifications.installationID)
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
                            await session.setDevice(notifications.installationID)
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

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                ForEach(Weekday.allCases, id: \.self) { day in
                    ChecklistSection(title: day.rawValue, items: items.filter { $0.day == day }, day: day)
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
        #if os(iOS)
        .refreshable { await session?.sync(refresh: true) }
        #endif
        .navigationTitle("Week")
    }
}

private struct ShoppingView: View {
    let lists: [TodoList]
    @State private var selectedList: TodoList?

    var body: some View {
        if let list = selectedList ?? lists.first {
            ListView(list: list)
                .toolbar {
                    if lists.count > 1 {
                        Menu("Choose list", systemImage: "list.bullet") {
                            ForEach(lists) { option in
                                Button {
                                    selectedList = option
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
    @State private var choosingMembers = false
    #endif

    var body: some View {
        ScrollView {
            #if os(iOS)
            if let session, list.ownerUID == session.uid, list.access == .shared, list.memberUIDs.isEmpty {
                Button("Choose who can see this list", systemImage: "person.badge.plus") {
                    choosingMembers = true
                }
                .sheet(isPresented: $choosingMembers) {
                    ListForm(list: list)
                }
            }
            #endif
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
        case .green: .green
        case .orange: .orange
        case .pink: .pink
        case .purple: .purple
        case .red: .red
        case .teal: .teal
        case .yellow: .yellow
        }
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
                            Label {
                                Text(option.rawValue.capitalized)
                            } icon: {
                                Image(systemName: "circle.fill").foregroundStyle(option.color ?? .secondary)
                            }
                            .tag(option)
                        }
                    }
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
            ListForm()
        }
    }
}

private extension ListAccess {
    var icon: String {
        self == .shared ? "person.2" : "lock"
    }
}

private struct ListForm: View {
    let list: TodoList?
    @Environment(\.modelContext) private var context
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var access: ListAccess
    #if os(iOS)
    @Environment(OrganizerSession.self) private var session: OrganizerSession?
    @State private var members = Set<String>()

    private var recipients: [FamilyMember] {
        (session?.users ?? []).filter { $0.uid != session?.uid }
    }
    #endif
    @FocusState private var focused: Bool

    init(list: TodoList? = nil) {
        self.list = list
        _access = State(initialValue: list?.access ?? .personal)
    }

    private var trimmedName: String {
        name.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var canSave: Bool {
        #if os(iOS)
        if access == .shared && members.isEmpty { return false }
        #endif
        return list != nil || !trimmedName.isEmpty
    }

    var body: some View {
        NavigationStack {
            Form {
                if list == nil {
                    TextField("List name", text: $name)
                        .focused($focused)
                    Picker("Access", selection: $access) {
                        ForEach(ListAccess.allCases, id: \.self) { option in
                            Text(option.rawValue).tag(option)
                        }
                    }
                    .pickerStyle(.segmented)
                }
                #if os(iOS)
                if access == .shared, session != nil {
                    Section("Share with") {
                        if recipients.isEmpty {
                            Text("Other family members will appear here after they sign in.")
                        }
                        ForEach(recipients) { member in
                            Toggle(member.email, isOn: Binding(
                                get: { members.contains(member.uid) },
                                set: { selected in
                                    if selected { members.insert(member.uid) }
                                    else { members.remove(member.uid) }
                                }
                            ))
                        }
                    }
                }
                #endif
            }
            .navigationTitle(list?.name ?? "New list")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(list == nil ? "Create" : "Share") {
                        #if os(iOS)
                        if let list {
                            list.memberUIDs = members.sorted()
                            dismiss()
                            return
                        }
                        #endif
                        let newList = TodoList(name: trimmedName, access: access)
                        #if os(iOS)
                        newList.ownerUID = session?.uid
                        if access == .shared { newList.memberUIDs = members.sorted() }
                        #endif
                        context.insert(newList)
                        dismiss()
                    }
                    .disabled(!canSave)
                }
            }
            .onAppear { focused = list == nil }
            #if os(iOS)
            .task(id: access) {
                guard access == .shared else { return }
                await session?.sync(refresh: true)
            }
            .onChange(of: recipients.map(\.uid), initial: true) { previous, current in
                if list == nil && (previous.isEmpty || previous == current) { members = Set(current) }
            }
            #endif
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
