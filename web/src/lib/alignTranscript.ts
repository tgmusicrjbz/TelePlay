import { parseLines, stamp } from './timedText';

// Reuse timings only when a recording's transcript agrees with the supplied
// lines in sequence. This avoids guessing timestamps across instrumental gaps.
export function alignWithTranscript(text:string,reference?:string,duration?:number) {
    if(!text||!reference||text.length>50000||reference.length>50000)return text;
    const key=(line:string)=>line.normalize('NFKC').toLowerCase().replace(/[يى]/g,'ی')
        .replace(/ك/g,'ک').replace(/[^\p{L}\p{N}]/gu,'');
    const lines=parseLines(text);
    if(lines.some(line=>line.time!==null))return text;
    const timed=parseLines(reference).filter(line=>line.time!==null&&key(line.text));
    // A transcript may split one displayed line into multiple timed phrases.
    // Preserve exact boundaries, including repeated phrases and instrumental gaps.
    const starts=new Map<number,number>();
    const phrases:string[]=[];
    let offset=0, previous=-1;
    for(const line of timed){
        if(line.time===null||line.time<=previous||(duration&&line.time>=duration))return text;
        starts.set(offset,line.time);
        previous=line.time;
        const phrase=key(line.text);
        phrases.push(phrase);
        offset+=phrase.length;
    }
    const spoken=phrases.join('');
    let cursor=0, count=0;
    const output=[];
    for(const line of lines){
        const words=key(line.text);
        if(!words){output.push(line.text);continue}
        const time=starts.get(cursor);
        if(time===undefined||!spoken.startsWith(words,cursor))return text;
        output.push(stamp(time)+line.text);
        cursor+=words.length;
        count++;
    }
    return count>=2&&cursor===spoken.length?output.join('\n'):text;
}
