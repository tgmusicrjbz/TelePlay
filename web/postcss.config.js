import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'

// Tailwind's private variables are repeated throughout the generated utilities.
// Keep one mapping per build across all stylesheets, leaving theme and public
// custom properties unchanged.
const variables = new Map()
const compactVariable = name => {
    if (!variables.has(name)) variables.set(name, '--tw' + variables.size.toString(36))
    return variables.get(name)
}

const compactTailwind = {
    postcssPlugin: 'compact-tailwind-variables',
    OnceExit(root) {
        root.walkDecls(declaration => {
            if (declaration.prop.startsWith('--tw-')) declaration.prop = compactVariable(declaration.prop)
            declaration.value = declaration.value.replace(/--tw-[a-z0-9-]+/g, compactVariable)
        })
    },
}

export default {
    plugins: [
        tailwindcss(),
        autoprefixer(),
        ...(process.env.NODE_ENV === 'production' ? [compactTailwind] : []),
    ],
}
