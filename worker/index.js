// Cloudflare Workers entrypoint for Scrabble.
// Routes /ws and room APIs to the ScrabbleHub Durable Object, /api/lookup to sharded Static Assets,
// /api/qr to SVG QR generation, and everything else to Static Assets (Vite SPA).

import QRCode from 'qrcode';
import { ScrabbleHub } from './scrabbleHub.js';
import { cloudLookupWord } from './wordLookupCloud.js';

export { ScrabbleHub };

function hubStub(env) {
  const id = env.SCRABBLE_HUB.idFromName('global');
  return env.SCRABBLE_HUB.get(id);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // WebSocket endpoint -> Durable Object
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket upgrade', { status: 426 });
      }
      return hubStub(env).fetch(request);
    }

    // Cloud deployment info (replaces LAN NIC discovery)
    if (url.pathname === '/api/info') {
      const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
      return Response.json({
        cloud: true,
        port,
        best: url.hostname,
        addresses: [{ name: 'Cloudflare', address: url.hostname, virtual: false }],
      });
    }

    // SVG QR code generator
    if (url.pathname === '/api/qr') {
      const data = String(url.searchParams.get('data') || '').slice(0, 300);
      if (!data) return new Response(null, { status: 400 });
      const svg = await QRCode.toString(data, {
        type: 'svg',
        margin: 1,
        errorCorrectionLevel: 'M',
        color: { dark: '#000', light: '#fff' },
      });
      return new Response(svg, {
        headers: {
          'content-type': 'image/svg+xml; charset=utf-8',
          'cache-control': 'no-store',
        },
      });
    }

    // Sharded WordNet + CMUdict lookup combined with room dictionary validity
    if (url.pathname === '/api/lookup') {
      const q = url.searchParams.get('word') || '';
      const room = url.searchParams.get('room') || '';
      const checkRes = await hubStub(env).fetch(
        new Request(`https://hub.internal/internal/check-word?word=${encodeURIComponent(q)}&room=${encodeURIComponent(room)}`),
      );
      const validity = checkRes.ok ? await checkRes.json() : { valid: false, lexDef: null, suggestions: [] };
      const result = await cloudLookupWord(env.ASSETS, q, validity);
      return Response.json(result, {
        status: result.error ? 400 : 200,
        headers: { 'cache-control': 'no-cache' },
      });
    }

    // Host-only dictionary import -> Durable Object SQLite
    if (url.pathname === '/api/dictionaries/import' && request.method === 'POST') {
      const fwd = new Request('https://hub.internal/internal/import-dictionary', {
        method: 'POST',
        headers: {
          'content-type': request.headers.get('content-type') || 'application/json',
          'x-dict-name': request.headers.get('x-dict-name') || '',
          'x-room': request.headers.get('x-room') || '',
          'x-host-token': request.headers.get('x-host-token') || '',
        },
        // name travels in a header so the word list can be streamed as plain text
        body: request.body,
      });
      return hubStub(env).fetch(fwd);
    }

    // Word lists and definitions are only for the Worker itself: do not serve (possibly licensed) dictionaries publicly.
    if (url.pathname.startsWith('/data/')) return new Response('Not found', { status: 404 });

    // Static assets (Vite React SPA)
    return env.ASSETS.fetch(request);
  },
};
