import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useRtlTabSwipe } from './useTouchSwipe';

const distance=(a:Touch,b:Touch)=>Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
const storageKey='komod-chat-columns';

export function useProfileGestures(panel:RefObject<HTMLElement>,grid:boolean,keys:string[],current:string|undefined,
    change:(key:string)=>void,toggle:(id:number)=>void){
    const swipe=useRtlTabSwipe(keys,current,change);
    const hold=useRef<{timer:number;x:number;y:number}>();
    const held=useRef(false);
    const pinch=useRef<{distance:number;columns:number;node?:Element}>();
    const anchor=useRef<{node:Element;top:number}>();
    const [columns,setColumns]=useState(()=>{
        const value=Number(localStorage.getItem(storageKey));
        return Number.isInteger(value)&&value>=2&&value<=8?value:window.innerWidth>=640?4:3;
    });
    function cancel(){
        clearTimeout(hold.current?.timer);
        hold.current=undefined;
    }
    useEffect(()=>cancel,[current]);
    useLayoutEffect(()=>{
        const point=anchor.current;
        if(point){
            const body=point.node.closest('.modal-scroll-body');
            if(body)body.scrollTop+=point.node.getBoundingClientRect().top-point.top;
            anchor.current=undefined;
        }
        try{localStorage.setItem(storageKey,String(columns))}catch{/* Private browsing */}
    },[columns]);
    useEffect(()=>{
        const node=panel.current;
        if(!node||!grid)return;
        const start=(event:TouchEvent)=>{
            if(event.touches.length!==2)return;
            cancel();
            held.current=true;
            const [a,b]=Array.from(event.touches);
            const item=document.elementFromPoint?.((a.clientX+b.clientX)/2,(a.clientY+b.clientY)/2)?.closest('[data-entry]');
            pinch.current={distance:distance(a,b),columns:Number(node.dataset.columns),node:item??undefined};
        };
        const move=(event:TouchEvent)=>{
            const point=pinch.current;
            if(!point||event.touches.length!==2)return;
            if(event.cancelable)event.preventDefault();
            const ratio=point.distance/Math.max(1,distance(event.touches[0],event.touches[1]));
            const next=Math.min(8,Math.max(2,Math.round(point.columns*ratio)));
            if(next===Number(node.dataset.columns))return;
            if(point.node)anchor.current={node:point.node,top:point.node.getBoundingClientRect().top};
            setColumns(next);
        };
        const end=()=>{pinch.current=undefined};
        node.addEventListener('touchstart',start,{passive:true});
        node.addEventListener('touchmove',move,{passive:false});
        node.addEventListener('touchend',end);
        node.addEventListener('touchcancel',end);
        return ()=>{
            end();
            node.removeEventListener('touchstart',start);
            node.removeEventListener('touchmove',move);
            node.removeEventListener('touchend',end);
            node.removeEventListener('touchcancel',end);
        };
    },[grid,current,panel]);
    const events:React.HTMLAttributes<HTMLDivElement>={
        ...swipe,
        onPointerDown(event){
            cancel();
            swipe.onPointerDown(event);
            if(event.isPrimary===false)return;
            held.current=false;
            if(event.button>0)return;
            const id=(event.target as Element).closest<HTMLElement>('[data-entry]')?.dataset.entry;
            if(!id)return;
            hold.current={x:event.clientX,y:event.clientY,timer:window.setTimeout(()=>{
                held.current=true;
                toggle(Number(id));
            },460)};
        },
        onPointerMove(event){
            const start=hold.current;
            if(start&&Math.hypot(event.clientX-start.x,event.clientY-start.y)>9)cancel();
            if(!held.current)swipe.onPointerMove(event);
        },
        onPointerUp(event){
            cancel();
            if(held.current)swipe.onPointerCancel(event);
            else swipe.onPointerUp(event);
        },
        onPointerLeave:cancel,
        onPointerCancel(event){cancel();swipe.onPointerCancel(event)},
        onContextMenu(event){
            const id=(event.target as Element).closest<HTMLElement>('[data-entry]')?.dataset.entry;
            if(!id)return;
            event.preventDefault();
            if(!held.current&&!hold.current)toggle(Number(id));
        },
        onClickCapture(event){
            if(held.current&&event.detail){event.preventDefault();event.stopPropagation()}
            else swipe.onClickCapture(event);
        },
    };
    return {events,columns,setColumns};
}
