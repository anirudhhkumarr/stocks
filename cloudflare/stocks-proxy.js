const CACHE_TTL_SECONDS = 900; // 15 minutes

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors(request) });
    }

    const search = url.search.substring(1);
    if (!search) {
      return new Response('Missing target URL in query string', { status: 400, headers: cors(request) });
    }

    let targetUrl;
    try {
      targetUrl = decodeURIComponent(search);
    } catch {
      return new Response('Invalid target URL encoding', { status: 400, headers: cors(request) });
    }

    return await proxyRequest(request, targetUrl, ctx);
  },
};

async function proxyRequest(request, targetUrl, ctx) {
  let target;
  try {
    target = new URL(targetUrl);
  } catch {
    return new Response('Invalid target URL', { status: 400, headers: cors(request) });
  }

  // Allow only yahoo finance domain for security
  if (!target.hostname.endsWith('yahoo.com')) {
    return new Response('Forbidden host.', { status: 403, headers: cors(request) });
  }

  const isCacheable = request.method === 'GET';
  const cacheKey = isCacheable
    ? new Request(`https://stocks-proxy-cache.internal/${encodeURIComponent(target.toString())}`)
    : null;

  if (isCacheable) {
    const cached = await caches.default.match(cacheKey);
    if (cached) {
      const hit = new Response(cached.body, cached);
      cors(request).forEach((value, key) => hit.headers.set(key, value));
      hit.headers.set('X-Proxy-Cache', 'HIT');
      return hit;
    }
  }

  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('origin');
  headers.delete('referer');
  if (!headers.get('user-agent')) {
    headers.set('user-agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
  }

  const upstream = await fetch(target, {
    method: request.method,
    headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
    redirect: 'follow',
  });

  const bodyBytes = await upstream.arrayBuffer();
  const response = new Response(bodyBytes, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: upstream.headers,
  });
  cors(request).forEach((value, key) => response.headers.set(key, value));
  response.headers.set('X-Proxy-Cache', 'MISS');

  if (isCacheable && upstream.status === 200) {
    const cacheHeaders = new Headers(response.headers);
    cacheHeaders.set('Cache-Control', `public, max-age=${CACHE_TTL_SECONDS}`);
    const cacheResponse = new Response(bodyBytes, {
      status: 200,
      statusText: 'OK',
      headers: cacheHeaders,
    });
    const putPromise = caches.default.put(cacheKey, cacheResponse);
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(putPromise);
    } else {
      await putPromise;
    }
  }

  return response;
}

function cors(request) {
  const origin = request.headers.get('Origin') || '*';
  return new Headers({
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  });
}
