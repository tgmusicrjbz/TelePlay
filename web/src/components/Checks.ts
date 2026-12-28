import { createLucideIcon } from 'lucide-react';

const tick = { d: 'm6.8 12.1 3.4 3.4 7-7.1', strokeWidth: '2.6', key: 'tick' };
export const Check = createLucideIcon('Check', [
    ['path', { d:'m4.3 12.3 5 5L20 6.7', strokeWidth: '3', key:'tick' }],
]);
export const CheckSquare = createLucideIcon('CheckSquare', [
    ['rect', { x: '2', y: '2', width: '20', height: '20', rx: '6.5', fill:'currentColor', fillOpacity: '.14', key:'box' }],
    ['path', tick],
]);
export const CheckCircle = createLucideIcon('CheckCircle', [
    ['circle', { cx: '12', cy: '12', r: '10', fill:'currentColor', fillOpacity: '.14', key:'circle' }],
    ['path', tick],
]);
export const CheckCircle2 = CheckCircle;
