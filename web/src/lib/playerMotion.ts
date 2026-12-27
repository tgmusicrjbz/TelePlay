// Keep the full surface proportional as it travels to and from its compact controls.
export function playerFrame(full:DOMRect,small:DOMRect) {
    const x=small.x+small.width/2-full.x-full.width/2;
    const y=small.y+small.height/2-full.y-full.height/2;
    const scale=Math.min(.92,small.width/Math.max(1,full.width),Math.sqrt(small.height/Math.max(1,full.height)));
    return {transform:`translate3d(${x}px,${y}px,0) scale(${scale})`,opacity:.08};
}

export function collapsePlayer(player:HTMLElement, bounds:DOMRect, previous?:Animation){
    const style=getComputedStyle(player);
    const start={transform:style.transform,opacity:style.opacity};
    previous?.cancel();
    return player.animate([start,playerFrame(player.getBoundingClientRect(),bounds)],{
        duration:220,easing:'cubic-bezier(.32,.72,0,1)',fill:'forwards'
    });
}
