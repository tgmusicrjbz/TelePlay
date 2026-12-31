import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { JobModelPicker, QuickVoiceControls } from './SpeechPickers';

it('selects a model for this job or restores account routing', ()=>{
    const change=vi.fn();
    render(<JobModelPicker label="مدل رونویسی" models={[{label:'Flash',value:'flash',cost:2,description:''}]}
        value="" onChange={change} recommended="Lite"/>);
    const button=screen.getByRole('button',{name:'مدل رونویسی'});
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('option',{name:'Flash'}));
    expect(change).toHaveBeenCalledWith('flash');
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('option',{name:/پیش‌فرض/}));
    expect(change).toHaveBeenLastCalledWith('');
});

it('shows gender on each voice and offers presets alongside a custom tone', ()=>{
    const onVoice=vi.fn(), onStyle=vi.fn();
    render(<QuickVoiceControls voice="Kore" style="آرام" defaultStyle="آرام" onVoice={onVoice} onStyle={onStyle}
        voices={[{value:'Kore',label:'Kore',gender:'female'},{value:'Puck',label:'Puck',gender:'male'}]}/>);
    expect(screen.getByRole('img',{name:'زن'})).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:'گوینده'}));
    const options=within(screen.getByRole('listbox'));
    expect(options.getByRole('img',{name:'زن'})).toBeVisible();
    expect(options.getByRole('img',{name:'مرد'})).toBeVisible();
    fireEvent.click(options.getByText('Puck'));
    expect(onVoice).toHaveBeenCalledWith('Puck');
    fireEvent.click(screen.getByRole('button',{name:'لحن'}));
    fireEvent.click(screen.getByRole('option',{name:'رسمی و شمرده'}));
    expect(onStyle).toHaveBeenCalledWith('رسمی و شمرده');
});
