import { create } from 'zustand';
import { createQueueEntry, useAppStore } from './store';
import type { TelegramFile } from './api';

// The gallery can mix media, but continuous playback stays within one type.
export const useChatMedia = create<{
    files:TelegramFile[];
    dock:HTMLDivElement|null;
    queue?:TelegramFile[];
}>(()=>({files:[],dock:null}));

export function openChatMedia(file:TelegramFile, files = useChatMedia.getState().files) {
    const store = useAppStore.getState();
    useChatMedia.setState({files,queue:undefined});
    if (file.file_type === 'image') {
        if (store.previewFile && !store.isPlayerMinimized) store.setPreviewFile(null);
        store.setContentPreviewFile({...file,prefer_text_view:false});
        return;
    }
    if (store.contentPreviewFile && !store.isContentPreviewMinimized) store.setContentPreviewFile(null);
    if (store.previewFile?.id===file.id && store.isPlayerMinimized) {
        store.setPlayerMinimized(false);
        return;
    }
    const queue = files.filter(item=>item.file_type===file.file_type);
    store.startQueue(queue,queue.findIndex(item=>item.id===file.id));
    useChatMedia.setState({queue:useAppStore.getState().playQueue});
}

export function extendChatGallery(files:TelegramFile[]) {
    const previous=useChatMedia.getState();
    const store=useAppStore.getState();
    const type=store.previewFile?.file_type;
    // Preserve the playing entry and leave a manually changed queue alone.
    if(type&&previous.queue===store.playQueue){
        const older=files.slice(0,files.length-previous.files.length).filter(f=>f.file_type===type);
        if(older.length){
            const playQueue=[...older.map(createQueueEntry),...store.playQueue];
            useAppStore.setState({playQueue,queueIndex:store.queueIndex+older.length});
            useChatMedia.setState({files,queue:playQueue});
            return;
        }
    }
    useChatMedia.setState({files});
}

export function stepChatMedia(id:number, step:number) {
    const {files}=useChatMedia.getState();
    const index=files.findIndex(item=>item.id===id);
    if(index>=0 && files[index+step]) openChatMedia(files[index+step]);
}
