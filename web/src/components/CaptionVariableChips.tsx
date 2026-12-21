import type { RefObject } from 'react';

const variables = ['[عنوان]', '[سازنده]', '[لینک]', '[پلتفرم]', '[نوع]', '[کیفیت]'];

type Props = {
    editor: RefObject<HTMLTextAreaElement>;
    value: string;
    onChange: (value: string) => void;
};

export default function CaptionVariableChips({ editor, value, onChange }: Props) {
    const insert = (token: string) => {
        const input = editor.current;
        if (!input || input.disabled) return;
        const { selectionStart, selectionEnd, maxLength } = input;
        const next = value.slice(0, selectionStart) + token + value.slice(selectionEnd);
        input.focus();
        if (maxLength >= 0 && next.length > maxLength) return;
        onChange(next);
        const caret = selectionStart + token.length;
        requestAnimationFrame(() => {
            if (document.activeElement === input) input.setSelectionRange(caret, caret);
        });
    };

    return <div className="mt-3 flex flex-wrap justify-start gap-2" dir="rtl" role="group" aria-label="درج متغیر در محل نشانگر">
        {variables.map(token => <button key={token} type="button" onClick={() => insert(token)} className="rounded-lg border border-primary-400/15 bg-primary-500/[.08] px-2.5 py-1.5 text-xs text-primary-100 transition hover:bg-primary-500/15">{token}</button>)}
    </div>;
}
