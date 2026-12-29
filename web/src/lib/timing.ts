// Sample a page session, respect Do Not Track and never start a telemetry request.
const sampled = navigator.doNotTrack !== '1' && Math.random() < .1;
const times = new Map<string, number>();
export function recordTime(name:'library'|'search'|'play'|'buffer', start:number) {
    if (!sampled || document.hidden) return;
    const ms=Math.round(performance.now()-start);
    if (ms>0 && ms<=60000) times.set(name,ms);
}
export function takeTimings() {
    if (!times.size) return;
    const result=Array.from(times,([name,ms])=>name+'='+ms).join(',');
    times.clear();
    return result;
}
