// A short flick should work without treating taps or diagonal drags as navigation.
export function isMediaSwipe(distance:number, crossAxis:number, elapsed:number) {
    return Math.abs(distance) >= (elapsed < 180 ? 22 : 32) && Math.abs(distance) > Math.abs(crossAxis) * 1.1;
}
