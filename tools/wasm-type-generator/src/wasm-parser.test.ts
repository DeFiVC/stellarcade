import { describe, expect, it } from 'vitest';
import { parseWasmContractSpec, XdrDecodeError } from './wasm-parser';

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n, 0);
  return b;
}

function xdrBytes(bytes: Buffer): Buffer {
  return Buffer.concat([u32(bytes.length), bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
}

/** A WASM module whose spec holds one function with the given doc and name. */
function wasmWithFunction(doc: Buffer, name: Buffer): Buffer {
  const spec = Buffer.concat([u32(0), xdrBytes(doc), xdrBytes(name), u32(0), u32(0)]);
  const section = Buffer.from('contractspecv0');
  const content = Buffer.concat([Buffer.from([section.length]), section, spec]);
  return Buffer.concat([
    Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x00, content.length]),
    content,
  ]);
}

const OK = Buffer.from('ok');

describe('strict UTF-8 in spec strings', () => {
  it.each([
    ['a lone continuation byte', [0x80]],
    ['a truncated sequence', [0xe2, 0x82]],
    ['a bad continuation byte', [0xc3, 0x28]],
    ['an overlong encoding', [0xc0, 0xaf]],
    ['an encoded surrogate', [0xed, 0xa0, 0x80]],
  ])('rejects %s in a name or a doc', (_label, bytes) => {
    const bad = Buffer.from(bytes);
    for (const wasm of [wasmWithFunction(OK, bad), wasmWithFunction(bad, OK)]) {
      expect(() => parseWasmContractSpec(wasm)).toThrow(XdrDecodeError);
      expect(() => parseWasmContractSpec(wasm)).toThrow(/malformed UTF-8/);
    }
  });

  it('keeps valid Unicode names and docs unchanged', () => {
    const spec = parseWasmContractSpec(
      wasmWithFunction(Buffer.from('Émet le jeton 🪙'), Buffer.from('\uFEFFpièce')),
    );

    expect(spec.specEntries[0]).toMatchObject({ name: '\uFEFFpièce', doc: 'Émet le jeton 🪙' });
  });
});
