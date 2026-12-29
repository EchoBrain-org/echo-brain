import Foundation

struct Hold: Equatable {
    let began: Date
    var heard = ""
    var away = false
}

enum SpeechProblem: Error, Equatable { case microphoneDenied, speechDenied, unsupported, failed }

enum TalkHint: Equatable { case keepHolding, cancelled, nothingHeard, unavailable(SpeechProblem) }

enum TalkPhase: Equatable {
    case idle
    case holding(Hold)
    case finishing(Hold)
    case hint(TalkHint)
    case sent(captureID: String)
}

enum TalkEvent {
    case pressed(Date)
    case heard(String)
    case moved(away: Bool)
    case released(Date)
    case settled
    case failed(SpeechProblem)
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
        case (.holding(var hold), .heard(let text)):
            hold.heard = text
            phase = .holding(hold)
        case (.holding(var hold), .moved(let away)):
            hold.away = away
            phase = .holding(hold)
        case (.holding(let hold), .released(let time)):
            return release(hold, at: time)
        case (.holding, .failed(let problem)):
            phase = .hint(.unavailable(problem))
            return [.stopListening]
        case (.idle, .saved(let captureID)):
            phase = .sent(captureID: captureID)
        case (.hint, .expired), (.sent, .expired):
            phase = .idle
        default:
            break
        }
        return []
    }

    private mutating func release(_ hold: Hold, at time: Date) -> [TalkEffect] {
        if hold.away {
            phase = .hint(.cancelled)
        } else if time.timeIntervalSince(hold.began) < Self.minimumHold {
            phase = .hint(.keepHolding)
        } else if hold.heard.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            phase = .hint(.nothingHeard)
        } else {
            phase = .idle
            return [.stopListening, .send(hold.heard)]
        }
        return [.stopListening]
    }
}
