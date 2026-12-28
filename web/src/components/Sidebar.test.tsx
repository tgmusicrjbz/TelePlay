import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useRef } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useAppearance } from '../lib/appearance';
import { useAppStore } from '../lib/store';
import Sidebar from './Sidebar';

const initialPrefs = useAppearance.getState().prefs;
afterEach(()=>{
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({},'', '/');
    useAppearance.setState({prefs:initialPrefs,settingsView:'home'});
    useAppStore.getState().setActiveSection('files');
});

function Layout({disabled=false}:{disabled?:boolean}) {
    const mainRef=useRef<HTMLElement>(null);
    return <>
        <Sidebar mainRef={mainRef} swipeDisabled={disabled}/>
        <main ref={mainRef}>
            <article>Card</article>
            <div data-touch-swipe="horizontal">Local</div>
            <div data-filter-slide>Filter</div>
            <input/>
            <div style={{overflowX:'auto'}}>Strip</div>
        </main>
    </>;
}

function mount(disabled=false){
    const client=new QueryClient();
    client.setQueryData(['workspaces'],[]);
    return render(<QueryClientProvider client={client}><Layout disabled={disabled}/></QueryClientProvider>);
}

function swipe(node:Element,dx:number,dy=0,startX=180){
    const start={identifier:1,clientX:startX,clientY:220};
    const end={...start,clientX:startX+dx,clientY:220+dy};
    fireEvent.touchStart(node,{touches:[start]});
    fireEvent.touchMove(node,{touches:[end]});
    fireEvent.touchEnd(node,{touches:[],changedTouches:[end]});
}

it('swipes one visible tab at a time from content or the RTL dock and stops at its ends',()=>{
    useAppearance.setState({prefs:{...initialPrefs,dock:['settings','files','playlists','downloads']}});
    localStorage.setItem('komod-active-workspace','2');
    const view=mount();
    const card=view.getByText('Card');
    const dock=view.getByLabelText('نوار اصلی');
    const selected=()=>dock.querySelector('[aria-current=page]')?.getAttribute('data-section');
    swipe(card,140);
    expect(selected()).toBe('downloads');
    expect(location.pathname).toBe('/downloads');
    swipe(card,130);
    expect(selected()).toBe('downloads');
    swipe(dock,-130);
    expect(selected()).toBe('files');
    swipe(card,-130);
    expect(selected()).toBe('settings');
    expect(location.pathname).toBe('/settings');
    swipe(card,-140);
    expect(selected()).toBe('settings');
});

it('uses the settings subview as the active tab for speech and studio',()=>{
    useAppearance.setState({prefs:{...initialPrefs,dock:['files','speech','studio','settings']}});
    const card=mount().getByText('Card');
    swipe(card,100);
    expect(location.search).toBe('?settings=tts');
    act(()=>useAppearance.setState({settingsView:'tts'}));
    swipe(card,100);
    expect(location.search).toBe('?settings=studio');
    act(()=>useAppearance.setState({settingsView:'studio'}));
    swipe(card,-100);
    expect(location.search).toBe('?settings=tts');
});

it('leaves edges, vertical scrolling, nested gestures and interrupted drags alone',()=>{
    const view=mount();
    const card=view.getByText('Card');
    const strip=view.getByText('Strip');
    Object.defineProperties(strip,{scrollWidth:{value:600},clientWidth:{value:300}});
    for (const node of [strip,view.getByText('Filter'),view.getByText('Local'),view.getByRole('textbox')]){
        swipe(node,130);
        expect(location.pathname).toBe('/');
    }
    swipe(card,140,0,5);
    swipe(card,-24);
    swipe(card,110,160);
    const touch={identifier:4,clientX:110,clientY:100};
    fireEvent.touchStart(card,{touches:[touch]});
    fireEvent.touchMove(card,{touches:[{...touch,clientX:270}]});
    expect(view.container.querySelector('[data-swipe-target]')).toHaveAttribute('data-section','downloads');
    fireEvent.touchCancel(card);
    expect(view.container.querySelector('[data-swipe-target]')).toBeNull();
    fireEvent.touchStart(card,{touches:[touch]});
    fireEvent.touchMove(card,{touches:[touch,{...touch,identifier:5}]});
    fireEvent.touchEnd(card,{touches:[],changedTouches:[{...touch,clientX:270}]});
    expect(location.pathname).toBe('/');
    view.unmount();
    swipe(mount(true).getByText('Card'),150);
    expect(location.pathname).toBe('/');
});

it('leaves workspace switching to the unified settings control',()=>{
    const client=new QueryClient();
    client.setQueryData(['workspaces'],[
        {user_id:1,permission:'owner',name:'کمد من'},
        {user_id:2,permission:'read',name:'کمد دوم'},
    ]);
    const view=render(<QueryClientProvider client={client}><Sidebar/></QueryClientProvider>);
    const picker=()=>view.queryByLabelText('تغییر کمد فعال');
    expect(picker()).toBeNull();
    act(()=>useAppStore.setState({activeSection:'settings'}));
    expect(picker()).toBeNull();
    act(()=>useAppearance.setState({settingsView:'studio'}));
    expect(picker()).toBeNull();
    act(()=>useAppearance.setState({settingsView:'home'}));
    act(()=>useAppStore.setState({activeSection:'files'}));
    expect(picker()).toBeNull();
});
