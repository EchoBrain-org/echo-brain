import AVFoundation
import CoreAudio
import ScreenCaptureKit
import Speech

enum CaptureError: String, Error {
    case microphone, systemAudio, language, audioFormat, interrupted, overloaded
}

// Probe only Core Audio process metadata. A browser using its mic is a hint, including for unscheduled calls.
func callingApp() -> String {
    var property = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList,
                                               mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    let system = AudioObjectID(kAudioObjectSystemObject)
    var bytes: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(system, &property, 0, nil, &bytes) == noErr, bytes > 0 else { return "unknown" }
    var processes = [AudioObjectID](repeating: 0, count: Int(bytes) / MemoryLayout<AudioObjectID>.size)
    guard AudioObjectGetPropertyData(system, &property, 0, nil, &bytes, &processes) == noErr else { return "unknown" }
    let apps = ["us.zoom.xos": "Zoom", "com.microsoft.teams": "Microsoft Teams", "com.microsoft.teams2": "Microsoft Teams",
                "com.apple.facetime": "FaceTime", "com.google.chrome": "Google Chrome", "com.apple.safari": "Safari",
                "com.apple.webkit": "WebKit", "org.mozilla.firefox": "Firefox", "com.microsoft.edgemac": "Microsoft Edge",
                "com.tinyspeck.slackmacgap": "Slack", "company.thebrowser.browser": "Arc", "com.brave.browser": "Brave"]
    for process in processes {
        property.mSelector = kAudioProcessPropertyIsRunningInput
        var active: UInt32 = 0
        bytes = UInt32(MemoryLayout.size(ofValue: active))
        guard AudioObjectGetPropertyData(process, &property, 0, nil, &bytes, &active) == noErr, active != 0 else { continue }
        property.mSelector = kAudioProcessPropertyBundleID
        var identifier: Unmanaged<CFString>?
        bytes = UInt32(MemoryLayout.size(ofValue: identifier))
        guard AudioObjectGetPropertyData(process, &property, 0, nil, &bytes, &identifier) == noErr,
              let identifier else { continue }
        let bundle = (identifier.takeRetainedValue() as String).lowercased()
        if let app = apps.first(where: { bundle == $0.key || bundle.hasPrefix($0.key + ".") }) { return app.value }
    }
    return "idle"
}

// A separate analyzer per track preserves the distinction between the microphone and remote participants.
// Both tracks use the sample timestamps on the same host clock.
final class Track {
    let format: AVAudioFormat
    let input: AsyncStream<AnalyzerInput>.Continuation
    let analysis: Task<Void, Error>
    let results: Task<Void, Error>
    private var converter: AVAudioConverter?
    private var nextTime = CMTime.zero

    init(locale: Locale, speaker: String) async throws {
        let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
        if let assets = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try await assets.downloadAndInstall()
        }
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
            throw CaptureError.audioFormat
        }
        self.format = format
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        try await analyzer.prepareToAnalyze(in: format)
        let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingOldest(512))
        input = continuation
        results = Task {
            for try await result in transcriber.results where result.isFinal {
                let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                if !text.isEmpty {
                    emit(["speaker": speaker, "seconds": result.range.start.seconds, "text": text])
                }
            }
        }
        analysis = Task {
            if let end = try await analyzer.analyzeSequence(stream) { try await analyzer.finalizeAndFinish(through: end) }
            else { await analyzer.cancelAndFinishNow() }
        }
    }

    func append(_ sample: CMSampleBuffer, origin: CMTime) throws {
        guard let description = sample.formatDescription, sample.numSamples > 0 else { return }
        let source = AVAudioFormat(cmAudioFormatDescription: description)
        guard let pcm = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: AVAudioFrameCount(sample.numSamples)) else {
            throw CaptureError.audioFormat
        }
        pcm.frameLength = pcm.frameCapacity
        try sample.copyPCMData(fromRange: 0..<sample.numSamples, into: pcm.mutableAudioBufferList)
        if converter?.inputFormat != source {
            converter = AVAudioConverter(from: source, to: format)
            converter?.primeMethod = .none
        }
        let frames = ceil(Double(pcm.frameLength) * format.sampleRate / source.sampleRate) + 1
        guard let converter, let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)) else {
            throw CaptureError.audioFormat
        }
        var offered = false
        var error: NSError?
        let status = converter.convert(to: converted, error: &error) { _, state in
            state.pointee = offered ? .noDataNow : .haveData
            defer { offered = true }
            return offered ? nil : pcm
        }
        if status == .error { throw CaptureError.audioFormat }
        guard converted.frameLength > 0 else { return }
        // Resampling rounds to whole frames. An independently rounded source timestamp can overlap
        // the preceding output by one frame, which SpeechAnalyzer rejects.
        let rate = CMTimeScale(format.sampleRate)
        let sourceTime = CMTimeConvertScale(CMTimeSubtract(sample.presentationTimeStamp, origin), timescale: rate, method: .default)
        // Ordinary device jitter and fractional resampling are continuous speech. Only re-anchor
        // after a real capture gap; a tiny forward gap can make the recognizer end an utterance.
        let time = sourceTime.seconds - nextTime.seconds > 0.05 ? sourceTime : nextTime
        nextTime = CMTimeAdd(time, CMTime(value: Int64(converted.frameLength), timescale: rate))
        switch input.yield(AnalyzerInput(buffer: converted, bufferStartTime: time)) {
        case .enqueued: break
        default: throw CaptureError.overloaded
        }
    }
}

// Each stdout event is one JSON line. Only the Electron parent receives it.
private let outputLock = NSLock()
func emit(_ object: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
    data.append(10)
    outputLock.lock()
    defer { outputLock.unlock() }
    FileHandle.standardOutput.write(data)
}

final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
    let mic: Track
    let remote: Track
    let queue = DispatchQueue(label: "echo.meeting.samples")
    private var origin: CMTime?
    init(mic: Track, remote: Track) { self.mic = mic; self.remote = remote }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard sample.isValid, sample.numSamples > 0 else { return }
        if origin == nil { origin = sample.presentationTimeStamp }
        do { try (type == .microphone ? mic : remote).append(sample, origin: origin!) }
        catch { emit(["error": CaptureError.audioFormat.rawValue]); exit(1) }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        emit(["error": CaptureError.interrupted.rawValue])
        exit(1)
    }
}

@main struct MeetingCapture {
    static func main() async {
        if CommandLine.arguments.dropFirst().first == "detect" {
            print(callingApp())
            return
        }
        do { try await record() }
        catch { emit(["error": (error as? CaptureError)?.rawValue ?? "unavailable"]); exit(1) }
    }

    static func record() async throws {
        guard await AVCaptureDevice.requestAccess(for: .audio) else { throw CaptureError.microphone }
        guard SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: .current) else { throw CaptureError.language }
        let mic = try await Track(locale: locale, speaker: "Microphone")
        let remote = try await Track(locale: locale, speaker: "Call audio")
        let content: SCShareableContent
        do { content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true) }
        catch { throw CaptureError.systemAudio }
        guard let display = content.displays.first else { throw CaptureError.systemAudio }
        let capture = Capture(mic: mic, remote: remote)
        let config = SCStreamConfiguration()
        config.capturesAudio = true
        config.captureMicrophone = true
        config.excludesCurrentProcessAudio = true
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let stream = SCStream(filter: filter, configuration: config, delegate: capture)
        try stream.addStreamOutput(capture, type: .audio, sampleHandlerQueue: capture.queue)
        try stream.addStreamOutput(capture, type: .microphone, sampleHandlerQueue: capture.queue)
        try await stream.startCapture()
        emit(["state": "recording"])
        // Closing stdin means Stop (or the parent exited).
        await Task.detached { _ = readLine() }.value
        try await stream.stopCapture()
        capture.queue.sync { mic.input.finish(); remote.input.finish() }
        try await mic.analysis.value
        try await remote.analysis.value
        try await mic.results.value
        try await remote.results.value
    }
}
