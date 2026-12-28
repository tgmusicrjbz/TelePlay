import { useEffect, useMemo, useRef } from 'react';
import { activeLine, parseLines } from '../lib/timedText';
import { motionEnabled } from './SheetPresence';

export default function SyncedText({text,time,seek}:{text:string;time:number;seek:(time:number)=>void}){
    const lines=useMemo(()=>parseLines(text),[text]);
    const active=activeLine(lines,time);
    const current=useRef<HTMLButtonElement>(null);
    useEffect(()=>{
        current.current?.scrollIntoView?.({block:'center',behavior:motionEnabled()?'smooth':'instant'});
    },[active]);
    if(!lines.some(line=>line.time!==null))return <p dir="auto" className="text-right">{text}</p>;
    return <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2 leading-8 [overflow-wrap:anywhere]">
        {lines.map(({text,time},index)=>time===null?
            <div key={index} className="min-h-5 text-right whitespace-pre-wrap" dir="auto">{text}</div>:
            <button key={index} type="button" dir="auto" ref={index===active?current:undefined}
                aria-current={index===active?'true':undefined} onClick={()=>seek(time)}
                className="block min-h-11 w-full whitespace-pre-wrap rounded-xl px-3 py-2 text-right text-dark-300 aria-[current=true]:bg-primary-500/15 aria-[current=true]:text-primary-100">
                {text}
            </button>)}
    </div>;
}
