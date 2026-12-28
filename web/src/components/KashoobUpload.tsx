import { useState } from 'react';
import { isAxiosError } from 'axios';
import { FileAudio } from 'lucide-react';
import { useUploadFile } from '../lib/api';
import { useAppStore } from '../lib/store';
import CustomSelect from './CustomSelect';
import ModalShell from './ModalShell';

type Props = {
    initialFolder: number | null;
    folders: { value: string; label: string }[];
    onClose: () => void;
};

export default function KashoobUpload({ initialFolder, folders, onClose }: Props) {
    const [file, setFile] = useState<File | null>(null);
    const [url, setUrl] = useState('');
    const [folder, setFolder] = useState(initialFolder);
    const [progress, setProgress] = useState(0);
    const upload = useUploadFile();
    const addToast = useAppStore(state => state.addToast);
    const detail = isAxiosError(upload.error) ? upload.error.response?.data?.detail : null;

    return <ModalShell title="مداحی با متن کاشوب" icon={<FileAudio/>} onClose={() => {
        if (!upload.isPending) onClose();
    }}>
        <form className="space-y-4" onSubmit={event => {
            event.preventDefault();
            if (!file || !url.trim() || upload.isPending) return;
            setProgress(0);
            upload.mutate({ file, folderId: folder, kashoobSourceUrl: url.trim(), onProgress: setProgress }, {
                onSuccess: () => {
                    addToast('مداحی با متن و لینک منبع به کمد اضافه شد.');
                    onClose();
                },
            });
        }}>
            <fieldset disabled={upload.isPending} className="space-y-4">
                <label className="block text-sm">
                    فایل صوتی مداحی
                    <input type="file" accept="audio/*,.mp3,.m4a,.aac,.flac,.wav,.ogg,.opus" required
                        className="input mt-2 block h-auto w-full py-2 text-sm"
                        onChange={event => setFile(event.target.files?.[0] ?? null)}/>
                </label>
                <label className="block text-sm">
                    لینک صفحهٔ همین اجرا در کاشوب
                    <input type="url" dir="ltr" required maxLength={2000} value={url} placeholder="https://kashoob.com/audio/…"
                        className="input mt-2 block w-full" onChange={event => setUrl(event.target.value)}/>
                </label>
                <CustomSelect label="کشوی مقصد" value={String(folder ?? 'root')} placement="top"
                    options={[{ value: 'root', label: 'فایل‌های من' }, ...folders]}
                    onChange={value => setFolder(value === 'root' ? null : Number(value))}/>
            </fieldset>
            {upload.isPending && <p role="status" className="text-sm text-dark-300">
                {progress < 100 ? `در حال ارسال فایل، ${progress.toLocaleString('fa-IR')}٪` : 'در حال دریافت متن و ذخیره در کمد…'}
            </p>}
            {upload.isError && <p role="alert" className="text-sm text-red-300">
                {typeof detail === 'string' ? detail : 'افزودن مداحی ناموفق بود. دوباره تلاش کن.'}
            </p>}
            <button type="submit" className="btn-primary w-full" disabled={upload.isPending || !file || !url.trim()}>
                افزودن به کمد
            </button>
        </form>
    </ModalShell>;
}
