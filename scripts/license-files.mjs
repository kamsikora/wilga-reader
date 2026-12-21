import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const licenseFiles = [
  'LICENSE',
  'NOTICE',
  'licenses/apache.txt',
  'licenses/aspromise.txt',
  'licenses/base64.txt',
  'licenses/cc.txt',
  'licenses/CMUdict.txt',
  'licenses/eventemitter.txt',
  'licenses/flatbuffers.txt',
  'licenses/float.txt',
  'licenses/guid.txt',
  'licenses/inquire.txt',
  'licenses/long.txt',
  'licenses/ort-third-party.txt',
  'licenses/ort.txt',
  'licenses/PoliMorf.txt',
  'licenses/pool.txt',
  'licenses/protobufjs.txt',
  'licenses/utf8.txt',
  'licenses/wilga-notice.txt',
];

export function readLicense(file, copy = false) {
  try {
    return readFileSync(copy ? join('dist', file) : file);
  } catch (error) {
    const target = copy ? 'kopii' : 'pliku źródłowego';
    const reason = error.code === 'ENOENT' ? 'Brak' : 'Nie można odczytać';
    throw new Error(`${reason} ${target} ${file}: ${error.message}`, {
      cause: error,
    });
  }
}
