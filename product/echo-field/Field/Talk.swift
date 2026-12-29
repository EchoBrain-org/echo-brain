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
    case hint(TalkHint)
    case sent(captureID: String)
}

enum TalkEvent {
    case pressed(Date)
    case heard(String)
    case moved(away: Bool)
    case released(Date)
    case failed(SpeechProblem)
    case saved(captureID: String)
    case expired
}

enum TalkEffect: Equatable { case startListening, stopListening, send(String) }

struct TalkSession: Equatable {
    static let minimumHold: TimeInterval = 0.3
    private(set) var phase: TalkPhase = .idle

    mutating func handle(_ event: TalkEvent) -> [TalkEffect] {
        []
    }
}
