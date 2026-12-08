export const highlightColors = [
    {id:'yellow',label:'زرد',background:'#fde68a'},
    {id:'amber',label:'کهربایی',background:'#fcd34d'},
    {id:'orange',label:'نارنجی',background:'#fdba74'},
    {id:'green',label:'سبز',background:'#86efac'},
    {id:'teal',label:'فیروزه‌ای',background:'#5eead4'},
    {id:'blue',label:'آبی',background:'#93c5fd'},
    {id:'purple',label:'بنفش',background:'#d8b4fe'},
    {id:'pink',label:'صورتی',background:'#f9a8d4'},
    {id:'gray',label:'خاکستری',background:'#cbd5e1'},
] as const;

export const textColors = [
    {id:'red',label:'قرمز',foreground:'#f87171'},
    {id:'orange',label:'نارنجی',foreground:'#fb923c'},
    {id:'amber',label:'کهربایی',foreground:'#fbbf24'},
    {id:'green',label:'سبز',foreground:'#4ade80'},
    {id:'teal',label:'فیروزه‌ای',foreground:'#2dd4bf'},
    {id:'blue',label:'آبی',foreground:'#60a5fa'},
    {id:'purple',label:'بنفش',foreground:'#c084fc'},
    {id:'pink',label:'صورتی',foreground:'#f472b6'},
    {id:'gray',label:'خاکستری',foreground:'#cbd5e1'},
] as const;

export type InlineStyle = {highlight?:string;color?:string;underline?:boolean};
type MixedSelectionPosition = {startBlock:number;endBlock:number;startOffset:number;endOffset:number};
export type InlineSourceSelection = {start:number;end:number;text:string;styleStart?:number;styleEnd?:number;mixed?:MixedSelectionPosition};
export type InlineStyleChange = {kind:'highlight'|'color'|'resetColors'|'underline'|'bold'|'italic'|'strike'|'code'|'equation';value?:string};
export type InlineStyleResult = {content:string;selection:InlineSourceSelection};

export function sourceStyleAt(source:string,start:number,end:number):{styleStart:number;styleEnd:number}|null {
    const pattern=/\[([^\]\n]*)\]\((komod-style:\/\/[^)]+)\)/g;
    for(const match of source.matchAll(pattern)){
        if(!parseInlineStyleUrl(match[2]))continue;
        const labelStart=match.index+1,labelEnd=labelStart+match[1].length;
        if(start>=labelStart&&end<=labelEnd)return {styleStart:match.index,styleEnd:match.index+match[0].length};
    }
    return null;
}

function ancestor(node:Node):Element|null { return node.nodeType===Node.ELEMENT_NODE?node as Element:node.parentElement; }
function textBefore(root:Element,node:Node,offset:number):string {
    const range=document.createRange();range.selectNodeContents(root);range.setEnd(node,offset);return range.toString();
}

function sourceOffsetForVisibleText(source:string,block:Element,visibleOffset:number,boundary:'start'|'end'):number|null {
    const blockStart=Number(block.getAttribute('data-md-start'));
    const blockEnd=Number(block.getAttribute('data-md-end'));
    if(!Number.isFinite(blockStart)||!Number.isFinite(blockEnd))return null;
    const walker=document.createTreeWalker(block,NodeFilter.SHOW_TEXT);
    let node:Node|null,cursor=blockStart,visible=0,lastEnd:number|null=null,previousStyle:Element|null=null;
    while((node=walker.nextNode())){
        const value=node.textContent||'';
        if(!value)continue;
        const style=ancestor(node)?.closest('[data-inline-style-start]')||null;
        if(previousStyle&&previousStyle!==style)cursor=Math.max(cursor,Number(previousStyle.getAttribute('data-inline-style-end')));
        if(style&&style!==previousStyle)cursor=Math.max(cursor,Number(style.getAttribute('data-inline-style-start'))+1);
        const found=source.indexOf(value,cursor);
        if(found<0||found+value.length>blockEnd)return null;
        if(style){
            const styleStart=Number(style.getAttribute('data-inline-style-start'));
            const raw=source.slice(styleStart,Number(style.getAttribute('data-inline-style-end')));
            const label=/^\[([^\]\n]*)\]\((komod-style:\/\/[^)]+)\)$/.exec(raw);
            if(!label||found<styleStart+1||found+value.length>styleStart+1+label[1].length)return null;
        }
        if(visibleOffset===visible&&boundary==='start')return found;
        if(visibleOffset===visible&&boundary==='end')return lastEnd??found;
        if(visibleOffset>visible&&visibleOffset<visible+value.length)return found+visibleOffset-visible;
        if(visibleOffset===visible+value.length&&boundary==='end')return found+value.length;
        visible+=value.length;
        cursor=found+value.length;
        lastEnd=cursor;
        previousStyle=style;
    }
    return visibleOffset===visible?lastEnd:null;
}

function resolveMixedSelection(source:string,range:Range):InlineSourceSelection|null {
    const startBlock=ancestor(range.startContainer)?.closest('[data-md-block]');
    const endBlock=ancestor(range.endContainer)?.closest('[data-md-block]');
    const article=startBlock?.closest('.markdown-article');
    if(!startBlock||!endBlock||!article||article!==endBlock.closest('.markdown-article'))return null;
    const blocks=Array.from(article.querySelectorAll('[data-md-block]'));
    const startBlockIndex=blocks.indexOf(startBlock),endBlockIndex=blocks.indexOf(endBlock);
    if(startBlockIndex<0||endBlockIndex<startBlockIndex)return null;
    const startOffset=textBefore(startBlock,range.startContainer,range.startOffset).length;
    const endOffset=textBefore(endBlock,range.endContainer,range.endOffset).length;
    const start=sourceOffsetForVisibleText(source,startBlock,startOffset,'start');
    const end=sourceOffsetForVisibleText(source,endBlock,endOffset,'end');
    if(start===null||end===null||start>=end)return null;
    return {start,end,text:source.slice(start,end),mixed:{startBlock:startBlockIndex,endBlock:endBlockIndex,startOffset,endOffset}};
}

export function resolveInlineSelection(source:string,range:Range):InlineSourceSelection|null {
    const text=range.toString();
    if(!text.trim())return null;
    const startElement=ancestor(range.startContainer),endElement=ancestor(range.endContainer);
    if(!startElement||!endElement)return null;
    const startStyle=startElement.closest('[data-inline-style-start]');
    const endStyle=endElement.closest('[data-inline-style-start]');
    if(startStyle&&startStyle===endStyle&&!text.includes('\n')){
        const styleStart=Number(startStyle.getAttribute('data-inline-style-start'));
        const styleEnd=Number(startStyle.getAttribute('data-inline-style-end'));
        const raw=source.slice(styleStart,styleEnd);
        const match=/^\[([^\]\n]*)\]\((komod-style:\/\/[^)]+)\)$/.exec(raw);
        if(!match||!parseInlineStyleUrl(match[2]))return resolveMixedSelection(source,range);
        const before=textBefore(startStyle,range.startContainer,range.startOffset).length;
        if(startStyle.textContent!==match[1]){
            if(before!==0||text!==startStyle.textContent)return resolveMixedSelection(source,range);
            return {start:styleStart+1,end:styleStart+1+match[1].length,text:match[1],styleStart,styleEnd};
        }
        const start=styleStart+1+before;
        const end=start+text.length;
        return source.slice(start,end)===text?{start,end,text,styleStart,styleEnd}:resolveMixedSelection(source,range);
    }
    const block=startElement.closest('[data-md-block]');
    if(!block||block!==endElement.closest('[data-md-block]')||text.includes('\n'))return resolveMixedSelection(source,range);
    const blockStart=Number(block.getAttribute('data-md-start'));
    const blockEnd=Number(block.getAttribute('data-md-end'));
    if(!Number.isFinite(blockStart)||!Number.isFinite(blockEnd))return resolveMixedSelection(source,range);
    const ordinal=textBefore(block,range.startContainer,range.startOffset).split(text).length-1;
    const raw=source.slice(blockStart,blockEnd);
    const targets=Array.from(raw.matchAll(/\]\([^)]*\)/g),match=>({start:match.index+2,end:match.index+match[0].length-1}));
    let found=-1,count=0,cursor=0;
    while((cursor=raw.indexOf(text,cursor))!==-1){
        if(!targets.some(target=>cursor>=target.start&&cursor<target.end)){
            if(count===ordinal){found=cursor;break}
            count++;
        }
        cursor+=text.length;
    }
    if(found<0)return resolveMixedSelection(source,range);
    const start=blockStart+found,end=start+text.length;
    return source.slice(start,end)===text?{start,end,text}:resolveMixedSelection(source,range);
}

function rangeWithinText(root:Element,start:number,end:number):Range|null {
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    const range=document.createRange();
    let node:Node|null,offset=0,started=false,ended=false;
    while((node=walker.nextNode())){
        const length=node.textContent?.length||0;
        if(!started&&start>=offset&&start<=offset+length){range.setStart(node,start-offset);started=true}
        if(started&&end>=offset&&end<=offset+length){range.setEnd(node,end-offset);ended=true;break}
        offset+=length;
    }
    return started&&ended?range:null;
}

function textPointAt(root:Element,offset:number):{node:Node;offset:number}|null {
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    let node:Node|null,passed=0,last:Node|null=null;
    while((node=walker.nextNode())){
        const length=node.textContent?.length||0;
        if(offset<=passed+length)return {node,offset:offset-passed};
        passed+=length;last=node;
    }
    return offset===passed&&last?{node:last,offset:last.textContent?.length||0}:null;
}

export function rangeForInlineSelection(root:Element,source:string,selection:InlineSourceSelection,visibleText:string):Range|null {
    if(!visibleText)return null;
    if(selection.mixed){
        const blocks=Array.from(root.querySelectorAll('[data-md-block]'));
        const startBlock=blocks[selection.mixed.startBlock],endBlock=blocks[selection.mixed.endBlock];
        if(!startBlock||!endBlock)return null;
        const start=textPointAt(startBlock,selection.mixed.startOffset);
        const end=textPointAt(endBlock,selection.mixed.endOffset);
        if(!start||!end)return null;
        const range=document.createRange();range.setStart(start.node,start.offset);range.setEnd(end.node,end.offset);
        return range.toString()===visibleText?range:null;
    }
    if(selection.styleStart!==undefined){
        const styled=root.querySelector(`[data-inline-style-start="${selection.styleStart}"]`);
        if(styled){
            const raw=source.slice(selection.styleStart,selection.styleEnd);
            const match=/^\[([^\]\n]*)\]\((komod-style:\/\/[^)]+)\)$/.exec(raw);
            if(match){
                const labelStart=selection.styleStart+1;
                if(match[1]===styled.textContent){
                    const relativeStart=selection.start-labelStart;
                    const range=rangeWithinText(styled,relativeStart,relativeStart+visibleText.length);
                    if(range?.toString()===visibleText)return range;
                }
                if(selection.start===labelStart&&selection.end===labelStart+match[1].length&&styled.textContent===visibleText){
                    const range=document.createRange();range.selectNodeContents(styled);return range;
                }
            }
        }
    }
    const blocks=Array.from(root.querySelectorAll('[data-md-block]')).filter(block=>{
        const start=Number(block.getAttribute('data-md-start')),end=Number(block.getAttribute('data-md-end'));
        return start<=selection.start&&end>=selection.end;
    });
    const block=blocks.at(-1);
    if(!block)return null;
    const blockStart=Number(block.getAttribute('data-md-start'));
    const ordinal=source.slice(blockStart,selection.start).split(visibleText).length-1;
    const rendered=block.textContent||'';
    let cursor=0,match=-1;
    for(let index=0;index<=ordinal;index++){
        match=rendered.indexOf(visibleText,cursor);
        if(match<0)return null;
        cursor=match+visibleText.length;
    }
    const range=rangeWithinText(block,match,match+visibleText.length);
    return range?.toString()===visibleText?range:null;
}

export function parseInlineStyleUrl(url:string):InlineStyle|null {
    if(!url.startsWith('komod-style://'))return null;
    const style:InlineStyle={};
    for(const part of url.slice('komod-style://'.length).split(',')){
        if(part==='underline'){style.underline=true;continue}
        const [kind,value]=part.split('/');
        if(kind==='highlight'&&highlightColors.some(color=>color.id===value)){style.highlight=value;continue}
        if(kind==='color'&&textColors.some(color=>color.id===value)){style.color=value;continue}
        return null;
    }
    return Object.keys(style).length?style:null;
}

export function inlineStyleUrl(style:InlineStyle):string|null {
    const parts=[style.underline?'underline':'',style.highlight?`highlight/${style.highlight}`:'',style.color?`color/${style.color}`:''].filter(Boolean);
    return parts.length?`komod-style://${parts.join(',')}`:null;
}

export function repairLegacyInlineStyles(source:string):string {
    const nested=new RegExp('\\[([^\\[\\]\\n]*)\\[([^\\[\\]\\n]+)\\]\\((komod-style://[^)\\n]+)\\)([^\\[\\]\\n]*)\\]\\((komod-style://[^)\\n]+)\\)','g');
    let result=source;
    for(let depth=0;depth<4;depth++){
        const next=result.replace(nested,(original,prefix:string,middle:string,innerUrl:string,suffix:string,outerUrl:string)=>{
            const inner=parseInlineStyleUrl(innerUrl),outer=parseInlineStyleUrl(outerUrl);
            if(!inner||!outer)return original;
            const combined:InlineStyle={...outer,...inner};
            const wrap=(value:string,style:InlineStyle)=>value?`[${value}](${inlineStyleUrl(style)})`:'';
            return `${wrap(prefix,outer)}${wrap(middle,combined)}${wrap(suffix,outer)}`;
        });
        if(next===result)break;
        result=next;
    }
    return result;
}

type StyleSegment = {start:number;end:number;styleStart?:number;styleEnd?:number;style:InlineStyle};

function mixedStyleSegments(source:string,start:number,end:number):StyleSegment[] {
    const segments:StyleSegment[]=[];
    const addPlain=(from:number,to:number)=>{
        const raw=source.slice(from,to);
        for(const line of raw.matchAll(/[^\r\n]+/g)){
            let first=from+line.index;
            const last=first+line[0].length;
            // Style visible words around Markdown delimiters, leaving bold and
            // italic markers in place even when their span crosses a color link.
            for(const marker of source.slice(first,last).matchAll(/(?<!\\)(?:\*\*|~~|\*|_)/g)){
                const markerStart=from+line.index+marker.index;
                if(source.slice(first,markerStart).trim())segments.push({start:first,end:markerStart,style:{}});
                first=markerStart+marker[0].length;
            }
            if(source.slice(first,last).trim())segments.push({start:first,end:last,style:{}});
        }
    };
    let cursor=start;
    for(const match of source.matchAll(/\[([^\]\n]*)\]\((komod-style:\/\/[^)]+)\)/g)){
        const style=parseInlineStyleUrl(match[2]);
        if(!style)continue;
        const styleStart=match.index,styleEnd=styleStart+match[0].length;
        if(styleEnd<=start)continue;
        if(styleStart>=end)break;
        if(styleStart>cursor)addPlain(cursor,Math.min(styleStart,end));
        const labelStart=styleStart+1,labelEnd=labelStart+match[1].length;
        const selectedStart=Math.max(start,labelStart),selectedEnd=Math.min(end,labelEnd);
        if(selectedStart<selectedEnd&&source.slice(selectedStart,selectedEnd).trim())segments.push({start:selectedStart,end:selectedEnd,styleStart,styleEnd,style});
        cursor=Math.max(cursor,styleEnd);
    }
    if(cursor<end)addPlain(cursor,end);
    return segments;
}

function markdownMarkerActive(source:string,offset:number,kind:'bold'|'italic'|'strike'):boolean {
    const boundary=source.lastIndexOf('\n\n',offset-1);
    const blockStart=boundary<0?0:boundary+2;
    let active=false;
    for(const match of source.slice(blockStart,offset).matchAll(/(?<!\\)(?:\*\*|~~|\*)/g)){
        if((kind==='bold'&&match[0]==='**')||(kind==='italic'&&match[0]==='*')||(kind==='strike'&&match[0]==='~~'))active=!active;
    }
    return active;
}

function applyMixedStyleChange(source:string,selection:InlineSourceSelection,change:InlineStyleChange):InlineStyleResult|null {
    if(!['highlight','color','resetColors','underline','bold','italic','strike'].includes(change.kind))return null;
    if(source.slice(selection.start,selection.end)!==selection.text)return null;
    // A Markdown link cannot contain another link. Preserve ordinary links
    // rather than rewriting their label into an invalid nested color link.
    for(const link of source.matchAll(/\[([^\]\n]*)\]\(([^)]+)\)/g)){
        if(parseInlineStyleUrl(link[2]))continue;
        if(link.index<selection.end&&link.index+link[0].length>selection.start)return null;
    }
    const segments=mixedStyleSegments(source,selection.start,selection.end);
    if(!segments.length)return null;
    const underlineTarget=change.kind==='underline'?!segments.every(segment=>segment.style.underline):undefined;
    let content=source;
    for(const segment of segments.reverse()){
        const markerKind=change.kind==='bold'||change.kind==='italic'||change.kind==='strike'?change.kind:null;
        const raw=source.slice(segment.start,segment.end);
        const leading=markerKind?(raw.match(/^\s*/)?.[0].length||0):0;
        const trailing=markerKind?(raw.match(/\s*$/)?.[0].length||0):0;
        const start=segment.start+leading,end=segment.end-trailing;
        if(start>=end||markerKind&&markdownMarkerActive(source,start,markerKind))continue;
        const part={start,end,text:source.slice(start,end),styleStart:segment.styleStart,styleEnd:segment.styleEnd};
        const changed=applyInlineStyleChange(content,part,change,{forceSet:true,underlineTarget});
        if(!changed)return null;
        content=changed.content;
    }
    return {content,selection};
}

export function applyInlineStyleChange(source:string,selection:InlineSourceSelection,change:InlineStyleChange,options?:{forceSet?:boolean;underlineTarget?:boolean}):InlineStyleResult|null {
    if(selection.mixed)return applyMixedStyleChange(source,selection,change);
    const {start,end,text}=selection;
    if(start<0||end>source.length||start>=end||source.slice(start,end)!==text)return null;
    const styleStart=selection.styleStart,styleEnd=selection.styleEnd;
    const result=(content:string,nextStart:number):InlineStyleResult=>{
        const nextEnd=nextStart+text.length;
        return {content,selection:{start:nextStart,end:nextEnd,text,...(sourceStyleAt(content,nextStart,nextEnd)||{})}};
    };
    if(['bold','italic','strike','code','equation'].includes(change.kind)){
        const marker=change.kind==='bold'?'**':change.kind==='italic'?'*':change.kind==='strike'?'~~':change.kind==='code'?'`':'$';
        if((change.kind==='code'&&text.includes('`'))||(change.kind==='equation'&&text.includes('$')))return null;
        const left=source.slice(0,start).match(/\*+$/)?.[0].length||0;
        const right=source.slice(end).match(/^\*+/)?.[0].length||0;
        const wrapped=change.kind==='bold'?left>=2&&right>=2:change.kind==='italic'?Math.min(left,right)%2===1:source.slice(start-marker.length,start)===marker&&source.slice(end,end+marker.length)===marker;
        return wrapped
            ?result(`${source.slice(0,start-marker.length)}${text}${source.slice(end+marker.length)}`,start-marker.length)
            :result(`${source.slice(0,start)}${marker}${text}${marker}${source.slice(end)}`,start+marker.length);
    }
    let style:InlineStyle={};
    let labelStart=start,labelEnd=end;
    if(styleStart!==undefined&&styleEnd!==undefined){
        const raw=source.slice(styleStart,styleEnd);
        const match=/^\[([^\]\n]*)\]\((komod-style:\/\/[^)]+)\)$/.exec(raw);
        if(!match)return null;
        const parsed=parseInlineStyleUrl(match[2]);
        if(!parsed)return null;
        style=parsed;
        labelStart=styleStart+1;
        labelEnd=labelStart+match[1].length;
        if(start<labelStart||end>labelEnd)return null;
    }
    const nextStyle={...style};
    if(change.kind==='underline')nextStyle.underline=options?.underlineTarget??!style.underline;
    else if(change.kind==='resetColors'){nextStyle.highlight=undefined;nextStyle.color=undefined}
    else if(change.kind==='highlight'||change.kind==='color'){
        const value=change.value;
        if(!value&&!style[change.kind])return {content:source,selection};
        nextStyle[change.kind]=!value?undefined:options?.forceSet?value:style[change.kind]===value?undefined:value;
    }else return null;
    const wrap=(value:string,applied:InlineStyle)=>{
        const url=inlineStyleUrl(applied);
        return value&&url?`[${value}](${url})`:value;
    };
    if(styleStart!==undefined&&styleEnd!==undefined){
        const before=source.slice(labelStart,start),after=source.slice(end,labelEnd);
        const prefix=wrap(before,style),selected=wrap(text,nextStyle);
        const replacement=`${prefix}${selected}${wrap(after,style)}`;
        return result(`${source.slice(0,styleStart)}${replacement}${source.slice(styleEnd)}`,styleStart+prefix.length+(inlineStyleUrl(nextStyle)?1:0));
    }
    return result(`${source.slice(0,start)}${wrap(text,nextStyle)}${source.slice(end)}`,start+(inlineStyleUrl(nextStyle)?1:0));
}

export function removeInlineSelection(source:string,selection:InlineSourceSelection):string|null {
    const {start,end,text,styleStart,styleEnd}=selection;
    if(start<0||end>source.length||start>=end||source.slice(start,end)!==text)return null;
    if(styleStart!==undefined&&styleEnd!==undefined){
        const raw=source.slice(styleStart,styleEnd);
        const match=/^\[([^\]\n]*)\]\((komod-style:\/\/[^)]+)\)$/.exec(raw);
        if(!match||!parseInlineStyleUrl(match[2]))return null;
        const labelStart=styleStart+1;
        if(start<labelStart||end>labelStart+match[1].length)return null;
        const remaining=match[1].slice(0,start-labelStart)+match[1].slice(end-labelStart);
        return source.slice(0,styleStart)+(remaining?`[${remaining}](${match[2]})`:'')+source.slice(styleEnd);
    }
    for(const marker of ['**','~~','*','`','$']){
        if(source.slice(start-marker.length,start)===marker&&source.slice(end,end+marker.length)===marker){
            return source.slice(0,start-marker.length)+source.slice(end+marker.length);
        }
    }
    return source.slice(0,start)+source.slice(end);
}

export function updateInlineStyle(source:string,selection:InlineSourceSelection,change:InlineStyleChange):string|null {
    return applyInlineStyleChange(source,selection,change)?.content??null;
}
