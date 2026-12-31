import XCTest
@testable import EchoField

final class TalkTests: XCTestCase {
    private let start = Date(timeIntervalSinceReferenceDate: 0)
    private let words = "Spill by Door 6."

    func testHoldSendsTheWordsThatArriveAfterTheRelease() {
        var talk = TalkSession()
        XCTAssertEqual(talk.handle(.pressed(start)), [.startListening])
        XCTAssertEqual(talk.handle(.heard("Spill")), [])
        XCTAssertEqual(talk.handle(.heard("Spill by")), [])
        XCTAssertEqual(talk.phase, .holding(Hold(began: start, heard: "Spill by")))
        XCTAssertEqual(talk.handle(.released(start.addingTimeInterval(0.3))), [.finishListening])
        XCTAssertEqual(talk.phase, .finishing(Hold(began: start, heard: "Spill by")))
        XCTAssertEqual(talk.handle(.heard(" \(words) ")), [])
        XCTAssertEqual(talk.handle(.settled), [.stopListening, .send(" \(words) ")])
        XCTAssertEqual(talk.phase, .idle)
    }

    func testHoldIsLiveOnlyOnceTheMicrophoneListens() {
        var talk = TalkSession()
        _ = talk.handle(.pressed(start))
        XCTAssertEqual(talk.phase, .holding(Hold(began: start, live: false)))
        XCTAssertEqual(talk.handle(.listening), [])
        XCTAssertEqual(talk.phase, .holding(Hold(began: start, live: true)))
    }

    func testShortHoldSendsNothing() {
        var talk = holding(heard: words)
        XCTAssertEqual(talk.handle(.released(start.addingTimeInterval(0.29))), [.stopListening])
        XCTAssertEqual(talk.phase, .hint(.keepHolding))
    }

    func testReleaseAwayCancelsUnlessTheFingerCameBack() {
        var cancelled = holding(heard: words)
        XCTAssertEqual(cancelled.handle(.moved(away: true)), [])
        XCTAssertEqual(cancelled.handle(.released(start.addingTimeInterval(0.1))), [.stopListening])
        XCTAssertEqual(cancelled.phase, .hint(.cancelled))

        var returned = holding(heard: words)
        _ = returned.handle(.moved(away: true))
        _ = returned.handle(.moved(away: false))
        XCTAssertEqual(returned.handle(.released(start.addingTimeInterval(2))), [.finishListening])
        XCTAssertEqual(returned.handle(.settled), [.stopListening, .send(words)])
    }

    func testFingerIsAwayBeyondEightyPointsAboveTheBar() {
        XCTAssertFalse(Hold.isAway(pointsAboveBar: -40))
        XCTAssertFalse(Hold.isAway(pointsAboveBar: 79))
        XCTAssertTrue(Hold.isAway(pointsAboveBar: 81))
    }

    func testWhiteSpaceIsNothingHeard() {
        var talk = holding(heard: " \n\t")
        XCTAssertEqual(talk.handle(.released(start.addingTimeInterval(2))), [.finishListening])
        XCTAssertEqual(talk.handle(.settled), [.stopListening])
        XCTAssertEqual(talk.phase, .hint(.nothingHeard))
    }

    func testSpeechFailureEndsTheHold() {
        var talk = holding(heard: words)
        XCTAssertEqual(talk.handle(.failed(.speechDenied)), [.stopListening])
        XCTAssertEqual(talk.phase, .hint(.unavailable(.speechDenied)))
        XCTAssertEqual(talk.handle(.released(start.addingTimeInterval(2))), [])
        XCTAssertEqual(talk.phase, .hint(.unavailable(.speechDenied)))
    }

    func testEarlyFinalWaitsForReleaseAndCanStillBeCancelled() {
        var talk = holding(heard: words)
        XCTAssertEqual(talk.handle(.ended), [.stopListening])
        XCTAssertEqual(talk.handle(.released(start.addingTimeInterval(1))), [.send(words)])
        XCTAssertEqual(talk.handle(.released(start.addingTimeInterval(2))), [])

        var cancel = holding(heard: words)
        _ = cancel.handle(.ended)
        _ = cancel.handle(.moved(away: true))
        XCTAssertEqual(cancel.handle(.released(start.addingTimeInterval(1))), [.stopListening])
        XCTAssertEqual(cancel.phase, .hint(.cancelled))

        var short = holding(heard: words)
        _ = short.handle(.ended)
        XCTAssertEqual(short.handle(.released(start.addingTimeInterval(0.1))), [.stopListening])
        XCTAssertEqual(short.phase, .hint(.keepHolding))
    }

    func testSpeechEndingWhileTheFingerIsAwayCancels() {
        for text in [words, ""] {
            var away = holding(heard: text)
            _ = away.handle(.moved(away: true))
            XCTAssertEqual(away.handle(.ended), [.stopListening])
            XCTAssertEqual(away.phase, .hint(.cancelled))
        }

        var returned = holding(heard: words)
        _ = returned.handle(.moved(away: true))
        _ = returned.handle(.moved(away: false))
        XCTAssertEqual(returned.handle(.ended), [.stopListening])
        XCTAssertEqual(returned.handle(.released(start.addingTimeInterval(1))), [.send(words)])
    }

    func testSpeechFailureAfterTheReleaseSendsTheWordsHeardOrSaysWhy() {
        var talk = holding(heard: words)
        _ = talk.handle(.released(start.addingTimeInterval(2)))
        XCTAssertEqual(talk.handle(.failed(.microphoneDenied)), [.stopListening, .send(words)])
        XCTAssertEqual(talk.phase, .idle)

        var silent = holding(heard: " ")
        _ = silent.handle(.released(start.addingTimeInterval(2)))
        XCTAssertEqual(silent.handle(.failed(.microphoneDenied)), [.stopListening])
        XCTAssertEqual(silent.phase, .hint(.unavailable(.microphoneDenied)))
    }

    func testCancellationNeverSendsEvenWhileWaitingForFinalWords() {
        var held = holding(heard: words)
        XCTAssertEqual(held.handle(.cancelled), [.stopListening])
        XCTAssertEqual(held.phase, .hint(.cancelled))

        var released = holding(heard: words)
        _ = released.handle(.released(start.addingTimeInterval(2)))
        XCTAssertEqual(released.handle(.cancelled), [.stopListening])
        XCTAssertEqual(released.phase, .hint(.cancelled))
        XCTAssertEqual(released.handle(.settled), [])

        var silent = holding(heard: "")
        _ = silent.handle(.released(start.addingTimeInterval(2)))
        XCTAssertEqual(silent.handle(.cancelled), [.stopListening])
        XCTAssertEqual(silent.phase, .hint(.cancelled))
    }

    func testNoteIsSentOnlyToTheDestinationItWasSpokenFor() {
        let survey = Destination.project(ProjectChoice(id: "survey", name: "Site Survey"))
        let depot = Destination.project(ProjectChoice(id: "depot", name: "Depot"))
        XCTAssertTrue(maySend(spokenFor: .onlyMe, to: .onlyMe))
        XCTAssertTrue(maySend(spokenFor: survey, to: survey))
        XCTAssertFalse(maySend(spokenFor: .onlyMe, to: survey))
        XCTAssertFalse(maySend(spokenFor: survey, to: depot))
        XCTAssertFalse(maySend(spokenFor: survey, to: nil))
        XCTAssertFalse(maySend(spokenFor: nil, to: nil))
    }

    func testSecondPressDuringAHoldStartsNothing() {
        var talk = holding(heard: words)
        XCTAssertEqual(talk.handle(.pressed(start.addingTimeInterval(1))), [])
        XCTAssertEqual(talk.phase, .holding(Hold(began: start, heard: words)))
    }

    func testPressWhileTheWordsSettleStartsNothing() {
        var talk = holding(heard: words)
        _ = talk.handle(.released(start.addingTimeInterval(2)))
        XCTAssertEqual(talk.handle(.pressed(start.addingTimeInterval(2.1))), [])
        XCTAssertEqual(talk.handle(.released(start.addingTimeInterval(2.2))), [])
        XCTAssertEqual(talk.handle(.settled), [.stopListening, .send(words)])
    }

    func testSavedNoteIsReportedUntilItExpires() {
        var talk = TalkSession()
        XCTAssertEqual(talk.handle(.saved(captureID: "note")), [])
        XCTAssertEqual(talk.phase, .sent(captureID: "note"))
        XCTAssertEqual(talk.handle(.expired), [])
        XCTAssertEqual(talk.phase, .idle)
    }

    func testPressDuringAHintOrAReportStartsAHold() {
        var hinting = holding(heard: "")
        _ = hinting.handle(.released(start))
        XCTAssertEqual(hinting.handle(.pressed(start)), [.startListening])

        var reporting = TalkSession()
        _ = reporting.handle(.saved(captureID: "note"))
        XCTAssertEqual(reporting.handle(.pressed(start)), [.startListening])
        XCTAssertEqual(reporting.phase, .holding(Hold(began: start)))
    }

    func testWordsBeforeAPauseStayInTheTranscript() {
        var restarting = Transcript()
        XCTAssertEqual(restarting.take("The floor", endsUtterance: false), "The floor")
        XCTAssertEqual(restarting.take("The floor is wet.", endsUtterance: true), "The floor is wet.")
        XCTAssertEqual(restarting.take("The", endsUtterance: false), "The floor is wet. The")
        XCTAssertEqual(restarting.take("The cones are out near the door.", endsUtterance: true),
                       "The floor is wet. The cones are out near the door.")
        XCTAssertEqual(restarting.take("Call Maria about the forklift schedule.", endsUtterance: false),
                       "The floor is wet. The cones are out near the door. Call Maria about the forklift schedule.")

        var continuing = Transcript()
        XCTAssertEqual(continuing.take("The floor is wet.", endsUtterance: true), "The floor is wet.")
        XCTAssertEqual(continuing.take("The floor is wet. The cones", endsUtterance: false), "The floor is wet. The cones")
    }

    func testSentenceAfterAPauseIsKeptWhenItStartsLikeTheOneBefore() {
        var transcript = Transcript()
        XCTAssertEqual(transcript.take("Check the door.", endsUtterance: true), "Check the door.")
        XCTAssertEqual(transcript.take("Check the loading bay as well.", endsUtterance: false),
                       "Check the door. Check the loading bay as well.")
    }

    func testSentenceThatGrowsAfterAPauseAppearsOnce() {
        var transcript = Transcript()
        XCTAssertEqual(transcript.take("Check the door.", endsUtterance: true), "Check the door.")
        XCTAssertEqual(transcript.take("Check the door then the bay", endsUtterance: false), "Check the door then the bay")
    }

    private func holding(heard text: String) -> TalkSession {
        var talk = TalkSession()
        _ = talk.handle(.pressed(start))
        _ = talk.handle(.heard(text))
        return talk
    }
}
