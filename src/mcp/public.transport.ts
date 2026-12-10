import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { Readable } from 'node:stream';
import { publicIp, publicUrl } from '../tools/implementations/public-request';

/** Registry listings are public sources. Connect only to public addresses, pinned at socket lookup. */
export async function publicMcpFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const outgoing = new Request(input, init);
  const url = publicUrl(outgoing.url);
  if (url.protocol !== 'https:') throw new Error('Registry connections require HTTPS.');
  const signal = outgoing.signal;
  signal.throwIfAborted();
  const body = outgoing.body ? Buffer.from(await outgoing.arrayBuffer()) : undefined;
  if (body && body.length > 2 * 1024 * 1024) throw new Error('The MCP request is too large.');
  const headers = Object.fromEntries(outgoing.headers.entries());
  delete headers.host;
  delete headers['transfer-encoding'];
  delete headers['content-length'];
  headers['accept-encoding'] = 'identity';
  if (body) headers['content-length'] = String(body.length);
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: outgoing.method, signal, headers, agent: false, ...{ autoSelectFamily: false }, maxHeaderSize: 16 * 1024,
      lookup: (hostname, _options, callback) => {
        void lookup(hostname, { all: true, verbatim: true }).then(records => {
          signal.throwIfAborted();
          if (!records.length || records.some(record => !publicIp(record.address))) throw new Error('The registry endpoint resolved to a private network.');
          callback(null, records[0].address, records[0].family);
        }).catch(error => callback(error as NodeJS.ErrnoException, '', 0));
      },
    }, response => {
      const status = response.statusCode ?? 502;
      if ((status >= 300 && status < 400) || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) {
        response.destroy();
        reject(new Error('The registry endpoint returned a redirect or unexpected encoding.'));
        return;
      }
      const responseHeaders = new Headers();
      for (let i = 0; i < response.rawHeaders.length; i += 2) responseHeaders.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
      const empty = outgoing.method === 'HEAD' || [204, 205, 304].includes(status);
      if (empty) response.resume();
      resolve(new Response(empty ? null : Readable.toWeb(response) as ReadableStream, { status, headers: responseHeaders }));
    });
    request.once('error', reject);
    request.end(body);
  });
}
