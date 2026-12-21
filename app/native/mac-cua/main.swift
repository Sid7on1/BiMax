// Scoped macOS Accessibility helper. A helper owns exactly one explicitly selected app.
// No events, screenshots, shell, clipboard, network, filesystem API or TCC prompts.
import Foundation
#if os(macOS)
import AppKit
import ApplicationServices
import Security
#endif

typealias Object = [String: Any]
enum Fault: String, Error {
    case invalid_request, unsupported, permission_required, focus_changed, stale_snapshot
    case invalid_target, outcome_unknown, unavailable
    var response: Object {
        let help: String
        switch self {
        case .invalid_request: help = "Invalid request."
        case .unsupported: help = "This app or operation is not supported."
        case .permission_required: help = "Accessibility permission is required on this Mac."
        case .focus_changed: help = "Focus the selected app and its standard window, then observe again."
        case .stale_snapshot: help = "The observation is no longer current. Observe again."
        case .invalid_target: help = "That control is not eligible for the requested action."
        case .outcome_unknown: help = "Action was sent but its result is uncertain. Inspect before retrying."
        case .unavailable: help = "The accessibility interface did not provide a usable observation."
        }
        return ["ok":false, "code":rawValue, "message":help]
    }
}
enum Scope: String {
    case calculator = "com.apple.calculator"
    case textEdit = "com.apple.TextEdit"
    var appName: String { self == .calculator ? "Calculator" : "TextEdit" }
}
func canonicalButton(_ raw: String) -> String? {
    guard raw.utf8.count < 64 else { return nil }
    let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s.utf8.count == 1, let c = s.utf8.first, c >= 48 && c <= 57 { return s }
    return [
        "zero":"0", "one":"1", "two":"2", "three":"3", "four":"4",
        "five":"5", "six":"6", "seven":"7", "eight":"8", "nine":"9",
        "+":"+", "plus":"+", "add":"+", "addition":"+",
        "-":"−", "−":"−", "minus":"−", "subtract":"−", "subtraction":"−",
        "×":"×", "*":"×", "multiply":"×", "times":"×", "multiplication":"×",
        "÷":"÷", "/":"÷", "divide":"÷", "division":"÷", "=":"=", "equals":"=", "equal":"=",
        ".":".", "decimal":".", "decimal point":"."
    ][s]
}
func safeNumber(_ s: String) -> Bool {
    guard !s.isEmpty && s.utf8.count <= 80 && s.unicodeScalars.contains(where: { (48...57).contains($0.value) }) else { return false }
    return s.unicodeScalars.allSatisfy { "0123456789.,+−-eE".unicodeScalars.contains($0) }
}
func safeText(_ s: String) -> Bool {
    !s.isEmpty && s.utf8.count <= 512 && !s.unicodeScalars.contains {
        CharacterSet.controlCharacters.contains($0) || CharacterSet.newlines.contains($0) ||
        (0x202a...0x202e).contains($0.value) || (0x2066...0x2069).contains($0.value)
    }
}
enum Request {
    case observe, press(String,String), setValue(String,String,String)
}
func parse(_ object: Object) throws -> Request {
    guard let op = object["op"] as? String else { throw Fault.invalid_request }
    if op == "observe" {
        guard object.count == 1 else { throw Fault.invalid_request }; return .observe
    }
    guard op == "press" || op == "setValue" else { throw Fault.unsupported }
    guard let id = object["snapshot"] as? String, UUID(uuidString:id) != nil,
          let ref = object["ref"] as? String, ref.utf8.count <= 4, ref.hasPrefix("n"),
          let n = Int(ref.dropFirst()), (1...64).contains(n), ref == "n" + String(n) else {
        throw Fault.invalid_request
    }
    if op == "press" {
        guard object.count == 3 else { throw Fault.invalid_request }; return .press(id,ref)
    }
    guard object.count == 4, let text = object["text"] as? String, safeText(text) else { throw Fault.invalid_request }
    return .setValue(id,ref,text)
}
func emit(_ obj: Object) {
    guard var data = try? JSONSerialization.data(withJSONObject:obj) else { return }
    data.append(10); FileHandle.standardOutput.write(data)
}

#if os(macOS)
private func attribute(_ obj: AXUIElement, _ attr: String) -> CFTypeRef? {
    var out: CFTypeRef?
    guard AXUIElementCopyAttributeValue(obj,attr as CFString,&out) == .success else { return nil }
    return out
}
private func ax(_ obj: AXUIElement, _ attr: String) -> AXUIElement? {
    guard let value = attribute(obj,attr), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}
private func string(_ obj: AXUIElement, _ attr: String) -> String? { attribute(obj,attr) as? String }
private func num(_ obj: AXUIElement, _ attr: String) -> NSNumber? { attribute(obj,attr) as? NSNumber }
private func equal(_ a: AXUIElement?, _ b: AXUIElement?) -> Bool {
    guard let x = a, let y = b else { return false }; return CFEqual(x,y)
}
private func childCount(_ el: AXUIElement, _ attr: String) -> Int? {
    var n = 0
    let status = AXUIElementGetAttributeValueCount(el,attr as CFString,&n)
    if status == .attributeUnsupported || status == .noValue { return 0 }
    return status == .success ? n : nil
}
private func children(_ el: AXUIElement, max n: Int) -> [AXUIElement]? {
    if n == 0 { return [] }
    var result: CFArray?
    guard AXUIElementCopyAttributeValues(el,"AXChildren" as CFString,0,n,&result) == .success else { return nil }
    return result as? [AXUIElement]
}
private func appleGuest(_ pid: pid_t) -> Bool {
    var guest: SecCode?, req: SecRequirement?
    let flags = SecCSFlags(rawValue:0)
    guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid as String:NSNumber(value:pid)] as CFDictionary,flags,&guest) == errSecSuccess,
          let code = guest,
          SecRequirementCreateWithString("anchor apple" as CFString,flags,&req) == errSecSuccess,
          let requirement = req else { return false }
    return SecCodeCheckValidity(code,flags,requirement) == errSecSuccess
}
private struct Focus {
    let pid: pid_t
    let app, window: AXUIElement
}
private struct Node {
    let element: AXUIElement, role: String, label: String, actions: [String]
    func wire(_ n: Int) -> Object { ["ref":"n"+String(n),"role":role,"label":label,"actions":actions] }
    func same(_ other: Node) -> Bool {
        equal(element,other.element) && role == other.role && label == other.label && actions == other.actions
    }
}
private struct Snapshot {
    let id: String, at: TimeInterval, focus: Focus, nodes: [Node], truncated: Bool
}
private final class Session {
    let scope: Scope
    private var snapshot: Snapshot?
    init(_ scope: Scope) { self.scope = scope }
    private func focus() throws -> Focus {
        guard AXIsProcessTrusted() else { throw Fault.permission_required }
        let system = AXUIElementCreateSystemWide()
        _ = AXUIElementSetMessagingTimeout(system,0.20)
        guard let app = ax(system,"AXFocusedApplication") else { throw Fault.focus_changed }
        var pid: pid_t = 0
        guard AXUIElementGetPid(app,&pid) == .success, pid > 0,
              let running = NSRunningApplication(processIdentifier:pid),
              running.bundleIdentifier?.lowercased() == scope.rawValue.lowercased(),
              running.bundleURL?.standardizedFileURL.path == "/System/Applications/"+scope.appName+".app",
              appleGuest(pid) else { throw Fault.focus_changed }
        _ = AXUIElementSetMessagingTimeout(app,0.20)
        guard let window = ax(app,"AXFocusedWindow"), string(window,"AXRole") == "AXWindow",
              string(window,"AXSubrole") == "AXStandardWindow", num(window,"AXModal")?.boolValue != true,
              childCount(window,"AXSheets") == 0 else { throw Fault.focus_changed }
        return Focus(pid:pid,app:app,window:window)
    }
    private func sameWindow(_ a: Focus,_ b: Focus) -> Bool { a.pid == b.pid && equal(a.window,b.window) }
    // Do not read AXValue, selection text, filename, or window title from TextEdit. A document
    // URL is not emitted: presence (or unknown attribute semantics) makes the document ineligible.
    private func blankScratch(_ element: AXUIElement, _ f: Focus) -> Bool {
        var document: CFTypeRef?
        let docStatus = AXUIElementCopyAttributeValue(f.window,"AXDocument" as CFString,&document)
        guard docStatus == .noValue || (docStatus == .success && document == nil),
              equal(ax(f.app,"AXFocusedUIElement"),element),
              equal(ax(element,"AXWindow"),f.window),
              string(element,"AXRole") == "AXTextArea",
              string(element,"AXSubrole").map({ $0 == "AXStandardTextArea" || $0 == "AXUnknown" }) ?? true,
              num(element,"AXEnabled")?.boolValue == true,
              num(element,"AXNumberOfCharacters")?.intValue == 0,
              let v = attribute(element,"AXSelectedTextRange"), CFGetTypeID(v) == AXValueGetTypeID() else { return false }
        let rangeValue = v as! AXValue
        var range = CFRange(location:-1,length:-1)
        var settable = DarwinBoolean(false)
        return AXValueGetType(rangeValue) == .cfRange && AXValueGetValue(rangeValue,.cfRange,&range) &&
          range.location == 0 && range.length == 0 &&
          AXUIElementIsAttributeSettable(element,"AXSelectedText" as CFString,&settable) == .success && settable.boolValue
    }
    private func calculatorNode(_ el: AXUIElement,_ role: String,_ f: Focus) -> Node? {
        if role == "AXButton" {
            guard num(el,"AXEnabled")?.boolValue == true else { return nil }
            let title = string(el,"AXTitle").flatMap(canonicalButton)
            guard let label = title ?? string(el,"AXDescription").flatMap(canonicalButton),
                  equal(ax(el,"AXWindow"),f.window) else { return nil }
            var names: CFArray?
            guard AXUIElementCopyActionNames(el,&names) == .success,
                  (names as? [String])?.contains("AXPress") == true else { return nil }
            return Node(element:el,role:role,label:label,actions:["press"])
        }
        if role == "AXStaticText" || role == "AXTextField" {
            // Never read secure fields. Only constrained numeric strings leave this helper.
            if let subrole = string(el,"AXSubrole"), subrole != "AXUnknown" && subrole != "AXStandardTextField" { return nil }
            guard let value = string(el,"AXValue"), safeNumber(value) else { return nil }
            return Node(element:el,role:role,label:value,actions:[])
        }
        return nil
    }
    private func scan(_ f: Focus) throws -> ([Node],Bool) {
        if scope == .textEdit {
            guard let field = ax(f.app,"AXFocusedUIElement"), blankScratch(field,f) else { return ([],false) }
            return ([Node(element:field,role:"AXTextArea",label:"Empty scratch document",actions:["setValue"])],false)
        }
        // Only walk the selected window's layout groups (not sheets, drawers, toolbars,
        // popups, menus or the entire app). Stop deterministically under UI/transport pressure.
        let layout: Set<String> = ["AXWindow","AXGroup","AXSplitGroup","AXLayoutArea","AXGrid","AXRow","AXColumn","AXCell"]
        let end = ProcessInfo.processInfo.systemUptime + 1.75
        var queue: [(AXUIElement,Int)] = [(f.window,0)], seen: [AXUIElement] = [], out: [Node] = []
        var i = 0, truncated = false
        while i < queue.count {
            if ProcessInfo.processInfo.systemUptime >= end || out.count >= 64 { truncated = true; break }
            let (el,depth) = queue[i]; i += 1
            if seen.contains(where:{ equal($0,el) }) { continue }
            seen.append(el)
            guard let role = string(el,"AXRole") else { truncated = true; continue }
            if let node = calculatorNode(el,role,f) { out.append(node) }
            guard layout.contains(role) else { continue }
            guard let count = childCount(el,"AXChildren") else { truncated = true; continue }
            guard depth < 12 else { truncated = truncated || count > 0; continue }
            let take = min(count,40,max(0,180-queue.count))
            truncated = truncated || count > take
            guard let list = children(el,max:take) else { truncated = true; continue }
            queue.append(contentsOf:list.map{ ($0,depth+1) })
        }
        return (out,truncated)
    }
    func perform(_ request: Request) throws -> Object {
        switch request {
        case .observe:
            snapshot = nil
            let f = try focus(), (nodes,trunc) = try scan(f)
            guard sameWindow(f,try focus()) else { throw Fault.focus_changed }
            let id = UUID().uuidString
            snapshot = Snapshot(id:id,at:ProcessInfo.processInfo.systemUptime,focus:f,nodes:nodes,truncated:trunc)
            return ["ok":true,"app":scope.rawValue,"snapshot":id,"truncated":trunc,
                    "nodes":nodes.enumerated().map{ $0.element.wire($0.offset+1) }]
        case .press(let id,let ref): return try mutate(id,ref,nil)
        case .setValue(let id,let ref,let text): return try mutate(id,ref,text)
        }
    }
    private func mutate(_ id: String,_ ref: String,_ text: String?) throws -> Object {
        let saved = snapshot; snapshot = nil  // single-use, even if the action fails
        guard let old = saved, old.id == id, ProcessInfo.processInfo.systemUptime-old.at <= 60 else { throw Fault.stale_snapshot }
        guard let index = Int(ref.dropFirst()), (1...64).contains(index), index <= old.nodes.count else { throw Fault.invalid_target }
        let target = old.nodes[index-1]
        guard target.actions == [text == nil ? "press" : "setValue"] else { throw Fault.invalid_target }
        let f = try focus()
        guard sameWindow(f,old.focus) else { throw Fault.focus_changed }
        let (current,truncated) = try scan(f)
        // Never dispatch against an incomplete tree. A changed display/selection/control set
        // invalidates the old intent, even if the native target still exists.
        guard !old.truncated && !truncated, old.nodes.count == current.count,
              zip(old.nodes,current).allSatisfy({ $0.0.same($0.1) }) else { throw Fault.stale_snapshot }
        guard sameWindow(f,try focus()), equal(ax(target.element,"AXWindow"),f.window) else { throw Fault.focus_changed }
        let result: AXError
        if let text = text {
            guard scope == .textEdit, blankScratch(target.element,f) else { throw Fault.invalid_target }
            // Insert into an empty selection rather than replacing the entire AXValue.
            guard sameWindow(f,try focus()) else { throw Fault.focus_changed }
            result = AXUIElementSetAttributeValue(target.element,"AXSelectedText" as CFString,text as CFString)
        } else {
            guard scope == .calculator,
                  calculatorNode(target.element,"AXButton",f).map({$0.same(target)}) == true else { throw Fault.invalid_target }
            guard sameWindow(f,try focus()) else { throw Fault.focus_changed }
            result = AXUIElementPerformAction(target.element,"AXPress" as CFString)
        }
        // After dispatch a communication error is not evidence that nothing happened.
        guard result == .success, let afterwards = try? focus(), sameWindow(f,afterwards) else { throw Fault.outcome_unknown }
        return ["ok":true,"performed":true]
    }
}
#endif

// Bounded streaming framing: read fixed-size chunks, discard oversized lines without buffering
// them, and never log a request (it can contain user text). EOF/kill destroys every reference.
func serve(_ handler: (Request) throws -> Object) {
    var line = Data(), dropping = false
    func finish() {
        defer { line.removeAll(keepingCapacity:true); dropping = false }
        guard !dropping, !line.isEmpty, let obj = (try? JSONSerialization.jsonObject(with:line)) as? Object else {
            emit(Fault.invalid_request.response); return
        }
        do { emit(try handler(parse(obj))) }
        catch let error as Fault { emit(error.response) }
        catch { emit(Fault.unavailable.response) }
    }
    while true {
        let chunk = FileHandle.standardInput.availableData
        if chunk.isEmpty { break }
        for b in chunk {
            if b == 10 { finish(); continue }
            if !dropping {
                if line.count >= 8192 { dropping = true; line.removeAll(keepingCapacity:true) }
                else { line.append(b) }
            }
        }
    }
    // NDJSON requests need a delimiter: never perform an action from a torn final frame.
    if !line.isEmpty || dropping { emit(Fault.invalid_request.response) }
}
@main
private enum Main {
static func main() {
let args = Array(CommandLine.arguments.dropFirst())
if args == ["--self-test"] {
    let id = UUID().uuidString
    let tests = [
        canonicalButton("7") == "7", canonicalButton("Multiplication") == "×",
        canonicalButton("open") == nil, safeNumber("−12.3"), !safeNumber("contact me"),
        safeText("hello"), !safeText("a\nb"), !safeText(String(repeating:"x",count:513)),
        (try? parse(["op":"observe","untrusted":true])) == nil,
        (try? parse(["op":"press","snapshot":id,"ref":"n0"])) == nil,
        (try? parse(["op":"setValue","snapshot":id,"ref":"n1","text":"hello"])) != nil,
        Scope(rawValue:"com.apple.Safari") == nil
    ]
    let ok = !tests.contains(false); emit(["ok":ok,"selfTest":ok]); exit(ok ? 0 : 1)
}
// The signed desktop preview exposes only Calculator. Do not open an AX session for any other app.
guard args == ["--bundle", Scope.calculator.rawValue] else {
    emit(Fault.unsupported.response); exit(2)
}
#if os(macOS)
let session = Session(.calculator)
serve(session.perform)
#else
serve { _ in throw Fault.unsupported }
#endif

}
}
