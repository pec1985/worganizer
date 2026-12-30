#if os(iOS)
import FirebaseAuth
import FirebaseCore
import GoogleSignIn
import GoogleSignInSwift
import SwiftData
import SwiftUI
import UIKit

struct LoginView: View {
    @EnvironmentObject private var notifications: PushNotifications
    @State private var session: OrganizerSession?
    @State private var working = true
    @State private var error: String?

    var body: some View {
        Group {
            if let session {
                ContentView()
                    .modelContainer(session.container)
                    .environment(session)
                    .id(session.uid)
                    .onChange(of: session.signedOut) {
                        if session.signedOut { self.session = nil }
                    }
            } else {
                VStack(spacing: 20) {
                    Image("WorganizerLogo")
                        .resizable()
                        .frame(width: 80, height: 80)
                        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .accessibilityHidden(true)
                    Text("Worganizer")
                        .font(.largeTitle.bold())
                    if AppAuthentication.isLocal {
                        #if DEBUG && targetEnvironment(simulator)
                        Text("Local test accounts").foregroundStyle(.secondary)
                        ForEach(["Alpha", "Bravo"], id: \.self) { name in
                            Button(name) {
                                Task { await signInLocally(name) }
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.large)
                            .disabled(working)
                        }
                        #endif
                    } else {
                        Text("Sign in with your family’s Google account.")
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                        GoogleSignInButton(style: .wide) {
                            Task { await signIn() }
                        }
                        .frame(maxWidth: 280)
                        .disabled(working)
                    }
                    if working {
                        ProgressView()
                    } else if let error {
                        Text(error).font(.footnote).foregroundStyle(.red)
                    }
                }
                .padding(32)
            }
        }
        .task {
            if let user = AppAuthentication.auth.currentUser {
                await open(user)
            }
            working = false
        }
    }

    private func signIn() async {
        guard !working else { return }
        working = true
        error = nil
        defer { working = false }
        guard let clientID = FirebaseApp.app()?.options.clientID,
              let presenter = UIApplication.shared.connectedScenes
                .compactMap({ ($0 as? UIWindowScene)?.keyWindow?.rootViewController }).first else {
            error = "Google sign-in is unavailable."
            return
        }
        let google = GIDSignIn.sharedInstance
        google.configuration = GIDConfiguration(clientID: clientID)
        do {
            let result = try await google.signIn(withPresenting: presenter)
            guard let token = result.user.idToken?.tokenString else {
                error = "Google didn’t return a sign-in token."
                return
            }
            let credential = GoogleAuthProvider.credential(
                withIDToken: token, accessToken: result.user.accessToken.tokenString
            )
            let signedIn = try await AppAuthentication.auth.signIn(with: credential)
            await open(signedIn.user)
        } catch let failure as NSError {
            if failure.domain != kGIDSignInErrorDomain || failure.code != GIDSignInError.canceled.rawValue {
                error = failure.localizedDescription
            }
        }
    }

    #if DEBUG && targetEnvironment(simulator)
    private func signInLocally(_ name: String) async {
        working = true
        error = nil
        defer { working = false }
        let uid = name.lowercased()
        let profile = ["sub": uid, "name": name, "email": uid + "@example.test", "email_verified": true] as [String: Any]
        do {
            let data = try JSONSerialization.data(withJSONObject: profile)
            let credential = GoogleAuthProvider.credential(withIDToken: String(decoding: data, as: UTF8.self), accessToken: "")
            let signedIn = try await AppAuthentication.auth.signIn(with: credential)
            await open(signedIn.user)
        } catch {
            self.error = error.localizedDescription
        }
    }
    #endif

    private func open(_ user: FirebaseAuth.User) async {
        do {
            let account = try OrganizerSession(user: user)
            try await account.connect()
            notifications.session = account
            session = account
            error = nil
        } catch let failure {
            error = failure.localizedDescription
            if case APIError.forbidden = failure {
                try? AppAuthentication.auth.signOut()
                if !AppAuthentication.isLocal { GIDSignIn.sharedInstance.signOut() }
            }
        }
    }
}
#endif
