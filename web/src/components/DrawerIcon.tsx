import { Archive, Briefcase, Film, Folder, Folders, Library, Lock, Music, Package, Sparkles, Star, Wrench } from 'lucide-react';

// Keep the stored preset values compatible with existing drawers.
export const drawerIconChoices = [
    { value: '📁', label: 'کشو', Icon: Folder },
    { value: '🗂️', label: 'دسته‌ها', Icon: Folders },
    { value: '🗃️', label: 'آرشیو', Icon: Archive },
    { value: '📦', label: 'بسته', Icon: Package },
    { value: '🧰', label: 'ابزار', Icon: Wrench },
    { value: '🎵', label: 'موسیقی', Icon: Music },
    { value: '🎬', label: 'ویدیو', Icon: Film },
    { value: '📚', label: 'کتاب‌ها', Icon: Library },
    { value: '💼', label: 'کار', Icon: Briefcase },
    { value: '⭐', label: 'ستاره', Icon: Star },
    { value: '🔒', label: 'قفل', Icon: Lock },
    { value: '✨', label: 'درخشش', Icon: Sparkles },
];

export default function DrawerIcon({ value, className }: { value: string; className: string }) {
    const preset = drawerIconChoices.find(choice => choice.value === value || choice.value === `${value}\uFE0F`);
    if (!preset) return <span aria-hidden="true" className="leading-none">{value}</span>;
    const { Icon } = preset;
    return <Icon aria-hidden="true" className={className} />;
}
