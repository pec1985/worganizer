import SwiftData
import SwiftUI
import UIKit
import XCTest
@testable import worganizer

@MainActor
final class ChecklistEditorTests: XCTestCase {
    func testEmptyEditorSurvivesEchoAndAcceptsReplacement() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [WeekProtocol.self]
        var echo = false
        let api = OrganizerAPI(baseURL: URL(string: "https://example.test")!,
                               session: URLSession(configuration: config)) { _ in
            echo ? "echo" : "initial"
        }
        let session = try OrganizerSession(uid: "alpha", email: "alpha@example.test", api: api,
                                           config: ModelConfiguration(isStoredInMemoryOnly: true))
        try await session.connect()
        let context = session.container.mainContext
        let items = try context.fetch(FetchDescriptor<Todo>()).sorted(by: Todo.ordered)
        let item = try XCTUnwrap(items.last)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: WeekChecklist().modelContainer(session.container))
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        host.view.layoutIfNeeded()
        let editor = try XCTUnwrap(host.view.editor(for: item))
        XCTAssertTrue(editor.becomeFirstResponder())
        editor.selectedRange = NSRange(location: 0, length: editor.text.utf16.count)
        editor.deleteBackward()
        XCTAssertEqual(item.title, "")

        session.scheduleSave()
        try await Task.sleep(for: .milliseconds(550))
        await session.sync()
        let record = try XCTUnwrap(context.fetch(FetchDescriptor<SyncRecord>()).first)
        let saved = try JSONDecoder().decode(Snapshot.self, from: record.snapshot)
        XCTAssertEqual(saved.week.revision, 2)
        XCTAssertEqual(saved.week.items.map(\.id), [items[0].syncID])

        echo = true
        await session.sync(refresh: true)
        host.view.layoutIfNeeded()
        XCTAssertNil(session.error)
        XCTAssertTrue(try context.fetch(FetchDescriptor<Todo>()).contains { $0 === item })
        XCTAssertEqual(items[0].title, "Remote change")
        XCTAssertTrue(host.view.editor(for: item) === editor)
        XCTAssertTrue(editor.isFirstResponder)
        guard editor.isFirstResponder else { return }
        editor.insertText("Replacement")
        XCTAssertEqual(item.title, "Replacement")

        editor.selectedRange = NSRange(location: 0, length: editor.text.utf16.count)
        editor.deleteBackward()
        editor.deleteBackward()
        host.view.layoutIfNeeded()
        XCTAssertEqual(try context.fetchCount(FetchDescriptor<Todo>()), 1)

        let first = try XCTUnwrap(host.view.editor(for: items[0]))
        XCTAssertTrue(first.becomeFirstResponder())
        first.selectedRange = NSRange(location: 0, length: first.text.utf16.count)
        first.deleteBackward()
        XCTAssertTrue(first.resignFirstResponder())
        host.view.layoutIfNeeded()
        XCTAssertEqual(try context.fetchCount(FetchDescriptor<Todo>()), 0)
    }
}

private struct WeekChecklist: View {
    @Query private var items: [Todo]

    var body: some View {
        ChecklistSection(title: "Monday", items: items, day: .monday)
    }
}

private extension UIView {
    func editor(for item: Todo) -> RowTextView? {
        if let editor = self as? RowTextView, editor.editor?.item === item { return editor }
        return subviews.lazy.compactMap { $0.editor(for: item) }.first
    }
}

private final class WeekProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let echo = request.value(forHTTPHeaderField: "Authorization") == "Bearer echo"
        let first = """
        {"id":"00000000-0000-0000-0000-000000000001","title":"\(echo ? "Remote change" : "First")",
         "position":0,"completed":false,"day":"Monday","createdBy":"alpha"}
        """
        let second = """
        {"id":"00000000-0000-0000-0000-000000000002","title":"Second",
         "position":1,"completed":false,"day":"Monday","createdBy":"alpha"}
        """
        let snapshot = """
        {"uid":"alpha","users":[],"lists":[],"week":{
            "revision":\(echo ? 3 : 1),"items":[\(echo ? first : first + "," + second)]
        }}
        """
        let body = request.httpMethod == "PUT" ? #"{"revision":2}"# : snapshot
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
