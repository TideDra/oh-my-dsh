#!/usr/bin/env node
// Streaming HTTP/1.1 reverse proxy with per-trial `/v1/responses` wire capture.
// Bridges Docker containers (reaching 172.17.0.1:<port> via host.docker.internal)
// to the host Responses API endpoint bound on 127.0.0.1:4141 without breaking SSE streaming.
//
// Per-trial routing:
//   Requests to `/trial/<trial_tag>/v1/...` have `/trial/<trial_tag>` stripped before
//   forwarding to upstream, and every `/responses` request+response summary is appended
//   as one JSON line to `${BRIDGE_CAPTURE_DIR}/${trial_tag}.jsonl`.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const listenHost = process.env.BRIDGE_LISTEN_HOST || '172.17.0.1';
const listenPort = Number(process.env.BRIDGE_LISTEN_PORT || 4141);
const targetHost = process.env.BRIDGE_TARGET_HOST || '127.0.0.1';
const targetPort = Number(process.env.BRIDGE_TARGET_PORT || 4141);
const captureDir = process.env.BRIDGE_CAPTURE_DIR || '';

if (captureDir) {
  fs.mkdirSync(captureDir, { recursive: true });
}

const seqByTrial = new Map();
// Cap concurrent upstream inference, including concurrent child agents.
const maxSockets = Number(process.env.BRIDGE_MAX_SOCKETS ?? 0);
const agent = maxSockets > 0 ? new http.Agent({ maxSockets, keepAlive: true }) : undefined;

function sanitizeTrialTag(raw) {
  const cleaned = String(raw || 'default').replace(/[^a-zA-Z0-9._-]+/g, '_');
  return cleaned || 'default';
}

function redactHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const lk = k.toLowerCase();
    if (lk === 'authorization' || lk === 'x-api-key' || lk === 'api-key') {
      const s = Array.isArray(v) ? v.join(', ') : String(v ?? '');
      out[lk] = s.startsWith('Bearer ') ? 'Bearer ***' : '***';
    } else {
      out[lk] = v;
    }
  }
  return out;
}

function appendCapture(trialTag, record) {
  if (!captureDir) return;
  try {
    const filePath = path.join(captureDir, `${trialTag}.jsonl`);
    fs.appendFileSync(filePath, JSON.stringify(record) + '\n', 'utf8');
  } catch (err) {
    console.error('[proxy-bridge] capture write error:', err?.message || err);
  }
}

function createSseTap() {
  let buffer = '';
  let currentDataLines = [];
  const state = {
    response_id: null,
    response_model: null,
    response_completion_status: null,
    usage: null,
    outputs: [],
    sse_event_counts: {},
    error: null,
  };

  function flushEvent() {
    if (currentDataLines.length === 0) return;
    const payloadStr = currentDataLines.join('\n').trim();
    currentDataLines = [];
    if (!payloadStr || payloadStr === '[DONE]') return;
    try {
      const ev = JSON.parse(payloadStr);
      const etype = typeof ev?.type === 'string' ? ev.type : 'unknown';
      state.sse_event_counts[etype] = (state.sse_event_counts[etype] || 0) + 1;

      if (etype === 'response.output_item.done' && ev.item) {
        const { type, name, namespace, call_id, phase, encrypted_function_args } = ev.item;
        state.outputs.push({ type, name, namespace, call_id, phase, encrypted_function_args });
      }
      const resp = ev?.response && typeof ev.response === 'object' ? ev.response : null;
      if (resp) {
        if (resp.id && !state.response_id) state.response_id = resp.id;
        if (resp.model) state.response_model = resp.model;
        if (resp.status) state.response_completion_status = resp.status;
        if (resp.usage && typeof resp.usage === 'object') {
          state.usage = resp.usage;
        }
      }
      if (ev?.usage && typeof ev.usage === 'object' && !state.usage) {
        state.usage = ev.usage;
      }
      if (etype === 'error' || ev?.error) {
        state.error = ev.error || ev;
      }
    } catch {
      // Ignore non-JSON SSE data frames
    }
  }

  return {
    push(chunk) {
      buffer += chunk.toString('utf8');
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        if (line === '') {
          flushEvent();
        } else if (line.startsWith('data:')) {
          currentDataLines.push(line.slice(5).trimStart());
        }
      }
    },
    finish() {
      if (buffer.length > 0) {
        const line = buffer.replace(/\r$/, '');
        if (line.startsWith('data:')) {
          currentDataLines.push(line.slice(5).trimStart());
        }
        buffer = '';
      }
      flushEvent();
      return state;
    },
  };
}

const server = http.createServer((req, res) => {
  const startMs = Date.now();
  const rawUrl = req.url || '/';
  let trialTag = 'default';
  let upstreamPath = rawUrl;

  const m = rawUrl.match(/^\/trial\/([^/]+)(\/.*)$/);
  if (m) {
    try {
      trialTag = sanitizeTrialTag(decodeURIComponent(m[1]));
    } catch {
      trialTag = sanitizeTrialTag(m[1]);
    }
    upstreamPath = m[2];
  }

  const isResponsesEndpoint =
    req.method === 'POST' && /(?:^|\/)responses(?:\?|$)/.test(upstreamPath);

  const reqChunks = [];
  req.on('data', (chunk) => reqChunks.push(chunk));
  req.on('error', () => {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  });

  req.on('end', () => {
    const reqBodyBuf = Buffer.concat(reqChunks);
    const fwdHeaders = { ...req.headers };
    fwdHeaders.host = `${targetHost}:${targetPort}`;
    // Preserve exact body length when buffered
    if (reqBodyBuf.length > 0 || req.method === 'POST' || req.method === 'PUT') {
      fwdHeaders['content-length'] = String(reqBodyBuf.length);
      delete fwdHeaders['transfer-encoding'];
    }

    let parsedReqBody = null;
    if (isResponsesEndpoint && reqBodyBuf.length > 0) {
      try {
        parsedReqBody = JSON.parse(reqBodyBuf.toString('utf8'));
      } catch {
        parsedReqBody = { _raw_unparseable: reqBodyBuf.toString('utf8', 0, 2000) };
      }
    }

    const seq = isResponsesEndpoint ? (seqByTrial.get(trialTag) || 0) + 1 : 0;
    if (isResponsesEndpoint) {
      seqByTrial.set(trialTag, seq);
    }

    let recorded = false;
    let ttftMs = null;
    const sseTap = isResponsesEndpoint ? createSseTap() : null;
    const nonStreamChunks = [];
    let upstreamStatus = null;
    let upstreamHeaders = null;

    function finalizeRecord(extraError = null) {
      if (!isResponsesEndpoint || recorded) return;
      recorded = true;
      const durationMs = Date.now() - startMs;
      const tapState = sseTap ? sseTap.finish() : {};

      // If non-SSE JSON response (e.g. error or non-streaming call), parse body for usage/error
      if (nonStreamChunks.length > 0) {
        const rawText = Buffer.concat(nonStreamChunks).toString('utf8');
        try {
          const obj = JSON.parse(rawText);
          if (obj?.id && !tapState.response_id) tapState.response_id = obj.id;
          if (obj?.model && !tapState.response_model) tapState.response_model = obj.model;
          if (obj?.status && !tapState.response_completion_status) {
            tapState.response_completion_status = obj.status;
          }
          if (obj?.usage && !tapState.usage) tapState.usage = obj.usage;
          if (obj?.error && !tapState.error) tapState.error = obj.error;
        } catch {
          if ((upstreamStatus ?? 500) >= 400 && !tapState.error) {
            tapState.error = rawText.slice(0, 2000);
          }
        }
      }

      appendCapture(trialTag, {
        seq,
        ts: new Date(startMs).toISOString(),
        trial: trialTag,
        method: req.method,
        path: upstreamPath,
        request_headers: redactHeaders(req.headers),
        request_bytes: reqBodyBuf.length,
        request_body: parsedReqBody,
        response_status: upstreamStatus,
        response_headers: redactHeaders(upstreamHeaders),
        ttft_ms: ttftMs,
        duration_ms: durationMs,
        outputs: tapState.outputs,
        response_id: tapState.response_id ?? null,
        response_model: tapState.response_model ?? null,
        response_completion_status: tapState.response_completion_status ?? null,
        usage: tapState.usage ?? null,
        sse_event_counts: tapState.sse_event_counts ?? {},
        error: extraError || tapState.error || null,
      });
    }

    const upstreamReq = http.request(
      {
        agent,
        host: targetHost,
        port: targetPort,
        method: req.method,
        path: upstreamPath,
        headers: fwdHeaders,
      },
      (upstreamRes) => {
        upstreamStatus = upstreamRes.statusCode ?? null;
        upstreamHeaders = upstreamRes.headers;
        const ctype = String(upstreamRes.headers['content-type'] || '').toLowerCase();
        const isSse = ctype.includes('text/event-stream');

        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        if (typeof res.flushHeaders === 'function') {
          res.flushHeaders();
        }

        upstreamRes.on('data', (chunk) => {
          if (ttftMs === null) ttftMs = Date.now() - startMs;
          if (isResponsesEndpoint) {
            if (isSse && sseTap) {
              sseTap.push(chunk);
            } else if (nonStreamChunks.reduce((n, b) => n + b.length, 0) < 262144) {
              nonStreamChunks.push(chunk);
            }
          }
          res.write(chunk);
        });

        upstreamRes.on('end', () => {
          res.end();
          finalizeRecord();
        });

        upstreamRes.on('error', (err) => {
          if (!res.writableEnded) res.end();
          finalizeRecord(`upstream_res_error: ${err?.message || err}`);
        });
      },
    );

    upstreamReq.setTimeout(0);
    upstreamReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `proxy upstream error: ${err?.message || err}` } }));
      } else if (!res.writableEnded) {
        res.end();
      }
      finalizeRecord(`upstream_req_error: ${err?.message || err}`);
    });

    res.on('close', () => {
      if (!res.writableEnded) {
        upstreamReq.destroy();
        finalizeRecord('client_disconnected');
      }
    });

    if (reqBodyBuf.length > 0) {
      upstreamReq.write(reqBodyBuf);
    }
    upstreamReq.end();
  });
});

// Disable Node HTTP timeouts so long high-reasoning SSE responses never abort prematurely.
server.requestTimeout = 0;
server.headersTimeout = 0;
server.keepAliveTimeout = 120000;

server.on('error', (err) => {
  console.error('[proxy-bridge] server error:', err);
  process.exit(1);
});

server.listen(listenPort, listenHost, () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
  console.log(
    `[proxy-bridge] HTTP wire-capture forwarding ${listenHost}:${actualPort} -> ${targetHost}:${targetPort}` +
      (captureDir ? ` (capture -> ${captureDir})` : ''),
  );
});
