import { isAxiosError } from 'axios';

export function requestStatus(error: unknown) {
    return isAxiosError(error) ? error.response?.status : undefined;
}

export function playerActionError(error: unknown, fallback: string) {
    switch (requestStatus(error)) {
        case 401: return 'دوباره وارد حساب شو و امتحان کن.';
        case 403: return 'به این مورد دسترسی نداری.';
        case 404:
        case 410: return 'این مورد دیگر در دسترس نیست.';
        case 429: return 'کمی صبر کن و دوباره امتحان کن.';
        default:
            if (isAxiosError(error) && !error.response) return 'اتصال اینترنت را بررسی کن و دوباره امتحان کن.';
            return fallback;
    }
}
