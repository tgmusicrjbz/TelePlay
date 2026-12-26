import {useMemo} from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';

export default function MathFormula({source,displayMode=false}:{source:string;displayMode?:boolean}) {
    const html = useMemo(() => katex.renderToString(source, { displayMode, throwOnError: false, strict: 'warn', trust: false }), [displayMode, source]);
    return <span dir="ltr" className={displayMode?'my-5 block max-w-full overflow-x-auto rounded-xl bg-white/[.025] p-4 text-center':'inline-block max-w-full overflow-x-auto align-middle'} dangerouslySetInnerHTML={{__html:html}}/>;
}
