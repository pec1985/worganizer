#if os(iOS)
import SwiftUI
import UIKit

struct NotificationSettings: View {
    @EnvironmentObject private var notifications: PushNotifications
    @Environment(OrganizerSession.self) private var session: OrganizerSession?
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Section("Notifications") {
            if notifications.registrationFailed {
                Button("Retry notification setup") {
                    if notifications.authorization == .notDetermined {
                        Task { await notifications.requestPermission() }
                    } else {
                        notifications.register()
                    }
                }
            } else if notifications.authorization == .notDetermined {
                Button("Enable notifications") {
                    Task { await notifications.requestPermission() }
                }
            } else if notifications.authorization == .denied {
                Button("Enable in iOS Settings", systemImage: "arrow.up.right") {
                    if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                        openURL(url)
                    }
                }
            } else if AppAuthentication.isLocal {
                Label("Local notifications enabled", systemImage: "bell.badge")
            } else if let id = notifications.installationID {
                if session?.registeredDevice == id {
                    Label("Notifications enabled", systemImage: "bell.badge")
                } else {
                    ProgressView("Registering this device")
                }
                #if DEBUG
                Button("Copy Firebase installation ID", systemImage: "doc.on.doc") {
                    UIPasteboard.general.string = id
                }
                #endif
            } else {
                ProgressView("Setting up notifications")
            }
        }
        .task(id: scenePhase) {
            if scenePhase == .active {
                await notifications.refreshAuthorization()
            }
        }
    }
}
#endif
