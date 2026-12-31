import type { AIModelOption, TTSVoice } from '../lib/api';
import CustomSelect from './CustomSelect';

export const readingStyles = [
    'آرام و صمیمی', 'رسمی و شمرده', 'پرانرژی و هیجان‌انگیز',
    'داستانی و احساسی', 'نجواگونه و نزدیک', 'آموزشی و بسیار واضح',
];

type Voice = Pick<TTSVoice,'value'|'label'|'gender'>;

function GenderIcon({gender}: {gender: Voice['gender']}) {
    const female = gender === 'female';
    const label = female ? 'زن' : 'مرد';
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round" role="img" aria-label={label}
        className="h-[18px] w-[18px] shrink-0 text-primary-300">
        <title>{label}</title>
        {female ? <><circle cx="12" cy="8.5" r="6.5"/><path d="M12 15v7m-4-3h8"/></>
            : <><circle cx="9" cy="15" r="6.5"/><path d="m14 10 7-7m-7 0h7v7"/></>}
    </svg>;
}

export function voiceOptions(voices: Voice[], compact = false) {
    return voices.map(item => ({
        value: item.value,
        label: compact ? item.value : item.label.replace(/^[^\p{L}\p{N}]+/u, ''),
        icon: <GenderIcon gender={item.gender}/>,
    }));
}

export function QuickVoiceControls({voices, voice, style, defaultStyle, onVoice, onStyle}: {
    voices: Voice[]; voice: string; style: string; defaultStyle:string; onVoice: (value:string)=>void; onStyle: (value:string)=>void;
}) {
    const styles = Array.from(new Set([defaultStyle, ...readingStyles]));
    return <div className="grid min-w-0 grid-cols-2 gap-2">
        <CustomSelect label="گوینده" value={voice} onChange={onVoice} options={voiceOptions(voices,true)}
            disabled={!voices.length} menuMinWidth={180}/>
        <CustomSelect label="لحن" value={style} onChange={onStyle} menuMinWidth={210}
            options={styles.map(value=>({value,label:value}))}/>
    </div>;
}

export function JobModelPicker({label, models, recommended, value, onChange}: {
    label: string; models: AIModelOption[]; recommended: string; value: string; onChange: (value:string)=>void;
}) {
    return <CustomSelect label={label} value={value} onChange={onChange} menuMinWidth={295}
        disabled={!models.length} options={[
            {value:'', label:'پیش‌فرض · '+recommended},
            ...models.map(({value,label})=>({value,label})),
        ]}/>;
}
