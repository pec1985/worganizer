#if os(iOS)
import Combine
import FirebaseCore
import FirebaseMessaging
import UIKit
import UserNotifications

final class PushNotifications: NSObject, UIApplicationDelegate, ObservableObject {
    @Published private(set) var authorization: UNAuthorizationStatus?
    @Published private(set) var installationID: String?
    @Published private(set) var registrationFailed = false
    weak var session: OrganizerSession?

    var remindersEnabled: Bool {
        authorization == .authorized || authorization == .provisional || authorization == .ephemeral
    }

    private let center = UNUserNotificationCenter.current()

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        AppAuthentication.configure()
        center.delegate = self
        if !AppAuthentication.isLocal {
            Messaging.messaging().delegate = self
        }
        Task { await refreshAuthorization() }
        return true
    }

    func requestPermission() async {
        do {
            _ = try await center.requestAuthorization(options: [.alert, .sound, .badge])
            await refreshAuthorization()
        } catch {
            registrationFailed = true
        }
    }

    func refreshAuthorization() async {
        let status = await center.notificationSettings().authorizationStatus
        guard authorization != status else { return }
        authorization = status
        // Silent updates can register with APNs independently of alert permission.
        if installationID == nil { register() }
    }

    func register() {
        registrationFailed = false
        guard !AppAuthentication.isLocal else { return }
        UIApplication.shared.registerForRemoteNotifications()
    }

    func scheduleLocalReminders(_ items: [SyncItem], uid: String) async {
        guard AppAuthentication.isLocal else { return }
        let pending = await center.pendingNotificationRequests()
        center.removePendingNotificationRequests(withIdentifiers: pending.map(\.identifier).filter { $0.hasPrefix("local-week-") })
        guard authorization == .authorized || authorization == .provisional || authorization == .ephemeral else { return }
        for item in items where !item.completed && (item.assignedTo ?? item.createdBy) == uid {
            guard let date = item.remindAt, date > .now else { continue }
            let content = UNMutableNotificationContent()
            content.title = "Worganizer"
            content.body = item.title
            content.sound = .default
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: date.timeIntervalSinceNow, repeats: false)
            let request = UNNotificationRequest(identifier: "local-week-" + item.id.uuidString, content: content, trigger: trigger)
            do {
                try await center.add(request)
            } catch {
                registrationFailed = true
            }
        }
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        // SwiftUI forwards the APNs token explicitly because delegate swizzling is disabled.
        let messaging = Messaging.messaging()
        messaging.apnsToken = deviceToken
        Task {
            do {
                try await messaging.register()
            } catch {
                registrationFailed = true
            }
        }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        registrationFailed = true
    }

    nonisolated func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        guard userInfo["type"] as? String == "organizer-changed" else { return .noData }
        return await refreshOrganizer()
    }

    private func refreshOrganizer() async -> UIBackgroundFetchResult {
        guard let session else { return .noData }
        do {
            return try await session.refreshIfChanged() ? .newData : .noData
        } catch {
            return .failed
        }
    }
}

extension PushNotifications: MessagingDelegate {
    nonisolated func messaging(_ messaging: Messaging, didReceiveRegistration installationID: String?) {
        Task { @MainActor in
            self.installationID = installationID
            registrationFailed = installationID == nil
        }
    }
}

extension PushNotifications: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound, .badge]
    }
}
#endif
