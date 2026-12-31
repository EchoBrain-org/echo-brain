import Foundation

struct Hold: Equatable {
    let began: Date
    var live = false
    var heard = ""
    var away = false

    static func isAway(pointsAboveBar: Double) -> Bool { pointsAboveBar > 80 }

    var heardWords: Bool { !heard.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}

func maySend(spokenFor recorded: Destination?, to current: Destination?) -> Bool {
    recorded != nil && recorded == current
}

enum SpeechProblem: Error, Equatable {
    case microphoneDenied, speechDenied, unsupported, failed

    var advice: String {
        switch self {
        case .microphoneDenied, .speechDenied:
            "Allow Microphone and Speech Recognition for Echo Field in Settings, or type the note."
        case .unsupported:
            "This iPhone can't turn speech into text on the device in its current language. Type the note."
        case .failed:
            "Speech didn't start. Try again, or type the note."
        }
    }
}

enum TalkHint: Equatable { case keepHolding, cancelled, nothingHeard, unavailable(SpeechProblem) }

enum TalkPhase: Equatable {
    case idle
    case holding(Hold)
    case finishing(Hold)
    case hint(TalkHint)
    case sent(captureID: String)

    var isTalking: Bool {
        switch self {
        case .holding, .finishing: true
        case .idle, .hint, .sent: false
        }
    }
}

enum TalkEvent {
    case pressed(Date)
    case listening
    case heard(String)
    case moved(away: Bool)
    case released(Date)
    case settled
    case failed(SpeechProblem)
    case ended
    case cancelled
    case saved(captureID: String)
    case expired
}

enum TalkEffect: Equatable { case startListening, finishListening, stopListening, send(String) }

struct TalkSession: Equatable {
    static let minimumHold: TimeInterval = 0.3
    private(set) var phase: TalkPhase = .idle

    mutating func handle(_ event: TalkEvent) -> [TalkEffect] {
        switch (phase, event) {
        case (.idle, .pressed(let time)), (.hint, .pressed(let time)), (.sent, .pressed(let time)):
            phase = .holding(Hold(began: time))
            return [.startListening]
        case (.holding(var hold), .listening):
            hold.live = true
            phase = .holding(hold)
        case (.holding(var hold), .heard(let text)):
            hold.heard = text
            phase = .holding(hold)
        case (.finishing(var hold), .heard(let text)):
            hold.heard = text
            phase = .finishing(hold)
        case (.holding(var hold), .moved(let away)):
            hold.away = away
            phase = .holding(hold)
        case (.holding(let hold), .released(let time)):
            if hold.away { return stop(showing: .cancelled) }
            if time.timeIntervalSince(hold.began) < Self.minimumHold { return stop(showing: .keepHolding) }
            phase = .finishing(hold)
            return [.finishListening]
        case (.holding, .cancelled):
            return stop(showing: .cancelled)
        case (.finishing(let hold), .settled), (.finishing(let hold), .cancelled):
            return send(hold, orShow: .nothingHeard)
        case (.finishing(let hold), .failed(let problem)):
            return send(hold, orShow: .unavailable(problem))
        case (.holding(let hold), .ended):
            if hold.away { return stop(showing: .cancelled) }
            return send(hold, orShow: .unavailable(.failed))
        case (.holding, .failed(let problem)):
            return stop(showing: .unavailable(problem))
        case (.idle, .saved(let captureID)):
            phase = .sent(captureID: captureID)
        case (.hint, .expired), (.sent, .expired):
            phase = .idle
        default:
            break
        }
        return []
    }

    private mutating func send(_ hold: Hold, orShow hint: TalkHint) -> [TalkEffect] {
        guard hold.heardWords else { return stop(showing: hint) }
        phase = .idle
        return [.stopListening, .send(hold.heard)]
    }

    private mutating func stop(showing hint: TalkHint) -> [TalkEffect] {
        phase = .hint(hint)
        return [.stopListening]
    }
}
