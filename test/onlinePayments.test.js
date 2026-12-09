'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { baseUrl } = require('../src/onlinePayments');

const req = {
  headers: { origin: 'https://fremd.example' },
  protocol: 'http',
  get: () => 'app.example',
};

function withEnv(values, fn) {
  const before = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return fn();
  } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('Zahlungs-URLs erfordern in Produktion eine feste öffentliche HTTPS-URL', () => {
  withEnv({ NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: undefined }, () => {
    assert.throws(() => baseUrl(req), /BELEGBAUM_PUBLIC_URL/);
  });
  withEnv({ NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: 'http://app.example' }, () => {
    assert.throws(() => baseUrl(req), /HTTPS/);
  });
  withEnv({ NODE_ENV: 'production', BELEGBAUM_PUBLIC_URL: 'https://app.example/' }, () => {
    assert.equal(baseUrl(req), 'https://app.example');
  });
});

test('Entwicklung: leere öffentliche URL nutzt nur lokale Hosts, nie Origin oder fremde Host-Header', () => {
  withEnv({ NODE_ENV: 'development', BELEGBAUM_PUBLIC_URL: undefined, PORT: '3456' }, () => {
    // fremder (fälschbarer) Host → lokale Standardadresse statt Links auf eine fremde Domain
    assert.equal(baseUrl(req), 'http://localhost:3456');
    assert.equal(baseUrl({ ...req, get: () => 'localhost:3100' }), 'http://localhost:3100');
    assert.equal(baseUrl({ ...req, get: () => '127.0.0.1:8080' }), 'http://127.0.0.1:8080');
    assert.equal(baseUrl({ ...req, get: () => 'localhost.evil.example' }), 'http://localhost:3456');
  });
});
