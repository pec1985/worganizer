import Foundation
import Network
import SwiftData
import XCTest
@testable import worganizer

final class TokenRefreshTests: XCTestCase {
    @MainActor
    func testRejectedSnapshotRenewsTokenBeforeReconnecting() async throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let websocket = NWProtocolWebSocket.Options()
        websocket.setClientRequestHandler(.global()) { _, headers in
            let token = headers.first { $0.name.lowercased() == "authorization" }?.value
            return .init(status: token == "Bearer renewed" ? .accept : .reject, subprotocol: nil)
        }
        parameters.defaultProtocolStack.applicationProtocols.insert(websocket, at: 0)
        let listener = try NWListener(using: parameters)
        let ready = XCTestExpectation(description: "Local WebSocket listener ready")
        listener.stateUpdateHandler = { state in
            if case .ready = state { ready.fulfill() }
        }
        listener.newConnectionHandler = { connection in
            connection.start(queue: .global())
            connection.receiveMessage { _, _, _, _ in connection.cancel() }
        }
        listener.start(queue: .global())
        defer { listener.cancel() }
        await fulfillment(of: [ready], timeout: 5)
        let port = try XCTUnwrap(listener.port)

        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SnapshotProtocol.self]
        let delegate = SocketDelegate()
        let transport = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        defer { transport.invalidateAndCancel() }
        var refreshes: [Bool] = []
        let url = URL(string: "http://127.0.0.1:\(port.rawValue)")!
        let api = OrganizerAPI(baseURL: url, session: transport) { force in
            refreshes.append(force)
            return force ? "renewed" : "cached"
        }
        let session = try OrganizerSession(uid: "alpha", email: "alpha@example.test", api: api,
                                           config: ModelConfiguration(isStoredInMemoryOnly: true))
        let observer = Task { await session.observeChanges() }
        await fulfillment(of: [delegate.connected], timeout: 5)
        observer.cancel()
        await observer.value

        XCTAssertEqual(refreshes, [false, true, true])
        XCTAssertEqual(session.users.map(\.uid), ["alpha"])
        XCTAssertNil(session.error)
    }

    private final class SocketDelegate: NSObject, URLSessionWebSocketDelegate {
        let connected = XCTestExpectation(description: "WebSocket uses the renewed token")

        func urlSession(_ session: URLSession, webSocketTask socket: URLSessionWebSocketTask,
                        didOpenWithProtocol protocolName: String?) {
            XCTAssertEqual(socket.originalRequest?.url?.path, "/v1/changes")
            XCTAssertEqual(socket.originalRequest?.value(forHTTPHeaderField: "Authorization"), "Bearer renewed")
            connected.fulfill()
        }

        func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {}

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            if let error, (error as NSError).code != NSURLErrorCancelled {
                XCTFail(error.localizedDescription)
            }
        }
    }
    private final class SnapshotProtocol: URLProtocol {
        override class func canInit(with request: URLRequest) -> Bool {
            request.url?.path == "/v1/sync"
        }

        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

        override func startLoading() {
            let authorized = request.value(forHTTPHeaderField: "Authorization") == "Bearer renewed"
            let response = HTTPURLResponse(url: request.url!, statusCode: authorized ? 200 : 401,
                                           httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            if authorized {
                let snapshot = """
                {"uid":"alpha","users":[{"uid":"alpha","email":"alpha@example.test"}],
                 "week":{"revision":1,"items":[]},"lists":[]}
                """
                client?.urlProtocol(self, didLoad: Data(snapshot.utf8))
            }
            client?.urlProtocolDidFinishLoading(self)
        }

        override func stopLoading() {}
    }
}
