import { useEffect, useState } from 'react';
import { useFiles } from './api';

export function useDebouncedValue(value: string, delay = 280) {
    const [settled, setSettled] = useState(value);
    useEffect(() => {
        if (!value) { setSettled(''); return; }
        const timer = window.setTimeout(() => setSettled(value), delay);
        return () => window.clearTimeout(timer);
    }, [value, delay]);
    return value ? settled : '';
}

// Switch away from the previous query immediately (cancelling its request).
// Hide stale matches so a tap cannot select an item from another search.
export function usePickerFiles(...args: Parameters<typeof useFiles>) {
    const input = args[2]?.trim() || '';
    const pending = useDebouncedValue(input) !== input;
    args[2] = input || undefined;
    args[10] = !pending && args[10] !== false;
    const result = useFiles(...args);
    return pending ? {data: undefined, isLoading: true, isFetching: true, isError: false, refetch: result.refetch} : result;
}
