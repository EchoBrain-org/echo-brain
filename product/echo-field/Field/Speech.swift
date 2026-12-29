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
    private let audio = DispatchQueue(label: "org.echobrain.field.speech", qos: .userInteractive)
    private var recording: Recording?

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
        try await withCheckedThrowingContinuation { reply in
            audio.async { reply.resume(with: Result { try recording.begin() }.mapError { _ in SpeechProblem.failed }) }
        }
        return recording.transcripts
    }

    private static func recognizer() -> SFSpeechRecognizer? {
        SFSpeechRecognizer().flatMap { $0.supportsOnDeviceRecognition ? $0 : nil }
    }

    private static func refusal() -> SpeechProblem? {
        if AVAudioApplication.shared.recordPermission != .granted { return .microphoneDenied }
        if SFSpeechRecognizer.authorizationStatus() != .authorized { return .speechDenied }
        return nil
    }

    func finish() {
        guard let recording else { return }
        audio.async { recording.finish() }
    }

    func stop() {
        guard let recording else { return }
        self.recording = nil
        audio.async { recording.end() }
    }
}

struct Transcript {
    private var settled: [String] = []
    private var latest = ""
    private var utteranceEnded = false

    // Since iOS 18 the on-device recogniser can start its transcript again after a pause. Before that it carried on.
    mutating func take(_ text: String, endsUtterance: Bool) -> String {
        let continues = text.count >= latest.count && text.split(separator: " ").first == latest.split(separator: " ").first
        if utteranceEnded, !continues { settled.append(latest) }
        latest = text
        utteranceEnded = endsUtterance
        return (settled + [latest]).joined(separator: " ")
    }
}

private final class Recording: @unchecked Sendable {
    let transcripts: AsyncStream<String>
    private let updates: AsyncStream<String>.Continuation
    private let recognizer: SFSpeechRecognizer
    private let request = SFSpeechAudioBufferRecognitionRequest()
    private let engine = AVAudioEngine()
    private var task: SFSpeechRecognitionTask?
    private var transcript = Transcript()

    init(recognizer: SFSpeechRecognizer) {
        self.recognizer = recognizer
        (transcripts, updates) = AsyncStream.makeStream()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
    }

    func begin() throws {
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
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            self?.heard(result, error)
        }
    }

    private func heard(_ result: SFSpeechRecognitionResult?, _ error: Error?) {
        if let result {
            updates.yield(transcript.take(result.bestTranscription.formattedString,
                                          endsUtterance: result.speechRecognitionMetadata != nil))
        }
        if error != nil || result?.isFinal == true { updates.finish() }
    }

    func finish() {
        engine.stop()
        request.endAudio()
    }

    func end() {
        finish()
        task?.cancel()
        updates.finish()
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
