import { useState, type ComponentPropsWithoutRef } from 'react';
import { Eye, EyeOff } from 'lucide-react';

export default function PasswordInput({ className, wrapperClassName = '', ...props }: Omit<ComponentPropsWithoutRef<'input'>, 'type'> & { wrapperClassName?: string }) {
    const [visible, setVisible] = useState(false);
    const label = visible ? 'پنهان‌کردن رمز' : 'نمایش رمز';
    const Icon = visible ? EyeOff : Eye;
    return <span className={`relative block ${wrapperClassName}`}>
        <input {...props} type={visible ? 'text' : 'password'} spellCheck={false} className={`${className ?? 'input w-full'} !pl-11`} />
        <button type="button" title={label} aria-label={label} aria-pressed={visible} disabled={props.disabled} className="btn-icon absolute bottom-0 left-0 h-10 w-10 text-dark-300" onClick={() => setVisible(value => !value)}>
            <Icon aria-hidden="true" className="h-4 w-4" />
        </button>
    </span>;
}
