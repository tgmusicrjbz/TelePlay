import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PackViewer } from './PackModal';

afterEach(()=>{
    vi.unstubAllGlobals();
    localStorage.clear();
});

function viewer(){
    vi.stubGlobal('ResizeObserver', class { observe(){} disconnect(){} });
    vi.stubGlobal('innerWidth',390);
    vi.stubGlobal('innerHeight',844);
    vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(()=>{});
    const client=new QueryClient({defaultOptions:{queries:{staleTime:Infinity}}});
    const items=['image','video','audio','video'].map((file_type,id)=>({
        id:id+1,file:{id:id+1,file_type,file_name:'file-'+id,stream_url:'blob:test-'+id}
    }));
    client.setQueryData(['packs','detail',7],{id:7,name:'سفر',items});
    return render(<QueryClientProvider client={client}>
        <PackViewer packId={7} onClose={vi.fn()} onOpenFile={vi.fn()}/>
    </QueryClientProvider>);
}

it('centers the view switcher under its trigger and toggles both pack menus',()=>{
    const view=viewer();
    const views=view.getByTitle('نمای جعبه');
    const more=view.getByTitle('گزینه‌های جعبه');
    more.getBoundingClientRect=()=>new DOMRect(12,8,44,44);
    views.getBoundingClientRect=()=>new DOMRect(60,8,44,44);
    vi.spyOn(HTMLElement.prototype,'offsetWidth','get').mockReturnValue(54);
    fireEvent.click(views);
    expect(view.getByRole('dialog')).toHaveStyle({left:'55px',top:'56px'});
    fireEvent.click(views);
    expect(view.queryByRole('dialog')).toBeNull();
    fireEvent.click(more);
    expect(view.getByRole('dialog')).toHaveTextContent('ویرایش جعبه');
    fireEvent.click(more);
    expect(view.queryByRole('dialog')).toBeNull();
    fireEvent.click(views);
    fireEvent.click(view.getByLabelText('نمایش کاشی'));
    expect(localStorage.getItem('komod-pack-view')).toBe('grid');
    expect(view.queryByRole('dialog')).toBeNull();
});

it('keeps the title clear and accepts short RTL swipes across mixed items without taking over zoom',async()=>{
    // Load the lazy player before timing the gesture assertions on a cold test run.
    await import('./MediaPlayer');
    const view=viewer();
    const title=view.getByText('سفر').parentElement!;
    expect(title).not.toHaveTextContent('file-0');
    expect(within(title).getByText('۱ از ۴')).toHaveClass('item-counter');
    const photo=view.getByAltText('file-0');
    const start={clientX:170,clientY:400};
    const end={clientX:205,clientY:418};
    fireEvent.touchStart(photo,{touches:[start]});
    fireEvent.touchStart(photo,{touches:[start,end]});
    fireEvent.touchEnd(photo,{changedTouches:[end]});
    expect(title).toHaveTextContent('۱ از ۴');
    fireEvent.touchStart(photo,{touches:[start]});
    fireEvent.touchEnd(photo,{changedTouches:[end]});
    expect(title).toHaveTextContent('۲ از ۴');
    const drag=async(dx:number,dy:number)=>{
        const video=await view.findByRole('button',{name:/^(پخش|مکث)$/});
        for(const type of ['pointerdown','pointerup']){
            const event=new MouseEvent(type,{bubbles:true,clientX:170+(type==='pointerup'?dx:0),clientY:400+(type==='pointerup'?dy:0)});
            fireEvent(video,Object.assign(event,{pointerId:1,pointerType:'touch'}));
        }
    };
    await drag(3,-38);
    expect(title).toHaveTextContent('۴ از ۴');
    await drag(-35,9);
    expect(title).toHaveTextContent('۳ از ۴');
    const cover=view.container.querySelector('[data-player-cover]')!;
    fireEvent.touchStart(cover,{touches:[end]});
    fireEvent.touchEnd(cover,{changedTouches:[start]});
    expect(title).toHaveTextContent('۲ از ۴');
    view.unmount();
});
