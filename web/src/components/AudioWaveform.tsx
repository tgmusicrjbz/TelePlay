import { RefObject, useEffect, useRef } from 'react';

// Analyse a captured stream rather than rerouting the media element's output.
// Browsers without captureStream keep their native playback and a neutral rail.
export default function AudioWaveform({ media, source, progress }: { media: RefObject<HTMLVideoElement>; source: string; progress: number }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const progressRef = useRef(progress);
    progressRef.current = progress;
    useEffect(() => {
        let frame = 0;
        let context: AudioContext | undefined;
        let stream: MediaStream | undefined;
        let analyser: AnalyserNode | undefined;
        let input: MediaStreamAudioSourceNode | undefined;
        let sink: GainNode | undefined;
        const resume = () => { if (context?.state === 'suspended') void context.resume().catch(() => undefined); };
        document.addEventListener('pointerdown', resume, true);
        document.addEventListener('keydown', resume, true);
        let samples = new Uint8Array(256).fill(128);
        let last = 0;
        let attempted = false;
        const draw = (time: number) => {
            frame = requestAnimationFrame(draw);
            if (time - last < 50) return;
            last = time;
            const element = media.current as (HTMLMediaElement & { captureStream?: () => MediaStream }) | null;
            if (!attempted && element && !element.paused && element.captureStream && element.readyState >= 2) {
                attempted = true;
                try {
                    stream = element.captureStream();
                    if (stream.getAudioTracks().length) {
                        context = new AudioContext();
                        analyser = context.createAnalyser();
                        analyser.fftSize = 256;
                        samples = new Uint8Array(analyser.fftSize);
                        input = context.createMediaStreamSource(stream);
                        input.connect(analyser);
                        sink = context.createGain();
                        sink.gain.value = 0;
                        analyser.connect(sink);
                        sink.connect(context.destination);
                        void context.resume().catch(() => undefined);
                    }
                } catch { /* Native playback continues when analysis is unavailable. */ }
            }
            const node = canvas.current;
            const paint = node?.getContext('2d');
            if (!node || !paint) return;
            const width = node.clientWidth;
            const height = node.clientHeight;
            node.dataset.waveState = context?.state || (attempted ? 'unavailable' : 'waiting');
            if (node.width !== width * devicePixelRatio || node.height !== height * devicePixelRatio) {
                node.width = width * devicePixelRatio;
                node.height = height * devicePixelRatio;
            }
            paint.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
            paint.clearRect(0, 0, width, height);
            if (analyser && element && !element.paused) analyser.getByteTimeDomainData(samples);
            const accent = getComputedStyle(node).getPropertyValue('--primary-400').trim() || '192 132 252';
            const count = Math.max(24, Math.floor(width / 5));
            for (let i = 0; i < count; i++) {
                const value = Math.abs(samples[Math.floor(i * samples.length / count)] - 128) / 128;
                const barHeight = Math.max(4, Math.min(height, value * height * 3));
                paint.fillStyle = i / count <= progressRef.current / 100 ? `rgb(${accent})` : 'rgba(148,163,184,.45)';
                paint.beginPath();
                if (paint.roundRect) paint.roundRect(i * width / count, (height - barHeight) / 2, 3, barHeight, 1.5);
                else paint.rect(i * width / count, (height - barHeight) / 2, 3, barHeight);
                paint.fill();
            }
        };
        frame = requestAnimationFrame(draw);
        return () => { cancelAnimationFrame(frame); document.removeEventListener('pointerdown', resume, true); document.removeEventListener('keydown', resume, true); input?.disconnect(); sink?.disconnect(); stream?.getTracks().forEach(track => track.stop()); void context?.close().catch(() => undefined); };
    }, [media, source]);
    return <canvas ref={canvas} data-audio-waveform aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full"/>;
}
