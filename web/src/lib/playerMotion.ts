// Translate the centre and crop to the destination without distorting the video.
export function playerFrame(full:DOMRect,small:DOMRect) {
    const x=small.x+small.width/2-full.x-full.width/2;
    const y=small.y+small.height/2-full.y-full.height/2;
    const height=Math.max(0,(full.height-small.height)/2);
    const width=Math.max(0,(full.width-small.width)/2);
    const radius=small.width<300?small.height/2:16;
    return {transform:`translate3d(${x}px,${y}px,0)`,clipPath:`inset(${height}px ${width}px round ${radius}px)`,opacity:.35};
}

export function collapsePlayer(player:HTMLElement, bounds:DOMRect, previous?:Animation, dockVisible=false){
    const style=getComputedStyle(player);
    const start={transform:style.transform,opacity:style.opacity,clipPath:style.clipPath==="none"?"inset(0 round 0px)":style.clipPath};
    previous?.cancel();
    const end=playerFrame(player.getBoundingClientRect(),bounds);
    if(dockVisible)end.opacity=0;
    return player.animate([start,end],{
        duration:260,easing:'cubic-bezier(.32,.72,0,1)',fill:'forwards'
    });
}
