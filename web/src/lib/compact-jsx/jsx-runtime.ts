// React 18 ships the runtime as CommonJS. Bind its exports once so Rollup
// can use compact local names instead of a property access at every JSX site.
import * as runtime from 'react/jsx-runtime';

export const { jsx, jsxs, Fragment } = runtime;
