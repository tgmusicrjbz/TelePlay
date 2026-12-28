export const roomsEnabled = false;
export const visibleSection = (id:string) => roomsEnabled || id !== 'rooms';
