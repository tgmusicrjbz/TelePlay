import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { api, type User } from '../lib/api';
import ProfileAvatar from './ProfileAvatar';

it('reuses the profile photo across tab mounts and reloads for a revised photo or another account', async()=>{
    const get=vi.spyOn(api,'get').mockResolvedValue({data:new Blob(['image'],{type:'image/webp'})});
    const client=new QueryClient();
    const mount=(id:number,version:string)=>render(<QueryClientProvider client={client}>
        <ProfileAvatar user={{id,telegram_id:id,profile_photo_updated_at:version,has_profile_photo:true} as User}/>
    </QueryClientProvider>);
    try{
        const first=mount(12,'v1');
        await first.findByRole('img');
        first.unmount();
        const again=mount(12,'v1');
        expect(again.getByRole('img')).toHaveAttribute('src',expect.stringContaining('data:image/webp'));
        expect(get).toHaveBeenCalledTimes(1);
        again.unmount();
        const changed=mount(12,'v2');
        await changed.findByRole('img');
        changed.unmount();
        const other=mount(20,'v2');
        await other.findByRole('img');
        expect(get).toHaveBeenCalledTimes(3);
    }finally{
        get.mockRestore();
        client.clear();
    }
});
