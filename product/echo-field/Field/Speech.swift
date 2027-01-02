import AVFoundation
import Speech

@MainActor
protocol SpeechSource: AnyObject {
    func prepare() async -> SpeechProblem?
    func start() async throws -> AsyncStream<SpeechResult>
    func finish()
    func stop()
}

@MainActor
func makeSpeechSource() -> SpeechSource {
    #if DEBUG && targetEnvironment(simulator)
    let environment = ProcessInfo.processInfo.environment
    if let text = environment["ECHO_FIELD_SPOKEN_TEXT"] {
        return ScriptedSpeech(text: text, scenario: environment["ECHO_FIELD_SPEECH_SCENARIO"])
    }
    #endif
    return DeviceSpeech()
}

final class DeviceSpeech: SpeechSource {
    private var recording: Recording?
    private var closing: Task<Void, Never>?

    func prepare() async -> SpeechProblem? {
        guard Self.recognizer() != nil else { return .unsupported }
        _ = await AVAudioApplication.requestRecordPermission()
        await withCheckedContinuation { answered in
            SFSpeechRecognizer.requestAuthorization { _ in answered.resume() }
        }
        return Self.refusal()
    }

    func start() async throws -> AsyncStream<SpeechResult> {
        guard let recognizer = Self.recognizer() else { throw SpeechProblem.unsupported }
        if let refusal = Self.refusal() { throw refusal }
        let recording = Recording(recognizer: recognizer)
        self.recording = recording
        await closing?.value
        try Task.checkCancellation()
        try await recording.begin()

        return recording.results
    }

    private nonisolated static func recognizer() -> SFSpeechRecognizer? {
        SFSpeechRecognizer().flatMap { $0.supportsOnDeviceRecognition ? $0 : nil }
    }

    private static func refusal() -> SpeechProblem? {
        if AVAudioApplication.shared.recordPermission != .granted { return .microphoneDenied }
        if SFSpeechRecognizer.authorizationStatus() != .authorized { return .speechDenied }
        return nil
    }

    func finish() {
        guard let recording else { return }
        Task { await recording.finish() }
    }

    func stop() {
        guard let recording else { return }
        self.recording = nil
        closing = Task { [closing] in
            await closing?.value
            await recording.end()
        }
    }
}

struct SpeechResult: Sendable {
    enum Status { case partial, final, interrupted }

    let text: String?
    let endsUtterance: Bool
    let status: Status

    init(_ text: String?, endsUtterance: Bool = false, isFinal: Bool = false, error: Error? = nil) {
        self.text = text.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        self.endsUtterance = endsUtterance
        if error != nil || (isFinal && self.text == nil) {
            status = .interrupted
        } else {
            status = isFinal ? .final : .partial
        }
    }
}

struct Transcript {
    private var settled: [String] = []
    private var latest = ""
    private var utteranceEnded = false

    // On-device recognition can start its transcript again after a pause. Reported on iOS 18.
    mutating func take(_ text: String, endsUtterance: Bool) -> String {
        if utteranceEnded, !Self.words(in: text).starts(with: Self.words(in: latest)) { settled.append(latest) }
        latest = text
        utteranceEnded = endsUtterance
        return (settled + [latest]).joined(separator: " ")
    }

    private static func words(in text: String) -> [Substring] {
        text.lowercased().filter { !$0.isPunctuation }.split(whereSeparator: \.isWhitespace)
    }
}

private actor Recording {
    nonisolated let results: AsyncStream<SpeechResult>
    private let heard: AsyncStream<SpeechResult>.Continuation
    private let recognizer: SFSpeechRecognizer
    private let request = SFSpeechAudioBufferRecognitionRequest()
    private let engine = AVAudioEngine()
    private var task: SFSpeechRecognitionTask?
    private var isFinished = false

    init(recognizer: SFSpeechRecognizer) {
        self.recognizer = recognizer
        (results, heard) = AsyncStream.makeStream()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.contextualStrings = ["receiving slip", "listed", "counted", "damaged", "usable", "update inventory"]
    }

    func begin() throws {
        guard !isFinished else { return }
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement, options: .duckOthers)
        try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
        try session.setActive(true)
        let format = engine.inputNode.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw SpeechProblem.failed }
        engine.inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { [request] buffer, _ in
            request.append(buffer)
        }
        try engine.start()
        task = recognizer.recognitionTask(with: request) { [heard] result, error in
            let update = SpeechResult(result?.bestTranscription.formattedString,
                                      endsUtterance: result?.speechRecognitionMetadata != nil,
                                      isFinal: result?.isFinal == true, error: error)
            heard.yield(update)
            if update.status != .partial { heard.finish() }
        }
    }

    func finish() {
        guard !isFinished else { return }
        isFinished = true
        engine.stop()
        request.endAudio()
        if task == nil { heard.finish() }
    }

    func end() {
        finish()
        task?.cancel()
        heard.finish()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

#if DEBUG && targetEnvironment(simulator)
final class ScriptedSpeech: SpeechSource {
    private let text: String
    private let scenario: String?
    private var speaking: Task<Void, Never>?
    private var updates: AsyncStream<SpeechResult>.Continuation?

    init(text: String, scenario: String?) {
        self.text = text
        self.scenario = scenario
    }

    func prepare() async -> SpeechProblem? { nil }

    func start() async throws -> AsyncStream<SpeechResult> {
        let (transcripts, updates) = AsyncStream<SpeechResult>.makeStream()
        self.updates = updates
        if scenario == "earlyFinal" {
            updates.yield(SpeechResult(text, isFinal: true))
            updates.finish()
        } else if scenario == "holding" {
            updates.yield(SpeechResult(text))
            updates.yield(SpeechResult(nil, error: SpeechProblem.interrupted))
            updates.finish()
        } else {
            speaking = Task { [text] in
                let words = text.split(separator: " ", omittingEmptySubsequences: false)
                for index in words.indices {
                    do { try await Task.sleep(for: .milliseconds(index == 0 ? 200 : 150)) }
                    catch { return }
                    updates.yield(SpeechResult(words[...index].joined(separator: " ")))
                }
            }
        }
        return transcripts
    }

    func finish() {
        speaking?.cancel()
        if scenario == "timeout" {
            updates?.yield(SpeechResult(text))
            return
        }
        let error: SpeechProblem? = scenario == "finishing" ? .interrupted : nil
        updates?.yield(SpeechResult(text, isFinal: true, error: error))
        updates?.finish()
    }

    func stop() {
        speaking?.cancel()
        updates?.finish()
    }
}
#endif
