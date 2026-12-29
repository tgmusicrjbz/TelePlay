import { api } from './api';

type Filters = {
    folder_id?: number | null;
    file_type?: string;
    search?: string;
    sort?: string;
    all_levels?: boolean;
    favorite_only?: boolean;
    include_hidden?: boolean;
    hidden_only?: boolean;
};

// Older servers route /ids to the integer file detail path (422).
export async function collectFileIds(filters: Filters, total: number, signal: AbortSignal) {
    const ids = new Set<number>();
    try {
        for (let page = 1; ; page++) {
            const { data } = await api.get<{ids: number[]; has_more: boolean}>('/files/ids', {
                params: {...filters, page}, signal,
            });
            const before = ids.size;
            data.ids.forEach(id => ids.add(id));
            if (!data.has_more) return Array.from(ids);
            if (ids.size === before) throw new Error('File selection did not advance');
        }
    } catch (error: any) {
        if (signal.aborted || ids.size || ![404, 422].includes(error.response?.status)) throw error;
    }
    let after_id: number | undefined;
    for (let page = 1; page <= Math.ceil(total / 100); page++) {
        const { data } = await api.get<{files: {id: number}[]}>('/files', {
            params: {...filters, page, per_page: 100, after_id}, signal,
        });
        if (!data.files.length) break;
        after_id = data.files[data.files.length - 1].id;
        data.files.forEach(file => ids.add(file.id));
    }
    return Array.from(ids);
}
