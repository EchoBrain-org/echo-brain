import SwiftUI

extension ShapeStyle where Self == Color {
    static var ground: Color { Color(hex: 0x141517) }
    static var ink: Color { Color(hex: 0xF2F2F0) }
    static var soft: Color { Color(hex: 0xD6D7D9) }
    static var muted: Color { Color(hex: 0x8F9196) }
    static var line: Color { .white.opacity(0.14) }
    static var edge: Color { .white.opacity(0.32) }
    static var delivered: Color { Color(hex: 0x99D6AE) }
    static var recording: Color { Color(hex: 0xE5484D) }
}

private extension Color {
    init(hex: UInt32) {
        self.init(red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

struct Hairline: View {
    var body: some View { Color.line.frame(height: 1) }
}

extension View {
    func smallCaps() -> some View {
        font(.caption2.weight(.semibold)).tracking(0.9).textCase(.uppercase).foregroundStyle(.muted)
    }
}
