import {refreshAppearance} from './appearance';
import {refreshCards} from './cardDisplay';
import {useAppStore} from './store';
import {installDefaults, viewDefault, type VisualDefaults} from './visualDefaults';

export function applyVisualDefaults(next:VisualDefaults|null){
    installDefaults(next);
    refreshCards();
    refreshAppearance();
    useAppStore.setState({viewMode:viewDefault()});
}
