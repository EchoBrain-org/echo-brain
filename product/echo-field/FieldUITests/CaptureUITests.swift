import XCTest

@MainActor
final class CaptureUITests: XCTestCase {
    private let origin = URL(string: "http://127.0.0.1:45710")!
    private let project = "prj_173204b6-3dc1-481d-b131-0026ef251242"

    func testProjectCaptureSurvivesOfflineRelaunchAndRequiresMatchingReceipt() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "drop_upload", person: "A", reset: true)

        let app = try launchSignedIn()
        XCTAssertTrue(app.buttons["talk"].isEnabled)
        XCTAssertTrue(app.buttons["type"].isEnabled)
        XCTAssertTrue(app.buttons["destination"].label.contains("Only me"))
        XCTAssertEqual(app.staticTexts["destinationVisibility"].label, "Only you can see these notes.")
        XCTAssertFalse(app.segmentedControls["captureMode"].exists)
        attachScreenshot("Private destination by default")
        chooseProject(app)
        XCTAssertEqual(app.staticTexts["destinationVisibility"].label, "Project members can see these notes.")
        attachScreenshot("Project selected")
        send("West access gate is open.", in: app)
        let status = app.staticTexts["captureStatus"]
        XCTAssertTrue(status.wait(for: \.label, toEqual: "Saved on this phone", timeout: 10))
        XCTAssertFalse(app.buttons["captureNextStep"].exists)
        XCTAssertTrue(app.buttons["retryPending"].waitForExistence(timeout: 15))

        _ = try await fixture(mode: "offline", person: "A")
        app.terminate()
        app.launch()
        XCTAssertTrue(status.wait(for: \.label, toEqual: "Saved on this phone", timeout: 10))
        XCTAssertTrue(app.staticTexts["West access gate is open."].exists)
        XCTAssertTrue(app.buttons["destination"].label.contains("Site Survey"))
        XCTAssertTrue(app.buttons["talk"].isEnabled)
        let reasons = app.staticTexts.matching(identifier: "captureReason")
        XCTAssertEqual(reasons.allElementsBoundByIndex.map(\.label), ["Delivery unconfirmed. Retry to check."])
        attachScreenshot("Pending after offline relaunch")
        let enabled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == true AND enabled == true"),
                                                object: app.buttons["retryPending"])
        XCTAssertEqual(XCTWaiter.wait(for: [enabled], timeout: 15), .completed)

        signOut(app)
        let before = try await fixture(mode: "offline", person: "B")
        XCTAssertFalse(before.isEmpty)
        try signIn(app, as: "B")
        XCTAssertFalse(app.staticTexts["West access gate is open."].exists)
        XCTAssertFalse(app.staticTexts["captureReason"].exists)
        XCTAssertFalse(app.buttons["retryPending"].exists)
        XCTAssertTrue(app.buttons["destination"].label.contains("Only me"))
        XCTAssertEqual(app.staticTexts["destinationVisibility"].label, "Only you can see these notes.")
        let underOtherAccount = try await fixture(mode: "offline", person: "B")
        XCTAssertEqual(before, underOtherAccount)
        signOut(app)
        _ = try await fixture(mode: "forbidden", person: "A")
        try signIn(app, as: "A")

        let retry = app.buttons["retryPending"]
        XCTAssertTrue(retry.waitForExistence(timeout: 10))
        tapWhenEnabled(retry)
        let reason = app.staticTexts["captureReason"]
        XCTAssertTrue(reason.wait(for: \.label, toEqual: "Destination unavailable. Check access and retry.", timeout: 10))
        app.terminate()
        app.launch()
        XCTAssertTrue(app.staticTexts["Saved on this phone"].waitForExistence(timeout: 10))
        XCTAssertEqual(reasons.allElementsBoundByIndex.map(\.label), ["Destination unavailable. Check access and retry."])
        attachScreenshot("Pending after destination refusal")

        _ = try await fixture(mode: "mismatch", person: "A")
        tapWhenEnabled(retry)
        XCTAssertTrue(reason.wait(for: \.label, toEqual: "Delivery unconfirmed. Retry to check.", timeout: 10))
        XCTAssertTrue(status.wait(for: \.label, toEqual: "Saved on this phone", timeout: 10))
        XCTAssertEqual(reasons.allElementsBoundByIndex.map(\.label), ["Delivery unconfirmed. Retry to check."])

        let pending = try await fixture(mode: "revoked", person: "A")
        tapWhenEnabled(retry)
        XCTAssertTrue(app.buttons["signIn"].waitForExistence(timeout: 10), app.staticTexts["fieldNotice"].label)
        XCTAssertTrue(app.staticTexts["fieldNotice"].label.contains("Sign in again to deliver"))
        let rejected = try await fixture(mode: "renew", person: "A")
        XCTAssertEqual(rejected.count, pending.count + 2)
        XCTAssertEqual(reasons.allElementsBoundByIndex.map(\.label), ["Delivery unconfirmed. Retry to check."])
        XCTAssertFalse(retry.exists)
        try signIn(app, as: "A")
        tapWhenEnabled(retry)
        XCTAssertTrue(status.wait(for: \.label, toEqual: "Sent", timeout: 10))
        XCTAssertTrue(status.isHittable)

        app.terminate()
        app.launch()
        XCTAssertTrue(status.wait(for: \.label, toEqual: "Sent", timeout: 10))
        XCTAssertTrue(status.isHittable)
        XCTAssertFalse(app.buttons["retryPending"].exists)
        XCTAssertFalse(app.staticTexts["captureReason"].exists)
        XCTAssertFalse(app.buttons["captureNextStep"].exists)
        attachScreenshot("Delivered after matching receipt")
        let attempts = try await fixture(mode: "deliver", person: "A")
        XCTAssertEqual(attempts.count, rejected.count + 2)
        XCTAssertEqual(Set(attempts).count, 1)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(attempts[0].utf8)) as? [String: Any])
        XCTAssertEqual(payload["text"] as? String, "West access gate is open.")
        XCTAssertEqual(payload["association_project_ids"] as? [String], [project])
        XCTAssertEqual(payload["audience"] as? [String: String], ["kind": "project", "project_id": project])
        XCTAssertNotNil(payload["request_id"] as? String)
    }

    func testPrivateVoiceReviewsAndApprovesOnPhone() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "deliver", person: "A", reset: true)
        let app = try launchSignedIn(spokenText: "Slip B-02, CP01 R-210, listed 4, counted 3, 0 damaged")
        XCTAssertTrue(app.buttons["destination"].label.contains("Only me"))
        XCTAssertFalse(app.segmentedControls["captureMode"].exists)
        app.buttons["talk"].press(forDuration: 2.5)
        let approve = app.buttons["approveDocument"]
        XCTAssertTrue(approve.waitForExistence(timeout: 20))
        XCTAssertTrue(approve.isHittable)
        XCTAssertTrue(app.staticTexts["Usable · 0 → 3"].exists)
        attachScreenshot("Proposed delivery")
        approve.tap()
        XCTAssertTrue(app.staticTexts["Saved and verified on disk"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Usable · 3"].exists)
        XCTAssertTrue(app.staticTexts["Needed · 7"].exists)
        XCTAssertFalse(approve.exists)
        attachScreenshot("Verified delivery")
    }

    func testTypedCorrectionUpdatesThePreviewBeforeApproval() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "deliver", person: "A", reset: true)
        let app = try launchSignedIn()
        send("Slip B-03, CP01 R-210, listed 4, counted 3, 0 damaged", in: app, button: "Preview")
        XCTAssertTrue(app.staticTexts["Usable · 0 → 3"].waitForExistence(timeout: 20))
        let increase = app.buttons["Increase Damaged"]
        XCTAssertFalse(app.buttons["Decrease Damaged"].isEnabled)
        XCTAssertTrue(increase.isHittable)
        increase.tap()
        XCTAssertTrue(app.staticTexts["Usable · 0 → 2"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.staticTexts["Usable · 0 → 3"].exists)
        attachScreenshot("Adjusted quantity")
        app.buttons["approveDocument"].tap()
        XCTAssertTrue(app.staticTexts["Saved and verified on disk"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["Usable · 2"].exists)
        XCTAssertTrue(app.staticTexts["Needed · 8"].exists)
        XCTAssertFalse(app.buttons["approveDocument"].exists)
    }

    func testMergedVoiceCountsNeedConfirmationThenSeparateApproval() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "deliver", person: "A", reset: true)
        let app = try launchSignedIn(spokenText: "Slip 701CP03R 210 listed for counted 30 damaged")
        app.buttons["talk"].press(forDuration: 2.5)
        let confirm = app.buttons["Yes, preview"]
        let approve = app.buttons["approveDocument"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 25))
        XCTAssertFalse(approve.exists)
        XCTAssertTrue(app.buttons["Edit details"].exists)
        XCTAssertTrue(app.staticTexts["Did you mean these counts for “counted 30 damaged”?"].exists)
        attachScreenshot("Check uncertain speech")
        confirm.tap()
        XCTAssertTrue(approve.waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["Short · 1"].exists)
        XCTAssertTrue(app.staticTexts["Usable · 0 → 3"].exists)
        XCTAssertTrue(app.staticTexts["Needed · 8 → 5"].exists)
        attachScreenshot("Corrected preview")
        approve.tap()
        XCTAssertTrue(app.staticTexts["Saved and verified on disk"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["Usable · 3"].exists)
        XCTAssertTrue(app.staticTexts["Needed · 5"].exists)
        XCTAssertFalse(approve.exists)
        attachScreenshot("Corrected receipt")
    }

    func testUnconfirmedApprovalChecksTheReceiptInsteadOfSendingAgain() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "deliver", person: "A", reset: true)
        let app = try launchSignedIn()
        XCTAssertTrue(app.buttons["destination"].label.contains("Only me"))
        XCTAssertFalse(app.segmentedControls["captureMode"].exists)
        send("Slip B-02, CP01 R-210, listed 4, counted 3, 0 damaged", in: app, button: "Preview")
        let approve = app.buttons["approveDocument"]
        XCTAssertTrue(approve.waitForExistence(timeout: 20))
        _ = try await fixture(mode: "lose_approval_response", person: "A")
        approve.tap()
        let check = app.buttons["Check review"]
        XCTAssertTrue(check.waitForExistence(timeout: 15))
        XCTAssertFalse(approve.exists)
        check.tap()
        XCTAssertTrue(app.staticTexts["Receipt B-02"].waitForExistence(timeout: 10))
        XCTAssertFalse(approve.exists)
    }

    func testPrivateCaptureOffersReviewOnlyAfterDelivery() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "drop_upload", person: "A", reset: true)

        let app = try launchSignedIn()
        XCTAssertEqual(app.staticTexts["destinationVisibility"].label, "Only you can see these notes.")
        attachScreenshot("Only me by default")

        send("Draft a private revision.", in: app)
        let status = app.staticTexts["captureStatus"]
        XCTAssertTrue(status.wait(for: \.label, toEqual: "Saved on this phone", timeout: 10))
        XCTAssertTrue(app.staticTexts["captureReason"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["captureNextStep"].exists)

        _ = try await fixture(mode: "deliver", person: "A")
        tapWhenEnabled(app.buttons["retryPending"])
        XCTAssertTrue(status.wait(for: \.label, toEqual: "Sent", timeout: 10))
        XCTAssertTrue(status.isHittable)
        let nextStep = app.buttons["captureNextStep"]
        XCTAssertTrue(nextStep.waitForExistence(timeout: 10))
        XCTAssertEqual(nextStep.label,
                       "Update document")
        XCTAssertFalse(app.buttons["retryPending"].exists)
        XCTAssertTrue(nextStep.isHittable)
        attachScreenshot("Private capture delivered")

        app.terminate()
        app.launch()
        XCTAssertTrue(nextStep.waitForExistence(timeout: 10))
        XCTAssertEqual(status.label, "Sent")
        XCTAssertTrue(status.isHittable)

        let attempts = try await fixture(mode: "deliver", person: "A")
        XCTAssertGreaterThanOrEqual(attempts.count, 2)
        XCTAssertEqual(Set(attempts).count, 1)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(attempts[0].utf8)) as? [String: Any])
        XCTAssertEqual(payload["text"] as? String, "Draft a private revision.")
        XCTAssertEqual(payload["association_project_ids"] as? [String], [])
        XCTAssertEqual(payload["audience"] as? [String: String], ["kind": "only_me"])
    }

    func testProjectSlipStaysAProjectNote() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "deliver", person: "A", reset: true)
        let slip = "Slip B-02, CP01 R-210, listed 4, counted 3, 0 damaged"
        let app = try launchSignedIn()
        chooseProject(app)
        send(slip, in: app)
        XCTAssertTrue(app.staticTexts["captureStatus"].wait(for: \.label, toEqual: "Sent", timeout: 10))
        XCTAssertFalse(app.buttons["approveDocument"].exists)
        XCTAssertFalse(app.buttons["captureNextStep"].exists)
        let attempts = try await fixture(mode: "deliver", person: "A")
        XCTAssertEqual(attempts.count, 1)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(attempts[0].utf8)) as? [String: Any])
        XCTAssertEqual(payload["text"] as? String, slip)
        XCTAssertEqual(payload["association_project_ids"] as? [String], [project])
        XCTAssertEqual(payload["audience"] as? [String: String], ["kind": "project", "project_id": project])
    }

    func testPrivateSlipOpensReviewOnlyAfterMatchingReceiptOnRetry() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "drop_upload", person: "A", reset: true)
        let app = try launchSignedIn()
        XCTAssertTrue(app.buttons["destination"].label.contains("Only me"))
        send("Slip B-02, CP01 R-210, listed 4, counted 3, 0 damaged", in: app, button: "Preview")
        let status = app.staticTexts["captureStatus"]
        XCTAssertTrue(status.wait(for: \.label, toEqual: "Saved on this phone", timeout: 10))
        XCTAssertFalse(app.buttons["approveDocument"].exists)
        XCTAssertFalse(app.buttons["captureNextStep"].exists)

        app.terminate()
        app.launch()
        XCTAssertTrue(status.wait(for: \.label, toEqual: "Saved on this phone", timeout: 10))
        _ = try await fixture(mode: "mismatch", person: "A")
        let retry = app.buttons["retryPending"]
        tapWhenEnabled(retry)
        XCTAssertTrue(retry.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        XCTAssertTrue(status.wait(for: \.label, toEqual: "Saved on this phone", timeout: 10))
        XCTAssertFalse(app.buttons["approveDocument"].exists)
        XCTAssertFalse(app.buttons["captureNextStep"].exists)

        _ = try await fixture(mode: "deliver", person: "A")
        tapWhenEnabled(app.buttons["retryPending"])
        XCTAssertTrue(app.buttons["approveDocument"].waitForExistence(timeout: 20))
        let attempts = try await fixture(mode: "deliver", person: "A")
        XCTAssertGreaterThanOrEqual(attempts.count, 3)
        XCTAssertEqual(Set(attempts).count, 1)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(attempts[0].utf8)) as? [String: Any])
        XCTAssertEqual(payload["audience"] as? [String: String], ["kind": "only_me"])
        XCTAssertEqual(payload["association_project_ids"] as? [String], [])
    }

    func testWithdrawnProjectRequiresExplicitDestinationBeforeCapture() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "deliver", person: "A", reset: true)
        let app = try launchSignedIn()
        chooseProject(app)
        _ = try await fixture(mode: "withdrawn", person: "A")
        openDestinations(app)
        tapWhenEnabled(app.buttons["refreshProjects"])
        XCTAssertTrue(app.staticTexts["No projects available."].waitForExistence(timeout: 10))
        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.buttons["destination"].label.contains("Choose destination"))
        XCTAssertFalse(app.buttons["talk"].isEnabled)
        XCTAssertFalse(app.buttons["type"].isEnabled)
        app.terminate()
        app.launch()
        XCTAssertTrue(app.buttons["destination"].label.contains("Choose destination"))
        XCTAssertFalse(app.buttons["talk"].isEnabled)
        XCTAssertFalse(app.buttons["type"].isEnabled)
        let attempts = try await fixture(mode: "deliver", person: "A")
        XCTAssertTrue(attempts.isEmpty)
        openDestinations(app)
        app.buttons["destinationOnlyMe"].tap()
        XCTAssertTrue(app.buttons["talk"].isEnabled)
        XCTAssertTrue(app.buttons["type"].isEnabled)
    }

    func testQuestionStaysAPrivateNoteWithManualReview() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "deliver", person: "A", reset: true)
        let app = try launchSignedIn()
        send("Can you update inventory?", in: app)
        XCTAssertTrue(app.staticTexts["captureStatus"].wait(for: \.label, toEqual: "Sent", timeout: 10))
        XCTAssertFalse(app.buttons["approveDocument"].exists)
        let nextStep = app.buttons["captureNextStep"]
        XCTAssertTrue(nextStep.waitForExistence(timeout: 10))
        XCTAssertEqual(nextStep.label, "Update document")
        nextStep.tap()
        XCTAssertTrue(app.buttons["approveDocument"].waitForExistence(timeout: 20))
    }

    func testOneTapOnTheStripSendsEveryNoteSavedWithoutAConnection() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "deliver", person: "A", reset: true)
        let notes = ["Gate 4 is stuck.", "Lift 2 is out of service."]

        let app = try launchSignedIn(spokenText: notes[1])
        chooseProject(app)
        let bar = app.buttons["type"]
        let barWithoutStrip = bar.frame
        let strip = app.buttons["retryPending"]
        XCTAssertFalse(strip.exists)
        _ = try await fixture(mode: "offline", person: "A")
        send(notes[0], in: app)
        XCTAssertTrue(strip.wait(for: \.label, toEqual: "1 note saved on this phone, Retry", timeout: 15))
        let talk = app.buttons["talk"]
        talk.press(forDuration: 0.6)
        XCTAssertTrue(strip.wait(for: \.label, toEqual: "2 notes saved on this phone, Retry", timeout: 15))
        tapWhenEnabled(bar)
        XCTAssertTrue(strip.waitForNonExistence(timeout: 5))
        app.staticTexts[notes[0]].tap()
        XCTAssertTrue(strip.waitForExistence(timeout: 5))

        XCTAssertTrue(bar.wait(for: \.frame, toEqual: barWithoutStrip, timeout: 5))
        XCTAssertGreaterThanOrEqual(strip.frame.height, 56)
        XCTAssertEqual(strip.frame.minX, talk.frame.minX, accuracy: 1)
        XCTAssertEqual(strip.frame.maxX, bar.frame.maxX, accuracy: 1)
        XCTAssertEqual(strip.frame.maxY, bar.frame.minY, accuracy: 1)
        XCTAssertEqual(app.staticTexts["fieldNotice"].label, "Couldn’t reach Echo Brain. Check your connection.")
        attachScreenshot("Two notes to retry")

        strip.tap()
        XCTAssertTrue(strip.wait(for: \.label, toEqual: "2 notes saved on this phone, Retry", timeout: 15))

        let beforeRetry = try await fixture(mode: "deliver", person: "A")
        XCTAssertEqual(try sentTexts(beforeRetry), [notes[0]])
        tapWhenEnabled(strip)
        let statuses = app.staticTexts.matching(identifier: "captureStatus")
        for index in notes.indices {
            XCTAssertTrue(statuses.element(boundBy: index).wait(for: \.label, toEqual: "Sent", timeout: 10))
        }
        XCTAssertEqual(statuses.count, notes.count)
        XCTAssertTrue(strip.waitForNonExistence(timeout: 5))
        XCTAssertEqual(bar.frame, barWithoutStrip)
        attachScreenshot("Every note delivered")

        let attempts = try await fixture(mode: "deliver", person: "A")
        XCTAssertEqual(try sentTexts(Array(attempts.dropFirst(beforeRetry.count))), notes)

        _ = try await fixture(mode: "slow", person: "A")
        talk.press(forDuration: 0.6)
        talk.press(forDuration: 0.6)
        XCTAssertTrue(statuses.element(boundBy: 3).wait(for: \.label, toEqual: "Sending", timeout: 5))
        XCTAssertEqual(statuses.element(boundBy: 2).label, "Sending")
        XCTAssertFalse(strip.exists)
        _ = try await fixture(mode: "deliver", person: "A")
        for index in 2...3 {
            XCTAssertTrue(statuses.element(boundBy: index).wait(for: \.label, toEqual: "Sent", timeout: 10))
            XCTAssertFalse(strip.exists)
        }
    }

    private func sentTexts(_ attempts: [String]) throws -> [String] {
        try Set(attempts).map { attempt in
            let payload = try JSONSerialization.jsonObject(with: Data(attempt.utf8)) as? [String: Any]
            return try XCTUnwrap(payload?["text"] as? String)
        }.sorted()
    }

    func testHoldToTalkSendsTheSpokenWords() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "deliver", person: "A", reset: true)
        let spoken = "Spill by Door 6. Floor is wet, cones are out."
        let app = try launchSignedIn(spokenText: spoken)
        chooseProject(app)

        app.buttons["talk"].press(forDuration: 2.5)
        XCTAssertTrue(app.staticTexts["Sent"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts[spoken].exists)
        attachScreenshot("Spoken note sent")

        let attempts = try await fixture(mode: "deliver", person: "A")
        XCTAssertEqual(attempts.count, 1)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(attempts[0].utf8)) as? [String: Any])
        XCTAssertEqual(payload["text"] as? String, spoken)
        XCTAssertEqual(payload["association_project_ids"] as? [String], [project])
        XCTAssertEqual(payload["audience"] as? [String: String], ["kind": "project", "project_id": project])
    }

    func testWordsStillComingAtTheReleaseAreSent() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "deliver", person: "A", reset: true)
        let spoken = "Spill by Door 6. Floor is wet, cones are out."
        let app = try launchSignedIn(spokenText: spoken)
        chooseProject(app)

        app.buttons["talk"].press(forDuration: 0.6)
        XCTAssertTrue(app.staticTexts["Sent"].waitForExistence(timeout: 10))
        let attempts = try await fixture(mode: "deliver", person: "A")
        XCTAssertEqual(attempts.count, 1)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(attempts[0].utf8)) as? [String: Any])
        XCTAssertEqual(payload["text"] as? String, spoken)
    }

    func testRecognitionErrorWhileHoldingLeavesAnUnsentDraft() async throws {
        try await checkInterruptedNote(scenario: "holding")
    }

    func testRecognitionErrorWithFinalWordsAfterReleaseLeavesAnUnsentDraft() async throws {
        try await checkInterruptedNote(scenario: "finishing")
    }

    func testTimeoutWithoutAFinalResultLeavesAnUnsentDraft() async throws {
        try await checkInterruptedNote(scenario: "timeout")
    }

    private func checkInterruptedNote(scenario: String) async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "deliver", person: "A", reset: true)
        let words = "Move the shipment"
        let app = try launchSignedIn(spokenText: words, scenario: scenario)
        chooseProject(app)
        app.buttons["talk"].press(forDuration: 1.5)

        let editor = app.descendants(matching: .any)["captureText"]
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        XCTAssertEqual(editor.value as? String, words)
        XCTAssertTrue(app.staticTexts["fieldNotice"].label.contains("Review"))
        XCTAssertTrue(app.staticTexts["Hold to talk to capture a note."].exists)
        let before = try await fixture(mode: "deliver", person: "A")
        XCTAssertEqual(before, [])

        editor.typeText(" tomorrow.")
        app.buttons["saveCapture"].tap()
        XCTAssertTrue(app.staticTexts["Sent"].waitForExistence(timeout: 10))
        let attempts = try await fixture(mode: "deliver", person: "A")
        XCTAssertEqual(attempts.count, 1)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(attempts[0].utf8)) as? [String: Any])
        XCTAssertEqual(payload["text"] as? String, words + " tomorrow.")
        XCTAssertEqual(payload["audience"] as? [String: String], ["kind": "project", "project_id": project])
    }

    func testShortPressAsksToKeepHolding() async throws {
        try await expectNothingSent(after: "Keep holding") { $0.press(forDuration: 0.1) }
    }

    func testSlidingAwayCancels() async throws {
        try await checkSlideAway()
    }

    func testSlidingAwayAfterAnEarlyFinalStillCancels() async throws {
        try await checkSlideAway(scenario: "earlyFinal")
    }

    private func checkSlideAway(scenario: String? = nil) async throws {
        try await expectNothingSent(after: "Cancelled", scenario: scenario) { talk in
            let start = talk.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            start.press(forDuration: 1.5, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -300)))
        }
    }

    private func expectNothingSent(after hint: String, scenario: String? = nil, _ press: (XCUIElement) -> Void) async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "deliver", person: "A", reset: true)
        let app = try launchSignedIn(spokenText: "Spill by Door 6.", scenario: scenario)
        chooseProject(app)

        let talk = app.buttons["talk"]
        press(talk)
        XCTAssertEqual(talk.label, hint)
        attachScreenshot(hint)
        XCTAssertFalse(app.descendants(matching: .any)["captureText"].exists)
        XCTAssertTrue(app.staticTexts["Hold to talk to capture a note."].exists)
        let attempts = try await fixture(mode: "deliver", person: "A")
        XCTAssertEqual(attempts, [])
    }

    private func launchSignedIn(spokenText: String = "", scenario: String? = nil) throws -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["ECHO_FIELD_AUTHORITY_URL"] = origin.absoluteString
        app.launchEnvironment["ECHO_FIELD_SPOKEN_TEXT"] = spokenText
        app.launchEnvironment["ECHO_FIELD_SPEECH_SCENARIO"] = scenario
        app.launch()
        if app.buttons["account"].exists { signOut(app) }
        try signIn(app, as: "A")
        return app
    }

    private func openDestinations(_ app: XCUIApplication) {
        let destination = app.buttons["destination"]
        let onlyMe = app.buttons["destinationOnlyMe"]
        destination.tap()
        if !onlyMe.waitForExistence(timeout: 5), destination.isHittable { destination.tap() }
        XCTAssertTrue(onlyMe.waitForExistence(timeout: 10), "The destination list did not open.")
    }

    private func chooseProject(_ app: XCUIApplication) {
        openDestinations(app)
        let choice = app.buttons["destinationProject-\(project)"]
        XCTAssertTrue(choice.waitForExistence(timeout: 10))
        choice.tap()
        XCTAssertTrue(app.staticTexts["destinationVisibility"].waitForExistence(timeout: 10))
    }

    private func send(_ text: String, in app: XCUIApplication, button: String = "Send") {
        tapWhenEnabled(app.buttons["type"])
        let editor = app.descendants(matching: .any)["captureText"]
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["saveCapture"].isEnabled)
        editor.typeText(text)
        XCTAssertEqual(app.buttons["saveCapture"].label, button)
        attachScreenshot("Typing")
        app.buttons["saveCapture"].tap()
        XCTAssertTrue(app.buttons["type"].waitForExistence(timeout: 10))
    }

    private func attachScreenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func signIn(_ app: XCUIApplication, as name: String) throws {
        tapWhenEnabled(app.buttons["signIn"])
        let confirmation = "Continue as Field Tester"
        let choices = NSPredicate(format: "label == 'Continue' OR label == %@", confirmation)
        let next = app.buttons.matching(choices).firstMatch
        let action = try XCTUnwrap(next.waitForExistence(timeout: 120) ? next.label : nil, "Safari did not open sign-in.")
        if action == "Continue" { app.buttons["Continue"].tap() }
        let confirm = app.buttons[confirmation]
        try XCTUnwrap(confirm.waitForExistence(timeout: 12) ? confirm : nil, "Missing fixture confirmation.").tap()
        let account = app.buttons["account"]
        let label = try XCTUnwrap(account.waitForExistence(timeout: 12) ? account.label : nil, "Sign-in did not finish.")
        XCTAssertTrue(label.contains("Field Tester \(name)"))
    }

    private func signOut(_ app: XCUIApplication) {
        let signOut = app.buttons["signOut"]
        let signIn = app.buttons["signIn"]
        let account = app.buttons["account"]
        account.tap()
        if !signOut.waitForExistence(timeout: 2), account.isHittable {
            account.tap()
        }
        tapWhenEnabled(signOut)
        if !signIn.waitForExistence(timeout: 10), app.state != .runningForeground {
            // iOS can drop a notification banner over the menu. A tap on the banner opens another app.
            app.activate()
            tapWhenEnabled(signOut)
        }
        XCTAssertTrue(signIn.waitForExistence(timeout: 10))
    }

    private func tapWhenEnabled(_ button: XCUIElement) {
        let enabled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == true AND enabled == true"),
                                                object: button)
        XCTAssertEqual(XCTWaiter.wait(for: [enabled], timeout: 15), .completed)
        button.tap()
    }

    private func fixture(mode: String, person: String, reset: Bool = false) async throws -> [String] {
        var request = URLRequest(url: origin.appending(path: "test"))
        request.httpMethod = "POST"
        request.timeoutInterval = 60
        request.httpBody = try JSONSerialization.data(withJSONObject: ["mode": mode, "person": person, "reset": reset])
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try JSONDecoder().decode([String].self, from: data)
    }
}
