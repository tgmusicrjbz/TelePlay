import ModalShell from './ModalShell';
import SectionJumpNav, { revealSettingsTab } from './SectionJumpNav';
import { roomsEnabled } from '../lib/features';
import SectionGuide from './SectionGuide';
import GuidePicker from './GuidePicker';
import { HelpCircle } from 'lucide-react';
import './settings.css';
import ProfileAvatar from './ProfileAvatar';
import ChatAppearance from './ChatAppearance';
import VisualDefaultsPanel from './VisualDefaultsPanel';
import {rootDefault,miniDefault} from '../lib/visualDefaults';
import ProfileEditor from './ProfileEditor';
import DockSettings from './DockSettings';
import SheetPresence from './SheetPresence';
import { Check, CheckCircle2 } from './Checks';
import { loadAccountAppearance, setAccent, useAppearance, updateAppearance } from '../lib/appearance';
import { AppearancePicker, AccentSettings, DesignSwitch } from './AppearanceSettings';
import HeaderBreadcrumb from './HeaderBreadcrumb';
import { avatarInitial, toPersianDigits } from '../lib/uiText';
import { createContext, lazy, Suspense, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Eye, Film, Image, Package, Folder as DrawerIcon, Activity, AlertTriangle, ArrowRight, BookOpen, BrainCircuit, Camera, ChevronDown, ChevronLeft, AudioLines, Copy, Database, Download, ExternalLink, FileStack, FileText, FolderPlus, Gauge, Globe2, Grid2X2, HardDrive, Inbox, Instagram, KeyRound, Keyboard, LayoutGrid, List, ListRestart, LockKeyhole, LogOut, MessageSquareText, Monitor, MonitorSmartphone, Moon, MoreVertical, Palette, Pencil, Plus, Zap, RefreshCw, Search, Shield, Smartphone, Sparkles, Sun, Tags, Trash2, UserRoundCog, Users, UsersRound, ArrowRightLeft, Warehouse, X, XCircle } from 'lucide-react';
import { AdminUser, Folder, PublicShareItem, StorageStats, TwoFactorSetup, User, api, formatFileSize, formatIranTime, formatPersianDate, useAccountPreferences, useAddAdminUser, useAdminErrors, useAdminHealth, useAdminStats, useAdminUsers, useClearAdminErrors, useClearSecurityEvents, useCredentials, useCurrentUser, useDeleteProfilePhoto, useDisableTwoFactor, useEnableTwoFactor, useFolderTree, useGrantWorkspace, useLogoutAll, useLogoutOthers, usePublicShares, useRemoveAdminUser, useRemoveStorageChannel, useResetStorageChannel, useResolveAdminError, useRevokePublicShares, useRevokeSession, useRevokeWorkspace, useSecurityEvents, useSessions, useSetStorageChannel, useSetVaultPassword, useSetupTwoFactor, useStorageChannel, useStorageStats, useUnlockVault, useUpdateAccountPreferences, useUpdateAdminUser, useUpdateCredentials, useVaultStatus, useWorkspaceGrants, useWorkspaces } from '../lib/api';
import { activateAccount, forgetAccount, savedAccounts, saveAuthenticatedAccount, syncCurrentAccount } from '../lib/accounts';
import { applyAppearanceMode, applyCustomTheme, applyTheme, appearanceThemes, colorThemes, ActiveTheme, AppearanceMode, ColorTheme, getStoredAppearanceMode, getStoredTheme, isLightAppearance } from '../lib/theme';
import QuickAccessSettings from './QuickAccessSettings';
import AdminVersionCard from './AdminVersionCard';
import { EmptyState } from './StatePanel';
import PasswordInput from './PasswordInput';
import SharingScopePicker from './SharingScopePicker';
import { switchWorkspace } from '../lib/workspaces';
import CustomSelect from './CustomSelect';
import LinkAutomationSettings from './LinkAutomationSettings';
import RemoteApiSettings, { ApiPermissions } from './RemoteApiSettings';
import { useAppStore } from '../lib/store';
import { folderTreeLabel } from '../lib/folderTreeLabel';
import { supportsDesktopShortcuts, useDesktopShortcuts } from '../lib/desktopShortcuts';
import { getTransferPanelDefault, setTransferPanelDefault, type TransferPanelDefault } from '../lib/transferPanelPreference';
import { quickAccessChanged } from '../lib/quickAccess';

import { useQuery } from '@tanstack/react-query';
import BotInbox from './BotInbox';
import { createPortal } from 'react-dom';

const TagSettingsPanel=lazy(()=>import('./TagSettingsPanel'));
const TagDisplaySettingsPanel=lazy(()=>import('./TagSettingsPanel').then(module=>({default:module.TagDisplaySettingsPanel})));
const TransferDiagnostics=lazy(()=>import('./SpeechDiagnostics'));
const TransferCenter=lazy(()=>import('./TransferCenter'));
const TTSSettingsPanel=lazy(()=>import('./TTSSettingsPanel'));
const MarkdownSettingsPanel=lazy(()=>import('./MarkdownSettingsPanel'));
const KeyboardShortcutsPanel=lazy(()=>import('./KeyboardShortcutsPanel'));
const LinkCaptionSettings=lazy(()=>import('./LinkCaptionSettings'));
const LinkBatchReports=lazy(()=>import('./LinkBatchReports'));
const AdminAnalyticsDashboard=lazy(()=>import('./AdminAnalyticsDashboard'));
const CardDisplaySettings=lazy(()=>import('./CardDisplaySettings'));
const DeliverySettingsPanel=lazy(()=>import('./DeliverySettingsPanel'));
const BotMessagesSettings=lazy(()=>import('./BotMessagesSettings'));
const AdminGroupsSettings=lazy(()=>import('./AdminGroupsSettings'));
const AIModelsAdminPanel=lazy(()=>import('./AIModelsAdminPanel'));
const InstagramInboxSettings=lazy(()=>import('./InstagramInboxSettings'));
const HelpCenter=lazy(()=>import('./HelpCenter'));
const MediaStudioPage=lazy(()=>import('./MediaStudioPage'));

type SettingsView = 'home' | 'accounts' | 'security' | 'sessions' | 'access' | 'storage' | 'files' | 'links' | 'appearance' | 'markdown' | 'shortcuts' | 'admin' | 'admin-users' | 'admin-groups' | 'admin-messages' | 'admin-captions' | 'admin-ai-models' | 'admin-instagram' | 'tags' | 'transfers' | 'tts' | 'studio' | 'help';
const shortcutIcons:Partial<Record<SettingsView,typeof Grid2X2>>={
    appearance:Palette, files:FolderPlus, tts:AudioLines, sessions:MonitorSmartphone, security:KeyRound,
    storage:Database, markdown:BookOpen, transfers:ListRestart, links:Globe2, tags:Tags, shortcuts:Keyboard, accounts:Users,
};
type SettingsHomeLayout = 'cards' | 'list' | 'compact';
type Permission = 'read' | 'write';
type SavedColor = { color: string; name: string };
const SettingsSectionContext = createContext<string | null>(null);
const settingsViews: SettingsView[] = ['home','accounts','security','sessions','access','storage','files','links','appearance','markdown','shortcuts','admin','admin-users','admin-groups','admin-messages','admin-captions','admin-ai-models','admin-instagram','tags','transfers','tts','studio','help'];
const settingsSearchIndex: Array<{view:SettingsView;title:string;text:string;admin?:boolean}> = [
    {view:'accounts',title:'حساب‌ها و کمدها',text:'افزودن حساب، جابه‌جایی و پشتیبان'},
    {view:'security',title:'ورود و امنیت',text:'رمز عبور، بازیابی، گاوصندوق، تأیید دومرحله‌ای و کلید API'},
    {view:'sessions',title:'مدیریت نشست‌ها',text:'دستگاه‌های واردشده و رویدادهای امنیتی'},
    {view:'access',title:'دسترسی و اشتراک‌گذاری',text:'کمدهای مشترک و سطح دسترسی افراد'},
    {view:'storage',title:'فضای ذخیره‌سازی',text:'فضای شخصی، کانال ذخیره و حذف فایل'},
    {view:'files',title:'فایل‌ها و مقصدها',text:'نمایش کارت‌ها و مقصد فایل‌های تازه'},
    {view:'tags',title:'مدیریت تگ‌ها',text:'زیرتگ، دسته‌بندی، رنگ، تگ‌های توضیحات و تشخیص خودکار'},
    {view:'transfers',title:'مرکز انتقال‌ها',text:'دانلود، آپلود، لینک‌ها و ذخیره آفلاین'},
    {view:'links',title:'لینک‌ها و پایش',text:'توضیحات لینک و بررسی خودکار منابع'},
    {view:'appearance',title:'ظاهر برنامه',text:'طراحی تخت، کلاسیک، پوسته، رنگ تب‌ها، فیلدهای فهرست و چیدمان کشوها'},
    {view:'markdown',title:'مطالعه و Markdown',text:'فونت، اندازه، تم متن و ابزار مطالعه'},
    {view:'shortcuts',title:'میان‌برهای صفحه‌کلید',text:'تعریف و تغییر میان‌برهای کمد و متن'},
    {view:'tts',title:'متن و صدا',text:'تبدیل متن به صدا و استخراج متن از صوت'},
    {view:'studio',title:'استودیوی رسانه',text:'فشرده‌سازی، تبدیل، برش و ادغام فایل‌های رسانه‌ای'},
    {view:'help',title:'راهنمای کمد',text:'توضیح امکانات و روش استفاده'},
    {view:'admin-users',title:'کاربران',text:'افزودن کاربر مجاز به ربات، درخواست‌ها، دسترسی API و مصرف',admin:true},
    {view:'admin-groups',title:'گروه‌ها',text:'تأیید، محدودیت و میزان مصرف گروه‌ها',admin:true},
    {view:'admin-messages',title:'پیام‌های ربات',text:'ویرایش پاسخ دستورها و پردازش‌ها',admin:true},
    {view:'admin-captions',title:'متن خروجی فایل‌ها',text:'متن زیر خروجی سرویس‌ها',admin:true},
    {view:'admin-ai-models',title:'مدل‌های هوش مصنوعی',text:'مدل‌های مجاز و ضریب مصرف سهمیه',admin:true},
    {view:'admin-instagram',title:'دریافت از اینستاگرام',text:'فرستنده‌ها، مقصدها و سهمیه دایرکت',admin:true},
    {view:'admin',title:'گزارش و سلامت',text:'آمار، وضعیت سرویس‌ها و خطاها',admin:true},
];



export default function SettingsPage({ headerTarget, guideTarget, onReplay }: { guideTarget?: HTMLElement | null; onReplay?: (id: string) => void; headerTarget?: HTMLElement | null }) {
    const desktopShortcuts = useDesktopShortcuts();
    const setActiveSection = useAppStore(state => state.setActiveSection);
    const addToast = useAppStore(state => state.addToast);
    const [inboxOpen,setInboxOpen]=useState(false);
    const ownCabinet=!Number(localStorage.getItem('komod-active-workspace'));
    const [profileOpen,setProfileOpen]=useState(false);
    const [view, setView] = useState<SettingsView>(() => {
        const target = localStorage.getItem('komod-settings-target') as SettingsView | null;
        localStorage.removeItem('komod-settings-target');
        if (target && settingsViews.includes(target) && (target !== 'shortcuts' || supportsDesktopShortcuts())) return target;
        if (window.location.pathname.startsWith('/studio')) return 'studio';
        const requested = new URLSearchParams(window.location.search).get('settings') as SettingsView | null;
        return requested && settingsViews.includes(requested) && (requested !== 'shortcuts' || supportsDesktopShortcuts()) ? requested : 'home';
    });
    useEffect(() => { if (!desktopShortcuts) setView(current => current === 'shortcuts' ? 'home' : current); }, [desktopShortcuts]);
    const {data:inboxCount=0}=useQuery({
        queryKey:['bot-inbox-count'], enabled:ownCabinet && view==='home', retry:false, refetchInterval:60000,
        queryFn:async ()=>(await api.get<number>('/accounts/bot-inbox/count')).data,
    });
    const { data: storage } = useStorageStats();
    const { data: user } = useCurrentUser();
    const { data: sessions = [] } = useSessions(view==='sessions');
    const { data: securityEvents = [] } = useSecurityEvents(view==='sessions');
    const clearSecurityEvents = useClearSecurityEvents();

    const deleteProfilePhoto = useDeleteProfilePhoto();
    const [switchTab,setSwitchTab] = useState<'accounts'|'spaces'|null>(null);
    const { data: workspaces = [], isLoading: spacesLoading, isError: spacesError, refetch: reloadSpaces } =
        useWorkspaces(view==='access'||view==='accounts'||switchTab!==null);
    const { data: folderTree = [] } = useFolderTree(false,view==='access'||view==='files'||view==='appearance');
    const { data: grants = [] } = useWorkspaceGrants(view==='access');
    const { data: adminUsers = [], isLoading: adminUsersLoading, isError: adminUsersError, refetch: refetchAdminUsers } = useAdminUsers(Boolean(user?.is_admin&&view==='admin-users'));
    const { data: adminStats, isLoading: adminStatsLoading, refetch: refetchAdminStats } = useAdminStats(Boolean(user?.is_admin&&view==='admin'));
    const { data: adminHealth, isLoading: adminHealthLoading, isError: adminHealthError, isFetching: adminHealthFetching, refetch: refetchAdminHealth } = useAdminHealth(Boolean(user?.is_admin&&view==='admin'));
    const { data: accountPreferences } = useAccountPreferences(view==='storage'||view==='files');
    const { data: storageChannel } = useStorageChannel(view==='storage');
    const { data: credentials } = useCredentials(view==='security');
    const { data: vaultStatus } = useVaultStatus(view==='security');
    const logoutAll = useLogoutAll();
    const logoutOthers = useLogoutOthers();
    const revokeSession = useRevokeSession();
    const grantWorkspace = useGrantWorkspace();
    const revokeWorkspace = useRevokeWorkspace();
    const updateAdmin = useUpdateAdminUser();
    const addAdminUser = useAddAdminUser();
    const removeAdminUser = useRemoveAdminUser();
    const setStorageChannel = useSetStorageChannel();
    const removeStorageChannel = useRemoveStorageChannel();
    const resetStorageChannel = useResetStorageChannel();
    const updateCredentials = useUpdateCredentials();
    const setupTwoFactor = useSetupTwoFactor();
    const enableTwoFactor = useEnableTwoFactor();
    const disableTwoFactor = useDisableTwoFactor();
    const updateAccountPreferences = useUpdateAccountPreferences();
    const setVaultPassword = useSetVaultPassword();
    const unlockVault = useUnlockVault();
    const [theme, setTheme] = useState<ActiveTheme>(getStoredTheme);
    const [miniPlayerDefault,setMiniPlayerDefault]=useState<'badge'|'bar'>(()=>miniDefault());
    const [searchOpen, setSearchOpen] = useState(false);
    const searchButton = useRef<HTMLButtonElement>(null);
    const [category, setCategory] = useState(0);
    const [guideOpen, setGuideOpen] = useState(false);
    const [requestedGuide, setRequestedGuide] = useState<{id:string; run:number} | null>(null);
    const [transferPanelDefault,setTransferPanelDefaultState]=useState<TransferPanelDefault>(getTransferPanelDefault);
    const [appearanceMode, setAppearanceMode] = useState<AppearanceMode>(getStoredAppearanceMode);
    useEffect(()=>{if(view==='appearance'){setAppearanceMode(getStoredAppearanceMode());setTheme(getStoredTheme())}},[view]);
    const [appearanceTab, setAppearanceTab] = useState<'dark'|'light'>(()=>isLightAppearance(getStoredAppearanceMode())?'light':'dark');
    const [youtubeFolder, setYoutubeFolder] = useState(() => localStorage.getItem('komod-youtube-folder') || 'none');
    const [instagramFolder, setInstagramFolder] = useState(() => localStorage.getItem('komod-instagram-folder') || 'none');
    const [pinterestFolder, setPinterestFolder] = useState(() => localStorage.getItem('komod-pinterest-folder') || 'none');
    const [confirmation, setConfirmation] = useState<'device' | 'others' | 'all' | null>(null);
    const backupInput = useRef<HTMLInputElement>(null);
    const [exportingBackup, setExportingBackup] = useState(false);
    const [importingBackup, setImportingBackup] = useState(false);
    const [shareTelegramId, setShareTelegramId] = useState('');
    const [sharePermission, setSharePermission] = useState<Permission>('read');
    const [limitedShare, setLimitedShare] = useState(false);
    const [shareFolderIds, setShareFolderIds] = useState<number[]>([]);
    const [shareFileIds, setShareFileIds] = useState<number[]>([]);
    const [sharePickerOpen, setSharePickerOpen] = useState(false);
    const [sharePickerTab, setSharePickerTab] = useState<'folders' | 'files'>('folders');
    const [editingGrantId, setEditingGrantId] = useState<number|null>(null);
    const [pendingGrantRevoke,setPendingGrantRevoke]=useState<{userId:number;name:string}|null>(null);
    const [accessMessage, setAccessMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
    const [adminQuery, setAdminQuery] = useState('');
    const [newAdminTelegramId, setNewAdminTelegramId] = useState('');
    const [newAdminName, setNewAdminName] = useState('');
    const [storageChannelInput, setStorageChannelInput] = useState('');
    const [storageChannelMessage, setStorageChannelMessage] = useState<{kind:'ok'|'error';text:string}|null>(null);
    const [credentialUsername,setCredentialUsername]=useState('');
    const [currentPassword,setCurrentPassword]=useState('');
    const [newPassword,setNewPassword]=useState('');
    const [repeatPassword,setRepeatPassword]=useState('');
    const [credentialMessage,setCredentialMessage]=useState<{kind:'ok'|'error';text:string}|null>(null);
    const [twoFactorSetup,setTwoFactorSetup]=useState<TwoFactorSetup|null>(null);
    const [twoFactorCode,setTwoFactorCode]=useState('');
    const [twoFactorMessage,setTwoFactorMessage]=useState<{kind:'ok'|'error';text:string}|null>(null);
    const [vaultPassword,setVaultPasswordValue]=useState('');
    const [changingVaultPassword, setChangingVaultPassword] = useState(false);
    const [vaultMessage,setVaultMessage]=useState<{kind:'ok'|'error';text:string}|null>(null);
    const [activeSubsection,setActiveSubsection]=useState<string|null>(()=>new URLSearchParams(window.location.search).get('section'));
    const [settingsQuery,setSettingsQuery]=useState('');
    const [homeLayout,setHomeLayout]=useState<SettingsHomeLayout>(()=>{
        const stored=localStorage.getItem('komod-settings-home-layout');
        return stored==='list'||stored==='compact'?stored:'cards';
    });
    const [quickSettings,setQuickSettings]=useState<SettingsView[]>(()=>{try{const saved=JSON.parse(localStorage.getItem('komod-settings-quick-items')||'null');if(Array.isArray(saved))return [...new Set(saved.filter((item):item is SettingsView=>typeof item==='string'&&item!=='home'&&settingsViews.includes(item as SettingsView)))]}catch{/* use defaults */}return ['appearance','storage','tags','files','security','tts']});
    const [quickIconOnly,setQuickIconOnly]=useState(()=>localStorage.getItem('komod-settings-quick-icons-only')==='1');
    const toggleQuickSetting=(target:SettingsView)=>{setQuickSettings(current=>{const next=current.includes(target)?current.filter(item=>item!==target):[...current,target];localStorage.setItem('komod-settings-quick-items',JSON.stringify(next));return next})};
    const accounts = savedAccounts();
    const incomingFolderOptions = useMemo(() => {
        const result = [{value:'default',label:'کشوی پیش‌فرض',icon:<DrawerIcon aria-hidden="true" className="h-4 w-4 shrink-0"/>}];
        const walk = (items:Folder[], depth=0) => items.forEach(folder => { result.push({value:String(folder.id),label:folderTreeLabel(folder.name,depth),icon:<DrawerIcon aria-hidden="true" className="h-4 w-4 shrink-0"/>}); if(folder.children) walk(folder.children,depth+1); });
        walk(folderTree); return result;
    }, [folderTree]);
    const saveStorageChannel = async () => { const channelId=Number(storageChannelInput.trim()); if(!Number.isSafeInteger(channelId)){setStorageChannelMessage({kind:'error',text:'آیدی عددی معتبر کانال را وارد کن.'});return;} try{const result=await setStorageChannel.mutateAsync(channelId);setStorageChannelMessage({kind:'ok',text:`کانال «${result.title||'انتخاب‌شده'}» برای فایل‌های تازه فعال شد.`});setStorageChannelInput('');}catch(error:any){setStorageChannelMessage({kind:'error',text:error?.response?.data?.detail||'اتصال کانال انجام نشد.'});} };
    const saveIncomingRouting = async (patch:Partial<Pick<NonNullable<typeof accountPreferences>,'incoming_routing_mode'|'incoming_folder_id'|'incoming_type_folders'>>) => {
        const next={...accountPreferences,...patch};
        await updateAccountPreferences.mutateAsync(patch);
        localStorage.setItem('komod-incoming-routing-mode',next.incoming_routing_mode||'all');
        localStorage.setItem('komod-incoming-folder',next.incoming_folder_id==null?'default':String(next.incoming_folder_id));
        localStorage.setItem('komod-incoming-type-folders',JSON.stringify(next.incoming_type_folders||{}));
        window.dispatchEvent(new Event('komod-incoming-folder-changed'));
    };

    const notionYar = useAppearance(state => state.prefs.design === 'notionyar');
    useLayoutEffect(() => {
        useAppearance.setState({ settingsView: view });
        return () => useAppearance.setState({ settingsView: 'home' });
    }, [view]);
    useEffect(() => { if (user) { syncCurrentAccount(user); loadAccountAppearance(); } }, [user]);
    useEffect(() => { if (credentials?.username) setCredentialUsername(credentials.username); }, [credentials?.username]);
    useEffect(() => { if (confirmation === 'others') void logoutOtherDevices(); }, [confirmation]);
    useEffect(() => {
        const openTTS = () => { localStorage.removeItem('komod-settings-target'); setView('tts'); };
        const openHome = () => setView('home');
        const openAppearance=()=>{localStorage.removeItem('komod-settings-target');setActiveSubsection(null);setView('appearance')};
        window.addEventListener('komod-open-tts', openTTS);
        window.addEventListener('komod-open-settings-home', openHome);
        window.addEventListener('komod-open-appearance',openAppearance);
        return () => { window.removeEventListener('komod-open-tts', openTTS); window.removeEventListener('komod-open-settings-home', openHome);window.removeEventListener('komod-open-appearance',openAppearance); };
    }, []);
    useEffect(()=>{
        const url=new URL(window.location.href);
        if(window.location.pathname.startsWith('/studio'))url.pathname='/settings';
        if(view==='home')url.searchParams.delete('settings');else url.searchParams.set('settings',view);
        if(activeSubsection&&view!=='home')url.searchParams.set('section',activeSubsection);else url.searchParams.delete('section');
        window.history.replaceState(window.history.state,'',`${url.pathname}${url.search}${url.hash}`);
    },[activeSubsection,view]);
    useEffect(()=>{
        const syncFromHistory=()=>{
            const params=new URLSearchParams(window.location.search);
            const requested=params.get('settings') as SettingsView|null;
            setView(requested&&settingsViews.includes(requested)&&(requested!=='shortcuts'||supportsDesktopShortcuts())?requested:'home');
            setActiveSubsection(params.get('section'));
        };
        window.addEventListener('popstate',syncFromHistory);
        return()=>window.removeEventListener('popstate',syncFromHistory);
    },[]);
    useEffect(() => {
        const frame = window.requestAnimationFrame(() => {
            document.querySelector<HTMLElement>('[data-main-scroll="true"]')?.scrollTo({ top: 0, behavior: 'auto' });
            window.scrollTo({ top: 0, behavior: 'auto' });
        });
        return () => window.cancelAnimationFrame(frame);
    }, [view]);

    const chooseTheme = (next: ActiveTheme) => { setTheme(next); localStorage.setItem('komod-color-theme', next); applyTheme(next); };
    const openMediaStudio = () => { setActiveSubsection(null); setView('studio'); };
    const openWatchTogether = () => {
        setActiveSection('rooms');
        if (window.location.pathname !== '/rooms') window.history.pushState({},'', '/rooms');
        window.dispatchEvent(new PopStateEvent('popstate'));
    };
    const chooseAppearanceMode = (next: AppearanceMode) => {
        setAppearanceMode(next);
        setAppearanceTab(isLightAppearance(next)?'light':'dark');
        localStorage.setItem('komod-appearance-mode', next);
        if (!isLightAppearance(next)) localStorage.setItem('komod-last-dark-appearance', next);
        applyAppearanceMode(next);
    };
    const saveCredentials = async () => {
        setCredentialMessage(null);
        if (newPassword && newPassword !== repeatPassword) { setCredentialMessage({kind:'error',text:'تکرار رمز با رمز جدید یکسان نیست.'}); return; }
        try {
            const auth = await updateCredentials.mutateAsync({username:credentialUsername.trim(),current_password:currentPassword||undefined,new_password:newPassword||undefined});
            saveAuthenticatedAccount(auth);
            setCurrentPassword(''); setNewPassword(''); setRepeatPassword('');
            setCredentialMessage({kind:'ok',text:'اطلاعات ورود امن ذخیره شد.'});
        } catch(error:any) { setCredentialMessage({kind:'error',text:error?.response?.data?.detail||'ذخیره اطلاعات ورود انجام نشد.'}); }
    };
    const beginTwoFactor=async()=>{setTwoFactorMessage(null);try{setTwoFactorSetup(await setupTwoFactor.mutateAsync());setTwoFactorCode('')}catch(error:any){setTwoFactorMessage({kind:'error',text:error?.response?.data?.detail||'راه‌اندازی تأیید دومرحله‌ای انجام نشد.'})}};
    const confirmTwoFactor=async()=>{if(!twoFactorSetup)return;setTwoFactorMessage(null);try{await enableTwoFactor.mutateAsync({setup_token:twoFactorSetup.setup_token,code:twoFactorCode,current_password:currentPassword||undefined});setTwoFactorSetup(null);setTwoFactorCode('');setTwoFactorMessage({kind:'ok',text:'تأیید دومرحله‌ای فعال شد.'})}catch(error:any){setTwoFactorMessage({kind:'error',text:error?.response?.data?.detail||'کد تأیید نشد.'})}};
    const turnOffTwoFactor=async()=>{setTwoFactorMessage(null);try{await disableTwoFactor.mutateAsync({code:twoFactorCode||undefined,current_password:currentPassword||undefined});setTwoFactorCode('');setTwoFactorMessage({kind:'ok',text:'تأیید دومرحله‌ای غیرفعال شد.'})}catch(error:any){setTwoFactorMessage({kind:'error',text:error?.response?.data?.detail||'غیرفعال‌سازی انجام نشد.'})}};
    const logoutThisDevice = async (revoke = true) => {
        const currentSession = sessions.find(item => item.current);
        if (revoke && currentSession) {
            try { await revokeSession.mutateAsync(currentSession.id); } catch { /* credentials are cleared below */ }
        }
        if (user) forgetAccount(user.telegram_id);
        ['access_token', 'refresh_token', 'user', 'komod-active-workspace', 'komod-active-workspace-permission', 'komod-manual-account'].forEach(key => localStorage.removeItem(key));
        const next = savedAccounts()[0];
        if (next) activateAccount(next); else window.location.href = '/login';
    };
    const logoutEverywhere = async () => { try { await logoutAll.mutateAsync(); } finally { await logoutThisDevice(false); } };
    const logoutOtherDevices = async () => { await logoutOthers.mutateAsync(); setConfirmation(null); };
    const addAuthorizedUser = async () => {
        const telegramId = Number(newAdminTelegramId.trim());
        if (!/^\d+$/.test(newAdminTelegramId) || !Number.isSafeInteger(telegramId) || telegramId <= 0) {
            addToast('شناسهٔ عددی تلگرام معتبر نیست.', 'error');
            return;
        }
        try {
            await addAdminUser.mutateAsync({ telegram_id: telegramId, display_name: newAdminName.trim() || undefined });
            setNewAdminTelegramId(''); setNewAdminName('');
            setAdminQuery(String(telegramId));
            setActiveSubsection('admin-users-active');
            addToast('دسترسی کاربر به ربات فعال شد.', 'success');
        } catch {
            addToast('افزودن کاربر انجام نشد. دوباره تلاش کن.', 'error');
        }
    };
    const displayName = user?.display_name || [user?.first_name, user?.last_name].filter(Boolean).join(' ') || (user?.username ? `@${user.username}` : '') || 'کاربر کمد';
    const removeProfilePhoto = async () => {
        try {
            await deleteProfilePhoto.mutateAsync();
            addToast('عکس پروفایل حذف شد.','success');
        } catch(error:any) {
            addToast(error?.response?.data?.detail||'حذف عکس پروفایل انجام نشد.','error');
        }
    };
    const activeWorkspace = Number(localStorage.getItem('komod-active-workspace') || user?.id || 0);
    const editGrantScope = (grant: typeof grants[number]) => {
        setEditingGrantId(grant.user_id);
        setShareTelegramId(String(grant.telegram_id));
        setSharePermission(grant.permission === 'write' ? 'write' : 'read');
        setShareFolderIds(grant.folder_ids || []);
        setShareFileIds(grant.file_ids || []);
        setLimitedShare(Boolean(grant.folder_ids?.length || grant.file_ids?.length));
        setSharePickerTab((grant.folder_ids?.length || !grant.file_ids?.length) ? 'folders' : 'files');
        setAccessMessage(null);
    };
    const submitGrant = async () => {
        const identifier = shareTelegramId.trim();
        if (!identifier) { setAccessMessage({ kind: 'error', text: 'آیدی عددی یا نام کاربری تلگرام را وارد کن.' }); return; }
        setAccessMessage(null);
        try {
            const scope={folder_ids:limitedShare?shareFolderIds:[],file_ids:limitedShare?shareFileIds:[]};
            if(limitedShare&&!scope.folder_ids.length&&!scope.file_ids.length){setAccessMessage({kind:'error',text:'حداقل یک کشو یا فایل را انتخاب کن.'});return;}
            await grantWorkspace.mutateAsync(/^\d+$/.test(identifier) ? { telegram_id: Number(identifier), permission: sharePermission, ...scope } : { identifier, permission: sharePermission, ...scope });
            setAccessMessage({ kind: 'ok', text: sharePermission === 'write' ? 'دسترسی مشاهده و ذخیره فعال شد.' : 'دسترسی روی فقط مشاهده قرار گرفت.' });
            setShareTelegramId('');
            setShareFolderIds([]);setShareFileIds([]);
            setLimitedShare(false);
            setSharePickerOpen(false);
            setEditingGrantId(null);
        } catch (error: any) { setAccessMessage({ kind: 'error', text: error?.response?.data?.detail || 'تغییر دسترسی انجام نشد.' }); }
    };
    const exportBackup = async () => {
        setExportingBackup(true);
        try {
            const response = await api.get('/accounts/export',{responseType:'blob'});
            const url = URL.createObjectURL(response.data);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `komod-backup-${user?.telegram_id||'account'}.json`;
            anchor.click();
            setTimeout(()=>URL.revokeObjectURL(url),1000);
        } catch {
            useAppStore.getState().addToast('گرفتن نسخه پشتیبان انجام نشد.','error');
        } finally { setExportingBackup(false); }
    };
    const restoreBackup = async (file?: File) => {
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) { useAppStore.getState().addToast('فایل پشتیبان بیش از حد بزرگ است.', 'error'); return; }
        setImportingBackup(true);
        try {
            const payload = JSON.parse(await file.text());
            if (!window.confirm('تنظیمات و متادیتای این نسخه با حساب فعلی ادغام شود؟ فایل‌های اصلی پاک نمی‌شوند.')) return;
            const {data} = await api.post<{folders_created:number;files_restored:number;playlists_restored:number}>('/accounts/import',payload);
            useAppStore.getState().addToast(`${data.files_restored.toLocaleString('fa-IR')} فایل و ${data.playlists_restored.toLocaleString('fa-IR')} پلی‌لیست بازیابی شد.`);
            window.setTimeout(()=>window.location.reload(),700);
        } catch (error:any) {
            useAppStore.getState().addToast(error?.response?.data?.detail || 'بازیابی نسخه پشتیبان انجام نشد.', 'error');
        } finally { setImportingBackup(false); }
    };
    const [desktopLayout,setDesktopLayout] = useState(() => window.matchMedia('(min-width: 768px)').matches);
    useEffect(() => {
        const media = window.matchMedia('(min-width: 768px)');
        const sync = () => setDesktopLayout(media.matches);
        media.addEventListener('change', sync);
        return () => media.removeEventListener('change', sync);
    }, []);
    const sectionLinks = settingsSectionLinks(view,Boolean(user?.is_admin||user?.can_use_monitors),Boolean(user?.is_admin),desktopLayout);
    const requestedSubsection = desktopLayout
        ? activeSubsection==='storage-delete' ? 'storage-overview'
            : activeSubsection && storageDestinationSections.includes(activeSubsection) ? 'files-storage'
            : activeSubsection
        : activeSubsection==='files-storage' ? 'files-root' : activeSubsection;
    const selectedSubsection = sectionLinks.some(item=>item.id===requestedSubsection) ? requestedSubsection : sectionLinks[0]?.id || null;
    const showInboxResult=ownCabinet && 'ورودی‌های ربات صف تأیید فایل‌های تلگرام'.includes(settingsQuery.trim());
    const settingsSearchResults=useMemo(()=>{
        const query=settingsQuery.trim().toLocaleLowerCase('fa');
        if(!query)return [];
        return settingsSearchIndex.filter(item=>(!item.admin||user?.is_admin)&&(desktopShortcuts||item.view!=='shortcuts')&&`${item.title} ${item.text}`.toLocaleLowerCase('fa').includes(query));
    },[settingsQuery,user?.is_admin,desktopShortcuts]);
    const visibleQuickSettings=quickSettings.filter(target=>settingsSearchIndex.some(item=>item.view===target&&(!item.admin||user?.is_admin))&&(target!=='shortcuts'||desktopShortcuts));
    const usersInActiveSubsection = adminUsers.filter(item => {
        if (selectedSubsection === 'admin-users-pending') return item.telegram_id < 0 && !item.is_active;
        if (selectedSubsection === 'admin-users-disabled') return !item.is_active && item.telegram_id >= 0;
        return item.is_active;
    });
    const adminSearchTerm = adminQuery.trim().toLocaleLowerCase('fa');
    const visibleAdminUsers = usersInActiveSubsection.filter(item =>
        !adminSearchTerm || [item.display_name, item.first_name, item.last_name, item.username, item.login_username, item.telegram_id]
            .some(value => value != null && String(value).toLocaleLowerCase('fa').includes(adminSearchTerm))
    );
    const { data: adminErrors = [] } = useAdminErrors(Boolean(user?.is_admin) && view === 'admin' && selectedSubsection === 'admin-health');
    const resolveAdminError = useResolveAdminError();
    const clearAdminErrors = useClearAdminErrors();
    const goBack = () => {
        if (view === 'tts' && sessionStorage.getItem('komod-settings-return-section') === 'files') {
            sessionStorage.removeItem('komod-settings-return-section');
            setActiveSection('files');
            return;
        }
        setView('home');
    };
    useEffect(() => {
        if (view === 'home') return;
        const backButton = (window as Window & {Telegram?:{WebApp?:{BackButton?:{show:()=>void;hide:()=>void;onClick:(handler:()=>void)=>void;offClick:(handler:()=>void)=>void}}}}).Telegram?.WebApp?.BackButton;
        if (!backButton) return;
        backButton.show();
        backButton.onClick(goBack);
        return () => { backButton.offClick(goBack); backButton.hide(); };
    }, [view]);
    useEffect(() => {
        if (view !== 'tts' || sessionStorage.getItem('komod-settings-return-section') !== 'files') return;
        const returnToFiles = () => {
            if (sessionStorage.getItem('komod-settings-return-section') !== 'files') return;
            sessionStorage.removeItem('komod-settings-return-section');
            setActiveSection('files');
        };
        window.addEventListener('popstate', returnToFiles);
        return () => window.removeEventListener('popstate', returnToFiles);
    }, [view, setActiveSection]);

    const closeSearch = () => {
        setSettingsQuery('');
        setSearchOpen(false);
        requestAnimationFrame(()=>searchButton.current?.focus());
    };
    const inboxTitle=inboxCount ? `ورودی‌های ربات، ${inboxCount.toLocaleString('fa-IR')} مورد در انتظار تأیید` : 'ورودی‌های ربات';
    const accountActions=<div className="flex shrink-0 items-center gap-1 sm:gap-2">
        {ownCabinet&&<button type="button" title={inboxTitle} aria-label="ورودی‌های ربات" aria-haspopup="dialog" aria-expanded={inboxOpen}
            data-contextual-tooltip className="btn-icon relative !h-11 !w-11 text-primary-200" onClick={()=>setInboxOpen(true)}>
            <Inbox size={20}/>
            {inboxCount>0&&<span dir="ltr" className="absolute left-0 top-0 min-w-4 rounded-full bg-primary-500 px-1 text-center text-[10px] font-bold leading-4 text-white">
                {inboxCount>99?'۹۹+':inboxCount.toLocaleString('fa-IR')}
            </span>}
        </button>}
        <button type="button" title="تغییر حساب و کمد" aria-label="تغییر حساب و کمد" data-contextual-tooltip
            className="btn-icon !h-11 !w-11 text-primary-200" aria-haspopup="dialog" aria-expanded={switchTab!==null} onClick={()=>{setWorkspaceSearch('');setSwitchTab('spaces')}}>
            <Users size={20}/>
        </button>
    </div>;
    const groups = [
        { title: "نمای کلی", short: "کلیات", text: "حساب و میان‌برها", icon: <Grid2X2/>, content: <>
            <section className="settings-surface overflow-hidden">
                <div className="grid min-w-0 divide-y bg-gradient-to-l from-primary-500/[.09] to-transparent divide-white/[.07] sm:grid-cols-2 sm:divide-x sm:divide-x-reverse sm:divide-y-0">
                    <ProfileSummaryCard user={user} title={displayName} edit={()=>setProfileOpen(true)}/>
                    <button className="min-w-0 text-right hover:bg-white/[.05]" onClick={()=>setView('storage')}><StorageSummary storage={storage}/></button>
                </div>
                {user?.is_admin && <div className="border-t border-white/[.07] px-3 py-1 [&>div]:mt-0">
                    <AdminVersionCard compact/>
                </div>}
            </section>
            {visibleQuickSettings.length>0&&<section aria-label="دسترسی سریع تنظیمات"
                className={quickIconOnly?'flex flex-wrap gap-2':'grid min-w-0 auto-rows-fr grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6'}>
                {visibleQuickSettings.map(target=>{
                    const item=settingsSearchIndex.find(entry=>entry.view===target)!;
                    const Icon=shortcutIcons[target]||Grid2X2;
                    return <button type="button" key={target} data-contextual-tooltip onClick={()=>setView(target)}
                        title={item.title} aria-label={item.title}
                        className={`flex min-w-0 flex-col items-center justify-center gap-1 rounded-xl border border-primary-400/15 bg-primary-500/[.06] text-center text-xs font-medium text-primary-100 hover:bg-primary-500/[.12] ${quickIconOnly?'h-11 w-11':'min-h-16 px-1 py-2'}`}>
                        <Icon aria-hidden="true" size={19} className="shrink-0"/>
                        {!quickIconOnly&&<span className="max-w-full leading-4 [overflow-wrap:anywhere]">{item.title}</span>}
                    </button>;
                })}
            </section>}
        </> },
        { title: "حساب و امنیت", short: "حساب", text: "ورود، دستگاه‌ها و دسترسی دیگران", icon: <Shield/>, content: <>
                <SettingsButton layout={homeLayout} icon={<Users/>} title="حساب‌ها و کمدها" text="جابه‌جایی، پروفایل و پشتیبان" onClick={() => setView('accounts')} />
                <SettingsButton layout={homeLayout} icon={<KeyRound/>} title="ورود و امنیت" text="رمز عبور، بازیابی و گاوصندوق" onClick={() => setView('security')} />
                <SettingsButton layout={homeLayout} icon={<MonitorSmartphone/>} title="مدیریت نشست‌ها" text="دستگاه‌های واردشده و رویدادهای امنیتی" onClick={() => setView('sessions')} />
                <SettingsButton layout={homeLayout} icon={<Shield/>} title="دسترسی و اشتراک‌گذاری" text="کمدهای مشترک و سطح دسترسی افراد" onClick={() => setView('access')} />
            </> },
        { title: "فایل‌ها و فضا", short: "فایل‌ها", text: "محل نگهداری، نمایش و انتقال فایل‌ها", icon: <FolderPlus/>, content: <>
                <SettingsButton layout={homeLayout} icon={<Database/>} title="فضای ذخیره‌سازی" text="فضای شخصی، آمار مصرف و حذف فایل" onClick={() => setView('storage')} />
                <SettingsButton layout={homeLayout} icon={<FolderPlus/>} title="فایل‌ها و مقصدها" text="نمایش کارت‌ها، مقصد فایل‌های تازه و لینک‌ها" onClick={() => setView('files')} />
                <SettingsButton layout={homeLayout} icon={<Tags/>} title="مدیریت تگ‌ها" text="ساخت، دسته‌بندی، رنگ و شیوه نمایش" onClick={() => setView('tags')} />
                <SettingsButton layout={homeLayout} icon={<ListRestart/>} title="مرکز انتقال‌ها" text="دانلود، آپلود، لینک‌ها و ذخیره آفلاین" onClick={() => setView('transfers')} />
            </> },
        { title: "دریافت و خودکارسازی", short: "دریافت", text: "ورودی لینک‌ها و کارهای زمان‌بندی‌شده", icon: <Globe2/>, content: <>
                <SettingsButton layout={homeLayout} icon={<Globe2/>} title="لینک‌ها و پایش" text="توضیحات لینک و بررسی خودکار منابع" onClick={() => setView('links')} />
            </> },
        { title: "ظاهر و مطالعه", short: "ظاهر", text: "شخصی‌سازی شکل برنامه و متن‌ها", icon: <Palette/>, content: <>
                <SettingsButton layout={homeLayout} icon={<Palette/>} title="ظاهر برنامه" text="طراحی تخت، ظاهر کلاسیک و چیدمان فایل‌ها" onClick={() => setView('appearance')} />
                <SettingsButton layout={homeLayout} icon={<FileText/>} title="مطالعه و Markdown" text="فونت، اندازه، ابزار مطالعه و تم متن" onClick={() => setView('markdown')} />
                {desktopShortcuts&&<SettingsButton layout={homeLayout} icon={<Keyboard/>} title="میان‌برهای صفحه‌کلید" text="تعریف و تغییر کلیدهای کمد و ویرایش متن" onClick={() => setView('shortcuts')} />}
            </> },
        { title: "ابزارها", short: "ابزارها", text: "کارهای هوشمند و قابلیت‌های دستگاه", icon: <AudioLines/>, content: <>
                {roomsEnabled&&<SettingsButton layout={homeLayout} icon={<UsersRound/>} title="هم‌پخش" text="فیلم و موسیقی را هم‌زمان ببینید، بشنوید و گفت‌وگو کنید" onClick={openWatchTogether} />}
                <SettingsButton layout={homeLayout} icon={<AudioLines/>} title="متن و صدا" text="ساخت صدا و استخراج متن از صوت یا ویدیو" onClick={() => setView('tts')} />
                <SettingsButton layout={homeLayout} icon={<Sparkles/>} title="استودیوی رسانه" text="فشرده‌سازی، تبدیل، برش و ادغام فایل‌های رسانه‌ای" onClick={openMediaStudio} />
                <SettingsButton layout={homeLayout} icon={<Download/>} title="نصب کمد" text="افزودن برنامه به صفحه اصلی این دستگاه" onClick={() => window.dispatchEvent(new Event('komod-install-request'))} />
            </> },
        ...(user?.is_admin ? [{ title: "مدیریت", short: "مدیریت", text: "تنظیمات فنی، کاربران، گروه‌ها و ربات", icon: <UserRoundCog/>, content: <>
                <SettingsButton layout={homeLayout} icon={<UserRoundCog/>} title="کاربران" text="افزودن کاربر به ربات، دسترسی API و محدودیت‌ها" onClick={() => setView('admin-users')} />
                <SettingsButton layout={homeLayout} icon={<Users/>} title="گروه‌ها" text="تأیید گروه‌ها، محدودیت‌ها و میزان مصرف" onClick={() => setView('admin-groups')} />
                <SettingsButton layout={homeLayout} icon={<MessageSquareText/>} title="پیام‌های ربات" text="ویرایش پاسخ دستورها، لینک‌ها و پردازش‌ها" onClick={() => setView('admin-messages')} />
                <SettingsButton layout={homeLayout} icon={<FileText/>} title="متن خروجی فایل‌ها" text="متن عمومی زیر خروجی‌های یوتیوب، اینستاگرام، پینترست و تلگرام" onClick={() => setView('admin-captions')} />
                <SettingsButton layout={homeLayout} icon={<BrainCircuit/>} title="مدل‌های هوش مصنوعی" text="مدل‌های مجاز و ضریب مصرف سهمیه" onClick={() => setView('admin-ai-models')} />
                <SettingsButton layout={homeLayout} icon={<Instagram/>} title="دریافت از اینستاگرام" text="تأیید فرستنده‌ها و اتصال دایرکت به تلگرام" onClick={() => setView('admin-instagram')} />
                <SettingsButton layout={homeLayout} icon={<Gauge/>} title="گزارش و سلامت" text="آمار کلی، وضعیت سرویس‌ها و خطاها" onClick={() => setView('admin')} />
            </> }] : []),
    ];
    const selectedGroup = groups[category] ?? groups[0];

    const [workspaceSearch, setWorkspaceSearch] = useState('');
    const workspaceList = <>
        {!workspaces.length && <div role="status" className="mt-3 text-sm text-dark-300">
            {spacesError ? <button className="btn-secondary" onClick={()=>void reloadSpaces()}>دریافت کمدها ناموفق بود، تلاش دوباره</button>
                : spacesLoading ? 'در حال دریافت کمدها…' : 'کمدی در دسترس نیست.'}
        </div>}
        {workspaces.length>6 && <input type="search" className="input mt-4 w-full" aria-label="جست‌وجوی کمد"
            placeholder="جست‌وجوی کمد" value={workspaceSearch} onChange={event=>setWorkspaceSearch(event.target.value)}/>}
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
            {workspaces.map(space=>{
                const selected = activeWorkspace ? activeWorkspace===space.user_id : space.permission==='owner';
                const name = space.permission==='owner'?'کمد من':space.name;
                if(workspaces.length>6 && !name.toLocaleLowerCase().includes(workspaceSearch.trim().toLocaleLowerCase())) return null;
                return <button type="button" key={space.user_id} aria-current={selected || undefined}
                    onClick={()=>{if(!selected) switchWorkspace(space)}}
                    className={`flex items-center gap-3 rounded-xl border p-3 text-right ${selected?'border-primary-400/35 bg-primary-500/10':'border-white/[.07] bg-dark-800/50'}`}>
                    <Warehouse className="h-5 w-5 shrink-0 text-primary-300"/>
                    <span className="min-w-0 flex-1"><strong dir="auto" className="block truncate text-right text-sm">{name}</strong>
                        <small className="text-dark-400">{permissionLabel(space.permission)}</small></span>
                    {selected && <Check aria-hidden="true" className="h-4 w-4 text-primary-300"/>}
                </button>;
            })}
        </div>
    </>;
    const workspacePicker = <Card id={view==='accounts'?'accounts-spaces':'access-workspaces'}
        icon={<ArrowRightLeft/>} title="کمدهای در دسترس" subtitle="کمد خودت و فضاهایی که دیگران با تو به اشتراک گذاشته‌اند.">
        {workspaceList}
    </Card>;
    const guideId = view === 'home' ? 'category-' + category : 'settings-' + (selectedSubsection ?? view);
    useEffect(() => { setRequestedGuide(current => current?.id === guideId ? current : null); }, [guideId]);
    const replaySettings = (id: string, target: SettingsView, tab: string | null = null, group = category) => {
        setGuideOpen(false);
        setSearchOpen(false);
        setSettingsQuery('');
        setCategory(group);
        setActiveSubsection(tab);
        setView(target);
        setRequestedGuide(current => ({id, run:(current?.run ?? 0) + 1}));
    };
    const guideButton = view !== 'tts' && view !== 'studio' && <button type="button" title="راهنمای تعاملی" aria-label="راهنمای تعاملی" aria-haspopup="dialog"
        className="btn-icon h-11 w-11 shrink-0" onClick={() => {setRequestedGuide(null);setGuideOpen(true)}}><HelpCircle size={20}/></button>;
    return <SettingsSectionContext.Provider value={selectedSubsection}>
        {!guideOpen && requestedGuide && (requestedGuide.id === guideId || requestedGuide.id === 'intro') &&
            <SectionGuide key={requestedGuide.run} section={requestedGuide.id} blocked={Boolean(settingsQuery.trim())}/>}
        {guideOpen && <GuidePicker close={()=>setGuideOpen(false)}
            openHelp={()=>{setGuideOpen(false);setView('help')}}
            current={{title:'راهنمای همین صفحه',run:()=>replaySettings(guideId,view,selectedSubsection)}}
            groups={[
                {title:'کار با کمد و فایل‌ها',topics:[
                    {title:'ظاهر و مسیرهای اصلی',run:()=>replaySettings('intro',view,selectedSubsection)},
                    ...(!onReplay ? [] : ([
                        ['start','افزودن و پیدا کردن فایل'],['files','مرتب‌سازی و مدیریت فایل‌ها'],['menus','منوی سه‌نقطهٔ فایل، کشو و جعبه'],
                        ['playlists','ساخت و پخش پلی‌لیست'],['downloads','دانلود و استفادهٔ آفلاین'],['activity','فعالیت'],['rooms','هم‌پخش'],
                    ] as const).filter(([id])=>(roomsEnabled||id!=='rooms')&&(ownCabinet||id!=='playlists')).map(([id,title])=>({
                        title,run:()=>{
                            const target = id==='menus'||id==='start' ? 'files' : id;
                            onReplay(id);
                            window.history.pushState({},'',target==='files'?'/':'/'+target);
                            setActiveSection(target);
                        },
                    }))),
                ]},
                {title:'تنظیمات و ابزارها',topics:[
                    ...groups.map(({title},i)=>({title,run:()=>replaySettings('category-'+i,'home',null,i)})),
                    ...settingsSearchIndex.filter(item=>(!item.admin||user?.is_admin)&&(item.view!=='shortcuts'||desktopShortcuts))
                        .flatMap(item=>{
                            const tabs=settingsSectionLinks(item.view,Boolean(user?.is_admin||user?.can_use_monitors),Boolean(user?.is_admin),desktopLayout);
                            return tabs.length ? tabs.map(tab=>({
                                title:item.title+' / '+tab.label,
                                keywords:item.title, run:()=>replaySettings('settings-'+tab.id,item.view,tab.id),
                            })) : [{title:item.title,keywords:item.text,run:()=>replaySettings('settings-'+item.view,item.view)}];
                        }),
                ]},
            ]}/>}
        {switchTab && <ModalShell title="تغییر حساب و کمد" icon={<ArrowRightLeft/>} onClose={()=>setSwitchTab(null)}
            footer={<button className="btn-secondary min-h-11 w-full" onClick={()=>{
                setActiveSubsection(switchTab==='spaces'?'accounts-spaces':'accounts-overview');
                setSwitchTab(null);
                setView('accounts');
            }}>مدیریت حساب‌ها و کمدها</button>}>
            <div className="settings-segments mb-3 flex gap-1 rounded-xl bg-dark-950/50 p-1" role="group" aria-label="نوع جابه‌جایی">
                {(['spaces','accounts'] as const).map(tab=><button type="button" key={tab} aria-pressed={switchTab===tab}
                    onClick={()=>setSwitchTab(tab)} className={`min-h-11 flex-1 rounded-lg text-sm ${switchTab===tab?'app-control-selected':'text-dark-300'}`}>
                    {tab==='spaces'?'کمدها':'حساب‌ها'}
                </button>)}
            </div>
            {switchTab==='spaces' ? workspaceList : <div className="grid gap-2">
                {accounts.map(account=>{
                    const current = account.telegramId===(user?.telegram_id ?? Number(localStorage.getItem('komod-current-account')));
                    const name = account.user.display_name||[account.user.first_name,account.user.last_name].filter(Boolean).join(' ')||account.user.username||String(account.telegramId);
                    return <button key={account.telegramId} disabled={current} aria-current={current||undefined}
                        className="flex min-h-14 items-center gap-3 rounded-xl bg-dark-800/50 p-3 text-right hover:bg-white/[.06]"
                        onClick={()=>{if(account.accessToken)activateAccount(account);else window.location.assign('/login?add=1')}}>
                        <Users size={18}/><span className="min-w-0 flex-1"><strong dir="auto" className="block truncate text-right text-sm">{name}</strong>
                        <small className="text-dark-400">{current?'حساب فعال':!account.accessToken?'ورود دوباره':<bdi dir="ltr">{account.user.username?'@'+account.user.username:account.telegramId}</bdi>}</small></span>
                        {current&&<Check size={18}/>}
                    </button>;
                })}
                <a className="btn-secondary flex min-h-11 items-center justify-center gap-2" href="/login?add=1"><Plus size={16}/>افزودن حساب</a>
            </div>}
        </ModalShell>}
        {ownCabinet&&inboxOpen&&<BotInbox close={()=>setInboxOpen(false)}/>}
        {profileOpen&&<ProfileEditor name={displayName} close={()=>setProfileOpen(false)}/>}
        <HeaderBreadcrumb target={headerTarget} root={view === 'tts' ? 'متن و صدا' : 'تنظیمات'} current={view === 'home' || view === 'tts' ? undefined : viewTitle(view)} onRootClick={goBack} />
        {guideTarget && createPortal(<>{guideButton}{view==='home' && accountActions}</>, guideTarget)}
        {view==='home'&&!guideTarget&&headerTarget&&createPortal(accountActions,headerTarget)}
        <div data-settings-view={view} data-guide-title={viewTitle(view)} data-guide-hint={settingsSearchIndex.find(item=>item.view===view)?.text} className={`app-section settings-page mx-auto min-w-0 w-full max-w-5xl pb-28 md:pb-8 ${view==='security'?'max-md:[&_input]:text-base':''}`}>
        <header className="settings-header mb-4 flex min-w-0 items-start gap-3">
            {view !== 'home' && <button className={`btn-icon mt-1 shrink-0 text-primary-300 ${view === 'tts' && sessionStorage.getItem('komod-settings-return-section') !== 'files' ? 'lg:hidden' : ''}`} onClick={goBack} aria-label={view==='tts'&&sessionStorage.getItem('komod-settings-return-section')==='files'?'برگشت به کمد من':'برگشت به تنظیمات'}><ArrowRight className="h-5 w-5"/></button>}
            {view!=='home'&&<div className={`min-w-0 flex-1 ${view === 'tts' ? 'lg:hidden' : ''}`}><h1 className="text-2xl font-bold sm:text-3xl">{viewTitle(view)}</h1>{viewSubtitle(view)&&<p className="mt-2 text-sm text-dark-400">{viewSubtitle(view)}</p>}</div>}
            {view === 'home' && <div className="flex min-h-14 w-full min-w-0 flex-nowrap items-center gap-1 rounded-2xl border border-white/[.08] bg-dark-900/70 p-1.5">
                {searchOpen ? <div className="relative min-w-0 w-full">
                    <Search aria-hidden="true" className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-dark-400"/>
                    <input type="search" autoFocus autoComplete="off" value={settingsQuery}
                        onChange={event=>setSettingsQuery(event.target.value)}
                        onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeSearch()}}}
                        className="input settings-search h-11 w-full !pr-9 !pl-11 text-right text-base [&::-webkit-search-cancel-button]:appearance-none md:text-sm"
                        placeholder="جست‌وجو در تنظیمات" aria-label="جست‌وجو در تنظیمات"/>
                    <button type="button" aria-label="بستن جست‌وجو" className="btn-icon absolute inset-y-0 left-0 w-11" onClick={closeSearch}><X className="h-4 w-4"/></button>
                </div> : <>
                    <button type="button" ref={searchButton} onClick={()=>setSearchOpen(true)} aria-label="جست‌وجو در تنظیمات" title="جست‌وجو در تنظیمات" className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl bg-dark-950/50 px-3 text-sm text-dark-300 hover:bg-dark-800"><Search className="h-5 w-5 shrink-0"/><span className="truncate">جست‌وجو<span className="hidden sm:inline"> در تنظیمات</span></span></button>
                    {!guideTarget&&!headerTarget&&accountActions}
                    {category!==0&&<SettingsLayoutPicker value={homeLayout} onChange={next=>{setHomeLayout(next);localStorage.setItem('komod-settings-home-layout',next)}}/>}
                </>}
            </div>}
            {!guideTarget && guideButton}
        </header>

        {sectionLinks.length>1&&<SectionJumpNav items={sectionLinks} active={selectedSubsection} onChange={id=>{
            if (view==='admin-users') setAdminQuery('');
            setActiveSubsection(id);
        }} neutral={view==='access'}/>}

        {view === 'home' && <div className="space-y-5">
            {settingsQuery.trim() && <section aria-label="نتایج جست‌وجو" className="settings-surface grid min-w-0 grid-cols-1 gap-1 p-2 sm:grid-cols-2">
                {showInboxResult&&<SettingsButton layout="list" icon={<Inbox/>} title="ورودی‌های ربات" text="بررسی فایل‌های تلگرام و تغییر مقصد ذخیره" onClick={()=>setInboxOpen(true)}/>}
                {settingsSearchResults.length || showInboxResult ? settingsSearchResults.map(item =>
                    <button type="button" key={item.view}
                        onClick={()=>{setSearchOpen(false);setSettingsQuery('');setActiveSubsection(null);setView(item.view)}}
                        className="flex min-h-14 w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 text-right transition hover:bg-primary-500/10 focus-visible:bg-primary-500/10">
                        <Search className="h-4 w-4 shrink-0 text-primary-300"/>
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                            <strong className="block text-sm leading-6">{item.title}</strong>
                            <small className="block text-xs leading-5 text-dark-400">{item.text}</small>
                        </span>
                        <ChevronLeft className="h-4 w-4 shrink-0 text-dark-500"/>
                    </button>
                ) : <p role="status" className="col-span-full py-5 text-center text-sm text-dark-400">بخشی با این عبارت پیدا نشد.</p>}
            </section>}
            {!settingsQuery.trim() && <>
            <div className="grid min-w-0 items-start gap-4 md:grid-cols-[12rem_minmax(0,1fr)]">
                <nav aria-label="دسته‌های تنظیمات" className="settings-categories settings-tabs sticky top-0 z-10 flex min-w-0 gap-1 overflow-x-auto rounded-2xl bg-dark-900 p-1.5 md:top-3 md:flex-col">
                    {groups.map(({title,short,icon},index)=><button type="button" key={title} aria-label={title} title={title}
                        aria-current={index===category?'page':undefined}
                        ref={category===index?revealSettingsTab:undefined}
                        onClick={event=>{
                            setCategory(index);
                            const container = event.currentTarget.closest('[data-main-scroll]');
                            const section = event.currentTarget.closest('nav')?.parentElement;
                            if(container&&section) {
                                const delta=section.getBoundingClientRect().top-container.getBoundingClientRect().top;
                                if(delta<0)container.scrollTop+=delta;
                            }
                        }}
                        className={`flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-3 text-sm font-medium transition-colors [&>svg]:h-[18px] [&>svg]:w-[18px] ${index===category?'app-control-selected':'text-dark-300 hover:bg-white/[.05]'}`}>
                        {icon}<span className="hidden md:inline">{title}</span><span className="md:hidden">{short}</span>
                    </button>)}
                </nav>
                <section className="min-w-0">
                    {category===0?<h2 className="mb-2 px-1 text-sm font-bold text-dark-100">{selectedGroup.title}</h2>:<h2 className="mb-4 px-1 text-sm text-dark-300">
                        <strong className="mb-1 block text-base text-dark-100 md:hidden">{selectedGroup.title}</strong>
                        {selectedGroup.text}
                    </h2>}
                    <div data-guide-category={category} className={category===0?'space-y-3':homeLayout==='list'?'grid gap-2':homeLayout==='compact'?'grid auto-rows-fr grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4':'grid auto-rows-fr gap-3 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2'}>
                        {selectedGroup.content}
                    </div>
                </section>
            </div>
            </>}
        </div>}

        {view === 'accounts' && <div className="space-y-4">
            <Card id="accounts-profile" icon={<Smartphone/>} title="حساب فعال"><div className="mt-4 flex flex-wrap items-center gap-3"><button type="button" onClick={()=>setProfileOpen(true)} className="group relative shrink-0 rounded-2xl disabled:opacity-60" aria-label="انتخاب عکس پروفایل"><ProfileAvatar user={user} className="h-16 w-16"/><span className="absolute -bottom-1 -left-1 flex h-7 w-7 items-center justify-center rounded-xl border border-white/10 bg-primary-500 text-white shadow-lg transition group-hover:scale-105"><Camera className="h-3.5 w-3.5"/></span></button><div className="min-w-0 flex-1"><p dir="auto" className="truncate text-lg font-bold text-right">{displayName}</p><p className="mt-1 truncate text-right text-sm text-dark-400">{user?.username ? <bdi dir="ltr" className="inline-block max-w-full truncate align-bottom">@{user.username}</bdi> : 'بدون نام کاربری'}</p><p className="mt-1 text-xs text-dark-500">آیدی تلگرام: <bdi dir="ltr" className="inline-block">{user?.telegram_id || '…'}</bdi></p></div><div className="flex w-full gap-2 sm:w-auto sm:flex-col">{user?.has_profile_photo&&<button type="button" disabled={deleteProfilePhoto.isPending} onClick={()=>void removeProfilePhoto()} className="min-h-10 flex-1 rounded-xl border border-red-400/15 px-3 text-xs text-red-300 transition hover:bg-red-500/10 disabled:opacity-50 sm:flex-none">{deleteProfilePhoto.isPending?'در حال حذف…':'حذف عکس'}</button>}</div></div></Card>
            <Card id="accounts-overview-device" icon={<Users/>} title="حساب‌های این دستگاه"><div className="mt-4 grid gap-2 sm:grid-cols-2">{accounts.map(account => {const telegramName=account.user.display_name||[account.user.first_name,account.user.last_name].filter(Boolean).join(' ')||account.user.username||String(account.telegramId);return <div key={account.telegramId} className={`flex items-center gap-3 rounded-xl border p-3 ${account.telegramId === user?.telegram_id ? 'border-primary-400/30 bg-primary-500/10' : 'border-white/[.07] bg-dark-800/50'}`}><div className="flex h-10 w-10 items-center justify-center rounded-full bg-white/[.06] font-bold">{avatarInitial(telegramName)}</div><div className="min-w-0 flex-1"><strong dir="auto" className="block truncate text-right text-sm">{telegramName}</strong><small className="block truncate text-right text-dark-500">{account.telegramId === user?.telegram_id ? 'حساب فعال' : <bdi dir="ltr" className="inline-block max-w-full truncate align-bottom">{account.user.username ? `@${account.user.username}` : account.telegramId}</bdi>}</small></div>{account.telegramId !== user?.telegram_id && <><button className="rounded-xl bg-primary-500/15 px-3 py-2 text-xs font-semibold text-primary-100 transition hover:bg-primary-500/25" onClick={() => {if(account.accessToken)activateAccount(account);else window.location.assign('/login?add=1')}}>{account.accessToken?'ورود':'ورود دوباره'}</button><button className="btn-icon text-red-300" title="حذف از این دستگاه" onClick={() => { forgetAccount(account.telegramId); window.location.reload(); }}><Trash2 className="h-4 w-4"/></button></>}</div>})}</div><a href="/login?add=1" className="mt-3 flex min-h-11 items-center justify-center gap-2 rounded-xl border border-primary-400/20 bg-primary-500/[.09] text-sm font-semibold text-primary-100 transition hover:bg-primary-500/15"><Plus className="h-4 w-4"/> افزودن حساب دیگر</a></Card>
            {workspacePicker}

            <Card id="accounts-backup" icon={<Database/>} title="پشتیبان حساب" subtitle="تنظیمات، کشوها، پلی‌لیست‌ها، تگ‌ها و اطلاعات فایل‌ها">
                <div className="mt-4 grid grid-cols-1 gap-5 border-y border-white/[.08] py-4 sm:grid-cols-2">
                    <div className="grid content-between gap-3">
                        <p className="text-sm leading-6 text-dark-300">نسخهٔ فعلی را در یک فایل <bdi>JSON</bdi> ذخیره کن. رمزها و کلیدهای خصوصی در این فایل نیستند.</p>
                        <button className="btn-primary flex items-center justify-center gap-2" disabled={exportingBackup||importingBackup} onClick={exportBackup}>
                            <Download size={18}/>{exportingBackup?'در حال آماده‌سازی…':'گرفتن نسخه پشتیبان'}
                        </button>
                    </div>
                    <div className="grid content-between gap-3">
                        <p className="text-sm leading-6 text-dark-300">برای ادغام با حساب فعلی، فایل <bdi>JSON</bdi> تا ۵ مگابایت انتخاب کن. فایل‌های اصلی پاک نمی‌شوند.</p>
                        <button className="btn-secondary flex items-center justify-center gap-2" disabled={importingBackup||exportingBackup} onClick={()=>backupInput.current?.click()}>
                            <RefreshCw size={18} className={importingBackup?'animate-spin':''}/>{importingBackup?'در حال بازیابی…':'بازیابی نسخه'}
                        </button>
                        <input ref={backupInput} type="file" accept="application/json,.json" hidden onChange={event=>{void restoreBackup(event.target.files?.[0]);event.currentTarget.value='';}}/>
                    </div>
                </div>
            </Card>
        </div>}

        {view === 'tags' && <SettingsLazy><TagSettingsPanel key={selectedSubsection} activeSection={selectedSubsection}/></SettingsLazy>}
        {view === 'transfers' && <SettingsLazy><TransferCenter/></SettingsLazy>}
        {view === 'studio' && <SettingsLazy><MediaStudioPage/></SettingsLazy>}

        {view === 'security' && <div className="space-y-4"><Card id="security-login" icon={<KeyRound/>} title={credentials?.enabled?'تغییر اطلاعات ورود':'فعال‌کردن ورود مستقل'}><div className="mt-4 space-y-3"><label className="block text-xs text-dark-400">نام کاربری<input dir="rtl" autoComplete="username" value={credentialUsername} onChange={event=>setCredentialUsername(event.target.value.toLowerCase())} className="input mt-1.5 w-full text-right" placeholder="komod_user"/></label>{credentials?.enabled&&<label className="block text-xs text-dark-400">رمز فعلی<PasswordInput dir="rtl" autoComplete="current-password" value={currentPassword} onChange={event=>setCurrentPassword(event.target.value)} className="input mt-1.5 w-full text-right" placeholder="برای تأیید تغییرات"/></label>}<div className="grid gap-3 sm:grid-cols-2"><label className="block text-xs text-dark-400">رمز جدید<PasswordInput dir="rtl" autoComplete="new-password" value={newPassword} onChange={event=>setNewPassword(event.target.value)} className="input mt-1.5 w-full text-right" placeholder="حداقل ۸ نویسه"/></label><label className="block text-xs text-dark-400">تکرار رمز جدید<PasswordInput dir="rtl" autoComplete="new-password" value={repeatPassword} onChange={event=>setRepeatPassword(event.target.value)} className="input mt-1.5 w-full text-right" placeholder="تکرار رمز"/></label></div><button disabled={updateCredentials.isPending||credentialUsername.trim().length<4||(!credentials?.enabled&&newPassword.length<8)||(credentials?.enabled&&!currentPassword)} onClick={()=>void saveCredentials()} className="btn-primary min-h-11 w-full disabled:opacity-50">{updateCredentials.isPending?'در حال ذخیره…':'ذخیره اطلاعات ورود'}</button>{credentialMessage&&<p className={`rounded-xl px-3 py-2 text-sm ${credentialMessage.kind==='ok'?'bg-emerald-500/10 text-emerald-300':'bg-red-500/10 text-red-300'}`}>{credentialMessage.text}</p>}</div></Card><Card id="security-vault" icon={<LockKeyhole/>} title="گاوصندوق فایل‌ها" subtitle="فایل‌ها و کشوهای مخفی بدون رمز در فهرست و API نمایش داده نمی‌شوند.">
    {vaultStatus&&<div className="mt-4 space-y-3">
        <form className="space-y-3" key={String(changingVaultPassword)} onSubmit={async event=>{
            event.preventDefault();
            const unlock=vaultStatus.configured&&!changingVaultPassword;
            try {
                if(unlock) await unlockVault.mutateAsync(vaultPassword);
                else await setVaultPassword.mutateAsync(vaultPassword);
                setVaultMessage({kind:'ok',text:unlock?'گاوصندوق برای این نشست باز شد.':vaultStatus.configured?'رمز گاوصندوق عوض شد.':'گاوصندوق فعال شد.'});
                setVaultPasswordValue('');
                setChangingVaultPassword(false);
                window.dispatchEvent(new Event('komod-vault-changed'));
            } catch(error:any) {
                setVaultMessage({kind:'error',text:error?.response?.data?.detail||(unlock?'رمز درست نیست.':'ذخیره رمز انجام نشد.')});
            }
        }}>
            <label className="block text-xs text-dark-300">{changingVaultPassword?'رمز جدید گاوصندوق':'رمز گاوصندوق'}
                <PasswordInput autoComplete={vaultStatus.configured&&!changingVaultPassword?'current-password':'new-password'} value={vaultPassword} onChange={event=>setVaultPasswordValue(event.target.value)} className="input mt-1.5 w-full text-right" placeholder={vaultStatus.configured&&!changingVaultPassword?'رمز گاوصندوق':'حداقل ۶ نویسه'}/>
            </label>
            <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={vaultPassword.length<6||unlockVault.isPending||setVaultPassword.isPending} className={`${changingVaultPassword?'btn-secondary':'btn-primary'} min-h-11 px-5 disabled:opacity-40`}>{changingVaultPassword?'ذخیره رمز':vaultStatus.configured?'باز کردن':'ساخت گاوصندوق'}</button>
                {vaultStatus.configured&&<button type="button" disabled={unlockVault.isPending||setVaultPassword.isPending} className="btn-secondary min-h-11 px-4 text-sm" onClick={()=>{setChangingVaultPassword(value=>!value);setVaultPasswordValue('');setVaultMessage(null)}}>{changingVaultPassword?'انصراف':'تغییر رمز'}</button>}
            </div>
        </form>
        {vaultMessage&&<p role="status" className={`rounded-xl px-3 py-2 text-sm ${vaultMessage.kind==='ok'?'bg-emerald-500/10 text-emerald-300':'bg-red-500/10 text-red-300'}`}>{vaultMessage.text}</p>}
    </div>}
</Card><Card id="security-vault" icon={<Shield/>} title="محافظت از حساب"><ul className="mt-3 list-disc space-y-2 pr-5 text-sm leading-7 text-dark-400"><li>پس از پنج تلاش ناموفق، ورود ۱۵ دقیقه قفل می‌شود.</li><li>ورودهای هر دستگاه در بخش نشست‌ها قابل مشاهده و لغو هستند.</li><li>اگر رمز را فراموش کردی، ورود با تلگرام همچنان مسیر بازیابی امن است.</li></ul></Card></div>}

        {view === 'security' && selectedSubsection === 'security-api' && user &&
            <Card id="security-api" icon={<KeyRound/>} title="کلید API شخصی">
                <RemoteApiSettings key={user.telegram_id} telegramId={user.telegram_id}/>
            </Card>}
        {view==='security'&&selectedSubsection==='security-login'&&<div className="space-y-4">
            {credentials?.recovery_available&&credentials.enabled&&<Card icon={<KeyRound/>} title="بازیابی رمز" subtitle="هویتت همین الان با تلگرام تأیید شده است."><div className="mt-4 space-y-3"><p className="rounded-xl bg-emerald-500/10 px-3 py-2 text-xs leading-6 text-emerald-200">تا ۱۰ دقیقه می‌توانی بدون رمز قبلی، رمز تازه را ذخیره کنی.</p><button disabled={newPassword.length<8||newPassword!==repeatPassword||credentialUsername.trim().length<4||updateCredentials.isPending} onClick={()=>void saveCredentials()} className="btn-primary min-h-11 w-full disabled:opacity-40">ثبت رمز جدید</button></div></Card>}
        </div>}
        {view==='security'&&selectedSubsection==='security-2fa'&&<Card id="security-2fa" icon={<LockKeyhole/>} title="تأیید دومرحله‌ای" subtitle="برای ورود با رمز، کد برنامهٔ Authenticator هم لازم می‌شود."><div className="mt-4 space-y-3">{credentials?.two_factor_enabled&&<div className="flex items-start gap-3 rounded-2xl border border-emerald-400/20 bg-emerald-500/[.08] p-3.5"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300"><CheckCircle2 className="h-5 w-5"/></span><div><strong className="block text-sm text-emerald-100">تأیید دومرحله‌ای روشن است</strong><p className="mt-1 text-xs leading-5 text-emerald-200/75">ورود با رمز، به کد یک‌بارمصرف برنامهٔ تأیید هم نیاز دارد.</p></div></div>}{credentials?.enabled&&<label className="block text-xs text-dark-400">رمز فعلی<PasswordInput dir="rtl" autoComplete="current-password" value={currentPassword} onChange={event=>setCurrentPassword(event.target.value)} className="input mt-1.5 w-full text-right" placeholder="برای تأیید تغییرات"/></label>}{!credentials?.two_factor_enabled&&!twoFactorSetup&&<button disabled={setupTwoFactor.isPending||!credentials?.enabled} onClick={()=>void beginTwoFactor()} className="btn-primary min-h-11 w-full disabled:opacity-40">{setupTwoFactor.isPending?'در حال آماده‌سازی…':'راه‌اندازی تأیید دومرحله‌ای'}</button>}{!credentials?.enabled&&<p className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs leading-6 text-amber-200">ابتدا از بخش «ورود و امنیت» نام کاربری و رمز بساز.</p>}{twoFactorSetup&&<div className="space-y-3"><p className="text-xs leading-6 text-dark-300">این کلید را در Google Authenticator یا برنامه مشابه وارد کن:</p><button type="button" dir="ltr" onClick={()=>void navigator.clipboard.writeText(twoFactorSetup.secret)} className="w-full break-all rounded-xl border border-white/[.08] bg-dark-950/50 px-3 py-3 font-mono text-xs tracking-wider text-primary-200">{twoFactorSetup.secret}</button><a href={twoFactorSetup.provisioning_uri} className="btn-secondary flex min-h-10 items-center justify-center text-xs">بازکردن در برنامهٔ تأیید</a><label className="block text-xs text-dark-300">کد تأیید<input dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={twoFactorCode} onChange={event=>setTwoFactorCode(normalizeTwoFactorCode(event.target.value))} className="input mt-1.5 w-full text-center font-mono tracking-[.35em] placeholder:font-sans placeholder:tracking-normal" placeholder="کد ۶ رقمی"/></label><button disabled={twoFactorCode.length!==6||enableTwoFactor.isPending} onClick={()=>void confirmTwoFactor()} className="btn-primary min-h-11 w-full disabled:opacity-40">فعال‌سازی</button></div>}{credentials?.two_factor_enabled&&<div className="space-y-3">{!credentials.recovery_available&&<label className="block text-xs text-dark-300">کد فعلی<input dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={twoFactorCode} onChange={event=>setTwoFactorCode(normalizeTwoFactorCode(event.target.value))} className="input mt-1.5 w-full text-center font-mono tracking-[.35em] placeholder:font-sans placeholder:tracking-normal" placeholder="کد فعلی برای غیرفعال‌سازی"/></label>}<button disabled={(!credentials.recovery_available&&twoFactorCode.length!==6)||disableTwoFactor.isPending} onClick={()=>void turnOffTwoFactor()} className="btn-secondary min-h-11 w-full border-red-400/25 bg-red-500/10 text-red-300 hover:bg-red-500/20 disabled:opacity-40">غیرفعال‌کردن</button></div>}{twoFactorMessage&&<p className={`rounded-xl px-3 py-2 text-sm ${twoFactorMessage.kind==='ok'?'bg-emerald-500/10 text-emerald-300':'bg-red-500/10 text-red-300'}`}>{twoFactorMessage.text}</p>}</div></Card>}
        {view === 'sessions' && selectedSubsection !== 'sessions-shares' && <div className="space-y-4"><Card id="sessions-active" icon={<MonitorSmartphone/>} title="نشست‌های فعال" subtitle="دستگاه‌هایی که با حساب فعلی وارد کمد شده‌اند."><div className="mt-4 space-y-2">{sessions.length ? sessions.map(session => <div key={session.id} className="flex items-center gap-3 rounded-xl bg-dark-800/50 p-3">{/Android|iPhone|iPad|Mobile/i.test(session.user_agent||'') ? <Smartphone aria-hidden="true" className="h-5 w-5 shrink-0 text-dark-400"/> : <Monitor aria-hidden="true" className="h-5 w-5 shrink-0 text-dark-400"/>}<div className="min-w-0 flex-1"><strong className="block text-sm">{session.device_name} {session.current && <span className="text-primary-300">· همین دستگاه</span>}</strong>{(session.device_model||/Android|iPhone|iPad/i.test(session.user_agent||''))&&<small className="block text-xs text-primary-200/85">مدل دستگاه: {session.device_model||'مرورگر مدل دقیق را اعلام نکرده است'}</small>}<small className="block text-dark-500">آخرین فعالیت: {formatPersianDate(session.last_seen_at)}</small></div>{!session.current&&<button className="btn-secondary flex min-h-9 shrink-0 items-center gap-1.5 px-2.5 text-xs text-red-300 hover:bg-red-500/10" title="خروج این دستگاه" onClick={() => void revokeSession.mutateAsync(session.id)}><LogOut className="h-4 w-4"/>خروج</button>}</div>) : <p className="text-sm text-dark-500">نشست فعالی ثبت نشده است.</p>}</div><div className="mt-4 grid gap-2 sm:grid-cols-3"><button className="btn-secondary flex min-h-11 items-center justify-center gap-2 text-red-300" onClick={() => setConfirmation('device')}><LogOut className="h-4 w-4"/> خروج از این دستگاه</button><button className="btn-secondary flex min-h-11 items-center justify-center gap-2 text-orange-300" disabled={!sessions.some(session=>!session.current)} onClick={() => setConfirmation('others')}><MonitorSmartphone className="h-4 w-4"/> خروج از همه دستگاه‌های دیگر</button><button className="btn-secondary flex min-h-11 items-center justify-center gap-2 text-orange-300" onClick={() => setConfirmation('all')}><Users className="h-4 w-4"/> خروج از همه</button></div></Card><Card id="sessions-events" icon={<Activity/>} title="رویدادهای امنیتی" subtitle="ورودها، تغییرات حساب و استفاده از پیوندهای عمومی."><div className="mt-4 flex justify-end">{securityEvents.length>0&&<button disabled={clearSecurityEvents.isPending} onClick={()=>void clearSecurityEvents.mutateAsync()} className="flex min-h-9 items-center gap-1.5 rounded-xl bg-red-500/10 px-3 text-xs text-red-300 disabled:opacity-40"><Trash2 className="h-3.5 w-3.5"/>{clearSecurityEvents.isPending?'در حال پاک‌کردن…':'پاک‌کردن تاریخچه'}</button>}</div><div className="mt-3 space-y-2">{securityEvents.length?securityEvents.map(event=><div key={event.id} className={`flex items-center gap-3 rounded-xl px-3 py-2.5 ${event.suspicious?'bg-red-500/[.08]':'bg-dark-800/45'}`}><span className={`h-2.5 w-2.5 shrink-0 rounded-full ${event.suspicious?'bg-orange-400':event.success?'bg-emerald-400':'bg-red-400'}`}/><div className="min-w-0 flex-1"><strong className="block truncate text-xs">{securityEventLabel(event.event_type)}</strong><small className="text-[10px] text-dark-500">{formatPersianDate(event.created_at)}{event.ip_address&&<> · <bdi dir="ltr" className="inline-block">{event.ip_address}</bdi></>}</small>{event.suspicious&&<p className="mt-1 truncate text-xs text-orange-200">{suspiciousEventReason(event.event_type)}</p>}</div>{event.suspicious&&<span className="rounded-lg bg-red-500/10 px-2 py-1 text-[9px] text-red-300">مشکوک</span>}</div>):<p className="text-sm text-dark-500">هنوز رویدادی ثبت نشده است.</p>}</div></Card></div>}

        {(view === 'sessions' || view === 'access') && selectedSubsection === 'sessions-shares' && <PublicSharesPanel/>}

        {view === 'storage' && selectedSubsection==='storage-overview' && storage && <StorageOverview storage={storage}/>}

        {view === 'storage' && selectedSubsection==='storage-channel' && <div className="space-y-4"><Card id="storage-channel" icon={<Database/>} title="فضای شخصی" subtitle="چند کانال خصوصی وصل کن و کانال فعال فایل‌های تازه را انتخاب کن.">
            <div className="mt-4 space-y-2">{storageChannel?.channels?.length ? storageChannel.channels.map(channel => <div key={channel.channel_id} data-active={channel.active} className={`flex items-center gap-3 rounded-2xl border p-3 ${channel.active?'border-primary-400/30 bg-primary-500/10':'border-white/[.07] bg-dark-800/45'}`}><span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${channel.active?'bg-primary-500/20 text-primary-200':'bg-white/[.05] text-dark-400'}`}>{channel.active?<Check className="h-5 w-5"/>:<Database className="h-5 w-5"/>}</span><button className="min-w-0 flex-1 text-right" disabled={channel.active||setStorageChannel.isPending} onClick={()=>void setStorageChannel.mutateAsync(channel.channel_id)}><strong className="block truncate text-sm">{channel.title||'کانال تنظیم‌شده'}</strong><small className="block truncate text-right font-player text-dark-500"><bdi dir="ltr" className="inline-block max-w-full truncate align-bottom">{channel.channel_id}</bdi></small></button>{channel.active&&<span className="rounded-lg bg-primary-500/15 px-2 py-1 text-[10px] text-primary-200">فعال</span>}<button className="btn-icon h-9 w-9 text-red-300" title="قطع اتصال کانال" aria-label="قطع اتصال کانال" disabled={removeStorageChannel.isPending} onClick={()=>void removeStorageChannel.mutateAsync(channel.channel_id)}><Trash2 className="h-4 w-4"/></button></div>) : <div className="rounded-2xl border border-white/[.07] bg-dark-800/45 p-4 text-center text-sm text-dark-500">هنوز کانال اختصاصی وصل نشده است.</div>}</div>
            <details className="my-4 border-y border-white/10 py-3 text-sm"><summary className="cursor-pointer font-semibold text-primary-200">راهنمای اتصال کانال خصوصی</summary><ol className="mt-3 list-decimal space-y-2 pr-5 leading-7 text-dark-300"><li>کانال خصوصی را بساز و ربات را با اجازه ارسال و حذف پیام مدیر کن.</li><li>آیدی عددی کانال را که با <span dir="ltr" className="inline-block font-player text-primary-200">-100</span> شروع می‌شود وارد کن.</li><li>با انتخاب هر کانال، همان کانال مقصد فایل‌های تازه می‌شود.</li></ol></details>
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end"><label className="block min-w-0 flex-1 text-xs text-dark-300">اتصال کانال جدید با آیدی عددی<input dir="ltr" inputMode="numeric" value={storageChannelInput} onChange={event=>setStorageChannelInput(event.target.value)} className="input mt-1.5 min-h-11 w-full text-left" placeholder="-1001234567890"/></label><button disabled={setStorageChannel.isPending||!storageChannelInput.trim()} onClick={()=>void saveStorageChannel()} className="btn-primary min-h-11 px-5 disabled:opacity-50">افزودن و فعال‌کردن</button></div>
            {(storageChannel?.channels?.length??0)>1&&<button disabled={resetStorageChannel.isPending} className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border border-red-400/20 bg-red-500/[.08] px-4 text-sm font-semibold text-red-200 transition hover:bg-red-500/[.14] disabled:opacity-50" onClick={async()=>{try{await resetStorageChannel.mutateAsync();setStorageChannelMessage({kind:'ok',text:'همه کانال‌های اختصاصی قطع شدند.'});}catch(error:any){setStorageChannelMessage({kind:'error',text:error?.response?.data?.detail||'قطع اتصال کانال‌ها انجام نشد.'});}}}><Trash2 className="h-4 w-4"/>قطع اتصال همه کانال‌ها</button>}
            {storageChannelMessage&&<p className={`mt-3 rounded-xl px-3 py-2 text-sm ${storageChannelMessage.kind==='ok'?'bg-emerald-500/10 text-emerald-300':'bg-red-500/10 text-red-300'}`}>{storageChannelMessage.text}</p>}
        </Card></div>}

        {view === 'storage' && <Card id="storage-delete" group={desktopLayout?'storage-overview':undefined} className={desktopLayout?'mt-4':''} icon={<Trash2/>} title="حذف فایل‌ها" subtitle="مشخص کن حذف از کمد با نسخه اصلی فایل چه رفتاری داشته باشد."><div className="mt-4 grid gap-2 sm:grid-cols-2" role="group" aria-label="رفتار حذف فایل">
            {[false,true].map(remove=>{
                const selected=(accountPreferences?.delete_storage_files!==false)===remove;
                return <button key={String(remove)} disabled={!accountPreferences||updateAccountPreferences.isPending}
                    aria-pressed={selected} onClick={()=>void updateAccountPreferences.mutateAsync({delete_storage_files:remove})}
                    className={`flex items-start gap-3 rounded-2xl border p-4 text-right text-sm ${selected?(remove?'border-red-400/50 bg-red-500/10':'border-primary-400/50 bg-primary-500/10'):'border-white/10'}`}>
                    <span aria-hidden className={`mt-1 h-4 w-4 shrink-0 rounded-full border ${selected?(remove?'border-[5px] border-red-400':'border-[5px] border-primary-400'):'border-dark-400'}`}/>
                    <span><strong>{remove?'حذف کامل فایل':'فقط پنهان از کمد'}</strong>
                    <small className={'mt-2 block text-sm leading-6 '+(remove?'text-red-300':'text-dark-300')}>
                        {remove?'نسخهٔ اصلی هم برای همیشه از فضای ذخیره‌سازی حذف می‌شود.':'نسخهٔ اصلی در فضای ذخیره‌سازی می‌ماند.'}
                    </small></span>
                </button>
            })}
        </div></Card>}

        {view === 'access' && <div className="space-y-4">
            {workspacePicker}
            <Card id="access-sharing" icon={<Shield/>} title={editingGrantId?'ویرایش دسترسی':'اشتراک‌گذاری کمد'} subtitle="فرد، نوع دسترسی و بخش‌های قابل مشاهده را مشخص کن.">
                <div className="mt-4 grid gap-3 lg:grid-cols-[minmax(0,1fr)_13rem]"><input dir="rtl" value={shareTelegramId} readOnly={editingGrantId!==null} onChange={event => setShareTelegramId(event.target.value)} placeholder="یوزرنیم یا آیدی عددی" aria-label="نام کاربری یا آیدی عددی تلگرام" className="input min-h-11 w-full self-end text-right read-only:opacity-60"/><PermissionSelect value={sharePermission} onChange={setSharePermission}/></div>
                <div className="mt-3 rounded-2xl border border-white/[.07] bg-dark-950/45 p-2.5"><div className="grid grid-cols-2 gap-1 rounded-xl bg-white/[.035] p-1"><button type="button" onClick={()=>setLimitedShare(false)} className={`min-h-10 rounded-lg px-2 text-xs font-semibold transition ${!limitedShare?'bg-white/10 text-dark-100':'text-dark-400 hover:text-white'}`}>همهٔ کمد</button><button type="button" onClick={()=>{setLimitedShare(true);setSharePickerOpen(true)}} className={`min-h-10 rounded-lg px-2 text-xs font-semibold transition ${limitedShare?'bg-white/10 text-dark-100':'text-dark-400 hover:text-white'}`}>انتخابی</button></div>{limitedShare&&<button type="button" onClick={()=>setSharePickerOpen(true)} className="mt-2 flex min-h-11 w-full items-center gap-3 rounded-xl border border-primary-400/15 bg-primary-500/[.07] px-3 text-right transition hover:bg-primary-500/[.12]"><FileStack className="h-4 w-4 shrink-0 text-primary-300"/><span className="min-w-0 flex-1 text-xs text-dark-200">انتخاب فایل‌ها و کشوها</span><span className="rounded-lg bg-primary-500/15 px-2 py-1 text-[10px] font-bold text-primary-200">{(shareFolderIds.length+shareFileIds.length).toLocaleString('fa-IR')}</span></button>}</div>
                <div className="mt-3 flex flex-wrap items-center gap-2"><button disabled={grantWorkspace.isPending||!shareTelegramId.trim()||(limitedShare&&!shareFolderIds.length&&!shareFileIds.length)} onClick={() => void submitGrant()} className="btn-primary min-h-11 flex-1 px-5 disabled:opacity-40 sm:flex-none">{grantWorkspace.isPending?'در حال ذخیره…':editingGrantId?'ذخیره تغییرات':'دادن دسترسی'}</button>{editingGrantId&&<button className="btn-secondary min-h-11 px-4 text-xs" onClick={()=>{setEditingGrantId(null);setShareTelegramId('');setShareFolderIds([]);setShareFileIds([]);setLimitedShare(false)}}>لغو ویرایش</button>}</div>
                {accessMessage && <p className={`mt-3 rounded-xl px-3 py-2 text-sm ${accessMessage.kind === 'ok' ? 'bg-emerald-500/10 text-emerald-300' : 'bg-red-500/10 text-red-300'}`}>{accessMessage.text}</p>}
                {grants.length > 0 && <div className="mt-5 border-t border-white/[.06] pt-4"><div className="mb-2 flex items-center justify-between"><h3 className="text-xs font-semibold text-dark-300">افراد دارای دسترسی</h3><span className="rounded-lg bg-dark-800 px-2 py-1 text-[10px] text-dark-400">{grants.length.toLocaleString('fa-IR')} نفر</span></div><div className="grid gap-2 sm:grid-cols-2">{grants.map(grant => <div key={grant.user_id} className="group flex min-w-0 items-center gap-2.5 rounded-2xl border border-white/[.06] bg-dark-800/45 p-2.5 transition hover:border-primary-400/20"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary-500/10 text-sm font-bold text-primary-200">{avatarInitial(grant.name)}</span><div className="min-w-0 flex-1"><div className="flex items-center gap-1.5"><strong dir="auto" className="truncate text-right text-xs">{grant.name}</strong><span className="shrink-0 rounded-md bg-white/[.05] px-1.5 py-0.5 text-[9px] text-dark-400">{permissionLabel(grant.permission)}</span></div><p className="mt-1 truncate text-[10px] text-dark-500">{grant.folder_ids.length||grant.file_ids.length?`${grant.folder_ids.length.toLocaleString('fa-IR')} کشو · ${grant.file_ids.length.toLocaleString('fa-IR')} فایل`:'همهٔ کمد'}{grant.username && <> · <bdi dir="ltr" className="inline-block max-w-full truncate align-bottom">@{grant.username}</bdi></>}</p></div><button title="ویرایش دسترسی" aria-label={`ویرایش دسترسی ${grant.name}`} className="btn-icon h-8 w-8 shrink-0 text-primary-200" onClick={()=>editGrantScope(grant)}><Pencil className="h-3.5 w-3.5"/></button><button title="لغو دسترسی" aria-label={`لغو دسترسی ${grant.name}`} className="btn-icon h-8 w-8 shrink-0 text-red-300 hover:bg-red-500/15 hover:text-red-200" onClick={() => setPendingGrantRevoke({userId:grant.user_id,name:grant.name})}><Trash2 className="h-3.5 w-3.5"/></button></div>)}</div></div>}
            </Card>
            {sharePickerOpen&&selectedSubsection==='access-sharing'&&<SharingScopePicker folders={folderTree} folderIds={shareFolderIds} setFolderIds={setShareFolderIds} fileIds={shareFileIds} setFileIds={setShareFileIds} initialTab={sharePickerTab} onClose={()=>setSharePickerOpen(false)}/>}
        </div>}

        {user?.is_admin && view === 'transfers' &&
            <SettingsLazy><TransferDiagnostics userId={user.id}/></SettingsLazy>}
        {view === 'tts' && <SettingsLazy><TTSSettingsPanel adminId={user?.is_admin ? user.id : undefined}/></SettingsLazy>}
        {view === 'admin-captions' && user?.is_admin && <SettingsLazy><DeliverySettingsPanel section="captions"/></SettingsLazy>}
        {view === 'markdown' && <SettingsLazy><MarkdownSettingsPanel/></SettingsLazy>}
        {view === 'shortcuts' && desktopShortcuts && <SettingsLazy><KeyboardShortcutsPanel/></SettingsLazy>}

        {view === 'appearance' && <div className="space-y-4">
            <Card id="appearance-surface-design" icon={<Palette/>} title="رابط کاربری">
                <DesignSwitch/>
            </Card>
            {notionYar ? <>
                <Card id="appearance-surface" icon={<Sun/>} title="پوستهٔ طراحی تخت"><AppearancePicker/></Card>
                <Card id="appearance-color" icon={<Palette/>} title="رنگ کمد و تب‌ها">
                    <AccentSettings/>
                    <ThemeColorControl/>
                </Card>
            </> : <>
            <Card id="appearance-surface" icon={appearanceTab==='light'?<Sun/>:<Moon/>} title="پوسته برنامه" subtitle="زمینه و سطح کارت‌ها را انتخاب کن. رنگ اصلی جداگانه تنظیم می‌شود." action={
                <div className="grid w-full grid-cols-2 gap-1 rounded-2xl border border-white/[.07] bg-dark-950/45 p-1 md:w-auto" role="group" aria-label="روشنی پوسته">
                    {(['dark','light'] as const).map(mode=><button key={mode} type="button" aria-pressed={appearanceTab===mode} onClick={()=>setAppearanceTab(mode)} className={`flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold ${appearanceTab===mode?'bg-white/10 text-dark-100':'text-dark-300 hover:bg-white/[.04]'}`}>{mode==='dark'?<Moon className="h-4 w-4"/>:<Sun className="h-4 w-4"/>}{mode==='dark'?'تیره':'روشن'}</button>)}
                </div>
            }>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">{(Object.entries(appearanceThemes) as [AppearanceMode, typeof appearanceThemes[AppearanceMode]][]).filter(([key])=>isLightAppearance(key)===(appearanceTab==='light')).map(([key,item]) => <button key={key} onClick={()=>chooseAppearanceMode(key)} className={`group flex min-h-20 items-center gap-3 rounded-2xl border p-3 text-right transition ${appearanceMode===key?'border-primary-300/45 bg-primary-500/10 shadow-lg shadow-primary-950/15':'border-white/[.07] bg-dark-800/45 hover:border-white/15'}`}><span className="relative h-12 w-16 shrink-0 overflow-hidden rounded-xl border border-white/10 shadow-inner" style={{background:`linear-gradient(145deg, ${item.colors[0]}, ${item.colors[1]})`}}><span className="absolute bottom-2 right-2 h-3 w-8 rounded-full" style={{backgroundColor:item.colors[2]}}/><span className="absolute left-2 top-2 h-4 w-4 rounded-md bg-white/20"/></span><span className="min-w-0 flex-1"><strong className="block text-sm">{item.label}</strong><small className="mt-1 block text-[10px] leading-5 text-dark-500">{item.description}</small></span>{appearanceMode===key&&<Check className="h-4 w-4 shrink-0 text-primary-200"/>}</button>)}</div>
            </Card>
            <Card id="appearance-color" icon={<Palette/>} title="رنگ کمد" subtitle="یکی از رنگ‌های آماده را انتخاب کن یا رنگ خودت را با نام دلخواه بساز."><div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">{(Object.entries(colorThemes) as [ColorTheme, typeof colorThemes[ColorTheme]][]).map(([key,item]) => <button key={key} onClick={() => chooseTheme(key)} className={`flex min-h-12 items-center justify-between gap-2 rounded-2xl border px-3 transition ${theme===key?'border-primary-300/50 bg-primary-500/15 text-white shadow-lg shadow-primary-950/20':'border-white/[.07] bg-dark-800/60 text-dark-200 hover:border-white/15'}`}><span className="flex items-center gap-2"><span className="h-6 w-6 rounded-xl ring-2 ring-white/10" style={{backgroundColor:item.dot}}/>{item.label}</span>{theme===key&&<Check className="h-4 w-4 text-primary-200"/>}</button>)}</div><ThemeColorControl/></Card>
            </>}
        </div>}
        {view === 'appearance' && <Card id="appearance-dock" icon={<Smartphone/>} title="نوار پایین"><DockSettings/></Card>}
        {view === 'appearance' && <Card id="appearance-quick" icon={<Zap/>} title="دسترسی سریع">
            <QuickAccessSettings/>
            <details className="group mt-2 rounded-xl border border-white/[.07] bg-dark-950/30">
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 text-sm font-medium [&::-webkit-details-marker]:hidden">میانبرهای تنظیمات<ChevronDown className="h-4 w-4 shrink-0 text-dark-400 transition-transform group-open:rotate-180"/></summary>
                <div className="border-t border-white/[.06] p-3">
                    <div className="mb-3 flex flex-wrap items-center gap-1.5"><button type="button" onClick={()=>{setQuickIconOnly(value=>!value);localStorage.setItem('komod-settings-quick-icons-only',quickIconOnly?'0':'1')}} className={`rounded-lg px-2.5 py-1.5 text-xs ${quickIconOnly?'app-control-selected':'bg-dark-800 text-dark-300'}`}>فقط آیکون</button></div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{settingsSearchIndex.filter(item=>(!item.admin||user?.is_admin)&&(item.view!=='shortcuts'||desktopShortcuts)).map(item=><button type="button" key={item.view} role="checkbox" aria-checked={quickSettings.includes(item.view)} onClick={()=>toggleQuickSetting(item.view)} className={`flex min-h-11 min-w-0 items-center gap-2 rounded-xl border px-3 text-right text-xs transition ${quickSettings.includes(item.view)?'border-primary-400/35 bg-primary-500/15 text-primary-100':'border-white/[.07] bg-dark-950/60 text-dark-300 hover:bg-white/[.06]'}`}><span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${quickSettings.includes(item.view)?'border-primary-400 bg-primary-500/15':'border-dark-400'}`}>{quickSettings.includes(item.view)&&<Check className="h-3 w-3"/>}</span><span className="min-w-0 break-words [overflow-wrap:anywhere]">{item.title}</span></button>)}</div>
                </div>
            </details>
        </Card>}
        {view==='appearance'&&<Card id="appearance-chat" icon={<Palette/>} title="ظاهر چت"><ChatAppearance/></Card>}
        {view==='appearance'&&user?.is_admin&&<Card id="appearance-defaults" icon={<Palette/>} title="ظاهر پیش‌فرض کاربران"><VisualDefaultsPanel/></Card>}
        {view === 'appearance' && <Card id="appearance-video-actions" icon={<Palette/>} title="رنگ دکمه‌های ویدیو" subtitle="برای دکمه‌های سمت راست در نمای عمودی">
            <VideoActionColorSettings/>
        </Card>}
        {view === 'appearance' && <Card id="appearance-display" icon={<FileStack/>} title="نمایش و چیدمان">
            <section className="mt-4"><h3 className="mb-3 text-sm font-bold">اطلاعات فایل‌ها و کشوها</h3><SettingsLazy><CardDisplaySettings><TagDisplaySettingsPanel/></CardDisplaySettings></SettingsLazy></section>
            <section className="mt-5 border-t border-white/[.07] pt-5"><h3 className="text-sm font-bold">پخش‌کنندهٔ کوچک</h3><div className="mt-3 grid grid-cols-2 gap-2">{([{value:'badge',label:'نشان کوچک'},{value:'bar',label:'نوار یک‌سطری'}] as const).map(item=><button type="button" key={item.value} aria-pressed={miniPlayerDefault===item.value} onClick={()=>{setMiniPlayerDefault(item.value);localStorage.setItem('komod-mini-player-default',item.value);window.dispatchEvent(new Event('komod-mini-player-default-changed'))}} className={`min-h-11 rounded-xl border px-3 text-xs ${miniPlayerDefault===item.value?'border-primary-400/40 bg-primary-500/15 text-primary-100':'border-white/[.07] bg-dark-950/30 text-dark-300'}`}>{item.label}</button>)}</div></section>
            <section className="mt-5 border-t border-white/[.07] pt-5"><h3 className="text-sm font-bold">وضعیت انتقال‌ها</h3><div className="mt-3 grid grid-cols-2 gap-2">{([{value:'open',label:'با جزئیات'},{value:'row',label:'تک‌سطری'}] as const).map(item=><button type="button" key={item.value} aria-pressed={transferPanelDefault===item.value} onClick={()=>{setTransferPanelDefaultState(item.value);setTransferPanelDefault(item.value)}} className={`min-h-11 rounded-xl border px-2 text-xs ${transferPanelDefault===item.value?'border-primary-400/40 bg-primary-500/15 text-primary-100':'border-white/[.07] bg-dark-950/30 text-dark-300'}`}>{item.label}</button>)}</div></section>
        </Card>}


        {view === 'files' && <div className="space-y-4"><Card id="files-root" group="files-storage" className="md:mt-4" icon={<Warehouse/>} title="فایل‌های بدون کشوی قبلی"><p className="mt-2 text-sm text-dark-400">مشخص کن محتوای کشوی پیش‌فرض در صفحه اصلی دیده شود یا داخل «فایل‌های من» بماند.</p><CustomSelect className="mt-3" value={rootDefault()} onChange={value => { localStorage.setItem('komod-root-files-mode', value); window.dispatchEvent(new Event('komod-root-mode-changed')); }} options={[{value:'folder',label:'🗃️ نمایش داخل کشوی «فایل‌های من»'},{value:'files',label:'📦 نمایش مستقیم در صفحه اصلی'}]}/></Card></div>}

        {view === 'files' && <Card id="files-incoming" group="files-storage" className="md:mt-4" icon={<FolderPlus/>} title="محل فایل‌های تازه" subtitle="کشؤ فایل‌های بعدی و مقصد اختصاصی هر نوع را مشخص کن."><CustomSelect searchable className="mt-4" label="کشؤ فایل‌های بعدی" value={accountPreferences?.incoming_folder_id==null?'default':String(accountPreferences.incoming_folder_id)} onChange={value=>void saveIncomingRouting({incoming_folder_id:value==='default'?null:Number(value)})} options={incomingFolderOptions}/><p className="mt-2 text-xs text-dark-400">این کشو برای فایل‌هایی است که مقصد اختصاصی ندارند.</p><div className="mt-4 grid grid-cols-2 gap-1 rounded-xl border border-white/[.07] bg-dark-950/45 p-1"><button type="button" onClick={()=>void saveIncomingRouting({incoming_routing_mode:'all'})} className={`min-h-10 rounded-lg text-xs font-semibold ${accountPreferences?.incoming_routing_mode!=='type'?'app-control-selected':'text-dark-400'}`}>همه در کشؤ بالا</button><button type="button" onClick={()=>void saveIncomingRouting({incoming_routing_mode:'type'})} className={`min-h-10 rounded-lg text-xs font-semibold ${accountPreferences?.incoming_routing_mode==='type'?'app-control-selected':'text-dark-400'}`}>مقصد جدا برای هر نوع</button></div>{accountPreferences?.incoming_routing_mode==='type'&&<div className="mt-3 grid gap-3 sm:grid-cols-2">{([{key:'text',label:'فایل‌های متنی'},{key:'audio',label:'فایل‌های صوتی'},{key:'video',label:'فایل‌های ویدیویی'},{key:'image',label:'تصویرها'},{key:'document',label:'سایر فایل‌ها'}] as const).map(item=><CustomSelect searchable key={item.key} label={item.label} value={accountPreferences?.incoming_type_folders?.[item.key]==null?'default':String(accountPreferences.incoming_type_folders[item.key])} onChange={value=>void saveIncomingRouting({incoming_type_folders:{...(accountPreferences?.incoming_type_folders||{}),[item.key]:value==='default'?null:Number(value)}})} options={[{value:'default',label:'همان کشؤ فایل‌های بعدی'},...incomingFolderOptions.filter(option=>option.value!=='default')]}/>)}</div>}</Card>}

        {view === 'files' && <BotUploadDrawerSettings options={incomingFolderOptions}/>}

        {view === 'files' && <Card id="files-links" group="files-storage" className="md:mt-4" icon={<Download/>} title="مقصد لینک‌ها" subtitle="برای هر سرویس کشوی پیش‌فرض جداگانه تعیین کن."><div className="mt-4 grid gap-3 sm:grid-cols-2 md:grid-cols-3"><CustomSelect searchable label="لینک‌های یوتیوب" value={youtubeFolder} onChange={value=>{setYoutubeFolder(String(value));localStorage.setItem('komod-youtube-folder',String(value));}} options={[{value:'none',label:'هر بار انتخاب می‌کنم'},...incomingFolderOptions]}/><CustomSelect searchable label="لینک‌های اینستاگرام" value={instagramFolder} onChange={value=>{setInstagramFolder(String(value));localStorage.setItem('komod-instagram-folder',String(value));}} options={[{value:'none',label:'هر بار انتخاب می‌کنم'},...incomingFolderOptions]}/><CustomSelect searchable label="لینک‌های پینترست" value={pinterestFolder} onChange={value=>{setPinterestFolder(String(value));localStorage.setItem('komod-pinterest-folder',String(value));}} options={[{value:'none',label:'هر بار انتخاب می‌کنم'},...incomingFolderOptions]}/></div></Card>}

        {view === 'files' && selectedSubsection === 'files-destinations' && <SettingsLazy><DeliverySettingsPanel section="destinations"/></SettingsLazy>}
        {view === 'links' && selectedSubsection === 'links-caption' && <SettingsLazy><LinkCaptionSettings/></SettingsLazy>}
        {view === 'links' && selectedSubsection === 'links-automation' && user?.is_admin && <LinkAutomationSettings telegramId={user.telegram_id}/>}
        {view === 'links' && selectedSubsection === 'links-history' && <SettingsLazy><LinkBatchReports/></SettingsLazy>}
        {view === 'links' && selectedSubsection === 'links-monitors' && <SettingsLazy><DeliverySettingsPanel section="monitors"/></SettingsLazy>}


        {view === 'admin-users' && user?.is_admin && <div className="space-y-4">
            {selectedSubsection==='admin-activity'&&<SettingsLazy><AdminAnalyticsDashboard people/></SettingsLazy>}
            {selectedSubsection==='admin-add'&&<Card id="admin-add" icon={<Plus/>} title="افزودن کاربر مجاز به ربات"
                subtitle="با ثبت شناسه، کاربر می‌تواند از ربات استفاده کند. حساب غیرفعال دوباره فعال می‌شود.">
                <form onSubmit={event=>{event.preventDefault();void addAuthorizedUser()}} className="mt-4 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                    <input dir="ltr" inputMode="numeric" required aria-label="شناسهٔ عددی تلگرام" value={newAdminTelegramId}
                        onChange={event=>setNewAdminTelegramId(event.target.value.replace(/[۰-۹٠-٩]/g,d=>String(d.charCodeAt(0)%16)).trim())}
                        className="input min-w-0 text-right" placeholder="شناسهٔ عددی تلگرام"/>
                    <input value={newAdminName} maxLength={255} aria-label="نام دلخواه" onChange={event=>setNewAdminName(event.target.value)}
                        className="input min-w-0" placeholder="نام دلخواه (اختیاری)"/>
                    <button disabled={addAdminUser.isPending||!newAdminTelegramId} className="btn-primary min-h-11 px-5 disabled:opacity-40">افزودن</button>
                </form>
                <p className="mt-3 text-xs leading-6 text-dark-400">در چت خصوصی ربات هم می‌توانی دستور <bdi dir="ltr">/adduser 123456789</bdi> را با شناسهٔ کاربر بفرستی.</p>
            </Card>}
            {adminUsersError && <div className="flex items-center gap-3 rounded-2xl border border-red-500/20 bg-red-500/[.07] p-4"><p className="min-w-0 flex-1 text-sm text-red-200">فهرست کاربران بارگذاری نشد. اتصال را بررسی کن و دوباره تلاش کن.</p><button className="btn-secondary shrink-0 px-3 py-2 text-xs" onClick={()=>void Promise.all([refetchAdminUsers(),refetchAdminStats()])}>تلاش دوباره</button></div>}
            {selectedSubsection?.startsWith('admin-users-')&&<Card id={selectedSubsection} icon={<UserRoundCog/>} title={selectedSubsection==='admin-users-pending'?'درخواست‌های منتظر تأیید':selectedSubsection==='admin-users-disabled'?'کاربران غیرفعال':'کاربران فعال'}>
                {usersInActiveSubsection.length>0&&<label className="relative mt-4 block min-w-0"><Search aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-dark-400"/><input value={adminQuery} onChange={event => setAdminQuery(event.target.value)} className="input w-full !pr-10" aria-label="جست‌وجو در همین بخش" placeholder="جست‌وجو در همین بخش"/></label>}
                <div className="admin-users-grid mt-4 grid min-w-0 grid-cols-1 gap-3 xl:grid-cols-2 xl:items-start">{visibleAdminUsers.map(item => <AdminRow key={item.id} item={item} onSave={(display_name) => updateAdmin.mutateAsync({id:item.id,display_name})} onQuota={(tts_daily_limit,tts_max_chars,stt_daily_limit,stt_max_seconds,link_hourly_limit,link_daily_limit,link_monthly_limit)=>updateAdmin.mutateAsync({id:item.id,tts_daily_limit,tts_max_chars,stt_daily_limit,stt_max_seconds,link_hourly_limit,link_daily_limit,link_monthly_limit})} onMonitorAccess={can_use_monitors=>updateAdmin.mutateAsync({id:item.id,can_use_monitors})} onRoomAccess={can_create_rooms=>updateAdmin.mutateAsync({id:item.id,can_create_rooms})} onToggle={() => item.is_active ? removeAdminUser.mutateAsync(item.id) : updateAdmin.mutateAsync({id:item.id,is_active:true})} onReject={async()=>{try{await removeAdminUser.mutateAsync(item.id);addToast('درخواست کاربر رد شد.','success')}catch(error:any){addToast(error?.response?.data?.detail||'رد درخواست انجام نشد.','error')}}}/>)}</div>
                {adminUsersLoading && <div className="mt-4 grid gap-3 xl:grid-cols-2">{[0,1,2,3].map(item=><div key={item} className="h-48 animate-pulse rounded-2xl bg-dark-800/60"/>)}</div>}
                {!adminUsersLoading && !adminUsersError && !visibleAdminUsers.length && <EmptyState
                    icon={usersInActiveSubsection.length?<Search aria-hidden="true"/>:<Users aria-hidden="true"/>}
                    title={usersInActiveSubsection.length?'کاربری با این عبارت پیدا نشد.':selectedSubsection==='admin-users-pending'?'درخواستی در انتظار بررسی نیست.':selectedSubsection==='admin-users-disabled'?'کاربر غیرفعالی وجود ندارد.':'کاربر فعالی وجود ندارد.'}
                />}
            </Card>}
        </div>}

        {view === 'admin' && user?.is_admin && <div className="space-y-4">
            {selectedSubsection==='admin-summary'&&<section id="admin-summary" className="settings-surface settings-panel"><div className="settings-heading"><span><Gauge className="h-5 w-5"/></span><div><h2 className="font-bold">گزارش کلی</h2><p className="mt-1 text-xs text-dark-400">نمای سریع کاربران، فایل‌ها و مصرف ابزارهای هوش مصنوعی</p></div></div><div className="mt-4 flex flex-wrap items-center gap-3 border-y border-white/[.08] py-3">
                <HardDrive aria-hidden="true" className="h-5 w-5 text-primary-300"/>
                <p className="min-w-0 flex-1 text-sm font-semibold text-dark-200">فضای کاربران</p>
                <strong className="text-xl text-primary-100">{adminStatsLoading?'…':formatFileSize(adminStats?.total_size||0)}</strong>
            </div>
            <div className="mt-3 grid gap-x-8 sm:grid-cols-2">
                <AdminStat label="کاربر فعال" value={adminStatsLoading?'…':(adminStats?.active_users||0).toLocaleString('fa-IR')} icon={<Users/>}/>
                <AdminStat label="کل فایل‌ها" value={adminStatsLoading?'…':(adminStats?.total_files||0).toLocaleString('fa-IR')} icon={<FileStack/>}/>
                <AdminStat label="متن به صدا" value={adminStatsLoading?'…':(adminStats?.tts_jobs_today||0).toLocaleString('fa-IR')} total={adminStatsLoading?'…':(adminStats?.tts_total_jobs||0).toLocaleString('fa-IR')} icon={<AudioLines/>}/>
                <AdminStat label="صدا به متن" value={adminStatsLoading?'…':(adminStats?.stt_jobs_today||0).toLocaleString('fa-IR')} total={adminStatsLoading?'…':(adminStats?.stt_total_jobs||0).toLocaleString('fa-IR')} icon={<FileText/>}/>
            </div></section>}
            {selectedSubsection==='admin-summary'&&<SettingsLazy><AdminAnalyticsDashboard/></SettingsLazy>}
            {selectedSubsection==='admin-health'&&<section id="admin-health" className="settings-surface settings-panel">
                <div className="settings-heading flex-wrap"><span><Activity className="h-5 w-5"/></span><div className="min-w-0 flex-1"><h2 className="font-bold">سلامت سرویس‌ها</h2><p className="mt-1 text-xs text-dark-400">وضعیت زندهٔ بخش‌های اصلی و صف‌های پردازش</p></div><button type="button" className="btn-secondary flex min-h-10 w-full shrink-0 items-center justify-center gap-2 px-3 text-xs disabled:opacity-50 sm:w-auto" disabled={adminHealthFetching} onClick={()=>void refetchAdminHealth()}><RefreshCw aria-hidden="true" className={`h-4 w-4 ${adminHealthFetching?'animate-spin':''}`}/>{adminHealthFetching?'در حال بررسی…':'بررسی مجدد سرویس‌ها'}</button></div>
                <AdminVersionCard/>
                {adminHealthError&&<div className="mt-4 rounded-xl border border-red-500/20 bg-red-500/[.07] p-3 text-sm text-red-200">گرفتن وضعیت سرویس‌ها انجام نشد.</div>}
                {adminHealthLoading?<div className="mt-4 grid gap-3 sm:grid-cols-2"><div className="h-28 animate-pulse rounded-2xl bg-dark-800/60"/><div className="h-28 animate-pulse rounded-2xl bg-dark-800/60"/></div>:adminHealth&&<>
                    <div className={`mt-4 flex items-center gap-3 rounded-2xl border p-4 ${adminHealth.overall==='healthy'?'border-emerald-500/20 bg-emerald-500/[.07]':adminHealth.overall==='warning'?'border-amber-500/20 bg-amber-500/[.07]':'border-red-500/20 bg-red-500/[.07]'}`}>{adminHealth.overall==='healthy'?<CheckCircle2 className="h-5 w-5 text-emerald-300"/>:adminHealth.overall==='warning'?<AlertTriangle className="h-5 w-5 text-amber-300"/>:<XCircle className="h-5 w-5 text-red-300"/>}<div><strong className="text-sm">{adminHealth.overall==='healthy'?'همه‌چیز روبه‌راه است':adminHealth.overall==='warning'?'نیاز به بررسی':'اختلال در دسترسی به سرویس‌ها'}</strong><p className="mt-1 text-xs text-dark-400">بررسی‌شده در {formatIranTime(adminHealth.checked_at)}</p></div></div>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">{[...adminHealth.services].sort((a,b)=>['error','warning','healthy','disabled'].indexOf(a.status)-['error','warning','healthy','disabled'].indexOf(b.status)).map(service=><ServiceHealthCard key={service.key} service={service}/>)}</div>
                    {!!adminHealth.timings?.length&&<table className="mt-4 w-full text-right text-xs leading-7">
                        <caption>سرعت در یک ساعت اخیر، به میلی‌ثانیه</caption>
                        <thead><tr><th>عملیات</th><th>نمونه</th><th>میانه</th><th>صدک ۹۵</th></tr></thead>
                        <tbody>{adminHealth.timings.map(row=><tr key={row.label}><td>{row.label}</td>
                            {[row.count,row.p50,row.p95].map((n,i)=><td key={i}>{n.toLocaleString('fa')}</td>)}</tr>)}</tbody>
                    </table>}
                    <div className="mt-4 rounded-2xl border border-white/[.06] bg-dark-800/40 p-4"><div className="flex items-center justify-between gap-3"><div><h3 className="text-sm font-bold">کارهای گیرکرده</h3><p className="mt-1 text-xs text-dark-500">پردازش‌های بدون تغییر در ۱۵ دقیقه گذشته</p></div><span className="rounded-full bg-dark-700 px-2.5 py-1 text-xs">{adminHealth.stuck_jobs.length.toLocaleString('fa-IR')}</span></div>{adminHealth.stuck_jobs.length?<div className="mt-3 space-y-2">{adminHealth.stuck_jobs.map(job=><div key={job.id} className="flex items-center gap-3 rounded-xl bg-dark-950/45 p-3"><AlertTriangle className="h-4 w-4 shrink-0 text-amber-300"/><div className="min-w-0 flex-1"><strong className="block truncate text-xs">{job.title||'پردازش بدون عنوان'}</strong><small className="text-dark-500">{job.kind.toUpperCase()} · {job.state} · {job.progress.toLocaleString('fa-IR')}٪</small></div></div>)}</div>:<p className="mt-3 text-sm text-emerald-300">پردازش گیرکرده‌ای پیدا نشد.</p>}</div>
                    <div className="mt-4 rounded-2xl border border-white/[.06] bg-dark-800/40 p-4"><div className="flex items-center justify-between gap-3"><div><h3 className="text-sm font-bold">خطاهای قابل پیگیری</h3><p className="mt-1 text-xs text-dark-500">مسیر و پیام خطا برای بررسی دقیق‌تر نمایش داده می‌شود.</p></div><div className="flex shrink-0 items-center gap-1.5"><span className="rounded-full bg-dark-700 px-2.5 py-1 text-xs">{adminErrors.filter(item=>!item.resolved).length.toLocaleString('fa-IR')}</span>{adminErrors.length>0&&<button disabled={clearAdminErrors.isPending} onClick={()=>void clearAdminErrors.mutateAsync()} className="btn-icon h-8 w-8 text-red-300" title="پاک‌کردن همه خطاها"><Trash2 className="h-3.5 w-3.5"/></button>}</div></div>{adminErrors.length?<div className="mt-3 max-h-64 space-y-2 overflow-y-auto">{adminErrors.map(item=><div key={item.error_id} className={`flex items-center gap-3 rounded-xl p-3 ${item.resolved?'bg-dark-950/25 opacity-60':'bg-red-500/[.06]'}`}><code dir="ltr" className="max-w-[35%] break-all rounded-lg bg-red-500/10 px-2 py-1 text-[11px] text-red-300">{item.error_id}</code><div className="min-w-0 flex-1"><strong dir="ltr" className="block break-all text-xs">{item.method} {item.path}</strong><small className="mt-1 block break-words text-dark-400">{item.message}</small><small className="mt-1 block text-[10px] text-dark-500">{formatPersianDate(item.created_at)}</small></div>{!item.resolved&&<button className="btn-icon h-8 w-8" title="بررسی شد" onClick={()=>resolveAdminError.mutate(item.error_id)}><Check className="h-4 w-4"/></button>}</div>)}</div>:<p className="mt-3 text-sm text-emerald-300">خطای ثبت‌شده‌ای وجود ندارد.</p>}</div>
                </>}
            </section>}
        </div>}
        {view === 'admin-messages' && user?.is_admin && <SettingsLazy><BotMessagesSettings/></SettingsLazy>}
        {view === 'admin-ai-models' && user?.is_admin && <SettingsLazy><AIModelsAdminPanel/></SettingsLazy>}
        {view === 'admin-instagram' && user?.is_admin && <SettingsLazy><InstagramInboxSettings/></SettingsLazy>}
        {view === 'admin-groups' && user?.is_admin && <SettingsLazy><AdminGroupsSettings/></SettingsLazy>}
        {view === 'help' && <SettingsLazy><HelpCenter isAdmin={Boolean(user?.is_admin)}/></SettingsLazy>}

        <SheetPresence>{pendingGrantRevoke&&<div className="fixed inset-0 z-[190] flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center" onClick={()=>setPendingGrantRevoke(null)}><section data-mobile-sheet dir="rtl" className="w-full max-w-sm rounded-3xl border border-white/10 bg-dark-900 p-5 text-right shadow-2xl" onClick={event=>event.stopPropagation()}><span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-red-500/10 text-red-300"><Trash2 className="h-5 w-5"/></span><h2 className="mt-4 text-lg font-bold">لغو دسترسی؟</h2><p dir="auto" className="mt-2 text-sm leading-7 text-dark-300">دسترسی «{pendingGrantRevoke.name}» به کمد قطع می‌شود.</p><div className="mt-5 grid grid-cols-2 gap-2"><button className="min-h-11 rounded-xl bg-red-600 text-sm font-semibold text-white" onClick={()=>{const target=pendingGrantRevoke;setPendingGrantRevoke(null);useAppStore.getState().addToast('لغو دسترسی در پس‌زمینه شروع شد…','info');void revokeWorkspace.mutateAsync(target.userId).then(()=>useAppStore.getState().addToast('دسترسی لغو شد.','success')).catch((error:any)=>useAppStore.getState().addToast(error?.response?.data?.detail||'لغو دسترسی انجام نشد.','error'))}}>لغو دسترسی</button><button className="btn-secondary min-h-11" onClick={()=>setPendingGrantRevoke(null)}>بی‌خیال</button></div></section></div>}</SheetPresence>
        {confirmation && <div className="fixed inset-0 z-[180] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" onClick={() => setConfirmation(null)}><div className="w-full max-w-sm rounded-2xl border border-white/10 bg-dark-900 p-5" onClick={event=>event.stopPropagation()}><h2 className="text-lg font-bold">{confirmation==='all'?'خروج از همه دستگاه‌ها؟':'از این دستگاه خارج می‌شی؟'}</h2><p className="mt-2 text-sm text-dark-300">فایل‌ها و اطلاعات کمد حذف نمی‌شوند.</p><div className="mt-5 flex gap-2"><button className="flex-1 rounded-xl bg-red-500 px-4 py-2.5" onClick={() => confirmation==='all'?void logoutEverywhere():void logoutThisDevice()}>خروج</button><button className="btn-secondary flex-1" onClick={()=>setConfirmation(null)}>بی‌خیال</button></div></div></div>}
    </div></SettingsSectionContext.Provider>;
}

function SettingsLazy({children}:{children:React.ReactNode}) {
    return <Suspense fallback={<div className="space-y-3" aria-label="در حال بارگذاری بخش تنظیمات"><div className="h-28 animate-pulse rounded-2xl border border-white/[.06] bg-dark-900/55"/><div className="h-20 animate-pulse rounded-2xl border border-white/[.06] bg-dark-900/40"/></div>}>{children}</Suspense>;
}

function VideoActionColorSettings() {
    const color = useAppearance(state => state.prefs.videoActionColor) || '#ffffff';
    const choices = [
        ['#ffffff', 'سفید'], ['#ffbd59', 'کهربایی'], ['#ff7898', 'صورتی'],
        ['#bc9cff', 'یاسی'], ['#66c9ff', 'آبی'], ['#65e6c0', 'نعنایی'],
    ];
    return <div className="mt-4 grid max-w-sm grid-cols-6 items-center gap-y-2" role="group" aria-label="رنگ دکمه‌های ویدیو">
        {choices.map(([hex, title]) => <button key={hex} type="button" className="grid h-11 w-full place-items-center rounded-full"
            aria-pressed={color === hex} title={title} aria-label={title} onClick={() => updateAppearance({ videoActionColor: hex })}>
            <span className="grid h-8 w-8 place-items-center rounded-full border border-black/10 text-slate-950" style={{backgroundColor:hex}}>
                {color === hex && <Check size={18}/>}
            </span>
        </button>)}
        <label className="relative col-span-full flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl bg-white/[.06] px-3 text-xs">
            <span className="h-5 w-5 rounded-full border border-white/20" style={{backgroundColor:color}}/>
            رنگ دلخواه
            <input type="color" className="absolute inset-0 h-full w-full cursor-pointer opacity-0" value={color}
                onChange={event => updateAppearance({ videoActionColor: event.currentTarget.value })} />
        </label>
    </div>;
}

function viewTitle(view: SettingsView) { return ({ home:'تنظیمات', accounts:'حساب‌ها و کمدها', security:'ورود و امنیت', sessions:'مدیریت نشست‌ها', access:'دسترسی و اشتراک‌گذاری', storage:'فضای ذخیره‌سازی', files:'فایل‌ها و مقصدها', links:'لینک‌ها و پایش', appearance:'ظاهر برنامه', markdown:'مطالعه و Markdown', shortcuts:'میان‌برهای صفحه‌کلید', admin:'گزارش و سلامت', 'admin-users':'مدیریت کاربران', 'admin-groups':'مدیریت گروه‌ها', 'admin-messages':'پیام‌های ربات', 'admin-captions':'متن خروجی فایل‌ها', 'admin-ai-models':'مدل‌های هوش مصنوعی', 'admin-instagram':'دریافت از اینستاگرام', tags:'مدیریت تگ‌ها', transfers:'مرکز انتقال‌ها', tts:'متن و صدا', studio:'استودیوی رسانه', help:'راهنمای کمد' })[view]; }
function viewSubtitle(view: SettingsView) { return ({ home:'', accounts:'', security:'', sessions:'', access:'مشخص کن چه کسی کمدت را ببیند یا داخلش فایل ذخیره کند.', storage:'', files:'مقصد فایل‌های تازه و لینک‌ها را انتخاب کن.', links:'', appearance:'', markdown:'', shortcuts:'', admin:'', 'admin-users':'', 'admin-groups':'', 'admin-messages':'', 'admin-captions':'متن زیر فایل‌های خروجی را برای همه کاربران تنظیم کن.', 'admin-ai-models':'', 'admin-instagram':'', tags:'', transfers:'همه انتقال‌های فعال و اخیر را یکجا مدیریت کن.', tts:'', studio:'', help:'' })[view]; }
function normalizeTwoFactorCode(value: string) {
    return value.replace(/[۰-۹٠-٩]/g, digit => String('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩'.indexOf(digit)%10)).replace(/\D/g,'').slice(0,6);
}

function suspiciousEventReason(type: string) {
    return ({login_success:'ورود از دستگاه جدید',login_failed:'چند تلاش ناموفق برای ورود',vault_unlock_failed:'رمز نادرست گاوصندوق',public_link_password_failed:'رمز نادرست پیوند عمومی'} as Record<string,string>)[type] || 'علت دقیق ثبت نشده است.';
}
function securityEventLabel(type: string) { return ({ login_success:'ورود موفق به حساب', login_failed:'تلاش ناموفق برای ورود', credentials_updated:'تغییر اطلاعات ورود', two_factor_enabled:'فعال‌سازی تأیید دومرحله‌ای', two_factor_disabled:'غیرفعال‌سازی تأیید دومرحله‌ای', sessions_revoked_all:'خروج از همه نشست‌ها', sessions_revoked_others:'خروج از نشست‌های دیگر', session_revoked:'لغو یک نشست', public_link_created:'ساخت پیوند عمومی', public_link_revoked:'لغو پیوند عمومی', public_links_revoked:'لغو گروهی پیوندهای عمومی', public_link_unlocked:'باز شدن پیوند رمزدار', public_link_password_failed:'رمز اشتباه برای پیوند عمومی', public_view:'مشاهده پیوند عمومی', account_backup_restored:'بازیابی نسخه پشتیبان حساب', workspace_grant_updated:'تغییر دسترسی اشتراک‌گذاری', workspace_grant_revoked:'لغو دسترسی اشتراک‌گذاری', vault_password_updated:'تغییر رمز گاوصندوق', vault_unlocked:'باز شدن گاوصندوق', vault_unlock_failed:'رمز اشتباه گاوصندوق' } as Record<string,string>)[type] || 'رویداد امنیتی'; }
function permissionLabel(permission: 'owner' | Permission) { return permission === 'owner' ? 'کمد خودم' : permission === 'write' ? 'مشاهده و ذخیره' : 'فقط مشاهده'; }
function PermissionSelect({ value, onChange }:{ value:Permission; onChange:(value:Permission)=>void }) { return <CustomSelect label="نوع دسترسی" value={value} onChange={onChange} options={[{value:'read',label:'فقط مشاهده',icon:<Eye aria-hidden="true" className="h-4 w-4 shrink-0"/>},{value:'write',label:'مشاهده و ذخیره',icon:<Download aria-hidden="true" className="h-4 w-4 shrink-0"/>}]}/>; }
function SettingsLayoutPicker({value,onChange}:{value:SettingsHomeLayout;onChange:(value:SettingsHomeLayout)=>void}) {
    const options:Array<{value:SettingsHomeLayout;label:string;icon:React.ReactElement}>=[
        {value:'cards',label:'بزرگ',icon:<Grid2X2 size={16}/>},
        {value:'compact',label:'متوسط',icon:<LayoutGrid size={16}/>},
        {value:'list',label:'لیستی',icon:<List size={16}/>},
    ];
    return <CustomSelect ariaLabel="تنظیم نما" showCheck={false} className="w-32 shrink-0"
        value={value} onChange={onChange} options={options}/>;
}
function SettingsButton({icon,title,text,onClick,layout='cards'}:{icon:React.ReactElement;title:string;text?:string;onClick:()=>void;layout?:SettingsHomeLayout}) {
    const compact=layout==='compact';
    return <button data-setting={title} data-hint={text} onClick={onClick} title={compact&&text?`${title}؛ ${text}`:undefined} className={`settings-entry group flex h-full w-full min-w-0 overflow-hidden rounded-2xl border border-white/[.07] bg-dark-900/70 text-right transition hover:border-primary-400/25 hover:bg-primary-500/[.06] hover:shadow-lg hover:shadow-black/10 ${compact?'min-h-28 flex-col items-center justify-center gap-2 p-3 text-center':layout==='list'?'min-h-16 items-center gap-3 p-3':'min-h-24 items-center gap-3 p-4'}`}><span className={`flex shrink-0 items-center justify-center bg-primary-500/10 text-primary-300 transition group-hover:bg-primary-500/15 group-hover:text-primary-200 [&>svg]:h-5 [&>svg]:w-5 ${compact?'h-12 w-12 rounded-2xl':'h-11 w-11 rounded-2xl'}`}>{icon}</span><span className={`${compact?'w-full text-center':'min-w-0 flex-1'}`}><strong className={`block text-sm ${compact?'mx-auto line-clamp-2 text-center':''}`}>{title}</strong>{text&&<small className={`mt-1 min-w-0 text-dark-400 ${compact?'hidden':'block'} ${layout==='list'?'truncate':'line-clamp-2 leading-5'}`}>{text}</small>}</span>{!compact&&<ArrowRight className="h-4 w-4 shrink-0 rotate-180 text-dark-600 transition group-hover:translate-x-[-2px] group-hover:text-primary-300"/>}</button>;
}
function ProfileSummaryCard({user,title,edit}:{user?:User;title:string;edit:()=>void}) {
    return <button type="button" className="group flex min-h-24 min-w-0 items-center gap-4 p-4 text-right transition-colors hover:bg-white/[.05]" onClick={edit} aria-label="ویرایش نام و عکس پروفایل">
        <ProfileAvatar user={user} className="h-16 w-16 shrink-0 !rounded-full ring-2 ring-primary-300/35 ring-offset-2 ring-offset-dark-900"/>
        <span className="min-w-0 flex-1">
            <strong dir="auto" className="block truncate text-right text-base">{title}</strong>
            {user?.username&&<bdi dir="ltr" className="block truncate text-right text-xs text-dark-300">@{user.username}</bdi>}
        </span>
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary-500/10 text-primary-200 group-hover:bg-primary-500/20"><Pencil aria-hidden="true" size={19}/></span>
    </button>;
}
function StorageSummary({storage}:{storage?:StorageStats}) {
    const percent = storage && storage.limit>0 ? Math.min(100, storage.total_size/storage.limit*100) : null;
    return <div className="flex min-h-24 min-w-0 items-center gap-3 p-4">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-primary-500/10 text-primary-200"><HardDrive aria-hidden="true" size={23}/></span>
        <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
                <strong className="text-sm">فضای استفاده‌شده</strong>
                {storage&&<span className="text-xs text-dark-300">{toPersianDigits(String(storage.total_files))} فایل</span>}
            </div>
            {percent!==null&&<div role="progressbar" aria-label="فضای استفاده‌شده از سهمیه" aria-valuenow={Math.round(percent)} className="h-2 overflow-hidden rounded-full bg-white/[.09]"><div className="h-full rounded-full bg-primary-400" style={{width:percent+'%'}}/></div>}
            <div className="flex flex-wrap justify-between gap-1 text-xs text-dark-200">
                <span>{storage?toPersianDigits(formatFileSize(storage.total_size)):'…'}{storage&&storage.limit>0&&<> از {toPersianDigits(formatFileSize(storage.limit))}</>}</span>
                {percent!==null&&<strong className="text-primary-200">{Math.round(percent).toLocaleString('fa-IR')}٪</strong>}
            </div>
        </div>
    </div>;
}
function Card({id,group,className='',icon,title,subtitle,action,children}:{id?:string;group?:string;className?:string;icon:React.ReactElement;title:string;subtitle?:string;action?:React.ReactNode;children:React.ReactNode}) {
    const active=useContext(SettingsSectionContext);
    if(id&&active&&id!==active&&group!==active&&!id.startsWith(`${active}-`))return null;
    return <section id={id} className={`settings-card settings-surface settings-panel ${className}`}>
        <div className="settings-heading flex-wrap">
            <span>{icon}</span>
            <div className="min-w-0 flex-1"><h2 className="font-bold">{title}</h2>{subtitle&&<p className="mt-1 text-xs text-dark-400">{subtitle}</p>}</div>
            {action}
        </div>
        {children}
    </section>;
}

function BotUploadDrawerSettings({options}:{options:Array<{value:string;label:string}>}) {
    const [folderId,setFolderId]=useState<string>('default');
    const [message,setMessage]=useState('');
    useEffect(()=>{let active=true;void api.get<{folder_id:number|null}>('/accounts/bot-upload-drawer').then(({data})=>{if(active)setFolderId(data.folder_id==null?'default':String(data.folder_id))}).catch(()=>{if(active)setMessage('دریافت محل ذخیرهٔ ربات انجام نشد.')});return()=>{active=false}},[]);
    const save=async(value:string)=>{try{const {data}=await api.put<{folder_id:number|null}>('/accounts/bot-upload-drawer',{folder_id:value==='default'?null:Number(value)});setFolderId(data.folder_id==null?'default':String(data.folder_id));setMessage('محل ذخیرهٔ ارسال‌های بعدی ربات تنظیم شد.')}catch(error:any){setMessage(error?.response?.data?.detail||'تنظیم محل ذخیرهٔ ربات انجام نشد.')}};
    return <Card id="files-bot-drawer" group="files-storage" className="md:mt-4" icon={<MessageSquareText/>} title="محل ذخیرهٔ بعدی در ربات" subtitle="برای ارسال‌های بعدی به ربات، یک کشؤ ثابت انتخاب کن. این انتخاب بر مقصدهای نوع فایل اولویت دارد."><CustomSelect searchable className="mt-3" value={folderId} onChange={value=>void save(value)} options={[{value:'default',label:'پیروی از تنظیمات فایل‌های تازه'},...options.filter(option=>option.value!=='default')]}/>{message&&<p className="mt-2 text-xs text-dark-400">{message}</p>}</Card>;
}

const storageDestinationSections = ['files-root','files-incoming','files-bot-drawer','files-links'];

function settingsSectionLinks(view:SettingsView,canUseMonitors=false,admin=false,desktop=false):Array<{id:string;label:string}>{
    const sections:Partial<Record<SettingsView,Array<{id:string;label:string}>>>={
        accounts:[{id:'accounts-overview',label:'حساب‌ها'},{id:'accounts-spaces',label:'کمدها'},{id:'accounts-profile',label:'پروفایل'},{id:'accounts-backup',label:'پشتیبان'}],
        sessions:[{id:'sessions-active',label:'نشست‌ها'},{id:'sessions-events',label:'رویدادهای امنیتی'},{id:'sessions-shares',label:'پیوندهای عمومی'}],
        security:[{id:'security-login',label:'ورود'},{id:'security-2fa',label:'تأیید دومرحله‌ای'},{id:'security-vault',label:'گاوصندوق'},{id:'security-api',label:'کلید API'}],
        access:[{id:'access-workspaces',label:'کمدهای در دسترس'},{id:'access-sharing',label:'اشتراک‌گذاری'},{id:'sessions-shares',label:'پیوندهای عمومی'}],
        files:desktop?[{id:'files-storage',label:'مقصدهای ذخیره'},{id:'files-destinations',label:'مقصدهای ارسال'}]:[{id:'files-root',label:'نمایش فایل‌ها'},{id:'files-incoming',label:'فایل‌های تازه'},{id:'files-bot-drawer',label:'محل ذخیرهٔ ربات'},{id:'files-links',label:'مقصد لینک‌ها'},{id:'files-destinations',label:'مقصدهای ارسال'}],
        links:[...(canUseMonitors?[{id:'links-monitors',label:'پایش منابع'}]:[]),{id:'links-caption',label:'توضیحات لینک'},{id:'links-history',label:'گزارش افزودن'},...(admin?[{id:'links-automation',label:'دریافت و خودکارسازی'}]:[])],
        storage:[{id:'storage-overview',label:'نمای کلی'},{id:'storage-channel',label:'فضای شخصی'},...(!desktop?[{id:'storage-delete',label:'حذف فایل'}]:[]) ],
        appearance:[{id:'appearance-surface',label:'پوسته برنامه'},{id:'appearance-color',label:'رنگ کمد'},{id:'appearance-dock',label:'نوار پایین'},{id:'appearance-quick',label:'دسترسی سریع'},{id:'appearance-display',label:'نمایش و چیدمان'},{id:'appearance-video-actions',label:'رنگ دکمه‌های ویدیو'},{id:'appearance-chat',label:'ظاهر چت'},...(admin?[{id:'appearance-defaults',label:'ظاهر پیش‌فرض کاربران'}]:[])],
        tags:[{id:'tags-library',label:'تگ‌های من'},{id:'tags-discovered',label:'شناسایی‌شده'},{id:'tags-captions',label:'تگ‌های توضیحات'},{id:'tags-exclusions',label:'استثناهای خودکار'}],
        admin:[{id:'admin-summary',label:'گزارش کلی'},{id:'admin-health',label:'سلامت سرویس‌ها'}],
        'admin-users':[{id:'admin-users-pending',label:'درخواست‌ها'},{id:'admin-add',label:'افزودن کاربر'},{id:'admin-users-active',label:'فعال‌ها'},{id:'admin-users-disabled',label:'غیرفعال‌ها'},{id:'admin-activity',label:'مصرف و دانلودها'}],
    };
    return sections[view]||[];
}
function PublicSharesPanel(){
    const {data:shares=[],isLoading,isError}=usePublicShares();
    const revoke=useRevokePublicShares();
    const addToast=useAppStore(state=>state.addToast);
    const [selected,setSelected]=useState<number[]>([]);
    const [confirmIds,setConfirmIds]=useState<number[]|null>(null);
    const [query,setQuery]=useState('');
    const filtered=shares.filter(item=>`${item.file_name} ${item.public_hash}`.toLocaleLowerCase('fa').includes(query.trim().toLocaleLowerCase('fa')));

    useEffect(()=>setSelected(current=>current.filter(id=>shares.some(item=>item.file_id===id))),[shares]);
    const allSelected=filtered.length>0&&filtered.every(item=>selected.includes(item.file_id));
    const toggle=(id:number)=>setSelected(current=>current.includes(id)?current.filter(item=>item!==id):[...current,id]);
    const link=(item:PublicShareItem)=>`${window.location.origin}/s/${item.public_hash}`;
    const copy=async(item:PublicShareItem)=>{try{await navigator.clipboard.writeText(link(item));addToast('پیوند کپی شد.','success')}catch{addToast('کپی پیوند انجام نشد.','error')}};
    const applyRevoke=()=>{if(!confirmIds?.length)return;const ids=[...confirmIds];setConfirmIds(null);addToast('لغو پیوندها در پس‌زمینه شروع شد…','info');void revoke.mutateAsync(ids).then(result=>{if(!result.revoked)throw new Error('این پیوند قبلاً لغو شده یا متعلق به کمد دیگری است.');setSelected(current=>current.filter(id=>!result.file_ids.includes(id)));addToast(`${result.revoked.toLocaleString('fa-IR')} پیوند لغو شد.`,'success')}).catch((error:any)=>addToast(error?.response?.data?.detail||error?.message||'لغو پیوندها انجام نشد.','error'))};
    const typeIcon: Record<string, typeof Package> = { audio: AudioLines, video: Film, image: Image, text: FileText, document: FileStack };
    return <Card id="sessions-shares" icon={<Globe2/>} title="پیوندهای عمومی" subtitle="پیوندهای فعال، میزان استفاده و دسترسی هر فایل را یکجا مدیریت کن.">
        <input value={query} onChange={event=>setQuery(event.target.value)} className="input mt-4 w-full" aria-label="جست‌وجوی پیوندهای عمومی" placeholder="جست‌وجو با نام فایل یا شناسهٔ پیوند"/>
        <div className="mt-3 flex flex-wrap items-center gap-2">
            <button disabled={!filtered.length} onClick={()=>setSelected(current=>allSelected?current.filter(id=>!filtered.some(item=>item.file_id===id)):[...new Set([...current,...filtered.map(item=>item.file_id)])])} className={`inline-flex min-h-10 items-center gap-2 rounded-xl border px-3 text-xs font-semibold transition disabled:opacity-40 ${allSelected?'border-primary-400/35 bg-primary-500/15 text-primary-100':'border-primary-400/20 bg-primary-500/10 text-primary-100 hover:bg-primary-500/15'}`}><Check className="h-4 w-4"/>{allSelected?'برداشتن انتخاب':'انتخاب همه'}</button>
            {selected.length>0&&<button onClick={()=>setConfirmIds(selected)} className="flex min-h-10 items-center gap-2 rounded-xl bg-red-500/10 px-3 text-xs font-semibold text-red-300"><Trash2 className="h-4 w-4"/>لغو {selected.length.toLocaleString('fa-IR')} پیوند</button>}
            <span className="mr-auto rounded-xl bg-white/[.05] px-3 py-2 text-[11px] text-dark-400">{shares.length.toLocaleString('fa-IR')} پیوند</span>
        </div>
        <div className="mt-3 space-y-2">
            {isLoading&&<p className="py-10 text-center text-sm text-dark-500">در حال دریافت پیوندها…</p>}
            {isError&&<p className="rounded-xl bg-red-500/10 px-3 py-3 text-sm text-red-300">دریافت پیوندهای عمومی انجام نشد.</p>}
            {!isLoading&&!isError&&!shares.length&&<div className="rounded-2xl border border-dashed border-white/10 py-10 text-center"><Globe2 className="mx-auto h-8 w-8 text-dark-600"/><p className="mt-3 text-sm text-dark-400">فعلاً پیوند عمومی فعالی نداری.</p></div>}
            {!isLoading&&!isError&&shares.length>0&&!filtered.length&&<p className="py-8 text-center text-sm text-dark-400">پیوندی با این عبارت پیدا نشد.</p>}
            {filtered.map(item=>{const Icon = typeIcon[item.file_type] ?? Package; const exhausted=Boolean(item.view_limit&&item.view_count>=item.view_limit);return <div key={item.file_id} className={`rounded-2xl border p-3 transition ${selected.includes(item.file_id)?'border-primary-400/35 bg-primary-500/[.08]':'border-white/[.06] bg-dark-800/45'}`}>
                <div className="flex flex-wrap items-center gap-3">
                    <button onClick={()=>toggle(item.file_id)} role="checkbox" aria-checked={selected.includes(item.file_id)} className={`flex h-8 w-8 shrink-0 items-center justify-center selection-box border transition ${selected.includes(item.file_id)?'border-primary-400 bg-primary-500/15 text-primary-200':'border-dark-400 text-transparent hover:border-primary-400/50'}`} aria-label={`انتخاب ${item.file_name}`}><Check className="h-4 w-4"/></button>
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/[.05] text-lg"><Icon aria-hidden="true" className="h-4 w-4 text-primary-300"/></span>
                    <div className="min-w-0 flex-1"><strong dir="auto" className="block truncate text-sm text-right">{item.file_name}</strong><p className="mt-1 text-[10px] text-dark-500">{formatFileSize(item.file_size)} · {item.view_count.toLocaleString('fa-IR')}{item.view_limit?` از ${item.view_limit.toLocaleString('fa-IR')}`:''} مشاهده</p></div>
                    <div className="mr-auto flex shrink-0 items-center gap-1 max-sm:w-full max-sm:justify-end max-sm:border-t max-sm:border-white/[.05] max-sm:pt-2"><button onClick={()=>void copy(item)} className="btn-icon h-9 w-9 text-primary-200" title="کپی پیوند"><Copy className="h-4 w-4"/></button><a href={link(item)} target="_blank" rel="noopener noreferrer" className="btn-icon h-9 w-9 text-primary-200" title="بازکردن پیوند"><ExternalLink className="h-4 w-4"/></a><button onClick={()=>setConfirmIds([item.file_id])} className="btn-icon h-9 w-9 text-red-300" title="لغو پیوند"><Trash2 className="h-4 w-4"/></button></div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5 text-[9px] sm:pr-11">
                    <span className={`rounded-lg px-2 py-1 ${item.expired||exhausted?'bg-red-500/10 text-red-300':'bg-emerald-500/10 text-emerald-300'}`}>{item.expired?'منقضی‌شده':exhausted?'سقف مشاهده پر شده':'فعال'}</span>
                    <span className="rounded-lg bg-white/[.05] px-2 py-1 text-dark-400">{item.password_protected ? <><LockKeyhole aria-hidden="true" className="me-1 inline h-3 w-3"/>رمزدار</> : 'بدون رمز'}</span>
                    <span className="rounded-lg bg-white/[.05] px-2 py-1 text-dark-400">{item.allow_download?'دانلود مجاز':'فقط مشاهده'}</span>
                    {item.expires_at&&<span className="rounded-lg bg-white/[.05] px-2 py-1 text-dark-400">انقضا: {formatPersianDate(item.expires_at)}</span>}
                </div>
            </div>})}
        </div>
        {confirmIds&&<div className="mt-4 rounded-2xl border border-red-400/20 bg-red-500/[.07] p-3"><p className="text-sm text-red-100">پیوند {confirmIds.length.toLocaleString('fa-IR')} فایل فوراً از دسترس خارج شود؟ خود فایل‌ها حذف نمی‌شوند.</p><div className="mt-3 grid grid-cols-2 gap-2"><button disabled={revoke.isPending} onClick={()=>setConfirmIds(null)} className="btn-secondary min-h-10">انصراف</button><button disabled={revoke.isPending} onClick={()=>void applyRevoke()} className="min-h-10 rounded-xl bg-red-500 px-3 text-sm font-semibold text-white disabled:opacity-50">{revoke.isPending?'در حال لغو…':'لغو پیوند'}</button></div></div>}
    </Card>;
}
function ServiceHealthCard({service}:{service:{label:string;status:'healthy'|'warning'|'error'|'disabled';message:string;queued:number;active:number;latency_ms?:number|null}}){
    const palette=service.status==='healthy'?'bg-emerald-400':service.status==='warning'?'bg-amber-400':service.status==='error'?'bg-red-400':'bg-dark-600';
    const label={healthy:'سالم',warning:'نیاز به بررسی',error:'خطا',disabled:'غیرفعال'}[service.status];
    return <article className="flex min-w-0 flex-col rounded-2xl border border-white/10 bg-dark-900/50 p-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-sm">{service.label}</strong>
            <span className="inline-flex items-center gap-2 rounded-full bg-white/5 px-3 py-1 text-xs">
                <span className={`h-2 w-2 rounded-full ${palette}`}/>{label}
            </span>
        </header>
        <p className="my-3 flex-1 text-xs leading-6 text-dark-300 [overflow-wrap:anywhere]">{toPersianDigits(service.message)}</p>
        {service.status!=='disabled'&&<dl className="flex justify-between gap-2 border-t border-white/10 pt-3 text-xs">
            <div><dt className="text-dark-400">فعال</dt><dd className="mt-1 font-bold">{service.active.toLocaleString('fa-IR')}</dd></div>
            <div><dt className="text-dark-400">در صف</dt><dd className="mt-1 font-bold">{service.queued.toLocaleString('fa-IR')}</dd></div>
            {service.latency_ms!=null&&<div><dt className="text-dark-400">زمان پاسخ</dt><dd className="mt-1 font-bold">{service.latency_ms.toLocaleString('fa-IR')} میلی‌ثانیه</dd></div>}
        </dl>}
    </article>;
}
function ThemeColorControl(){
    const notionYar = useAppearance(state => state.prefs.design === 'notionyar');
    const [value,setValue]=useState(()=>notionYar
        ? useAppearance.getState().prefs.colors.global || getComputedStyle(document.documentElement).getPropertyValue('--ny-button-color').trim() || '#295de2'
        : localStorage.getItem('komod-custom-color') || '#A855F7');
    const [name,setName]=useState('');
    const [open,setOpen]=useState(false);
    const [editingColor,setEditingColor]=useState<string|null>(null);
    const [colorMenu,setColorMenu]=useState<string|null>(null);
    const [saved,setSaved]=useState<SavedColor[]>(()=>{try{return (JSON.parse(localStorage.getItem('komod-saved-colors')||'[]') as Array<string|SavedColor>).map((item,index)=>typeof item==='string'?{color:item,name:`رنگ ${index+1}`}:item)}catch{return[]}});
    const [hsl,setHsl]=useState(()=>hexToHsl(value));
    const normalized=()=>{const color=value.trim().startsWith('#')?value.trim():`#${value.trim()}`;return /^#[0-9a-f]{6}$/i.test(color)?color.toUpperCase():null};
    const applyColor=(color:string)=>{setValue(color);setHsl(hexToHsl(color));
        if(notionYar) setAccent('global',color);
        else {localStorage.setItem('komod-color-theme','custom');applyCustomTheme(color)}
    };
    const apply=()=>{const color=normalized();if(!color)return;applyColor(color)};
    const changeHsl=(part:0|1|2,next:number)=>{const updated:[number,number,number]=[...hsl] as [number,number,number];updated[part]=next;setHsl(updated);applyColor(hslToHex(...updated))};
    const save=()=>{const color=normalized();if(!color)return;apply();const next=[{color,name:name.trim()||`رنگ ${saved.length+1}`},...saved.filter(item=>item.color.toLowerCase()!==color.toLowerCase()&&item.color.toLowerCase()!==editingColor?.toLowerCase())].slice(0,12);setSaved(next);localStorage.setItem('komod-saved-colors',JSON.stringify(next));window.dispatchEvent(new Event(quickAccessChanged));setName('');setEditingColor(null)};
    const startFresh=()=>{setEditingColor(null);setName('');setColorMenu(null);setOpen(true)};
    const edit=(item:SavedColor)=>{setEditingColor(item.color);setValue(item.color);setHsl(hexToHsl(item.color));setName(item.name);setColorMenu(null);setOpen(true)};
    const remove=(color:string)=>{const next=saved.filter(item=>item.color!==color);setSaved(next);localStorage.setItem('komod-saved-colors',JSON.stringify(next));window.dispatchEvent(new Event(quickAccessChanged));setColorMenu(null);if(editingColor===color)startFresh()};
    return <div className="mt-4 space-y-3">
        {saved.length>0&&<div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{saved.map(item=><div key={`${item.color}-${item.name}`} className="relative flex min-w-0 items-center gap-2 rounded-xl border border-white/[.07] bg-white/[.04] p-2"><button className="h-8 w-8 shrink-0 rounded-lg border border-white/15" style={{backgroundColor:item.color}} onClick={()=>applyColor(item.color)} aria-label={`انتخاب ${item.name}`}/><button type="button" onClick={()=>applyColor(item.color)} className="min-w-0 flex-1 truncate text-right text-xs" title={item.name}>{item.name}</button><button className="btn-icon h-7 w-7 shrink-0" onClick={()=>setColorMenu(current=>current===item.color?null:item.color)} aria-label="گزینه‌های رنگ"><MoreVertical className="h-3.5 w-3.5"/></button>{colorMenu===item.color&&<div className="absolute left-2 top-10 z-30 w-32 rounded-xl border border-white/10 bg-dark-950 p-1 shadow-2xl"><button className="context-menu-item w-full text-xs" onClick={()=>edit(item)}><Pencil className="h-3.5 w-3.5"/>ویرایش</button><button className="context-menu-item w-full text-xs text-red-300" onClick={()=>remove(item.color)}><Trash2 className="h-3.5 w-3.5"/>حذف</button></div>}</div>)}</div>}
        <button type="button" aria-expanded={open} onClick={()=>{if(open)setOpen(false);else startFresh()}} className={`flex min-h-11 w-full items-center justify-between rounded-xl border px-3 text-sm transition ${open?'border-primary-400/30 bg-primary-500/10 text-primary-100':'border-white/[.08] bg-dark-800/60 text-dark-300'}`}><span className="flex items-center gap-2"><Palette className="h-4 w-4"/>{editingColor?'ویرایش رنگ':'رنگ سفارشی تازه'}</span><ChevronDown aria-hidden="true" className={`h-4 w-4 transition-transform ${open?'rotate-180':''}`}/></button>
        {open&&<div className="rounded-2xl border border-primary-400/20 bg-primary-500/[.05] p-3"><div className="mb-3 flex items-center justify-between"><strong className="text-xs">{editingColor?'ویرایش رنگ ذخیره‌شده':'ساخت رنگ تازه'}</strong>{editingColor&&<button type="button" className="text-xs text-dark-400 hover:text-white" onClick={()=>{setEditingColor(null);setName('')}}>لغو ویرایش</button>}</div><div className="grid gap-3 md:grid-cols-[7rem_1fr]"><div className="flex min-h-28 items-center justify-center rounded-2xl border border-white/10 shadow-inner" style={{backgroundColor:/^#[0-9a-f]{6}$/i.test(value)?value:'#A855F7'}}><Palette className="h-8 w-8 text-white drop-shadow-lg"/></div><div className="space-y-2"><ColorRange label="فام" value={hsl[0]} max={360} onChange={next=>changeHsl(0,next)} gradient="linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)"/><ColorRange label="اشباع" value={hsl[1]} max={100} onChange={next=>changeHsl(1,next)} gradient={`linear-gradient(90deg,hsl(${hsl[0]} 0% ${hsl[2]}%),hsl(${hsl[0]} 100% ${hsl[2]}%))`}/><ColorRange label="روشنایی" value={hsl[2]} max={100} onChange={next=>changeHsl(2,next)} gradient={`linear-gradient(90deg,#000,hsl(${hsl[0]} ${hsl[1]}% 50%),#fff)`}/></div></div><div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]"><input dir="ltr" value={value} onChange={event=>setValue(event.target.value.toUpperCase())} onBlur={apply} onKeyDown={event=>{if(event.key==='Enter')apply()}} className="input min-w-0 text-left font-mono uppercase" maxLength={7} placeholder="کد هگز؛ مثل #A855F7" aria-label="کد هگز رنگ"/><input value={name} onChange={event=>setName(event.target.value)} className="input min-w-0" placeholder="نام رنگ؛ مثلاً بنفش شب"/><button onClick={save} className="btn-primary min-h-11 px-4">ذخیره رنگ</button></div></div>}
    </div>
}
function ColorRange({label,value,max,onChange,gradient}:{label:string;value:number;max:number;onChange:(value:number)=>void;gradient:string}){return <label className="grid grid-cols-[4rem_1fr_2.5rem] items-center gap-2 text-xs text-dark-300"><span>{label}</span><input dir="ltr" type="range" min="0" max={max} value={value} onChange={event=>onChange(Number(event.target.value))} className="h-2 w-full cursor-pointer appearance-none rounded-full accent-primary-500 [direction:ltr]" style={{background:gradient}}/><span dir="ltr" className="text-left font-mono text-[10px]">{Math.round(value).toLocaleString('fa-IR')}</span></label>}
function hexToHsl(hex:string):[number,number,number]{const match=/^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex);if(!match)return[270,91,65];const r=parseInt(match[1],16)/255,g=parseInt(match[2],16)/255,b=parseInt(match[3],16)/255;const max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;let h=0;if(delta){if(max===r)h=60*(((g-b)/delta)%6);else if(max===g)h=60*((b-r)/delta+2);else h=60*((r-g)/delta+4)}if(h<0)h+=360;const l=(max+min)/2;const s=delta?delta/(1-Math.abs(2*l-1)):0;return[Math.round(h),Math.round(s*100),Math.round(l*100)]}
function hslToHex(h:number,s:number,l:number){s/=100;l/=100;const c=(1-Math.abs(2*l-1))*s,x=c*(1-Math.abs((h/60)%2-1)),m=l-c/2;let r=0,g=0,b=0;if(h<60)[r,g,b]=[c,x,0];else if(h<120)[r,g,b]=[x,c,0];else if(h<180)[r,g,b]=[0,c,x];else if(h<240)[r,g,b]=[0,x,c];else if(h<300)[r,g,b]=[x,0,c];else[r,g,b]=[c,0,x];return'#'+[r,g,b].map(value=>Math.round((value+m)*255).toString(16).padStart(2,'0')).join('').toUpperCase()}
const storageTypes = {
    audio:{label:'صدا',icon:AudioLines,bar:'bg-fuchsia-500',ink:'text-fuchsia-600 dark:text-fuchsia-300'},
    video:{label:'ویدیو',icon:Film,bar:'bg-violet-500',ink:'text-violet-600 dark:text-violet-300'},
    image:{label:'عکس',icon:Image,bar:'bg-emerald-500',ink:'text-emerald-600 dark:text-emerald-300'},
    text:{label:'متن',icon:FileText,bar:'bg-sky-500',ink:'text-sky-600 dark:text-sky-300'},
    document:{label:'فایل',icon:FileStack,bar:'bg-amber-500',ink:'text-amber-600 dark:text-amber-300'},
};

function StorageOverview({storage}:{storage:StorageStats}) {
    const [hover,setHover]=useState<string|null>(null);
    const [selected,setSelected]=useState<string|null>(null);
    const active = hover ?? selected;
    let start = -Math.PI / 2;
    const rows = [...storage.by_type].sort((a,b)=>b.size-a.size).map(row=>{
        const ratio=storage.total_size ? row.size/storage.total_size : 0;
        const end=start+ratio*2*Math.PI;
        const point=(angle:number)=>[110+92*Math.cos(angle),110+92*Math.sin(angle)].join(' ');
        const path = ratio===1 ? 'M110 18a92 92 0 1 1 0 184a92 92 0 1 1 0 -184'
            : `M110 110 L${point(start)} A92 92 0 ${ratio>.5?1:0} 1 ${point(end)} Z`;
        const middle = (start+end)/2;
        start=end;
        const percent = ratio>0&&ratio<.001?'کمتر از ۰٫۱٪':ratio.toLocaleString('fa-IR',{style:'percent',maximumFractionDigits:1});
        return {...row,...(storageTypes[row.type]||{label:'سایر',icon:Package,bar:'bg-primary-500',ink:'text-primary-300'}),ratio,path,middle,percent};
    });
    const toggle = (type:string)=>setSelected(value=>value===type?null:type);
    return <Card id="storage-overview" className="mb-4" icon={<HardDrive/>} title="فضای کمد" subtitle={`${storage.total_files.toLocaleString('fa-IR')} فایل`}>
        <div className="mt-4 flex items-center justify-between gap-2">
            <span className="text-sm text-dark-300">حجم مصرف‌شده</span>
            <strong className="text-lg">{formatFileSize(storage.total_size)}</strong>
        </div>
        {storage.total_size>0 ? <div className="mt-2 grid items-center gap-x-6 sm:grid-cols-[minmax(10rem,35%)_1fr]">
            <svg viewBox="0 0 220 228" className="mx-auto w-full max-w-64 drop-shadow-lg" role="img" aria-label="سهم هر نوع فایل از فضای مصرف‌شده" onMouseLeave={()=>setHover(null)}>
                <defs>
                    <linearGradient id="storage-sheen" gradientUnits="userSpaceOnUse" x1="70" x2="140" y1="14" y2="205">
                        <stop stopColor="white" stopOpacity=".25"/>
                        <stop offset=".48" stopColor="white" stopOpacity=".03"/>
                        <stop offset="1" stopOpacity=".14"/>
                    </linearGradient>
                </defs>
                {rows.filter(row=>row.ratio>0).map(({type,path,ink})=>
                    <path key={type} d={path} transform="translate(0 8)" className={ink} fill="currentColor" style={{filter:'brightness(.62)'}}/>)}
                {rows.filter(row=>row.ratio>0).sort((a,b)=>Number(a.type===active)-Number(b.type===active)).map(({type,ratio,path,middle,ink,label,percent,size})=>{
                    const raised=active===type;
                    const radius=ratio===1?0:60;
                    return <g key={type} className={`cursor-pointer ${ink}`} onMouseEnter={()=>setHover(type)} onClick={()=>toggle(type)}>
                        <title>{label} · {formatFileSize(size)} · {percent}</title>
                        <path d={path} fill="transparent"/>
                        <g className="motion-safe:transition-transform motion-safe:duration-200"
                            style={{transform:raised?`translate(${ratio===1?0:9*Math.cos(middle)}px,${ratio===1?-8:8*Math.sin(middle)-5}px)`:'none',
                                filter:raised?'drop-shadow(0 6px 4px rgb(0 0 0 / .28))':active?'brightness(.85)':'none'}}>
                            <path d={path} fill="currentColor"/>
                            <path d={path} fill="url(#storage-sheen)" stroke="rgb(var(--dark-900))" strokeWidth="1.5" strokeLinejoin="round"/>
                            {ratio>=.1&&<text x={110+radius*Math.cos(middle)} y={110+radius*Math.sin(middle)} textAnchor="middle" dominantBaseline="central"
                                fontSize="12" fontWeight="bold" fill="white" stroke="rgb(0 0 0 / .36)" strokeWidth="2" paintOrder="stroke">
                                {ratio.toLocaleString('fa-IR',{style:'percent'})}
                            </text>}
                        </g>
                    </g>;
                })}
            </svg>
            <div className="min-w-0" onMouseLeave={()=>setHover(null)}>
                {rows.map(({type,label,icon:Icon,ink,count,size,percent})=><button key={type} type="button"
                    aria-pressed={selected===type} onClick={()=>toggle(type)} onMouseEnter={()=>setHover(type)}
                    onFocus={()=>setHover(type)} onBlur={()=>setHover(null)}
                    className={`flex min-h-12 w-full items-center gap-2 rounded-xl px-2 text-right text-xs sm:text-sm ${active===type?'bg-primary-500/10':''}`}>
                    <Icon aria-hidden="true" className={`h-4 w-4 shrink-0 ${ink}`}/>
                    <span className="min-w-0 flex-1">{label} <small className="text-dark-400">({count.toLocaleString('fa-IR')})</small></span>
                    <span>{formatFileSize(size)}</span><strong className="min-w-12 text-left tabular-nums">{percent}</strong>
                </button>)}
            </div>
        </div>:<p className="mt-3 text-sm text-dark-400">هنوز فضایی مصرف نشده است.</p>}
    </Card>;
}
function AdminStat({label,value,total,icon}:{label:string;value:string;total?:string;icon:React.ReactElement}) {
    return <div className="flex min-w-0 flex-wrap items-center gap-3 border-b border-white/10 py-4">
        <span className="grid h-11 w-11 place-items-center rounded-xl bg-primary-500/10 text-primary-300">{icon}</span>
        <div className="min-w-0 flex-1 text-sm font-semibold">{label}
            {total&&<small className="mt-1 block text-sm font-normal text-dark-300">در مجموع {total}</small>}
        </div>
        <div className="text-left">
            <strong className="block text-xl tabular-nums">{value}</strong>
            {total&&<span className="text-sm text-dark-300">امروز</span>}
        </div>
    </div>;
}
function AdminRow({item,onSave,onQuota,onMonitorAccess,onRoomAccess,onToggle,onReject}:{item:AdminUser;onSave:(name:string|null)=>Promise<unknown>;onQuota:(daily:number,maxChars:number,sttDaily:number,sttMaxSeconds:number,linkHourly:number,linkDaily:number,linkMonthly:number)=>Promise<unknown>;onMonitorAccess:(enabled:boolean)=>Promise<unknown>;onRoomAccess:(enabled:boolean)=>Promise<unknown>;onToggle:()=>Promise<unknown>;onReject:()=>Promise<unknown>}) {
    const standalone=item.telegram_id<0;
    const fullTelegramName = [item.first_name, item.last_name].filter(Boolean).join(' ');
    const telegramName = standalone ? (item.login_username || 'حساب مستقل') : fullTelegramName || (item.username ? `@${item.username}` : 'کاربر کمد');
    const initial = item.display_name || telegramName;
    const savedAlias = item.display_name || '';
    const [name,setName]=useState(item.display_name || ''); const [saving,setSaving]=useState(false);
    useEffect(()=>setName(item.display_name||''),[item.display_name]);
    const [daily,setDaily]=useState(item.tts_daily_limit||0); const [maxChars,setMaxChars]=useState(item.tts_max_chars||200000); const [sttDaily,setSttDaily]=useState(item.stt_daily_limit||0); const [sttMaxSeconds,setSttMaxSeconds]=useState(item.stt_max_seconds||0); const [linkHourly,setLinkHourly]=useState(item.link_hourly_limit||0); const [linkDaily,setLinkDaily]=useState(item.link_daily_limit||0); const [linkMonthly,setLinkMonthly]=useState(item.link_monthly_limit||0); const [quotaSaving,setQuotaSaving]=useState(false); const [monitorSaving,setMonitorSaving]=useState(false); const [roomSaving,setRoomSaving]=useState(false); const [detailsOpen,setDetailsOpen]=useState(false); const [rejectConfirm,setRejectConfirm]=useState(false); const [rejecting,setRejecting]=useState(false);
    const save = async () => { const next=name.trim()||null;if(next===(item.display_name||null))return;setSaving(true);try{await onSave(next)}finally{setSaving(false)} };
    if(standalone&&!item.is_active)return <article className="rounded-2xl border border-amber-400/20 bg-gradient-to-bl from-amber-500/[.07] to-dark-800/45 p-4"><div className="flex items-start gap-3"><span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-500/10 text-lg font-black text-amber-200">{avatarInitial(initial)}</span><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><strong dir="auto" className="truncate text-sm text-right">{initial}</strong><span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200">منتظر تأیید</span></div>{item.display_name && item.login_username && <p className="mt-1 truncate text-right text-xs text-dark-400">نام کاربری: <bdi dir="ltr" className="inline-block max-w-full truncate align-bottom">{item.login_username}</bdi></p>}<p className="mt-1 text-[10px] text-dark-500">حساب مستقل · درخواست دسترسی تازه</p></div></div>{rejectConfirm?<div className="mt-4 rounded-xl border border-red-400/15 bg-red-500/[.06] p-3"><p className="text-xs leading-6 text-red-100">این درخواست و نام کاربری رزروشده حذف شود؟ کاربر می‌تواند بعداً دوباره ثبت‌نام کند.</p><div className="mt-3 grid grid-cols-2 gap-2"><button disabled={rejecting} onClick={async()=>{setRejecting(true);try{await onReject()}finally{setRejecting(false)}}} className="min-h-10 rounded-xl bg-red-600 text-xs font-semibold text-white disabled:opacity-50">{rejecting?'در حال رد…':'بله، رد شود'}</button><button disabled={rejecting} onClick={()=>setRejectConfirm(false)} className="btn-secondary min-h-10 text-xs">انصراف</button></div></div>:<div className="mt-4 grid grid-cols-2 gap-2"><button disabled={saving} onClick={async()=>{setSaving(true);try{await onToggle()}finally{setSaving(false)}}} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-emerald-500 text-xs font-semibold text-white disabled:opacity-50"><Check className="h-4 w-4"/>{saving?'در حال تأیید…':'تأیید و اجازه'}</button><button disabled={saving} onClick={()=>setRejectConfirm(true)} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-red-400/20 bg-red-500/[.08] text-xs font-semibold text-red-200"><X className="h-4 w-4"/>رد درخواست</button></div>}</article>;
    return <article className={`rounded-2xl border p-4 ${standalone&&!item.is_active?'border-amber-400/25 bg-amber-500/[.045]':'border-white/[.07] bg-dark-800/45'}`}><div className="flex items-start gap-3"><span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary-500/12 text-lg font-black text-primary-200">{avatarInitial(initial)}</span><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><strong dir="auto" className="min-w-0 truncate text-sm text-right">{initial}</strong><span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${item.is_active?'bg-emerald-500/10 text-emerald-300':standalone?'bg-amber-500/10 text-amber-300':'bg-red-500/10 text-red-300'}`}>{item.is_active?'فعال':standalone?'منتظر تأیید':'غیرفعال'}</span>{standalone&&<span className="shrink-0 rounded-full bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-300">بدون تلگرام</span>}</div>{!standalone && fullTelegramName && fullTelegramName !== initial && <p dir="auto" className="mt-1 truncate text-right text-xs text-dark-400">{fullTelegramName}</p>}{!standalone && <p className="mt-1 truncate text-right text-xs text-dark-500">{item.username && initial !== `@${item.username}` && initial !== item.username && <><bdi dir="ltr" className="inline-block max-w-full truncate align-bottom">@{item.username}</bdi> · </>}شناسه: <bdi dir="ltr" className="inline-block">{item.telegram_id}</bdi></p>}{standalone && item.display_name && item.login_username && <p className="mt-1 truncate text-right text-xs text-dark-500">نام کاربری: <bdi dir="ltr" className="inline-block max-w-full truncate align-bottom">{item.login_username}</bdi></p>}</div></div>{standalone&&!item.is_active&&<button type="button" onClick={()=>void onToggle()} className="mt-3 min-h-10 w-full rounded-xl bg-emerald-500/15 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25">تأیید و فعال‌کردن حساب</button>}<button type="button" aria-expanded={detailsOpen} onClick={()=>setDetailsOpen(value=>!value)} className="btn-secondary mt-3 flex min-h-10 w-full items-center justify-center gap-2 text-xs">{detailsOpen?'بستن جزئیات':'جزئیات و محدودیت‌ها'}<ChevronDown aria-hidden="true" className={`h-4 w-4 transition-transform ${detailsOpen ? 'rotate-180' : ''}`}/></button>{detailsOpen&&<><div className="mt-3 grid grid-cols-2 gap-1.5 text-center sm:grid-cols-5"><span className="rounded-xl bg-white/[.035] p-2"><strong className="block text-xs">{item.file_count.toLocaleString('fa-IR')}</strong><small className="text-[10px] text-dark-500">فایل</small></span><span className="rounded-xl bg-white/[.035] p-2"><strong className="block truncate text-xs">{formatFileSize(item.total_size)}</strong><small className="text-[10px] text-dark-500">فضای مصرفی</small></span><span className="rounded-xl bg-white/[.035] p-2"><strong className="block text-xs">{item.tts_used_today.toLocaleString('fa-IR')} / {item.tts_daily_limit?item.tts_daily_limit.toLocaleString('fa-IR'):'∞'}</strong><small className="text-[10px] text-dark-500">TTS امروز</small></span><span className="rounded-xl bg-white/[.035] p-2"><strong className="block truncate text-xs">{item.tts_total_jobs.toLocaleString('fa-IR')}</strong><small className="text-[10px] text-dark-500">کل TTS</small></span><span className="rounded-xl bg-white/[.035] p-2"><strong className="block truncate text-xs">{item.stt_used_today.toLocaleString('fa-IR')} / {item.stt_daily_limit?item.stt_daily_limit.toLocaleString('fa-IR'):'∞'}</strong><small className="text-[10px] text-dark-500">STT امروز</small></span></div>{!item.is_admin && item.is_active && <ApiPermissions userId={item.id}/>}<div className="mt-3 grid grid-cols-2 gap-2"><label className="flex flex-col text-[10px] text-dark-500"><span className="min-h-8">سقف روزانه TTS</span><input type="number" min="0" max="10000" value={daily} onChange={event=>setDaily(Number(event.target.value))} className="input mt-1 w-full"/></label><label className="flex flex-col text-[10px] text-dark-500"><span className="min-h-8">حداکثر نویسه هر متن</span><input type="number" min="100" max="200000" value={maxChars} onChange={event=>setMaxChars(Number(event.target.value))} className="input mt-1 w-full"/></label><label className="flex flex-col text-[10px] text-dark-500"><span className="min-h-8">سقف روزانه STT</span><input type="number" min="0" max="10000" value={sttDaily} onChange={event=>setSttDaily(Number(event.target.value))} className="input mt-1 w-full"/></label><label className="flex flex-col text-[10px] text-dark-500"><span className="min-h-8">حداکثر مدت STT به ثانیه</span><input type="number" min="0" max="604800" value={sttMaxSeconds} onChange={event=>setSttMaxSeconds(Number(event.target.value))} className="input mt-1 w-full"/></label><label className="flex flex-col text-[10px] text-dark-500"><span className="min-h-8">لینک فایل در ساعت</span><input type="number" min="0" max="100000" value={linkHourly} onChange={event=>setLinkHourly(Number(event.target.value))} className="input mt-1 w-full"/></label><label className="flex flex-col text-[10px] text-dark-500"><span className="min-h-8">لینک فایل در روز</span><input type="number" min="0" max="100000" value={linkDaily} onChange={event=>setLinkDaily(Number(event.target.value))} className="input mt-1 w-full"/></label><label className="flex flex-col text-[10px] text-dark-500"><span className="min-h-8">لینک فایل در ماه</span><input type="number" min="0" max="1000000" value={linkMonthly} onChange={event=>setLinkMonthly(Number(event.target.value))} className="input mt-1 w-full"/></label></div><button disabled={quotaSaving} onClick={async()=>{setQuotaSaving(true);try{await onQuota(daily,maxChars,sttDaily,sttMaxSeconds,linkHourly,linkDaily,linkMonthly)}finally{setQuotaSaving(false)}}} className="btn-secondary mt-2 min-h-9 w-full text-xs disabled:opacity-40">{quotaSaving?'در حال ذخیره…':'ذخیره محدودیت‌ها'}</button><button disabled={monitorSaving||item.is_admin} onClick={async()=>{if(item.is_admin)return;setMonitorSaving(true);try{await onMonitorAccess(!item.can_use_monitors)}finally{setMonitorSaving(false)}}} className={`mt-2 min-h-10 w-full rounded-xl border text-xs font-semibold transition disabled:cursor-default disabled:opacity-70 ${item.can_use_monitors?'border-emerald-400/25 bg-emerald-500/10 text-emerald-200':'border-white/[.08] bg-white/[.025] text-dark-400'}`}>{item.is_admin?'مدیر؛ دسترسی پایش همیشه فعال است':monitorSaving?'در حال ذخیره…':item.can_use_monitors?'دسترسی پایش منابع: فعال':'فعال‌کردن دسترسی پایش منابع'}</button>{roomsEnabled&&<button disabled={roomSaving||item.is_admin} onClick={async()=>{if(item.is_admin)return;setRoomSaving(true);try{await onRoomAccess(!item.can_create_rooms)}finally{setRoomSaving(false)}}} className={`mt-2 min-h-10 w-full rounded-xl border text-xs font-semibold transition disabled:cursor-default disabled:opacity-70 ${item.can_create_rooms?'border-violet-400/25 bg-violet-500/10 text-violet-200':'border-white/[.08] bg-white/[.025] text-dark-400'}`}>{item.is_admin?'مدیر؛ ساخت هم‌پخش همیشه فعال است':roomSaving?'در حال ذخیره…':item.can_create_rooms?'اجازه ساخت هم‌پخش: فعال':'فعال‌کردن اجازه ساخت هم‌پخش'}</button>}<div className="mt-3 flex gap-2"><input value={name} onChange={event=>setName(event.target.value)} className="input min-w-0 flex-1" aria-label="نام نمایشی کاربر"/><button disabled={saving || name.trim()===savedAlias} className="btn-secondary px-3 text-xs disabled:opacity-40" onClick={()=>void save()}>{saving?'…':'ذخیره نام'}</button>{item.display_name&&<button className="btn-icon shrink-0 text-primary-200" title={standalone?'استفاده از نام کاربری':'استفاده از نام تلگرام'} onClick={()=>void onSave(null)}><RefreshCw className="h-4 w-4"/></button>}</div><button className={`mt-2 min-h-10 w-full rounded-xl text-xs font-semibold ${item.is_active?'bg-red-500/10 text-red-300 hover:bg-red-500/15':'bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15'}`} onClick={()=>void onToggle()}>{item.is_active?'غیرفعال کردن کاربر':'فعال کردن کاربر'}</button></>}</article>;
}
