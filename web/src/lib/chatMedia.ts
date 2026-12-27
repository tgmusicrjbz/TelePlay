import { create } from 'zustand';
import { useAppStore } from './store';
import type { TelegramFile } from './api';

// The gallery can mix media, but continuous playback stays within one type.
export const useChatMedia = create<{files:TelegramFile[]; dock:HTMLDivElement|null}>(()=>({files:[],dock:null}));

export function openChatMedia(file:TelegramFile, files = useChatMedia.getState().files) {
    const store = useAppStore.getState();
    useChatMedia.setState({files});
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
}

export function stepChatMedia(id:number, step:number) {
    const {files}=useChatMedia.getState();
    const index=files.findIndex(item=>item.id===id);
    if(index>=0 && files[index+step]) openChatMedia(files[index+step]);
}
