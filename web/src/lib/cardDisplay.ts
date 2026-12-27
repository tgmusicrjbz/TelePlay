import {getDefaults} from './visualDefaults';
import { useSyncExternalStore } from 'react';

export type DisplayFields={fileDescription:boolean;fileTags:boolean;fileType:boolean;fileSize:boolean;fileDuration:boolean;fileProgress:boolean;folderCount:boolean;folderDescription:boolean;statusBadges:boolean;fileDate:boolean;folderDate:boolean};
export type CardDisplayPreferences = DisplayFields & { splitDrawerContents:boolean; desktopList?:DisplayFields; mobileList?:DisplayFields };
export const defaultCardDisplay:CardDisplayPreferences={fileDescription:true,fileTags:true,fileType:true,fileSize:true,fileDuration:true,fileProgress:true,folderCount:true,folderDescription:true,statusBadges:true,fileDate:false,folderDate:true,splitDrawerContents:true};
const key='komod-card-display';
function readPreferences():CardDisplayPreferences{try{return {...defaultCardDisplay,...getDefaults()?.cards,...JSON.parse(localStorage.getItem(key)||'{}')}}catch{return defaultCardDisplay}}
let snapshot=readPreferences();
const subscribers=new Set<()=>void>();
export const refreshCards=()=>{snapshot=readPreferences();subscribers.forEach(listener=>listener())};
const storageRefresh=(event:StorageEvent)=>{if(event.key===key)refreshCards()};
const subscribe=(listener:()=>void)=>{
    subscribers.add(listener);
    if(subscribers.size===1){window.addEventListener('komod-card-display-changed',refreshCards);window.addEventListener('storage',storageRefresh)}
    return()=>{subscribers.delete(listener);if(!subscribers.size){window.removeEventListener('komod-card-display-changed',refreshCards);window.removeEventListener('storage',storageRefresh)}};
};
export function getCardDisplayPreferences():CardDisplayPreferences{return snapshot}
export function saveCardDisplayPreferences(value:CardDisplayPreferences){snapshot={...defaultCardDisplay,...value};localStorage.setItem(key,JSON.stringify(snapshot));window.dispatchEvent(new Event('komod-card-display-changed'))}
const desktop = window.matchMedia?.('(min-width: 768px)');
function subscribeWidth(listener:()=>void) {
    desktop?.addEventListener?.('change',listener);
    return ()=>desktop?.removeEventListener?.('change',listener);
}
export function useCardDisplayPreferences(list=false){
    const prefs = useSyncExternalStore(subscribe,()=>snapshot,()=>snapshot);
    const wide = useSyncExternalStore(subscribeWidth,()=>desktop?.matches);
    const listFields = list ? (wide ? prefs.desktopList : prefs.mobileList) : undefined;
    return {...prefs, folderDate: list && !wide ? false : prefs.folderDate, ...listFields, listFields};
}
