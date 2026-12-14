/**
 * `isNotFound` tells "object not here" apart from real store failures for
 * every error shape a `tigrisStore` service throws: the AWS SDK v3 404
 * (`$metadata.httpStatusCode`), its named errors, the XML `Code` of older
 * S3-compatible servers, and the local-directory store that mimics them.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { isNotFound } from '../src/objectStore.js';

describe('isNotFound', () => {
  const misses: Array<[string, unknown]> = [
    ['HTTP 404 metadata', { $metadata: { httpStatusCode: 404 } }],
    ['name NotFound', { name: 'NotFound' }],
    ['name NoSuchKey', { name: 'NoSuchKey' }],
    ['Code NoSuchKey', { Code: 'NoSuchKey' }],
    ['Code NotFound', { Code: 'NotFound' }],
  ];
  for (const [label, err] of misses) {
    it(`treats ${label} as a miss`, () => {
      assert.equal(isNotFound(err), true);
    });
  }

  const failures: Array<[string, unknown]> = [
    ['HTTP 403 metadata', { $metadata: { httpStatusCode: 403 } }],
    ['HTTP 500 metadata', { $metadata: { httpStatusCode: 500 } }],
    ['name AccessDenied', { name: 'AccessDenied' }],
    ['plain Error', new Error('connect ECONNREFUSED')],
    ['null', null],
    ['undefined', undefined],
    ['string', 'NotFound'],
  ];
  for (const [label, err] of failures) {
    it(`does not treat ${label} as a miss`, () => {
      assert.equal(isNotFound(err), false);
    });
  }
});
