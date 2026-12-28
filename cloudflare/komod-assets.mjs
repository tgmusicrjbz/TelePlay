// Deploy only on komod-static.rjbzmhd.ir. No secrets or bindings required.
const allowed = /^\/assets\/[\w.-]+-[\w-]{8,}\.(?:js|css|woff2|png|jpe?g|svg|webp)$/;
const headers = {
  'access-control-allow-origin': '*',
  'x-content-type-options': 'nosniff',
};
const refused = () => new Response(null, {status:404, headers:{'cache-control':'no-store'}});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.hostname !== 'komod-static.rjbzmhd.ir' || request.method !== 'GET'
        || url.search || request.headers.has('authorization') || request.headers.has('range')) return refused();
    if (url.pathname === '/.well-known/komod-assets') return new Response(null,{status:204, headers});
    if (!allowed.test(url.pathname)) return refused();
    const cache = caches.default;
    const key = new Request(url.href);
    const cached = await cache.match(key);
    if (cached) return cached;
    // Construct a new request without forwarding cookies, user headers or parameters.
    const upstream = await fetch('https://komod.up.railway.app' + url.pathname, {
      redirect:'manual', headers:{'accept-encoding':'identity'},
    });
    const type = upstream.headers.get('content-type') || '';
    if (upstream.status !== 200 || !upstream.headers.get('cache-control')?.includes('immutable')
        || upstream.headers.has('set-cookie') || !/^(?:text\/(?:css|javascript)|application\/(?:javascript|font-woff)|font\/|image\/)/i.test(type)) {
      return refused();
    }
    const response = new Response(upstream.body,{headers:{
      ...headers, 'content-type':type, 'cache-control':'public, max-age=31536000, immutable',
    }});
    ctx.waitUntil(cache.put(key,response.clone()).catch(()=>{}));
    return response;
  },
};
