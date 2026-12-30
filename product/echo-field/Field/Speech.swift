import AVFoundation
import Speech

@MainActor
protocol SpeechSource: AnyObject {
    func prepare() async -> SpeechProblem?
    func start() async throws -> AsyncStream<String>
    func finish()
    func stop()
}

@MainActor
func makeSpeechSource() -> SpeechSource {
    #if DEBUG && targetEnvironment(simulator)
    if let text = ProcessInfo.processInfo.environment["ECHO_FIELD_SPOKEN_TEXT"] { return ScriptedSpeech(text: text) }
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

    func start() async throws -> AsyncStream<String> {
        guard let recognizer = Self.recognizer() else { throw SpeechProblem.unsupported }
        if let refusal = Self.refusal() { throw refusal }
        let recording = Recording(recognizer: recognizer)
        self.recording = recording
        await closing?.value
        try Task.checkCancellation()
        try await recording.begin()

        let (transcripts, updates) = AsyncStream<String>.makeStream()
        Task {
            var transcript = Transcript()
            for await result in recording.results {
                updates.yield(transcript.take(result.text, endsUtterance: result.endsUtterance))
            }
            updates.finish()
        }
        return transcripts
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
    struct Result {
        let text: String
        let endsUtterance: Bool
    }

    nonisolated let results: AsyncStream<Result>
    private let heard: AsyncStream<Result>.Continuation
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
            if let result {
                heard.yield(Result(text: result.bestTranscription.formattedString,
                                   endsUtterance: result.speechRecognitionMetadata != nil))
            }
            if error != nil || result?.isFinal == true { heard.finish() }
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
    private var speaking: Task<Void, Never>?
    private var updates: AsyncStream<String>.Continuation?

    init(text: String) { self.text = text }

    func prepare() async -> SpeechProblem? { nil }

    func start() async throws -> AsyncStream<String> {
        let (transcripts, updates) = AsyncStream<String>.makeStream()
        self.updates = updates
        speaking = Task { [text] in
            var spoken = 0
            var pause = Duration.milliseconds(200)
            let words = text.split(separator: " ", omittingEmptySubsequences: false)
            while spoken < words.count, (try? await Task.sleep(for: pause)) != nil {
                spoken += 1
                pause = .milliseconds(150)
                updates.yield(words[..<spoken].joined(separator: " "))
            }
        }
        return transcripts
    }

    func finish() {
        speaking?.cancel()
        updates?.yield(text)
        updates?.finish()
    }

    func stop() {
        speaking?.cancel()
        updates?.finish()
    }
}
#endif
