// Keep the full surface proportional as it travels to and from its compact controls.
export function playerFrame(full:DOMRect,small:DOMRect,chat=false) {
    const x=small.x+small.width/2-full.x-full.width/2;
    const y=small.y+small.height/2-full.y-full.height/2;
    if(chat){
        const height=Math.max(0,(full.height-small.height)/2);
        const width=Math.max(0,(full.width-small.width)/2);
        return {transform:`translate3d(${x}px,${y}px,0)`,clipPath:`inset(${height}px ${width}px round 16px)`,opacity:.25};
    }
    const scale=Math.min(.92,small.width/Math.max(1,full.width),Math.sqrt(small.height/Math.max(1,full.height)));
    return {transform:`translate3d(${x}px,${y}px,0) scale(${scale})`,opacity:.08};
}

export function collapsePlayer(player:HTMLElement, bounds:DOMRect, previous?:Animation, chat=false){
    const style=getComputedStyle(player);
    const start={transform:style.transform,opacity:style.opacity,clipPath:style.clipPath==="none"?"inset(0 round 0px)":style.clipPath};
    previous?.cancel();
    return player.animate([start,playerFrame(player.getBoundingClientRect(),bounds,chat)],{
        duration:220,easing:'cubic-bezier(.32,.72,0,1)',fill:'forwards'
    });
}
