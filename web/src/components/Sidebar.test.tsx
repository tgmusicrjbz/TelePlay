import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useAppearance } from '../lib/appearance';
import { useAppStore } from '../lib/store';
import Sidebar from './Sidebar';

it('only offers workspace switching within settings',()=>{
    const client=new QueryClient();
    client.setQueryData(['workspaces'],[
        {user_id:1,permission:'owner',name:'کمد من'},
        {user_id:2,permission:'read',name:'کمد دوم'},
    ]);
    const view=render(<QueryClientProvider client={client}><Sidebar/></QueryClientProvider>);
    const picker=()=>view.queryByLabelText('تغییر کمد فعال');
    expect(picker()).toBeNull();
    act(()=>useAppStore.setState({activeSection:'settings'}));
    expect(picker()).toBeInTheDocument();
    act(()=>useAppearance.setState({settingsView:'studio'}));
    expect(picker()).toBeNull();
    act(()=>useAppearance.setState({settingsView:'home'}));
    act(()=>useAppStore.setState({activeSection:'files'}));
    expect(picker()).toBeNull();
});
