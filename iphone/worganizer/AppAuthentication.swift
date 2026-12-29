#if os(iOS)
import FirebaseAuth
import FirebaseCore
import Foundation

enum AppAuthentication {
    static var isLocal: Bool {
        #if DEBUG && targetEnvironment(simulator)
        ProcessInfo.processInfo.arguments.contains("--local")
        #else
        false
        #endif
    }

    static var auth: Auth {
        guard isLocal, let app = FirebaseApp.app(name: "local") else { return Auth.auth() }
        return Auth.auth(app: app)
    }

    static func configure() {
        FirebaseApp.configure()
        #if DEBUG && targetEnvironment(simulator)
        if isLocal, let options = FirebaseApp.app()?.options {
            FirebaseApp.configure(name: "local", options: options)
            auth.useEmulator(withHost: "127.0.0.1", port: 9099)
        }
        #endif
    }
}
#endif
