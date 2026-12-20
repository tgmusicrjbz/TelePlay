const persianDigits = '۰۱۲۳۴۵۶۷۸۹';

export function toPersianDigits(value: string | number): string {
    return String(value).replace(/[0-9]/g, digit => persianDigits[Number(digit)]);
}

export function avatarInitial(name: string | null | undefined, fallback = '?'): string {
    return name?.match(/\p{L}/u)?.[0].toLocaleUpperCase('fa') || fallback;
}
