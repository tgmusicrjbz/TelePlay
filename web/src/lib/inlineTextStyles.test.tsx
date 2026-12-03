import {render} from '@testing-library/react';
import {describe,expect,it} from 'vitest';
import MarkdownContent from '../components/MarkdownContent';
import {applyInlineStyleChange,rangeForInlineSelection,removeInlineSelection,repairLegacyInlineStyles,resolveInlineSelection,sourceStyleAt,updateInlineStyle} from './inlineTextStyles';

describe('inline text formatting',()=>{
    it('replaces an existing highlight instead of nesting Markdown links',()=>{
        const source='پیش [سلام دنیا](komod-style://highlight/yellow) پس';
        const start=source.indexOf('سلام'),end=start+'سلام دنیا'.length;
        const parent=sourceStyleAt(source,start,end);
        const next=updateInlineStyle(source,{start,end,text:'سلام دنیا',...(parent||{})},{kind:'highlight',value:'pink'});
        expect(next).toBe('پیش [سلام دنیا](komod-style://highlight/pink) پس');
        expect(updateInlineStyle(next!,{start,end,text:'سلام دنیا',...sourceStyleAt(next!,start,end)},{kind:'highlight',value:'pink'})).toBe('پیش سلام دنیا پس');
    });

    it('splits a partially recolored highlight and preserves the other words',()=>{
        const source='[سلام دنیا](komod-style://highlight/yellow)';
        const start=source.indexOf('دنیا'),end=start+'دنیا'.length;
        const next=updateInlineStyle(source,{start,end,text:'دنیا',...sourceStyleAt(source,start,end)},{kind:'highlight',value:'blue'});
        expect(next).toBe('[سلام ](komod-style://highlight/yellow)[دنیا](komod-style://highlight/blue)');
    });

    it('repairs previously nested highlight links when opening a note',()=>{
        const broken='[سلام [دنیا](komod-style://highlight/pink) دوباره](komod-style://highlight/yellow)';
        expect(repairLegacyInlineStyles(broken)).toBe('[سلام ](komod-style://highlight/yellow)[دنیا](komod-style://highlight/pink)[ دوباره](komod-style://highlight/yellow)');
    });

    it('targets the chosen repeated phrase and keeps the browser selection on rerender',()=>{
        const source='سلام، سلام [دنیا](komod-style://highlight/yellow)';
        const {container,rerender}=render(<MarkdownContent content={source}/>);
        const paragraph=container.querySelector('p')!;
        const text=paragraph.firstChild!;
        const start=text.textContent!.lastIndexOf('سلام');
        const range=document.createRange();range.setStart(text,start);range.setEnd(text,start+'سلام'.length);
        const selection=resolveInlineSelection(source,range);
        expect(selection?.start).toBe(source.indexOf('سلام',1));
        expect(updateInlineStyle(source,selection!,{kind:'italic'})).toBe('سلام، *سلام* [دنیا](komod-style://highlight/yellow)');
        window.getSelection()!.removeAllRanges();window.getSelection()!.addRange(range);
        rerender(<MarkdownContent content={source}/>);
        expect(paragraph).toBe(container.querySelector('p'));
        expect(window.getSelection()?.toString()).toBe('سلام');
    });

    it('resolves a selection inside a highlighted span from the rendered Markdown',()=>{
        const source='[سلام دنیا](komod-style://highlight/yellow)';
        const {container}=render(<MarkdownContent content={source}/>);
        const styled=container.querySelector('[data-inline-style-start]')!;
        const range=document.createRange();range.selectNodeContents(styled);
        const selection=resolveInlineSelection(source,range);
        expect(selection).toMatchObject({start:1,end:1+'سلام دنیا'.length,styleStart:0,styleEnd:source.length});
    });

    it('renders italic text inside a highlight',()=>{
        const source='[سلام](komod-style://highlight/yellow)';
        const start=source.indexOf('سلام'),end=start+'سلام'.length;
        const updated=updateInlineStyle(source,{start,end,text:'سلام',...sourceStyleAt(source,start,end)},{kind:'italic'});
        const {container}=render(<MarkdownContent content={updated!}/>);
        expect(container.querySelector('[data-inline-style-start] em')).toHaveClass('italic');
        const styled=container.querySelector('[data-inline-style-start]')!;
        const range=document.createRange();range.selectNodeContents(styled);
        const selection=resolveInlineSelection(updated!,range);
        expect(selection?.text).toBe('*سلام*');
        expect(updateInlineStyle(updated!,selection!,{kind:'highlight',value:'pink'})).toBe('[*سلام*](komod-style://highlight/pink)');
    });

    it('keeps highlight while adding a text color to the same selection',()=>{
        const source='[سلام](komod-style://highlight/yellow)';
        const start=source.indexOf('سلام'),end=start+'سلام'.length;
        const next=updateInlineStyle(source,{start,end,text:'سلام',...sourceStyleAt(source,start,end)},{kind:'color',value:'blue'});
        expect(next).toBe('[سلام](komod-style://highlight/yellow,color/blue)');
        const {container}=render(<MarkdownContent content={next!}/>);
        const styled=container.querySelector('[data-inline-style-start]') as HTMLElement;
        expect(styled.style.backgroundColor).toBe('rgb(253, 230, 138)');
        expect(styled.style.color).toBe('rgb(96, 165, 250)');
    });

    it('can reset either color independently without removing the other',()=>{
        const source='[سلام](komod-style://highlight/yellow,color/blue)';
        const selected={start:1,end:5,text:'سلام',...sourceStyleAt(source,1,5)};
        expect(updateInlineStyle(source,selected,{kind:'color'})).toBe('[سلام](komod-style://highlight/yellow)');
        expect(updateInlineStyle(source,selected,{kind:'highlight'})).toBe('[سلام](komod-style://color/blue)');
        expect(updateInlineStyle('سلام',{start:0,end:4,text:'سلام'},{kind:'highlight'})).toBe('سلام');
    });

    it('keeps the same repeated phrase selected while applying multiple styles',()=>{
        const source='سلام سلام';
        const {container,rerender}=render(<MarkdownContent content={source}/>);
        const text=container.querySelector('p')!.firstChild!;
        const range=document.createRange();range.setStart(text,5);range.setEnd(text,9);
        const selected=resolveInlineSelection(source,range)!;
        const first=applyInlineStyleChange(source,selected,{kind:'highlight',value:'yellow'})!;
        rerender(<MarkdownContent content={first.content}/>);
        const restored=rangeForInlineSelection(container,first.content,first.selection,'سلام');
        expect(restored?.toString()).toBe('سلام');
        expect(resolveInlineSelection(first.content,restored!)?.start).toBe(first.selection.start);
        const second=applyInlineStyleChange(first.content,first.selection,{kind:'color',value:'blue'})!;
        expect(second.content).toBe('سلام [سلام](komod-style://highlight/yellow,color/blue)');
        rerender(<MarkdownContent content={second.content}/>);
        expect(rangeForInlineSelection(container,second.content,second.selection,'سلام')?.toString()).toBe('سلام');
    });

    it('restores a plain text selection after adding italic Markdown',()=>{
        const source='سلام دنیا';
        const selected={start:5,end:9,text:'دنیا'};
        const changed=applyInlineStyleChange(source,selected,{kind:'italic'})!;
        const {container}=render(<MarkdownContent content={changed.content}/>);
        const restored=rangeForInlineSelection(container,changed.content,changed.selection,'دنیا');
        expect(restored?.toString()).toBe('دنیا');
        expect(resolveInlineSelection(changed.content,restored!)?.start).toBe(changed.selection.start);
    });

    it('toggles strike, code and equation markup around the same selection',()=>{
        const selected={start:0,end:3,text:'x+y'};
        for(const [kind,expected,selector] of [
            ['strike','~~x+y~~','del'],
            ['code','`x+y`','code'],
            ['equation','$x+y$','.katex'],
        ] as const){
            const changed=applyInlineStyleChange('x+y',selected,{kind})!;
            expect(changed.content).toBe(expected);
            expect(applyInlineStyleChange(changed.content,changed.selection,{kind})?.content).toBe('x+y');
            const {container,unmount}=render(<MarkdownContent content={changed.content}/>);
            expect(container.querySelector(selector)).not.toBeNull();
            unmount();
        }
    });

    it('cuts text from a highlighted span without leaving broken Markdown',()=>{
        const source='[سلام دنیا](komod-style://highlight/yellow)';
        const start=source.indexOf('دنیا');
        const selected={start,end:start+4,text:'دنیا',...sourceStyleAt(source,start,start+4)};
        expect(removeInlineSelection(source,selected)).toBe('[سلام ](komod-style://highlight/yellow)');
        expect(removeInlineSelection('`code`',{start:1,end:5,text:'code'})).toBe('');
    });

    it('can mark previously highlighted text as code or an equation',()=>{
        const source='[x+y](komod-style://highlight/yellow)';
        const selected={start:1,end:4,text:'x+y',...sourceStyleAt(source,1,4)};
        for(const [kind,selector] of [['code','code'],['equation','.katex']] as const){
            const changed=applyInlineStyleChange(source,selected,{kind})!;
            const {container,unmount}=render(<MarkdownContent content={changed.content}/>);
            expect(container.querySelector(`[data-inline-style-start] ${selector}`)).not.toBeNull();
            unmount();
        }
    });
});
