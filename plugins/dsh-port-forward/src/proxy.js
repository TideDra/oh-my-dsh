import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';

function isValidTargetPort(port, selfPort) {
  if (!Number.isInteger(port)) return false;
  if (port < 1024 || port > 65535) return false;
  if (Number.isInteger(selfPort) && port === selfPort) return false;
  return true;
}

export const PREVIEW_PREFIX = '/preview';
export const WS_UPGRADE_PATH = '/preview/__ws';

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/**
 * Parse `/preview/<port>(/<rest>)` from a request URL.
 */
export function parsePreviewRequest(rawUrl) {
  const parsed = new URL(rawUrl || '/', 'http://127.0.0.1');
  const pathname = parsed.pathname;
  if (!pathname.startsWith(`${PREVIEW_PREFIX}/`)) {
    return null;
  }
  const afterPrefix = pathname.slice(PREVIEW_PREFIX.length + 1);
  const slashIdx = afterPrefix.indexOf('/');
  const portPart = slashIdx === -1 ? afterPrefix : afterPrefix.slice(0, slashIdx);
  if (!/^\d{4,5}$/.test(portPart)) return null;
  const port = Number(portPart);
  const hasTrailingSlash = slashIdx !== -1;
  const upstreamPath = slashIdx === -1 ? '/' : afterPrefix.slice(slashIdx) || '/';
  return {
    port,
    hasTrailingSlash,
    upstreamPath,
    search: parsed.search,
    prefixForPort: `${PREVIEW_PREFIX}/${port}`,
  };
}

function rewriteLocationHeader(location, port, prefixForPort) {
  if (typeof location !== 'string' || !location) return location;
  if (location.startsWith(`${prefixForPort}/`) || location === prefixForPort) {
    return location;
  }
  if (location.startsWith('/') && !location.startsWith('//')) {
    return `${prefixForPort}${location}`;
  }
  try {
    const parsed = new URL(location);
    const host = parsed.hostname.toLowerCase();
    const locPort = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
    if (
      (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '[::1]') &&
      locPort === port
    ) {
      return `${prefixForPort}${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {
    // ignore relative or malformed Location
  }
  return location;
}

function rewriteSetCookie(cookies, prefixForPort, isHttps) {
  const list = Array.isArray(cookies) ? cookies : [cookies];
  return list.map((cookie) => {
    let out = String(cookie);
    // Strip localhost domain so browser accepts cookie on DSH host
    out = out.replace(/;\s*Domain=[^;]*/gi, '');
    if (!isHttps) {
      out = out.replace(/;\s*Secure\b/gi, '');
    }
    if (/;\s*Path=/i.test(out)) {
      out = out.replace(/;\s*Path=([^;]*)/i, (_, p) => {
        const clean = (p || '/').trim();
        if (clean.startsWith(prefixForPort)) return `; Path=${clean}`;
        return `; Path=${prefixForPort}${clean.startsWith('/') ? clean : `/${clean}`}`;
      });
    } else {
      out += `; Path=${prefixForPort}`;
    }
    return out;
  });
}

function stripFrameAncestors(csp) {
  if (typeof csp !== 'string') return csp;
  return csp
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part && !part.toLowerCase().startsWith('frame-ancestors'))
    .join('; ');
}

function buildRuntimeShim(port, prefixForPort) {
  const cfg = JSON.stringify({
    port,
    prefix: prefixForPort,
    wsPath: WS_UPGRADE_PATH,
  });

  // Compact client shim injected at the start of <head> for proxied HTML pages.
  return `<script data-dsh-port-forward="1">(function(){
var C=${cfg};
var P=C.prefix;
var PORT=String(C.port);
function isLocalHost(h){
  h=String(h||'').toLowerCase();
  return h==='localhost'||h==='127.0.0.1'||h==='0.0.0.0'||h==='[::1]'||h==='::1';
}
function rwUrl(u){
  if(typeof u!=='string'||!u)return u;
  if(u.startsWith('data:')||u.startsWith('blob:')||u.startsWith('mailto:')||u.startsWith('javascript:')||u.startsWith('#'))return u;
  if(u.startsWith(P+'/')||u===P)return u;
  if(u.startsWith('/')&&!u.startsWith('//'))return P+u;
  try{
    var parsed=new URL(u,window.location.href);
    var sameOrigin=parsed.origin===window.location.origin;
    var localSamePort=isLocalHost(parsed.hostname)&&(parsed.port===PORT||(!parsed.port&&PORT==='80'));
    if((sameOrigin||localSamePort)&&!parsed.pathname.startsWith(P+'/')&&parsed.pathname!==P){
      return window.location.origin+P+parsed.pathname+parsed.search+parsed.hash;
    }
  }catch(e){}
  return u;
}
function rwWs(u){
  if(typeof u!=='string'||!u)return u;
  try{
    var parsed=new URL(u,window.location.href);
    var isTarget=parsed.origin===window.location.origin||(isLocalHost(parsed.hostname)&&parsed.port===PORT);
    if(!isTarget)return u;
    var pathname=parsed.pathname;
    if(pathname.startsWith(P+'/'))pathname=pathname.slice(P.length);
    else if(pathname===P)pathname='/';
    var proto=window.location.protocol==='https:'?'wss:':'ws:';
    return proto+'//'+window.location.host+C.wsPath+'?port='+encodeURIComponent(PORT)+'&path='+encodeURIComponent(pathname+parsed.search);
  }catch(e){}
  return u;
}
var origFetch=window.fetch;
if(origFetch){
  window.fetch=function(input,init){
    if(typeof input==='string'){input=rwUrl(input);}
    else if(input instanceof URL){input=rwUrl(input.href);}
    else if(input&&typeof input.url==='string'){
      var r=rwUrl(input.url);
      if(r!==input.url)input=new Request(r,input);
    }
    return origFetch.call(this,input,init);
  };
}
var origXhrOpen=XMLHttpRequest.prototype.open;
if(origXhrOpen){
  XMLHttpRequest.prototype.open=function(method,url){
    var args=Array.prototype.slice.call(arguments);
    if(typeof args[1]==='string')args[1]=rwUrl(args[1]);
    else if(args[1] instanceof URL)args[1]=rwUrl(args[1].href);
    return origXhrOpen.apply(this,args);
  };
}
if(typeof window.WebSocket==='function'){
  var OrigWS=window.WebSocket;
  var WrappedWS=function(url,protocols){
    var next=rwWs(typeof url==='string'?url:String(url));
    return protocols!==undefined?new OrigWS(next,protocols):new OrigWS(next);
  };
  WrappedWS.prototype=OrigWS.prototype;
  WrappedWS.CONNECTING=OrigWS.CONNECTING;
  WrappedWS.OPEN=OrigWS.OPEN;
  WrappedWS.CLOSING=OrigWS.CLOSING;
  WrappedWS.CLOSED=OrigWS.CLOSED;
  window.WebSocket=WrappedWS;
}
if(typeof window.EventSource==='function'){
  var OrigES=window.EventSource;
  var WrappedES=function(url,cfg){
    return new OrigES(rwUrl(typeof url==='string'?url:String(url)),cfg);
  };
  WrappedES.prototype=OrigES.prototype;
  WrappedES.CONNECTING=OrigES.CONNECTING;
  WrappedES.OPEN=OrigES.OPEN;
  WrappedES.CLOSED=OrigES.CLOSED;
  window.EventSource=WrappedES;
}
if(navigator&&typeof navigator.sendBeacon==='function'){
  var origBeacon=navigator.sendBeacon.bind(navigator);
  navigator.sendBeacon=function(url,data){return origBeacon(rwUrl(url),data);};
}
function hookProp(proto,prop){
  if(!proto)return;
  var d=Object.getOwnPropertyDescriptor(proto,prop);
  if(d&&d.set&&d.get){
    Object.defineProperty(proto,prop,{
      configurable:true,
      enumerable:d.enumerable,
      get:function(){return d.get.call(this);},
      set:function(v){return d.set.call(this,typeof v==='string'?rwUrl(v):v);}
    });
  }
}
hookProp(HTMLScriptElement.prototype,'src');
hookProp(HTMLLinkElement.prototype,'href');
hookProp(HTMLImageElement.prototype,'src');
hookProp(HTMLSourceElement.prototype,'src');
hookProp(HTMLAnchorElement.prototype,'href');
hookProp(HTMLFormElement.prototype,'action');
hookProp(HTMLIFrameElement.prototype,'src');
var origSetAttr=Element.prototype.setAttribute;
if(origSetAttr){
  Element.prototype.setAttribute=function(name,val){
    var lower=String(name||'').toLowerCase();
    if((lower==='src'||lower==='href'||lower==='action')&&typeof val==='string'){
      val=rwUrl(val);
    }
    return origSetAttr.call(this,name,val);
  };
}
if(window.history){
  var origPush=history.pushState;
  var origReplace=history.replaceState;
  if(origPush){
    history.pushState=function(state,title,url){
      if(typeof url==='string'&&url)url=rwUrl(url);
      return origPush.call(this,state,title,url);
    };
  }
  if(origReplace){
    history.replaceState=function(state,title,url){
      if(typeof url==='string'&&url)url=rwUrl(url);
      return origReplace.call(this,state,title,url);
    };
  }
}
})();</script>`;
}

export function rewriteHtml(html, port, prefixForPort) {
  const escapedPrefix = prefixForPort.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const alreadyPrefixedRe = new RegExp(`^${escapedPrefix}(?:/|$)`);

  // Rewrite root-absolute HTML attributes: src="/...", href="/...", action="/...", poster="/..."
  let out = html.replace(
    /\b(src|href|action|poster)(\s*=\s*)(["'])(\/(?!\/)[^"']*)\3/gi,
    (full, attr, eq, quote, pathVal) => {
      if (alreadyPrefixedRe.test(pathVal)) return full;
      return `${attr}${eq}${quote}${prefixForPort}${pathVal}${quote}`;
    }
  );

  // Rewrite http://localhost:<port>/... and http://127.0.0.1:<port>/... inside attributes
  const localUrlAttrRe = new RegExp(
    `\\b(src|href|action|poster)(\\s*=\\s*)(["'])http://(?:localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0):${port}(/[^"']*)?\\3`,
    'gi'
  );
  out = out.replace(localUrlAttrRe, (_, attr, eq, quote, pathVal) => {
    return `${attr}${eq}${quote}${prefixForPort}${pathVal || '/'}${quote}`;
  });

  const shim = buildRuntimeShim(port, prefixForPort);
  if (/<head(\s[^>]*)?>/i.test(out)) {
    out = out.replace(/<head(\s[^>]*)?>/i, (m) => `${m}${shim}`);
  } else if (/<html(\s[^>]*)?>/i.test(out)) {
    out = out.replace(/<html(\s[^>]*)?>/i, (m) => `${m}<head>${shim}</head>`);
  } else {
    out = `${shim}${out}`;
  }
  return out;
}

function decompressBuffer(buf, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  if (!enc || enc === 'identity') return Promise.resolve(buf);
  return new Promise((resolve, reject) => {
    const cb = (err, decoded) => (err ? reject(err) : resolve(decoded));
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzip(buf, cb);
    if (enc === 'deflate') return zlib.inflate(buf, cb);
    if (enc === 'br') return zlib.brotliDecompress(buf, cb);
    resolve(buf);
  });
}

function buildUpstreamHeaders(req, port, forceIdentity) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers || {})) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    if (lower === 'host' || lower === 'origin' || lower === 'referer') continue;
    if (forceIdentity && lower === 'accept-encoding') continue;
    headers[key] = value;
  }
  headers.host = `127.0.0.1:${port}`;
  if (forceIdentity) {
    headers['accept-encoding'] = 'identity';
  }
  return headers;
}

function sendErrorPage(res, statusCode, title, detail) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#111;color:#eee;padding:40px;line-height:1.6}
.card{max-width:560px;margin:0 auto;background:#1a1a1a;border:1px solid #333;border-radius:10px;padding:24px}
h1{font-size:18px;margin:0 0 10px}p{color:#aaa;margin:0 0 12px;font-size:14px}code{background:#262626;padding:2px 6px;border-radius:4px;color:#93c5fd}</style>
</head><body><div class="card"><h1>${title}</h1><p>${detail}</p></div></body></html>`;
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(statusCode, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': String(buf.length),
    'cache-control': 'no-store',
  });
  res.end(buf);
}

export async function handleHttpProxy(req, res, { selfPort, isHttps }) {
  const parsed = parsePreviewRequest(req.url);
  if (!parsed) {
    sendErrorPage(res, 400, '无效的预览地址', '格式应为 <code>/preview/&lt;port&gt;/</code>。');
    return;
  }

  const { port, hasTrailingSlash, upstreamPath, search, prefixForPort } = parsed;
  if (!isValidTargetPort(port, selfPort)) {
    sendErrorPage(
      res,
      403,
      '端口不允许转发',
      `端口 <code>${port}</code> 超出允许范围 (1024-65535) 或与 DSH 自身端口冲突。`
    );
    return;
  }

  // Redirect `/preview/5173` -> `/preview/5173/` so relative URLs resolve inside the port prefix.
  if (!hasTrailingSlash && (req.method === 'GET' || req.method === 'HEAD')) {
    res.writeHead(302, {
      location: `${prefixForPort}/${search}`,
      'cache-control': 'no-store',
    });
    res.end();
    return;
  }

  const method = (req.method || 'GET').toUpperCase();
  const targetPath = `${upstreamPath}${search}`;
  const accept = String(req.headers?.accept || '');
  const likelyHtml = accept.includes('text/html') || upstreamPath.endsWith('/') || upstreamPath.endsWith('.html');
  const headers = buildUpstreamHeaders(req, port, likelyHtml);

  const forward = (host, canFallbackV6) => {
    const upReq = http.request(
      {
        hostname: host,
        port,
        path: targetPath,
        method,
        headers,
      },
      (upRes) => {
        const status = upRes.statusCode || 502;
        const contentType = String(upRes.headers['content-type'] || '');
        const isHtml = contentType.toLowerCase().includes('text/html');

        const outHeaders = {};
        for (const [k, v] of Object.entries(upRes.headers)) {
          if (v === undefined) continue;
          const lower = k.toLowerCase();
          if (HOP_BY_HOP_HEADERS.has(lower)) continue;
          if (lower === 'x-frame-options') continue;
          if (lower === 'location') {
            outHeaders[k] = rewriteLocationHeader(Array.isArray(v) ? v[0] : v, port, prefixForPort);
            continue;
          }
          if (lower === 'set-cookie') {
            outHeaders[k] = rewriteSetCookie(v, prefixForPort, isHttps);
            continue;
          }
          if (lower === 'content-security-policy') {
            const stripped = stripFrameAncestors(Array.isArray(v) ? v.join('; ') : v);
            if (stripped) outHeaders[k] = stripped;
            continue;
          }
          if (isHtml && (lower === 'content-length' || lower === 'content-encoding')) {
            continue;
          }
          outHeaders[k] = v;
        }

        if (isHtml && method !== 'HEAD') {
          const chunks = [];
          let total = 0;
          const MAX_HTML_BYTES = 16 * 1024 * 1024;
          upRes.on('data', (chunk) => {
            total += chunk.length;
            if (total <= MAX_HTML_BYTES) chunks.push(chunk);
          });
          upRes.on('end', async () => {
            try {
              const rawBuf = Buffer.concat(chunks);
              const decoded = await decompressBuffer(rawBuf, upRes.headers['content-encoding']);
              const rewritten = rewriteHtml(decoded.toString('utf8'), port, prefixForPort);
              const outBuf = Buffer.from(rewritten, 'utf8');
              outHeaders['content-length'] = String(outBuf.length);
              res.writeHead(status, outHeaders);
              res.end(outBuf);
            } catch (err) {
              sendErrorPage(res, 502, 'HTML 代理改写失败', String(err?.message || err));
            }
          });
          upRes.on('error', (err) => {
            sendErrorPage(res, 502, '上游响应读取失败', String(err?.message || err));
          });
          return;
        }

        // Stream non-HTML responses directly (supports SSE, media, large downloads)
        res.writeHead(status, outHeaders);
        upRes.pipe(res);
        req.on('close', () => {
          if (!res.writableEnded) upRes.destroy();
        });
      }
    );

    upReq.on('error', (err) => {
      if (canFallbackV6 && (err?.code === 'ECONNREFUSED' || err?.code === 'EADDRNOTAVAIL')) {
        forward('::1', false);
        return;
      }
      sendErrorPage(
        res,
        502,
        `无法连接到本地端口 ${port}`,
        `宿主机 <code>127.0.0.1:${port}</code> 无响应（${err?.code || err?.message || '连接失败'}）。请确认模型部署的服务仍在运行。`
      );
    });

    if (method === 'GET' || method === 'HEAD') {
      upReq.end();
    } else {
      req.pipe(upReq);
    }
  };

  forward('127.0.0.1', true);
}

export function handleWsUpgrade(req, clientSocket, head, { selfPort }) {
  let targetPort = NaN;
  let targetPath = '/';
  try {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    targetPort = Number(parsed.searchParams.get('port'));
    const rawPath = parsed.searchParams.get('path') || '/';
    targetPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  } catch {
    clientSocket.destroy();
    return;
  }

  if (!isValidTargetPort(targetPort, selfPort)) {
    clientSocket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    clientSocket.destroy();
    return;
  }

  const connect = (host, canFallbackV6) => {
    const upstream = net.connect({ host, port: targetPort }, () => {
      const headerLines = [`GET ${targetPath} HTTP/1.1`];
      let hasHost = false;
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const value = req.rawHeaders[i + 1];
        const lower = name.toLowerCase();
        if (lower === 'host') {
          headerLines.push(`Host: 127.0.0.1:${targetPort}`);
          hasHost = true;
        } else if (lower === 'origin') {
          headerLines.push(`Origin: http://127.0.0.1:${targetPort}`);
        } else {
          headerLines.push(`${name}: ${value}`);
        }
      }
      if (!hasHost) {
        headerLines.push(`Host: 127.0.0.1:${targetPort}`);
      }
      headerLines.push('', '');
      upstream.write(headerLines.join('\r\n'));
      if (head && head.length > 0) {
        upstream.write(head);
      }
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });

    upstream.on('error', (err) => {
      if (canFallbackV6 && (err?.code === 'ECONNREFUSED' || err?.code === 'EADDRNOTAVAIL')) {
        connect('::1', false);
        return;
      }
      if (!clientSocket.destroyed) {
        clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
        clientSocket.destroy();
      }
    });

    clientSocket.on('error', () => {
      if (!upstream.destroyed) upstream.destroy();
    });
    clientSocket.on('close', () => {
      if (!upstream.destroyed) upstream.destroy();
    });
    upstream.on('close', () => {
      if (!clientSocket.destroyed) clientSocket.destroy();
    });
  };

  connect('127.0.0.1', true);
}
