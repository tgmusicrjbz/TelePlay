import type { Workspace } from './api';

export function switchWorkspace(workspace: Workspace) {
    if (workspace.permission === 'owner') {
        localStorage.removeItem('komod-active-workspace');
        localStorage.removeItem('komod-active-workspace-permission');
    } else {
        localStorage.setItem('komod-active-workspace', String(workspace.user_id));
        localStorage.setItem('komod-active-workspace-permission', workspace.permission);
    }
    window.location.assign('/');
}
