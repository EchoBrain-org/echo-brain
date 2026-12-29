import SwiftUI

@main
struct EchoFieldApp: App {
    @StateObject private var store = FieldStore()

    var body: some Scene {
        WindowGroup { FieldView(store: store) }
    }
}
