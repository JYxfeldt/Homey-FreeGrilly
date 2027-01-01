'use strict';

const http = require('http');
const net = require('net');

const MAX_BODY_BYTES = 65536;
const IDLE_TIMEOUT_MS = 5000;
const DEADLINE_MS = 10000;

function isValidIPv4(ip) {
  return typeof ip === 'string' && net.isIPv4(ip);
}

// IDLE_TIMEOUT_MS only fires on socket inactivity, so DEADLINE_MS bounds a slowly dripping response.
function fetchGrill(ip) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let deadline = null;
    const settle = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      fn(val);
    };

    const req = http.get(
      { hostname: ip, path: '/api/grill', timeout: IDLE_TIMEOUT_MS },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return settle(reject, new Error(`Device returned HTTP ${res.statusCode}`));
        }
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            req.destroy();
            return settle(reject, new Error('Response too large'));
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          let data = null;
          try {
            data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch (e) {
            // Falls through to the shape check below.
          }
          // null, arrays and primitives are valid JSON but not a grill status.
          if (!data || typeof data !== 'object' || Array.isArray(data)) {
            return settle(reject, new Error('Invalid response from device'));
          }
          settle(resolve, data);
        });
        res.on('error', (err) => settle(reject, err));
      },
    );

    deadline = setTimeout(() => {
      req.destroy();
      settle(reject, new Error('Connection timed out'));
    }, DEADLINE_MS);

    req.on('timeout', () => {
      req.destroy();
      settle(reject, new Error('Connection timed out'));
    });
    req.on('error', (err) => settle(reject, err));
  });
}

module.exports = { fetchGrill, isValidIPv4 };
