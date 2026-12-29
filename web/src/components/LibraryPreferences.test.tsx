import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { type TelegramFile } from '../lib/api';
import { defaultCardDisplay, getCardDisplayPreferences, saveCardDisplayPreferences } from '../lib/cardDisplay';
import CardDisplaySettings from './CardDisplaySettings';
import FileCard from './FileCard';
import TagSettingsPanel, { tagTree } from './TagSettingsPanel';
import TagChips, { visibleCaption } from './TagChips';

afterEach(()=>{
    saveCardDisplayPreferences(defaultCardDisplay);
    localStorage.clear();
});

it('keeps the ancestor path during tag search and respects collapsed branches otherwise',()=>{
    const tags=[
        {name:'برنامه‌ها',color:'#234567'},
        {name:'آموزش',parent:'برنامه‌ها',color:'#234567'},
        {name:'زبان',parent:'آموزش',color:'#234567'},
        {name:'خبر',parent:'برنامه‌ها',color:'#234567'},
    ];
    const collapsed=new Set(['برنامه‌ها']);
    expect(tagTree(tags,'',collapsed,false)).toHaveLength(1);
    expect(tagTree(tags,'#زبان',collapsed,false).map(row=>[row.tag.name,row.depth]))
        .toEqual([['برنامه‌ها',0],['آموزش',1],['زبان',2]]);
});

it('hides exact caption tokens without hiding similar words or URL fragments',()=>{
    const raw='https://example.org/#Ad #AD، #advert\nتگ‌ها: ad، خبر';
    expect(visibleCaption(raw,new Set(['ad']))).toBe('https://example.org/#Ad ، #advert\nتگ‌ها: خبر');
    expect(visibleCaption(raw,new Set())).toBe(raw);
});

it('refreshes indexed tag colors and hidden names when preferences change',()=>{
    const tags = [{name:'News',color:'#123456'},{name:'NEWS',color:'#abcdef'}];
    localStorage.setItem('komod-tag-settings',JSON.stringify({tags}));
    const view = render(<TagChips tags={['news','local']}/>);
    expect(view.getByTitle('news').parentElement).toHaveStyle({color:'#123456'});
    localStorage.setItem('komod-tag-colors',JSON.stringify({local:'#fedcba'}));
    fireEvent(window,new Event('komod-tag-colors-changed'));
    expect(view.getByTitle('local').parentElement).toHaveStyle({color:'#fedcba'});
    localStorage.setItem('komod-tag-settings',JSON.stringify({tags:[{...tags[0],hidden:true}]}));
    fireEvent(window,new Event('komod-tag-settings-changed'));
    expect(view.queryByTitle('news')).toBeNull();
});

it('keeps the desktop fields independent from card settings and saves drawer layout',()=>{
    const client=new QueryClient({defaultOptions:{queries:{staleTime:Infinity}}});
    client.setQueryData(['tag-settings'],{tags:[],show_file_tags:false,display_limit:2});
    const view=render(<QueryClientProvider client={client}><CardDisplaySettings/></QueryClientProvider>);
    fireEvent.click(view.getByText('فیلدهای نمای فهرست در دسکتاپ'));
    const desktop=within(view.getByText('فیلدهای نمای فهرست در دسکتاپ').closest('details')!);
    const mobile=within(view.getByText('فیلدهای نمای فهرست در موبایل').closest('details')!);
    fireEvent.click(desktop.getByLabelText('حجم فایل'));
    fireEvent.click(desktop.getByLabelText('تگ‌ها'));
    fireEvent.click(mobile.getByLabelText('نوع فایل'));
    fireEvent.click(view.getByText('کنار هم'));
    const prefs=getCardDisplayPreferences();
    expect(prefs).toMatchObject({fileSize:true,splitDrawerContents:false,desktopList:{fileSize:false,fileTags:true},mobileList:{fileSize:true,fileType:false,fileTags:false}});
    expect(JSON.parse(localStorage.getItem('komod-card-display')!)).toEqual(prefs);
    fireEvent.click(desktop.getByText('هماهنگ با کارت‌ها'));
    expect(getCardDisplayPreferences().desktopList).toBeUndefined();
    view.unmount();
});

it.each(['grid','list'] as const)('shows a loading skeleton without raw zeroes in %s',mode=>{
    const file={id:51,file_name:'sample',file_type:'audio',file_size:0,duration:0,last_pos:0,
        thumbnail_url:'/thumb',stream_url:'/audio',tags:[]} as unknown as TelegramFile;
    const view=render(<QueryClientProvider client={new QueryClient()}>
        <FileCard file={file} viewMode={mode} selected={false} onSelect={vi.fn()} onPlay={vi.fn()}/>
    </QueryClientProvider>);
    expect(view.container.querySelector('.playlist-cover-shimmer')).toBeTruthy();
    expect(view.container.textContent).not.toContain('0');
    fireEvent.load(view.getByAltText('sample'));
    expect(view.container.querySelector('.playlist-cover-shimmer')).toBeNull();
    view.unmount();
});

it('keeps discovered tags separate and selects all matching tags, including collapsed descendants',()=>{
    const client=new QueryClient({defaultOptions:{queries:{staleTime:Infinity}}});
    client.setQueryData(['tag-settings'],{tags:[
        {name:'برنامه',manual:true},{name:'مجموعه',parent:'برنامه',manual:true},
        {name:'خبر',manual:false},{name:'هنر',manual:false},
    ],excluded_tags:[],show_file_tags:false,display_limit:2});
    const panel=(section:string)=><QueryClientProvider client={client}><TagSettingsPanel key={section} activeSection={section}/></QueryClientProvider>;
    const view=render(panel('tags-library'));
    expect(view.queryByLabelText('انتخاب خبر')).toBeNull();
    fireEvent.click(view.getByLabelText('زیرتگ‌های برنامه'));
    fireEvent.click(view.getByText(/انتخاب همه/));
    fireEvent.click(view.getByLabelText('زیرتگ‌های برنامه'));
    expect(view.getByLabelText('انتخاب مجموعه')).toHaveAttribute('aria-checked','true');
    view.rerender(panel('tags-discovered'));
    expect(view.queryByLabelText('انتخاب برنامه')).toBeNull();
    fireEvent.change(view.getByLabelText('جست‌وجوی تگ‌ها'),{target:{value:'خبر'}});
    fireEvent.click(view.getByText(/انتخاب همه/));
    expect(view.getByLabelText('انتخاب خبر')).toHaveAttribute('aria-checked','true');
    expect(view.queryByLabelText('انتخاب هنر')).toBeNull();
    expect(view.getByText('افزودن به تگ‌های من')).toBeInTheDocument();
    view.unmount();
});
