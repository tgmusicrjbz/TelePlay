import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { MarkdownInline } from './MarkdownInline';

export default function ChatBody({content}:{content:string}){
    const id=useId();
    const inner=useRef<HTMLDivElement>(null);
    const [expanded,setExpanded]=useState(false);
    const [long,setLong]=useState(false);
    const collapsing=useRef(false);
    useLayoutEffect(()=>{
        const node=inner.current!;
        function measure(){
            const height=parseFloat(getComputedStyle(node).lineHeight);
            setLong(node.scrollHeight>10*height+1);
        }
        measure();
        if(!window.ResizeObserver)return;
        const observer=new ResizeObserver(measure);
        observer.observe(node);
        return ()=>observer.disconnect();
    },[content]);
    useLayoutEffect(()=>{
        if(!collapsing.current)return;
        collapsing.current=false;
        inner.current?.parentElement?.scrollIntoView?.({block:'nearest'});
    },[expanded]);
    return <div className="chat-body select-text px-3 pt-2 text-[15px] leading-7 [overflow-wrap:anywhere]">
        <div id={id} style={{maxHeight:expanded?undefined:'10lh',overflow:'clip'}}
            onFocusCapture={()=>{if(long)setExpanded(true)}}>
            <div ref={inner} dir="auto" className="flow-root whitespace-pre-wrap"><MarkdownInline content={content}/></div>
        </div>
        {long&&<button type="button" aria-controls={id} aria-expanded={expanded}
            className="flex min-h-11 items-center gap-1 text-sm font-semibold text-primary-200"
            onClick={()=>{collapsing.current=expanded;setExpanded(!expanded)}}>
            {expanded?<><ChevronUp size={17}/>کمتر</>:<><ChevronDown size={17}/>بیشتر</>}
        </button>}
    </div>;
}
