import ts from 'typescript'
import {readFile} from 'node:fs/promises'
import postcssConfig from '../postcss.config.js'

// Keep public selectors and dynamically constructed classes working. Only
// shorten whole class tokens in className expressions, with no decoder at run time.
export function compactClasses(sourceFiles) {
    const counts = new Map()
    const aliases = new Map()
    const reservedNames = new Set()
    const css = {
        postcssPlugin:'komod-utility-aliases',
        OnceExit(root) {
            if (!root.source.input.file?.replaceAll('\\','/').endsWith('/src/index.css')) return
            const candidates=[]
            root.walkRules(rule => {
                for(const match of rule.selector.matchAll(/\.([\w-]+)/g)) reservedNames.add(match[1])
                if (rule.raws.tailwind?.layer !== 'utilities') return
                // Single class, optionally with a pseudo-class. Exclude
                // descendant selectors, arbitrary combinators and compound rules.
                const match = /^\.((?:\\.|[\w-])+)(:[\w-]+)?$/.exec(rule.selector)
                if (!match) return
                const token = match[1].replace(/\\(.)/g,'$1')
                if(counts.has(token)) candidates.push({rule,token,pseudo:match[2]||''})
            })
            // Prefer the shortest aliases for the most common utilities.
            candidates.sort((a,b)=>counts.get(b.token)-counts.get(a.token))
            // Use two-character CSS identifiers first. Avoid names already used
            // by components, authored CSS, or other selectors in this stylesheet.
            const alphabet=[...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ']
            const shortNames=[
                ...[...alphabet,...'0123456789'].map(c=>'_'+c),
                ...alphabet.map(c=>c+'_'),
                ...alphabet.map(c=>'-'+c),
            ].filter(name=>!reservedNames.has(name))
            let nextLong=36
            function nextAlias(){
                if(shortNames.length)return shortNames.shift()
                while(reservedNames.has('_'+nextLong.toString(36)))nextLong++
                return '_'+(nextLong++).toString(36)
            }
            let available=nextAlias()
            for(const {rule,token,pseudo} of candidates){
                const existing=aliases.get(token)
                const alias=existing || available
                if(!existing && (token.length-alias.length)*counts.get(token)<=alias.length+2+pseudo.length) continue
                if(!existing)available=nextAlias()
                rule.selector+=',.'+alias+pseudo
                aliases.set(token,alias)
            }
        }
    }
    return {
        name:'komod-compact-utility-classes',
        apply:'build',
        config:()=>({css:{postcss:{plugins:[...postcssConfig.plugins,css]}}}),
        async buildStart(){
            counts.clear()
            aliases.clear()
            reservedNames.clear()
            const files = (await sourceFiles()).filter(file => !file.includes('.test.'))
            const sources = await Promise.all(files.map(file => readFile(file,'utf8')))
            const reserved = sources.filter((_,i) => files[i].endsWith('.css')).join('\n')
            for (const text of sources) {
                for(const word of text.match(/[\w-]+/g)||[]){
                    if(/^(_[a-zA-Z0-9]+|[a-zA-Z]_|-[a-zA-Z])$/.test(word)) reservedNames.add(word)
                }
                for (const token of text.match(/[\w.:[\]#/%-]+/g) || []) {
                    if(token.length >= 3) counts.set(token,(counts.get(token)||0)+1)
                }
            }
            for(const [name,count] of counts){
                if(count<3 || reserved.includes('.'+name))counts.delete(name)
            }
        },
        renderChunk(code,chunk) {
            if (!aliases.size) return
            const file = ts.createSourceFile(chunk.fileName,code,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS)
            const literals = new Map()
            const propNames = new Map()
            const edits = []
            // Intern static JSX tag names and prop values along with class lists.
            // These are string values only, never object keys or import specifiers.
            function remember(node, value) {
                const edit = {start: node.getStart(file)+1, end: node.end-1, value}
                const quote = code[edit.start-1]
                const quoted = quote+value+quote
                if(!literals.has(quoted))literals.set(quoted,[])
                literals.get(quoted).push(edit)
                edits.push(edit)
            }
            function literal(node) {
                const start=node.getStart(file)+1
                const end=node.end-(ts.isTemplateHead(node)||ts.isTemplateMiddle(node)?2:1)
                const value=code.slice(start,end)
                if(value.includes('\\')) return
                const compact=value.replace(/\S+/g,(word,i)=>{
                    if(i===0 && (ts.isTemplateMiddle(node)||ts.isTemplateTail(node))) return word
                    if(i+word.length===value.length && (ts.isTemplateHead(node)||ts.isTemplateMiddle(node))) return word
                    return aliases.get(word) || word
                })
                if(ts.isStringLiteralLike(node) && compact.length>=3)remember(node,compact)
                else if(value!==compact)edits.push({start,end,value:compact})
            }
            function expression(node){
                if(ts.isStringLiteralLike(node)) literal(node)
                else if(ts.isConditionalExpression(node)){
                    expression(node.whenTrue)
                    expression(node.whenFalse)
                } else if(ts.isTemplateExpression(node)){
                    literal(node.head)
                    let previous=node.head
                    for(const span of node.templateSpans){
                        if(/\s$/.test(previous.text)&&/^\s/.test(span.literal.text))expression(span.expression)
                        literal(span.literal)
                        previous=span.literal
                    }
                }
            }
            // Intern repeated property names in each chunk, including dependencies.
            // Keep the original public keys and leave dependency class names alone.
            const vendor = chunk.name?.endsWith('-vendor') || chunk.name==='markdown-parser'
            function property(key,start,end) {
                if(key.length<5 || key==='__proto__')return
                if(!propNames.has(key))propNames.set(key,[])
                propNames.get(key).push({start,end})
            }
            function visit(node){
                if(ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name)||ts.isStringLiteral(node.name))){
                    const key=node.name.text
                    property(key,node.name.getStart(file),node.name.end)
                }
                if(ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)){
                    // obj.key -> obj[k], obj?.key -> obj?.[k]. Leave comments,
                    // numeric receivers and nonstandard punctuation alone.
                    const start=node.name.getStart(file)-(node.questionDotToken?0:1)
                    if(!ts.isNumericLiteral(node.expression) && (node.questionDotToken || code[start]==='.'))
                        property(node.name.text,start,node.name.end)
                }
                if(!vendor && ts.isPropertyAssignment(node) && node.name.text==='className') return expression(node.initializer)
                if(ts.isStringLiteral(node) && node.text.length>=3){
                    const parent=node.parent
                    const property = ts.isPropertyAssignment(parent) && parent.initializer===node
                    // Include repeated string arguments (JSX tags, event names,
                    // storage keys). Leave import() and require() intact.
                    const argument = ts.isCallExpression(parent) && parent.arguments.includes(node)
                        && parent.expression.kind!==ts.SyntaxKind.ImportKeyword
                        && parent.expression.getText(file)!=='require'
                    // Repeated status, mode and file type comparisons are
                    // value positions too. Never rewrite directives or keys.
                    const comparison = ts.isBinaryExpression(parent)
                        && [ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(parent.operatorToken.kind)
                    // Arrays (including SVG node lists), conditional branches
                    // and return values can also share the same string binding.
                    const value = ts.isArrayLiteralExpression(parent) || ts.isReturnStatement(parent)
                        || ts.isConditionalExpression(parent) || ts.isCaseClause(parent)
                        || ts.isVariableDeclaration(parent) && parent.initializer===node
                    if(property || argument || comparison || value)remember(node,code.slice(node.getStart(file)+1,node.end-1))
                }
                ts.forEachChild(node,visit)
            }
            visit(file)
            if(!edits.length)return
            // Reuse repeated static strings within each chunk. The
            // minifier shortens these local bindings without a runtime lookup.
            let prefix='__komodClass'
            while(code.includes(prefix))prefix+='_'
            const declarations=[]
            for(const [key,uses] of propNames){
                if(uses.length<4 || (key.length-4)*uses.length<=key.length+6)continue
                const name=prefix+declarations.length
                declarations.push(name+'='+JSON.stringify(key))
                for(const use of uses)edits.push({...use,value:'['+name+']'})
            }
            for(const [quoted,uses] of literals){
                if(uses.length<2 || (Buffer.byteLength(quoted)-2)*(uses.length-1)<=8)continue
                const name=prefix+declarations.length
                declarations.push(name+'='+quoted)
                for(const edit of uses){
                    edit.start--
                    edit.end++
                    edit.value=name
                }
            }
            const parts=[]
            if(declarations.length)parts.push('const '+declarations.join(',')+';\n')
            let cursor=0
            for(const {start,end,value} of edits.sort((a,b)=>a.start-b.start)){
                parts.push(code.slice(cursor,start),value)
                cursor=end
            }
            return {code:parts.join('')+code.slice(cursor),map:null}
        },
    }
}
