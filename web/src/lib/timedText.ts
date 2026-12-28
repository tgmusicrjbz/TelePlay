// Keep timing in the audio text itself using standard LRC line tags.
export function parseLines(text:string) {
    return text.split(/\r?\n/).map(line=>{
        const match=line.match(/^\[(\d{1,5}):([0-5]\d(?:\.\d{1,3})?)\]/);
        return match?{text:line.slice(match[0].length),time:Number(match[1])*60+Number(match[2])}
            :{text:line,time:null};
    });
}

export function stamp(time:number) {
    const ticks=Math.round(time*100);
    return '['+String(Math.floor(ticks/6000)).padStart(2,'0')+':'+
        String(Math.floor(ticks/100)%60).padStart(2,'0')+'.'+String(ticks%100).padStart(2,'0')+']';
}

export function activeLine(lines:ReturnType<typeof parseLines>,time:number) {
    let active=-1;
    let latest=-1;
    lines.forEach((line,index)=>{
        if(line.time!==null&&line.time<=time&&line.time>=latest){
            active=index;
            latest=line.time;
        }
    });
    return active;
}
