import SwiftUI
import SwiftData
#if os(iOS)
import GoogleSignIn
#endif

@main struct MyApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(PushNotifications.self) private var notifications
    #endif

    var body: some Scene {
        WindowGroup {
            #if os(iOS)
            LoginView()
                .onOpenURL { _ = GIDSignIn.sharedInstance.handle($0) }
            #else
            ContentView()
                .modelContainer(for: [TodoList.self, Todo.self])
            #endif
        }
    }
}
