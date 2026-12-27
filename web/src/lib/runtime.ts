interface CapacitorRuntime {
    isNativePlatform?: () => boolean;
    nativePromise?: (plugin: string, method: string, options: { enabled: boolean }) => Promise<unknown>;
    getPlatform?: () => string;
}

declare global {
    interface Window {
        Capacitor?: CapacitorRuntime;
    }
}

export const isNativeApp = () => Boolean(window.Capacitor?.isNativePlatform?.());
