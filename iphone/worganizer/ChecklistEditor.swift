import SwiftUI

struct ChecklistEditor {
    let item: Todo
    let assignmentColor: Color?
    let focus: RowFocus?
    let onChange: (String) -> Void
    let onReturn: (NSRange) -> Void
    let onBackspace: () -> Void
    let onEndEditing: () -> Void
}

#if canImport(UIKit)
import UIKit

extension ChecklistEditor: UIViewRepresentable {
    func makeUIView(context: Context) -> RowTextView {
        let view = RowTextView()
        view.textDragInteraction?.isEnabled = false
        view.backgroundColor = .clear
        view.isScrollEnabled = false
        view.textContainer.lineFragmentPadding = 0
        view.textContainerInset = UIEdgeInsets(top: 7, left: 0, bottom: 7, right: 0)
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.delegate = view
        return view
    }

    func updateUIView(_ view: RowTextView, context: Context) {
        let colorChanged = view.editor?.assignmentColor != assignmentColor
        view.editor = self
        let changed = view.text != item.title && view.markedTextRange == nil
        if changed {
            view.text = item.title
        }
        if changed || colorChanged || view.completed != item.completed {
            view.updateStyle()
        }
        view.applyFocus()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: RowTextView, context: Context) -> CGSize? {
        guard let width = proposal.width else { return nil }
        let size = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: max(36, size.height))
    }
}

final class RowTextView: UITextView, UITextViewDelegate {
    var editor: ChecklistEditor?
    private var lastFocus: UUID?
    private(set) var completed: Bool?

    func updateStyle() {
        let completed = editor?.item.completed == true
        self.completed = completed
        let attributes: [NSAttributedString.Key: Any] = [
            .font: UIFont.preferredFont(forTextStyle: .body),
            .foregroundColor: editor?.assignmentColor.map { UIColor($0) }
                ?? (completed ? UIColor.secondaryLabel : UIColor.label),
            .strikethroughStyle: completed ? NSUnderlineStyle.single.rawValue : 0
        ]
        let range = NSRange(location: 0, length: textStorage.length)
        textStorage.addAttributes(attributes, range: range)
        typingAttributes = attributes
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        applyFocus()
    }

    func applyFocus() {
        guard window != nil, let editor, let focus = editor.focus,
              focus.item === editor.item, focus.id != lastFocus else { return }
        lastFocus = focus.id
        DispatchQueue.main.async { [weak self] in
            guard let self, self.window != nil, self.editor?.focus?.id == focus.id else { return }
            self.becomeFirstResponder()
            self.selectedRange = NSRange(location: min(focus.offset, self.textStorage.length), length: 0)
        }
    }

    override func insertText(_ text: String) {
        if text == "\n" && markedTextRange == nil {
            editor?.onReturn(selectedRange)
        } else {
            super.insertText(text)
        }
    }

    override func deleteBackward() {
        if !hasText && markedTextRange == nil {
            editor?.onBackspace()
        } else {
            super.deleteBackward()
        }
    }

    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        if text == "\n" {
            editor?.onReturn(range)
            return false
        }
        if range.length == textStorage.length && text.allSatisfy(\.isWhitespace) && !text.isEmpty {
            return false
        }
        if text.contains(where: \.isNewline), let selection = Range(range, in: self.text) {
            let singleLine = text.split(whereSeparator: \.isNewline).joined(separator: " ")
            self.text.replaceSubrange(selection, with: singleLine)
            selectedRange = NSRange(location: range.location + singleLine.utf16.count, length: 0)
            textViewDidChange(self)
            return false
        }
        return true
    }

    func textViewDidChange(_ textView: UITextView) {
        editor?.onChange(text)
    }

    func textViewDidBeginEditing(_ textView: UITextView) {
        editor?.item.isEditing = true
    }

    func textViewDidEndEditing(_ textView: UITextView) {
        editor?.item.isEditing = false
        editor?.onEndEditing()
    }
}
#else
extension ChecklistEditor: View {
    var body: some View {
        TextField("", text: Binding(get: { item.title }, set: onChange))
            .textFieldStyle(.plain)
            .strikethrough(item.completed)
            .onSubmit { onReturn(NSRange(location: item.title.utf16.count, length: 0)) }
    }
}
#endif
