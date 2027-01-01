import XCTest
@testable import EchoField

final class CaptureTests: XCTestCase {
    private let owner = CaptureAccount(authority: "https://echo.example", organizationID: "o",
                                       principalID: "p", membershipID: "m")
    private let other = CaptureAccount(authority: "https://echo.example", organizationID: "o",
                                       principalID: "q", membershipID: "n")

    func testReviewRequiresEvidenceAndRejectsApprovalIDsOnReceipts() throws {
        let id = UUID().uuidString
        func validate(_ kind: DocumentPreview.Kind, _ revision: String?, _ lines: [String]) throws {
            try DocumentPreview(kind: kind, title: "Delivery", detail: "Review", id: revision,
                                fields: nil, lines: lines, choices: nil).validate()
        }
        try validate(.draft, id, ["Usable · 0 → 3"])
        try validate(.saved, nil, ["Usable · 3"])
        XCTAssertThrowsError(try validate(.saved, nil, []))
        XCTAssertThrowsError(try validate(.draft, id, ["   "]))
        XCTAssertThrowsError(try validate(.saved, id, ["Usable · 3"]))
        XCTAssertThrowsError(try validate(.draft, nil, ["Usable · 0 → 3"]))
        XCTAssertThrowsError(try validate(.form, id, []))
    }

    func testPrivateUpdateIntentSurvivesRelaunch() throws {
        let location = temporaryOutbox()
        defer { try? FileManager.default.removeItem(at: location.deletingLastPathComponent()) }
        var capture = try Capture(text: "Delivery", account: owner, destination: .onlyMe)
        capture.requestsReview = true
        var outbox = Outbox()
        outbox.captures.append(capture)
        try outbox.write(to: location)
        let reopened = try Outbox.read(from: location)
        XCTAssertEqual(reopened.captures(for: owner).first?.requestsReview, true)
        XCTAssertTrue(reopened.captures(for: other).isEmpty)
    }

    func testSaveReloadAndConfirmOnlyMatchingReceipt() throws {
        let location = temporaryOutbox()
        defer { try? FileManager.default.removeItem(at: location.deletingLastPathComponent()) }
        var outbox = try Outbox.read(from: location)
        let project = ProjectChoice(id: "prj_173204b6-3dc1-481d-b131-0026ef251242", name: "Survey")
        let capture = try Capture(text: "Check valve 🧰\nPressure steady.  ", account: owner, destination: .project(project))
        outbox.captures.append(capture)
        outbox.replaceProjects([project], for: owner)
        try outbox.write(to: location)

        outbox = try Outbox.read(from: location)
        var queued = try XCTUnwrap(outbox.captures(for: owner, pendingOnly: true).first)
        XCTAssertEqual(queued.capturedAt, capture.capturedAt)
        XCTAssertEqual(queued.requestBody, capture.requestBody)
        XCTAssertEqual(queued.text, capture.text)
        XCTAssertEqual(outbox.projects(for: owner), [project])
        XCTAssertTrue(outbox.projects(for: other).isEmpty)
        XCTAssertTrue(outbox.captures(for: other, pendingOnly: true).isEmpty)
        XCTAssertNotNil(capture.id.range(of: #"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"#,
                                         options: .regularExpression))

        XCTAssertThrowsError(try queued.confirm(receipt(for: queued, id: UUID().uuidString.lowercased())))
        XCTAssertThrowsError(try queued.confirm(receipt(for: queued, audience: Destination.onlyMe.audience)))
        XCTAssertTrue(queued.isPending)
        try queued.confirm(receipt(for: queued))
        XCTAssertFalse(queued.isPending)
        outbox.captures[0] = queued
        try outbox.write(to: location)
        let reopened = try Outbox.read(from: location)
        XCTAssertTrue(reopened.captures(for: owner, pendingOnly: true).isEmpty)
        XCTAssertEqual(reopened.captures(for: owner).first?.requestBody, capture.requestBody)
    }

    func testLastDestinationIsRememberedForItsAccountOnly() throws {
        let location = temporaryOutbox()
        defer { try? FileManager.default.removeItem(at: location.deletingLastPathComponent()) }
        let survey = ProjectChoice(id: "prj_173204b6-3dc1-481d-b131-0026ef251242", name: "Survey")
        var outbox = Outbox()
        outbox.remember(.onlyMe, for: owner)
        outbox.replaceProjects([survey], for: owner)
        outbox.remember(.project(survey), for: owner)
        try outbox.write(to: location)

        var reopened = try Outbox.read(from: location)
        XCTAssertEqual(reopened.destination(for: owner), .project(survey))
        XCTAssertEqual(reopened.projects(for: owner), [survey])
        XCTAssertNil(reopened.destination(for: other))

        let renamed = ProjectChoice(id: survey.id, name: "Site survey")
        reopened.replaceProjects([renamed], for: owner)
        XCTAssertEqual(reopened.destination(for: owner), .project(renamed))
        reopened.replaceProjects([], for: owner)
        XCTAssertNil(reopened.destination(for: owner))
        reopened.remember(.onlyMe, for: owner)
        reopened.replaceProjects([survey], for: owner)
        XCTAssertEqual(reopened.destination(for: owner), .onlyMe)
    }

    func testReadsAnOutboxWrittenBeforeDestinationsWereRemembered() throws {
        let location = temporaryOutbox()
        defer { try? FileManager.default.removeItem(at: location.deletingLastPathComponent()) }
        try FileManager.default.createDirectory(at: location.deletingLastPathComponent(), withIntermediateDirectories: true)
        let account = #"{"authority":"https://echo.example","organizationID":"o","principalID":"p","membershipID":"m"}"#
        let project = #"{"id":"prj_173204b6-3dc1-481d-b131-0026ef251242","name":"Survey"}"#
        try Data("""
        {"version":1,
         "captures":[{"id":"4c9d7550-4f15-4a0f-9f51-dc71fd68c05a","capturedAt":820273771.916661,"account":\(account),
                      "destination":{"project":{"_0":\(project)}},"text":"Old","requestBody":"e30=","delivery":{"queued":{}}}],
         "projectLists":[{"account":\(account),"choices":[\(project)]}]}
        """.utf8).write(to: location)

        let outbox = try Outbox.read(from: location)
        XCTAssertEqual(outbox.captures(for: owner, pendingOnly: true).map(\.text), ["Old"])
        XCTAssertEqual(outbox.projects(for: owner).map(\.name), ["Survey"])
        XCTAssertNil(outbox.destination(for: owner))
    }

    func testListShowsTodayAndWhatIsStillPendingOldestFirst() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        let midnight = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 29)))
        func capture(_ text: String, minutesAfterMidnight minutes: Double, sent: Bool) throws -> Capture {
            var capture = try Capture(text: text, account: owner, destination: .onlyMe,
                                      capturedAt: midnight.addingTimeInterval(minutes * 60))
            if sent { try capture.confirm(receipt(for: capture)) }
            return capture
        }
        let captures = [try capture("Late today", minutesAfterMidnight: 23 * 60, sent: false),
                        try capture("Early today", minutesAfterMidnight: 1, sent: true),
                        try capture("Yesterday, pending", minutesAfterMidnight: -1, sent: false),
                        try capture("Yesterday, sent", minutesAfterMidnight: -2, sent: true),
                        try capture("Last week, pending", minutesAfterMidnight: -7 * 24 * 60, sent: false)]

        XCTAssertEqual(capturesToShow(captures, on: midnight.addingTimeInterval(12 * 60 * 60), in: calendar).map(\.text),
                       ["Last week, pending", "Yesterday, pending", "Early today", "Late today"])
    }

    func testStripShowsOnlyWithNotesToRetryAndNothingElseGoingOn() {
        let hold = Hold(began: Date(timeIntervalSinceReferenceDate: 0))
        func shows(_ notes: Int = 1, _ phase: TalkPhase = .idle, isTyping: Bool = false, needsSignIn: Bool = false) -> Bool {
            showsRetryStrip(notes: notes, during: phase, isTyping: isTyping, needsSignIn: needsSignIn)
        }
        XCTAssertTrue(shows())
        XCTAssertTrue(shows(1, .hint(.cancelled)))
        XCTAssertTrue(shows(1, .sent(captureID: "note")))
        XCTAssertFalse(shows(0))
        XCTAssertFalse(shows(1, .holding(hold)))
        XCTAssertFalse(shows(1, .finishing(hold)))
        XCTAssertFalse(shows(isTyping: true))
        XCTAssertFalse(shows(needsSignIn: true))
    }

    func testNotesOnTheirFirstSendAreNotCounted() throws {
        let first = try note(minute: 1)
        let second = try note(minute: 2)
        XCTAssertEqual(notesToRetry([first], firstSends: [first.id]), 0)
        XCTAssertEqual(notesToRetry([second, first], firstSends: [first.id, second.id]), 0)
    }

    func testEverySavedNoteIsCountedWhetherOrNotItWasTried() throws {
        let tried = try note(minute: 1, failed: .unconfirmed)
        let untried = try note(minute: 2)
        XCTAssertEqual(notesToRetry([untried, tried], firstSends: []), 2)
    }

    func testAnotherNoteLeavesTheCountAloneUntilItsSendFails() throws {
        let tried = try note(minute: 1, failed: .unconfirmed)
        let untried = try note(minute: 2)
        let fresh = try note(minute: 3)
        XCTAssertEqual(notesToRetry([fresh, untried, tried], firstSends: [fresh.id]), 2)
        XCTAssertEqual(notesToRetry([fresh, untried, tried], firstSends: []), 3)
    }

    func testRetryCountsDownAsEachNoteIsConfirmed() throws {
        for firstSends in [[], [try note(minute: 3)]] {
            var tried = try note(minute: 1, failed: .unconfirmed)
            var untried = try note(minute: 2)
            let ids = Set(firstSends.map(\.id))
            XCTAssertEqual(notesToRetry(firstSends + [untried, tried], firstSends: ids), 2)
            try tried.confirm(receipt(for: tried))
            XCTAssertEqual(notesToRetry(firstSends + [untried, tried], firstSends: ids), 1)
            try untried.confirm(receipt(for: untried))
            XCTAssertEqual(notesToRetry(firstSends + [untried, tried], firstSends: ids), 0)
        }
    }

    private func note(minute: Double, failed reason: Capture.PendingReason? = nil) throws -> Capture {
        var note = try Capture(text: "Gate is open.", account: owner, destination: .onlyMe,
                               capturedAt: Date(timeIntervalSinceReferenceDate: minute * 60))
        if let reason { XCTAssertTrue(note.recordFailure(reason)) }
        return note
    }

    func testOnlyMeIsEncodedExplicitly() throws {
        let capture = try Capture(text: "Private", account: owner, destination: .onlyMe)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: capture.requestBody) as? [String: Any])
        XCTAssertEqual(payload["schema_version"] as? Int, 3)
        XCTAssertEqual(payload["association_project_ids"] as? [String], [])
        XCTAssertEqual(payload["audience"] as? [String: String], ["kind": "only_me"])
        XCTAssertEqual(payload["request_id"] as? String, capture.id)
    }

    func testUploadTitleCountsWholeCharactersIncludingEllipsis() throws {
        let token = String(repeating: "👩🏽‍🔧", count: 79)
        XCTAssertEqual(try uploadTitle(token + "!"), token + "!")
        XCTAssertEqual(try uploadTitle(token + " A"), token + "…")
        XCTAssertEqual(try uploadTitle(token + "AB"), "Field note…")
    }

    func testUploadTitleOmitsPartialAmountsAndWords() throws {
        let prefix = String(repeating: "a", count: 77)
        XCTAssertEqual(try uploadTitle(prefix + " $275 credit"), prefix + "…")
        XCTAssertEqual(try uploadTitle(prefix + " repair"), prefix + "…")
    }

    func testUploadTitleUsesOnlyFirstLineAndPreservesBody() throws {
        XCTAssertEqual(try uploadTitle("  \nCheck\tvalve  \r\nPressure steady.  "), "Check valve")
    }

    private func uploadTitle(_ text: String) throws -> String {
        let capture = try Capture(text: text, account: owner, destination: .onlyMe)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: capture.requestBody) as? [String: Any])
        XCTAssertEqual(payload["text"] as? String, text)
        return try XCTUnwrap(payload["title"] as? String)
    }

    func testTimestampAcceptsAuthorityMilliseconds() {
        for milliseconds in 0...999 {
            let date = "2026-12-19T12:34:56.\(String(format: "%03d", milliseconds))Z"
            XCTAssertNotNil(Authority.timestamp(date), date)
        }
        XCTAssertNil(Authority.timestamp("2026-12-19T12:34:56Z"))
        XCTAssertNil(Authority.timestamp("2026-02-30T12:34:56.000Z"))
    }

    func testRejectsEmptyAndOversizedCaptures() {
        for content in ["\n ", "some\u{00}text", String(repeating: "a", count: 1024 * 1024)] {
            XCTAssertThrowsError(try Capture(text: content, account: owner, destination: .onlyMe))
        }
    }

    private func temporaryOutbox() -> URL {
        FileManager.default.temporaryDirectory.appending(path: UUID().uuidString).appending(path: "outbox.json")
    }

    private func receipt(for capture: Capture, id: String? = nil, audience: UploadAudience? = nil) -> UploadReceipt {
        UploadReceipt(schema_version: 3, kind: "echo-person-update-receipt-v3", state: "received",
                      request_id: id ?? capture.id, context_id: "ctx_" + String(repeating: "a", count: 64),
                      received_at: "2026-12-19T12:34:56.789Z", association_project_ids: capture.destination.projectIDs,
                      audience: audience ?? capture.destination.audience)
    }
}
