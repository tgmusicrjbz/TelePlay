import './dock.css';
import { useCallback, useMemo, type RefObject } from 'react';
import { useDockSwipe } from './useDockSwipe';
import { appearanceTab, useAppearance, type Tab } from '../lib/appearance';
import { ArrowLeftRight, AudioLines, Download, ListMusic, Settings, Warehouse, Archive, UsersRound, Activity, Sparkles } from 'lucide-react';
import CustomSelect from './CustomSelect';
import { useWorkspaces } from '../lib/api';
import { switchWorkspace } from '../lib/workspaces';
import { useAppStore } from '../lib/store';

type NavSection = Tab;
type NavItem = { section: NavSection; label: string; shortLabel: string; icon: typeof Warehouse };

const items: NavItem[] = [
    { section: 'files', label: 'کمد من', shortLabel: 'کمد', icon: Warehouse },
    { section: 'playlists', label: 'پلی‌لیست‌ها', shortLabel: 'پلی‌لیست', icon: ListMusic },
    { section: 'speech', label: 'متن و صدا', shortLabel: 'متن و صدا', icon: AudioLines },
    { section: 'downloads', label: 'دانلودها', shortLabel: 'دانلود', icon: Download },
    { section: 'settings', label: 'تنظیمات', shortLabel: 'تنظیمات', icon: Settings },
];
const destinations:NavItem[]=[...items,
    {section:'rooms',label:'هم‌پخش',shortLabel:'هم‌پخش',icon:UsersRound},
    {section:'studio',label:'استودیوی رسانه',shortLabel:'استودیو',icon:Sparkles},
    {section:'activity',label:'فعالیت',shortLabel:'فعالیت',icon:Activity},
];

export default function Sidebar({mainRef, swipeDisabled=false}: {mainRef?: RefObject<HTMLElement>; swipeDisabled?: boolean}) {
    const activeSection = useAppStore(state=>state.activeSection);
    const setActiveSection = useAppStore(state=>state.setActiveSection);
    const { prefs, settingsView } = useAppearance();
    const tabColor = (section: NavSection) => prefs.design === 'notionyar' ? prefs.colors[section] : undefined;

    const current=appearanceTab(activeSection,settingsView);
    const { data: workspaces = [] } = useWorkspaces(current==='settings');
    const activeWorkspaceId = Number(localStorage.getItem('komod-active-workspace') || 0);
    const isSharedWorkspace = Boolean(activeWorkspaceId);
    const activeWorkspace = workspaces.find(space => space.user_id === activeWorkspaceId || (!activeWorkspaceId && space.permission === 'owner'));
    // هم‌پخش موقتاً از ناوبری ثابت برداشته شده و از ابزارها/منوهای مربوط
    // به پلی‌لیست قابل دسترسی می‌ماند. این کار در موبایل افقی هم جا را آزاد می‌کند.
    const visibleItems = isSharedWorkspace ? items.filter(item => item.section !== 'playlists') : items;
    const dockOrder=useMemo(()=>prefs.dock.filter(id=>!isSharedWorkspace||id!=='playlists'),[prefs.dock,isSharedWorkspace]);
    const dockItems=dockOrder.map(id=>destinations.find(item=>item.section===id)!);
    const selectedFor=(list:NavItem[])=>list.some(item=>item.section===current)?current:activeSection;
    const isSelected=(section:NavSection)=>section===selectedFor(visibleItems);

    const selectSection = useCallback((section: NavSection) => {
        sessionStorage.removeItem('komod-settings-return-section');
        if (section === 'speech' || section==='studio') {
            localStorage.removeItem('komod-settings-target');
            const url=new URL(window.location.href);
            url.pathname='/settings';
            if(section==='speech')url.searchParams.set('settings','tts');
            else url.searchParams.set('settings','studio');
            url.searchParams.delete('section');
            window.history.pushState({}, '', url.pathname+url.search+url.hash);
            setActiveSection('settings');
            window.dispatchEvent(new PopStateEvent('popstate'));
            return;
        }
        if (section === 'settings') localStorage.setItem('komod-settings-target', 'home');
        setActiveSection(section);
        const path = section==='activity'?'/activity':section === 'playlists' ? '/playlists' : section === 'rooms' ? '/rooms' : section === 'downloads' ? '/downloads' : section === 'settings' ? '/settings' : '/';
        if (window.location.pathname !== path) window.history.pushState({}, '', path);
        window.dispatchEvent(new PopStateEvent('popstate'));
        if (section === 'settings') window.dispatchEvent(new Event('komod-open-settings-home'));
    }, [setActiveSection]);
    const dockRef = useDockSwipe(mainRef, dockOrder, selectedFor(dockItems), selectSection, swipeDisabled);

    return <>
        <aside className="komod-side-rail fixed inset-y-0 right-0 z-40 hidden w-24 flex-col items-center py-4 md:flex">
            <button type="button" onClick={() => selectSection('files')} className="komod-side-brand" aria-label="کمد من">
                <span className="komod-side-brand-mark"><img src="/komod.svg" alt="" className="h-9 w-9 object-contain" /></span>
                <span className="text-[11px] font-black tracking-tight">کمد</span>
            </button>
            {current==='settings'&&(workspaces.length>1||isSharedWorkspace)&&<div className="relative mt-2 w-full px-2.5">
                <CustomSelect ariaLabel="تغییر کمد فعال" value={activeWorkspace?.user_id ?? null}
                    className="[&>button]:!gap-1 [&>button]:!px-1.5 [&>button]:!text-xs min-[1200px]:[&>button]:!px-3"
                    searchLabel="جست‌وجوی کمد" menuMinWidth={216} searchable={workspaces.length>6}
                    options={workspaces.map(space=>({value:space.user_id,label:space.permission==='owner'?'کمد من':space.name,icon:<ArrowLeftRight size={16} aria-hidden="true" className="shrink-0"/>}))}
                    onChange={id=>{
                        const next=workspaces.find(space=>space.user_id===id);
                        if(next&&next!==activeWorkspace) switchWorkspace(next);
                    }}/>
            </div>}
            <nav className="mt-5 flex w-full flex-1 flex-col gap-1.5 px-2.5" aria-label="بخش‌های اصلی">
                {visibleItems.map(({ section, label, icon: Icon }) => {
                    const selected = isSelected(section);
                    return <button type="button" key={section} data-section={section} aria-current={selected ? 'page' : undefined} onClick={() => selectSection(section)} className={`komod-side-item group ${selected ? 'is-active' : ''}`}>
                        <span className="komod-side-icon"><Icon className="h-5 w-5" strokeWidth={selected ? 2.35 : 1.9} />{tabColor(section) && <i aria-hidden style={{backgroundColor:tabColor(section)}}/>}</span>
                        <span>{label}</span>
                    </button>;
                })}
            </nav>
        </aside>

        <nav ref={dockRef} dir="rtl" className="komod-bottom-dock md:hidden" data-style={prefs.dockStyle}
            style={{gridTemplateColumns:'repeat('+dockItems.length+',minmax(0,1fr))'}} aria-label="نوار اصلی">
            {dockItems.map(({ section, shortLabel, label, icon: Icon }) => {
                const selected = section===selectedFor(dockItems);
                return <button type="button" key={section} aria-label={label} aria-current={selected ? 'page' : undefined} onClick={() => selectSection(section)} data-section={section} className={`komod-dock-item ${selected ? 'is-active' : ''}`}>
                    <span className="komod-dock-icon">
                        {section === 'files' ? (
                            <Archive aria-hidden="true" strokeWidth={2} />
                        ) : <>
                            <Icon className="h-[1.35rem] w-[1.35rem]" strokeWidth={selected ? 2.45 : 1.9} />
                            {tabColor(section) && <i aria-hidden style={{backgroundColor:tabColor(section)}}/>}
                        </>}
                    </span>
                    <span className="komod-dock-label">{shortLabel}</span>
                </button>;
            })}
        </nav>
    </>;
}
