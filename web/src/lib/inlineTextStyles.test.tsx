import {render,waitFor} from '@testing-library/react';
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
        expect(container.querySelector('em [data-inline-style-start]')).toBeTruthy();
        const styled=container.querySelector('[data-inline-style-start]')!;
        const range=document.createRange();range.selectNodeContents(styled);
        const selection=resolveInlineSelection(updated!,range);
        expect(selection?.text).toBe('سلام');
        expect(updateInlineStyle(updated!,selection!,{kind:'highlight',value:'pink'})).toBe('*[سلام](komod-style://highlight/pink)*');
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

    it('toggles strike, code and equation markup around the same selection',async()=>{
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
            await waitFor(()=>expect(container.querySelector(selector)).not.toBeNull(),{timeout:4000});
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

    it('can mark previously highlighted text as code or an equation',async()=>{
        const source='[x+y](komod-style://highlight/yellow)';
        const selected={start:1,end:4,text:'x+y',...sourceStyleAt(source,1,4)};
        for(const [kind,selector] of [['code','code'],['equation','.katex']] as const){
            const changed=applyInlineStyleChange(source,selected,{kind})!;
            const {container,unmount}=render(<MarkdownContent content={changed.content}/>);
            await waitFor(()=>expect(container.querySelector(`[data-inline-style-start] ${selector}`)).not.toBeNull(),{timeout:4000});
            unmount();
        }
    });

    it('highlights a mixed selection while keeping bold and text colors',()=>{
        const source='[آغاز](komod-style://highlight/orange) و **متن بولد** [رنگی](komod-style://color/purple) پایان';
        const {container,rerender}=render(<MarkdownContent content={source}/>);
        const paragraph=container.querySelector('p')!;
        const range=document.createRange();
        range.setStart(paragraph.querySelector('[data-inline-style-start]')!.firstChild!,0);
        range.setEnd(paragraph.lastChild!,paragraph.lastChild!.textContent!.length);
        const visibleText=range.toString();
        const selection=resolveInlineSelection(source,range);
        expect(selection?.mixed).toBeDefined();
        const first=applyInlineStyleChange(source,selection!,{kind:'highlight',value:'yellow'})!;
        rerender(<MarkdownContent content={first.content}/>);
        expect(container.querySelector('strong')).toHaveTextContent('متن بولد');
        const purple=Array.from(container.querySelectorAll<HTMLElement>('[data-inline-style-start]')).find(item=>item.textContent==='رنگی')!;
        expect(purple.style.backgroundColor).toBe('rgb(253, 230, 138)');
        expect(purple.style.color).toBe('rgb(192, 132, 252)');
        const restored=rangeForInlineSelection(container,first.content,first.selection,visibleText);
        expect(restored?.toString()).toBe(visibleText);
        const secondSelection=resolveInlineSelection(first.content,restored!)!;
        const second=applyInlineStyleChange(first.content,secondSelection,{kind:'highlight'})!;
        rerender(<MarkdownContent content={second.content}/>);
        expect(container.querySelector('strong')).toHaveTextContent('متن بولد');
        const stillColored=Array.from(container.querySelectorAll<HTMLElement>('[data-inline-style-start]')).find(item=>item.textContent==='رنگی')!;
        expect(stillColored.style.backgroundColor).toBe('');
        expect(stillColored.style.color).toBe('rgb(192, 132, 252)');
    });

    it('formats a selection across paragraphs without combining the paragraphs',()=>{
        const source='[اول](komod-style://color/blue) ساده\n\n**دوم** پایان';
        const {container,rerender}=render(<MarkdownContent content={source}/>);
        const paragraphs=container.querySelectorAll('p');
        const range=document.createRange();
        range.setStart(paragraphs[0].querySelector('[data-inline-style-start]')!.firstChild!,0);
        range.setEnd(paragraphs[1].lastChild!,paragraphs[1].lastChild!.textContent!.length);
        const visibleText=range.toString();
        const selection=resolveInlineSelection(source,range);
        expect(selection?.mixed).toBeDefined();
        const changed=applyInlineStyleChange(source,selection!,{kind:'highlight',value:'green'})!;
        rerender(<MarkdownContent content={changed.content}/>);
        expect(container.querySelectorAll('p')).toHaveLength(2);
        expect(container.querySelector('strong')).toHaveTextContent('دوم');
        expect(rangeForInlineSelection(container,changed.content,changed.selection,visibleText)?.toString()).toBe(visibleText);
    });

    it('keeps bold spanning a colored phrase while highlighting the whole range',()=>{
        const source='**متن [رنگی](komod-style://color/purple) بولد**';
        const {container,rerender}=render(<MarkdownContent content={source}/>);
        const strong=container.querySelector('strong')!;
        const range=document.createRange();range.selectNodeContents(strong);
        const selection=resolveInlineSelection(source,range);
        expect(selection?.mixed).toBeDefined();
        const changed=applyInlineStyleChange(source,selection!,{kind:'highlight',value:'green'})!;
        rerender(<MarkdownContent content={changed.content}/>);
        expect(container.querySelector('strong')).toHaveTextContent('متن رنگی بولد');
        const color=Array.from(container.querySelectorAll<HTMLElement>('[data-inline-style-start]')).find(item=>item.textContent==='رنگی')!;
        expect(color.style.color).toBe('rgb(192, 132, 252)');
        expect(color.style.backgroundColor).toBe('rgb(134, 239, 172)');
    });

    it('sets one text color across plain, highlighted and already colored words',()=>{
        const source='ساده [روشن](komod-style://highlight/yellow) [رنگی](komod-style://color/purple)';
        const {container,rerender}=render(<MarkdownContent content={source}/>);
        const paragraph=container.querySelector('p')!;
        const range=document.createRange();range.setStart(paragraph.firstChild!,0);
        const last=paragraph.querySelectorAll('[data-inline-style-start]')[1];
        range.setEnd(last.firstChild!,last.firstChild!.textContent!.length);
        const visibleText=range.toString();
        const selection=resolveInlineSelection(source,range)!;
        expect(selection.mixed).toBeDefined();
        const changed=applyInlineStyleChange(source,selection,{kind:'color',value:'blue'})!;
        rerender(<MarkdownContent content={changed.content}/>);
        const styles=Array.from(container.querySelectorAll<HTMLElement>('[data-inline-style-start]'));
        expect(styles.filter(item=>item.style.color==='rgb(96, 165, 250)').map(item=>item.textContent).join('')).toContain('ساده');
        expect(styles.find(item=>item.textContent==='روشن')!.style.backgroundColor).toBe('rgb(253, 230, 138)');
        expect(styles.find(item=>item.textContent==='رنگی')!.style.color).toBe('rgb(96, 165, 250)');
        const restored=rangeForInlineSelection(container,changed.content,changed.selection,visibleText)!;
        const cleared=applyInlineStyleChange(changed.content,resolveInlineSelection(changed.content,restored)!,{kind:'resetColors'})!;
        rerender(<MarkdownContent content={cleared.content}/>);
        expect(container.querySelectorAll('[data-inline-style-start]')).toHaveLength(0);
    });

    it('can make mixed plain and colored text bold without removing its color',()=>{
        const source='ساده [رنگی](komod-style://color/purple) **بولد**';
        const {container,rerender}=render(<MarkdownContent content={source}/>);
        const paragraph=container.querySelector('p')!;
        const range=document.createRange();range.setStart(paragraph.firstChild!,0);
        const last=paragraph.querySelector('strong')!.firstChild!;
        range.setEnd(last,last.textContent!.length);
        const selection=resolveInlineSelection(source,range)!;
        const changed=applyInlineStyleChange(source,selection,{kind:'bold'})!;
        rerender(<MarkdownContent content={changed.content}/>);
        const boldText=Array.from(container.querySelectorAll('strong')).map(item=>item.textContent).join(' ');
        expect(boldText).toContain('ساده');
        expect(boldText).toContain('رنگی');
        expect(boldText).toContain('بولد');
        const purple=Array.from(container.querySelectorAll<HTMLElement>('[data-inline-style-start]')).find(item=>item.textContent==='رنگی')!;
        expect(purple.style.color).toBe('rgb(192, 132, 252)');
    });

    it('changes only the selected portions of differently styled spans',()=>{
        const source='پیش [سلام دنیا](komod-style://highlight/yellow) و [رنگی زیبا](komod-style://color/blue) پس';
        const {container,rerender}=render(<MarkdownContent content={source}/>);
        const spans=container.querySelectorAll('[data-inline-style-start]');
        const range=document.createRange();range.setStart(spans[0].firstChild!,5);range.setEnd(spans[1].firstChild!,5);
        const selection=resolveInlineSelection(source,range)!;
        expect(selection.mixed).toBeDefined();
        const changed=applyInlineStyleChange(source,selection,{kind:'highlight',value:'green'})!;
        rerender(<MarkdownContent content={changed.content}/>);
        const styled=Array.from(container.querySelectorAll<HTMLElement>('[data-inline-style-start]'));
        expect(styled.find(item=>item.textContent==='سلام ')!.style.backgroundColor).toBe('rgb(253, 230, 138)');
        expect(styled.find(item=>item.textContent==='دنیا')!.style.backgroundColor).toBe('rgb(134, 239, 172)');
        expect(styled.find(item=>item.textContent?.startsWith('رنگی'))!.style.color).toBe('rgb(96, 165, 250)');
        expect(styled.find(item=>item.textContent?.startsWith('رنگی'))!.style.backgroundColor).toBe('rgb(134, 239, 172)');
        expect(styled.find(item=>item.textContent?.includes('زیبا'))!.style.backgroundColor).toBe('');
    });

    it('toggles bold, italic and strike on the same mixed selection',()=>{
        for(const [kind,tag] of [['bold','strong'],['italic','em'],['strike','del']] as const){
            const source='[رنگی](komod-style://color/purple) و ساده';
            const {container,rerender,unmount}=render(<MarkdownContent content={source}/>);
            const paragraph=container.querySelector('p')!;
            const range=document.createRange();range.setStart(paragraph.querySelector('[data-inline-style-start]')!.firstChild!,0);range.setEnd(paragraph.lastChild!,paragraph.lastChild!.textContent!.length);
            const visible=range.toString();
            const first=applyInlineStyleChange(source,resolveInlineSelection(source,range)!,{kind})!;
            rerender(<MarkdownContent content={first.content}/>);
            expect(container.querySelector(tag)?.textContent).toContain('رنگی');
            const restored=rangeForInlineSelection(container,first.content,first.selection,visible)!;
            const second=applyInlineStyleChange(first.content,resolveInlineSelection(first.content,restored)!,{kind})!;
            rerender(<MarkdownContent content={second.content}/>);
            expect(container.querySelector(tag)).toBeNull();
            expect(container.querySelector<HTMLElement>('[data-inline-style-start]')?.style.color).toBe('rgb(192, 132, 252)');
            unmount();
        }
    });

    it('applies consecutive mixed formatting changes before the preview rerenders',()=>{
        const source='[رنگی](komod-style://color/purple) و ساده';
        const {container}=render(<MarkdownContent content={source}/>);
        const paragraph=container.querySelector('p')!;
        const range=document.createRange();range.setStart(paragraph.querySelector('[data-inline-style-start]')!.firstChild!,0);range.setEnd(paragraph.lastChild!,paragraph.lastChild!.textContent!.length);
        const selected=resolveInlineSelection(source,range)!;
        const first=applyInlineStyleChange(source,selected,{kind:'highlight',value:'yellow'})!;
        const second=applyInlineStyleChange(first.content,first.selection,{kind:'bold'})!;
        const third=applyInlineStyleChange(second.content,second.selection,{kind:'bold'})!;
        expect(third.content).toContain('[رنگی](komod-style://highlight/yellow,color/purple)');
        expect(third.content).not.toContain('**');
    });

    it('turns an already bold mixed selection off and back on',()=>{
        const source='**[رنگی](komod-style://color/purple) و ساده**';
        const {container}=render(<MarkdownContent content={source}/>);
        const strong=container.querySelector('strong')!;
        const range=document.createRange();range.selectNodeContents(strong);
        const first=applyInlineStyleChange(source,resolveInlineSelection(source,range)!,{kind:'bold'})!;
        expect(first.content).toBe('[رنگی](komod-style://color/purple) و ساده');
        const second=applyInlineStyleChange(first.content,first.selection,{kind:'bold'})!;
        expect(second.content).toBe(source);
    });

    it('toggles formatting on part of a styled span without changing its neighbors',()=>{
        for(const [kind,marker,tag] of [['bold','**','strong'],['italic','*','em'],['strike','~~','del']] as const){
            const source=`${marker}پیش انتخاب پس${marker}`;
            const {container,rerender,unmount}=render(<MarkdownContent content={source}/>);
            const text=container.querySelector(tag)!.firstChild!;
            const start=text.textContent!.indexOf('انتخاب');
            const range=document.createRange();range.setStart(text,start);range.setEnd(text,start+'انتخاب'.length);
            const first=applyInlineStyleChange(source,resolveInlineSelection(source,range)!,{kind})!;
            rerender(<MarkdownContent content={first.content}/>);
            expect(container.querySelector('p')?.textContent).toBe('پیش انتخاب پس');
            expect(Array.from(container.querySelectorAll(tag)).map(node=>node.textContent)).toEqual(['پیش ',' پس']);
            const restored=rangeForInlineSelection(container,first.content,first.selection,'انتخاب')!;
            const second=applyInlineStyleChange(first.content,resolveInlineSelection(first.content,restored)!,{kind})!;
            expect(second.content).toBe(source);
            unmount();
        }
    });

    it('removes bold from a colored phrase inside a longer bold span',()=>{
        const source='**پیش [رنگی](komod-style://color/purple) پس**';
        const {container,rerender}=render(<MarkdownContent content={source}/>);
        const styled=container.querySelector('[data-inline-style-start]')!;
        const range=document.createRange();range.selectNodeContents(styled);
        const first=applyInlineStyleChange(source,resolveInlineSelection(source,range)!,{kind:'bold'})!;
        rerender(<MarkdownContent content={first.content}/>);
        expect(container.querySelector('p')?.textContent).toBe('پیش رنگی پس');
        expect(Array.from(container.querySelectorAll('strong')).map(node=>node.textContent)).toEqual(['پیش ',' پس']);
        expect(container.querySelector<HTMLElement>('[data-inline-style-start]')?.style.color).toBe('rgb(192, 132, 252)');
        const restored=rangeForInlineSelection(container,first.content,first.selection,'رنگی')!;
        const second=applyInlineStyleChange(first.content,resolveInlineSelection(first.content,restored)!,{kind:'bold'})!;
        expect(second.content).toBe(source);
    });

    it('removes all selected formatting while preserving text outside the selection',()=>{
        const source='**پیش [رنگی](komod-style://highlight/yellow,color/blue,underline) و ادامه پس**';
        const {container,rerender}=render(<MarkdownContent content={source}/>);
        const paragraph=container.querySelector('p')!;
        const styled=paragraph.querySelector('[data-inline-style-start]')!;
        const range=document.createRange();range.setStart(styled.firstChild!,0);range.setEnd(paragraph.querySelector('strong')!.lastChild!, ' و ادامه'.length);
        const selected=resolveInlineSelection(source,range)!;
        const visible=range.toString();
        const changed=applyInlineStyleChange(source,selected,{kind:'resetFormatting'})!;
        rerender(<MarkdownContent content={changed.content}/>);
        expect(container.querySelector('p')?.textContent).toBe('پیش رنگی و ادامه پس');
        expect(container.querySelector('[data-inline-style-start]')).toBeNull();
        expect(changed.content).toContain('**پیش ');
        expect(changed.content).toContain(' پس**');
        expect(rangeForInlineSelection(container,changed.content,changed.selection,visible)).not.toBeNull();
    });

    it('clears formatting around an ordinary link without deleting the link',()=>{
        const source='**[رنگی](komod-style://color/purple) و [لینک](https://example.com) متن**';
        const {container,rerender}=render(<MarkdownContent content={source}/>);
        const paragraph=container.querySelector('p')!;
        const range=document.createRange();range.setStart(paragraph.querySelector('[data-inline-style-start]')!.firstChild!,0);range.setEnd(paragraph.querySelector('strong')!.lastChild!, ' متن'.length);
        const changed=applyInlineStyleChange(source,resolveInlineSelection(source,range)!,{kind:'resetFormatting'})!;
        rerender(<MarkdownContent content={changed.content}/>);
        expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
        expect(container.querySelector('[data-inline-style-start]')).toBeNull();
        expect(container.querySelector('strong')?.textContent).toBeUndefined();
    });

    it('clears inline code and formula delimiters from a fully selected value',()=>{
        for(const kind of ['code','equation'] as const){
            const first=applyInlineStyleChange('x*y',{start:0,end:3,text:'x*y'},{kind})!;
            const cleared=applyInlineStyleChange(first.content,first.selection,{kind:'resetFormatting'})!;
            expect(cleared.content).toBe('x*y');
        }
    });
});
