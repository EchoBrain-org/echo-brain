import XCTest

@MainActor
final class CaptureUITests: XCTestCase {
    private let origin = URL(string: "http://127.0.0.1:45710")!
    private let project = "prj_173204b6-3dc1-481d-b131-0026ef251242"

    func testProjectCaptureSurvivesOfflineRelaunchAndRequiresMatchingReceipt() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "drop_upload", person: "A", reset: true)

        let app = XCUIApplication()
        app.launchEnvironment["ECHO_FIELD_AUTHORITY_URL"] = origin.absoluteString
        app.launch()
        if app.buttons["account"].exists { signOut(app) }
        signIn(app, as: "A")

        let editor = app.textViews["captureText"]
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        editor.tap()
        editor.typeText("West access gate is open.")
        XCTAssertFalse(app.buttons["saveCapture"].isEnabled)
        app.buttons["destination"].tap()
        let choice = app.buttons["destinationProject-\(project)"]
        XCTAssertTrue(choice.waitForExistence(timeout: 10))
        choice.tap()
        XCTAssertTrue(app.staticTexts["destinationVisibility"].label.contains("current project members"))
        XCTAssertTrue(app.staticTexts["destinationVisibility"].label.contains("Choose Only me to start a private document update."))
        attachScreenshot("Project selected")
        app.buttons["saveCapture"].tap()
        XCTAssertTrue(app.staticTexts["Pending"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["captureNextStep"].exists)
        XCTAssertTrue(app.buttons["retryPending"].waitForExistence(timeout: 15))

        _ = try await fixture(mode: "offline", person: "A")
        app.terminate()
        app.launch()
        XCTAssertTrue(app.staticTexts["Pending"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["West access gate is open."].exists)
        let reasons = app.staticTexts.matching(identifier: "captureReason")
        XCTAssertEqual(reasons.allElementsBoundByIndex.map(\.label), ["Delivery unconfirmed. Retry to check."])
        attachScreenshot("Pending after offline relaunch")
        let enabled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == true AND enabled == true"),
                                                object: app.buttons["retryPending"])
        XCTAssertEqual(XCTWaiter.wait(for: [enabled], timeout: 15), .completed)

        signOut(app)
        let before = try await fixture(mode: "offline", person: "B")
        XCTAssertFalse(before.isEmpty)
        signIn(app, as: "B")
        XCTAssertFalse(app.staticTexts["West access gate is open."].exists)
        XCTAssertFalse(app.staticTexts["captureReason"].exists)
        XCTAssertFalse(app.buttons["retryPending"].exists)
        let underOtherAccount = try await fixture(mode: "offline", person: "B")
        XCTAssertEqual(before, underOtherAccount)
        signOut(app)
        _ = try await fixture(mode: "forbidden", person: "A")
        signIn(app, as: "A")

        let retry = app.buttons["retryPending"]
        XCTAssertTrue(retry.waitForExistence(timeout: 10))
        tapWhenEnabled(retry)
        XCTAssertTrue(app.staticTexts["fieldNotice"].waitForExistence(timeout: 10))
        app.terminate()
        app.launch()
        XCTAssertTrue(app.staticTexts["Pending"].waitForExistence(timeout: 10))
        XCTAssertEqual(reasons.allElementsBoundByIndex.map(\.label), ["Destination unavailable. Check access and retry."])
        attachScreenshot("Pending after destination refusal")

        _ = try await fixture(mode: "mismatch", person: "A")
        tapWhenEnabled(retry)
        let unconfirmed = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "didn’t confirm")).firstMatch
        XCTAssertTrue(unconfirmed.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Pending"].exists)
        XCTAssertEqual(reasons.allElementsBoundByIndex.map(\.label), ["Delivery unconfirmed. Retry to check."])

        let pending = try await fixture(mode: "revoked", person: "A")
        tapWhenEnabled(retry)
        XCTAssertTrue(app.buttons["signIn"].waitForExistence(timeout: 10), app.staticTexts["fieldNotice"].label)
        XCTAssertTrue(app.staticTexts["fieldNotice"].label.contains("Sign in again to deliver"))
        let rejected = try await fixture(mode: "renew", person: "A")
        XCTAssertEqual(rejected.count, pending.count + 2)
        XCTAssertEqual(reasons.allElementsBoundByIndex.map(\.label), ["Delivery unconfirmed. Retry to check."])
        XCTAssertFalse(retry.exists)
        signIn(app, as: "A")
        tapWhenEnabled(retry)
        XCTAssertTrue(app.staticTexts["Delivered"].waitForExistence(timeout: 10))

        app.terminate()
        app.launch()
        XCTAssertTrue(app.staticTexts["Delivered"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["retryPending"].exists)
        XCTAssertFalse(app.staticTexts["captureReason"].exists)
        XCTAssertFalse(app.staticTexts["captureNextStep"].exists)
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

    func testPrivateCaptureOffersDesktopNextStepOnlyAfterDelivery() async throws {
        continueAfterFailure = false
        _ = try await fixture(mode: "drop_upload", person: "A", reset: true)

        let app = XCUIApplication()
        app.launchEnvironment["ECHO_FIELD_AUTHORITY_URL"] = origin.absoluteString
        app.launch()
        if app.buttons["account"].exists { signOut(app) }
        signIn(app, as: "A")

        let editor = app.textViews["captureText"]
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        editor.tap()
        editor.typeText("Draft a private revision.")
        app.buttons["destination"].tap()
        app.buttons["destinationOnlyMe"].tap()
        let visibility = app.staticTexts["destinationVisibility"].label
        XCTAssertTrue(visibility.contains("Visible only to your account"), visibility)
        XCTAssertTrue(visibility.contains("private document updates"), visibility)
        attachScreenshot("Only me selected")

        app.buttons["saveCapture"].tap()
        XCTAssertTrue(app.staticTexts["Pending"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["captureReason"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["captureNextStep"].exists)

        _ = try await fixture(mode: "deliver", person: "A")
        tapWhenEnabled(app.buttons["retryPending"])
        XCTAssertTrue(app.staticTexts["Delivered"].waitForExistence(timeout: 10))
        let nextStep = app.staticTexts["captureNextStep"]
        XCTAssertTrue(nextStep.waitForExistence(timeout: 10))
        XCTAssertEqual(nextStep.label,
                       "On ECHO desktop, open this note under Only me and choose Update document for a private edit.")
        XCTAssertFalse(app.buttons["retryPending"].exists)
        if !nextStep.isHittable { app.swipeUp() }
        XCTAssertTrue(nextStep.isHittable)
        attachScreenshot("Private capture delivered")

        app.terminate()
        app.launch()
        XCTAssertTrue(nextStep.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Delivered"].exists)

        let attempts = try await fixture(mode: "deliver", person: "A")
        XCTAssertGreaterThanOrEqual(attempts.count, 2)
        XCTAssertEqual(Set(attempts).count, 1)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(attempts[0].utf8)) as? [String: Any])
        XCTAssertEqual(payload["text"] as? String, "Draft a private revision.")
        XCTAssertEqual(payload["association_project_ids"] as? [String], [])
        XCTAssertEqual(payload["audience"] as? [String: String], ["kind": "only_me"])
    }

    private func attachScreenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func signIn(_ app: XCUIApplication, as name: String) {
        tapWhenEnabled(app.buttons["signIn"])
        let continueBrowser = app.buttons["Continue"]
        if continueBrowser.waitForExistence(timeout: 2) { continueBrowser.tap() }
        let confirm = app.buttons["Continue as Field Tester"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 12))
        confirm.tap()
        let account = app.buttons["account"]
        XCTAssertTrue(account.waitForExistence(timeout: 12))
        XCTAssertTrue(account.label.contains("Field Tester \(name)"))
    }

    private func signOut(_ app: XCUIApplication) {
        app.buttons["account"].tap()
        tapWhenEnabled(app.buttons["signOut"])
        XCTAssertTrue(app.buttons["signIn"].waitForExistence(timeout: 10))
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
        request.timeoutInterval = 2
        request.httpBody = try JSONSerialization.data(withJSONObject: ["mode": mode, "person": person, "reset": reset])
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try JSONDecoder().decode([String].self, from: data)
    }
}
