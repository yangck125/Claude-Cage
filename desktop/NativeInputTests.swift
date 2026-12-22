import AppKit
import WebKit

private final class RecordingWebView: WKWebView {
    var scripts: [String] = []
    override func evaluateJavaScript(_ javaScriptString: String, completionHandler: (@MainActor @Sendable (Any?, Error?) -> Void)? = nil) {
        scripts.append(javaScriptString)
        completionHandler?(nil, nil)
    }
}

@main
enum NativeInputTests {
    static func main() {
        for number in 1...20 {
            let name = "F\(number)"
            let code = MacKeyboard.keyCodes[name]!
            let identity = MacKeyboard.identity(code, characters: String(UnicodeScalar(0xf703 + number)!))
            precondition(identity.key == name && identity.code == name, "function key became private-use text")
        }
        precondition(MacKeyboard.identity(83, characters: "1").code == "Numpad1")
        precondition(MacKeyboard.identity(76, characters: "\r").key == "Enter")
        precondition(MacKeyboard.virtualKey(code: "KeyW", key: "z", shortcut: true) == 6, "logical shortcut followed a foreign keyboard layout")
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        let window = NSWindow(contentRect: NSRect(x: 120, y: 180, width: 900, height: 700),
                              styleMask: [.titled, .resizable], backing: .buffered, defer: false)
        let web = RecordingWebView(frame: window.contentView!.bounds)
        window.contentView!.addSubview(web)
        let input = CageNativeInput(frame: .zero)
        input.configure(web: web)
        window.contentView!.addSubview(input)
        let owner = UUID().uuidString
        func check(_ x: Double, _ y: Double, _ height: Double) -> NSRect {
            precondition(input.handle(["operation":"activate", "owner":owner,
                                       "x":x, "y":y, "height":height]))
            let screen = input.firstRect(forCharacterRange: NSRange(location: 0, length: 0), actualRange: nil)
            let top = window.convertToScreen(web.convert(NSRect(x: x, y: 0, width: 0, height: 0), to: nil)).minY
            // Expected bounds measured from the real WebView top on screen.
            precondition(abs(screen.minX - (window.convertToScreen(web.convert(.zero, to:nil)).minX + x)) < 0.5)
            precondition(abs(screen.maxY - (top - y)) < 0.5, "candidate caret was vertically mirrored")
            precondition(abs(screen.height - height) < 0.5)
            return screen
        }
        precondition(web.isFlipped, "WKWebView coordinate contract changed")
        let upper = check(120, 80, 24)
        let lower = check(340, 580, 32)
        precondition(lower.minY < upper.minY, "moving the caret down must move candidates down")
        window.setFrameOrigin(NSPoint(x: 320, y: 280))
        let moved = check(340, 580, 32)
        precondition(abs(moved.minX - lower.minX - 200) < 0.5)
        precondition(abs(moved.minY - lower.minY - 100) < 0.5)
        web.setFrameSize(NSSize(width: 1000, height: 800))
        _ = check(500, 680, 38)
        // AppKit modifier changes carry a key code and flags, but no characters.
        for pressed in [true, false] {
            let cg = CGEvent(keyboardEventSource: nil, virtualKey: 55, keyDown: pressed)!
            cg.type = .flagsChanged
            cg.flags = pressed ? .maskCommand : []
            web.scripts.removeAll()
            input.flagsChanged(with: NSEvent(cgEvent: cg)!)
            let kind = pressed ? "keydown" : "keyup"
            precondition(web.scripts.count == 1)
            let script = web.scripts[0]
            precondition(script.contains("\"kind\":\"\(kind)\"") && script.contains("\"code\":\"MetaLeft\""))
            precondition(script.contains("\"metaKey\":\(pressed)") && script.contains("\"repeat\":false"))
        }
        for number in 1...20 {
            let code = MacKeyboard.keyCodes["F\(number)"]!
            let character = String(UnicodeScalar(0xf703 + number)!)
            let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
                windowNumber: window.windowNumber, context: nil, characters: character,
                charactersIgnoringModifiers: character, isARepeat: false, keyCode: code)!
            web.scripts.removeAll()
            input.keyDown(with: event)
            input.keyUp(with: event)
            precondition(web.scripts.count == 2 && web.scripts.allSatisfy { $0.contains("\"code\":\"F\(number)\"") },
                         "function key was consumed by host text interpretation")
        }
        precondition(!input.handle(["operation":"deactivate", "owner":UUID().uuidString]))
        precondition(input.handle(["operation":"deactivate", "owner":owner]))
        // Replacing the WebView must reset active IME state so stale owner or
        // marked-text events never leak into the replacement WebView.
        let activeOwner = UUID().uuidString
        precondition(input.handle(["operation":"activate", "owner":activeOwner, "x":40.0, "y":60.0, "height":20.0]))
        input.setMarkedText("ni", selectedRange: NSRange(location: 2, length: 0), replacementRange: NSRange(location: NSNotFound, length: 0))
        precondition(input.hasMarkedText() && input.owner == activeOwner && window.firstResponder === input)
        web.scripts.removeAll()
        input.unmarkText()
        let committedScripts = web.scripts.count
        input.insertText("ni", replacementRange: NSRange(location: NSNotFound, length: 0))
        precondition(web.scripts.count == committedScripts, "input-source switch echoed marked text")
        input.insertText("英", replacementRange: NSRange(location: NSNotFound, length: 0))
        precondition(web.scripts.count == committedScripts + 1 && web.scripts.last?.contains("\"kind\":\"input\"") == true,
                     "text after input-source switch was swallowed")
        let replacement = RecordingWebView(frame: window.contentView!.bounds)
        window.contentView!.addSubview(replacement)
        input.configure(web: replacement)
        precondition(input.owner.isEmpty, "stale IME owner survived WebView replacement")
        precondition(!input.hasMarkedText(), "stale marked text survived WebView replacement")
        precondition(window.firstResponder !== input, "native input remained firstResponder after WebView replacement")
        precondition(replacement.scripts.isEmpty, "stale IME events leaked into the replacement WebView")
        precondition(!input.handle(["operation":"deactivate", "owner":activeOwner]))
        // Pinyin syllable-segmentation spaces in WKWebView marked text must be
        // stripped when unmarkText commits on an input-source switch ("中/英").
        var tracker = PinyinMarkedTextTracker()
        tracker.setMarkedText(NSAttributedString(string: "ni hao"), inputSource: "com.apple.inputmethod.SCIM.ITABC")
        precondition(tracker.replacementForUnmark(inputSource: "com.apple.keylayout.ABC") == "nihao",
                     "Pinyin unmarkText did not strip syllable space after source switch")
        precondition(tracker.replacementForUnmark(inputSource: "com.apple.inputmethod.SCIM.ITABC") == nil,
                     "tracker was not cleared after unmarkText")
        tracker.setMarkedText("ni\u{2006}hao shi jie", inputSource: "com.apple.inputmethod.SCIM.Shuangpin")
        precondition(tracker.replacementForUnmark(inputSource: nil) == "nihaoshijie",
                     "Pinyin unmarkText did not strip multi-syllable or U+2006 spaces")
        tracker.setMarkedText("你好 shi jie", inputSource: "com.apple.inputmethod.TCIM.Pinyin")
        precondition(tracker.replacementForUnmark(inputSource: nil) == "你好shijie",
                     "Pinyin unmarkText did not preserve partial Hanzi with unspaced Pinyin")
        tracker.setMarkedText("ni", inputSource: "com.apple.inputmethod.SCIM.ITABC")
        precondition(tracker.replacementForUnmark(inputSource: nil) == nil,
                     "single-syllable Pinyin without spaces should use default unmarkText")
        tracker.setMarkedText("ni hao", inputSource: "com.apple.inputmethod.SCIM.ITABC")
        tracker.clear()
        precondition(tracker.replacementForUnmark(inputSource: "com.apple.inputmethod.SCIM.ITABC") == nil,
                     "insertText clear did not drop stale marked text")
        tracker.setMarkedText("ni hao", inputSource: "com.apple.inputmethod.SCIM.ITABC")
        tracker.setMarkedText("", inputSource: "com.apple.inputmethod.SCIM.ITABC")
        precondition(tracker.replacementForUnmark(inputSource: "com.apple.inputmethod.SCIM.ITABC") == nil,
                     "empty setMarkedText did not clear marked text")
        tracker.setMarkedText("hello world", inputSource: "com.apple.keylayout.ABC")
        precondition(tracker.replacementForUnmark(inputSource: "com.apple.keylayout.ABC") == nil,
                     "non-Pinyin input source spaces must not be stripped")
        tracker.setMarkedText("ni hao", inputSource: "com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese")
        precondition(tracker.replacementForUnmark(inputSource: nil) == nil,
                     "Japanese input source must not be treated as Pinyin")
        print("Native input F1-F20 down/up, coordinates, window movement, resize, stale owner, Pinyin unmark, and WebView reload checks passed")
    }
}
