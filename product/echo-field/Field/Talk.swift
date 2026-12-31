import Foundation

struct Hold: Equatable {
    enum State { case starting, listening, finished, interrupted }

    let began: Date
    var state: State = .starting
    var heard = ""
    var away = false

    static func isAway(pointsAboveBar: Double) -> Bool { pointsAboveBar > 80 }

    var heardWords: Bool { !heard.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    var live: Bool { state == .listening }
}

func maySend(spokenFor recorded: Destination?, to current: Destination?) -> Bool {
    recorded != nil && recorded == current
}

enum SpeechProblem: Error, Equatable {
    case microphoneDenied, speechDenied, unsupported, failed, interrupted

    var advice: String {
        switch self {
        case .microphoneDenied, .speechDenied:
            "Allow Microphone and Speech Recognition for Echo Field in Settings, or type the note."
        case .unsupported:
            "This iPhone can't turn speech into text on the device in its current language. Type the note."
        case .failed:
            "Speech didn't start. Try again, or type the note."
        case .interrupted:
            "Speech stopped before the note was ready. Try again, or type the note."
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
    case final
    case failed(SpeechProblem)
    case cancelled
    case saved(captureID: String)
    case expired
}

enum TalkEffect: Equatable { case startListening, finishListening, stopListening, draft(String), send(String) }

struct TalkSession: Equatable {
    static let minimumHold: TimeInterval = 0.3
    private(set) var phase: TalkPhase = .idle

    mutating func handle(_ event: TalkEvent) -> [TalkEffect] {
        switch (phase, event) {
        case (.idle, .pressed(let time)), (.hint, .pressed(let time)), (.sent, .pressed(let time)):
            phase = .holding(Hold(began: time))
            return [.startListening]
        case (.holding(var hold), .listening) where hold.state == .starting:
            hold.state = .listening
            phase = .holding(hold)
        case (.holding(var hold), .heard(let text)) where hold.state == .starting || hold.live:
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
            if hold.state == .finished || hold.state == .interrupted {
                phase = .idle
                return [hold.state == .finished ? .send(hold.heard) : .draft(hold.heard)]
            }
            phase = .finishing(hold)
            return [.finishListening]
        case (.holding, .cancelled), (.finishing, .cancelled):
            return stop(showing: .cancelled)
        case (.holding(var hold), .final), (.holding(var hold), .failed):
            if hold.away { return stop(showing: .cancelled) }
            guard hold.state == .starting || hold.live else { return [] }
            if case .failed(let problem) = event {
                guard hold.heardWords else { return stop(showing: .unavailable(problem)) }
                hold.state = .interrupted
            } else {
                guard hold.heardWords else { return stop(showing: .nothingHeard) }
                hold.state = .finished
            }
            phase = .holding(hold)
            return [.stopListening]
        case (.finishing(let hold), .final):
            guard hold.heardWords else { return stop(showing: .nothingHeard) }
            phase = .idle
            return [.stopListening, .send(hold.heard)]
        case (.finishing(let hold), .failed(let problem)):
            guard hold.heardWords else { return stop(showing: .unavailable(problem)) }
            phase = .idle
            return [.stopListening, .draft(hold.heard)]
        case (.idle, .saved(let captureID)):
            phase = .sent(captureID: captureID)
        case (.hint, .expired), (.sent, .expired):
            phase = .idle
        default:
            break
        }
        return []
    }

    private mutating func stop(showing hint: TalkHint) -> [TalkEffect] {
        phase = .hint(hint)
        return [.stopListening]
    }
}
